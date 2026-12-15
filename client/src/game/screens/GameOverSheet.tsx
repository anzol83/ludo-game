import { PLAYER_COLORS, type EndReason, type GameState, type GameStats, type PlayerColor } from '@ludo/shared';
import { motion } from 'framer-motion';
import { useMemo } from 'react';
import { Button } from '../../components/Button.tsx';
import { colorVar } from '../lib/players.ts';
import type { SeatInfo } from './GameView.tsx';
import { Avatar } from '../players/Avatar.tsx';

export interface SummaryData {
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly players: GameStats;
}

interface SheetAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

export interface RematchVote {
  /** Colours that have voted yes. */
  voted: readonly PlayerColor[];
  /** Colours whose vote is still needed. */
  eligible: readonly PlayerColor[];
  mine: boolean;
  onToggle: () => void;
  pending: boolean;
}

interface GameOverSheetProps {
  game: GameState;
  players: readonly SeatInfo[];
  summary: SummaryData | null;
  /** Local play: a direct rematch. */
  primary?: SheetAction;
  /** Online play: everyone votes. */
  vote?: RematchVote;
  secondary: SheetAction;
  /** Online: why the game ended, when it wasn't a normal win. */
  endReason?: EndReason | null;
}

function Confetti() {
  const pieces = useMemo(
    () =>
      Array.from({ length: 42 }, (_, i) => ({
        id: i,
        left: Math.random() * 100,
        delay: Math.random() * 0.5,
        duration: 1.9 + Math.random() * 1.4,
        drift: (Math.random() - 0.5) * 120,
        spin: (Math.random() - 0.5) * 900,
        color: PLAYER_COLORS[i % PLAYER_COLORS.length]!,
        round: i % 3 === 0,
      })),
    [],
  );
  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden>
      {pieces.map((p) => (
        <motion.span
          key={p.id}
          className={`absolute top-0 h-3 w-2 ${p.round ? 'rounded-full' : 'rounded-[2px]'}`}
          style={{ left: `${p.left}%`, background: colorVar(p.color) }}
          initial={{ y: -30, x: 0, rotate: 0, opacity: 1 }}
          animate={{ y: '105vh', x: p.drift, rotate: p.spin, opacity: [1, 1, 0.8] }}
          transition={{ delay: p.delay, duration: p.duration, ease: 'easeIn' }}
        />
      ))}
    </div>
  );
}

function duration(summary: SummaryData | null): string | null {
  if (!summary?.endedAt) return null;
  const minutes = Math.round((summary.endedAt - summary.startedAt) / 60_000);
  return minutes < 1 ? 'in under a minute' : `in ${minutes} min`;
}

