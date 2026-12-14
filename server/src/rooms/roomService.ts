import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  AWAY_AFTER_TIMEOUTS,
  AWAY_SKIP_MS,
  FORFEIT_AFTER_MS,
  LOBBY_DISCONNECT_GRACE_MS,
  TURN_GRACE_MS,
  TURN_TIMEOUT_MS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PLAYER_COLORS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  ROOM_IDLE_TTL_MS,
  applyEventsToStats,
  createGame,
  emptyStats,
  forfeitGame,
  moveToken,
  rollDice,
  skipTurn,
  type AppError,
  type EndReason,
  type ForfeitOffer,
  type EngineErrorCode,
  type EngineResult,
  type ErrorCode,
  type GameEvent,
  type GameState,
  type GameSummary,
  type GameUpdate,
  type GuestProfile,
  type PlayerColor,
  type Reaction,
  type ReactionEmoji,
  type RoomPreview,
  type RoomSnapshot,
  type RoomStatus,
  type TurnClock,
} from '@ludo/shared';

/**
 * Authoritative room + game state, kept in memory. Pure logic: no sockets
 * here, and time/randomness/dice are injectable so every rule is unit-testable.
 *
 * Lobby rules:
 *   • 2–4 players; a fifth join is refused. Colours are unique.
 *   • Only the host starts, with ≥2 players, when every other player is ready.
 *   • The host role passes on if the host leaves.
 *   • Nobody new can join once a game has begun; seat holders can reclaim their seat.
 *
 * Game authority (the client only ever *requests*):
 *   • The server rolls the dice.
 *   • An action must come from a seated, active member, for the exact
 *     round + version they saw (stale or duplicate requests are refused),
 *     on that member's own turn, and the engine must accept it.
 *   • Members who leave mid-game keep their seat but their turns are skipped.
 *
 * Turn clock (one per room, tied to the exact game state it was set for):
 *   • Every decision — roll, then move — has TURN_TIMEOUT_MS, starting after a
 *     short grace so the previous move can finish animating.
 *   • On expiry the engine skips the turn (`timeout`). Connected or not, the
 *     same rules apply. After AWAY_AFTER_TIMEOUTS in a row a player is Away:
 *     their turns are skipped after AWAY_SKIP_MS until they act or say they're back.
 *   • Two-player games: once the opponent has been Away for FORFEIT_AFTER_MS,
 *     the other player may end the game by forfeit. If everyone is Away, the game ends.
 */

interface Member {
  id: string;
  /** SHA-256 of the seat's session token. The raw token is only ever sent to its owner. */
  sessionTokenHash: string;
  name: string;
  avatar: GuestProfile['avatar'];
  color: PlayerColor;
  ready: boolean;
  connected: boolean;
  disconnectedAt: number | null;
  left: boolean;
  /** Turns in a row that ran out of time (reset by any action). */
  timeouts: number;
  away: boolean;
  awaySince: number | null;
}

/** The running countdown, for exactly one game state. */
interface Clock {
  round: number;
  version: number;
  color: PlayerColor;
  startsAt: number;
  deadlineAt: number;
  away: boolean;
}

interface Room {
  code: string;
  status: RoomStatus;
  hostId: string;
  members: Member[];
  round: number;
  game: GameState | null;
  summary: GameSummary | null;
  /** Player ids who voted for a rematch (only meaningful once a game has finished). */
  rematchVotes: Set<string>;
  updatedAt: number;
  clock: Clock | null;
  endReason: EndReason | null;
}

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; error: AppError };

export interface Seat {
  room: RoomSnapshot;
  playerId: string;
  sessionToken: string;
  /** True when an existing seat was reclaimed rather than a new one taken. */
  resumed: boolean;
}

export interface LeaveResult {
  /** Updated room, or null if the room closed. */
  room: RoomSnapshot | null;
  /** Game changes caused by leaving mid-game (skipped turns). */
  update: GameUpdate | null;
}

export interface SweepResult {
  changed: RoomSnapshot[];
  removed: { code: string; playerId: string }[];
  expired: string[];
}

