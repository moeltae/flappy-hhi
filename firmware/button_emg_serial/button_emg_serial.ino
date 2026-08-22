/*
 * flappy-hhi — input device firmware (button + optional EMG envelope).
 *
 * Reports a switch and an analog channel over USB serial in the line protocol
 * that src/hardware/SerialInput.ts expects:
 *
 *     B1            button pressed
 *     B0            button released
 *     E <int>       EMG sample on channel 0
 *
 * This board only *reports*. It cannot stimulate anyone, it is not connected to
 * any stimulator, and nothing here is safety-critical. For the trigger
 * interface — which is — see ../hhi_trigger/.
 *
 * Wiring
 *   BUTTON_PIN -> switch -> GND        (uses the internal pull-up, so idle HIGH)
 *   EMG_PIN    -> the analog output of an EMG amplifier
 *                 (e.g. a Backyard Brains Muscle SpikerShield envelope output)
 *
 * Tested on an Arduino Uno / Leonardo. Any board with USB CDC serial works.
 */

const int  BUTTON_PIN   = 2;
const int  EMG_PIN      = A0;
const long BAUD         = 115200;

/* Contact debounce. The browser debounces too, but doing it here as well keeps
 * a bouncing switch from flooding the link. Reports the FIRST edge — that is
 * the real response time; later edges inside the window are the same movement. */
const unsigned long DEBOUNCE_US = 5000UL;

/* EMG sample rate. 500 Hz is plenty for an envelope signal and leaves the
 * serial link far from saturated at 115200 baud. Set to 0 to disable. */
const unsigned long EMG_PERIOD_US = 2000UL;

bool          buttonDown    = false;
unsigned long lastEdgeUs    = 0;
unsigned long nextEmgUs     = 0;

void setup() {
  Serial.begin(BAUD);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  while (!Serial && millis() < 3000) { /* wait for USB CDC boards, briefly */ }
  Serial.println(F("#flappy-hhi input device v1"));
  nextEmgUs = micros();
}

void loop() {
  const unsigned long nowUs = micros();

  /* ---- button ---------------------------------------------------------- */
  const bool pressed = (digitalRead(BUTTON_PIN) == LOW);   /* pull-up: LOW = pressed */
  if (pressed != buttonDown && (nowUs - lastEdgeUs) >= DEBOUNCE_US) {
    buttonDown = pressed;
    lastEdgeUs = nowUs;
    Serial.println(buttonDown ? F("B1") : F("B0"));
  }

  /* ---- EMG ------------------------------------------------------------- */
  if (EMG_PERIOD_US > 0 && (long)(nowUs - nextEmgUs) >= 0) {
    nextEmgUs += EMG_PERIOD_US;
    /* If we have fallen behind (a long print, a USB stall), resync rather than
     * spending the next second catching up with a burst of stale samples. */
    if ((long)(nowUs - nextEmgUs) > (long)(10UL * EMG_PERIOD_US)) nextEmgUs = nowUs + EMG_PERIOD_US;

    Serial.print(F("E "));
    Serial.println(analogRead(EMG_PIN));
  }
}
