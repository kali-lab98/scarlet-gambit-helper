export type Insignia =
  | ''
  | 'seize'
  | 'bellow'
  | 'morph'
  | 'sacrifice'
  | 'lurk'
  | 'bind'
  | 'chance'
  | 'chaos';

export type Emotion = '' | 'fear' | 'cunning' | 'delight' | 'fervour' | 'lucky';

export type SuitIndex = 0 | 1 | 2 | 3;

export interface Card {
  id: number;
  r: number;
  s: number;
  ins: string;
  emo: string;
  lucky?: boolean;
}

export interface HandDef {
  name: string;
  c: number;
  i: number;
  dc: number;
  di: number;
  lager: string;
}

export interface Accumulator {
  c: number;
  i: number;
}

export interface Informant {
  key: string;
  v: (number | null)[];
  cur: number[];
  emo: string;
  fated?: boolean;
  isNew?: boolean;
  n2?: number;
}

export interface InformantRuntime {
  d: InformantDef;
  v: number[];
  cur: number[];
  emo: string;
}

export interface PlaySnapshot {
  type: number;
  mask: number;
  pair: boolean;
  twoPair: boolean;
  three: boolean;
  flush: boolean;
  straight: boolean;
  suit3: boolean;
  sc: number;
  un: number;
  level: number;
  insPlayed: number;
}

export interface PlayInfo extends PlaySnapshot {
  x: EngineContext | null;
  plays: number;
  discards: number;
  diffVals: boolean;
  plain: number;
}

export interface RoundEndState {
  discards: number;
  playsUsed: number;
}

export type RuleFlag = 'allScore' | 'four' | 'alliance' | 'leap' | 'allFace' | 'devour';

export interface InformantDef {
  n: string;
  text: string;
  price: number;
  v: [string, number][];
  cur?: [string, number][];
  chk?: boolean;
  mult?: boolean;
  grows?: boolean;
  passive?: boolean;
  rule?: RuleFlag;
  suit?: number;
  card?: (I: InformantRuntime, c: Card, a: Accumulator, x: EngineContext) => void;
  again?: (I: InformantRuntime, c: Card, x: EngineContext) => number;
  end?: (I: InformantRuntime, p: PlayInfo, a: Accumulator) => void;
  grow?: (I: { v: number[]; cur: number[] }, p: PlaySnapshot) => void;
  onDiscard?: (I: InformantRuntime, cards: Card[], x: EngineContext) => void;
  onRoundEnd?: (I: { v: number[]; cur: number[] }, s: RoundEndState) => void;
}

export interface ContextConfig {
  levels: number[];
  informants: Informant[];
  deck?: Card[];
  fullSize?: number;
}

export interface EngineContext {
  levels: number[];
  infs: InformantRuntime[];
  allScore: boolean;
  four: boolean;
  alliance: boolean;
  leap: boolean;
  allFace: boolean;
  devour: boolean;
  nInf: number;
  nChaos: number;
  nIns: number;
  nShort: number;
  cardInfs: InformantRuntime[];
  againInfs: InformantRuntime[];
  growInfs: InformantRuntime[];
  keepDiscards: boolean;
}

export interface ScorePlayOpts {
  breakAt?: Record<number, number>;
  rng?: (() => number) | null;
  broken?: Card[] | null;
  luckyMask?: number;
  snap?: Partial<PlaySnapshot>;
}

export type ScoreStep = [string, number, number];

export interface PlaySummary {
  mask: number;
  score: number;
  type: number;
  scoring: number;
  n: number;
}

export interface BestPlayResult {
  score: number;
  mask: number;
}

export interface ReferenceScores {
  flush: number[];
  two: number;
  three: number;
  full: number;
  four: number;
  straight: number;
}

export interface RolloutAction {
  kind: 'play' | 'discard';
  mask: number;
}

export interface RolloutState {
  x: EngineContext;
  hand: Card[];
  remaining: number;
  plays: number;
  discards: number;
  handSize: number;
  fullSize?: number;
  ref: ReferenceScores;
}

export interface RolloutResult {
  win: boolean;
  plays: number;
  disc: number;
  got: number;
}

export interface SolverState {
  hand: Card[];
  deck: Card[];
  levels: number[];
  informants: Informant[];
  allDeck: Card[];
  fullSize?: number;
  remaining: number;
  plays: number;
  discards: number;
  handSize: number;
  discardInfo?: boolean;
}

export interface SolveOpts {
  ms?: number;
}

export interface SolveOption {
  kind: 'play' | 'discard';
  mask: number;
  score?: number;
  type?: number;
  win: number;
  sure?: boolean;
  sims?: number;
}

export interface SolveResult {
  plays: PlaySummary[];
  options: SolveOption[];
  sims: number;
}

export interface SealDef {
  n: string;
  max: number;
  text: string;
  f: (c: Card) => void;
}

export interface OtherSealDef {
  n: string;
  price: number;
  text: string;
}

export interface SealTipResult {
  key: string;
  target: number;
  mask: number;
  score: number;
  type: number;
}

export interface OrderTipResult {
  from: number;
  to: number;
  order: Informant[];
}

export interface CardOrderTipResult {
  from: number;
  to: number;
  order: Card[];
}

export interface StatAdj {
  handSize?: number;
  discards?: number;
  plays?: number;
}

export type ShopOffer =
  | { kind: 'inf'; key: string; v: (number | null)[]; cur: number[]; emo: string; price: number; fated?: boolean }
  | { kind: 'lager'; key: number; price: number }
  | { kind: 'seal'; key: string; price: number };

export interface BuildState {
  levels: number[];
  infs: Informant[];
  seals: string[];
  deck: Card[];
  full: number;
  handSize: number;
  plays: number;
  discards: number;
}

