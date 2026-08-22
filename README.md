# flappy-hhi

A small, deterministic Flappy Bird clone built as an experimental harness for
human-machine-interface research with EMG and a Backyard Brains Human-Human
Interface (HHI).

The long-term experiment it is built for:

```
game state → autonomous controller → stimulation command →
participant's arm movement → physical input → updated game state
```

The point is to compare direct computer control against control mediated
through a human arm, and to measure exactly where the time goes in between.

**The central architectural principle, which everything else follows from:**

> The bot generates intent. The stimulation system attempts to turn that intent
> into a human movement. The game only responds when the resulting movement is
> actually detected.

A bot deciding a flap should happen is not the same event as a flap happening.
Those are separate events, with separate timestamps, and the gap between them is
the object of study.

---

## Quick start

Needs Node 18+.

```bash
npm install
npm run dev          # http://localhost:5173
npm test             # 66 invariant checks, ~15 s
npm run bench        # headless condition comparison, ~1 s
```

Nothing connects to hardware and nothing is armed until you say so. On startup
the stimulator is a `MockStimulator`, connected to nothing, producing nothing.

### Try this first

1. **Keyboard** — play it. Space / ↑ / W. R restarts, P pauses.
2. **Direct bot** — watch it clear pipes indefinitely. The overlay shows its aim
   point, its prediction, and the error term it is thresholding.
3. **Simulated human** — the mediated pipeline with no hardware. Press **ARM**
   (nothing can flap until you do — that is the architecture, not a bug). The
   bot now stimulates a synthetic participant with an 80 ± 20 ms response
   latency and a 95% success rate, and the bird flies through it.
