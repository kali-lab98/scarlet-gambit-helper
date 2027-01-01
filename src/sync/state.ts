import type { AppState, CalibrationConfig, EngineLike, GameCard, SyncRuntime } from './types';

export const STORAGE_KEY = 'scarlet-gambit-helper-1';
export const UNDO_KEY = 'scarlet-gambit-undo-1';
export const CALIBRATION_KEY = 'scarlet-gambit-calibration-1';
export const MAX_UNDO = 40;

const T = [120, 225, 300, 1000, 1500, 2000];
const T2 = [150, 225, 300, 1000, 1500, 2000, 3000, 4500];
const T3 = T2.concat([6000, 7000]);
const T4 = T3.concat([10500, 14000, 16000]);

export const LOUNGES: Array<[string, number[], number]> = [
  ['I  Outsiders’ Hall', T, 6],
  ['II  Public Parlour', T2, 8],
  ['III  Silent Corridor', T3, 10],
  ['IV  Contender Lounge', T4, 12],
  ['V  Round Table Hall', [], 12],
  ['VI  Velvet Chamber', [], 12],
  ['VII  Candlelit Dais', [], 12],
  ['VIII  Scarlet Depths', [], 14],
  ['Scarlet Finale', [], 24],
];

export const T20: number[] = (() => {
  const arr = T4.slice();
  while (arr.length < 24) arr.push(Math.round((arr[arr.length - 1] * 1.15) / 500) * 500);
  return arr;
})();

export const WHO: Record<string, string> = {
  red: 'Red Rose',
  alf: 'Alf (1 fewer play, 1 more Informant)',
  lorin: 'Lorin (no face cards)',
  bentham: 'Bentham (plays and discards pay Insider Info)',
  argos: 'Argos (hand size +2)',
  gratia: 'Gratia (Moon and Feather only)',
};

export const INS: Record<string, string> = {
  '': 'None',
  seize: 'Seize (+30 Chips)',
  bellow: 'Bellow (+4 Integrity)',
  morph: 'Morph (any suit)',
  sacrifice: 'Sacrifice (2× Integrity)',
  lurk: 'Lurk (1.5× in hand)',
  bind: 'Bind (+3 Insider Info)',
  chance: 'Chance (maybe +20 Integrity)',
  chaos: 'Chaos (+50 Chips, no suit)',
};

export const DOES: Record<string, string> = {
  seize: '+30 Chips when the card is played.',
  bellow: '+4 Integrity when the card is played.',
  morph: 'Counts as any suit, so it can finish a Flush.',
  sacrifice: '2× Integrity when the card is played, but there’s a 25% chance the card is destroyed.',
  lurk: '1.5× Integrity while the card stays in your hand. Don’t play it if you can help it.',
  bind: '3 Insider Info if the card is still in your hand when the round ends.',
  chance: 'When played: 20% chance of +20 Integrity and 7% chance of 20 Insider Info.',
};

export const LOOK: Record<string, string> = {
  bellow: 'a winged mask',
  seize: 'red claw marks',
  morph: 'a mermaid',
  sacrifice: 'three red streaks',
  lurk: 'two green flowers',
  bind: 'a jellyfish',
  chance: 'two gold fish',
};

export const EMO: Record<string, string> = {
  '': 'None',
  fear: 'Fear (+50 Chips)',
  cunning: 'Cunning (+10 Integrity)',
  delight: 'Delight (1.5× Integrity)',
};

export const INF_EMO: Record<string, string> = {
  ...EMO,
  fervour: 'Fervour (+1 Informant Limit)',
};

export function fervourCount(infs: Array<{ emo?: string }>): number {
  let n = 0;
  for (let i = 0; i < infs.length; i++) if (infs[i].emo === 'fervour') n++;
  return n;
}

export function maxInfOf(G: Pick<AppState, 'maxInf' | 'infs'>): number {
  return G.maxInf + fervourCount(G.infs);
}

export const MARKS: Record<string, string> = {
  empowerment: 'bellow',
  ascension: 'seize',
  alchemy: 'morph',
  disappearance: 'lurk',
  offering: 'sacrifice',
  chains: 'bind',
  opportunity: 'chance',
};

export const SUITED: Record<string, number> = {
  moonlight: 3,
  frostover: 2,
  spout: 1,
  verdant: 0,
};

export function createSyncRuntime(): SyncRuntime {
  return {
    phase: 'IDLE',
    seenSig: '',
    seenN: 0,
    seenMs: 0,
    lastSig: '',
    upIds: [],
    shopMem: [],
    still: { v: null, n: 0 },
    stillMs: 0,
    liveScore: null,
    blind: 0,
    blindMs: 0,
    said: '',
    oddSig: '',
    oddN: 0,
    oddMs: 0,
    insMem: {},
    insAt: [],
    aim: { n: 0 },
    aimMs: 0,
    late: null,
    outKey: '',
    lastVision: null,
    swapTip: {},
  };
}

