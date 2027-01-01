import { describe, expect, it } from 'vitest';
import { createEngine, SG } from '../../src/engine';
import type { Card, Informant, ShopOffer, SolverState } from '../../src/engine/types';

const { context, scorePlay, bestPlay, P, simRound, start, policyDiscard, reference, rollout } = SG._test;

const SU: Record<string, number> = { R: 0, F: 1, S: 2, M: 3 };
const RA: Record<string, number> = { J: 11, Q: 12, K: 13, A: 14 };

function cards(str: string): Card[] {
  return str.split(' ').map((t, id) => {
    const [base, ins = '', emo = ''] = t.split(':');
    const s = base.slice(-1);
    const r = base.slice(0, -1);
    return { id, r: RA[r] || +r, s: SU[s], ins, emo };
  });
}

function inf(key: string, o: Partial<Informant> = {}): Informant {
  const def = SG.INF[key];
  return {
    key,
    v: o.v ?? def.v.map((q) => q[1]),
    cur: o.cur ?? (def.cur || []).map((q) => q[1]),
    emo: o.emo ?? '',
    fated: o.fated,
  };
}

function lv(o?: Record<number, number>): number[] {
  const l = Array<number>(9).fill(1);
  if (o) {
    for (const k of Object.keys(o)) l[+k] = o[+k];
  }
  return l;
}

interface ScoreOpts {
  lv?: Record<number, number>;
  inf?: Informant[];
  deck?: Card[];
  full?: number;
  plays?: number;
  disc?: number;
  lurk?: number;
}

function score(str: string, o: ScoreOpts = {}): number {
  return scorePlay(
    cards(str),
    context({ levels: lv(o.lv), informants: o.inf || [], deck: o.deck, fullSize: o.full }),
    o.plays ?? 4,
    o.disc ?? 4,
    o.lurk || 0,
  );
}

function handType(str: string): string {
  score(str);
  return SG.HANDS[P.type].name;
}

const deckAll: Card[] = [];
for (let s = 0; s < 4; s++) {
  for (let r = 2; r <= 14; r++) {
    deckAll.push({ id: s * 13 + r - 2, r, s, ins: '', emo: '' });
  }
}

function makeState(
  handStr: string,
  o: { gone?: Card[]; lv?: Record<number, number>; inf?: Informant[]; rem?: number; plays?: number; disc?: number } = {},
): SolverState {
  const hand = cards(handStr)
    .map((c) => deckAll.find((d) => d.r === c.r && d.s === c.s)!)
    .sort(SG.byRank);
  return {
    hand,
    deck: deckAll.filter((d) => !hand.includes(d) && !(o.gone || []).includes(d)),
    allDeck: deckAll,
    fullSize: 52,
    levels: lv(o.lv),
    informants: o.inf || [],
    remaining: o.rem ?? 0,
    plays: o.plays ?? 4,
    discards: o.disc ?? 4,
    handSize: 8,
  };
}

const oi = (key: string, price: number, o?: Partial<Informant>): ShopOffer => ({
  kind: 'inf',
  price,
  ...inf(key, o),
});
const ol = (key: number): ShopOffer => ({ kind: 'lager', key, price: 3 });
const os = (key: string, price = 2): ShopOffer => ({ kind: 'seal', key, price });

function runShop(o: {
  lv?: Record<number, number>;
  inf?: Informant[];
  seals?: string[];
  deck?: Card[];
  max?: number;
  money?: number | null;
  t: number[];
  offers: ShopOffer[];
}) {
  return SG.shop(
    {
      levels: lv(o.lv),
      informants: o.inf || [],
      seals: o.seals || ['', ''],
      allDeck: o.deck || deckAll,
      fullSize: 52,
      handSize: 8,
      plays: 4,
      discards: 4,
      maxInf: o.max || 5,
      money: o.money ?? null,
      targets: o.t,
      offers: o.offers,
    },
    { ms: 1500 },
  );
}