/** When the current turn's clock runs out, for the timer that enforces it. */
export interface TurnDeadline {
  round: number;
  version: number;
  inMs: number;
}

/** What a turn timeout changed. */
export interface TimeoutResult {
  update: GameUpdate;
  room: RoomSnapshot;
}

/** Bump when RoomRecord's shape changes; see rooms/records.ts for validation and migration. */
export const ROOM_RECORD_VERSION = 2;

/** A room as stored in the database. Plain JSON; no raw session tokens. */
export interface RoomRecord {
  schemaVersion: typeof ROOM_RECORD_VERSION;
  code: string;
  status: RoomStatus;
  hostId: string;
  members: Member[];
  round: number;
  game: GameState | null;
  summary: GameSummary | null;
  rematchVotes: string[];
  updatedAt: number;
  endReason: EndReason | null;
}

export interface RoomServiceOptions {
  now?: () => number;
  newToken?: () => string;
  newCode?: () => string;
  /** Returns 1–6. Defaults to a cryptographically secure roll. */
  rollDie?: () => number;
  graceMs?: number;
  idleTtlMs?: number;
  /** Turn clock (see the class comment). Defaults come from @ludo/shared. */
  turnTimeoutMs?: number;
  turnGraceMs?: number;
  awaySkipMs?: number;
  awayAfterTimeouts?: number;
  forfeitAfterMs?: number;
  /** Called after any change to a room (for persistence). */
  onChange?: (code: string) => void;
  /** Called when a room is removed. */
  onDelete?: (code: string) => void;
}

const fail = <T>(code: ErrorCode, message: string): ServiceResult<T> => ({ ok: false, error: { code, message } });
const ok = <T>(value: T): ServiceResult<T> => ({ ok: true, value });

const ENGINE_ERRORS: Record<EngineErrorCode, ErrorCode> = {
  GAME_FINISHED: 'GAME_NOT_ACTIVE',
  NOT_YOUR_TURN: 'NOT_YOUR_TURN',
  WRONG_PHASE: 'WRONG_PHASE',
  INVALID_DICE: 'INTERNAL_ERROR',
  INVALID_TOKEN: 'ILLEGAL_MOVE',
  ILLEGAL_MOVE: 'ILLEGAL_MOVE',
};

function randomCode(): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
  return code;
}

