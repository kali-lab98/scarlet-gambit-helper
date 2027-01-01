import { describe, expect, it } from 'vitest';
import { SG } from '../../src/engine';
import { createNewGame } from '../../src/sync/state';
import { idsOf, maskOf } from '../../src/sync/reducer';
import type { ShopResult, SolveResult, VisionReading } from '../../src/sync/types';
import {
  buildOverlayPayload,
  unmapBoxToClientNorm,
  type StitchMeta,
} from '../../src/ui/overlay-mapper';
import { parseBinaryFrame } from '../../src/ui/native-bridge';
import { SGV } from '../../src/vision';
import { DATA } from '../../src/vision/templates';
import type { PixelImage } from '../../src/vision/types';

function makeBinaryFrame(header: Record<string, unknown>, rgba: Uint8ClampedArray): ArrayBuffer {
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf-8');
  const buf = new ArrayBuffer(4 + headerBytes.byteLength + rgba.byteLength);
  const view = new DataView(buf);
  view.setUint32(0, headerBytes.byteLength, true);
  new Uint8Array(buf, 4, headerBytes.byteLength).set(headerBytes);
  new Uint8Array(buf, 4 + headerBytes.byteLength, rgba.byteLength).set(rgba);
  return buf;
}

describe('unmapBoxToClientNorm', () => {
  it('normalizes boxes directly on standard 16:9 captures (stitch null or wide=false)', () => {
    const norm = unmapBoxToClientNorm({ x: 192, y: 540, w: 192, h: 270 }, null, 1920, 1080);
    expect(norm.x).toBeCloseTo(0.1, 5);
    expect(norm.y).toBeCloseTo(0.5, 5);
    expect(norm.w).toBeCloseTo(0.1, 5);
    expect(norm.h).toBeCloseTo(0.25, 5);

    const stitch16x9: StitchMeta = {
      wide: false,
      srcW: 2560,
      srcH: 1440,
      dstW: 2560,
      dstH: 1440,
      L: 720,
      M: 1901,
      R: 605,
      scale: 1,
    };
    const norm2 = unmapBoxToClientNorm({ x: 1280, y: 720, w: 256, h: 144 }, stitch16x9, 2560, 1440);
    expect(norm2.x).toBeCloseTo(0.5, 5);
    expect(norm2.y).toBeCloseTo(0.5, 5);
    expect(norm2.w).toBeCloseTo(0.1, 5);
    expect(norm2.h).toBeCloseTo(0.1, 5);
  });

  it('accurately inverts 3-strip ultrawide 21:9 (3440x1440) stitching across left, center, and right strips', () => {
    const stitch: StitchMeta = {
      wide: true,
      srcW: 3440,
      srcH: 1440,
      dstW: 3226,
      dstH: 1440,
      L: 720,
      M: 1901,
      R: 605,
      scale: 1.0,
    };

    // Left strip: x = 100 in dst -> 100 in src
    const left = unmapBoxToClientNorm({ x: 100, y: 144, w: 172, h: 144 }, stitch, stitch.dstW, stitch.dstH);
    expect(left.x).toBeCloseTo(100 / 3440, 5);
    expect(left.y).toBeCloseTo(0.1, 5);
    expect(left.w).toBeCloseTo(172 / 3440, 5);
    expect(left.h).toBeCloseTo(0.1, 5);

    // Center strip: center of stitched canvas (L + M/2 = 1670.5) maps exactly to srcW/2 = 1720 (0.5)
    const center = unmapBoxToClientNorm(
      { x: stitch.L + stitch.M / 2 - 50, y: 1000, w: 100, h: 200 },
      stitch,
      stitch.dstW,
      stitch.dstH
    );
    expect(center.x + center.w / 2).toBeCloseTo(0.5, 5);
    expect(center.w).toBeCloseTo(100 / 3440, 5);

    // Right strip: x = L + M + 100 -> srcW - R + 100 = 3440 - 605 + 100 = 2935
    const right = unmapBoxToClientNorm(
      { x: stitch.L + stitch.M + 100, y: 200, w: 200, h: 100 },
      stitch,
      stitch.dstW,
      stitch.dstH
    );
    expect(right.x).toBeCloseTo(2935 / 3440, 5);
    expect(right.w).toBeCloseTo(200 / 3440, 5);
  });

  it('clamps out-of-bounds boxes cleanly to [0, 1]', () => {
    const norm = unmapBoxToClientNorm({ x: -50, y: 1000, w: 300, h: 200 }, null, 1920, 1080);
    expect(norm.x).toBe(0);
    expect(norm.y).toBeCloseTo(1000 / 1080, 5);
    expect(norm.x + norm.w).toBeLessThanOrEqual(1);
    expect(norm.y + norm.h).toBeLessThanOrEqual(1);
  });
});

