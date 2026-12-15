import { describe, expect, it } from 'vitest';
import {
  HOME_PROGRESS,
  LAST_TRACK_PROGRESS,
  START_INDEX,
  createGame,
  currentLegalMoves,
  getLegalMoves,
  moveToken,
  nextColor,
  rollDice,
  skipTurn,
  forfeitGame,
  toTrackIndex,
  trackIndexOf,
  type GameState,
  type PlayerColor,
} from '../../src/index.ts';
import {
  eventTypes,
  expectError,
  expectOk,
  home,
  lane,
  rollAndMove,
  setup,
  tokensOf,
  track,
  yard,
} from './helpers.ts';

/** Progress a `color` token needs to stand on absolute track square `index`. */
const progressAt = (color: PlayerColor, index: number) => (index - START_INDEX[color] + 52) % 52;

describe('starting a game', () => {
  it('puts every token in the yard and gives red the first roll', () => {
    const state = createGame();
    expect(state.players.map((p) => p.color)).toEqual(['red', 'green', 'yellow', 'blue']);
    for (const player of state.players) expect(player.tokens).toEqual([yard, yard, yard, yard]);
    expect(state.turn).toEqual({ color: 'red', phase: 'awaitingRoll', dice: null, consecutiveSixes: 0 });
    expect(state.winner).toBeNull();
    expect(state.version).toBe(0);
    expect(currentLegalMoves(state)).toEqual([]);
  });

  it('orders custom colours clockwise and honours firstColor', () => {
    const state = createGame({ colors: ['blue', 'green'], firstColor: 'blue' });
    expect(state.players.map((p) => p.color)).toEqual(['green', 'blue']);
    expect(state.turn.color).toBe('blue');
  });

  it.each([
    [{ colors: ['red'] as PlayerColor[] }, /2–4 players/],
    [{ colors: ['red', 'green', 'yellow', 'blue', 'red'] as PlayerColor[] }, /2–4 players/],
    [{ colors: ['red', 'red'] as PlayerColor[] }, /unique/],
    [{ colors: ['red', 'green'] as PlayerColor[], playerCount: 3 as const }, /does not match/],
    [{ playerCount: 2 as const, firstColor: 'green' as const }, /firstColor/],
  ])('rejects invalid configuration %#', (options, message) => {
    expect(() => createGame(options)).toThrow(message);
  });
});

describe('rolling', () => {
  it('passes the turn when no token can move', () => {
    const { state, events } = expectOk(rollDice(createGame(), 'red', 3));
    expect(eventTypes(events)).toEqual(['diceRolled', 'noLegalMoves', 'turnPassed']);
    expect(state.turn).toEqual({ color: 'green', phase: 'awaitingRoll', dice: null, consecutiveSixes: 0 });
    expect(state.version).toBe(1);
  });

  it('a six from the yard offers every yard token', () => {
    const { state } = expectOk(rollDice(createGame(), 'red', 6));
    expect(state.turn).toMatchObject({ color: 'red', phase: 'awaitingMove', dice: 6, consecutiveSixes: 1 });
    expect(currentLegalMoves(state).map((m) => m.token)).toEqual([0, 1, 2, 3]);
    expect(currentLegalMoves(state).every((m) => m.to.kind === 'track' && m.to.progress === 0)).toBe(true);
  });

  it('rejects rolls out of turn, in the wrong phase, or with bad values', () => {
    const state = createGame();
    expectError(rollDice(state, 'green', 3), 'NOT_YOUR_TURN');
    expectError(rollDice(createGame({ playerCount: 2 }), 'green', 3), 'NOT_YOUR_TURN');
    for (const bad of [0, 7, 2.5, Number.NaN]) expectError(rollDice(state, 'red', bad), 'INVALID_DICE');
    const awaitingMove = expectOk(rollDice(state, 'red', 6)).state;
    expectError(rollDice(awaitingMove, 'red', 4), 'WRONG_PHASE');
  });

  it('never mutates the input state', () => {
    const state = setup({ tokens: { red: [track(5)], green: [track(progressAt('green', 8))] } });
    const snapshot: unknown = JSON.parse(JSON.stringify(state)); // state is plain JSON by design
    rollAndMove(state, 3, 0);
    rollDice(state, 'red', 6);
    expect(state).toEqual(snapshot);
  });
});

