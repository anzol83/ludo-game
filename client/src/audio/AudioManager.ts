/**
 * AudioManager — every sound in Ludo Social goes through here.
 *
 *   master ─┬─ music bus ── duck ── (current loop, crossfaded)
 *           └─ sfx bus ── (one short-lived source per effect)
 *
 * • Nothing is created or played until the first user gesture (browser
 *   autoplay rules; iOS also needs the context resumed *inside* the gesture).
 * • Important effects are fetched up front and decoded on unlock; music is
 *   fetched when its scene is first needed.
 * • Each effect has a voice cap and a minimum gap so rapid triggers never pile up.
 * • Music loops sample-accurately between loop points rendered into the files.
 * • The context is suspended while the tab is hidden and closed on dispose.
 *
 * It knows nothing about React or the game: UI and stores call `play`,
 * `setMusic` and `applySettings`.
 */
import assets from './assets.json';

export type SoundId = keyof typeof assets.sfx;
export type MusicScene = 'lobby' | 'game';

export interface AudioSettings {
  /** 0–1 */
  master: number;
  music: number;
  sfx: number;
  musicOn: boolean;
  sfxOn: boolean;
  /** Mute all. */
  muted: boolean;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  master: 0.8,
  music: 0.55,
  sfx: 0.9,
  musicOn: true,
  sfxOn: true,
  muted: false,
};

interface SoundRule {
  /** Mix level of this effect relative to the others. */
  gain: number;
  /** Simultaneous copies allowed; the oldest is cut when exceeded. */
  maxVoices: number;
  /** Ignore re-triggers closer together than this. */
  minGapMs: number;
  /** Fetch on startup (vs. on first use). */
  preload: boolean;
}

export const SOUND_RULES: Readonly<Record<SoundId, SoundRule>> = {
  'dice-roll': { gain: 0.8, maxVoices: 1, minGapMs: 150, preload: true },
  'dice-land': { gain: 0.9, maxVoices: 2, minGapMs: 80, preload: true },
  six: { gain: 0.65, maxVoices: 1, minGapMs: 300, preload: true },
  'token-select': { gain: 0.7, maxVoices: 2, minGapMs: 60, preload: true },
  'token-step': { gain: 0.45, maxVoices: 3, minGapMs: 40, preload: true },
  'token-out': { gain: 0.7, maxVoices: 2, minGapMs: 80, preload: true },
  capture: { gain: 0.9, maxVoices: 2, minGapMs: 150, preload: true },
  turn: { gain: 0.6, maxVoices: 1, minGapMs: 500, preload: true },
  'home-lane': { gain: 0.6, maxVoices: 1, minGapMs: 200, preload: true },
  home: { gain: 0.8, maxVoices: 1, minGapMs: 300, preload: true },
  win: { gain: 0.85, maxVoices: 1, minGapMs: 2000, preload: true },
  reaction: { gain: 0.55, maxVoices: 3, minGapMs: 120, preload: true },
  'ui-tap': { gain: 0.5, maxVoices: 2, minGapMs: 45, preload: true },
  'no-move': { gain: 0.6, maxVoices: 1, minGapMs: 300, preload: true },
};

const MUSIC_FILES: Readonly<Record<MusicScene, keyof typeof assets.music>> = {
  lobby: 'music-lobby',
  game: 'music-game',
};

/** Music sits well under effects: at default settings it's ~12 dB below. */
const MUSIC_TRIM = 0.55;
/** Hard cap on effect voices across all sounds. */
const MAX_TOTAL_VOICES = 24;
const MUSIC_FADE_IN_S = 0.9;
const MUSIC_FADE_OUT_S = 0.6;
const GAIN_SMOOTHING_S = 0.04;

export interface PlayOptions {
  /** Start this many ms from now (scheduled sample-accurately). */
  delayMs?: number;
  /** Playback rate — also shifts pitch (1 = original). */
  rate?: number;
  /** Extra gain multiplier for this one play. */
  gain?: number;
}

export interface AudioEvent {
  readonly type: 'sfx' | 'music' | 'skip';
  readonly id: string;
  readonly at: number;
  readonly reason?: string;
}

