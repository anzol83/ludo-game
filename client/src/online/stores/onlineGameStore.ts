/**
 * Online game controller.
 *
 * The server decides everything. This store:
 *   • sends *requests* (`game:roll`, `game:move`) tagged with the exact
 *     round + version they were decided on,
 *   • receives the server's `game:updated` broadcasts (and the same update in
 *     the ack) and de-duplicates them by version,
 *   • plays them back in order — dice tumble, reveal, token hops, captures —
 *     holding an input lock while anything animates,
 *   • jumps straight to the latest state if it falls behind (backgrounded tab,
 *     reconnect) or receives a newer room snapshot.
 */
import {
  currentLegalMoves,
  type GameEvent,
  type GameState,
  type GameUpdate,
  type PlayerColor,
  type TokenPosition,
} from '@ludo/shared';
import { create } from 'zustand';
import { moveDurationMs, movePath } from '../../game/lib/paths.ts';
import { COLOR_LABEL } from '../../game/lib/players.ts';
import { sound } from '../../audio/index.ts';
import { AUTO_MOVE_DELAY_MS, CAPTURE_MS, NOTICE_MS, ROLL_MS, SETTLE_MS, STEP_MS, TOAST_MS } from '../../game/lib/timing.ts';
import type { Busy, CaptureFx, DiceState, Notice, TokenMotion } from '../../game/store/localGameStore.ts';
import { socket } from '../../lib/socket.ts';
import { request } from '../lib/request.ts';
import { useRoom } from './roomStore.ts';

/** If more than this many updates are waiting, skip the animations and catch up. */
const MAX_BACKLOG = 3;

interface OnlineGameStore {
  round: number;
  game: GameState | null;
  busy: Busy;
  dice: DiceState;
  motion: TokenMotion | null;
  capture: CaptureFx | null;
  notice: Notice | null;
  myColor: PlayerColor | null;
  names: Partial<Record<PlayerColor, string>>;

  /** Who we are and what to call everyone (for messages). */
  setContext: (myColor: PlayerColor | null, names: Partial<Record<PlayerColor, string>>) => void;
  /** Authoritative snapshot (join, reconnect, rematch). Ignored if not newer than what we have. */
  sync: (round: number, game: GameState) => void;
  receive: (update: GameUpdate) => void;
  roll: () => void;
  move: (token: number) => void;
  reset: () => void;
}

const initialDice: DiceState = { value: null, rolling: false, rollId: 0 };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const has = (events: readonly GameEvent[], type: GameEvent['type']) => events.some((e) => e.type === type);
const samePosition = (a: TokenPosition, b: TokenPosition) => JSON.stringify(a) === JSON.stringify(b);

// Playback state lives outside React state: it never needs to render.
let generation = 0;
let queue: GameUpdate[] = [];
let running = false;
/** Highest version accepted (queued or shown) for the current round. */
let lastVersion = -1;
/** When this device started its own roll animation (so the reveal isn't delayed twice). */
let rollStartedAt: number | null = null;
let nextId = 1;

