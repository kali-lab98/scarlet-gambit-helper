import { describe, expect, it } from 'vitest';
import { createVision, SGV } from '../../src/vision';
import { CX, CY, DATA, INF_LABELS, MARK, PLAIN, type MarkKey } from '../../src/vision/templates';
import type { CalibrationConfig, EmotionKey, PixelImage, VisionFrame } from '../../src/vision/types';

// ---------- synthetic frame rendering helpers ----------

function createCanvas(w: number, h: number, bg: [number, number, number] = [20, 18, 16]): PixelImage {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = bg[0];
    d[i * 4 + 1] = bg[1];
    d[i * 4 + 2] = bg[2];
    d[i * 4 + 3] = 255;
  }
  return { w, h, d, data: d };
}

function fillRect(
  img: PixelImage,
  x0: number,
  y0: number,
  w: number,
  h: number,
  rgb: [number, number, number]
): void {
  const xa = Math.max(0, Math.round(x0));
  const ya = Math.max(0, Math.round(y0));
  const xb = Math.min(img.w, Math.round(x0 + w));
  const yb = Math.min(img.h, Math.round(y0 + h));
  for (let y = ya; y < yb; y++) {
    for (let x = xa; x < xb; x++) {
      const p = (y * img.w + x) * 4;
      img.d[p] = rgb[0];
      img.d[p + 1] = rgb[1];
      img.d[p + 2] = rgb[2];
      img.d[p + 3] = 255;
    }
  }
}

function drawBorder(
  img: PixelImage,
  x0: number,
  y0: number,
  w: number,
  h: number,
  thickness: number,
  rgb: [number, number, number]
): void {
  fillRect(img, x0, y0, w, thickness, rgb);
  fillRect(img, x0, y0 + h - thickness, w, thickness, rgb);
  fillRect(img, x0, y0, thickness, h, rgb);
  fillRect(img, x0 + w - thickness, y0, thickness, h, rgb);
}

const SUIT_RGB: readonly [number, number, number][] = [
  [195, 35, 55], // 0 Rose
  [35, 165, 115], // 1 Feather
  [45, 95, 205], // 2 Snowflake
  [215, 165, 35], // 3 Moon
];

function un36(g: string): Float32Array {
  const o = new Float32Array(g.length);
  for (let i = 0; i < g.length; i++) o[i] = parseInt(g[i], 36) / 35;
  return o;
}

function drawGlyph(
  img: PixelImage,
  gridData: Float32Array,
  gw: number,
  gh: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  fg: [number, number, number],
  bg: [number, number, number]
): void {
  const ix0 = Math.round(x0);
  const iy0 = Math.round(y0);
  const iw = Math.max(1, Math.round(w));
  const ih = Math.max(1, Math.round(h));
  for (let y = 0; y < ih; y++) {
    const sy = Math.min(gh - 1, Math.floor((y / ih) * gh));
    for (let x = 0; x < iw; x++) {
      const sx = Math.min(gw - 1, Math.floor((x / iw) * gw));
      const a = gridData[sy * gw + sx];
      if (a <= 0.02) continue;
      const px = ix0 + x;
      const py = iy0 + y;
      if (px < 0 || py < 0 || px >= img.w || py >= img.h) continue;
      const p = (py * img.w + px) * 4;
      img.d[p] = Math.round(bg[0] * (1 - a) + fg[0] * a);
      img.d[p + 1] = Math.round(bg[1] * (1 - a) + fg[1] * a);
      img.d[p + 2] = Math.round(bg[2] * (1 - a) + fg[2] * a);
      img.d[p + 3] = 255;
    }
  }
}