interface Voice {
  source: AudioBufferSourceNode;
  endsAt: number;
}

interface MusicPlayer {
  scene: MusicScene;
  source: AudioBufferSourceNode;
  gain: GainNode;
}

export interface AudioManagerDeps {
  createContext: () => AudioContext;
  fetchAudio: (url: string) => Promise<ArrayBuffer>;
  baseUrl: string;
  now: () => number;
}

/** Perceptual volume curve: sliders feel even across their range. */
const curve = (value: number) => Math.min(1, Math.max(0, value)) ** 2;

export class AudioManager {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private duck: GainNode | null = null;
  private sfxBus: GainNode | null = null;

  private readonly raw = new Map<string, Promise<ArrayBuffer | null>>();
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly decoding = new Map<string, Promise<AudioBuffer | null>>();
  private readonly voices = new Map<SoundId, Voice[]>();
  private readonly lastStart = new Map<SoundId, number>();

  private settings: AudioSettings = { ...DEFAULT_AUDIO_SETTINGS };
  private wantedScene: MusicScene | null = null;
  private music: MusicPlayer | null = null;
  private musicRequest = 0;
  private unlocked = false;
  private disposed = false;
  private readonly cleanups: (() => void)[] = [];

  /** Recent audio activity (for tests and the dev console). */
  readonly events: AudioEvent[] = [];

  constructor(private readonly deps: AudioManagerDeps) {}

  // ── lifecycle ───────────────────────────────────────────────────────────

  /** Starts downloading important effects. Safe before any user gesture. */
  prefetch(): void {
    for (const id of Object.keys(SOUND_RULES) as SoundId[]) {
      if (SOUND_RULES[id].preload) this.fetchRaw(assets.sfx[id].file);
    }
  }

  /**
   * Wires the unlock + page-visibility listeners. Audio starts on the first
   * tap/click/key press; later gestures also revive a context the OS paused.
   */
  install(target: Window): void {
    const onGesture = () => this.unlock();
    for (const type of ['pointerdown', 'touchend', 'keydown'] as const) {
      target.addEventListener(type, onGesture, { capture: true, passive: true });
      this.cleanups.push(() => target.removeEventListener(type, onGesture, { capture: true }));
    }
    const onVisibility = () => this.setPageVisible(target.document.visibilityState === 'visible');
    target.document.addEventListener('visibilitychange', onVisibility);
    this.cleanups.push(() => target.document.removeEventListener('visibilitychange', onVisibility));
  }