describe('Real in-game results', () => {
  it('matches guide and screenshot totals', () => {
    expect(score('AM') + score('KM KR')).toBe(121);
    const crescent = inf('crescent', { emo: 'cunning' });
    const synergy = inf('synergy', { emo: 'delight' });
    expect(score('AM AR KM KR', { lv: { 2: 2 }, inf: [crescent, synergy] })).toBe(4860);

    const steps = (order: Informant[]) => {
      const st: [string, number, number][] = [];
      scorePlay(cards('AM AR KM KR'), context({ levels: lv({ 2: 2 }), informants: order }), 4, 4, 0, st);
      return st.map((s) => `${s[1]}x${s[2]}`);
    };
    expect(steps([synergy, crescent]).includes('162x15')).toBe(true);
    expect(
      steps([crescent, synergy]).includes('162x30') &&
        score('AM AR KM KR', { lv: { 2: 2 }, inf: [crescent, inf('synergy')] }) === 162 * 20,
    ).toBe(true);

    const five = [inf('frost'), inf('bloodrose'), crescent, inf('synergy'), inf('acquaintances')];
    expect(score('7S 7F', { lv: { 1: 2, 2: 4 }, inf: five })).toBe(1888);
    expect(score('4M 4F 3R 3F', { lv: { 1: 2, 2: 4 }, inf: five })).toBe(6786);
    expect(
      score('10F 7F 5F 3F 2F', { lv: { 2: 2 }, inf: [crescent, inf('twin'), inf('acquaintances'), synergy] }),
    ).toBe(3234);
    expect(score('2M 2R 3M 3R', { lv: { 2: 2 } })).toBe((60 + 10) * 4);
    expect(score('2M 3M 4M 5M 7M', { lv: { 5: 3 } })).toBe((80 + 21) * 12);
    expect(score('2M 3M 4M 5M 7M', { lv: { 5: 5 } })).toBe((110 + 21) * 18);
  });
});

describe('Hand types', () => {
  it('classifies poker hands and edge cases accurately', () => {
    expect(handType('9M 8M 7M 6M 5M')).toBe('Straight Flush');
    expect(handType('AM KR QM JM 10M')).toBe('Straight');
    expect(handType('AM 2R 3M 4M 5M')).toBe('Straight');
    expect(handType('QM KR AM 2M 3M')).toBe('High Card');
    expect(handType('9M 9R 9S 9F 2M')).toBe('Four of a Kind');
    expect(handType('9M 9R 9S 2F 2M')).toBe('Full House');
    expect(handType('9M 7M 5M 2M')).toBe('High Card');
    expect(handType('9M 8R 7M 6M')).toBe('High Card');
    expect(handType('9M 7M 5M 2M KR:morph')).toBe('Flush');
    expect(handType('9M 9R 9S 9F 9M')).toBe('Four of a Kind');
  });
});

describe('Which cards count', () => {
  it('selects scoring cards according to hand type, Chaos, and Radiatio', () => {
    expect(score('KM 9R 4S')).toBe(20);
    expect(score('8M 8R AS KF QF')).toBe((30 + 16) * 2);
    expect(score('8M 8R 3S:chaos')).toBe((30 + 16 + 50) * 2);
    expect(score('8M 8R AS', { inf: [inf('radiatio')] })).toBe((30 + 16 + 11) * 2);
  });
});

describe('Informants and insignias', () => {
  it('computes all Informant and Insignia effects', () => {
    expect(score('8M 8R', { inf: [inf('crescent')] })).toBe(46 * 5);
    expect(score('8M 8R', { inf: [inf('acquaintances'), inf('silverium')] })).toBe(46 * 8);
    expect(score('8M 8R', { inf: [inf('cornered')], disc: 2 })).toBe(46 * 17);
    expect(score('8M 8R', { inf: [inf('cornered')], disc: 1 })).toBe(46 * 2);
    expect(score('8M 8R', { inf: [inf('twin', { cur: [16] })] })).toBe(46 * (2 + 16 + 8));
    expect(
      score('8M 8R', { inf: [inf('throes')], plays: 1 }) / score('8M 8R', { inf: [inf('throes')], plays: 2 }),
    ).toBe(3);
    expect(score('9M 9R 9S 2F 2M', { inf: [inf('synergy')] })).toBe((60 + 31 + 60) * 6);
    expect(score('8M 8R 3S', { inf: [inf('duality')] })).toBe(46 * 17);
    expect(score('8M 8R 3S 4S 6F', { inf: [inf('complete')] })).toBe(46 * 2);
    expect(score('KM KR', { inf: [inf('encore')] })).toBe((30 + 40) * 2);
    expect(score('9M 7M 5M 2M', { inf: [inf('clemency')] })).toBe((50 + 23) * 6);
    expect(score('9M 8R 7M 6M 2S', { inf: [inf('clemency')] })).toBe((40 + 30) * 4);
    expect(score('10M 8R 7M 5M 4S', { inf: [inf('leap')] })).toBe((40 + 34) * 4);
    expect(score('10M 8R 7M 5M 2R', { inf: [inf('alliance')] })).toBe((50 + 32) * 6);
    expect(score('8M:bellow 8R:seize')).toBe((46 + 30) * 6);
    expect(score('8M 8R:sacrifice')).toBe(46 * 4);
    expect(score('8M 8R', { lurk: 1 })).toBe(46 * 3);
    expect(score('8M 8R::delight')).toBe(46 * 3);
  });
});

