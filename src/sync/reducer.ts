import {
  EMO,
  INF_EMO,
  INS,
  LOUNGES,
  MARKS,
  SUITED,
  T20,
  cloneRuntime,
  cloneState,
  createNewGame,
  createSyncRuntime,
  maxInfOf,
  resetRoundState,
} from './state';
import type {
  AppState,
  BoughtItem,
  DiagnoseCause,
  DroppedInformant,
  EngineLike,
  GameCard,
  LiveReadingOptions,
  NoticeItem,
  OwnedInformant,
  ShopOffer,
  ShopState,
  SidebarSlot,
  SolverState,
  SyncOutput,
  SyncRuntime,
  VisionCard,
  VisionReading,
  VisionSummary,
} from './types';

export const MIN_HAND_SIZE = 1;
export const MAX_HAND_SIZE = 14;

export function clampHandSize(n: number): number {
  return Math.max(MIN_HAND_SIZE, Math.min(MAX_HAND_SIZE, Math.round(n)));
}

export function joinList(l: string[]): string {
  return l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1];
}

export function getCard(G: AppState, id: number): GameCard | undefined {
  return G.deck.find((c) => c.id === id);
}

export function handCards(G: AppState, SG: EngineLike): GameCard[] {
  const cards = G.hand
    .map((id) => getCard(G, id))
    .filter((c): c is GameCard => Boolean(c));
  const fallback = G.sort === 'suit' ? SG.bySuit : SG.byRank;
  if (G.visualOrder && G.visualOrder.length) {
    const pos = new Map<number, number>();
    G.visualOrder.forEach((id, idx) => pos.set(id, idx));
    return cards.sort((a, b) => {
      const pa = pos.get(a.id);
      const pb = pos.get(b.id);
      if (pa != null && pb != null) return pa - pb;
      if (pa != null) return -1;
      if (pb != null) return 1;
      return fallback(a, b);
    });
  }
  return cards.sort(fallback);
}

export function shownCards(G: AppState, SG: EngineLike): GameCard[] {
  return handCards(G, SG);
}

export function unseenCards(G: AppState): GameCard[] {
  return G.deck.filter((c) => G.hand.indexOf(c.id) < 0 && G.gone.indexOf(c.id) < 0);
}

export function wantCount(G: AppState): number {
  return Math.min(G.handSize, G.hand.length + unseenCards(G).length);
}

export function hasWon(G: AppState): boolean {
  return G.target > 0 && G.score >= G.target;
}

export function inShop(G: AppState): boolean {
  return hasWon(G) || (!G.hand.length && !G.used && !G.gone.length);
}

export function engineStateOf(G: AppState, SG: EngineLike): SolverState {
  return {
    hand: handCards(G, SG),
    deck: unseenCards(G),
    allDeck: G.deck,
    fullSize: G.full,
    levels: G.levels,
    informants: G.infs,
    remaining: G.target > 0 ? Math.max(0, G.target - G.score) : 0,
    plays: G.plays,
    discards: G.discards,
    handSize: G.handSize,
    discardInfo: G.who === 'bentham',
  };
}

export function maskOf(G: AppState, ids: number[], SG: EngineLike): number {
  const h = handCards(G, SG);
  let m = 0;
  h.forEach((c, k) => {
    if (ids.indexOf(c.id) >= 0) m |= 1 << k;
  });
  return m;
}

export function idsOf(G: AppState, mask: number, SG: EngineLike): number[] {
  return handCards(G, SG)
    .filter((_c, k) => Boolean(mask & (1 << k)))
    .map((c) => c.id);
}

export function shopTargets(G: AppState): number[] {
  const T = G.lounge < 3 ? LOUNGES[G.lounge][1] : T20;
  const from = hasWon(G) || G.used ? G.round + 1 : G.round;
  const known = T[G.round - 1];
  const scale = G.target > 0 && known ? G.target / known : G.lounge > 3 ? 1.25 : 1;
  const list: number[] = [];
  for (let r = from; r < from + 5 && r <= T.length; r++) {
    list.push(Math.round(T[r - 1] * scale));
  }
  return list;
}

export function shopStateOf(G: AppState): ShopState {
  return {
    levels: G.levels,
    informants: G.infs,
    seals: G.seals,
    allDeck: G.deck,
    fullSize: G.full,
    handSize: G.handSize,
    plays: G.base.plays,
    discards: G.base.discards,
    maxInf: maxInfOf(G),
    money: G.money,
    targets: shopTargets(G),
    offers: G.offers,
  };
}

export function offerName(o: ShopOffer, SG: EngineLike): string {
  if (o.kind === 'lager') return SG.HANDS[Number(o.key)].lager;
  if (o.kind === 'seal') return (SG.SEALS[String(o.key)] || SG.OTHER_SEALS[String(o.key)]).n;
  return SG.INF[String(o.key)].n;
}

export function makeOffer(id: string, SG: EngineLike, price?: number | null): ShopOffer {
  const p = id.split(':');
  let o: ShopOffer;
  if (p[0] === 'lager') {
    o = { kind: 'lager', key: +p[1], price: 3 };
  } else if (p[0] === 'seal') {
    o = {
      kind: 'seal',
      key: p[1],
      price: SG.SEAL_PRICE[p[1]] || SG.OTHER_SEALS[p[1]].price,
    };
  } else {
    const f = SG.INF[p[1]];
    o = {
      kind: 'inf',
      key: p[1],
      price: f.price,
      v: f.v.map((z) => (f.chk ? null : z[1])),
      cur: (f.cur || []).map((z) => z[1]),
      emo: '',
    };
  }
  if (price === undefined) return o;
  if (price == null) {
    o.check =
      'I couldn’t read the price. Check it' +
      (o.kind === 'inf' ? ', and set the emotion if it has one.' : '.');
    return o;
  }
  if (o.kind === 'inf') {
    const up = price - o.price;
    const matches = Object.keys(SG.EMO_COST).filter((e) => e && SG.EMO_COST[e] === up);
    if (matches.length === 1) {
      o.emo = matches[0];
    } else if (matches.length > 1) {
      o.emo = matches[0];
      o.emoWarn =
        '+5 price matches both Delight (1.5× Integrity) and Fervour (+1 Informant Limit). Check the card.';
    } else if (up) {
      o.check = 'That price doesn’t match any emotion I know. Check the emotion.';
    }
  }
  o.price = price;
  return o;
}

export function adjustInformantStats(G: AppState, key: string, sign: number, SG: EngineLike): void {
  const a = SG.ADJ[key];
  if (!a) return;
  if (a.handSize != null) {
    G.handSize = clampHandSize(G.handSize + sign * a.handSize);
  }
  if (a.plays != null) {
    G.base.plays += sign * a.plays;
    if (!G.used && !G.gone.length) G.plays = Math.max(0, G.plays + sign * a.plays);
  }
  if (a.discards != null) {
    G.base.discards += sign * a.discards;
    if (!G.used && !G.gone.length) G.discards = Math.max(0, G.discards + sign * a.discards);
  }
}

export function dropInf(G: AppState, k: number, SG: EngineLike): DroppedInformant {
  adjustInformantStats(G, G.infs[k].key, -1, SG);
  return { inf: G.infs.splice(k, 1)[0], k };
}

export function saleOf(q: OwnedInformant, SG: EngineLike): number {
  return Math.max(1, Math.floor((SG.INF[q.key].price + (SG.EMO_COST[q.emo || ''] || 0)) / 2));
}

export function sumTo(items: ShopOffer[], total: number): ShopOffer[][] {
  const out: ShopOffer[][] = [];
  const keys: Record<string, number> = {};
  if (items.length > 10) return out;
  for (let m = 1; m < 1 << items.length; m++) {
    const l = items.filter((_o, k) => Boolean(m & (1 << k)));
    if (l.reduce((a, o) => a + o.price, 0) !== total) continue;
    const id = l
      .map((o) => o.kind + String(o.key))
      .sort()
      .join();
    if (!keys[id]) {
      keys[id] = 1;
      out.push(l);
    }
  }
  return out;
}

export function refundOf(
  G: AppState,
  rt: SyncRuntime,
  gone: ShopOffer[],
  spent: number,
  SG: EngineLike
): number {
  const fresh = gone.filter((o) => o.kind === 'inf');
  const back = gone.reduce((a, o) => a + o.price, 0) - spent;
  if (
    fresh.length !== 1 ||
    (fresh[0].kind === 'inf' && fresh[0].emo === 'fervour') ||
    G.infs.length !== maxInfOf(G) ||
    G.sold ||
    back < 1 ||
    gone.some((o) => o.check) ||
    sumTo(gone, spent).length
  ) {
    return 0;
  }
  return G.infs.some((q) => !q.fated && saleOf(q, SG) === back) ||
    (gone.length === 1 && spent > 0 && Boolean(rt.swapTip[String(fresh[0].key)]))
    ? back
    : 0;
}

export function whoSold(
  G: AppState,
  rt: SyncRuntime,
  o: ShopOffer,
  back: number,
  SG: EngineLike
): number {
  const fit = G.infs
    .map((_q, k) => k)
    .filter((k) => !G.infs[k].fated && saleOf(G.infs[k], SG) === back);
  const tips = (rt.swapTip[String(o.key)] || [])
    .map((z) => G.infs.findIndex((q) => q.key === z && !q.fated))
    .filter((k) => k >= 0);
  const both = tips.filter((k) => fit.indexOf(k) >= 0);
  return both.length ? both[0] : fit.length === 1 ? fit[0] : !fit.length && tips.length ? tips[0] : -1;
}

export function sellOne(G: AppState, k: number, SG: EngineLike): void {
  const g =
    G.infs.length > maxInfOf(G)
      ? G.got.filter((item) => item.kind === 'inf' && !item.out).pop()
      : undefined;
  const was = dropInf(G, k, SG);
  if (g && String(g.key) !== was.inf.key) {
    g.out = was;
    g.back = G.sold || 0;
    delete g.note;
  }
  G.sold = 0;
}

export function ownOffer(G: AppState, o: ShopOffer, SG: EngineLike): void {
  if (o.kind === 'lager') {
    G.levels[Number(o.key)]++;
  } else if (o.kind === 'seal') {
    const free = G.seals.indexOf('');
    if (free >= 0) G.seals[free] = String(o.key);
  } else {
    const key = String(o.key);
    const d = SG.INF[key];
    G.infs = SG.insertInf(G.infs, {
      key,
      v: (o.v || []).map((v, j) => (v == null ? d.v[j][1] : v)),
      cur: (o.cur || []).slice(),
      emo: o.emo || '',
      fated: Boolean(o.fated),
      isNew: hasWon(G),
    }) as OwnedInformant[];
    adjustInformantStats(G, key, 1, SG);
  }
}

