import { usePageTitle } from '../app/usePageTitle.ts';
import { useMusicScene } from '../audio/useMusicScene.ts';
import { GameScreen } from '../game/screens/GameScreen.tsx';
import { SetupScreen } from '../game/screens/SetupScreen.tsx';
import { useLocalGame } from '../game/store/localGameStore.ts';

/** Pass-and-play: setup, then the board. */
export function LocalGamePage() {
  const hasGame = useLocalGame((s) => s.game !== null);
  const players = useLocalGame((s) => s.players);
  const { start, quit } = useLocalGame.getState();
  useMusicScene(hasGame ? 'game' : 'lobby');
  usePageTitle('Pass & play');

  return hasGame ? <GameScreen onLeave={quit} /> : <SetupScreen initial={players} onStart={start} />;
}