describe('Best move solver', () => {
  it('takes an immediate winning flush', () => {
    const res = SG.solve(makeState('AM KM QM JM 9M 10S 8S 7F', { rem: 225 }));
    expect(`${res.options[0].kind} ${res.options[0].score}`).toBe('play 600');
  });

  it('discards only non-Rose cards when drawing to a 4-card flush', () => {
    const st = makeState('AR KR QR 9R 5M 4S 3F 2S', { rem: 300 });
    const res = SG.solve(st);
    const b = res.options[0];
    expect(b.kind).toBe('discard');
    expect(SG.pick(st.hand, b.mask).every((c) => c.s !== 0)).toBe(true);
  });

  it('evaluates Lounge II round 8 and last-play no-discard states without error', () => {
    const r1 = SG.solve(
      makeState('QM 7S 7F 5M 4M 4S 4F 3R', {
        rem: 4500,
        lv: { 2: 4 },
        inf: [inf('frost'), inf('bloodrose'), inf('crescent', { emo: 'cunning' }), inf('synergy'), inf('acquaintances')],
      }),
    );
    expect(r1.options[0].kind).toBe('play');
    expect(r1.options[0].win).toBe(1);

    const r2 = SG.solve(makeState('QM 7S 7F 5M 4M 4S KF 3R', { rem: 900, plays: 1, disc: 0 }));
    expect(r2.options[0].kind).toBe('play');
  });
});

describe('Table Service shop recommender', () => {
  it('prefers Two Pair Lager in a Two Pair build', () => {
    const r = runShop({
      lv: { 2: 2 },
      inf: [inf('synergy'), inf('acquaintances')],
      t: [3000, 4500, 6000, 7000],
      offers: [ol(2), ol(7)],
    });
    expect(r.singles[0].gain).toBeGreaterThan(r.singles[1].gain + 0.05);
    expect(r.best.ids).toContain(0);
  });

  it('values a dead suit crown at zero and recommends the live suit crown alone', () => {
    const noRose = deckAll.map((c) => ({ ...c, s: c.s === 0 ? 3 : c.s === 2 ? 1 : c.s }));
    const r = runShop({
      deck: noRose,
      lv: { 5: 2 },
      t: [1000, 1500, 2000, 3000],
      offers: [oi('bloodrose', 5), oi('crescent', 5)],
    });
    expect(r.singles[0].gain).toBe(0);
    expect(r.best.ids.join()).toBe('1');
  });

  it('respects budget, full slots, unreliable numbers, unrated income, and 2-seal cap', () => {
    const broke = runShop({ money: 2, t: [1000, 1500, 2000], offers: [oi('crescent', 5), ol(5)] });
    expect(broke.best.ids.length).toBe(0);

    const swap = runShop({
      max: 2,
      inf: [inf('flow'), inf('acquaintances')],
      lv: { 5: 2 },
      t: [1500, 2000, 3000, 4500],
      offers: [oi('cornered', 5)],
    });
    expect(swap.best.drop).toBe(0);

    expect(SG.offerNote(oi('familyties', 8, { v: [null] })).startsWith('Type the number')).toBe(true);
    expect(SG.offerNote(oi('silverium', 6))).not.toBe('');

    const seals = runShop({
      seals: ['dataleak', ''],
      inf: [inf('crescent')],
      lv: { 5: 2 },
      t: [1000, 1500, 2000, 3000],
      offers: [os('moonlight'), os('verdant')],
    });
    expect(seals.best.ids.length).toBeLessThanOrEqual(1);
  });
});

