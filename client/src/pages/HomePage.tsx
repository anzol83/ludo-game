import { motion } from 'framer-motion';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMusicScene } from '../audio/useMusicScene.ts';
import { Button } from '../components/Button.tsx';
import { LudoMark } from '../components/LudoMark.tsx';
import { colorVar } from '../game/lib/players.ts';
import { BoardPreview } from '../online/components/BoardPreview.tsx';
import { JoinRoomSheet } from '../online/components/JoinRoomSheet.tsx';

const rise = (delay: number) => ({
  initial: { y: 14, opacity: 0 },
  animate: { y: 0, opacity: 1 },
  transition: { delay, duration: 0.55, ease: [0.22, 1, 0.36, 1] as const },
});

/** Small die face used as step numbers. */
function DieFace({ value, color }: { value: 1 | 2 | 3; color: 'red' | 'green' | 'yellow' }) {
  const pips: Record<1 | 2 | 3, [number, number][]> = {
    1: [[1, 1]],
    2: [[0, 0], [2, 2]],
    3: [[0, 0], [1, 1], [2, 2]],
  };
  return (
    <svg viewBox="0 0 30 30" className="size-12 shrink-0" aria-hidden>
      <rect x="1.5" y="1.5" width="27" height="27" rx="7" fill="var(--color-card)" stroke={colorVar(color)} strokeWidth="2.5" />
      {pips[value].map(([x, y]) => (
        <circle key={`${x}${y}`} cx={8 + x * 7} cy={8 + y * 7} r="2.6" fill="var(--color-ink)" />
      ))}
    </svg>
  );
}

function Step({ value, color, title, children }: { value: 1 | 2 | 3; color: 'red' | 'green' | 'yellow'; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-4">
      <DieFace value={value} color={color} />
      <div>
        <h3 className="font-display text-xl font-semibold">{title}</h3>
        <p className="mt-0.5 text-ink-soft">{children}</p>
      </div>
    </li>
  );
}

/** A strip of track squares with a star — the board's own vocabulary as a divider. */
function TrackDivider() {
  return (
    <div className="flex justify-center gap-1 py-2" aria-hidden>
      {Array.from({ length: 13 }, (_, i) => (
        <span
          key={i}
          className="grid size-4 place-items-center rounded-[4px] border border-line bg-card text-[9px] text-ink-faint"
          style={i === 6 ? { background: colorVar('yellow'), borderColor: colorVar('yellow'), color: 'white' } : undefined}
        >
          {i === 6 || i === 1 || i === 11 ? '★' : ''}
        </span>
      ))}
    </div>
  );
}