export const useOnlineGame = create<OnlineGameStore>()((set, get) => {
  const nameOf = (color: PlayerColor) => get().names[color] ?? COLOR_LABEL[color];
  const isMe = (color: PlayerColor) => get().myColor === color;
  const who = (color: PlayerColor) => (isMe(color) ? 'You' : nameOf(color));

  const toast = (text: string, tone: Notice['tone']) => {
    const id = nextId++;
    set({ notice: { id, text, tone } });
    const gen = generation;
    setTimeout(() => {
      if (gen === generation && get().notice?.id === id) set({ notice: null });
    }, TOAST_MS);
  };

  const fail = (code: string, message: string) => {
    rollStartedAt = null;
    set((s) => ({ busy: null, dice: { ...s.dice, rolling: false } }));
    // Stale board, or this connection isn't mapped to our seat yet (just reconnected):
    // reclaim the seat and refresh — resync decides whether the seat is really gone.
    if (code === 'STALE_STATE' || code === 'NOT_IN_ROOM') void useRoom.getState().resync();
    else toast(message, 'warn');
  };

  /** Plays one update. Resolves when it has finished animating. */
  const animate = async (update: GameUpdate, gen: number): Promise<void> => {
    const { events, game } = update;
    const rolled = events.find((e) => e.type === 'diceRolled');
    const moved = events.find((e) => e.type === 'tokenMoved');

    if (rolled) {
      if (rollStartedAt === null) {
        rollStartedAt = Date.now();
        sound.diceRoll();
        set((s) => ({ dice: { value: s.dice.value, rolling: true, rollId: s.dice.rollId + 1 } }));
      }
      set({ busy: 'rolling', notice: null });
      await sleep(Math.max(0, ROLL_MS - (Date.now() - rollStartedAt)));
      rollStartedAt = null;
      if (gen !== generation) return;
      set((s) => ({ dice: { value: rolled.value, rolling: false, rollId: s.dice.rollId } }));
      sound.diceLand(rolled.value);

      const forfeited = has(events, 'turnForfeited');
      if (forfeited || has(events, 'noLegalMoves')) {
        sound.noMove();
        const text = forfeited
          ? `Three 6s in a row — ${isMe(rolled.color) ? 'you lose' : `${nameOf(rolled.color)} loses`} the turn`
          : rolled.value === 6
            ? `No move for that 6 — ${isMe(rolled.color) ? 'roll again' : `${nameOf(rolled.color)} rolls again`}`
            : `${who(rolled.color)} rolled a ${rolled.value} — no legal move`;
        set({ busy: 'notice', notice: { id: nextId++, text, tone: 'warn' } });
        await sleep(NOTICE_MS);
        if (gen !== generation) return;
        set({ game, notice: null });
        return;
      }
      set({ game });
      return;
    }

    if (moved) {
      const move = { color: moved.color, token: moved.token, from: moved.from, to: moved.to };
      const path = movePath(move.color, move.token, move.from, move.to);
      const durationMs = moveDurationMs(move.from, path.length);
      const captures = events.flatMap((e) => (e.type === 'tokenCaptured' ? [e.captured] : []));
      const capture: CaptureFx | null =
        captures.length > 0
          ? { id: nextId++, at: path[path.length - 1]!, color: move.color, refs: captures, delayMs: durationMs }
          : null;

      set({ game, busy: 'moving', motion: { id: nextId++, ...move, path, durationMs }, capture, notice: null });
      sound.move(move.from, move.to, STEP_MS, durationMs, capture !== null);

      await sleep(durationMs + (capture ? CAPTURE_MS : 0) + SETTLE_MS);
      if (gen !== generation) return;
      set({ motion: null, capture: null });

      if (has(events, 'gameWon')) {
        sound.win();
        return;
      }
      const again = has(events, 'extraTurn') ? (isMe(move.color) ? ' Roll again!' : ` ${nameOf(move.color)} rolls again.`) : '';
      if (capture) {
        const victims = [...new Set(captures.map((c) => (isMe(c.color) ? 'you' : nameOf(c.color))))].join(' & ');
        toast(`${who(move.color)} captured ${victims}!${again}`, 'good');
      } else if (move.to.kind === 'home') toast(`A token made it home!${again}`, 'good');
      else if (again) toast(`Rolled a 6 —${again.toLowerCase()}`, 'good');
      return;
    }

    // Server-side changes: turn skips (time ran out / Away / left) and a forfeit.
    set({ game });
    if (has(events, 'gameWon')) {
      sound.win();
      return;
    }
    const skipped = events.find((e) => e.type === 'turnSkipped');
    if (skipped) {
      const text =
        skipped.reason === 'timeout'
          ? `${isMe(skipped.color) ? 'You' : nameOf(skipped.color)} ran out of time — turn skipped`
          : skipped.reason === 'away'
            ? `${isMe(skipped.color) ? 'You’re' : `${nameOf(skipped.color)} is`} away — turn skipped`
            : `${nameOf(skipped.color)} left — turn skipped`;
      toast(text, 'warn');
    }
  };

  /** After playback settles: chime on our turn, and auto-play forced moves. */
  const afterSettle = () => {
    const { game, myColor, busy } = get();
    if (!game || busy !== null || !myColor || game.turn.color !== myColor) return;
    if (game.turn.phase === 'awaitingRoll') return; // the turn banner announces it (and its sound)
    if (game.turn.phase !== 'awaitingMove') return;
    const moves = currentLegalMoves(game);
    const first = moves[0];
    if (first && moves.every((m) => samePosition(m.from, first.from))) {
      set({ busy: 'moving' });
      const gen = generation;
      void sleep(AUTO_MOVE_DELAY_MS).then(() => {
        if (gen === generation) void sendMove(first.token);
      });
    }
  };

  const run = async () => {
    if (running) return;
    running = true;
    const gen = generation;
    while (queue.length > 0 && gen === generation) {
      if (queue.length > MAX_BACKLOG) {
        // Fell behind: show the latest state without replaying every move.
        const latest = queue[queue.length - 1]!;
        queue = [];
        set({ game: latest.game, motion: null, capture: null, notice: null, dice: { value: latest.game.turn.dice ?? get().dice.value, rolling: false, rollId: get().dice.rollId } });
        break;
      }
      const next = queue.shift()!;
      await animate(next, gen);
    }
    running = false;
    if (gen === generation) {
      set({ busy: null });
      afterSettle();
    }
  };

  const sendMove = async (token: number) => {
    const { game, round } = get();
    if (!game) return;
    set({ busy: 'moving' });
    const result = await request('game:move', { round, version: game.version, token });
    if (result.ok) get().receive(result.data);
    else fail(result.error.code, result.error.message);
  };

  return {
    round: 0,
    game: null,
    busy: null,
    dice: initialDice,
    motion: null,
    capture: null,
    notice: null,
    myColor: null,
    names: {},

    setContext: (myColor, names) => set({ myColor, names }),

    sync: (round, game) => {
      const current = get();
      if (round === current.round && game.version <= lastVersion) return;
      generation += 1;
      queue = [];
      running = false;
      rollStartedAt = null;
      lastVersion = game.version;
      const newRound = current.round > 0 && round > current.round;
      set({
        round,
        game,
        busy: null,
        motion: null,
        capture: null,
        notice: null,
        dice: round === current.round ? { ...current.dice, rolling: false, value: game.turn.dice ?? current.dice.value } : initialDice,
      });
      // Rematch: tokens spring back to their yards (the board animates the change) and we say so.
      if (newRound) toast(`Round ${round} — good luck!`, 'good');
      afterSettle();
    },

    receive: (update) => {
      const { round } = get();
      if (update.round < round) return;
      if (update.round > round) {
        get().sync(update.round, update.game);
        return;
      }
      if (update.game.version <= lastVersion) return; // duplicate (ack + broadcast) or stale
      lastVersion = update.game.version;
      queue.push(update);
      void run();
    },

    roll: () => {
      const { game, busy, myColor, round } = get();
      if (!game || busy !== null || game.turn.phase !== 'awaitingRoll' || game.turn.color !== myColor) return;
      // Start tumbling immediately; the server's number is revealed when it arrives.
      rollStartedAt = Date.now();
      sound.diceRoll();
      set((s) => ({ busy: 'rolling', notice: null, dice: { value: s.dice.value, rolling: true, rollId: s.dice.rollId + 1 } }));
      void request('game:roll', { round, version: game.version }).then((result) => {
        if (result.ok) get().receive(result.data);
        else fail(result.error.code, result.error.message);
      });
    },

    move: (token) => {
      const { game, busy, myColor } = get();
      if (!game || busy !== null || game.turn.phase !== 'awaitingMove' || game.turn.color !== myColor) return;
      if (!currentLegalMoves(game).some((m) => m.token === token)) return;
      sound.tokenSelect();
      void sendMove(token);
    },

    reset: () => {
      generation += 1;
      queue = [];
      running = false;
      rollStartedAt = null;
      lastVersion = -1;
      set({ round: 0, game: null, busy: null, dice: initialDice, motion: null, capture: null, notice: null, myColor: null, names: {} });
    },
  };
});

socket.on('game:updated', (update) => {
  if (update.code === useRoom.getState().code) useOnlineGame.getState().receive(update);
});

if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __ludoOnline?: unknown }).__ludoOnline = useOnlineGame;
}
