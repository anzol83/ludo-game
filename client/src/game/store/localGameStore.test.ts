import {
  createGame,
  positionFromProgress,
  type GameState,
  type PlayerColor,
  type TokenPosition,
} from '@ludo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalPlayer } from '../lib/players.ts';
import { AUTO_MOVE_DELAY_MS, NOTICE_MS, ROLL_MS, TOAST_MS } from '../lib/timing.ts';
import { useLocalGame } from './localGameStore.ts';

const PLAYERS: LocalPlayer[] = [
  { color: 'red', name: 'Ana', avatar: '🦊' },
  { color: 'green', name: 'Ben', avatar: '🐸' },
];

const store = () => useLocalGame.getState();
const tokens = (color: PlayerColor) => store().game!.players.find((p) => p.color === color)!.tokens;
const track = (p: number) => positionFromProgress(p);

/** Puts the store into a specific mid-game position. */
function load(red: TokenPosition[], green: TokenPosition[] = [], turn: Partial<GameState['turn']> = {}) {
  store().start(PLAYERS);
  const base = createGame({ colors: ['red', 'green'] });
  const pad = (list: TokenPosition[]) => [0, 1, 2, 3].map((i) => list[i] ?? ({ kind: 'yard' } as const));
  useLocalGame.setState({
    game: {
      ...base,
      players: [
        { color: 'red', tokens: pad(red) },
        { color: 'green', tokens: pad(green) },
      ],
      turn: { ...base.turn, ...turn },
    },
  });
}

/** Rolls a forced value and lets the dice animation finish. */
function rollValue(value: number) {
  store().queueDice(value);
  store().roll();
  vi.advanceTimersByTime(ROLL_MS);
}

/** Runs every pending animation step. */
const settle = () => vi.advanceTimersByTime(10_000);

beforeEach(() => {
  vi.useFakeTimers();
  useLocalGame.setState({ forcedDice: [] });
});
afterEach(() => {
  store().quit();
  vi.useRealTimers();
});

describe('local game controller', () => {
  it('starts a game with the chosen players', () => {
    store().start(PLAYERS);
    expect(store().game?.players.map((p) => p.color)).toEqual(['red', 'green']);
    expect(store().game?.turn.color).toBe('red');
    expect(store().busy).toBeNull();
  });

  it('shows a no-move notice before passing the turn', () => {
    store().start(PLAYERS);
    rollValue(3);
    expect(store().dice.value).toBe(3);
    expect(store().busy).toBe('notice');
    expect(store().notice?.text).toBe('No legal move with a 3');
    expect(store().game?.turn.color).toBe('red'); // held while the notice shows
    vi.advanceTimersByTime(NOTICE_MS);
    expect(store().game?.turn.color).toBe('green');
    expect(store().busy).toBeNull();
  });

  it('auto-moves when every legal move is the same, then grants the extra roll', () => {
    store().start(PLAYERS);
    rollValue(6);
    expect(store().busy).toBe('moving'); // locked while the auto-move is pending
    vi.advanceTimersByTime(AUTO_MOVE_DELAY_MS);
    expect(tokens('red')[0]).toEqual(track(0));
    expect(store().motion?.path).toHaveLength(2);
    settle();
    expect(store().busy).toBeNull();
    expect(store().game?.turn).toMatchObject({ color: 'red', phase: 'awaitingRoll' });
  });

  it('ignores a second roll while the dice are rolling', () => {
    store().start(PLAYERS);
    store().queueDice(3, 5);
    store().roll();
    store().roll();
    expect(store().dice.rollId).toBe(1);
    vi.advanceTimersByTime(ROLL_MS);
    expect(store().forcedDice).toEqual([5]);
  });

  it('waits for the player to choose when moves differ, and ignores double taps', () => {
    load([track(10), track(20)]);
    rollValue(2);
    expect(store().busy).toBeNull();
    expect(store().game?.turn.phase).toBe('awaitingMove');
    store().move(0);
    store().move(0);
    store().move(1);
    expect(tokens('red')[0]).toEqual(track(12));
    expect(tokens('red')[1]).toEqual(track(20));
    settle();
    expect(store().game?.turn.color).toBe('green');
  });

  it('refuses tokens that cannot move and moves while not awaiting a move', () => {
    load([track(10), track(20)]);
    store().move(0); // no roll yet
    expect(tokens('red')[0]).toEqual(track(10));
    rollValue(2);
    store().move(3); // still in the yard
    expect(tokens('red')[3]).toEqual({ kind: 'yard' });
    expect(store().busy).toBeNull();
  });

  it('animates captures and announces them', () => {
    // Green at absolute square 14 (green progress 1); red reaches it from progress 11.
    load([track(11), track(30)], [track(1)]);
    rollValue(3);
    store().move(0);
    expect(store().capture?.refs).toEqual([{ color: 'green', token: 0 }]);
    expect(tokens('green')[0]).toEqual({ kind: 'yard' });
    settle();
    expect(store().capture).toBeNull();
    expect(store().notice).toBeNull(); // toast already expired after settle
  });

  it('shows the capture toast after the animation', () => {
    load([track(11), track(30)], [track(1)]);
    rollValue(3);
    store().move(0);
    vi.advanceTimersByTime(TOAST_MS - 1);
    expect(store().notice?.text).toBe('Ana captured Ben! Roll again!'); // a capture earns another roll
  });

  it('forfeits on three sixes', () => {
    load([track(1), track(30)]);
    for (let i = 0; i < 2; i++) {
      rollValue(6);
      store().move(0);
      settle();
    }
    rollValue(6);
    expect(store().notice?.text).toBe('Three 6s in a row — Ana loses the turn');
    vi.advanceTimersByTime(NOTICE_MS);
    expect(store().game?.turn.color).toBe('green');
  });

  it('finishes the game and blocks further input', () => {
    load([{ kind: 'home' }, { kind: 'home' }, { kind: 'home' }, positionFromProgress(55)]);
    rollValue(1);
    vi.advanceTimersByTime(AUTO_MOVE_DELAY_MS);
    settle();
    expect(store().game?.winner).toBe('red');
    expect(store().game?.turn.phase).toBe('finished');
    store().roll();
    expect(store().dice.rolling).toBe(false);
  });

  it('cancels pending steps when the game is quit', () => {
    store().start(PLAYERS);
    store().queueDice(3);
    store().roll();
    store().quit();
    settle();
    expect(store().game).toBeNull();
    expect(store().notice).toBeNull();
  });

  it('rematch restarts with the same players', () => {
    load([track(10)]);
    store().rematch();
    expect(store().players).toEqual(PLAYERS);
    expect(tokens('red').every((t) => t.kind === 'yard')).toBe(true);
  });
});
