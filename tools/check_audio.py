#!/usr/bin/env python3
"""
録音（audio/ の MP3）に問題がないかを確かめます。
使い方（リポジトリの一番上のフォルダで実行）:  python3 tools/check_audio.py

確かめること:
  1. どの録音の最後にも、Gemini 由来の「ザッ」という雑音が残っていない
     （tools/generate_audio.py の trim_tail_noise にかけて、切り取られる録音が 0 件であること）
  2. audio-files.js に載っている録音が、すべて実際に存在する
  3. audio-tracks.js が指す連続ヒヤリング用の音声（トラック）が存在し、
     完全な無音（0 が 10 ミリ秒以上続く部分）がない
     （有線イヤホンの変換アダプターが休んで言葉の頭が欠けるのを防ぐための確認）
問題があれば内容を表示して、終了コード 1 で終わります。全件を調べるので数分かかります。
"""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from generate_audio import AUDIO_DIR, LIST_FILE, ROOT, SAMPLE_RATE, TRACK_FILE, decode, trim_tail_noise  # noqa: E402

problems = []

clips = [path for path in sorted(AUDIO_DIR.glob("*.mp3")) if not path.name.startswith(("track-", "silence-"))]
noisy = []
for path in clips:
    pcm = decode(path)
    if trim_tail_noise(pcm) != pcm:
        noisy.append(path.name)
print(f"録音 {len(clips)} 件のうち、最後に雑音が残っているもの: {len(noisy)} 件")
problems += [f"雑音が残っています: {name}" for name in noisy]

listed = json.loads(re.search(r"window\.AUDIO_FILES = (\[.*?\]);", LIST_FILE.read_text(encoding="utf-8"), re.S).group(1))
missing = [name for name in listed if not (AUDIO_DIR / name).exists()]
print(f"audio-files.js の {len(listed)} 件のうち、ファイルが見つからないもの: {len(missing)} 件")
problems += [f"audio-files.js にあるのにファイルがありません: {name}" for name in missing]

tracks = json.loads(re.search(r"window\.AUDIO_TRACKS = (\{.*\});", TRACK_FILE.read_text(encoding="utf-8"), re.S).group(1))
silent_run = b"\x00\x00" * int(SAMPLE_RATE * 0.01)
for variant, track in tracks.items():
    path = ROOT / track["file"]
    if not path.exists():
        problems.append(f"トラック {track['file']} がありません")
        continue
    pcm = decode(path)[SAMPLE_RATE * 2:]  # 先頭1秒（エンコーダーの立ち上がり）は除く
    has_silence = silent_run in pcm
    print(f"トラック {variant}: {track['file']}（{len(track['cards'])} 枚） 完全な無音: {'あり' if has_silence else 'なし'}")
    if has_silence:
        problems.append(f"トラック {track['file']} に完全な無音があります（重低音が入っていない可能性）")

if problems:
    print(f"\n問題が {len(problems)} 件あります:", file=sys.stderr)
    for problem in problems:
        print(f"  - {problem}", file=sys.stderr)
    sys.exit(1)
print("問題はありません。")
