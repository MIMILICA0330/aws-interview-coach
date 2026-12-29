#!/usr/bin/env python3
"""
会話カードの音声ファイル（MP3）を Google Gemini の音声合成で作るスクリプト。

使い方（リポジトリの一番上のフォルダで実行）:
    python3 tools/generate_audio.py            # 足りない音声だけ作る
    python3 tools/generate_audio.py --dry-run  # 作る予定の数だけ表示

- content.js のカードを読み、カードごとに4つの音声を作ります:
    q   … 相手のセリフ（英語）      a   … あなたの返答例（英語）
    qja … 相手のセリフの日本語訳     aja … 返答例の日本語訳
- ファイル名に文章から計算した番号（ハッシュ）を入れています。文章を直すと番号が変わるので、
  直したカードの音声だけが作り直されます。アプリ側も同じ計算をして、文章と合わない古い音声は使いません。
- 最後に audio-files.js（アプリが「どの音声があるか」を知るための一覧）を書き出し、使われなくなった古い音声を消します。
- さらに、録音済みの全カードを1本につなげた「連続ヒヤリング用の音声（トラック）」を作り、audio-tracks.js に
  各カードが何秒目から始まるかを書き出します。iPhoneは自動で次の音を鳴らし始めるのを嫌うため、
  連続ヒヤリングではこの1本を流し続け、カードの切り替えは再生位置を動かすだけで行います。
- APIキーは GEMINI_API_KEY 環境変数で渡します。クラウド環境でキーが通信時に自動で付く場合は不要です。
- 連続ヒヤリング用の音声は TRACK_LAYOUTS の聞き方ごとに1本ずつ作ります（en＝英語のみ、ja＝英語のあとに日本語訳、
  mix＝1文ごとに英語→日本語訳、reverse＝1文ごとに日本語訳→英語）。キーの名前は app.js の LISTEN_MODES と同じにしてください。
- 変換には ffmpeg が必要です。
"""
import argparse
import array
import base64
import json
import math
import re
import os
import subprocess
import sys
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
AUDIO_DIR = ROOT / "audio"
LIST_FILE = ROOT / "audio-files.js"
TRACK_FILE = ROOT / "audio-tracks.js"
SAMPLE_RATE = 24000
TRACK_VERSION = 6          # トラックの作り方を変えたら上げる（ファイル名が変わり、端末の古い音声が使われなくなります）
KEEPALIVE_HZ = 30          # 無音を埋める重低音の高さ（人の耳ではほぼ聞こえない低さ）
KEEPALIVE_AMPLITUDE = 80   # その大きさ（最大 32767 に対して 80 ＝ 約 -52dB）
# 連続ヒヤリング用トラックの並び方（数字は無音の秒数）。en＝英語のみ、ja＝日本語訳つき。
TRACK_LAYOUTS = {
    "en": [("question", "q"), ("think", 3.0), ("answer", "a"), ("gap", 4.0)],
    "ja": [("question", "q"), ("think", 3.0), ("answer", "a"), ("gap", 1.0), ("questionJa", "qja"), ("gap", 1.0), ("answerJa", "aja"), ("gap", 4.0)],
    # reverse＝日本語訳を聞いてから英語を確認する（返答の英語の前に考える時間）
    "reverse": [("questionJa", "qja"), ("gap", 0.8), ("question", "q"), ("gap", 1.0), ("answerJa", "aja"), ("think", 3.0), ("answer", "a"), ("gap", 4.0)],
    # mix＝1文ごとに「英語 → 日本語訳」を交互に流す
    "mix": [("question", "q"), ("gap", 0.8), ("questionJa", "qja"), ("think", 3.0), ("answer", "a"), ("gap", 0.8), ("answerJa", "aja"), ("gap", 4.0)],
}
API = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
DEFAULT_MODEL = "gemini-3.8-flash-tts"
# 相手のセリフと自分の返答で声を変えて、会話として聞き分けやすくします。
VOICES = {"q": "Charon", "qja": "Charon", "a": "Achernar", "aja": "Achernar"}
FIELDS = {"q": "question", "a": "answer", "qja": "questionJa", "aja": "answerJa"}
SILENCE_SECONDS = [1, 2, 3, 5, 8]


