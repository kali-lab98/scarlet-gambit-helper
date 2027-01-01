import type { EngineLike, GameCard, ShopResult, SolveResult } from '../sync/types';
import {
  engineStateOf,
  handCards,
  hasWon,
  idsOf,
  maskOf,
  offerName,
  wantCount,
} from '../sync/reducer';
import type { AppState, VisionReading } from '../sync/types';
import type { Rect, VisionCard, VisionDebugCard } from '../vision/types';

export interface StitchMeta {
  wide: boolean;
  srcW: number;
  srcH: number;
  dstW: number;
  dstH: number;
  L: number;
  M: number;
  R: number;
  scale: number;
}

export interface NormRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HudBanner {
  action: 'play' | 'discard' | 'buy' | 'win' | 'wait';
  headline: string;
  subline: string;
  tip?: string | null;
  warning?: string | null;
}

export interface CardHighlight extends NormRect {
  role: 'play' | 'discard';
  badge: string;
  subBadge?: string | null;
  label: string;
  sure: boolean;
}

export interface ShopHighlight extends NormRect {
  role: 'buy' | 'swap';
  badge: string;
  label: string;
}

export interface OverlayPayload {
  visible: boolean;
  phase: 'idle' | 'hand' | 'shop' | 'win';
  hud: HudBanner | null;
  cards: CardHighlight[];
  shopSlots: ShopHighlight[];
  toast?: string | null;
}

export interface BuildOverlayParams {
  G: AppState;
  advice: SolveResult | null;
  shopRes: ShopResult | null;
  sel: number[];
  lastReading: VisionReading | null;
  stitch: StitchMeta | null;
  SG: EngineLike;
  inShopMode: boolean;
  optionIndex?: number;
  toast?: string | null;
  thinking?: boolean;
  forced?: boolean;
  readWarning?: string | null;
}

const RANK_LABELS: Record<number, string> = {
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
};

const SUIT_LABELS = ['R', 'F', 'S', 'M'] as const;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function debugLabelForCard(c: Pick<GameCard, 'r' | 's'>): string {
  return `${RANK_LABELS[c.r] ?? String(c.r)} ${SUIT_LABELS[c.s] ?? '?'}`;
}

function fallbackCardBox(glyphBox: Rect): Rect {
  const estH = Math.max(24, Math.round(glyphBox.h / 0.145));
  const estW = Math.round(estH * 0.68);
  return {
    x: Math.max(0, Math.round(glyphBox.x - estH * 0.055)),
    y: Math.max(0, Math.round(glyphBox.y - estH * 0.05)),
    w: estW,
    h: estH,
  };
}

/**
 * Map a Vision-canvas pixel Rect back to normalized [0..1] game client-rect coordinates,
 * accurately inverting the 3-strip ultrawide stitch when `stitch.wide` is true.
 */
export function unmapBoxToClientNorm(
  box: Rect,
  stitch: StitchMeta | null,
  imgW: number,
  imgH: number
): NormRect {
  if (
    stitch &&
    stitch.wide &&
    stitch.srcW > 0 &&
    stitch.srcH > 0 &&
    stitch.scale > 0
  ) {
    const { srcW, srcH, L, M, R, scale } = stitch;
    const cx = box.x + box.w / 2;
    let srcX: number;
    if (cx < L) {
      srcX = box.x / scale;
    } else if (cx < L + M) {
      srcX = srcW / 2 - M / (2 * scale) + (box.x - L) / scale;
    } else {
      srcX = srcW - R / scale + (box.x - L - M) / scale;
    }
    const srcY = box.y / scale;
    const srcBoxW = box.w / scale;
    const srcBoxH = box.h / scale;

    const x0 = clamp01(srcX / srcW);
    const y0 = clamp01(srcY / srcH);
    const x1 = clamp01((srcX + srcBoxW) / srcW);
    const y1 = clamp01((srcY + srcBoxH) / srcH);
    return {
      x: x0,
      y: y0,
      w: Math.max(0, x1 - x0),
      h: Math.max(0, y1 - y0),
    };
  }

  const wDen = imgW > 0 ? imgW : stitch?.dstW || 0;
  const hDen = imgH > 0 ? imgH : stitch?.dstH || 0;
  if (wDen <= 0 || hDen <= 0) {
    return { x: 0, y: 0, w: 0, h: 0 };
  }

  const x0 = clamp01(box.x / wDen);
  const y0 = clamp01(box.y / hDen);
  const x1 = clamp01((box.x + box.w) / wDen);
  const y1 = clamp01((box.y + box.h) / hDen);
  return {
    x: x0,
    y: y0,
    w: Math.max(0, x1 - x0),
    h: Math.max(0, y1 - y0),
  };
}

