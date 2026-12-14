import { describe, expect, it } from 'vitest';
import {
  MAX_PLAYERS,
  MIN_PLAYERS,
  PLAYER_COLORS,
  ROOM_CODE_LENGTH,
  displayNameSchema,
  roomCodeSchema,
} from '../src/index.ts';

describe('constants', () => {
  it('has one distinct colour per seat', () => {
    expect(PLAYER_COLORS).toHaveLength(MAX_PLAYERS);
    expect(new Set(PLAYER_COLORS).size).toBe(MAX_PLAYERS);
    expect(MIN_PLAYERS).toBeLessThanOrEqual(MAX_PLAYERS);
  });
});

describe('roomCodeSchema', () => {
  it('accepts a valid code and normalises case and whitespace', () => {
    expect(roomCodeSchema.parse(' abc234 ')).toBe('ABC234');
  });

  it.each(['', 'ABC23', 'ABC2345', 'ABCD0O', 'ABC-23', 'ABCDI1'])('rejects %j', (code) => {
    expect(roomCodeSchema.safeParse(code).success).toBe(false);
  });

  it('expects the configured length', () => {
    expect(roomCodeSchema.safeParse('A'.repeat(ROOM_CODE_LENGTH)).success).toBe(true);
  });
});

describe('displayNameSchema', () => {
  it('trims names', () => {
    expect(displayNameSchema.parse('  AZ  ')).toBe('AZ');
  });

  it('rejects empty and overlong names', () => {
    expect(displayNameSchema.safeParse('   ').success).toBe(false);
    expect(displayNameSchema.safeParse('x'.repeat(21)).success).toBe(false);
  });
});
