export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PixelImage {
  w: number;
  h: number;
  d: Uint8ClampedArray;
  data?: Uint8ClampedArray;
}

export type ImageInput =
  | { w: number; h: number; d: Uint8ClampedArray; data?: Uint8ClampedArray }
  | { w: number; h: number; data: Uint8ClampedArray; d?: Uint8ClampedArray };

export type EmotionKey = '' | 'fear' | 'cunning' | 'delight' | 'fervour';

export type InsigniaKey =
  | ''
  | 'seize'
  | 'bellow'
  | 'morph'
  | 'sacrifice'
  | 'lurk'
  | 'bind'
  | 'chance'
  | '?';

export interface VisionFrame {
  k: number;
  c: number;
  l: number;
  r: number;
  y: number;
  full?: boolean;
}

export interface CalibrationConfig {
  enabled?: boolean;
  crop?: { x: number; y: number; w: number; h: number };
  handBandDy?: number;
  scaleAdj?: number;
}

export interface SidebarSlot {
  index: number;
  key: string | null;
  name: string | null;
  emo: EmotionKey;
  dist: number;
  gap: number;
  box: Rect;
}

export interface VisionCard {
  r: number;
  s: number;
  sure: boolean;
  up: boolean;
  ins: InsigniaKey | null;
  visualIndex: number;
  x: number;
  score?: number;
  margin?: number;
  sc?: number;
}

export interface InsigniaFit {
  k: Exclude<InsigniaKey, '' | '?'>;
  c: number;
  a: number;
}

export interface RawCard {
  box: Rect;
  top: number;
  H: number;
  ar: number;
  g: Float32Array;
  s: number;
  sc: number;
  r: number;
  score: number;
  margin: number;
  ar0?: number;
  g0?: Float32Array;
  ins: InsigniaKey | null;
  fit?: InsigniaFit | null;
  rough?: number;
  visualIndex: number;
}

export interface ShopOfferRead {
  key: string | null;
  dist?: number;
  gap?: number;
  price?: number | null;
  saw?: number[];
}

export interface HudNumbers {
  plays: number | null;
  discards: number | null;
  handSize: number | null;
  left: number | null;
  reroll: number | null;
  money?: number | null;
  score?: number | null;
  target?: number | null;
  round?: number | null;
  of?: number | null;
  [key: string]: number | string | null | undefined;
}

export interface VisionDebugCard {
  box: Rect;
  cardBox?: Rect;
  label: string;
  sure: boolean;
  score: number;
  margin: number;
  sc: number;
  ins: string | null;
  fit?: number;
  rough?: number;
  up: boolean;
  visualIndex: number;
}

export interface VisionDebugHudRoi {
  key: string;
  box: Rect;
  raw: string;
  value: number | null;
}

export interface VisionDebugShopSlot {
  index: number;
  box: Rect;
  key: string | null;
  price: number | null;
  dist?: number;
  gap?: number;
}

export interface VisionDebugOverlay {
  width: number;
  height: number;
  frame: VisionFrame | null;
  handBand?: Rect;
  cards: VisionDebugCard[];
  hudRois: VisionDebugHudRoi[];
  shopSlots: VisionDebugShopSlot[];
  sidebarSlots: SidebarSlot[];
  timingMs: number;
}

export interface VisionReading {
  kind: 'hand' | 'shop' | '';
  full?: boolean;
  cards?: VisionCard[];
  holes?: number;
  offers?: Array<ShopOfferRead | null>;
  num?: Partial<HudNumbers>;
  sidebar?: SidebarSlot[];
  debug?: VisionDebugOverlay;
  err?: string;
}

export interface NameTemplate {
  ar: number;
  wd: number;
  cols: Float32Array[];
}

export interface NameLineResult {
  box: { x0: number; y0: number; x1: number; y1: number };
  ink: Float32Array;
  w: number;
}

export interface NameMatch {
  key: string;
  dist: number;
  gap: number;
  W: number;
}

export interface FindShopResult {
  sc: number;
  shop: Array<ShopOfferRead | null>;
  F: VisionFrame;
}

export interface VisionTestInternals {
  digits: (img: ImageInput, max?: boolean, minH?: number, cut?: number, word?: number) => string[];
  area: (
    img: ImageInput,
    F: VisionFrame,
    a: 'L' | 'R' | 'C',
    x0: number,
    x1: number,
    y0: number,
    y1: number
  ) => PixelImage;
  SLOT: { x: number; y: number; dx: number; dy: number };
  nameLine: (img: ImageInput, gap: number) => NameLineResult | null;
  nameOf: (l: NameLineResult, prefix?: string) => NameMatch | null;
  cols: (g: Float32Array, w: number) => Float32Array[];
  elastic: (A: Float32Array[], B: Float32Array[]) => number;
  NH: number;
}

export interface VisionAPI {
  read: (
    img: ImageInput,
    screen?: boolean,
    frame?: VisionFrame | null,
    calibration?: CalibrationConfig
  ) => VisionReading;
  readCards: (img: ImageInput, soft?: boolean) => RawCard[];
  readSidebar: (img: ImageInput, frame: VisionFrame) => SidebarSlot[];
  crop: (img: ImageInput, x: number, y: number, w: number, h: number) => PixelImage;
  findShop: (img: ImageInput) => FindShopResult | null;
  readShop: (img: ImageInput, frame: VisionFrame) => Array<ShopOfferRead | null> | null;
  NAMES: Record<string, NameTemplate>;
  _t: VisionTestInternals;
}

export interface VisionWorkerRequest {
  id: number;
  img: PixelImage;
  screen: boolean;
  frame: VisionFrame | null;
  calibration?: CalibrationConfig;
}

export interface VisionWorkerResponse {
  id: number;
  res: VisionReading;
  err?: string;
}
