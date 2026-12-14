import { beforeEach, describe, expect, it } from 'vitest';
import { AudioManager, DEFAULT_AUDIO_SETTINGS, SOUND_RULES, type AudioSettings } from './AudioManager.ts';
import assets from './assets.json';
import { AUDIO_SETTINGS_KEY, loadAudioSettings } from './settingsStore.ts';

// ── A minimal fake of the Web Audio graph that records what was scheduled ──

class FakeParam {
  value: number;
  target: number;
  constructor(v: number) {
    this.value = v;
    this.target = v;
  }
  setTargetAtTime(v: number) {
    this.target = v;
  }
  cancelScheduledValues() {}
  setValueAtTime(v: number) {
    this.value = this.target = v;
  }
}
class FakeNode {
  connections: FakeNode[] = [];
  connect<T extends FakeNode>(n: T): T {
    this.connections.push(n);
    return n;
  }
  disconnect() {
    this.connections = [];
  }
}
class FakeGain extends FakeNode {
  gain = new FakeParam(1);
}
class FakeSource extends FakeNode {
  buffer: { duration: number } | null = null;
  playbackRate = new FakeParam(1);
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  startedAt: number | null = null;
  offset = 0;
  stoppedAt: number | null = null;
  onended: (() => void) | null = null;
  constructor(private readonly ctx: FakeContext) {
    super();
    ctx.sources.push(this);
  }
  start(when = 0, offset = 0) {
    this.startedAt = when;
    this.offset = offset;
  }
  stop(when = this.ctx.currentTime) {
    this.stoppedAt = when;
  }
}
class FakeContext {
  state: 'suspended' | 'running' | 'closed' = 'suspended';
  currentTime = 0;
  sampleRate = 44100;
  destination = new FakeNode();
  sources: FakeSource[] = [];
  resumes = 0;
  createGain() {
    return new FakeGain();
  }
  createBufferSource() {
    return new FakeSource(this);
  }
  createBuffer() {
    return { duration: 0 };
  }
  async decodeAudioData(data: ArrayBuffer) {
    return { duration: new Uint8Array(data)[0] ?? 1 };
  }
  async resume() {
    this.resumes++;
    this.state = 'running';
  }
  async suspend() {
    this.state = 'suspended';
  }
  async close() {
    this.state = 'closed';
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

let ctx: FakeContext;
let fetched: string[];
let manager: AudioManager;
let contextsCreated: number;

function make(failing: string[] = []) {
  ctx = new FakeContext();
  fetched = [];
  contextsCreated = 0;
  manager = new AudioManager({
    createContext: () => {
      contextsCreated++;
      return ctx as unknown as AudioContext;
    },
    fetchAudio: async (url) => {
      fetched.push(url);
      if (failing.some((f) => url.endsWith(f))) throw new Error('404');
      const music = url.includes('music');
      return new Uint8Array([music ? 60 : 1]).buffer; // first byte = fake duration
    },
    baseUrl: '/audio/',
    now: () => 0,
  });
}

/** Unlocks and waits for preloads to decode. */
async function ready(settings: Partial<AudioSettings> = {}) {
  manager.applySettings({ ...DEFAULT_AUDIO_SETTINGS, ...settings });
  manager.unlock();
  await flush();
  await flush();
}

const played = () => manager.events.filter((e) => e.type === 'sfx').map((e) => e.id);
const skipped = () => manager.events.filter((e) => e.type === 'skip').map((e) => `${e.id}:${e.reason}`);

beforeEach(() => make());

describe('autoplay rules', () => {
  it('creates no audio context and plays nothing before a user gesture', () => {
    manager.prefetch();
    manager.setMusic('lobby');
    expect(manager.play('dice-roll')).toBe(false);
    expect(contextsCreated).toBe(0);
    expect(skipped()).toEqual(['dice-roll:locked']);
  });

  it('prefetches every effect before unlocking (network only), but not music', () => {
    manager.prefetch();
    expect(fetched).toHaveLength(Object.keys(SOUND_RULES).length);
    expect(fetched.some((url) => url.includes('music'))).toBe(false);
  });

  it('unlocks inside the gesture: resumes, primes output, decodes, then plays', async () => {
    manager.prefetch();
    await ready();
    expect(ctx.state).toBe('running');
    expect(ctx.sources[0]?.startedAt).toBe(0); // the silent priming buffer
    expect(manager.play('dice-roll')).toBe(true);
    expect(played()).toEqual(['dice-roll']);
  });

  it('a later gesture revives a context the OS suspended', async () => {
    await ready();
    ctx.state = 'suspended';
    manager.unlock();
    expect(ctx.resumes).toBe(2);
    expect(contextsCreated).toBe(1);
  });
});

describe('effects', () => {
  it('connects every effect through the sfx bus with its mix gain and scheduling', async () => {
    await ready();
    ctx.currentTime = 10;
    manager.play('token-step', { delayMs: 250, rate: 1.1 });
    const src = ctx.sources.at(-1)!;
    expect(src.startedAt).toBeCloseTo(10.25);
    expect(src.playbackRate.value).toBe(1.1);
    const gain = src.connections[0] as FakeGain;
    expect(gain.gain.value).toBe(SOUND_RULES['token-step'].gain);
  });

  it('throttles rapid re-triggers', async () => {
    await ready();
    expect(manager.play('ui-tap')).toBe(true);
    expect(manager.play('ui-tap')).toBe(false);
    ctx.currentTime = 0.1;
    expect(manager.play('ui-tap')).toBe(true);
    expect(skipped()).toContain('ui-tap:throttled');
  });

  it('caps voices per sound by cutting the oldest', async () => {
    await ready();
    const before = ctx.sources.length;
    for (let i = 0; i < 4; i++) {
      ctx.currentTime = i * 0.2; // past the 120 ms gap, but each 1 s sound is still playing
      expect(manager.play('reaction')).toBe(true);
    }
    const reactions = ctx.sources.slice(before);
    expect(SOUND_RULES.reaction.maxVoices).toBe(3);
    expect(reactions.map((s) => s.stoppedAt !== null)).toEqual([true, false, false, false]);
  });

  it('lets scheduled steps through (they are spaced in the future, not stacked)', async () => {
    await ready();
    for (let i = 1; i <= 6; i++) expect(manager.play('token-step', { delayMs: i * 120 })).toBe(true);
  });

  it('loads an effect on first use if it was not ready yet, and skips until it is', async () => {
    make(['turn.mp3']); // simulate a slow/failed prefetch for one file
    await ready();
    expect(manager.play('turn')).toBe(false);
    expect(skipped()).toContain('turn:loading');
  });

  it('survives missing files', async () => {
    make(['capture.mp3']);
    manager.prefetch();
    await ready();
    expect(manager.play('capture')).toBe(false);
    expect(manager.play('dice-land')).toBe(true);
  });
});

describe('settings', () => {
  it('maps volumes onto the three buses with a perceptual curve', async () => {
    await ready({ master: 0.5, music: 1, sfx: 0.8 });
    const { targets } = manager.debugState();
    expect(targets.master).toBeCloseTo(0.25);
    expect(targets.music).toBeCloseTo(0.55); // music is trimmed under the effects
    expect(targets.sfx).toBeCloseTo(0.64);
  });

  it('mute all silences everything and skips effects', async () => {
    await ready({ muted: true });
    expect(manager.debugState().targets.master).toBe(0);
    expect(manager.play('dice-roll')).toBe(false);
    expect(skipped()).toContain('dice-roll:muted');
  });

  it('effects off skips effects but keeps music', async () => {
    await ready({ sfxOn: false });
    manager.setMusic('game');
    await flush();
    await flush();
    expect(manager.play('turn')).toBe(false);
    expect(manager.debugState().playingScene).toBe('game');
  });

  it('turning music off stops the loop; turning it back on restarts it', async () => {
    await ready();
    manager.setMusic('lobby');
    await flush();
    await flush();
    expect(manager.debugState().playingScene).toBe('lobby');
    manager.applySettings({ ...DEFAULT_AUDIO_SETTINGS, musicOn: false });
    await flush();
    expect(manager.debugState().playingScene).toBeNull();
    manager.applySettings({ ...DEFAULT_AUDIO_SETTINGS, musicOn: true });
    await flush();
    await flush();
    expect(manager.debugState().playingScene).toBe('lobby');
  });
});

describe('music', () => {
  it('waits for the gesture, then loops between the rendered loop points', async () => {
    manager.setMusic('lobby');
    await flush();
    expect(manager.debugState().playingScene).toBeNull();
    await ready();
    await flush();
    const loop = ctx.sources.find((s) => s.loop)!;
    expect(loop.loopStart).toBe(assets.music['music-lobby'].loopStart);
    expect(loop.loopEnd).toBe(assets.music['music-lobby'].loopEnd);
    expect(loop.offset).toBe(assets.music['music-lobby'].loopStart);
  });

  it('crossfades between scenes and fades out the old loop', async () => {
    await ready();
    manager.setMusic('lobby');
    await flush();
    await flush();
    const lobby = ctx.sources.find((s) => s.loop)!;
    manager.setMusic('game');
    await flush();
    await flush();
    expect(manager.debugState().playingScene).toBe('game');
    expect(lobby.stoppedAt).not.toBeNull();
    expect((lobby.connections[0] as FakeGain).gain.target).toBe(0);
  });

  it('only the latest scene request wins', async () => {
    await ready();
    manager.setMusic('lobby');
    manager.setMusic('game');
    manager.setMusic(null);
    await flush();
    await flush();
    expect(manager.debugState().playingScene).toBeNull();
    expect(ctx.sources.filter((s) => s.loop)).toHaveLength(0);
  });

  it('suspends while the page is hidden and resumes when visible', async () => {
    await ready();
    manager.setPageVisible(false);
    await flush();
    expect(ctx.state).toBe('suspended');
    manager.setPageVisible(true);
    await flush();
    expect(ctx.state).toBe('running');
  });

  it('disposes cleanly', async () => {
    await ready();
    manager.setMusic('game');
    await flush();
    await flush();
    manager.dispose();
    expect(ctx.state).toBe('closed');
    expect(ctx.sources.find((s) => s.loop)?.stoppedAt).not.toBeNull();
    expect(manager.play('ui-tap')).toBe(false);
  });
});

describe('saved preferences', () => {
  const store = (value: string | null, legacy: string | null = null) => ({
    getItem: (key: string) => (key === AUDIO_SETTINGS_KEY ? value : key === 'ludo:muted' ? legacy : null),
  });

  it('restores saved settings', () => {
    const saved = { ...DEFAULT_AUDIO_SETTINGS, master: 0.3, musicOn: false };
    expect(loadAudioSettings(store(JSON.stringify(saved)))).toEqual(saved);
  });

  it('falls back to defaults for missing, partial or tampered data', () => {
    expect(loadAudioSettings(store(null))).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(loadAudioSettings(store('{"music":0.2}'))).toEqual({ ...DEFAULT_AUDIO_SETTINGS, music: 0.2 });
    expect(loadAudioSettings(store('{"master":7}'))).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(loadAudioSettings(store('not json'))).toEqual(DEFAULT_AUDIO_SETTINGS);
  });

  it('migrates the old mute flag', () => {
    expect(loadAudioSettings(store(null, '1')).muted).toBe(true);
  });
});
