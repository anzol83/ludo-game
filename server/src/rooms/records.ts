import {
  avatarSchema,
  HOME_LANE_LENGTH,
  LAST_TRACK_PROGRESS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  playerColorSchema,
  TOKENS_PER_PLAYER,
} from '@ludo/shared';
import { z } from 'zod';
import { errorMeta, logger } from '../logger.ts';
import { ROOM_RECORD_VERSION, type RoomRecord, type RoomService } from './roomService.ts';

/**
 * Validation and migration for rooms read back from the database.
 *
 * Stored records are untrusted input: they may come from an older server
 * version, a newer one (during a rollback), or be damaged. Each one is checked
 * on its own before it's restored; a bad record is skipped (and left in the
 * database to expire), never allowed to crash the boot or affect other rooms.
 *
 * Versions:
 *   1 — no schemaVersion field (written before the turn timer).
 *   2 — adds schemaVersion, per-member timeouts / away / awaySince, and endReason.
 */

const int = z.number().int();
const nonNegative = int.nonnegative();
const timestamp = z.number().nonnegative();

const tokenPosition = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('yard') }).strict(),
  z.object({ kind: z.literal('track'), progress: int.min(0).max(LAST_TRACK_PROGRESS) }).strict(),
  z.object({ kind: z.literal('lane'), step: int.min(1).max(HOME_LANE_LENGTH) }).strict(),
  z.object({ kind: z.literal('home') }).strict(),
]);

const gameState = z.object({
  players: z
    .array(z.object({ color: playerColorSchema, tokens: z.array(tokenPosition).length(TOKENS_PER_PLAYER) }))
    .min(MIN_PLAYERS)
    .max(MAX_PLAYERS),
  turn: z.object({
    color: playerColorSchema,
    phase: z.enum(['awaitingRoll', 'awaitingMove', 'finished']),
    dice: int.min(1).max(6).nullable(),
    consecutiveSixes: int.min(0).max(2),
  }),
  winner: playerColorSchema.nullable(),
  version: nonNegative,
});

const stats = z.object({
  rolls: nonNegative,
  sixes: nonNegative,
  captures: nonNegative,
  captured: nonNegative,
  tokensHome: nonNegative,
  turnsSkipped: nonNegative,
});

const summary = z.object({
  startedAt: timestamp,
  endedAt: timestamp.nullable(),
  players: z.partialRecord(playerColorSchema, stats),
});

const memberV1 = z.object({
  id: z.string().min(1).max(64),
  sessionTokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string().min(1).max(64),
  avatar: avatarSchema,
  color: playerColorSchema,
  ready: z.boolean(),
  connected: z.boolean(),
  disconnectedAt: timestamp.nullable(),
  left: z.boolean(),
});
const memberV2 = memberV1.extend({ timeouts: nonNegative, away: z.boolean(), awaySince: timestamp.nullable() });

const roomFields = {
  code: z.string().regex(/^[A-Z0-9]{4,12}$/),
  status: z.enum(['lobby', 'playing', 'finished']),
  hostId: z.string().min(1),
  round: nonNegative,
  game: gameState.nullable(),
  summary: summary.nullable(),
  rematchVotes: z.array(z.string()),
  updatedAt: timestamp,
};

const recordV1 = z.object({ ...roomFields, schemaVersion: z.undefined().optional(), members: z.array(memberV1).min(1).max(MAX_PLAYERS) });
const recordV2 = z.object({
  ...roomFields,
  schemaVersion: z.literal(2),
  members: z.array(memberV2).min(1).max(MAX_PLAYERS),
  endReason: z.enum(['won', 'abandoned', 'forfeit', 'allAway']).nullable(),
});

/** Rules that span fields: a record can be well-formed and still not make sense. */
function consistencyProblem(record: RoomRecord): string | null {
  const ids = new Set(record.members.map((m) => m.id));
  const colors = record.members.map((m) => m.color);
  if (ids.size !== record.members.length) return 'duplicate member ids';
  if (new Set(colors).size !== colors.length) return 'two members share a colour';
  if (!ids.has(record.hostId)) return 'the host is not a member';
  if (record.rematchVotes.some((id) => !ids.has(id))) return 'a rematch vote from a non-member';
  if (record.status !== 'lobby' && !record.game) return `a ${record.status} room without a game`;
  if (record.game) {
    const gameColors = record.game.players.map((p) => p.color);
    if (new Set(gameColors).size !== gameColors.length) return 'a colour appears twice in the game';
    if (gameColors.some((c) => !colors.includes(c))) return 'a game seat without a member';
    if (!gameColors.includes(record.game.turn.color)) return 'the turn belongs to nobody in the game';
    if (record.status === 'playing' && record.game.turn.phase === 'finished') return 'a finished game in a playing room';
    if ((record.game.turn.phase === 'awaitingMove') !== (record.game.turn.dice !== null)) return 'dice and turn phase disagree';
  }
  return null;
}