  /** Must run inside a user gesture the first time. Idempotent. */
  unlock(): void {
    if (this.disposed) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state !== 'running') void ctx.resume().catch(() => undefined);
    if (this.unlocked) return;
    this.unlocked = true;
    // iOS: playing a buffer inside the gesture finishes unlocking output.
    const silent = ctx.createBufferSource();
    silent.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    silent.connect(ctx.destination);
    silent.start(0);
    for (const id of Object.keys(SOUND_RULES) as SoundId[]) {
      if (SOUND_RULES[id].preload) void this.load(assets.sfx[id].file);
    }
    void this.refreshMusic();
  }

  setPageVisible(visible: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.unlocked) return;
    if (visible) void ctx.resume().catch(() => undefined);
    else void ctx.suspend().catch(() => undefined);
  }

  dispose(): void {
    this.disposed = true;
    this.cleanups.splice(0).forEach((fn) => fn());
    this.stopMusic(0);
    for (const list of this.voices.values()) for (const v of list) this.safeStop(v.source);
    this.voices.clear();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }

  // ── settings ────────────────────────────────────────────────────────────

  applySettings(settings: AudioSettings): void {
    const musicWasAudible = this.musicAudible();
    this.settings = { ...settings };
    this.updateGains();
    if (musicWasAudible !== this.musicAudible()) void this.refreshMusic();
  }

  // ── effects ─────────────────────────────────────────────────────────────

  /** Plays an effect. Returns false when skipped (locked, muted, throttled, not loaded). */
  play(id: SoundId, options: PlayOptions = {}): boolean {
    const ctx = this.ctx;
    const skip = (reason: string) => {
      this.record({ type: 'skip', id, at: this.deps.now(), reason });
      return false;
    };
    if (!ctx || !this.unlocked || !this.sfxBus) return skip('locked');
    if (!this.sfxAudible()) return skip('muted');
    const buffer = this.buffers.get(assets.sfx[id].file);
    if (!buffer) {
      void this.load(assets.sfx[id].file);
      return skip('loading');
    }

    const rule = SOUND_RULES[id];
    const when = ctx.currentTime + Math.max(0, options.delayMs ?? 0) / 1000;
    const last = this.lastStart.get(id);
    if (last !== undefined && Math.abs(when - last) * 1000 < rule.minGapMs) return skip('throttled');

    const active = (this.voices.get(id) ?? []).filter((v) => v.endsAt > ctx.currentTime);
    if (active.length >= rule.maxVoices) {
      const oldest = active.shift();
      if (oldest) this.safeStop(oldest.source);
    }
    let total = 0;
    for (const list of this.voices.values()) total += list.filter((v) => v.endsAt > ctx.currentTime).length;
    if (total >= MAX_TOTAL_VOICES) return skip('voice-cap');

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const rate = options.rate ?? 1;
    source.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = rule.gain * (options.gain ?? 1);
    source.connect(gain).connect(this.sfxBus);
    source.start(when);
    const voice: Voice = { source, endsAt: when + buffer.duration / rate };
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      const list = this.voices.get(id);
      if (list) this.voices.set(id, list.filter((v) => v !== voice));
    };
    this.voices.set(id, [...active, voice]);
    this.lastStart.set(id, when);
    this.record({ type: 'sfx', id, at: this.deps.now() + (options.delayMs ?? 0) });
    return true;
  }

  // ── music ───────────────────────────────────────────────────────────────

  /** Which loop should be playing (null = silence). Takes effect once unlocked. */
  setMusic(scene: MusicScene | null): void {
    if (scene === this.wantedScene) return;
    this.wantedScene = scene;
    if (scene) this.fetchRaw(assets.music[MUSIC_FILES[scene]].file);
    void this.refreshMusic();
  }

  /** Temporarily lowers the music (e.g. under the win fanfare). */
  duckMusic(level: number, ms: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.duck) return;
    const g = this.duck.gain;
    g.cancelScheduledValues(ctx.currentTime);
    g.setTargetAtTime(level, ctx.currentTime, 0.08);
    g.setTargetAtTime(1, ctx.currentTime + ms / 1000, 0.4);
  }

  // ── introspection (tests, dev console) ──────────────────────────────────

  debugState() {
    return {
      unlocked: this.unlocked,
      contextState: this.ctx?.state ?? 'none',
      gains: {
        master: this.master?.gain.value ?? null,
        music: this.musicBus?.gain.value ?? null,
        sfx: this.sfxBus?.gain.value ?? null,
      },
      targets: this.targetGains(),
      wantedScene: this.wantedScene,
      playingScene: this.music?.scene ?? null,
      loaded: [...this.buffers.keys()],
      settings: { ...this.settings },
    };
  }

  // ── internals ───────────────────────────────────────────────────────────

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    try {
      const ctx = this.deps.createContext();
      const master = ctx.createGain();
      const musicBus = ctx.createGain();
      const duck = ctx.createGain();
      const sfxBus = ctx.createGain();
      musicBus.connect(duck).connect(master);
      sfxBus.connect(master);
      master.connect(ctx.destination);
      this.ctx = ctx;
      this.master = master;
      this.musicBus = musicBus;
      this.duck = duck;
      this.sfxBus = sfxBus;
      const targets = this.targetGains();
      master.gain.value = targets.master;
      musicBus.gain.value = targets.music;
      sfxBus.gain.value = targets.sfx;
      return ctx;
    } catch {
      return null; // no Web Audio: the game stays fully playable, just silent
    }
  }

  private targetGains() {
    const s = this.settings;
    return {
      master: s.muted ? 0 : curve(s.master),
      music: s.musicOn ? curve(s.music) * MUSIC_TRIM : 0,
      sfx: s.sfxOn ? curve(s.sfx) : 0,
    };
  }

  private updateGains(): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.musicBus || !this.sfxBus) return;
    const t = this.targetGains();
    for (const [node, value] of [
      [this.master, t.master],
      [this.musicBus, t.music],
      [this.sfxBus, t.sfx],
    ] as const) {
      node.gain.cancelScheduledValues(ctx.currentTime);
      node.gain.setTargetAtTime(value, ctx.currentTime, GAIN_SMOOTHING_S);
    }
  }

  private sfxAudible(): boolean {
    const t = this.targetGains();
    return t.master > 0 && t.sfx > 0;
  }

  private musicAudible(): boolean {
    const t = this.targetGains();
    return t.master > 0 && t.music > 0;
  }

  /** Starts, switches or stops the loop to match the wanted scene and settings. */
  private async refreshMusic(): Promise<void> {
    const request = ++this.musicRequest;
    const scene = this.musicAudible() ? this.wantedScene : null;
    if (!this.unlocked || !this.ctx) return;
    if (this.music?.scene === scene) return;
    if (!scene) {
      this.stopMusic(MUSIC_FADE_OUT_S);
      return;
    }
    const info = assets.music[MUSIC_FILES[scene]];
    const buffer = await this.load(info.file);
    // A newer request (scene change, settings change) supersedes this one.
    if (request !== this.musicRequest || !buffer || !this.ctx || !this.musicBus) return;
    this.stopMusic(MUSIC_FADE_OUT_S);
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.loopStart = info.loopStart;
    source.loopEnd = Math.min(info.loopEnd, buffer.duration);
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(1, ctx.currentTime, MUSIC_FADE_IN_S / 3);
    source.connect(gain).connect(this.musicBus);
    source.start(ctx.currentTime, info.loopStart);
    this.music = { scene, source, gain };
    this.record({ type: 'music', id: scene, at: this.deps.now() });
  }

  private stopMusic(fadeSeconds: number): void {
    const player = this.music;
    const ctx = this.ctx;
    this.music = null;
    if (!player || !ctx) return;
    if (fadeSeconds <= 0) {
      this.safeStop(player.source);
      player.gain.disconnect();
      return;
    }
    player.gain.gain.cancelScheduledValues(ctx.currentTime);
    player.gain.gain.setTargetAtTime(0, ctx.currentTime, fadeSeconds / 3);
    this.safeStop(player.source, ctx.currentTime + fadeSeconds + 0.1);
    player.source.onended = () => {
      player.source.disconnect();
      player.gain.disconnect();
    };
    this.record({ type: 'music', id: 'stop', at: this.deps.now() });
  }

  private fetchRaw(file: string): Promise<ArrayBuffer | null> {
    let pending = this.raw.get(file);
    if (!pending) {
      pending = this.deps.fetchAudio(`${this.deps.baseUrl}${file}`).catch(() => null);
      this.raw.set(file, pending);
    }
    return pending;
  }

  private load(file: string): Promise<AudioBuffer | null> {
    const ready = this.buffers.get(file);
    if (ready) return Promise.resolve(ready);
    let pending = this.decoding.get(file);
    if (!pending) {
      pending = (async () => {
        const data = await this.fetchRaw(file);
        const ctx = this.ctx;
        if (!data || !ctx) return null;
        try {
          // decodeAudioData detaches its input, so decode a copy (the raw cache may be reused).
          const buffer = await ctx.decodeAudioData(data.slice(0));
          this.buffers.set(file, buffer);
          return buffer;
        } catch {
          return null;
        } finally {
          this.decoding.delete(file);
        }
      })();
      this.decoding.set(file, pending);
    }
    return pending;
  }

  private safeStop(source: AudioBufferSourceNode, when?: number): void {
    try {
      source.stop(when);
    } catch {
      /* already stopped */
    }
  }

  private record(event: AudioEvent): void {
    this.events.push(event);
    if (this.events.length > 300) this.events.splice(0, this.events.length - 300);
  }
}
