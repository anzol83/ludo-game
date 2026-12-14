/**
 * Local (same-device) game controller.
 *
 * The engine in @ludo/shared owns every rule. This store only:
 *   • asks the engine to roll / move and keeps the resulting GameState,
 *   • sequences the UI around it (dice animation → result → token animation),
 *   • holds an input lock (`busy`) for exactly as long as each animation runs,
 *     so double taps and taps mid-animation are ignored.
 *
 * Later, online play swaps the engine calls for server messages; the board
 * components stay the same because they only read `game`, `motion`, `capture`.
 */
import {
  applyEventsToStats,
  currentLegalMoves,
  createGame,
  emptyStats,
  moveToken,
  rollDice,
  rollDie,
  type GameEvent,
  type GameState,
  type GameStats,
  type PlayerColor,
  type TokenPosition,
  type TokenRef,
} from '@ludo/shared';
import { create } from 'zustand';
import type { Point } from '../lib/geometry.ts';
import { moveDurationMs, movePath } from '../lib/paths.ts';
import { COLOR_LABEL, type LocalPlayer } from '../lib/players.ts';
import { cryptoRandom } from '../lib/random.ts';
import { sound } from '../../audio/index.ts';
import {
  AUTO_MOVE_DELAY_MS,
  CAPTURE_MS,
  NOTICE_MS,
  ROLL_MS,
  SETTLE_MS,
  STEP_MS,
  TOAST_MS,
} from '../lib/timing.ts';

export type Busy = 'rolling' | 'moving' | 'notice' | null;

export interface TokenMotion {
  readonly id: number;
  readonly color: PlayerColor;
  readonly token: number;
  readonly path: readonly Point[];
  readonly durationMs: number;
}

export interface CaptureFx {
  readonly id: number;
  readonly at: Point;
  readonly color: PlayerColor;
  readonly refs: readonly TokenRef[];
  readonly delayMs: number;
}

export interface Notice {
  readonly id: number;
  readonly text: string;
  readonly tone: 'info' | 'warn' | 'good';
}

export interface LocalSummary {
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly players: GameStats;
}

export interface DiceState {
  readonly value: number | null;
  readonly rolling: boolean;
  readonly rollId: number;
}

interface LocalGameStore {
  players: readonly LocalPlayer[];
  game: GameState | null;
  busy: Busy;
  dice: DiceState;
  motion: TokenMotion | null;
  capture: CaptureFx | null;
  notice: Notice | null;
  summary: LocalSummary | null;
  /** Test/dev hook: values used for the next rolls instead of random ones. */
  forcedDice: readonly number[];

  start: (players: readonly LocalPlayer[]) => void;
  rematch: () => void;
  quit: () => void;
  roll: () => void;
  move: (token: number) => void;
  queueDice: (...values: number[]) => void;
}

// ── Timers: every scheduled step is tied to a "generation" so quitting or
//    restarting cancels anything still pending from the previous game.
let generation = 0;
const timers = new Set<ReturnType<typeof setTimeout>>();
let nextId = 1;

function later(fn: () => void, ms: number): void {
  const gen = generation;
  const id = setTimeout(() => {
    timers.delete(id);
    if (gen === generation) fn();
  }, ms);
  timers.add(id);
}

function cancelPending(): void {
  generation += 1;
  for (const id of timers) clearTimeout(id);
  timers.clear();
}

function samePosition(a: TokenPosition, b: TokenPosition): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function has(events: readonly GameEvent[], type: GameEvent['type']): boolean {
  return events.some((event) => event.type === type);
}

const initialDice: DiceState = { value: null, rolling: false, rollId: 0 };

function record(summary: LocalSummary | null, events: readonly GameEvent[]): LocalSummary | null {
  if (!summary) return null;
  return {
    ...summary,
    players: applyEventsToStats(summary.players, events),
    endedAt: events.some((e) => e.type === 'gameWon') ? Date.now() : summary.endedAt,
  };
}