def text_hash(text: str) -> str:
    """FNV-1a（32ビット）。app.js の textHash と同じ計算です。"""
    value = 0x811C9DC5
    for char in text:
        value ^= ord(char)
        value = (value * 0x01000193) & 0xFFFFFFFF
    return f"{value:08x}"


def load_cards():
    script = "global.window={};require(process.argv[1]);process.stdout.write(JSON.stringify(window.DEFAULT_CARDS))"
    output = subprocess.run(["node", "-e", script, str(ROOT / "content.js")], check=True, capture_output=True, text=True).stdout
    return json.loads(output)


def wanted_files(cards):
    files = {}
    for card in cards:
        for part, field in FIELDS.items():
            text = (card.get(field) or "").strip()
            if text:
                files[f"{card['id']}-{part}-{text_hash(text)}.mp3"] = (text, VOICES[part])
    return files


class DailyLimitReached(Exception):
    """その日に作れる上限に達したときの合図。"""


def synthesize(text, voice, model, api_key):
    body = {
        "contents": [{"parts": [{"text": text}]}],
        "generationConfig": {"responseModalities": ["AUDIO"], "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}}},
    }
    for attempt in range(8):
        response = requests.post(API.format(model=model), json=body, headers={"x-goog-api-key": api_key}, timeout=120)
        if response.status_code == 429 and "PerDay" in response.text:
            raise DailyLimitReached()
        if response.status_code in (429, 500, 503):
            wait = min(60, 5 * (attempt + 1))
            print(f"    混雑のため {wait} 秒待って再試行します（{response.status_code}）", flush=True)
            time.sleep(wait)
            continue
        response.raise_for_status()
        for part in response.json()["candidates"][0]["content"]["parts"]:
            if "inlineData" in part:
                return base64.b64decode(part["inlineData"]["data"])
        raise RuntimeError("音声が返ってきませんでした")
    raise RuntimeError("再試行しても音声を作れませんでした")


def trim_tail_noise(pcm: bytes) -> bytes:
    """Gemini の音声の最後に付く、約0.2秒の「ザッ」という雑音を取り除きます。

    話し終わり → 短い無音 → 大きくてザラザラした短い音（雑音）、という形のときだけ切り取ります。
    言葉の最後を誤って切らないよう、音が大きく（平均の強さ 6000 以上、ピークの窓は10000以上）、雑音らしい（音の向きが細かく変わる）
    0.35 秒以内の部分に限ります。
    """
    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) // 2 * 2])
    frame = int(0.02 * SAMPLE_RATE)

    def stats(start):
        chunk = samples[start:start + frame]
        if not chunk:
            return 0.0, 0.0
        rms = math.sqrt(sum(value * value for value in chunk) / len(chunk))
        crossings = sum(1 for index in range(1, len(chunk)) if (chunk[index - 1] < 0) != (chunk[index] < 0)) / len(chunk)
        return rms, crossings

    # ファイル末尾から逆算すると MP3 の端数で20msの窓がずれ、短い無音を
    # 雑音と同じ窓に数えてしまいます。先頭から揃えた窓で最後の音を探します。
    last = (len(samples) + frame - 1) // frame
    frames = [(index, *stats(index * frame)) for index in range(max(0, last - 50), last)]
    audible = [index for index, rms, _ in frames if rms >= 300]
    if not audible:
        return pcm
    end_frame = audible[-1] + 1
    for index, rms, _ in frames:
        if index >= end_frame:
            continue
        if end_frame - index > 19:  # 雑音は最大0.35秒（直前の無音窓も含む）
            continue
        if rms >= 600:
            continue
        cut = (index + 1) * frame
        burst = [(level, crossing) for i, level, crossing in frames if index < i < end_frame]
        loud = [level for level, _ in burst if level >= 300]
        if not loud:
            return pcm
        # 20msだけの無音も拾う代わりに、大きなピークも要求します。
        # 語尾の s / sh や、小さい息の音まで切らないための条件です。
        if ((end_frame * frame - cut) <= int(0.35 * SAMPLE_RATE)
                and sum(loud) / len(loud) >= 6000
                and max(loud) >= 10000
                and sum(cross for _, cross in burst) / len(burst) >= 0.2):
            return samples[:cut].tobytes() + b"\x00\x00" * (len(samples) - cut)
    return pcm


