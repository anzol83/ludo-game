import { PLAYER_COLORS, type PlayerColor } from '@ludo/shared';
import { motion } from 'framer-motion';
import { sound } from '../../audio/index.ts';
import { COLOR_LABEL, colorVar } from '../../game/lib/players.ts';
import { Avatar } from '../../game/players/Avatar.tsx';
import { ColorMark } from '../../game/players/marks.tsx';

export interface TakenColor {
  readonly avatar: string;
  readonly name: string;
}

interface ColorPickerProps {
  value: PlayerColor;
  onChange: (color: PlayerColor) => void;
  /** Colours held by other players. */
  taken?: Partial<Record<PlayerColor, TakenColor>>;
  disabled?: boolean;
  label: string;
}

/** Four big swatches. Colours held by someone else are disabled and show who has them. */
export function ColorPicker({ value, onChange, taken = {}, disabled = false, label }: ColorPickerProps) {
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-4 gap-2">
      {PLAYER_COLORS.map((color) => {
        const owner = taken[color];
        const selected = value === color;
        const unavailable = owner !== undefined && !selected;
        return (
          <button
            key={color}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={unavailable ? `${COLOR_LABEL[color]}, taken by ${owner.name}` : COLOR_LABEL[color]}
            disabled={disabled || unavailable}
            onClick={() => {
              sound.tap();
              onChange(color);
            }}
            data-color={color}
            className="group relative flex h-16 flex-col items-center justify-center gap-1 rounded-2xl border-2 bg-card transition-colors disabled:cursor-not-allowed"
            style={{ borderColor: selected ? colorVar(color) : 'var(--color-line)' }}
          >
            <span
              className="relative grid size-8 place-items-center rounded-full text-sm transition-transform group-enabled:group-active:scale-90"
              style={{
                background: colorVar(color),
                boxShadow: `0 2px 0 ${colorVar(color, 'deep')}`,
                opacity: unavailable ? 0.35 : 1,
              }}
            >
              {!selected && <ColorMark color={color} fill="rgb(255 255 255 / 0.9)" className="size-3.5" />}
              {selected && (
                <motion.svg
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  viewBox="0 0 24 24"
                  className="size-4 text-white"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={3.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </motion.svg>
              )}
            </span>
            {unavailable ? (
              <span className="absolute -right-1 -top-1 grid size-6 place-items-center rounded-full bg-card text-sm shadow-card" aria-hidden>
                <Avatar id={owner.avatar} className="size-[88%]" />
              </span>
            ) : null}
            <span className={`text-[11px] font-extrabold uppercase tracking-wide ${unavailable ? 'text-ink-faint' : 'text-ink-soft'}`}>
              {COLOR_LABEL[color]}
            </span>
          </button>
        );
      })}
    </div>
  );
}
