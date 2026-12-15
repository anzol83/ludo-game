import { createGame, moveToken, rollDice, type GameState, type GameUpdate } from '@ludo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Only the network call is replaced; everything else is the real store.
const sent: { event: string; payload: unknown }[] = [];
vi.mock('../lib/request.ts', () => ({
  request: vi.fn(async (event: string, payload: unknown) => {
    sent.push({ event, payload });
    return { ok: false, error: { code: 'INTERNAL_ERROR', message: 'offline in tests' } };
  }),
}));

const { useOnlineGame } = await import('./onlineGameStore.ts');
const store = () => useOnlineGame.getState();

function ok(result: ReturnType<typeof rollDice>) {
  if (!result.ok) throw new Error(result.error.message);
  return result;
}

/** Builds the update the server would broadcast. */
const update = (round: number, game: GameState, events: GameUpdate['events']): GameUpdate => ({ code: 'ABCDEF', round, game, events, clock: null });

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  store().reset();
  store().setContext('green', { red: 'Ana', green: 'Ben' });
});
afterEach(() => {
  store().reset();
  vi.useRealTimers();
});

describe('online game playback', () => {
  it('applies a server roll after the dice animation, once, even if it arrives twice', async () => {
    const start = createGame({ playerCount: 2, colors: ['red', 'green'] });
    store().sync(1, start);
    const rolled = ok(rollDice(start, 'red', 3));
    const u = update(1, rolled.state, rolled.events);

    store().receive(u); // broadcast
    store().receive(u); // the same update again (e.g. in the ack)
    expect(store().busy).toBe('rolling');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store().game?.version).toBe(1);
    expect(store().game?.turn.color).toBe('green');
    expect(store().dice.value).toBe(3);
    expect(store().busy).toBeNull();
  });

  it('ignores stale versions and older rounds', async () => {
    const start = createGame({ playerCount: 2, colors: ['red', 'green'] });
    const r1 = ok(rollDice(start, 'red', 3));
    store().sync(2, r1.state);
    store().receive(update(2, start, [])); // older version
    store().receive(update(1, r1.state, r1.events)); // older round
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store().game).toEqual(r1.state);
    expect(store().round).toBe(2);
  });

  it('a newer round (rematch) replaces the board immediately', () => {
    const start = createGame({ playerCount: 2, colors: ['red', 'green'] });
    const r1 = ok(rollDice(start, 'red', 3));
    store().sync(1, r1.state);
    store().receive(update(2, start, []));
    expect(store().round).toBe(2);
    expect(store().game?.version).toBe(0);
  });

  it('catches up without animating when it falls behind', async () => {
    let g = createGame({ playerCount: 2, colors: ['red', 'green'] });
    store().sync(1, g);
    const updates: GameUpdate[] = [];
    for (let i = 0; i < 6; i++) {
      const r = ok(rollDice(g, g.turn.color, 2));
      g = r.state;
      updates.push(update(1, g, r.events));
    }
    updates.forEach((u) => store().receive(u));
    await vi.advanceTimersByTimeAsync(4_000); // far less than 6 animated rolls would need
    expect(store().game?.version).toBe(6);
  });

  it('only lets this device act on its own turn', () => {
    store().sync(1, createGame({ playerCount: 2, colors: ['red', 'green'] })); // red to play; we are green
    store().roll();
    expect(sent).toEqual([]);
    expect(store().busy).toBeNull();
  });

  it('auto-sends the move when only one move is possible, tagged with the exact version', async () => {
    const start = createGame({ playerCount: 2, colors: ['red', 'green'], firstColor: 'green' });
    store().sync(1, start);
    const rolled = ok(rollDice(start, 'green', 6)); // all four tokens in the yard → one distinct move
    store().receive(update(1, rolled.state, rolled.events));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toContainEqual({ event: 'game:move', payload: { round: 1, version: 1, token: 0 } });
  });

  it('animates a move and announces a capture', async () => {
    const base = createGame({ playerCount: 2, colors: ['red', 'green'], firstColor: 'green' });
    const placed: GameState = {
      ...base,
      players: [
        { color: 'red', tokens: [{ kind: 'track', progress: 4 }, { kind: 'yard' }, { kind: 'yard' }, { kind: 'yard' }] },
        { color: 'green', tokens: [{ kind: 'track', progress: 41 }, { kind: 'track', progress: 10 }, { kind: 'yard' }, { kind: 'yard' }] },
      ],
    };
    store().sync(1, placed);
    const rolled = ok(rollDice(placed, 'green', 2));
    const moved = ok(moveToken(rolled.state, 'green', 0)); // green 41 → 43 = absolute 4: red's token
    store().receive(update(1, rolled.state, rolled.events));
    store().receive(update(1, moved.state, moved.events));
    await vi.advanceTimersByTimeAsync(800);
    expect(store().motion?.color).toBe('green');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store().notice?.text).toBe('You captured Ana! Roll again!'); // a capture earns another roll
    expect(store().game?.players[0]?.tokens[0]).toEqual({ kind: 'yard' });
  });
});
