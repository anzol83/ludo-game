import { usePageTitle } from '../app/usePageTitle.ts';
import { roomCodeSchema, type PlayerColor } from '@ludo/shared';
import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useMusicScene } from '../audio/useMusicScene.ts';
import { useConnectionStore } from '../stores/connectionStore.ts';
import { Button } from '../components/Button.tsx';
import { colorVar } from '../game/lib/players.ts';
import type { TakenColor } from '../online/components/ColorPicker.tsx';
import { GuestSetupForm } from '../online/components/GuestSetupForm.tsx';
import { PageShell } from '../online/components/PageShell.tsx';
import { OnlineGameScreen } from '../online/screens/OnlineGameScreen.tsx';
import { LobbyScreen } from '../online/screens/LobbyScreen.tsx';
import { RoomLoading, RoomMessage } from '../online/screens/RoomMessage.tsx';
import { isRetryable, useRoom } from '../online/stores/roomStore.ts';
import { Avatar } from '../game/players/Avatar.tsx';

/** /room/:code — the invite link. Looks the room up, joins (or resumes), then shows the lobby. */
export function RoomPage() {
  const { code: rawCode = '' } = useParams();
  const parsed = roomCodeSchema.safeParse(rawCode);
  const code = parsed.success ? parsed.data : null;
  const navigate = useNavigate();

  const phase = useRoom((s) => s.phase);
  const storeCode = useRoom((s) => s.code);
  const room = useRoom((s) => s.room);
  const preview = useRoom((s) => s.preview);
  const playerId = useRoom((s) => s.playerId);
  const error = useRoom((s) => s.error);
  const seatClosed = useRoom((s) => s.seatClosed);
  const leftReason = useRoom((s) => s.leftReason);
  const { open, join, reset } = useRoom.getState();
  usePageTitle(code ? `Room ${code}` : 'Room');
  // Online pages open the game-server connection (the landing page never does).
  const connect = useConnectionStore((s) => s.connect);
  useEffect(() => connect(), [connect]);

  // Lobby loop while gathering players, game loop once playing, silence on error screens.
  useMusicScene(
    !code || phase === 'unavailable' || phase === 'left'
      ? null
      : phase === 'inRoom' && room && room.status !== 'lobby'
        ? 'game'
        : 'lobby',
  );

  useEffect(() => {
    if (!code) return;
    // Normalise lower-case links to the canonical URL.
    if (code !== rawCode) void navigate(`/room/${code}`, { replace: true });
    void open(code);
  }, [code, rawCode, open, navigate]);

  const home = () => {
    reset();
    void navigate('/');
  };
  const retry = () => code && void open(code);

  if (!code) {
    return (
      <RoomMessage
        emoji="🧐"
        title="That link looks off"
        body="Room codes are 6 letters and numbers. Check the link or ask your friend to send it again."
        onBack={home}
        actions={<Button onClick={home}>Back to home</Button>}
      />
    );
  }

  if (storeCode !== code || phase === 'idle' || phase === 'checking') return <RoomLoading label="Finding your room…" />;

  if (phase === 'unavailable') {
    const variants: Record<string, { emoji: string; title: string; body: string }> = {
      ROOM_NOT_FOUND: {
        emoji: '🫥',
        title: 'Room not found',
        body: 'This room doesn’t exist or has expired. Rooms close when everyone leaves.',
      },
      ROOM_FULL: { emoji: '🪑', title: 'This room is full', body: 'All four seats are taken. Ask the host to start a new room.' },
      ROOM_IN_PROGRESS: {
        emoji: '🎲',
        title: 'Game already started',
        body: 'This game is underway without you. Ask for a link to the next one!',
      },
    };
    // Temporary failures (offline, timeout, busy/restarting server) — the store keeps retrying too.
    const offline = error !== null && isRetryable(error.code);
    const v = offline
      ? { emoji: '📡', title: 'Can’t connect', body: error.message }
      : seatClosed && error?.code === 'ROOM_IN_PROGRESS'
        ? {
            emoji: '🔒',
            title: 'Your seat has closed',
            body: 'You had a seat in this game, but it’s no longer available — seats close when a player leaves a game in progress. The others are still playing.',
          }
        : (variants[error?.code ?? 'ROOM_NOT_FOUND'] ?? variants.ROOM_NOT_FOUND!);
    return (
      <RoomMessage
        {...v}
        onBack={home}
        actions={
          <>
            {offline && <Button onClick={retry}>Try again</Button>}
            <Button variant={offline ? 'secondary' : 'primary'} onClick={() => void navigate('/new')}>
              Create a new room
            </Button>
            {!offline && (
              <Button variant="secondary" onClick={home}>
                Back to home
              </Button>
            )}
          </>
        }
      />
    );
  }

  if (phase === 'left') {
    const replaced = leftReason === 'replaced';
    return (
      <RoomMessage
        emoji={replaced ? '🪟' : '👋'}
        title={replaced ? 'Opened in another tab' : leftReason === 'expired' ? 'This room has closed' : 'You left the room'}
        body={
          replaced
            ? 'Your seat moved to another tab or device. You can bring it back here.'
            : leftReason === 'expired'
              ? 'The room expired. Start a fresh one and send a new link.'
              : 'You were away for a while, so your seat was freed. Rejoin if there’s still space.'
        }
        onBack={home}
        actions={
          <>
            {leftReason !== 'expired' && <Button onClick={retry}>{replaced ? 'Use this tab' : 'Rejoin'}</Button>}
            <Button variant="secondary" onClick={home}>
              Back to home
            </Button>
          </>
        }
      />
    );
  }

  if ((phase === 'joinable' || phase === 'joining') && preview) {
    const taken: Partial<Record<PlayerColor, TakenColor>> = Object.fromEntries(
      preview.players.map((p) => [p.color, { avatar: p.avatar, name: p.name }]),
    );
    return (
      <PageShell onBack={home} title={`Room ${preview.code}`}>
        <h1 className="mt-2 font-display text-4xl font-semibold tracking-tight">
          Join {preview.hostName}’s game
        </h1>
        <div className="mb-6 mt-3 flex items-center gap-3">
          <div className="flex -space-x-2" aria-hidden>
            {preview.players.map((p) => (
              <span
                key={p.color}
                className="grid size-9 place-items-center rounded-full border-2 border-paper text-lg"
                style={{ background: colorVar(p.color, 'soft'), boxShadow: `inset 0 0 0 2px ${colorVar(p.color)}` }}
              >
                <Avatar id={p.avatar} className="size-[88%]" />
              </span>
            ))}
          </div>
          <p className="text-sm text-ink-soft">
            {preview.players.map((p) => p.name).join(', ')} {preview.playerCount === 1 ? 'is' : 'are'} waiting · {4 - preview.playerCount}{' '}
            {4 - preview.playerCount === 1 ? 'seat' : 'seats'} left
          </p>
        </div>
        <GuestSetupForm
          submitLabel="Join room"
          busy={phase === 'joining'}
          error={error?.message ?? null}
          taken={taken}
          onSubmit={(profile) => void join(code, profile)}
        />
      </PageShell>
    );
  }

  if (phase === 'inRoom' && room && playerId) {
    return room.status === 'lobby' ? (
      <LobbyScreen room={room} playerId={playerId} onLeft={() => void navigate('/')} />
    ) : (
      <OnlineGameScreen room={room} playerId={playerId} onExit={() => void navigate('/')} />
    );
  }

  return <RoomLoading label="Joining…" />;
}
