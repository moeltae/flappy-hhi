import type { AppConfig, InputDeviceId } from '../app/Config.ts';
import { DELAY_PRESETS, getMode, MODES, type ModeId } from '../app/Modes.ts';
import { button, checkbox, el, numberField, panel, select, slider } from './dom.ts';

export interface ControlPanelCallbacks {
  onModeChange: (mode: ModeId) => void;
  onRestart: () => void;
  onTogglePause: () => void;
  /** A parameter changed; re-apply live config to the running objects. */
  onConfigChanged: () => void;
  onConnectDevice: () => void;
  onConnectStimulator: () => void;
  onExportJSON: () => void;
  onExportCSV: () => void;
  onResetConfig: () => void;
}

/**
 * Mode selection and every live-editable parameter.
 *
 * Grouped to match the mental model rather than the class structure: what is
 * driving the bird, how hard the game is, how the bot thinks, what kind of
 * participant is being simulated, and what the safety layer will allow.
 *
 * Parameters mutate the shared `AppConfig` in place and then call
 * `onConfigChanged`, which is where they are pushed into the live objects.
 * Nothing here reaches into a controller or a stimulator directly.
 */
export class ControlPanel {
  readonly root: HTMLElement;

  private modeDescription: HTMLElement;
  private pauseBtn: HTMLButtonElement;
  private deviceRow: HTMLElement;
  private humanSection: HTMLElement;
  private botSection: HTMLElement;
  private hhiSection: HTMLElement;
  private connectDeviceBtn: HTMLButtonElement;
  private connectStimBtn: HTMLButtonElement;
  private latencySlider: { row: HTMLElement; set: (v: number) => void };
  private jitterSlider: { row: HTMLElement; set: (v: number) => void };
  private botLatencySlider: { row: HTMLElement; set: (v: number) => void };

