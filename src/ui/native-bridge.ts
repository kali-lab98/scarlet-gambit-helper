import type { VisionFrame } from '../vision/types';
import type { OverlayPayload, StitchMeta } from './overlay-mapper';

export interface ClientRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DesktopWindowInfo {
  hwnd: number;
  title: string;
  process: string;
  pid: number;
  clientRect: ClientRect;
  isMinimized: boolean;
  isGameCandidate: boolean;
}

export type HudCorner = 'top-center' | 'top-left' | 'top-right' | 'bottom-center';

export interface DesktopConfigState {
  fps: number;
  targetProcess: string;
  autoAttach: boolean;
  overlayEnabled: boolean;
  showHud: boolean;
  showCardHighlights: boolean;
  showShopHighlights: boolean;
  highlightsOnly: boolean;
  hudCorner: HudCorner;
  overlayOpacity: number;
  hotkeyToggleOverlay?: string;
  hotkeyToggleHighlights?: string;
  hotkeySaveSnapshot?: string;
  snapshotsDir?: string;
}

export interface DesktopStatus {
  watching: boolean;
  attached: boolean;
  backend: string;
  fps: number;
  captureMs: number;
  hwnd: number | null;
  windowTitle: string;
  process: string;
  clientRect: ClientRect | null;
  config?: Partial<DesktopConfigState>;
}

export interface NativeFrameHeader {
  type: 'frame';
  seq?: number;
  width: number;
  height: number;
  frame: VisionFrame | null;
  stitch: StitchMeta | null;
  clientRect: ClientRect | null;
  backend: string;
  captureMs: number;
  dirtyRois: string[];
  ts: number;
}

export interface NativeFramePacket {
  header: NativeFrameHeader;
  rgba: Uint8ClampedArray;
}

export interface SnapshotSavedEvent {
  ok: boolean;
  pngPath: string | null;
  jsonPath: string | null;
  error: string | null;
}

export interface NativeBridgeCallbacks {
  onConnected?: (url: string) => void;
  onDisconnected?: () => void;
  onHello?: (msg: {
    version?: string;
    config?: Partial<DesktopConfigState>;
    status?: Partial<DesktopStatus>;
    windows?: DesktopWindowInfo[];
    hotkeys?: Record<string, boolean>;
  }) => void;
  onStatus?: (status: Partial<DesktopStatus>) => void;
  onWindows?: (windows: DesktopWindowInfo[]) => void;
  onFrame?: (packet: NativeFramePacket) => void;
  onHotkey?: (event: {
    action: string;
    config?: Partial<DesktopConfigState>;
    status?: Partial<DesktopStatus>;
  }) => void;
  onSnapshotSaved?: (event: SnapshotSavedEvent) => void;
  onError?: (message: string) => void;
}

declare global {
  interface Window {
    __SCARLET_DESKTOP_WS__?: string;
  }
}

const DEFAULT_DESKTOP_PORT = 17845;
const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;

function decodeUtf8(bytes: Uint8Array): string {
  if (decoder) return decoder.decode(bytes);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf-8');
}

function normalizeWindowInfo(raw: Record<string, unknown>): DesktopWindowInfo {
  const cr = (raw.clientRect || raw.client_rect || {}) as Record<string, unknown>;
  return {
    hwnd: Number(raw.hwnd ?? 0),
    title: String(raw.title ?? ''),
    process: String(raw.process ?? ''),
    pid: Number(raw.pid ?? 0),
    clientRect: {
      left: Number(cr.left ?? 0),
      top: Number(cr.top ?? 0),
      width: Number(cr.width ?? 0),
      height: Number(cr.height ?? 0),
    },
    isMinimized: Boolean(raw.isMinimized ?? raw.is_minimized ?? false),
    isGameCandidate: Boolean(raw.isGameCandidate ?? raw.is_game_candidate ?? false),
  };
}

function normalizeClientRect(raw: unknown): ClientRect | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.width == null || r.height == null) return null;
  return {
    left: Number(r.left ?? 0),
    top: Number(r.top ?? 0),
    width: Number(r.width ?? 0),
    height: Number(r.height ?? 0),
  };
}

/**
 * Parse a binary WebSocket RGBA frame:
 * [4-byte uint32 LE headerLen][UTF-8 JSON header][raw RGBA pixels (width*height*4)].
 */