export function recordGot(G: AppState, o: ShopOffer, SG: EngineLike, more?: Partial<BoughtItem>): void {
  ownOffer(G, o, SG);
  G.got.push(Object.assign({ o, kind: o.kind, key: o.key, paid: 0, wait: false }, more || {}));
}

export function buyOffers(
  G: AppState,
  ids: number[],
  drop: number | null,
  SG: EngineLike
): void {
  const items = ids.map((k) => G.offers[k]).filter(Boolean);
  let out: DroppedInformant | null = drop != null ? dropInf(G, drop, SG) : null;
  items.forEach((o) => {
    const paid = G.money == null ? 0 : Math.min(G.money, o.price);
    const swap = o.kind === 'inf' ? out : null;
    if (swap) out = null;
    if (paid && G.money != null) G.money -= paid;
    recordGot(G, o, SG, { paid, wait: true, out: swap });
  });
  G.offers = G.offers.filter((o) => items.indexOf(o) < 0);
}

export function unbuyOffer(G: AppState, rt: SyncRuntime, j: number, SG: EngineLike): void {
  const g = G.got.splice(j, 1)[0];
  if (!g) return;
  if (g.kind === 'lager') {
    G.levels[Number(g.key)] = Math.max(1, G.levels[Number(g.key)] - 1);
  } else if (g.kind === 'seal') {
    const k = G.seals.indexOf(String(g.key));
    if (k >= 0) G.seals[k] = '';
  } else {
    let k = G.infs.length - 1;
    while (k >= 0 && G.infs[k].key !== String(g.key)) k--;
    if (k >= 0) dropInf(G, k, SG);
    if (g.out) {
      G.infs.splice(Math.min(g.out.k, G.infs.length), 0, g.out.inf);
      adjustInformantStats(G, g.out.inf.key, 1, SG);
    }
  }
  if (g.wait) {
    G.offers.push(g.o);
    if (G.money != null) G.money += g.paid;
  }
  rt.lastSig = '';
}

export function askAbout(
  G: AppState,
  items: ShopOffer[],
  was: number | null,
  now: number | null,
  late?: boolean
): void {
  if (!items.length) return;
  const q = G.ask;
  const at = late || (q && q.round !== G.round) ? 0 : G.round;
  G.ask = {
    items: (q ? q.items : []).concat(items),
    was: q && q.was != null ? q.was : was,
    now,
    round: at,
    some: q?.some,
  };
}

export function answerAsk(G: AppState, rt: SyncRuntime, v: string, SG: EngineLike): void {
  const q = G.ask;
  if (!q) return;
  const take = v === 'all' ? q.items : v === 'none' ? [] : [q.items[+v]].filter(Boolean);
  take.forEach((o) => {
    if (q.now == null && G.money != null) G.money = Math.max(0, G.money - o.price);
    if (q.round === G.round && inShop(G)) recordGot(G, o, SG);
    else ownOffer(G, o, SG);
  });
  q.items = q.items.filter((o) => take.indexOf(o) < 0);
  q.some = 1;
  if (v === 'none' || !q.items.length) G.ask = null;
  rt.lastSig = '';
}

export function applyRoundEnd(G: AppState, SG: EngineLike): void {
  if (G.roundEnded) return;
  G.roundEnded = true;
  const st = { discards: G.discards, playsUsed: G.used };
  G.infs.forEach((q) => {
    const d = SG.INF[q.key];
    if (d && d.onRoundEnd && !q.isNew) d.onRoundEnd(q, st);
  });
}

export function settle(G: AppState, SG?: EngineLike): void {
  G.notes = G.notes.filter((q) => !q.info);
  if (G.paid && G.money != null) {
    G.money -= G.paid;
    G.paid = 0;
  }
  if (!hasWon(G)) return;
  if (SG) applyRoundEnd(G, SG);
  if (G.money == null) return;
  const win = G.lounge >= 3 ? 3 : 4;
  const ben = G.who === 'bentham';
  const spare = G.plays + (ben ? G.discards : 0);
  const bonus = ben ? 0 : Math.min(5, Math.floor(G.money / 5));
  const silver = G.infs.some((q) => q.key === 'silverium') ? 4 : 0;
  G.paid = win + spare + bonus + silver;
  G.money += G.paid;
  G.notes.push({
    info:
      'I added ' +
      G.paid +
      ' Insider Info: ' +
      win +
      ' for the win, ' +
      spare +
      ' for what you had left and ' +
      bonus +
      ' bonus' +
      (silver ? ', plus 4 from Silverium Insight' : '') +
      '. If the game shows a different total, change it under Table Service.',
  });
}

export function destroyCard(G: AppState, id: number): void {
  if (G.size) G.size--;
  G.deck = G.deck.filter((c) => c.id !== id);
  G.hand = G.hand.filter((i) => i !== id);
  G.gone = G.gone.filter((i) => i !== id);
  if (G.visualOrder) G.visualOrder = G.visualOrder.filter((i) => i !== id);
}

export function faceOf(c: GameCard): string {
  return c.mine && c.over != null ? c.over : c.ins || '';
}

export function clearly(q: { ins: string | null }): boolean {
  return q.ins != null && q.ins !== '?';
}

export function sameCard(c: { r: number; s: number; ins?: string }, q: { r: number; s: number }): boolean {
  return c.ins !== 'chaos' && c.r === q.r && c.s === q.s;
}

export function markManual(c: GameCard): void {
  c.mine = 1;
  delete c.over;
  delete c.pend;
  if (c.saw != null) c.over = c.saw;
  else c.pend = 1;
}

export function otherCopies(G: AppState, c: GameCard): GameCard[] {
  const l: GameCard[] = [];
  const have: Record<string, number> = {};
  have[c.ins + '|' + c.emo] = 1;
  unseenCards(G).forEach((o) => {
    const k = o.ins + '|' + o.emo;
    if (o.id !== c.id && sameCard(o, c) && !have[k]) {
      have[k] = 1;
      l.push(o);
    }
  });
  return l;
}

export function copied(G: AppState, q: { s: number }, extra: number): boolean {
  return G.size != null && G.size >= G.deck.length
    ? G.size > G.deck.length + extra
    : G.seals.indexOf('fission') >= 0 && !G.seals.some((z) => SUITED[z] === q.s);
}

export function fitsCard(c: GameCard, q: { r: number; s: number; ins: string | null }): boolean {
  return (
    c.ins !== 'chaos' &&
    c.r === q.r &&
    c.s !== q.s &&
    (!clearly(q) || !faceOf(c) || faceOf(c) === q.ins)
  );
}

export function couldBe(G: AppState, q: { r: number; s: number; ins: string | null }): GameCard[] {
  return unseenCards(G)
    .filter((c) => fitsCard(c, q))
    .sort((a, b) => Number(b.guess != null) - Number(a.guess != null) || (a.at || 0) - (b.at || 0));
}

export function becomeSuit(c: GameCard, s: number): void {
  c.old = { ins: c.ins, mine: c.mine, over: c.over, plain: c.plain };
  c.guess = c.s;
  c.s = s;
}

export function unbecomeSuit(c: GameCard): void {
  if (c.guess != null) c.s = c.guess;
  if (c.old) {
    c.ins = c.old.ins;
    if (c.old.mine != null) c.mine = c.old.mine;
    else delete c.mine;
    if (c.old.over != null) c.over = c.old.over;
    else delete c.over;
    if (c.old.plain != null) c.plain = c.old.plain;
    else delete c.plain;
  }
  delete c.guess;
  delete c.old;
}

export function askWhich(G: AppState, c: GameCard): void {
  if (otherCopies(G, c).length && !G.notes.some((q) => q.which === c.id)) {
    G.notes.push({ which: c.id });
  }
}

export function matchIds(G: AppState, list: VisionCard[], SG: EngineLike): number[] | null {
  const left = handCards(G, SG);
  const matched: Array<{ idx: number; id: number }> = [];
  const ok = list
    .map((q, idx) => ({ q, idx }))
    .sort((a, b) => Number(clearly(b.q)) - Number(clearly(a.q)))
    .every(({ q, idx }) => {
      let k = clearly(q)
        ? left.findIndex((c) => sameCard(c, q) && faceOf(c) === q.ins)
        : -1;
      if (k < 0) k = left.findIndex((c) => sameCard(c, q));
      if (k < 0) return false;
      matched.push({ idx, id: left[k].id });
      left.splice(k, 1);
      return true;
    });
  if (!ok) return null;
  matched.sort((a, b) => a.idx - b.idx);
  return matched.map((m) => m.id);
}

export function changeFix(G: AppState, f: DiagnoseCause, n: NoticeItem): void {
  const b: NonNullable<NoticeItem['back']> = (n.back = {});
  const levels = (n.diff as { levels?: number[] } | undefined)?.levels || [];

  function add(k: string, j: number, v: number): void {
    const q = v ? G.infs.find((t) => t.key === k) : undefined;
    if (q) {
      q.cur[j] = Math.round((q.cur[j] + v) * 1000) / 1000;
      (b.cur = b.cur || []).push([k, j, v]);
    }
  }

  if (f.kind === 'level' || f.kind === 'both') {
    const was = levels[f.hand];
    if (G.levels[f.hand] === was) {
      b.hand = f.hand;
      b.up = f.level - was;
      G.levels[f.hand] = f.level;
      if (n.infs && n.infs.some((q) => q.key === 'education')) add('education', 0, b.up);
    }
  }
  if (f.kind === 'cur' || f.kind === 'both') {
    const key = n.infs?.[f.inf]?.key;
    if (key && n.infs) {
      const q = G.infs.find((t) => t.key === key);
      if (q && q.cur[f.j] !== f.now) {
        add(key, f.j, f.value - n.infs[f.inf].cur[f.j]);
      }
    }
  }
}

export function revertFix(G: AppState, n: NoticeItem): void {
  const b = n.back;
  if (!b) return;
  if (b.up && b.hand != null) {
    G.levels[b.hand] = Math.max(1, G.levels[b.hand] - b.up);
  }
  (b.cur || []).forEach((t) => {
    const q = G.infs.find((z) => z.key === t[0]);
    if (q) q.cur[t[1]] = Math.round((q.cur[t[1]] - t[2]) * 1000) / 1000;
  });
  delete n.back;
  delete n.done;
}

function isStepMultiple(delta: number, step: number): boolean {
  const q = delta / step;
  return Math.abs(q - Math.round(q)) < 1e-4;
}

