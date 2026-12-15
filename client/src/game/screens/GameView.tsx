import { currentLegalMoves, type GameState, type PlayerColor } from '@ludo/shared';
import { AnimatePresence, motion } from 'framer-motion';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { LudoBoard } from '../board/LudoBoard.tsx';
import { Dice } from '../dice/Dice.tsx';
import { COLOR_LABEL, colorVar, type LocalPlayer } from '../lib/players.ts';
import { seatLayout, viewTurnsFor } from '../lib/orientation.ts';
import { PlayerCard, type CardReaction, type Presence } from '../players/PlayerCard.tsx';
import { TURN_BANNER_MS } from '../lib/timing.ts';
import type { Busy, CaptureFx, DiceState, Notice, TokenMotion } from '../store/localGameStore.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { AudioSettingsButton } from '../../audio/AudioSettingsButton.tsx';
import { sound } from '../../audio/index.ts';
import { BackIcon } from './icons.tsx';
import { Avatar } from '../players/Avatar.tsx';


const iconButton =
  'grid size-10 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-deep hover:text-ink active:scale-95';

export interface SeatInfo extends LocalPlayer {
  readonly presence?: Presence;
  readonly you?: boolean;
  readonly reaction?: CardReaction | null;
}

export interface GameViewProps {
  game: GameState;
  /** Small context line under the title, e.g. "Room ABC123 · Round 2". */
  subtitle: string;
  /** Extra header control (reactions), shown left of the mute button. */
  headerExtra?: ReactNode;
  /** Online games show presence dots on the avatars. */
  showPresence?: boolean;
  players: readonly SeatInfo[];
  busy: Busy;
  dice: DiceState;
  motion: TokenMotion | null;
  capture: CaptureFx | null;
  notice: Notice | null;
  /** The colour this device plays. null = pass-and-play (whoever's turn it is). */
  myColor: PlayerColor | null;
  /** Shown instead of the default status when nothing more specific applies. */
  waitingText?: string | null;
  onRoll: () => void;
  onMove: (token: number) => void;
  onLeave: () => void;
  leaveConfirm: { title: string; body: string };
  /** Rendered once the game is over and animations have finished. */
  endOverlay: ReactNode;
  /** The game ended without a winner (online: everyone else left). */
  ended?: boolean;
  /** Online: the server's countdown for the current decision. */
  clock?: TimerClock | null;
  /** Online: extra controls under the status line ("I'm back", end by forfeit). */
  actions?: ReactNode;
}

/** A turn countdown in performance.now() time (see online/stores/turnClockStore.ts). */
export interface TimerClock {
  readonly version: number;
  readonly color: PlayerColor;
  readonly startsAt: number;
  readonly endsAt: number;
  readonly totalMs: number;
  readonly away: boolean;
}

/**
 * The game table: seats, board, dice and status. Purely presentational — it
 * renders whatever state the controller (local or online) gives it and turns
 * taps into intents. No game rules live here.
 */
/** "Ben's turn" pill that drops in over the board when the turn passes. Never blocks input. */
function TurnBanner({ color, label, avatar }: { color: PlayerColor; label: string; avatar: string }) {
  return (
    <motion.div
      className="pointer-events-none absolute inset-x-0 top-[38%] z-20 flex justify-center"
      initial={{ opacity: 0, y: -10, scale: 0.9 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 8, scale: 0.96 }}
      transition={{ type: 'spring', stiffness: 520, damping: 32 }}
      role="status"
      data-testid="turn-banner"
    >
      <div
        className="flex items-center gap-2 rounded-full border-2 bg-card py-1.5 pl-1.5 pr-4 text-base font-extrabold shadow-card"
        style={{ borderColor: colorVar(color) }}
      >
        <span className="grid size-8 place-items-center rounded-full text-lg" style={{ background: colorVar(color, 'soft') }} aria-hidden>
          <Avatar id={avatar} className="size-[88%]" />
        </span>
        {label}
      </div>
    </motion.div>
  );
}

