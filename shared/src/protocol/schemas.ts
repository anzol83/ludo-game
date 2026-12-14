import { z } from 'zod';
import {
  DISPLAY_NAME_MAX_LENGTH,
  DISPLAY_NAME_MIN_LENGTH,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
} from '../constants.ts';

const roomCodePattern = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);

/** Room codes are case-insensitive for humans; normalised to upper case. */
export const roomCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(roomCodePattern, 'Invalid room code');

export const displayNameSchema = z
  .string()
  .trim()
  .min(DISPLAY_NAME_MIN_LENGTH, 'Name is required')
  .max(DISPLAY_NAME_MAX_LENGTH, `Name must be ${DISPLAY_NAME_MAX_LENGTH} characters or fewer`);

/** Payload for the connectivity check used during setup and health monitoring. */
export const pingPayloadSchema = z.object({
  sentAt: z.number().int().nonnegative(),
});
export type PingPayload = z.infer<typeof pingPayloadSchema>;
