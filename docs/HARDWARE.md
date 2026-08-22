# Hardware integration and safety checklist

This document covers connecting real hardware: an input device (switch or EMG),
and — separately and much more carefully — a Backyard Brains Human-Human
Interface.

Read the whole thing before connecting anything to a person.

---

## 1. Input devices (no stimulation involved)

An input device only *reports*. It cannot stimulate anyone, and nothing in this
section is safety-critical.

### Option A — WebSerial, browser talks to the microcontroller directly

`src/hardware/SerialInput.ts`. Newline-delimited ASCII at 115200 8N1:

```
B1            button pressed
B0            button released
E <int>       EMG sample, channel 0
E <ch> <int>  EMG sample, channel <ch>
#<text>       comment, ignored
```

A reference sketch is in `firmware/button_emg_serial/button_emg_serial.ino`.

WebSerial needs a Chromium-based browser, a secure context (`localhost` counts),
and a user gesture — hence the explicit **Connect input device** button.

### Option B — WebSocket bridge (usually better in a lab)

`src/hardware/WebSocketInput.ts`. A small local process owns the serial link and
forwards JSON frames:

```json
{ "type": "button", "down": true, "t": 1234.5 }
{ "type": "emg", "value": 812, "channel": 0, "t": 1234.5 }
```

`t` is optional; when present it must be on the browser's `performance.now()`
timeline. If your bridge cannot guarantee that, omit it and arrival time is
used. A reference bridge is in `bridge/serial_bridge.py`.

This is usually the better option: it works in any browser, it survives a page
reload, and it can sit alongside an existing acquisition program.

### Timestamps and what they cost you

Timestamps are taken when the browser parses the line. That includes USB
transfer and read scheduling — typically a few milliseconds, occasionally more.
It is real latency and it belongs in the measurement. If it matters for your
study, timestamp edges on the microcontroller and send the offset; the
`input → flap` row in the latency panel is where any discrepancy will show up.

---

## 2. Backyard Brains HHI — read this before connecting anything

### What this software does and does not do

`src/stimulation/BackyardBrainsHHIAdapter.ts` is the only file in the project
that knows anything Backyard Brains-specific. It controls **timing only**:
when a stimulus happens and for how long, within limits an operator sets.

It does **not** set stimulation intensity, current, voltage, pulse width,
frequency, waveform, or electrode configuration. There is no field for any of
those in `StimulusRequest`, deliberately — see the header comment in
`src/stimulation/Stimulator.ts`. Those parameters are set by a human, on the
hardware, following the manufacturer's documented procedure, with the
participant present and able to stop.

If you find yourself adding a `SET_INTENSITY` command, stop and reconsider what
the autonomous controller would then be optimising.

### The adapter is UNVERIFIED

This project has **not** verified that a documented computer-control protocol
exists for the HHI's stimulation output, and it does not invent one. The HHI is
an analog instrument: intensity is set with a physical control, and the unit
fires when its trigger input is driven.

The adapter therefore assumes an integration where a microcontroller you flash
drives that trigger:

```
browser  --WebSerial-->  your trigger microcontroller
                                |
                                | drives the HHI trigger input
                                v
                    Backyard Brains HHI   (intensity set by hand)
                                |
                                v
                    participant's forearm moves
                                |
                                v
              switch / EMG -> InputDevice -> game
```

The command set below is the adapter's protocol to **your microcontroller**. It
is not a Backyard Brains protocol and does not claim to be:

```
PING       -> PONG <firmware>
ARM        -> ARMED
DISARM     -> DISARMED
TRIG <ms>  -> TRIG <ms> OK
STOP       -> STOPPED
```

Duration is the only parameter that crosses the boundary.

A reference sketch with its own independent limits is in
`firmware/hhi_trigger/hhi_trigger.ino`.

### Checklist before a participant is connected

Nothing below is optional, and the software cannot check any of it for you.

- [ ] Confirm, against the documentation for **your** HHI unit, how its trigger
      input is intended to be driven, and that driving it the way your interface
      does is a supported use.
- [ ] Confirm the trigger interface is electrically isolated from the
      stimulation circuit as the manufacturer intends. Your microcontroller must
      not become a current path to the participant.
- [ ] Confirm the firmware enforces its own maximum pulse duration and maximum
      rate, independently of this software. The `SafetyGate` in the browser is a
      backstop against a controller bug. It is not a safety system, and a
      crashed tab must not be able to leave an output asserted.
- [ ] Confirm the firmware fails safe: on reset, on loss of serial, and on
      power-up, the trigger output must be inactive.
- [ ] Test `STOP` and confirm it de-asserts the trigger immediately.
- [ ] Confirm the hardware emergency stop — power switch, intensity control,
      electrode removal — is within the participant's own reach, and that they
      know to use it. **This, not the software, is the emergency stop you are
      relying on.**
- [ ] Set stimulation intensity by hand, with the participant present, starting
      from zero, following the manufacturer's procedure. Record what you set in
      the "Intensity note" field so it lands in the session log.
- [ ] Obtain informed consent covering involuntary movement and the ability to
      stop at any time, and whatever approval your institution requires for
      human-subjects research involving electrical stimulation.
- [ ] Confirm no contraindications for the participant (implanted electronic
      devices such as pacemakers, epilepsy, pregnancy, cardiac conditions,
      broken skin at the electrode site) per the manufacturer's guidance.
- [ ] Only then tick **"Operator has completed the hardware checklist"** in the
      HHI panel. Until it is ticked, `connect()` throws.

The flag is never persisted. Reloading the page clears it, on purpose:
a stimulation setup must be re-established by a person at the start of every
session.

### What the software enforces on top of all that

- Starts with a `MockStimulator`, disconnected from everything.
- Connecting and arming are separate, explicit operator actions.
- Arming real (non-simulated) hardware requires an additional confirmation.
- `SafetyGate` rejects anything violating the operator's configured refractory
  period, per-second rate, per-minute rate, pulse duration, session total, or
  armed-period time limit. Rejections are logged, never silently dropped.
- Emergency stop (**Esc**, or the STOP button) disarms, latches, stops new
  requests, and pauses autonomous control. Clearing the latch is a separate
  deliberate action.
- Switching modes always disarms first.
- The autonomous controller decides *when*, never *how strong*.

---

## 3. Recommended bring-up order

Do not skip steps. Each one removes a class of problem from the next.

1. **Keyboard.** Confirm the game runs and the dashboard updates.
2. **Direct bot.** Confirm the bot clears pipes indefinitely. If it does not,
   fix that before adding an actuator; you will not be able to attribute
   anything later.
3. **Simulated human.** Confirm the full mediated pipeline: intents, requests,
   stimulus events, virtual button presses, flaps, and a plausible latency
   table. No hardware yet.
4. **Physical button.** Confirm a real switch flaps the bird and that
   `BUTTON_DOWN` timestamps look sane.
5. **EMG.** Confirm the envelope and threshold behave on a real signal, with the
   participant contracting voluntarily. Set the thresholds here.
6. **Calibration, with stimulation, on yourself or an experienced operator
   first.** Confirm response latency and miss rate look physiological.
7. **Only then** the full HHI mode with a participant.