def pcm_to_mp3(pcm: bytes, path: Path):
    # 先頭に0.3秒の無音を入れて、イヤホンが鳴り始めるまでに出だしが欠けないようにします。
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-y", "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", "-",
         "-af", "adelay=300,apad=pad_dur=0.15", "-codec:a", "libmp3lame", "-b:a", "48k", str(path)],
        input=pcm, check=True)
    # 最後の雑音は、Gemini から届いたままの音では見分けにくく、MP3にした後の音なら確実に見分けられます。
    # そのため、いったんMP3にしてから雑音を切り取り、切り取った場合だけ保存し直します。
    decoded = decode(path)
    cleaned = trim_tail_noise(decoded)
    if cleaned != decoded:
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "1", "-i", "-",
                        "-codec:a", "libmp3lame", "-b:a", "48k", str(path)], input=cleaned, check=True)


def decode(path: Path) -> bytes:
    return subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(path), "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "1", "-"],
                          check=True, capture_output=True).stdout


def build_tracks(cards, files):
    """録音済みのカードを1本の音声につなげ、各カードの開始・終了の秒数を audio-tracks.js に書き出します。"""
    clip_names = {}
    for name in files:
        card_id, part, _ = name.rsplit("-", 2)
        clip_names[(card_id, part)] = name
    tracks = {}
    keep = set()
    for variant, layout in TRACK_LAYOUTS.items():
        pcm = bytearray()
        segments = []
        used = []
        for card in cards:
            needed = [clip_names.get((card["id"], part)) for _, part in layout if isinstance(part, str)]
            if not all(name and (AUDIO_DIR / name).exists() for name in needed):
                continue
            start = len(pcm) / 2 / SAMPLE_RATE
            parts = []
            for label, item in layout:
                begin = len(pcm) / 2 / SAMPLE_RATE
                if isinstance(item, str):
                    name = clip_names[(card["id"], item)]
                    used.append(name)
                    pcm += decode(AUDIO_DIR / name)
                else:
                    pcm += b"\x00\x00" * int(SAMPLE_RATE * item)
                if label != "gap":
                    parts.append([label, round(begin, 3), round(len(pcm) / 2 / SAMPLE_RATE, 3)])
            segments.append({"id": card["id"], "start": round(start, 3), "end": round(len(pcm) / 2 / SAMPLE_RATE, 3), "parts": parts})
        if not segments:
            continue
        name = f"track-{variant}-{text_hash('|'.join(used) + repr(layout) + str(TRACK_VERSION))}.mp3"
        keep.add(name)
        if not (AUDIO_DIR / name).exists():
            print(f"  連続ヒヤリング用の音声を作成: {name}（{len(segments)} 枚）", flush=True)
            # 有線イヤホンの変換アダプター等は、完全な無音が続くと音の出口を休ませ、次の言葉の頭が欠けます。
            # 人の耳ではまず聞こえない 30Hz の重低音（-52dB）を全体に薄く敷き、完全な無音をなくします。
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "1", "-i", "-",
                            "-f", "lavfi", "-i", f"sine=frequency={KEEPALIVE_HZ}:sample_rate={SAMPLE_RATE}",
                            "-filter_complex", f"[1:a]volume={KEEPALIVE_AMPLITUDE / 4096:.5f}[tone];[0:a][tone]amix=inputs=2:duration=first:normalize=0",
                            "-codec:a", "libmp3lame", "-b:a", "32k", str(AUDIO_DIR / name)], input=bytes(pcm), check=True)
        tracks[variant] = {"file": f"audio/{name}", "cards": segments}
    TRACK_FILE.write_text(
        "/* 自動生成（tools/generate_audio.py）。連続ヒヤリング用の音声と、各カードの開始・終了の秒数です。手で編集しないでください。 */\n"
        f"window.AUDIO_TRACKS = {json.dumps(tracks, ensure_ascii=False, separators=(',', ':'))};\n", encoding="utf-8")
    return keep