function matchesDebugCard(
  card: GameCard,
  dc: VisionDebugCard,
  visionByIdx: Map<number, VisionCard>
): boolean {
  if (card.ins === 'chaos') return false;
  const vc = visionByIdx.get(dc.visualIndex);
  if (vc) {
    return vc.r === card.r && vc.s === card.s;
  }
  return dc.label === debugLabelForCard(card);
}

/**
 * Build the full OverlayPayload sent over WebSocket to the native Windows overlay renderer.
 */
export function buildOverlayPayload(params: BuildOverlayParams): OverlayPayload {
  const {
    G,
    advice,
    shopRes,
    sel,
    lastReading,
    stitch,
    SG,
    inShopMode,
    optionIndex = 0,
    toast = null,
    thinking = false,
    forced = false,
    readWarning = null,
  } = params;

  const imgW = lastReading?.debug?.width || stitch?.dstW || 1920;
  const imgH = lastReading?.debug?.height || stitch?.dstH || 1080;

  // ---------- 1. Shop phase ----------
  if (inShopMode && (G.offers.length > 0 || lastReading?.kind === 'shop')) {
    const shopSlots: ShopHighlight[] = [];
    let hud: HudBanner;

    if (shopRes && shopRes.best.ids.length > 0) {
      const best = shopRes.best;
      const names = best.ids
        .map((idx) => G.offers[idx])
        .filter(Boolean)
        .map((o) => offerName(o, SG));
      const prefix = best.gain > 0.03 ? 'BUY ' : 'OPTIONAL: ';
      const headline = `${prefix}${names.join(' + ')} ($${best.cost})`;
      const moneyStr =
        G.money != null
          ? `$${G.money} → $${Math.max(0, G.money - best.cost)} Info`
          : 'Check Info';
      const subline = `Round ${G.round} · ${moneyStr} · ${Math.round(best.next * 100)}% next round`;
      const tip =
        best.drop != null && G.infs[best.drop]
          ? `Swap out ${SG.INF[G.infs[best.drop].key].n}`
          : null;
      const warning = G.offers.some((o) => o.check)
        ? 'Check unread shop price'
        : G.offers.some((o) => o.emoWarn)
          ? 'Check +5 emotion (Delight or Fervour)'
          : null;
      hud = { action: 'buy', headline, subline, tip, warning };

      const debugSlots = lastReading?.debug?.shopSlots || [];
      if (debugSlots.length) {
        const usedSlots = new Set<number>();
        best.ids.forEach((offerIdx) => {
          const offer = G.offers[offerIdx];
          if (!offer) return;
          const expectedKey = `${offer.kind}:${offer.key}`;
          const slotIdx = debugSlots.findIndex(
            (s, i) => !usedSlots.has(i) && s.key === expectedKey
          );
          if (slotIdx < 0) return;
          usedSlots.add(slotIdx);
          const slot = debugSlots[slotIdx];
          const norm = unmapBoxToClientNorm(slot.box, stitch, imgW, imgH);
          const role: 'buy' | 'swap' =
            offer.kind === 'inf' && offer.emo !== 'fervour' && best.drop != null ? 'swap' : 'buy';
          shopSlots.push({
            ...norm,
            role,
            badge: `${role === 'swap' ? 'SWAP' : 'BUY'} · $${offer.price}`,
            label: offerName(offer, SG),
          });
        });
      }
    } else if (shopRes && G.offers.length > 0) {
      hud = {
        action: 'wait',
        headline: 'Skip Shop · Save Info',
        subline: `Round ${G.round} · ${G.money != null ? `$${G.money} Info · ` : ''}${Math.round(shopRes.base.next * 100)}% next round`,
        warning: G.offers.some((o) => o.check)
          ? 'Check unread shop price'
          : G.offers.some((o) => o.emoWarn)
            ? 'Check +5 emotion (Delight or Fervour)'
            : null,
      };
    } else if (G.offers.length > 0) {
      hud = {
        action: 'wait',
        headline: 'Evaluating Table Service…',
        subline: `Round ${G.round} · ${G.offers.length} offer${G.offers.length === 1 ? '' : 's'}`,
      };
    } else {
      hud = {
        action: 'win',
        headline: 'Table Service Open',
        subline: `Round ${G.round} · Waiting for shop offers…`,
      };
    }

    return {
      visible: true,
      phase: 'shop',
      hud,
      cards: [],
      shopSlots,
      toast,
    };
  }

  // ---------- 2. Round Won (pre-shop) ----------
  if (hasWon(G)) {
    return {
      visible: true,
      phase: 'win',
      hud: {
        action: 'win',
        headline: 'Round Won!',
        subline: `Round ${G.round} · ${fmtNum(G.score)} / ${fmtNum(G.target)} · Open Table Service`,
      },
      cards: [],
      shopSlots: [],
      toast,
    };
  }

  // ---------- 3. Hand phase ----------
  const h = handCards(G, SG);
  if (h.length > 0) {
    const activeOpt = advice?.options[optionIndex] ?? advice?.options[0] ?? null;
    const recIds = activeOpt ? idsOf(G, activeOpt.mask, SG) : [];
    const matchesRec =
      Boolean(activeOpt) &&
      recIds.length === sel.length &&
      recIds.every((id) => sel.indexOf(id) >= 0);

    const targetIds = sel.length > 0 ? sel : recIds;
    const role: 'play' | 'discard' =
      sel.length > 0 ? (matchesRec && activeOpt ? activeOpt.kind : 'play') : activeOpt?.kind ?? 'play';

    const targetStr = G.target > 0 ? fmtNum(G.target) : '?';
    const winStr =
      activeOpt && G.target > 0 ? ` · ${Math.round(activeOpt.win * 100)}% win` : '';
    const subline = `Round ${G.round} · ${fmtNum(G.score)} / ${targetStr} · ${G.plays} play${G.plays === 1 ? '' : 's'} · ${G.discards} disc${winStr}`;

    const want = wantCount(G);
    const miss = want - h.length;

    let action: HudBanner['action'] = 'wait';
    let headline = 'Working it out…';
    if (G.plays < 1) {
      action = 'wait';
      headline = 'No plays left';
    } else if (activeOpt && (matchesRec || sel.length === 0)) {
      if (activeOpt.kind === 'play') {
        action = 'play';
        headline = `PLAY ${SG.HANDS[activeOpt.type!].name} · ${fmtNum(activeOpt.score!)}`;
      } else {
        action = 'discard';
        const cnt = targetIds.length;
        headline = `DISCARD ${cnt} card${cnt === 1 ? '' : 's'}${G.target > 0 ? ` · ${Math.round(activeOpt.win * 100)}% win` : ''}`;
      }
    } else if (sel.length > 0 && sel.length <= 5) {
      const ex = SG.explain(engineStateOf(G, SG), maskOf(G, sel, SG));
      action = 'play';
      headline = `PLAY ${SG.HANDS[ex.type].name} · ${fmtNum(ex.score)}`;
    } else if (miss > 0 && !forced && !thinking) {
      action = 'wait';
      headline = `Waiting for cards (${h.length}/${want})`;
    }

    let tip: string | null = null;
    if (role === 'play' && targetIds.length > 0 && targetIds.length <= 5) {
      const est = engineStateOf(G, SG);
      const tMask = maskOf(G, targetIds, SG);
      const orderTip = SG.orderTip(est, tMask);
      if (orderTip) {
        tip = `Move ×Int Informants to bottom (${fmtNum(orderTip.from)} → ${fmtNum(orderTip.to)})`;
      } else {
        const cardTip = SG.cardOrderTip(est, tMask);
        if (cardTip) {
          tip = `Drag cards left-to-right: ${cardTip.order.map(SG.cardName).join(' → ')} (${fmtNum(cardTip.from)} → ${fmtNum(cardTip.to)})`;
        }
      }
    }

    let warning: string | null = null;
    if (h.some((c) => c.vSure === false)) {
      warning = 'Check low-confidence card (?)';
    } else if (G.notes.some((q) => q.diff && q.done == null)) {
      warning = 'Score mismatch — check companion';
    } else if (readWarning) {
      warning = readWarning;
    }

    const cards: CardHighlight[] = [];
    const debugCards = lastReading?.kind === 'hand' ? lastReading.debug?.cards || [] : [];
    if (debugCards.length && targetIds.length) {
      const visionByIdx = new Map<number, VisionCard>();
      (lastReading?.cards || []).forEach((vc) => {
        visionByIdx.set(vc.visualIndex, vc);
      });

      const usedDebug = new Set<number>();
      // h is already sorted in rank scoring order (SG.byRank)
      const selectedInRankOrder = h.filter((c) => targetIds.indexOf(c.id) >= 0);

      selectedInRankOrder.forEach((c, rankIdx) => {
        let matchedIdx = -1;

        // 1. Prefer exact visualIndex match with rank+suit verification
        if (typeof c.visualIndex === 'number') {
          matchedIdx = debugCards.findIndex(
            (dc, i) =>
              !usedDebug.has(i) &&
              dc.visualIndex === c.visualIndex &&
              matchesDebugCard(c, dc, visionByIdx)
          );
        }

        // 2. Fallback to G.visualOrder position
        if (matchedIdx < 0 && G.visualOrder && G.visualOrder.length) {
          const visPos = G.visualOrder.indexOf(c.id);
          if (visPos >= 0) {
            matchedIdx = debugCards.findIndex(
              (dc, i) =>
                !usedDebug.has(i) &&
                dc.visualIndex === visPos &&
                matchesDebugCard(c, dc, visionByIdx)
            );
          }
        }

        // 3. Fallback to rank+suit+insignia match (handles duplicates with distinct insignia)
        if (matchedIdx < 0 && c.ins) {
          matchedIdx = debugCards.findIndex(
            (dc, i) =>
              !usedDebug.has(i) &&
              matchesDebugCard(c, dc, visionByIdx) &&
              dc.ins === c.ins
          );
        }

        // 4. General rank+suit fallback
        if (matchedIdx < 0) {
          matchedIdx = debugCards.findIndex(
            (dc, i) => !usedDebug.has(i) && matchesDebugCard(c, dc, visionByIdx)
          );
        }

        if (matchedIdx < 0) return;
        usedDebug.add(matchedIdx);
        const dc = debugCards[matchedIdx];
        const rawBox = dc.cardBox ?? fallbackCardBox(dc.box);
        const norm = unmapBoxToClientNorm(rawBox, stitch, imgW, imgH);

        const sure = Boolean(dc.sure && c.vSure !== false);
        let subBadge: string | null = null;
        if (!sure) subBadge = '?';
        else if (c.ins === 'sacrifice') subBadge = '×2!';
        else if (c.emo === 'delight') subBadge = '×1.5';

        cards.push({
          ...norm,
          role,
          badge: role === 'play' ? `PLAY #${rankIdx + 1}` : 'DISCARD',
          subBadge,
          label: SG.cardName(c),
          sure,
        });
      });
    }

    return {
      visible: true,
      phase: 'hand',
      hud: { action, headline, subline, tip, warning },
      cards,
      shopSlots: [],
      toast,
    };
  }

  // ---------- 4. Idle ----------
  return {
    visible: true,
    phase: 'idle',
    hud: {
      action: 'wait',
      headline: 'Waiting for cards…',
      subline: `Round ${G.round} · ${G.plays} plays · ${G.discards} disc`,
    },
    cards: [],
    shopSlots: [],
    toast,
  };
}
