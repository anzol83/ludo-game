"""
Objective checks on the rendered audio (decoded from the shipped MP3s):
peak / loudness, clipping, trailing silence, and that each music loop is
continuous across its loop point exactly as the player will loop it.

    python3 tools/audio/analyze.py
"""
import json
import subprocess
from pathlib import Path

import numpy as np

SR = 44_100
ROOT = Path(__file__).resolve().parents[2]
AUDIO = ROOT / 'client' / 'public' / 'audio'
MANIFEST = ROOT / 'client' / 'src' / 'audio' / 'assets.json'


def decode(path: Path) -> np.ndarray:
    raw = subprocess.run(
        ['ffmpeg', '-loglevel', 'error', '-i', str(path), '-f', 'f32le', '-ac', '1', '-ar', str(SR), '-'],
        check=True, capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32)


def db(x: float) -> float:
    return 20 * np.log10(max(x, 1e-9))


def main() -> int:
    manifest = json.loads(MANIFEST.read_text())
    problems = []
    print(f"{'sound':14s} {'secs':>5s} {'peak dB':>8s} {'rms dB':>7s} {'tail silence':>13s}")
    for name, info in manifest['sfx'].items():
        x = decode(AUDIO / info['file'])
        peak = np.max(np.abs(x))
        active = np.where(np.abs(x) > 10 ** (-60 / 20))[0]
        tail = (len(x) - active[-1]) / SR if len(active) else len(x) / SR
        rms = np.sqrt(np.mean(x[: active[-1] + 1] ** 2)) if len(active) else 0
        print(f'{name:14s} {len(x) / SR:5.2f} {db(peak):8.1f} {db(rms):7.1f} {tail:12.2f}s')
        if peak >= 0.999:
            problems.append(f'{name} clips')
        if tail > 0.1:
            problems.append(f'{name} has {tail:.2f}s of trailing silence')

    for name, info in manifest['music'].items():
        x = decode(AUDIO / info['file'])
        start, end = round(info['loopStart'] * SR), round(info['loopEnd'] * SR)
        loop = x[start:end]
        # Seam: the samples just before loopEnd should flow into those at loopStart.
        window = 256
        before_end = x[end - window : end]
        after_end = x[end : end + window]        # what would have played without looping
        from_start = x[start : start + window]   # what plays after the loop jump
        # Codec noise: the decoded overlap differs slightly from the decoded start even
        # though the source is identical. Report it, but judge the seam by clicks.
        codec_noise = np.sqrt(np.mean((after_end - from_start) ** 2))
        steps = np.abs(np.diff(loop))
        jump = abs(float(x[end - 1]) - float(x[start]))
        click_limit = float(np.percentile(steps, 99.9))
        peak, rms = np.max(np.abs(loop)), np.sqrt(np.mean(loop ** 2))
        print(f'{name:14s} loop {len(loop) / SR:5.2f}s  peak {db(peak):5.1f} dB  rms {db(rms):5.1f} dB  '
              f'seam jump {jump:.4f} (99.9th pct step {click_limit:.4f})  codec noise {db(codec_noise):.0f} dB')
        if jump > click_limit:
            problems.append(f'{name} may click at the loop point (jump {jump:.4f} > {click_limit:.4f})')
        if peak >= 0.999:
            problems.append(f'{name} clips')
        if np.max(np.abs(before_end)) < 1e-4:
            problems.append(f'{name} goes silent at the loop end')

    print('\n' + ('OK — no problems found' if not problems else 'PROBLEMS:\n  ' + '\n  '.join(problems)))
    return 1 if problems else 0


if __name__ == '__main__':
    raise SystemExit(main())
