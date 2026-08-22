/*
 * flappy-hhi — HHI trigger interface firmware.
 *
 * ===========================================================================
 * THIS BOARD DRIVES THE TRIGGER INPUT OF A STIMULATOR ATTACHED TO A PERSON.
 * Read docs/HARDWARE.md in full before flashing or wiring it. This sketch is a
 * REFERENCE, not a verified design: you are responsible for confirming that
 * driving your HHI's trigger this way is a supported use of your unit, and that
 * the trigger circuit is isolated from the stimulation circuit as the
 * manufacturer intends.
 * ===========================================================================
 *
 * What it does
 *   Speaks the timing-only protocol that src/stimulation/BackyardBrainsHHIAdapter.ts
 *   uses, over USB serial at 115200:
 *
 *       PING       -> PONG hhi-trigger-v1
 *       ARM        -> ARMED
 *       DISARM     -> DISARMED
 *       TRIG <ms>  -> TRIG <ms> OK        (or TRIG ERR <reason>)
 *       STOP       -> STOPPED             (latched; ARM again to clear)
 *
 * What it deliberately does NOT do
 *   Nothing here sets or reads stimulation intensity, current, voltage, pulse
 *   width, frequency, waveform, or electrode configuration. Those are set by
 *   hand on the HHI, by an operator, following the manufacturer's procedure.
 *   Duration is the only parameter that crosses this boundary. Do not add more.
 *
 * The limits below are enforced HERE, independently of the browser.
 *   The software SafetyGate is a backstop against a controller bug. It runs in
 *   a browser tab that can crash, be closed, or lose its serial link, and it
 *   must not be the only thing standing between a bug and a person. These
 *   limits are deliberately stricter than the software defaults; tighten them
 *   to whatever your protocol specifies.
 *
 * Fail-safe behaviour
 *   - Output is inactive on power-up and on reset (before anything else runs).
 *   - Output is inactive until an explicit ARM.
 *   - A pulse is ended by the main loop even if serial goes away mid-pulse.
 *   - Losing serial for SERIAL_TIMEOUT_MS disarms.
 *   - STOP latches off until an explicit ARM.
 *
 * Wiring
 *   TRIGGER_PIN -> the isolated trigger input of the HHI, per its documentation.
 *   LED_PIN     -> an indicator the operator can see from across the room.
 */

const int  TRIGGER_PIN = 9;
const int  LED_PIN     = LED_BUILTIN;
const long BAUD        = 115200;

/* Active level of the trigger output. Set to LOW for an active-low input. */
const int  TRIGGER_ACTIVE   = HIGH;
const int  TRIGGER_INACTIVE = LOW;

/* ---- independent hardware limits ---------------------------------------- */
const unsigned long MAX_PULSE_MS        = 150UL;   /* longest single pulse      */
const unsigned long MIN_INTERVAL_MS     = 250UL;   /* refractory between onsets */
const unsigned int  MAX_PER_10S         = 20U;     /* rolling rate cap          */
const unsigned long ARMED_TIMEOUT_MS    = 600000UL;/* auto-disarm after 10 min  */
const unsigned long SERIAL_TIMEOUT_MS   = 3000UL;  /* disarm if the host goes away */

bool          armed        = false;
bool          stopped      = false;
bool          pulsing      = false;
unsigned long pulseEndsAt  = 0;
unsigned long lastOnsetAt  = 0;
unsigned long armedAt      = 0;
unsigned long lastRxAt     = 0;

unsigned long onsetTimes[MAX_PER_10S];
unsigned int  onsetCount = 0;

String line;

void setTrigger(bool on) {
  digitalWrite(TRIGGER_PIN, on ? TRIGGER_ACTIVE : TRIGGER_INACTIVE);
  digitalWrite(LED_PIN, on ? HIGH : LOW);
}

void endPulse() {
  pulsing = false;
  setTrigger(false);
}

void disarm() {
  armed = false;
  endPulse();
}

void setup() {
  /* Drive the output inactive before anything else can happen. */
  pinMode(TRIGGER_PIN, OUTPUT);
  digitalWrite(TRIGGER_PIN, TRIGGER_INACTIVE);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

  Serial.begin(BAUD);
  line.reserve(32);
  lastRxAt = millis();
}

/* Count onsets in the last 10 s, compacting the ring as it goes. */
unsigned int recentOnsets(unsigned long now) {
  unsigned int kept = 0;
  for (unsigned int i = 0; i < onsetCount; i++) {
    if (now - onsetTimes[i] < 10000UL) onsetTimes[kept++] = onsetTimes[i];
  }
  onsetCount = kept;
  return kept;
}

void handleTrig(const String &arg) {
  const unsigned long now = millis();

  if (stopped)                            { Serial.println(F("TRIG ERR stopped"));    return; }
  if (!armed)                             { Serial.println(F("TRIG ERR disarmed"));   return; }
  if (pulsing)                            { Serial.println(F("TRIG ERR busy"));       return; }
  if (now - lastOnsetAt < MIN_INTERVAL_MS){ Serial.println(F("TRIG ERR refractory")); return; }
  if (recentOnsets(now) >= MAX_PER_10S)   { Serial.println(F("TRIG ERR rate"));       return; }

  long ms = arg.toInt();
  if (ms <= 0) { Serial.println(F("TRIG ERR duration")); return; }
  if ((unsigned long)ms > MAX_PULSE_MS) ms = (long)MAX_PULSE_MS;   /* clamp, do not refuse */

  pulsing     = true;
  pulseEndsAt = now + (unsigned long)ms;
  lastOnsetAt = now;
  onsetTimes[onsetCount++] = now;
  setTrigger(true);

  Serial.print(F("TRIG "));
  Serial.print(ms);
  Serial.println(F(" OK"));
}

void handleLine(String cmd) {
  cmd.trim();
  if (cmd.length() == 0) return;

  if (cmd == F("PING")) {
    Serial.println(F("PONG hhi-trigger-v1"));
  } else if (cmd == F("ARM")) {
    if (stopped) stopped = false;      /* an explicit ARM clears a latched STOP */
    armed   = true;
    armedAt = millis();
    Serial.println(F("ARMED"));
  } else if (cmd == F("DISARM")) {
    disarm();
    Serial.println(F("DISARMED"));
  } else if (cmd == F("STOP")) {
    stopped = true;
    disarm();
    Serial.println(F("STOPPED"));
  } else if (cmd.startsWith(F("TRIG"))) {
    handleTrig(cmd.substring(4));
  } else {
    Serial.println(F("ERR unknown"));
  }
}

void loop() {
  const unsigned long now = millis();

  /* End a pulse on time regardless of what the host is doing. */
  if (pulsing && (long)(now - pulseEndsAt) >= 0) endPulse();

  /* Auto-disarm on a long armed period or a dead host. */
  if (armed && (now - armedAt > ARMED_TIMEOUT_MS)) {
    disarm();
    Serial.println(F("DISARMED timeout"));
  }
  if (armed && (now - lastRxAt > SERIAL_TIMEOUT_MS)) {
    disarm();
    Serial.println(F("DISARMED link"));
  }

  while (Serial.available()) {
    const char c = (char)Serial.read();
    lastRxAt = now;
    if (c == '\n') {
      handleLine(line);
      line = "";
    } else if (c != '\r' && line.length() < 30) {
      line += c;
    }
  }
}
