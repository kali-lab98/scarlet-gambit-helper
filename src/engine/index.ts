/* Scarlet Gambit scoring engine + move solver.
   Pure calculation: no game access, no screen access, no input. */
import type {
  Accumulator,
  BestPlayResult,
  BuildState,
  Card,
  CardOrderTipResult,
  ContextConfig,
  DiagnoseCause,
  EngineAPI,
  EngineContext,
  ExplainGapResult,
  ExplainResult,
  HandDef,
  Informant,
  InformantDef,
  InformantRuntime,
  OrderTipResult,
  OtherSealDef,
  PlayInfo,
  PlaySnapshot,
  PlaySummary,
  ReferenceScores,
  RolloutAction,
  RolloutResult,
  RolloutState,
  RoundEndState,
  ScorePlayOpts,
  ScoreStep,
  SealDef,
  SealTipResult,
  ShopOffer,
  ShopOptionReport,
  ShopOpts,
  ShopResult,
  ShopState,
  SimRoundResult,
  SimRunResult,
  SolveOpts,
  SolveResult,
  SolverState,
  StatAdj,
} from './types';

export * from './types';

export function createEngine(): EngineAPI {
  // ---------- Hand types (level 1 values and gain per level; three sources agree) ----------
  const HANDS: HandDef[] = [
    { name: 'High Card',       c: 10,  i: 1,  dc: 10, di: 2, lager: 'Solo Lager' },
    { name: 'One Pair',        c: 30,  i: 2,  dc: 15, di: 2, lager: 'Golden Lager' },
    { name: 'Two Pair',        c: 40,  i: 2,  dc: 20, di: 2, lager: 'Double Strength Lager' },
    { name: 'Three of a Kind', c: 40,  i: 3,  dc: 20, di: 2, lager: 'Triple Brew Lager' },
    { name: 'Straight',        c: 40,  i: 4,  dc: 30, di: 3, lager: 'Five Moons Lager' },
    { name: 'Flush',           c: 50,  i: 6,  dc: 15, di: 3, lager: 'Unity Lager' },
    { name: 'Full House',      c: 60,  i: 6,  dc: 25, di: 3, lager: 'Smokey Lager' },
    { name: 'Four of a Kind',  c: 80,  i: 8,  dc: 40, di: 4, lager: 'Quadra Lager' },
    { name: 'Straight Flush',  c: 100, i: 10, dc: 40, di: 5, lager: 'Ambrosia Lager' },
  ];
  const HC = 0, P1 = 1, P2 = 2, T3 = 3, ST = 4, FL = 5, FH = 6, Q4 = 7, SF = 8;

  const SUITS: string[] = ['Rose', 'Feather', 'Snowflake', 'Moon'];
  const ROSE = 0, FEATHER = 1, SNOW = 2, MOON = 3;

  // Card: { id, r: 2..14 (14 = Ace), s: 0..3, ins: insignia key or '', emo: emotion key or '' }
  function chipValue(c: Card): number {
    return c.ins === 'chaos' ? 50 : c.r === 14 ? 11 : c.r > 10 ? 10 : c.r;
  }

  // ---------- Informants ----------
  // v:   numbers printed in the card text (editable in the helper)
  // cur: the running "Current ..." total printed on cards that grow
  // chk: true when the published number is missing or looks wrong
  // card(I, c, a, x)  runs once per scoring card trigger;  end(I, p, a) runs at the Informant's slot
  // grow(I, p) is applied after a play;  a = {c: chips, i: integrity}
  type PlayFlag = 'pair' | 'twoPair' | 'three' | 'flush' | 'straight';
  function has(name: PlayFlag): (p: PlayInfo) => boolean {
    return (p) => p[name];
  }
  function flat(
    n: string,
    text: string,
    price: number,
    cond: (p: PlayInfo) => boolean,
    chips: number,
    integ?: number,
  ): InformantDef {
    const v: [string, number][] = chips ? [['Chips', chips]] : [['Integrity', integ ?? 0]];
    return {
      n,
      text,
      price,
      v,
      end: chips
        ? (I, p, a) => { if (cond(p)) a.c += I.v[0]; }
        : (I, p, a) => { if (cond(p)) a.i += I.v[0]; },
    };
  }
  function times(
    n: string,
    text: string,
    price: number,
    cond: (p: PlayInfo) => boolean,
    x: number,
    chk?: boolean,
  ): InformantDef {
    return {
      n,
      text,
      price,
      v: [['Integrity ×', x]],
      chk,
      mult: true,
      end: (I, p, a) => { if (cond(p)) a.i *= I.v[0]; },
    };
  }
  function suitCrown(n: string, s: number): InformantDef {
    return {
      n,
      text: SUITS[s] + ' cards give +3 Integrity when they score.',
      price: 5,
      v: [['Integrity', 3]],
      suit: s,
      card: (I, c, a, x) => { if (isSuit(c, s, x)) a.i += I.v[0]; },
    };
  }
  function growing(
    n: string,
    text: string,
    price: number,
    step: (p: PlaySnapshot) => number,
    chips: boolean,
    amount: number,
    start?: number,
  ): InformantDef {
    return {
      n,
      text,
      price,
      grows: true,
      v: [['Gain per trigger', amount]],
      cur: [[chips ? 'Current Chips' : 'Current Integrity', start || 0]],
      end: (I, p, a) => {
        const t = I.cur[0] + I.v[0] * step(p);
        if (chips) a.c += t;
        else a.i += t;
      },
      grow: (I, p) => {
        I.cur[0] += I.v[0] * step(p);
      },
    };
  }
  function shown(
    n: string,
    text: string,
    price: number,
    label: string,
    start: number,
    kind: 'c' | 'i' | 'x',
  ): InformantDef {
    return {
      n,
      text,
      price,
      v: [],
      cur: [[label, start]],
      mult: kind === 'x',
      end: (I, _p, a) => {
        if (kind === 'c') a.c += I.cur[0];
        else if (kind === 'i') a.i += I.cur[0];
        else a.i *= I.cur[0];
      },
    };
  }
  function passive(n: string, text: string, price: number, extra?: Partial<InformantDef>): InformantDef {
    return Object.assign({ n, text, price, v: [] as [string, number][], passive: true }, extra || {});
  }
  function yes(b: boolean): number {
    return b ? 1 : 0;
  }

  const INF: Record<string, InformantDef> = {
    frost: suitCrown('Frost Crown', SNOW),
    bloodrose: suitCrown('Bloodrose Crown', ROSE),
    crescent: suitCrown('Crescent Crown', MOON),
    windswept: suitCrown('Windswept Crown', FEATHER),
    pair: flat('Pair Crown', '+8 Integrity if the cards played include a One Pair.', 3, has('pair'), 0, 8),
    trio: flat('Trio Crown', '+12 Integrity if the cards played include a Three of a Kind.', 4, has('three'), 0, 12),
    mirror: flat('Mirror Crown', '+10 Integrity if the cards played include a Two Pair.', 5, has('twoPair'), 0, 10),
    flow: flat('Flow Crown', '+12 Integrity if the cards played include a Straight.', 4, has('straight'), 0, 12),
    family: flat('Family Crown', '+10 Integrity if the cards played include a Flush.', 4, has('flush'), 0, 10),
    gemini: flat('Gemini Crown', '+50 Chips if the cards played include a One Pair.', 3, has('pair'), 50),
    triple: flat('Triple Crown', '+80 Chips if the cards played include a Three of a Kind.', 4, has('three'), 80),
    synergy: flat('Synergy Crown', '+60 Chips if the cards played include a Two Pair.', 4, has('twoPair'), 60),
    consecutive: flat('Consecutive Crown', '+60 Chips if the cards played include a Straight.', 4, has('straight'), 60),
    lineage: flat('Lineage Crown', '+60 Chips if the cards played include a Flush.', 4, has('flush'), 60),
    radiatio: passive('Radiatio', 'Every card played counts toward your score.', 3, { rule: 'allScore' }),
    wax: shown('Wax Collector', 'Gains 1× Integrity for every 3 Wax Seals used.', 6, 'Current ×', 1, 'x'),
    silverium: passive('Silverium Insight', '4 Insider Info at the end of the round.', 6),
    clemency: passive('Clemency', 'Flushes and Straights can be formed from 4 cards.', 7, { rule: 'four' }),
    familyties: times('Family Ties', '7× Integrity if the cards played include a Flush.', 8, has('flush'), 7, true),
    alliance: passive('Alliance', 'Moon and Rose count as one suit. Snowflake and Feather count as one suit.', 7, { rule: 'alliance' }),
    deal: passive('The Deal', 'Hand size -1, discards +3.', 7),
    betrayal: {
      n: 'Betrayal',
      text: 'Gains +5 Chips for every face card discarded.',
      price: 6,
      v: [['Gain per face card', 5]],
      cur: [['Current Chips', 0]],
      end: (I, _p, a) => { a.c += I.cur[0]; },
      onDiscard: (I, cards, x) => {
        for (let k = 0; k < cards.length; k++) if (isFace(cards[k], x)) I.cur[0] += I.v[0];
      },
    },
    austerity: {
      n: 'Austerity',
      text: 'Gains 0.3× Integrity if 3 or more discards remain at the end of the round.',
      price: 8,
      v: [['Gain ×', 0.3]],
      cur: [['Current ×', 1]],
      mult: true,
      end: (I, _p, a) => { a.i *= I.cur[0]; },
      onRoundEnd: (I, s) => { if (s.discards >= 3) I.cur[0] = r2(I.cur[0] + I.v[0]); },
    },
    frugality: {
      n: 'Frugality',
      text: '+25 Chips for each remaining discard.',
      price: 5,
      v: [['Chips per discard', 25]],
      end: (I, p, a) => { a.c += I.v[0] * p.discards; },
    },
    commoner: passive("Commoner's Chronicle", '5 Insider Info when you discard 2+ Insignia cards at once.', 5),
    odd: {
      n: 'Odd Supremacy',
      text: 'Odd cards (A, 3, 5, 7, 9) trigger 1 extra time.',
      price: 8,
      v: [['Extra triggers', 1]],
      again: (I, c) => (isOdd(c) ? I.v[0] : 0),
    },
    even: {
      n: 'Even Supremacy',
      text: 'Even cards (2, 4, 6, 8, 10) trigger 1 extra time.',
      price: 6,
      v: [['Extra triggers', 1]],
      again: (I, c) => (isEven(c) ? I.v[0] : 0),
    },
    rhythm: growing('Rhythm Crown', 'Gains +15 Chips if the cards played include a Straight.', 5, (p) => yes(p.straight), true, 15),
    leap: passive('Leap of Faith', 'Straights may skip 1 rank between cards.', 7, { rule: 'leap' }),
    narrow: times('Straight and Narrow', '8× Integrity if the cards played include a Straight.', 8, has('straight'), 8, true),
    ensemble: passive('Ensemble', 'All cards count as face cards.', 5, { rule: 'allFace' }),
    elite: {
      n: 'Elite Privilege',
      text: 'Face cards give +30 Chips when they score.',
      price: 4,
      v: [['Chips', 30]],
      card: (I, c, a, x) => { if (isFace(c, x)) a.c += I.v[0]; },
    },
    debut: {
      n: 'Grand Debut',
      text: 'Face cards give +6 Integrity when they score.',
      price: 5,
      v: [['Integrity', 6]],
      card: (I, c, a, x) => { if (isFace(c, x)) a.i += I.v[0]; },
    },
    encore: {
      n: 'Encore',
      text: 'Face cards trigger 1 extra time.',
      price: 6,
      v: [['Extra triggers', 1]],
      again: (I, c, x) => (isFace(c, x) ? I.v[0] : 0),
    },
    coronation: {
      n: 'Coronation',
      text: 'K and Q cards multiply Integrity when they score.',
      price: 8,
      v: [['Integrity ×', 1]],
      chk: true,
      mult: true,
      card: (I, c, a) => { if (c.ins !== 'chaos' && (c.r === 13 || c.r === 12)) a.i *= I.v[0]; },
    },
    cornered: {
      n: 'Cornered Crown',
      text: '+15 Integrity while you have 2 or more discards remaining.',
      price: 5,
      v: [['Integrity', 15]],
      end: (I, p, a) => { if (p.discards >= 2) a.i += I.v[0]; },
    },
    chaoscrown: {
      n: 'Chaos Crown',
      text: '+8 Chips for every Chaos card in your deck.',
      price: 6,
      v: [['Chips each', 8]],
      end: (I, p, a) => { a.c += I.v[0] * (p.x ? p.x.nChaos : 0); },
    },
    benevolent: shown('The Benevolent', 'Gains ×1 Integrity for each card added to your deck.', 7, 'Current ×', 1, 'x'),
    summoner: passive('Chaos Summoner', 'Adds 1 Chaos card to your deck each round. Add it in the deck section.', 6),
    acquaintances: {
      n: 'Acquaintances',
      text: '+3 Integrity for each Informant you own.',
      price: 4,
      v: [['Integrity each', 3]],
      end: (I, p, a) => { a.i += I.v[0] * (p.x ? p.x.nInf : 0); },
    },
    fortune: passive('Fortune Crown', 'Each play has a 25% chance to raise the level of the hand played.', 5),
    throes: {
      n: 'Final Throes',
      text: '3× Integrity on the last play of each round.',
      price: 6,
      v: [['Integrity ×', 3]],
      mult: true,
      end: (I, p, a) => { if (p.plays === 1) a.i *= I.v[0]; },
    },
    quaffer: passive('Professional Quaffer', 'Insider Info for each Lager drunk.', 6),
    lurker: {
      n: 'The Lurker',
      text: '0.15× Integrity for every 2 Insignia cards in your deck.',
      price: 7,
      v: [['Gain × per 2 cards', 0.15]],
      mult: true,
      end: (I, p, a) => { a.i *= 1 + I.v[0] * Math.floor((p.x ? p.x.nIns : 0) / 2); },
    },
    convergence: {
      n: 'Convergence Crown',
      text: 'Even cards (2, 4, 6, 8, 10) give +4 Integrity when they score.',
      price: 4,
      v: [['Integrity', 4]],
      card: (I, c, a) => { if (isEven(c)) a.i += I.v[0]; },
    },
    wonder: {
      n: 'Wonder Crown',
      text: 'Odd cards (A, 3, 5, 7, 9) give +31 Chips when they score.',
      price: 4,
      v: [['Chips', 31]],
      card: (I, c, a) => { if (isOdd(c)) a.c += I.v[0]; },
    },
    devouring: {
      n: 'Devouring Crown',
      text: 'Strips the Insignia from cards played; gains 0.1× Integrity for each.',
      price: 7,
      v: [['Gain ×', 0.1]],
      cur: [['Current ×', 1]],
      mult: true,
      rule: 'devour',
      end: (I, p, a) => { a.i *= I.cur[0] + I.v[0] * p.insPlayed; },
      grow: (I, p) => { I.cur[0] = r2(I.cur[0] + I.v[0] * p.insPlayed); },
    },
    privileged: passive('The Privileged', 'Hand size +1.', 4),
    fastidious: passive('The Fastidious', 'Discards +1.', 4),
    ouroboros: passive('Ouroboros Crown', '+1 discard for every 2 Insignia cards played this round.', 4),
    goodwill: shown('Goodwill Crown', 'Adds a level sum × 2 to Integrity. Type the Integrity it shows.', 6, 'Integrity shown', 0, 'i'),
    favoured: passive('Favoured Crown', 'Every 4 Two Pairs played raises the Two Pair level by 1.', 7),
    streak: passive('Streak Crown', '12 Insider Info when High Cards are played consecutively.', 4),
    twin: growing('Twin Crown', 'Gains +8 Integrity if the cards played include a One Pair.', 5, (p) => yes(p.pair), false, 8),
    dealer: {
      n: 'Double Dealer',
      text: 'Gains 0.1× Integrity if you win within 1 play.',
      price: 5,
      v: [['Gain ×', 0.1]],
      cur: [['Current ×', 1]],
      mult: true,
      end: (I, _p, a) => { a.i *= I.cur[0]; },
      onRoundEnd: (I, s) => { if (s.playsUsed === 1) I.cur[0] = r2(I.cur[0] + I.v[0]); },
    },
    solitary: growing('Solitary Crown', 'Gains +4 Integrity for each unscored card played.', 8, (p) => p.un, false, 4, 5), // starts at 5: worked back from a real +17 after 3 unscored cards
    horned: passive('Horned Crown', 'High Card plays put a random Insignia on scored cards.', 8),
    refreshing: {
      n: 'Refreshing Approach',
      text: 'Grows with each Table Service refresh.',
      price: 8,
      v: [],
      cur: [['Current Chips', 0], ['Current ×', 1]],
      mult: true,
      end: (I, _p, a) => { a.c += I.cur[0]; a.i *= I.cur[1]; },
    },
    education: growing('Higher Education', 'Gains +1 Chip for each level of the hand type played.', 5, (p) => p.level, true, 1),
    diversity: {
      n: 'Diversity Set',
      text: '+60 Chips if at least 2 cards score and all have different ranks.',
      price: 3,
      v: [['Chips', 60]],
      end: (I, p, a) => { if (p.sc >= 2 && p.diffVals) a.c += I.v[0]; },
    },
    cajoling: growing('Cajoling', 'Gains +50 Chips when you play a Straight with 3 cards of the same suit.', 5, (p) => yes(p.straight && p.suit3), true, 50),
    complete: growing('Complete Set', 'Gains +4 Integrity if 5 cards played all score.', 5, (p) => yes(p.sc === 5), false, 4),
    duality: {
      n: 'Duality Crown',
      text: '+15 Integrity if only 2 cards played score.',
      price: 4,
      v: [['Integrity', 15]],
      end: (I, p, a) => { if (p.sc === 2) a.i += I.v[0]; },
    },
    sacrificial: {
      n: 'Sacrificial Crown',
      text: '+20 Chips for each non-scoring card played.',
      price: 3,
      v: [['Chips each', 20]],
      end: (I, p, a) => { a.c += I.v[0] * p.un; },
    },
    thief: shown('Thief', 'Gains +20 Chips with each card destroyed.', 6, 'Current Chips', 0, 'c'),
    spy: shown('Spy', 'Gains 0.3× Integrity with each face card destroyed.', 8, 'Current ×', 1, 'x'),
    assassin: {
      n: 'Assassin',
      text: '+10 Integrity for each card your deck is short of full.',
      price: 6,
      v: [['Integrity each', 10]],
      end: (I, p, a) => { a.i += I.v[0] * (p.x ? p.x.nShort : 0); },
    },
    speculator: shown('Speculator', 'Gains 0.2× Integrity for every Chance Insignia triggered.', 6, 'Current ×', 1, 'x'),
    collector: shown('Collector', 'Gains 0.3× Integrity for each Insignia type in your deck.', 8, 'Current ×', 1, 'x'),
    miser: passive('Miser', 'Hand size +2, plays per round -1.', 6),
    stability: growing('High Stability', '+10 Integrity if exactly 2 cards played do not score.', 6, (p) => yes(p.un === 2), false, 10),
    heir: {
      n: 'Heir Crown',
      text: '+2 Integrity and +3 Chips for each non-enhanced card that scores.',
      price: 5,
      v: [['Integrity', 2], ['Chips', 3]],
      end: (I, p, a) => {
        if (p.plain) {
          a.i += I.v[0] * p.plain;
          a.c += I.v[1] * p.plain;
        }
      },
    },
  };

  function r2(n: number): number { return Math.round(n * 1000) / 1000; }
  function isFace(c: Card, x: EngineContext): boolean { return x.allFace || (c.ins !== 'chaos' && c.r >= 11 && c.r <= 13); }
  function isOdd(c: Card): boolean { return c.ins !== 'chaos' && (c.r === 14 || c.r === 3 || c.r === 5 || c.r === 7 || c.r === 9); }
  function isEven(c: Card): boolean { return c.ins !== 'chaos' && c.r <= 10 && c.r % 2 === 0; }
  function group(s: number, x: EngineContext): number { return x.alliance ? (s === MOON || s === ROSE ? 0 : 1) : s; }
  function isSuit(c: Card, s: number, x: EngineContext): boolean {
    if (c.ins === 'chaos') return false;
    return c.ins === 'morph' || group(c.s, x) === group(s, x);
  }

  // ---------- Context: everything that is fixed while choosing a move ----------
  function context(cfg: ContextConfig): EngineContext {
    const x: EngineContext = {
      levels: cfg.levels,
      infs: [],
      allScore: false,
      four: false,
      alliance: false,
      leap: false,
      allFace: false,
      devour: false,
      nInf: cfg.informants.length,
      nChaos: 0,
      nIns: 0,
      nShort: 0,
      cardInfs: [],
      againInfs: [],
      growInfs: [],
      keepDiscards: false,
    };
    cfg.informants.forEach((q) => {
      const d = INF[q.key];
      if (d.rule) x[d.rule] = true;
      x.infs.push({
        d,
        v: q.v.map((val, idx) => (val == null ? (d.v[idx] ? d.v[idx][1] : 0) : val)),
        cur: (d.cur || []).map((z, idx) => (q.cur && q.cur[idx] != null ? q.cur[idx] : z[1])),
        emo: q.emo || '',
      });
    });
    (cfg.deck || []).forEach((c) => {
      if (c.ins) x.nIns++;
      if (c.ins === 'chaos') x.nChaos++;
    });
    if (cfg.deck && cfg.fullSize) x.nShort = Math.max(0, cfg.fullSize - cfg.deck.length);
    link(x);
    return x;
  }
  function link(x: EngineContext): void {
    x.cardInfs = x.infs.filter((I) => Boolean(I.d.card));
    x.againInfs = x.infs.filter((I) => Boolean(I.d.again));
    x.growInfs = x.infs.filter((I) => Boolean(I.d.grow));
    x.keepDiscards = x.infs.some((I) => I.d === INF.cornered);
  }
  function cloneCtx(x: EngineContext): EngineContext {
    const y: EngineContext = Object.assign({}, x);
    y.infs = x.infs.map((I) => ({ d: I.d, v: I.v, cur: I.cur.slice(), emo: I.emo }));
    link(y);
    return y;
  }

  // ---------- Work out the hand type and which cards score ----------
  const cnt = new Int8Array(15), sct = new Int8Array(4);
  function classify(cards: Card[], x: EngineContext, p: PlayInfo): void {
    const n = cards.length, need = x.four ? 4 : 5;
    let k: number, c: Card, r: number, morph = 0, bits = 0;
    cnt.fill(0); sct.fill(0);
    for (k = 0; k < n; k++) {
      c = cards[k];
      if (c.ins === 'chaos') continue;
      cnt[c.r]++; bits |= 1 << c.r;
      if (c.ins === 'morph') morph++;
      else sct[group(c.s, x)]++;
    }
    let pairs = 0, hiPair = 0, loPair = 0, three = 0, four = 0;
    for (r = 14; r >= 2; r--) {
      if (cnt[r] >= 4) four = r;
      if (cnt[r] >= 3 && !three) three = r;
      if (cnt[r] >= 2) { pairs++; if (!hiPair) hiPair = r; else if (!loPair) loPair = r; }
    }
    let fs = -1, top3 = 0;
    for (k = 0; k < 4; k++) {
      if (sct[k] + morph >= need && (fs < 0 || sct[k] > sct[fs])) fs = k;
      if (sct[k] + morph > top3) top3 = sct[k] + morph;
    }
    let run = 0, chain = 0;
    if (n >= need) {
      if (bits & (1 << 14)) bits |= 2; // Ace also counts low
      let gap = 0;
      for (r = 14; r >= 1; r--) {
        if (bits & (1 << r)) { run++; chain |= 1 << r; gap = 0; if (run >= need && !(x.leap || x.four)) break; }
        else if (x.leap && run && !gap) gap = 1;
        else { if (run >= need) break; run = 0; chain = 0; gap = 0; }
      }
      if (run < need) chain = 0;
    }
    p.pair = pairs >= 1; p.twoPair = pairs >= 2; p.three = three > 0;
    p.flush = fs >= 0; p.straight = chain !== 0; p.suit3 = top3 >= 3;
    const t = p.flush && p.straight ? SF : four ? Q4 : three && pairs >= 2 ? FH : p.flush ? FL : p.straight ? ST : three ? T3 : pairs >= 2 ? P2 : pairs ? P1 : HC;
    let m = 0, hi = -1;
    for (k = 0; k < n; k++) {
      c = cards[k];
      let s = false;
      if (x.allScore || c.ins === 'chaos') s = true;
      else {
        const inF = p.flush && (c.ins === 'morph' || group(c.s, x) === fs);
        const inS = p.straight && ((chain & (1 << c.r)) !== 0 || (c.r === 14 && (chain & 2) !== 0));
        if (t === SF) s = inF || inS;
        else if (t === Q4) s = c.r === four;
        else if (t === FH) s = c.r === three || cnt[c.r] >= 2;
        else if (t === FL) s = inF;
        else if (t === ST) s = inS;
        else if (t === T3) s = c.r === three;
        else if (t === P2) s = c.r === hiPair || c.r === loPair;
        else if (t === P1) s = c.r === hiPair;
        else if (hi < 0 || c.r > cards[hi].r) { if (hi >= 0) m &= ~(1 << hi); hi = k; s = true; }
      }
      if (s) m |= 1 << k;
    }
    p.type = t; p.mask = m;
  }

  // ---------- Score one play ----------
  // Order: hand base -> each scoring card left to right (card, insignia, emotion, per-card Informants)
  //        -> Lurk cards still in hand -> Informants top to bottom (each one's emotion included).
  const P: PlayInfo = {
    x: null, type: 0, mask: 0, pair: false, twoPair: false, three: false, flush: false,
    straight: false, suit3: false, sc: 0, un: 0, level: 1, insPlayed: 0, plays: 0, discards: 0, diffVals: true, plain: 0,
  };
  const A: Accumulator = { c: 0, i: 0 };
  function snapPlay(dst?: Partial<PlaySnapshot>): PlaySnapshot {
    const o = (dst || {}) as PlaySnapshot;
    o.type = P.type; o.mask = P.mask; o.pair = P.pair; o.twoPair = P.twoPair; o.three = P.three;
    o.flush = P.flush; o.straight = P.straight; o.suit3 = P.suit3;
    o.sc = P.sc; o.un = P.un; o.level = P.level; o.insPlayed = P.insPlayed;
    return o;
  }
  function scorePlay(
    cards: Card[],
    x: EngineContext,
    plays: number,
    discards: number,
    lurk: number,
    steps?: ScoreStep[] | null,
    opts?: ScorePlayOpts | null,
  ): number {
    classify(cards, x, P);
    const h = HANDS[P.type], lv = x.levels[P.type], n = cards.length;
    let k: number, j: number, c: Card, I: InformantRuntime;
    A.c = h.c + h.dc * (lv - 1); A.i = h.i + h.di * (lv - 1);
    if (steps) steps.push([h.name + ' level ' + lv, A.c, A.i]);
    P.x = x; P.level = lv; P.plays = plays; P.discards = discards; P.insPlayed = 0; P.diffVals = true; P.plain = 0;
    let sc = 0, seen = 0;
    const breakAt = opts && opts.breakAt;
    const sacRng = opts && opts.rng;
    const broken = opts && opts.broken;
    const luckyMask = (opts && opts.luckyMask) || 0;
    for (k = 0; k < n; k++) {
      if (!(P.mask & (1 << k))) continue;
      c = cards[k]; sc++;
      const cv = chipValue(c), bit = c.ins === 'chaos' ? 1 : 1 << c.r;
      if (seen & bit) P.diffVals = false;
      seen |= bit;
      let ins = c.ins;
      if (x.devour && ins) { P.insPlayed++; ins = ''; }
      if (!ins && !c.emo) P.plain++;
      let reps = 1;
      for (j = 0; j < x.againInfs.length; j++) { I = x.againInfs[j]; reps += I.d.again!(I, c, x); }
      const lim = breakAt && breakAt[k] != null ? Math.min(reps, breakAt[k]) : reps;
      const luckHit = !x.devour && !!(c.lucky || (luckyMask & (1 << k)));
      for (let tr = 1; tr <= lim; tr++) {
        A.c += cv;
        if (ins === 'seize') A.c += 30; else if (ins === 'bellow') A.i += 4; else if (ins === 'sacrifice') A.i *= 2;
        if (luckHit) A.i += 20;
        if (c.emo === 'fear') A.c += 50; else if (c.emo === 'cunning') A.i += 10; else if (c.emo === 'delight') A.i *= 1.5; else if (c.emo === 'lucky' && !luckHit) A.i += 20;
        for (j = 0; j < x.cardInfs.length; j++) { I = x.cardInfs[j]; I.d.card!(I, c, A, x); }
        if (ins === 'sacrifice' && sacRng && sacRng() < 0.25) {
          if (broken) broken.push(c);
          break;
        }
      }
      if (steps) steps.push([cardName(c), A.c, A.i]);
    }
    P.sc = sc; P.un = n - sc;
    for (k = 0; k < lurk; k++) A.i *= 1.5;
    if (steps && lurk) steps.push(['Lurk cards in hand', A.c, A.i]);
    for (j = 0; j < x.infs.length; j++) {
      I = x.infs[j];
      if (I.emo === 'fear') A.c += 50; else if (I.emo === 'cunning') A.i += 10;
      if (I.d.end) I.d.end(I, P, A);
      if (I.emo === 'delight') A.i *= 1.5;
      if (steps) steps.push([I.d.n, A.c, A.i]);
    }
    if (opts && opts.snap) snapPlay(opts.snap);
    return Math.floor(A.c * A.i + 1e-6);
  }
  function applyGrowth(x: EngineContext, p?: PlaySnapshot): void {
    const q = p || P;
    for (let j = 0; j < x.growInfs.length; j++) x.growInfs[j].d.grow!(x.growInfs[j], q);
  }

  // ---------- Subsets ----------
  const maskCache: Record<number, number[]> = {};
  function masks(n: number): number[] {
    if (maskCache[n]) return maskCache[n];
    const out: number[] = [];
    for (let m = 1; m < 1 << n; m++) {
      let b = 0, q = m;
      while (q) { b += q & 1; q >>= 1; }
      if (b <= 5) out.push(m);
    }
    return (maskCache[n] = out);
  }
  function pick<T>(hand: T[], m: number): T[] {
    const o: T[] = [];
    for (let k = 0; k < hand.length; k++) if (m & (1 << k)) o.push(hand[k]);
    return o;
  }
  function bits(m: number): number {
    let b = 0;
    while (m) { b += m & 1; m >>= 1; }
    return b;
  }
  function lurkLeft(hand: Card[], m: number): number {
    let l = 0;
    for (let k = 0; k < hand.length; k++) if (!(m & (1 << k)) && hand[k].ins === 'lurk') l++;
    return l;
  }

  function bestPlay(hand: Card[], x: EngineContext, plays: number, discards: number): BestPlayResult {
    const ms = masks(hand.length);
    let best = -1, bm = 0, bb = 0, anyLurk = false;
    for (let q = 0; q < hand.length; q++) if (hand[q].ins === 'lurk') anyLurk = true;
    for (let k = 0; k < ms.length; k++) {
      const s = scorePlay(pick(hand, ms[k]), x, plays, discards, anyLurk ? lurkLeft(hand, ms[k]) : 0);
      if (s > best) { best = s; bm = ms[k]; bb = 0; }
      else if (s === best) {
        bb = bb || bits(bm);
        const nb = bits(ms[k]);
        if (nb < bb) { bm = ms[k]; bb = nb; }
      }
    }
    return { score: best, mask: bm };
  }
  function allPlays(hand: Card[], x: EngineContext, plays: number, discards: number): PlaySummary[] {
    return masks(hand.length).map((m) => {
      const s = scorePlay(pick(hand, m), x, plays, discards, lurkLeft(hand, m));
      return { mask: m, score: s, type: P.type, scoring: P.sc, n: bits(m) };
    });
  }

  // ---------- Quick discard policy used inside simulations ----------
  function reference(x: EngineContext, plays: number, discards: number): ReferenceScores {
    function C(r: number, s: number): Card { return { id: 0, r, s, ins: '', emo: '' }; }
    function S(a: Card[]): number { return scorePlay(a, x, plays, discards, 0); }
    const f = [0, 1, 2, 3].map((s) => S([C(13, s), C(10, s), C(8, s), C(6, s), C(3, s)]));
    return {
      flush: f,
      two: S([C(11, 0), C(11, 3), C(7, 1), C(7, 2)]),
      three: S([C(9, 0), C(9, 1), C(9, 3)]),
      full: S([C(9, 0), C(9, 1), C(9, 3), C(7, 2), C(7, 3)]),
      four: S([C(9, 0), C(9, 1), C(9, 2), C(9, 3)]),
      straight: S([C(10, 0), C(9, 1), C(8, 2), C(7, 3), C(6, 0)]),
    };
  }
  function atLeast(k: number, outs: number, D: number, draws: number): number {
    if (k <= 0) return 1;
    if (outs < k || D <= 0) return 0;
    const p = Math.min(1, outs / D), q = 1 - p;
    let acc = 0, t = Math.pow(q, draws);
    for (let j = 0; j < k && j <= draws; j++) {
      acc += t;
      t = q > 0 ? t * (draws - j) / (j + 1) * p / q : 0;
    }
    return Math.max(0, 1 - acc);
  }
  function policyDiscard(
    hand: Card[],
    best: BestPlayResult,
    ref: ReferenceScores,
    deck: Card[],
    ptr: number,
    discards: number,
    x: EngineContext,
    desperate?: boolean,
  ): number {
    const H = hand.length, D = deck.length - ptr;
    let k: number, r: number, s: number, keep = best.mask, val = desperate ? 0 : best.score;
    const sc = [0, 0, 0, 0], rc = new Int8Array(15), ds = [0, 0, 0, 0], dr = new Int8Array(15);
    for (k = 0; k < H; k++) {
      const c = hand[k];
      if (c.ins === 'chaos') continue;
      rc[c.r]++;
      for (s = 0; s < 4; s++) if (isSuit(c, s, x)) sc[s]++;
    }
    for (k = ptr; k < deck.length; k++) {
      const d = deck[k];
      if (d.ins === 'chaos') continue;
      dr[d.r]++;
      for (s = 0; s < 4; s++) if (isSuit(d, s, x)) ds[s]++;
    }
    const need = x.four ? 4 : 5;
    function consider(v: number, m: number): void { if (v > val) { val = v; keep = m; } }
    function maskOf(fn: (c: Card) => boolean): number {
      let m = 0;
      for (let q = 0; q < H; q++) if (hand[q].ins !== 'chaos' && fn(hand[q])) m |= 1 << q;
      return m;
    }
    for (s = 0; s < 4; s++) if (sc[s] >= 2) {
      const dn = Math.min(5, H - Math.min(sc[s], need)) * discards;
      const suit = s;
      consider(atLeast(need - sc[suit], ds[suit], D, dn) * ref.flush[suit], maskOf((c) => isSuit(c, suit, x)));
    }
    const prs: number[] = [];
    let tr = 0, qd = 0;
    for (r = 14; r >= 2; r--) {
      if (rc[r] >= 2) prs.push(r);
      if (rc[r] === 3) tr = r;
      if (rc[r] >= 4) qd = r;
    }
    const grp = maskOf((c) => rc[c.r] >= 2), gn = bits(grp), dd = Math.min(5, H - gn) * discards;
    if (qd) consider(ref.four * 0.99, grp);
    else if (tr && prs.length === 1) consider(Math.max(atLeast(1, dr[tr], D, dd) * ref.four, (1 - Math.exp(-0.1 * dd)) * ref.full), grp);
    else if (prs.length >= 2) { let o = 0; prs.forEach((q) => { o += dr[q]; }); consider(atLeast(1, o, D, dd) * ref.full, grp); }
    else if (prs.length === 1) consider(Math.max((1 - Math.exp(-0.14 * dd)) * ref.two, atLeast(1, dr[prs[0]], D, dd) * ref.three), grp);
    if (!x.leap) {
      for (let lo = 15 - need; lo >= 1; lo--) {
        let miss = 0, pr = 1;
        for (k = lo; k < lo + need; k++) {
          r = k === 1 ? 14 : k;
          if (!rc[r]) { miss++; pr *= 1 - Math.pow(1 - Math.min(1, dr[r] / Math.max(1, D)), 4 * discards); }
        }
        if (miss <= 2) {
          const used: Record<number, number> = {};
          const low = lo;
          consider(pr * ref.straight, maskOf((c) => {
            const q = c.r === 14 && low === 1 ? 1 : c.r;
            if (q >= low && q < low + need && !used[q]) { used[q] = 1; return true; }
            return false;
          }));
        }
      }
    } else {
      const stepsN = 1 << (need - 1);
      for (let lo2 = 15 - need; lo2 >= 1; lo2--) {
        for (let pat = stepsN - 1; pat >= 0; pat--) {
          const rs = [lo2];
          let cur = lo2, okPat = true;
          for (k = 0; k < need - 1; k++) { cur += (pat & (1 << k)) ? 2 : 1; if (cur > 14) { okPat = false; break; } rs.push(cur); }
          if (!okPat) continue;
          let miss2 = 0, pr2 = 1;
          for (k = 0; k < need; k++) {
            r = rs[k] === 1 ? 14 : rs[k];
            if (!rc[r]) { miss2++; pr2 *= 1 - Math.pow(1 - Math.min(1, dr[r] / Math.max(1, D)), 4 * discards); }
          }
          if (miss2 <= 2) {
            const want: Record<number, number> = {}, used: Record<number, number> = {};
            for (let q2 = 0; q2 < rs.length; q2++) want[rs[q2] === 1 ? 14 : rs[q2]] = 1;
            consider(pr2 * ref.straight, maskOf((c) => {
              if (want[c.r] && !used[c.r]) { used[c.r] = 1; return true; }
              return false;
            }));
          }
        }
      }
    }
    const junk: number[] = [];
    for (k = 0; k < H; k++) if (!(keep & (1 << k)) && hand[k].ins !== 'lurk') junk.push(k);
    junk.sort((a, b) => hand[a].r - hand[b].r);
    let m = 0;
    for (k = 0; k < junk.length && k < 5; k++) m |= 1 << junk[k];
    return m;
  }

  // ---------- Simulation ----------
  function rng(seed: number): () => number {
    return () => {
      seed |= 0;
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffled<T>(a: T[], rnd: () => number): T[] {
    const out = a.slice();
    for (let k = out.length - 1; k > 0; k--) {
      const j = Math.floor(rnd() * (k + 1)), t = out[k];
      out[k] = out[j]; out[j] = t;
    }
    return out;
  }
  // The game breaks ties Moon, Rose, Snowflake, Feather, and groups suits in that order when you sort by suit.
  const SUIT_ORDER = [MOON, ROSE, SNOW, FEATHER], PLACE = [1, 3, 2, 0];
  function byRank(a: Card, b: Card): number { return b.r - a.r || PLACE[a.s] - PLACE[b.s]; }
  function bySuit(a: Card, b: Card): number { return (a.ins === 'chaos' ? 1 : 0) - (b.ins === 'chaos' ? 1 : 0) || PLACE[a.s] - PLACE[b.s] || b.r - a.r; }
  function isSac(c: Card): boolean { return c.ins === 'sacrifice'; }

  // Plays the round out from an action. Returns {win, plays, disc, got}.
  function rollout(S: RolloutState, deck: Card[], act: RolloutAction, sacRng?: (() => number) | null): RolloutResult {
    const hasSac = !!(sacRng && (S.hand.some(isSac) || deck.some(isSac)));
    const x = S.x.growInfs.length || S.x.devour || hasSac || S.x.infs.some((I) => Boolean(I.d.onDiscard)) ? cloneCtx(S.x) : S.x;
    let hand = S.hand, left = S.remaining, plays = S.plays, disc = S.discards, ptr = 0, got = 0;
    const snap = {} as PlaySnapshot;
    function drop(m: number): void {
      const h: Card[] = [];
      for (let k = 0; k < hand.length; k++) if (!(m & (1 << k))) h.push(hand[k]);
      while (h.length < S.handSize && ptr < deck.length) h.push(deck[ptr++]);
      hand = h.sort(byRank);
    }
    function doPlay(m: number): void {
      const cs = pick(hand, m), broken: Card[] | null = hasSac ? [] : null;
      const s = scorePlay(cs, x, plays, disc, lurkLeft(hand, m), null, { rng: hasSac ? sacRng : null, broken, snap });
      applyGrowth(x, snap);
      if (x.devour && snap.insPlayed) {
        x.nIns = Math.max(0, x.nIns - snap.insPlayed);
        for (let q = 0; q < cs.length; q++) if ((snap.mask & (1 << q)) && cs[q].ins === 'chaos') x.nChaos = Math.max(0, x.nChaos - 1);
      }
      if (broken && broken.length) {
        x.nIns = Math.max(0, x.nIns - broken.length);
        if (S.fullSize) x.nShort += broken.length;
      }
      left -= s; got += s; plays--; drop(m);
    }
    function doDisc(m: number): void {
      const cs = pick(hand, m);
      x.infs.forEach((I) => { if (I.d.onDiscard) I.d.onDiscard(I, cs, x); });
      disc--; drop(m);
    }
    if (act.kind === 'play') doPlay(act.mask); else doDisc(act.mask);
    while (left > 0 && plays > 0 && hand.length) {
      const b = bestPlay(hand, x, plays, disc);
      if (b.score < left && (plays === 1 || b.score < left * 0.5) && disc > 0 && !(x.keepDiscards && plays > 1 && disc <= 2) && ptr < deck.length) {
        const m = policyDiscard(hand, b, S.ref, deck, ptr, disc, x, plays === 1);
        if (m) { doDisc(m); continue; }
      }
      doPlay(b.score >= left ? b.mask : pad(hand, b, x, plays, disc, S.ref, deck, ptr));
    }
    return { win: left <= 0, plays, disc, got };
  }
  // Add spare junk cards to a play when they cost nothing: more fresh cards are drawn.
  function pad(hand: Card[], b: BestPlayResult, x: EngineContext, plays: number, disc: number, ref: ReferenceScores, deck: Card[], ptr: number): number {
    let m = b.mask, room = 5 - bits(m);
    if (room <= 0) return m;
    const rest: Card[] = [], idx: number[] = [];
    for (let k = 0; k < hand.length; k++) if (!(m & (1 << k))) { rest.push(hand[k]); idx.push(k); }
    if (!rest.length) return m;
    const rb: BestPlayResult = { score: 0, mask: 0 }, junk = policyDiscard(rest, rb, ref, deck, ptr, 1, x);
    for (let k = 0; k < rest.length && room > 0; k++) if (junk & (1 << k)) {
      const t = m | (1 << idx[k]);
      if (scorePlay(pick(hand, t), x, plays, disc, lurkLeft(hand, t)) >= b.score) { m = t; room--; }
    }
    return m;
  }

  interface CandidateAct {
    kind: 'play' | 'discard';
    mask: number;
    n: number;
    u: number;
    w: number;
    left: number;
    score?: number;
    type?: number;
  }

  function solve(state: SolverState, opts?: SolveOpts): SolveResult {
    const o = opts || {};
    const hand = state.hand || [];
    if (!hand.length) return { plays: [], options: [], sims: 0 };
    const budget = o.ms || 1500, t0 = Date.now();
    const x = context({ levels: state.levels, informants: state.informants, deck: state.allDeck, fullSize: state.fullSize });
    const plays = allPlays(hand, x, state.plays, state.discards);
    plays.sort((a, b) => b.score - a.score || a.n - b.n);
    const tops: PlaySummary[] = [], seen: Record<string, number> = {};
    for (let k = 0; k < plays.length && tops.length < 8; k++) {
      const key = plays[k].score + '|' + plays[k].type;
      if (!seen[key]) { seen[key] = 1; tops.push(plays[k]); }
    }
    const out: SolveResult = { plays: tops, options: [], sims: 0 };
    let rem = state.remaining;
    if (rem > 0 && tops[0].score >= rem) {
      const wins = plays.filter((p) => p.score >= rem);
      const risk = (p: PlaySummary) => pick(hand, p.mask).filter(isSac).length;
      wins.sort((a, b) => risk(a) - risk(b) || b.score - a.score || a.n - b.n);
      const w0 = wins[0];
      let sureWin = risk(w0) === 0;
      if (!sureWin) {
        const cs0 = pick(hand, w0.mask), ba0: Record<number, number> = {};
        cs0.forEach((c, q) => { if (c.ins === 'sacrifice') ba0[q] = 1; });
        sureWin = scorePlay(cs0, x, state.plays, state.discards, lurkLeft(hand, w0.mask), null, { breakAt: ba0 }) >= rem;
      }
      if (sureWin) {
        out.options = [{ kind: 'play', mask: w0.mask, score: w0.score, type: w0.type, win: 1, sure: true }];
        return out;
      }
    }
    if (rem <= 0) rem = Math.max(1, tops[0].score * 4);
    const S: RolloutState = {
      x, hand, remaining: rem, plays: state.plays, discards: state.discards,
      handSize: state.handSize, fullSize: state.fullSize, ref: reference(x, state.plays, state.discards),
    };
    const rnd = rng(12345), acts: CandidateAct[] = [], keyed: Record<string, number> = {};
    function add(kind: 'play' | 'discard', m: number, info?: { score?: number; type?: number }): void {
      if (m && !keyed[kind + m]) {
        keyed[kind + m] = 1;
        acts.push(Object.assign({ kind, mask: m, n: 0, u: 0, w: 0, left: 0 }, info || {}));
      }
    }
    if (state.plays > 0) tops.slice(0, 6).forEach((p) => {
      add('play', p.mask, { score: p.score, type: p.type });
      const pm = pad(hand, p, x, state.plays, state.discards, S.ref, state.deck, 0);
      if (pm !== p.mask) {
        const ps = scorePlay(pick(hand, pm), x, state.plays, state.discards, lurkLeft(hand, pm));
        add('play', pm, { score: ps, type: P.type });
      }
    });
    if (state.discards > 0 && state.deck.length) {
      const quick = shuffledSet(state.deck, rnd, 10), after = state.discards - 1;
      const one = masks(hand.length).map((m) => {
        const keepc: Card[] = [];
        for (let q = 0; q < hand.length; q++) if (!(m & (1 << q))) keepc.push(hand[q]);
        let u = 0;
        for (let z = 0; z < quick.length; z++) {
          const h = keepc.concat(quick[z].slice(0, state.handSize - keepc.length));
          u += Math.min(rem, bestPlay(h, x, state.plays, after).score);
        }
        return { m, u };
      });
      one.sort((a, b) => b.u - a.u);
      one.slice(0, 10).forEach((item) => { add('discard', item.m); });
      add('discard', policyDiscard(hand, tops[0], S.ref, state.deck, 0, state.discards, x, state.plays === 1));
      for (let s = 0; s < 4; s++) {
        let jm = 0, cnts = 0;
        const ord = hand.map((_c, q) => q).filter((q) => !isSuit(hand[q], s, x)).sort((a, b) => hand[a].r - hand[b].r);
        for (let z2 = 0; z2 < ord.length && cnts < 5; z2++) { jm |= 1 << ord[z2]; cnts++; }
        if (hand.length - ord.length >= 2) add('discard', jm);
      }
    }
    let live = acts, seed = 1;
    const stage = [16, 40, 120, 400];
    for (let g = 0; g < stage.length && live.length; g++) {
      for (let it = 0; it < stage[g]; it++) {
        if (g > 0 && Date.now() - t0 > budget) break;
        const iterSeed = seed++ * 7919, dk = shuffled(state.deck, rng(iterSeed));
        for (let k = 0; k < live.length; k++) {
          const a = live[k], r = rollout(S, dk, a, rng(iterSeed ^ 0x51A7));
          a.n++; a.w += r.win ? 1 : 0; a.left += r.win ? r.plays : 0;
          a.u += r.win ? 1 + 0.01 * (r.plays + (state.discardInfo ? r.disc : 0)) : 0.25 * Math.min(1, r.got / rem) * 0.2;
          out.sims++;
        }
      }
      live.sort((p, q) => q.u / q.n - p.u / p.n);
      if (g < stage.length - 1) live = live.slice(0, g === 0 ? 8 : g === 1 ? 4 : 2);
      if (Date.now() - t0 > budget) break;
    }
    acts.sort((p, q) => (q.n - p.n) || (q.u / q.n - p.u / p.n));
    out.options = acts.slice(0, 6).map((a) => ({ kind: a.kind, mask: a.mask, score: a.score, type: a.type, win: a.w / a.n, sims: a.n }));
    return out;
  }
  function shuffledSet<T>(deck: T[], rnd: () => number, n: number): T[][] {
    const o: T[][] = [];
    while (n--) o.push(shuffled(deck, rnd));
    return o;
  }

  // ---------- Wax Seals: best way to use one on the current hand right now ----------
  const SEALS: Record<string, SealDef> = {
    moonlight: { n: 'Moonlight Fervour', max: 3, text: 'up to 3 cards become Moon', f: (c) => { c.s = MOON; } },
    frostover: { n: 'Frost Over', max: 3, text: 'up to 3 cards become Snowflake', f: (c) => { c.s = SNOW; } },
    spout: { n: 'Spout Wings', max: 3, text: 'up to 3 cards become Feather', f: (c) => { c.s = FEATHER; } },
    verdant: { n: 'Verdant Growth', max: 3, text: 'up to 3 cards become Rose', f: (c) => { c.s = ROSE; } },
    empowerment: { n: 'Empowerment', max: 2, text: '+4 Integrity on 2 cards', f: (c) => { c.ins = 'bellow'; } },
    ascension: { n: 'Ascension', max: 2, text: '+30 Chips on 2 cards', f: (c) => { c.ins = 'seize'; } },
    alchemy: { n: 'Alchemy', max: 1, text: 'a card counts as any suit', f: (c) => { c.ins = 'morph'; } },
    transformation: { n: 'Transformation', max: 1, text: 'a card becomes Chaos: +50 Chips, no rank or suit', f: (c) => { c.ins = 'chaos'; } },
    disappearance: { n: 'Disappearance', max: 1, text: '1.5× Integrity while the card stays in hand', f: (c) => { c.ins = 'lurk'; } },
    offering: { n: 'Offering', max: 1, text: '2× Integrity on a card, may destroy it', f: (c) => { c.ins = 'sacrifice'; } },
    deterrence: { n: 'Deterrence', max: 1, text: 'Fear on a card: +50 Chips', f: (c) => { c.emo = 'fear'; } },
    affectation: { n: 'Affectation', max: 1, text: 'Cunning on a card: +10 Integrity', f: (c) => { c.emo = 'cunning'; } },
    ingratiation: { n: 'Ingratiation', max: 1, text: 'Delight on a card: 1.5× Integrity', f: (c) => { c.emo = 'delight'; } },
  };
  function sealTip(state: SolverState, key: string): SealTipResult | null {
    const x = context({ levels: state.levels, informants: state.informants, deck: state.allDeck, fullSize: state.fullSize });
    const seal = SEALS[key], hand = state.hand;
    let best: SealTipResult | null = null;
    masks(hand.length).forEach((m) => {
      if (bits(m) > seal.max) return;
      const h = hand.map((c, k) => {
        if (!(m & (1 << k))) return c;
        const copy = Object.assign({}, c);
        seal.f(copy);
        return copy;
      });
      const b = bestPlay(h, x, state.plays, state.discards);
      if (!best || b.score > best.score || (b.score === best.score && bits(m) < bits(best.target))) {
        scorePlay(pick(h, b.mask), x, state.plays, state.discards, 0);
        best = { key, target: m, mask: b.mask, score: b.score, type: P.type };
      }
    });
    return best;
  }

  // Would a different Informant order score more with this play?
  function orderTip(state: SolverState, mask: number): OrderTipResult | null {
    const inf = state.informants;
    if (inf.length < 2) return null;
    function score(list: Informant[]): number {
      const x = context({ levels: state.levels, informants: list, deck: state.allDeck, fullSize: state.fullSize });
      return scorePlay(pick(state.hand, mask), x, state.plays, state.discards, lurkLeft(state.hand, mask));
    }
    const now = score(inf);
    let bestScore = now, bestOrder: Informant[] | null = null;
    if (inf.length <= 6) {
      (function perm(done: Informant[], rest: Informant[]): void {
        if (!rest.length) {
          const s = score(done);
          if (s > bestScore) { bestScore = s; bestOrder = done.slice(); }
          return;
        }
        for (let k = 0; k < rest.length; k++) {
          perm(done.concat([rest[k]]), rest.slice(0, k).concat(rest.slice(k + 1)));
        }
      })([], inf);
    } else {
      const cur = inf.slice().sort((a, b) => infTier(a) - infTier(b));
      const cs = score(cur);
      if (cs > bestScore) { bestScore = cs; bestOrder = cur.slice(); }
      let improved = true;
      while (improved) {
        improved = false;
        for (let k = 0; k < cur.length - 1; k++) {
          const t = cur[k]; cur[k] = cur[k + 1]; cur[k + 1] = t;
          const s2 = score(cur);
          if (s2 > bestScore) { bestScore = s2; bestOrder = cur.slice(); improved = true; }
          else { cur[k + 1] = cur[k]; cur[k] = t; }
        }
      }
    }
    return bestOrder ? { from: now, to: bestScore, order: bestOrder } : null;
  }

  function hasCardMult(cards: Card[], x: EngineContext): boolean {
    const hasCor = x.infs.some((I) => I.d === INF.coronation);
    return cards.some(
      (c) =>
        (!x.devour && c.ins === 'sacrifice') ||
        c.emo === 'delight' ||
        (hasCor && c.ins !== 'chaos' && (c.r === 12 || c.r === 13)),
    );
  }

  // Would dragging/sorting cards into a different left-to-right order score more with this play?
  function cardOrderTip(state: SolverState, mask: number): CardOrderTipResult | null {
    const played = pick(state.hand, mask);
    if (played.length < 2 || played.length > 5) return null;
    const x = context({ levels: state.levels, informants: state.informants, deck: state.allDeck, fullSize: state.fullSize });
    if (!hasCardMult(played, x)) return null;
    const lurk = lurkLeft(state.hand, mask);
    const now = scorePlay(played, x, state.plays, state.discards, lurk);
    let bestScore = now, bestOrder: Card[] | null = null;
    (function perm(done: Card[], rest: Card[]): void {
      if (!rest.length) {
        const s = scorePlay(done, x, state.plays, state.discards, lurk);
        if (s > bestScore) { bestScore = s; bestOrder = done.slice(); }
        return;
      }
      for (let k = 0; k < rest.length; k++) {
        perm(done.concat([rest[k]]), rest.slice(0, k).concat(rest.slice(k + 1)));
      }
    })([], played);
    return bestOrder ? { from: now, to: bestScore, order: bestOrder } : null;
  }

  // ---------- Table Service: what is worth buying ----------
  const EMO_COST: Record<string, number> = { '': 0, fear: 2, cunning: 3, delight: 5, fervour: 5 };
  const NOT_RATED: Record<string, string> = {
    silverium: 'Pays 4 Insider Info every round. No points of its own.',
    quaffer: 'Pays 1 Insider Info every round for each Lager you’ve drunk. No points of its own.',
    commoner: 'Pays Insider Info when you discard Insignia cards. No points of its own.',
    streak: 'Pays Insider Info for playing High Cards in a row. No points of its own.',
    horned: 'Adds random Insignias, so I can’t predict it.',
    ouroboros: 'Only helps once you have several Insignia cards.',
    wax: 'Grows with Wax Seals used. Depends on what you buy later.',
    benevolent: 'Grows as cards join your deck. Depends on what you buy later.',
    refreshing: 'Grows with rerolls. Depends on how often you reroll.',
    thief: 'Grows as cards are destroyed. Depends on what you buy later.',
    spy: 'Grows as face cards are destroyed. Depends on what you buy later.',
    speculator: 'Grows when Chance Insignias trigger, which is luck.',
    betrayal: 'Grows as you discard face cards. My simulation doesn’t aim for that.',
    collector: 'Type the current × from the card and I can rate it.',
    goodwill: 'Type the Integrity it shows and I can rate it.',
  };
  const OTHER_SEALS: Record<string, OtherSealDef> = {
    dataleak: { n: 'Data Leak', price: 4, text: 'Doubles your Insider Info (up to a limit). Best when you’re holding a lot.' },
    chains: { n: 'Chains', price: 3, text: '3 Insider Info per round while the card stays in hand. No points of its own.' },
    opportunity: { n: 'Opportunity', price: 3, text: 'Luck-based: 20% chance of +20 Integrity.' },
    decay: { n: 'Decay', price: 3, text: 'Destroys up to 2 cards. Useful for thinning, but I can’t rate it.' },
    fission: { n: 'Fission', price: 5, text: 'Copies a card. I can’t rate it.' },
  };
  const SEAL_PRICE: Record<string, number> = {
    moonlight: 2, frostover: 2, spout: 2, verdant: 2, empowerment: 3, ascension: 3, alchemy: 3,
    transformation: 3, disappearance: 3, offering: 3, deterrence: 5, affectation: 6, ingratiation: 7,
  };
  const SEAL_SUIT: Record<string, number> = { moonlight: MOON, frostover: SNOW, spout: FEATHER, verdant: ROSE };
  const ADJ: Record<string, StatAdj> = {
    deal: { handSize: -1, discards: 3 },
    privileged: { handSize: 1 },
    fastidious: { discards: 1 },
    miser: { handSize: 2, plays: -1 },
  };

  function offerNote(o: ShopOffer): string {
    if (o.kind === 'lager') return '';
    if (o.kind === 'seal') return SEALS[o.key] ? '' : OTHER_SEALS[o.key].text;
    const d = INF[o.key];
    if (d.chk && o.v.some((q) => q == null)) return 'Type the number from the card first. The published one looks unreliable.';
    if (NOT_RATED[o.key]) {
      const startVals = (d.cur || []).map((q) => q[1]);
      if (!d.cur || o.cur.every((q, k) => q === startVals[k])) return o.emo && o.emo !== 'fervour' ? '' : NOT_RATED[o.key];
    }
    return '';
  }

  function mix(a: number, b: number): number {
    let t = Math.imul((a + 0x9E3779B9) | 0, 0x85EBCA6B) ^ Math.imul(b + 1, 0xC2B2AE35);
    t ^= t >>> 15; t = Math.imul(t, 0x2C1B3C6D); t ^= t >>> 12; t = Math.imul(t, 0x297A2D39); t ^= t >>> 15;
    return t >>> 0;
  }
  function ordered(deck: Card[], seed: number): Card[] {
    return deck.map((c) => ({ c, k: mix(seed, c.id) })).sort((a, b) => a.k - b.k).map((q) => q.c);
  }
  function isMult(q: Informant): boolean { return !!INF[q.key].mult || q.emo === 'delight'; }
  function addsInt(q: Informant): boolean {
    if (q.emo === 'cunning') return true;
    const d = INF[q.key];
    if (d.mult || !d.end) return false;
    const lbl = (d.cur && d.cur[0] && d.cur[0][0]) || (d.v && d.v[0] && d.v[0][0]) || '';
    return lbl.indexOf('Integrity') >= 0 && lbl.indexOf('×') < 0;
  }
  function infTier(q: Informant): number { return !isMult(q) ? 0 : addsInt(q) ? 1 : 2; }
  function insertInf(list: Informant[], q: Informant): Informant[] {
    const l = list.slice(), t = infTier(q);
    let k = 0;
    while (k < l.length && infTier(l[k]) <= t) k++;
    l.splice(k, 0, q);
    return l;
  }

  function applyItems(st: ShopState, items: ShopOffer[], drop: number | null): BuildState {
    const B: BuildState = {
      levels: st.levels.slice(),
      infs: st.informants.slice(),
      seals: st.seals.filter((k) => Boolean(SEALS[k])),
      deck: st.allDeck,
      full: st.fullSize,
      handSize: st.handSize,
      plays: st.plays,
      discards: st.discards,
    };
    function adj(key: string, sign: number): void {
      const a = ADJ[key];
      if (!a) return;
      if (a.handSize) B.handSize += sign * a.handSize;
      if (a.discards) B.discards += sign * a.discards;
      if (a.plays) B.plays += sign * a.plays;
    }
    if (drop != null) { adj(B.infs[drop].key, -1); B.infs.splice(drop, 1); }
    items.forEach((o) => {
      if (o.kind === 'lager') B.levels[o.key]++;
      else if (o.kind === 'seal') { if (SEALS[o.key]) B.seals.push(o.key); }
      else { B.infs = insertInf(B.infs, { key: o.key, v: o.v, cur: o.cur, emo: o.emo, fated: o.fated }); adj(o.key, 1); }
    });
    return B;
  }

  // Suit seals and Alchemy: use one when it completes a Flush that is clearly better than the current best play.
  function trySuitSeal(R: BuildState, x: EngineContext, hand: Card[], b: BestPlayResult, left: number, plays: number, disc: number): BestPlayResult | null {
    const need = x.four ? 4 : 5;
    for (let q = 0; q < R.seals.length; q++) {
      const key = R.seals[q];
      const suits = key === 'alchemy' ? [0, 1, 2, 3] : SEAL_SUIT[key] != null ? [SEAL_SUIT[key]] : null;
      if (!suits) continue;
      for (let z = 0; z < suits.length; z++) {
        const s = suits[z];
        const off = hand.filter((c) => c.ins !== 'chaos' && !isSuit(c, s, x));
        const n = hand.filter((c) => isSuit(c, s, x)).length;
        const max = key === 'alchemy' ? 1 : 3;
        if (n >= need || need - n > max) continue;
        const ch = off.slice(0, max), old = ch.map((c) => ({ s: c.s, ins: c.ins }));
        ch.forEach(SEALS[key].f);
        const b2 = bestPlay(hand, x, plays, disc);
        if (b2.score >= left || b2.score >= b.score * 1.5) { R.seals.splice(q, 1); return b2; }
        ch.forEach((c, k) => { c.s = old[k].s; c.ins = old[k].ins; });
      }
    }
    return null;
  }
  // Everything else is stamped on the cards about to be played (or kept, for Lurk).
  function stampSeals(R: BuildState, hand: Card[], b: BestPlayResult): boolean {
    let used = false;
    R.seals = R.seals.filter((key) => {
      if (SEAL_SUIT[key] != null || key === 'alchemy') return true;
      const isEmo = key === 'deterrence' || key === 'affectation' || key === 'ingratiation';
      const inPlay = hand.filter((_c, k) => (b.mask & (1 << k)) !== 0);
      const out = hand.filter((_c, k) => (b.mask & (1 << k)) === 0);
      const pool = (key === 'disappearance' || key === 'transformation' ? out.slice().reverse() : inPlay)
        .filter((c) => !(isEmo ? c.emo : c.ins) && c.ins !== 'chaos');
      if (!pool.length || (key === 'transformation' && bits(b.mask) > 4)) return true;
      pool.slice(0, SEALS[key].max).forEach(SEALS[key].f);
      used = true;
      return false;
    });
    return used;
  }

  function simRound(R: BuildState, target: number, seed: number): SimRoundResult {
    if (R.infs.some((q) => q.key === 'summoner')) {
      R.deck.push({ id: 1000 + R.deck.length, r: 2, s: 0, ins: 'chaos', emo: '' });
      R.full = Math.max(R.full, R.deck.length);
    }
    const ctx = () => context({ levels: R.levels, informants: R.infs, deck: R.deck, fullSize: R.full });
    let x = ctx();
    const deck = ordered(R.deck, seed);
    let hand = deck.slice(0, R.handSize).sort(byRank), ptr = hand.length;
    let left = target, plays = Math.max(1, R.plays), disc = Math.max(0, R.discards), got = 0, used = 0;
    const ref = reference(x, plays, disc), sacRng = rng(seed * 1013 + 7), snap = {} as PlaySnapshot;
    function keepTotals(): void {
      R.infs = R.infs.map((q, k) => ({ key: q.key, v: q.v, cur: x.infs[k].cur.slice(), emo: q.emo, n2: q.n2 }));
    }
    function refresh(): void { keepTotals(); x = ctx(); }
    function drop(m: number): void {
      const h: Card[] = [];
      for (let k = 0; k < hand.length; k++) if (!(m & (1 << k))) h.push(hand[k]);
      while (h.length < R.handSize && ptr < deck.length) h.push(deck[ptr++]);
      hand = h.sort(byRank);
    }
    while (left > 0 && plays > 0 && hand.length) {
      let b = bestPlay(hand, x, plays, disc), b2: BestPlayResult | null = null;
      if (R.seals.length && b.score < left && (b2 = trySuitSeal(R, x, hand, b, left, plays, disc))) { b = b2; refresh(); }
      if (b.score < left && (plays === 1 || b.score < left * 0.5) && disc > 0 && !(x.keepDiscards && plays > 1 && disc <= 2) && ptr < deck.length) {
        const dm = policyDiscard(hand, b, ref, deck, ptr, disc, x, plays === 1);
        if (dm) {
          const cs = pick(hand, dm);
          x.infs.forEach((I) => { if (I.d.onDiscard) I.d.onDiscard(I, cs, x); });
          disc--; drop(dm); continue;
        }
      }
      if (R.seals.length && b.score < left && stampSeals(R, hand, b)) { refresh(); b = bestPlay(hand, x, plays, disc); }
      const m = b.score >= left ? b.mask : pad(hand, b, x, plays, disc, ref, deck, ptr);
      const played = pick(hand, m), hasSac = played.some(isSac), broken: Card[] | null = hasSac ? [] : null;
      const s = scorePlay(played, x, plays, disc, lurkLeft(hand, m), null, { rng: hasSac ? sacRng : null, broken, snap });
      const t = snap.type;
      let up = 0, dirty = false;
      applyGrowth(x, snap);
      if (x.devour && snap.insPlayed) {
        for (let q = 0; q < played.length; q++) if ((snap.mask & (1 << q)) && played[q].ins) { played[q].ins = ''; dirty = true; }
      }
      if (broken && broken.length) {
        const dead: Record<number, number> = {};
        broken.forEach((c) => { dead[c.id] = 1; });
        R.deck = R.deck.filter((c) => !dead[c.id]);
        dirty = true;
      }
      R.infs.forEach((q) => {
        if (q.key === 'fortune' && mix(seed + 77, used * 31 + 5) / 4294967296 < 0.25) up++;
        if (q.key === 'favoured' && t === P2) { q.n2 = (q.n2 || 0) + 1; if (q.n2 % 4 === 0) up++; }
      });
      left -= s; got += s; plays--; used++; drop(m);
      if (up) { R.levels[t] += up; dirty = true; }
      if (dirty) refresh();
    }
    keepTotals();
    const end: RoundEndState = { discards: disc, playsUsed: used };
    if (left <= 0) R.infs.forEach((q) => {
      const d = INF[q.key];
      if (d.onRoundEnd) {
        const vNum = q.v.map((val, idx) => (val == null ? (d.v[idx] ? d.v[idx][1] : 0) : val));
        d.onRoundEnd({ v: vNum, cur: q.cur }, end);
      }
    });
    return { win: left <= 0, plays, got };
  }
  function start(B: BuildState): BuildState {
    const own = B.seals.length > 0 || B.infs.some((q) => q.key === 'summoner' || q.key === 'devouring') || B.deck.some(isSac);
    return {
      levels: B.levels.slice(),
      infs: B.infs.map((q) => Object.assign({}, q)),
      seals: B.seals.slice(),
      deck: own ? B.deck.map((c) => Object.assign({}, c)) : B.deck,
      full: B.full,
      handSize: B.handSize,
      plays: B.plays,
      discards: B.discards,
    };
  }
  function simRun(B: BuildState, targets: number[], seed: number): SimRunResult {
    const R = start(B);
    let u = 0, w = 1, cleared = 0, alive = true, first = false;
    for (let k = 0; k < targets.length; k++) {
      const r = simRound(R, targets[k], seed * 64 + k);
      u += w * (r.win ? 1 + 0.01 * r.plays + 0.03 * Math.min(3, Math.log2(r.got / targets[k])) : 0.8 * r.got / targets[k]);
      if (r.win && alive) cleared++; else alive = false;
      if (!k) first = r.win;
      w *= 0.8;
    }
    return { u, cleared, first };
  }

  interface ShopOptionEval {
    ids: number[];
    drop: number | null;
    cost: number;
    B: BuildState;
    us: number[];
    cs: number[];
    fs: number[];
    u: number;
  }

  function shop(st: ShopState, opts?: ShopOpts): ShopResult {
    const oOpts = opts || {};
    const t0 = Date.now(), budget = oOpts.ms || 3500, money = st.money == null ? Infinity : st.money, targets = st.targets;
    const ratable = st.offers.map((_o, k) => k).filter((k) => !offerNote(st.offers[k]));
    const room = st.maxInf - st.informants.length, sealRoom = 2 - st.seals.filter(Boolean).length;
    function option(ids: number[], drop: number | null): ShopOptionEval {
      const items = ids.map((k) => st.offers[k]);
      return { ids, drop, cost: items.reduce((a, o) => a + o.price, 0), B: applyItems(st, items, drop), us: [], cs: [], fs: [], u: 0 };
    }
    function run(o: ShopOptionEval, n: number): ShopOptionEval {
      while (o.us.length < n) {
        const r = simRun(o.B, targets, o.us.length + 1);
        o.us.push(r.u); o.cs.push(r.cleared); o.fs.push(r.first ? 1 : 0); o.u += r.u;
      }
      return o;
    }
    function mean(o: ShopOptionEval): number { return o.u / o.us.length; }
    function late(f: number): boolean { return Date.now() - t0 > budget * f; }
    function counts(ids: number[]): { inf: number; seal: number } {
      let a = 0, b = 0;
      ids.forEach((k) => {
        const o = st.offers[k];
        if (o.kind === 'inf') { if (o.emo !== 'fervour') a++; }
        else if (o.kind === 'seal') b++;
      });
      return { inf: a, seal: b };
    }

    const base = run(option([], null), 24);
    let drops: (number | null)[] = [null];
    if (room <= 0 && ratable.some((k) => st.offers[k].kind === 'inf' && st.offers[k].emo !== 'fervour')) {
      drops = st.informants.map((_q, k) => k)
        .filter((k) => !st.informants[k].fated && !NOT_RATED[st.informants[k].key])
        .map((k) => run(option([], k), 16))
        .sort((a, b) => mean(b) - mean(a))
        .slice(0, 2)
        .map((o) => o.drop);
    }
    function variants(ids: number[]): ShopOptionEval[] {
      const c = counts(ids);
      if (c.seal > sealRoom || c.inf - room > 1) return [];
      if (c.inf <= room || !c.inf) return [option(ids, null)];
      return drops.filter((d): d is number => d != null).map((d) => option(ids, d));
    }
    const singles: Record<string, ShopOptionEval> = {}, pool: ShopOptionEval[] = [];
    ratable.forEach((k) => {
      const v = variants([k]).map((o) => run(o, 24)).sort((a, b) => mean(b) - mean(a));
      if (v.length) { singles[k] = v[0]; if (v[0].cost <= money) pool.push(v[0]); }
    });
    const top = pool.slice().sort((a, b) => mean(b) - mean(a)).slice(0, 5).map((o) => o.ids[0]);
    masks(top.length).forEach((m) => {
      const ids = top.filter((_q, k) => (m & (1 << k)) !== 0);
      if (ids.length > 1) variants(ids).forEach((o) => { if (o.cost <= money) pool.push(o); });
    });
    let live = pool.concat([base]);
    const stage = [24, 60, 150, 300], keep = [8, 4, 3];
    for (let g = 0; g < stage.length; g++) {
      for (let n = 8; n <= stage[g]; n += 8) { if (g && late(0.8)) break; live.forEach((o) => { run(o, n); }); }
      live.sort((a, b) => mean(b) - mean(a));
      if (g < keep.length) live = live.slice(0, keep[g]);
      if (late(0.8)) break;
    }
    let best = live[0], trimmed = false;
    const worth = targets.length > 1 ? 0.003 : 0;
    for (let again = true; again && best.ids.length;) {
      again = false;
      let less: ShopOptionEval[] = [];
      best.ids.forEach((id) => {
        const ids = best.ids.filter((q) => q !== id);
        less = less.concat(ids.length ? variants(ids) : [base]);
      });
      less.forEach((o) => { run(o, Math.min(best.us.length, late(1) ? 60 : 200)); });
      let pickd: ShopOptionEval | null = null, pd = Infinity;
      less.forEach((o) => {
        const n = Math.min(o.us.length, best.us.length);
        let d = 0, dd = 0;
        for (let k = 0; k < n; k++) { const e = best.us[k] - o.us[k]; d += e; dd += e * e; }
        d /= n;
        const se = Math.sqrt(Math.max(0, dd / n - d * d) / n);
        const net = d - worth * (best.cost - o.cost);
        if (net < 0.5 * se + 0.002 && net < pd) { pd = net; pickd = o; }
      });
      if (pickd) { best = pickd; again = trimmed = true; }
    }
    const N = Math.max(80, best.us.length);
    run(best, N); run(base, N);
    for (let n = 40; n <= N; n += 40) Object.keys(singles).forEach((k) => { if (!late(1)) run(singles[k], n); });
    function strength(o: ShopOptionEval): number {
      const n = 24;
      let t = 0;
      for (let k = 0; k < n; k++) t += simRound(start(o.B), Infinity, 9000 + k).got;
      return Math.round(t / n);
    }
    function avg(a: number[], n: number): number {
      let t = 0;
      for (let k = 0; k < n; k++) t += a[k];
      return t / n;
    }
    function report(o: ShopOptionEval): ShopOptionReport {
      const n = Math.min(o.us.length, base.us.length);
      return { ids: o.ids, drop: o.drop, cost: o.cost, next: avg(o.fs, n), cleared: avg(o.cs, n), gain: avg(o.us, n) - avg(base.us, n), strength: strength(o), sims: n };
    }
    const sing: Record<string, ShopOptionReport> = {};
    Object.keys(singles).forEach((k) => { sing[k] = report(singles[k]); });
    return { base: report(base), best: report(best), trimmed, singles: sing, horizon: targets.length, ms: Date.now() - t0 };
  }

  const RN: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  function rankName(r: number): string { return RN[r] || String(r); }
  function cardName(c: Pick<Card, 'r' | 's' | 'ins'>): string { return c.ins === 'chaos' ? 'Chaos card' : rankName(c.r) + ' ' + SUITS[c.s]; }

  function explain(state: SolverState, mask: number): ExplainResult {
    const x = context({ levels: state.levels, informants: state.informants, deck: state.allDeck, fullSize: state.fullSize });
    const steps: ScoreStep[] = [], snap = {} as PlaySnapshot;
    const s = scorePlay(pick(state.hand, mask), x, state.plays, state.discards, lurkLeft(state.hand, mask), steps, { snap });
    return { score: s, type: snap.type, steps, scoring: snap.mask };
  }
  function afterPlay(state: SolverState, mask: number): number[][] {
    const x = context({ levels: state.levels, informants: state.informants, deck: state.allDeck, fullSize: state.fullSize });
    const snap = {} as PlaySnapshot;
    scorePlay(pick(state.hand, mask), x, state.plays, state.discards, lurkLeft(state.hand, mask), null, { snap });
    applyGrowth(x, snap);
    return x.infs.map((I) => I.cur);
  }
  function afterDiscard(state: SolverState, mask: number): number[][] {
    const x = context({ levels: state.levels, informants: state.informants, deck: state.allDeck, fullSize: state.fullSize });
    const cs = pick(state.hand, mask);
    x.infs.forEach((I) => { if (I.d.onDiscard) I.d.onDiscard(I, cs, x); });
    return x.infs.map((I) => I.cur);
  }

  // ---------- The game gave a different score: which one thing (or level plus running total) would explain it exactly? ----------
  function diagnose(state: SolverState, mask: number, actual: number): DiagnoseCause[] {
    const out: DiagnoseCause[] = [], hand = state.hand, infs = state.informants;
    function score(h: Card[] | null, list: Informant[] | null, levels?: number[] | null, opts?: ScorePlayOpts | null): number {
      const x = context({ levels: levels || state.levels, informants: list || infs, deck: state.allDeck, fullSize: state.fullSize });
      return scorePlay(pick(h || hand, mask), x, state.plays, state.discards, lurkLeft(h || hand, mask), null, opts);
    }
    function withCard(k: number, f: Partial<Card>): Card[] {
      return hand.map((c, q) => (q === k ? Object.assign({}, c, f) : c));
    }
    function withInf(k: number, f: Partial<Informant>): Informant[] {
      return infs.map((c, q) => (q === k ? Object.assign({}, c, f) : c));
    }
    function hit(o: DiagnoseCause, s: number): void { if (s === actual) out.push(o); }
    const x0 = context({ levels: state.levels, informants: infs, deck: state.allDeck, fullSize: state.fullSize });
    const playedCards = pick(hand, mask), lurk0 = lurkLeft(hand, mask), snap0 = {} as PlaySnapshot;
    scorePlay(playedCards, x0, state.plays, state.discards, lurk0, null, { snap: snap0 });
    const type = snap0.type, luck = infs.some((q) => q.key === 'fortune');
    // Check Sacrifice cards shattering mid-play and skipping remaining retriggers.
    if (!x0.devour && x0.againInfs.length) {
      const sacList: { k: number; c: Card; reps: number }[] = [];
      playedCards.forEach((c, k) => {
        if (!(snap0.mask & (1 << k)) || c.ins !== 'sacrifice') return;
        let reps = 1;
        for (let j = 0; j < x0.againInfs.length; j++) reps += x0.againInfs[j].d.again!(x0.againInfs[j], c, x0);
        if (reps > 1) sacList.push({ k, c, reps });
      });
      if (sacList.length) {
        const tryBreak = (brks: { k: number; c: Card; t: number; reps: number }[]): void => {
          const ba: Record<number, number> = {};
          brks.forEach((b) => { ba[b.k] = b.t; });
          if (scorePlay(playedCards, x0, state.plays, state.discards, lurk0, null, { breakAt: ba }) !== actual) return;
          if (brks.length === 1) {
            const b = brks[0], skip = b.reps - b.t;
            out.push({
              kind: 'sacrificeBroke',
              id: b.c.id,
              card: cardName(b.c),
              triggers: b.t,
              of: b.reps,
              note: cardName(b.c) + ' [sacrifice] shattered after trigger ' + b.t + ' of ' + b.reps + ', skipping its remaining retrigger' + (skip > 1 ? 's' : ''),
            });
          } else {
            out.push({
              kind: 'sacrificeBroke',
              id: brks[0].c.id,
              ids: brks.map((b) => b.c.id),
              card: brks.map((b) => cardName(b.c)).join(' & '),
              triggers: brks[0].t,
              of: brks[0].reps,
              breaks: brks.map((b) => ({ id: b.c.id, card: cardName(b.c), triggers: b.t, of: b.reps })),
              note: brks.map((b) => cardName(b.c) + ' (after trigger ' + b.t + '/' + b.reps + ')').join(' and ') + ' shattered, skipping remaining retriggers',
            });
          }
        };
        sacList.forEach((s) => { for (let t = 1; t < s.reps; t++) tryBreak([{ k: s.k, c: s.c, t, reps: s.reps }]); });
        if (sacList.length > 1) {
          (function combo(idx: number, chosen: { k: number; c: Card; t: number; reps: number }[]): void {
            if (idx === sacList.length) { if (chosen.length > 1) tryBreak(chosen); return; }
            const s = sacList[idx];
            combo(idx + 1, chosen);
            for (let t = 1; t < s.reps; t++) combo(idx + 1, chosen.concat([{ k: s.k, c: s.c, t, reps: s.reps }]));
          })(0, []);
        }
      }
    }
    // The first running total for Informant k that gives the real score, and what its card shows after the play.
    function total(k: number, j: number, levels?: number[]): { value: number; now: number } | null {
      const q = infs[k], d = INF[q.key], step = d.mult ? 0.05 : 1, top = d.mult ? 8 : 400;
      for (let v = d.mult ? 1 : 0; v <= top; v = r2(v + step)) {
        if (v === q.cur[j]) continue;
        const c = q.cur.slice(); c[j] = v;
        const list = withInf(k, { cur: c }), sn = {} as PlaySnapshot;
        if (score(null, list, levels, { snap: sn }) !== actual) continue;
        const vNum = q.v.map((val, idx) => (val == null ? (d.v[idx] ? d.v[idx][1] : 0) : val));
        const I = { v: vNum, cur: c.slice() };
        if (d.grow) d.grow(I, sn);
        return { value: v, now: I.cur[j] };
      }
      return null;
    }
    function raised(d: number): number[] { const l = state.levels.slice(); l[type] += d; return l; }
    infs.forEach((q, k) => {
      const emos = q.emo === 'delight' ? ['fervour', '', 'fear', 'cunning', 'delight'] : ['', 'fear', 'cunning', 'delight'];
      emos.forEach((e) => {
        if (e !== q.emo) hit({ kind: 'infEmo', inf: k, emo: e }, score(null, withInf(k, { emo: e })));
      });
    });
    hand.forEach((c, k) => {
      const played = mask & (1 << k);
      if (!played) {
        if (c.ins !== 'lurk') hit({ kind: 'held', id: c.id, ins: 'lurk' }, score(withCard(k, { ins: 'lurk' }), null));
        else hit({ kind: 'held', id: c.id, ins: '' }, score(withCard(k, { ins: '' }), null));
        return;
      }
      ['', 'fear', 'cunning', 'delight'].forEach((e) => { if (e !== c.emo) hit({ kind: 'cardEmo', id: c.id, emo: e }, score(withCard(k, { emo: e }), null)); });
      ['', 'seize', 'bellow', 'sacrifice'].forEach((e) => { if (e !== c.ins && c.ins !== 'chaos') hit({ kind: 'cardIns', id: c.id, ins: e }, score(withCard(k, { ins: e }), null)); });
      if (c.ins === 'chance') hit({ kind: 'lucky', id: c.id }, score(withCard(k, { lucky: true }), null));
    });
    [-2, -1, 1, 2].forEach((d) => {
      if (state.levels[type] + d < 1) return;
      const l = raised(d);
      hit({ kind: 'level', hand: type, level: l[type], luck: luck && d === 1 }, score(null, null, l));
    });
    infs.forEach((q, k) => {
      const d = INF[q.key];
      (d.cur || []).forEach((_u, j) => {
        const t = total(k, j);
        if (t) out.push({ kind: 'cur', inf: k, j, value: t.value, now: t.now });
      });
      if (d.chk) {
        for (let v = 0.5; v <= 20; v += 0.5) {
          if (v !== q.v[0] && score(null, withInf(k, { v: [v] })) === actual) {
            out.push({ kind: 'v', inf: k, j: 0, value: v });
            break;
          }
        }
      }
    });
    // Deck-count drift when deck-counting Informants are active (Chaos Crown, The Lurker, Assassin).
    function scoreWithCount(field: 'nChaos' | 'nIns' | 'nShort', val: number): number {
      const xc = cloneCtx(x0);
      xc[field] = val;
      return scorePlay(playedCards, xc, state.plays, state.discards, lurk0);
    }
    if (infs.some((q) => q.key === 'chaoscrown')) {
      for (let nc = 0; nc <= 20; nc++) if (nc !== x0.nChaos && scoreWithCount('nChaos', nc) === actual) {
        out.push({ kind: 'deckCount', field: 'nChaos', from: x0.nChaos, value: nc, note: 'Deck has ' + nc + ' Chaos card' + (nc === 1 ? '' : 's') + ' (helper has ' + x0.nChaos + ')' });
        break;
      }
    }
    if (infs.some((q) => q.key === 'lurker')) {
      for (let ni = 0; ni <= 60; ni += 2) if (Math.floor(ni / 2) !== Math.floor(x0.nIns / 2) && scoreWithCount('nIns', ni) === actual) {
        out.push({ kind: 'deckCount', field: 'nIns', from: x0.nIns, value: ni, note: 'Deck has ' + ni + '–' + (ni + 1) + ' Insignia cards (helper has ' + x0.nIns + ')' });
        break;
      }
    }
    if (infs.some((q) => q.key === 'assassin')) {
      for (let ns = 0; ns <= 30; ns++) if (ns !== x0.nShort && scoreWithCount('nShort', ns) === actual) {
        out.push({ kind: 'deckCount', field: 'nShort', from: x0.nShort, value: ns, note: 'Deck is ' + ns + ' card' + (ns === 1 ? '' : 's') + ' short of full (helper has ' + x0.nShort + ')' });
        break;
      }
    }
    if (infs.length > 1 && infs.length < 7) {
      (function perm(done: Informant[], rest: Informant[]): void {
        if (out.some((o) => o.kind === 'order')) return;
        if (!rest.length) {
          if (score(null, done) === actual) out.push({ kind: 'order', order: done.map((q) => infs.indexOf(q)) });
          return;
        }
        rest.forEach((q, k) => { perm(done.concat([q]), rest.slice(0, k).concat(rest.slice(k + 1))); });
      })([], infs);
    }
    if (playedCards.length > 1 && playedCards.length <= 5 && hasCardMult(playedCards, x0)) {
      (function perm(done: Card[], rest: Card[]): void {
        if (out.some((o) => o.kind === 'cardOrder')) return;
        if (!rest.length) {
          if (scorePlay(done, x0, state.plays, state.discards, lurk0) === actual) {
            out.push({ kind: 'cardOrder', order: done.map((c) => c.id) });
          }
          return;
        }
        for (let k = 0; k < rest.length; k++) {
          perm(done.concat([rest[k]]), rest.slice(0, k).concat(rest.slice(k + 1)));
        }
      })([], playedCards);
    }
    if (out.length < 3) {
      Object.keys(INF).forEach((key) => {
        const d = INF[key];
        if ((d.passive && !d.rule) || infs.some((q) => q.key === key)) return;
        hit({ kind: 'missing', key }, score(null, insertInf(infs, { key, v: d.v.map((v) => v[1]), cur: (d.cur || []).map((v) => v[1]), emo: '' })));
      });
    }
    // Nothing alone explains it: a level that went up unnoticed together with one running total that is off.
    if (!out.length) {
      [1, 2].forEach((d) => {
        infs.forEach((q, k) => {
          (INF[q.key].cur || []).forEach((_u, j) => {
            const l = raised(d), t = total(k, j, l);
            if (t) out.push({ kind: 'both', hand: type, level: l[type], luck: luck && d === 1, inf: k, j, value: t.value, now: t.now });
          });
        });
      });
    }
    const hasLuck = (c: DiagnoseCause): number => ('luck' in c && c.luck ? 1 : 0);
    return out.sort((a, b) => ((b.kind === 'sacrificeBroke' ? 1 : 0) - (a.kind === 'sacrificeBroke' ? 1 : 0)) || (hasLuck(b) - hasLuck(a)));
  }

  // Nearest reachable (Chips, Integrity) factorization of an unexplained score compared to predicted (C, I).
  function explainGap(state: SolverState, mask: number, actual: number): ExplainGapResult | null {
    if (!(actual > 0)) return null;
    const x = context({ levels: state.levels, informants: state.informants, deck: state.allDeck, fullSize: state.fullSize });
    const pred = scorePlay(pick(state.hand, mask), x, state.plays, state.discards, lurkLeft(state.hand, mask));
    const predC = A.c, predI = A.i;
    let best: { c: number; i: number } | null = null, bestCost = Infinity;
    function tryPair(c: number, i: number): void {
      if (!(c >= 1 && i > 0) || Math.floor(c * i + 1e-6) !== actual) return;
      let cost = Math.abs(Math.log(c / Math.max(1, predC))) + Math.abs(Math.log(i / Math.max(0.5, predI)));
      if (Math.abs(i - Math.round(i)) < 1e-6) cost -= 0.05;
      if (Math.abs((i % 1) - (predI % 1)) < 1e-6) cost -= 0.02;
      if (c === predC || Math.abs(i - predI) < 1e-6) cost -= 0.03;
      if (cost < bestCost) { bestCost = cost; best = { c, i }; }
    }
    const lim = Math.floor(Math.sqrt(actual));
    for (let d = 1; d <= lim; d++) if (actual % d === 0) { tryPair(actual / d, d); tryPair(d, actual / d); }
    const maxHalf = Math.min(2000, Math.max(400, Math.ceil(predI * 8)));
    for (let h2 = 1; h2 <= maxHalf; h2++) {
      const hi = h2 / 2, hc = Math.ceil(actual / hi - 1e-9);
      tryPair(hc, hi);
    }
    if (predI > 0) tryPair(Math.ceil(actual / predI - 1e-9), predI);
    if (predC > 0) { tryPair(predC, r2(actual / predC)); tryPair(predC, r2(Math.ceil(actual * 20 / predC) / 20)); }
    if (!best) return null;
    const nearC = (best as { c: number; i: number }).c;
    const nearI = r2((best as { c: number; i: number }).i);
    const dC = nearC - predC, dI = r2(nearI - predI), ratioI = predI ? r2(nearI / predI) : 0;
    const sDC = (dC >= 0 ? '+' : '') + dC, sDI = (dI >= 0 ? '+' : '') + dI;
    return {
      actual,
      predicted: pred,
      predC,
      predI: r2(predI),
      nearC,
      nearI,
      dC,
      dI,
      ratioI,
      summary: 'Actual ' + actual + ' ≈ ' + nearC + ' × ' + nearI + ' vs predicted ' + predC + ' × ' + r2(predI) + ' (Chips ' + sDC + ', Integrity ' + sDI + ' / ×' + ratioI + ')',
    };
  }

  return {
    HANDS, diagnose, explainGap, SUIT_ORDER, bySuit, SUITS, INF, SEALS, solve, explain, sealTip, orderTip, cardOrderTip,
    shop, offerNote, applyItems, insertInf, ADJ, EMO_COST, OTHER_SEALS, SEAL_PRICE,
    afterPlay, afterDiscard, rankName, cardName, byRank, bits, pick,
    _test: { context, scorePlay, bestPlay, P, simRun, simRound, start, policyDiscard, reference, rollout },
  };
}

export const SG: EngineAPI = createEngine();
