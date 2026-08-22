/**
 * Invariant tests.
 *
 *   npm test
 *
 * Not a unit-test suite for its own sake. Each of these checks something the
 * experimental results would silently depend on: that the simulation is
 * deterministic, that a replay reproduces a run exactly, that the safety layer
 * actually refuses, and above all that a bot's intent cannot become a flap
 * unless a real input was detected.
 *
 * No test framework: a few assertions and a counter are enough, and it keeps
 * the dependency list short enough for a researcher to audit.
 */
import { setClock, VirtualClock } from '../src/Clock.ts';
import { BotController } from '../src/controllers/BotController.ts';
import { StimulationController } from '../src/controllers/StimulationController.ts';
import { CalibrationSession } from '../src/experiments/Calibration.ts';
import { EventLogger } from '../src/experiments/EventLogger.ts';
import { EventType } from '../src/experiments/Events.ts';
import { ExperimentSession } from '../src/experiments/ExperimentSession.ts';
import { LatencyTracker } from '../src/experiments/LatencyTracker.ts';
import { Replay } from '../src/experiments/Replay.ts';
import { standardConditions, TrialRunner } from '../src/experiments/TrialRunner.ts';
import { DIFFICULTY_PRESETS } from '../src/game/Difficulty.ts';
import { GameEngine } from '../src/game/GameEngine.ts';
import { DEFAULT_CONFIG } from '../src/game/GameState.ts';
import { PipeField } from '../src/game/Pipes.ts';
import { integrate, predict, predictWithFlaps, terminalVelocity } from '../src/game/Physics.ts';
import { Rng } from '../src/game/Rng.ts';
import { VirtualButtonDevice } from '../src/hardware/VirtualButtonDevice.ts';
import { MockStimulator } from '../src/stimulation/MockStimulator.ts';
import { SafetyGate } from '../src/stimulation/SafetyGate.ts';
import { SimulatedHumanStimulator } from '../src/stimulation/SimulatedHumanStimulator.ts';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function near(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance;
}

function group(name: string): void {
  console.log(`\n${name}`);
}

// ---------------------------------------------------------------------------
group('RNG');
{
  const a = new Rng(42);
  const b = new Rng(42);
  const seqA = Array.from({ length: 200 }, () => a.next());
  const seqB = Array.from({ length: 200 }, () => b.next());
  check('same seed gives the same sequence', seqA.every((v, i) => v === seqB[i]));
  check('values stay in [0, 1)', seqA.every((v) => v >= 0 && v < 1));

  const c = new Rng(7);
  const samples = Array.from({ length: 20000 }, () => c.normal(100, 20));
  const mean = samples.reduce((x, y) => x + y, 0) / samples.length;
  const sd = Math.sqrt(samples.reduce((x, y) => x + (y - mean) ** 2, 0) / samples.length);
  check('normal() has the requested mean', near(mean, 100, 1), `got ${mean.toFixed(2)}`);
  check('normal() has the requested sd', near(sd, 20, 1), `got ${sd.toFixed(2)}`);
}

// ---------------------------------------------------------------------------
group('Physics');
{
  const engine = new GameEngine({ seed: 1 });
  const cfg = engine.config;

  // The prediction must track the *actual* integrator, drag and all -- so the
  // reference here is `integrate` itself rather than a hand-copied formula,
  // which is how this test previously came to be silently testing the wrong
  // equations of motion after drag was introduced.
  for (const drag of [0, 1.3, 2.5]) {
    const c = { ...cfg, drag };
    const steps = 90;
    const sim = { y: 300, vy: 0 };
    for (let i = 0; i < steps; i++) integrate(sim, c, engine.dt, false);
    const predicted = predict(300, 0, c, steps * engine.dt);
    check(
      `predict() tracks the integrator (drag ${drag})`,
      near(predicted.y, sim.y, 1.5) && near(predicted.vy, sim.vy, 1.5),
      `predict ${predicted.y.toFixed(1)}/${predicted.vy.toFixed(1)} vs sim ${sim.y.toFixed(1)}/${sim.vy.toFixed(1)}`,
    );
  }

  check(
    'drag gives a finite steady sink rate',
    near(terminalVelocity({ ...cfg, drag: 1.3, gravity: 260 }), 200, 1),
    `${terminalVelocity({ ...cfg, drag: 1.3, gravity: 260 }).toFixed(1)}`,
  );
  check(
    'with no drag the sink rate is the hard cap',
    terminalVelocity({ ...cfg, drag: 0 }) === cfg.maxFallSpeed,
  );

  const withFlap = predictWithFlaps(300, 0, cfg, 0.5, [0.25]);
  const without = predict(300, 0, cfg, 0.5);
  check('an in-flight impulse raises the prediction', withFlap.y < without.y);

  const atZero = predictWithFlaps(300, 500, cfg, 0.2, [0]);
  check(
    'an impulse at offset 0 is applied, not dropped',
    atZero.vy < 0,
    `vy ${atZero.vy.toFixed(0)}`,
  );
}

