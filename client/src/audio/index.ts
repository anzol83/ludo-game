import { FIRST_LANE_PROGRESS, progressOf, type TokenPosition } from '@ludo/shared';
import { AudioManager, type MusicScene } from './AudioManager.ts';
import { selectSettings, useAudioSettings } from './settingsStore.ts';

export type { MusicScene, SoundId } from './AudioManager.ts';

/** The app's single AudioManager. */
export const audio = new AudioManager({
  createContext: () => {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error('Web Audio unavailable');
    // Mix with other apps and respect the iPhone silent switch, like a casual game should.
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'ambient';
    return new Ctor({ latencyHint: 'interactive' });
  },
  fetchAudio: async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    return response.arrayBuffer();
  },
  baseUrl: `${import.meta.env.BASE_URL}audio/`,
  now: () => performance.now(),
});

/** Call once at startup (browser only). */
export function startAudio(): void {
  audio.applySettings(selectSettings(useAudioSettings.getState()));
  useAudioSettings.subscribe((state) => audio.applySettings(selectSettings(state)));
  audio.prefetch();
  audio.install(window);
  if (import.meta.env.DEV) (window as unknown as { __ludoAudio?: AudioManager }).__ludoAudio = audio;
  // Vite hot reload: release the old context instead of leaking it.
  import.meta.hot?.dispose(() => audio.dispose());
}

export function setMusicScene(scene: MusicScene | null): void {
  audio.setMusic(scene);
}

/**
 * Game-level sound vocabulary. Stores call these at the moment something
 * happens; timing offsets line up with the board animations.
 */
export const sound = {
  tap: () => audio.play('ui-tap'),
  diceRoll: () => audio.play('dice-roll'),
  diceLand: (value: number) => {
    audio.play('dice-land');
    if (value === 6) audio.play('six', { delayMs: 70 });
  },
  tokenSelect: () => audio.play('token-select'),
  /**
   * A token's whole journey: hop out of the yard or tick along each square,
   * a shimmer when it turns into its home lane, then capture / home on arrival.
   */
  move: (from: TokenPosition, to: TokenPosition, stepMs: number, arrivalMs: number, captured: boolean) => {
    const start = progressOf(from);
    const end = progressOf(to);
    if (start === null || end === null) {
      audio.play('token-out');
    } else {
      for (let step = 1; step <= end - start; step++) {
        audio.play('token-step', { delayMs: step * stepMs - 40, rate: 1 + Math.min(step, 12) * 0.018 });
      }
      if (start < FIRST_LANE_PROGRESS && end >= FIRST_LANE_PROGRESS) {
        audio.play('home-lane', { delayMs: (FIRST_LANE_PROGRESS - start) * stepMs - 40 });
      }
    }
    if (captured) audio.play('capture', { delayMs: arrivalMs });
    if (to.kind === 'home') audio.play('home', { delayMs: arrivalMs });
  },
  noMove: () => audio.play('no-move'),
  turn: () => audio.play('turn'),
  reaction: () => audio.play('reaction'),
  win: () => {
    audio.duckMusic(0.25, 3_500);
    audio.play('win');
  },
};