export function GameView({
  game,
  subtitle,
  headerExtra,
  showPresence = false,
  players,
  busy,
  dice,
  motion: tokenMotion,
  capture,
  notice,
  myColor,
  waitingText,
  onRoll,
  onMove,
  onLeave,
  leaveConfirm,
  endOverlay,
  ended = false,
  clock = null,
  actions,
}: GameViewProps) {
  const [confirmLeave, setConfirmLeave] = useState(false);
  const closeConfirm = useCallback(() => setConfirmLeave(false), []);

  const { turn, winner } = game;
  // Online, each player sees their own yard bottom-left; seat cards sit beside their yards.
  const turns = viewTurnsFor(myColor);
  const { top: TOP, bottom: BOTTOM } = seatLayout(turns);
  // The engine hands the turn over as soon as a move is accepted; keep showing
  // the mover until their token has finished travelling.
  const shownColor: PlayerColor = tokenMotion?.color ?? turn.color;
  const playerFor = (color: PlayerColor) => players.find((p) => p.color === color);
  const stateFor = (color: PlayerColor) => game.players.find((p) => p.color === color);
  const current = playerFor(shownColor);
  const finished = turn.phase === 'finished' || ended;
  const idle = busy === null;
  const mine = !finished && (myColor === null || myColor === turn.color);
  const canRoll = idle && mine && turn.phase === 'awaitingRoll';
  const choosing = idle && mine && turn.phase === 'awaitingMove';
  const winnerPlayer = winner ? playerFor(winner) : undefined;
  const name = current?.name ?? COLOR_LABEL[shownColor];
  const isYou = myColor !== null && myColor === shownColor;

  // Announce each change of turn once the previous move has finished animating.
  const [banner, setBanner] = useState<{ color: PlayerColor; id: number } | null>(null);
  const previousTurn = useRef<PlayerColor | null>(null);
  useEffect(() => {
    if (finished) return;
    const previous = previousTurn.current;
    previousTurn.current = shownColor;
    if (previous === null || previous === shownColor) return;
    const id = Date.now();
    setBanner({ color: shownColor, id });
    // Pass-and-play: every turn change is a hand-over. Online: only your own turn pings.
    if (myColor === null || myColor === shownColor) sound.turn();
    if (myColor !== null && myColor === shownColor) navigator.vibrate?.(25);
    const timer = setTimeout(() => setBanner((b) => (b?.id === id ? null : b)), TURN_BANNER_MS);
    return () => clearTimeout(timer);
  }, [shownColor, finished, myColor]);
  const bannerPlayer = banner ? playerFor(banner.color) : undefined;
  const yourMove = myColor !== null && (canRoll || choosing);

  let status: { text: string; tone: 'info' | 'warn' | 'good' };
  if (notice) status = notice;
  else if (finished) status = { text: winnerPlayer ? `${winnerPlayer.name} wins!` : 'Game over', tone: 'good' };
  else if (busy === 'rolling') status = { text: isYou ? 'Rolling…' : `${name} is rolling…`, tone: 'info' };
  else if (busy === 'moving') status = { text: isYou ? 'Moving…' : `${name} is moving…`, tone: 'info' };
  else if (waitingText) status = { text: waitingText, tone: 'warn' };
  else if (turn.phase === 'awaitingMove') {
    const count = currentLegalMoves(game).length;
    status = choosing
      ? { text: `${isYou ? 'You' : name} rolled ${turn.dice ?? ''} — tap a glowing token${count > 1 ? ' to move it' : ''}`, tone: 'info' }
      : { text: `${name} rolled ${turn.dice ?? ''} — picking a token…`, tone: 'info' };
  } else {
    status = mine
      ? { text: isYou ? 'Your turn — tap the dice' : `${name}’s turn — tap the dice`, tone: 'info' }
      : { text: `Waiting for ${name} to roll…`, tone: 'info' };
  }

  const seat = (color: PlayerColor, align: 'left' | 'right') => {
    const player = playerFor(color);
    const state = stateFor(color);
    if (!player || !state) return <div aria-hidden />;
    return (
      <PlayerCard
        player={player}
        state={state}
        active={!finished && shownColor === color}
        winner={winner === color}
        align={align}
        presence={player.presence ?? 'online'}
        showPresence={showPresence}
        you={player.you ?? false}
        reaction={player.reaction ?? null}
      />
    );
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[36rem] flex-col px-3 pb-[max(env(safe-area-inset-bottom),0.75rem)] pt-[max(env(safe-area-inset-top),0.5rem)] side-panel:max-w-[60rem] wide:max-w-[84rem] side-panel:px-[max(env(safe-area-inset-left),env(safe-area-inset-right),0.75rem)]">
      {/* Equal side columns keep the title centred whatever the controls are. */}
      <header className="grid h-12 grid-cols-[5.25rem_1fr_5.25rem] items-center">
        <button
          type="button"
          className={iconButton}
          aria-label="Leave game"
          onClick={() => {
            sound.tap();
            if (finished) onLeave();
            else setConfirmLeave(true);
          }}
        >
          <BackIcon />
        </button>
        <div className="min-w-0 text-center leading-tight">
          <div className="font-display text-lg font-semibold tracking-tight">Ludo Social</div>
          <div className="truncate text-[11px] font-extrabold uppercase tracking-[0.08em] text-ink-faint" data-testid="game-subtitle">
            {subtitle}
          </div>
        </div>
        <div className="flex items-center justify-end gap-1">
          {headerExtra}
            <AudioSettingsButton />
        </div>
      </header>

      {/* Portrait: one column. Short landscape: board on the left, everything else stacked on the right. */}
      <div className="flex flex-1 flex-col justify-center side-panel:grid side-panel:grid-cols-[auto_minmax(0,1fr)] wide:grid-cols-[auto_minmax(24rem,27rem)] wide:grid-rows-[1fr_repeat(4,auto)_1fr] wide:justify-center side-panel:content-center side-panel:items-center side-panel:gap-x-4 wide:gap-x-10">
        <div className="grid grid-cols-2 gap-2 side-panel:col-start-2 wide:row-start-2">
          {seat(TOP[0], 'left')}
          {seat(TOP[1], 'right')}
        </div>

        <div
          // Fit the board to whichever is tighter: the width, or the height left after the chrome.
          // Short landscape: as tall as the screen allows below the header, in its own column.
          className="relative mx-auto my-2 aspect-square w-full max-w-[min(100%,calc(100dvh-15rem))] side-panel:col-start-1 side-panel:row-span-6 side-panel:row-start-1 side-panel:my-0 side-panel:w-[calc(100dvh-4.75rem)] side-panel:max-w-[calc(100vw-21.5rem)] wide:w-[min(calc(100dvh-6rem),calc(100vw-34rem))] wide:max-w-none"
        >
          <LudoBoard game={game} activeColor={shownColor} interactive={choosing} motion={tokenMotion} capture={capture} onMove={onMove} turns={turns} />
          <AnimatePresence>
            {banner && bannerPlayer && (
              <TurnBanner
                key={banner.id}
                color={banner.color}
                avatar={bannerPlayer.avatar}
                label={myColor === banner.color ? 'Your turn' : `${bannerPlayer.name}’s turn`}
              />
            )}
          </AnimatePresence>
        </div>

        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 side-panel:col-start-2 side-panel:mt-2 wide:row-start-3">
          {seat(BOTTOM[0], 'left')}
          <Dice value={dice.value} rolling={dice.rolling} rollId={dice.rollId} color={shownColor} canRoll={canRoll} onRoll={onRoll} />
          {seat(BOTTOM[1], 'right')}
        </div>

        <div className="mt-3 flex min-h-12 items-center justify-center side-panel:col-start-2 side-panel:mt-1 wide:row-start-4" role="status" aria-live="polite" data-testid="status">
          <motion.p
            key={status.text}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18 }}
            className={`rounded-full px-4 py-2 text-center text-sm font-bold sm:text-base ${
              status.tone === 'warn'
                ? 'bg-player-yellow-soft text-ink'
                : status.tone === 'good'
                  ? 'bg-player-green-soft text-ink'
                  : yourMove
                    ? 'text-ink'
                    : 'text-ink-soft'
            }`}
            // Online, make "it's your move" impossible to miss.
            style={yourMove && status.tone === 'info' ? { background: colorVar(turn.color, 'soft'), boxShadow: `inset 0 0 0 2px ${colorVar(turn.color)}` } : {}}
          >
            {status.tone === 'info' && !finished && (
              <span className="mr-2 inline-block size-2.5 rounded-full align-middle" style={{ background: colorVar(shownColor) }} aria-hidden />
            )}
            {status.text}
          </motion.p>
        </div>
        {/* Only for the state the clock belongs to, once that state is on screen (animations done). */}
        {clock && !finished && idle && clock.version === game.version && clock.color === turn.color && (
          <TurnTimer clock={clock} mine={myColor !== null && myColor === clock.color} name={name} />
        )}
        {actions && <div className="side-panel:col-start-2 wide:row-start-6 wide:self-start">{actions}</div>}
      </div>

      {finished && idle && endOverlay}

      <ConfirmDialog
        open={confirmLeave}
        title={leaveConfirm.title}
        body={leaveConfirm.body}
        confirmLabel="Leave"
        cancelLabel="Keep playing"
        onConfirm={() => {
          setConfirmLeave(false);
          onLeave();
        }}
        onCancel={closeConfirm}
      />
    </div>
  );
}