describe('rolling a six', () => {
  it('grants another roll after moving', () => {
    const state = setup({ tokens: { red: [track(10)] } });
    const { state: next, events } = rollAndMove(state, 6, 0);
    expect(tokensOf(next, 'red')[0]).toEqual(track(16));
    expect(eventTypes(events)).toContain('extraTurn');
    expect(next.turn).toEqual({ color: 'red', phase: 'awaitingRoll', dice: null, consecutiveSixes: 1 });
  });

  it('still grants another roll when the six cannot be used', () => {
    const state = setup({ tokens: { red: [lane(2), home, home, home] } });
    const { state: next, events } = expectOk(rollDice(state, 'red', 6));
    expect(eventTypes(events)).toEqual(['diceRolled', 'noLegalMoves', 'extraTurn']);
    expect(next.turn).toMatchObject({ color: 'red', phase: 'awaitingRoll', consecutiveSixes: 1 });
  });

  it('resets the streak when a non-six follows', () => {
    let state = setup({ tokens: { red: [track(1)] } });
    state = rollAndMove(state, 6, 0).state;
    const { state: after } = rollAndMove(state, 2, 0);
    expect(tokensOf(after, 'red')[0]).toEqual(track(9));
    expect(after.turn).toMatchObject({ color: 'green', consecutiveSixes: 0 });
  });
});

describe('consecutive sixes', () => {
  it('forfeits the turn on the third six; earlier moves stand', () => {
    let state = setup({ tokens: { red: [track(1)] } });
    state = rollAndMove(state, 6, 0).state;
    state = rollAndMove(state, 6, 0).state;
    expect(tokensOf(state, 'red')[0]).toEqual(track(13));
    expect(state.turn.consecutiveSixes).toBe(2);

    const { state: after, events } = expectOk(rollDice(state, 'red', 6));
    expect(eventTypes(events)).toEqual(['diceRolled', 'turnForfeited', 'turnPassed']);
    expect(tokensOf(after, 'red')[0]).toEqual(track(13));
    expect(after.turn).toEqual({ color: 'green', phase: 'awaitingRoll', dice: null, consecutiveSixes: 0 });
    expectError(moveToken(after, 'red', 0), 'NOT_YOUR_TURN');
  });

  it('counts sixes that could not be used', () => {
    let state = setup({ tokens: { red: [lane(4), home, home, home] } });
    state = expectOk(rollDice(state, 'red', 6)).state;
    state = expectOk(rollDice(state, 'red', 6)).state;
    const { events } = expectOk(rollDice(state, 'red', 6));
    expect(eventTypes(events)).toContain('turnForfeited');
  });

  it('starts the next player’s streak from zero', () => {
    let state = setup({ tokens: { red: [track(1)] } });
    state = rollAndMove(state, 6, 0).state;
    state = rollAndMove(state, 6, 0).state;
    state = expectOk(rollDice(state, 'red', 6)).state;
    const { state: green } = expectOk(rollDice(state, 'green', 6));
    expect(green.turn.consecutiveSixes).toBe(1);
  });
});

