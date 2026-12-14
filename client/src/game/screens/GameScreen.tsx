import { useLocalGame } from '../store/localGameStore.ts';
import { GameOverSheet } from './GameOverSheet.tsx';
import { GameView } from './GameView.tsx';

/** Pass-and-play: the shared GameView driven by the local controller. */
export function GameScreen({ onLeave }: { onLeave: () => void }) {
  const game = useLocalGame((s) => s.game);
  const players = useLocalGame((s) => s.players);
  const busy = useLocalGame((s) => s.busy);
  const dice = useLocalGame((s) => s.dice);
  const tokenMotion = useLocalGame((s) => s.motion);
  const capture = useLocalGame((s) => s.capture);
  const notice = useLocalGame((s) => s.notice);
  const summary = useLocalGame((s) => s.summary);
  const { roll, move, rematch } = useLocalGame.getState();

  if (!game) return null;

  return (
    <GameView
      game={game}
      subtitle={`Pass & play · ${players.length} players`}
      players={players}
      busy={busy}
      dice={dice}
      motion={tokenMotion}
      capture={capture}
      notice={notice}
      myColor={null}
      onRoll={roll}
      onMove={move}
      onLeave={onLeave}
      leaveConfirm={{ title: 'Leave this game?', body: 'The current game will be lost.' }}
      endOverlay={
        <GameOverSheet
          game={game}
          players={players}
          summary={summary}
          primary={{ label: 'Rematch', onClick: rematch }}
          secondary={{ label: 'New players', onClick: onLeave }}
        />
      }
    />
  );
}