export interface SimRoundResult {
  win: boolean;
  plays: number;
  got: number;
}

export interface SimRunResult {
  u: number;
  cleared: number;
  first: boolean;
}

export interface ShopState {
  levels: number[];
  informants: Informant[];
  seals: string[];
  allDeck: Card[];
  fullSize: number;
  handSize: number;
  plays: number;
  discards: number;
  maxInf: number;
  money: number | null;
  targets: number[];
  offers: ShopOffer[];
}

export interface ShopOpts {
  ms?: number;
}

export interface ShopOptionReport {
  ids: number[];
  drop: number | null;
  cost: number;
  next: number;
  cleared: number;
  gain: number;
  strength: number;
  sims: number;
}

export interface ShopResult {
  base: ShopOptionReport;
  best: ShopOptionReport;
  trimmed: boolean;
  singles: Record<string, ShopOptionReport>;
  horizon: number;
  ms: number;
}

export interface ExplainResult {
  score: number;
  type: number;
  steps: ScoreStep[];
  scoring: number;
}

export interface SacrificeBreakDetail {
  id: number;
  card: string;
  triggers: number;
  of: number;
}

export type DiagnoseCause =
  | { kind: 'infEmo'; inf: number; emo: string }
  | { kind: 'cardEmo'; id: number; emo: string }
  | { kind: 'cardIns'; id: number; ins: string }
  | { kind: 'held'; id: number; ins: string }
  | { kind: 'lucky'; id: number }
  | {
      kind: 'sacrificeBroke';
      id: number;
      ids?: number[];
      card: string;
      triggers: number;
      of: number;
      breaks?: SacrificeBreakDetail[];
      note: string;
    }
  | { kind: 'level'; hand: number; level: number; luck: boolean }
  | { kind: 'cur'; inf: number; j: number; value: number; now: number }
  | { kind: 'v'; inf: number; j: number; value: number }
  | { kind: 'deckCount'; field: 'nChaos' | 'nIns' | 'nShort'; from: number; value: number; note: string }
  | { kind: 'order'; order: number[] }
  | { kind: 'cardOrder'; order: number[] }
  | { kind: 'missing'; key: string }
  | { kind: 'both'; hand: number; level: number; luck: boolean; inf: number; j: number; value: number; now: number };

export interface ExplainGapResult {
  actual: number;
  predicted: number;
  predC: number;
  predI: number;
  nearC: number;
  nearI: number;
  dC: number;
  dI: number;
  ratioI: number;
  summary: string;
}

export interface EngineTestAPI {
  context: (cfg: ContextConfig) => EngineContext;
  scorePlay: (
    cards: Card[],
    x: EngineContext,
    plays: number,
    discards: number,
    lurk: number,
    steps?: ScoreStep[] | null,
    opts?: ScorePlayOpts | null,
  ) => number;
  bestPlay: (hand: Card[], x: EngineContext, plays: number, discards: number) => BestPlayResult;
  P: PlayInfo;
  simRun: (B: BuildState, targets: number[], seed: number) => SimRunResult;
  simRound: (R: BuildState, target: number, seed: number) => SimRoundResult;
  start: (B: BuildState) => BuildState;
  policyDiscard: (
    hand: Card[],
    best: BestPlayResult,
    ref: ReferenceScores,
    deck: Card[],
    ptr: number,
    discards: number,
    x: EngineContext,
    desperate?: boolean,
  ) => number;
  reference: (x: EngineContext, plays: number, discards: number) => ReferenceScores;
  rollout: (S: RolloutState, deck: Card[], act: RolloutAction, sacRng?: (() => number) | null) => RolloutResult;
}

export interface EngineAPI {
  HANDS: HandDef[];
  SUITS: string[];
  SUIT_ORDER: number[];
  INF: Record<string, InformantDef>;
  SEALS: Record<string, SealDef>;
  OTHER_SEALS: Record<string, OtherSealDef>;
  SEAL_PRICE: Record<string, number>;
  EMO_COST: Record<string, number>;
  ADJ: Record<string, StatAdj>;
  solve: (state: SolverState, opts?: SolveOpts) => SolveResult;
  shop: (st: ShopState, opts?: ShopOpts) => ShopResult;
  offerNote: (o: ShopOffer) => string;
  sealTip: (state: SolverState, key: string) => SealTipResult | null;
  orderTip: (state: SolverState, mask: number) => OrderTipResult | null;
  cardOrderTip: (state: SolverState, mask: number) => CardOrderTipResult | null;
  explain: (state: SolverState, mask: number) => ExplainResult;
  diagnose: (state: SolverState, mask: number, actual: number) => DiagnoseCause[];
  explainGap: (state: SolverState, mask: number, actual: number) => ExplainGapResult | null;
  applyItems: (st: ShopState, items: ShopOffer[], drop: number | null) => BuildState;
  insertInf: (list: Informant[], q: Informant) => Informant[];
  afterPlay: (state: SolverState, mask: number) => number[][];
  afterDiscard: (state: SolverState, mask: number) => number[][];
  rankName: (r: number) => string;
  cardName: (c: Pick<Card, 'r' | 's' | 'ins'>) => string;
  byRank: (a: Card, b: Card) => number;
  bySuit: (a: Card, b: Card) => number;
  bits: (m: number) => number;
  pick: <T>(hand: T[], m: number) => T[];
  _test: EngineTestAPI;
}

export interface SolverWorkerRequest {
  token: number;
  kind: 'solve' | 'shop';
  state: SolverState | ShopState;
  opts?: SolveOpts | ShopOpts;
}

export interface SolverWorkerResponse {
  token: number;
  kind: 'solve' | 'shop';
  res?: SolveResult | ShopResult;
  err?: string;
}
