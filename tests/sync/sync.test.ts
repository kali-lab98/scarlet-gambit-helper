import { describe, expect, it } from 'vitest';
import { SG } from '../../src/engine';
import {
  MAX_HAND_SIZE,
  MIN_HAND_SIZE,
  advanceRound,
  applyFix,
  autoFix,
  clampHandSize,
  dismissNotice,
  engineStateOf,
  fixText,
  makeOffer,
  performAction,
  processLiveReading,
  processStaticReading,
  saleOf,
  shopStateOf,
  startNewGame,
  whoSold,
} from '../../src/sync/reducer';
import {
  MAX_UNDO,
  createNewGame,
  createSyncRuntime,
  defaultCalibration,
  loadCalibration,
  loadState,
  loadUndoStack,
  maxInfOf,
  popUndo,
  pushUndo,
  saveCalibration,
  saveState,
} from '../../src/sync/state';
import type { VisionCard, VisionReading } from '../../src/sync/types';

function makeCard(
  r: number,
  s: number,
  visualIndex: number,
  opts: Partial<VisionCard> = {}
): VisionCard {
  return {
    r,
    s,
    sure: true,
    up: false,
    ins: '',
    visualIndex,
    x: 100 + visualIndex * 90,
    score: 0.94,
    margin: 0.25,
    ...opts,
  };
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

const SAMPLE_HAND: VisionCard[] = [
  makeCard(13, 0, 0), // K Rose
  makeCard(11, 0, 1), // J Rose
  makeCard(9, 0, 2),  // 9 Rose
  makeCard(7, 0, 3),  // 7 Rose
  makeCard(5, 0, 4),  // 5 Rose
  makeCard(3, 1, 5),  // 3 Feather
  makeCard(4, 2, 6),  // 4 Snowflake
  makeCard(2, 3, 7),  // 2 Moon
];

describe('Sync debouncing & frame stability', () => {
  it('requires 2 identical frames for a full hand before syncing', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    const frame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: SAMPLE_HAND,
      holes: 0,
      num: { round: 1, of: 6, plays: 4, discards: 4, handSize: 8, target: 120, score: 0, money: 15, left: 44 },
    };

    const r1 = processLiveReading(G0, rt0, frame, SG);
    expect(r1.changed).toBe(false);
    expect(r1.state.hand).toHaveLength(0);

    const r2 = processLiveReading(r1.state, r1.runtime, frame, SG);
    expect(r2.changed).toBe(true);
    expect(r2.synced).toBe('hand');
    expect(r2.state.hand).toHaveLength(8);
    expect(r2.runtime.phase).toBe('HAND_STABLE');
  });

  it('requires 3 identical frames for Table Service (shop)', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    G0.score = 120;
    const shopFrame: VisionReading = {
      kind: 'shop',
      full: true,
      offers: [
        { key: 'lager:5', price: 3 },
        { key: 'inf:horned', price: 5 },
      ],
      num: { money: 19, reroll: 4 },
    };

    const s1 = processLiveReading(G0, rt0, shopFrame, SG);
    expect(s1.changed).toBe(false);
    const s2 = processLiveReading(s1.state, s1.runtime, shopFrame, SG);
    expect(s2.changed).toBe(false);
    const s3 = processLiveReading(s2.state, s2.runtime, shopFrame, SG);
    expect(s3.changed).toBe(true);
    expect(s3.synced).toBe('shop');
    expect(s3.openShop).toBe(true);
    expect(s3.state.offers).toHaveLength(2);
    expect(s3.runtime.phase).toBe('SHOP');
  });

  it('requires 8 identical frames for a partial hand (< handSize)', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    const partialFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: SAMPLE_HAND.slice(0, 5),
      holes: 0,
      num: { round: 1, plays: 4, discards: 4, handSize: 8, target: 120, score: 0, money: 15 },
    };

    let state = G0;
    let rt = rt0;
    for (let i = 1; i <= 7; i++) {
      const out = processLiveReading(state, rt, partialFrame, SG);
      expect(out.changed).toBe(false);
      state = out.state;
      rt = out.runtime;
    }
    const out8 = processLiveReading(state, rt, partialFrame, SG);
    expect(out8.changed).toBe(true);
    expect(out8.state.hand).toHaveLength(5);
  });

  it('waits until animated score holds steady (>2 frames) before syncing score', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    const handFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: SAMPLE_HAND,
      holes: 0,
      num: { round: 1, plays: 4, discards: 4, handSize: 8, target: 1000, score: 0, money: 15, left: 44 },
    };
    let out = processLiveReading(G0, rt0, handFrame, SG);
    out = processLiveReading(out.state, out.runtime, handFrame, SG);
    expect(out.state.hand).toHaveLength(8);

    // Raise 5 Rose cards, then play them with new cards dealt while score is still animating
    const raisedFrame: VisionReading = {
      ...handFrame,
      cards: SAMPLE_HAND.map((c, i) => ({ ...c, up: i < 5 })),
    };
    out = processLiveReading(out.state, out.runtime, raisedFrame, SG);
    expect(out.runtime.upIds).toHaveLength(5);

    const newCards: VisionCard[] = [
      makeCard(14, 1, 0),
      makeCard(12, 1, 1),
      makeCard(10, 1, 2),
      makeCard(8, 2, 3),
      makeCard(6, 3, 4),
      makeCard(3, 1, 5),
      makeCard(4, 2, 6),
      makeCard(2, 3, 7),
    ];
    // Frame 1 after play: score mid-animation (250)
    out = processLiveReading(
      out.state,
      out.runtime,
      {
        kind: 'hand',
        full: true,
        cards: newCards,
        holes: 0,
        num: { round: 1, plays: 3, discards: 4, handSize: 8, target: 1000, score: 250, money: 15, left: 39 },
      },
      SG
    );
    // Frame 2 after play: score still animating (400), hand signature matches -> play recorded with predicted score
    out = processLiveReading(
      out.state,
      out.runtime,
      {
        kind: 'hand',
        full: true,
        cards: newCards,
        holes: 0,
        num: { round: 1, plays: 3, discards: 4, handSize: 8, target: 1000, score: 400, money: 15, left: 39 },
      },
      SG
    );
    expect(out.changed).toBe(true);
    expect(out.state.plays).toBe(3);

    // Now final score 520 settles across 3 identical ticks (still.n = 1, 2, 3 -> >2)
    const settledFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: newCards,
      holes: 0,
      num: { round: 1, plays: 3, discards: 4, handSize: 8, target: 1000, score: 520, money: 15, left: 39 },
    };
    out = processLiveReading(out.state, out.runtime, settledFrame, SG);
    expect(out.synced).toBeNull();
    out = processLiveReading(out.state, out.runtime, settledFrame, SG);
    expect(out.synced).toBeNull();
    out = processLiveReading(out.state, out.runtime, settledFrame, SG);
    expect(out.synced).toBe('score');
    expect(out.state.score).toBe(520);
  });
});

