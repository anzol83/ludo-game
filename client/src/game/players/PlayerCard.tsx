import type { PlayerState } from '@ludo/shared';
import { AnimatePresence, motion } from 'framer-motion';
import { COLOR_LABEL, colorVar, type LocalPlayer } from '../lib/players.ts';
import { Avatar } from './Avatar.tsx';
import { ColorMark, MARK_NAME } from './marks.tsx';

/** `away`: connected but marked Away after repeated timeouts (online games). */
export type Presence = 'online' | 'offline' | 'away' | 'left';

export interface CardReaction {
  readonly id: string;
  readonly emoji: string;
}

interface PlayerCardProps {
  player: LocalPlayer;
  state: PlayerState;
  active: boolean;
  winner: boolean;
  align: 'left' | 'right';
  presence?: Presence;
  /** Show the online/offline dot (online games only). */
  showPresence?: boolean;
  you?: boolean;
  reaction?: CardReaction | null;
}

/** Compact seat card: avatar with presence, name, and how many tokens are home. */
export function PlayerCard({
  player,
  state,
  active,
  winner,
  align,
  presence = 'online',
  showPresence = false,
  you = false,
  reaction = null,
}: PlayerCardProps) {
  const homeCount = state.tokens.filter((t) => t.kind === 'home').length;
  const right = align === 'right';
  const away = presence !== 'online';

  return (
    <motion.div
      data-player={player.color}
      data-active={active || undefined}
      data-presence={presence}
      aria-current={active ? 'true' : undefined}
      className={`relative flex min-w-0 items-center gap-2 rounded-2xl border-2 bg-card px-2 py-1.5 sm:gap-2.5 sm:px-3 sm:py-2 ${right ? 'flex-row-reverse text-right' : ''}`}
      animate={{
        borderColor: active ? colorVar(player.color) : 'var(--color-line)',
        y: active ? -2 : 0,
        boxShadow: active ? `0 6px 18px -8px ${colorVar(player.color)}` : '0 0 0 rgb(0 0 0 / 0)',
      }}
      transition={{ type: 'spring', stiffness: 420, damping: 30 }}
    >
      <div className="relative shrink-0">
        <div
          className="grid size-9 place-items-center rounded-full text-xl min-[360px]:size-10 sm:size-11 sm:text-2xl"
          style={{
            background: colorVar(player.color, 'soft'),
            boxShadow: `inset 0 0 0 2px ${colorVar(player.color)}`,
            opacity: away ? 0.45 : 1,
            filter: away ? 'grayscale(0.6)' : undefined,
          }}
          aria-hidden
        >
          <Avatar id={player.avatar} className="size-[88%]" />
        </div>
        {showPresence && presence !== 'left' && (
          <span
            className={`absolute -bottom-0.5 ${right ? '-left-0.5' : '-right-0.5'} size-3 rounded-full border-2 border-card ${
              presence === 'online' ? 'bg-player-green' : presence === 'away' ? 'bg-player-yellow' : 'bg-ink-faint'
            }`}
            aria-hidden
          />
        )}
        <AnimatePresence>
          {reaction && (
            <motion.span
              key={reaction.id}
              className="pointer-events-none absolute -top-2 left-1/2 z-10 text-3xl drop-shadow-sm"
              initial={{ x: '-50%', y: 6, scale: 0.2, opacity: 0 }}
              animate={{ x: '-50%', y: -26, scale: [0.2, 1.35, 1], opacity: 1 }}
              exit={{ x: '-50%', y: -44, opacity: 0, scale: 0.9 }}
              transition={{ type: 'spring', stiffness: 420, damping: 18 }}
              aria-label={`${player.name} reacted ${reaction.emoji}`}
              role="img"
            >
              {reaction.emoji}
            </motion.span>
          )}
        </AnimatePresence>
      </div>

      <div className="min-w-0">
        <div className="truncate text-sm font-extrabold leading-tight sm:text-base">
          {winner && <span aria-label="Winner">👑 </span>}
          {/* Shape + colour, so seats never rely on colour alone (matches the tokens). */}
          <ColorMark color={player.color} fill={colorVar(player.color, 'deep')} className="mr-1.5 inline-block size-2.5 align-[0.02em]" />
          <span className="sr-only">{COLOR_LABEL[player.color]} {MARK_NAME[player.color]}: </span>
          {player.name}
        </div>
        {away ? (
          <div className="mt-0.5 text-[11px] font-extrabold uppercase tracking-wide text-ink-faint">
            {presence === 'left' ? 'Left the game' : presence === 'away' ? 'Away' : 'Reconnecting…'}
          </div>
        ) : (
          <div className={`mt-1 flex items-center gap-1 ${right ? 'flex-row-reverse' : ''}`}>
            {/* "You" lives on this line so long names never get cut off by it. */}
            {you && (
              <span
                className="rounded-full px-1.5 text-[10px] font-extrabold uppercase leading-4 tracking-wide text-card"
                style={{ background: colorVar(player.color, 'deep') }}
              >
                You
              </span>
            )}
            <span className="flex gap-1" aria-label={`${homeCount} of 4 tokens home`} role="img">
            {state.tokens.map((token, i) => (
              <span
                key={i}
                className="size-2 rounded-full"
                style={{
                  background: token.kind === 'home' ? colorVar(player.color) : 'transparent',
                  boxShadow: `inset 0 0 0 1.5px ${colorVar(player.color)}`,
                }}
              />
            ))}
            </span>
          </div>
        )}
      </div>
    </motion.div>
  );
}