describe('leaving the yard', () => {
  it.each(['red', 'green', 'yellow', 'blue'] as const)('%s enters on its own start square', (color) => {
    const state = setup({ turn: { color } });
    const { state: next, events } = rollAndMove(state, 6, 2);
    const token = tokensOf(next, color)[2]!;
    expect(token).toEqual(track(0));
    expect(trackIndexOf(color, token)).toBe(START_INDEX[color]);
    expect(events[1]).toMatchObject({ type: 'tokenMoved', color, token: 2, from: yard, to: track(0) });
  });

  it('cannot leave without a six', () => {
    const state = setup({ tokens: { red: [track(3)] } });
    const rolled = expectOk(rollDice(state, 'red', 5)).state;
    expect(currentLegalMoves(rolled).map((m) => m.token)).toEqual([0]);
    expectError(moveToken(rolled, 'red', 1), 'ILLEGAL_MOVE');
  });
});

describe('normal movement', () => {
  it('moves forward by the die value and passes the turn', () => {
    const state = setup({ tokens: { red: [track(10)] } });
    const { state: next, events } = rollAndMove(state, 4, 0);
    expect(tokensOf(next, 'red')[0]).toEqual(track(14));
    expect(eventTypes(events)).toEqual(['diceRolled', 'tokenMoved', 'turnPassed']);
    expect(next.turn.color).toBe('green');
    expect(next.version).toBe(state.version + 2);
  });

  it('wraps past square 51 back to 0 for non-red colours', () => {
    const state = setup({ tokens: { green: [track(37)] }, turn: { color: 'green' } });
    const { state: next } = rollAndMove(state, 4, 0);
    const token = tokensOf(next, 'green')[0]!;
    expect(token).toEqual(track(41));
    expect(trackIndexOf('green', token)).toBe(2);
  });

  it('turns off the track into the home lane', () => {
    const state = setup({ tokens: { blue: [track(48)] }, turn: { color: 'blue' } });
    expect(tokensOf(rollAndMove(state, 5, 0).state, 'blue')[0]).toEqual(lane(3));
  });

  it('lets own tokens stack on the same square', () => {
    const state = setup({ tokens: { red: [track(10), track(7)] } });
    const { state: next, events } = rollAndMove(state, 3, 1);
    expect(tokensOf(next, 'red').slice(0, 2)).toEqual([track(10), track(10)]);
    expect(eventTypes(events)).not.toContain('tokenCaptured');
  });

  it('allows choosing which token to move', () => {
    const state = setup({ tokens: { red: [track(10), track(20)] } });
    const rolled = expectOk(rollDice(state, 'red', 2)).state;
    expect(currentLegalMoves(rolled).map((m) => m.token)).toEqual([0, 1]);
    expect(tokensOf(expectOk(moveToken(rolled, 'red', 1)).state, 'red')[1]).toEqual(track(22));
  });
});

describe('invalid moves', () => {
  const rolled = (): GameState =>
    expectOk(rollDice(setup({ tokens: { red: [track(10), home] } }), 'red', 3)).state;

  it('rejects moving before rolling', () => {
    expectError(moveToken(setup({ tokens: { red: [track(10)] } }), 'red', 0), 'WRONG_PHASE');
  });

  it('rejects moving another player’s token', () => {
    expectError(moveToken(rolled(), 'green', 0), 'NOT_YOUR_TURN');
  });

  it('rejects unknown token indices', () => {
    for (const bad of [-1, 4, 1.5, Number.NaN]) expectError(moveToken(rolled(), 'red', bad), 'INVALID_TOKEN');
  });

  it('rejects tokens that cannot move with this roll', () => {
    expectError(moveToken(rolled(), 'red', 1), 'ILLEGAL_MOVE'); // already home
    expectError(moveToken(rolled(), 'red', 2), 'ILLEGAL_MOVE'); // in yard, not a six
  });

  it('rejects a second move with the same roll', () => {
    const moved = expectOk(moveToken(rolled(), 'red', 0)).state;
    expectError(moveToken(moved, 'red', 0), 'NOT_YOUR_TURN');
  });

  it('rejects players who are not in the game', () => {
    const state = createGame({ playerCount: 2 });
    expectError(rollDice(state, 'blue', 6), 'NOT_YOUR_TURN');
  });
});