describe('Real mismatch regressions', () => {
  it('diagnoses the 2026-12-22 Straight (1,930 vs 1,287) and verifies suit sort order', () => {
    const hand = cards('QS JF:bellow 10M 9S 8F 5R 4R 2M').sort(SG.byRank);
    const deck: Card[] = [];
    let id = 100;
    for (let s = 0; s < 4; s++) {
      for (let r = 2; r <= 14; r++) {
        deck.push(hand.find((c) => c.r === r && c.s === s) || { id: id++, r, s, ins: '', emo: '' });
      }
    }
    const st: SolverState = {
      hand,
      deck: deck.filter((c) => !hand.includes(c)),
      allDeck: deck,
      fullSize: 52,
      levels: lv({ 4: 2 }),
      informants: [inf('pair')],
      plays: 4,
      discards: 4,
      handSize: 8,
      remaining: 3000,
    };
    let mask = 0;
    hand.forEach((c, k) => { if (c.r >= 8) mask |= 1 << k; });

    expect(SG.explain(st, mask).score).toBe(1287);
    const why = SG.diagnose(st, mask, 1930);
    expect(why.some((w) => w.kind === 'infEmo' && w.emo === 'delight')).toBe(true);
    expect(why.filter((w) => w.kind === 'cardEmo' && w.emo === 'delight').length).toBeGreaterThanOrEqual(4);
    expect(why.filter((w) => w.kind === 'held' && w.ins === 'lurk').length).toBe(3);
    expect(SG.diagnose(st, mask, 1931).length).toBe(0);
    expect(cards('2F 3S 4R 5M 9M').sort(SG.bySuit).map((c) => c.r).join(' ')).toBe('9 5 4 3 2');
  });

  it('diagnoses the 2026-12-23 One Pair (6,536 vs 4,867)', () => {
    const hand = cards('AF 9R 8M 6M 6F');
    const all = (1 << hand.length) - 1;
    const st = (level: number, solitary: number): SolverState => ({
      hand,
      deck: [],
      allDeck: hand,
      fullSize: 5,
      levels: lv({ 1: level }),
      informants: [inf('debut'), inf('fortune'), inf('cornered', { emo: 'fear' }), inf('solitary', { cur: [solitary], emo: 'fear' })],
      plays: 4,
      discards: 4,
      handSize: 8,
      remaining: 0,
    });
    expect(SG.explain(st(3, 5), all).score).toBe(6536);
    expect(SG.afterPlay(st(3, 5), all)[3][0]).toBe(17);
    expect(SG.explain(st(2, 0), all).score).toBe(4867);

    const fmt = (d: ReturnType<typeof SG.diagnose>) =>
      d.map((w) => [w.kind, 'level' in w ? w.level : '', 'now' in w ? w.now : ''].join(' ')).join(', ');
    expect(fmt(SG.diagnose(st(2, 0), all, 6536))).toBe('both 3 17');
    expect(fmt(SG.diagnose(st(2, 5), all, 6536))).toBe('level 3 ');
    expect(fmt(SG.diagnose(st(3, 0), all, 6536))).toBe('cur  17');
    expect(SG.diagnose(st(2, 0), all, 6537).length).toBe(0);
  });

  it('matches the 2026-12-23 One Pair (12,900 vs 9,184) and Solitary Crown base', () => {
    const five = [
      inf('debut'),
      inf('fortune'),
      inf('cornered', { emo: 'fear' }),
      inf('solitary', { cur: [17], emo: 'fear' }),
      inf('lurker', { emo: 'delight' }),
    ];
    expect(score('KS 6R 6S 4S 9M', { lv: { 1: 3 }, inf: five })).toBe(12900);
    expect(score('KS 6R 6S 4S', { lv: { 1: 3 }, inf: five })).toBe(11868);
    expect(
      score('KS 6R 6S 4S', { lv: { 1: 2 }, inf: five.map((q) => (q.key === 'solitary' ? { ...q, cur: [12] } : q)) }),
    ).toBe(9184);
    expect(SG.INF.solitary.cur![0][1]).toBe(5);
  });

  it('diagnoses the 2026-12-26 Flush (8,274 vs 16,353: Sacrifice shatter on Encore trigger 1)', () => {
    const hand = cards('KR:sacrifice JR 5R 4R 3R');
    const all = (1 << hand.length) - 1;
    const infs = [inf('elite'), inf('pair'), inf('privileged', { emo: 'cunning' }), inf('encore'), inf('chaoscrown', { emo: 'delight' })];
    const st: SolverState = {
      hand,
      deck: [],
      allDeck: [],
      fullSize: 52,
      levels: lv({ 1: 2, 5: 2 }),
      informants: infs,
      plays: 4,
      discards: 2,
      handSize: 8,
      remaining: 0,
    };
    const x = context({ levels: st.levels, informants: infs, deck: [], fullSize: 52 });

    expect(SG.explain(st, all).score).toBe(16353);
    expect(scorePlay(hand, x, 4, 2, 0, null, { breakAt: { 0: 1 } })).toBe(8274);

    const broken: Card[] = [];
    expect(scorePlay(hand, x, 4, 2, 0, null, { rng: () => 0.1, broken })).toBe(8274);
    expect(broken.length === 1 && broken[0].id === hand[0].id).toBe(true);

    const why = SG.diagnose(st, all, 8274);
    expect(why.length).toBe(1);
    expect(why[0].kind).toBe('sacrificeBroke');
    if (why[0].kind === 'sacrificeBroke') {
      expect(why[0].card).toBe('K Rose');
      expect(why[0].triggers).toBe(1);
      expect(why[0].of).toBe(2);
    }

    const gap = SG.explainGap(st, all, 8274);
    expect(gap).not.toBeNull();
    expect(gap!.nearC).toBe(197);
    expect(gap!.nearI).toBe(42);
    expect(gap!.dC).toBe(-40);
    expect(gap!.dI).toBe(-27);
  });

  it('handles Fervour (+1 Informant Limit, +5 price) and Rhythm Crown (+15 Chips) from the 2026-12-28 One Pair (1,820 vs 2,730)', () => {
    expect(SG.INF.rhythm.v[0][1]).toBe(15);
    expect(SG.EMO_COST.fervour).toBe(5);

    const hand = cards('JM JS');
    const all = (1 << hand.length) - 1;
    const baseInfs = [inf('diversity'), inf('pair'), inf('gemini')];

    // With Fervour (no score multiplier), J Moon + J Snowflake One Pair Lv3 = (60+10+10+50) * (6+8) = 130 * 14 = 1820
    const fervSt: SolverState = {
      hand,
      deck: [],
      allDeck: deckAll,
      fullSize: 52,
      levels: lv({ 1: 3, 4: 2, 8: 2 }),
      informants: baseInfs.concat([inf('rhythm', { emo: 'fervour', fated: true })]),
      plays: 4,
      discards: 0,
      handSize: 8,
      remaining: 6000,
    };
    expect(SG.explain(fervSt, all).score).toBe(1820);

    // If misread as Delight (+5 price collision), predicts 2730 and diagnose() proposes Fervour first!
    const delSt: SolverState = {
      ...fervSt,
      informants: baseInfs.concat([inf('rhythm', { emo: 'delight' })]),
    };
    expect(SG.explain(delSt, all).score).toBe(2730);
    const why = SG.diagnose(delSt, all, 1820);
    expect(why[0]).toEqual({ kind: 'infEmo', inf: 3, emo: 'fervour' });
    expect(why.some((w) => w.kind === 'infEmo' && w.inf === 3 && w.emo === '')).toBe(true);

    // Shop advisor buys a Fervour Informant even at full slots (room === 0) without dropping an existing Informant
    const fullShop = runShop({
      max: 2,
      inf: [inf('pair', { fated: true }), inf('gemini', { fated: true })],
      lv: { 1: 3 },
      t: [1000, 1500, 2000, 3000],
      offers: [oi('duality', 9, { emo: 'fervour' })],
    });
    expect(fullShop.best.ids).toEqual([0]);
    expect(fullShop.best.drop).toBeNull();
  });

  it('grows Complete Set (+4 Integrity) when all 5 played cards score and applies Current Integrity to all plays (2026-12-28: 2,268 & 5,040)', () => {
    const infsAt4 = [
      inf('diversity'),
      inf('pair'),
      inf('gemini'),
      inf('rhythm', { emo: 'fervour', fated: true }),
      inf('complete', { cur: [4] }),
    ];
    // Round 9: Complete Set already at +4 -> 2-card One Pair (8R 8S) doesn't grow it, still adds +4: 126 * 18 = 2268
    expect(score('8R 8S', { lv: { 1: 3 }, inf: infsAt4, plays: 3, disc: 3 })).toBe(2268);

    // Round 10: 5-card Straight (9R 8S 7R 6F 5F) -> all 5 cards score, Complete Set grows +4 -> +8 before scoring: 240 * 21 = 5040
    const stHand = cards('9R 8S 7R 6F 5F');
    const all = (1 << stHand.length) - 1;
    const st: SolverState = {
      hand: stHand,
      deck: [],
      allDeck: deckAll,
      fullSize: 52,
      levels: lv({ 1: 3, 4: 4, 8: 2 }),
      informants: infsAt4,
      plays: 4,
      discards: 3,
      handSize: 8,
      remaining: 10000,
    };
    expect(SG.explain(st, all).score).toBe(5040);
    expect(SG.afterPlay(st, all)[3][0]).toBe(15); // Rhythm Crown 0 -> 15
    expect(SG.afterPlay(st, all)[4][0]).toBe(8);  // Complete Set 4 -> 8
  });

  it('triggers Diversity Set (+60 Chips) on distinct ranks even when K/Q/J/10 share chip value 10 (2026-12-28 Straight: 8,877 vs 6,897)', () => {
    const infs = [
      inf('diversity'),
      inf('pair'),
      inf('gemini'),
      inf('rhythm', { cur: [15], emo: 'fervour', fated: true }),
      inf('complete', { cur: [16] }),
    ];
    // K, Q, J, 10, 9 all have distinct ranks -> Diversity Set adds +60 Chips: (130+49+60+30) * (13+20) = 269 * 33 = 8877
    expect(score('KR QF JM 10F 9S', { lv: { 1: 3, 4: 4, 8: 2 }, inf: infs, plays: 3, disc: 0 })).toBe(8877);
    // Repeated rank (One Pair of Jacks) does NOT trigger Diversity Set
    expect(score('JM JS', { lv: { 1: 3 }, inf: [inf('diversity')] })).toBe((60 + 20) * 6);
  });

  it('scores Heir Crown in the Informant phase after card triggers (2027-01-01 Flush: 4,512 vs 5,280 with Sacrifice)', () => {
    const hand = cards('AS 10S 7S 4S 2S:sacrifice');
    const all = (1 << hand.length) - 1;
    const infs = [inf('duality'), inf('frost'), inf('heir'), inf('rhythm')];
    const st: SolverState = {
      hand,
      deck: [],
      allDeck: deckAll,
      fullSize: 52,
      levels: lv({ 1: 4, 6: 2 }),
      informants: infs,
      plays: 2,
      discards: 1,
      handSize: 8,
      remaining: 0,
    };

    const ex = SG.explain(st, all);
    // Flush L1 (50x6) + 5 Snowflakes (A,10,7,4,2 -> +34C; Frost +3 each; 2S Sacrifice x2 after 4 Snowflakes: (6+12)*2+3 = 39)
    // Then Heir Crown in Informant phase: 4 non-enhanced scoring cards -> +12C (84->96), +8I (39->47) => 96 * 47 = 4,512
    expect(ex.score).toBe(4512);
    expect(ex.steps).toContainEqual(['2 Snowflake', 84, 39]);
    expect(ex.steps).toContainEqual(['Heir Crown', 96, 47]);

    // Because Heir Crown runs in the Informant phase, card retriggers do not re-apply it
    // Pair of 8s (30x2) with Even Supremacy (2 triggers/card -> +32C) + Heir Crown (2 plain scoring cards -> +6C, +4I): 68 * 6 = 408
    expect(score('8M 8R', { inf: [inf('even'), inf('heir')] })).toBe(68 * 6);

    // Informant ordering matters for Heir Crown vs multiplicative Informants (e.g. Final Throes)
    const ordSt: SolverState = {
      hand: cards('8M 8R'),
      deck: [],
      allDeck: deckAll,
      fullSize: 52,
      levels: lv(),
      informants: [inf('throes'), inf('heir')],
      plays: 1,
      discards: 4,
      handSize: 8,
      remaining: 0,
    };
    // [Final Throes, Heir]: 52 * (2*3 + 4) = 520 vs [Heir, Final Throes]: 52 * ((2 + 4)*3) = 936
    const tip = SG.orderTip(ordSt, 3);
    expect(tip).not.toBeNull();
    expect(tip!.from).toBe(520);
    expect(tip!.to).toBe(936);
    expect(tip!.order[0].key).toBe('heir');
    expect(SG.insertInf([inf('throes')], inf('heir')).map((q) => q.key)).toEqual(['heir', 'throes']);
    expect(
      SG.insertInf([inf('pair'), inf('throes')], inf('heir', { emo: 'delight' })).map((q) => q.key),
    ).toEqual(['pair', 'heir', 'throes']);
  });

  it('scores played cards in left-to-right hand order and suggests/diagnoses card reordering (2027-01-01 Two Pair: 8,160 vs 7,140)', () => {
    const infs = [inf('frost'), inf('gemini'), inf('family')];
    const lvMap = lv({ 2: 3, 4: 4, 5: 2 });

    // Rank order: J Snowflake, J Feather[sac], 10 Snowflake, 10 Feather[sac] -> 170 * 42 = 7,140
    const rankHand = cards('JS JF:sacrifice 10S 10F:sacrifice');
    const all = (1 << rankHand.length) - 1;
    const rankSt: SolverState = {
      hand: rankHand,
      deck: [],
      allDeck: deckAll,
      fullSize: 52,
      levels: lvMap,
      informants: infs,
      plays: 3,
      discards: 3,
      handSize: 8,
      remaining: 0,
    };
    expect(SG.explain(rankSt, all).score).toBe(7140);

    // Suit / dragged order: J Snowflake, 10 Snowflake, J Feather[sac], 10 Feather[sac] -> 170 * 48 = 8,160
    const suitHand = cards('JS 10S JF:sacrifice 10F:sacrifice');
    const suitSt: SolverState = { ...rankSt, hand: suitHand };
    expect(SG.explain(suitSt, all).score).toBe(8160);

    // cardOrderTip recommends putting the Snowflake cards left of the Sacrifice Feather cards
    const ctip = SG.cardOrderTip(rankSt, all);
    expect(ctip).not.toBeNull();
    expect(ctip!.from).toBe(7140);
    expect(ctip!.to).toBe(8160);
    expect(ctip!.order.map((c) => SG.cardName(c))).toEqual(['J Snowflake', '10 Snowflake', 'J Feather', '10 Feather']);
    expect(SG.cardOrderTip(suitSt, all)).toBeNull();

    // diagnose() identifies cardOrder when actual 8,160 differs from rank-order 7,140
    const why = SG.diagnose(rankSt, all, 8160);
    expect(why.some((w) => w.kind === 'cardOrder')).toBe(true);
  });
});

