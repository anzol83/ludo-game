import type {
  AckResult,
  AppError,
  ErrorCode,
  GuestProfile,
  JoinedRoom,
  LeftReason,
  PlayerColor,
  RoomPreview,
  RoomSnapshot,
} from '@ludo/shared';
import { create } from 'zustand';
import { socket } from '../../lib/socket.ts';
import { request } from '../lib/request.ts';
import { useGuest } from './guestStore.ts';
import { useTurnClock } from './turnClockStore.ts';

/**
 * Client view of the room this tab is in. The server is the source of truth:
 * every action is a request, and the UI updates from the server's
 * `room:updated` broadcasts (or the ack), never optimistically.
 */

export type RoomPhase =
  | 'idle'
  | 'checking' // looking the room up from an invite link
  | 'joinable' // room exists; waiting for the visitor to confirm their profile
  | 'joining'
  | 'inRoom'
  | 'unavailable' // not found / expired / full / already started
  | 'left'; // seat lost (opened elsewhere, removed, expired)

type Action = 'color' | 'ready' | 'start' | 'rematch' | 'leave' | 'back' | 'forfeit';

interface RoomStore {
  phase: RoomPhase;
  code: string | null;
  preview: RoomPreview | null;
  room: RoomSnapshot | null;
  playerId: string | null;
  error: AppError | null;
  leftReason: LeftReason | null;
  pending: Action | null;
  /** Transient message for failed lobby actions. */
  toast: { id: number; text: string } | null;
  /**
   * This browser had a seat here, and the server refused it for good (it was
   * closed when the player left, or the room ended). Lets the page say so.
   */
  seatClosed: boolean;

  open: (code: string) => Promise<void>;
  create: (profile: GuestProfile) => Promise<string | null>;
  join: (code: string, profile: GuestProfile) => Promise<boolean>;
  setColor: (color: PlayerColor) => Promise<void>;
  setReady: (ready: boolean) => Promise<void>;
  start: () => Promise<void>;
  /** Vote for (or withdraw from) a rematch after a game. */
  voteRematch: (vote: boolean) => Promise<void>;
  /** "I'm back": clear Away status. */
  back: () => Promise<void>;
  /** Two-player game, opponent Away long enough: end it by forfeit. */
  claimForfeit: () => Promise<void>;
  /** Re-fetches the room (and game) by reclaiming our seat — used after stale-state errors. */
  resync: () => Promise<void>;
  leave: () => Promise<void>;
  reset: () => void;
}

let toastId = 0;

/**
 * Server answers that prove a saved seat can no longer be reclaimed: the room
 * is gone, or the room exists and the server checked our token and refused it.
 * Anything else (timeouts, offline, rate limits, a busy or restarting server)
 * is temporary and must never cost a player their seat.
 */
const SEAT_GONE: readonly ErrorCode[] = ['ROOM_NOT_FOUND', 'ROOM_IN_PROGRESS', 'ROOM_FULL', 'NOT_IN_ROOM', 'VALIDATION_ERROR'];
export const isSeatGone = (code: ErrorCode): boolean => SEAT_GONE.includes(code);
/** Errors worth retrying automatically (the UI offers "Try again" for these too). */
export const isRetryable = (code: ErrorCode): boolean =>
  code === 'INTERNAL_ERROR' || code === 'RATE_LIMITED' || code === 'SERVER_BUSY';

/**
 * Runs `fn` while holding a per-room lock shared by every tab of this browser
 * (Web Locks API), so two tabs can't both take a new seat in the same room.
 * Without the API, runs it directly.
 */
async function withSeatLock<T>(code: string, fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks) return fn();
  return locks.request(`ludo-seat-${code}`, fn);
}

/** Backoff for automatic reclaim attempts after a temporary failure. */
export const RECLAIM_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;