export function HomePage() {
  const navigate = useNavigate();
  const [joinOpen, setJoinOpen] = useState(false);
  useMusicScene(null); // the landing page stays quiet

  return (
    <div className="relative min-h-dvh overflow-x-hidden">
      {/* Corner washes echo the four yards. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-0 opacity-60">
        <div className="absolute -left-24 -top-24 size-72 rounded-full blur-3xl" style={{ background: colorVar('red', 'soft') }} />
        <div className="absolute -right-24 top-40 size-72 rounded-full blur-3xl" style={{ background: colorVar('green', 'soft') }} />
        <div className="absolute -left-20 top-[38rem] size-64 rounded-full blur-3xl" style={{ background: colorVar('blue', 'soft') }} />
      </div>

      <div className="relative mx-auto max-w-6xl px-5 pb-10 pt-[max(env(safe-area-inset-top),0.75rem)] sm:px-8">
        <header className="flex h-14 items-center justify-between">
          <Link to="/" className="flex items-center gap-2" aria-label="Ludo Social home">
            <LudoMark size={32} />
            <span className="whitespace-nowrap font-display text-xl font-semibold tracking-tight">Ludo Social</span>
          </Link>
          <Link
            to="/play"
            aria-label="Play on one device"
            className="whitespace-nowrap rounded-full px-3 py-2 text-sm font-bold text-ink-soft transition-colors hover:bg-paper-deep hover:text-ink"
          >
            <span className="min-[380px]:hidden">Pass & play</span>
            <span className="hidden min-[380px]:inline">Play on one device</span>
          </Link>
        </header>
        <main>

        <section className="grid items-center gap-8 pt-6 lg:grid-cols-[1.05fr_1fr] lg:gap-14 lg:pt-12">
          <div>
            <motion.p {...rise(0)} className="inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-line bg-card px-3 py-1 text-sm font-bold text-ink-soft">
              <span className="flex gap-0.5" aria-hidden>
                {(['red', 'green', 'yellow', 'blue'] as const).map((c) => (
                  <span key={c} className="size-2 rounded-full" style={{ background: colorVar(c) }} />
                ))}
              </span>
              Free · 2–4 players · No sign-up
            </motion.p>

            <motion.h1 {...rise(0.06)} className="mt-4 font-display text-[2.9rem] font-semibold leading-[1.02] tracking-tight sm:text-6xl lg:text-7xl">
              Ludo night,
              <br />
              <span className="italic" style={{ color: colorVar('red', 'deep') }}>
                wherever
              </span>{' '}
              your friends are.
            </motion.h1>

            <motion.p {...rise(0.12)} className="mt-4 max-w-md text-lg text-ink-soft">
              Make a private room, drop the link in the group chat, and play classic Ludo together in the browser.
              Nothing to download and no accounts.
            </motion.p>

            <motion.div {...rise(0.18)} className="mt-7 flex flex-col gap-3 sm:flex-row">
              <Button className="h-14 px-8 text-lg" onClick={() => void navigate('/new')}>
                Play with Friends
              </Button>
              <Button variant="secondary" className="h-14 px-8 text-lg" onClick={() => setJoinOpen(true)}>
                Join a Room
              </Button>
            </motion.div>
          </div>

          <motion.div
            initial={{ y: 24, rotate: -1, opacity: 0 }}
            animate={{ y: 0, rotate: -3, opacity: 1 }}
            transition={{ delay: 0.15, type: 'spring', stiffness: 120, damping: 18 }}
            className="relative mx-auto w-full max-w-[26rem] lg:max-w-[32rem]"
          >
            <div className="rounded-[1.6rem] bg-card p-2.5 shadow-[0_30px_60px_-25px_rgb(42_34_28/0.45),0_2px_0_rgb(42_34_28/0.06)] ring-1 ring-line sm:p-3">
              <BoardPreview />
            </div>
            <span className="absolute -bottom-3 right-6 flex items-center gap-1.5 rounded-full bg-ink px-3 py-1.5 text-xs font-extrabold text-paper shadow-card">
              <span className="size-1.5 animate-pulse rounded-full bg-player-green" aria-hidden />
              Live demo
            </span>
          </motion.div>
        </section>

        <div className="mt-14">
          <TrackDivider />
        </div>

        <section className="mx-auto mt-8 max-w-3xl" aria-labelledby="how-heading">
          <h2 id="how-heading" className="text-center font-display text-3xl font-semibold tracking-tight sm:text-4xl">
            Rolling in three moves
          </h2>
          <ol className="mt-8 grid gap-7 sm:grid-cols-3 sm:gap-6">
            <Step value={1} color="red" title="Make a room">
              Pick a name, an avatar and your colour. That’s the whole sign-up.
            </Step>
            <Step value={2} color="green" title="Share the link">
              Send it anywhere. Friends tap it and land straight in your lobby.
            </Step>
            <Step value={3} color="yellow" title="Roll the dice">
              When everyone’s ready, the host starts. Classic rules, any phone.
            </Step>
          </ol>
        </section>

        <section className="mx-auto mt-14 max-w-xl rounded-[1.75rem] border-2 border-ink bg-card p-6 text-center shadow-[0_5px_0_var(--color-ink)] sm:p-8">
          <h2 className="font-display text-3xl font-semibold tracking-tight">Got a group chat? You’ve got a game.</h2>
          <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
            <Button onClick={() => void navigate('/new')}>Play with Friends</Button>
            <Button variant="secondary" onClick={() => setJoinOpen(true)}>
              I have a code
            </Button>
          </div>
        </section>
        </main>

        <footer className="mt-12 text-center text-sm text-ink-faint">
          Ludo Social · Made for game nights ·{' '}
          <Link to="/play" className="font-bold underline underline-offset-4 hover:text-ink">
            Pass-and-play on one device
          </Link>
        </footer>
      </div>

      <JoinRoomSheet open={joinOpen} onClose={() => setJoinOpen(false)} onJoin={(code) => void navigate(`/room/${code}`)} />
    </div>
  );
}