function isPlausibleCur(
  n: NoticeItem,
  f: Extract<DiagnoseCause, { kind: 'cur' | 'both' }>,
  SG?: EngineLike
): boolean {
  const inf = n.infs?.[f.inf];
  if (!inf) return false;
  const step = inf.v?.[0];
  if (typeof step !== 'number' || !(step > 0) || inf.key === 'education') return true;
  const base = SG?.INF[inf.key]?.cur?.[f.j]?.[1];
  if (base != null && isStepMultiple(f.value - base, step)) return true;
  return isStepMultiple(f.value - (inf.cur?.[f.j] ?? 0), step);
}

export function autoFix(G: AppState, n: NoticeItem, SG?: EngineLike): void {
  const fix = n.fix || [];
  const left = fix.filter((f) => {
    if (f.kind !== 'cardIns' && f.kind !== 'held') return true;
    const c = getCard(G, f.id);
    return !(c && c.saw != null && c.saw !== f.ins);
  });
  let f =
    fix[0] && fix[0].kind === 'level' && fix[0].luck
      ? fix[0]
      : left.length === 1 && (left[0].kind === 'level' || left[0].kind === 'cur' || left[0].kind === 'both')
        ? left[0]
        : null;
  if (f && (f.kind === 'cur' || f.kind === 'both') && !isPlausibleCur(n, f, SG)) {
    f = null;
  }
  if (f) {
    n.done = fix.indexOf(f);
    changeFix(G, f, n);
  }
}

export function compareScore(G: AppState, rt: SyncRuntime, actual: number, SG: EngineLike): void {
  if (!G.last) return;
  G.notes.forEach((q) => {
    if (q.play === G.last!.id) revertFix(G, q);
  });
  G.notes = G.notes.filter((q) => !q.diff || q.play !== G.last!.id);
  const hasFractionalMult =
    G.last.st.informants.some((q) => Boolean(SG.INF[q.key]?.mult || q.emo === 'delight')) ||
    G.last.st.hand.some((c) => c.ins === 'lurk' || c.emo === 'delight');
  const float32Match =
    hasFractionalMult &&
    G.last.predicted >= 100 &&
    (actual === G.last.predicted - 1 || actual === G.last.predicted + 1);
  if (actual === G.last.predicted || float32Match) {
    G.notes = G.notes
      .filter((q) => {
        if (q.diff && q.done == null) {
          q.fix = (q.fix || []).filter(
            (f) =>
              /^(cardIns|cardEmo|held)$/.test(String(f.kind)) ||
              (f.kind === 'level' && SG.HANDS[Number(f.hand)].name !== G.last!.type)
          );
        }
        return !q.diff || q.done != null || Boolean(q.fix && q.fix.length);
      })
      .slice(-3);
    return;
  }
  G.notes = G.notes.filter((q) => !q.diff).slice(-3);
  const L = G.last;
  const ex = SG.explain(L.st, L.mask);
  const fix = SG.diagnose(L.st, L.mask, actual);
  const gap = fix.length ? null : SG.explainGap(L.st, L.mask, actual);
  const dk = (L.st.allDeck as GameCard[] | undefined) || [];
  let nChaos = 0;
  let nIns = 0;
  dk.forEach((c) => {
    if (c.ins) nIns++;
    if (c.ins === 'chaos') nChaos++;
  });
  const fullSize = Number(L.st.fullSize || 0);
  const deckCounts = {
    total: dk.length,
    fullSize,
    nChaos,
    nIns,
    nShort: fullSize ? Math.max(0, fullSize - dk.length) : 0,
  };
  const d = {
    actual,
    predicted: L.predicted,
    type: L.type,
    cards: L.cards,
    plays: L.plays,
    discards: L.discards,
    levels: L.levels,
    informants: L.informants,
    explain: ex,
    informantDetails: L.st.informants,
    deckCounts,
    diagnose: fix,
    explainGap: gap,
    lastVision: rt.lastVision,
  };
  const n: NoticeItem = {
    diff: d,
    play: L.id,
    hand: L.st.hand as GameCard[],
    infs: L.st.informants as OwnedInformant[],
    fix,
    gap,
  };
  G.notes.push(n);
  autoFix(G, n, SG);
}

export function fixText(
  G: AppState,
  f: DiagnoseCause,
  note: NoticeItem,
  SG: EngineLike
): string {
  const E = (e: string) => (INF_EMO[e] || EMO[e] || e).split(' (')[0];
  const N = (e: string) => (INS[e] || e).split(' (')[0];
  const cardById = (id: number) => note.hand?.find((q) => q.id === id);
  const infName = (inf: number) => (note.infs && note.infs[inf] ? SG.INF[note.infs[inf].key].n : '');

  switch (f.kind) {
    case 'infEmo':
      return infName(f.inf) + (f.emo ? ' has ' + E(f.emo) : ' has no emotion');
    case 'cardEmo': {
      const c = cardById(f.id);
      return (c ? SG.cardName(c) : '') + (f.emo ? ' has ' + E(f.emo) : ' has no emotion');
    }
    case 'cardIns': {
      const c = cardById(f.id);
      return (c ? SG.cardName(c) : '') + (f.ins ? ' has ' + N(f.ins) : ' has no Insignia');
    }
    case 'held': {
      const c = cardById(f.id);
      return (c ? SG.cardName(c) : '') + ' (kept in hand) ' + (f.ins ? 'has Lurk' : 'has no Lurk');
    }
    case 'sacrificeBroke': {
      const ids = f.ids || [f.id];
      const alive = ids.some((id) => Boolean(getCard(G, id)));
      return f.note + (alive ? ' (remove destroyed card)' : '');
    }
    case 'deckCount':
      return f.note;
    case 'lucky': {
      const c = cardById(f.id);
      return 'The Chance on ' + (c ? SG.cardName(c) : '') + ' triggered';
    }
    case 'level':
      return SG.HANDS[f.hand].name + ' was level ' + f.level + (f.luck ? ' (Fortune Crown)' : '');
    case 'cur':
      return (
        infName(f.inf) +
        (f.now != null && f.now !== f.value
          ? ' showed ' + f.now + ' after this play'
          : ' was at ' + f.value)
      );
    case 'both': {
      const lvl = SG.HANDS[f.hand].name + ' was level ' + f.level + (f.luck ? ' (Fortune Crown)' : '');
      const cur =
        infName(f.inf) +
        (f.now != null && f.now !== f.value
          ? ' showed ' + f.now + ' after this play'
          : ' was at ' + f.value);
      return lvl + ' and ' + cur;
    }
    case 'v':
      return infName(f.inf) + ' is ' + f.value;
    case 'order':
      return (
        'Informant order: ' +
        f.order.map((k) => (note.infs && note.infs[k] ? SG.INF[note.infs[k].key].n : '')).join(', ')
      );
    case 'cardOrder':
      return (
        'Cards scored left-to-right as: ' +
        f.order
          .map((id) => {
            const c = cardById(id);
            return c ? SG.cardName(c) : '';
          })
          .filter(Boolean)
          .join(', ')
      );
    case 'missing':
      return 'I also own ' + SG.INF[f.key].n;
  }
}

export function applyFix(G: AppState, k: number, z: number, SG: EngineLike): boolean {
  const note = G.notes[k];
  if (!note || !note.fix || !note.fix[z]) return false;
  const f = note.fix[z];
  const old = note.infs || [];
  G.notes.splice(k, 1);

  switch (f.kind) {
    case 'infEmo': {
      const key = old[f.inf]?.key;
      const q = key ? G.infs.find((t) => t.key === key) : undefined;
      if (q) {
        q.emo = f.emo;
        q.manual = true;
      }
      break;
    }
    case 'cardEmo': {
      const c = getCard(G, f.id);
      if (c) c.emo = f.emo;
      break;
    }
    case 'cardIns':
    case 'held': {
      const c = getCard(G, f.id);
      if (c) {
        c.ins = f.ins;
        markManual(c);
      }
      break;
    }
    case 'level':
    case 'cur':
    case 'both':
      changeFix(G, f, note);
      break;
    case 'sacrificeBroke': {
      const bids = f.ids || [f.id];
      bids.forEach((id) => {
        if (getCard(G, id)) destroyCard(G, id);
      });
      G.notes = G.notes.filter((item) => item.kill == null || bids.indexOf(item.kill) < 0);
      break;
    }
    case 'deckCount': {
      if (f.field === 'nChaos' && f.value > f.from) {
        for (let ci = f.from; ci < f.value; ci++) {
          G.deck.push({ id: G.nextId++, r: 2, s: 0, ins: 'chaos', emo: '' });
        }
        G.full = Math.max(G.full, G.deck.length);
      } else if (f.field === 'nShort') {
        G.full = G.deck.length + f.value;
      }
      break;
    }
    case 'v': {
      const key = old[f.inf]?.key;
      const q = key ? G.infs.find((t) => t.key === key) : undefined;
      if (q) {
        q.v[f.j] = f.value;
        q.manual = true;
      }
      break;
    }
    case 'order': {
      const ks = f.order.map((t) => old[t].key);
      G.infs.sort((a, b) => ks.indexOf(a.key) - ks.indexOf(b.key));
      break;
    }
    case 'cardOrder': {
      if (G.visualOrder && G.visualOrder.length) {
        const subset = new Set(f.order);
        const ordered = f.order.filter((id) => G.visualOrder!.indexOf(id) >= 0);
        let p = 0;
        G.visualOrder = G.visualOrder.map((id) => (subset.has(id) && p < ordered.length ? ordered[p++] : id));
      }
      break;
    }
    case 'missing': {
      const d = SG.INF[f.key];
      G.infs = SG.insertInf(G.infs, {
        key: f.key,
        v: d.v.map((t) => t[1]),
        cur: (d.cur || []).map((t) => t[1]),
        emo: '',
      }) as OwnedInformant[];
      adjustInformantStats(G, f.key, 1, SG);
      break;
    }
    case 'lucky':
      break;
  }
  return true;
}

