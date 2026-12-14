import { useEffect } from 'react';
import { setMusicScene, type MusicScene } from './index.ts';

/**
 * Declares which background music a screen wants. Screens that don't call it
 * leave the current track alone; the landing page asks for silence.
 */
export function useMusicScene(scene: MusicScene | null): void {
  useEffect(() => setMusicScene(scene), [scene]);
}