describe('Phase 1 engine fixes', () => {
  it('discards on last play even when best hand is between 50% and 100% of remaining target', () => {
    const hand = cards('AR KR QR 9R 8S 8F 4S 2F').sort(SG.byRank);
    const rest = cards('2R 3R 5R 6R 7R 10R JR');
    const x = context({ levels: lv(), informants: [], deck: hand.concat(rest), fullSize: 52 });
    const S = { x, hand, remaining: 150, plays: 1, discards: 2, handSize: 8, fullSize: 52, ref: reference(x, 1, 2) };
    expect(rollout(S, rest, { kind: 'discard', mask: 1 << 7 }).win).toBe(true);

    const hand2 = cards('8S 8F 7M 6M 5M 4M 3S 2F').sort(SG.byRank);
    const rest2 = cards('2S AM KM QM');
    const S2 = { x, hand: hand2, remaining: 140, plays: 1, discards: 2, handSize: 8, fullSize: 52, ref: reference(x, 1, 2) };
    expect(rollout(S2, rest2, { kind: 'discard', mask: 1 << 7 }).win).toBe(true);
  });

  it('decouples chance lucky trigger from card emotions while keeping emo:lucky compatible', () => {
    const chHand = cards('8M:chance:delight 8R');
    const cx = context({ levels: lv(), informants: [], deck: chHand, fullSize: 52 });
    expect(scorePlay(chHand, cx, 4, 4, 0)).toBe(46 * 3);
    expect(scorePlay(chHand, cx, 4, 4, 0, null, { luckyMask: 1 })).toBe(46 * 33);
    expect(score('8M::lucky 8R')).toBe(46 * 22);

    const chSt: SolverState = {
      hand: chHand,
      deck: [],
      allDeck: chHand,
      fullSize: 52,
      levels: lv(),
      informants: [],
      plays: 4,
      discards: 4,
      handSize: 8,
      remaining: 0,
    };
    expect(SG.diagnose(chSt, 3, 46 * 33).some((w) => w.kind === 'lucky')).toBe(true);
  });

  it('handles mixed additive + multiplicative Informants in orderTip and insertInf', () => {
    const throes = inf('throes');
    const pairDel = inf('pair', { emo: 'delight' });
    const acq = inf('acquaintances');
    const ordSt: SolverState = {
      hand: cards('8M 8R'),
      deck: [],
      allDeck: [],
      fullSize: 52,
      levels: lv(),
      informants: [throes, pairDel],
      plays: 1,
      discards: 4,
      handSize: 8,
      remaining: 0,
    };
    const tip = SG.orderTip(ordSt, 3);
    expect(tip).not.toBeNull();
    expect(tip!.from).toBe(966);
    expect(tip!.to).toBe(2070);
    expect(tip!.order[0].key).toBe('pair');

    const ins1 = SG.insertInf([throes], pairDel);
    expect(ins1.map((q) => q.key).join(',')).toBe('pair,throes');
    const ins2 = SG.insertInf(ins1, acq);
    expect(ins2.map((q) => q.key).join(',')).toBe('acquaintances,pair,throes');
  });

  it('strips Devouring Crown insignias and removes shattered Sacrifice cards in simRound without mutating source deck', () => {
    const insDeck = deckAll.map((c, idx) => (idx < 5 ? { ...c, ins: 'seize' } : { ...c }));
    const Bdev = { levels: lv(), infs: [inf('devouring'), inf('lurker')], seals: [], deck: insDeck, full: 52, handSize: 8, plays: 4, discards: 0 };
    const Rdev = start(Bdev);
    simRound(Rdev, 1e9, 1);
    simRound(Rdev, 1e9, 2);
    expect(Rdev.infs[0].cur[0]).toBeLessThanOrEqual(1.5 + 1e-6);
    expect(insDeck.filter((c) => c.ins === 'seize').length).toBe(5);

    const sacDeck = deckAll.map((c, idx) => (idx < 12 ? { ...c, ins: 'sacrifice' } : { ...c }));
    const Bsac = { levels: lv(), infs: [], seals: [], deck: sacDeck, full: 52, handSize: 8, plays: 4, discards: 0 };
    const Rsac = start(Bsac);
    for (let sd = 1; sd <= 6; sd++) simRound(Rsac, 1e9, sd);
    expect(Rsac.deck.length).toBeLessThan(52);
    expect(sacDeck.length).toBe(52);
  });

  it('handles empty hands cleanly and records exact padded-play score metadata in solve()', () => {
    const emptyRes = SG.solve({
      hand: [],
      deck: deckAll,
      allDeck: deckAll,
      fullSize: 52,
      levels: lv(),
      informants: [],
      remaining: 300,
      plays: 4,
      discards: 4,
      handSize: 8,
    });
    expect(emptyRes.plays).toEqual([]);
    expect(emptyRes.options).toEqual([]);

    const padHand = cards('8M 8R 5S 4F 3S 2M').sort(SG.byRank);
    const padSt: SolverState = {
      hand: padHand,
      deck: deckAll.slice(0, 10),
      allDeck: deckAll,
      fullSize: 52,
      levels: lv(),
      informants: [inf('sacrificial')],
      remaining: 5000,
      plays: 2,
      discards: 0,
      handSize: 8,
    };
    const padRes = SG.solve(padSt, { ms: 200 });
    const playOpts = padRes.options.filter((o) => o.kind === 'play');
    expect(playOpts.length).toBeGreaterThan(0);
    expect(playOpts.every((o) => o.score === SG.explain(padSt, o.mask).score)).toBe(true);
  });

  it('respects Clemency and Leap of Faith when drawing straights in policyDiscard', () => {
    const clemHand = cards('AR KF QS 7R 4F 2S').sort(SG.byRank);
    const clemX = context({ levels: lv({ 4: 3 }), informants: [inf('clemency')], deck: deckAll, fullSize: 52 });
    const clemRef = reference(clemX, 4, 2);
    const clemDisc = policyDiscard(clemHand, bestPlay(clemHand, clemX, 4, 2), clemRef, deckAll, 0, 2, clemX);
    expect(SG.pick(clemHand, clemDisc).every((c) => c.r < 12)).toBe(true);

    const leapHand = cards('10R 8F 7S 5M 2R 2S').sort(SG.byRank);
    const leapX = context({ levels: lv({ 4: 3 }), informants: [inf('leap')], deck: deckAll, fullSize: 52 });
    const leapRef = reference(leapX, 4, 2);
    const leapDisc = policyDiscard(leapHand, bestPlay(leapHand, leapX, 4, 2), leapRef, deckAll, 0, 2, leapX);
    expect(SG.pick(leapHand, leapDisc).every((c) => c.r === 2)).toBe(true);
  });

  it('diagnoses deck-count drift, combined level + mult cur fallback, and explainGap', () => {
    const dcSt: SolverState = {
      hand: cards('8M 8R'),
      deck: [],
      allDeck: [],
      fullSize: 52,
      levels: lv(),
      informants: [inf('chaoscrown')],
      plays: 4,
      discards: 4,
      handSize: 8,
      remaining: 0,
    };
    expect(SG.diagnose(dcSt, 3, 140).some((w) => w.kind === 'deckCount' && w.field === 'nChaos' && w.value === 3)).toBe(true);

    const mcSt: SolverState = {
      hand: cards('8M 8R'),
      deck: [],
      allDeck: [],
      fullSize: 52,
      levels: lv(),
      informants: [inf('austerity', { cur: [1] })],
      plays: 4,
      discards: 4,
      handSize: 8,
      remaining: 0,
    };
    const mcWhy = SG.diagnose(mcSt, 3, 2964);
    expect(mcWhy.some((w) => w.kind === 'both' && w.level === 3 && w.value === 6.5)).toBe(true);

    const gap2 = SG.explainGap(mcSt, 3, 2964);
    expect(gap2).not.toBeNull();
    expect(Math.floor(gap2!.nearC * gap2!.nearI + 1e-6)).toBe(2964);
  });

  it('exposes independent instances via createEngine() with full API parity', () => {
    const eng = createEngine();
    const expectedKeys = [
      'HANDS', 'SUITS', 'SUIT_ORDER', 'INF', 'SEALS', 'OTHER_SEALS', 'SEAL_PRICE', 'EMO_COST', 'ADJ',
      'solve', 'shop', 'offerNote', 'sealTip', 'orderTip', 'explain', 'diagnose', 'explainGap',
      'applyItems', 'insertInf', 'afterPlay', 'afterDiscard', 'rankName', 'cardName', 'byRank',
      'bySuit', 'bits', 'pick', '_test',
    ];
    for (const k of expectedKeys) {
      expect(k in eng).toBe(true);
    }
  });
});
