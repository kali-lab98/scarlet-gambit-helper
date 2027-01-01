import { SG } from '../engine';
import SolverWorker from '../engine/solver.worker?worker&inline';
import type {
  ShopResult,
  SolveResult,
  SolverWorkerRequest,
  SolverWorkerResponse,
} from '../engine/types';
import VisionWorker from '../vision/vision.worker?worker&inline';
import type { VisionReading, VisionWorkerRequest, VisionWorkerResponse } from '../vision/types';
import TickerWorker from './ticker.worker?worker&inline';
import {
  DOES,
  EMO,
  INF_EMO,
  INS,
  LOOK,
  LOUNGES,
  WHO,
  createSyncRuntime,
  fervourCount,
  loadCalibration,
  loadState,
  loadUndoStack,
  maxInfOf,
  popUndo,
  pushUndo,
  saveCalibration,
  saveState,
} from '../sync/state';
import {
  MAX_HAND_SIZE,
  MIN_HAND_SIZE,
  adjustInformantStats,
  advanceRound,
  answerAsk,
  answerMoved,
  applyFix,
  askWhich,
  autoFix,
  buyOffers,
  compareScore,
  couldBe,
  destroyCard,
  dismissNotice,
  engineStateOf,
  faceOf,
  fixText,
  getCard,
  handCards,
  hasWon,
  idsOf,
  inShop,
  joinList,
  makeOffer,
  markManual,
  maskOf,
  offerName,
  otherCopies,
  performAction,
  processLiveReading,
  processStaticReading,
  revertFix,
  saleOf,
  sellOne,
  settle,
  shopStateOf,
  shopTargets,
  shownCards,
  startNewGame,
  unbecomeSuit,
  unbuyOffer,
  unseenCards,
  wantCount,
} from '../sync/reducer';
import type {
  AppState,
  CalibrationConfig,
  GameCard,
  OwnedInformant,
  ShopOffer,
  SyncOutput,
  SyncRuntime,
} from '../sync/types';
import { ScreenCapture } from './capture';
import { VisionInspector } from './inspector';
import {
  NativeBridge,
  type ClientRect,
  type DesktopConfigState,
  type DesktopStatus,
  type DesktopWindowInfo,
  type HudCorner,
} from './native-bridge';
import { buildOverlayPayload, type StitchMeta } from './overlay-mapper';

function $(id: string): HTMLElement {
  return document.getElementById(id)!;
}

function icon(s: number): string {
  return '<svg aria-hidden="true"><use href="#s' + s + '"/></svg>';
}

function mini(c: { r: number; s: number; ins?: string }): string {
  return (
    '<span class="mini">' +
    (c.ins === 'chaos' ? 'Chaos' : SG.rankName(c.r) + icon(c.s)) +
    '</span>'
  );
}

function num(n: number): string {
  return n.toLocaleString('en-US');
}

function pct(w: number): string {
  return w >= 0.995 ? 'over 99%' : w < 0.005 ? 'under 1%' : 'about ' + Math.round(w * 100) + '%';
}

function opts(o: Record<string, string>, v: string | number): string {
  return Object.keys(o)
    .map(
      (k) =>
        '<option value="' +
        k +
        '"' +
        (String(v) === k ? ' selected' : '') +
        '>' +
        o[k] +
        '</option>'
    )
    .join('');
}

function kindOf(c: GameCard): string {
  return [c.ins ? INS[c.ins] : 'No Insignia', c.emo ? EMO[c.emo] : ''].filter(Boolean).join(', ');
}

function cardTriggers(c: GameCard, G: AppState): { reps: number } {
  const x = SG._test.context({
    levels: G.levels,
    informants: G.infs,
    deck: G.deck,
    fullSize: G.full,
  });
  let reps = 1;
  x.againInfs.forEach((I) => {
    if (I.d.again) reps += I.d.again(I, c, x);
  });
  return { reps };
}

function informantBadges(q: OwnedInformant): string {
  const d = SG.INF[q.key];
  const badges: string[] = [];
  if (d.again) badges.push('<span class="tbadge encore" title="Retriggers cards">Retrigger</span>');
  if (d.mult || q.emo === 'delight') {
    badges.push('<span class="tbadge mult" title="Multiplies Integrity — keep near bottom">×Int</span>');
  } else if (d.card || d.end) {
    badges.push('<span class="tbadge add" title="Adds Chips or Integrity">+Score</span>');
  }
  if (d.rule) badges.push('<span class="tbadge rule" title="Rule modifier">Rule</span>');
  if (q.emo === 'delight') badges.push('<span class="tbadge delight">Delight ×1.5</span>');
  else if (q.emo === 'cunning') badges.push('<span class="tbadge add">Cunning +10</span>');
  else if (q.emo === 'fear') badges.push('<span class="tbadge rule">Fear +50</span>');
  else if (q.emo === 'fervour') {
    badges.push('<span class="tbadge fervour" title="Increases Informant Limit by +1">Fervour +1</span>');
  }
  if (q.fated) {
    badges.push('<span class="tbadge fate" title="Cannot be sold or destroyed">Fate</span>');
  }
  return badges.length ? '<div class="inf-badges">' + badges.join('') + '</div>' : '';
}