describe('Full round flow: deal -> raise -> play -> win -> shop -> buy -> reroll -> swap', () => {
  it('reconciles a complete round and Table Service session end-to-end', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);

    // 1. Deal 8 cards (2 frames)
    const dealFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: SAMPLE_HAND,
      holes: 0,
      num: { round: 1, of: 6, plays: 4, discards: 4, handSize: 8, target: 120, score: 0, money: 15, left: 44 },
    };
    let out = processLiveReading(G0, rt0, dealFrame, SG);
    out = processLiveReading(out.state, out.runtime, dealFrame, SG);
    expect(out.state.hand).toHaveLength(8);

    // 2. Raise the 5 Rose cards (Flush: 50+10+10+9+7+5=91 × 6 = 546 >= 120!)
    const raiseFrame: VisionReading = {
      ...dealFrame,
      cards: SAMPLE_HAND.map((c, i) => ({ ...c, up: i < 5 })),
    };
    out = processLiveReading(out.state, out.runtime, raiseFrame, SG);
    expect(out.runtime.upIds).toHaveLength(5);

    // 3. Shop opens directly after winning play (3 frames)
    const shopOpen: VisionReading = {
      kind: 'shop',
      full: true,
      offers: [
        { key: 'inf:horned', price: 8 },
        { key: 'lager:5', price: 3 },
      ],
      num: { money: 25, reroll: 4 },
    };
    out = processLiveReading(out.state, out.runtime, shopOpen, SG);
    out = processLiveReading(out.state, out.runtime, shopOpen, SG);
    out = processLiveReading(out.state, out.runtime, shopOpen, SG);
    expect(out.synced).toBe('shop');
    expect(out.state.score).toBeGreaterThanOrEqual(120);
    expect(out.state.money).toBe(25);
    expect(out.state.offers).toHaveLength(2);

    // 4. Buy Horned Crown (base price 8 -> money drops 25 -> 17, offer leaves)
    const afterBuy: VisionReading = {
      kind: 'shop',
      full: true,
      offers: [{ key: 'lager:5', price: 3 }],
      num: { money: 17, reroll: 4 },
    };
    out = processLiveReading(out.state, out.runtime, afterBuy, SG);
    out = processLiveReading(out.state, out.runtime, afterBuy, SG);
    out = processLiveReading(out.state, out.runtime, afterBuy, SG);
    expect(out.synced).toBe('shop');
    expect(out.state.infs.map((q) => q.key)).toContain('horned');
    expect(out.state.money).toBe(17);

    // 5. Reroll shop (reroll 4 -> 5, money 17 -> 13, fresh offers: Pair Crown with cunning = 3 + 3 = 6)
    const afterReroll: VisionReading = {
      kind: 'shop',
      full: true,
      offers: [
        { key: 'inf:pair', price: 6 },
        { key: 'seal:moonlight', price: 3 },
      ],
      num: { money: 13, reroll: 5 },
    };
    out = processLiveReading(out.state, out.runtime, afterReroll, SG);
    out = processLiveReading(out.state, out.runtime, afterReroll, SG);
    out = processLiveReading(out.state, out.runtime, afterReroll, SG);
    expect(out.state.reroll).toBe(5);
    expect(out.state.offers).toHaveLength(2);
    expect(out.state.money).toBe(13);

    // 6. Full-slot swap: fill remaining slots to maxInf=5, sell horned (sale=4) & buy pair+cunning (price=6 -> net spent = 2, money 13 -> 11)
    const stateFull = out.state;
    const rtFull = out.runtime;
    ['betrayal', 'austerity', 'frugality', 'elite'].forEach((k) => {
      const d = SG.INF[k];
      stateFull.infs.push({ key: k, v: d.v.map((x) => x[1]), cur: [], emo: '' });
    });
    expect(stateFull.infs).toHaveLength(5);
    rtFull.swapTip['pair'] = ['horned'];

    const afterSwap: VisionReading = {
      kind: 'shop',
      full: true,
      offers: [{ key: 'seal:moonlight', price: 3 }],
      num: { money: 11, reroll: 5 },
    };
    out = processLiveReading(stateFull, rtFull, afterSwap, SG);
    out = processLiveReading(out.state, out.runtime, afterSwap, SG);
    out = processLiveReading(out.state, out.runtime, afterSwap, SG);
    expect(out.state.infs.map((q) => q.key)).toContain('pair');
    expect(out.state.infs.map((q) => q.key)).not.toContain('horned');
    expect(out.state.infs).toHaveLength(5);
  });
});