export const useRoom = create<RoomStore>()((set, get) => {
  const enter = ({ room, playerId, sessionToken }: JoinedRoom) => {
    useGuest.getState().saveSeat(room.code, { playerId, sessionToken });
    useTurnClock.getState().apply(room.round, room.game?.version ?? 0, room.clock);
    set({ phase: 'inRoom', code: room.code, room, playerId, error: null, leftReason: null, preview: null });
  };

  const showToast = (text: string) => set({ toast: { id: ++toastId, text } });

  // ── Automatic retries after temporary failures ─────────────────────────────
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryAttempt = 0;
  let opening: string | null = null;
  let resyncing: Promise<void> | null = null;

  const cancelRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  };
  const resetRetry = () => {
    cancelRetry();
    retryAttempt = 0;
  };
  /** Runs `run` again after a growing delay, unless the tab has moved on to another room. */
  const scheduleRetry = (code: string, run: () => void) => {
    cancelRetry();
    const delay = RECLAIM_BACKOFF_MS[Math.min(retryAttempt, RECLAIM_BACKOFF_MS.length - 1)]!;
    retryAttempt++;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (get().code === code) run();
    }, delay);
  };

  /** Runs a room action; failures become a toast, successes arrive via broadcast. */
  const act = async (action: Action, send: () => Promise<AckResult<RoomSnapshot>>) => {
    if (get().pending) return;
    set({ pending: action });
    const result = await send();
    set({ pending: null });
    if (result.ok) set({ room: result.data });
    else if (result.error.code === 'ROOM_NOT_FOUND') set({ phase: 'left', leftReason: 'removed' });
    // This connection isn't mapped to our seat (yet) — e.g. right after a reconnect.
    // Reclaiming decides whether the seat still exists; never assume it's gone.
    else if (result.error.code === 'NOT_IN_ROOM') void get().resync();
    else showToast(result.error.message);
  };

  return {
    phase: 'idle',
    code: null,
    preview: null,
    room: null,
    playerId: null,
    error: null,
    leftReason: null,
    pending: null,
    toast: null,
    seatClosed: false,

    open: async (code) => {
      const current = get();
      if (current.code === code && (current.phase === 'inRoom' || current.phase === 'joining')) return;
      if (opening === code) return; // already looking this room up
      if (current.code !== code) resetRetry();
      cancelRetry();
      opening = code;
      try {
        set({ phase: 'checking', code, preview: null, room: null, playerId: null, error: null, leftReason: null, seatClosed: false });
        useGuest.getState().refresh(); // another tab may have taken or given up a seat here
        const unavailable = (error: AppError) => {
          set({ phase: 'unavailable', error });
          // Temporary problem: keep trying in the background (and on reconnect).
          if (isRetryable(error.code)) scheduleRetry(code, () => void get().open(code));
        };

        const seat = useGuest.getState().seats[code];
        const profile = useGuest.getState().profile;
        if (seat && profile) {
          // Returning to a room we hold a seat in (refresh, reopened link): reclaim it.
          const resumed = await request('room:join', { code, profile, sessionToken: seat.sessionToken });
          if (get().code !== code) return;
          if (resumed.ok) {
            resetRetry();
            return enter(resumed.data);
          }
          // Only a definitive answer from the server ends the seat. A timeout or a
          // restarting server must not: the token is the only way back in.
          if (!isSeatGone(resumed.error.code)) return unavailable(resumed.error);
          useGuest.getState().forgetSeat(code);
          set({ seatClosed: true });
        }

        const result = await request('room:peek', { code });
        if (get().code !== code) return;
        if (!result.ok) return unavailable(result.error);
        resetRetry();
        const preview = result.data;
        if (preview.status !== 'lobby') {
          set({ phase: 'unavailable', preview, error: { code: 'ROOM_IN_PROGRESS', message: 'This game has already started' } });
        } else if (preview.playerCount >= 4) {
          set({ phase: 'unavailable', preview, error: { code: 'ROOM_FULL', message: 'This room already has 4 players' } });
        } else {
          set({ phase: 'joinable', preview });
        }
      } finally {
        if (opening === code) opening = null;
      }
    },

    create: async (profile) => {
      set({ phase: 'joining', error: null });
      const result = await request('room:create', { profile });
      if (!result.ok) {
        set({ phase: 'idle', error: result.error });
        return null;
      }
      enter(result.data);
      return result.data.room.code;
    },

    join: async (code, profile) => {
      set({ phase: 'joining', error: null });
      // One tab at a time: if another tab of this browser already took a seat
      // here, reclaim that seat instead of taking a second one.
      const result = await withSeatLock(code, async () => {
        useGuest.getState().refresh();
        const seat = useGuest.getState().seats[code];
        const reply = await request('room:join', seat ? { code, profile, sessionToken: seat.sessionToken } : { code, profile });
        if (reply.ok) useGuest.getState().saveSeat(reply.data.room.code, { playerId: reply.data.playerId, sessionToken: reply.data.sessionToken });
        else if (seat && isSeatGone(reply.error.code)) useGuest.getState().forgetSeat(code);
        return reply;
      });
      if (get().code !== code) return false;
      if (result.ok) {
        enter(result.data);
        return true;
      }
      const fatal = ['ROOM_NOT_FOUND', 'ROOM_FULL', 'ROOM_IN_PROGRESS'].includes(result.error.code);
      set({ phase: fatal ? 'unavailable' : 'joinable', error: result.error });
      return false;
    },

    setColor: (color) => act('color', () => request('room:setColor', { color })),
    setReady: (ready) => act('ready', () => request('room:setReady', { ready })),
    start: () => act('start', () => request('room:start', {})),
    voteRematch: (vote) => act('rematch', () => request('room:rematch', { vote })),
    back: () => act('back', () => request('room:back', {})),
    claimForfeit: () => act('forfeit', () => request('room:forfeit', {})),

    resync: () => {
      if (resyncing) return resyncing; // one reclaim at a time
      const run = async () => {
        const { code } = get();
        const seat = code ? useGuest.getState().seats[code] : undefined;
        const profile = useGuest.getState().profile;
        if (!code || !seat || !profile) return;
        cancelRetry();
        const result = await request('room:join', { code, profile, sessionToken: seat.sessionToken });
        if (get().code !== code) return;
        if (result.ok) {
          resetRetry();
          const { room } = result.data;
          useTurnClock.getState().apply(room.round, room.game?.version ?? 0, room.clock);
          set({ room, playerId: result.data.playerId });
        } else if (isSeatGone(result.error.code)) {
          useGuest.getState().forgetSeat(code);
          set({ phase: 'left', leftReason: 'removed' });
        } else {
          // Temporary: stay on the board and keep reclaiming until the server answers.
          scheduleRetry(code, () => void get().resync());
        }
      };
      resyncing = run().finally(() => {
        resyncing = null;
      });
      return resyncing;
    },

    leave: async () => {
      const { code } = get();
      resetRetry();
      set({ pending: 'leave' });
      await request('room:leave', {});
      if (code) useGuest.getState().forgetSeat(code);
      get().reset();
    },

    reset: () => {
      resetRetry();
      useTurnClock.getState().reset();
      set({
        phase: 'idle',
        code: null,
        preview: null,
        room: null,
        playerId: null,
        error: null,
        leftReason: null,
        pending: null,
        toast: null,
        seatClosed: false,
      });
    },
  };
});