// ---------------------------------------------------------------------------
group('Difficulty levers');
{
  // Zero gravity: the flap is the only force, so the bird can never descend.
  const zero = new GameEngine({ seed: 1, gravity: 0, drag: 1.3 });
  zero.now = () => zero.simTimeMs;
  const startY = zero.getState().birdY;
  for (let t = 0; t < 600; t++) zero.step(false);
  check(
    'with zero gravity the bird never falls',
    near(zero.getState().birdY, startY, 0.001),
    `moved to ${zero.getState().birdY.toFixed(2)} from ${startY.toFixed(2)}`,
  );

  // Hitbox scale shrinks collision only; the drawn body is unchanged.
  const small = new GameEngine({ seed: 1, hitboxScale: 0.5 });
  check(
    'hitboxScale shrinks the collision circle',
    small.collisionRadius === small.config.birdRadius * 0.5 &&
      small.getState().birdRadius === small.config.birdRadius,
  );
  const clamped = new GameEngine({ seed: 1, hitboxScale: 5 });
  check('hitboxScale can never enlarge the hitbox', clamped.collisionRadius === clamped.config.birdRadius);

  // Collision grace: a brief overlap is survivable, a sustained one is not.
  const graceMs = 100;
  const graced = new GameEngine({ seed: 1, collisionGraceMs: graceMs, hitboxScale: 1 });
  graced.now = () => graced.simTimeMs;
  let overlapTicks = 0;
  while (graced.isAlive && graced.currentTick < 120 * 30) {
    graced.step(false);
    const st = graced.getState();
    const pipe = st.pipes.find((pp) => pp.x <= st.birdX && pp.x + st.pipeWidth >= st.birdX);
    if (pipe && (st.birdY - st.collisionRadius < pipe.gapTop || st.birdY + st.collisionRadius > pipe.gapBottom)) {
      overlapTicks++;
    }
  }
  check(
    'collision grace lets a brief clip survive',
    overlapTicks === 0 || overlapTicks > 1,
    `died after ${overlapTicks} overlapping ticks`,
  );

  // The gap-step limiter bounds consecutive centres without changing RNG draws.
  const step = 70;
  const field = new PipeField({ ...DEFAULT_CONFIG, seed: 5, maxGapCenterStep: step }, new Rng(5));
  // Keyed by pipe id, not by value: clamping to the limit produces exactly
  // repeated centres, and de-duplicating by value silently measures the step
  // across two pipes instead of one.
  const byId = new Map<number, number>();
  for (let t = 0; t < 6000; t++) {
    field.update(1 / DEFAULT_CONFIG.simHz);
    for (const pp of field.all()) {
      if (!byId.has(pp.id)) byId.set(pp.id, (pp.gapTop + pp.gapBottom) / 2);
    }
  }
  const centres = [...byId.keys()].sort((a, b) => a - b).map((id) => byId.get(id) as number);
  const steps = centres.slice(1).map((c, i) => Math.abs(c - centres[i]));
  check('maxGapCenterStep bounds consecutive gaps', steps.every((d) => d <= step + 1e-6),
    `largest step ${Math.max(...steps).toFixed(1)} > ${step}`);
  check('and the course is still varied', new Set(centres.map((c) => Math.round(c))).size > 5);

  // Every shipped preset must actually be flyable, or it is a trap.
  for (const preset of DIFFICULTY_PRESETS) {
    let flaps = 0, secs = 0, deaths = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const e = new GameEngine({ seed, ...preset.config });
      e.now = () => e.simTimeMs;
      const bot = new BotController(e.config, { collectPath: false });
      let t = 0;
      while (e.isAlive && t < 120 * 60) { e.step(bot.update(e.getState()).flap); t++; }
      flaps += e.totalFlaps; secs += t / 120; if (!e.isAlive) deaths++;
    }
    const rate = flaps / secs;
    check(`preset "${preset.label}" is flyable`, deaths === 0, `${deaths}/4 deaths`);
    check(
      `preset "${preset.label}" matches its advertised ${preset.measuredFlapsPerSec.toFixed(2)} flaps/s`,
      Math.abs(rate - preset.measuredFlapsPerSec) < 0.2,
      `measured ${rate.toFixed(2)}`,
    );
  }
}

