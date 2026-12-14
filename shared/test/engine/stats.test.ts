import { describe, expect, it } from 'vitest';
import { applyEventsToStats, emptyStats } from '../../src/index.ts';

describe('game stats', () => {
  it('starts at zero for every player', () => {
    expect(emptyStats(['red', 'blue'])).toEqual({
      red: { rolls: 0, sixes: 0, captures: 0, captured: 0, tokensHome: 0, turnsSkipped: 0 },
      blue: { rolls: 0, sixes: 0, captures: 0, captured: 0, tokensHome: 0, turnsSkipped: 0 },
    });
  });

  it('counts rolls, sixes, captures both ways, tokens home and skipped turns', () => {
    const before = emptyStats(['red', 'green']);
    const after = applyEventsToStats(before, [
      { type: 'diceRolled', color: 'red', value: 6 },
      { type: 'tokenCaptured', by: { color: 'red', token: 0 }, captured: { color: 'green', token: 2 } },
      { type: 'diceRolled', color: 'red', value: 3 },
      { type: 'tokenReachedHome', color: 'red', token: 1 },
      { type: 'turnSkipped', color: 'green', reason: 'away' },
      { type: 'turnPassed', from: 'red', to: 'green' },
    ]);
    expect(after.red).toEqual({ rolls: 2, sixes: 1, captures: 1, captured: 0, tokensHome: 1, turnsSkipped: 0 });
    expect(after.green).toEqual({ rolls: 0, sixes: 0, captures: 0, captured: 1, tokensHome: 0, turnsSkipped: 1 });
    expect(before.red?.rolls).toBe(0); // pure
  });
});