export function initApp(): void {
  let G: AppState = loadState(SG, undefined, autoFix);
  let rt: SyncRuntime = createSyncRuntime();
  let hist: string[] = loadUndoStack();
  let calibration: CalibrationConfig = loadCalibration();

  let sel: number[] = [];
  let advice: SolveResult | null = null;
  let thinking = false;
  let forced = false;
  let listIdx = 0;

  let shopRes: ShopResult | null = null;
  let shopBusy = false;
  let shopKey = '';
  let phase = '';

  let handWorker: Worker | null = null;
  let shopWorker: Worker | null = null;
  let token = 0;
  let tok2 = 0;

  let visionWorker: Worker | null = null;
  let vwait: ((r: VisionReading) => void) | null = null;
  let vReqId = 0;
  let ticker: Worker | null = null;
  let lastReading: VisionReading | null = null;

  let readText = '';
  let readKind: '' | 'live' | 'bad' = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  let typing: HTMLElement | null = null;
  let editing: number | null = null;

  // ---------- Phase 4 Native Desktop Bridge & In-Game Overlay state ----------
  let desktopConfig: DesktopConfigState = {
    fps: 10,
    targetProcess: 'Silver Palace',
    autoAttach: true,
    overlayEnabled: true,
    showHud: true,
    showCardHighlights: true,
    showShopHighlights: true,
    highlightsOnly: false,
    hudCorner: 'top-center',
    overlayOpacity: 0.92,
  };
  let nativeWatching = false;
  let nativeAttached = false;
  let nativeBackend = 'idle';
  let nativeHwnd: number | null = null;
  let nativeWindowTitle = '';
  let nativeClientRect: ClientRect | null = null;
  let nativeCaptureMs = 0;
  let nativeStitch: StitchMeta | null = null;
  let lastNativeFrameTs = 0;
  let desktopWindows: DesktopWindowInfo[] = [];
  let overlayPushTimer: ReturnType<typeof setTimeout> | null = null;
  let lastOverlayJson = '';

  const capture = new ScreenCapture();
  const inspector = new VisionInspector({
    getCalibration: () => calibration,
    setCalibration: (next) => {
      calibration = next;
      saveCalibration(calibration);
    },
    getLastFrame: () => capture.lastFrame,
    getLastReading: () => lastReading,
    getSnapshotData: () => ({
      state: G,
      runtime: rt,
      calibration,
      lastReading,
      framePngDataUrl: capture.exportFramePng(),
    }),
    onReread: () => {
      const cloned = capture.cloneLastForWorker();
      if (!cloned) {
        say('No captured frame yet to re-read.', 'bad');
        return;
      }
      say('Re-reading last frame with calibration…');
      look(cloned.img, cloned.screen, cloned.frame, (r) => {
        applySyncOutput(processStaticReading(G, rt, r, SG), true);
      });
    },
  });

  function snap(): void {
    hist = pushUndo(hist, G);
  }

  function save(): void {
    saveState(G);
  }

  // ---------- Workers (persistent Vite inline workers; zero Blob URL leaks) ----------
  function ensureHandWorker(): Worker {
    if (!handWorker) {
      handWorker = new SolverWorker();
    }
    return handWorker;
  }

  function ensureShopWorker(): Worker {
    if (!shopWorker) {
      shopWorker = new SolverWorker();
    }
    return shopWorker;
  }

  function think(): void {
    token++;
    advice = null;
    const wasBusy = thinking;
    thinking = false;
    if (wasBusy && handWorker) {
      handWorker.terminate();
      handWorker = null;
    }
    if (hasWon(G) || !G.hand.length || G.plays < 1 || (G.hand.length < wantCount(G) && !forced)) {
      return;
    }
    thinking = true;
    const st = engineStateOf(G, SG);
    const my = token;
    const done = (res: SolveResult) => {
      if (my !== token) return;
      thinking = false;
      advice = res;
      listIdx = 0;
      if (res.options[0]) sel = idsOf(G, res.options[0].mask, SG);
      draw();
    };
    try {
      const w = ensureHandWorker();
      w.onmessage = (e: MessageEvent<SolverWorkerResponse>) => {
        if (e.data.token !== my) return;
        if (e.data.err || !e.data.res) {
          setTimeout(() => done(SG.solve(st, { ms: 700 })), 10);
          return;
        }
        done(e.data.res as SolveResult);
      };
      w.onerror = () => {
        handWorker = null;
        setTimeout(() => done(SG.solve(st, { ms: 700 })), 10);
      };
      const req: SolverWorkerRequest = { token: my, kind: 'solve', state: st, opts: { ms: 1500 } };
      w.postMessage(req);
    } catch {
      setTimeout(() => done(SG.solve(st, { ms: 700 })), 10);
    }
  }

  function noteSwaps(res: ShopResult): void {
    G.offers.forEach((o, k) => {
      const one = res.singles[String(k)];
      const d =
        res.best.ids.indexOf(k) >= 0 && res.best.drop != null
          ? res.best.drop
          : one
            ? one.drop
            : null;
      if (o.kind === 'inf' && d != null && G.infs[d]) {
        const key = G.infs[d].key;
        rt.swapTip[o.key] = [key].concat((rt.swapTip[o.key] || []).filter((z) => z !== key));
      }
    });
  }

  function thinkShop(): void {
    const st = shopStateOf(G);
    const key = JSON.stringify(st);
    if (key === shopKey) return;
    shopKey = key;
    tok2++;
    shopRes = null;
    const wasBusy = shopBusy;
    shopBusy = false;
    if (wasBusy && shopWorker) {
      shopWorker.terminate();
      shopWorker = null;
    }
    if (!st.targets.length || !G.offers.some((o) => !SG.offerNote(o))) return;
    shopBusy = true;
    const my = tok2;
    const done = (res: ShopResult) => {
      if (my !== tok2) return;
      shopBusy = false;
      shopRes = res;
      noteSwaps(res);
      draw();
    };
    try {
      const w = ensureShopWorker();
      w.onmessage = (e: MessageEvent<SolverWorkerResponse>) => {
        if (e.data.token !== my) return;
        if (e.data.err || !e.data.res) {
          setTimeout(() => done(SG.shop(st, { ms: 1200 })), 10);
          return;
        }
        done(e.data.res as ShopResult);
      };
      w.onerror = () => {
        shopWorker = null;
        setTimeout(() => done(SG.shop(st, { ms: 1200 })), 10);
      };
      const req: SolverWorkerRequest = { token: my, kind: 'shop', state: st, opts: { ms: 3000 } };
      w.postMessage(req);
    } catch {
      setTimeout(() => done(SG.shop(st, { ms: 1200 })), 10);
    }
  }

  function changed(): void {
    if (timer) clearTimeout(timer);
    think();
    save();
    thinkShop();
    draw();
  }

  function later(ms: number): void {
    if (timer) clearTimeout(timer);
    timer = setTimeout(changed, ms);
  }

  // ---------- Phase 4 Desktop Bar & Native Bridge ----------
  function renderWindowSelect(): void {
    const selEl = document.getElementById('dtWindowSelect') as HTMLSelectElement | null;
    if (!selEl) return;
    const prevVal = selEl.value;
    const optsHtml = ['<option value="">Auto-detect Silver Palace</option>'].concat(
      desktopWindows.map((w) => {
        const star = w.isGameCandidate ? '★ ' : '';
        const dim =
          w.clientRect.width > 0 && w.clientRect.height > 0
            ? ` (${w.clientRect.width}×${w.clientRect.height})`
            : '';
        const label = `${star}${w.title || w.process}${dim}`;
        const safeLabel = label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return `<option value="${w.hwnd}">${safeLabel}</option>`;
      })
    );
    selEl.innerHTML = optsHtml.join('');
    if (nativeHwnd != null && desktopWindows.some((w) => w.hwnd === nativeHwnd)) {
      selEl.value = String(nativeHwnd);
    } else if (prevVal && desktopWindows.some((w) => String(w.hwnd) === prevVal)) {
      selEl.value = prevVal;
    } else {
      selEl.value = '';
    }
  }

  function syncDesktopBarUI(): void {
    const bar = document.getElementById('desktopBar');
    if (!bar) return;
    const connected = nativeBridge.isConnected();
    bar.hidden = !connected;
    if (!connected) return;

    const dot = document.getElementById('dtDot');
    const badge = document.getElementById('dtBadge');
    const lockBtn = document.getElementById('dtAutoLock');
    const fpsEl = document.getElementById('dtFps') as HTMLSelectElement | null;
    const ovBtn = document.getElementById('dtOverlayToggle');
    const hudChk = document.getElementById('dtShowHud') as HTMLInputElement | null;
    const cardChk = document.getElementById('dtShowCards') as HTMLInputElement | null;
    const shopChk = document.getElementById('dtShowShop') as HTMLInputElement | null;
    const cornerEl = document.getElementById('dtHudCorner') as HTMLSelectElement | null;
    const opEl = document.getElementById('dtOpacity') as HTMLInputElement | null;
    const opVal = document.getElementById('dtOpacityVal');

    if (dot) {
      dot.className = 'dt-dot ' + (nativeAttached ? 'live' : nativeWatching ? 'wait' : '');
    }
    if (badge) {
      if (nativeAttached) {
        const be =
          nativeBackend === 'wgc'
            ? 'WGC Lossless'
            : nativeBackend === 'printwindow'
              ? 'PrintWindow'
              : nativeBackend.toUpperCase();
        const dims =
          nativeClientRect && nativeClientRect.width > 0
            ? ` · ${nativeClientRect.width}×${nativeClientRect.height}`
            : '';
        const ms = nativeCaptureMs > 0 ? ` · ${nativeCaptureMs.toFixed(1)}ms` : '';
        badge.textContent = `${be} · ${Math.round(desktopConfig.fps)} fps${dims}${ms}`;
        badge.className = 'dt-badge';
        badge.title = nativeWindowTitle || '';
      } else if (nativeWatching) {
        badge.textContent = 'Searching for Silver Palace…';
        badge.className = 'dt-badge idle';
      } else {
        badge.textContent = 'Desktop Connected · Standby';
        badge.className = 'dt-badge idle';
      }
    }
    if (lockBtn) {
      lockBtn.textContent = nativeWatching ? 'Stop Native Watch' : 'Auto-Lock Silver Palace';
      lockBtn.className = nativeWatching ? 'small' : 'main small';
    }
    if (fpsEl) {
      const nearest = desktopConfig.fps <= 7 ? '5' : desktopConfig.fps >= 13 ? '15' : '10';
      fpsEl.value = nearest;
    }
    if (ovBtn) {
      const hk = desktopConfig.hotkeyToggleOverlay || 'Alt+H';
      ovBtn.textContent = (desktopConfig.overlayEnabled ? 'Overlay On' : 'Overlay Off') + ' · ' + hk;
      ovBtn.className = 'small' + (desktopConfig.overlayEnabled ? ' active' : '');
    }
    if (hudChk) hudChk.checked = Boolean(desktopConfig.showHud && !desktopConfig.highlightsOnly);
    if (cardChk) cardChk.checked = Boolean(desktopConfig.showCardHighlights);
    if (shopChk) shopChk.checked = Boolean(desktopConfig.showShopHighlights);
    if (cornerEl) cornerEl.value = desktopConfig.hudCorner || 'top-center';
    if (opEl) opEl.value = String(desktopConfig.overlayOpacity);
    if (opVal) opVal.textContent = Math.round(desktopConfig.overlayOpacity * 100) + '%';
  }

  function pushOverlayNow(force = false): void {
    if (!nativeBridge.isConnected()) return;
    const payload = buildOverlayPayload({
      G,
      advice,
      shopRes,
      sel,
      lastReading,
      stitch: nativeStitch,
      SG,
      inShopMode: inShop(G),
      optionIndex: listIdx,
      thinking,
      forced,
      readWarning: readKind === 'bad' ? readText : null,
    });
    const encoded = JSON.stringify(payload);
    if (!force && encoded === lastOverlayJson) return;
    lastOverlayJson = encoded;
    nativeBridge.sendOverlayState(payload);
  }

  function scheduleOverlayPush(immediate = false): void {
    if (!nativeBridge.isConnected()) return;
    if (immediate) {
      if (overlayPushTimer) {
        clearTimeout(overlayPushTimer);
        overlayPushTimer = null;
      }
      pushOverlayNow(true);
      return;
    }
    if (overlayPushTimer) return;
    overlayPushTimer = setTimeout(() => {
      overlayPushTimer = null;
      pushOverlayNow(false);
    }, 50);
  }

  function stopBrowserWatchSilent(): void {
    if (ticker) {
      ticker.terminate();
      ticker = null;
    }
    if (capture.stream) {
      capture.stopDisplay();
    }
  }

  function applyDesktopStatus(st: Partial<DesktopStatus>): void {
    const wasWatching = nativeWatching;
    if (st.config) {
      desktopConfig = { ...desktopConfig, ...st.config };
    }
    if (st.watching !== undefined) nativeWatching = st.watching;
    if (st.attached !== undefined) nativeAttached = st.attached;
    if (st.backend !== undefined) nativeBackend = st.backend;
    if (st.fps !== undefined && st.fps > 0) desktopConfig.fps = st.fps;
    if (st.captureMs !== undefined) nativeCaptureMs = st.captureMs;
    if (st.hwnd !== undefined) nativeHwnd = st.hwnd;
    if (st.windowTitle !== undefined) nativeWindowTitle = st.windowTitle;
    if (st.clientRect !== undefined) nativeClientRect = st.clientRect;

    if (nativeWatching && !wasWatching) {
      stopBrowserWatchSilent();
      rt = createSyncRuntime();
      lastNativeFrameTs = 0;
      say(
        nativeAttached
          ? `Native capture attached (${nativeWindowTitle || 'Silver Palace'}).`
          : 'Native capture active. Waiting for Silver Palace window…',
        'live'
      );
    } else if (!nativeWatching && wasWatching) {
      nativeStitch = null;
      lastNativeFrameTs = 0;
      say('Native capture stopped.');
    }
    syncDesktopBarUI();
    drawReader();
  }

  const nativeBridge = new NativeBridge({
    onConnected: () => {
      syncDesktopBarUI();
      nativeBridge.listWindows();
      scheduleOverlayPush(true);
    },
    onDisconnected: () => {
      nativeWatching = false;
      nativeAttached = false;
      nativeStitch = null;
      lastNativeFrameTs = 0;
      syncDesktopBarUI();
      drawReader();
    },
    onHello: (msg) => {
      if (msg.config) desktopConfig = { ...desktopConfig, ...msg.config };
      if (msg.windows) {
        desktopWindows = msg.windows;
        renderWindowSelect();
      }
      if (msg.status) applyDesktopStatus(msg.status);
      syncDesktopBarUI();
      scheduleOverlayPush(true);
    },
    onStatus: (st) => {
      applyDesktopStatus(st);
    },
    onWindows: (wins) => {
      desktopWindows = wins;
      renderWindowSelect();
    },
    onFrame: (packet) => {
      const { header, rgba } = packet;
      nativeWatching = true;
      nativeAttached = true;
      nativeBackend = header.backend;
      nativeCaptureMs = header.captureMs;
      nativeStitch = header.stitch;
      if (header.clientRect) nativeClientRect = header.clientRect;

      // Keep Vision Inspector synced with lossless native frames
      capture.lastFrame = {
        width: header.width,
        height: header.height,
        data: rgba,
        screen: true,
        frame: header.frame,
        timestamp: header.ts || Date.now(),
      };

      // Ensure browser getDisplayMedia ticker never fights native capture
      if (capture.stream || ticker) stopBrowserWatchSilent();
      syncDesktopBarUI();

      if (vwait || document.querySelector('dialog[open]')) return;

      const now = header.ts || Date.now();
      const dtMs =
        lastNativeFrameTs > 0
          ? Math.max(16, Math.min(2000, now - lastNativeFrameTs))
          : Math.round(1000 / Math.max(2, desktopConfig.fps));
      lastNativeFrameTs = now;

      const transferCopy = new Uint8ClampedArray(rgba);
      look({ w: header.width, h: header.height, d: transferCopy }, true, header.frame, (r) => {
        if (!nativeWatching) return;
        applySyncOutput(processLiveReading(G, rt, r, SG, { dtMs, native: true }), true);
        scheduleOverlayPush();
      });
    },
    onHotkey: (ev) => {
      if (ev.config) desktopConfig = { ...desktopConfig, ...ev.config };
      if (ev.status) applyDesktopStatus(ev.status);
      syncDesktopBarUI();
      if (ev.action === 'save_snapshot') {
        nativeBridge.saveSnapshot(
          {
            state: G,
            runtime: rt,
            calibration,
            lastReading,
          },
          'hotkey'
        );
      }
    },
    onSnapshotSaved: (ev) => {
      const msgEl = document.getElementById('dtSnapMsg');
      if (msgEl) {
        if (ev.ok) {
          const fname = (ev.pngPath || ev.jsonPath || '').split(/[\\/]/).pop() || 'snapshot';
          msgEl.textContent = 'Saved ' + fname;
          msgEl.className = 'dt-msg live';
        } else {
          msgEl.textContent = 'Save failed: ' + (ev.error || 'unknown error');
          msgEl.className = 'dt-msg bad';
        }
      }
    },
    onError: (errMsg) => {
      const msgEl = document.getElementById('dtSnapMsg');
      if (msgEl) {
        msgEl.textContent = errMsg;
        msgEl.className = 'dt-msg bad';
      }
    },
  });

  // ---------- Vision worker & screen capture ----------
  function drawReader(): void {
    const wb = $('watch');
    wb.textContent = capture.stream ? 'Stop watching' : 'Watch my screen';
    wb.className = capture.stream || nativeWatching ? '' : 'main';
    if (readText) {
      const rm = $('readMsg');
      rm.textContent = readText;
      rm.className = readKind;
    }
  }

  function say(t: string, k: '' | 'live' | 'bad' = ''): void {
    readText = t;
    readKind = k;
    drawReader();
  }

  function look(
    img: { w: number; h: number; d: Uint8ClampedArray },
    screen: boolean,
    frame: VisionWorkerRequest['frame'],
    cb: (r: VisionReading) => void
  ): void {
    if (!visionWorker) {
      visionWorker = new VisionWorker();
      visionWorker.onmessage = (e: MessageEvent<VisionWorkerResponse>) => {
        const f = vwait;
        vwait = null;
        const reading: VisionReading = e.data.res || { kind: '', err: e.data.err || 'Unknown worker error' };
        if (e.data.err && !reading.err) reading.err = e.data.err;
        lastReading = reading;
        const box = $('inspectorBox') as HTMLDetailsElement | null;
        if (box && box.open) inspector.render();
        if (f) f(reading);
      };
      visionWorker.onerror = () => {
        vwait = null;
        visionWorker = null;
        say('I couldn’t start the screen reader. Add your cards by hand instead.', 'bad');
      };
    }
    vwait = cb;
    const req: VisionWorkerRequest = {
      id: ++vReqId,
      img,
      screen,
      frame,
      calibration,
    };
    visionWorker.postMessage(req, [img.d.buffer]);
  }

  function applySyncOutput(out: SyncOutput, clearSelectionOnHand: boolean): void {
    if (out.changed) {
      snap();
      G = out.state;
      rt = out.runtime;
      if (out.synced === 'hand' && clearSelectionOnHand) {
        sel = [];
        forced = G.hand.length < G.handSize;
      }
      if (out.openShop) {
        const sb = $('shopBox') as HTMLDetailsElement;
        sb.open = true;
      }
      if (out.message) say(out.message.text, out.message.kind);
      changed();
    } else {
      rt = out.runtime;
      if (out.dirty) {
        G = out.state;
        save();
        draw();
      }
      if (out.message) say(out.message.text, out.message.kind);
    }
  }

  function readPicture(blob: Blob | null | undefined): void {
    if (!blob) return;
    if (vwait) {
      say('Still reading the last picture. Try again in a second.', 'bad');
      return;
    }
    say('Reading your screenshot…');
    createImageBitmap(blob)
      .then((b) => {
        const ratio = b.width / b.height;
        if (b.height > 1440 && ratio > 1.5 && ratio < 4) {
          const g = capture.grab(b, b.width, b.height);
          look(g.img, true, g.frame, (r) => {
            if (r.kind || r.err) {
              applySyncOutput(processStaticReading(G, rt, r, SG), true);
            } else {
              const p = capture.grabPlain(b, b.width, b.height);
              look(p.img, false, null, (r2) => {
                applySyncOutput(processStaticReading(G, rt, r2, SG), true);
              });
            }
          });
          return;
        }
        const p = capture.grabPlain(b, b.width, b.height);
        look(p.img, false, null, (r) => {
          applySyncOutput(processStaticReading(G, rt, r, SG), true);
        });
      })
      .catch(() => say('I couldn’t open that picture.', 'bad'));
  }

  function stopWatch(): void {
    if (ticker) {
      ticker.terminate();
      ticker = null;
    }
    capture.stopDisplay();
    say('Stopped watching.');
    draw();
  }

  function tick(): void {
    if (nativeWatching || vwait || document.querySelector('dialog[open]')) return;
    const g = capture.grabVideo();
    if (!g) return;
    look(g.img, true, g.frame, (r) => {
      if (!capture.stream || nativeWatching) return;
      applySyncOutput(processLiveReading(G, rt, r, SG), true);
    });
  }

  function startWatch(): void {
    if (nativeWatching && nativeBridge.isConnected()) {
      nativeBridge.stopWatch();
      nativeWatching = false;
      syncDesktopBarUI();
    }
    capture
      .startDisplay(stopWatch)
      .then(() => {
        rt = createSyncRuntime();
        say('Watching. Go back to the game.', 'live');
        if (ticker) ticker.terminate();
        ticker = new TickerWorker();
        ticker.onmessage = tick;
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.message === 'UNSUPPORTED') {
          say('This browser can’t share a screen. Paste screenshots with Ctrl+V instead.', 'bad');
        } else {
          say('Screen sharing was cancelled. You can still paste screenshots with Ctrl+V.', 'bad');
        }
      });
  }

  // ---------- Rendering helpers ----------
  function soldHtml(): string {
    const cap = maxInfOf(G);
    const over = G.infs.length > cap;
    if (!over && !G.sold) return '';
    const last = over ? G.got.filter((g) => g.kind === 'inf').pop() : undefined;
    const fits = (k: number) => (G.sold || 0) > 0 && saleOf(G.infs[k], SG) === G.sold;
    const list = G.infs
      .map((_q, k) => k)
      .filter((k) => !G.infs[k].fated && (!last || G.infs[k].key !== String(last.key)))
      .sort((a, b) => Number(fits(b)) - Number(fits(a)) || a - b);
    return (
      '<div class="notice ask"><span>' +
      (over
        ? 'You now have ' + G.infs.length + ' Informants but only ' + cap + ' slots. Which one did you sell?'
        : 'Your Insider Info went up by ' + G.sold + ', so it looks like you sold an Informant. Which one?') +
      '</span><div class="row">' +
      list.map((k) => '<button data-sold="' + k + '">' + SG.INF[G.infs[k].key].n + '</button>').join('') +
      '<button data-sold="none">I didn’t sell one</button></div></div>'
    );
  }

  function askHtml(): string {
    const q = G.ask;
    if (!q) return '';
    const n = q.items.length;
    const names = q.items.map((o) => offerName(o, SG));
    const one = n < 2;
    return (
      '<div class="notice ask"><span>' +
      joinList(names) +
      ' left the shop' +
      (q.was != null && q.now != null ? ', and your Insider Info went from ' + q.was + ' to ' + q.now : '') +
      '. ' +
      (one ? 'Did you buy ' + (q.some ? 'it too?' : 'it?') : 'Which did you buy?') +
      '</span><div class="row">' +
      (one
        ? '<button data-got="all">Yes, I bought it</button>'
        : '<button data-got="all">' +
          (n === 2 ? 'Both' : 'All ' + n) +
          '</button>' +
          names.map((t, k) => '<button data-got="' + k + '">' + t + '</button>').join('')) +
      '<button data-got="none">' +
      (one ? 'No' : q.some ? 'No others' : 'None of them') +
      '</button></div></div>'
    );
  }

  function draw(): void {
    const ae = document.activeElement;
    const keep =
      ae && ae.matches('input[type=number]') && !ae.id
        ? Array.from(ae.attributes)
            .map((t) => (/^data-/.test(t.name) ? '[' + t.name + '="' + t.value + '"]' : ''))
            .join('')
        : '';
    drawAll();
    const fresh = keep ? document.querySelector('input' + keep) : null;
    if (fresh && fresh !== ae && ae instanceof HTMLElement) {
      fresh.replaceWith(ae);
      ae.focus();
    }
  }

  function drawAll(): void {
    const h = handCards(G, SG);
    const miss = wantCount(G) - h.length;
    const best = advice && advice.options[0];
    const a = advice && advice.options[listIdx];

    ($('lounge') as HTMLSelectElement).value = String(G.lounge);
    if (document.activeElement !== $('target')) {
      ($('target') as HTMLInputElement).value = G.target ? String(G.target) : '';
    }
    if (document.activeElement !== $('score')) {
      ($('score') as HTMLInputElement).value = String(G.score);
    }

    document.querySelectorAll<HTMLElement>('[data-step]').forEach((el) => {
      const k = el.dataset.step as 'round' | 'plays' | 'discards' | 'handSize';
      el.innerHTML =
        '<button class="small" data-d="-1" aria-label="Lower">−</button><b>' +
        G[k] +
        '</b><button class="small" data-d="1" aria-label="Raise">+</button>';
    });
    ($('undo') as HTMLButtonElement).disabled = !hist.length;

    // Headline
    let head = '';
    let sub = '';
    if (hasWon(G)) {
      head = 'Round won';
      sub =
        'You have ' +
        num(G.score) +
        ' against ' +
        num(G.target) +
        '. Add what Table Service offers below and I’ll tell you what to buy. Then start the next round.';
    } else if (G.plays < 1) {
      head = 'No plays left';
      sub = 'If the game shows a different score, type it at the top.';
    } else if (!h.length) {
      head = 'Add your ' + G.handSize + ' cards';
      sub = 'Read them from your screen above, or click them in the deck below.';
    } else if (miss > 0 && !forced) {
      head = 'Add ' + miss + ' more card' + (miss > 1 ? 's' : '');
      sub = 'Click the new cards in the deck below.';
    } else if (thinking || !a) {
      head = 'Working it out…';
    } else {
      const cs = SG.pick(h, a.mask).length;
      head =
        a.kind === 'play'
          ? 'Play ' + SG.HANDS[a.type!].name + ' for ' + num(a.score!)
          : 'Discard ' + (cs > 1 ? 'these ' + cs + ' cards' : 'this card');
      if (a.sure) sub = G.target ? 'Wins the round: you need ' + num(G.target - G.score) + '.' : '';
      else if (G.target) {
        sub =
          'You need ' +
          num(G.target - G.score) +
          ' more. Chance of winning from here: ' +
          pct(a.win) +
          '.';
      } else {
        sub = 'Type the opponent’s score at the top for a better suggestion.';
      }
    }
    $('headline').textContent = head;
    $('sub').textContent = sub;

    // Hand + trigger-order badges + vision confidence / override pills
    const kind = a ? a.kind : 'play';
    const rec = a ? idsOf(G, a.mask, SG) : [];
    const same =
      Boolean(a) && rec.length === sel.length && rec.every((i) => sel.indexOf(i) >= 0);
    $('sort').textContent = G.sort === 'rank' ? 'Sorted by rank' : 'Sorted by suit';

    const selectedInPlayOrder = h.filter((c) => sel.indexOf(c.id) >= 0);
    const playOrderPos = new Map<number, number>();
    selectedInPlayOrder.forEach((c, idx) => playOrderPos.set(c.id, idx + 1));

    const hasOrderSensitive = selectedInPlayOrder.some(
      (c) => c.ins === 'sacrifice' || c.emo === 'delight'
    );
    $('handOrderNote').textContent =
      G.visualOrder && G.visualOrder.length
        ? hasOrderSensitive
          ? 'Scores left-to-right in screen order (#1→#' + selectedInPlayOrder.length + ')'
          : 'Screen order tracked (' + G.visualOrder.length + ' cards)'
        : hasOrderSensitive
          ? 'Scores left-to-right in ' + G.sort + ' order (#1→#' + selectedInPlayOrder.length + ')'
          : '';

    $('hand').innerHTML =
      shownCards(G, SG)
        .map((c) => {
          const on = sel.indexOf(c.id) >= 0;
          const extra = [c.ins && c.ins !== 'chaos' ? INS[c.ins] : '', c.emo ? EMO[c.emo] : '']
            .filter(Boolean)
            .map((z) => {
              const parts = z.split(' (');
              return '<b>' + parts[0] + '</b> ' + (parts[1] || '').replace(')', '');
            })
            .join('<br>');

          // Vision confidence / manual-override pill
          let vpill = '';
          if (c.mine) {
            vpill =
              '<span class="vpill manual" title="Manual override — kept over screen reader">Edited</span>';
          } else if (c.vSure === true) {
            const conf = c.vScore != null ? Math.round(c.vScore * 100) + '%' : '✓';
            vpill =
              '<span class="vpill ok" title="High-confidence vision read (' +
              conf +
              ')">' +
              conf +
              '</span>';
          } else if (c.vSure === false) {
            vpill =
              '<span class="vpill warn" title="Low vision confidence — check card">?</span>';
          }

          // Trigger-order & multiplier badges
          const trigs: string[] = [];
          const ord = playOrderPos.get(c.id);
          if (on && ord != null && kind === 'play' && selectedInPlayOrder.length > 1) {
            trigs.push('<span class="tbadge ord" title="Scoring order #' + ord + '">#' + ord + '</span>');
          }
          const { reps } = cardTriggers(c, G);
          if (reps > 1) {
            trigs.push(
              '<span class="tbadge encore" title="Triggers ' + reps + '× (retrigger Informant)">×' + reps + '</span>'
            );
          }
          if (c.ins === 'sacrifice') {
            trigs.push(
              '<span class="tbadge sac" title="2× Integrity; 25% shatter per trigger (skips remaining retriggers)">×2!</span>'
            );
          } else if (c.ins === 'lurk' && !on) {
            trigs.push('<span class="tbadge lurk" title="1.5× Integrity while held in hand">×1.5</span>');
          }
          if (c.emo === 'delight') {
            trigs.push('<span class="tbadge delight" title="Delight: 1.5× Integrity">×1.5</span>');
          }
          const trigHtml = trigs.length ? '<span class="trig-row">' + trigs.join('') + '</span>' : '';

          return (
            '<div><button class="card' +
            (on ? ' sel' : '') +
            (kind === 'discard' && same ? ' disc' : '') +
            '" data-sel="' +
            c.id +
            '" aria-pressed="' +
            on +
            '" aria-label="' +
            SG.cardName(c) +
            '">' +
            (on && same ? '<span class="flag">' + (kind === 'play' ? 'Play' : 'Discard') + '</span>' : '') +
            vpill +
            trigHtml +
            (c.ins === 'chaos'
              ? '<span class="r" style="font-size:17px">Chaos</span>'
              : '<span class="r">' +
                SG.rankName(c.r) +
                '</span><svg class="big" aria-hidden="true"><use href="#s' +
                c.s +
                '"/></svg>') +
            '<span class="tag">' +
            extra +
            '</span></button><div class="handtools"><button data-edit="' +
            c.id +
            '" aria-label="Edit ' +
            SG.cardName(c) +
            '">Edit</button><button data-rm="' +
            c.id +
            '" aria-label="Remove ' +
            SG.cardName(c) +
            ' from hand">Remove</button></div></div>'
          );
        })
        .join('') + Array(Math.max(0, miss) + 1).join('<div class="slot"></div>');

    const n = sel.length;
    const pb = $('doPlay') as HTMLButtonElement;
    const db = $('doDisc') as HTMLButtonElement;
    pb.textContent = 'I played ' + (n ? 'these ' + n : 'these');
    db.textContent = 'I discarded ' + (n ? 'these ' + n : 'these');
    pb.disabled = !n || n > 5 || G.plays < 1 || hasWon(G);
    db.disabled = !n || n > 5 || G.discards < 1 || hasWon(G);
    pb.className = a && kind === 'play' ? 'main' : '';
    db.className = a && kind === 'discard' ? 'main' : '';

    const ex = n && n <= 5 && h.length ? SG.explain(engineStateOf(G, SG), maskOf(G, sel, SG)) : null;
    $('preview').innerHTML =
      n > 5
        ? 'You can only pick 5 cards.'
        : ex && !(same && kind === 'play')
          ? 'Playing these would score ' + num(ex.score) + ' (' + SG.HANDS[ex.type].name + ').'
          : miss > 0 && h.length && !forced && !hasWon(G)
            ? '<button id="force">Suggest with the cards I have</button>'
            : '';

    $('steps').innerHTML = ex
      ? '<table><thead><tr><th>Step</th><th class="n">Chips</th><th class="n">Integrity</th></tr></thead><tbody>' +
        ex.steps
          .map(
            (s) =>
              '<tr><td>' +
              s[0] +
              '</td><td class="n">' +
              num(s[1]) +
              '</td><td class="n">' +
              num(Math.round(s[2] * 100) / 100) +
              '</td></tr>'
          )
          .join('') +
        '</tbody></table><p>Total: <b>' +
        num(ex.score) +
        '</b></p>'
      : '<p class="hint">Select some cards first.</p>';

    // Notices
    let nt = '';
    const tip = a && kind === 'play' && same ? SG.orderTip(engineStateOf(G, SG), a.mask) : null;
    if (tip) {
      nt +=
        '<div class="notice"><span>Move your multiplying Informants to the bottom before you play: ' +
        num(tip.from) +
        ' becomes ' +
        num(tip.to) +
        '.</span><button id="reorder">I moved them</button></div>';
    }
    const ctip = a && kind === 'play' && same ? SG.cardOrderTip(engineStateOf(G, SG), a.mask) : null;
    if (ctip) {
      nt +=
        '<div class="notice"><span>Drag cards left-to-right as ' +
        ctip.order.map(SG.cardName).join(', ') +
        ' before you play: ' +
        num(ctip.from) +
        ' becomes ' +
        num(ctip.to) +
        '.</span><button id="reorderCards">I moved them</button></div>';
    }
    G.notes.forEach((q, k) => {
      if (q.kill != null && getCard(G, q.kill)) {
        nt +=
          '<div class="notice"><span>Did the game destroy your ' +
          SG.cardName(getCard(G, q.kill)!) +
          '? (Sacrifice has a 25% chance.)</span><button data-kill="' +
          k +
          '">Yes, remove it</button><button data-keep="' +
          k +
          '">No</button></div>';
      }
      if (q.info) nt += '<div class="notice"><span>' + q.info + '</span></div>';
      if (q.msg) nt += '<div class="notice"><span>' + q.msg + '</span></div>';
      if (q.diff && q.done != null && q.fix) {
        const diff = q.diff as { actual: number; predicted: number; type: string };
        nt +=
          '<div class="notice"><span>The game gave ' +
          num(diff.actual) +
          ' for your ' +
          diff.type +
          ', not the ' +
          num(diff.predicted) +
          ' I expected, so I corrected my numbers: ' +
          fixText(G, q.fix[q.done], q, SG) +
          '.</span><button data-unfix="' +
          k +
          '">That’s not right</button><button data-copy="' +
          k +
          '">Copy details</button></div>';
      } else if (q.diff) {
        const diff = q.diff as { actual: number; predicted: number; type: string; cards: string[] };
        nt +=
          '<div class="notice ask"><span>The game gave ' +
          num(diff.actual) +
          ' for your ' +
          diff.type +
          ' (' +
          diff.cards.join(', ') +
          '); I expected ' +
          num(diff.predicted) +
          '. ' +
          (q.fix && q.fix.length === 1
            ? 'This would explain it exactly. If it’s true, click it and I’ll remember it:'
            : q.fix && q.fix.length
              ? 'Any one of these would explain it exactly. Pick the one that’s true and I’ll remember it:'
              : (q.gap ? q.gap.summary + '. ' : '') +
                'Check your Informants, the “Current” numbers on their cards and your hand levels.') +
          '</span><div class="row">' +
          (q.fix || [])
            .slice(0, 12)
            .map((f, z) => '<button data-fix="' + k + ',' + z + '">' + fixText(G, f, q, SG) + '</button>')
            .join('') +
          '<button data-copy="' +
          k +
          '">Copy details</button><button data-keep="' +
          k +
          '">Ignore</button></div></div>';
      }
      if (q.moved) {
        nt +=
          '<div class="notice ask"><span>' +
          q.moved
            .map((id) => getCard(G, id))
            .filter((c): c is GameCard => Boolean(c))
            .map(SG.cardName)
            .join(', ') +
          ' left your hand. What happened?</span><div class="row"><button data-moved="play">I played them</button><button data-moved="discard">I discarded them</button><button data-moved="none">Neither, just fix my hand</button></div></div>';
      }
      if (
        q.which != null &&
        getCard(G, q.which) &&
        G.hand.indexOf(q.which) >= 0 &&
        otherCopies(G, getCard(G, q.which)!).length
      ) {
        const wc = getCard(G, q.which)!;
        nt +=
          '<div class="notice ask"><span>You have more than one ' +
          SG.cardName(wc) +
          '. Which one is in your hand?</span><div class="row">' +
          [wc]
            .concat(otherCopies(G, wc))
            .map((c) => '<button data-which="' + k + ',' + c.id + '">' + kindOf(c) + '</button>')
            .join('') +
          '</div></div>';
      }
      if (q.dup && getCard(G, q.dup[0]) && getCard(G, q.dup[1])) {
        const one = getCard(G, q.dup[0])!;
        const two = getCard(G, q.dup[1])!;
        const nm = SG.cardName(two);
        const both = G.hand.concat(G.gone).indexOf(one.id) >= 0;
        nt +=
          '<div class="notice"><span>That’s a second ' +
          nm +
          (both || faceOf(one) === faceOf(two)
            ? '. '
            : ': this one has ' +
              (faceOf(two) ? INS[faceOf(two)] : 'no Insignia') +
              ', but the one I knew has ' +
              INS[faceOf(one)] +
              '. ') +
          (q.was != null
            ? 'I’ve assumed your ' +
              SG.cardName({ r: two.r, s: q.was, ins: '' }) +
              ' changed suit. Is that right?'
            : 'I’ve added it to your deck as an extra copy. Is that right?') +
          '</span><div class="row">' +
          (q.was != null ? [two] : [])
            .concat(couldBe(G, { r: two.r, s: two.s, ins: two.ins || '' }))
            .map(
              (c) =>
                '<button data-dup="' +
                k +
                ',' +
                c.id +
                '">' +
                SG.cardName({ r: c.r, s: c === two && q.was != null ? q.was : c.s, ins: '' }) +
                ' changed</button>'
            )
            .join('') +
          '<button data-dup="' +
          k +
          ',copy">It’s an extra copy</button>' +
          (both ? '' : '<button data-dup="' + k + ',one">I only have one ' + nm + '</button>') +
          '</div></div>';
      }
      if (q.fresh) {
        nt +=
          '<div class="notice ask"><span>The game shows round 1. Start a new game here too? That clears your Informants, levels and card changes.</span><div class="row"><button data-fresh="yes">Start a new game</button><button data-keep="' +
          k +
          '">No</button></div></div>';
      }
      if (q.mark != null && getCard(G, q.mark)) {
        nt +=
          '<div class="notice ask"><span>Your ' +
          SG.cardName(getCard(G, q.mark)!) +
          ' has something on it that I don’t recognise. Is it one of these?</span><div class="row">' +
          Object.keys(INS)
            .filter((z) => z && z !== 'chaos')
            .map(
              (z) =>
                '<button data-mark="' +
                k +
                ',' +
                z +
                '" title="' +
                LOOK[z] +
                '">' +
                INS[z] +
                '</button>'
            )
            .join('') +
          '<button data-mark="' +
          k +
          ',">None</button></div><span class="hint" style="margin:0">' +
          Object.keys(LOOK)
            .map((z) => INS[z].split(' (')[0] + ': ' + LOOK[z])
            .join(' · ') +
          '</span></div>';
      }
    });
    $('notices').innerHTML = (inShop(G) ? '' : askHtml() + soldHtml()) + nt;

    // Deck picker
    const by: GameCard[][] = [[], [], [], []];
    const ch: GameCard[] = [];
    G.deck.forEach((c) => {
      if (c.ins === 'chaos') ch.push(c);
      else by[c.s].push(c);
    });
    const tile = (c: GameCard) => {
      const st = G.hand.indexOf(c.id) >= 0 ? ' hand' : G.gone.indexOf(c.id) >= 0 ? ' gone' : '';
      return (
        '<button class="pick' +
        st +
        '" data-pick="' +
        c.id +
        '" aria-label="' +
        SG.cardName(c) +
        (st ? ',' + (st === ' hand' ? ' in hand' : ' gone') : '') +
        '"' +
        (c.ins || c.emo ? ' title="' + kindOf(c) + '"' : '') +
        '>' +
        (c.ins === 'chaos' ? '✕' : SG.rankName(c.r)) +
        (c.ins || c.emo ? '<i></i>' : '') +
        '</button>'
      );
    };
    $('picker').innerHTML =
      SG.SUIT_ORDER.map((s) => {
        const l = by[s];
        return (
          '<div class="suitrow"><span class="nm">' +
          icon(s) +
          SG.SUITS[s] +
          '</span>' +
          l.sort(SG.byRank).map(tile).join('') +
          '</div>'
        );
      }).join('') +
      (ch.length
        ? '<div class="suitrow"><span class="nm">Chaos</span>' + ch.map(tile).join('') + '</div>'
        : '') +
      '<div class="row" style="margin-top:10px"><span class="hint" style="margin:0">Deck: ' +
      unseenCards(G).length +
      '/' +
      G.deck.length +
      ' (should match the game’s counter)</span><button class="small" id="addChaos">Add a Chaos card</button></div>';

    // Options
    $('options').innerHTML = !advice
      ? '<p class="hint">Alternatives appear here once your hand is full.</p>'
      : '<table><thead><tr><th>Move</th><th>Cards</th><th class="n">Score</th><th class="n">Win chance</th></tr></thead><tbody>' +
        advice.options
          .map(
            (o, k) =>
              '<tr class="go" data-opt="' +
              k +
              '"><td><button class="small">' +
              (o.kind === 'play' ? 'Play ' + SG.HANDS[o.type!].name : 'Discard') +
              '</button></td><td>' +
              SG.pick(h, o.mask).map(mini).join('') +
              '</td><td class="n">' +
              (o.kind === 'play' ? num(o.score!) : '') +
              '</td><td class="n">' +
              (G.target ? Math.round(o.win * 100) + '%' : '') +
              '</td></tr>'
          )
          .join('') +
        '</tbody></table>' +
        (best && best.sure && advice.plays.length > 1
          ? '<p class="hint" style="margin:10px 0 0">Next best plays: ' +
            advice.plays
              .slice(1, 4)
              .map((p) => SG.HANDS[p.type].name + ' ' + num(p.score))
              .join(', ') +
            '.</p>'
          : '');

    // Informants with trigger-order & role badges
    const ferv = fervourCount(G.infs);
    const cap = maxInfOf(G);
    const infCountEl = $('infCount');
    infCountEl.innerHTML =
      '<span title="' +
      (ferv ? 'Base ' + G.maxInf + ' + ' + ferv + ' from Fervour' : 'Informant limit') +
      '">' +
      G.infs.length +
      '/' +
      cap +
      '</span>' +
      '<span class="inf-limit-step">' +
      '<button class="small" data-maxinf="-1" aria-label="Lower Informant limit" title="Lower base Informant limit"' +
      (G.maxInf <= 1 ? ' disabled' : '') +
      '>−</button>' +
      '<button class="small" data-maxinf="1" aria-label="Raise Informant limit" title="Raise base Informant limit">+</button>' +
      '</span>';
    $('infs').innerHTML = G.infs
      .map((q, k) => {
        const d = SG.INF[q.key];
        return (
          '<div class="inf"><div class="top">' +
          '<span class="order-badge" title="Evaluation order #' +
          (k + 1) +
          '">#' +
          (k + 1) +
          '</span><b>' +
          d.n +
          '</b><button class="small" data-up="' +
          k +
          '" ' +
          (k ? '' : 'disabled') +
          ' aria-label="Move up">↑</button><button class="small" data-dn="' +
          k +
          '" ' +
          (k < G.infs.length - 1 ? '' : 'disabled') +
          ' aria-label="Move down">↓</button><button class="small" data-del="' +
          k +
          '">Remove</button></div>' +
          informantBadges(q) +
          '<p>' +
          d.text +
          '</p><div class="nums">' +
          d.v
            .map(
              (v, j) =>
                '<label>' +
                v[0] +
                ' <input type="number" step="any" data-v="' +
                k +
                ',' +
                j +
                '" value="' +
                q.v[j] +
                '"></label>'
            )
            .join('') +
          (d.cur || [])
            .map(
              (v, j) =>
                '<label>' +
                v[0] +
                ' <input type="number" step="any" data-cur="' +
                k +
                ',' +
                j +
                '" value="' +
                q.cur[j] +
                '"></label>'
            )
            .join('') +
          '<label>Emotion <select data-emo="' +
          k +
          '">' +
          opts(INF_EMO, q.emo) +
          '</select></label>' +
          '<label class="fate-chk" title="Fate: Cannot be sold or destroyed"><input type="checkbox" data-fate="' +
          k +
          '"' +
          (q.fated ? ' checked' : '') +
          '> Fate</label></div>' +
          (d.chk ? '<p class="chk">The published number looks unreliable. Copy it from your card.</p>' : '') +
          '</div>'
        );
      })
      .join('');
    ($('addInf') as HTMLInputElement).disabled = G.infs.length >= cap + 2;
    drawReader();
    drawShop();

    // Seals
    $('sealSel').innerHTML = G.seals
      .map((s, k) => {
        const o: Record<string, string> = { '': 'Empty' };
        [SG.SEALS, SG.OTHER_SEALS].forEach((l) => {
          Object.keys(l).forEach((q) => {
            o[q] = l[q].n;
          });
        });
        return (
          '<select data-seal="' +
          k +
          '" style="flex:1" aria-label="Wax Seal ' +
          (k + 1) +
          '">' +
          opts(o, s) +
          '</select>'
        );
      })
      .join('');
    const full = h.length && (miss <= 0 || forced) && !hasWon(G) && G.plays > 0;
    const st2 = full ? engineStateOf(G, SG) : null;
    const bestNow = advice && advice.plays[0] ? advice.plays[0].score : 0;
    $('sealTips').innerHTML =
      !advice || !full || !st2
        ? ''
        : G.seals
            .map((s, k) => {
              if (!s) return '';
              if (!SG.SEALS[s]) {
                return (
                  '<p class="hint" style="margin:10px 0 0">' +
                  SG.OTHER_SEALS[s].n +
                  ': ' +
                  SG.OTHER_SEALS[s].text +
                  '</p>'
                );
              }
              const t = SG.sealTip(st2, s);
              const need = G.target - G.score;
              if (!t || t.score <= bestNow) {
                return (
                  '<p class="hint" style="margin:10px 0 0">' +
                  SG.SEALS[s].n +
                  ' wouldn’t raise your best play this turn.</p>'
                );
              }
              return (
                '<p style="margin:12px 0 6px">Use <b>' +
                SG.SEALS[s].n +
                '</b> on ' +
                SG.pick(h, t.target).map(mini).join('') +
                'and play ' +
                SG.HANDS[t.type].name +
                ' for <b>' +
                num(t.score) +
                '</b>' +
                (G.target && t.score >= need ? ', which wins' : '') +
                '. Best without it: ' +
                num(bestNow) +
                '.</p><button data-useseal="' +
                k +
                '" data-target="' +
                t.target +
                '">I used it on those cards</button>'
              );
            })
            .join('');

    // Levels
    $('levels').innerHTML = SG.HANDS.map((q, k) => {
      const l = G.levels[k];
      return (
        '<tr><td title="' +
        q.lager +
        '">' +
        q.name +
        '</td><td class="n">' +
        (q.c + q.dc * (l - 1)) +
        ' × ' +
        (q.i + q.di * (l - 1)) +
        '</td><td class="n"><span class="step" style="justify-content:flex-end"><button class="small" data-lv="' +
        k +
        ',-1" aria-label="Lower ' +
        q.name +
        '">−</button><b>' +
        l +
        '</b><button class="small" data-lv="' +
        k +
        ',1" aria-label="Raise ' +
        q.name +
        '">+</button></span></td></tr>'
      );
    })
      .reverse()
      .join('');

    scheduleOverlayPush();
  }

  function drawShop(): void {
    const ph = inShop(G) ? 'shop' : 'play';
    const R = shopRes;
    const box = $('shopBox') as HTMLDetailsElement;
    if (ph !== phase) {
      phase = ph;
      box.open = ph === 'shop' && (G.round > 1 || hasWon(G) || G.offers.length > 0);
    }
    if (document.activeElement !== $('reroll')) {
      ($('reroll') as HTMLInputElement).value = String(G.reroll);
    }
    if (document.activeElement !== $('money')) {
      ($('money') as HTMLInputElement).value = G.money == null ? '' : String(G.money);
    }
    ($('clearOffers') as HTMLButtonElement).disabled = !G.offers.length;

    let html = '';
    const H = R ? R.horizon : 0;
    const outlook = (q: { cleared: number }) =>
      H < 2
        ? ''
        : q.cleared >= H
          ? 'all of the next ' + H + ' rounds'
          : q.cleared >= H - 0.05
            ? 'almost all of the next ' + H + ' rounds'
            : 'about ' + q.cleared.toFixed(1) + ' of the next ' + H + ' rounds';
    const chance = (q: { next: number }) => Math.round(q.next * 100) + '%';

    if (!shopTargets(G).length) {
      html = '<p class="head">That was the last round</p><p>Nothing left to buy for.</p>';
    } else if (!G.offers.length && G.got.length) {
      html = '<p>Nothing else is listed. If you reroll, add the new items.</p>';
    } else if (!G.offers.length) {
      html =
        '<p>Add each item the shop is showing. Set any emotion and check the price, and I’ll work out the best purchase.</p>';
    } else if (shopBusy) {
      html = '<p class="head">Comparing purchases…</p>';
    } else if (!R) {
      html = '<p>I can’t rate what’s here yet. See the notes on each item.</p>';
    } else {
      const b = R.best;
      const names = b.ids.map((k) => offerName(G.offers[k], SG));
      html =
        '<p class="head">' +
        (!names.length
          ? 'Nothing here is worth buying'
          : b.gain > 0.03
            ? 'Buy ' + joinList(names)
            : 'Optional: ' + joinList(names)) +
        '</p>';
      if (names.length) {
        html +=
          '<p>Costs ' +
          b.cost +
          ' Insider Info' +
          (G.money == null ? '' : ', leaving ' + (G.money - b.cost)) +
          '. Chance to win the next round: ' +
          chance(R.base) +
          (chance(b) === chance(R.base) ? ' either way' : ' now, ' + chance(b) + ' after') +
          '.' +
          (H < 2
            ? ''
            : b.cleared - R.base.cleared < 0.1
              ? ' You’d win ' +
                outlook(b) +
                ' either way; this lifts a typical full round from ' +
                num(R.base.strength) +
                ' to ' +
                num(b.strength) +
                '.'
              : ' With no more shopping you’d win ' +
                outlook(b) +
                ', up from ' +
                R.base.cleared.toFixed(1) +
                '.') +
          '</p>';
        if (b.drop != null && G.infs[b.drop]) {
          html += '<p>Your slots are full, so swap out ' + SG.INF[G.infs[b.drop].key].n + '.</p>';
        }
        const after = SG.applyItems(
          shopStateOf(G),
          b.ids.map((k) => G.offers[k]),
          b.drop
        ).infs;
        b.ids.forEach((k) => {
          const o = G.offers[k];
          const i = after.findIndex((q) => o.kind === 'inf' && q.key === o.key);
          if (i >= 0 && i < after.length - 1 && G.infs.some((q) => q.key === after[i + 1].key)) {
            html +=
              '<p>Drag ' +
              offerName(o, SG) +
              ' above ' +
              SG.INF[after[i + 1].key].n +
              ' in the game, because multipliers should go last.</p>';
          }
        });
        html +=
          (capture.stream ? '<p>Just buy in the game. I’ll count it when it leaves the shop.</p>' : '') +
          '<button class="' +
          (capture.stream ? '' : 'main') +
          '" id="buyBest">I bought ' +
          (names.length > 1 ? 'these ' + names.length : 'it') +
          '</button>';
      } else {
        html +=
          '<p>' +
          (G.money != null && G.offers.every((o) => o.price > G.money!)
            ? 'You can’t afford any of it.'
            : 'Nothing you can afford adds enough to your score.') +
          (H > 1 ? ' With no more shopping you’d win ' + outlook(R.base) + '.' : '') +
          '</p>';
      }
      if (G.money != null) {
        const left = G.money - R.best.cost;
        const spare = left - G.reroll >= 12;
        html +=
          '<p>' +
          (left < G.reroll
            ? 'You can’t afford a reroll' + (names.length ? ' after that' : '') + '.'
            : spare
              ? 'You can afford a reroll' +
                (names.length ? ' after that' : '') +
                ' and still have ' +
                (left - G.reroll) +
                ', but it’s a gamble. In my simulated games it made no clear difference.'
              : '<b>Don’t reroll.</b> It would leave you with only ' +
                (left - G.reroll) +
                ', and saved Insider Info earns a bonus every round.') +
          '</p>';
      }
      if (G.offers.some((o) => o.check)) {
        html += '<p class="chk">I couldn’t read every price. Check the ones marked below before you buy.</p>';
      }
      if (G.money == null) {
        html += '<p>Type your Insider Info above so I only suggest what you can afford.</p>';
      }
    }

    if (ph === 'shop') {
      html =
        askHtml() +
        soldHtml() +
        (G.got.length
          ? '<div class="got"><b>Bought this visit</b>' +
            G.got
              .map(
                (g, k) =>
                  '<span>' +
                  offerName(g.o, SG) +
                  ' <button class="small" data-unbuy="' +
                  k +
                  '" aria-label="I didn’t buy ' +
                  offerName(g.o, SG) +
                  '">I didn’t buy this</button></span>'
              )
              .join('') +
            '</div>' +
            G.got
              .map(
                (g, k) =>
                  (g.out
                    ? '<p>I took out ' +
                      SG.INF[g.out.inf.key].n +
                      ' to make room for ' +
                      offerName(g.o, SG) +
                      (g.back ? ', because you got ' + g.back + ' Insider Info back' : '') +
                      '. <button class="small" data-otherout="' +
                      k +
                      '">I sold a different one</button></p>'
                    : '') + (g.note ? '<p class="chk">' + g.note + '</p>' : '')
              )
              .join('')
          : '') +
        html;
    }

    $('shopAdvice').innerHTML = html;
    $('offers').innerHTML = G.offers
      .map((o, k) => {
        const d = o.kind === 'inf' ? SG.INF[o.key] : null;
        const note = SG.offerNote(o);
        const q = R && R.singles[String(k)];
        const text = d
          ? d.text
          : o.kind === 'lager'
            ? SG.HANDS[o.key].name +
              ' goes up a level: +' +
              SG.HANDS[o.key].dc +
              ' Chips, +' +
              SG.HANDS[o.key].di +
              ' Integrity.'
            : (SG.SEALS[o.key] || SG.OTHER_SEALS[o.key]).text;
        let rate = '';
        if (note) {
          rate =
            '<p class="' +
            (/^Type/.test(note) ? 'chk' : '') +
            '">' +
            (d || !(o.kind === 'seal' && SG.OTHER_SEALS[o.key]) ? note : 'Not rated.') +
            '</p>';
        } else if (q && R) {
          const g = q.gain;
          rate =
            '<p class="rate"><b>' +
            (g > 0.15 ? 'Big help' : g > 0.03 ? 'Some help' : 'Little effect') +
            '.</b> Next round ' +
            chance(q) +
            (H > 1 ? ', wins ' + outlook(q) : '') +
            ', typical full round ' +
            num(q.strength) +
            ' (now ' +
            num(R.base.strength) +
            ').' +
            (q.drop != null && G.infs[q.drop]
              ? ' Would replace ' + SG.INF[G.infs[q.drop].key].n + '.'
              : '') +
            (G.money != null && o.price > G.money ? ' You can’t afford it yet.' : '') +
            '</p>' +
            (d && d.grows
              ? '<p class="chk">This rating assumes its “Current” total keeps growing and carries over between rounds. I couldn’t confirm that, so watch it on the card.</p>'
              : '');
        } else if (R && o.kind === 'seal') {
          rate = '<p>You’re already holding 2 Wax Seals.</p>';
        }
        if (o.check) rate += '<p class="chk">' + o.check + '</p>';
        if (o.emoWarn) rate += '<p class="chk">' + o.emoWarn + '</p>';
        return (
          '<div class="offer inf' +
          (R && R.best.ids.indexOf(k) >= 0 ? ' best' : '') +
          '"><div class="top"><b>' +
          offerName(o, SG) +
          '</b><button class="small" data-buy="' +
          k +
          '">I bought this</button><button class="small" data-unoffer="' +
          k +
          '">Remove</button></div><p>' +
          text +
          '</p>' +
          rate +
          '<div class="nums"><label>Price <input type="number" min="0" data-op="' +
          k +
          '" value="' +
          o.price +
          '"></label>' +
          (d && o.kind === 'inf'
            ? d.v
                .map(
                  (v, j) =>
                    '<label>' +
                    v[0] +
                    ' <input type="number" step="any" data-ov="' +
                    k +
                    ',' +
                    j +
                    '" value="' +
                    (o.v[j] == null ? '' : o.v[j]) +
                    '"></label>'
                )
                .join('') +
              (d.cur || [])
                .map(
                  (v, j) =>
                    '<label>' +
                    v[0] +
                    ' <input type="number" step="any" data-oc="' +
                    k +
                    ',' +
                    j +
                    '" value="' +
                    o.cur[j] +
                    '"></label>'
                )
                .join('') +
              '<label>Emotion <select data-oe="' +
              k +
              '">' +
              opts(INF_EMO, o.emo) +
              '</select></label>' +
              '<label class="fate-chk" title="Fate: Cannot be sold or destroyed"><input type="checkbox" data-ofate="' +
              k +
              '"' +
              (o.fated ? ' checked' : '') +
              '> Fate</label>'
            : '') +
          '</div></div>'
        );
      })
      .join('');
  }

  // ---------- Card editor ----------
  const ed = $('ed') as HTMLDialogElement;
  function openEditor(id: number): void {
    const c = getCard(G, id);
    if (!c) return;
    const ranks: Record<string, string> = {};
    editing = id;
    for (let r = 2; r <= 14; r++) ranks[String(r)] = SG.rankName(r);
    $('edName').textContent = SG.cardName(c);
    $('edR').innerHTML = opts(ranks, c.r);
    $('edS').innerHTML = opts({ 0: 'Rose', 1: 'Feather', 2: 'Snowflake', 3: 'Moon' }, c.s);
    $('edI').innerHTML = opts(INS, c.ins);
    $('edE').innerHTML = opts(EMO, c.emo);
    ed.showModal();
  }

  ed.querySelector('form')!.addEventListener('submit', (e) => {
    const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    const v = submitter ? submitter.value : 'save';
    const c = editing != null ? getCard(G, editing) : undefined;
    if (!c || v === 'cancel' || !v) return;
    snap();
    if (v === 'kill') {
      destroyCard(G, c.id);
      sel = [];
    } else {
      const nextIns = ($('edI') as HTMLSelectElement).value;
      if (c.ins !== nextIns) markManual(c);
      Object.assign(c, {
        r: +($('edR') as HTMLSelectElement).value,
        s: +($('edS') as HTMLSelectElement).value,
        ins: nextIns,
        emo: ($('edE') as HTMLSelectElement).value,
      });
      if (v === 'copy') {
        const twin: GameCard = Object.assign({}, c, { id: G.nextId++ });
        delete twin.saw;
        delete twin.pend;
        G.deck.push(twin);
        G.full = Math.max(G.full, G.deck.length);
      }
    }
    changed();
  });

  // ---------- Card toggling & action helpers ----------
  function toggleCard(id: number, typed?: boolean): void {
    if (G.gone.indexOf(id) >= 0) {
      snap();
      G.gone.splice(G.gone.indexOf(id), 1);
      changed();
      return;
    }
    const k = G.hand.indexOf(id);
    if (k < 0 && G.hand.length >= G.handSize) return;
    snap();
    sel = [];
    forced = false;
    if (k >= 0) {
      G.hand.splice(k, 1);
    } else {
      G.hand.push(id);
      const c = getCard(G, id);
      if (typed && c) askWhich(G, c);
    }
    changed();
  }

  function act(kind: 'play' | 'discard', given?: number[], actual?: number | null): void {
    snap();
    const ok = performAction(G, rt, kind, given || sel, actual, SG);
    if (!ok) {
      const res = popUndo(hist);
      hist = res.hist;
      return;
    }
    sel = [];
    forced = false;
    changed();
  }

  function moveInf(k: number, d: number): void {
    snap();
    const t = G.infs[k];
    G.infs[k] = G.infs[k + d];
    G.infs[k + d] = t;
    changed();
  }

  // ---------- Events ----------
  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const b = target.closest('button, tr[data-opt]') as HTMLElement | null;
    if (!b) return;
    const d = b.dataset;
    const tr = target.closest('tr[data-opt]') as HTMLElement | null;

    if (tr && advice) {
      listIdx = +tr.dataset.opt!;
      sel = idsOf(G, advice.options[listIdx].mask, SG);
      draw();
      return;
    }
    if (d.pick != null) return toggleCard(+d.pick);
    if (d.rm != null) return toggleCard(+d.rm);
    if (d.edit != null) return openEditor(+d.edit);
    if (d.sel != null) {
      const i = +d.sel;
      const k = sel.indexOf(i);
      if (k >= 0) sel.splice(k, 1);
      else sel.push(i);
      draw();
      return;
    }
    if (d.d != null) {
      const parent = b.parentNode as HTMLElement;
      const f = parent.dataset.step as 'round' | 'plays' | 'discards' | 'handSize';
      const nv = G[f] + +d.d;
      if (nv < (f === 'round' ? 1 : 0) || (f === 'handSize' && (nv < MIN_HAND_SIZE || nv > MAX_HAND_SIZE))) {
        return;
      }
      snap();
      G[f] = nv;
      if (f === 'round') G.target = LOUNGES[G.lounge][1][nv - 1] || 0;
      if ((f === 'plays' || f === 'discards') && !G.used && !G.gone.length) G.base[f] = nv;
      changed();
      return;
    }
    if (d.lv) {
      const q = d.lv.split(',');
      const l = G.levels[+q[0]] + +q[1];
      if (l < 1) return;
      snap();
      G.levels[+q[0]] = l;
      changed();
      return;
    }
    if (d.up != null) return moveInf(+d.up, -1);
    if (d.dn != null) return moveInf(+d.dn, 1);
    if (d.del != null) {
      snap();
      sellOne(G, +d.del, SG);
      changed();
      return;
    }
    if (d.maxinf != null) {
      const nv = Math.max(1, G.maxInf + +d.maxinf);
      if (nv === G.maxInf) return;
      snap();
      G.maxInf = nv;
      changed();
      return;
    }
    if (d.sold != null) {
      snap();
      if (d.sold !== 'none') sellOne(G, +d.sold, SG);
      else {
        G.maxInf = Math.max(G.maxInf, G.infs.length - fervourCount(G.infs));
        G.sold = 0;
      }
      changed();
      return;
    }
    if (d.otherout != null) {
      snap();
      const go = G.got[+d.otherout];
      if (go && go.out) {
        const bk = go.out;
        G.infs.splice(Math.min(bk.k, G.infs.length), 0, bk.inf);
        adjustInformantStats(G, bk.inf.key, 1, SG);
        G.sold = go.back || 0;
        delete go.out;
        delete go.back;
      }
      changed();
      return;
    }
    if (d.unoffer != null) {
      snap();
      G.offers.splice(+d.unoffer, 1);
      changed();
      return;
    }
    if (d.buy != null) {
      snap();
      const one = shopRes && shopRes.singles[d.buy];
      buyOffers(G, [+d.buy], one ? one.drop : null, SG);
      changed();
      return;
    }
    if (d.unbuy != null) {
      snap();
      unbuyOffer(G, rt, +d.unbuy, SG);
      changed();
      return;
    }
    if (d.got != null) {
      snap();
      answerAsk(G, rt, d.got, SG);
      changed();
      return;
    }
    if (d.kill != null) {
      snap();
      const id = G.notes[+d.kill]?.kill;
      G.notes.splice(+d.kill, 1);
      if (id != null) destroyCard(G, id);
      sel = [];
      changed();
      return;
    }
    if (d.unfix != null) {
      snap();
      revertFix(G, G.notes[+d.unfix]);
      G.notes[+d.unfix].asked = 1;
      changed();
      return;
    }
    if (d.keep != null) {
      const res = dismissNotice(G, +d.keep);
      if (res.dirty) save();
      draw();
      return;
    }
    if (d.fix) {
      const fx = d.fix.split(',');
      snap();
      applyFix(G, +fx[0], +fx[1], SG);
      sel = [];
      changed();
      return;
    }
    if (d.moved) {
      snap();
      answerMoved(G, rt, d.moved as 'play' | 'discard' | 'none', SG);
      changed();
      return;
    }
    if (d.fresh) {
      snap();
      const fresh = startNewGame(G.who, G.lounge, G.sort);
      G = fresh.state;
      rt = fresh.runtime;
      sel = [];
      forced = false;
      changed();
      return;
    }
    if (d.which) {
      const wh = d.which.split(',');
      const cur = G.notes[+wh[0]]?.which;
      if (cur == null) return;
      const at = G.hand.indexOf(cur);
      snap();
      G.notes.splice(+wh[0], 1);
      if (at >= 0 && +wh[1] !== cur) {
        G.hand[at] = +wh[1];
        const a = getCard(G, cur);
        const bc = getCard(G, +wh[1]);
        if (a && bc) {
          if (a.saw != null) bc.saw = a.saw;
          if (a.pend != null) bc.pend = a.pend;
          delete a.saw;
          delete a.pend;
        }
        sel = [];
      }
      changed();
      return;
    }
    if (d.dup) {
      const dp = d.dup.split(',');
      const on = G.notes[+dp[0]];
      if (!on || !on.dup) return;
      const c0 = getCard(G, on.dup[0]);
      const c1 = getCard(G, on.dup[1]);
      if (!c0 || !c1) return;
      let to = c1;
      const face = faceOf(c1);
      const suit = c1.s;
      snap();
      G.notes.splice(+dp[0], 1);
      if (+dp[1] === c1.id || (dp[1] === 'copy' && on.was == null)) {
        delete c1.guess;
        delete c1.old;
        changed();
        return;
      }
      if (on.was != null) {
        if (c1.guess != null) unbecomeSuit(c1);
        else c1.s = on.was;
      } else {
        G.deck = G.deck.filter((c) => c !== c1);
        if (on.full != null) G.full = on.full;
      }
      if (dp[1] === 'one') {
        to = c0;
        if (c0.mine) c0.over = face;
        else c0.ins = face;
      } else if (dp[1] === 'copy') {
        to = { id: G.nextId++, r: c1.r, s: suit, ins: face, emo: '' };
        G.deck.push(to);
        G.full = Math.max(G.full, G.deck.length);
      } else {
        const picked = getCard(G, +dp[1]);
        if (picked) {
          to = picked;
          to.s = suit;
        }
      }
      if (c1.saw != null) to.saw = c1.saw;
      if (to !== c1) delete c1.saw;
      [G.hand, G.gone].forEach((l) => {
        const z = l.indexOf(c1.id);
        if (z >= 0) l[z] = to.id;
      });
      sel = [];
      changed();
      return;
    }
    if (d.mark) {
      const mk = d.mark.split(',');
      const mid = G.notes[+mk[0]]?.mark;
      const mc = mid != null ? getCard(G, mid) : undefined;
      snap();
      G.notes.splice(+mk[0], 1);
      if (mc) {
        markManual(mc);
        if (mk[1]) mc.ins = mk[1];
        else mc.plain = 1;
      }
      changed();
      return;
    }
    if (d.copy != null) {
      const txt = JSON.stringify(G.notes[+d.copy]?.diff, null, 1);
      navigator.clipboard.writeText(txt).then(
        () => {
          b.textContent = 'Copied';
        },
        () => {
          window.prompt('Copy this:', txt);
        }
      );
      return;
    }
    if (d.useseal != null) {
      snap();
      const hs = handCards(G, SG);
      const sealKey = G.seals[+d.useseal];
      const fn = SG.SEALS[sealKey]?.f;
      if (fn) {
        hs.forEach((c, z) => {
          if (+d.target! & (1 << z)) fn(c);
        });
      }
      G.seals[+d.useseal] = '';
      changed();
      return;
    }

    switch (b.id) {
      case 'doPlay':
        act('play');
        return;
      case 'doDisc':
        act('discard');
        return;
      case 'buyBest':
        if (shopRes) {
          snap();
          buyOffers(G, shopRes.best.ids, shopRes.best.drop, SG);
          changed();
        }
        return;
      case 'clearOffers':
        snap();
        G.offers = [];
        changed();
        return;
      case 'force':
        forced = true;
        changed();
        return;
      case 'sort':
        snap();
        G.sort = G.sort === 'rank' ? 'suit' : 'rank';
        G.visualOrder = [];
        changed();
        return;
      case 'watch':
        if (capture.stream) stopWatch();
        else startWatch();
        return;
      case 'next':
        snap();
        advanceRound(G, rt, SG);
        sel = [];
        forced = false;
        ($('shopBox') as HTMLDetailsElement).open = false;
        changed();
        return;
      case 'undo': {
        const popped = popUndo(hist);
        hist = popped.hist;
        if (popped.state) {
          G = popped.state;
          sel = [];
          forced = false;
          changed();
        }
        return;
      }
      case 'reorder': {
        const t = SG.orderTip(engineStateOf(G, SG), maskOf(G, sel, SG));
        if (t) {
          snap();
          G.infs = t.order as OwnedInformant[];
          changed();
        }
        return;
      }
      case 'reorderCards': {
        const ct = SG.cardOrderTip(engineStateOf(G, SG), maskOf(G, sel, SG));
        if (ct) {
          snap();
          const curOrder = handCards(G, SG).map((c) => c.id);
          const subset = new Set(ct.order.map((c) => c.id));
          let p = 0;
          G.visualOrder = curOrder.map((id) => (subset.has(id) ? ct.order[p++].id : id));
          changed();
        }
        return;
      }
      case 'addChaos':
        snap();
        G.deck.push({ id: G.nextId++, r: 2, s: 0, ins: 'chaos', emo: '' });
        G.full = Math.max(G.full, G.deck.length);
        changed();
        return;
      case 'new':
        ($('ng') as HTMLDialogElement).showModal();
        return;
      case 'dtAutoLock':
        if (nativeWatching) {
          nativeBridge.stopWatch();
        } else {
          const selEl = document.getElementById('dtWindowSelect') as HTMLSelectElement | null;
          const hwnd = selEl && selEl.value ? Number(selEl.value) : null;
          nativeBridge.startWatch(hwnd, desktopConfig.targetProcess, desktopConfig.fps);
        }
        return;
      case 'dtRefreshWin':
        nativeBridge.listWindows();
        return;
      case 'dtOverlayToggle':
        desktopConfig.overlayEnabled = !desktopConfig.overlayEnabled;
        syncDesktopBarUI();
        nativeBridge.updateConfig({ overlayEnabled: desktopConfig.overlayEnabled });
        if (desktopConfig.overlayEnabled) scheduleOverlayPush(true);
        return;
      case 'dtSaveSnap': {
        const msgEl = document.getElementById('dtSnapMsg');
        if (msgEl) {
          msgEl.textContent = 'Saving…';
          msgEl.className = 'dt-msg';
        }
        nativeBridge.saveSnapshot(
          {
            state: G,
            runtime: rt,
            calibration,
            lastReading,
          },
          'manual'
        );
        return;
      }
      case 'dtOpenFolder':
        nativeBridge.openSnapshotsDir();
        return;
    }
  });

  document.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement | null;
    if (!t) return;
    const d = t.dataset;
    const v = parseFloat(t.value);
    if (t.id === 'lounge') {
      snap();
      G.lounge = +t.value;
      G.base.discards = G.lounge >= 6 ? 3 : 4;
      G.target = LOUNGES[G.lounge][1][G.round - 1] || 0;
      if (!G.used && !G.gone.length) G.discards = G.base.discards;
      changed();
      return;
    }
    if (t.id === 'score') {
      if (!(v >= 0) || v === G.score) {
        draw();
        return;
      }
      snap();
      if (G.last && v > G.last.before && v !== G.last.before + G.last.predicted) {
        compareScore(G, rt, v - G.last.before, SG);
      }
      G.score = v;
      settle(G, SG);
      later(200);
      return;
    }
    if (d.oe != null) {
      snap();
      const of = G.offers[+d.oe];
      if (of && of.kind === 'inf') {
        of.price += (SG.EMO_COST[t.value] || 0) - (SG.EMO_COST[of.emo] || 0);
        of.emo = t.value;
        of.check = '';
        of.emoWarn = '';
      }
      changed();
      return;
    }
    if (d.ofate != null) {
      snap();
      const of = G.offers[+d.ofate];
      if (of && of.kind === 'inf') {
        of.fated = (t as HTMLInputElement).checked;
      }
      changed();
      return;
    }
    if (d.emo != null) {
      snap();
      G.infs[+d.emo].emo = t.value;
      G.infs[+d.emo].manual = true;
      changed();
      return;
    }
    if (d.fate != null) {
      snap();
      G.infs[+d.fate].fated = (t as HTMLInputElement).checked;
      G.infs[+d.fate].manual = true;
      changed();
      return;
    }
    if (d.seal != null) {
      snap();
      G.seals[+d.seal] = t.value;
      save();
      draw();
      return;
    }
    if (t.id === 'dtWindowSelect') {
      const hwnd = t.value ? Number(t.value) : null;
      nativeHwnd = hwnd;
      if (nativeWatching || hwnd != null) {
        nativeBridge.startWatch(hwnd, desktopConfig.targetProcess, desktopConfig.fps);
      }
      return;
    }
    if (t.id === 'dtFps') {
      const fps = Number(t.value) || 10;
      desktopConfig.fps = fps;
      syncDesktopBarUI();
      nativeBridge.updateConfig({ fps });
      return;
    }
    if (t.id === 'dtShowHud') {
      const checked = (t as HTMLInputElement).checked;
      desktopConfig.showHud = checked;
      desktopConfig.highlightsOnly = !checked;
      syncDesktopBarUI();
      nativeBridge.updateConfig({ showHud: checked, highlightsOnly: !checked });
      return;
    }
    if (t.id === 'dtShowCards') {
      const checked = (t as HTMLInputElement).checked;
      desktopConfig.showCardHighlights = checked;
      nativeBridge.updateConfig({ showCardHighlights: checked });
      return;
    }
    if (t.id === 'dtShowShop') {
      const checked = (t as HTMLInputElement).checked;
      desktopConfig.showShopHighlights = checked;
      nativeBridge.updateConfig({ showShopHighlights: checked });
      return;
    }
    if (t.id === 'dtHudCorner') {
      desktopConfig.hudCorner = t.value as HudCorner;
      nativeBridge.updateConfig({ hudCorner: desktopConfig.hudCorner });
      return;
    }
  });

  document.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement | null;
    if (!t) return;
    if (t.id === 'dtOpacity') {
      const val = Math.min(1, Math.max(0.25, parseFloat(t.value) || 0.92));
      desktopConfig.overlayOpacity = val;
      const opVal = document.getElementById('dtOpacityVal');
      if (opVal) opVal.textContent = Math.round(val * 100) + '%';
      nativeBridge.updateConfig({ overlayOpacity: val });
      return;
    }
    if (t.type !== 'number' || t.id === 'score') return;
    const d = t.dataset;
    const v = parseFloat(t.value);
    const ok = !Number.isNaN(v);
    let set: (() => void) | null = null;
    if (t.id === 'target') set = () => { G.target = v > 0 ? v : 0; settle(G, SG); };
    else if (t.id === 'reroll') set = () => { G.reroll = ok ? Math.max(0, v) : 4; };
    else if (t.id === 'money') set = () => { G.money = ok ? Math.max(0, v) : null; G.paid = 0; };
    else if (d.v || d.cur) {
      const p = (d.v || d.cur)!.split(',');
      if (ok) {
        set = () => {
          const inf = G.infs[+p[0]];
          if (inf) {
            inf[d.v ? 'v' : 'cur'][+p[1]] = v;
            inf.manual = true;
          }
        };
      }
    } else if (d.op != null) {
      if (ok) {
        set = () => {
          G.offers[+d.op!].price = Math.max(0, v);
          G.offers[+d.op!].check = '';
          G.offers[+d.op!].emoWarn = '';
        };
      }
    } else if (d.ov) {
      const p = d.ov.split(',');
      set = () => {
        const of = G.offers[+p[0]];
        if (of && of.kind === 'inf') of.v[+p[1]] = ok ? v : null;
      };
    } else if (d.oc) {
      const p = d.oc.split(',');
      if (ok) {
        set = () => {
          const of = G.offers[+p[0]];
          if (of && of.kind === 'inf') of.cur[+p[1]] = v;
        };
      }
    }
    if (!set) return;
    if (typing !== t) {
      snap();
      typing = t;
    }
    set();
    later(500);
  });

  document.addEventListener('focusout', () => {
    typing = null;
  });

  let rk = 0;
  document.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    if (
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      (target && /INPUT|SELECT/.test(target.tagName)) ||
      document.querySelector('dialog[open]')
    ) {
      return;
    }
    const k = e.key.toLowerCase();
    const R: Record<string, number> = { a: 14, k: 13, q: 12, j: 11, t: 10, 0: 10 };
    const S: Record<string, number> = { r: 0, f: 1, s: 2, m: 3 };
    if (k === 'enter' && (!target || target.tagName !== 'BUTTON') && advice && advice.options[listIdx]) {
      act(advice.options[listIdx].kind);
      return;
    }
    if (R[k]) rk = R[k];
    else if (k >= '2' && k <= '9') rk = +k;
    else if (S[k] != null && rk) {
      const r = rk;
      rk = 0;
      const c = unseenCards(G).find((q) => q.ins !== 'chaos' && q.r === r && q.s === S[k]);
      if (c) toggleCard(c.id, true);
    }
  });

  // Paste, drag-drop, file input, and inspector toggle
  document.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const f = Array.from(items).find((q) => /^image\//.test(q.type));
    if (f) {
      e.preventDefault();
      readPicture(f.getAsFile());
    }
  });
  document.addEventListener('dragover', (e) => {
    e.preventDefault();
    document.body.classList.add('drop');
  });
  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) document.body.classList.remove('drop');
  });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('drop');
    const files = e.dataTransfer?.files;
    if (files) {
      readPicture(Array.from(files).find((f) => /^image\//.test(f.type)));
    }
  });
  ($('shot') as HTMLInputElement).addEventListener('change', function () {
    readPicture(this.files?.[0]);
    this.value = '';
  });
  const inspBox = $('inspectorBox') as HTMLDetailsElement | null;
  if (inspBox) {
    inspBox.addEventListener('toggle', () => {
      if (inspBox.open) inspector.render();
    });
  }

  // ---------- New game dialog ----------
  const ng = document.createElement('dialog');
  ng.id = 'ng';
  ng.innerHTML =
    '<form method="dialog"><h2>New game</h2><label>Opponent <select id="ngWho">' +
    opts(WHO, 'red') +
    '</select></label><label>Lounge <select id="ngL">' +
    LOUNGES.map((l, k) => '<option value="' + k + '">' + l[0] + '</option>').join('') +
    '</select></label><p class="hint">This clears your Informants, levels and card changes.</p><div class="row"><button class="main" value="go">Start</button><button value="cancel">Cancel</button></div></form>';
  document.body.appendChild(ng);
  ng.querySelector('form')!.addEventListener('submit', (e) => {
    const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    if (!submitter || submitter.value === 'go') {
      snap();
      const fresh = startNewGame(
        ($('ngWho') as HTMLSelectElement).value,
        +($('ngL') as HTMLSelectElement).value,
        G.sort
      );
      G = fresh.state;
      rt = fresh.runtime;
      sel = [];
      forced = false;
      changed();
    }
  });

  $('insHelp').innerHTML =
    '<table><thead><tr><th>Insignia</th><th>Looks like</th><th>What it does</th></tr></thead><tbody>' +
    Object.keys(LOOK)
      .map(
        (z) =>
          '<tr><td><b>' +
          INS[z].split(' (')[0] +
          '</b></td><td>' +
          LOOK[z].charAt(0).toUpperCase() +
          LOOK[z].slice(1) +
          '</td><td>' +
          DOES[z] +
          '</td></tr>'
      )
      .join('') +
    '</tbody></table>';
  $('lounge').innerHTML = LOUNGES.map((l, k) => '<option value="' + k + '">' + l[0] + '</option>').join('');

  // ---------- Type-to-search comboboxes ----------
  interface SearchItem {
    id: string;
    n: string;
    t: string;
    w: string;
  }
  const ITEMS: SearchItem[] = Object.keys(SG.INF)
    .map((k) => ({ id: 'inf:' + k, n: SG.INF[k].n, t: SG.INF[k].text, w: 'Informant' }))
    .concat(
      SG.HANDS.map((h, k) => ({
        id: 'lager:' + k,
        n: h.lager,
        t: h.name + ' goes up a level',
        w: 'Lager Shandy',
      }))
    )
    .concat(
      [SG.SEALS, SG.OTHER_SEALS].reduce<SearchItem[]>(
        (a, l) =>
          a.concat(
            Object.keys(l).map((k) => ({ id: 'seal:' + k, n: l[k].n, t: l[k].text, w: 'Wax Seal' }))
          ),
        []
      )
    )
    .sort((a, b) => (a.n < b.n ? -1 : 1));

  function searchItems(list: SearchItem[], text: string): SearchItem[] {
    const q = text.toLowerCase().replace(/[’']/g, '').trim();
    if (!q) return list;
    return list
      .map((o) => {
        const n = o.n.toLowerCase().replace(/[’']/g, '');
        const t = o.t.toLowerCase();
        const rank =
          n.indexOf(q) === 0
            ? 0
            : n.indexOf(' ' + q) >= 0
              ? 1
              : n.indexOf(q) >= 0
                ? 2
                : q.length > 2 && t.indexOf(q) >= 0
                  ? 3
                  : 9;
        return { o, k: rank };
      })
      .filter((z) => z.k < 9)
      .sort((a, b) => a.k - b.k)
      .map((z) => z.o);
  }

  function finder(id: string, list: () => SearchItem[], pick: (itemId: string) => void): void {
    const box = $(id) as HTMLInputElement;
    const ul = $(id + 'L') as HTMLUListElement;
    let found: SearchItem[] = [];
    let at = 0;

    function show(open: boolean): void {
      found = open ? searchItems(list(), box.value) : [];
      at = Math.min(at, Math.max(0, found.length - 1));
      ul.innerHTML =
        found
          .map(
            (o, k) =>
              '<li role="option" id="' +
              id +
              k +
              '" data-k="' +
              k +
              '" aria-selected="' +
              (k === at) +
              '">' +
              o.n +
              '<small>' +
              o.w +
              ': ' +
              o.t +
              '</small></li>'
          )
          .join('') || (open && box.value ? '<li>No match</li>' : '');
      box.setAttribute('aria-expanded', String(open));
      if (found.length) box.setAttribute('aria-activedescendant', id + at);
      else box.removeAttribute('aria-activedescendant');
      const li = document.getElementById(id + at);
      if (open && li) li.scrollIntoView({ block: 'nearest' });
    }

    function take(k: number): void {
      const o = found[k];
      if (!o) return;
      box.value = '';
      at = 0;
      show(false);
      pick(o.id);
      box.focus();
    }

    box.addEventListener('input', () => {
      at = 0;
      show(true);
    });
    box.addEventListener('focus', () => {
      at = 0;
      if (box.value) show(true);
    });
    box.addEventListener('click', () => show(true));
    box.addEventListener('blur', () => show(false));
    box.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!found.length) {
          show(true);
          return;
        }
        at = (at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length;
        show(true);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (found.length) take(at);
      } else if (e.key === 'Escape') {
        box.value = '';
        show(false);
      }
    });
    ul.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const li = (e.target as HTMLElement | null)?.closest('li[data-k]') as HTMLElement | null;
      if (li) take(+li.dataset.k!);
    });
  }

  finder(
    'addInf',
    () => ITEMS.filter((o) => o.id.indexOf('inf:') === 0),
    (id) => {
      const key = id.slice(4);
      const q = SG.INF[key];
      snap();
      G.infs.push({
        key,
        v: q.v.map((z) => z[1]),
        cur: (q.cur || []).map((z) => z[1]),
        emo: '',
        manual: true,
      });
      adjustInformantStats(G, key, 1, SG);
      changed();
    }
  );

  finder(
    'addOffer',
    () => ITEMS,
    (id) => {
      snap();
      G.offers.push(makeOffer(id, SG) as ShopOffer);
      changed();
    }
  );

  changed();
  nativeBridge.connectIfAvailable();
}
