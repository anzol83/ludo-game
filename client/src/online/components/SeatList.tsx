import { MAX_PLAYERS, type LobbyPlayer } from '@ludo/shared';
import { AnimatePresence, motion } from 'framer-motion';
import { COLOR_LABEL, colorVar } from '../../game/lib/players.ts';
import { Avatar } from '../../game/players/Avatar.tsx';

interface SeatListProps {
  players: readonly LobbyPlayer[];
  hostId: string;
  meId: string | null;
}

function StatusChip({ player, isHost }: { player: LobbyPlayer; isHost: boolean }) {
  if (!player.connected) {
    return (
      <span className="flex items-center gap-1.5 rounded-full bg-paper-deep px-2.5 py-1 text-xs font-extrabold text-ink-soft">
        <span className="size-1.5 animate-pulse rounded-full bg-ink-faint" aria-hidden />
        Reconnecting
      </span>
    );
  }
  if (isHost) {
    return <span className="rounded-full bg-paper-deep px-2.5 py-1 text-xs font-extrabold text-ink-soft">Host</span>;
  }
  return player.ready ? (
    <motion.span
      key="ready"
      initial={{ scale: 0.7 }}
      animate={{ scale: 1 }}
      className="flex items-center gap-1 rounded-full bg-player-green-soft px-2.5 py-1 text-xs font-extrabold text-player-green-deep"
    >
      <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={3.5} strokeLinecap="round" aria-hidden>
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
      Ready
    </motion.span>
  ) : (
    <span className="rounded-full border-2 border-dashed border-line px-2.5 py-0.5 text-xs font-extrabold text-ink-faint">Not ready</span>
  );
}

/** Everyone in the room plus friendly empty seats up to four. */
export function SeatList({ players, hostId, meId }: SeatListProps) {
  const empty = Math.max(0, MAX_PLAYERS - players.length);

  return (
    <ul className="grid gap-2" data-testid="seats">
      <AnimatePresence initial={false}>
        {players.map((player) => {
          const isHost = player.id === hostId;
          const isMe = player.id === meId;
          return (
            <motion.li
              key={player.id}
              layout
              initial={{ opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: -20 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              data-seat={player.name}
              className="flex items-center gap-3 rounded-2xl border-2 bg-card px-3 py-2.5"
              style={{ borderColor: isMe ? colorVar(player.color) : 'var(--color-line)' }}
            >
              <span className="relative shrink-0">
                <span
                  className="grid size-11 place-items-center rounded-full text-2xl"
                  style={{
                    background: colorVar(player.color, 'soft'),
                    boxShadow: `inset 0 0 0 3px ${colorVar(player.color)}`,
                    opacity: player.connected ? 1 : 0.5,
                  }}
                  aria-hidden
                >
                  <Avatar id={player.avatar} className="size-[88%]" />
                </span>
                {isHost && (
                  <span className="absolute -right-1.5 -top-2 text-base" title="Host" aria-hidden>
                    👑
                  </span>
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-extrabold leading-tight">
                  {player.name}
                  {isMe && <span className="font-bold text-ink-faint"> (you)</span>}
                </p>
                <p className="text-xs font-bold" style={{ color: colorVar(player.color, 'deep') }}>
                  {COLOR_LABEL[player.color]}
                  {isHost ? ' · Host' : ''}
                </p>
              </div>
              <StatusChip player={player} isHost={isHost} />
            </motion.li>
          );
        })}
        {Array.from({ length: empty }, (_, i) => (
          <motion.li
            key={`empty-${players.length + i}`}
            layout
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="flex items-center gap-3 rounded-2xl border-2 border-dashed border-line px-3 py-1.5 text-ink-faint"
          >
            <span className="grid size-9 place-items-center rounded-full bg-paper-deep" aria-hidden>
              <span className="flex gap-0.5">
                {[0, 1, 2].map((dot) => (
                  <motion.span
                    key={dot}
                    className="size-1.5 rounded-full bg-ink-faint"
                    animate={{ y: [0, -3, 0] }}
                    transition={{ duration: 0.9, repeat: Infinity, delay: dot * 0.15 }}
                  />
                ))}
              </span>
            </span>
            <span className="text-sm font-bold">Open seat</span>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}
