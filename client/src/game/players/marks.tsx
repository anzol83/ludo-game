import type { PlayerColor } from '@ludo/shared';

/**
 * Every colour also has a shape, so seats never depend on colour alone
 * (colour-blind players, glare, greyscale screens). The same mark sits on the
 * colour's tokens, its yard and its player card.
 *
 *   red ◆ diamond · green ▲ triangle · yellow ■ square · blue ● circle
 */
export const MARK_NAME: Readonly<Record<PlayerColor, string>> = {
  red: 'diamond',
  green: 'triangle',
  yellow: 'square',
  blue: 'circle',
};

/** SVG path of a colour's mark centred on 0,0 with radius `r`, area-balanced so all four read the same size. */
export function markPath(color: PlayerColor, r: number): string {
  switch (color) {
    case 'red': {
      const d = r * 1.18;
      return `M0 ${-d}L${d} 0L0 ${d}L${-d} 0Z`;
    }
    case 'green': {
      const h = r * 1.22;
      return `M0 ${-h}L${h * 1.05} ${h * 0.72}L${-h * 1.05} ${h * 0.72}Z`;
    }
    case 'yellow': {
      const s = r * 0.86;
      return `M${-s} ${-s}H${s}V${s}H${-s}Z`;
    }
    case 'blue':
      return `M${r} 0A${r} ${r} 0 1 1 ${-r} 0A${r} ${r} 0 1 1 ${r} 0Z`;
  }
}

/** The mark as a small inline icon for cards, pickers and lists. */
export function ColorMark({ color, fill, className = 'size-2.5' }: { color: PlayerColor; fill: string; className?: string }) {
  return (
    <svg viewBox="-1.3 -1.3 2.6 2.6" className={className} aria-hidden>
      <path d={markPath(color, 1)} fill={fill} />
    </svg>
  );
}