describe('capturing', () => {
  it('sends an opponent on an ordinary square back to its yard', () => {
    const state = setup({
      tokens: { red: [track(1)], green: [track(progressAt('green', 4))] },
    });
    const { state: next, events } = rollAndMove(state, 3, 0);
    expect(tokensOf(next, 'red')[0]).toEqual(track(4));
    expect(tokensOf(next, 'green')[0]).toEqual(yard);
    expect(events).toContainEqual({
      type: 'tokenCaptured',
      by: { color: 'red', token: 0 },
      captured: { color: 'green', token: 0 },
    });
  });

  it('reports the capture in the legal move', () => {
    const state = setup({ tokens: { red: [track(1)], yellow: [track(progressAt('yellow', 4))] } });
    expect(getLegalMoves(state, 'red', 3)[0]?.captures).toEqual([{ color: 'yellow', token: 0 }]);
  });

  it('captures every opponent token stacked on the square', () => {
    const p = progressAt('blue', 30);
    const state = setup({ tokens: { red: [track(25)], blue: [track(p), track(p), track(12)] } });
    const { state: next, events } = rollAndMove(state, 5, 0);
    expect(tokensOf(next, 'blue').slice(0, 3)).toEqual([yard, yard, track(12)]);
    expect(eventTypes(events).filter((t) => t === 'tokenCaptured')).toHaveLength(2);
  });

  it('captures across the 51 → 0 wrap', () => {
    // Blue at absolute 2 is blue progress 15; yellow at absolute 49 moves 5 to reach it.
    const state = setup({
      tokens: { yellow: [track(progressAt('yellow', 49))], blue: [track(progressAt('blue', 2))] },
      turn: { color: 'yellow' },
    });
    const { state: next } = rollAndMove(state, 5, 0);
    expect(trackIndexOf('yellow', tokensOf(next, 'yellow')[0]!)).toBe(2);
    expect(tokensOf(next, 'blue')[0]).toEqual(yard);
  });

  it('only captures on the landing square, not squares passed over', () => {
    const state = setup({ tokens: { red: [track(1)], green: [track(progressAt('green', 3))] } });
    const { state: next } = rollAndMove(state, 4, 0);
    expect(tokensOf(next, 'green')[0]).toEqual(track(progressAt('green', 3)));
  });

  it('cannot reach tokens in a home lane', () => {
    // Green's lane is private: a red token on the same "distance" never meets it.
    const state = setup({ tokens: { red: [track(LAST_TRACK_PROGRESS - 3)], green: [lane(2)] } });
    const { state: next } = rollAndMove(state, 3, 0);
    expect(tokensOf(next, 'green')[0]).toEqual(lane(2));
  });
});

describe('safe squares', () => {
  it('protects tokens on a star square', () => {
    const star = 8;
    const state = setup({ tokens: { red: [track(5)], green: [track(progressAt('green', star))] } });
    const { state: next, events } = rollAndMove(state, 3, 0);
    expect(trackIndexOf('red', tokensOf(next, 'red')[0]!)).toBe(star);
    expect(tokensOf(next, 'green')[0]).toEqual(track(progressAt('green', star)));
    expect(eventTypes(events)).not.toContain('tokenCaptured');
  });

  it('protects tokens on another colour’s start square', () => {
    const state = setup({ tokens: { red: [track(10)], green: [track(0)] } });
    const { state: next } = rollAndMove(state, 3, 0);
    expect(trackIndexOf('red', tokensOf(next, 'red')[0]!)).toBe(START_INDEX.green);
    expect(tokensOf(next, 'green')[0]).toEqual(track(0));
  });

  it('lets a token leave its yard onto a start square occupied by an opponent', () => {
    const state = setup({ tokens: { blue: [track(progressAt('blue', START_INDEX.red))] } });
    const { state: next } = rollAndMove(state, 6, 0);
    expect(tokensOf(next, 'red')[0]).toEqual(track(0));
    expect(trackIndexOf('blue', tokensOf(next, 'blue')[0]!)).toBe(START_INDEX.red);
  });

  it.each([8, 13, 21, 26, 34, 39, 47])('never captures on safe square %i', (square) => {
    const red = progressAt('red', square) - 2;
    if (red < 0) return;
    const state = setup({ tokens: { red: [track(red)], yellow: [track(progressAt('yellow', square))] } });
    const { state: next } = rollAndMove(state, 2, 0);
    expect(tokensOf(next, 'yellow')[0]).toEqual(track(progressAt('yellow', square)));
  });
});

