/**
 * The typed game-state API.
 *
 * `GameState` is a plain immutable snapshot produced once per simulation tick.
 * It is the ONLY thing controllers are allowed to see; nothing in the
 * controller layer may reach into the engine. That constraint is what makes it
 * possible to swap a keyboard for a bot for a stimulated human arm without
 * touching game code.
 */

export interface GameConfig {
  /** Logical canvas size in pixels. Rendering scales to fit. */
  width: number;
  height: number;

  /** Fixed horizontal position of the bird, in pixels. */
  birdX: number;
  birdRadius: number;

  /** Downward acceleration, px/s^2. */
  gravity: number;
  /** Instantaneous vertical velocity applied on flap, px/s (negative = up). */
  flapImpulse: number;
  /** Terminal velocity, px/s. */
  maxFallSpeed: number;

  /** Horizontal pipe scroll speed, px/s. */
  pipeSpeed: number;
  /** Vertical opening between the two pipe halves, px. */
  pipeGap: number;
  pipeWidth: number;
  /** Horizontal distance between consecutive pipe leading edges, px. */
  pipeSpacing: number;
  /** Distance from the top/bottom of the play field the gap may not enter. */
  gapMargin: number;
  /** Horizontal offset of the first pipe past the right edge, px. */
  firstPipeOffset: number;

  /** Fixed simulation rate in Hz. All physics runs at exactly this rate. */
  simHz: number;

  /** RNG seed. Same seed + same flap ticks => bit-identical run. */
  seed: number;

  /** If true, touching the ceiling ends the run; otherwise velocity clamps. */
  ceilingKills: boolean;
}

/**
 * Default course.
 *
 * Tuned so that a *direct* bot clears it indefinitely while asking for roughly
 * three flaps a second. That rate matters: an actuator that is a human arm can
 * only respond so often, and a course demanding ten flaps a second would be
 * unplayable through a person for reasons that have nothing to do with latency.
 * The interesting degradation should come from the actuator, not from the game
 * being gratuitously twitchy.
 */
export const DEFAULT_CONFIG: GameConfig = {
  width: 480,
  height: 640,
  birdX: 120,
  birdRadius: 12,
  gravity: 1100,
  flapImpulse: -380,
  maxFallSpeed: 600,
  pipeSpeed: 130,
  pipeGap: 170,
  pipeWidth: 60,
  pipeSpacing: 240,
  gapMargin: 70,
  firstPipeOffset: 160,
  simHz: 120,
  seed: 12345,
  ceilingKills: false,
};

export interface PipeSnapshot {
  id: number;
  /** Leading (left) edge, px. */
  x: number;
  gapTop: number;
  gapBottom: number;
  scored: boolean;
}

/**
 * Snapshot handed to every controller, once per simulation tick.
 *
 * The fields above the divider are the required minimum from the experiment
 * spec; everything below exists so a controller can compute look-ahead terms
 * without knowing engine internals.
 */
export interface GameState {
  /** performance.now() at the moment this tick was simulated (wall clock, ms). */
  timestamp: number;
  tick: number;

  birdY: number;
  birdVelocityY: number;

  nextPipeX: number;
  nextPipeGapTop: number;
  nextPipeGapBottom: number;

  score: number;
  alive: boolean;

  // ---------------------------------------------------------------- extras --

  /** Simulation clock: tick * (1000 / simHz). Monotonic, jitter-free, ms. */
  simTimeMs: number;
  /** Whether a flap was actually executed on this tick. */
  flapped: boolean;
  /** Constant, but exposed so controllers stay engine-agnostic. */
  birdX: number;
  birdRadius: number;
  gravity: number;
  flapImpulse: number;
  pipeSpeed: number;
  pipeWidth: number;
  height: number;
  /** All pipes currently on screen, nearest first. */
  pipes: PipeSnapshot[];
  /** Ticks the bird has been alive this run. */
  aliveTicks: number;
}

/** Quantities every controller wants but nobody should recompute by hand. */
export interface DerivedState {
  /** Horizontal gap from bird centre to the pipe's leading edge, px. */
  distanceToNextPipe: number;
  /** Vertical centre of the next gap, px. */
  gapCenterY: number;
  /** birdY - gapCenterY. Positive means the bird is BELOW the gap centre. */
  verticalDistanceToGapCenter: number;
  /** Seconds until the pipe's leading edge reaches the bird. */
  timeToPipeSec: number;
  timeToPipeMs: number;
  /** Seconds until the pipe's trailing edge clears the bird. */
  timeToPipeExitSec: number;
  birdVelocityY: number;
  flapped: boolean;
}

export function derive(state: GameState): DerivedState {
  const distanceToNextPipe = state.nextPipeX - state.birdX;
  const gapCenterY = (state.nextPipeGapTop + state.nextPipeGapBottom) / 2;
  const timeToPipeSec = distanceToNextPipe / state.pipeSpeed;
  const timeToPipeExitSec = (distanceToNextPipe + state.pipeWidth) / state.pipeSpeed;
  return {
    distanceToNextPipe,
    gapCenterY,
    verticalDistanceToGapCenter: state.birdY - gapCenterY,
    timeToPipeSec,
    timeToPipeMs: timeToPipeSec * 1000,
    timeToPipeExitSec,
    birdVelocityY: state.birdVelocityY,
    flapped: state.flapped,
  };
}

/** Cheap structural copy, used by the logger so snapshots cannot be mutated. */
export function cloneState(state: GameState): GameState {
  return { ...state, pipes: state.pipes.map((p) => ({ ...p })) };
}