export type ParsedRecord = { ok: true; record: RoomRecord; migratedFrom: number | null } | { ok: false; reason: string };

/** Validates (and if needed migrates) one stored room. Never throws. */
export function parseRoomRecord(raw: unknown): ParsedRecord {
  try {
    if (typeof raw !== 'object' || raw === null) return { ok: false, reason: 'not an object' };
    const version = (raw as { schemaVersion?: unknown }).schemaVersion;
    let record: RoomRecord;
    let migratedFrom: number | null = null;

    if (version === undefined) {
      const parsed = recordV1.safeParse(raw);
      if (!parsed.success) return { ok: false, reason: `invalid v1 record: ${firstIssue(parsed.error)}` };
      const v1 = parsed.data;
      record = {
        ...v1,
        schemaVersion: ROOM_RECORD_VERSION,
        members: v1.members.map((m) => ({ ...m, timeouts: 0, away: false, awaySince: null })),
        endReason: v1.status === 'finished' ? (v1.game?.winner ? 'won' : 'abandoned') : null,
      };
      migratedFrom = 1;
    } else if (version === ROOM_RECORD_VERSION) {
      const parsed = recordV2.safeParse(raw);
      if (!parsed.success) return { ok: false, reason: `invalid v${ROOM_RECORD_VERSION} record: ${firstIssue(parsed.error)}` };
      record = parsed.data;
    } else if (typeof version === 'number' && version > ROOM_RECORD_VERSION) {
      return { ok: false, reason: `written by a newer server (schema v${version}; this server reads up to v${ROOM_RECORD_VERSION})` };
    } else {
      return { ok: false, reason: `unknown schema version ${JSON.stringify(version)}` };
    }

    const problem = consistencyProblem(record);
    if (problem) return { ok: false, reason: `inconsistent record: ${problem}` };
    return { ok: true, record, migratedFrom };
  } catch (error) {
    return { ok: false, reason: `unreadable record: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.join('.') || '(root)'}: ${issue.message}` : 'unknown problem';
}

/** The room code a raw record claims, for logs (may be absent in a damaged record). */
export function claimedCode(raw: unknown): string | null {
  try {
    const code = (raw as { code?: unknown } | null)?.code;
    return typeof code === 'string' ? code.slice(0, 12) : null;
  } catch {
    return null;
  }
}

export interface RestoreReport {
  restored: number;
  migrated: number;
  skipped: { code: string | null; reason: string }[];
}

/** Most skipped rooms logged one by one; the rest are only counted. */
const MAX_SKIP_LOGS = 20;

/**
 * Restores every valid room into `rooms`. Each room is validated and imported
 * on its own: a bad one is skipped and logged, and can't stop the others or
 * the server. Skipped rows stay in the database and expire by TTL (a newer
 * server version may still be able to read them).
 */
export function restoreRooms(rooms: RoomService, raws: readonly unknown[]): RestoreReport {
  const report: RestoreReport = { restored: 0, migrated: 0, skipped: [] };
  for (const raw of raws) {
    const parsed = parseRoomRecord(raw);
    if (!parsed.ok) {
      report.skipped.push({ code: claimedCode(raw), reason: parsed.reason });
      continue;
    }
    try {
      rooms.importRoom(parsed.record);
      report.restored += 1;
      if (parsed.migratedFrom !== null) report.migrated += 1;
    } catch (error) {
      report.skipped.push({ code: parsed.record.code, reason: `import failed: ${String(errorMeta(error).error)}` });
    }
  }
  report.skipped.slice(0, MAX_SKIP_LOGS).forEach(({ code, reason }) => logger.warn('room.restore_skipped', { code, reason }));
  if (report.skipped.length > MAX_SKIP_LOGS) logger.warn('room.restore_skipped_more', { count: report.skipped.length - MAX_SKIP_LOGS });
  logger.info('rooms.restored', { restored: report.restored, migrated: report.migrated, skipped: report.skipped.length });
  return report;
}