function drawNameTemplate(
  img: PixelImage,
  nameKey: string,
  x0: number,
  y0: number,
  height: number,
  fg: [number, number, number] = [235, 228, 215],
  bg: [number, number, number] = [24, 20, 18]
): { w: number; h: number } {
  const tpl = SGV.NAMES[nameKey];
  const gw = tpl.cols.length;
  const gh = SGV._t.NH;
  const w = Math.max(1, Math.round(height * tpl.ar));
  const h = Math.max(1, Math.round(height));
  const ix0 = Math.round(x0);
  const iy0 = Math.round(y0);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(gh - 1, Math.floor((y / h) * gh));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(gw - 1, Math.floor((x / w) * gw));
      const a = tpl.cols[sx][sy];
      if (a <= 0.05) continue;
      const px = ix0 + x;
      const py = iy0 + y;
      if (px < 0 || py < 0 || px >= img.w || py >= img.h) continue;
      const p = (py * img.w + px) * 4;
      img.d[p] = Math.round(bg[0] * (1 - a) + fg[0] * a);
      img.d[p + 1] = Math.round(bg[1] * (1 - a) + fg[1] * a);
      img.d[p + 2] = Math.round(bg[2] * (1 - a) + fg[2] * a);
      img.d[p + 3] = 255;
    }
  }
  return { w, h };
}

function drawDigitString(
  img: PixelImage,
  text: string,
  x0: number,
  y0: number,
  charH: number,
  fg: [number, number, number] = [245, 240, 230],
  bg: [number, number, number] = [24, 20, 18]
): void {
  let cx = x0;
  for (const ch of text) {
    if (ch === ' ') {
      cx += charH * 0.45;
      continue;
    }
    const entry = DATA.digit[ch];
    if (!entry) continue;
    const ar = entry[0];
    const cw = Math.max(3, Math.round(charH * ar));
    drawGlyph(img, un36(entry[1]), 10, 14, cx, y0, cw, charH, fg, bg);
    cx += cw + Math.max(2, Math.round(charH * 0.12));
  }
}

interface DrawCardOpts {
  r: number;
  s: number;
  x: number;
  top: number;
  H: number;
  ins?: MarkKey;
  markAmp?: number;
  roseBleed?: number;
}

function drawSyntheticCard(img: PixelImage, opts: DrawCardOpts): void {
  const { r, s, x, top, H, ins, markAmp = 0.28, roseBleed = 0 } = opts;
  const wd = Math.round(0.656 * H);
  const paper = 232;
  const paperRgb: [number, number, number] = [paper, paper, paper];

  // Base white card rectangle
  fillRect(img, x, top, wd, H, paperRgb);

  // Paint PLAIN shading + optional MARK watermark across CX x CY cells
  const base = r > 10 && r < 14 ? PLAIN.face[r] : PLAIN.num[s];
  const mk = ins ? MARK[ins] : null;
  for (let cy = 1; cy < CY - 1; cy++) {
    for (let cx = 1; cx < CX - 1; cx++) {
      // Leave rank corner and bottom-right corner pure white paper for clean glyph/pip rendering
      if ((cx < 5 && cy < 6) || (cx > (r === 10 ? 8 : 9) && cy > 14)) continue;
      const q = cy * CX + cx;
      const ch = base.charAt(q);
      const px0 = x + (cx * wd) / CX;
      const py0 = top + (cy * H) / CY;
      let b = parseInt(ch, 36) / 60;
      b *= b;
      if (ch === 'z' || b >= 0.32) {
        // Real center emblem / face portrait area masked out by PLAIN
        fillRect(img, px0, py0, Math.ceil(wd / CX), Math.ceil(H / CY), SUIT_RGB[s]);
        continue;
      }

      const mDark = mk ? markAmp * ((mk[0] * Number(mk[1].charAt(q))) / 9) : 0;
      const totalDark = Math.min(0.65, b + mDark);
      const val = Math.round(paper * (1 - totalDark));
      let cr = val;
      let cg = val;
      let cb = val;

      // Simulate red Rose artwork bleed on portrait-adjacent cells (R bright, G/B darker)
      if (roseBleed > 0 && b >= 0.05) {
        cr = Math.min(250, Math.round(val + roseBleed * 70));
        cg = Math.max(20, Math.round(val - roseBleed * 28));
        cb = Math.max(20, Math.round(val - roseBleed * 42));
      }

      fillRect(img, px0, py0, Math.ceil(wd / CX), Math.ceil(H / CY), [cr, cg, cb]);
    }
  }

  // Draw rank glyph at top-left
  const rankEntry = DATA.rank[String(r)];
  const gh = Math.round(H * 0.145);
  const gw = Math.round(gh * rankEntry[0]);
  const rankCx = x + (r === 10 ? 0.133 : 0.115) * H;
  const rx = Math.round(rankCx - gw / 2);
  const ry = Math.round(top + H * 0.05);
  drawGlyph(img, un36(rankEntry[1]), 14, 20, rx, ry, gw, gh, [28, 28, 28], paperRgb);

  // Draw suit corner pip below rank
  const suitColor = SUIT_RGB[s];
  fillRect(img, rx + 1, ry + gh + Math.round(H * 0.03), Math.max(6, Math.round(H * 0.075)), Math.max(6, Math.round(H * 0.085)), suitColor);
}