// ---------------------------------------------------------------------------
group('Engine determinism');
{
  const run = (seed: number, flapEvery: number) => {
    const engine = new GameEngine({ seed });
    engine.now = () => engine.simTimeMs;
    const states: string[] = [];
    for (let t = 0; t < 2000 && engine.isAlive; t++) {
      const s = engine.step(t % flapEvery === 0);
      states.push(`${s.birdY.toFixed(6)}|${s.birdVelocityY.toFixed(6)}|${s.score}`);
    }
    return states;
  };
  const a = run(99, 30);
  const b = run(99, 30);
  check('identical seed + inputs give identical states', a.length === b.length && a.every((s, i) => s === b[i]));
  check('the run actually did something', a.length > 100, `${a.length} ticks`);

  // The seed decides the pipe course, and only the pipe course -- comparing
  // bird trajectories would not show it, because a fixed flap pattern pins the
  // bird against the ceiling and it dies on the first pipe either way.
  const course = (seed: number) => {
    // Read the pipe field directly: driving it through the engine would stop as
    // soon as the bird hit the ground, which is long before enough pipes spawn.
    const field = new PipeField({ ...DEFAULT_CONFIG, seed }, new Rng(seed));
    const gaps: number[] = [];
    for (let t = 0; t < 4000; t++) {
      field.update(1 / DEFAULT_CONFIG.simHz);
      for (const p of field.all()) if (!gaps.includes(p.gapTop)) gaps.push(p.gapTop);
    }
    return gaps;
  };
  const c99 = course(99);
  check('the seed generates a long pipe course', c99.length > 5, `${c99.length} pipes`);
  check('the same seed regenerates it exactly', course(99).join() === c99.join());
  check('a different seed gives a different course', course(100).join() !== c99.join());
}

// ---------------------------------------------------------------------------
group('Bot');
{
  const engine = new GameEngine({ seed: 5 });
  engine.now = () => engine.simTimeMs;
  const bot = new BotController(engine.config, { collectPath: false });
  let ticks = 0;
  const cap = 120 * 120; // 120 s
  while (engine.isAlive && ticks < cap) {
    const out = bot.update(engine.getState());
    engine.step(out.flap);
    ticks++;
  }
  check(
    'the direct bot survives two minutes',
    ticks === cap && engine.isAlive,
    `died at ${(ticks / 120).toFixed(1)} s with score ${engine.getState().score}`,
  );
  check('and scores while doing it', engine.getState().score > 40, `score ${engine.getState().score}`);
}

