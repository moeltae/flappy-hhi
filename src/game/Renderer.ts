import type { BotDecision } from '../controllers/BotController.ts';
import type { GameConfig, GameState } from './GameState.ts';

export interface RenderOverlay {
  /** The bot's latest decision, if a bot is in the loop. */
  decision?: BotDecision | null;
  /** Stimulation requests issued and not yet answered. */
  openRequests?: number;
  /** Banner text, e.g. "PAUSED" or "GAME OVER". */
  banner?: string | null;
  subBanner?: string | null;
  /** Frames per second, drawn in the corner. */
  fps?: number;
  /** Dim everything and label it, used by replay. */
  replayLabel?: string | null;
  showBotVision: boolean;
}

const COLORS = {
  sky: '#10141c',
  skyBand: '#161c27',
  ground: '#1d2430',
  pipe: '#3ba55d',
  pipeEdge: '#2d8049',
  bird: '#f5c542',
  birdDead: '#8a7431',
  text: '#e6e9ef',
  dim: '#7d879c',
  target: '#4aa3ff',
  gapCenter: '#2f6fae',
  predicted: '#ff6b9d',
  path: 'rgba(255,107,157,0.55)',
  flash: 'rgba(245,197,66,0.85)',
  stim: '#ff9f43',
};

/**
 * Canvas renderer.
 *
 * Plain 2D geometry on purpose. The brief asked for reproducibility over
 * polish, and there is a second reason: the interesting thing on this canvas is
 * not the bird, it is the bot's aim point, its latency-compensated prediction,
 * and the flap requests currently in flight through a person's arm. Sprites
 * would just be in the way of that.
 *
 * The renderer is a pure function of (state, overlay). It holds no game state,
 * mutates nothing, and can be pointed at a replay's reconstructed state exactly
 * as easily as at the live one.
 */