describe('Sync bug fixes & resilience', () => {
  it('New game resets lastSig and runtime buffers so identical frames re-sync immediately', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    const frame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: SAMPLE_HAND,
      holes: 0,
      num: { round: 1, plays: 4, discards: 4, handSize: 8, target: 120, score: 0, money: 15 },
    };
    let out = processLiveReading(G0, rt0, frame, SG);
    out = processLiveReading(out.state, out.runtime, frame, SG);
    expect(out.runtime.lastSig).not.toBe('');

    const fresh = startNewGame('alf', 1);
    expect(fresh.runtime.lastSig).toBe('');
    expect(fresh.runtime.seenSig).toBe('');
    expect(fresh.runtime.upIds).toEqual([]);
    expect(fresh.runtime.phase).toBe('IDLE');

    const r1 = processLiveReading(fresh.state, fresh.runtime, frame, SG);
    const r2 = processLiveReading(r1.state, r1.runtime, frame, SG);
    expect(r2.changed).toBe(true);
    expect(r2.state.hand).toHaveLength(8);
  });

  it('dismissNotice (data-keep) removes notice, marks dirty, and persists cleanly', () => {
    const storage = makeMemoryStorage();
    const G = createNewGame('red', 0);
    G.notes.push({ msg: 'Test notice' });
    saveState(G, storage);

    const res = dismissNotice(G, 0);
    expect(res.dirty).toBe(true);
    expect(G.notes).toHaveLength(0);
    saveState(G, storage);

    const reloaded = loadState(SG, storage);
    expect(reloaded.notes).toHaveLength(0);
  });

  it('surfaces vision worker err cleanly in both live and static flows without corrupting state', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    const errReading: VisionReading = { kind: '', err: 'Canvas buffer detached' };

    const liveOut = processLiveReading(G0, rt0, errReading, SG);
    expect(liveOut.synced).toBe('error');
    expect(liveOut.changed).toBe(false);
    expect(liveOut.message?.kind).toBe('bad');
    expect(liveOut.message?.text).toContain('Canvas buffer detached');
    expect(liveOut.runtime.blind).toBe(0);
    expect(liveOut.runtime.lastVision?.err).toBe('Canvas buffer detached');

    const staticOut = processStaticReading(G0, rt0, errReading, SG);
    expect(staticOut.synced).toBe('error');
    expect(staticOut.message?.kind).toBe('bad');
    expect(staticOut.message?.text).toContain('Canvas buffer detached');
  });

  it('enforces consistent handSize bounds (1..14)', () => {
    expect(clampHandSize(0)).toBe(MIN_HAND_SIZE);
    expect(clampHandSize(20)).toBe(MAX_HAND_SIZE);
    expect(clampHandSize(13)).toBe(13);
  });

  it('persists bounded undo stack (up to MAX_UNDO=40) and calibration across reloads', () => {
    const storage = makeMemoryStorage();
    let hist = loadUndoStack(storage);
    const G = createNewGame('red', 0);
    for (let i = 0; i < MAX_UNDO + 10; i++) {
      G.score = i * 10;
      hist = pushUndo(hist, G, storage);
    }
    const reloadedHist = loadUndoStack(storage);
    expect(reloadedHist).toHaveLength(MAX_UNDO);

    const popped = popUndo(reloadedHist, storage);
    expect(popped.state?.score).toBe((MAX_UNDO + 9) * 10);
    expect(loadUndoStack(storage)).toHaveLength(MAX_UNDO - 1);

    const cal = { ...defaultCalibration(), enabled: true, crop: { x: 0.05, y: 0.1, w: 0.9, h: 0.8 }, handBandDy: -0.02, scaleAdj: 1.05 };
    saveCalibration(cal, storage);
    expect(loadCalibration(storage)).toEqual(cal);
  });
});

describe('Visual card order, sidebar reconciliation & sacrificeBroke diagnosis flow', () => {
  it('preserves left-to-right visualOrder and card confidence telemetry on hand sync', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    // Deliberately non-rank visual order: 2 Moon (#0), K Rose (#1), 5 Feather (#2)
    const cards: VisionCard[] = [
      makeCard(2, 3, 0, { score: 0.88, sure: true }),
      makeCard(13, 0, 1, { score: 0.96, sure: true }),
      makeCard(5, 1, 2, { score: 0.72, sure: true }),
    ];
    const out = processStaticReading(
      G0,
      rt0,
      {
        kind: 'hand',
        full: true,
        cards,
        holes: 0,
        num: { round: 1, plays: 4, discards: 4, handSize: 8, target: 120, score: 0, money: 15 },
        sidebar: [
          { index: 0, key: 'inf:horned', name: 'Horned Crown', emo: 'delight', dist: 0.3, gap: 0.4, box: { x: 0, y: 0, w: 50, h: 20 } },
        ],
      },
      SG
    );
    expect(out.changed).toBe(true);
    expect(out.state.visualOrder).toHaveLength(3);
    const orderedRanks = out.state.visualOrder!.map(
      (id) => out.state.deck.find((c) => c.id === id)!.r
    );
    expect(orderedRanks).toEqual([2, 13, 5]);
    const king = out.state.deck.find((c) => c.r === 13 && c.s === 0)!;
    expect(king.vSure).toBe(true);
    expect(king.vScore).toBeCloseTo(0.96);
    expect(king.visualIndex).toBe(1);
    // Sidebar Informant adopted cleanly when none existed
    expect(out.state.infs).toHaveLength(1);
    expect(out.state.infs[0].key).toBe('horned');
    expect(out.state.infs[0].emo).toBe('delight');

    // Manual Informant edits are never clobbered by subsequent sidebar reads
    out.state.infs[0].emo = 'cunning';
    out.state.infs[0].manual = true;
    const out2 = processStaticReading(
      out.state,
      out.runtime,
      {
        kind: 'hand',
        full: true,
        cards,
        holes: 0,
        num: { round: 1, plays: 4, discards: 4, handSize: 8, target: 120, score: 0, money: 15 },
        sidebar: [
          { index: 0, key: 'inf:horned', name: 'Horned Crown', emo: 'fear', dist: 0.3, gap: 0.4, box: { x: 0, y: 0, w: 50, h: 20 } },
        ],
      },
      SG
    );
    expect(out2.state.infs[0].emo).toBe('cunning');
  });

  it('produces sacrificeBroke diagnosis notice for the 8,274 vs 16,353 Flush and destroys the shattered card on applyFix', () => {
    const G = createNewGame('red', 0);
    const rt = createSyncRuntime();
    G.target = 20000;
    G.plays = 4;
    G.discards = 2;
    G.levels = [1, 2, 1, 1, 1, 2, 1, 1, 1];
    G.infs = [
      { key: 'elite', v: [30], cur: [], emo: '' },
      { key: 'pair', v: [8], cur: [], emo: '' },
      { key: 'privileged', v: [], cur: [], emo: 'cunning' },
      { key: 'encore', v: [1], cur: [], emo: '' },
      { key: 'chaoscrown', v: [8], cur: [], emo: 'delight' },
    ];

    const findCard = (r: number, s: number) => G.deck.find((c) => c.r === r && c.s === s)!;
    const kRose = findCard(13, 0);
    kRose.ins = 'sacrifice';
    const hand = [
      kRose,
      findCard(11, 0),
      findCard(5, 0),
      findCard(4, 0),
      findCard(3, 0),
    ];
    G.hand = hand.map((c) => c.id);

    const ok = performAction(G, rt, 'play', G.hand.slice(), 8274, SG);
    expect(ok).toBe(true);
    expect(G.score).toBe(8274);

    const diffIdx = G.notes.findIndex((q) => Boolean(q.diff));
    expect(diffIdx).toBeGreaterThanOrEqual(0);
    const diffNote = G.notes[diffIdx];
    expect(diffNote.fix && diffNote.fix.length).toBeGreaterThan(0);
    const sacIdx = diffNote.fix!.findIndex((f) => f.kind === 'sacrificeBroke');
    expect(sacIdx).toBeGreaterThanOrEqual(0);
    expect(fixText(G, diffNote.fix![sacIdx], diffNote, SG)).toContain('shattered');

    // Applying sacrificeBroke destroys K Rose and clears redundant { kill } prompt
    expect(applyFix(G, diffIdx, sacIdx, SG)).toBe(true);
    expect(G.deck.find((c) => c.id === kRose.id)).toBeUndefined();
    expect(G.notes.some((q) => q.kill === kRose.id)).toBe(false);
  });
});

