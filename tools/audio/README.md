# Ludo Social audio

Every sound effect and both music loops are **original works made for Ludo Social**. They are synthesised from scratch by `generate.py` (oscillators, filtered noise, FM bells, Karplus–Strong plucks, a synthetic room reverb), with no samples and no third-party recordings. The rendered files in `client/public/audio/` belong to the project, and you can ship, modify or relicense them without any attribution obligations.

```bash
npm run audio:build      # = python3 tools/audio/generate.py && python3 tools/audio/analyze.py
```

You need `numpy`, `scipy` and `ffmpeg` (built with libmp3lame). The output is deterministic: the same seed produces the same files.

## What's here

| File | Sound | Notes |
| --- | --- | --- |
| `dice-roll` | Dice shaken in a hand, then tumbling | Wooden clacks that decelerate, plus a low rumble |
| `dice-land` | Dice settling | Wooden thock with a small bounce |
| `six` | Rolled a six | Rising bell sparkle |
| `token-select` | Tapping a token | Soft "plip" |
| `token-step` | Each square moved | Light wooden tick; the game raises its pitch slightly with each step |
| `token-out` | Leaving the yard | Springy rise and a pop |
| `capture` | Capturing a token | Comic bonk, then a descending slide back home |
| `turn` | Your turn | Friendly two-note marimba chime |
| `home-lane` | Turning into the home lane | Upward harp shimmer |
| `home` | Token reaches home | Warm bell chord |
| `win` | Winning | About 4 s fanfare: brass-style melody, timpani roll, cymbal swell |
| `reaction` | Emoji reaction | Bubbly bloop |
| `ui-tap` | Button press | Short soft tick |
| `no-move` | Nothing to move | Gentle two-note "aww" |
| `music-lobby` | Lobby music | 92 BPM, F major, 16 bars (41.7 s): marimba arpeggios, pad, round bass, bells, soft rim and shaker |
| `music-game` | Gameplay music | 116 BPM, C major, 16 bars (33.1 s): plucked bass and melody, marimba, light kick, clap and shaker |

## How the music loops seamlessly

1. Each loop is rendered **three times** in a row, and only the middle cycle is kept. Reverb and note tails at the end of that cycle are therefore exactly the tails that bleed into its start.
2. The file holds that cycle plus its **first second again**. The player loops between `loopStart = 0.5 s` and `loopEnd = 0.5 s + loop length`, and that span is periodic whatever padding an MP3 decoder adds.
3. `analyze.py` decodes the shipped MP3s and confirms there is no click at the loop point (the jump there is compared with the music's own transients).

## Levels

- Effects peak between −2 and −10 dBFS. The quieter ones (taps, steps, the home-lane shimmer) are meant to sit in the background.
- The music is mastered to a similar loudness, then trimmed in the app (`MUSIC_TRIM`). At default settings it sits about 12 dB under the effects.
- The music is low-passed (8–10 kHz), leaving the top end clear for the effects.