describe('entering home', () => {
  it('moves from the lane into home with the exact roll', () => {
    const state = setup({ tokens: { yellow: [lane(2)] }, turn: { color: 'yellow' } });
    const { state: next, events } = rollAndMove(state, 4, 0);
    expect(tokensOf(next, 'yellow')[0]).toEqual(home);
    expect(events).toContainEqual({ type: 'tokenReachedHome', color: 'yellow', token: 0 });
  });

  it('can go straight from the last track square to home with a six', () => {
    const state = setup({ tokens: { red: [track(LAST_TRACK_PROGRESS)] } });
    const { state: next } = rollAndMove(state, 6, 0);
    expect(tokensOf(next, 'red')[0]).toEqual(home);
    expect(next.turn).toMatchObject({ color: 'red', phase: 'awaitingRoll' });
  });

  it.each(['red', 'green', 'yellow', 'blue'] as const)('%s travels exactly 56 steps from start to home', (color) => {
    let state = setup({ turn: { color } });
    state = rollAndMove(state, 6, 0).state;
    let progress = 0;
    // Walk using fives and ones; give the turn back to `color` each time.
    while (progress < HOME_PROGRESS) {
      const dice = HOME_PROGRESS - progress >= 5 ? 5 : HOME_PROGRESS - progress;
      state = rollAndMove({ ...state, turn: { ...state.turn, color, phase: 'awaitingRoll' } }, dice, 0).state;
      progress += dice;
      if (progress <= LAST_TRACK_PROGRESS) {
        expect(trackIndexOf(color, tokensOf(state, color)[0]!)).toBe(toTrackIndex(color, progress));
      }
    }
    expect(tokensOf(state, color)[0]).toEqual(home);
  });
});

describe('exact home entry', () => {
  it('does not allow overshooting home', () => {
    const state = setup({ tokens: { red: [lane(3)] } });
    expect(getLegalMoves(state, 'red', 4)).toEqual([]);
    expect(getLegalMoves(state, 'red', 3)).toHaveLength(1);
  });

  it('passes the turn when the only token would overshoot', () => {
    const state = setup({ tokens: { red: [lane(3), home, home, home] } });
    const { state: next, events } = expectOk(rollDice(state, 'red', 5));
    expect(eventTypes(events)).toEqual(['diceRolled', 'noLegalMoves', 'turnPassed']);
    expect(tokensOf(next, 'red')[0]).toEqual(lane(3));
  });

  it('offers other tokens when one would overshoot', () => {
    const state = setup({ tokens: { red: [lane(4), track(20)] } });
    const rolled = expectOk(rollDice(state, 'red', 4)).state;
    expect(currentLegalMoves(rolled).map((m) => m.token)).toEqual([1]);
    expectError(moveToken(rolled, 'red', 0), 'ILLEGAL_MOVE');
  });
});