  constructor(
    private readonly config: AppConfig,
    private readonly cb: ControlPanelCallbacks,
  ) {
    this.root = el('div', 'controls');

    // ---------------------------------------------------------------- mode --
    const modePanel = panel('Mode');
    const modeSelect = select(
      MODES.map((m) => ({ value: m.id, label: m.label })),
      config.mode,
      (v) => cb.onModeChange(v),
    );
    modePanel.body.appendChild(modeSelect);
    this.modeDescription = el('p', 'hint', getMode(config.mode).description);
    modePanel.body.appendChild(this.modeDescription);

    this.deviceRow = el('div', 'device-row');
    modePanel.body.appendChild(this.deviceRow);
    this.connectDeviceBtn = button('Connect input device', cb.onConnectDevice, 'btn-secondary');
    this.connectStimBtn = button('Connect stimulator', cb.onConnectStimulator, 'btn-secondary');
    modePanel.body.append(this.connectDeviceBtn, this.connectStimBtn);

    const actions = el('div', 'button-row');
    this.pauseBtn = button('Pause', cb.onTogglePause);
    actions.append(button('Restart (R)', cb.onRestart), this.pauseBtn);
    modePanel.body.appendChild(actions);

    // ---------------------------------------------------------------- game --
    const gamePanel = panel('Game');
    gamePanel.body.append(
      numberField('Seed', config.game.seed, (v) => {
        config.game.seed = Math.floor(v);
        cb.onConfigChanged();
        cb.onRestart();
      }, { min: 0, step: 1, hint: 'Same seed = same pipe course. Restart to apply.' }).row,
      slider('Pipe gap', config.game.pipeGap, 90, 280, 5, (v) => {
        config.game.pipeGap = v;
        cb.onConfigChanged();
      }, (v) => `${v} px`).row,
      slider('Pipe speed', config.game.pipeSpeed, 60, 260, 5, (v) => {
        config.game.pipeSpeed = v;
        cb.onConfigChanged();
      }, (v) => `${v} px/s`).row,
      slider('Gravity', config.game.gravity, 500, 2200, 25, (v) => {
        config.game.gravity = v;
        cb.onConfigChanged();
      }, (v) => `${v} px/s²`).row,
      slider('Flap impulse', -config.game.flapImpulse, 200, 700, 10, (v) => {
        config.game.flapImpulse = -v;
        cb.onConfigChanged();
      }, (v) => `${v} px/s`).row,
      checkbox('Show what the bot sees', config.showBotVision, (v) => {
        config.showBotVision = v;
        cb.onConfigChanged();
      }),
    );

    // ----------------------------------------------------------------- bot --
    const botPanel = panel('Bot');
    this.botSection = botPanel.body;
    this.botLatencySlider = slider(
      'Assumed actuator latency', config.bot.latencyMs, 0, 400, 5,
      (v) => { config.bot.latencyMs = v; cb.onConfigChanged(); },
      (v) => `${v} ms`,
    );
    botPanel.body.append(
      checkbox('Latency compensation', config.bot.latencyCompensation, (v) => {
        config.bot.latencyCompensation = v;
        cb.onConfigChanged();
      }),
      this.botLatencySlider.row,
      slider('In-flight grace', config.bot.inFlightGraceMs, 0, 200, 5, (v) => {
        config.bot.inFlightGraceMs = v;
        cb.onConfigChanged();
      }, (v) => `${v} ms`).row,
      slider('Min interval between intents', config.bot.minIntentIntervalMs, 20, 500, 10, (v) => {
        config.bot.minIntentIntervalMs = v;
        cb.onConfigChanged();
      }, (v) => `${v} ms`).row,
      slider('Aim offset below gap centre', config.bot.aimOffset, -40, 80, 1, (v) => {
        config.bot.aimOffset = v;
        cb.onConfigChanged();
      }, (v) => `${v} px`).row,
      slider('Dead band', config.bot.deadband, 0, 40, 1, (v) => {
        config.bot.deadband = v;
        cb.onConfigChanged();
      }, (v) => `${v} px`).row,
      el(
        'p',
        'hint',
        'The assumed latency is what the bot plans against — it is a belief, not ground ' +
          'truth. Set it correctly and 150 ms of delay is survivable; turn compensation ' +
          'off and the same bird dies in seconds.',
      ),
    );

    // ------------------------------------------------------- simulated human --
    const humanPanel = panel('Simulated participant');
    this.humanSection = humanPanel.body;

    const presets = el('div', 'button-row wrap');
    for (const p of DELAY_PRESETS) {
      presets.appendChild(
        button(p.label, () => {
          config.human.meanLatencyMs = p.meanLatencyMs;
          config.human.latencyStdDevMs = p.latencyStdDevMs;
          // A preset describes an actuator the bot is calibrated for, so it
          // moves the bot's estimate with it. Un-calibrate deliberately with
          // the latency slider or the compensation switch, not by accident.
          config.bot.latencyMs = p.meanLatencyMs;
          this.latencySlider.set(p.meanLatencyMs);
          this.jitterSlider.set(p.latencyStdDevMs);
          this.botLatencySlider.set(p.meanLatencyMs);
          cb.onConfigChanged();
        }, 'btn-chip'),
      );
    }
    this.latencySlider = slider(
      'Mean response latency', config.human.meanLatencyMs, 0, 400, 5,
      (v) => { config.human.meanLatencyMs = v; cb.onConfigChanged(); },
      (v) => `${v} ms`,
    );
    this.jitterSlider = slider(
      'Latency jitter (σ)', config.human.latencyStdDevMs, 0, 100, 1,
      (v) => { config.human.latencyStdDevMs = v; cb.onConfigChanged(); },
      (v) => `${v} ms`,
    );
    humanPanel.body.append(
      presets,
      this.latencySlider.row,
      this.jitterSlider.row,
      slider('Success probability', config.human.successProbability, 0, 1, 0.01, (v) => {
        config.human.successProbability = v;
        cb.onConfigChanged();
      }, (v) => `${(v * 100).toFixed(0)}%`).row,
      slider('False positives', config.human.falsePositiveProbability, 0, 3, 0.05, (v) => {
        config.human.falsePositiveProbability = v;
        cb.onConfigChanged();
      }, (v) => `${v.toFixed(2)}/s`).row,
      slider('Participant refractory', config.human.refractoryPeriodMs, 0, 500, 10, (v) => {
        config.human.refractoryPeriodMs = v;
        cb.onConfigChanged();
      }, (v) => `${v} ms`).row,
      slider('Contact hold time', config.human.buttonHoldMs, 10, 200, 5, (v) => {
        config.human.buttonHoldMs = v;
        cb.onConfigChanged();
      }, (v) => `${v} ms`).row,
    );

    // -------------------------------------------------------------- safety --
    const safetyPanel = panel('Safety limits', 'panel-safety');
    safetyPanel.body.append(
      el(
        'p',
        'hint',
        'The software layer refuses any request that breaks these. They are a backstop ' +
          'against a controller bug, not a substitute for the hardware’s own limits.',
      ),
      numberField('Minimum interval between stimuli', config.safety.minIntervalMs, (v) => {
        config.safety.minIntervalMs = v;
        cb.onConfigChanged();
      }, { min: 0, step: 10, unit: 'ms' }).row,
      numberField('Max stimuli per second', config.safety.maxPerSecond, (v) => {
        config.safety.maxPerSecond = v;
        cb.onConfigChanged();
      }, { min: 1, step: 1 }).row,
      numberField('Max stimuli per minute', config.safety.maxPerMinute, (v) => {
        config.safety.maxPerMinute = v;
        cb.onConfigChanged();
      }, { min: 1, step: 10 }).row,
      numberField('Max pulse duration', config.safety.maxDurationMs, (v) => {
        config.safety.maxDurationMs = v;
        cb.onConfigChanged();
      }, { min: 1, step: 10, unit: 'ms' }).row,
      numberField('Max stimuli per session', config.safety.maxSessionStimuli, (v) => {
        config.safety.maxSessionStimuli = v;
        cb.onConfigChanged();
      }, { min: 1, step: 50 }).row,
      numberField('Requested pulse duration', config.stimController.stimulusDurationMs, (v) => {
        config.stimController.stimulusDurationMs = v;
        cb.onConfigChanged();
      }, { min: 1, step: 5, unit: 'ms' }).row,
      checkbox(
        'Apply these limits in simulation too',
        config.enforceSafetyLimitsInSimulation,
        (v) => {
          config.enforceSafetyLimitsInSimulation = v;
          cb.onConfigChanged();
        },
      ),
      el(
        'p',
        'hint',
        'Off by default: with a simulated participant these limits throttle a synthetic ' +
          'actuator and hide the response model being measured. Turn them on to see what ' +
          'the rate limiter will cost a real participant. Real hardware always gets them.',
      ),
    );

    // ----------------------------------------------------------------- HHI --
    const hhiPanel = panel('Backyard Brains HHI', 'panel-danger');
    this.hhiSection = hhiPanel.root;
    hhiPanel.body.append(
      el(
        'p',
        'hint',
        'This adapter is UNVERIFIED. Complete docs/HARDWARE.md before connecting it to ' +
          'anything attached to a person. Stimulation intensity is set on the hardware by ' +
          'hand; this software only controls timing.',
      ),
      checkbox(
        'Operator has completed the hardware checklist',
        config.hhi.operatorAcknowledgedUnverified,
        (v) => {
          config.hhi.operatorAcknowledgedUnverified = v;
          cb.onConfigChanged();
        },
      ),
      labelledText('Intensity note (recorded in the log)', config.hhi.operatorIntensityNote, (v) => {
        config.hhi.operatorIntensityNote = v;
        cb.onConfigChanged();
      }),
    );

    // -------------------------------------------------------------- session --
    const sessionPanel = panel('Session');
    sessionPanel.body.append(
      checkbox('Log full game state on every event', config.logGameState, (v) => {
        config.logGameState = v;
        cb.onConfigChanged();
      }),
      (() => {
        const row = el('div', 'button-row');
        row.append(
          button('Export JSON', cb.onExportJSON),
          button('Export CSV', cb.onExportCSV),
          button('Reset settings', cb.onResetConfig, 'btn-secondary'),
        );
        return row;
      })(),
    );

    this.root.append(
      modePanel.root, gamePanel.root, botPanel.root, humanPanel.root,
      safetyPanel.root, hhiPanel.root, sessionPanel.root,
    );

    this.refresh();
  }