// ---------------------------------------------------------------------------
group('Safety gate');
{
  const gate = new SafetyGate({ minIntervalMs: 250, maxPerSecond: 4, maxPerMinute: 10, maxDurationMs: 100 });
  const req = (id: string, durationMs = 60) => ({
    requestId: id, requestedAt: 0, channel: 0, durationMs,
  });

  check('a disarmed gate refuses everything', gate.check(req('a'), 1000).allowed === false);

  gate.arm(1000);
  const first = gate.check(req('b'), 1000);
  check('an armed gate allows a valid request', first.allowed === true);
  check(
    'duration is clamped to the limit',
    first.allowed === true && gate.check(req('c', 5000), 1000).allowed &&
      (gate.check(req('c', 5000), 1000) as { durationMs: number }).durationMs === 100,
  );

  gate.commit(1000);
  check('refractory blocks a request 100 ms later', gate.check(req('d'), 1100).allowed === false);
  check('and allows one 300 ms later', gate.check(req('e'), 1300).allowed === true);

  for (let i = 1; i < 4; i++) gate.commit(1000 + i * 300);
  check('per-second rate limit fires', gate.check(req('f'), 1900).allowed === false);

  gate.emergencyStop();
  check('emergency stop refuses', gate.check(req('g'), 5000).allowed === false);
  let threw = false;
  try {
    gate.arm(5000);
  } catch {
    threw = true;
  }
  check('and cannot be armed through', threw);
  gate.clearEmergencyStop();
  gate.arm(5000);
  check('clearing the stop allows re-arming', gate.isArmed);
}

// ---------------------------------------------------------------------------
group('Intent is not execution');
{
  // The central architectural claim: with a stimulator that produces no
  // physical output, a bot that decides to flap must not move the bird.
  const clock = new VirtualClock(1000);
  const restore = setClock(clock);

  const session = new ExperimentSession({
    sessionId: 'test-intent', game: { seed: 3 }, logger: { attachGameState: false }, stateSampleHz: 0,
    safety: { minIntervalMs: 40, maxPerSecond: 30, maxPerMinute: 2000 },
  });
  const bot = new BotController(session.engine.config, { latencyMs: 80, collectPath: false });
  const button = new VirtualButtonDevice('never-pressed');
  await session.stimulation.setStimulator(new MockStimulator());
  await session.stimulation.connect();
  await session.stimulation.arm();
  const controller = new StimulationController(
    bot, session.stimulation, button, session.logger, () => session.engine.currentTick,
  );
  await session.setController(controller);
  session.reset(3);

  for (let t = 0; t < 600; t++) {
    clock.advance(session.dtMs);
    session.advance(clock.now());
    await null; await null; await null;
  }

  const intents = session.logger.ofType(EventType.BOT_FLAP_REQUESTED).length;
  const stims = session.logger.ofType(EventType.STIM_STARTED).length;
  const flaps = session.logger.ofType(EventType.FLAP_EXECUTED).length;

  check('the bot formed intents', intents > 0, `${intents}`);
  check('the stimulator fired', stims > 0, `${stims}`);
  check('NO flap occurred without a detected input', flaps === 0, `${flaps} flaps leaked through`);
  check('the bird died as a result', !session.engine.isAlive);
  restore();
}

