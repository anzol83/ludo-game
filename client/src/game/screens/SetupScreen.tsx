import { DEFAULT_COLORS_BY_PLAYER_COUNT, DISPLAY_NAME_MAX_LENGTH, displayNameSchema, type PlayerColor } from '@ludo/shared';
import { motion } from 'framer-motion';
import { useState } from 'react';
import { Link } from 'react-router';
import { AudioSettingsButton } from '../../audio/AudioSettingsButton.tsx';
import { sound } from '../../audio/index.ts';
import { Button } from '../../components/Button.tsx';
import { AVATARS, COLOR_LABEL, DEFAULT_AVATAR, colorVar, type LocalPlayer } from '../lib/players.ts';
import { BackIcon } from './icons.tsx';
import { Avatar } from '../players/Avatar.tsx';

type Count = 2 | 3 | 4;
const COUNTS: readonly Count[] = [2, 3, 4];

interface SetupScreenProps {
  initial: readonly LocalPlayer[];
  onStart: (players: LocalPlayer[]) => void;
}

/** Pick 2–4 players, names and avatars for a pass-and-play game on one device. */
export function SetupScreen({ initial, onStart }: SetupScreenProps) {
  const [count, setCount] = useState<Count>(
    initial.length === 2 || initial.length === 3 || initial.length === 4 ? initial.length : 4,
  );
  const [names, setNames] = useState<Partial<Record<PlayerColor, string>>>(() =>
    Object.fromEntries(initial.map((p) => [p.color, p.name])),
  );
  const [avatars, setAvatars] = useState<Record<PlayerColor, string>>(() => ({
    ...DEFAULT_AVATAR,
    ...Object.fromEntries(initial.map((p) => [p.color, p.avatar])),
  }));

  const colors = DEFAULT_COLORS_BY_PLAYER_COUNT[count];

  const cycleAvatar = (color: PlayerColor) =>
    setAvatars((prev) => {
      const taken = new Set(colors.filter((c) => c !== color).map((c) => prev[c]));
      const index = AVATARS.indexOf(prev[color] as (typeof AVATARS)[number]);
      for (let step = 1; step <= AVATARS.length; step++) {
        const next = AVATARS[(index + step) % AVATARS.length];
        if (next && !taken.has(next)) return { ...prev, [color]: next };
      }
      return prev;
    });

  const start = () => {
    onStart(
      colors.map((color) => {
        const parsed = displayNameSchema.safeParse(names[color] ?? '');
        return { color, name: parsed.success ? parsed.data : COLOR_LABEL[color], avatar: avatars[color] };
      }),
    );
  };

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 pb-8 pt-[max(env(safe-area-inset-top),0.75rem)]">
      <header className="flex h-11 items-center justify-between">
        <Link to="/" aria-label="Back to home" className="-ml-2 grid size-10 place-items-center rounded-full text-ink-soft hover:bg-paper-deep hover:text-ink">
          <BackIcon />
        </Link>
        <AudioSettingsButton />
      </header>

      <h1 className="mt-2 font-display text-4xl font-semibold tracking-tight">Play on this device</h1>
      <p className="mt-1 text-ink-soft">Pass the phone around. Everyone plays on the same board.</p>

      <fieldset className="mt-7">
        <legend className="text-sm font-extrabold uppercase tracking-wider text-ink-soft">Players</legend>
        <div className="mt-2 grid grid-cols-3 gap-1 rounded-2xl bg-paper-deep p-1" role="radiogroup" aria-label="Number of players">
          {COUNTS.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={count === n}
              onClick={() => {
                setCount(n);
                sound.tap();
              }}
              className="relative h-11 rounded-xl text-base font-extrabold"
            >
              {count === n && (
                <motion.span layoutId="count-pill" className="absolute inset-0 rounded-xl bg-card shadow-card" transition={{ type: 'spring', stiffness: 500, damping: 36 }} />
              )}
              <span className="relative">{n}</span>
            </button>
          ))}
        </div>
      </fieldset>

      <ul className="mt-6 grid gap-3">
        {colors.map((color, i) => (
          <motion.li
            key={color}
            layout
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.04 }}
            className="flex items-center gap-3 rounded-2xl border-2 bg-card p-2.5"
            style={{ borderColor: colorVar(color, 'soft') }}
          >
            <button
              type="button"
              onClick={() => {
                cycleAvatar(color);
                sound.tap();
              }}
              aria-label={`Change ${COLOR_LABEL[color]} avatar`}
              className="grid size-12 shrink-0 place-items-center rounded-full text-2xl transition-transform active:scale-90"
              style={{ background: colorVar(color, 'soft'), boxShadow: `inset 0 0 0 3px ${colorVar(color)}` }}
            >
              <Avatar id={avatars[color]} className="size-[88%]" />
            </button>
            <label className="min-w-0 flex-1">
              <span className="block text-xs font-extrabold uppercase tracking-wider" style={{ color: colorVar(color, 'deep') }}>
                {COLOR_LABEL[color]}
              </span>
              <input
                value={names[color] ?? ''}
                onChange={(event) => setNames((prev) => ({ ...prev, [color]: event.target.value }))}
                placeholder={`Player ${i + 1}`}
                maxLength={DISPLAY_NAME_MAX_LENGTH}
                autoComplete="off"
                enterKeyHint="next"
                className="w-full bg-transparent text-lg font-bold outline-none placeholder:text-ink-faint"
              />
            </label>
          </motion.li>
        ))}
      </ul>

      <div className="mt-auto pt-8">
        <Button className="w-full" onClick={start}>
          Start game
        </Button>
      </div>
    </main>
  );
}