export function resetRoundState(G: AppState, rt?: SyncRuntime): void {
  if (rt) rt.swapTip = {};
  G.lost = 0;
  G.left = null;
  G.visualOrder = [];
  G.deck.forEach((c) => {
    delete c.saw;
    delete c.pend;
    delete c.vSure;
    delete c.vScore;
    delete c.vMargin;
    delete c.visualIndex;
  });
  G.plays = G.base.plays;
  G.discards = G.base.discards;
  G.used = 0;
  G.score = 0;
  G.hand = [];
  G.gone = [];
  G.last = null;
  G.notes = G.notes.filter((q) => q.fix && q.fix.length);
  G.paid = 0;
  G.roundEnded = false;
  G.target = LOUNGES[G.lounge]?.[1]?.[G.round - 1] || 0;
}

export function createNewGame(
  who: string,
  lounge: number,
  prevSort: 'suit' | 'rank' = 'suit',
  rt?: SyncRuntime
): AppState {
  const deck: GameCard[] = [];
  let id = 0;
  for (let s = 0; s < 4; s++) {
    for (let r = 2; r <= 14; r++) {
      if (who === 'lorin' && r >= 11 && r <= 13) continue;
      const q = who === 'gratia' ? (s === 0 ? 3 : s === 2 ? 1 : s) : s;
      deck.push({ id: id++, r, s: q, ins: '', emo: '' });
    }
  }
  const G: AppState = {
    who,
    lounge,
    round: 1,
    deck,
    full: deck.length,
    nextId: id,
    levels: [1, 1, 1, 1, 1, 1, 1, 1, 1],
    infs: [],
    seals: ['', ''],
    base: { plays: who === 'alf' ? 3 : 4, discards: lounge >= 6 ? 3 : 4 },
    handSize: who === 'argos' ? 10 : 8,
    maxInf: who === 'alf' ? 6 : who === 'argos' ? 4 : 5,
    notes: [],
    last: null,
    money: who === 'red' ? 15 : 5,
    offers: [],
    got: [],
    ask: null,
    prev: null,
    owed: 0,
    reroll: 4,
    sort: prevSort || 'suit',
    plays: 0,
    discards: 0,
    used: 0,
    score: 0,
    target: 0,
    hand: [],
    gone: [],
    paid: 0,
    lost: 0,
    left: null,
    visualOrder: [],
  };
  resetRoundState(G, rt);
  return G;
}

export function cloneState(G: AppState): AppState {
  return JSON.parse(JSON.stringify(G)) as AppState;
}

export function cloneRuntime(rt: SyncRuntime): SyncRuntime {
  return JSON.parse(JSON.stringify(rt)) as SyncRuntime;
}

export function migrateState(
  raw: unknown,
  SG: EngineLike,
  autoFixFn?: (G: AppState, n: AppState['notes'][number], SG?: EngineLike) => void
): AppState {
  let G = (raw && typeof raw === 'object' ? raw : null) as AppState | null;
  if (!G || !Array.isArray(G.deck)) {
    return createNewGame('red', 0);
  }
  if (G.reroll == null) G.reroll = 4;
  if (!G.got) {
    G.got = [];
    G.ask = null;
    G.prev = null;
    G.owed = 0;
  }
  if (!G.offers) {
    G.offers = [];
    G.money = null;
    G.paid = 0;
  }
  if (!G.visualOrder) G.visualOrder = [];
  (G.infs || []).forEach((q) => {
    const d = SG.INF[q.key];
    if (!d) return;
    if (!Array.isArray(q.v)) q.v = [];
    d.v.forEach((z, j) => {
      if (q.v[j] == null) q.v[j] = z[1];
    });
    if (!Array.isArray(q.cur)) q.cur = [];
    (d.cur || []).forEach((z, j) => {
      if (q.cur[j] == null) q.cur[j] = z[1];
    });
  });
  (G.offers || []).forEach((o) => {
    if (o.kind !== 'inf') return;
    const d = SG.INF[o.key];
    if (!d) return;
    if (!Array.isArray(o.cur)) o.cur = [];
    (d.cur || []).forEach((z, j) => {
      if (o.cur[j] == null) o.cur[j] = z[1];
    });
  });
  if (G.infs.length > maxInfOf(G)) {
    G.got.forEach((g) => {
      const m = g.kind === 'inf' && g.note && /you paid (\d+)/.exec(g.note);
      if (m && g.o.price > +m[1]) {
        G!.sold = g.o.price - +m[1];
        delete g.note;
      }
    });
  }
  const latest = G.last && G.notes.find((q) => q.diff && q.play === G!.last!.id);
  if (latest) {
    G.notes = G.notes.filter((q) => !q.diff || q === latest);
  }
  if (latest && latest.done == null && !latest.asked && G.last) {
    const actual = Number((latest.diff as { actual?: number }).actual);
    if (SG.explain(G.last.st, G.last.mask).score === actual) {
      G.last.predicted = actual;
      G.notes = G.notes.filter((q) => q !== latest);
    } else {
      if (!(latest.fix && latest.fix.length)) {
        latest.fix = SG.diagnose(G.last.st, G.last.mask, actual);
      }
      latest.gap = latest.fix.length ? null : SG.explainGap(G.last.st, G.last.mask, actual);
      if (autoFixFn) autoFixFn(G, latest, SG);
    }
  }
  return G;
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadState(
  SG: EngineLike,
  storage: Storage | null = getDefaultStorage(),
  autoFixFn?: (G: AppState, n: AppState['notes'][number], SG?: EngineLike) => void
): AppState {
  let raw: unknown = null;
  if (storage) {
    try {
      const txt = storage.getItem(STORAGE_KEY);
      if (txt) raw = JSON.parse(txt);
    } catch {
      raw = null;
    }
  }
  return migrateState(raw, SG, autoFixFn);
}

export function saveState(G: AppState, storage: Storage | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(G));
  } catch {
    // Ignore quota/private-mode storage errors
  }
}

