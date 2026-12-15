import { motion } from 'framer-motion';
import { useState } from 'react';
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

type RuleIcon = 'six' | 'capture' | 'star' | 'home' | 'stack' | 'win';

/** Rule glyphs drawn in the board's own vocabulary: die pips, tokens, stars, the home triangle. */
function RuleGlyph({ icon }: { icon: RuleIcon }) {
  const token = (cx: number, cy: number, color: 'red' | 'green' | 'yellow' | 'blue') => (
    <g key={`${cx}${cy}`}>
      <circle cx={cx} cy={cy + 0.6} r={5.2} fill={colorVar(color, 'deep')} />
      <circle cx={cx} cy={cy} r={4.8} fill={colorVar(color)} stroke="white" strokeWidth={0.9} />
    </g>
  );
  return (
    <svg viewBox="0 0 30 30" className="size-9 shrink-0" aria-hidden>
      {icon === 'six' && (
        <>
          <rect x="2" y="2" width="26" height="26" rx="6.5" fill="var(--color-card)" stroke="var(--color-ink)" strokeWidth="1.8" />
          {[8, 15, 22].flatMap((y) => [10, 20].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="2.4" fill={colorVar('red', 'deep')} />))}
        </>
      )}
      {icon === 'capture' && (
        <>
          {token(19, 18, 'green')}
          {token(11, 11, 'red')}
          <path d="M21 5 l3 -2.5 M24.5 9 l3.5 -0.5 M17 4.5 l0 -3" stroke="var(--color-ink)" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {icon === 'star' && (
        <>
          <rect x="3" y="3" width="24" height="24" rx="5" fill={colorVar('yellow')} />
          <path d="M15 7.5 L17.1 12.6 L22.6 13 L18.4 16.5 L19.7 21.9 L15 19 L10.3 21.9 L11.6 16.5 L7.4 13 L12.9 12.6 Z" fill="white" />
        </>
      )}
      {icon === 'home' && (
        <>
          <path d="M3 3 L15 15 L3 27 Z" fill={colorVar('red')} />
          <path d="M3 3 L27 3 L15 15 Z" fill={colorVar('green')} />
          <path d="M27 3 L27 27 L15 15 Z" fill={colorVar('yellow')} />
          <path d="M3 27 L15 15 L27 27 Z" fill={colorVar('blue')} />
          <circle cx="15" cy="15" r="2.6" fill="var(--color-card)" />
        </>
      )}
      {icon === 'stack' && (
        <>
          {token(10, 18, 'blue')}
          {token(17, 18, 'blue')}
          <path d="M4 9 H24 M20 5 L25 9 L20 13" fill="none" stroke="var(--color-ink)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {icon === 'win' && (
        <>
          {token(8, 22, 'yellow')}
          {token(15, 22, 'yellow')}
          {token(22, 22, 'yellow')}
          <path d="M6 12 L8.5 5 L12.5 9.5 L15 4 L17.5 9.5 L21.5 5 L24 12 Z" fill={colorVar('yellow', 'deep')} stroke="var(--color-ink)" strokeWidth="1.3" strokeLinejoin="round" />
        </>
      )}
    </svg>
  );
}

const HOUSE_RULES: readonly { icon: RuleIcon; title: string; text: string }[] = [
  { icon: 'six', title: 'Sixes', text: 'Roll a 6 to bring a token out. Every 6 rolls again; three in a row and the turn is lost.' },
  { icon: 'capture', title: 'Captures', text: 'Land on a rival to send them back to their yard, and take another roll.' },
  { icon: 'star', title: 'Safe squares', text: 'Stars and start squares are safe. Any colours can share them.' },
  { icon: 'stack', title: 'No blockades', text: 'Stacks never block the way. Land on a rival stack and it all goes home.' },
  { icon: 'home', title: 'Home', text: 'Your lane is yours alone. Reach home with the exact roll, then roll again.' },
  { icon: 'win', title: 'Winning', text: 'First to bring all four tokens home wins. One bonus roll per move, however you earn it.' },
];

/** The rules as a printed card from the box lid: what you'll actually play, before you play it. */
function HouseRules() {
  return (
    <section
      className="mx-auto mt-8 max-w-3xl rounded-[1.25rem] border-2 border-ink bg-card px-5 pb-3 pt-5 shadow-[0_4px_0_var(--color-ink)] sm:px-8 sm:pt-7"
      aria-labelledby="rules-heading"
    >
      <div className="flex flex-col gap-1 border-b-2 border-ink pb-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
        <h2 id="rules-heading" className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">
          House rules
        </h2>
        <span className="text-[11px] font-extrabold uppercase tracking-[0.12em] text-ink-soft">Classic Ludo · 2–4 players</span>
      </div>
      <dl className="grid sm:grid-cols-2 sm:gap-x-8">
        {HOUSE_RULES.map((rule) => (
          <div key={rule.title} className="flex gap-3.5 border-b border-dashed border-line py-3.5 last:border-b-0 sm:[&:nth-last-child(2)]:border-b-0">
            <RuleGlyph icon={rule.icon} />
            <div>
              <dt className="text-sm font-extrabold uppercase tracking-wide">{rule.title}</dt>
              <dd className="mt-0.5 text-[15px] leading-snug text-ink-soft">{rule.text}</dd>
            </div>
          </div>
        ))}
      </dl>
    </section>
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

        <HouseRules />

        <section className="mx-auto mt-14 flex max-w-3xl flex-col items-center gap-5 text-center sm:flex-row sm:justify-between sm:text-left" aria-labelledby="cta-heading">
          <div>
            <h2 id="cta-heading" className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
              Your move.
            </h2>
            <p className="mt-1 text-ink-soft">Make a room, share the link and you’re rolling within a minute.</p>
          </div>
          <div className="flex w-full shrink-0 flex-col gap-3 sm:w-auto sm:flex-row">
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