export function parseBinaryFrame(buf: ArrayBuffer): NativeFramePacket | null {
  if (buf.byteLength < 4) return null;
  const view = new DataView(buf);
  const headerLen = view.getUint32(0, true);
  if (headerLen <= 0 || 4 + headerLen > buf.byteLength) return null;

  let headerRaw: Record<string, unknown>;
  try {
    const headerBytes = new Uint8Array(buf, 4, headerLen);
    headerRaw = JSON.parse(decodeUtf8(headerBytes)) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (headerRaw.type !== 'frame') return null;
  const width = Number(headerRaw.width ?? 0);
  const height = Number(headerRaw.height ?? 0);
  const expectedBytes = width * height * 4;
  if (width <= 0 || height <= 0 || 4 + headerLen + expectedBytes > buf.byteLength) {
    return null;
  }

  const rgba = new Uint8ClampedArray(buf, 4 + headerLen, expectedBytes);
  const header: NativeFrameHeader = {
    type: 'frame',
    seq: headerRaw.seq != null ? Number(headerRaw.seq) : undefined,
    width,
    height,
    frame: (headerRaw.frame as VisionFrame | null) ?? null,
    stitch: (headerRaw.stitch as StitchMeta | null) ?? null,
    clientRect: normalizeClientRect(headerRaw.clientRect ?? headerRaw.client_rect),
    backend: String(headerRaw.backend ?? 'wgc'),
    captureMs: Number(headerRaw.captureMs ?? headerRaw.capture_ms ?? 0),
    dirtyRois: Array.isArray(headerRaw.dirtyRois ?? headerRaw.dirty_rois)
      ? ((headerRaw.dirtyRois ?? headerRaw.dirty_rois) as string[])
      : [],
    ts: Number(headerRaw.ts ?? headerRaw.ts_ms ?? Date.now()),
  };

  return { header, rgba };
}

/**
 * Resolve the local Desktop Bridge WebSocket URL ONLY when running under the desktop host
 * (http://127.0.0.1 / http://localhost, or explicit ?desktop=1 / window.__SCARLET_DESKTOP_WS__).
 * Returns null in standalone file:// mode so zero network attempts or console errors occur.
 */
export function resolveDesktopWsUrl(): string | null {
  if (typeof window === 'undefined' || typeof location === 'undefined') return null;
  if (typeof window.__SCARLET_DESKTOP_WS__ === 'string' && window.__SCARLET_DESKTOP_WS__) {
    return window.__SCARLET_DESKTOP_WS__;
  }

  const params = new URLSearchParams(location.search || '');
  const desktopFlag = params.get('desktop') === '1';
  const wsParam = params.get('ws');
  if (wsParam && /^wss?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/.*)?$/i.test(wsParam)) {
    return wsParam;
  }

  const proto = location.protocol;
  const host = location.hostname;
  if (proto === 'file:') {
    return desktopFlag ? `ws://127.0.0.1:${DEFAULT_DESKTOP_PORT}/ws` : null;
  }

  if ((proto === 'http:' || proto === 'https:') && (host === '127.0.0.1' || host === 'localhost')) {
    // Avoid spamming Vite dev server unless ?desktop=1 is explicitly provided
    if (location.port === '5173') {
      return desktopFlag ? `ws://127.0.0.1:${DEFAULT_DESKTOP_PORT}/ws` : null;
    }
    const wsProto = proto === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${location.host}/ws`;
  }

  return null;
}

export class NativeBridge {
  private cb: NativeBridgeCallbacks;
  private ws: WebSocket | null = null;
  private wsUrl: string | null = null;
  private connected = false;
  private closedManually = false;
  private retryDelayMs = 1000;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(cb: NativeBridgeCallbacks = {}) {
    this.cb = cb;
  }

  public isConnected(): boolean {
    return this.connected && this.ws != null && this.ws.readyState === WebSocket.OPEN;
  }

  public connectIfAvailable(): boolean {
    const url = resolveDesktopWsUrl();
    if (!url) return false;
    this.wsUrl = url;
    this.closedManually = false;
    this.openSocket();
    return true;
  }

  public disconnect(): void {
    this.closedManually = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.connected = false;
  }

  private openSocket(): void {
    if (!this.wsUrl || typeof WebSocket === 'undefined') return;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }

    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.connected = true;
      this.retryDelayMs = 1000;
      this.cb.onConnected?.(this.wsUrl!);
    };

    ws.onmessage = (ev: MessageEvent) => {
      if (this.ws !== ws) return;
      if (ev.data instanceof ArrayBuffer) {
        const packet = parseBinaryFrame(ev.data);
        if (packet) this.cb.onFrame?.(packet);
        return;
      }
      if (typeof ev.data === 'string') {
        this.handleTextMessage(ev.data);
      }
    };

    ws.onerror = () => {
      // Handled via onclose reconnect
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      const wasConnected = this.connected;
      this.connected = false;
      this.ws = null;
      if (wasConnected) {
        this.cb.onDisconnected?.();
      }
      if (!this.closedManually) {
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.closedManually || !this.wsUrl) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(8000, Math.round(this.retryDelayMs * 1.8));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.openSocket();
    }, delay);
  }

  private handleTextMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(msg.type ?? '');
    switch (type) {
      case 'hello': {
        const windows = Array.isArray(msg.windows)
          ? (msg.windows as Record<string, unknown>[]).map(normalizeWindowInfo)
          : undefined;
        this.cb.onHello?.({
          version: msg.version != null ? String(msg.version) : undefined,
          config: msg.config as Partial<DesktopConfigState> | undefined,
          status: msg.status as Partial<DesktopStatus> | undefined,
          windows,
          hotkeys: msg.hotkeys as Record<string, boolean> | undefined,
        });
        break;
      }
      case 'status': {
        const statusObj = (msg.status && typeof msg.status === 'object'
          ? (msg.status as Record<string, unknown>)
          : msg) as Record<string, unknown>;
        const winObj =
          statusObj.window && typeof statusObj.window === 'object'
            ? (statusObj.window as Record<string, unknown>)
            : null;
        const rawHwnd = statusObj.hwnd !== undefined ? statusObj.hwnd : winObj?.hwnd;
        const rawTitle = statusObj.windowTitle ?? statusObj.window_title ?? winObj?.title;
        const rawProc = statusObj.process ?? winObj?.process;
        const rawRect =
          statusObj.clientRect !== undefined
            ? statusObj.clientRect
            : statusObj.client_rect !== undefined
              ? statusObj.client_rect
              : winObj?.clientRect ?? winObj?.client_rect;
        this.cb.onStatus?.({
          watching:
            statusObj.watching != null ? Boolean(statusObj.watching) : undefined,
          attached:
            statusObj.attached != null ? Boolean(statusObj.attached) : undefined,
          backend:
            statusObj.backend != null ? String(statusObj.backend) : undefined,
          fps: statusObj.fps != null ? Number(statusObj.fps) : undefined,
          captureMs:
            statusObj.captureMs != null || statusObj.capture_ms != null
              ? Number(statusObj.captureMs ?? statusObj.capture_ms)
              : undefined,
          hwnd:
            rawHwnd !== undefined
              ? rawHwnd === null
                ? null
                : Number(rawHwnd)
              : undefined,
          windowTitle: rawTitle != null ? String(rawTitle) : undefined,
          process: rawProc != null ? String(rawProc) : undefined,
          clientRect:
            rawRect !== undefined ? normalizeClientRect(rawRect) : undefined,
          config: (msg.config ?? statusObj.config) as Partial<DesktopConfigState> | undefined,
        });
        break;
      }
      case 'windows': {
        const windows = Array.isArray(msg.windows)
          ? (msg.windows as Record<string, unknown>[]).map(normalizeWindowInfo)
          : [];
        this.cb.onWindows?.(windows);
        break;
      }
      case 'hotkey': {
        this.cb.onHotkey?.({
          action: String(msg.action ?? ''),
          config: msg.config as Partial<DesktopConfigState> | undefined,
          status: msg.status as Partial<DesktopStatus> | undefined,
        });
        break;
      }
      case 'snapshot_saved': {
        this.cb.onSnapshotSaved?.({
          ok: Boolean(msg.ok ?? true),
          pngPath: (msg.pngPath ?? msg.png_path ?? null) as string | null,
          jsonPath: (msg.jsonPath ?? msg.json_path ?? null) as string | null,
          error: (msg.error ?? null) as string | null,
        });
        break;
      }
      case 'error': {
        this.cb.onError?.(String(msg.message ?? msg.error ?? 'Desktop bridge error'));
        break;
      }
    }
  }

  private sendJson(payload: Record<string, unknown>): boolean {
    if (!this.isConnected() || !this.ws) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  public listWindows(): boolean {
    return this.sendJson({ type: 'list_windows' });
  }

  public startWatch(hwnd: number | null = null, processHint = '', fps?: number): boolean {
    return this.sendJson({
      type: 'start_watch',
      hwnd,
      processHint,
      fps,
    });
  }

  public stopWatch(): boolean {
    return this.sendJson({ type: 'stop_watch' });
  }

  public forceFrame(): boolean {
    return this.sendJson({ type: 'force_frame' });
  }

  public updateConfig(patch: Partial<DesktopConfigState>): boolean {
    return this.sendJson({
      type: 'update_config',
      patch,
    });
  }

  public sendOverlayState(payload: OverlayPayload): boolean {
    return this.sendJson({
      type: 'overlay_state',
      payload,
    });
  }

  public saveSnapshot(stateData: Record<string, unknown>, note = 'snapshot'): boolean {
    return this.sendJson({
      type: 'save_snapshot',
      stateData,
      note,
    });
  }

  public openSnapshotsDir(): boolean {
    return this.sendJson({ type: 'open_snapshots_dir' });
  }
}
