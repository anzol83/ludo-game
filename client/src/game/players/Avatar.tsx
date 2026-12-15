import type { ReactNode } from 'react';

/**
 * Drawn player avatars. The wire format is unchanged: a profile still carries
 * one of AVATARS (an emoji id the server validates). The client draws its own
 * art for each id instead of relying on the platform's emoji font, so every
 * device shows the same illustrated set in the board's paper-and-ink style.
 *
 * Each portrait sits in a 40 × 40 box: flat fills, one ink outline, ink eyes.
 */
const INK = 'var(--color-ink)';
const PAPER = '#fbf6ee';
const LINE = { stroke: INK, strokeWidth: 1.5, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
const eye = (cx: number, cy: number, r = 1.7) => <circle cx={cx} cy={cy} r={r} fill={INK} />;

const ART: Readonly<Record<string, { name: string; draw: ReactNode }>> = {
  '🦊': {
    name: 'Fox',
    draw: (
      <>
        <path d="M7 11 L13 5 L17 12 Q20 11 23 12 L27 5 L33 11 L32 21 Q27 31 20 34 Q13 31 8 21 Z" fill="#df7a3c" {...LINE} />
        <path d="M11 23 Q16 22 20 26 Q24 22 29 23 Q26 31 20 34 Q14 31 11 23 Z" fill={PAPER} {...LINE} />
        <path d="M11 9.5 L13.5 7 L15 11 Z M29 9.5 L26.5 7 L25 11 Z" fill={INK} />
        {eye(15, 19)}
        {eye(25, 19)}
        <circle cx={20} cy={31.2} r={1.6} fill={INK} />
      </>
    ),
  },
  '🐸': {
    name: 'Frog',
    draw: (
      <>
        <circle cx={12.5} cy={14} r={5.5} fill="#6aa864" {...LINE} />
        <circle cx={27.5} cy={14} r={5.5} fill="#6aa864" {...LINE} />
        <ellipse cx={20} cy={24} rx={14.5} ry={10} fill="#6aa864" {...LINE} />
        <circle cx={12.5} cy={14} r={3} fill={PAPER} />
        <circle cx={27.5} cy={14} r={3} fill={PAPER} />
        {eye(12.8, 14.4, 1.6)}
        {eye(27.2, 14.4, 1.6)}
        <path d="M12 26 Q20 32 28 26" fill="none" {...LINE} />
        <circle cx={10} cy={25} r={1.6} fill="#e9a3a0" />
        <circle cx={30} cy={25} r={1.6} fill="#e9a3a0" />
      </>
    ),
  },
  '🐥': {
    name: 'Chick',
    draw: (
      <>
        <path d="M18 10 Q19 5 21 8 Q23 5 22 10" fill="none" {...LINE} />
        <circle cx={20} cy={22} r={12.5} fill="#f2c14e" {...LINE} />
        {eye(15.5, 20)}
        {eye(24.5, 20)}
        <path d="M17 24.5 L23 24.5 L20 28.5 Z" fill="#df7a3c" {...LINE} strokeWidth={1.1} />
        <circle cx={12} cy={25} r={1.8} fill="#ef9a6a" opacity={0.7} />
        <circle cx={28} cy={25} r={1.8} fill="#ef9a6a" opacity={0.7} />
      </>
    ),
  },
  '🐳': {
    name: 'Whale',
    draw: (
      <>
        <path d="M20 12 Q18 7 14 7.5 M20 12 Q22 7 26 7.5" fill="none" {...LINE} stroke="#4a86c8" />
        <path d="M5 23 Q6 13 20 13 Q31 13 32 22 L37 17 L36.5 28 L32 25.5 Q29 33 18 33 Q6 33 5 23 Z" fill="#4a86c8" {...LINE} />
        <path d="M8 27 Q14 31 22 30 Q28 29 30 26 Q26 31 18 31.5 Q11 31.5 8 27 Z" fill="#cfe0f1" />
        {eye(12.5, 21.5)}
        <path d="M9.5 25 Q12 26.5 15 25" fill="none" {...LINE} strokeWidth={1.2} />
      </>
    ),
  },
  '🐼': {
    name: 'Panda',
    draw: (
      <>
        <circle cx={10.5} cy={11} r={5} fill={INK} />
        <circle cx={29.5} cy={11} r={5} fill={INK} />
        <circle cx={20} cy={22} r={12.5} fill={PAPER} {...LINE} />
        <ellipse cx={14.8} cy={21} rx={3.2} ry={4.2} transform="rotate(-25 14.8 21)" fill={INK} />
        <ellipse cx={25.2} cy={21} rx={3.2} ry={4.2} transform="rotate(25 25.2 21)" fill={INK} />
        <circle cx={15.3} cy={20.4} r={1.1} fill={PAPER} />
        <circle cx={24.7} cy={20.4} r={1.1} fill={PAPER} />
        <ellipse cx={20} cy={26.5} rx={2.3} ry={1.6} fill={INK} />
        <path d="M18 29.5 Q20 31 22 29.5" fill="none" {...LINE} strokeWidth={1.2} />
      </>
    ),
  },
  '🦁': {
    name: 'Lion',
    draw: (
      <>
        <path
          d="M20 4 L24 7.5 L29 6.5 L30.5 11.5 L35 14 L33.5 19 L36 23.5 L32 26.5 L32 31.5 L27 32 L24 36 L20 33.5 L16 36 L13 32 L8 31.5 L8 26.5 L4 23.5 L6.5 19 L5 14 L9.5 11.5 L11 6.5 L16 7.5 Z"
          fill="#b8692a"
          {...LINE}
        />
        <circle cx={20} cy={21} r={10} fill="#f0b65a" {...LINE} />
        {eye(16.2, 19)}
        {eye(23.8, 19)}
        <path d="M18 23.5 L22 23.5 L20 26 Z" fill={INK} />
        <path d="M20 26 Q18 28.5 16.5 27.5 M20 26 Q22 28.5 23.5 27.5" fill="none" {...LINE} strokeWidth={1.2} />
      </>
    ),
  },
  '🐙': {
    name: 'Octopus',
    draw: (
      <>
        <path
          d="M9 22 Q7 30 4.5 31 M14 24 Q13 32 10 35 M20 25 Q20 32 20 36 M26 24 Q27 32 30 35 M31 22 Q33 30 35.5 31"
          fill="none"
          {...LINE}
          stroke="#c25e83"
          strokeWidth={4}
        />
        <ellipse cx={20} cy={16} rx={12.5} ry={11} fill="#d77898" {...LINE} />
        {eye(15.5, 17)}
        {eye(24.5, 17)}
        <path d="M17.5 21.5 Q20 23.5 22.5 21.5" fill="none" {...LINE} strokeWidth={1.2} />
        <circle cx={14} cy={10} r={1.4} fill="#f4c3d2" />
        <circle cx={18} cy={8} r={1} fill="#f4c3d2" />
      </>
    ),
  },
  '🦄': {
    name: 'Unicorn',
    draw: (
      <>
        <path d="M17.5 13 L20 2.5 L22.5 13 Z" fill="#f2c14e" {...LINE} />
        <path d="M11 13 L12.5 7 L16 12 Z" fill={PAPER} {...LINE} />
        <circle cx={20} cy={23} r={11.5} fill={PAPER} {...LINE} />
        <path d="M24 12.5 Q31 12 32.5 19 Q34 26 30 31 Q31 24 27 19 Q25 15 24 12.5 Z" fill="#9b7ad1" {...LINE} />
        {eye(15.5, 22)}
        {eye(23.5, 22)}
        <circle cx={13} cy={27} r={1.8} fill="#f0a9c2" />
        <path d="M17 28.5 Q19.5 30.5 22 28.5" fill="none" {...LINE} strokeWidth={1.2} />
      </>
    ),
  },
  '🐯': {
    name: 'Tiger',
    draw: (
      <>
        <circle cx={10} cy={12} r={4.5} fill="#e8913a" {...LINE} />
        <circle cx={30} cy={12} r={4.5} fill="#e8913a" {...LINE} />
        <circle cx={20} cy={22} r={12.5} fill="#e8913a" {...LINE} />
        <path d="M20 10 V14.5 M16 10.5 L17 14 M24 10.5 L23 14 M8 20 L12 21 M8 24 L12 24 M32 20 L28 21 M32 24 L28 24" fill="none" {...LINE} />
        <ellipse cx={20} cy={27} rx={6.5} ry={5} fill={PAPER} {...LINE} />
        {eye(15.5, 19.5)}
        {eye(24.5, 19.5)}
        <path d="M18 24.5 L22 24.5 L20 27 Z" fill={INK} />
      </>
    ),
  },
  '🐨': {
    name: 'Koala',
    draw: (
      <>
        <circle cx={9} cy={16} r={7} fill="#a3a3ab" {...LINE} />
        <circle cx={31} cy={16} r={7} fill="#a3a3ab" {...LINE} />
        <circle cx={9} cy={16} r={3.8} fill="#ead9cf" />
        <circle cx={31} cy={16} r={3.8} fill="#ead9cf" />
        <circle cx={20} cy={22.5} r={11.5} fill="#b9b9c0" {...LINE} />
        {eye(15.5, 20)}
        {eye(24.5, 20)}
        <ellipse cx={20} cy={25.5} rx={3.6} ry={4.6} fill={INK} />
      </>
    ),
  },
  '🐵': {
    name: 'Monkey',
    draw: (
      <>
        <circle cx={7.5} cy={21} r={4.5} fill="#e9c9a0" {...LINE} />
        <circle cx={32.5} cy={21} r={4.5} fill="#e9c9a0" {...LINE} />
        <circle cx={20} cy={20.5} r={12.5} fill="#946443" {...LINE} />
        <path d="M11 20 Q11 14 15.5 14 Q18.5 14 20 16 Q21.5 14 24.5 14 Q29 14 29 20 Q31 30 20 31.5 Q9 30 11 20 Z" fill="#e9c9a0" {...LINE} />
        {eye(16, 19)}
        {eye(24, 19)}
        <path d="M18.5 23.5 H21.5 M16 26.5 Q20 29.5 24 26.5" fill="none" {...LINE} strokeWidth={1.2} />
      </>
    ),
  },
  '🐰': {
    name: 'Rabbit',
    draw: (
      <>
        <ellipse cx={14.5} cy={9.5} rx={3.8} ry={8.5} transform="rotate(-10 14.5 9.5)" fill={PAPER} {...LINE} />
        <ellipse cx={25.5} cy={9.5} rx={3.8} ry={8.5} transform="rotate(10 25.5 9.5)" fill={PAPER} {...LINE} />
        <ellipse cx={14.5} cy={10} rx={1.6} ry={5.5} transform="rotate(-10 14.5 10)" fill="#f0a9c2" />
        <ellipse cx={25.5} cy={10} rx={1.6} ry={5.5} transform="rotate(10 25.5 10)" fill="#f0a9c2" />
        <circle cx={20} cy={25} r={11} fill={PAPER} {...LINE} />
        {eye(16, 23.5)}
        {eye(24, 23.5)}
        <path d="M18.6 27 L21.4 27 L20 28.6 Z" fill="#e07a98" />
        <path d="M20 28.6 V30 M11 27 L15 27.5 M11 30 L15 29 M29 27 L25 27.5 M29 30 L25 29" fill="none" {...LINE} strokeWidth={1} />
      </>
    ),
  },
};

/** Human name of an avatar, for labels (e.g. "Fox"). */
export function avatarName(id: string): string {
  return ART[id]?.name ?? 'Player';
}

/** One drawn avatar. Unknown ids (from a newer client) fall back to the id itself. */
export function Avatar({ id, className = 'size-full' }: { id: string; className?: string }) {
  const art = ART[id];
  if (!art) return <span aria-hidden>{id}</span>;
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden>
      {art.draw}
    </svg>
  );
}

export const AVATAR_IDS = Object.keys(ART);
