import { describe, expect, it } from 'vitest';
import { extractRoomCode } from './JoinRoomSheet.tsx';

describe('extractRoomCode', () => {
  it('normalises typed codes', () => {
    expect(extractRoomCode('abc234')).toBe('ABC234');
    expect(extractRoomCode(' ab-c 2 3 4 ')).toBe('ABC234');
  });

  it('pulls the code out of a pasted invite link', () => {
    expect(extractRoomCode('Join me! https://ludo.example/room/xk7p2m?ref=chat')).toBe('XK7P2M');
  });

  it('drops ambiguous characters and caps the length', () => {
    expect(extractRoomCode('O0I1LABCDEFGH')).toBe('ABCDEF');
  });
});