export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private flashUntil = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly config: GameConfig,
  ) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    this.resize();
  }

  /** Match the backing store to the element size and device pixel ratio. */
  resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * this.dpr));
    const h = Math.max(1, Math.round(rect.height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /** Called when a flap is executed, to draw a brief ring around the bird. */
  noteFlap(nowMs: number): void {
    this.flashUntil = nowMs + 120;
  }

  render(state: GameState, overlay: RenderOverlay, nowMs: number): void {
    const { ctx } = this;
    const { width, height } = this.config;

    // Letterbox the logical play field into the element.
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const scale = Math.min(cw / width, ch / height);
    const offsetX = (cw - width * scale) / 2;
    const offsetY = (ch - height * scale) / 2;

    ctx.save();
    ctx.fillStyle = '#0b0e13';
    ctx.fillRect(0, 0, cw, ch);
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    this.drawBackground();
    this.drawPipes(state);
    if (overlay.showBotVision && overlay.decision) {
      this.drawBotOverlay(state, overlay.decision);
    }
    this.drawBird(state, nowMs);
    this.drawHud(state, overlay);

    ctx.restore();
  }

  // ------------------------------------------------------------------ scene

  private drawBackground(): void {
    const { ctx } = this;
    const { width, height } = this.config;
    ctx.fillStyle = COLORS.sky;
    ctx.fillRect(0, 0, width, height);
    // Faint horizontal bands: motion reference without any art.
    ctx.fillStyle = COLORS.skyBand;
    for (let y = 0; y < height; y += 80) ctx.fillRect(0, y, width, 40);
    ctx.fillStyle = COLORS.ground;
    ctx.fillRect(0, height - 4, width, 4);
  }

  private drawPipes(state: GameState): void {
    const { ctx } = this;
    const { pipeWidth, height } = this.config;
    for (const pipe of state.pipes) {
      ctx.fillStyle = COLORS.pipe;
      ctx.fillRect(pipe.x, 0, pipeWidth, pipe.gapTop);
      ctx.fillRect(pipe.x, pipe.gapBottom, pipeWidth, height - pipe.gapBottom);
      ctx.fillStyle = COLORS.pipeEdge;
      ctx.fillRect(pipe.x, pipe.gapTop - 8, pipeWidth, 8);
      ctx.fillRect(pipe.x, pipe.gapBottom, pipeWidth, 8);
    }
  }

  private drawBird(state: GameState, nowMs: number): void {
    const { ctx } = this;
    const { birdX, birdRadius } = this.config;

    if (nowMs < this.flashUntil) {
      const t = 1 - (this.flashUntil - nowMs) / 120;
      ctx.strokeStyle = COLORS.flash;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(birdX, state.birdY, birdRadius + 4 + t * 14, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = state.alive ? COLORS.bird : COLORS.birdDead;
    ctx.beginPath();
    ctx.arc(birdX, state.birdY, birdRadius, 0, Math.PI * 2);
    ctx.fill();

    // Velocity whisker: instantly readable, and it is the state variable the
    // bot cares about most.
    const vScale = 0.06;
    ctx.strokeStyle = state.alive ? COLORS.bird : COLORS.birdDead;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(birdX, state.birdY);
    ctx.lineTo(birdX, state.birdY + state.birdVelocityY * vScale);
    ctx.stroke();
  }

  // -------------------------------------------------------------- bot vision

  /**
   * Draw what the controller currently sees and why it decided to flap.
   *
   * Five things, in order of importance:
   *   - the aim point (blue solid) -- where the bot is steering
   *   - the gap centre (blue dotted) -- where the aim point is derived from
   *   - the latency-compensated prediction (pink dot) -- where the bot believes
   *     the bird will be when a request issued now finally lands
   *   - the forecast path (pink line) -- the same prediction over the next
   *     second, including impulses already in flight through the actuator
   *   - the error bar between prediction and aim point, which is literally the
   *     quantity the decision rule thresholds
   */
  private drawBotOverlay(state: GameState, d: BotDecision): void {
    const { ctx } = this;
    const { width, birdX } = this.config;

    // Aim point and gap centre.
    ctx.strokeStyle = COLORS.gapCenter;
    ctx.setLineDash([3, 5]);
    ctx.lineWidth = 1;
    line(ctx, 0, d.gapCenterY, width, d.gapCenterY);
    ctx.setLineDash([]);

    ctx.strokeStyle = COLORS.target;
    ctx.lineWidth = 1.5;
    line(ctx, 0, d.targetY, width, d.targetY);

    // Forecast path over the next second.
    if (d.predictedPath.length > 1) {
      ctx.strokeStyle = COLORS.path;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < d.predictedPath.length; i++) {
        const p = d.predictedPath[i];
        const x = birdX + p.t * state.pipeSpeed;
        if (i === 0) ctx.moveTo(x, p.y);
        else ctx.lineTo(x, p.y);
      }
      ctx.stroke();
    }

    // The compensated prediction itself.
    const predX = birdX + (d.horizonMs / 1000) * state.pipeSpeed;
    ctx.fillStyle = COLORS.predicted;
    ctx.beginPath();
    ctx.arc(predX, d.predictedY, 4, 0, Math.PI * 2);
    ctx.fill();

    // Error bar: prediction -> aim point.
    ctx.strokeStyle = COLORS.predicted;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    line(ctx, predX, d.predictedY, predX, d.targetY);
    ctx.setLineDash([]);

    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = COLORS.dim;
    ctx.textAlign = 'left';
    ctx.fillText(`aim ${d.targetY.toFixed(0)}`, 4, d.targetY - 4);
    ctx.fillStyle = COLORS.predicted;
    ctx.fillText(
      `+${d.horizonMs.toFixed(0)}ms → ${d.predictedY.toFixed(0)} (err ${d.errorY >= 0 ? '+' : ''}${d.errorY.toFixed(0)})`,
      predX + 7,
      d.predictedY - 6,
    );
  }

  // -------------------------------------------------------------------- hud

  private drawHud(state: GameState, overlay: RenderOverlay): void {
    const { ctx } = this;
    const { width, height } = this.config;

    ctx.textAlign = 'left';
    ctx.font = 'bold 26px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = COLORS.text;
    ctx.fillText(String(state.score), 12, 34);

    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = COLORS.dim;
    ctx.fillText(`tick ${state.tick}`, 12, 52);
    ctx.fillText(`${(state.simTimeMs / 1000).toFixed(1)}s`, 12, 66);
    if (overlay.fps !== undefined) {
      ctx.textAlign = 'right';
      ctx.fillText(`${overlay.fps.toFixed(0)} fps`, width - 12, 34);
      ctx.textAlign = 'left';
    }

    // In-flight stimulation requests: the visible difference between what the
    // bot wanted and what the bird has actually been given.
    if (overlay.openRequests && overlay.openRequests > 0) {
      ctx.fillStyle = COLORS.stim;
      for (let i = 0; i < Math.min(overlay.openRequests, 8); i++) {
        ctx.fillRect(width - 16 - i * 10, 44, 6, 10);
      }
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'right';
      ctx.fillText('awaiting response', width - 12, 68);
      ctx.textAlign = 'left';
    }

    if (overlay.decision) {
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = overlay.decision.flap ? COLORS.bird : COLORS.dim;
      ctx.fillText(overlay.decision.reason, 12, height - 14);
    }

    if (overlay.replayLabel) {
      ctx.fillStyle = 'rgba(74,163,255,0.9)';
      ctx.font = 'bold 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'right';
      ctx.fillText(overlay.replayLabel, width - 12, height - 14);
      ctx.textAlign = 'left';
    }

    if (overlay.banner) {
      ctx.fillStyle = 'rgba(11,14,19,0.72)';
      ctx.fillRect(0, height / 2 - 56, width, 112);
      ctx.textAlign = 'center';
      ctx.fillStyle = COLORS.text;
      ctx.font = 'bold 26px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(overlay.banner, width / 2, height / 2 - 4);
      if (overlay.subBanner) {
        ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = COLORS.dim;
        ctx.fillText(overlay.subBanner, width / 2, height / 2 + 22);
      }
      ctx.textAlign = 'left';
    }
  }
}

function line(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}
