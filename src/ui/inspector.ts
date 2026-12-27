import type { AppState, CalibrationConfig, SyncRuntime, VisionReading } from '../sync/types';
import { defaultCalibration, normalizeCalibration } from '../sync/state';
import type { CapturedFrame } from './capture';

export interface InspectorCallbacks {
  getCalibration: () => CalibrationConfig;
  setCalibration: (cal: CalibrationConfig) => void;
  getLastFrame: () => CapturedFrame | null;
  getLastReading: () => VisionReading | null;
  getSnapshotData: () => {
    state: AppState;
    runtime: SyncRuntime;
    calibration: CalibrationConfig;
    lastReading: VisionReading | null;
    framePngDataUrl: string | null;
  };
  onReread: () => void;
}

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export class VisionInspector {
  private cb: InspectorCallbacks;
  private canvas: HTMLCanvasElement | null;
  private meta: HTMLElement | null;

  constructor(cb: InspectorCallbacks) {
    this.cb = cb;
    this.canvas = el<HTMLCanvasElement>('inspectorCanvas');
    this.meta = el<HTMLElement>('inspectorMeta');
    this.bindControls();
    this.syncControls();
  }

  private bindControls(): void {
    const enabled = el<HTMLInputElement>('calEnabled');
    const x = el<HTMLInputElement>('calX');
    const y = el<HTMLInputElement>('calY');
    const w = el<HTMLInputElement>('calW');
    const h = el<HTMLInputElement>('calH');
    const dy = el<HTMLInputElement>('calDy');
    const scale = el<HTMLInputElement>('calScale');
    const resetBtn = el<HTMLButtonElement>('calReset');
    const rereadBtn = el<HTMLButtonElement>('calReread');
    const snapBtn = el<HTMLButtonElement>('saveSnapshot');

    const updateFromInputs = () => {
      const next = normalizeCalibration({
        enabled: enabled ? enabled.checked : false,
        crop: {
          x: x ? parseFloat(x.value) : 0,
          y: y ? parseFloat(y.value) : 0,
          w: w ? parseFloat(w.value) : 1,
          h: h ? parseFloat(h.value) : 1,
        },
        handBandDy: dy ? parseFloat(dy.value) : 0,
        scaleAdj: scale ? parseFloat(scale.value) : 1,
      });
      this.cb.setCalibration(next);
      this.syncControls();
      this.render();
    };

    [enabled, x, y, w, h, dy, scale].forEach((input) => {
      if (input) input.addEventListener('input', updateFromInputs);
    });

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        this.cb.setCalibration(defaultCalibration());
        this.syncControls();
        this.render();
      });
    }

    if (rereadBtn) {
      rereadBtn.addEventListener('click', () => {
        this.cb.onReread();
      });
    }

    if (snapBtn) {
      snapBtn.addEventListener('click', () => {
        this.downloadSnapshot();
      });
    }
  }

  public syncControls(): void {
    const cal = normalizeCalibration(this.cb.getCalibration());
    const crop = cal.crop || { x: 0, y: 0, w: 1, h: 1 };
    const setVal = (id: string, val: string) => {
      const input = el<HTMLInputElement>(id);
      if (input) input.value = val;
    };
    const setText = (id: string, text: string) => {
      const span = el<HTMLElement>(id);
      if (span) span.textContent = text;
    };
    const enabled = el<HTMLInputElement>('calEnabled');
    if (enabled) enabled.checked = Boolean(cal.enabled);
    setVal('calX', String(crop.x));
    setVal('calY', String(crop.y));
    setVal('calW', String(crop.w));
    setVal('calH', String(crop.h));
    setVal('calDy', String(cal.handBandDy ?? 0));
    setVal('calScale', String(cal.scaleAdj ?? 1));

    setText('calXVal', Math.round(crop.x * 1000) / 10 + '%');
    setText('calYVal', Math.round(crop.y * 1000) / 10 + '%');
    setText('calWVal', Math.round(crop.w * 1000) / 10 + '%');
    setText('calHVal', Math.round(crop.h * 1000) / 10 + '%');
    setText('calDyVal', ((cal.handBandDy ?? 0) * 100).toFixed(1) + '%');
    setText('calScaleVal', (cal.scaleAdj ?? 1).toFixed(2) + '×');
  }

  public render(): void {
    const canvas = this.canvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const frame = this.cb.getLastFrame();
    const reading = this.cb.getLastReading();
    const cal = normalizeCalibration(this.cb.getCalibration());

    if (!frame) {
      ctx.fillStyle = '#0e0b09';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#b3a594';
      ctx.font = '16px "Segoe UI", system-ui, sans-serif';
      ctx.fillText('No captured frame yet. Watch your screen or paste a screenshot (Ctrl+V).', 20, 40);
      return;
    }

    canvas.width = frame.width;
    canvas.height = frame.height;
    const imgData = new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height);
    ctx.putImageData(imgData, 0, 0);

    // Draw calibration viewport crop overlay if enabled
    const ox = cal.enabled && cal.crop ? Math.round(cal.crop.x * frame.width) : 0;
    const oy = cal.enabled && cal.crop ? Math.round(cal.crop.y * frame.height) : 0;
    if (cal.enabled && cal.crop) {
      const cw = Math.round(cal.crop.w * frame.width);
      const ch = Math.round(cal.crop.h * frame.height);
      ctx.save();
      ctx.strokeStyle = '#e0b95c';
      ctx.lineWidth = Math.max(2, Math.round(frame.height / 360));
      ctx.setLineDash([10, 6]);
      ctx.strokeRect(ox, oy, cw, ch);
      ctx.restore();
    }

    const dbg = reading?.debug;
    const fontPx = Math.max(12, Math.round(frame.height / 64));
    ctx.font = `600 ${fontPx}px "Segoe UI", system-ui, sans-serif`;

    const drawTag = (x: number, y: number, text: string, bg: string, fg = '#fff') => {
      const pad = 4;
      const w = ctx.measureText(text).width + pad * 2;
      const h = fontPx + pad * 1.4;
      const ty = Math.max(h, y);
      ctx.fillStyle = bg;
      ctx.fillRect(x, ty - h, w, h);
      ctx.fillStyle = fg;
      ctx.fillText(text, x + pad, ty - pad);
    };

    if (dbg) {
      // Note: VisionDebugOverlay coordinates are already shifted back into input image space by SGV.read()
      // Hand band
      if (dbg.handBand) {
        ctx.save();
        ctx.strokeStyle = 'rgba(72, 209, 204, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.strokeRect(
          dbg.handBand.x,
          dbg.handBand.y,
          dbg.handBand.w,
          dbg.handBand.h
        );
        ctx.restore();
      }

      // Detected cards
      dbg.cards.forEach((c) => {
        const bx = c.box.x;
        const by = c.box.y;
        ctx.save();
        ctx.strokeStyle = c.up ? '#58a6ff' : c.sure ? '#4ade80' : '#f59e0b';
        ctx.lineWidth = c.up ? 4 : 2.5;
        ctx.strokeRect(bx, by, c.box.w, c.box.h);
        ctx.restore();
        const conf = Math.round(c.score * 100);
        const insStr = c.ins ? ` [${c.ins}]` : '';
        const upStr = c.up ? ' ▲' : '';
        drawTag(
          bx,
          by - 2,
          `#${c.visualIndex + 1} ${c.label} ${conf}%${insStr}${upStr}`,
          c.up ? '#1f4f8a' : c.sure ? '#165b33' : '#8a4c0f'
        );
      });

      // HUD counter ROIs
      dbg.hudRois.forEach((h) => {
        const bx = h.box.x;
        const by = h.box.y;
        ctx.save();
        ctx.strokeStyle = '#c084fc';
        ctx.lineWidth = 2;
        ctx.strokeRect(bx, by, h.box.w, h.box.h);
        ctx.restore();
        drawTag(bx, by - 2, `${h.key}: ${h.value ?? '—'} (${h.raw || ''})`, '#4c1d95');
      });

      // Shop slots
      dbg.shopSlots.forEach((s) => {
        const bx = s.box.x;
        const by = s.box.y;
        ctx.save();
        ctx.strokeStyle = s.key ? '#e0b95c' : '#ef4444';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(bx, by, s.box.w, s.box.h);
        ctx.restore();
        drawTag(
          bx,
          by - 2,
          `Slot ${s.index + 1}: ${s.key || '?'} (${s.price != null ? '$' + s.price : '?'})`,
          s.key ? '#714d0e' : '#7f1d1d'
        );
      });

      // Sidebar Informants
      dbg.sidebarSlots.forEach((s) => {
        const bx = s.box.x;
        const by = s.box.y;
        ctx.save();
        ctx.strokeStyle = '#f472b6';
        ctx.lineWidth = 2;
        ctx.strokeRect(bx, by, s.box.w, s.box.h);
        ctx.restore();
        drawTag(
          bx,
          by - 2,
          `Inf #${s.index + 1}: ${s.name || s.key || '?'}${s.emo ? ' [' + s.emo + ']' : ''}`,
          '#831843'
        );
      });
    }

    if (this.meta) {
      const parts: string[] = [`Frame: ${frame.width}×${frame.height}`];
      if (reading) {
        parts.push(`Scene: ${reading.kind || 'none'}`);
        if (dbg) {
          parts.push(`Time: ${dbg.timingMs.toFixed(1)} ms`);
          parts.push(`Cards: ${dbg.cards.length}`);
          parts.push(`HUD ROIs: ${dbg.hudRois.length}`);
          if (dbg.shopSlots.length) parts.push(`Shop slots: ${dbg.shopSlots.length}`);
          if (dbg.sidebarSlots.length) parts.push(`Sidebar: ${dbg.sidebarSlots.length}`);
        }
        if (reading.err) parts.push(`ERROR: ${reading.err}`);
      }
      this.meta.textContent = parts.join(' · ');
    }
  }

  public downloadSnapshot(): void {
    const payload = this.cb.getSnapshotData();
    const bundle = {
      exportedAt: new Date().toISOString(),
      version: '2.0.0',
      state: payload.state,
      runtime: payload.runtime,
      calibration: payload.calibration,
      lastReading: payload.lastReading,
      framePngDataUrl: payload.framePngDataUrl,
    };
    const text = JSON.stringify(bundle, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `scarlet-gambit-snapshot-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