describe('winning', () => {
  const nearlyDone = () => setup({ tokens: { green: [home, home, home, lane(5)] }, turn: { color: 'green' } });

  it('ends the game when the fourth token gets home', () => {
    const { state, events } = rollAndMove(nearlyDone(), 1, 3);
    expect(state.winner).toBe('green');
    expect(state.turn).toEqual({ color: 'green', phase: 'finished', dice: null, consecutiveSixes: 0 });
    expect(eventTypes(events)).toEqual(['diceRolled', 'tokenMoved', 'tokenReachedHome', 'gameWon']);
  });

  it('gives no extra roll when winning with a six', () => {
    const state = setup({ tokens: { red: [home, home, home, track(LAST_TRACK_PROGRESS)] } });
    const { state: next, events } = rollAndMove(state, 6, 3);
    expect(next.winner).toBe('red');
    expect(eventTypes(events)).not.toContain('extraTurn');
  });

  it('rejects any action after the game is over', () => {
    const { state } = rollAndMove(nearlyDone(), 1, 3);
    expectError(rollDice(state, 'green', 3), 'GAME_FINISHED');
    expectError(rollDice(state, 'yellow', 3), 'GAME_FINISHED');
    expectError(moveToken(state, 'green', 0), 'GAME_FINISHED');
  });

  it('does not end the game while a token is still out', () => {
    const { state } = rollAndMove(setup({ tokens: { red: [home, home, lane(1), lane(5)] } }), 1, 3);
    expect(state.winner).toBeNull();
    expect(state.turn.phase).toBe('awaitingRoll');
  });
});

describe('player counts', () => {
  const order = (state: GameState, from: PlayerColor, steps: number) => {
    const seen: PlayerColor[] = [];
    let color = from;
    for (let i = 0; i < steps; i++) seen.push((color = nextColor(state, color)));
    return seen;
  };

  it('2 players sit opposite and alternate', () => {
    const state = createGame({ playerCount: 2 });
    expect(state.players.map((p) => p.color)).toEqual(['red', 'yellow']);
    expect(order(state, 'red', 3)).toEqual(['yellow', 'red', 'yellow']);
    const passed = expectOk(rollDice(state, 'red', 2)).state;
    expect(passed.turn.color).toBe('yellow');
  });

  it('3 players rotate clockwise and skip the empty seat', () => {
    const state = createGame({ playerCount: 3 });
    expect(state.players.map((p) => p.color)).toEqual(['red', 'green', 'yellow']);
    expect(order(state, 'red', 4)).toEqual(['green', 'yellow', 'red', 'green']);
  });

  it('4 players rotate through every colour', () => {
    expect(order(createGame(), 'blue', 4)).toEqual(['red', 'green', 'yellow', 'blue']);
  });

  it('works with any two colours', () => {
    const state = setup({
      colors: ['green', 'blue'],
      tokens: { green: [track(5)], blue: [track(progressAt('blue', 20))] },
      turn: { color: 'green' },
    });
    const { state: next } = rollAndMove(state, 2, 0);
    expect(tokensOf(next, 'blue')[0]).toEqual(yard);
    expect(next.turn.color).toBe('green'); // the capture earns green one more roll
    const { state: after } = rollAndMove(next, 2, 0); // a plain move…
    expect(after.turn.color).toBe('blue'); // …passes straight to the only other seat
  });

  it('a full rotation of passes returns to the first player', () => {
    for (const playerCount of [2, 3, 4] as const) {
      let state = createGame({ playerCount });
      for (let i = 0; i < playerCount; i++) state = expectOk(rollDice(state, state.turn.color, 1)).state;
      expect(state.turn.color).toBe('red');
    }
  });
});

describe('skipping an absent player', () => {
  it('passes the turn before rolling', () => {
    const { state, events } = expectOk(skipTurn(createGame({ playerCount: 3 }), 'red', 'away'));
    expect(eventTypes(events)).toEqual(['turnSkipped', 'turnPassed']);
    expect(state.turn).toEqual({ color: 'green', phase: 'awaitingRoll', dice: null, consecutiveSixes: 0 });
    expect(state.version).toBe(1);
  });

  it('discards a die that was rolled but not used', () => {
    const rolled = expectOk(rollDice(setup({ tokens: { red: [track(4), track(9)] } }), 'red', 6)).state;
    const { state } = expectOk(skipTurn(rolled, 'red', 'left'));
    expect(state.turn).toMatchObject({ color: 'green', dice: null, consecutiveSixes: 0 });
    expect(tokensOf(state, 'red').slice(0, 2)).toEqual([track(4), track(9)]);
  });

  it('only skips the player whose turn it is, and not after the game ends', () => {
    expectError(skipTurn(createGame(), 'green', 'away'), 'NOT_YOUR_TURN');
    const done = rollAndMove(setup({ tokens: { red: [home, home, home, lane(5)] } }), 1, 3).state;
    expectError(skipTurn(done, 'red', 'away'), 'GAME_FINISHED');
  });
});

