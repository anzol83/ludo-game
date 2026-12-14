import {
  createGame,
  currentLegalMoves,
  moveToken,
  positionFromProgress,
  rollDice,
  rollDie,
  seededRandom,
  type GameState,
  type PlayerColor,
  type TokenPosition,
} from '@ludo/shared';
import { useReducedMotion } from 'framer-motion';
import { useEffect, useState } from 'react';
import { LudoBoard } from '../../game/board/LudoBoard.tsx';
import { moveDurationMs, movePath } from '../../game/lib/paths.ts';
import { CAPTURE_MS } from '../../game/lib/timing.ts';
import type { CaptureFx, TokenMotion } from '../../game/store/localGameStore.ts';

/** A mid-game position so the preview looks lively from the first frame. */
function openingPosition(): GameState {
  const base = createGame();
  const out: Record<PlayerColor, number[]> = { red: [5, 20], green: [12], yellow: [30, 52], blue: [44] };
  const at = (p: number): TokenPosition => positionFromProgress(p);
  return {
    ...base,
    players: base.players.map((player) => ({
      color: player.color,
      tokens: player.tokens.map((t, i) => {
        const progress = out[player.color][i];
        return progress === undefined ? t : at(progress);
      }),
    })),
  };
}

/**
 * Decorative live demo: the real engine plays itself with seeded dice.
 * Static when the visitor prefers reduced motion; paused while the tab is hidden.
 */
export function BoardPreview() {
  const reduced = useReducedMotion();
  const [game, setGame] = useState(openingPosition);
  const [tokenMotion, setTokenMotion] = useState<TokenMotion | null>(null);
  const [capture, setCapture] = useState<CaptureFx | null>(null);

  useEffect(() => {
    if (reduced) return;
    const random = seededRandom(20261213);
    let current = openingPosition();
    let timer: ReturnType<typeof setTimeout>;
    let id = 0;

    const tick = () => {
      if (document.hidden) {
        timer = setTimeout(tick, 800);
        return;
      }
      if (current.turn.phase === 'finished') current = openingPosition();

      const color = current.turn.color;
      if (current.turn.phase === 'awaitingRoll') {
        const result = rollDice(current, color, rollDie(random));
        if (result.ok) current = result.state;
        setGame(current);
        timer = setTimeout(tick, 420);
        return;
      }

      const moves = currentLegalMoves(current);
      const move = moves.find((m) => m.captures.length > 0) ?? moves[Math.floor(random() * moves.length)];
      const result = move ? moveToken(current, color, move.token) : null;
      if (!move || !result?.ok) {
        timer = setTimeout(tick, 400);
        return;
      }
      const path = movePath(color, move.token, move.from, move.to);
      const durationMs = moveDurationMs(move.from, path.length);
      current = result.state;
      setTokenMotion({ id: ++id, color, token: move.token, path, durationMs });
      setCapture(
        move.captures.length > 0
          ? { id: ++id, at: path[path.length - 1]!, color, refs: move.captures, delayMs: durationMs }
          : null,
      );
      setGame(current);
      timer = setTimeout(tick, durationMs + (move.captures.length ? CAPTURE_MS : 0) + 380);
    };

    timer = setTimeout(tick, 900);
    return () => clearTimeout(timer);
  }, [reduced]);

  return (
    <div aria-hidden className="pointer-events-none">
      <LudoBoard
        game={game}
        activeColor={tokenMotion?.color ?? game.turn.color}
        interactive={false}
        motion={tokenMotion}
        capture={capture}
        onMove={() => {}}
      />
    </div>
  );
}
