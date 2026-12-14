import { create } from 'zustand';
import { DEFAULT_AUDIO_SETTINGS, type AudioSettings } from './AudioManager.ts';

/**
 * Audio preferences, persisted in localStorage so they survive visits.
 * Read back through a schema: anything malformed falls back to defaults.
 */
export const AUDIO_SETTINGS_KEY = 'ludo:audio:v1';
const LEGACY_MUTE_KEY = 'ludo:muted';

// Hand-written validation (no schema library) keeps the landing page bundle small.
const LEVELS = ['master', 'music', 'sfx'] as const;
const FLAGS = ['musicOn', 'sfxOn', 'muted'] as const;

/** Keeps only well-formed fields: levels in [0, 1], flags boolean. */
function cleanSettings(value: unknown): Partial<AudioSettings> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const out: Partial<AudioSettings> = {};
  for (const key of LEVELS) {
    const v = input[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return null;
    out[key] = v;
  }
  for (const key of FLAGS) {
    const v = input[key];
    if (v === undefined) continue;
    if (typeof v !== 'boolean') return null;
    out[key] = v;
  }
  return out;
}

export function loadAudioSettings(storage: Pick<Storage, 'getItem'> | null): AudioSettings {
  if (!storage) return { ...DEFAULT_AUDIO_SETTINGS };
  try {
    const raw = storage.getItem(AUDIO_SETTINGS_KEY);
    if (raw !== null) {
      const clean = cleanSettings(JSON.parse(raw));
      if (clean) return { ...DEFAULT_AUDIO_SETTINGS, ...clean };
    }
    // Earlier versions stored a single mute flag.
    if (storage.getItem(LEGACY_MUTE_KEY) === '1') return { ...DEFAULT_AUDIO_SETTINGS, muted: true };
  } catch {
    /* unreadable storage → defaults */
  }
  return { ...DEFAULT_AUDIO_SETTINGS };
}

function save(settings: AudioSettings): void {
  try {
    localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode etc. — settings still apply for this visit */
  }
}

interface AudioSettingsStore extends AudioSettings {
  set: (patch: Partial<AudioSettings>) => void;
  toggleMuteAll: () => void;
  reset: () => void;
}

const storage = typeof localStorage === 'undefined' ? null : localStorage;

export const useAudioSettings = create<AudioSettingsStore>()((set, get) => {
  const current = (): AudioSettings => {
    const { master, music, sfx, musicOn, sfxOn, muted } = get();
    return { master, music, sfx, musicOn, sfxOn, muted };
  };
  const update = (patch: Partial<AudioSettings>) => {
    const merged = { ...current(), ...patch };
    const valid = cleanSettings(merged);
    if (!valid) return; // ignore impossible values rather than storing them
    const next = { ...DEFAULT_AUDIO_SETTINGS, ...valid };
    set(next);
    save(next);
  };
  return {
    ...loadAudioSettings(storage),
    set: update,
    toggleMuteAll: () => update({ muted: !get().muted }),
    reset: () => update(DEFAULT_AUDIO_SETTINGS),
  };
});

export function selectSettings(s: AudioSettingsStore): AudioSettings {
  return { master: s.master, music: s.music, sfx: s.sfx, musicOn: s.musicOn, sfxOn: s.sfxOn, muted: s.muted };
}