4. **Turn off "Latency compensation"** and restart. The bird mostly survives —
   and the stimulation rate triples, from ~1.1/s to ~3.1/s. Switch the Game
   panel to the **Classic** preset and it dies in four seconds instead. Both
   readings are the same effect; see [the stimulation budget](#the-stimulation-budget).
5. **Run comparison** — every condition, headless, in about a second.
6. **Export JSON**, then **Replay current session** at 0.1× and watch the four
   frames between a decision and the hand arriving.

---

## What the bot actually does

`src/controllers/BotController.ts`. The whole policy is four steps:

1. Predict where the bird will be when an impulse issued *now* would actually
   land — `latencyMs` from now, folding in impulses already in flight.
2. Aim at the centre of the next gap, biased down by `aimOffset` and blended
   toward the pipe after it when there is time.
3. Flap if that prediction is below the aim point.
4. Never flap into the ceiling; always flap away from the floor.

Step 1 is the entire project. With `latencyMs = 0` this is an ordinary reactive
Flappy bot. With `latencyMs = 120` it is a bot flying a bird through a human
arm, forced to release a stimulation request before it can see the reason for it.

A short-horizon rollout planner was tried as a safety veto over this rule. It
changed the decision on 0.28% of ticks in the worst condition and never in the
others, for roughly 50× the CPU. It was removed. The rule is the controller.

### Measured performance

`npm run bench` — 10 seeds × 60 s per condition, on a virtual clock, on the
default **Balanced** course:

```
condition                                    mean score  survival  deaths  flaps/s  stim/s  success  latency  jitter
Direct bot (no actuator)                           28.0     60.0s    0/10     1.11    0.00        -        -       -
Bot + 50 ms delay                                  28.0     60.0s    0/10     1.13    1.13    99.9%     50ms     4ms
Bot + 100 ms delay                                 28.0     60.0s    0/10     1.11    1.12    99.9%    100ms     4ms
Bot + 150 ms delay                                 28.0     60.0s    0/10     1.11    1.11    99.8%    150ms     4ms
Bot + 200 ms delay                                 28.0     60.0s    0/10     1.11    1.11    99.9%    200ms     4ms
Bot + 100 ms delay, NO compensation                25.5     55.0s    2/10     3.09    3.09   100.0%    101ms     4ms
Bot + simulated human noise (80±20 ms, 95%)        28.0     60.0s    0/10     0.89    1.46    60.7%     87ms    21ms
Bot + slow noisy human (150±30 ms, 90%)            27.2     58.4s    1/10     1.01    1.65    61.4%    155ms    30ms
```

A score of 28 is the ceiling — every pipe in 60 seconds.

Three things in that table are worth dwelling on:

- **Compensation is the whole game.** Its absence at 100 ms triples the
  stimulation rate, 1.11 → 3.09 per second, and starts killing runs.
- **A noisy participant loses 40% of commands.** The `human-sim` row asks for
  1.46 stimuli/s and gets 0.89 flaps/s. That is not the model's 95% success
  rate — it is the participant's 120 ms refractory period colliding with a bot
  that wants to correct more often than a body can respond. The bird survives
  anyway. The gap between commands issued and movements produced is itself an
  observable, and it is why `intents`, `requested`, `movements` and `missed` are
  four separate counters.
- **`stim/s` is the column that decides whether a protocol is acceptable.**
  Every one of those stimulations is delivered to a person.

### Parameters that turn out to matter

Most of the bot's parameters sit on a flat optimum; two do not.

`inFlightGraceMs` (default 10 ms) is how long past its expected arrival the bot
keeps believing in a request. While it believes, it stays quiet — so every
millisecond of misplaced faith in a response that will never come is a
millisecond of free fall. At a 300 ms grace, a 5% miss rate kills the bird
within 20 s. At 10 ms it survives indefinitely. Calibration suggests a value
from (p95 − median) of the measured response distribution.

`minIntentIntervalMs` is floored at the safety gate's refractory period plus one
tick whenever stimulation is in the loop. Asking faster than the safety layer
will allow just fills the log with rejections and leaves the bot believing in
impulses that were never dispatched.

---

## The stimulation budget

Every flap in a mediated run is a real electrical stimulus delivered to a
person, so **how often the bot has to flap is an ethical budget, not a taste
setting**. It is the first thing to tune, and the dashboard shows it live.

Four presets, one click each in the Game panel. The rates are measured — flaps
per second a direct bot actually needed over 10 seeds × 90 s, not estimates:

| preset | flaps/s | vs Classic | what it costs |
|---|---|---|---|
| Classic | 2.66 | — | the original undamped course |
| **Balanced** (default) | **1.11** | 2.4× quieter | slightly wider pipe spacing |
| Quiet | 0.96 | 2.8× quieter | floatier flight, 300 px spacing |
| Minimal stimulation | 0.59 | 4.5× quieter | noticeably floaty |

### What actually reduces the rate, and what it costs

The rate is set by how long the bird can coast between corrections. Two levers
move it, and **both are visible on screen** — there is no invisible setting that
makes a bird flap half as often, and it is worth being upfront about that:

- **Sink rate** (`gravity / drag`). The big lever. Low gravity *on its own does
  not work*: the bird just accelerates into a dive more slowly, and still needs
  constant rescuing. It has to be paired with **drag**, which gives it a steady
  sink rate instead of an accelerating one. That is why `drag` exists.
- **Pipe spacing.** Not optional at low gravity. A slow-sinking bird physically
  cannot descend between two closely spaced gaps, and nothing much below
  1 flap/s survives at the classic 240 px spacing at *any* gravity. The UI shows
  how far the bird can descend between pipes and warns when the course has been
  made impossible rather than merely hard.

Three further levers *are* invisible, but they buy survival rather than quiet:
`maxGapCenterStep` (caps the vertical jump between consecutive gaps — every pipe
still looks randomly placed), `hitboxScale` (shrinks the collision circle inside
the sprite), and `collisionGraceMs` (a flap arriving slightly late still rescues
a clip). That last one is the one that specifically forgives a *slow
participant* rather than a badly aimed bot.

**Gravity can be set to 0.** It is allowed because it is a legitimate limit to
probe, but the flap is then the only force in the world: the bird can only ever
climb, and any gap below it is unreachable. The UI says so rather than silently
letting you build an unplayable course.

### A gentle course is a less sensitive experiment

Difficulty is also the study's sensitivity, and that is worth choosing
deliberately. At 120 ms of *uncompensated* delay:

| course | outcome |
|---|---|
| Classic | dead in 4 s |
| Balanced | survives, at 3.2 stimuli/s instead of 1.1 |
| Quiet | survives, at 2.2 stimuli/s instead of 1.0 |

The latency effect does not disappear on a gentle course — it moves out of the
survival time and into the stimulation count. For this experiment that is
arguably the better dependent variable: it is measurable without ever letting
the participant crash, and it is denominated in the currency that matters.

---

## The pipeline, and how it is measured

Every stage is a separate logged event carrying a shared `requestId`:

```
BOT_FLAP_REQUESTED   the controller formed an intent
       │             ← decision → request
STIM_REQUESTED       the software asked for a pulse
       │             ← software / transport
STIM_STARTED         the stimulator reported the pulse beginning
STIM_ENDED           … and ending
       │             ← physiological latency
BUTTON_DOWN          a real input transition was detected
       │             ← simulation input quantisation
FLAP_EXECUTED        the game applied a flap impulse
```

Anything that breaks the chain gets its own terminal event — `STIM_REJECTED`,
`STIM_MISSED`, `INPUT_FALSE_POSITIVE` — so no request silently disappears from
the analysis. A request the safety layer refused and a participant who did not
respond look identical in the score and completely different in the log.

`LatencyTracker` reconstructs the chains and reports current / median / mean /
p95 / jitter per stage. It is a pure consumer of the event stream, so feeding it
a saved session file produces the same numbers as the live dashboard.

### Two clocks

Both matter, and conflating them produces latency numbers that look plausible
and are wrong.

- The **simulation clock** (`tick`, `simTimeMs`) advances in exact 1/120 s steps.
  Physics, replay and determinism depend on it. It is the right x-axis for a
  trajectory plot.
- The **wall clock** (`Clock.now()`) is when things really happened. Response
  latency is only meaningful on this one.

Every tick is stamped with the wall clock at the moment it is simulated. When
one animation frame catches up several ticks they share a timestamp, which is
truthful — they really did all execute at that instant — and it guarantees an
input edge is never stamped *after* the flap it caused. A nominal per-tick time
cannot guarantee that across a frame boundary, and a negative stage duration
disappears from the statistics rather than announcing itself.

---

## Modes

| mode | intent from | actuator | flap comes from |
|---|---|---|---|
| Keyboard | human | none | keydown |
| Mouse / touch | human | none | pointerdown |
| Direct bot | bot | none | the decision itself |
| Simulated human | bot | `SimulatedHumanStimulator` | virtual button |
| Physical button | human | none | real switch |
| EMG | human | none | EMG threshold crossing |
| HHI human | bot | `BackyardBrainsHHIAdapter` | real switch / EMG |

The last row is the experiment. Every other row exists so that row can be built,
debugged and baselined without a person attached.

Two development stand-ins, both clearly labelled as such in the UI and in the
logs: a keyboard key can act as the external switch, and a key can inject a
burst into the simulated EMG signal. In both cases only the muscle is faked —
the debouncer, the envelope filter, the threshold detector and the refractory
logic are the real ones.

---

## Safety

Stimulation is treated as a safety-critical external actuator. See
[`docs/HARDWARE.md`](docs/HARDWARE.md) for the full checklist.

- **Simulation by default.** Startup is `MockStimulator`, connected to nothing.
  The app never automatically connects to or arms physical hardware.
- **Explicit arming.** Connecting and arming are separate deliberate operator
  actions. Selecting "HHI human" from a dropdown arms nothing. Arming real
  hardware requires an additional confirmation naming the hand-set intensity.
- **Persistent status.** A banner is always visible and colour-coded:
  `SIMULATION` / `CONNECTED / DISARMED` / `CONNECTED / ARMED` / `EMERGENCY STOP`.
- **Emergency stop.** Esc or the STOP button disarms, latches, stops new
  requests, and pauses autonomous control. Clearing the latch is separate and
  deliberate. Hardware emergency stop — power, intensity control, electrode
  removal — remains the mechanism actually relied upon.
- **Rate limiting and refractory period.** `SafetyGate` rejects anything
  violating the operator's configured limits, and logs every rejection.
- **No automatic intensity optimisation.** The controller decides *when* a
  stimulation happens and for how long, within operator-set bounds. It cannot
  decide how strong. There is no intensity, current, voltage, waveform or
  electrode field in `StimulusRequest`, deliberately — a field that does not
  exist cannot be optimised against a game score. Those parameters are set by a
  human, on the hardware, following the manufacturer's documented procedure.

### On the Backyard Brains adapter

`BackyardBrainsHHIAdapter` is **unverified** and throws on `connect()` until an
operator ticks a checklist flag that is never persisted across a reload.

This project has not verified that a documented computer-control protocol exists
for the HHI's stimulation output, and it does not invent one. The HHI is an
analog instrument: intensity is set with a physical control and the unit fires
when its trigger input is driven. The adapter assumes a microcontroller you
flash drives that trigger, and its command set carries timing only
(`PING` / `ARM` / `DISARM` / `TRIG <ms>` / `STOP`). That protocol is between this
software and *your* interface board — it is not a Backyard Brains protocol.

A reference sketch with its own independent duration and rate limits, which fail
safe on reset and on loss of serial, is in `firmware/hhi_trigger/`.

---

## Calibration

A separate panel that measures **timing only**. It never touches stimulation
intensity, and it must never be extended to: an automated loop nudging intensity
upward until responses became reliable would be indistinguishable in code from
this class, if this class could write to the stimulator's parameters. It cannot.

```
operator arms  →  repeated manufacturer-supported stimuli, randomised interval
               →  wait for a detected input  →  record the interval
               →  median, distribution, miss rate
               →  operator chooses whether to apply it
```

The inter-trial interval is randomised so a participant cannot anticipate the
rhythm and produce an anticipation time instead of a response time. Results are
offered as suggestions behind an Apply button, never applied automatically —
three responses and seventeen misses produce a confident-looking median, and an
operator should see that before it becomes the number the autonomous controller
plans against.

Applying it sets the bot's `latencyMs` (median), `inFlightGraceMs` (p95 −
median), and a floor on `minIntentIntervalMs` (p95 + 40 ms).