describe('Advancing to next round from Table Service', () => {
  it('advances cleanly from Table Service to Round 3 even when prior rt.still score is high and N.round/N.score are unread', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 6); // VII Candlelit Dais
    G0.round = 2;
    G0.target = 225;
    G0.score = 1852;
    G0.plays = 3;
    G0.discards = 3;
    G0.used = 1;
    G0.gone = [0, 1, 2, 3, 4];
    G0.hand = [5, 6, 7];
    // Simulate stale high score left over from Round 2
    rt0.still = { v: 1852, n: 10 };
    rt0.liveScore = 1852;

    // 1. Table Service opens with 1 item (Decay) for 3 frames -> enters SHOP phase & clears stale score
    const shopFrame: VisionReading = {
      kind: 'shop',
      full: true,
      offers: [{ key: 'seal:decay', price: 3 }, null, null, null],
      num: { money: 15, reroll: 4 },
    };
    let G = G0;
    let rt = rt0;
    for (let i = 0; i < 3; i++) {
      const out = processLiveReading(G, rt, shopFrame, SG);
      G = out.state;
      rt = out.runtime;
    }
    expect(rt.phase).toBe('SHOP');
    expect(rt.still.v).toBeNull();
    expect(rt.liveScore).toBeNull();

    // 2. Player clicks Next Round in game -> Round 3 deals 8 cards, but OCR misses round & score
    const r3Cards: VisionCard[] = [
      makeCard(14, 3, 0),
      makeCard(13, 3, 1),
      makeCard(11, 2, 2),
      makeCard(10, 1, 3),
      makeCard(9, 0, 4),
      makeCard(7, 1, 5),
      makeCard(5, 0, 6),
      makeCard(3, 2, 7),
    ];
    const r3Frame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: r3Cards,
      holes: 0,
      num: { plays: 4, discards: 3, handSize: 8, target: 300, score: null, round: null, money: 15 },
    };

    let out = processLiveReading(G, rt, r3Frame, SG);
    expect(out.synced).toBeNull(); // frame 1 debouncing
    out = processLiveReading(out.state, out.runtime, r3Frame, SG);
    expect(out.synced).toBe('hand');
    expect(out.changed).toBe(true);
    expect(out.state.round).toBe(3);
    expect(out.state.score).toBe(0);
    expect(out.state.target).toBe(300);
    expect(out.state.hand).toHaveLength(8);
    expect(out.runtime.phase).toBe('HAND_STABLE');
  });

  it('advances from Table Service with a partial hand (e.g. Chaos card hidden) after 8-frame debounce without latching lastSig', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    G0.round = 2;
    G0.target = 225;
    G0.score = 600;
    G0.used = 1;
    G0.gone = [0, 1, 2, 3, 4];
    rt0.phase = 'SHOP';

    const partialR3: VisionReading = {
      kind: 'hand',
      full: true,
      cards: [
        makeCard(14, 3, 0),
        makeCard(13, 3, 1),
        makeCard(11, 2, 2),
        makeCard(10, 1, 3),
        makeCard(9, 0, 4),
        makeCard(7, 1, 5),
        makeCard(5, 0, 6),
      ], // 7 of 8 cards (e.g. 1 Chaos card)
      holes: 0,
      num: { round: 3, plays: 4, discards: 4, handSize: 8, target: 300, score: 0 },
    };

    let G = G0;
    let rt = rt0;
    let lastOut = processLiveReading(G, rt, partialR3, SG);
    for (let i = 1; i < 8; i++) {
      lastOut = processLiveReading(lastOut.state, lastOut.runtime, partialR3, SG);
    }
    expect(lastOut.synced).toBe('hand');
    expect(lastOut.state.round).toBe(3);
    expect(lastOut.state.hand).toHaveLength(7);
  });

  it('manual advanceRound resets round-scoped runtime buffers without re-importing an open shop', () => {
    const { state: G, runtime: rt } = startNewGame('red', 0);
    G.round = 2;
    G.target = 225;
    G.score = 1852;
    rt.still = { v: 1852, n: 8 };
    rt.liveScore = 1852;
    rt.lastSig = 'shop:seal:decay:3|15|4';

    advanceRound(G, rt, SG);
    expect(G.round).toBe(3);
    expect(G.score).toBe(0);
    expect(rt.still.v).toBeNull();
    expect(rt.liveScore).toBeNull();
    // Keeps shop: lastSig so staying on the shop screen for a moment won't re-populate Round 3 offers
    expect(rt.lastSig).toBe('shop:seal:decay:3|15|4');

    // If lastSig was a hand signature, advanceRound clears it so the new round's hand can be read immediately
    rt.lastSig = 'hand:14.3';
    advanceRound(G, rt, SG);
    expect(G.round).toBe(4);
    expect(rt.lastSig).toBe('');
  });

  it('preserves rt.liveScore across shop open to reconcile winning play (9,372 vs 8,844) and auto-fix Solitary Crown, then clears stale score', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 6);
    G0.round = 5;
    G0.target = 3500;
    G0.plays = 4;
    G0.discards = 3;
    G0.levels = [1, 2, 1, 1, 1, 1, 1, 1, 1];
    G0.infs = [
      { key: 'pair', v: [8], cur: [], emo: '' },
      { key: 'duality', v: [15], cur: [], emo: '' },
      { key: 'solitary', v: [4], cur: [13], emo: '' }, // off by -4 vs in-game 17 (will grow +12 -> 25 vs 29)
      { key: 'cornered', v: [15], cur: [], emo: 'delight' },
      { key: 'austerity', v: [0.3], cur: [1.6], emo: '' },
    ];
    const find = (r: number, s: number) => G0.deck.find((c) => c.r === r && c.s === s)!;
    const played = [find(10, 3), find(7, 3), find(5, 3), find(13, 1), find(5, 1)];
    const kept = [find(3, 0), find(4, 1), find(2, 1)];
    const allCards = played.concat(kept);

    // 1. Initial Round 5 deal (2 frames at score 0) establishes hand & lastSig
    const dealFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: allCards.map((c, idx) => makeCard(c.r, c.s, idx, { up: false })),
      holes: 0,
      num: { round: 5, plays: 4, discards: 3, handSize: 8, target: 3500, score: 0 },
    };
    let G = G0;
    let rt = rt0;
    for (let i = 0; i < 2; i++) {
      const out = processLiveReading(G, rt, dealFrame, SG);
      G = out.state;
      rt = out.runtime;
    }
    expect(G.hand).toHaveLength(8);

    // 2. Player raises the 5 cards and plays -> score lands on 9,372 (2 frames before shop opens)
    const scoringFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: played.map((c, idx) => makeCard(c.r, c.s, idx, { up: true })).concat(
        kept.map((c, idx) => makeCard(c.r, c.s, idx + 5, { up: false }))
      ),
      holes: 0,
      num: { round: 5, plays: 4, discards: 3, handSize: 8, target: 3500, score: 9372 },
    };
    for (let i = 0; i < 2; i++) {
      const out = processLiveReading(G, rt, scoringFrame, SG);
      G = out.state;
      rt = out.runtime;
    }
    expect(rt.liveScore).toBe(9372);
    expect(rt.upIds).toHaveLength(5);

    // 3. Table Service opens for 3 frames -> must NOT wipe rt.liveScore before syncShop consumes it!
    const shopFrame: VisionReading = {
      kind: 'shop',
      full: true,
      offers: [{ key: 'seal:decay', price: 3 }, null, null, null],
      num: { money: 15, reroll: 4 },
    };
    let out = processLiveReading(G, rt, shopFrame, SG);
    out = processLiveReading(out.state, out.runtime, shopFrame, SG);
    out = processLiveReading(out.state, out.runtime, shopFrame, SG);

    // Reconciled with actual 9,372 (not predicted 8,844) and auto-fixed Solitary Crown 25 -> 29
    expect(out.synced).toBe('shop');
    expect(out.state.score).toBe(9372);
    expect(out.state.infs[2].cur[0]).toBe(29);
    // Austerity onRoundEnd (+0.3x with 3 discards remaining) updates immediately on win (1.6 -> 1.9)
    expect(out.state.infs[4].cur[0]).toBe(1.9);
    // And after syncShop completes, stale score buffers ARE cleared for Round 6
    expect(out.runtime.still.v).toBeNull();
    expect(out.runtime.liveScore).toBeNull();

    // Advancing to Round 6 must NOT double-apply Austerity (+0.3x stays 1.9, not 2.2)
    advanceRound(out.state, out.runtime, SG);
    expect(out.state.infs[4].cur[0]).toBe(1.9);
  });

  it('ignores 1-point float32 truncation drift (88,349 vs 88,350 with Austerity 3.1x) and updates Austerity to 3.4x on round win', () => {
    const { state: G, runtime: rt } = startNewGame('red', 6);
    G.round = 8;
    G.target = 30000;
    G.plays = 4;
    G.discards = 3;
    G.levels = [1, 2, 1, 1, 1, 1, 1, 1, 1];
    G.infs = [
      { key: 'solitary', v: [4], cur: [69], emo: '' },
      { key: 'thief', v: [], cur: [0], emo: 'fear' },
      { key: 'frugality', v: [25], cur: [], emo: '' },
      { key: 'cornered', v: [15], cur: [], emo: 'delight' },
      { key: 'austerity', v: [0.3], cur: [3.1], emo: '' },
    ];
    const find = (r: number, s: number) => G.deck.find((c) => c.r === r && c.s === s)!;
    const played = [find(12, 3), find(9, 0), find(12, 1), find(11, 1), find(10, 1)];
    G.hand = played.map((c) => c.id);

    const ok = performAction(G, rt, 'play', G.hand.slice(), 88349, SG);
    expect(ok).toBe(true);
    expect(G.score).toBe(88349);
    // No false score-mismatch notice for the 1-point float32 truncation (88,349 vs 88,350)
    expect(G.notes.some((n) => Boolean(n.diff))).toBe(false);
    // Solitary Crown grew 69 -> 81 and Austerity immediately grew 3.1 -> 3.4 on round win
    expect(G.infs[0].cur[0]).toBe(81);
    expect(G.infs[4].cur[0]).toBe(3.4);
  });
});