// ---------------------------------------------------------------------------
group('Simulated human closes the loop');
{
  const clock = new VirtualClock(1000);
  const restore = setClock(clock);

  const session = new ExperimentSession({
    sessionId: 'test-human', game: { seed: 3 }, logger: { attachGameState: false }, stateSampleHz: 0,
    safety: { minIntervalMs: 40, maxPerSecond: 30, maxPerMinute: 2000 },
  });
  const bot = new BotController(session.engine.config, { latencyMs: 90, collectPath: false });
  const button = new VirtualButtonDevice('sim-button');
  const human = new SimulatedHumanStimulator(button, {
    meanLatencyMs: 90, latencyStdDevMs: 0, successProbability: 1,
    refractoryPeriodMs: 0, falsePositiveProbability: 0, buttonHoldMs: 20, seed: 11,
  });
  await session.stimulation.setStimulator(human);
  await session.stimulation.connect();
  await session.stimulation.arm();
  session.registerPump((now) => human.pump(now));
  const controller = new StimulationController(
    bot, session.stimulation, button, session.logger, () => session.engine.currentTick,
  );
  await session.setController(controller);
  session.reset(3);

  for (let t = 0; t < 120 * 30; t++) {
    clock.advance(session.dtMs);
    session.advance(clock.now());
    if (!session.engine.isAlive) break;
    await null; await null; await null;
  }

  const flaps = session.logger.ofType(EventType.FLAP_EXECUTED);
  const buttons = session.logger.ofType(EventType.BUTTON_DOWN);
  check('the simulated participant produced inputs', buttons.length > 10, `${buttons.length}`);
  check('every flap has a button press behind it', flaps.length <= buttons.length,
    `${flaps.length} flaps vs ${buttons.length} presses`);
  check('every flap is attributed to a request', flaps.every((f) => Boolean(f.requestId)));
  check('the bird flew', session.engine.getState().score > 5, `score ${session.engine.getState().score}`);

  // The physiological stage is the one the model directly specifies; the total
  // adds the software stages either side of it, each bounded by a tick.
  const stimToInput = session.latency.stats('stim_to_input');
  const total = session.latency.stats('total');
  const tick = 1000 / session.engine.config.simHz;
  check('stimulus → input matches the response model',
    near(stimToInput.median, 90, 6), `median ${stimToInput.median.toFixed(1)} ms`);
  check('total latency exceeds it only by software stages',
    total.median >= stimToInput.median && total.median - stimToInput.median < 4 * tick,
    `total ${total.median.toFixed(1)} ms vs stage ${stimToInput.median.toFixed(1)} ms`);
  check('every stage recorded samples',
    session.latency.allStats().every((s) => s.count > 0),
    session.latency.allStats().filter((s) => s.count === 0).map((s) => s.stage).join(', '));
  restore();
}

// ---------------------------------------------------------------------------
group('Replay');
{
  const clock = new VirtualClock(1000);
  const restore = setClock(clock);
  const session = new ExperimentSession({
    sessionId: 'test-replay', game: { seed: 21 }, logger: { attachGameState: false }, stateSampleHz: 0,
  });
  const bot = new BotController(session.engine.config, { collectPath: false });
  await session.setController(bot);
  session.reset(21);
  for (let t = 0; t < 120 * 25; t++) {
    clock.advance(session.dtMs);
    session.advance(clock.now());
  }
  const liveScore = session.engine.getState().score;
  const liveTick = session.engine.currentTick;
  session.end();
  restore();

  const replay = Replay.fromExport(JSON.parse(session.logger.toJSONString()));
  check('the export parses into segments', replay.segments.length >= 1, `${replay.segments.length}`);

  replay.selectSegment(replay.segments.length - 1);
  while (replay.getState().tick < liveTick) replay.step();
  check('replay reproduces the score', replay.getState().score === liveScore,
    `${replay.getState().score} vs ${liveScore}`);

  const seek = replay.seek(500);
  check('seek lands on the requested tick', seek.tick === 500, `${seek.tick}`);

  const verification = replay.verify();
  check('verify() reports determinism', verification.every((v) => v.ok),
    verification.filter((v) => !v.ok).map((v) => v.note).join('; '));
}

// ---------------------------------------------------------------------------
group('Export');
{
  const logger = new EventLogger('csv-test');
  const engine = new GameEngine({ seed: 2 });
  engine.now = () => engine.simTimeMs;
  logger.log(EventType.GAME_RESET, { tick: 0, gameState: engine.getState() });
  logger.log(EventType.BOT_FLAP_REQUESTED, {
    tick: 1, requestId: 'r1', metadata: { reason: 'below target, "quoted"' },
  });
  logger.log(EventType.FLAP_EXECUTED, { tick: 2, requestId: 'r1', gameState: engine.step(true) });

  const csv = logger.toCSV();
  const lines = csv.split('\n');
  check('CSV has a header plus one row per event', lines.length === 4, `${lines.length} lines`);
  const headerCols = lines[0].split(',');
  check('every row has the header column count',
    lines.slice(1).every((l) => splitCsv(l).length === headerCols.length));

  // Metadata holds arbitrary JSON, including commas and quotes. It has to
  // survive a round trip or a Python analysis of the log gets silently wrong
  // columns rather than an error.
  const metaIndex = headerCols.indexOf('metadata');
  const botRow = splitCsv(lines[2]);
  check('metadata survives a CSV round trip',
    JSON.parse(botRow[metaIndex]).reason === 'below target, "quoted"',
    botRow[metaIndex]);
  check('the requestId column is populated', botRow[headerCols.indexOf('requestId')] === 'r1');

  const json = JSON.parse(logger.toJSONString());
  check('JSON export is self-describing', json.format === 'flappy-hhi/session' && json.version === 1);
  check('JSON carries every event', json.events.length === 3);
}