---

## Logging, export, replay

Everything is recorded: controller decisions, game state, stimulation requests
and acknowledgements, detected inputs, actual flaps, collisions, score, safety
rejections, calibration trials.

Export as JSON (complete, replayable) or CSV (flat, one row per event, with game
state spread into fixed columns and anything irregular in a JSON `metadata`
column). `analysis/analyze_session.py` reads either and reconstructs the
pipeline chains:

```bash
python3 analysis/analyze_session.py session.json
python3 analysis/analyze_session.py session.json --plot     # needs matplotlib
```

**Replay** reconstructs a run from its seed plus the ticks on which flaps were
executed — nothing else is needed, because the engine is deterministic. Slow
motion down to 0.05×. `Verify determinism` re-simulates every run in a file and
checks the reconstructed score and death tick against what was recorded, which
is a direct test that the property every comparison quietly depends on still
holds.

---

## The artwork

Original work for this project, authored as text: `Sprites.ts` holds the bird as
three 21 × 15 grids of characters keyed to a palette, so a researcher can read
the sprite, edit it, and know exactly what will be drawn. The scene is rendered
into an offscreen buffer at one pixel per art pixel and upscaled by an integer
factor with nearest-neighbour filtering; the instrument overlay is drawn
afterwards at full device resolution so the text stays sharp and the lines stay
thin. There is a `Lab` look one click away that drops the scenery entirely, for
figures where the aim point and the prediction have to be unambiguous.

