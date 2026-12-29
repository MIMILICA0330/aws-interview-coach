#!/usr/bin/env python3
"""既存の録音に残った末尾の雑音を検出します。--apply で修復します。
修復後は generate_audio.py --tracks-only で連続音声も作り直してください。
"""
import argparse
import subprocess
from generate_audio import AUDIO_DIR, SAMPLE_RATE, decode, trim_tail_noise

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--apply', action='store_true', help='検出した録音を修復する')
args = parser.parse_args()
count = 0
for path in sorted(AUDIO_DIR.glob('*.mp3')):
    if path.name.startswith(('track-', 'silence-')):
        continue
    pcm = decode(path)
    clean = trim_tail_noise(pcm)
    if clean == pcm:
        continue
    count += 1
    print(path.name, flush=True)
    if args.apply:
        temporary = path.with_suffix('.repair.mp3')
        try:
            subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 's16le', '-ar', str(SAMPLE_RATE), '-ac', '1', '-i', '-', '-codec:a', 'libmp3lame', '-b:a', '48k', str(temporary)], input=clean, check=True)
            repaired = decode(temporary)
            if trim_tail_noise(repaired) != repaired:
                raise RuntimeError(f'修復後も雑音が検出されました: {path.name}')
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
print(f'{count} 件' + ('を修復しました。' if args.apply else 'に雑音を検出しました。'), flush=True)
