/**
 * Animation timings (ms). Gameplay locks are derived from these, so visuals and
 * input stay in sync. Tuned to feel snappy: a 6-square move takes ~0.7 s.
 */
export const ROLL_MS = 560;
export const STEP_MS = 120;
export const YARD_EXIT_MS = 300;
export const CAPTURE_MS = 480;
export const NOTICE_MS = 1150;
export const TOAST_MS = 1700;
export const AUTO_MOVE_DELAY_MS = 260;
export const SETTLE_MS = 40;
/** How long the "X's turn" banner stays up. Purely visual — never blocks input. */
export const TURN_BANNER_MS = 900;
