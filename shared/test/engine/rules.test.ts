import { describe, expect, it } from 'vitest';
import {
  FIRST_LANE_PROGRESS,
  HOME_PROGRESS,
  LAST_TRACK_PROGRESS,
  PLAYER_COLORS,
  SAFE_TRACK_INDICES,
  START_INDEX,
  TRACK_LENGTH,
  destinationFor,
  homeEntryIndex,
  isSafeTrackIndex,
  isValidDieValue,
  positionFromProgress,
  progressOf,
  rollDie,
  seededRandom,
  toTrackIndex,
  trackIndexOf,
} from '../../src/index.ts';
import { home, lane, track, yard } from './helpers.ts';

describe('start positions', () => {
  it('spaces the four start squares 13 apart, clockwise from red', () => {
    expect(START_INDEX).toEqual({ red: 0, green: 13, yellow: 26, blue: 39 });
  });
});

describe('safe squares', () => {
  it('are each colour’s start square and the star square 8 ahead of it', () => {
    expect([...SAFE_TRACK_INDICES].sort((a, b) => a - b)).toEqual([0, 8, 13, 21, 26, 34, 39, 47]);
  });

  it('treats ordinary squares as unsafe', () => {
    expect(isSafeTrackIndex(1)).toBe(false);
    expect(isSafeTrackIndex(51)).toBe(false);
  });
});

describe('progress ↔ position', () => {
  it('derives the milestones from the board lengths', () => {
    expect(LAST_TRACK_PROGRESS).toBe(50);
    expect(FIRST_LANE_PROGRESS).toBe(51);
    expect(HOME_PROGRESS).toBe(56);
  });

  it('round-trips every progress value', () => {
    for (let p = 0; p <= HOME_PROGRESS; p++) expect(progressOf(positionFromProgress(p))).toBe(p);
  });

  it('classifies track, lane and home', () => {
    expect(positionFromProgress(0)).toEqual(track(0));
    expect(positionFromProgress(50)).toEqual(track(50));
    expect(positionFromProgress(51)).toEqual(lane(1));
    expect(positionFromProgress(55)).toEqual(lane(5));
    expect(positionFromProgress(56)).toEqual(home);
    expect(progressOf(yard)).toBeNull();
  });

  it('rejects out-of-range progress', () => {
    expect(() => positionFromProgress(-1)).toThrow(RangeError);
    expect(() => positionFromProgress(57)).toThrow(RangeError);
    expect(() => toTrackIndex('red', 51)).toThrow(RangeError);
  });
});

describe.each(PLAYER_COLORS)('%s track mapping', (color) => {
  it('enters the track on its start square', () => {
    expect(toTrackIndex(color, 0)).toBe(START_INDEX[color]);
  });

  it('wraps around the 52-square loop', () => {
    for (let p = 0; p <= LAST_TRACK_PROGRESS; p++) {
      expect(toTrackIndex(color, p)).toBe((START_INDEX[color] + p) % TRACK_LENGTH);
    }
  });

  it('turns into its lane one square before its own start square', () => {
    expect((homeEntryIndex(color) + 1) % TRACK_LENGTH).toBe((START_INDEX[color] + TRACK_LENGTH - 1) % TRACK_LENGTH);
    expect(homeEntryIndex(color)).toBe((START_INDEX[color] + TRACK_LENGTH - 2) % TRACK_LENGTH);
  });

  it('has no shared-track index while in yard, lane or home', () => {
    expect(trackIndexOf(color, yard)).toBeNull();
    expect(trackIndexOf(color, lane(3))).toBeNull();
    expect(trackIndexOf(color, home)).toBeNull();
  });
});

describe('destinationFor', () => {
  it('needs a six to leave the yard', () => {
    for (let d = 1; d <= 5; d++) expect(destinationFor(yard, d)).toBeNull();
    expect(destinationFor(yard, 6)).toEqual(track(0));
  });

  it('crosses from the track into the lane', () => {
    expect(destinationFor(track(48), 5)).toEqual(lane(3));
    expect(destinationFor(track(50), 1)).toEqual(lane(1));
    expect(destinationFor(track(50), 6)).toEqual(home);
  });

  it('requires an exact roll for home', () => {
    expect(destinationFor(lane(3), 3)).toEqual(home);
    expect(destinationFor(lane(3), 4)).toBeNull();
    expect(destinationFor(home, 1)).toBeNull();
  });
});

describe('dice', () => {
  it('validates die values', () => {
    for (let d = 1; d <= 6; d++) expect(isValidDieValue(d)).toBe(true);
    for (const bad of [0, 7, 2.5, -1, Number.NaN, '3', null]) expect(isValidDieValue(bad)).toBe(false);
  });

  it('maps the random range evenly onto 1..6', () => {
    expect(rollDie(() => 0)).toBe(1);
    expect(rollDie(() => 0.999999)).toBe(6);
    expect(rollDie(() => 0.5)).toBe(4);
    expect(() => rollDie(() => 1)).toThrow(RangeError);
  });

  it('produces every face with roughly equal frequency from a seeded source', () => {
    const random = seededRandom(42);
    const counts = [0, 0, 0, 0, 0, 0];
    const rolls = 60_000;
    for (let i = 0; i < rolls; i++) counts[rollDie(random) - 1]! += 1;
    for (const count of counts) expect(Math.abs(count - rolls / 6)).toBeLessThan(rolls * 0.01);
  });

  it('is reproducible for the same seed', () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    for (let i = 0; i < 20; i++) expect(rollDie(a)).toBe(rollDie(b));
  });
});