export function loadUndoStack(storage: Storage | null = getDefaultStorage()): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(UNDO_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is string => typeof s === 'string').slice(-MAX_UNDO);
  } catch {
    return [];
  }
}

export function saveUndoStack(hist: string[], storage: Storage | null = getDefaultStorage()): void {
  if (!storage) return;
  let trimmed = hist.slice(-MAX_UNDO);
  while (trimmed.length >= 0) {
    try {
      storage.setItem(UNDO_KEY, JSON.stringify(trimmed));
      return;
    } catch {
      if (trimmed.length <= 1) return;
      trimmed = trimmed.slice(Math.ceil(trimmed.length / 2));
    }
  }
}

export function pushUndo(
  hist: string[],
  G: AppState,
  storage: Storage | null = getDefaultStorage()
): string[] {
  const next = hist.concat(JSON.stringify(G));
  if (next.length > MAX_UNDO) next.splice(0, next.length - MAX_UNDO);
  saveUndoStack(next, storage);
  return next;
}

export function popUndo(
  hist: string[],
  storage: Storage | null = getDefaultStorage()
): { state: AppState | null; hist: string[] } {
  if (!hist.length) return { state: null, hist };
  const next = hist.slice(0, -1);
  const raw = hist[hist.length - 1];
  saveUndoStack(next, storage);
  try {
    return { state: JSON.parse(raw) as AppState, hist: next };
  } catch {
    return { state: null, hist: next };
  }
}

export function defaultCalibration(): CalibrationConfig {
  return {
    enabled: false,
    crop: { x: 0, y: 0, w: 1, h: 1 },
    handBandDy: 0,
    scaleAdj: 1,
  };
}

export function normalizeCalibration(raw: unknown): CalibrationConfig {
  const def = defaultCalibration();
  if (!raw || typeof raw !== 'object') return def;
  const r = raw as CalibrationConfig;
  const clamp = (v: number, lo: number, hi: number, fb: number) =>
    Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb;
  const x = clamp(r.crop?.x ?? 0, 0, 0.45, 0);
  const y = clamp(r.crop?.y ?? 0, 0, 0.45, 0);
  const w = clamp(r.crop?.w ?? 1, 0.2, 1 - x, 1 - x);
  const h = clamp(r.crop?.h ?? 1, 0.2, 1 - y, 1 - y);
  return {
    enabled: Boolean(r.enabled),
    crop: { x, y, w, h },
    handBandDy: clamp(r.handBandDy ?? 0, -0.15, 0.15, 0),
    scaleAdj: clamp(r.scaleAdj ?? 1, 0.8, 1.25, 1),
  };
}

export function loadCalibration(storage: Storage | null = getDefaultStorage()): CalibrationConfig {
  if (!storage) return defaultCalibration();
  try {
    const raw = storage.getItem(CALIBRATION_KEY);
    return raw ? normalizeCalibration(JSON.parse(raw)) : defaultCalibration();
  } catch {
    return defaultCalibration();
  }
}

export function saveCalibration(
  cal: CalibrationConfig,
  storage: Storage | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(CALIBRATION_KEY, JSON.stringify(normalizeCalibration(cal)));
  } catch {
    // Ignore storage errors
  }
}
