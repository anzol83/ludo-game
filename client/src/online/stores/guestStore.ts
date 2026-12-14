import '../lib/zodConfig.ts';
import { guestProfileSchema, ROOM_IDLE_TTL_MS, sessionTokenSchema, type GuestProfile } from '@ludo/shared';
import { z } from 'zod';
import { create } from 'zustand';

/**
 * Guest identity for this browser: the profile and, per room, the seat
 * recovery token. Kept in localStorage so a player who closes the tab (or
 * opens the invite link in another browser tab or app) can reclaim their seat.
 *
 * Every tab of the browser shares it, so a second tab on the same room reclaims
 * the same seat (the server hands it over; the old tab shows "opened in another
 * tab") rather than taking a new one. Everything read back is re-validated, and
 * seats expire after a while, so tampered or stale data is simply dropped.
 * Tokens are only ever sent to the game server, never shown or logged.
 */

const PROFILE_KEY = 'ludo:guest';
const SEATS_KEY = 'ludo:seats';
/** Rooms expire after ROOM_IDLE_TTL_MS without activity; keep a seat a little longer than that. */
export const SEAT_TTL_MS = ROOM_IDLE_TTL_MS + 60 * 60_000;

const seatSchema = z.object({
  playerId: z.string().min(1).max(64),
  sessionToken: sessionTokenSchema,
  /** When this seat was last used (ms since epoch). Missing in older saves. */
  savedAt: z.number().int().nonnegative().optional(),
});
const seatsSchema = z.record(z.string(), seatSchema);
export type SavedSeat = z.infer<typeof seatSchema>;

const local = () => (typeof localStorage === 'undefined' ? null : localStorage);
const session = () => (typeof sessionStorage === 'undefined' ? null : sessionStorage);

function read<T>(storage: Storage | null, key: string, schema: z.ZodType<T>): T | null {
  try {
    const raw = storage?.getItem(key) ?? null;
    if (raw === null) return null;
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    local()?.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable (private mode quota etc.) — identity lasts for this page only */
  }
}

/** Valid, unexpired seats; earlier versions kept them per tab, so those are picked up once. */
function readSeats(now = Date.now()): Record<string, SavedSeat> {
  const legacy = read(session(), SEATS_KEY, seatsSchema) ?? {};
  const stored = { ...legacy, ...(read(local(), SEATS_KEY, seatsSchema) ?? {}) };
  return Object.fromEntries(
    Object.entries(stored)
      .map(([code, seat]) => [code, { ...seat, savedAt: seat.savedAt ?? now }] as const)
      .filter(([, seat]) => now - seat.savedAt < SEAT_TTL_MS),
  );
}

function readProfile(): GuestProfile | null {
  return read(local(), PROFILE_KEY, guestProfileSchema) ?? read(session(), PROFILE_KEY, guestProfileSchema);
}

interface GuestStore {
  profile: GuestProfile | null;
  seats: Record<string, SavedSeat>;
  saveProfile: (profile: GuestProfile) => void;
  saveSeat: (code: string, seat: Omit<SavedSeat, 'savedAt'>) => void;
  forgetSeat: (code: string) => void;
  /** Re-reads storage (another tab may have saved or forgotten a seat). */
  refresh: () => void;
}

export const useGuest = create<GuestStore>()((set) => ({
  profile: readProfile(),
  seats: readSeats(),

  saveProfile: (profile) => {
    write(PROFILE_KEY, profile);
    set({ profile });
  },
  saveSeat: (code, seat) => {
    const seats = { ...readSeats(), [code]: { ...seat, savedAt: Date.now() } };
    write(SEATS_KEY, seats);
    set({ seats });
  },
  forgetSeat: (code) => {
    const { [code]: _removed, ...seats } = readSeats();
    write(SEATS_KEY, seats);
    try {
      // Also drop a legacy per-tab copy, or it would come back on the next read.
      const legacy = read(session(), SEATS_KEY, seatsSchema);
      if (legacy && code in legacy) {
        const { [code]: _gone, ...rest } = legacy;
        session()?.setItem(SEATS_KEY, JSON.stringify(rest));
      }
    } catch {
      /* ignore */
    }
    set({ seats });
  },
  refresh: () => set({ seats: readSeats(), profile: readProfile() }),
}));

// Keep every tab's view in sync when another tab saves or forgets a seat.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === SEATS_KEY || event.key === PROFILE_KEY) useGuest.getState().refresh();
  });
}