describe('High-FPS time-aware live debouncing (Phase 4 native 10fps / 100ms)', () => {
  it('ignores 1-frame transient deal glitches and settles a full hand once stable >= 350ms', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    const nativeOpts = { dtMs: 100, native: true };

    const glitchFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: SAMPLE_HAND.slice(0, 6),
      holes: 0,
      num: { round: 1, of: 6, plays: 4, discards: 4, handSize: 8, target: 120, score: 0, money: 15 },
    };
    const stableHand: VisionReading = {
      kind: 'hand',
      full: true,
      cards: SAMPLE_HAND,
      holes: 0,
      num: { round: 1, of: 6, plays: 4, discards: 4, handSize: 8, target: 120, score: 0, money: 15, left: 44 },
    };

    // 1-frame transient animation glitch does not sync
    let out = processLiveReading(G0, rt0, glitchFrame, SG, nativeOpts);
    expect(out.changed).toBe(false);

    // 4 frames of stableHand (elapsed 0, 100, 200, 300ms) -> still < 350ms, must not misfire early
    for (let i = 0; i < 4; i++) {
      out = processLiveReading(out.state, out.runtime, stableHand, SG, nativeOpts);
      expect(out.changed).toBe(false);
    }

    // 5th consecutive matching frame (elapsed 400ms >= 350ms) -> settles cleanly!
    out = processLiveReading(out.state, out.runtime, stableHand, SG, nativeOpts);
    expect(out.changed).toBe(true);
    expect(out.synced).toBe('hand');
    expect(out.state.hand).toHaveLength(8);
    expect(out.runtime.phase).toBe('HAND_STABLE');
  });

  it('debounces animated score ticks at 100ms/frame and settles after >= 500ms of stability', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    const nativeOpts = { dtMs: 100, native: true };

    const handFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: SAMPLE_HAND,
      holes: 0,
      num: { round: 1, plays: 4, discards: 4, handSize: 8, target: 1000, score: 0, money: 15, left: 44 },
    };
    let out = processLiveReading(G0, rt0, handFrame, SG, nativeOpts);
    for (let i = 0; i < 4; i++) {
      out = processLiveReading(out.state, out.runtime, handFrame, SG, nativeOpts);
    }
    expect(out.state.hand).toHaveLength(8);

    // Play 5 Rose cards, new cards dealt while score rolls upward every 100ms
    const newCards: VisionCard[] = [
      makeCard(14, 1, 0),
      makeCard(12, 1, 1),
      makeCard(10, 1, 2),
      makeCard(8, 2, 3),
      makeCard(6, 3, 4),
      makeCard(3, 1, 5),
      makeCard(4, 2, 6),
      makeCard(2, 3, 7),
    ];
    for (const animScore of [110, 220, 330, 440, 510]) {
      out = processLiveReading(
        out.state,
        out.runtime,
        {
          kind: 'hand',
          full: true,
          cards: newCards,
          holes: 0,
          num: { round: 1, plays: 3, discards: 4, handSize: 8, target: 1000, score: animScore, money: 15, left: 39 },
        },
        SG,
        nativeOpts
      );
    }
    expect(out.state.plays).toBe(3);
    // Final score 520 (distinct from predicted 546) holds steady: 1st..5th frames (0..400ms) do NOT settle yet
    const settledFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: newCards,
      holes: 0,
      num: { round: 1, plays: 3, discards: 4, handSize: 8, target: 1000, score: 520, money: 15, left: 39 },
    };
    for (let i = 0; i < 5; i++) {
      out = processLiveReading(out.state, out.runtime, settledFrame, SG, nativeOpts);
      expect(out.synced).toBeNull();
    }
    // 6th frame (500ms stable >= 500ms) -> settles score!
    out = processLiveReading(out.state, out.runtime, settledFrame, SG, nativeOpts);
    expect(out.synced).toBe('score');
    expect(out.state.score).toBe(520);
  });

  it('preserves rt.liveScore into syncShop at 100ms/frame and requires >= 450ms for shop confirmation', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 6);
    const nativeOpts = { dtMs: 100, native: true };
    G0.round = 5;
    G0.target = 3500;
    G0.plays = 4;
    G0.discards = 3;
    G0.levels = [1, 2, 1, 1, 1, 1, 1, 1, 1];
    G0.infs = [
      { key: 'pair', v: [8], cur: [], emo: '' },
      { key: 'duality', v: [15], cur: [], emo: '' },
      { key: 'solitary', v: [4], cur: [13], emo: '' },
      { key: 'cornered', v: [15], cur: [], emo: 'delight' },
      { key: 'austerity', v: [0.3], cur: [1.6], emo: '' },
    ];
    const find = (r: number, s: number) => G0.deck.find((c) => c.r === r && c.s === s)!;
    const played = [find(10, 3), find(7, 3), find(5, 3), find(13, 1), find(5, 1)];
    const kept = [find(3, 0), find(4, 1), find(2, 1)];
    const allCards = played.concat(kept);

    const dealFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: allCards.map((c, idx) => makeCard(c.r, c.s, idx, { up: false })),
      holes: 0,
      num: { round: 5, plays: 4, discards: 3, handSize: 8, target: 3500, score: 0 },
    };
    let out = processLiveReading(G0, rt0, dealFrame, SG, nativeOpts);
    for (let i = 0; i < 4; i++) {
      out = processLiveReading(out.state, out.runtime, dealFrame, SG, nativeOpts);
    }
    expect(out.state.hand).toHaveLength(8);

    // Winning play lands on 9,372 and holds for 300ms (4 frames @ 100ms -> latches liveScore >= 250ms)
    const scoringFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: played
        .map((c, idx) => makeCard(c.r, c.s, idx, { up: true }))
        .concat(kept.map((c, idx) => makeCard(c.r, c.s, idx + 5, { up: false }))),
      holes: 0,
      num: { round: 5, plays: 4, discards: 3, handSize: 8, target: 3500, score: 9372 },
    };
    for (let i = 0; i < 4; i++) {
      out = processLiveReading(out.state, out.runtime, scoringFrame, SG, nativeOpts);
    }
    expect(out.runtime.liveScore).toBe(9372);

    // Table Service opens -> 5 frames (0..400ms < 450ms) do NOT fire early & do NOT wipe liveScore!
    const shopFrame: VisionReading = {
      kind: 'shop',
      full: true,
      offers: [{ key: 'seal:decay', price: 3 }, null, null, null],
      num: { money: 15, reroll: 4 },
    };
    for (let i = 0; i < 5; i++) {
      out = processLiveReading(out.state, out.runtime, shopFrame, SG, nativeOpts);
      expect(out.synced).toBeNull();
      expect(out.runtime.liveScore).toBe(9372);
    }
    // 6th frame (500ms >= 450ms) -> confirms shop, consumes liveScore=9372, auto-fixes Solitary Crown, clears still/liveScore
    out = processLiveReading(out.state, out.runtime, shopFrame, SG, nativeOpts);
    expect(out.synced).toBe('shop');
    expect(out.state.score).toBe(9372);
    expect(out.state.infs[2].cur[0]).toBe(29);
    expect(out.runtime.liveScore).toBeNull();
    expect(out.runtime.stillMs).toBe(0);
  });

  it('waits >= 2500ms for a partial hand in native mode so Chaos-card hands advance cleanly without flashing mid-deal', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    const nativeOpts = { dtMs: 100, native: true };
    G0.round = 2;
    G0.target = 225;
    G0.score = 600;
    G0.used = 1;
    G0.gone = [0, 1, 2, 3, 4];
    rt0.phase = 'SHOP';

    const partialR3: VisionReading = {
      kind: 'hand',
      full: true,
      cards: SAMPLE_HAND.slice(0, 7),
      holes: 0,
      num: { round: 3, plays: 4, discards: 4, handSize: 8, target: 300, score: 0 },
    };

    let out = processLiveReading(G0, rt0, partialR3, SG, nativeOpts);
    // Frames 1..25 => elapsed 0..2400ms (< 2500ms) -> must not fire early
    for (let i = 1; i < 25; i++) {
      out = processLiveReading(out.state, out.runtime, partialR3, SG, nativeOpts);
      expect(out.synced).toBeNull();
    }
    // Frame 26 => elapsed 2500ms -> advances cleanly!
    out = processLiveReading(out.state, out.runtime, partialR3, SG, nativeOpts);
    expect(out.synced).toBe('hand');
    expect(out.state.round).toBe(3);
    expect(out.state.hand).toHaveLength(7);
  });
});