// ---------- test suites ----------

describe('Vision templates & primitives', () => {
  it('decodes all embedded rank, digit, and name templates cleanly', () => {
    const v = createVision();
    expect(Object.keys(DATA.rank)).toHaveLength(13); // 2..14
    expect(Object.keys(DATA.digit).length).toBeGreaterThanOrEqual(14);
    expect(Object.keys(v.NAMES).length).toBe(Object.keys(DATA.name).length);
    expect(v.NAMES['inf:elite'].cols.length).toBe(DATA.name['inf:elite'][0]);
    expect(v.NAMES['inf:elite'].cols[0].length).toBe(v._t.NH);
    expect(Object.keys(INF_LABELS).length).toBeGreaterThan(50);
  });

  it('round-trips synthetic digits through _t.digits', () => {
    const img = createCanvas(240, 64, [22, 18, 16]);
    drawDigitString(img, '8274', 24, 18, 26, [242, 238, 230], [22, 18, 16]);
    const toks = SGV._t.digits(img, true, 12);
    expect(toks.join(' ')).toContain('8274');
  });

  it('reads Round 17/24 (Scarlet Finale) from the full-screen HUD round ROI', () => {
    const W = 1920;
    const H = 1080;
    const img = createCanvas(W, H, [24, 20, 18]);
    // Draw a valid card in hand band so read() returns kind: 'hand' + full HUD numbers
    drawSyntheticCard(img, { r: 13, s: 3, x: Math.round(W / 2 - 60), top: Math.round(0.735 * H), H: 176 });
    // Draw "17/24" inside A.round ROI: ['R', 0.28, 0.125, 0.066, 0.096]
    const rx = Math.round(W - 0.24 * H);
    const ry = Math.round(0.072 * H);
    drawDigitString(img, '17/24', rx, ry, Math.round(0.017 * H), [245, 240, 230], [24, 20, 18]);

    const res = SGV.read(img, true);
    expect(res.kind).toBe('hand');
    expect(res.num?.round).toBe(17);
    expect(res.num?.of).toBe(24);
  });

  it('round-trips synthetic item names through _t.nameLine and _t.nameOf', () => {
    const samples = ['inf:elite', 'inf:encore', 'inf:chaoscrown', 'lager:5', 'seal:offering'];
    for (const key of samples) {
      const img = createCanvas(360, 56, [24, 20, 18]);
      drawNameTemplate(img, key, 18, 16, 22);
      const line = SGV._t.nameLine(img, 24);
      expect(line).not.toBeNull();
      const match = SGV._t.nameOf(line!);
      expect(match).not.toBeNull();
      expect(match!.key).toBe(key);
      expect(match!.dist).toBeLessThan(0.5);
    }
  });
});