No sprites were taken from Flappy Bird. Most of the "CC0 flappy bird" asset
packs in circulation are the original game's art re-uploaded by someone who does
not own it, and a CC0 tag from a non-author is worth nothing.

---

## Architecture

```
src/
  Clock.ts                     one injectable source of wall-clock time
  game/
    GameState.ts               the typed state API + config
    GameEngine.ts              deterministic fixed-timestep simulation
    Physics.ts                 damped integration + the prediction the bot uses
    Pipes.ts                   seeded pipe field
    Difficulty.ts              presets, and the stimulation-budget arithmetic
    Rng.ts                     mulberry32; the only randomness in the project
    Renderer.ts                canvas: 8-bit scene + sharp instrument overlay
    Sprites.ts                 hand-authored pixel art as editable text
    Backdrop.ts                parallax sky, clouds, bushes, scrolling ground
  controllers/
    Controller.ts              the interface, and the intent/execution rule
    KeyboardController.ts  MouseController.ts
    BotController.ts           the rule-based autonomous controller
    ExternalButtonController.ts  EmgController.ts
    StimulationController.ts   bot intent → stimulator → detected input → flap
    SimulatedStimulationController.ts
  stimulation/
    Stimulator.ts              interface; no intensity parameter, on purpose
    SafetyGate.ts              arming, rate limits, refractory, emergency stop
    StimulationService.ts      the one door between intent and hardware
    MockStimulator.ts  SimulatedHumanStimulator.ts
    BackyardBrainsHHIAdapter.ts    the only vendor-specific file
  hardware/
    InputDevice.ts             the boundary with the physical world
    VirtualButtonDevice.ts  KeyboardButtonDevice.ts
    SerialInput.ts  WebSocketInput.ts  SimulatedEmgDevice.ts
  experiments/
    ExperimentSession.ts       engine + controller + logging + the loop
    EventLogger.ts  Events.ts  LatencyTracker.ts
    Calibration.ts  Replay.ts  TrialRunner.ts
  ui/                          plain DOM, no framework
  app/                         App, Config, Modes
```

