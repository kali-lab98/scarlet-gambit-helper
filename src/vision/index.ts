/* Reads cards, shop items, Informants sidebar, and HUD counters from game pixels. */
import {
  CX,
  CY,
  DATA,
  DIG_VARIANTS,
  INF_LABELS,
  LEVEL,
  MARK,
  PLAIN,
  type MarkKey,
} from './templates';
import type {
  CalibrationConfig,
  EmotionKey,
  FindShopResult,
  HudNumbers,
  ImageInput,
  InsigniaFit,
  InsigniaKey,
  NameLineResult,
  NameMatch,
  NameTemplate,
  PixelImage,
  RawCard,
  Rect,
  ShopOfferRead,
  SidebarSlot,
  VisionAPI,
  VisionCard,
  VisionDebugCard,
  VisionDebugHudRoi,
  VisionDebugOverlay,
  VisionDebugShopSlot,
  VisionFrame,
  VisionReading,
} from './types';

export * from './types';

interface InternalImg extends PixelImage {
  d: Uint8ClampedArray;
  data: Uint8ClampedArray;
}

interface PieceBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  n: number;
  w: number;
  h: number;
  t?: number;
  H?: number;
  last?: { x0: number; x1: number; y0: number; y1: number };
}

interface GlyphTemplate {
  ar: number;
  g: Float32Array;
}

interface CellSample {
  q: number;
  b: number;
  obs: number;
  wMul: number;
}

const RANK_LABELS: Record<number, string> = {
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
};

const SUIT_LABELS = ['R', 'F', 'S', 'M'] as const;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function normImg(img: ImageInput): InternalImg {
  const buf = 'd' in img && img.d ? img.d : img.data;
  if (!buf) throw new Error('Vision image missing pixel buffer (d/data)');
  return { w: img.w, h: img.h, d: buf, data: buf };
}

function makeImg(w: number, h: number, buf?: Uint8ClampedArray): InternalImg {
  const d = buf ?? new Uint8ClampedArray(w * h * 4);
  return { w, h, d, data: d };
}

function shiftRect(r: Rect, dx: number, dy: number): Rect {
  return { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h };
}

function cardLabel(r: number, s: number): string {
  return `${RANK_LABELS[r] ?? String(r)} ${SUIT_LABELS[s] ?? '?'}`;
}

