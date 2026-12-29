import type {
  Card,
  DiagnoseCause,
  EngineAPI,
  ExplainGapResult,
  ExplainResult,
  Informant,
  ShopOffer as EngineShopOffer,
  ShopResult,
  ShopState,
  SolveResult,
  SolverState,
} from '../engine/types';
import type {
  CalibrationConfig,
  EmotionKey,
  SidebarSlot,
  VisionCard,
  VisionDebugOverlay,
  VisionFrame,
  VisionReading,
} from '../vision/types';

export type {
  CalibrationConfig,
  Card,
  DiagnoseCause,
  EmotionKey,
  EngineAPI,
  ExplainGapResult,
  ExplainResult,
  Informant,
  ShopResult,
  ShopState,
  SidebarSlot,
  SolveResult,
  SolverState,
  VisionCard,
  VisionDebugOverlay,
  VisionFrame,
  VisionReading,
};

export type SyncPhase = 'IDLE' | 'HAND_STABLE' | 'PLAY_PENDING' | 'SHOP';

export interface CardOldSnapshot {
  ins: string;
  mine?: number;
  over?: string;
  plain?: number;
}

export interface GameCard extends Card {
  saw?: string;
  pend?: number;
  mine?: number;
  over?: string;
  plain?: number;
  guess?: number;
  old?: CardOldSnapshot;
  at?: number;
  // Vision telemetry for UI confidence pills & visual order
  vSure?: boolean;
  vScore?: number;
  vMargin?: number;
  visualIndex?: number;
}

export interface OwnedInformant extends Informant {
  v: number[];
  cur: number[];
  emo: string;
  isNew?: boolean;
  manual?: boolean;
}

export interface DroppedInformant {
  inf: OwnedInformant;
  k: number;
}

export type ShopOffer = EngineShopOffer & { check?: string; emoWarn?: string };

export interface BoughtItem {
  o: ShopOffer;
  kind: ShopOffer['kind'];
  key: ShopOffer['key'];
  paid: number;
  wait: boolean;
  out?: DroppedInformant | null;
  back?: number;
  note?: string;
}

export interface AskState {
  items: ShopOffer[];
  was: number | null;
  now: number | null;
  round: number;
  some?: number;
}

export interface PrevShop {
  items: ShopOffer[];
  money: number;
  reroll: number;
}

export interface VisionSummary {
  kind: string;
  full: boolean;
  err?: string;
  num?: VisionReading['num'];
  holes?: number;
  cards?: Array<{
    r: number;
    s: number;
    ins: string | null;
    up: boolean;
    sure: boolean;
    visualIndex?: number;
  }>;
  offers?: Array<{ key: string | null; price?: number | null } | null>;
  sidebar?: Array<{ index: number; key: string | null; emo: string }>;
}

export interface LastPlay {
  id: number;
  st: SolverState;
  mask: number;
  before: number;
  predicted: number;
  type: string;
  cards: string[];
  plays: number;
  discards: number;
  levels: number[];
  informants: string[];
}

export interface FixRevertState {
  hand?: number;
  up?: number;
  cur?: Array<[string, number, number]>;
}

export interface NoticeItem {
  kill?: number;
  info?: string;
  msg?: string;
  diff?: Record<string, unknown>;
  play?: number;
  hand?: GameCard[];
  infs?: OwnedInformant[];
  fix?: DiagnoseCause[];
  gap?: ExplainGapResult | null;
  done?: number;
  asked?: number;
  back?: FixRevertState;
  moved?: number[];
  add?: number[];
  which?: number;
  dup?: [number, number];
  was?: number | null;
  full?: number;
  fresh?: number;
  mark?: number;
}

export interface AppState {
  who: string;
  lounge: number;
  round: number;
  deck: GameCard[];
  full: number;
  nextId: number;
  levels: number[];
  infs: OwnedInformant[];
  seals: [string, string];
  base: { plays: number; discards: number };
  handSize: number;
  maxInf: number;
  notes: NoticeItem[];
  last: LastPlay | null;
  money: number | null;
  offers: ShopOffer[];
  got: BoughtItem[];
  ask: AskState | null;
  prev: PrevShop | null;
  owed: number;
  reroll: number;
  sort: 'suit' | 'rank';
  // Round-scoped fields
  plays: number;
  discards: number;
  used: number;
  score: number;
  target: number;
  hand: number[];
  gone: number[];
  paid: number;
  lost: number;
  left: number | null;
  size?: number | null;
  sold?: number;
  tick?: number;
  visualOrder?: number[];
  roundEnded?: boolean;
}

export interface LiveReadingOptions {
  dtMs?: number;
  native?: boolean;
}

export interface SyncRuntime {
  phase: SyncPhase;
  seenSig: string;
  seenN: number;
  seenMs: number;
  lastSig: string;
  upIds: number[];
  shopMem: Array<{ key: string; price: number | null } | null>;
  still: { v: number | null; n: number };
  stillMs: number;
  liveScore: number | null;
  blind: number;
  blindMs: number;
  said: string;
  oddSig: string;
  oddN: number;
  oddMs: number;
  insMem: Record<string, { last?: string; sure?: string }>;
  insAt: Array<number | null | undefined>;
  aim: { v?: number | null; round?: number | null; n: number };
  aimMs: number;
  late: { was: number } | null;
  outKey: string;
  lastVision: VisionSummary | null;
  swapTip: Record<string, string[]>;
}

export interface StatusMessage {
  text: string;
  kind: '' | 'live' | 'bad';
}

export interface SyncOutput {
  state: AppState;
  runtime: SyncRuntime;
  dirty: boolean;
  changed: boolean;
  message?: StatusMessage;
  openShop?: boolean;
  synced?: 'hand' | 'shop' | 'score' | 'error' | null;
}

export type EngineLike = EngineAPI;
