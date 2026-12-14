import type { Avatar, PlayerColor } from '@ludo/shared';

export interface LocalPlayer {
  readonly color: PlayerColor;
  readonly name: string;
  readonly avatar: string;
}

export const COLOR_LABEL: Readonly<Record<PlayerColor, string>> = {
  red: 'Red',
  green: 'Green',
  yellow: 'Yellow',
  blue: 'Blue',
};

export { AVATARS } from '@ludo/shared';

export const DEFAULT_AVATAR: Readonly<Record<PlayerColor, Avatar>> = {
  red: '🦊',
  green: '🐸',
  yellow: '🐥',
  blue: '🐳',
};

/** CSS custom properties for a colour (defined in styles/index.css). */
export function colorVar(color: PlayerColor, tone: 'base' | 'soft' | 'deep' = 'base'): string {
  return tone === 'base' ? `var(--color-player-${color})` : `var(--color-player-${color}-${tone})`;
}
