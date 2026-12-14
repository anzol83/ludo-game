import { MIN_PLAYERS, type PlayerColor, type RoomSnapshot } from '@ludo/shared';
import { AnimatePresence, motion } from 'framer-motion';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../game/screens/ConfirmDialog.tsx';
import { useConnectionStore } from '../../stores/connectionStore.ts';
import { ColorPicker, type TakenColor } from '../components/ColorPicker.tsx';
import { InviteCard, RoomCodeTiles } from '../components/InviteCard.tsx';
import { PageShell } from '../components/PageShell.tsx';
import { SeatList } from '../components/SeatList.tsx';
import { useRoom } from '../stores/roomStore.ts';

interface LobbyScreenProps {
  room: RoomSnapshot;
  playerId: string;
  onLeft: () => void;
}

export function LobbyScreen({ room, playerId, onLeft }: LobbyScreenProps) {
  const pending = useRoom((s) => s.pending);
  const toast = useRoom((s) => s.toast);
  const { setColor, setReady, start, leave } = useRoom.getState();
  const connection = useConnectionStore((s) => s.status);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [visibleToast, setVisibleToast] = useState<string | null>(null);

  useEffect(() => {
    if (!toast) return;
    setVisibleToast(toast.text);
    const id = setTimeout(() => setVisibleToast(null), 3000);
    return () => clearTimeout(id);
  }, [toast]);

  const me = room.players.find((p) => p.id === playerId);
  const isHost = room.hostId === playerId;
  const others = room.players.filter((p) => p.id !== room.hostId);
  const notReady = others.filter((p) => !p.ready);
  const enoughPlayers = room.players.length >= MIN_PLAYERS;
  const canStart = isHost && enoughPlayers && notReady.length === 0;
  const offline = connection !== 'connected';

  const taken: Partial<Record<PlayerColor, TakenColor>> = Object.fromEntries(
    room.players.filter((p) => p.id !== playerId).map((p) => [p.color, { avatar: p.avatar, name: p.name }]),
  );

  const hint = !enoughPlayers
    ? 'Send the link to at least one friend to start.'
    : notReady.length > 0
      ? `Waiting for ${notReady.map((p) => p.name).join(', ')} to get ready…`
      : isHost
        ? 'Everyone’s ready. Start when you like!'
        : 'Everyone’s ready. Waiting for the host to start…';

  const closeConfirm = useCallback(() => setConfirmLeave(false), []);

  if (!me) return null;

  return (
    <PageShell
      onBack={() => setConfirmLeave(true)}
      backLabel="Leave room"
      title="Private room"
      right={
        <span
          className={`flex items-center gap-1.5 text-xs font-extrabold ${offline ? 'text-player-red-deep' : 'text-ink-faint'}`}
          role="status"
          aria-label={offline ? 'Reconnecting' : 'Connected'}
        >
          <span className={`size-2 rounded-full ${offline ? 'animate-pulse bg-player-red' : 'bg-player-green'}`} />
        </span>
      }
    >
      <section className="pt-2 text-center">
        <RoomCodeTiles code={room.code} />
        <p className="mt-3 text-sm text-ink-soft">Friends can join with this code or the link below.</p>
      </section>

      <section className="mt-4">
        <InviteCard code={room.code} />
      </section>

      <section className="mt-6" aria-labelledby="players-heading">
        <div className="mb-2 flex items-baseline justify-between px-1">
          <h2 id="players-heading" className="text-sm font-extrabold uppercase tracking-wider text-ink-soft">
            Players
          </h2>
          <span className="text-sm font-extrabold tabular-nums text-ink-faint" data-testid="player-count">
            {room.players.length}/4
          </span>
        </div>
        <SeatList players={room.players} hostId={room.hostId} meId={playerId} />
        {room.players.length === 1 && (
          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="mt-3 text-center text-sm text-ink-soft"
          >
            It’s quiet so far. Share the link and friends will pop in as they join.
          </motion.p>
        )}
      </section>

      <section className="mt-6" aria-labelledby="color-heading">
        <h2 id="color-heading" className="mb-2 px-1 text-sm font-extrabold uppercase tracking-wider text-ink-soft">
          Your colour
        </h2>
        <ColorPicker
          value={me.color}
          onChange={(color) => void setColor(color)}
          taken={taken}
          disabled={pending !== null}
          label="Your colour"
        />
      </section>

      <div className="sticky bottom-0 mt-auto bg-gradient-to-t from-paper from-75% to-transparent pb-[max(env(safe-area-inset-bottom),0.75rem)] pt-8">
        <AnimatePresence>
          {visibleToast && (
            <motion.p
              role="alert"
              initial={{ y: 8, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 8, opacity: 0 }}
              className="mb-3 rounded-2xl bg-ink px-4 py-3 text-center text-sm font-bold text-paper"
            >
              {visibleToast}
            </motion.p>
          )}
        </AnimatePresence>
        <p className="mb-3 text-center text-sm font-semibold text-ink-soft" role="status" data-testid="lobby-hint">
          {hint}
        </p>
        {isHost ? (
          <Button className="w-full" disabled={!canStart || pending !== null || offline} onClick={() => void start()}>
            {pending === 'start' ? 'Starting…' : 'Start game'}
          </Button>
        ) : (
          <Button
            className="w-full"
            variant={me.ready ? 'secondary' : 'primary'}
            disabled={pending !== null || offline}
            onClick={() => void setReady(!me.ready)}
            aria-pressed={me.ready}
          >
            {me.ready ? 'Ready ✓  ·  tap to undo' : 'I’m ready'}
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={confirmLeave}
        title="Leave this room?"
        body={isHost && room.players.length > 1 ? 'Someone else will become the host.' : 'You can rejoin with the link while the room is open.'}
        confirmLabel="Leave"
        cancelLabel="Stay"
        onConfirm={() => {
          setConfirmLeave(false);
          void leave().then(onLeft);
        }}
        onCancel={closeConfirm}
      />
    </PageShell>
  );
}