export function performAction(
  G: AppState,
  rt: SyncRuntime,
  kind: 'play' | 'discard',
  givenIds: number[],
  actual: number | null | undefined,
  SG: EngineLike
): boolean {
  const ids = givenIds.filter((i) => G.hand.indexOf(i) >= 0);
  if (
    !ids.length ||
    ids.length > 5 ||
    (kind === 'play' ? G.plays < 1 : G.discards < 1) ||
    hasWon(G)
  ) {
    return false;
  }
  const st = engineStateOf(G, SG);
  const m = maskOf(G, ids, SG);
  const curs = kind === 'play' ? SG.afterPlay(st, m) : SG.afterDiscard(st, m);
  G.notes = G.notes.filter((q) => q.fix && q.fix.length && q.done == null);
  G.prev = null;

  if (kind === 'play') {
    const e = SG.explain(st, m);
    G.last = {
      id: G.nextId++,
      st: JSON.parse(JSON.stringify(st)),
      mask: m,
      before: G.score,
      predicted: e.score,
      type: SG.HANDS[e.type].name,
      cards: ids.map((i) => {
        const c = getCard(G, i)!;
        return SG.cardName(c) + (c.ins ? ' [' + c.ins + ']' : '') + (c.emo ? ' [' + c.emo + ']' : '');
      }),
      plays: G.plays,
      discards: G.discards,
      levels: G.levels.slice(),
      informants: G.infs.map(
        (q) => SG.INF[q.key].n + ' v=' + q.v + ' cur=' + q.cur + (q.emo ? ' ' + q.emo : '')
      ),
    };
    G.score += actual == null ? e.score : actual;
    G.plays--;
    G.used++;
    ids.forEach((i) => {
      const c = getCard(G, i);
      if (c && c.ins === 'sacrifice') G.notes.push({ kill: i });
    });
  } else {
    G.discards--;
  }

  G.infs.forEach((q, k) => {
    if (curs[k]) q.cur = curs[k];
  });
  if (kind === 'play' && actual != null) compareScore(G, rt, actual, SG);
  if (kind === 'play') settle(G, SG);
  G.hand = G.hand.filter((i) => ids.indexOf(i) < 0);
  if (G.visualOrder) G.visualOrder = G.visualOrder.filter((i) => ids.indexOf(i) < 0);
  G.gone = G.gone.concat(ids);
  return true;
}

export function advanceRound(G: AppState, rt: SyncRuntime, SG: EngineLike): void {
  applyRoundEnd(G, SG);
  G.infs.forEach((q) => {
    delete q.isNew;
  });
  G.prev =
    G.offers.length && G.money != null && !G.paid
      ? { items: G.offers, money: G.money + G.owed, reroll: G.reroll }
      : null;
  G.round++;
  G.offers = [];
  G.got = [];
  G.owed = 0;
  G.reroll = 4;
  resetRoundState(G, rt);
  rt.phase = 'IDLE';
  rt.still = { v: null, n: 0 };
  rt.stillMs = 0;
  rt.liveScore = null;
  rt.aim = { n: 0 };
  rt.aimMs = 0;
  rt.upIds = [];
  rt.outKey = '';
  rt.shopMem = [];
  rt.insMem = {};
  rt.insAt = [];
  rt.oddSig = '';
  rt.oddN = 0;
  rt.oddMs = 0;
  rt.late = null;
  rt.seenSig = '';
  rt.seenN = 0;
  rt.seenMs = 0;
  if (!rt.lastSig.startsWith('shop:')) rt.lastSig = '';
}

export function startNewGame(
  who: string,
  lounge: number,
  prevSort: 'suit' | 'rank' = 'suit'
): { state: AppState; runtime: SyncRuntime } {
  const runtime = createSyncRuntime();
  const state = createNewGame(who, lounge, prevSort, runtime);
  return { state, runtime };
}

export function dismissNotice(G: AppState, index: number): { dirty: boolean } {
  if (index < 0 || index >= G.notes.length) return { dirty: false };
  G.notes.splice(index, 1);
  return { dirty: true };
}

export function visionSummary(r: VisionReading | null | undefined): VisionSummary | null {
  if (!r) return null;
  const o: VisionSummary = { kind: r.kind || '', full: Boolean(r.full) };
  if (r.err) o.err = r.err;
  if (r.num) o.num = r.num;
  if (r.kind === 'hand') {
    o.holes = r.holes || 0;
    o.cards = (r.cards || []).map((c) => ({
      r: c.r,
      s: c.s,
      ins: c.ins,
      up: Boolean(c.up),
      sure: Boolean(c.sure),
      visualIndex: c.visualIndex,
    }));
  } else if (r.kind === 'shop') {
    o.offers = (r.offers || []).map((q) => (q ? { key: q.key, price: q.price } : null));
  }
  if (r.sidebar && r.sidebar.length) {
    o.sidebar = r.sidebar.map((s) => ({ index: s.index, key: s.key, emo: s.emo }));
  }
  return o;
}

export function unreadCount(r: VisionReading): number {
  return (r.offers || []).filter((o) => o && !o.key).length;
}

export function shopSaid(r: VisionReading): string {
  const offers = r.offers || [];
  const n = offers.filter((o) => o && o.key).length;
  const m = unreadCount(r);
  return (
    'Read ' +
    n +
    ' shop item' +
    (n === 1 ? '' : 's') +
    '.' +
    (m
      ? ' I couldn’t make out ' +
        m +
        ' more. Type ' +
        (m > 1 ? 'their names' : 'its name') +
        ' under Table Service.'
      : '')
  );
}

export function blanksMsg(r: VisionReading): string {
  const n = r.num || {};
  const l: string[] = [];
  if (!r.full) return '';
  if (n.round == null) l.push('round');
  if (n.target == null) l.push('opponent’s score');
  if (n.money == null) l.push('Insider Info');
  return l.length
    ? ' I couldn’t read your ' +
        (l.length > 2 ? l.slice(0, -1).join(', ') + ' or ' + l[l.length - 1] : l.join(' or ')) +
        ', so check ' +
        (l.length > 1 ? 'them' : 'it') +
        '.'
    : '';
}

export function sigOf(r: VisionReading): string {
  const n = r.num || {};
  if (r.kind === 'hand') {
    return (
      'h' +
      (r.cards || [])
        .map((c) => c.r + '.' + c.s + (c.ins == null ? '~' : c.ins))
        .join() +
      '|' +
      [n.plays, n.discards, n.round].join()
    );
  }
  if (r.kind === 'shop') {
    return (
      's' +
      (r.offers || [])
        .map((o) => (o && o.key ? o.key + ' ' + o.price : '-'))
        .join() +
      '|' +
      n.money +
      '|' +
      n.reroll
    );
  }
  return '';
}

/**
 * Gently reconcile optional sidebar Informant observations without clobbering manual edits.
 */
export function reconcileSidebar(
  G: AppState,
  sidebar: SidebarSlot[] | undefined,
  SG: EngineLike,
  msgs: string[]
): void {
  if (!sidebar || !sidebar.length) return;
  const recognized = sidebar
    .map((s) => {
      if (!s.key) return null;
      const key = s.key.startsWith('inf:') ? s.key.slice(4) : s.key;
      if (!SG.INF[key]) return null;
      return { slot: s, key };
    })
    .filter((x): x is { slot: SidebarSlot; key: string } => Boolean(x));
  if (!recognized.length) return;

  // Case 1: No Informants entered yet — adopt cleanly in top-to-bottom order.
  if (!G.infs.length) {
    const added: string[] = [];
    recognized.forEach(({ slot, key }) => {
      if (G.infs.length >= maxInfOf(G) && slot.emo !== 'fervour') return;
      const d = SG.INF[key];
      G.infs.push({
        key,
        v: d.v.map((z) => z[1]),
        cur: (d.cur || []).map((z) => z[1]),
        emo: slot.emo || '',
        manual: false,
      });
      adjustInformantStats(G, key, 1, SG);
      added.push(d.n);
    });
    if (added.length) {
      msgs.push('Read Informants from sidebar: ' + joinList(added) + '.');
    }
    return;
  }

  // Case 2: Existing Informants — never overwrite manual entries; only fill empty emotions on matching non-manual items.
  recognized.forEach(({ slot, key }) => {
    const match = G.infs.find((q) => q.key === key && !q.manual);
    if (match && !match.emo && slot.emo) {
      match.emo = slot.emo;
    }
  });
}

function useUpSeal(G: AppState, test: (z: string) => boolean): void {
  const k = G.seals.findIndex(test);
  if (k >= 0) G.seals[k] = '';
}

function playedSet(G: AppState, ids: number[], actual: number | null, SG: EngineLike): number[] {
  if (actual == null || ids.length > 4) return ids;
  const st = engineStateOf(G, SG);
  const rest = G.hand.filter((i) => ids.indexOf(i) < 0);
  const sets: number[][] = [ids];
  for (let m = 1; m < 1 << rest.length; m++) {
    if (SG.bits(m) + ids.length <= 5) {
      sets.push(ids.concat(rest.filter((_i, k) => Boolean(m & (1 << k)))));
    }
  }
  sets.sort((a, b) => a.length - b.length);
  function fit(luck: boolean): number[] | undefined {
    return sets.find((l) => {
      const k = maskOf(G, l, SG);
      const e = SG.explain(st, k);
      const t = e.type;
      if (!luck) return e.score === actual;
      const lv = (st.levels as number[]).slice();
      lv[t]++;
      return SG.explain(Object.assign({}, st, { levels: lv }), k).score === actual;
    });
  }
  return fit(false) || (G.infs.some((q) => q.key === 'fortune') && fit(true)) || ids;
}

export function answerMoved(G: AppState, rt: SyncRuntime, kind: 'play' | 'discard' | 'none', SG: EngineLike): boolean {
  const k = G.notes.findIndex((q) => q.moved);
  const q = G.notes[k];
  if (!q || !q.moved) return false;
  G.notes.splice(k, 1);
  if (kind === 'none') {
    G.hand = G.hand.filter((i) => q.moved!.indexOf(i) < 0);
  } else {
    performAction(G, rt, kind, q.moved, null, SG);
  }
  if (q.add) {
    G.hand = G.hand.concat(q.add.filter((i) => G.hand.indexOf(i) < 0 && Boolean(getCard(G, i))));
  }
  return true;
}

/**
 * Bring the helper's hand in line with the cards on screen. Returns false if ignored (e.g. mid-transition).
 */