describe('turn timeouts and forfeits', () => {
  it('skipTurn records why the turn was lost (timeout, away, left)', () => {
    for (const reason of ['timeout', 'away', 'left'] as const) {
      const result = skipTurn(createGame({ playerCount: 2 }), 'red', reason);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.events[0]).toEqual({ type: 'turnSkipped', color: 'red', reason });
    }
  });

  it('forfeitGame ends the game for the winner without moving any token', () => {
    const start = createGame({ playerCount: 2 });
    const result = forfeitGame(start, 'yellow', 'red');
    if (!result.ok) throw new Error(result.error.message);
    expect(result.events).toEqual([
      { type: 'gameForfeited', color: 'red' },
      { type: 'gameWon', color: 'yellow' },
    ]);
    expect(result.state).toMatchObject({ winner: 'yellow', turn: { phase: 'finished', color: 'yellow' }, version: start.version + 1 });
    expect(result.state.players).toEqual(start.players);
  });

  it('forfeitGame refuses a finished game or players who aren’t in it', () => {
    const start = createGame({ playerCount: 2 });
    const done = forfeitGame(start, 'red', 'yellow');
    if (!done.ok) throw new Error(done.error.message);
    expect(forfeitGame(done.state, 'yellow', 'red')).toMatchObject({ ok: false, error: { code: 'GAME_FINISHED' } });
    expect(forfeitGame(start, 'green', 'red').ok).toBe(false);
    expect(forfeitGame(start, 'red', 'red').ok).toBe(false);
  });
});