describe('Card detection, visualIndex ordering, and up-state', () => {
  it('reads a 5-card Flush hand in exact left-to-right visualIndex order and detects raised cards', () => {
    const W = 1920;
    const H = 1080;
    const img = createCanvas(W, H);
    const cardH = 174; // ~0.161 * 1080 (within 0.145..0.20 * k)
    const step = 128;
    // Deliberately non-rank order on screen (e.g., user dragged/sorted cards)
    const spec = [
      { r: 5, s: 0, up: false },
      { r: 13, s: 0, up: true },
      { r: 3, s: 0, up: false },
      { r: 11, s: 0, up: true },
      { r: 4, s: 0, up: false },
    ];
    const startX = Math.round(W / 2 - (spec.length * step) / 2);
    const baseTop = Math.round(0.735 * H);
    spec.forEach((c, idx) => {
      drawSyntheticCard(img, {
        r: c.r,
        s: c.s,
        x: startX + idx * step,
        top: c.up ? baseTop - 36 : baseTop,
        H: cardH,
      });
    });

    const reading = SGV.read(img, true);
    expect(reading.kind).toBe('hand');
    expect(reading.full).toBe(true);
    expect(reading.cards).toHaveLength(5);

    const cards = reading.cards!;
    expect(cards.map((c) => c.r)).toEqual([5, 13, 3, 11, 4]);
    expect(cards.map((c) => c.s)).toEqual([0, 0, 0, 0, 0]);
    expect(cards.map((c) => c.visualIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(cards.map((c) => c.up)).toEqual([false, true, false, true, false]);
    for (let i = 1; i < cards.length; i++) {
      expect(cards[i].x).toBeGreaterThan(cards[i - 1].x);
    }
    expect(cards.every((c) => c.sure)).toBe(true);
  });
});

describe('CalibrationConfig viewport crop & hand-band offset', () => {
  it('accurately reads a letterboxed/windowed capture using normalized calibration.crop and maps debug boxes back', () => {
    // Place a 1280x720 game viewport inside a 1600x960 desktop window capture
    const outerW = 1600;
    const outerH = 960;
    const vpX = 160;
    const vpY = 120;
    const vpW = 1280;
    const vpH = 720;

    const full = createCanvas(outerW, outerH, [12, 12, 14]);
    const vp = createCanvas(vpW, vpH, [24, 34, 28]);

    // Shift hand down slightly (+0.04 * k) to test handBandDy too
    const cardH = Math.round(0.16 * vpH);
    const step = Math.round(0.115 * vpH);
    const hand = [
      { r: 14, s: 3 },
      { r: 12, s: 2 },
      { r: 9, s: 1 },
      { r: 7, s: 0 },
    ];
    const startX = Math.round(vpW / 2 - (hand.length * step) / 2);
    const baseTop = Math.round((0.735 + 0.04) * vpH);
    hand.forEach((c, i) => {
      drawSyntheticCard(vp, { r: c.r, s: c.s, x: startX + i * step, top: baseTop, H: cardH });
    });

    // Blit vp into outer desktop frame
    for (let y = 0; y < vpH; y++) {
      const srcRow = y * vpW * 4;
      const dstRow = ((vpY + y) * outerW + vpX) * 4;
      full.d.set(vp.d.subarray(srcRow, srcRow + vpW * 4), dstRow);
    }

    const calibration: CalibrationConfig = {
      enabled: true,
      crop: {
        x: vpX / outerW,
        y: vpY / outerH,
        w: vpW / outerW,
        h: vpH / outerH,
      },
      handBandDy: 0.04,
      scaleAdj: 1,
    };

    const res = SGV.read(full, true, null, calibration);
    expect(res.kind).toBe('hand');
    expect(res.cards).toHaveLength(4);
    expect(res.cards!.map((c) => c.r)).toEqual([14, 12, 9, 7]);
    expect(res.cards!.map((c) => c.s)).toEqual([3, 2, 1, 0]);
    expect(res.debug).toBeDefined();
    expect(res.debug!.width).toBe(outerW);
    expect(res.debug!.height).toBe(outerH);
    // Debug card boxes must be shifted back into outer desktop coordinates (>= vpX, >= vpY)
    expect(res.debug!.cards[0].box.x).toBeGreaterThanOrEqual(vpX);
    expect(res.debug!.cards[0].box.y).toBeGreaterThanOrEqual(vpY);
    expect(res.debug!.handBand!.x).toBeGreaterThanOrEqual(vpX);
    expect(res.debug!.handBand!.y).toBeGreaterThanOrEqual(vpY);
  });

  it('keeps high suit purity (sure=true) on a non-Rose card covered with pale pink Sacrifice streaks', () => {
    const W = 1920;
    const H = 1080;
    const img = createCanvas(W, H);
    const cardH = 180;
    const wd = Math.round(0.656 * cardH);
    const x0 = Math.round(W / 2 - wd / 2);
    const top = Math.round(0.735 * H);

    // Paint a plain 10 Feather card WITHOUT a corner pip (matching real Scarlet Gambit number cards)
    fillRect(img, x0, top, wd, cardH, [242, 242, 242]);
    // Rank "10"
    const rankEntry = DATA.rank['10'];
    const gh = Math.round(cardH * 0.145);
    const gw = Math.round(gh * rankEntry[0]);
    const rx = Math.round(x0 + 0.133 * cardH - gw / 2);
    const ry = Math.round(top + cardH * 0.05);
    drawGlyph(img, un36(rankEntry[1]), 14, 20, rx, ry, gw, gh, [28, 28, 28], [242, 242, 242]);

    // Draw three pale pink diagonal Sacrifice streaks (lo/W ~ 0.72) across mid & corner pip zone
    for (let sIdx = 0; sIdx < 3; sIdx++) {
      const yBase = top + Math.round(cardH * (0.28 + sIdx * 0.14));
      for (let dx = 6; dx < wd - 6; dx++) {
        const dy = Math.round((dx - wd / 2) * 0.25);
        fillRect(img, x0 + dx, yBase + dy, 2, Math.round(cardH * 0.055), [228, 174, 174]);
      }
    }
    // Draw central Feather suit emblem in realistic teal-green (lo/W ~ 0.42)
    fillRect(
      img,
      x0 + Math.round(wd * 0.34),
      top + Math.round(cardH * 0.38),
      Math.round(wd * 0.32),
      Math.round(cardH * 0.28),
      [100, 145, 130]
    );

    const reading = SGV.read(img, true);
    expect(reading.kind).toBe('hand');
    expect(reading.cards).toHaveLength(1);
    expect(reading.cards![0].r).toBe(10);
    expect(reading.cards![0].s).toBe(1); // Feather, NOT Rose
    expect(reading.cards![0].sc).toBeGreaterThan(0.9);
    expect(reading.cards![0].sure).toBe(true);
  });
});

describe('Upgraded multi-channel + suit-aware insignia recognition', () => {
  it('detects sacrifice & lurk watermarks while resisting red Rose artwork bleed on a plain King of Rose', () => {
    const W = 1920;
    const H = 1080;
    const img = createCanvas(W, H);
    const cardH = 176;
    const step = 132;
    const baseTop = Math.round(0.735 * H);

    // 6-card hand: plain cards + Rose King with red bleed (NO insignia) + Rose King with sacrifice + Feather 8 with lurk
    const hand: Array<{ r: number; s: number; ins?: MarkKey; roseBleed?: number }> = [
      { r: 13, s: 0, ins: 'sacrifice' }, // K Rose [sacrifice]
      { r: 13, s: 0, roseBleed: 0.55 }, // Plain K Rose with red artwork bleed
      { r: 8, s: 1, ins: 'lurk' }, // 8 Feather [lurk]
      { r: 6, s: 2 },
      { r: 5, s: 3 },
      { r: 4, s: 0 },
    ];
    const startX = Math.round(W / 2 - (hand.length * step) / 2);
    hand.forEach((c, i) => {
      drawSyntheticCard(img, {
        r: c.r,
        s: c.s,
        x: startX + i * step,
        top: baseTop,
        H: cardH,
        ins: c.ins,
        roseBleed: c.roseBleed,
      });
    });

    const reading = SGV.read(img, true);
    expect(reading.kind).toBe('hand');
    expect(reading.cards).toHaveLength(6);
    const cards = reading.cards!;
    expect(cards[0].r).toBe(13);
    expect(cards[0].ins).toBe('sacrifice');
    // Plain Rose King with red portrait bleed should NOT false-positive as any insignia
    expect(cards[1].r).toBe(13);
    expect(cards[1].ins).toBe('');
    expect(cards[2].ins).toBe('lurk');
    expect(cards[3].ins).toBe('');
    expect(cards[4].ins).toBe('');
    expect(cards[5].ins).toBe('');
  });
});

describe('Owned Informants sidebar reader (readSidebar)', () => {
  it('reads top-to-bottom Informants and detects fear/cunning/delight emotion glows', () => {
    const W = 1920;
    const H = 1080;
    const img = createCanvas(W, H, [18, 16, 15]);
    const frame: VisionFrame = { k: H, c: W / 2, l: 0, r: W, y: 0, full: true };

    const slots: Array<{ key: string; emo: EmotionKey; glow?: [number, number, number] }> = [
      { key: 'elite', emo: '' },
      { key: 'pair', emo: 'fear', glow: [40, 185, 240] },
      { key: 'privileged', emo: 'cunning', glow: [195, 70, 220] },
      { key: 'encore', emo: '' },
      { key: 'chaoscrown', emo: 'delight', glow: [242, 188, 42] },
    ];

    const slotX = 36;
    const slotW = 240;
    const slotH = 92;
    const startY = 165;
    const gapY = 112;

    slots.forEach((s, i) => {
      const y = startY + i * gapY;
      fillRect(img, slotX, y, slotW, slotH, [32, 26, 24]);
      if (s.glow) {
        drawBorder(img, slotX, y, slotW, slotH, 6, s.glow);
      }
      drawNameTemplate(img, `inf:${s.key}`, slotX + 12, y + 14, 20, [240, 234, 224], [32, 26, 24]);
    });

    const sidebar = SGV.readSidebar(img, frame);
    expect(sidebar).toHaveLength(5);
    expect(sidebar.map((s) => s.index)).toEqual([0, 1, 2, 3, 4]);
    expect(sidebar.map((s) => s.key)).toEqual(['elite', 'pair', 'privileged', 'encore', 'chaoscrown']);
    expect(sidebar.map((s) => s.name)).toEqual([
      'Elite Privilege',
      'Pair Crown',
      'The Privileged',
      'Encore',
      'Chaos Crown',
    ]);
    expect(sidebar.map((s) => s.emo)).toEqual(['', 'fear', 'cunning', '', 'delight']);

    // Also verify read() attaches sidebar & debug.sidebarSlots on full-screen frames
    const reading = SGV.read(img, true, frame);
    expect(reading.sidebar).toHaveLength(5);
    expect(reading.debug?.sidebarSlots).toHaveLength(5);
  });
});

describe('Debug overlay metadata & error handling', () => {
  it('populates complete VisionDebugOverlay metadata including HUD ROIs, cards, shopSlots, and timingMs', () => {
    const W = 1920;
    const H = 1080;
    const img = createCanvas(W, H, [20, 18, 16]);
    const cardH = 172;
    const step = 128;
    const baseTop = Math.round(0.735 * H);
    const startX = Math.round(W / 2 - 1.5 * step);

    drawSyntheticCard(img, { r: 10, s: 2, x: startX, top: baseTop, H: cardH });
    drawSyntheticCard(img, { r: 14, s: 0, x: startX + step, top: baseTop, H: cardH });
    drawSyntheticCard(img, { r: 13, s: 3, x: startX + 2 * step, top: baseTop, H: cardH });

    const res = SGV.read(img, true);
    expect(res.kind).toBe('hand');
    expect(res.debug).toBeDefined();
    const dbg = res.debug!;
    expect(dbg.width).toBe(W);
    expect(dbg.height).toBe(H);
    expect(dbg.timingMs).toBeGreaterThanOrEqual(0);
    expect(dbg.handBand).toBeDefined();
    expect(dbg.cards).toHaveLength(3);
    expect(dbg.cards[0].label).toBe('10 S');
    expect(dbg.cards[1].label).toBe('A R');
    expect(dbg.cards[2].label).toBe('K M');
    expect(dbg.hudRois.length).toBeGreaterThanOrEqual(9); // 5 center + 4 full-screen ROIs
    expect(dbg.shopSlots).toHaveLength(4);
  });

  it('reads a full-screen synthetic Table Service shop with item names and prices', () => {
    const W = 1920;
    const H = 1080;
    const img = createCanvas(W, H, [20, 18, 16]);
    const SLOT = SGV._t.SLOT;
    const items: Array<{ key: string; price: string }> = [
      { key: 'inf:elite', price: '7' },
      { key: 'lager:5', price: '3' },
      { key: 'seal:offering', price: '4' },
      { key: 'inf:encore', price: '9' },
    ];
    items.forEach((item, i) => {
      const sx = SLOT.x + (i % 2) * SLOT.dx;
      const sy = SLOT.y + (i > 1 ? SLOT.dy : 0);
      const nameX = W / 2 + sx * H;
      const nameY = (sy - 0.009) * H;
      const nameH = 0.0182 * H * DATA.name[item.key][2];
      drawNameTemplate(img, item.key, nameX, nameY, Math.max(12, nameH), [240, 234, 224], [20, 18, 16]);
      const px = W / 2 + (sx + 0.21) * H;
      const py = (sy + 0.145) * H;
      drawDigitString(img, item.price, px, py, Math.round(0.016 * H), [245, 240, 230], [20, 18, 16]);
    });

    const reading = SGV.read(img, true);
    expect(reading.kind).toBe('shop');
    expect(reading.full).toBe(true);
    expect(reading.offers).toHaveLength(4);
    expect(reading.offers!.map((o) => o?.key)).toEqual([
      'inf:elite',
      'lager:5',
      'seal:offering',
      'inf:encore',
    ]);
    expect(reading.offers!.map((o) => o?.price)).toEqual([7, 3, 4, 9]);
    expect(reading.debug?.shopSlots).toHaveLength(4);
  });

  it('supports legacy { data } image buffers and throws clearly on missing pixel buffers', () => {
    const img = createCanvas(64, 64);
    const legacy = { w: img.w, h: img.h, data: img.d };
    const res = SGV.read(legacy, false);
    expect(res.kind).toBe('');
    expect(res.debug?.width).toBe(64);

    expect(() =>
      SGV.read({ w: 10, h: 10, d: undefined as unknown as Uint8ClampedArray })
    ).toThrow(/missing pixel buffer/i);
  });

  it('vision.worker replies with { id, res } on success and { id, res: { kind: "", err }, err } on failure', async () => {
    const posted: unknown[] = [];
    const mockSelf: {
      onmessage: ((e: MessageEvent) => void) | null;
      postMessage: (msg: unknown) => void;
    } = {
      onmessage: null,
      postMessage: (msg: unknown) => {
        posted.push(msg);
      },
    };
    const origSelf = (globalThis as Record<string, unknown>).self;
    (globalThis as Record<string, unknown>).self = mockSelf;
    try {
      await import('../../src/vision/vision.worker');
      expect(mockSelf.onmessage).toBeTypeOf('function');

      const blank = createCanvas(64, 64);
      mockSelf.onmessage!({
        data: { id: 1, img: blank, screen: false, frame: null },
      } as MessageEvent);
      expect(posted[0]).toMatchObject({ id: 1, res: { kind: '' } });

      mockSelf.onmessage!({
        data: { id: 2, img: { w: 10, h: 10, d: undefined }, screen: false, frame: null },
      } as MessageEvent);
      expect(posted[1]).toMatchObject({
        id: 2,
        res: { kind: '', err: expect.stringMatching(/missing pixel buffer/i) },
        err: expect.stringMatching(/missing pixel buffer/i),
      });
    } finally {
      if (origSelf === undefined) delete (globalThis as Record<string, unknown>).self;
      else (globalThis as Record<string, unknown>).self = origSelf;
    }
  });
});
