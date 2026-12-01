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
- APIキーは GEMINI_API_KEY 環境変数で渡します。クラウド環境でキーが通信時に自動で付く場合は不要です。
- 変換には ffmpeg が必要です。
"""
import argparse
import base64
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
AUDIO_DIR = ROOT / "audio"
LIST_FILE = ROOT / "audio-files.js"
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


def pcm_to_mp3(pcm: bytes, path: Path):
    # 先頭に0.3秒の無音を入れて、イヤホンが鳴り始めるまでに出だしが欠けないようにします。
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-y", "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", "-",
         "-af", "adelay=300,apad=pad_dur=0.15", "-codec:a", "libmp3lame", "-b:a", "48k", str(path)],
        input=pcm, check=True)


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
    args = parser.parse_args()

    AUDIO_DIR.mkdir(exist_ok=True)
    files = wanted_files(load_cards())
    # 英語（q, a）を先に、日本語訳（qja, aja）を後に作ります。上限で途中で止まっても、大事な英語からそろいます。
    order = lambda name: (name.rsplit("-", 2)[-2].endswith("ja"), name)
    missing = [name for name in sorted(files, key=order) if not (AUDIO_DIR / name).exists()]
    print(f"必要な音声: {len(files)} 件 / これから作る: {len(missing)} 件")
    if args.dry_run:
        return
    make_silence()
    api_key = os.environ.get("GEMINI_API_KEY", "set-by-proxy")
    try:
        for number, name in enumerate(missing[: args.limit or None], 1):
            text, voice = files[name]
            print(f"  [{number}/{len(missing)}] {name}", flush=True)
            pcm_to_mp3(synthesize(text, voice, args.model, api_key), AUDIO_DIR / name)
    except DailyLimitReached:
        print("今日作れる上限に達しました。ここまでの分を保存します。残りは明日以降にもう一度実行してください。")

    # 使われなくなった古い音声を消し、アプリ用の一覧を書き出します。
    for path in AUDIO_DIR.glob("*.mp3"):
        if path.name not in files and not path.name.startswith("silence-"):
            path.unlink()
    available = sorted(name for name in files if (AUDIO_DIR / name).exists())
    LIST_FILE.write_text(
        "/* 自動生成（tools/generate_audio.py）。用意できている音声ファイルの一覧です。手で編集しないでください。 */\n"
        f"window.AUDIO_FILES = {json.dumps(available, indent=0)};\n", encoding="utf-8")
    english = [name for name in available if not name.rsplit("-", 2)[-2].endswith("ja")]
    print(f"用意できた音声: {len(available)} / {len(files)} 件（うち英語 {len(english)} / {sum(1 for n in files if not n.rsplit('-', 2)[-2].endswith('ja'))} 件）")


if __name__ == "__main__":
    sys.exit(main())