  /** Show only the sections that apply to the current mode. */
  refresh(): void {
    const mode = getMode(this.config.mode);
    this.modeDescription.textContent = mode.description;
    this.botSection.parentElement!.hidden = !mode.usesBot;
    this.humanSection.parentElement!.hidden = this.config.mode !== 'simulated-human';
    this.hhiSection.hidden = this.config.mode !== 'hhi-human';
    this.connectDeviceBtn.hidden = !mode.requiresHardware;
    this.connectStimBtn.hidden = !mode.usesStimulation;
    this.botLatencySlider.set(this.config.bot.latencyMs);

    this.deviceRow.replaceChildren();
    if (this.config.mode === 'physical-button' || this.config.mode === 'hhi-human') {
      this.deviceRow.append(
        el('span', 'device-label', 'Input device'),
        select<InputDeviceId>(
          [
            { value: 'keyboard-key', label: `Keyboard "${this.config.keyboardButtonKey}" (dev stand-in)` },
            { value: 'serial', label: 'Serial (WebSerial)' },
            { value: 'websocket', label: `WebSocket (${this.config.websocketUrl})` },
          ],
          this.config.buttonDevice === 'simulated-emg' ? 'keyboard-key' : this.config.buttonDevice,
          (v) => {
            this.config.buttonDevice = v;
            this.cb.onModeChange(this.config.mode);
          },
        ),
      );
    } else if (this.config.mode === 'emg') {
      this.deviceRow.append(
        el('span', 'device-label', 'EMG source'),
        select<InputDeviceId>(
          [
            { value: 'simulated-emg', label: 'Simulated EMG (press B to contract)' },
            { value: 'serial', label: 'Serial (WebSerial)' },
            { value: 'websocket', label: `WebSocket (${this.config.websocketUrl})` },
          ],
          this.config.emgDevice,
          (v) => {
            this.config.emgDevice = v;
            this.cb.onModeChange(this.config.mode);
          },
        ),
      );
    }
  }

  setPaused(paused: boolean): void {
    this.pauseBtn.textContent = paused ? 'Resume (P)' : 'Pause (P)';
  }
}

function labelledText(
  label: string,
  value: string,
  onChange: (v: string) => void,
): HTMLElement {
  const row = el('label', 'number-field');
  row.append(el('span', 'number-label', label));
  const input = el('input');
  input.type = 'text';
  input.value = value;
  input.addEventListener('change', () => onChange(input.value));
  row.appendChild(input);
  return row;
}
