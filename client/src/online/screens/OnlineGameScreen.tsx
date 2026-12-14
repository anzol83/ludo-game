import type { PlayerColor, RoomSnapshot } from '@ludo/shared';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../game/screens/ConfirmDialog.tsx';
import { GameOverSheet } from '../../game/screens/GameOverSheet.tsx';
import { GameView, type SeatInfo } from '../../game/screens/GameView.tsx';
import { useMusicScene } from '../../audio/useMusicScene.ts';
import { useConnectionStore } from '../../stores/connectionStore.ts';
import { ReactionButton } from '../components/ReactionButton.tsx';
import { useOnlineGame } from '../stores/onlineGameStore.ts';
import { useReactions } from '../stores/reactionStore.ts';
import { useRoom } from '../stores/roomStore.ts';
import { useTurnClock } from '../stores/turnClockStore.ts';

interface OnlineGameScreenProps {
  room: RoomSnapshot;
  playerId: string;
  onExit: () => void;
}

/** A live online game: the shared GameView driven by server state. */
export function OnlineGameScreen({ room, playerId, onExit }: OnlineGameScreenProps) {
  const game = useOnlineGame((s) => s.game);
  const busy = useOnlineGame((s) => s.busy);
  const dice = useOnlineGame((s) => s.dice);
  const tokenMotion = useOnlineGame((s) => s.motion);
  const capture = useOnlineGame((s) => s.capture);
  const notice = useOnlineGame((s) => s.notice);
  // Actions are stable functions; reading them via getState avoids effect loops.
  const { setContext, sync, roll, move } = useOnlineGame.getState();
  const reactions = useReactions((s) => s.byPlayer);
  const pending = useRoom((s) => s.pending);
  const { leave, voteRematch, back, claimForfeit } = useRoom.getState();
  const connection = useConnectionStore((s) => s.status);
  const clock = useTurnClock((s) => s.clock);
  const forfeitAt = useForfeitTime(room);
  const [confirmForfeit, setConfirmForfeit] = useState(false);

  useMusicScene('game');

  const me = room.players.find((p) => p.id === playerId);
  const myColor = me?.color ?? null;

  const names = useMemo(
    () => Object.fromEntries(room.players.map((p) => [p.color, p.name])) as Partial<Record<PlayerColor, string>>,
    [room.players],
  );

  useEffect(() => setContext(myColor, names), [myColor, names, setContext]);

  // Every authoritative snapshot (first load, reconnect catch-up, rematch) flows through sync.
  useEffect(() => {
    if (room.game) sync(room.round, room.game);
  }, [room.round, room.game, sync]);

  useEffect(
    () => () => {
      useOnlineGame.getState().reset();
      useReactions.getState().clear();
    },
    [],
  );

  if (!game || !me) return null;

  const seats: SeatInfo[] = room.players.map((p) => ({
    color: p.color,
    name: p.name,
    avatar: p.avatar,
    you: p.id === playerId,
    presence: p.left ? 'left' : !p.connected ? 'offline' : p.away ? 'away' : 'online',
    reaction: reactions[p.id] ?? null,
  }));

  const offline = connection !== 'connected';
  const current = room.players.find((p) => p.color === game.turn.color);
  const waitingText = offline
    ? 'Connection lost — reconnecting…'
    : current && !current.left && game.turn.phase !== 'finished' && current.id !== playerId
      ? current.away
        ? `${current.name} is away — their turn will be skipped`
        : !current.connected
          ? `${current.name} is offline — their turn will be skipped soon`
          : null
      : null;

  const playing = room.status === 'playing';
  const awayOpponent = room.forfeit ? room.players.find((p) => p.id === room.forfeit!.awayPlayerId) : undefined;
  const canOfferForfeit = playing && awayOpponent !== undefined && awayOpponent.id !== playerId && !me.away;
  const actions = (
    <>
      {playing && me.away && (
        <div className="mx-auto mt-2 flex w-full max-w-sm flex-col items-center gap-2 rounded-2xl border-2 border-player-yellow bg-player-yellow-soft px-4 py-3 text-center" data-testid="away-banner">
          <p className="text-sm font-bold">You missed a few turns, so you’re marked Away and your turns are being skipped.</p>
          <Button onClick={() => void back()} disabled={pending !== null}>
            I’m back
          </Button>
        </div>
      )}
      {canOfferForfeit && awayOpponent && (
        <div className="mx-auto mt-2 flex w-full max-w-sm flex-col items-center gap-1 text-center" data-testid="forfeit-offer">
          {forfeitAt.ready ? (
            <Button variant="secondary" onClick={() => setConfirmForfeit(true)} disabled={pending !== null}>
              End game — you win
            </Button>
          ) : (
            <p className="text-xs font-bold text-ink-soft">
              {awayOpponent.name} is away. If they don’t come back, you can end the game in {forfeitAt.label}.
            </p>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirmForfeit && canOfferForfeit}
        title="End the game?"
        body={`${awayOpponent?.name ?? 'Your opponent'} has been away for a while. You’ll win by forfeit.`}
        confirmLabel="End game"
        cancelLabel="Keep waiting"
        onConfirm={() => {
          setConfirmForfeit(false);
          void claimForfeit();
        }}
        onCancel={() => setConfirmForfeit(false)}
      />
    </>
  );

  const active = room.players.filter((p) => !p.left);
  const exit = () => void leave().then(onExit);
  const votedIds = new Set(room.rematchVotes);
  // A vote is needed from everyone still connected; offline voters still count as "in".
  const eligible = active.filter((p) => p.connected || votedIds.has(p.id)).map((p) => p.color);
  const voted = active.filter((p) => votedIds.has(p.id)).map((p) => p.color);
  const iVoted = votedIds.has(playerId);

  return (
    <GameView
      game={game}
      subtitle={`${room.code} · Round ${room.round}`}
      headerExtra={<ReactionButton />}
      showPresence
      players={seats}
      // While offline, hold input: nothing we send would be accepted anyway.
      busy={offline ? (busy ?? 'notice') : busy}
      dice={dice}
      motion={tokenMotion}
      capture={capture}
      notice={notice}
      myColor={myColor}
      waitingText={waitingText}
      onRoll={roll}
      onMove={move}
      onLeave={exit}
      leaveConfirm={{
        title: 'Leave this game?',
        body: `You’ll give up your seat. ${active.length > 2 ? 'The others keep playing without you.' : 'With you gone, the game ends.'}`,
      }}
      ended={room.status === 'finished'}
      clock={clock}
      actions={actions}
      endOverlay={
        <GameOverSheet
          game={game}
          players={seats}
          summary={room.summary}
          {...(active.length >= 2
            ? {
                vote: {
                  voted,
                  eligible,
                  mine: iVoted,
                  pending: pending !== null,
                  onToggle: () => void voteRematch(!iVoted),
                },
              }
            : {})}
          secondary={{ label: 'Leave room', onClick: exit }}
          endReason={room.endReason}
        />
      }
    />
  );
}

/**
 * When a forfeit becomes available, counted down locally from the server's
 * "available in N ms" (the server re-checks when it's claimed).
 */
function useForfeitTime(room: RoomSnapshot): { ready: boolean; label: string } {
  const inMs = room.forfeit?.availableInMs ?? null;
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => setAt(inMs === null ? null : performance.now() + inMs), [inMs, room.forfeit?.awayPlayerId]);
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (at === null) return;
    setNow(performance.now()); // don't count from a stale render
    const id = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(id);
  }, [at]);
  if (at === null) return { ready: false, label: '' };
  const left = Math.max(0, Math.ceil((at - now) / 1000));
  return { ready: left === 0, label: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` };
}