describe('bonus rolls (six, capture, reaching home)', () => {
  const extra = (events: readonly { type: string }[]) => events.filter((e) => e.type === 'extraTurn');

  it('a capture with a non-six earns exactly one extra roll and keeps the streak at zero', () => {
    const state = setup({ tokens: { red: [track(1)], green: [track(progressAt('green', 4))] } });
    const { state: next, events } = rollAndMove(state, 3, 0);
    expect(extra(events)).toEqual([{ type: 'extraTurn', color: 'red', reasons: ['capture'] }]);
    expect(next.turn).toEqual({ color: 'red', phase: 'awaitingRoll', dice: null, consecutiveSixes: 0 });
  });

  it('reaching home with a non-six earns exactly one extra roll', () => {
    const state = setup({ tokens: { red: [lane(2), track(3)] } });
    const { state: next, events } = rollAndMove(state, 4, 0);
    expect(tokensOf(next, 'red')[0]).toEqual(home);
    expect(extra(events)).toEqual([{ type: 'extraTurn', color: 'red', reasons: ['home'] }]);
    expect(next.turn).toMatchObject({ color: 'red', phase: 'awaitingRoll', consecutiveSixes: 0 });
  });

  it('six + capture grants one roll, not two, and the streak counts only the six', () => {
    const state = setup({ tokens: { red: [track(1)], yellow: [track(progressAt('yellow', 7))] } });
    const { state: next, events } = rollAndMove(state, 6, 0);
    expect(extra(events)).toEqual([{ type: 'extraTurn', color: 'red', reasons: ['six', 'capture'] }]);
    expect(next.turn).toEqual({ color: 'red', phase: 'awaitingRoll', dice: null, consecutiveSixes: 1 });
    // One roll only: after it, a plain non-six move passes the turn.
    const { state: after } = rollAndMove(next, 2, 0);
    expect(after.turn.color).toBe('green');
  });

  it('six + reaching home grants one roll', () => {
    const state = setup({ tokens: { red: [track(LAST_TRACK_PROGRESS), track(3)] } });
    const { events } = rollAndMove(state, 6, 0);
    expect(extra(events)).toEqual([{ type: 'extraTurn', color: 'red', reasons: ['six', 'home'] }]);
  });

  it('a capture bonus neither resets nor extends the six streak', () => {
    // Six + capture (streak 1), another six (streak 2): the capture did not reset it…
    let state = setup({ tokens: { red: [track(1), track(30)], green: [track(progressAt('green', 7))] } });
    state = rollAndMove(state, 6, 0).state; // 1 → 7 captures green
    expect(state.turn).toMatchObject({ color: 'red', consecutiveSixes: 1 });
    state = rollAndMove(state, 6, 1).state; // 30 → 36
    expect(state.turn).toMatchObject({ color: 'red', consecutiveSixes: 2 }); // …nor added an extra count
    // …so the next six is the third in a row and forfeits the turn.
    const { events } = expectOk(rollDice(state, 'red', 6));
    expect(eventTypes(events)).toContain('turnForfeited');
  });

  it('the third six is void even when it would have captured', () => {
    const base = setup({ tokens: { red: [track(1)], green: [track(progressAt('green', 7))] } });
    const state = { ...base, turn: { ...base.turn, consecutiveSixes: 2 } };
    const { state: after, events } = expectOk(rollDice(state, 'red', 6));
    expect(eventTypes(events)).toEqual(['diceRolled', 'turnForfeited', 'turnPassed']);
    expect(tokensOf(after, 'green')[0]).toEqual(track(progressAt('green', 7))); // not captured
  });

  it('a non-six capture after two sixes keeps playing from a fresh streak', () => {
    const base = setup({ tokens: { red: [track(1)], green: [track(progressAt('green', 4))] } });
    const state = { ...base, turn: { ...base.turn, consecutiveSixes: 2 } };
    const { state: next, events } = rollAndMove(state, 3, 0);
    expect(extra(events)).toHaveLength(1);
    expect(next.turn).toMatchObject({ color: 'red', phase: 'awaitingRoll', consecutiveSixes: 0 });
  });

  it('winning ends the game instead of granting a bonus', () => {
    const state = setup({ tokens: { red: [home, home, home, lane(5)] } });
    const { state: next, events } = rollAndMove(state, 1, 3);
    expect(extra(events)).toEqual([]);
    expect(next.turn.phase).toBe('finished');
    expect(eventTypes(events).filter((t) => t === 'gameWon')).toHaveLength(1);
  });

  it('a plain non-six move with no capture or home passes the turn', () => {
    const { state: next, events } = rollAndMove(setup({ tokens: { red: [track(1)] } }), 3, 0);
    expect(extra(events)).toEqual([]);
    expect(next.turn.color).toBe('green');
  });

  it('own tokens stack on a normal square and nothing is captured', () => {
    const state = setup({ tokens: { red: [track(1), track(4)] } });
    const { state: next, events } = rollAndMove(state, 3, 0);
    expect(tokensOf(next, 'red').slice(0, 2)).toEqual([track(4), track(4)]);
    expect(eventTypes(events)).not.toContain('tokenCaptured');
    expect(next.turn.color).toBe('green');
  });

  it('a stack of opponents is no blockade: tokens pass over it', () => {
    const at = progressAt('green', 4);
    const state = setup({ tokens: { red: [track(1)], green: [track(at), track(at)] } });
    const { state: next } = rollAndMove(state, 5, 0);
    expect(tokensOf(next, 'red')[0]).toEqual(track(6));
    expect(tokensOf(next, 'green').slice(0, 2)).toEqual([track(at), track(at)]);
  });
});