export function createVision(): VisionAPI {
  // ---------- small image helpers ----------
  function crop(imgIn: ImageInput, x: number, y: number, w: number, h: number): PixelImage {
    const img = normImg(imgIn);
    const rx = Math.round(x);
    const ry = Math.round(y);
    const rw = Math.max(0, Math.round(w));
    const rh = Math.max(0, Math.round(h));
    const o = makeImg(rw, rh);
    for (let r = 0; r < rh; r++) {
      const sy = ry + r;
      if (sy < 0 || sy >= img.h) continue;
      const a = Math.max(0, rx);
      const b = Math.min(img.w, rx + rw);
      if (b <= a) continue;
      o.d.set(
        img.d.subarray((sy * img.w + a) * 4, (sy * img.w + b) * 4),
        (r * rw + a - rx) * 4
      );
    }
    return o;
  }

  // connected pieces of a mask (8-neighbour), with bounding boxes
  function pieces(m: Uint8Array, w: number, h: number, min: number): PieceBox[] {
    const seen = new Uint8Array(w * h);
    const out: PieceBox[] = [];
    const st: number[] = [];
    for (let p = 0; p < w * h; p++) {
      if (!m[p] || seen[p]) continue;
      const b: PieceBox = { x0: w, y0: h, x1: 0, y1: 0, n: 0, w: 0, h: 0 };
      st.push(p);
      seen[p] = 1;
      while (st.length) {
        const q = st.pop()!;
        const x = q % w;
        const y = (q - x) / w;
        b.n++;
        if (x < b.x0) b.x0 = x;
        if (x > b.x1) b.x1 = x;
        if (y < b.y0) b.y0 = y;
        if (y > b.y1) b.y1 = y;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const t = ny * w + nx;
            if (m[t] && !seen[t]) {
              seen[t] = 1;
              st.push(t);
            }
          }
        }
      }
      if (b.n >= min) {
        b.w = b.x1 - b.x0 + 1;
        b.h = b.y1 - b.y0 + 1;
        out.push(b);
      }
    }
    return out;
  }

  // box-average a grey patch (0..1 ink) into a fixed grid
  function grid(
    ink: Float32Array,
    w: number,
    box: { x0: number; y0: number; x1: number; y1: number },
    gw: number,
    gh: number
  ): Float32Array {
    const o = new Float32Array(gw * gh);
    const bw = box.x1 - box.x0 + 1;
    const bh = box.y1 - box.y0 + 1;
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const xa = box.x0 + (gx * bw) / gw;
        const xb = box.x0 + ((gx + 1) * bw) / gw;
        const ya = box.y0 + (gy * bh) / gh;
        const yb = box.y0 + ((gy + 1) * bh) / gh;
        let s = 0;
        let a = 0;
        for (let y = Math.floor(ya); y < yb; y++) {
          const wy = Math.min(y + 1, yb) - Math.max(y, ya);
          if (wy <= 0) continue;
          for (let x = Math.floor(xa); x < xb; x++) {
            const wx = Math.min(x + 1, xb) - Math.max(x, xa);
            if (wx <= 0) continue;
            s += ink[y * w + x] * wx * wy;
            a += wx * wy;
          }
        }
        o[gy * gw + gx] = a ? s / a : 0;
      }
    }
    return o;
  }

  function ncc(a: Float32Array, b: Float32Array): number {
    const n = a.length;
    let ma = 0;
    let mb = 0;
    for (let k = 0; k < n; k++) {
      ma += a[k];
      mb += b[k];
    }
    ma /= n;
    mb /= n;
    let s = 0;
    let sa = 0;
    let sb = 0;
    for (let k = 0; k < n; k++) {
      const p = a[k] - ma;
      const q = b[k] - mb;
      s += p * q;
      sa += p * p;
      sb += q * q;
    }
    return sa && sb ? s / Math.sqrt(sa * sb) : 0;
  }

  // ---------- templates ----------
  const GW = 14;
  const GH = 20;
  const NH = 16;
  const DW = 10;
  const DH = 14;
  const EM = 0.0182; // name letter size as a share of the screen height

  const T: { rank: Record<string, GlyphTemplate[]>; zero?: GlyphTemplate } = { rank: {} };
  const NAMES: Record<string, NameTemplate> = {};
  const DIG: Record<string, GlyphTemplate> = {};

  function un36(g: string): Float32Array {
    const o = new Float32Array(g.length);
    for (let k = 0; k < g.length; k++) o[k] = parseInt(g[k], 36) / 35;
    return o;
  }

  function cols(g: Float32Array, w: number): Float32Array[] {
    const o: Float32Array[] = [];
    for (let x = 0; x < w; x++) {
      const c = new Float32Array(NH);
      for (let y = 0; y < NH; y++) c[y] = g[y * w + x];
      o.push(c);
    }
    return o;
  }

  function decodeBase64(b64: string): Uint8Array {
    if (typeof atob === 'function') {
      const raw = atob(b64);
      const out = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
      return out;
    }
    return Uint8Array.from(Buffer.from(b64, 'base64'));
  }

  Object.keys(DATA.rank).forEach((r) => {
    T.rank[r] = [{ ar: DATA.rank[r][0], g: un36(DATA.rank[r][1]) }];
  });
  T.zero = { ar: DATA.zero[0], g: un36(DATA.zero[1]) };
  Object.keys(DATA.digit).forEach((r) => {
    DIG[r] = { ar: DATA.digit[r][0], g: un36(DATA.digit[r][1]) };
  });
  Object.keys(DIG_VARIANTS).forEach((k) => {
    DIG[k] = { ar: DIG_VARIANTS[k][0], g: un36(DIG_VARIANTS[k][1]) };
  });
  Object.keys(DATA.name).forEach((n) => {
    const q = DATA.name[n];
    const w = q[0];
    const raw = decodeBase64(q[3]);
    const g = new Float32Array(w * NH);
    for (let k = 0; k < g.length; k++) {
      g[k] = ((raw[k >> 2] >> (6 - 2 * (k & 3))) & 3) / 3;
    }
    NAMES[n] = { ar: q[1] / q[2], wd: q[1], cols: cols(g, w) };
  });

  // ---------- playing cards ----------
  function white(d: Uint8ClampedArray, p: number): boolean {
    const r = d[p];
    const g = d[p + 1];
    const b = d[p + 2];
    const lo = Math.min(r, g, b);
    const hi = Math.max(r, g, b);
    return lo > 165 && hi - lo < 34;
  }

  function findStrips(img: InternalImg): Array<{ x0: number; y0: number; x1: number; y1: number }> {
    const f = Math.max(1, Math.round(img.w / 700));
    const w = Math.floor(img.w / f);
    const h = Math.floor(img.h / f);
    const m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (white(img.d, ((y * f + (f >> 1)) * img.w + x * f + (f >> 1)) * 4)) {
          m[y * w + x] = 1;
        }
      }
    }
    return pieces(m, w, h, 40)
      .filter((b) => b.h >= 16 && b.w >= b.h * 0.35 && b.n > b.w * b.h * 0.5)
      .map((b) => ({
        x0: b.x0 * f,
        y0: b.y0 * f,
        x1: (b.x1 + 1) * f,
        y1: (b.y1 + 1) * f,
      }));
  }

  function suitOf(r: number, g: number, b: number): number {
    // 0 Rose, 1 Feather, 2 Snowflake, 3 Moon, judged by hue
    const hi = Math.max(r, g, b);
    const lo = Math.min(r, g, b);
    const d = hi - lo;
    if (hi < 45 || d < hi * 0.11 || d < 13) return -1;
    let h =
      hi === r
        ? (60 * (g - b)) / d
        : hi === g
          ? 120 + (60 * (b - r)) / d
          : 240 + (60 * (r - g)) / d;
    if (h < 0) h += 360;
    return h > 325 || h < 14
      ? 0
      : h > 95 && h < 185
        ? 1
        : h > 190 && h < 262
          ? 2
          : h > 28 && h < 62 && d > hi * 0.26
            ? 3
            : -1;
  }

  function like(g: Float32Array, ar: number, t: GlyphTemplate): number {
    return ncc(g, t.g) - Math.min(0.5, Math.abs(Math.log(ar / t.ar)) * 0.5);
  }

  function rankOf(c: {
    g: Float32Array;
    ar: number;
    g0?: Float32Array;
    ar0?: number;
  }): { r: number; score: number; margin: number } {
    let best = -1;
    let sec = -1;
    let br = 0;
    function put(r: number, v: number): void {
      if (v > best) {
        if (r !== br) sec = best;
        best = v;
        br = r;
      } else if (r !== br && v > sec) {
        sec = v;
      }
    }
    for (const r in T.rank) {
      T.rank[r].forEach((t) => put(+r, like(c.g, c.ar, t)));
    }
    if (T.zero) {
      put(10, like(c.g, c.ar, T.zero));
      if (c.g0 && c.ar0 != null) put(10, like(c.g0, c.ar0, T.zero));
    }
    return { r: br, score: best, margin: best - sec };
  }

  // ---------- upgraded multi-channel + suit-aware insignia recognition ----------
  // Blends channels (0.6*B + 0.25*G + 0.15*R luminance-stabilized blue) with Rose-suit
  // red-bleed damping on face cards so red Rose artwork doesn't bias watermark residuals.
  function cells(img: InternalImg, o: RawCard, next?: RawCard): CellSample[] {
    const H = o.H;
    const wd = 0.656 * H;
    const L = o.box.x + o.box.w / 2 - (o.r === 10 ? 0.133 : 0.115) * H;
    const R = Math.min(
      img.w,
      L + wd,
      next ? next.box.x + next.box.w / 2 - (next.r === 10 ? 0.133 : 0.115) * next.H : 1e9
    );
    const v = new Float32Array(CX * CY);
    const redEx = new Float32Array(CX * CY);
    const n = new Float32Array(CX * CY);
    const all: number[] = [];
    const out: CellSample[] = [];
    const isRoseFace = o.s === 0 && o.r > 10 && o.r < 14;

    const yStart = Math.max(0, Math.round(o.top));
    const yEnd = Math.min(img.h, o.top + H);
    const xStart = Math.max(0, Math.round(L));
    for (let y = yStart; y < yEnd; y++) {
      const gy = Math.floor(((y - o.top) / H) * CY);
      if (gy < 0 || gy >= CY) continue;
      const rowOff = y * img.w;
      for (let x = xStart; x < R; x++) {
        const gx = Math.floor(((x - L) / wd) * CX);
        if (gx < 0 || gx >= CX) continue;
        const p = (rowOff + x) * 4;
        const r = img.d[p];
        const g = img.d[p + 1];
        const bCh = img.d[p + 2];
        const ci = gy * CX + gx;
        n[ci]++;
        v[ci] += 0.6 * bCh + 0.25 * g + 0.15 * r;
        if (isRoseFace) {
          const rx = r - 0.5 * (g + bCh);
          if (rx > 0) redEx[ci] += rx;
        }
      }
    }

    const need = ((wd / CX) * H) / CY * 0.6;
    const base = o.r > 10 && o.r < 14 ? PLAIN.face[o.r] : PLAIN.num[o.s];
    for (let q = 0; q < v.length; q++) {
      if (n[q] > need) {
        v[q] /= n[q];
        if (isRoseFace) redEx[q] /= n[q] * 255;
        all.push(v[q]);
      }
    }
    if (!base || all.length < 150) return [];
    all.sort((a, b) => a - b);
    const W = all[Math.floor(all.length * 0.85)];
    if (!(W > 1)) return [];

    for (let q = 0; q < v.length; q++) {
      const cx = q % CX;
      const cy = (q - cx) / CX;
      const ch = base.charAt(q);
      let b = parseInt(ch, 36) / 60;
      b *= b;
      if (
        n[q] <= need ||
        ch === 'z' ||
        b >= 0.32 ||
        cy < 1 ||
        cy > CY - 2 ||
        cx < 1 ||
        cx > CX - 2 ||
        (cx < 5 && cy < 6) ||
        (cx > (o.r === 10 ? 8 : 9) && cy > 14)
      ) {
        continue;
      }
      let obs = (W - v[q]) / W;
      let wMul = 1;
      if (isRoseFace && b >= 0.05 && redEx[q] > 0.12) {
        const bleed = Math.min(0.08, (redEx[q] - 0.12) * 0.35);
        obs = Math.max(0, obs - bleed);
        wMul = 0.55;
      }
      out.push({ q, b, obs, wMul });
    }
    return out;
  }

  function tones(list: CellSample[][]): ((v: number) => number) | null {
    const K: Array<[number, number]> = [[0, 0]];
    for (let e = 1; e < LEVEL.length - 1; e++) {
      let x = 0;
      const y: number[] = [];
      list.forEach((c) => {
        c.forEach((u) => {
          if (u.b >= LEVEL[e] && u.b < LEVEL[e + 1]) {
            x += u.b;
            y.push(u.obs);
          }
        });
      });
      if (y.length < 12) continue;
      x /= y.length;
      y.sort((a, b) => a - b);
      K.push([
        x,
        Math.max(K[K.length - 1][1], Math.min(y[Math.floor(y.length * 0.45)], x * 1.25 + 0.006)),
      ]);
    }
    if (K.length < 6) return null;
    return (v: number): number => {
      let k = 1;
      for (; k < K.length - 1 && K[k][0] < v; k++);
      const a = K[k - 1];
      const b = K[k];
      return v > b[0] ? (v * b[1]) / b[0] : a[1] + ((b[1] - a[1]) * (v - a[0])) / (b[0] - a[0]);
    };
  }

  function insignia(img: InternalImg, cards: RawCard[]): void {
    const list = cards.map((o, k) => {
      o.ins = null;
      return cells(img, o, cards[k + 1]);
    });
    const f = tones(list);
    const g = f ? f(0.2) / 0.2 : 0;
    if (!f || g < 0.45) return; // washed out: nothing this faint can be seen
    const markKeys = Object.keys(MARK) as MarkKey[];
    cards.forEach((o, k) => {
      const use: Array<[number, number, number]> = [];
      let tot = 0;
      let rr = 0;
      let best: InsigniaFit | null = null;
      list[k].forEach((u) => {
        const b = u.b;
        const w = (b < 0.05 ? 1 : b < 0.12 ? 0.7 : b < 0.22 ? 0.35 : 0.15) * u.wMul;
        const r = (u.obs - f(b)) / g;
        use.push([u.q, w, r]);
        tot += w;
        rr += w * r * r;
      });
      if (tot < 70) return;
      for (const m of markKeys) {
        let rp = 0;
        let pp = 0;
        const mk = MARK[m];
        use.forEach((u) => {
          const p = (mk[0] * Number(mk[1].charAt(u[0]))) / 9;
          rp += u[1] * u[2] * p;
          pp += u[1] * p * p;
        });
        const c = rr && pp ? rp / Math.sqrt(pp * rr) : 0;
        if (!best || c > best.c) best = { k: m, c, a: pp ? rp / pp : 0 };
      }
      o.fit = best;
      o.rough = Math.sqrt(rr / tot);
    });
    const roughs = cards
      .filter((o) => o.fit && o.rough != null)
      .map((o) => o.rough!)
      .sort((a, b) => a - b);
    const usual = roughs[(roughs.length - 1) >> 1] ?? 0;
    cards.forEach((o) => {
      if (!o.fit || o.rough == null) return;
      const face = o.r > 10 && o.r < 14;
      o.ins =
        o.fit.c > 0.65 && o.fit.a > 0.13
          ? o.fit.k
          : (o.fit.c < 0.6 && o.rough < (face ? 0.055 : 0.04)) ||
              (o.fit.a < 0.05 && o.rough < 0.03)
            ? ''
            : o.rough > (face ? 0.075 : 0.06) && o.rough > usual * 3
              ? '?'
              : null;
    });
    const odd = cards.filter((o) => o.ins === '?');
    if (odd.length > 1 && odd.length > cards.length * 0.25) {
      odd.forEach((o) => {
        o.ins = null;
      });
    }
  }

  function readCards(imgIn: ImageInput, soft = false): RawCard[] {
    const img = normImg(imgIn);
    const out: RawCard[] = [];
    findStrips(img).forEach((s) => {
      if (s.x1 - s.x0 < 20 || s.y1 - s.y0 < 40) return;
      const pad = 2;
      const c = normImg(
        crop(img, s.x0 - pad, s.y0 - pad, s.x1 - s.x0 + 2 * pad, s.y1 - s.y0 + 2 * pad)
      );
      const w = c.w;
      const h = c.h;
      const d = c.d;
      const top = new Int32Array(w).fill(-1);
      const bot = new Int32Array(w).fill(-1);
      const ink = new Float32Array(w * h);
      const m = new Uint8Array(w * h);
      const W = new Float32Array(w);
      const wn = new Int32Array(w);

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const p = y * w + x;
          const r = d[p * 4];
          const g = d[p * 4 + 1];
          const b = d[p * 4 + 2];
          const hi = Math.max(r, g, b);
          const lo = Math.min(r, g, b);
          if (lo > 165 && hi - lo < 34 && x > 0 && y > 0 && x < w - 1 && y < h - 1) {
            if (top[x] < 0) top[x] = y;
            bot[x] = y;
          }
          if (top[x] >= 0 && y === bot[x]) {
            W[x] += hi;
            wn[x]++;
          }
        }
      }
      for (let x = 0; x < w; x++) W[x] = wn[x] ? W[x] / wn[x] : 225;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const p = y * w + x;
          const r = d[p * 4];
          const g = d[p * 4 + 1];
          const b = d[p * 4 + 2];
          const hi = Math.max(r, g, b);
          const lo = Math.min(r, g, b);
          ink[p] =
            hi - lo > 45 && hi - lo > hi * 0.3
              ? 0
              : Math.max(0, Math.min(1, (W[x] * 0.955 - hi) / (W[x] * 0.645)));
          if (hi < W[x] * (soft ? 0.76 : 0.645) && hi - lo < 40) m[p] = 1;
        }
      }

      function local(b: PieceBox): { t: number; H: number } | null {
        const t: number[] = [];
        const z: number[] = [];
        for (let q = b.x0; q <= b.x1; q++) {
          if (top[q] >= 0) {
            t.push(top[q]);
            z.push(bot[q] - top[q] + 1);
          }
        }
        t.sort((a, b2) => a - b2);
        z.sort((a, b2) => a - b2);
        return t.length ? { t: t[t.length >> 1], H: z[z.length >> 1] } : null;
      }

      let gl: PieceBox[] = [];
      pieces(m, w, h, 4).forEach((b) => {
        const q = local(b);
        if (!q || q.H < 40) return;
        b.t = q.t;
        b.H = q.H;
        const dy = (b.y0 - b.t) / b.H;
        if (
          dy > 0.015 &&
          dy < 0.13 &&
          b.h > b.H * 0.1 &&
          b.h < b.H * 0.21 &&
          b.w < b.H * 0.21 &&
          b.w > b.H * 0.015
        ) {
          gl.push(b);
        }
      });
      gl.sort((a, b) => a.x0 - b.x0);
      for (let k = 0; k < gl.length - 1; k++) {
        const a = gl[k];
        const q = gl[k + 1];
        const aH = a.H!;
        if (q.x0 - a.x1 < aH * 0.03 && Math.abs(q.y0 - a.y0) < aH * 0.05) {
          const last = { x0: q.x0, x1: q.x1, y0: q.y0, y1: q.y1 };
          a.x1 = Math.max(a.x1, q.x1);
          a.y0 = Math.min(a.y0, q.y0);
          a.y1 = Math.max(a.y1, q.y1);
          a.w = a.x1 - a.x0 + 1;
          a.h = a.y1 - a.y0 + 1;
          a.last = last;
          a.H = q.H;
          a.t = q.t;
          gl.splice(k + 1, 1);
          k--;
        }
      }
      gl = gl.filter((b) => b.w > b.H! * 0.03);
      gl.forEach((b, k) => {
        const H = b.H!;
        const nx = k + 1 < gl.length ? gl[k + 1].x0 - H * 0.03 : w;
        const pipCore = [0, 0, 0, 0];
        const pip = [0, 0, 0, 0];
        const midCore = [0, 0, 0, 0];
        const mid = [0, 0, 0, 0];
        function count(
          to: number[],
          xa: number,
          xb: number,
          ya: number,
          yb: number,
          sat: number,
          dark: number,
          coreTo?: number[]
        ): void {
          for (let y = Math.max(0, Math.round(ya)); y < Math.min(h, yb); y++) {
            for (let x = Math.max(0, Math.round(xa)); x < Math.min(w, xb); x++) {
              const p = (y * w + x) * 4;
              const q = suitOf(d[p], d[p + 1], d[p + 2]);
              const hi = Math.max(d[p], d[p + 1], d[p + 2]);
              const lo = Math.min(d[p], d[p + 1], d[p + 2]);
              if (q >= 0 && hi - lo > hi * sat && hi < W[x] * dark) {
                to[q]++;
                // Deep suit ink absorbs at least one channel (lo < 0.62*W), even on gold Moon;
                // pastel insignia overlays (e.g. Sacrifice red streaks) stay bright across all channels.
                if (coreTo && lo < W[x] * 0.62) coreTo[q]++;
              }
            }
          }
        }
        count(pip, b.x0 - H * 0.02, Math.min(nx, b.x0 + H * 0.16), b.y1 + H * 0.01, b.y0 + H * 0.31, 0.11, 0.9, pipCore);
        count(mid, b.x0, Math.min(nx, b.x0 + H * 0.55), b.y0 + H * 0.31, b.y0 + H * 0.68, 0.11, 1, midCore);
        function best(a: number[]): { s: number; n: number; c: number } {
          const t = a[0] + a[1] + a[2] + a[3];
          const q = a.indexOf(Math.max(...a));
          return { s: q, n: t, c: t ? a[q] / t : 0 };
        }
        const PC = best(pipCore);
        const P = PC.n >= H * H * 0.0006 ? PC : best(pip);
        const MC = best(midCore);
        const M = MC.n >= H * H * 0.003 ? MC : best(mid);
        if (M.n < H * H * 0.003 && P.n < H * H * 0.0003) return;
        const usePip = PC.n >= H * H * 0.0006 && PC.c > 0.8;
        const su = usePip ? PC : M.n >= H * H * 0.003 ? M : P;
        const o: RawCard = {
          box: { x: s.x0 - pad + b.x0, y: s.y0 - pad + b.y0, w: b.w, h: b.h },
          top: s.y0 - pad + b.t!,
          H,
          ar: b.w / b.h,
          g: grid(ink, w, b, GW, GH),
          s: su.s,
          sc: su.c,
          r: 0,
          score: 0,
          margin: 0,
          ins: null,
          visualIndex: 0,
        };
        if (b.last) {
          o.ar0 = (b.last.x1 - b.last.x0 + 1) / (b.last.y1 - b.last.y0 + 1);
          o.g0 = grid(ink, w, b.last, GW, GH);
        }
        const z = rankOf(o);
        o.r = z.r;
        o.score = z.score;
        o.margin = z.margin;
        out.push(o);
      });
    });
    out.sort((a, b) => a.box.x - b.box.x);
    out.forEach((c, idx) => {
      c.visualIndex = idx;
    });
    insignia(img, out);
    return out;
  }

  // ---------- text ----------
  function pct(a: Float32Array, q: number): number {
    const s = Float32Array.from(a).sort();
    return s[Math.min(s.length - 1, Math.floor(q * s.length))];
  }

  function enlarge(imgIn: ImageInput, f: number): InternalImg {
    const img = normImg(imgIn);
    if (f <= 1 || img.w < 1 || img.h < 1) return img;
    const w = Math.round(img.w * f);
    const h = Math.round(img.h * f);
    const o = makeImg(w, h);
    for (let y = 0; y < h; y++) {
      const sy = Math.max(0, Math.min(img.h - 1.001, (y + 0.5) / f - 0.5));
      const y0 = Math.floor(sy);
      const fy = sy - y0;
      for (let x = 0; x < w; x++) {
        const sx = Math.max(0, Math.min(img.w - 1.001, (x + 0.5) / f - 0.5));
        const x0 = Math.floor(sx);
        const fx = sx - x0;
        const p = (y0 * img.w + x0) * 4;
        const r = p + (img.h > 1 ? img.w * 4 : 0);
        const x1Off = x0 + 1 < img.w ? 4 : 0;
        for (let c = 0; c < 3; c++) {
          o.d[(y * w + x) * 4 + c] =
            (img.d[p + c] * (1 - fx) + img.d[p + x1Off + c] * fx) * (1 - fy) +
            (img.d[r + c] * (1 - fx) + img.d[r + x1Off + c] * fx) * fy;
        }
        o.d[(y * w + x) * 4 + 3] = 255;
      }
    }
    return o;
  }

  function inkOf(img: InternalImg, max: boolean, mid: boolean): Float32Array | null {
    const n = img.w * img.h;
    if (!n) return null;
    const L = new Float32Array(n);
    const d = img.d;
    for (let p = 0; p < n; p++) {
      L[p] = max
        ? Math.max(d[p * 4], d[p * 4 + 1], d[p * 4 + 2])
        : Math.min(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]);
    }
    const bg = pct(L, 0.5);
    const dark = bg > 140;
    const Q = mid
      ? L.subarray(Math.round(img.h * 0.24) * img.w, Math.round(img.h * 0.76) * img.w)
      : L;
    if (!Q.length) return null;
    const pk = pct(Q, dark ? 0.01 : 0.99);
    const sp = Math.abs(pk - bg);
    if (sp < 28 || (pk > bg) === dark) return null;
    const ink = new Float32Array(n);
    for (let p = 0; p < n; p++) {
      ink[p] = Math.max(0, Math.min(1, ((dark ? bg - L[p] : L[p] - bg) / sp) * 1.08 - 0.08));
    }
    return ink;
  }

  function digits(
    imgIn: ImageInput,
    max = false,
    minH = 6,
    cut = 0,
    word = 0
  ): string[] {
    const img = normImg(imgIn);
    const ink = inkOf(img, max, true);
    if (!ink) return [];
    const m = new Uint8Array(ink.length);
    const out: string[] = [];
    let x1 = -1e9;
    let ph = 0;
    let was = false;
    let slim1 = false;
    let xm = 0;
    const thresh = cut || 0.45;
    for (let p = 0; p < m.length; p++) if (ink[p] > thresh) m[p] = 1;
    const all = pieces(m, img.w, img.h, 3);
    const low = all.filter((b) => b.h < minH);

    function faint(xa: number, xb: number, b: PieceBox): boolean {
      for (let x = Math.max(1, Math.round(xa)); x < xb - 1; x++) {
        let n = 0;
        for (let y = b.y0; y <= b.y1; y++) if (ink![y * img.w + x] > 0.2) n++;
        if (n > b.h * 0.72) return true;
      }
      return false;
    }

    all
      .filter((b) => b.x0 > 0 && b.x1 < img.w - 1 && b.y0 > 0 && b.y1 < img.h - 1 && b.h >= minH)
      .sort((a, b) => a.x0 - b.x0)
      .forEach((b) => {
        const g = grid(ink, img.w, b, DW, DH);
        let best = -1;
        let ch = '_';
        for (const k in DIG) {
          const v = like(g, b.w / b.h, DIG[k]);
          if (v > best) {
            best = v;
            ch = k.charAt(0);
          }
        }
        if (best < 0.52) ch = '_';
        const letter =
          ch === '1' &&
          low.some(
            (q) =>
              q.h > b.h * 0.35 &&
              q.x0 < b.x0 &&
              q.x1 > b.x0 - b.h * 0.15 &&
              q.y1 > b.y0 + b.h * 0.65
          );
        if (letter) ch = '_';
        const thin = b.w < b.h * 0.55;
        const isNum = !letter && (/\d/.test(ch) || (ch === '_' && thin));
        const isSpace =
          isNum && was && (thin || slim1)
            ? (b.x0 + b.x1) / 2 - xm > (word || 1.1) * Math.max(b.h, ph)
            : b.x0 - x1 > 0.3 * Math.max(b.h, ph);
        if (isSpace || !out.length) out.push('');
        if (out[out.length - 1] === '' && ch !== '(' && ch !== '_' && faint(b.x0 - b.h * 0.36, b.x0 - 1, b)) {
          out[out.length - 1] = '_';
        }
        out[out.length - 1] += ch;
        x1 = Math.max(x1, b.x1);
        ph = b.h;
        xm = (b.x0 + b.x1) / 2;
        was = isNum;
        slim1 = thin;
      });
    return out;
  }

  function nameLine(imgIn: ImageInput, gap: number): NameLineResult | null {
    const img = normImg(imgIn);
    const n = img.w * img.h;
    if (!n) return null;
    const d = img.d;
    const L = new Float32Array(n);
    for (let p = 0; p < n; p++) L[p] = Math.max(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]);
    const bg = pct(L, 0.5);
    const pk = pct(L, 0.995);
    if (pk - bg < 45) return null;
    const ink = new Float32Array(n);
    const m = new Uint8Array(n);
    for (let p = 0; p < n; p++) {
      ink[p] = Math.max(0, Math.min(1, (L[p] - bg - 8) / (pk - bg - 8)));
      if (ink[p] > 0.42) m[p] = 1;
    }
    const ps = pieces(m, img.w, img.h, 2)
      .filter((b) => b.h < img.h * 0.98 && b.w < img.w * 0.8)
      .sort((a, b) => a.x0 - b.x0);
    const big = ps.filter((b) => b.h > img.h * 0.2)[0];
    if (!big) return null;
    const o = { x0: big.x0, x1: big.x1, y0: 1e9, y1: 0 };
    let count = 0;
    for (let k = 0; k < ps.length; k++) {
      const b = ps[k];
      if (b.x1 < big.x0) continue;
      if (b.x0 - o.x1 > gap) break;
      o.x1 = Math.max(o.x1, b.x1);
      o.y0 = Math.min(o.y0, b.y0);
      o.y1 = Math.max(o.y1, b.y1);
      count++;
    }
    return count < 3 && o.x1 - o.x0 < 2.2 * (o.y1 - o.y0)
      ? null
      : { box: o, ink, w: img.w };
  }

  function elastic(A: Float32Array[], B: Float32Array[]): number {
    const n = A.length;
    const m = B.length;
    const band = Math.max(6, Math.round(Math.max(n, m) * 0.07) + Math.abs(n - m));
    let prev = new Float32Array(m + 1).fill(1e9);
    let cur = new Float32Array(m + 1);
    prev[0] = 0;
    for (let i = 1; i <= n; i++) {
      cur.fill(1e9);
      const c = Math.round((i * m) / n);
      const jMin = Math.max(1, c - band);
      const jMax = Math.min(m, c + band);
      const a = A[i - 1];
      for (let j = jMin; j <= jMax; j++) {
        const b = B[j - 1];
        let s = 0;
        for (let k = 0; k < NH; k++) {
          const e = a[k] - b[k];
          s += e * e;
        }
        cur[j] = s + Math.min(prev[j - 1], prev[j] + 0.12, cur[j - 1] + 0.12);
      }
      const t = prev;
      prev = cur;
      cur = t;
    }
    return prev[m] / Math.max(n, m);
  }

  function nameOf(l: NameLineResult, prefix?: string): NameMatch | null {
    const b = l.box;
    const W = b.x1 - b.x0 + 1;
    const H = b.y1 - b.y0 + 1;
    const gw = Math.max(6, Math.round((W / H) * NH));
    if (gw < 24 || gw > 260) return null;
    const A = cols(grid(l.ink, l.w, b, gw, NH), gw);
    let best = 1e9;
    let sec = 1e9;
    let key = '';
    for (const k in NAMES) {
      if (prefix && !k.startsWith(prefix)) continue;
      const q = Math.abs(Math.log(W / H / NAMES[k].ar));
      if (q > 0.3) continue;
      const v = elastic(A, NAMES[k].cols) + q * 1.2;
      if (v < best) {
        sec = best;
        best = v;
        key = k;
      } else if (v < sec) {
        sec = v;
      }
    }
    return key ? { key, dist: best, gap: Math.min(9, sec - best), W } : null;
  }

  const TRIES = [1, 1.3, 1.8];
  function good(n: NameMatch | null): boolean {
    return !!n && ((n.dist < 1.15 && n.gap > 0.09) || (n.dist < 1.5 && n.gap > 0.15));
  }

  // ---------- layout, shop, HUD numbers, sidebar ----------
  const SLOT = { x: -0.3292, y: 0.2875, dx: 0.5, dy: 0.2056 };

  function roiRect(
    F: VisionFrame,
    a: 'L' | 'R' | 'C',
    x0: number,
    x1: number,
    y0: number,
    y1: number
  ): Rect {
    const X = (v: number): number =>
      a === 'L' ? F.l + v * F.k : a === 'R' ? F.r - v * F.k : F.c + v * F.k;
    const xa = X(x0);
    const xb = X(x1);
    return {
      x: Math.round(Math.min(xa, xb)),
      y: Math.round(F.y + y0 * F.k),
      w: Math.round(Math.abs(xb - xa)),
      h: Math.round((y1 - y0) * F.k),
    };
  }

  function area(
    imgIn: ImageInput,
    F: VisionFrame,
    a: 'L' | 'R' | 'C',
    x0: number,
    x1: number,
    y0: number,
    y1: number
  ): PixelImage {
    const img = normImg(imgIn);
    const X = (v: number): number =>
      a === 'L' ? F.l + v * F.k : a === 'R' ? F.r - v * F.k : F.c + v * F.k;
    const xa = X(x0);
    const xb = X(x1);
    return enlarge(
      crop(img, Math.min(xa, xb), F.y + y0 * F.k, Math.abs(xb - xa), (y1 - y0) * F.k),
      Math.min(4, 2160 / F.k)
    );
  }

  function num(l: string[], re: RegExp, first = false): number | null {
    const arr = first ? l : l.slice().reverse();
    for (let k = 0; k < arr.length; k++) {
      const q = re.exec(arr[k]);
      if (q) return +q[1];
      if (!first && /\d/.test(arr[k])) return null;
    }
    return null;
  }

  function readShopInternal(
    img: InternalImg,
    F: VisionFrame
  ): { offers: Array<ShopOfferRead | null> | null; debugSlots: VisionDebugShopSlot[] } {
    const out: Array<ShopOfferRead | null> = [];
    const debugSlots: VisionDebugShopSlot[] = [];
    let any = false;
    for (let i = 0; i < 4; i++) {
      const x = SLOT.x + (i % 2) * SLOT.dx;
      const y = SLOT.y + (i > 1 ? SLOT.dy : 0);
      const slotBox = roiRect(F, 'C', x - 0.008, x + 0.235, y - 0.017, y + 0.175);
      const c = area(img, F, 'C', x - 0.008, x + 0.19, y - 0.017, y + 0.019);
      let n: NameMatch | null = null;
      let line = false;
      for (let t = 0; t < TRIES.length && !good(n); t++) {
        const f = TRIES[t];
        const l = nameLine(f > 1 ? enlarge(c, f) : c, Math.max(1080, F.k) * 0.03 * f);
        if (l) {
          line = true;
          n = nameOf(l);
        }
      }
      if (!n || !good(n)) {
        out.push(line ? { key: null } : null);
        debugSlots.push({ index: i, box: slotBox, key: null, price: null });
        continue;
      }
      any = true;
      const pa = area(img, F, 'C', x + 0.2035, x + 0.2305, y + 0.137, y + 0.171);
      const ph = 0.009 * Math.max(F.k, Math.min(4 * F.k, 2160));
      const got: number[] = [];
      for (let t = 0; t < TRIES.length; t++) {
        const f = TRIES[t];
        const z = num(digits(f > 1 ? enlarge(pa, f) : pa, true, ph * f), /^(\d{1,2})$/);
        if (z != null && got.indexOf(z) < 0) got.push(z);
      }
      const price = got.length === 1 ? got[0] : null;
      out.push({ key: n.key, dist: n.dist, gap: n.gap, price, saw: got });
      debugSlots.push({
        index: i,
        box: slotBox,
        key: n.key,
        price,
        dist: n.dist,
        gap: n.gap,
      });
    }
    return { offers: any ? out : null, debugSlots };
  }

  function readShop(imgIn: ImageInput, F: VisionFrame): Array<ShopOfferRead | null> | null {
    return readShopInternal(normImg(imgIn), F).offers;
  }

  function readNumbersInternal(
    img: InternalImg,
    F: VisionFrame
  ): { num: HudNumbers; hudRois: VisionDebugHudRoi[] } {
    const mh = 0.0085 * Math.max(F.k, Math.min(4 * F.k, 2160));
    const o: HudNumbers = {
      plays: null,
      discards: null,
      handSize: null,
      left: null,
      reroll: null,
    };
    const hudRois: VisionDebugHudRoi[] = [];
    const A: Record<string, ['L' | 'R' | 'C', number, number, number, number, RegExp]> = {
      plays: ['C', 0.2, 0.3, 0.622, 0.66, /^[(_](\d)[)_]$/],
      discards: ['C', -0.31, -0.19, 0.622, 0.66, /^[(_](\d)[)_]$/],
      handSize: ['C', -0.04, 0.05, 0.918, 0.945, /^\d{1,2}\/(\d{1,2})$/],
      left: ['C', 0.54, 0.64, 0.93, 0.96, /^(\d{1,2})\/\d{2}$/],
      reroll: ['C', -0.326, -0.285, 0.878, 0.914, /^(\d{1,2})$/],
    };
    if (F.full) {
      A.money = ['L', 0.31, 0.46, 0.034, 0.078, /^(\d{1,3})$/];
      A.score = ['R', 0.4, 0.25, 0.131, 0.162, /^(\d{1,7})$/];
      A.target = ['R', 0.195, 0.0, 0.131, 0.162, /^(\d{2,7})$/];
      A.round = ['R', 0.28, 0.125, 0.066, 0.096, /^(\d{1,2})\/(\d{1,2})$/];
    }
    const cuts = [0, 0.33, 0.25];
    for (const k in A) {
      const q = A[k];
      const box = roiRect(F, q[0], q[1], q[2], q[3], q[4]);
      const ar = area(img, F, q[0], q[1], q[2], q[3], q[4]);
      const got: Record<number, { v: number; n: number; of: number | null; s: string }> = {};
      let best: { v: number; n: number; of: number | null; s: string } | null = null;
      let s0 = '';
      o[k] = null;
      for (let j = 0; j < 6 && !(best && got[best.v].n > 1); j++) {
        const s = digits(ar, j % 2 > 0, mh, cuts[j >> 1], k === 'round' ? 0.91 : 0);
        let v = num(s, q[5]);
        let ofVal: number | null = null;
        if (!j) s0 = s.join(' ');
        if (k === 'round' && v != null) {
          s.forEach((t) => {
            const z = q[5].exec(t);
            if (z) ofVal = +z[2];
          });
          if (ofVal == null || ofVal < 6 || v < 1 || v > ofVal) v = null;
        }
        if (v == null) continue;
        got[v] = got[v] || { v, n: 0, of: ofVal, s: s.join(' ') };
        got[v].n++;
        if (!best || got[v].n > best.n) best = got[v];
      }
      if (best && Object.keys(got).filter((v) => got[+v].n === best!.n).length === 1) {
        o[k] = best.v;
        if (k === 'round') o.of = best.of;
        s0 = best.s;
      }
      o['_' + k] = s0;
      hudRois.push({ key: k, box, raw: s0, value: (o[k] as number | null) ?? null });
    }
    return { num: o, hudRois };
  }

  // ---------- Owned Informants sidebar reader ----------
  function detectSlotEmotion(img: InternalImg, box: Rect, k: number): EmotionKey {
    const padX = Math.max(4, Math.round(0.018 * k));
    const padR = Math.max(6, Math.round(0.025 * k));
    const padUp = Math.max(4, Math.round(0.018 * k));
    const padDn = Math.max(8, Math.round(0.055 * k));
    const x0 = Math.max(0, Math.round(box.x - padX));
    const x1 = Math.min(img.w, Math.round(box.x + box.w + padR));
    const y0 = Math.max(0, Math.round(box.y - padUp));
    const y1 = Math.min(img.h, Math.round(box.y + box.h + padDn));
    const total = Math.max(1, (x1 - x0) * (y1 - y0));

    let fear = 0;
    let cunning = 0;
    let delight = 0;
    const d = img.d;
    for (let y = y0; y < y1; y++) {
      const row = y * img.w;
      for (let x = x0; x < x1; x++) {
        const p = (row + x) * 4;
        const r = d[p];
        const g = d[p + 1];
        const b = d[p + 2];
        const hi = Math.max(r, g, b);
        const lo = Math.min(r, g, b);
        const diff = hi - lo;
        if (hi < 60 || diff < hi * 0.25 || diff < 28) continue;
        let h =
          hi === r
            ? (60 * (g - b)) / diff
            : hi === g
              ? 120 + (60 * (b - r)) / diff
              : 240 + (60 * (r - g)) / diff;
        if (h < 0) h += 360;
        if (h >= 175 && h <= 245) fear++;
        else if (h >= 265 && h <= 335) cunning++;
        else if (h >= 32 && h <= 58 && diff >= hi * 0.38) delight++;
      }
    }
    const sum = fear + cunning + delight;
    const minPx = Math.max(12, total * 0.012);
    if (sum < minPx) return '';
    if (fear >= cunning && fear >= delight && fear >= minPx && fear / sum >= 0.55) return 'fear';
    if (cunning >= fear && cunning >= delight && cunning >= minPx && cunning / sum >= 0.55)
      return 'cunning';
    if (delight >= fear && delight >= cunning && delight >= minPx && delight / sum >= 0.55)
      return 'delight';
    return '';
  }

  function readSidebar(imgIn: ImageInput, F: VisionFrame): SidebarSlot[] {
    const img = normImg(imgIn);
    if (!F || F.k < 200) return [];
    const sx0 = Math.max(0, Math.round(F.l + 0.006 * F.k));
    const sy0 = Math.max(0, Math.round(F.y + 0.105 * F.k));
    const sx1 = Math.min(img.w, Math.round(F.l + 0.285 * F.k));
    const sy1 = Math.min(img.h, Math.round(F.y + 0.875 * F.k));
    const sw = sx1 - sx0;
    const sh = sy1 - sy0;
    if (sw < 24 || sh < 40) return [];

    const sb = normImg(crop(img, sx0, sy0, sw, sh));
    const n = sb.w * sb.h;
    const m = new Uint8Array(n);
    const d = sb.d;
    for (let p = 0; p < n; p++) {
      const r = d[p * 4];
      const g = d[p * 4 + 1];
      const b = d[p * 4 + 2];
      const hi = Math.max(r, g, b);
      const lo = Math.min(r, g, b);
      if (hi > 125 && lo > 85 && hi - lo < 95) m[p] = 1;
    }

    const minH = Math.max(4, F.k * 0.006);
    const maxH = F.k * 0.048;
    const ps = pieces(m, sb.w, sb.h, 3)
      .filter((b) => b.h >= minH && b.h < maxH && b.w < b.h * 5)
      .sort((a, b) => a.x0 - b.x0);

    const lines: Array<{ x0: number; x1: number; y0: number; y1: number; h: number; n: number }> = [];
    ps.forEach((b) => {
      for (let k = lines.length - 1; k >= 0; k--) {
        const l = lines[k];
        const h = Math.max(l.h, b.h);
        if (
          b.x0 - l.x1 < h * 1.15 &&
          b.x0 >= l.x0 &&
          Math.min(l.y1, b.y1) - Math.max(l.y0, b.y0) > Math.min(b.h, l.h) * 0.35 &&
          h < Math.min(l.h, b.h) * 4
        ) {
          l.x1 = Math.max(l.x1, b.x1);
          l.y0 = Math.min(l.y0, b.y0);
          l.y1 = Math.max(l.y1, b.y1);
          l.h = Math.max(l.h, b.h);
          l.n++;
          return;
        }
      }
      lines.push({ x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1, h: b.h, n: 1 });
    });

    const rawMatches: Array<Omit<SidebarSlot, 'index'>> = [];
    lines
      .filter((l) => {
        const w = l.x1 - l.x0 + 1;
        const h = l.y1 - l.y0 + 1;
        return l.n >= 3 && w > h * 1.4 && w < h * 18;
      })
      .forEach((l) => {
        const h = l.y1 - l.y0 + 1;
        const w = l.x1 - l.x0 + 1;
        const c = normImg(
          crop(sb, l.x0 - h * 0.35, l.y0 - h * 0.4, w + h * 0.7, h * 1.8)
        );
        const baseF = clamp(24 / h, 1, 4);
        let z: NameMatch | null = null;
        for (const mult of [1, 1.35]) {
          const f = Math.min(4.5, baseF * mult);
          const q = nameLine(enlarge(c, f), h * f * 1.5);
          if (q) {
            const cand = nameOf(q, 'inf:');
            if (cand && (!z || cand.dist < z.dist)) z = cand;
            if (good(z)) break;
          }
        }
        if (!z || (!good(z) && !(z.dist < 1.25 && z.gap > 0.08))) return;
        const shortKey = z.key.startsWith('inf:') ? z.key.slice(4) : z.key;
        const box: Rect = {
          x: sx0 + l.x0,
          y: sy0 + l.y0,
          w,
          h,
        };
        const emo = detectSlotEmotion(img, box, F.k);
        rawMatches.push({
          key: shortKey,
          name: INF_LABELS[shortKey] ?? shortKey,
          emo,
          dist: z.dist,
          gap: z.gap,
          box,
        });
      });

    // Deduplicate vertically overlapping matches (keep best dist), then sort top-to-bottom
    rawMatches.sort((a, b) => a.dist - b.dist);
    const deduped: Array<Omit<SidebarSlot, 'index'>> = [];
    const minDy = 0.025 * F.k;
    for (const item of rawMatches) {
      const cy = item.box.y + item.box.h / 2;
      if (deduped.some((u) => Math.abs(u.box.y + u.box.h / 2 - cy) < minDy)) continue;
      deduped.push(item);
    }
    deduped.sort((a, b) => a.box.y - b.box.y);
    return deduped.slice(0, 8).map((slot, index) => ({ index, ...slot }));
  }

  // Shop names anywhere in a cropped picture
  function findShop(imgIn: ImageInput): FindShopResult | null {
    const img = normImg(imgIn);
    const n = img.w * img.h;
    const m = new Uint8Array(n);
    const d = img.d;
    let best: FindShopResult | null = null;
    for (let p = 0; p < n; p++) {
      const r = d[p * 4];
      const g = d[p * 4 + 1];
      const b = d[p * 4 + 2];
      if (r > 125 && g > 110 && b > 95 && r >= b && r - b < 70) m[p] = 1;
    }
    const ps = pieces(m, img.w, img.h, 6)
      .filter((b) => b.h >= 5 && b.h < img.h * 0.09 && b.w < b.h * 4)
      .sort((a, b) => a.x0 - b.x0);
    const lines: Array<{ x0: number; x1: number; y0: number; y1: number; h: number; n: number }> = [];
    ps.forEach((b) => {
      for (let k = lines.length - 1; k >= 0; k--) {
        const l = lines[k];
        const h = Math.max(l.h, b.h);
        if (
          b.x0 - l.x1 < h * 0.9 &&
          b.x0 >= l.x0 &&
          Math.min(l.y1, b.y1) - Math.max(l.y0, b.y0) > Math.min(b.h, l.h) * 0.35 &&
          h < Math.min(l.h, b.h) * 4
        ) {
          l.x1 = Math.max(l.x1, b.x1);
          l.y0 = Math.min(l.y0, b.y0);
          l.y1 = Math.max(l.y1, b.y1);
          l.h = Math.max(l.h, b.h);
          l.n++;
          return;
        }
      }
      lines.push({ x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1, h: b.h, n: 1 });
    });
    lines
      .filter((l) => {
        const w = l.x1 - l.x0;
        const h = l.y1 - l.y0 + 1;
        return l.n >= 4 && w > h * 2 && w < h * 16;
      })
      .forEach((l) => {
        const h = l.y1 - l.y0 + 1;
        const c = crop(img, l.x0 - h * 0.3, l.y0 - h * 0.35, l.x1 - l.x0 + h * 0.6, h * 1.7);
        const f = Math.max(1, 26 / h);
        const q = nameLine(enlarge(c, f), h * f * 1.4);
        const z = q && nameOf(q);
        if (!z || !good(z) || z.dist > 0.95) return;
        const k = z.W / f / NAMES[z.key].wd / EM;
        for (let i = 0; i < 4; i++) {
          const F: VisionFrame = {
            k,
            c: l.x0 - (SLOT.x + (i % 2) * SLOT.dx) * k,
            y: (l.y0 + l.y1) / 2 - (SLOT.y + 0.001 + (i > 1 ? SLOT.dy : 0)) * k,
            l: 0,
            r: img.w,
          };
          const s = readShop(img, F);
          if (!s) continue;
          const sc = s.reduce(
            (a, o) => a + (o && o.key ? 1 + (o.price != null ? 0.5 : 0) - (o.dist ?? 0) * 0.2 : 0),
            0
          );
          if (!best || sc > best.sc) best = { sc, shop: s, F };
        }
      });
    return best;
  }

  function cardsIn(img: InternalImg): RawCard[] {
    const a = readCards(img);
    const b = a.length && a[0].H < 130 ? readCards(img, true) : a;
    return b.length < a.length ? a : b;
  }

  function slim(cards: RawCard[], k: number): VisionCard[] {
    const low = cards.length ? Math.max(...cards.map((c) => c.top)) : 0;
    return cards.map((c, idx) => ({
      r: c.r,
      s: c.s,
      sure: c.score > 0.6 && c.margin > 0.12 && c.sc > 0.7,
      up: c.top < low - 0.025 * k,
      ins: c.ins,
      visualIndex: idx,
      x: c.box.x,
      score: c.score,
      margin: c.margin,
      sc: c.sc,
    }));
  }

  function toDebugCards(
    cards: RawCard[],
    k: number,
    ox: number,
    oy: number
  ): VisionDebugCard[] {
    const low = cards.length ? Math.max(...cards.map((c) => c.top)) : 0;
    return cards.map((c, idx) => {
      const topY = Math.round(c.top + oy);
      const cardH = Math.round(c.H);
      const leftX = Math.max(0, Math.round(c.box.x + ox - c.H * 0.055));
      const cardW = Math.round(c.H * 0.68);
      return {
        box: { x: c.box.x + ox, y: c.box.y + oy, w: c.box.w, h: c.box.h },
        cardBox: { x: leftX, y: topY, w: cardW, h: cardH },
        label: cardLabel(c.r, c.s),
        sure: c.score > 0.6 && c.margin > 0.12 && c.sc > 0.7,
        score: +c.score.toFixed(3),
        margin: +c.margin.toFixed(3),
        sc: +c.sc.toFixed(3),
        ins: c.ins,
        fit: c.fit ? +c.fit.c.toFixed(3) : undefined,
        rough: c.rough != null ? +c.rough.toFixed(4) : undefined,
        up: c.top < low - 0.025 * k,
        visualIndex: idx,
      };
    });
  }

  function holes(cards: RawCard[], k: number, mid?: number): number {
    if (!cards.length) return 0;
    const d: number[] = [];
    let n = 0;
    for (let i = 1; i < cards.length; i++) d.push(cards[i].box.x - cards[i - 1].box.x);
    const step = d.length ? d.slice().sort((a, b) => a - b)[d.length >> 1] : 0.103 * k;
    d.forEach((q) => {
      if (q > step * 1.5) n += Math.max(1, Math.round(q / step) - 1);
    });
    if (
      mid != null &&
      Math.abs((cards[0].box.x + cards[cards.length - 1].box.x) / 2 + 0.034 * k - mid) > 0.03 * k
    ) {
      n++;
    }
    return n;
  }

  // ---------- main entry point ----------
  function read(
    imgIn: ImageInput,
    screen = false,
    frame: VisionFrame | null = null,
    calibration?: CalibrationConfig
  ): VisionReading {
    const t0 = nowMs();
    const src = normImg(imgIn);
    let img = src;
    let offX = 0;
    let offY = 0;
    let handBandDy = 0;
    let scaleAdj = 1;
    let calAppliedCrop = false;

    if (calibration?.enabled) {
      handBandDy = clamp(calibration.handBandDy ?? 0, -0.25, 0.25);
      scaleAdj = clamp(calibration.scaleAdj ?? 1, 0.5, 1.8);
      const cc = calibration.crop;
      if (
        cc &&
        Number.isFinite(cc.x) &&
        Number.isFinite(cc.y) &&
        Number.isFinite(cc.w) &&
        Number.isFinite(cc.h) &&
        cc.w > 0.1 &&
        cc.h > 0.1 &&
        cc.x >= 0 &&
        cc.y >= 0 &&
        cc.x < 0.95 &&
        cc.y < 0.95
      ) {
        offX = Math.round(cc.x * src.w);
        offY = Math.round(cc.y * src.h);
        const cw = Math.max(16, Math.min(src.w - offX, Math.round(cc.w * src.w)));
        const ch = Math.max(16, Math.min(src.h - offY, Math.round(cc.h * src.h)));
        img = normImg(crop(src, offX, offY, cw, ch));
        calAppliedCrop = true;
      }
    }

    const full =
      calAppliedCrop ||
      !!frame ||
      (img.h >= 500 && img.w / img.h > 1.5 && img.w / img.h < 4);

    let F: VisionFrame = calAppliedCrop
      ? { k: img.h * scaleAdj, c: img.w / 2, l: 0, r: img.w, y: 0, full: true }
      : frame
        ? { ...frame, k: frame.k * scaleAdj }
        : { k: img.h * scaleAdj, c: img.w / 2, l: 0, r: img.w, y: 0, full: true };

    const shiftFrame = (fr: VisionFrame | null): VisionFrame | null =>
      fr
        ? {
            k: fr.k,
            c: fr.c + offX,
            l: fr.l + offX,
            r: fr.r + offX,
            y: fr.y + offY,
            full: fr.full,
          }
        : null;

    const makeDebug = (
      fr: VisionFrame | null,
      opts: {
        handBand?: Rect;
        cards?: VisionDebugCard[];
        hudRois?: VisionDebugHudRoi[];
        shopSlots?: VisionDebugShopSlot[];
        sidebarSlots?: SidebarSlot[];
      }
    ): VisionDebugOverlay => ({
      width: src.w,
      height: src.h,
      frame: shiftFrame(fr),
      handBand: opts.handBand ? shiftRect(opts.handBand, offX, offY) : undefined,
      cards: opts.cards ?? [],
      hudRois: (opts.hudRois ?? []).map((r) => ({ ...r, box: shiftRect(r.box, offX, offY) })),
      shopSlots: (opts.shopSlots ?? []).map((s) => ({ ...s, box: shiftRect(s.box, offX, offY) })),
      sidebarSlots: opts.sidebarSlots ?? [],
      timingMs: +(nowMs() - t0).toFixed(2),
    });

    let sidebar: SidebarSlot[] = [];
    if (full) {
      sidebar = readSidebar(img, F).map((s) => ({
        ...s,
        box: shiftRect(s.box, offX, offY),
      }));

      const shopRes = readShopInternal(img, F);
      const shop = shopRes.offers;
      const matchedShopCount = shop ? shop.filter((o) => o && o.key).length : 0;

      const x0 = Math.max(0, Math.round(F.c - 0.62 * F.k));
      const y0 = Math.max(0, Math.round((0.655 + handBandDy) * F.k));
      const bw = Math.min(img.w - x0, Math.round(1.24 * F.k));
      const bh = Math.min(img.h - y0, Math.round(0.27 * F.k));
      const handBand: Rect = { x: x0, y: y0, w: bw, h: bh };

      // If only 1 shop slot matched during live watch, verify there isn't an active hand
      // in the hand band (prevents a 1-slot playfield false positive from locking the app in shop mode).
      let cards: RawCard[] | null = null;
      const detectHandCards = (): RawCard[] => {
        if (cards === null) {
          cards = cardsIn(normImg(crop(img, x0, y0, bw, bh))).filter(
            (c) => c.H > 0.145 * F.k && c.H < 0.2 * F.k
          );
        }
        return cards;
      };

      const shopWins =
        Boolean(shop) &&
        (matchedShopCount > 1 || (screen && matchedShopCount === 1 && detectHandCards().length < 4));

      if (shop && shopWins) {
        const numRes = readNumbersInternal(img, F);
        return {
          kind: 'shop',
          full: true,
          offers: shop,
          num: numRes.num,
          sidebar,
          debug: makeDebug(F, {
            hudRois: numRes.hudRois,
            shopSlots: shopRes.debugSlots,
            sidebarSlots: sidebar,
          }),
        };
      }

      const handCardsFound = detectHandCards();
      if (handCardsFound.length) {
        const mx =
          (handCardsFound[0].box.x + handCardsFound[handCardsFound.length - 1].box.x) / 2 +
          x0 +
          0.04 * F.k;
        const my = Math.max(...handCardsFound.map((c) => c.top)) + y0;
        if (
          my > (0.67 + handBandDy) * F.k &&
          my < (0.765 + handBandDy) * F.k &&
          (screen || Math.abs(mx - F.c) < 0.05 * F.k)
        ) {
          const numRes = readNumbersInternal(img, F);
          const slimCards = slim(handCardsFound, F.k).map((c) => ({ ...c, x: c.x + x0 + offX }));
          return {
            kind: 'hand',
            full: true,
            cards: slimCards,
            holes: holes(handCardsFound, F.k, F.c - x0),
            num: numRes.num,
            sidebar,
            debug: makeDebug(F, {
              handBand,
              cards: toDebugCards(handCardsFound, F.k, x0 + offX, y0 + offY),
              hudRois: numRes.hudRois,
              shopSlots: shopRes.debugSlots,
              sidebarSlots: sidebar,
            }),
          };
        }
      }
      if (screen) {
        const numRes = readNumbersInternal(img, F);
        return {
          kind: '',
          full: true,
          num: numRes.num,
          sidebar,
          debug: makeDebug(F, {
            handBand,
            hudRois: numRes.hudRois,
            shopSlots: shopRes.debugSlots,
            sidebarSlots: sidebar,
          }),
        };
      }
    }

    // Cropped image fallback
    let cards = cardsIn(img);
    if (cards.length > 1) {
      const hs = cards.map((c) => c.H).sort((a, b) => a - b);
      const H = hs[0];
      const ts = cards
        .filter((c) => c.H < H * 1.06)
        .map((c) => c.top)
        .sort((a, b) => a - b);
      const t = ts[ts.length >> 1];
      cards = cards.filter((c) => c.H < H * 1.25 && Math.abs(c.top - t) < H * 0.6);
      const k = (H / 0.1597) * scaleAdj;
      const a = cards[0].box.x - 0.012 * k;
      const end = cards[cards.length - 1].box.x + 0.092 * k;
      const cF: VisionFrame = {
        k,
        c: (a + end) / 2 - 0.006 * k,
        y: t - 0.7465 * k,
        l: 0,
        r: 0,
      };
      const numRes = readNumbersInternal(img, cF);
      const slimCards = slim(cards, k).map((c) => ({ ...c, x: c.x + offX }));
      return {
        kind: 'hand',
        full: false,
        cards: slimCards,
        holes: holes(cards, k),
        num: numRes.num,
        sidebar,
        debug: makeDebug(cF, {
          cards: toDebugCards(cards, k, offX, offY),
          hudRois: numRes.hudRois,
          sidebarSlots: sidebar,
        }),
      };
    }

    const fs = findShop(img);
    if (fs) {
      const numRes = readNumbersInternal(img, fs.F);
      const shopRes = readShopInternal(img, fs.F);
      return {
        kind: 'shop',
        full: false,
        offers: fs.shop,
        num: numRes.num,
        sidebar,
        debug: makeDebug(fs.F, {
          hudRois: numRes.hudRois,
          shopSlots: shopRes.debugSlots,
          sidebarSlots: sidebar,
        }),
      };
    }

    if (cards.length) {
      const k = (cards[0].H / 0.1597) * scaleAdj;
      const slimCards = slim(cards, k).map((c) => ({ ...c, x: c.x + offX }));
      return {
        kind: 'hand',
        full: false,
        cards: slimCards,
        holes: 0,
        num: {},
        sidebar,
        debug: makeDebug(null, {
          cards: toDebugCards(cards, k, offX, offY),
          sidebarSlots: sidebar,
        }),
      };
    }

    return {
      kind: '',
      sidebar,
      debug: makeDebug(full ? F : null, { sidebarSlots: sidebar }),
    };
  }

  return {
    read,
    readCards,
    readSidebar,
    crop,
    findShop,
    readShop,
    NAMES,
    _t: { digits, area, SLOT, nameLine, nameOf, cols, elastic, NH },
  };
}

export const SGV: VisionAPI = createVision();