export function syncHand(
  G: AppState,
  rt: SyncRuntime,
  R: VisionReading,
  live: boolean,
  SG: EngineLike,
  partialReady?: boolean
): boolean {
  const N = R.num || {};
  const cards = R.cards || [];
  const msgs: string[] = [];
  const start =
    N.plays != null &&
    N.plays === G.base.plays &&
    (N.discards == null
      ? !G.hand.length || (N.left != null && N.left === G.left)
      : N.discards === G.base.discards);
  const up =
    (N.plays != null && N.plays > G.plays) ||
    (N.discards != null && N.discards > G.discards) ||
    (N.left != null && G.left != null && N.left > G.left + 4);

  const fromShop = rt.phase === 'SHOP';
  const expectedHand = N.handSize != null && N.handSize >= 5 ? N.handSize : G.handSize;

  if (live && !hasWon(G) && !fromShop && N.round == null && (G.used || G.gone.length) && (start || up)) {
    return false;
  }
  if (
    live &&
    !hasWon(G) &&
    !fromShop &&
    N.round != null &&
    N.round !== G.round &&
    N.plays == null &&
    N.discards == null &&
    N.score == null &&
    (G.used || G.gone.length)
  ) {
    return false;
  }
  if (hasWon(G) && !fromShop && N.round !== G.round + 1 && N.score != null && N.score >= G.target) {
    return false;
  }
  if (live && hasWon(G) && cards.length < expectedHand) {
    // Before Table Service opens, ignore leftover cards from the just-won round.
    // Once returning from Table Service (or when round/score clearly reset), allow debounced partial hands (e.g., Chaos cards).
    const clearlyNext =
      fromShop ||
      (N.round != null && N.round === G.round + 1) ||
      (N.score === 0 && (start || up));
    const partialOk = partialReady !== undefined ? partialReady : rt.seenN >= 8;
    if (!clearlyNext || !partialOk) return false;
  }

  if (
    hasWon(G) ||
    (fromShop && (G.used > 0 || G.gone.length > 0)) ||
    (N.round != null && N.round === G.round + 1 && (start || N.score === 0 || up))
  ) {
    advanceRound(G, rt, SG);
  } else if (N.round === 1 && G.round > 1 && (start || N.score === 0)) {
    if (!G.notes.some((q) => q.fresh)) G.notes.push({ fresh: 1 });
    return true;
  }

  if (N.round != null && !G.used && !G.gone.length) {
    let lounge: number | undefined = ({ 6: 0, 8: 1, 10: 2, 24: 8 } as Record<number, number>)[Number(N.of)];
    if (lounge == null && N.of != null && N.of > 10 && G.lounge < 3) lounge = 3;
    if (lounge != null && lounge !== G.lounge) {
      G.lounge = lounge;
      msgs.push(
        'I set the lounge to ' + LOUNGES[lounge][0] + ', because the game shows ' + N.of + ' rounds.'
      );
    }
    if (N.round !== G.round || lounge != null) {
      G.round = N.round;
      G.target = LOUNGES[G.lounge][1][G.round - 1] || G.target;
    }
  }
  if (N.target != null && N.target >= 100) G.target = N.target;
  if (N.money != null) {
    if (G.prev && !G.used && !G.gone.length) {
      const P = G.prev;
      const spent = P.money - N.money;
      const ways = spent > 0 ? sumTo(P.items, spent) : [];
      if (spent > 0 && (ways.length || spent !== P.reroll)) {
        askAbout(
          G,
          ways.length === 1 && !P.items.some((o) => o.check) ? ways[0] : P.items,
          P.money,
          N.money,
          true
        );
      }
    }
    G.prev = null;
    G.money = N.money;
    G.paid = 0;
  }
  if (N.handSize != null && N.handSize >= MIN_HAND_SIZE && N.handSize <= MAX_HAND_SIZE) {
    G.handSize = clampHandSize(N.handSize);
  }

  // Gently reconcile optional Informants sidebar observations.
  reconcileSidebar(G, R.sidebar, SG, msgs);

  type AnnotatedVisionCard = VisionCard & {
    twin?: GameCard;
    again?: GameCard;
    copy?: boolean;
    from?: GameCard | null;
  };

  const mine = handCards(G, SG);
  const pool = unseenCards(G);
  let want: AnnotatedVisionCard[] = cards.map((c) => Object.assign({}, c));
  const keep: number[] = [];
  const add: number[] = [];
  const pairs: Array<[AnnotatedVisionCard, GameCard, string]> = [];
  const clear = !R.holes && cards.every((q) => q.sure);

  const moved =
    (N.plays != null && N.plays !== G.plays) || (N.discards != null && N.discards !== G.discards);
  const still =
    mine.length > 0 &&
    !moved &&
    ((N.plays != null && N.discards != null) || (N.left != null && N.left > 0 && N.left === G.left));
  const dp = N.plays != null ? G.plays - N.plays : null;
  const dd = N.discards != null ? G.discards - N.discards : null;
  const one =
    (dp === 1 && !dd) ||
    (dd === 1 && !dp) ||
    ((dp || 0) + (dd || 0) === 0 && (dp == null || dd == null) && rt.upIds.length > 0);
  if (!start && !still && (!mine.length || !one)) G.lost = 1;

  const whole = !R.holes && N.left != null && cards.length === (N.handSize || G.handSize);
  if (whole && ((start && !G.gone.length) || (still && !G.lost))) {
    G.size = N.left! + cards.length + G.gone.length;
  }

  function take(list: GameCard[], f: (c: GameCard) => boolean): GameCard | null {
    const k = list.findIndex(f);
    return k < 0 ? null : list.splice(k, 1)[0];
  }
  function put(list: number[], q: AnnotatedVisionCard, c: GameCard, how: string): void {
    list.push(c.id);
    pairs.push([q, c, how]);
  }
  function pair(
    list: GameCard[],
    to: number[],
    test: (c: GameCard, q: AnnotatedVisionCard) => boolean
  ): void {
    want = want.filter((q) => {
      const c = take(list, (item) => sameCard(item, q) && test(item, q));
      if (c) put(to, q, c, to === keep ? 'kept' : '');
      return !c;
    });
  }
  function exact(c: GameCard, q: AnnotatedVisionCard): boolean {
    return clearly(q) && faceOf(c) === q.ins;
  }

  pair(mine, keep, exact);
  if (still) pair(mine, keep, (c, q) => clearly(q) && Boolean(q.ins) && c.saw === '');
  pair(mine, keep, (_c, q) => !clearly(q));

  const turned: Record<number, number> = {};
  function turn(q: AnnotatedVisionCard, c: GameCard): void {
    const was = SG.cardName(c);
    c.s = q.s;
    if (!turned[q.s]) {
      turned[q.s] = 1;
      useUpSeal(G, (z) => SUITED[z] === q.s);
    }
    msgs.push(
      'Your ' +
        was +
        ' is now ' +
        SG.cardName(c) +
        ', going by the cards on screen. If a different card changed, press Undo and edit it.'
    );
  }

  if (still && clear && cards.length === G.hand.length) {
    const news = want.filter((q) => !mine.some((c) => sameCard(c, q)));
    const olds = mine.filter((c) => !want.some((q) => sameCard(c, q)));
    const rest = olds.slice();
    const swap = [true, false].reduce<Array<[AnnotatedVisionCard, GameCard | null]>>((l, strict) => {
      news.forEach((q) => {
        if (l.some((p) => p[0] === q)) return;
        const c = take(
          rest,
          (item) =>
            item.ins !== 'chaos' &&
            item.r === q.r &&
            (!strict || (clearly(q) && faceOf(item) === q.ins))
        );
        if (c || !strict) l.push([q, c]);
      });
      return l;
    }, []);
    if (
      news.length &&
      news.length <= 3 &&
      news.length === olds.length &&
      swap.every(
        (p) =>
          Boolean(p[1]) &&
          (p[1]!.saw != null || G.seals.some((z) => SUITED[z] === p[0].s))
      )
    ) {
      swap.forEach((p) => {
        turn(p[0], p[1]!);
        put(keep, p[0], p[1]!, 'kept');
        want.splice(want.indexOf(p[0]), 1);
        mine.splice(mine.indexOf(p[1]!), 1);
      });
    }
  }

  want = want.filter((q) => {
    if (!clearly(q)) return true;
    const unsure = (c: GameCard) => sameCard(c, q) && c.saw == null;
    let h = mine.find(unsure);
    let x = pool.find((c) => sameCard(c, q) && exact(c, q));
    if (h && x) {
      mine.splice(mine.indexOf(h), 1);
      pool.splice(pool.indexOf(x), 1, h);
      put(add, q, x, '');
      return false;
    }
    if (x) return true;
    h = h || pool.find((c) => sameCard(c, q));
    x = G.gone
      .map((id) => getCard(G, id))
      .find((c): c is GameCard => Boolean(c && unsure(c) && exact(c, q)));
    if (!h || !x) return true;
    [mine, pool].forEach((l) => {
      const idx = l.indexOf(h!);
      if (idx >= 0) l.splice(idx, 1);
    });
    G.gone[G.gone.indexOf(x.id)] = h.id;
    put(add, q, x, '');
    return false;
  });

  pair(pool, add, exact);
  pair(mine, keep, (c, q) => still || start || c.saw == null || !c.saw || q.ins !== '');
  pair(pool, add, (_c, q) => !clearly(q));
  pair(pool, add, () => true);

  if (
    !still &&
    rt.upIds.length &&
    mine.every((c) => rt.upIds.indexOf(c.id) >= 0) &&
    ((N.plays != null && N.plays === G.plays - 1) ||
      (N.discards != null && N.discards === G.discards - 1))
  ) {
    pairs.forEach((p) => {
      const h = p[1];
      const x =
        p[2] === 'kept' &&
        rt.upIds.indexOf(h.id) >= 0 &&
        !p[0].up &&
        pool.find((c) => sameCard(c, h) && c.emo === h.emo && faceOf(c) === faceOf(h));
      if (!x) return;
      pool.splice(pool.indexOf(x), 1);
      keep.splice(keep.indexOf(h.id), 1);
      mine.push(h);
      add.push(x.id);
      p[1] = x;
      p[2] = '';
    });
  }

  let extra = 0;
  const twins: NoticeItem[] = [];
  want.forEach((q) => {
    q.twin = G.deck.find((c) => sameCard(c, q));
    const again =
      G.lost &&
      !(G.size != null && G.size > G.deck.length) &&
      G.deck.find(
        (c) =>
          sameCard(c, q) &&
          G.gone.indexOf(c.id) >= 0 &&
          (!clearly(q) || faceOf(c) === q.ins)
      );
    if (again && !pairs.some((p) => p[1].id !== again.id && sameCard(p[1], q))) {
      q.again = again;
      G.gone.splice(G.gone.indexOf(again.id), 1);
      return;
    }
    q.copy = Boolean(q.twin) && copied(G, q, extra);
    if (q.copy) extra++;
    q.from =
      clear &&
      !q.copy &&
      (still || start || !couldBe(G, q).length || G.seals.some((z) => SUITED[z] === q.s)) &&
      !mine.some((c) => sameCard(c, q))
        ? take(mine, (c) => fitsCard(c, q))
        : null;
  });

  const leftIds = mine.map((c) => c.id);
  let ask: NoticeItem | null = null;
  const want0 = Math.min(G.handSize, 5);
  if (leftIds.length) {
    let played =
      N.plays != null &&
      N.plays === G.plays - 1 &&
      (N.discards == null || N.discards === G.discards);
    let tossed =
      N.discards != null &&
      N.discards === G.discards - 1 &&
      (N.plays == null || N.plays === G.plays);
    const asUp =
      rt.upIds.length === leftIds.length && leftIds.every((i) => rt.upIds.indexOf(i) >= 0);
    if (!played && !tossed && !start) {
      if (N.plays == null && N.discards === G.discards && ((N.score != null && N.score > G.score) || asUp)) {
        played = true;
      } else if (N.discards == null && N.plays === G.plays && asUp) {
        tossed = true;
      }
    }
    const full = G.hand.length >= want0 && leftIds.length <= 5;
    if (full && played) {
      const gotScore = N.score != null && N.score > G.score ? N.score - G.score : null;
      performAction(G, rt, 'play', leftIds, gotScore, SG);
    } else if (full && tossed) {
      performAction(G, rt, 'discard', leftIds, null, SG);
    } else if (full && !start && (add.length || live)) {
      ask = { moved: leftIds, add };
    }
  }

  function extraCopy(q: { r: number; s: number }): GameCard {
    const c: GameCard = { id: G.nextId++, r: q.r, s: q.s, ins: '', emo: '' };
    G.deck.push(c);
    G.full = Math.max(G.full, G.deck.length);
    useUpSeal(G, (z) => z === 'fission');
    return c;
  }

  if (want.length && (ask || !clear)) {
    msgs.push(
      'The game shows ' +
        want.map((q) => SG.cardName({ r: q.r, s: q.s, ins: q.ins || '' })).join(', ') +
        ', which I had down as already used or in a different suit. I haven’t changed your deck. ' +
        (ask
          ? 'Answer the question first, then read the screen again.'
          : 'Check your hand, or try a clearer picture.')
    );
  } else {
    want.forEach((q) => {
      if (q.again) {
        add.push(q.again.id);
        pairs.push([q, q.again, '']);
        return;
      }
      let c: GameCard | null | undefined = q.from;
      let how = c ? 'kept' : '';
      const free = (item: GameCard) => add.indexOf(item.id) < 0;
      if (c) {
        turn(q, c);
        keep.push(c.id);
      } else {
        const back = unseenCards(G).find((item) => free(item) && item.r === q.r && item.guess === q.s);
        if (back) {
          const other = { r: back.r, s: back.s, ins: faceOf(back) };
          c = back;
          unbecomeSuit(c);
          let next: GameCard | null | undefined = copied(G, other, 0)
            ? null
            : couldBe(G, other).filter((z) => free(z) && z !== c)[0];
          if (next) becomeSuit(next, other.s);
          else if (G.size == null || G.size > G.deck.length) next = extraCopy(other);
          if (next && faceOf(next) !== other.ins) {
            next.ins = other.ins;
            delete next.mine;
            delete next.over;
          }
          msgs.push('Your ' + SG.cardName(c) + ' didn’t change suit after all, so I’ve corrected your deck.');
        } else if (q.twin) {
          let was: number | null = null;
          let prevFull: number | undefined;
          c = q.copy ? null : couldBe(G, q).filter(free)[0];
          if (c) {
            was = c.s;
            becomeSuit(c, q.s);
            useUpSeal(G, (z) => SUITED[z] === q.s);
          } else {
            prevFull = G.full;
            c = extraCopy(q);
            how = 'new';
          }
          twins.push({ dup: [q.twin.id, c.id], was, full: prevFull });
        } else {
          c =
            couldBe(G, q).filter(free)[0] ||
            unseenCards(G).filter((item) => free(item) && item.ins !== 'chaos' && item.r === q.r)[0];
          if (c) {
            turn(q, c);
          } else {
            c = extraCopy(q);
            how = 'new';
            msgs.push(
              'I added an extra ' +
                SG.cardName(c) +
                ' to your deck, because the game shows one more than I had.'
            );
          }
        }
        add.push(c.id);
      }
      pairs.push([q, c, how]);
    });
  }

  if (!ask) {
    G.notes = G.notes.filter(
      (q) => !q.moved && !(q.msg && q.msg.indexOf('The game shows ') === 0)
    );
    G.hand = G.hand.filter((i) => keep.indexOf(i) >= 0).concat(add);
  } else {
    G.notes = G.notes.filter((q) => !q.moved).concat([ask]);
  }

  if (!ask) {
    if (N.plays != null) {
      G.plays = N.plays;
      if (!G.used && !G.gone.length) G.base.plays = N.plays;
    }
    if (N.discards != null) {
      G.discards = N.discards;
      if (!G.used && !G.gone.length) G.base.discards = N.discards;
    }
    if (
      N.score != null &&
      N.score !== G.score &&
      !(G.last && G.used && N.score <= G.last.before)
    ) {
      if (G.last && G.used) compareScore(G, rt, N.score - G.last.before, SG);
      G.score = N.score;
      settle(G, SG);
    }
  }

  // Insignia + vision telemetry + visual left-to-right order preservation
  const found: string[] = [];
  const lost: string[] = [];
  const size = whole && !ask ? N.left! + cards.length + G.gone.length : null;
  const tick = (G.tick = (G.tick || 0) + 1);
  if (N.left != null) G.left = N.left;
  if (ask || (leftIds.length && !start && !G.gone.some((i) => leftIds.indexOf(i) >= 0))) {
    G.lost = 1;
  } else if (size != null) {
    G.lost = size === G.deck.length || size === G.size ? 0 : 1;
  }

  const orderedPairs: Array<{ id: number; visualIndex: number }> = [];

  pairs.forEach((p, pairIdx) => {
    const seenIns = p[0].ins;
    const c = p[1];
    const kept = p[2] === 'kept';
    c.at = tick;
    c.vSure = Boolean(p[0].sure);
    c.vScore = p[0].score;
    c.vMargin = p[0].margin;
    const visIdx = typeof p[0].visualIndex === 'number' ? p[0].visualIndex : pairIdx;
    c.visualIndex = visIdx;
    orderedPairs.push({ id: c.id, visualIndex: visIdx });

    if (!kept) {
      delete c.saw;
      delete c.pend;
    }
    const was = c.saw;
    if (!clearly(p[0])) {
      if (!kept && p[2] !== 'new' && !ask) askWhich(G, c);
      if (
        seenIns === '?' &&
        !c.mine &&
        !c.ins &&
        !c.plain &&
        !G.notes.some((q) => q.mark === c.id)
      ) {
        G.notes.push({ mark: c.id });
      }
      return;
    }
    c.saw = seenIns!;
    G.notes = G.notes.filter((q) => q.mark !== c.id && q.which !== c.id);
    if (c.pend) {
      delete c.pend;
      c.over = seenIns!;
      return;
    }
    if (seenIns === faceOf(c)) {
      if (!kept && !ask && otherCopies(G, c).some((o) => faceOf(o) === seenIns)) {
        askWhich(G, c);
      }
      return;
    }
    const used = kept && was != null && was === faceOf(c) && Boolean(seenIns);
    if (
      !used &&
      p[2] !== 'new' &&
      !ask &&
      !(kept && was != null) &&
      faceOf(c) &&
      (!seenIns || copied(G, p[0], 0))
    ) {
      const prevFull = G.full;
      let d: GameCard | undefined = copied(G, p[0], 0) ? undefined : couldBe(G, p[0])[0];
      let oldSuit: number | null = null;
      if (d) {
        oldSuit = d.s;
        becomeSuit(d, c.s);
        useUpSeal(G, (z) => SUITED[z] === d!.s);
      } else {
        d = extraCopy(p[0]);
        d.ins = seenIns!;
      }
      d.saw = seenIns!;
      d.at = tick;
      d.vSure = Boolean(p[0].sure);
      d.vScore = p[0].score;
      d.vMargin = p[0].margin;
      d.visualIndex = visIdx;
      delete c.saw;
      const hi = G.hand.indexOf(c.id);
      if (hi >= 0) G.hand[hi] = d.id;
      const oi = orderedPairs.findIndex((o) => o.id === c.id);
      if (oi >= 0) orderedPairs[oi].id = d.id;
      twins.push({ dup: [c.id, d.id], was: oldSuit, full: prevFull });
      return;
    }
    if (c.mine && !used) return;
    if (seenIns) {
      found.push(SG.cardName(c) + ' has ' + INS[seenIns]);
      if (still && (used || (kept && was === ''))) {
        useUpSeal(G, (z) => MARKS[z] === seenIns);
      }
    } else {
      lost.push(
        SG.cardName(c) + ' has no Insignia, so I removed ' + (INS[c.ins] || c.ins).split(' (')[0]
      );
    }
    c.ins = seenIns!;
    delete c.mine;
    delete c.over;
    delete c.plain;
  });

  if (!ask) {
    G.visualOrder = orderedPairs
      .sort((a, b) => a.visualIndex - b.visualIndex)
      .map((o) => o.id)
      .filter((id) => G.hand.indexOf(id) >= 0);
  }

  G.notes = G.notes.concat(twins);
  if (found.length) msgs.push('Read from your cards: ' + joinList(found) + '.');
  if (lost.length) msgs.push('On screen, your ' + joinList(lost) + '. If that’s wrong, put it back with Edit.');
  msgs.forEach((t) => G.notes.push({ msg: t }));
  rt.upIds = [];
  rt.liveScore = null;
  rt.phase = hasWon(G) ? 'SHOP' : 'HAND_STABLE';
  return true;
}