describe('buildOverlayPayload', () => {
  it('builds hand PLAY payload with rank-order badges, cardBox coordinates, Sacrifice/Delight subBadges, and Informant order tip', () => {
    const G = createNewGame('red', 0);
    G.round = 4;
    G.target = 2400;
    G.score = 1200;
    G.plays = 2;
    G.discards = 3;
    // Deliberately put multiplying Informant BEFORE additive Informant to trigger orderTip!
    G.infs = [
      { key: 'austerity', v: [0.3], cur: [2.0], emo: '' },
      { key: 'pair', v: [8], cur: [], emo: '' },
    ];

    const find = (r: number, s: number) => G.deck.find((c) => c.r === r && c.s === s)!;
    const kRose = find(13, 0);
    kRose.ins = 'sacrifice';
    kRose.visualIndex = 2; // rightmost visually
    kRose.vSure = true;

    const kMoon = find(13, 3);
    kMoon.emo = 'delight';
    kMoon.visualIndex = 0; // leftmost visually
    kMoon.vSure = true;

    const seven = find(7, 1);
    seven.visualIndex = 1;
    seven.vSure = true;

    G.hand = [kMoon.id, seven.id, kRose.id];
    G.visualOrder = [kMoon.id, seven.id, kRose.id];

    const pairMask = maskOf(G, [kRose.id, kMoon.id], SG);
    const advice: SolveResult = {
      plays: [{ mask: pairMask, score: 2280, type: 1, scoring: pairMask, n: 2 }],
      options: [{ kind: 'play', mask: pairMask, score: 2280, type: 1, win: 0.92, sure: false }],
      sims: 100,
    };

    const lastReading: VisionReading = {
      kind: 'hand',
      full: true,
      cards: [
        { r: 13, s: 3, sure: true, up: false, ins: '', visualIndex: 0, x: 400 },
        { r: 7, s: 1, sure: true, up: false, ins: '', visualIndex: 1, x: 540 },
        { r: 13, s: 0, sure: true, up: false, ins: 'sacrifice', visualIndex: 2, x: 680 },
      ],
      debug: {
        width: 1920,
        height: 1080,
        frame: null,
        cards: [
          {
            box: { x: 410, y: 800, w: 18, h: 26 },
            cardBox: { x: 400, y: 790, w: 120, h: 176 },
            label: 'K M',
            sure: true,
            score: 0.95,
            margin: 0.3,
            sc: 0.95,
            ins: '',
            up: false,
            visualIndex: 0,
          },
          {
            box: { x: 550, y: 800, w: 18, h: 26 },
            cardBox: { x: 540, y: 790, w: 120, h: 176 },
            label: '7 F',
            sure: true,
            score: 0.94,
            margin: 0.3,
            sc: 0.94,
            ins: '',
            up: false,
            visualIndex: 1,
          },
          {
            box: { x: 690, y: 800, w: 18, h: 26 },
            cardBox: { x: 680, y: 790, w: 120, h: 176 },
            label: 'K R',
            sure: true,
            score: 0.96,
            margin: 0.3,
            sc: 0.96,
            ins: 'sacrifice',
            up: false,
            visualIndex: 2,
          },
        ],
        hudRois: [],
        shopSlots: [],
        sidebarSlots: [],
        timingMs: 5,
      },
    };

    const payload = buildOverlayPayload({
      G,
      advice,
      shopRes: null,
      sel: idsOf(G, pairMask, SG),
      lastReading,
      stitch: null,
      SG,
      inShopMode: false,
    });

    expect(payload.phase).toBe('hand');
    expect(payload.hud?.action).toBe('play');
    expect(payload.hud?.headline).toBe('PLAY One Pair · 2,280');
    expect(payload.hud?.subline).toContain('Round 4');
    expect(payload.hud?.subline).toContain('1,200 / 2,400');
    expect(payload.hud?.subline).toContain('92% win');
    expect(payload.hud?.tip).toContain('Move ×Int Informants to bottom');

    expect(payload.cards).toHaveLength(2);
    // Ranked order (byRank: K Moon s=3 vs K Rose s=0 -> s=3 sorts first in SG.byRank!)
    expect(payload.cards[0].badge).toBe('PLAY #1');
    expect(payload.cards[1].badge).toBe('PLAY #2');
    const roseHighlight = payload.cards.find((c) => c.label.includes('Rose'))!;
    const moonHighlight = payload.cards.find((c) => c.label.includes('Moon'))!;
    expect(roseHighlight.subBadge).toBe('×2!');
    expect(roseHighlight.x).toBeCloseTo(680 / 1920, 4);
    expect(roseHighlight.w).toBeCloseTo(120 / 1920, 4);
    expect(moonHighlight.subBadge).toBe('×1.5');
    expect(moonHighlight.x).toBeCloseTo(400 / 1920, 4);
  });

  it('builds hand DISCARD payload with DISCARD badges and low-confidence ? subBadge', () => {
    const G = createNewGame('red', 0);
    G.target = 1000;
    const c1 = G.deck.find((c) => c.r === 2 && c.s === 0)!;
    const c2 = G.deck.find((c) => c.r === 3 && c.s === 1)!;
    c1.visualIndex = 0;
    c1.vSure = false;
    c2.visualIndex = 1;
    c2.vSure = true;
    G.hand = [c1.id, c2.id];
    const mask = maskOf(G, [c1.id, c2.id], SG);

    const advice: SolveResult = {
      plays: [],
      options: [{ kind: 'discard', mask, win: 0.84 }],
      sims: 50,
    };
    const lastReading: VisionReading = {
      kind: 'hand',
      full: true,
      cards: [
        { r: 2, s: 0, sure: false, up: false, ins: '', visualIndex: 0, x: 300 },
        { r: 3, s: 1, sure: true, up: false, ins: '', visualIndex: 1, x: 430 },
      ],
      debug: {
        width: 1920,
        height: 1080,
        frame: null,
        cards: [
          {
            box: { x: 310, y: 800, w: 16, h: 24 },
            cardBox: { x: 300, y: 790, w: 118, h: 174 },
            label: '2 R',
            sure: false,
            score: 0.55,
            margin: 0.08,
            sc: 0.8,
            ins: '',
            up: false,
            visualIndex: 0,
          },
          {
            box: { x: 440, y: 800, w: 16, h: 24 },
            cardBox: { x: 430, y: 790, w: 118, h: 174 },
            label: '3 F',
            sure: true,
            score: 0.94,
            margin: 0.28,
            sc: 0.95,
            ins: '',
            up: false,
            visualIndex: 1,
          },
        ],
        hudRois: [],
        shopSlots: [],
        sidebarSlots: [],
        timingMs: 4,
      },
    };

    const payload = buildOverlayPayload({
      G,
      advice,
      shopRes: null,
      sel: idsOf(G, mask, SG),
      lastReading,
      stitch: null,
      SG,
      inShopMode: false,
    });

    expect(payload.hud?.action).toBe('discard');
    expect(payload.hud?.headline).toBe('DISCARD 2 cards · 84% win');
    expect(payload.hud?.warning).toContain('low-confidence');
    expect(payload.cards.every((c) => c.role === 'discard' && c.badge === 'DISCARD')).toBe(true);
    const lowConf = payload.cards.find((c) => !c.sure)!;
    expect(lowConf.subBadge).toBe('?');
  });

  it('builds SHOP payload mapping recommended buy/swap offers onto detected shopSlots', () => {
    const G = createNewGame('red', 0);
    G.round = 3;
    G.score = 400;
    G.target = 300;
    G.money = 14;
    G.offers = [
      { kind: 'inf', key: 'solitary', price: 8, v: [4], cur: [5], emo: '' },
      { kind: 'lager', key: 5, price: 3 },
    ];
    const shopRes: ShopResult = {
      base: { ids: [], drop: null, cost: 0, next: 0.72, cleared: 3.1, gain: 0, strength: 1500, sims: 50 },
      best: { ids: [0], drop: null, cost: 8, next: 0.95, cleared: 4.5, gain: 0.23, strength: 3200, sims: 50 },
      trimmed: false,
      singles: {},
      horizon: 5,
      ms: 20,
    };
    const lastReading: VisionReading = {
      kind: 'shop',
      full: true,
      offers: [
        { key: 'inf:solitary', price: 8 },
        { key: 'lager:5', price: 3 },
      ],
      debug: {
        width: 1920,
        height: 1080,
        frame: null,
        cards: [],
        hudRois: [],
        shopSlots: [
          { index: 0, box: { x: 600, y: 300, w: 260, h: 200 }, key: 'inf:solitary', price: 8 },
          { index: 1, box: { x: 1140, y: 300, w: 260, h: 200 }, key: 'lager:5', price: 3 },
        ],
        sidebarSlots: [],
        timingMs: 6,
      },
    };

    const payload = buildOverlayPayload({
      G,
      advice: null,
      shopRes,
      sel: [],
      lastReading,
      stitch: null,
      SG,
      inShopMode: true,
    });

    expect(payload.phase).toBe('shop');
    expect(payload.hud?.action).toBe('buy');
    expect(payload.hud?.headline).toBe('BUY Solitary Crown ($8)');
    expect(payload.shopSlots).toHaveLength(1);
    expect(payload.shopSlots[0]).toMatchObject({
      role: 'buy',
      badge: 'BUY · $8',
      label: 'Solitary Crown',
    });
    expect(payload.shopSlots[0].x).toBeCloseTo(600 / 1920, 4);
    expect(payload.shopSlots[0].y).toBeCloseTo(300 / 1080, 4);

    // Skip shop case
    const skipPayload = buildOverlayPayload({
      G,
      advice: null,
      shopRes: { ...shopRes, best: { ...shopRes.base } },
      sel: [],
      lastReading,
      stitch: null,
      SG,
      inShopMode: true,
    });
    expect(skipPayload.hud?.headline).toBe('Skip Shop · Save Info');
    expect(skipPayload.shopSlots).toHaveLength(0);
  });

  it('shows Waiting for cards (X/Y) and readWarning instead of Working it out when hand is incomplete and idle', () => {
    const G = createNewGame('alf', 3);
    G.round = 8;
    G.target = 5250;
    G.score = 1360;
    G.plays = 2;
    G.discards = 3;
    G.hand = [0, 1, 2, 3]; // only 4 of 8 cards synced

    const waiting = buildOverlayPayload({
      G,
      advice: null,
      shopRes: null,
      sel: [],
      lastReading: null,
      stitch: null,
      SG,
      inShopMode: false,
      thinking: false,
      forced: false,
      readWarning: 'Watching, but one of your cards is hard to read. Check your hand.',
    });
    expect(waiting.hud?.action).toBe('wait');
    expect(waiting.hud?.headline).toBe('Waiting for cards (4/8)');
    expect(waiting.hud?.warning).toBe('Watching, but one of your cards is hard to read. Check your hand.');

    // While actively solving a full hand (or forced partial hand), headline stays "Working it out…"
    const solving = buildOverlayPayload({
      G,
      advice: null,
      shopRes: null,
      sel: [],
      lastReading: null,
      stitch: null,
      SG,
      inShopMode: false,
      thinking: true,
      forced: true,
    });
    expect(solving.hud?.headline).toBe('Working it out…');
  });

  it('surfaces Drag cards left-to-right tip on overlay HUD when reordering Sacrifice cards boosts score', () => {
    const G = createNewGame('alf', 3);
    G.round = 8;
    G.target = 5250;
    G.plays = 3;
    G.discards = 3;
    G.levels = [1, 1, 3, 1, 4, 2, 1, 1, 1];
    G.infs = [
      { key: 'frost', v: [3], cur: [], emo: '' },
      { key: 'gemini', v: [50], cur: [], emo: '' },
    ];
    const find = (r: number, s: number) => G.deck.find((c) => c.r === r && c.s === s)!;
    const jS = find(11, 2);
    const jF = find(11, 1);
    jF.ins = 'sacrifice';
    const tS = find(10, 2);
    const tF = find(10, 1);
    tF.ins = 'sacrifice';
    G.hand = [jS.id, jF.id, tS.id, tF.id];
    G.visualOrder = [jS.id, jF.id, tS.id, tF.id]; // rank order -> 7,140

    const mask = maskOf(G, G.hand, SG);
    const advice: SolveResult = {
      plays: [{ mask, score: 7140, type: 2, scoring: mask, n: 4 }],
      options: [{ kind: 'play', mask, score: 7140, type: 2, win: 1, sure: true }],
      sims: 1,
    };
    const payload = buildOverlayPayload({
      G,
      advice,
      shopRes: null,
      sel: G.hand.slice(),
      lastReading: null,
      stitch: null,
      SG,
      inShopMode: false,
    });
    expect(payload.hud?.tip).toContain('Drag cards left-to-right');
    expect(payload.hud?.tip).toContain('7,140 → 8,160');
  });
});