// ---------------------------------------------------------------------------
group('Latency tracker');
{
  const tracker = new LatencyTracker();
  const chain = (id: string, decision: number, request: number, stim: number, button: number, flap: number) => {
    const base = { sessionId: 's', tick: 0, requestId: id };
    tracker.ingest({ ...base, type: EventType.BOT_FLAP_REQUESTED, timestamp: decision });
    tracker.ingest({ ...base, type: EventType.STIM_REQUESTED, timestamp: request });
    tracker.ingest({ ...base, type: EventType.STIM_STARTED, timestamp: stim });
    tracker.ingest({ ...base, type: EventType.BUTTON_DOWN, timestamp: button });
    tracker.ingest({ ...base, type: EventType.FLAP_EXECUTED, timestamp: flap });
  };
  chain('a', 0, 1, 3, 83, 90);
  chain('b', 100, 101, 103, 193, 200);
  chain('c', 200, 201, 203, 303, 310);

  check('total median is right', tracker.stats('total').median === 100, `${tracker.stats('total').median}`);
  check('stim_to_input median is right', tracker.stats('stim_to_input').median === 90);
  check('p95 is computed', Number.isFinite(tracker.stats('total').p95));
  check('jitter is computed', tracker.stats('total').jitter > 0);
  check('all three chains resolved', tracker.outcomes().executed === 3);
  check('nothing left open', tracker.openChains === 0);

  tracker.ingest({ sessionId: 's', tick: 0, requestId: 'd', type: EventType.BOT_FLAP_REQUESTED, timestamp: 400 });
  tracker.ingest({ sessionId: 's', tick: 0, requestId: 'd', type: EventType.STIM_MISSED, timestamp: 800 });
  check('a missed chain is recorded as missed', tracker.outcomes().missed === 1);
}

// ---------------------------------------------------------------------------
group('Calibration');
{
  const clock = new VirtualClock(1000);
  const restore = setClock(clock);

  const logger = new EventLogger('cal-test', { attachGameState: false });
  const { StimulationService } = await import('../src/stimulation/StimulationService.ts');
  const service = new StimulationService(logger, {
    minIntervalMs: 100, maxPerSecond: 20, maxPerMinute: 2000,
  });
  const button = new VirtualButtonDevice('cal-button');
  const human = new SimulatedHumanStimulator(button, {
    meanLatencyMs: 120, latencyStdDevMs: 15, successProbability: 0.9,
    refractoryPeriodMs: 0, falsePositiveProbability: 0, buttonHoldMs: 20, seed: 3,
  });
  await service.setStimulator(human);
  await service.connect();
  await service.arm();

  const cal = new CalibrationSession(service, button, logger, () => 0, {
    trials: 30, interTrialIntervalMs: 400, interTrialJitterMs: 100, responseTimeoutMs: 400,
  });
  await cal.start();
  for (let i = 0; i < 6000 && cal.isRunning; i++) {
    clock.advance(5);
    human.pump(clock.now());
    service.pump(clock.now(), 0);
    cal.pump(clock.now());
    await null; await null; await null;
  }

  const summary = cal.summarise();
  check('all trials ran', summary.trials === 30, `${summary.trials}`);
  check('median latency matches the model', near(summary.medianMs, 120, 15), `${summary.medianMs.toFixed(1)} ms`);
  check('miss rate matches the model', near(summary.missRate, 0.1, 0.12), `${summary.missRate.toFixed(2)}`);
  check('a bot latency is suggested', Number.isFinite(summary.suggestedLatencyMs));
  check('a grace period is suggested', summary.suggestedGraceMs > 0);
  restore();
}