/**
 * Bring Table Service in line with the screen.
 */
export function syncShop(
  G: AppState,
  rt: SyncRuntime,
  R: VisionReading,
  live: boolean,
  SG: EngineLike
): void {
  const N = R.num || {};
  const list = (R.offers || [])
    .filter((o): o is NonNullable<typeof o> & { key: string } => Boolean(o && o.key))
    .map((o) => makeOffer(o.key, SG, o.price));
  const msgs: string[] = [];
  const sameOffer = (a: { kind: string; key: string | number }, b: { kind: string; key: string | number }) =>
    a.kind === b.kind && a.key === b.key;

  if (live && !hasWon(G) && G.hand.length) {
    const seenUp =
      rt.upIds.length > 0 &&
      !G.notes.some((q) => q.moved) &&
      rt.upIds.every((i) => G.hand.indexOf(i) >= 0) &&
      G.plays > 0;
    G.notes = G.notes.filter((q) => !q.moved);
    const points = rt.liveScore != null && rt.liveScore > G.score ? rt.liveScore - G.score : null;
    if (seenUp && rt.upIds.length > 1) {
      const baseOrder = handCards(G, SG).map((c) => c.id);
      const upSet = new Set(rt.upIds);
      let p = 0;
      G.visualOrder = baseOrder.map((id) => (upSet.has(id) ? rt.upIds[p++] : id));
    }
    const ids = seenUp ? playedSet(G, rt.upIds, points, SG) : [];
    const more = ids.length - rt.upIds.length;
    if (seenUp) performAction(G, rt, 'play', ids, points, SG);
    if (!hasWon(G)) {
      G.score = Math.max(G.target, rt.liveScore || 0);
      settle(G, SG);
    }
    G.notes.push({
      msg:
        seenUp && G.last
          ? 'Table Service is open, so I counted ' +
            G.last.cards.join(', ') +
            ' as your winning play. ' +
            (more ? 'I only saw ' + rt.upIds.length + ' of them raised, but the score fits ' + ids.length + '. ' : '') +
            'If that’s wrong, press Undo.'
          : 'Table Service is open, so I marked this round as won. I didn’t see your last play, so if one of your Informants’ numbers changed, update it.',
    });
  }

  reconcileSidebar(G, R.sidebar, SG, msgs);

  const tag: Array<ShopOffer | BoughtItem | null> = list.map(() => null);
  const blur = unreadCount(R);
  const waits = G.got.filter((g) => g.wait);
  const asked = G.ask && G.ask.round === G.round ? G.ask.items : [];

  function pull(q: ShopOffer | BoughtItem): boolean {
    const z = list.findIndex((o, k) => !tag[k] && sameOffer(o, q));
    if (z >= 0) tag[z] = q;
    return z >= 0;
  }

  let gone = G.offers.filter((o) => !pull(o));
  let away = waits.filter((g) => !pull(g));
  let back = asked.filter(pull);
  const fresh = tag.filter((q) => !q).length;
  let keep: ShopOffer[] = [];
  let yes: ShopOffer[] = [];
  let ask: ShopOffer[] = [];
  let fee = 0;
  let paidOther = 0;

  const rolled =
    G.offers.length + waits.length + asked.length > 0 &&
    (N.reroll != null ? N.reroll > G.reroll : fresh > 1 && gone.length + away.length > 0);
  if (rolled || (!live && fresh)) {
    away = waits;
    back = [];
  }
  if (rolled) {
    if (N.reroll == null) fee = G.reroll;
    else for (let c = G.reroll; c < N.reroll; c++) fee += c;
  }

  const addPaid = (a: number, g: BoughtItem) => a + g.paid;
  const was =
    G.money == null || G.paid ? null : G.money + waits.reduce(addPaid, 0) + G.owed;
  const spent =
    was == null || N.money == null ? null : was - fee - away.reduce(addPaid, 0) - N.money;

  away.forEach((g) => {
    g.wait = false;
    g.paid = 0;
  });

  if (spent != null && spent < 0 && !gone.length && !rolled && !fresh) {
    const done = G.got.find((g) => g.out && !g.back);
    if (done) done.back = -spent;
    else if (G.seals.indexOf('dataleak') < 0 && G.infs.some((q) => saleOf(q, SG) === -spent)) {
      G.sold = -spent;
    }
  }

  const refund =
    gone.length && !rolled && !fresh && spent != null && (!blur || (gone.length === 1 && spent > 0))
      ? refundOf(G, rt, gone, spent, SG)
      : 0;

  if (gone.length && (live || (!fresh && !rolled))) {
    if (refund) {
      yes = gone;
    } else if (!rolled && blur >= gone.length && !(spent != null && spent > 0)) {
      keep = gone;
    } else if (spent === 0) {
      keep = rolled || fresh ? [] : gone;
    } else if (spent == null) {
      ask = rolled || fresh >= gone.length ? [] : gone;
    } else if (spent < 0) {
      ask = gone;
    } else {
      const all = gone.reduce((a, o) => a + o.price, 0);
      const ways = sumTo(gone, spent);
      const odd = gone.filter((o) => o.check);
      if (spent === all && !rolled && !fresh) yes = gone;
      else if (ways.length === 1) yes = ways[0];
      else if (!rolled && !fresh && gone.length === 1 && !odd.length && spent <= 20) {
        yes = gone;
        paidOther = spent;
      } else if (!rolled && !fresh && odd.length === 1) {
        const x = odd[0];
        const real = spent - all + x.price;
        const y =
          real > 0 && real <= 20 ? makeOffer(x.kind + ':' + String(x.key), SG, real) : null;
        if (y && !y.check) {
          if (y.kind === 'inf' && x.kind === 'inf') {
            y.v = x.v;
            y.cur = x.cur;
          }
          yes = gone.map((o) => (o === x ? y : o));
          gone = yes;
        }
      }
      const left = gone.filter((o) => yes.indexOf(o) < 0);
      if (!yes.length) ask = gone;
      else if (!rolled && left.length) {
        if (blur >= left.length) keep = left;
        else if (!fresh) ask = left;
      }
    }
  }

  G.owed =
    gone.length || away.length || rolled || !(spent != null && spent > 0)
      ? N.money == null && !gone.length
        ? G.owed
        : 0
      : spent!;

  G.offers = list
    .map((o, k) => {
      const q = tag[k];
      if (q && waits.indexOf(q as BoughtItem) >= 0) return (q as BoughtItem).wait ? null : o;
      if (!q || (asked.indexOf(q as ShopOffer) >= 0 && back.indexOf(q as ShopOffer) < 0)) return o;
      const prev = q as ShopOffer;
      if (prev.price === o.price || o.check) return prev;
      if (o.kind === 'inf' && prev.kind === 'inf') {
        o.v = prev.v;
        o.cur = prev.cur;
      }
      return o;
    })
    .filter((x): x is ShopOffer => Boolean(x))
    .concat(keep);

  if (back.length && G.ask) {
    G.ask.items = asked.filter((o) => back.indexOf(o) < 0);
    if (!G.ask.items.length) G.ask = null;
  }
  askAbout(G, ask, was, N.money ?? null);

  yes.forEach((o) => {
    const sum = refund || G.sold || 0;
    const k =
      o.kind === 'inf' && o.emo !== 'fervour' && sum && G.infs.length >= maxInfOf(G)
        ? whoSold(G, rt, o, sum, SG)
        : -1;
    const out = k >= 0 ? dropInf(G, k, SG) : null;
    if (o.kind === 'inf') G.sold = out ? 0 : sum;
    recordGot(
      G,
      o,
      SG,
      out
        ? { out, back: sum }
        : paidOther && o.kind === 'inf'
          ? {
              note:
                'I read a price of ' +
                o.price +
                ' for ' +
                offerName(o, SG) +
                ', but you paid ' +
                paidOther +
                '. Check its emotion under Informants.',
            }
          : undefined
    );
  });

  if (N.money != null) {
    G.money = N.money;
    G.paid = 0;
    G.notes = G.notes.filter((q) => !q.info);
    G.got.forEach((g) => {
      if (g.wait && G.money != null) {
        g.paid = Math.min(G.money, g.o.price);
        G.money -= g.paid;
      }
    });
  }
  if (N.reroll != null) G.reroll = N.reroll;
  else if (rolled) G.reroll++;
  rt.said = yes.length ? ' Counted as bought: ' + joinList(yes.map((o) => offerName(o, SG))) + '.' : '';
  msgs.forEach((t) => G.notes.push({ msg: t }));
  rt.phase = 'SHOP';
  // Clear round-end score trackers ONLY AFTER syncShop has used rt.liveScore to reconcile the winning play,
  // so stale scores from this round can never leak into the next round.
  rt.still = { v: null, n: 0 };
  rt.stillMs = 0;
  rt.liveScore = null;
}

