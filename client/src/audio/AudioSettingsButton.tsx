import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { SoundOffIcon, SoundOnIcon } from '../game/screens/icons.tsx';
import { audio, sound } from './index.ts';
import { useAudioSettings } from './settingsStore.ts';

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => {
        onChange(!checked);
        sound.tap();
      }}
      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${checked ? 'bg-ink' : 'bg-line'}`}
    >
      <motion.span
        className="absolute top-1 size-5 rounded-full bg-card shadow"
        animate={{ left: checked ? 24 : 4 }}
        transition={{ type: 'spring', stiffness: 600, damping: 34 }}
      />
    </button>
  );
}

function VolumeRow({
  label,
  value,
  enabled,
  onChange,
  onRelease,
  toggle,
}: {
  label: string;
  value: number;
  enabled: boolean;
  onChange: (value: number) => void;
  onRelease?: () => void;
  toggle?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="py-2.5">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm font-extrabold">
          {label}
        </label>
        <div className="flex items-center gap-3">
          <span className={`w-9 text-right text-sm font-bold tabular-nums ${enabled ? 'text-ink-soft' : 'text-ink-faint line-through'}`}>
            {Math.round(value * 100)}%
          </span>
          {toggle}
        </div>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={100}
        step={1}
        value={Math.round(value * 100)}
        onChange={(event) => onChange(Number(event.target.value) / 100)}
        onPointerUp={onRelease}
        onKeyUp={onRelease}
        aria-valuetext={`${Math.round(value * 100)} percent${enabled ? '' : ', off'}`}
        className={`mt-2 h-2 w-full cursor-pointer accent-ink ${enabled ? '' : 'opacity-40'}`}
      />
    </div>
  );
}

/** Audio settings panel. Changes apply instantly and persist on this device. */
export function AudioSettingsPanel() {
  const s = useAudioSettings();
  return (
    <div className="w-full sm:w-[19rem]" data-testid="audio-panel">
      <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
        <div>
          <p className="font-display text-xl font-semibold">Sound</p>
          <p className="text-xs text-ink-faint">Saved on this device</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-sm font-extrabold">Mute all</span>
          <Switch checked={s.muted} onChange={(muted) => s.set({ muted })} label="Mute all" />
        </div>
      </div>
      <div className={s.muted ? 'opacity-50' : ''}>
        <VolumeRow
          label="Master volume"
          value={s.master}
          enabled={!s.muted}
          onChange={(master) => s.set({ master, muted: false })}
          onRelease={() => sound.tap()}
        />
        <VolumeRow
          label="Music"
          value={s.music}
          enabled={s.musicOn && !s.muted}
          // Dragging the slider means you want to hear it.
          onChange={(music) => s.set({ music, musicOn: true })}
          toggle={<Switch checked={s.musicOn} onChange={(musicOn) => s.set({ musicOn })} label="Music on" />}
        />
        <VolumeRow
          label="Sound effects"
          value={s.sfx}
          enabled={s.sfxOn && !s.muted}
          onChange={(sfx) => s.set({ sfx, sfxOn: true })}
          onRelease={() => audio.play('dice-land')}
          toggle={<Switch checked={s.sfxOn} onChange={(sfxOn) => s.set({ sfxOn })} label="Sound effects on" />}
        />
      </div>
      <button
        type="button"
        onClick={() => {
          s.reset();
          sound.tap();
        }}
        className="mt-1 w-full rounded-xl py-2 text-sm font-bold text-ink-soft transition-colors hover:bg-paper-deep hover:text-ink"
      >
        Reset to defaults
      </button>
    </div>
  );
}

/** Header button: shows the current state and opens the panel. */
export function AudioSettingsButton() {
  const [open, setOpen] = useState(false);
  const muted = useAudioSettings((s) => s.muted || (!s.musicOn && !s.sfxOn) || s.master === 0);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={muted ? 'Sound settings (sound is off)' : 'Sound settings'}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen((o) => !o);
          sound.tap();
        }}
        className={`grid size-10 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-deep hover:text-ink active:scale-95 ${open ? 'bg-paper-deep text-ink' : ''}`}
      >
        {muted ? <SoundOffIcon /> : <SoundOnIcon />}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Sound settings"
            // Phones: pinned to the screen edges so it can never overflow. Larger screens: under the button.
            className="fixed inset-x-3 top-14 z-40 rounded-2xl border border-line bg-card p-4 shadow-card sm:absolute sm:inset-x-auto sm:right-0 sm:top-12"
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.97 }}
            transition={{ duration: 0.14 }}
            style={{ transformOrigin: 'top right' }}
          >
            <AudioSettingsPanel />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