// ── Server pushes ─────────────────────────────────────────────────────────
socket.on('room:updated', (room) => {
  const { code, phase } = useRoom.getState();
  if (code === room.code && phase === 'inRoom') useRoom.setState({ room });
});

socket.on('room:left', ({ code, reason }) => {
  const state = useRoom.getState();
  if (state.code !== code) return;
  if (reason !== 'replaced') useGuest.getState().forgetSeat(code);
  useRoom.setState({ phase: 'left', leftReason: reason, pending: null });
});

// After a real reconnect (not a recovered session) the server no longer maps
// this socket to our seat, so reclaim it with the saved session token. The
// returned snapshot brings the board up to date with anything we missed.
socket.on('connect', () => {
  const { phase, code, error } = useRoom.getState();
  if (phase === 'inRoom' && !socket.recovered) void useRoom.getState().resync();
  // Connectivity is back: retry a room lookup that failed for a temporary reason now, not after the backoff.
  else if (phase === 'unavailable' && code && error && isRetryable(error.code)) void useRoom.getState().open(code);
});

if (import.meta.env.DEV && typeof window !== 'undefined') {
  // Exposed for browser-driven tests only; stripped from production builds.
  (window as unknown as { __ludoRoom?: unknown }).__ludoRoom = useRoom;
}