/**
 * Pure, deterministic processing of a single static screenshot/pasted image reading.
 */
export function processStaticReading(
  stateIn: AppState,
  runtimeIn: SyncRuntime,
  readingIn: VisionReading,
  SG: EngineLike
): SyncOutput {
  const G = cloneState(stateIn);
  const rt = cloneRuntime(runtimeIn);
  const r: VisionReading = JSON.parse(JSON.stringify(readingIn));

  if (r.kind || r.err) rt.lastVision = visionSummary(r);

  if (r.err) {
    return {
      state: G,
      runtime: rt,
      dirty: false,
      changed: false,
      message: { text: 'Screen reader error: ' + r.err, kind: 'bad' },
      synced: 'error',
    };
  }

  if (r.kind === 'hand') {
    const cards = r.cards || [];
    const bad = cards.filter((c) => !c.sure).length;
    const ok = syncHand(G, rt, r, false, SG);
    const bl = blanksMsg(r);
    return {
      state: ok ? G : stateIn,
      runtime: rt,
      dirty: ok,
      changed: ok,
      message: {
        text:
          'Read ' +
          cards.length +
          ' cards.' +
          (r.holes
            ? ' I think I missed ' + (r.holes > 1 ? 'some' : 'one') + ', so check your hand.'
            : bad
              ? ' I’m unsure about ' + bad + ', so check your hand.'
              : '') +
          bl,
        kind: r.holes || bad || bl ? 'bad' : '',
      },
      synced: ok ? 'hand' : null,
    };
  }

  if (r.kind === 'shop') {
    syncShop(G, rt, r, false, SG);
    return {
      state: G,
      runtime: rt,
      dirty: true,
      changed: true,
      openShop: true,
      message: { text: shopSaid(r) + rt.said, kind: unreadCount(r) ? 'bad' : '' },
      synced: 'shop',
    };
  }

  return {
    state: G,
    runtime: rt,
    dirty: false,
    changed: false,
    message: {
      text: 'I couldn’t find any cards or shop items in that picture. Try a full-screen screenshot.',
      kind: 'bad',
    },
    synced: null,
  };
}

/**
 * Pure, deterministic processing of a live-watch frame reading (extracted from seen()).
 */
