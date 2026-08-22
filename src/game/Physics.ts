import type { GameConfig } from './GameState.ts';

/** Mutable bird body. Kept separate from GameState so snapshots stay frozen. */
export interface Bird {
  y: number;
  vy: number;
}

/**
 * One fixed-timestep integration step (semi-implicit Euler).
 *
 * Semi-implicit Euler is used rather than RK4 because it is exactly what the
 * bot's closed-form prediction below assumes, and because it is stable and
 * cheap. dt is ALWAYS the fixed step; never a frame delta.
 */
export function integrate(bird: Bird, config: GameConfig, dt: number, flap: boolean): void {
  if (flap) {
    bird.vy = config.flapImpulse;
  }
  bird.vy = Math.min(bird.vy + config.gravity * dt, config.maxFallSpeed);
  bird.y += bird.vy * dt;
}

/**
 * Ballistic prediction of where the bird will be `seconds` from now if nothing
 * flaps in between. This is the core of latency compensation: the bot asks
 * "where will the bird be by the time a stimulated arm has actually pressed
 * the button?" rather than "where is the bird now?".
 *
 * Terminal velocity is honoured, otherwise long horizons over-predict the fall.
 */
export function predict(
  y: number,
  vy: number,
  config: GameConfig,
  seconds: number,
): { y: number; vy: number } {
  if (seconds <= 0) return { y, vy };

  const g = config.gravity;
  const vMax = config.maxFallSpeed;

  // Time until terminal velocity is reached (if it is reached at all).
  const tToTerminal = vy >= vMax ? 0 : (vMax - vy) / g;

  if (seconds <= tToTerminal) {
    return { y: y + vy * seconds + 0.5 * g * seconds * seconds, vy: vy + g * seconds };
  }

  const yAtTerminal = y + vy * tToTerminal + 0.5 * g * tToTerminal * tToTerminal;
  const remaining = seconds - tToTerminal;
  return { y: yAtTerminal + vMax * remaining, vy: vMax };
}

/**
 * Peak height reached after an immediate flap, relative to current y.
 * Used by the bot to know whether a flap now would smash it into the pipe top.
 */
export function flapApexRise(config: GameConfig): number {
  return (config.flapImpulse * config.flapImpulse) / (2 * config.gravity);
}

/** Circle (bird) vs axis-aligned rectangle (pipe half) overlap test. */
export function circleRectOverlap(
  cx: number,
  cy: number,
  r: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): boolean {
  const nearestX = Math.max(rx, Math.min(cx, rx + rw));
  const nearestY = Math.max(ry, Math.min(cy, ry + rh));
  const dx = cx - nearestX;
  const dy = cy - nearestY;
  return dx * dx + dy * dy < r * r;
}

/**
 * Ballistic prediction that also accounts for flaps already "in flight".
 *
 * In stimulation mode the bot issues intent and then waits ~80 ms for a human
 * arm to respond. During that window the bird is still falling and the bot must
 * not spam further requests -- it needs to know "an impulse is already on its
 * way, here is where I will actually be once it lands".
 *
 * @param flapTimesSec offsets from now (seconds) at which pending impulses are
 *   expected to be applied. Values outside [0, horizonSec] are ignored. An
 *   offset of exactly 0 means "lands on this tick" and is applied first.
 */
export function predictWithFlaps(
  y: number,
  vy: number,
  config: GameConfig,
  horizonSec: number,
  flapTimesSec: readonly number[] = [],
): { y: number; vy: number } {
  const times = flapTimesSec
    .filter((t) => t >= 0 && t <= horizonSec)
    .slice()
    .sort((a, b) => a - b);

  let curY = y;
  let curVy = vy;
  let t = 0;
  for (const flapAt of times) {
    const seg = predict(curY, curVy, config, flapAt - t);
    curY = seg.y;
    curVy = config.flapImpulse;
    t = flapAt;
  }
  const tail = predict(curY, curVy, config, horizonSec - t);
  return tail;
}