describe('VisionDebugCard.cardBox & NativeBridge binary frame parser', () => {
  it('attaches full physical cardBox alongside unchanged glyph box in SGV.read()', () => {
    const W = 1920;
    const H = 1080;
    const d = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      d[i * 4] = 20;
      d[i * 4 + 1] = 18;
      d[i * 4 + 2] = 16;
      d[i * 4 + 3] = 255;
    }
    const img: PixelImage = { w: W, h: H, d, data: d };
    const cardH = 176;
    const wd = Math.round(0.656 * cardH);
    const x0 = 900;
    const top = Math.round(0.735 * H);

    // Paint white card
    for (let y = top; y < top + cardH; y++) {
      for (let x = x0; x < x0 + wd; x++) {
        const p = (y * W + x) * 4;
        d[p] = 232;
        d[p + 1] = 232;
        d[p + 2] = 232;
      }
    }
    // Draw Ace glyph & Rose pip
    const rankEntry = DATA.rank['14'];
    const gh = Math.round(cardH * 0.145);
    const gw = Math.round(gh * rankEntry[0]);
    const rx = Math.round(x0 + 0.115 * cardH - gw / 2);
    const ry = Math.round(top + cardH * 0.05);
    for (let y = 0; y < gh; y++) {
      const sy = Math.floor((y / gh) * 20);
      for (let x = 0; x < gw; x++) {
        const sx = Math.floor((x / gw) * 14);
        const a = parseInt(rankEntry[1][sy * 14 + sx], 36) / 35;
        if (a <= 0.1) continue;
        const p = ((ry + y) * W + (rx + x)) * 4;
        const v = Math.round(232 * (1 - a) + 25 * a);
        d[p] = v;
        d[p + 1] = v;
        d[p + 2] = v;
      }
    }
    for (let y = ry + gh + 5; y < ry + gh + 22; y++) {
      for (let x = rx; x < rx + 16; x++) {
        const p = (y * W + x) * 4;
        d[p] = 195;
        d[p + 1] = 35;
        d[p + 2] = 55;
      }
    }

    const res = SGV.read(img, true);
    expect(res.kind).toBe('hand');
    expect(res.debug?.cards).toHaveLength(1);
    const dc = res.debug!.cards[0];
    expect(dc.cardBox).toBeDefined();
    expect(dc.cardBox!.h).toBeGreaterThanOrEqual(cardH - 4);
    expect(dc.cardBox!.w).toBeCloseTo(Math.round(dc.cardBox!.h * 0.68), 0);
    expect(dc.cardBox!.x).toBeLessThanOrEqual(dc.box.x);
    expect(dc.cardBox!.y).toBeLessThanOrEqual(dc.box.y);
  });

  it('parses Phase 4 binary RGBA frames cleanly with zero corruption', () => {
    const rgba = new Uint8ClampedArray([255, 10, 20, 255, 0, 128, 255, 255, 12, 34, 56, 255, 90, 80, 70, 255]);
    const buf = makeBinaryFrame(
      {
        type: 'frame',
        seq: 7,
        width: 2,
        height: 2,
        frame: { k: 2, c: 1, l: 0, r: 2, y: 0, full: true },
        stitch: null,
        clientRect: { left: 100, top: 50, width: 1920, height: 1080 },
        backend: 'wgc',
        captureMs: 2.4,
        dirtyRois: ['hand'],
        ts: 1735400000000,
      },
      rgba
    );

    const parsed = parseBinaryFrame(buf);
    expect(parsed).not.toBeNull();
    expect(parsed!.header.seq).toBe(7);
    expect(parsed!.header.width).toBe(2);
    expect(parsed!.header.height).toBe(2);
    expect(parsed!.header.backend).toBe('wgc');
    expect(parsed!.header.clientRect?.width).toBe(1920);
    expect(Array.from(parsed!.rgba)).toEqual(Array.from(rgba));
  });
});