/**
 * Countdown for the current decision. Purely a display of the server's clock:
 * when it reaches zero the server skips the turn, whatever this shows.
 */
function TurnTimer({ clock, mine, name }: { clock: TimerClock; mine: boolean; name: string }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), 200);
    return () => clearInterval(id);
  }, [clock]);
  const waiting = now < clock.startsAt;
  const leftMs = Math.max(0, clock.endsAt - Math.max(now, clock.startsAt));
  const seconds = Math.ceil(leftMs / 1000);
  const fraction = clock.totalMs > 0 ? Math.min(1, leftMs / clock.totalMs) : 0;
  const urgent = !waiting && seconds <= 5;
  const label = clock.away
    ? `${mine ? 'You’re' : `${name} is`} away — skipping in ${seconds}s`
    : mine
      ? `${seconds}s left`
      : `${name}: ${seconds}s`;
  return (
    <div
      className="mx-auto mt-1 flex w-full max-w-60 items-center gap-2 side-panel:col-start-2 wide:row-start-5"
      data-testid="turn-timer"
      data-seconds={seconds}
      data-away={clock.away || undefined}
      role="timer"
      aria-label={label}
    >
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line" aria-hidden>
        <div
          className="h-full rounded-full transition-[width] duration-200 ease-linear"
          style={{ width: `${fraction * 100}%`, background: urgent ? 'var(--color-ink)' : colorVar(clock.color) }}
        />
      </div>
      <span className={`w-auto shrink-0 text-xs font-extrabold tabular-nums ${urgent ? 'text-ink' : 'text-ink-soft'}`}>{label}</span>
    </div>
  );
}