export const useLocalGame = create<LocalGameStore>()((set, get) => {
  const nameOf = (color: PlayerColor): string =>
    get().players.find((p) => p.color === color)?.name ?? COLOR_LABEL[color];

  const toast = (text: string, tone: Notice['tone']): void => {
    const id = nextId++;
    set({ notice: { id, text, tone } });
    later(() => {
      if (get().notice?.id === id) set({ notice: null });
    }, TOAST_MS);
  };

  /** Executes a move. Callers guarantee nothing else is animating. */
  const performMove = (token: number): void => {
    const { game } = get();
    if (!game) return;
    const color = game.turn.color;
    const move = currentLegalMoves(game).find((candidate) => candidate.token === token);
    const result = moveToken(game, color, token);
    if (!move || !result.ok) {
      set({ busy: null });
      return;
    }

    const path = movePath(color, token, move.from, move.to);
    const durationMs = moveDurationMs(move.from, path.length);
    const capture: CaptureFx | null =
      move.captures.length > 0
        ? { id: nextId++, at: path[path.length - 1]!, color, refs: move.captures, delayMs: durationMs }
        : null;

    set((s) => ({
      game: result.state,
      busy: 'moving',
      motion: { id: nextId++, color, token, path, durationMs },
      capture,
      notice: null,
      summary: record(s.summary, result.events),
    }));

    sound.move(move.from, move.to, STEP_MS, durationMs, capture !== null);

    const total = durationMs + (capture ? CAPTURE_MS : 0) + SETTLE_MS;
    later(() => {
      set({ busy: null, motion: null, capture: null });
      const { events } = result;
      if (has(events, 'gameWon')) {
        sound.win();
        return;
      }
      const again = has(events, 'extraTurn') ? ' Roll again!' : '';
      if (capture) {
        const victims = [...new Set(capture.refs.map((ref) => nameOf(ref.color)))].join(' & ');
        toast(`${nameOf(color)} captured ${victims}!${again}`, 'good');
      } else if (move.to.kind === 'home') {
        toast(`A token made it home!${again}`, 'good');
      } else if (again) {
        toast(`Rolled a 6 —${again.toLowerCase()}`, 'good');
      }
    }, total);
  };

  return {
    players: [],
    game: null,
    busy: null,
    dice: initialDice,
    motion: null,
    capture: null,
    notice: null,
    summary: null,
    forcedDice: [],

    start: (players) => {
      cancelPending();
      const game = createGame({ colors: players.map((p) => p.color) });
      set({
        players,
        game,
        summary: { startedAt: Date.now(), endedAt: null, players: emptyStats(game.players.map((p) => p.color)) },
        busy: null,
        dice: initialDice,
        motion: null,
        capture: null,
        notice: null,
      });
    },

    rematch: () => {
      get().start(get().players);
      toast('New game — good luck!', 'good');
    },

    quit: () => {
      cancelPending();
      set({ game: null, busy: null, dice: initialDice, motion: null, capture: null, notice: null, forcedDice: [] });
    },

    roll: () => {
      const { game, busy } = get();
      if (!game || busy !== null || game.turn.phase !== 'awaitingRoll') return;
      const color = game.turn.color;

      sound.diceRoll();
      set((s) => ({
        busy: 'rolling',
        notice: null,
        dice: { value: s.dice.value, rolling: true, rollId: s.dice.rollId + 1 },
      }));

      later(() => {
        const current = get().game;
        if (!current) return;
        const [forced, ...rest] = get().forcedDice;
        const value = forced ?? rollDie(cryptoRandom);
        const result = rollDice(current, color, value);
        set((s) => ({
          forcedDice: rest,
          dice: { value, rolling: false, rollId: s.dice.rollId },
          summary: result.ok ? record(s.summary, result.events) : s.summary,
        }));

        if (!result.ok) {
          set({ busy: null });
          toast(result.error.message, 'warn');
          return;
        }
        sound.diceLand(value);

        const forfeited = has(result.events, 'turnForfeited');
        if (forfeited || has(result.events, 'noLegalMoves')) {
          // Hold the turn change until the player has read why nothing happened.
          sound.noMove();
          const text = forfeited
            ? `Three 6s in a row — ${nameOf(color)} loses the turn`
            : value === 6
              ? 'No move for that 6 — roll again'
              : `No legal move with a ${value}`;
          set({ busy: 'notice', notice: { id: nextId++, text, tone: 'warn' } });
          later(() => set({ game: result.state, busy: null, notice: null }), NOTICE_MS);
          return;
        }

        set({ game: result.state, busy: null });

        // When every legal move is the same move (one token, or identical
        // tokens on one square), play it for the player.
        const moves = currentLegalMoves(result.state);
        const first = moves[0];
        if (first && moves.every((m) => samePosition(m.from, first.from))) {
          set({ busy: 'moving' });
          later(() => performMove(first.token), AUTO_MOVE_DELAY_MS);
        }
      }, ROLL_MS);
    },

    move: (token) => {
      const { game, busy } = get();
      if (!game || busy !== null || game.turn.phase !== 'awaitingMove') return;
      if (!currentLegalMoves(game).some((m) => m.token === token)) return;
      sound.tokenSelect();
      set({ busy: 'moving' }); // lock synchronously: a second tap in the same frame is ignored
      performMove(token);
    },

    queueDice: (...values) => set((s) => ({ forcedDice: [...s.forcedDice, ...values] })),
  };
});

if (import.meta.env.DEV && typeof window !== 'undefined') {
  // Exposed for browser-driven tests and debugging only; stripped from production builds.
  (window as unknown as { __ludo?: unknown }).__ludo = useLocalGame;
}