Rules the layering enforces:

- `game/` imports nothing from `hardware/`, `stimulation/`, or `ui/`. The engine
  has no idea whether a flap came from a keyboard or a stimulated wrist.
- Controllers see only `GameState`. Nothing in the controller layer reaches into
  the engine.
- Nothing calls `Stimulator.requestStimulus` directly; every request goes
  through `StimulationService`, so every request is rate-limited and logged.
- Only `BackyardBrainsHHIAdapter.ts` knows anything vendor-specific.
- No `Math.random()` anywhere. No `performance.now()` outside `Clock.ts` except
  in the real-hardware adapters, whose events arrive from the outside world and
  must be stamped on the real timeline regardless of what the simulation is
  doing.

### Determinism

Same seed + same sequence of executed-flap ticks ⇒ bit-identical run. This is
what makes replay exact, comparisons fair, and offline parameter sweeps worth
anything.

Everything stochastic — pipe layout, physiological latency, response failures —
draws from an explicitly seeded `Rng`. The simulation runs on a fixed-timestep
accumulator, never a variable frame delta: with a variable step the same seed
and the same inputs would produce different trajectories on different machines
and every comparison in the project would be uninterpretable.

### Headless trials

`TrialRunner` runs the *real* session, controller, safety gate and simulated
participant, substituting only the clock. Eighty 60-second trials take about a
second. `Stimulator.requestStimulus` returns a promise because a real serial
device does, so each tick drains the microtask queue with `await null` — which
does not yield to timers or rAF, so nothing else can observe the virtual clock.
The app stops its animation loop before starting a batch.

---

## Development sequence

The project was built and validated in this order, and the bring-up order in
`docs/HARDWARE.md` mirrors it:

1. The clone. 2. Controller abstraction. 3. A bot that reliably plays.
4. Full state and event logging. 5. Simulated human latency.
6. Latency-aware control. 7. Physical button support.
8. Calibration and latency measurement. 9. The HHI adapter.

Nothing earlier was blocked on hardware availability, which is the whole reason
`SimulatedHumanStimulator` and `VirtualButtonDevice` exist.

---

## Extending it

**A new control source.** Implement `Controller`. Return `flap: true` only when
something actually happened. Add a mode to `src/app/Modes.ts`.

**A new input device.** Extend `BaseInputDevice`, emit `ButtonEvent` or
`EmgSample`. Everything downstream — debouncing, logging, attribution, latency —
already works.

**A new stimulator.** Implement `Stimulator`. Do not add an intensity parameter.
Real hardware sets `simulated = false`, which is what makes the banner loud and
the arming confirmation appear.

Swapping `SimulatedHumanStimulator` for `BackyardBrainsHHIAdapter`, and
`VirtualButtonDevice` for `SerialInput`, is a change in `src/app/Modes.ts` and
`src/app/App.ts`. No game code and no bot code changes. That was the design
constraint.

---

## Licence

MIT. See [LICENSE](LICENSE).

This is research software for authorised human-subjects work. It is not a
medical device, it is not certified for any clinical purpose, and the safety
mechanisms in it are software backstops against software bugs — not a substitute
for the manufacturer's documented procedures, appropriate supervision, or ethics
approval.