describe('Fervour (+1 Informant Limit) & Fate support', () => {
  it('increases effective maxInf via Fervour, warns on +5 shop ambiguity, skips Fate on sale matching, and applies Fervour fix', () => {
    const { state: G, runtime: rt } = startNewGame('red', 7);
    expect(maxInfOf(G)).toBe(5);

    // +5 price on Rhythm Crown (base 5 -> 10) flags emoWarn without corrupting price check
    const offer = makeOffer('inf:rhythm', SG, 10);
    expect(offer.kind).toBe('inf');
    if (offer.kind === 'inf') {
      expect(offer.price).toBe(10);
      expect(offer.emo).toBe('delight');
      expect(offer.check).toBeUndefined();
      expect(offer.emoWarn).toContain('Fervour');
    }

    // Sale value of Rhythm Crown + Fervour matches in-game 5
    expect(saleOf({ key: 'rhythm', v: [15], cur: [0], emo: 'fervour' }, SG)).toBe(5);

    // Simulate 1820 vs 2730 mismatch with Rhythm Crown mistakenly set to Delight
    G.levels = [1, 3, 1, 1, 2, 1, 1, 1, 2];
    G.discards = 0;
    G.target = 6000;
    G.infs = [
      { key: 'diversity', v: [60], cur: [], emo: '', fated: true },
      { key: 'pair', v: [8], cur: [], emo: '' },
      { key: 'gemini', v: [50], cur: [], emo: '', fated: true },
      { key: 'rhythm', v: [15], cur: [0], emo: 'delight', fated: true },
    ];
    const jMoon = G.deck.find((c) => c.r === 11 && c.s === 3)!;
    const jSnow = G.deck.find((c) => c.r === 11 && c.s === 2)!;
    G.hand = [jMoon.id, jSnow.id];

    expect(performAction(G, rt, 'play', [jMoon.id, jSnow.id], 1820, SG)).toBe(true);
    const diffIdx = G.notes.findIndex((q) => Boolean(q.diff));
    expect(diffIdx).toBeGreaterThanOrEqual(0);
    const note = G.notes[diffIdx];
    const fervIdx = note.fix!.findIndex((f) => f.kind === 'infEmo' && f.emo === 'fervour');
    expect(fervIdx).toBe(0);
    expect(fixText(G, note.fix![fervIdx], note, SG)).toBe('Rhythm Crown has Fervour');

    // Applying the Fervour fix switches Rhythm Crown to fervour and lifts maxInfOf from 5 -> 6!
    expect(applyFix(G, diffIdx, fervIdx, SG)).toBe(true);
    expect(G.infs[3].emo).toBe('fervour');
    expect(maxInfOf(G)).toBe(6);
    expect(shopStateOf(G).maxInf).toBe(6);

    // whoSold never picks a fated Informant
    expect(whoSold(G, rt, makeOffer('inf:elite', SG, 4), 1, SG)).toBe(1); // Pair Crown (not fated, sale=1)
    G.infs[1].fated = true;
    expect(whoSold(G, rt, makeOffer('inf:elite', SG, 4), 1, SG)).toBe(-1);
  });

  it('refuses to auto-apply an implausible growing Informant total (e.g. Rhythm Crown +36 when step is +15)', () => {
    const { state: G, runtime: rt } = startNewGame('red', 7);
    G.levels = [1, 3, 1, 1, 2, 1, 1, 1, 2];
    G.plays = 3;
    G.discards = 3;
    G.target = 8000;
    G.infs = [
      { key: 'pair', v: [8], cur: [], emo: '' },
      { key: 'gemini', v: [50], cur: [], emo: '' },
      { key: 'rhythm', v: [15], cur: [0], emo: 'fervour', fated: true },
    ];
    const eightR = G.deck.find((c) => c.r === 8 && c.s === 0)!;
    const eightS = G.deck.find((c) => c.r === 8 && c.s === 2)!;
    eightR.saw = '';
    eightS.saw = '';
    G.hand = [eightR.id, eightS.id];

    // Score 2268 = (126 + 36) * 14: diagnose finds cur=36 on Rhythm Crown, but 36 is not a multiple of 15
    expect(performAction(G, rt, 'play', [eightR.id, eightS.id], 2268, SG)).toBe(true);
    const note = G.notes.find((q) => Boolean(q.diff));
    expect(note).toBeDefined();
    expect(note!.done).toBeUndefined();
    expect(G.infs[2].cur[0]).toBe(0);

    // Migrating a saved state where Complete Set had legacy cur: [] initializes cur: [0] safely
    const legacy = createNewGame('red', 7);
    legacy.infs = [{ key: 'complete', v: [4], cur: [], emo: '' }];
    const storage = makeMemoryStorage();
    saveState(legacy, storage);
    const reloaded = loadState(SG, storage);
    expect(reloaded.infs[0].cur).toEqual([0]);
  });

  it('clears a stale saved mismatch notice on reload when an engine fix now matches the actual score', () => {
    const saved = createNewGame('red', 0);
    saved.levels = [1, 4, 1, 1, 1, 1, 2, 1, 1];
    saved.infs = [
      { key: 'duality', v: [15], cur: [], emo: '' },
      { key: 'frost', v: [3], cur: [], emo: '' },
      { key: 'heir', v: [2, 3], cur: [], emo: '' },
      { key: 'rhythm', v: [15], cur: [0], emo: '' },
    ];
    const find = (r: number, s: number) => saved.deck.find((c) => c.r === r && c.s === s)!;
    const twoS = find(2, 2);
    twoS.ins = 'sacrifice';
    const played = [find(14, 2), find(10, 2), find(7, 2), find(4, 2), twoS];
    saved.hand = played.map((c) => c.id);
    const st = engineStateOf(saved, SG);
    const mask = (1 << played.length) - 1;
    saved.last = {
      id: 99,
      st,
      mask,
      before: 0,
      predicted: 5280,
      type: 'Flush',
      cards: ['A Snowflake', '10 Snowflake', '7 Snowflake', '4 Snowflake', '2 Snowflake [sacrifice]'],
      plays: 2,
      discards: 1,
      levels: saved.levels.slice(),
      informants: ['Duality Crown v=15 cur=', 'Frost Crown v=3 cur=', 'Heir Crown v=2,3 cur=', 'Rhythm Crown v=15 cur=0'],
    };
    saved.notes = [{ diff: { actual: 4512, predicted: 5280 }, play: 99, hand: played, infs: saved.infs, fix: [] }];

    const storage = makeMemoryStorage();
    saveState(saved, storage);
    const reloaded = loadState(SG, storage, autoFix);
    expect(reloaded.last!.predicted).toBe(4512);
    expect(reloaded.notes.some((q) => Boolean(q.diff))).toBe(false);
  });

  it('syncs a stable 0-hole hand after fallback timeout even if one card stays low-confidence instead of deadlocking live watch', () => {
    const { state: G0, runtime: rt0 } = startNewGame('red', 0);
    const nativeOpts = { dtMs: 100, native: true };
    const cardsWithUnsure = SAMPLE_HAND.map((c, idx) =>
      idx === 3 ? { ...c, sure: false, sc: 0.58, ins: 'sacrifice' as const } : c
    );
    const frame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: cardsWithUnsure,
      holes: 0,
      num: { round: 1, of: 6, plays: 4, discards: 4, handSize: 8, target: 120, score: 0, money: 15, left: 44 },
    };

    // First 20 frames (0..1900ms < 2000ms) wait for animation to settle
    let out = processLiveReading(G0, rt0, frame, SG, nativeOpts);
    for (let i = 1; i < 20; i++) {
      out = processLiveReading(out.state, out.runtime, frame, SG, nativeOpts);
      expect(out.synced).toBeNull();
    }

    // 21st frame (2000ms stable) syncs cleanly and warns about the unsure card instead of sticking forever
    out = processLiveReading(out.state, out.runtime, frame, SG, nativeOpts);
    expect(out.synced).toBe('hand');
    expect(out.changed).toBe(true);
    expect(out.state.hand).toHaveLength(8);
    expect(out.message?.kind).toBe('bad');
    expect(out.message?.text).toContain('unsure about 1 card');

    // Subsequent identical frames do NOT re-sync or overwrite lastSig
    const next = processLiveReading(out.state, out.runtime, frame, SG, nativeOpts);
    expect(next.synced).toBeNull();
    expect(next.changed).toBe(false);
  });

  it('re-syncs visualOrder when player switches Rank/Suit sort or drags cards on screen and scores left-to-right (8,160 vs 7,140)', () => {
    const { state: G0, runtime: rt0 } = startNewGame('alf', 3);
    const nativeOpts = { dtMs: 100, native: true };
    G0.round = 8;
    G0.target = 5250;
    G0.plays = 3;
    G0.discards = 3;
    G0.levels = [1, 1, 3, 1, 4, 2, 1, 1, 1];
    G0.infs = [
      { key: 'frost', v: [3], cur: [], emo: '' },
      { key: 'gemini', v: [50], cur: [], emo: '' },
      { key: 'family', v: [10], cur: [], emo: '' },
    ];
    // Mark J Feather and 10 Feather as sacrifice in deck
    const find = (r: number, s: number) => G0.deck.find((c) => c.r === r && c.s === s)!;
    find(11, 1).ins = 'sacrifice';
    find(10, 1).ins = 'sacrifice';

    // Frame 1: Rank order on screen -> J S, J F[sac], 10 S, 10 F[sac] + 4 other cards
    const rankCards: VisionCard[] = [
      makeCard(13, 3, 0),
      makeCard(11, 2, 1),
      makeCard(11, 1, 2, { ins: 'sacrifice' }),
      makeCard(10, 2, 3),
      makeCard(10, 1, 4, { ins: 'sacrifice' }),
      makeCard(7, 0, 5),
      makeCard(6, 3, 6),
      makeCard(3, 1, 7),
    ];
    const rankFrame: VisionReading = {
      kind: 'hand',
      full: true,
      cards: rankCards,
      holes: 0,
      num: { round: 8, plays: 3, discards: 3, handSize: 8, target: 5250, score: 0, money: 4, left: 44 },
    };
    let out = processLiveReading(G0, rt0, rankFrame, SG, nativeOpts);
    for (let i = 0; i < 4; i++) {
      out = processLiveReading(out.state, out.runtime, rankFrame, SG, nativeOpts);
    }
    expect(out.synced).toBe('hand');
    const stRank = engineStateOf(out.state, SG);
    const twoPairIds = [find(11, 2).id, find(11, 1).id, find(10, 2).id, find(10, 1).id];
    const maskRank = stRank.hand.reduce((m, c, idx) => (twoPairIds.includes(c.id) ? m | (1 << idx) : m), 0);
    expect(SG.explain(stRank, maskRank).score).toBe(7140);

    // Frame 2: Player switches to Suit sort (or drags) -> J S, 10 S, J F[sac], 10 F[sac]
    const suitCards: VisionCard[] = [
      makeCard(13, 3, 0),
      makeCard(6, 3, 1),
      makeCard(7, 0, 2),
      makeCard(11, 2, 3),
      makeCard(10, 2, 4),
      makeCard(11, 1, 5, { ins: 'sacrifice' }),
      makeCard(10, 1, 6, { ins: 'sacrifice' }),
      makeCard(3, 1, 7),
    ];
    const suitFrame: VisionReading = { ...rankFrame, cards: suitCards };
    out = processLiveReading(out.state, out.runtime, suitFrame, SG, nativeOpts);
    for (let i = 0; i < 4; i++) {
      out = processLiveReading(out.state, out.runtime, suitFrame, SG, nativeOpts);
    }
    expect(out.synced).toBe('hand');
    const stSuit = engineStateOf(out.state, SG);
    const maskSuit = stSuit.hand.reduce((m, c, idx) => (twoPairIds.includes(c.id) ? m | (1 << idx) : m), 0);
    expect(SG.explain(stSuit, maskSuit).score).toBe(8160);
  });

  it('auto-detects Scarlet Finale (24 rounds) and keeps shop targets active through Round 24', () => {
    const { state: G0, runtime: rt0 } = startNewGame('alf', 3);
    const reading: VisionReading = {
      kind: 'hand',
      full: true,
      cards: SAMPLE_HAND,
      holes: 0,
      num: { round: 17, of: 24, plays: 3, discards: 3, handSize: 8, target: 64500, score: 0, money: 80, left: 44 },
    };
    const out = processStaticReading(G0, rt0, reading, SG);
    expect(out.synced).toBe('hand');
    expect(out.state.round).toBe(17);
    expect(out.state.lounge).toBe(8);
    expect(shopStateOf(out.state).targets).toHaveLength(5);

    // Still has targets at Round 22 -> [22, 23, 24]
    out.state.round = 22;
    expect(shopStateOf(out.state).targets).toHaveLength(3);
  });
});