/** End of game: who won, how it went, and what's next. */
export function GameOverSheet({ game, players, summary, primary, vote, secondary, endReason = null }: GameOverSheetProps) {
  const winner = game.winner ? players.find((p) => p.color === game.winner) : undefined;
  const loser = endReason === 'forfeit' ? players.find((p) => p.color !== game.winner && p.presence !== 'left') : undefined;
  const color = winner?.color ?? 'green';
  const took = duration(summary);

  const rows = useMemo(() => {
    const homeOf = (c: PlayerColor) => game.players.find((p) => p.color === c)?.tokens.filter((t) => t.kind === 'home').length ?? 0;
    return players
      .map((p) => ({ ...p, home: homeOf(p.color), stats: summary?.players[p.color] }))
      .sort((a, b) => Number(b.color === game.winner) - Number(a.color === game.winner) || b.home - a.home || (b.stats?.captures ?? 0) - (a.stats?.captures ?? 0));
  }, [players, game, summary]);

  return (
    <motion.div
      className="fixed inset-0 z-30 flex items-end justify-center bg-ink/30 sm:items-center sm:p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="win-title"
    >
      {winner && <Confetti />}
      <motion.div
        className="relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-[1.75rem] bg-card px-5 pb-[max(env(safe-area-inset-bottom),1.25rem)] pt-6 shadow-card sm:rounded-[1.75rem]"
        initial={{ y: 80, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 300, damping: 30, delay: 0.1 }}
        data-testid="game-over"
      >
        <div className="flex items-center gap-4">
          <motion.div
            className="relative grid size-16 shrink-0 place-items-center rounded-full text-4xl"
            style={{ background: colorVar(color, 'soft'), boxShadow: `inset 0 0 0 3px ${colorVar(color)}` }}
            initial={{ scale: 0.5, rotate: -15 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={{ type: 'spring', stiffness: 320, damping: 12, delay: 0.25 }}
            aria-hidden
          >
            {winner ? <Avatar id={winner.avatar} className="size-[88%]" /> : '🏁'}
            {winner && (
              <motion.span
                className="absolute -top-4 text-2xl"
                initial={{ y: -12, opacity: 0, rotate: -20 }}
                animate={{ y: 0, opacity: 1, rotate: -8 }}
                transition={{ delay: 0.55, type: 'spring', stiffness: 400, damping: 14 }}
              >
                👑
              </motion.span>
            )}
          </motion.div>
          <div className="min-w-0">
            <p className="text-xs font-extrabold uppercase tracking-[0.18em]" style={{ color: colorVar(color, 'deep') }}>
              {winner ? 'Winner' : 'Game over'}
            </p>
            <h2 id="win-title" className="truncate font-display text-3xl font-semibold leading-tight">
              {winner ? (winner.you ? 'You win!' : `${winner.name} wins!`) : endReason === 'allAway' ? 'Game ended' : 'Everyone else left'}
            </h2>
            <p className="text-sm text-ink-soft" data-testid="end-reason">
              {winner
                ? endReason === 'forfeit'
                  ? `${loser?.you ? 'You were' : `${loser?.name ?? 'Your opponent'} was`} away — won by forfeit.`
                  : `All four tokens home${took ? ` ${took}` : ''}.`
                : endReason === 'allAway'
                  ? 'Everyone was away, so the game was stopped.'
                  : 'There’s no one left to play against.'}
            </p>
          </div>
        </div>

        <table className="mt-5 w-full text-sm" data-testid="summary">
          <caption className="sr-only">Game summary</caption>
          <thead>
            <tr className="text-[11px] font-extrabold uppercase tracking-wider text-ink-faint">
              <th scope="col" className="pb-2 text-left font-extrabold">Player</th>
              <th scope="col" className="pb-2 text-center font-extrabold">Home</th>
              <th scope="col" className="pb-2 text-center font-extrabold">Captures</th>
              <th scope="col" className="pb-2 text-center font-extrabold">6s</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <motion.tr
                key={row.color}
                className="border-t border-line"
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.3 + i * 0.06 }}
              >
                <th scope="row" className="py-2 text-left font-bold">
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="grid size-7 shrink-0 place-items-center rounded-full text-base"
                      style={{ background: colorVar(row.color, 'soft'), boxShadow: `inset 0 0 0 2px ${colorVar(row.color)}` }}
                      aria-hidden
                    >
                      <Avatar id={row.avatar} className="size-[88%]" />
                    </span>
                    <span className="truncate">
                      {row.name}
                      {row.you && <span className="text-ink-faint"> (you)</span>}
                    </span>
                  </span>
                </th>
                <td className="py-2 text-center font-extrabold tabular-nums">{row.home}/4</td>
                <td className="py-2 text-center tabular-nums">{row.stats?.captures ?? '–'}</td>
                <td className="py-2 text-center tabular-nums">{row.stats?.sixes ?? '–'}</td>
              </motion.tr>
            ))}
          </tbody>
        </table>

        {vote && (
          <div className="mt-5 rounded-2xl bg-paper px-4 py-3" data-testid="rematch-vote">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-extrabold">
                Rematch? <span className="font-bold text-ink-soft">{vote.voted.length} of {vote.eligible.length} in</span>
              </p>
              <div className="flex -space-x-1.5">
                {vote.eligible.map((c) => {
                  const p = players.find((x) => x.color === c);
                  const yes = vote.voted.includes(c);
                  return (
                    <motion.span
                      key={c}
                      className="relative grid size-8 place-items-center rounded-full border-2 border-paper text-base"
                      style={{ background: yes ? colorVar(c, 'soft') : 'var(--color-paper-deep)', boxShadow: yes ? `inset 0 0 0 2px ${colorVar(c)}` : undefined, opacity: yes ? 1 : 0.55 }}
                      animate={{ scale: yes ? [1.25, 1] : 1 }}
                      aria-label={`${p?.name ?? c} ${yes ? 'is in' : 'hasn’t voted'}`}
                      role="img"
                    >
                      {p && <Avatar id={p.avatar} className="size-[88%]" />}
                    </motion.span>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        <div className="mt-5 grid gap-3">
          {vote ? (
            <Button
              onClick={vote.onToggle}
              disabled={vote.pending}
              variant={vote.mine ? 'secondary' : 'primary'}
              aria-pressed={vote.mine}
            >
              {vote.mine ? `You’re in · waiting for ${vote.eligible.length - vote.voted.length} more` : 'Play again'}
            </Button>
          ) : (
            primary && (
              <Button onClick={primary.onClick} disabled={primary.disabled ?? false}>
                {primary.label}
              </Button>
            )
          )}
          <Button variant="secondary" onClick={secondary.onClick}>
            {secondary.label}
          </Button>
        </div>
        {vote?.mine && (
          <p className="mt-2 text-center text-xs text-ink-faint">Tap again to change your mind.</p>
        )}
      </motion.div>
    </motion.div>
  );
}
