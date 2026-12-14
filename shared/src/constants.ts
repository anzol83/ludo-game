/**
 * Game-wide constants shared by client and server.
 * The engine (added later) reads these; nothing here depends on React or Socket.IO.
 */

/** Seat order is also turn order: play passes clockwise red → green → yellow → blue. */
export const PLAYER_COLORS = ['red', 'green', 'yellow', 'blue'] as const;

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
export const TOKENS_PER_PLAYER = 4;
export const DICE_FACES = 6;

/** Unambiguous characters only (no 0/O, 1/I/L) so codes survive being read aloud. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;

export const DISPLAY_NAME_MIN_LENGTH = 1;
export const DISPLAY_NAME_MAX_LENGTH = 20;

/** Guest avatars. Shared so the server can validate them. */
export const AVATARS = ['🦊', '🐸', '🐥', '🐳', '🐼', '🦁', '🐙', '🦄', '🐯', '🐨', '🐵', '🐰'] as const;

/** A lobby player who disconnects is removed after this long (they can rejoin with their link). */
export const LOBBY_DISCONNECT_GRACE_MS = 60_000;
/** Rooms with no activity for this long expire and their links stop working. */
export const ROOM_IDLE_TTL_MS = 2 * 60 * 60 * 1000;

// ── Turn timer (server-owned; clients only display it) ────────────────────────

/** Time a player has for each decision — rolling, then moving — before the server skips their turn. */
export const TURN_TIMEOUT_MS = 20_000;
/** Head start before a turn's clock runs, so the previous roll or move can finish animating. */
export const TURN_GRACE_MS = 3_000;
/** Consecutive timeouts after which a player is marked Away. */
export const AWAY_AFTER_TIMEOUTS = 3;
/** An Away player's turns are skipped this soon after they start. */
export const AWAY_SKIP_MS = 5_000;
/** Two-player games: how long the opponent must be Away before the other player may end it by forfeit. */
export const FORFEIT_AFTER_MS = 5 * 60_000;

/** Quick reactions. A fixed set, validated by the server. */
export const REACTIONS = ['👍', '😂', '😮', '😭', '😤', '🔥', '👏', '🎉'] as const;