const secureToken = () => randomBytes(32).toString('hex');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function tokensMatch(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const NOT_FOUND = 'This room doesn’t exist or has expired';

export class RoomService {
  private readonly rooms = new Map<string, Room>();
  private readonly now: () => number;
  private readonly newToken: () => string;
  private readonly newCode: () => string;
  private readonly rollDie: () => number;
  private readonly graceMs: number;
  private readonly idleTtlMs: number;
  private readonly turnTimeoutMs: number;
  private readonly turnGraceMs: number;
  private readonly awaySkipMs: number;
  private readonly awayAfterTimeouts: number;
  private readonly forfeitAfterMs: number;
  private readonly onChange: (code: string) => void;
  private readonly onDelete: (code: string) => void;

  constructor(options: RoomServiceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.newToken = options.newToken ?? secureToken;
    this.newCode = options.newCode ?? randomCode;
    this.rollDie = options.rollDie ?? (() => randomInt(1, 7));
    this.graceMs = options.graceMs ?? LOBBY_DISCONNECT_GRACE_MS;
    this.idleTtlMs = options.idleTtlMs ?? ROOM_IDLE_TTL_MS;
    this.turnTimeoutMs = options.turnTimeoutMs ?? TURN_TIMEOUT_MS;
    this.turnGraceMs = options.turnGraceMs ?? TURN_GRACE_MS;
    this.awaySkipMs = options.awaySkipMs ?? AWAY_SKIP_MS;
    this.awayAfterTimeouts = options.awayAfterTimeouts ?? AWAY_AFTER_TIMEOUTS;
    this.forfeitAfterMs = options.forfeitAfterMs ?? FORFEIT_AFTER_MS;
    this.onChange = options.onChange ?? (() => undefined);
    this.onDelete = options.onDelete ?? (() => undefined);
  }

  /** Codes of every open room. */
  codes(): string[] {
    return [...this.rooms.keys()];
  }

  /** The persistable form of a room. */
  exportRoom(code: string): RoomRecord | null {
    const room = this.rooms.get(code);
    if (!room) return null;
    return {
      schemaVersion: ROOM_RECORD_VERSION,
      code: room.code,
      status: room.status,
      hostId: room.hostId,
      members: room.members.map((m) => ({ ...m })),
      round: room.round,
      game: room.game,
      summary: room.summary,
      rematchVotes: [...room.rematchVotes],
      updatedAt: room.updatedAt,
      endReason: room.endReason,
    };
  }

  /**
   * Restores a room after a server restart (the record must already be
   * validated; see rooms/records.ts). Everyone starts offline: they reclaim
   * their seats with their session tokens as their browsers reconnect. The
   * current turn gets a fresh clock, since nobody could act while we were down.
   */
  importRoom(record: RoomRecord): void {
    if (this.rooms.has(record.code)) return;
    const now = this.now();
    const room: Room = {
      code: record.code,
      status: record.status,
      hostId: record.hostId,
      members: record.members.map((m) => ({ ...m, connected: false, disconnectedAt: m.disconnectedAt ?? now })),
      round: record.round,
      game: record.game,
      summary: record.summary,
      rematchVotes: new Set(record.rematchVotes),
      updatedAt: record.updatedAt,
      clock: null,
      endReason: record.endReason,
    };
    this.rooms.set(record.code, room);
    this.armClock(room, true);
  }

  get size(): number {
    return this.rooms.size;
  }

  // ── Lobby ────────────────────────────────────────────────────────────────

  create(profile: GuestProfile): Seat {
    let code = this.newCode();
    for (let attempts = 0; this.rooms.has(code); attempts++) {
      if (attempts > 50) throw new Error('Could not allocate a unique room code');
      code = this.newCode();
    }
    const { member: host, token } = this.newMember(profile, profile.preferredColor);
    const room: Room = {
      code,
      status: 'lobby',
      hostId: host.id,
      members: [host],
      round: 0,
      game: null,
      summary: null,
      rematchVotes: new Set(),
      updatedAt: this.now(),
      clock: null,
      endReason: null,
    };
    this.rooms.set(code, room);
    this.onChange(code);
    return { room: this.snapshot(room), playerId: host.id, sessionToken: token, resumed: false };
  }

  peek(code: string): ServiceResult<RoomPreview> {
    const room = this.rooms.get(code);
    if (!room) return fail('ROOM_NOT_FOUND', NOT_FOUND);
    const host = room.members.find((m) => m.id === room.hostId);
    return ok({
      code: room.code,
      status: room.status,
      hostName: host?.name ?? 'Host',
      playerCount: room.members.length,
      takenColors: room.members.map((m) => m.color),
      players: room.members.map(({ name, avatar, color }) => ({ name, avatar, color })),
    });
  }

  join(code: string, profile: GuestProfile, sessionToken?: string): ServiceResult<Seat> {
    const room = this.rooms.get(code);
    if (!room) return fail('ROOM_NOT_FOUND', NOT_FOUND);

    // Reclaim an existing seat (refresh, reconnect, network switch). The token is the only proof of identity.
    if (sessionToken !== undefined) {
      const hash = hashToken(sessionToken);
      const member = room.members.find((m) => !m.left && tokensMatch(m.sessionTokenHash, hash));
      if (member) {
        member.connected = true;
        member.disconnectedAt = null;
        if (room.status === 'lobby') {
          member.name = profile.name;
          member.avatar = profile.avatar;
        }
        this.touch(room);
        return ok({ room: this.snapshot(room), playerId: member.id, sessionToken, resumed: true });
      }
    }

    if (room.status !== 'lobby') return fail('ROOM_IN_PROGRESS', 'This game has already started');
    if (room.members.length >= MAX_PLAYERS) return fail('ROOM_FULL', `This room already has ${MAX_PLAYERS} players`);

    const color = this.isFree(room, profile.preferredColor)
      ? profile.preferredColor
      : PLAYER_COLORS.find((c) => this.isFree(room, c));
    if (!color) return fail('ROOM_FULL', 'No colours left');

    const { member, token } = this.newMember(profile, color);
    room.members.push(member);
    this.touch(room);
    return ok({ room: this.snapshot(room), playerId: member.id, sessionToken: token, resumed: false });
  }

  setColor(code: string, playerId: string, color: PlayerColor): ServiceResult<RoomSnapshot> {
    const found = this.lobbyMember(code, playerId);
    if (!found.ok) return found;
    const { room, member } = found.value;
    if (member.color !== color && !this.isFree(room, color)) {
      return fail('COLOR_TAKEN', 'Someone else already has that colour');
    }
    member.color = color;
    this.touch(room);
    return ok(this.snapshot(room));
  }

  setReady(code: string, playerId: string, ready: boolean): ServiceResult<RoomSnapshot> {
    const found = this.lobbyMember(code, playerId);
    if (!found.ok) return found;
    found.value.member.ready = ready;
    this.touch(found.value.room);
    return ok(this.snapshot(found.value.room));
  }

  start(code: string, playerId: string): ServiceResult<RoomSnapshot> {
    const found = this.lobbyMember(code, playerId);
    if (!found.ok) return found;
    const { room } = found.value;
    if (room.hostId !== playerId) return fail('NOT_HOST', 'Only the host can start the game');
    if (room.members.length < MIN_PLAYERS) return fail('NOT_ENOUGH_PLAYERS', `You need at least ${MIN_PLAYERS} players`);
    const waiting = room.members.filter((m) => m.id !== room.hostId && !m.ready);
    if (waiting.length > 0) {
      return fail('PLAYERS_NOT_READY', `Waiting for ${waiting.map((m) => m.name).join(', ')} to get ready`);
    }
    this.beginRound(room);
    return ok(this.snapshot(room));
  }

  /**
   * After a game ends: vote for (or withdraw from) a rematch. The next round
   * starts automatically once every connected player has voted yes and there
   * are at least two of them; anyone offline who didn't vote is left out.
   */
  rematch(code: string, playerId: string, vote: boolean): ServiceResult<RoomSnapshot> {
    const room = this.rooms.get(code);
    if (!room) return fail('ROOM_NOT_FOUND', NOT_FOUND);
    const member = room.members.find((m) => m.id === playerId && !m.left);
    if (!member) return fail('NOT_IN_ROOM', 'You are not in this room');
    if (room.status !== 'finished') return fail('GAME_NOT_ACTIVE', 'You can vote for a rematch once the game ends');
    if (this.activeMembers(room).length < MIN_PLAYERS) return fail('NOT_ENOUGH_PLAYERS', 'Not enough players left for a rematch');
    if (vote) room.rematchVotes.add(playerId);
    else room.rematchVotes.delete(playerId);
    this.touch(room);
    this.startRematchIfAgreed(room);
    return ok(this.snapshot(room));
  }

  /** A quick reaction from a seated player. */
  react(code: string, playerId: string, emoji: ReactionEmoji): ServiceResult<Reaction> {
    const room = this.rooms.get(code);
    if (!room) return fail('ROOM_NOT_FOUND', NOT_FOUND);
    if (!room.members.some((m) => m.id === playerId && !m.left)) return fail('NOT_IN_ROOM', 'You are not in this room');
    return ok({ id: randomBytes(6).toString('hex'), playerId, emoji });
  }

  /**
   * Leaves the room. In the lobby (or after a game) the seat is freed. During a
   * game the seat is kept so the board stays valid, the player's session is
   * revoked, and their turns are skipped from now on.
   */
  leave(code: string, playerId: string): ServiceResult<LeaveResult> {
    const room = this.rooms.get(code);
    if (!room) return fail('ROOM_NOT_FOUND', NOT_FOUND);
    const member = room.members.find((m) => m.id === playerId && !m.left);
    if (!member) return fail('NOT_IN_ROOM', 'You are not in this room');

    if (room.status !== 'playing') {
      room.rematchVotes.delete(playerId);
      const remaining = this.remove(room, playerId);
      if (remaining && room.status === 'finished') this.startRematchIfAgreed(room);
      return ok({ room: remaining && this.snapshot(room), update: null });
    }

    member.left = true;
    member.connected = false;
    member.disconnectedAt = this.now();
    member.sessionTokenHash = hashToken(this.newToken()); // the old token can no longer reclaim the seat
    if (room.hostId === playerId) this.reassignHost(room);

    const events: GameEvent[] = [];
    if (this.activeMembers(room).length < MIN_PLAYERS) {
      this.endGame(room, 'abandoned'); // nobody left to play against
    } else {
      this.skipAbsent(room, events);
      this.recordStats(room, events);
      if (!this.endIfAllAway(room) && room.clock?.version !== room.game?.version) this.armClock(room, true);
    }
    this.touch(room);
    if (room.members.every((m) => m.left)) {
      this.deleteRoom(room.code);
      return ok({ room: null, update: null });
    }
    return ok({ room: this.snapshot(room), update: events.length > 0 ? this.update(room, events) : null });
  }

  setConnected(code: string, playerId: string, connected: boolean): RoomSnapshot | null {
    const room = this.rooms.get(code);
    const member = room?.members.find((m) => m.id === playerId && !m.left);
    if (!room || !member) return null;
    member.connected = connected;
    member.disconnectedAt = connected ? null : this.now();
    // Someone dropping out may be all the remaining voters were waiting for.
    if (!connected && room.status === 'finished') this.startRematchIfAgreed(room);
    this.onChange(code);
    return this.snapshot(room);
  }

  // ── Game ─────────────────────────────────────────────────────────────────

  roll(code: string, playerId: string, round: number, version: number): ServiceResult<GameUpdate> {
    return this.act(code, playerId, round, version, (game, color) => rollDice(game, color, this.rollDie()));
  }

  move(code: string, playerId: string, round: number, version: number, token: number): ServiceResult<GameUpdate> {
    return this.act(code, playerId, round, version, (game, color) => moveToken(game, color, token));
  }

  // ── Turn clock ────────────────────────────────────────────────────────────

  /** When the current turn runs out (for the room's single timer). Null when no clock is running. */
  turnDeadline(code: string): TurnDeadline | null {
    const room = this.rooms.get(code);
    const clock = room?.status === 'playing' ? room.clock : null;
    if (!clock) return null;
    return { round: clock.round, version: clock.version, inMs: Math.max(0, clock.deadlineAt - this.now()) };
  }

  /**
   * The clock for (round, version) ran out: skip that turn. Returns null — and
   * changes nothing — if the game has moved on since (a stale timer), the
   * clock was re-armed, or it isn't actually due yet.
   */
  expireTurn(code: string, round: number, version: number): TimeoutResult | null {
    const room = this.rooms.get(code);
    const clock = room?.clock;
    if (!room?.game || room.status !== 'playing' || !clock) return null;
    if (clock.round !== round || clock.version !== version || room.round !== round || room.game.version !== version) return null;
    if (this.now() < clock.deadlineAt - 25) return null;
    const member = this.memberForColor(room, room.game.turn.color);
    if (!member) return null;

    const result = skipTurn(room.game, member.color, member.away ? 'away' : 'timeout');
    if (!result.ok) return null;
    room.game = result.state;
    const events = [...result.events];
    if (!member.away) {
      member.timeouts += 1;
      if (member.timeouts >= this.awayAfterTimeouts) {
        member.away = true;
        member.awaySince = this.now();
      }
    }
    this.skipAbsent(room, events);
    this.recordStats(room, events);
    if (!this.endIfAllAway(room)) this.armClock(room, true);
    this.touch(room);
    return { update: this.update(room, events), room: this.snapshot(room) };
  }

  /** "I'm back": clears Away and the timeout count. On your own Away turn, you get a full clock again. */
  back(code: string, playerId: string): ServiceResult<RoomSnapshot> {
    const room = this.rooms.get(code);
    if (!room) return fail('ROOM_NOT_FOUND', NOT_FOUND);
    const member = room.members.find((m) => m.id === playerId && !m.left);
    if (!member) return fail('NOT_IN_ROOM', 'You are not in this room');
    const wasAway = member.away;
    this.markActive(member);
    if (wasAway && room.clock?.away && room.clock.color === member.color) this.armClock(room, false);
    this.touch(room);
    return ok(this.snapshot(room));
  }

  /**
   * Two-player game, opponent Away for at least FORFEIT_AFTER_MS: end the game
   * with `playerId` as the winner. Never automatic — the other player asks.
   */
  claimForfeit(code: string, playerId: string): ServiceResult<{ room: RoomSnapshot; update: GameUpdate }> {
    const room = this.rooms.get(code);
    if (!room) return fail('ROOM_NOT_FOUND', NOT_FOUND);
    const member = room.members.find((m) => m.id === playerId && !m.left);
    if (!member) return fail('NOT_IN_ROOM', 'You are not in this room');
    if (room.status !== 'playing' || !room.game) return fail('GAME_NOT_ACTIVE', 'There is no game in progress');
    const offer = this.forfeitOffer(room);
    if (!offer || offer.awayPlayerId === playerId) {
      return fail('FORFEIT_NOT_ALLOWED', 'You can end the game only when your opponent has been away for a while');
    }
    if (offer.availableInMs > 0) {
      return fail('FORFEIT_NOT_ALLOWED', `You can end the game in ${Math.ceil(offer.availableInMs / 1000)} seconds`);
    }
    const opponent = room.members.find((m) => m.id === offer.awayPlayerId)!;
    const result = forfeitGame(room.game, member.color, opponent.color);
    if (!result.ok) return fail(ENGINE_ERRORS[result.error.code], result.error.message);
    room.game = result.state;
    this.markActive(member);
    this.recordStats(room, result.events);
    this.endGame(room, 'forfeit');
    this.touch(room);
    return ok({ room: this.snapshot(room), update: this.update(room, [...result.events]) });
  }

  // ── Maintenance ──────────────────────────────────────────────────────────

  sweep(): SweepResult {
    const now = this.now();
    const result: SweepResult = { changed: [], removed: [], expired: [] };

    for (const room of [...this.rooms.values()]) {
      const everyoneGone = room.members.every((m) => !m.connected);
      if (now - room.updatedAt >= this.idleTtlMs || (everyoneGone && this.allOfflineSince(room) >= this.graceMs * 5)) {
        this.deleteRoom(room.code);
        result.expired.push(room.code);
        continue;
      }
      if (room.status === 'playing') continue; // seats are kept for the whole game

      const stale = room.members.filter(
        (m) => !m.connected && m.disconnectedAt !== null && now - m.disconnectedAt >= this.graceMs,
      );
      if (stale.length === 0) continue;
      let snapshot: RoomSnapshot | null = null;
      for (const member of stale) {
        result.removed.push({ code: room.code, playerId: member.id });
        snapshot = this.remove(room, member.id);
      }
      if (snapshot) result.changed.push(snapshot);
      else result.expired.push(room.code);
    }
    return result;
  }

  isAway(code: string, playerId: string): boolean {
    return this.rooms.get(code)?.members.find((m) => m.id === playerId)?.away ?? false;
  }

  snapshotOf(code: string): RoomSnapshot | null {
    const room = this.rooms.get(code);
    return room ? this.snapshot(room) : null;
  }

  // ── internals ────────────────────────────────────────────────────────────

  private act(
    code: string,
    playerId: string,
    round: number,
    version: number,
    run: (game: GameState, color: PlayerColor) => EngineResult,
  ): ServiceResult<GameUpdate> {
    const room = this.rooms.get(code);
    if (!room) return fail('ROOM_NOT_FOUND', NOT_FOUND);
    const member = room.members.find((m) => m.id === playerId && !m.left);
    if (!member) return fail('NOT_IN_ROOM', 'You are not in this room');
    if (room.status !== 'playing' || !room.game) return fail('GAME_NOT_ACTIVE', 'There is no game in progress');
    if (round !== room.round || version !== room.game.version) {
      return fail('STALE_STATE', 'The game moved on — refreshing your board');
    }
    if (room.game.turn.color !== member.color) {
      return fail('NOT_YOUR_TURN', 'It’s not your turn');
    }

    const result = run(room.game, member.color);
    if (!result.ok) return fail(ENGINE_ERRORS[result.error.code], result.error.message);

    room.game = result.state;
    this.markActive(member); // acting proves they're here
    const events = [...result.events];
    if (result.state.turn.phase !== 'finished') this.skipAbsent(room, events);
    this.recordStats(room, events);
    if (result.state.turn.phase === 'finished') this.endGame(room, 'won');
    else this.armClock(room, true);
    this.touch(room);
    return ok(this.update(room, events));
  }

  /** Skips straight past seats whose players have left the game. */
  private skipAbsent(room: Room, events: GameEvent[]): void {
    for (let guard = 0; guard < MAX_PLAYERS && room.game && room.game.turn.phase !== 'finished'; guard++) {
      const member = this.memberForColor(room, room.game.turn.color);
      if (!member?.left) return;
      const result = skipTurn(room.game, member.color, 'left');
      if (!result.ok) return;
      room.game = result.state;
      events.push(...result.events);
    }
  }

  private beginRound(room: Room): void {
    room.round += 1;
    room.status = 'playing';
    room.endReason = null;
    room.game = createGame({ colors: room.members.map((m) => m.color) });
    room.summary = { startedAt: this.now(), endedAt: null, players: emptyStats(room.game.players.map((p) => p.color)) };
    room.rematchVotes.clear();
    for (const member of room.members) {
      member.ready = false;
      this.markActive(member);
    }
    this.armClock(room, true);
    this.touch(room);
  }

  /** Starts the clock for the current decision. `grace` lets the previous move finish animating first. */
  private armClock(room: Room, grace: boolean): void {
    if (room.status !== 'playing' || !room.game || room.game.turn.phase === 'finished') {
      room.clock = null;
      return;
    }
    const now = this.now();
    const member = this.memberForColor(room, room.game.turn.color);
    const away = member?.away ?? false;
    // An Away player's turn is skipped quickly — but never before the previous move has finished on screen.
    const startsAt = away ? now : now + (grace ? this.turnGraceMs : 0);
    const deadlineAt = away ? now + Math.max(this.awaySkipMs, grace ? this.turnGraceMs : 0) : startsAt + this.turnTimeoutMs;
    room.clock = { round: room.round, version: room.game.version, color: room.game.turn.color, startsAt, deadlineAt, away };
  }

  private markActive(member: Member): void {
    member.timeouts = 0;
    member.away = false;
    member.awaySince = null;
  }

  private endGame(room: Room, reason: EndReason): void {
    room.status = 'finished';
    room.endReason = reason;
    room.clock = null;
    if (room.summary) room.summary = { ...room.summary, endedAt: this.now() };
  }

  /** Ends the game when every remaining player is Away (nobody is playing). */
  private endIfAllAway(room: Room): boolean {
    if (room.status !== 'playing') return false;
    const active = this.activeMembers(room);
    if (active.length === 0 || !active.every((m) => m.away)) return false;
    this.endGame(room, 'allAway');
    return true;
  }

  private forfeitOffer(room: Room): ForfeitOffer | null {
    if (room.status !== 'playing') return null;
    const active = this.activeMembers(room);
    if (active.length !== MIN_PLAYERS) return null;
    const away = active.filter((m) => m.away);
    const away1 = away[0];
    if (away.length !== 1 || !away1 || away1.awaySince === null) return null;
    return { awayPlayerId: away1.id, availableInMs: Math.max(0, away1.awaySince + this.forfeitAfterMs - this.now()) };
  }

  private clockView(room: Room): TurnClock | null {
    const clock = room.status === 'playing' ? room.clock : null;
    if (!clock) return null;
    const now = this.now();
    return {
      round: clock.round,
      version: clock.version,
      color: clock.color,
      startsInMs: Math.max(0, clock.startsAt - now),
      durationMs: Math.max(0, clock.deadlineAt - Math.max(now, clock.startsAt)),
      totalMs: clock.deadlineAt - clock.startsAt,
      away: clock.away,
    };
  }

  private startRematchIfAgreed(room: Room): void {
    if (room.status !== 'finished') return;
    const active = this.activeMembers(room);
    const voters = active.filter((m) => room.rematchVotes.has(m.id));
    const holdouts = active.filter((m) => m.connected && !room.rematchVotes.has(m.id));
    if (voters.length < MIN_PLAYERS || holdouts.length > 0) return;
    room.members = voters;
    if (!voters.some((m) => m.id === room.hostId)) room.hostId = (voters.find((m) => m.connected) ?? voters[0]!).id;
    this.beginRound(room);
  }

  private recordStats(room: Room, events: readonly GameEvent[]): void {
    if (room.summary && events.length > 0) {
      room.summary = { ...room.summary, players: applyEventsToStats(room.summary.players, events) };
    }
  }

  private newMember(profile: GuestProfile, color: PlayerColor): { member: Member; token: string } {
    const token = this.newToken();
    const member: Member = {
      id: randomBytes(8).toString('hex'),
      sessionTokenHash: hashToken(token),
      name: profile.name,
      avatar: profile.avatar,
      color,
      ready: false,
      connected: true,
      disconnectedAt: null,
      left: false,
      timeouts: 0,
      away: false,
      awaySince: null,
    };
    return { member, token };
  }

  private memberForColor(room: Room, color: PlayerColor): Member | undefined {
    return room.members.find((m) => m.color === color);
  }

  private activeMembers(room: Room): Member[] {
    return room.members.filter((m) => !m.left);
  }

  private isFree(room: Room, color: PlayerColor): boolean {
    return !room.members.some((m) => m.color === color);
  }

  private lobbyMember(code: string, playerId: string): ServiceResult<{ room: Room; member: Member }> {
    const room = this.rooms.get(code);
    if (!room) return fail('ROOM_NOT_FOUND', NOT_FOUND);
    const member = room.members.find((m) => m.id === playerId && !m.left);
    if (!member) return fail('NOT_IN_ROOM', 'You are not in this room');
    if (room.status !== 'lobby') return fail('ROOM_IN_PROGRESS', 'The game has already started');
    return ok({ room, member });
  }

  private reassignHost(room: Room): void {
    const candidates = room.members.filter((m) => !m.left && m.id !== room.hostId);
    const next = candidates.find((m) => m.connected) ?? candidates[0];
    if (next) {
      room.hostId = next.id;
      next.ready = false;
    }
  }

  private remove(room: Room, playerId: string): RoomSnapshot | null {
    if (room.hostId === playerId) this.reassignHost(room);
    room.members = room.members.filter((m) => m.id !== playerId);
    if (room.members.filter((m) => !m.left).length === 0) {
      this.deleteRoom(room.code);
      return null;
    }
    this.touch(room);
    return this.snapshot(room);
  }

  private allOfflineSince(room: Room): number {
    const latest = Math.max(...room.members.map((m) => m.disconnectedAt ?? this.now()));
    return this.now() - latest;
  }

  private touch(room: Room): void {
    room.updatedAt = this.now();
    this.onChange(room.code);
  }

  private deleteRoom(code: string): void {
    if (this.rooms.delete(code)) this.onDelete(code);
  }

  private update(room: Room, events: GameEvent[]): GameUpdate {
    if (!room.game) throw new Error('No game to report');
    return { code: room.code, round: room.round, game: room.game, events, clock: this.clockView(room) };
  }

  private snapshot(room: Room): RoomSnapshot {
    return {
      code: room.code,
      status: room.status,
      hostId: room.hostId,
      players: room.members.map(({ id, name, avatar, color, ready, connected, left, away }) => ({
        id,
        name,
        avatar,
        color,
        ready,
        connected,
        left,
        away,
      })),
      round: room.round,
      game: room.game,
      summary: room.summary,
      rematchVotes: room.status === 'finished' ? [...room.rematchVotes] : [],
      clock: this.clockView(room),
      endReason: room.status === 'finished' ? room.endReason : null,
      forfeit: this.forfeitOffer(room),
    };
  }
}