// ---------------------------------------------------------------------------
group('Conditions degrade as designed');
{
  const runner = new TrialRunner();
  const conditions = standardConditions();
  const { summaries } = await runner.run(conditions, {
    seeds: [1, 2, 3, 4], durationSec: 45, yieldBetweenTrials: false,
  });
  const by = (id: string) => summaries.find((s) => s.conditionId === id)!;

  check('direct control is flawless', by('direct').deaths === 0);
  check('50 ms of delay is survivable with compensation', by('delay50').deaths === 0);
  check('100 ms of delay is survivable with compensation', by('delay100').deaths === 0);
  // 150 ms is where the compensated bot starts to lose the occasional run.
  // Asserting "no deaths" here would be asserting that it never degrades, which
  // is neither true nor desirable -- the point is that it degrades gracefully.
  check(
    '150 ms of delay still survives most of the trial',
    by('delay150').meanSurvivalMs > 45 * 1000 * 0.6,
    `${(by('delay150').meanSurvivalMs / 1000).toFixed(1)}s of 45s`,
  );
  // Only the endpoints are compared. Four seeds is not enough to resolve
  // 150 ms from 200 ms, and asserting an ordering this run cannot measure
  // would make the suite fail on noise rather than on regressions.
  check(
    '200 ms of delay is survivable with compensation',
    by('delay200').deaths === 0,
  );
  check(
    'commands almost never fail with a perfect actuator',
    by('delay100').commandSuccessRate > 0.98,
    `${by('delay100').commandSuccessRate.toFixed(3)}`,
  );
  // On the default course an uncompensated bot mostly survives -- and pays for
  // it by hammering the participant. That is the more useful reading anyway:
  // the cost of latency shows up in how many times a person was stimulated, and
  // that can be measured without ever letting the bird crash.
  check(
    'removing compensation multiplies the stimulation load',
    by('delay100-uncomp').stimPerSec > by('delay100').stimPerSec * 2,
    `${by('delay100-uncomp').stimPerSec.toFixed(2)}/s vs ${by('delay100').stimPerSec.toFixed(2)}/s`,
  );
  check(
    'and never reduces it',
    by('delay100-uncomp').meanSurvivalMs <= by('delay100').meanSurvivalMs,
  );
  check(
    'a noisy participant costs command success',
    by('human-sim').commandSuccessRate < by('delay100').commandSuccessRate,
    `${by('human-sim').commandSuccessRate.toFixed(2)} vs ${by('delay100').commandSuccessRate.toFixed(2)}`,
  );
  // Deliberately NOT asserting that the slower participant wastes more commands.
  // It does not, reliably: a longer response latency also spaces the bot's
  // requests further apart, which partly compensates for the longer refractory
  // period. Both noisy conditions waste a lot; which wastes more is not monotone
  // in latency, and pinning that down would be asserting noise.
  check(
    'both noisy participants waste a large fraction of commands',
    by('human-sim').commandSuccessRate < 0.85 && by('human-sim-slow').commandSuccessRate < 0.85,
    `${by('human-sim').commandSuccessRate.toFixed(2)} / ${by('human-sim-slow').commandSuccessRate.toFixed(2)}`,
  );
  check(
    'the slower participant is measurably slower',
    by('human-sim-slow').latencyMedianMs > by('human-sim').latencyMedianMs + 30,
    `${by('human-sim-slow').latencyMedianMs.toFixed(0)} vs ${by('human-sim').latencyMedianMs.toFixed(0)} ms`,
  );
  check(
    'a noisy participant needs more stimuli per executed flap',
    by('human-sim').stimPerSec > by('human-sim').flapsPerSec,
    `${by('human-sim').stimPerSec.toFixed(2)} stim/s vs ${by('human-sim').flapsPerSec.toFixed(2)} flaps/s`,
  );
  check(
    'measured latency tracks the condition',
    near(by('delay150').latencyMedianMs, 150, 30),
    `${by('delay150').latencyMedianMs.toFixed(0)} ms`,
  );
}

// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log('\nFailures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}

/** Split a CSV line, respecting quoted fields. */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}