def make_silence():
    for seconds in SILENCE_SECONDS:
        path = AUDIO_DIR / f"silence-{seconds}.mp3"
        if not path.exists():
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono",
                            "-t", str(seconds), "-codec:a", "libmp3lame", "-b:a", "32k", str(path)], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--limit", type=int, default=0, help="今回作る最大数（0は制限なし）")
    parser.add_argument("--tracks-only", action="store_true", help="音声は作らず、連続ヒヤリング用の音声だけ作り直す")
    args = parser.parse_args()

    AUDIO_DIR.mkdir(exist_ok=True)
    cards = load_cards()
    files = wanted_files(cards)
    # 英語（q, a）を先に、日本語訳（qja, aja）を後に作ります。上限で途中で止まっても、大事な英語からそろいます。
    order = lambda name: (name.rsplit("-", 2)[-2].endswith("ja"), name)
    missing = [name for name in sorted(files, key=order) if not (AUDIO_DIR / name).exists()]
    print(f"必要な音声: {len(files)} 件 / これから作る: {len(missing)} 件")
    if args.dry_run:
        return
    if args.tracks_only:
        args.limit = -1
    make_silence()
    api_key = os.environ.get("GEMINI_API_KEY", "set-by-proxy")
    try:
        for number, name in enumerate(missing[: 0 if args.limit < 0 else (args.limit or None)], 1):
            text, voice = files[name]
            print(f"  [{number}/{len(missing)}] {name}", flush=True)
            pcm_to_mp3(synthesize(text, voice, args.model, api_key), AUDIO_DIR / name)
    except DailyLimitReached:
        print("今日作れる上限に達しました。ここまでの分を保存します。残りは明日以降にもう一度実行してください。")

    # 連続ヒヤリング用の1本の音声を作り直し、使われなくなった古い音声を消して、アプリ用の一覧を書き出します。
    # 開いたままの画面が前日の音声を探しても失敗しないよう、ひとつ前の版の音声は1回分残しておきます。
    previous = set(re.findall(r"track-[a-z]+-[0-9a-f]{8}\.mp3", TRACK_FILE.read_text(encoding="utf-8"))) if TRACK_FILE.exists() else set()
    tracks = build_tracks(cards, files) | previous
    for path in AUDIO_DIR.glob("*.mp3"):
        if path.name not in files and path.name not in tracks and not path.name.startswith("silence-"):
            path.unlink()
    available = sorted(name for name in files if (AUDIO_DIR / name).exists())
    LIST_FILE.write_text(
        "/* 自動生成（tools/generate_audio.py）。用意できている音声ファイルの一覧です。手で編集しないでください。 */\n"
        f"window.AUDIO_FILES = {json.dumps(available, indent=0)};\n", encoding="utf-8")
    english = [name for name in available if not name.rsplit("-", 2)[-2].endswith("ja")]
    print(f"用意できた音声: {len(available)} / {len(files)} 件（うち英語 {len(english)} / {sum(1 for n in files if not n.rsplit('-', 2)[-2].endswith('ja'))} 件）")


if __name__ == "__main__":
    sys.exit(main())
