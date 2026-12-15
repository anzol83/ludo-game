import {
  AVATARS,
  DISPLAY_NAME_MAX_LENGTH,
  PLAYER_COLORS,
  displayNameSchema,
  type Avatar,
  type GuestProfile,
  type PlayerColor,
} from '@ludo/shared';
import { useId, useState, type FormEvent } from 'react';
import { sound } from '../../audio/index.ts';
import { Button } from '../../components/Button.tsx';
import { colorVar } from '../../game/lib/players.ts';
import { useGuest } from '../stores/guestStore.ts';
import { ColorPicker, type TakenColor } from './ColorPicker.tsx';
import { Avatar as AvatarArt, avatarName } from '../../game/players/Avatar.tsx';

interface GuestSetupFormProps {
  submitLabel: string;
  busy: boolean;
  error?: string | null;
  /** Colours already in use in the room being joined. */
  taken?: Partial<Record<PlayerColor, TakenColor>>;
  onSubmit: (profile: GuestProfile) => void;
}

/** Name, avatar and preferred colour. No account — saved for this tab only. */
export function GuestSetupForm({ submitLabel, busy, error, taken = {}, onSubmit }: GuestSetupFormProps) {
  const saved = useGuest((s) => s.profile);
  const saveProfile = useGuest((s) => s.saveProfile);
  const nameId = useId();

  const [name, setName] = useState(saved?.name ?? '');
  const [avatar, setAvatar] = useState<Avatar>(saved?.avatar ?? AVATARS[0]);
  const [color, setColor] = useState<PlayerColor>(() => {
    const preferred = saved?.preferredColor ?? 'red';
    return taken[preferred] ? (PLAYER_COLORS.find((c) => !taken[c]) ?? preferred) : preferred;
  });
  const [touched, setTouched] = useState(false);

  const parsed = displayNameSchema.safeParse(name);
  const nameError = touched && !parsed.success ? (parsed.error.issues[0]?.message ?? 'Enter a name') : null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!parsed.success || busy) return;
    const profile: GuestProfile = { name: parsed.data, avatar, preferredColor: color };
    saveProfile(profile);
    onSubmit(profile);
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-1 flex-col">
      <label htmlFor={nameId} className="text-sm font-extrabold uppercase tracking-wider text-ink-soft">
        Your name
      </label>
      <div
        className="mt-2 flex items-center gap-3 rounded-2xl border-2 bg-card px-3 py-2 transition-colors focus-within:border-ink"
        style={{ borderColor: nameError ? 'var(--color-player-red)' : undefined }}
      >
        <span
          className="grid size-11 shrink-0 place-items-center rounded-full text-2xl"
          style={{ background: colorVar(color, 'soft'), boxShadow: `inset 0 0 0 3px ${colorVar(color)}` }}
          aria-hidden
        >
          <AvatarArt id={avatar} className="size-[88%]" />
        </span>
        <input
          id={nameId}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => setTouched(true)}
          placeholder="What should friends call you?"
          maxLength={DISPLAY_NAME_MAX_LENGTH}
          autoComplete="nickname"
          enterKeyHint="go"
          aria-invalid={nameError !== null}
          aria-describedby={nameError ? `${nameId}-error` : undefined}
          className="min-w-0 flex-1 bg-transparent text-lg font-bold outline-none placeholder:font-semibold placeholder:text-ink-faint"
        />
      </div>
      {nameError && (
        <p id={`${nameId}-error`} className="mt-1.5 text-sm font-semibold text-player-red-deep">
          {nameError}
        </p>
      )}

      <fieldset className="mt-6">
        <legend className="text-sm font-extrabold uppercase tracking-wider text-ink-soft">Avatar</legend>
        <div role="radiogroup" aria-label="Avatar" className="mt-2 grid grid-cols-6 gap-2">
          {AVATARS.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={avatar === option}
              aria-label={`Avatar ${option}`}
              title={avatarName(option)}
              onClick={() => {
                setAvatar(option);
                sound.tap();
              }}
              className="grid aspect-square place-items-center rounded-2xl border-2 bg-card text-2xl transition-transform active:scale-90"
              style={{
                borderColor: avatar === option ? colorVar(color) : 'transparent',
                background: avatar === option ? colorVar(color, 'soft') : undefined,
              }}
            >
              <AvatarArt id={option} className="size-[80%]" />
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="mt-6">
        <legend className="text-sm font-extrabold uppercase tracking-wider text-ink-soft">Favourite colour</legend>
        <div className="mt-2">
          <ColorPicker value={color} onChange={setColor} taken={taken} label="Preferred colour" />
        </div>
        <p className="mt-2 text-xs text-ink-faint">You can change it in the lobby. If it’s taken, you’ll get the next free one.</p>
      </fieldset>

      {error && (
        <p role="alert" className="mt-5 rounded-2xl bg-player-red-soft px-4 py-3 text-sm font-semibold text-ink">
          {error}
        </p>
      )}

      <div className="sticky bottom-0 mt-auto bg-gradient-to-t from-paper from-70% to-transparent pb-[max(env(safe-area-inset-bottom),1rem)] pt-6">
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? 'Just a moment…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