export function processLiveReading(
  stateIn: AppState,
  runtimeIn: SyncRuntime,
  readingIn: VisionReading,
  SG: EngineLike,
  opts?: LiveReadingOptions
): SyncOutput {
  const G = cloneState(stateIn);
  const rt = cloneRuntime(runtimeIn);
  rt.stillMs = rt.stillMs || 0;
  rt.seenMs = rt.seenMs || 0;
  rt.aimMs = rt.aimMs || 0;
  rt.oddMs = rt.oddMs || 0;
  rt.blindMs = rt.blindMs || 0;

  const useTime = opts != null && (opts.dtMs != null || opts.native === true);
  const native = Boolean(opts?.native);
  const dtMs =
    opts?.dtMs != null && Number.isFinite(opts.dtMs) && opts.dtMs > 0
      ? Math.min(5000, Math.max(1, opts.dtMs))
      : 700;

  const r: VisionReading = JSON.parse(JSON.stringify(readingIn));

  if (r.kind || r.err) rt.lastVision = visionSummary(r);

  // Surface vision worker errors cleanly instead of treating them as silent blank frames.
  if (r.err) {
    return {
      state: G,
      runtime: rt,
      dirty: false,
      changed: false,
      message: { text: 'Screen reader error: ' + r.err, kind: 'bad' },
      synced: 'error',
    };
  }

  let message: SyncOutput['message'];

  if (r.kind === 'shop') {
    if (hasWon(G)) {
      rt.still = { v: null, n: 0 };
      rt.stillMs = 0;
      rt.liveScore = null;
    }
    (r.offers || []).forEach((o, k) => {
      const m = rt.shopMem[k];
      if (o && o.key && o.price == null && m && m.key === o.key) o.price = m.price;
      if (o && o.key) rt.shopMem[k] = { key: o.key, price: o.price ?? null };
      else if (!o) rt.shopMem[k] = null;
    });
  } else if (r.kind) {
    rt.shopMem = [];
  }

  if (r.kind === 'hand') {
    const N = r.num || {};
    const cards = r.cards || [];
    const now = [N.plays, N.discards, N.round];
    if (now.some((v, k) => v != null && rt.insAt[k] != null && v !== rt.insAt[k])) {
      rt.insMem = {};
    }
    rt.insAt = now.map((v, k) => (v == null ? rt.insAt[k] : v));
    const mem: SyncRuntime['insMem'] = {};
    const odd = cards
      .filter((c) => c.ins === '?')
      .map((c) => c.r + '.' + c.s)
      .join();
    if (odd && odd === rt.oddSig) {
      rt.oddN++;
      rt.oddMs += dtMs;
    } else {
      rt.oddN = 1;
      rt.oddMs = 0;
    }
    rt.oddSig = odd;
    const oddReady = useTime ? rt.oddN >= 3 && rt.oddMs >= (native ? 2500 : 4900) : rt.oddN >= 8;
    cards.forEach((c) => {
      const id = c.r + '.' + c.s;
      const two = cards.filter((q) => q.r === c.r && q.s === c.s).length > 1;
      if (c.ins === '?' && !oddReady) c.ins = null;
      if (two) return;
      let m = rt.insMem[id] || {};
      if (c.ins != null) {
        m = { last: c.ins, sure: c.ins === m.last ? c.ins : m.sure };
      } else if (m.sure != null) {
        c.ins = m.sure as VisionCard['ins'];
      }
      mem[id] = m;
    });
    rt.insMem = mem;
  }

  const n = (r.num = r.num || {});
  const sig = sigOf(r);

  if (n.score != null) {
    if (n.score === rt.still.v) {
      rt.still.n++;
      rt.stillMs += dtMs;
    } else {
      rt.still = { v: n.score, n: 1 };
      rt.stillMs = 0;
    }
    const scoreLatch = useTime
      ? rt.still.n >= 2 && rt.stillMs >= (native ? 250 : 700)
      : rt.still.n >= 2;
    const scoreSettled = useTime
      ? rt.still.n >= 3 && rt.stillMs >= (native ? 500 : 1400)
      : rt.still.n > 2;
    if (scoreLatch && rt.still.v != null && rt.still.v > G.score) {
      rt.liveScore = rt.still.v;
    }
    n.score = scoreSettled ? rt.still.v : null;
  } else {
    n.score = null;
  }
  if (n.score != null && n.score > G.score) rt.liveScore = n.score;

  if (n.target != null) {
    if (n.target === rt.aim.v && n.round === rt.aim.round) {
      rt.aim.n++;
      rt.aimMs += dtMs;
    } else {
      rt.aim = { v: n.target, round: n.round, n: 1 };
      rt.aimMs = 0;
    }
    const aimReady = useTime ? rt.aim.n >= 2 && rt.aimMs >= (native ? 300 : 700) : rt.aim.n >= 2;
    if (!aimReady) n.target = null;
  }

  // Score settled after a play on an unchanged hand signature
  if (
    r.kind === 'hand' &&
    sig === rt.lastSig &&
    G.last &&
    G.used &&
    !G.notes.some((q) => q.moved) &&
    n.score != null &&
    n.score > G.last.before &&
    n.score !== G.score
  ) {
    compareScore(G, rt, n.score - G.last.before, SG);
    G.score = n.score;
    settle(G, SG);
    return {
      state: G,
      runtime: rt,
      dirty: true,
      changed: true,
      synced: 'score',
    };
  }

  if (!r.kind) {
    const prevBlindMs = rt.blindMs;
    rt.blind++;
    rt.blindMs += dtMs;
    const hitBlind = useTime ? prevBlindMs < 17500 && rt.blindMs >= 17500 : rt.blind === 25;
    if (hitBlind) {
      message = {
        text: 'Watching, but I can’t see your cards or Table Service. Make sure you shared the screen the game is on.',
        kind: 'bad',
      };
    }
    return { state: G, runtime: rt, dirty: false, changed: false, message, synced: null };
  }

  if (useTime ? rt.blindMs >= 17500 : rt.blind >= 25) {
    message = { text: 'Watching.', kind: 'live' };
  }
  rt.blind = 0;
  rt.blindMs = 0;

  if (r.kind === 'hand') {
    const cards = r.cards || [];
    const up = matchIds(G, cards.filter((c) => c.up), SG);
    const all = !r.holes && cards.length < G.hand.length ? matchIds(G, cards, SG) : null;
    if (all) {
      const out = (up || []).concat(G.hand.filter((i) => all.indexOf(i) < 0));
      const key = out.slice().sort().join();
      if (
        rt.upIds.length &&
        out.length <= 5 &&
        out.length > rt.upIds.length &&
        rt.upIds.every((i) => out.indexOf(i) >= 0) &&
        key === rt.outKey
      ) {
        rt.upIds = out;
      } else if (up && up.length && !up.every((i) => rt.upIds.indexOf(i) >= 0)) {
        rt.upIds = up;
      }
      rt.outKey = key;
      rt.phase = 'PLAY_PENDING';
    } else if (up && up.length) {
      rt.upIds = up;
      rt.phase = 'PLAY_PENDING';
    }

    if (r.holes || cards.some((c) => !c.sure)) {
      const canFallbackSync =
        !r.holes &&
        cards.length > 0 &&
        cards.every((c) => c.r >= 2 && c.s >= 0) &&
        sig !== rt.lastSig;
      if (sig === rt.seenSig) {
        const prevSeenMs = rt.seenMs;
        rt.seenN++;
        rt.seenMs += dtMs;
        const partUnsure = cards.length < Math.min(n.handSize || G.handSize, G.deck.length);
        const fallbackMs = partUnsure ? (native ? 2500 : 4900) : native ? 2000 : 3500;
        const fallbackReady =
          canFallbackSync &&
          (useTime ? rt.seenN >= 3 && rt.seenMs >= fallbackMs : rt.seenN >= (partUnsure ? 8 : 6));
        if (fallbackReady) {
          const ok = syncHand(G, rt, r, true, SG, true);
          if (ok) rt.lastSig = sig;
          rt.late = ok && n.target == null ? { was: G.target } : null;
          const unsureCount = cards.filter((c) => !c.sure).length;
          return {
            state: ok ? G : stateIn,
            runtime: rt,
            dirty: ok,
            changed: ok,
            message: ok
              ? {
                  text:
                    'Watching. I’m unsure about ' +
                    unsureCount +
                    ' card' +
                    (unsureCount === 1 ? '' : 's') +
                    ' — check your hand.',
                  kind: 'bad',
                }
              : message,
            synced: ok ? 'hand' : null,
          };
        }
        const warnBad =
          sig !== rt.lastSig &&
          (useTime ? rt.seenN >= 3 && prevSeenMs < 3500 && rt.seenMs >= 3500 : rt.seenN === 6);
        if (warnBad) {
          message = {
            text: 'Watching, but one of your cards is hard to read. Check your hand.',
            kind: 'bad',
          };
        }
      } else {
        rt.seenSig = sig;
        rt.seenN = 1;
        rt.seenMs = 0;
      }
      return { state: G, runtime: rt, dirty: false, changed: false, message, synced: null };
    }
  }

  // Late target backfill
  if (
    r.kind === 'hand' &&
    sig === rt.lastSig &&
    rt.late &&
    n.target != null &&
    n.target >= 100 &&
    n.round === G.round &&
    G.target === rt.late.was
  ) {
    rt.late = null;
    G.target = n.target;
    settle(G, SG);
    const bl = blanksMsg(r);
    return {
      state: G,
      runtime: rt,
      dirty: true,
      changed: true,
      message: {
        text: 'Watching. I can see your hand (' + (r.cards || []).length + ' cards).' + bl,
        kind: bl ? 'bad' : 'live',
      },
      synced: 'hand',
    };
  }

  if (sig !== rt.seenSig) {
    rt.seenSig = sig;
    rt.seenN = 1;
    rt.seenMs = 0;
    return { state: G, runtime: rt, dirty: false, changed: false, message, synced: null };
  }

  rt.seenN++;
  rt.seenMs += dtMs;
  const part =
    r.kind === 'hand' &&
    (r.cards || []).length < Math.min(n.handSize || G.handSize, G.deck.length);
  const partialReady = useTime
    ? rt.seenN >= 3 && rt.seenMs >= (native ? 2500 : 4900)
    : rt.seenN >= 8;
  const ready = useTime
    ? part
      ? partialReady
      : r.kind === 'shop'
        ? rt.seenN >= (native ? 2 : 3) && rt.seenMs >= (native ? 450 : 1400)
        : rt.seenN >= 2 && rt.seenMs >= (native ? 350 : 700)
    : rt.seenN >= (part ? 8 : r.kind === 'shop' ? 3 : 2);
  if (!ready || sig === rt.lastSig) {
    return { state: G, runtime: rt, dirty: false, changed: false, message, synced: null };
  }

  if (r.kind === 'hand') {
    const ok = syncHand(G, rt, r, true, SG, partialReady);
    if (ok) rt.lastSig = sig;
    rt.late = ok && n.target == null ? { was: G.target } : null;
    const bl = blanksMsg(r);
    return {
      state: ok ? G : stateIn,
      runtime: rt,
      dirty: ok,
      changed: ok,
      message: ok
        ? {
            text: 'Watching. I can see your hand (' + (r.cards || []).length + ' cards).' + bl,
            kind: bl ? 'bad' : 'live',
          }
        : message,
      synced: ok ? 'hand' : null,
    };
  }

  rt.lastSig = sig;
  syncShop(G, rt, r, true, SG);
  return {
    state: G,
    runtime: rt,
    dirty: true,
    changed: true,
    openShop: true,
    message: {
      text: 'Watching. Table Service is open.' + rt.said + ' ' + shopSaid(r),
      kind: unreadCount(r) ? 'bad' : 'live',
    },
    synced: 'shop',
  };
}
