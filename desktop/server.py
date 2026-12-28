"""Local HTTP + WebSocket bridge server orchestrating capture, overlay, hotkeys, and snapshots."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import struct
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from http import HTTPStatus
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Request, Response

from desktop.config import (
    DEFAULT_CONFIG_PATH,
    REPO_ROOT,
    DesktopConfig,
    apply_patch,
    load_config,
    resolve_snapshots_dir,
    save_config,
    to_frontend_dict,
    to_overlay_settings,
)

logger = logging.getLogger("scarlet.desktop.server")

SERVER_VERSION = "4.0.0"
WATCHER_POLL_INTERVAL_S = 1.5
RECT_TRACK_INTERVAL_S = 1.0 / 15.0
RECT_IDLE_INTERVAL_S = 0.25
MAX_WS_MESSAGE_BYTES = 32 * 1024 * 1024


def pack_binary_frame(header: Mapping[str, Any], rgba_bytes: bytes | bytearray | memoryview) -> bytes:
    """Pack a frame header JSON + raw RGBA bytes into the Phase 4 binary WS wire format.

    Wire format:
      [4-byte little-endian uint32 header_len][UTF-8 JSON header][raw RGBA pixel bytes]
    """
    header_bytes = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return struct.pack("<I", len(header_bytes)) + header_bytes + bytes(rgba_bytes)


def unpack_binary_frame(blob: bytes | bytearray | memoryview) -> tuple[dict[str, Any], bytes]:
    """Decode a wire-format binary frame back into `(header_dict, rgba_bytes)`."""
    raw = bytes(blob)
    if len(raw) < 4:
        raise ValueError("Binary frame shorter than 4-byte header length prefix")
    (header_len,) = struct.unpack("<I", raw[:4])
    end = 4 + header_len
    if end > len(raw):
        raise ValueError(f"Binary frame truncated: expected {end} bytes, got {len(raw)}")
    header = json.loads(raw[4:end].decode("utf-8"))
    return header, raw[end:]


def _sanitize_tag(value: Any, default: str = "snapshot") -> str:
    if not value:
        return default
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(value).strip()).strip("_")
    return cleaned[:40] if cleaned else default


def _to_plain_dict(obj: Any) -> Any:
    if obj is None:
        return None
    if hasattr(obj, "to_dict") and callable(obj.to_dict):
        return obj.to_dict()
    if isinstance(obj, Mapping):
        return dict(obj)
    return obj


class NullOverlay:
    """No-op overlay drop-in used in headless (`--no-overlay`) and test modes."""

    def __init__(self) -> None:
        self.started = False
        self.target_rect: tuple[int, int, int, int, bool] | None = None
        self.last_payload: Any = None
        self.last_settings: Any = None
        self.toasts: list[tuple[str, float]] = []

    def start(self) -> None:
        self.started = True

    def stop(self) -> None:
        self.started = False

    def set_target_rect(
        self, left: int, top: int, width: int, height: int, visible: bool = True
    ) -> None:
        self.target_rect = (left, top, width, height, visible)

    def update_payload(self, payload: Any) -> None:
        self.last_payload = payload

    def update_settings(self, settings: Any) -> None:
        self.last_settings = settings

    def show_toast(self, message: str, duration_s: float = 2.5) -> None:
        self.toasts.append((message, duration_s))


@dataclass
class _ClientSession:
    ws: ServerConnection
    frame_event: asyncio.Event = field(default_factory=asyncio.Event)
    latest_frame: bytes | None = None
    sender_task: asyncio.Task[None] | None = None


class DesktopBridgeServer:
    """Single-port loopback HTTP + WebSocket bridge server for Scarlet Gambit Phase 4."""

    def __init__(
        self,
        config: DesktopConfig | None = None,
        *,
        config_path: str | Path | None = None,
        repo_root: str | Path | None = None,
        host: str = "127.0.0.1",
        port: int | None = None,
        overlay: Any | None = None,
        capture_engine: Any | None = None,
        storage: Any | None = None,
        window_finder: Callable[..., Any] | None = None,
        window_lister: Callable[..., list[Any]] | None = None,
        rect_getter: Callable[[int], Any] | None = None,
        hotkey_rebind: Callable[[dict[str, str]], dict[str, bool]] | None = None,
        auto_start_watch: bool | None = None,
    ) -> None:
        self.repo_root = Path(repo_root).resolve() if repo_root else REPO_ROOT
        self.config_path = Path(config_path) if config_path is not None else DEFAULT_CONFIG_PATH
        self.config: DesktopConfig = (
            config if config is not None else load_config(self.config_path)
        )
        self.host = host
        self.requested_port = self.config.port if port is None else int(port)
        self.bound_port: int = self.requested_port

        self._overlay = overlay if overlay is not None else NullOverlay()
        self._capture = capture_engine
        self._storage = storage
        self._window_finder = window_finder
        self._window_lister = window_lister
        self._rect_getter = rect_getter
        self._hotkey_rebind = hotkey_rebind

        self._watching: bool = bool(
            self.config.auto_attach if auto_start_watch is None else auto_start_watch
        )
        self._preferred_hwnd: int | None = None
        self._attached_window: Any | None = None
        self._last_client_rect: Any | None = None
        self._last_rect_pushed: tuple[int, int, int, int, bool] | None = None
        self._last_overlay_payload: Any | None = None
        self._hotkey_status: dict[str, bool] = {}

        self._clients: dict[ServerConnection, _ClientSession] = {}
        self._server: Server | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._tasks: list[asyncio.Task[Any]] = []
        self._running = False
        self._attach_lock = asyncio.Lock()

        self._frames_received = 0
        self._frames_sent = 0
        self._frames_dropped = 0

    @property
    def url(self) -> str:
        return f"http://{self.host}:{self.bound_port}/?desktop=1"

    @property
    def ws_url(self) -> str:
        return f"ws://{self.host}:{self.bound_port}/ws"

    @property
    def snapshots_dir(self) -> Path:
        return resolve_snapshots_dir(self.config, repo_root=self.repo_root)

    def set_hotkey_status(self, status: Mapping[str, bool]) -> None:
        """Record which global hotkeys registered successfully."""
        self._hotkey_status = {str(k): bool(v) for k, v in status.items()}

    def _ensure_dependencies(self) -> None:
        if self._capture is None:
            from desktop.capture.engine import WindowCaptureEngine

            self._capture = WindowCaptureEngine(
                on_frame=self._on_capture_frame,
                on_closed=self._on_capture_closed,
            )
        if self._storage is None:
            from desktop.overlay.storage import SnapshotStorage

            self._storage = SnapshotStorage(self.snapshots_dir)
        if self._window_finder is None:
            from desktop.win32_window import find_game_window

            self._window_finder = find_game_window
        if self._window_lister is None:
            from desktop.win32_window import list_capturable_windows

            self._window_lister = list_capturable_windows
        if self._rect_getter is None:
            from desktop.win32_window import get_client_rect_screen

            self._rect_getter = get_client_rect_screen

    def _resolve_html_path(self) -> Path | None:
        dist_html = self.repo_root / "dist" / "index.html"
        if dist_html.is_file():
            return dist_html
        standalone_html = self.repo_root / "Scarlet Gambit Helper.html"
        if standalone_html.is_file():
            return standalone_html
        return None

    def _apply_overlay_settings(self) -> None:
        try:
            settings = to_overlay_settings(self.config)
        except Exception:
            # Fallback for unit tests running before overlay module is imported
            settings = {
                "enabled": self.config.overlay_enabled,
                "show_hud": self.config.show_hud,
                "show_card_highlights": self.config.show_card_highlights,
                "show_shop_highlights": self.config.show_shop_highlights,
                "highlights_only": self.config.highlights_only,
                "hud_corner": self.config.hud_corner,
                "opacity": self.config.overlay_opacity,
            }
        self._overlay.update_settings(settings)
        self._sync_overlay_rect_visibility()

    def _sync_overlay_rect_visibility(self) -> None:
        if self._attached_window is None or self._last_client_rect is None:
            self._push_overlay_rect(0, 0, 0, 0, False)
            return
        rect = self._last_client_rect
        w = int(getattr(rect, "width", 0))
        h = int(getattr(rect, "height", 0))
        if w <= 0 or h <= 0 or not self.config.overlay_enabled:
            self._push_overlay_rect(0, 0, 0, 0, False)
            return
        self._push_overlay_rect(int(rect.left), int(rect.top), w, h, True)

    def _push_overlay_rect(
        self, left: int, top: int, width: int, height: int, visible: bool
    ) -> None:
        key = (left, top, width, height, visible)
        if key == self._last_rect_pushed:
            return
        self._last_rect_pushed = key
        try:
            self._overlay.set_target_rect(left, top, width, height, visible=visible)
        except Exception as exc:
            logger.debug("Overlay set_target_rect error: %s", exc)

    def _capture_stats(self) -> dict[str, Any]:
        if self._capture is None:
            return {"backend": "idle", "fps": self.config.fps, "captureMs": 0.0, "attached": False}
        try:
            stats = self._capture.stats()
            if isinstance(stats, Mapping):
                return dict(stats)
        except Exception as exc:
            logger.debug("Capture stats error: %s", exc)
        return {"backend": "idle", "fps": self.config.fps, "captureMs": 0.0, "attached": False}

    def get_status_dict(self) -> dict[str, Any]:
        """Build the current bridge status snapshot sent over WS and /health."""
        stats = self._capture_stats()
        win = self._attached_window
        return {
            "type": "status",
            "watching": self._watching,
            "attached": win is not None,
            "backend": stats.get("backend", "idle") if win else "idle",
            "fps": stats.get("fps", self.config.fps),
            "captureMs": stats.get("captureMs", 0.0),
            "hwnd": int(getattr(win, "hwnd", 0)) if win is not None else None,
            "windowTitle": str(getattr(win, "title", "")) if win is not None else "",
            "process": str(getattr(win, "process", "")) if win is not None else "",
            "window": _to_plain_dict(win),
            "clientRect": _to_plain_dict(self._last_client_rect),
            "overlayEnabled": self.config.overlay_enabled,
            "highlightsOnly": self.config.highlights_only,
            "config": to_frontend_dict(self.config, repo_root=self.repo_root),
            "hotkeys": dict(self._hotkey_status),
            "snapshotsDir": str(self.snapshots_dir),
        }

    async def start(self) -> int:
        """Start the loopback HTTP + WebSocket server and background watch/rect tasks."""
        if self._running:
            return self.bound_port

        self._ensure_dependencies()
        self._loop = asyncio.get_running_loop()
        self._apply_overlay_settings()

        try:
            self._server = await serve(
                self._ws_handler,
                self.host,
                self.requested_port,
                process_request=self._process_http_request,
                compression=None,
                max_size=MAX_WS_MESSAGE_BYTES,
            )
        except OSError as exc:
            if self.requested_port == 0:
                raise
            logger.warning(
                "Port %d busy (%s); falling back to an automatically assigned loopback port.",
                self.requested_port,
                exc,
            )
            self._server = await serve(
                self._ws_handler,
                self.host,
                0,
                process_request=self._process_http_request,
                compression=None,
                max_size=MAX_WS_MESSAGE_BYTES,
            )

        if self._server.sockets:
            self.bound_port = int(self._server.sockets[0].getsockname()[1])

        self._running = True
        self._tasks = [
            asyncio.create_task(self._watcher_loop(), name="scarlet-auto-attach"),
            asyncio.create_task(self._rect_tracker_loop(), name="scarlet-rect-tracker"),
        ]
        logger.info(
            "DesktopBridgeServer listening on http://%s:%d/ (ws://%s:%d/ws)",
            self.host,
            self.bound_port,
            self.host,
            self.bound_port,
        )
        return self.bound_port

    async def stop(self) -> None:
        """Stop background loops, capture engine, overlay visibility, and WS server."""
        self._running = False

        for task in self._tasks:
            task.cancel()
        for task in self._tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._tasks.clear()

        self._detach_capture()

        sessions = list(self._clients.values())
        self._clients.clear()
        for session in sessions:
            if session.sender_task is not None:
                session.sender_task.cancel()
            with contextlib.suppress(Exception):
                await session.ws.close(code=1001, reason="Server shutting down")
        for session in sessions:
            if session.sender_task is not None:
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await session.sender_task

        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

    def _http_response(
        self,
        status: HTTPStatus,
        body: bytes,
        content_type: str,
        extra_headers: Mapping[str, str] | None = None,
    ) -> Response:
        headers = Headers(
            [
                ("Content-Type", content_type),
                ("Content-Length", str(len(body))),
                ("Cache-Control", "no-store"),
            ]
        )
        if extra_headers:
            for key, value in extra_headers.items():
                headers[key] = value
        return Response(status.value, status.phrase, headers, body)

    async def _process_http_request(
        self, _connection: ServerConnection, request: Request
    ) -> Response | None:
        path = urlsplit(request.path).path

        if path == "/ws":
            return None  # Proceed with WebSocket handshake

        if path == "/health":
            status = self.get_status_dict()
            payload = {
                "ok": True,
                "version": SERVER_VERSION,
                "port": self.bound_port,
                "watching": status["watching"],
                "attached": status["attached"],
                "backend": status["backend"],
                "fps": status["fps"],
                "clients": len(self._clients),
                "framesReceived": self._frames_received,
                "framesSent": self._frames_sent,
                "framesDropped": self._frames_dropped,
            }
            return self._http_response(
                HTTPStatus.OK,
                json.dumps(payload).encode("utf-8"),
                "application/json; charset=utf-8",
            )

        if path in ("/", "/index.html"):
            html_path = self._resolve_html_path()
            if html_path is None:
                msg = (
                    "Scarlet Gambit Helper bundle not found.\n"
                    "Run `npm run build` to generate dist/index.html."
                )
                return self._http_response(
                    HTTPStatus.NOT_FOUND,
                    msg.encode("utf-8"),
                    "text/plain; charset=utf-8",
                )
            try:
                body = html_path.read_bytes()
            except OSError as exc:
                return self._http_response(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    f"Failed to read {html_path.name}: {exc}".encode("utf-8"),
                    "text/plain; charset=utf-8",
                )
            return self._http_response(
                HTTPStatus.OK,
                body,
                "text/html; charset=utf-8",
            )

        if path == "/favicon.ico":
            return self._http_response(HTTPStatus.NO_CONTENT, b"", "image/x-icon")

        return self._http_response(
            HTTPStatus.NOT_FOUND,
            b"Not found",
            "text/plain; charset=utf-8",
        )

    async def _ws_handler(self, ws: ServerConnection) -> None:
        session = _ClientSession(ws=ws)
        session.sender_task = asyncio.create_task(
            self._client_frame_sender(session), name="scarlet-ws-frame-sender"
        )
        self._clients[ws] = session

        try:
            windows = await self._list_windows_dicts()
            hello = {
                "type": "hello",
                "version": SERVER_VERSION,
                "port": self.bound_port,
                "config": to_frontend_dict(self.config, repo_root=self.repo_root),
                "status": self.get_status_dict(),
                "windows": windows,
                "hotkeys": dict(self._hotkey_status),
            }
            await self._send_json(ws, hello)

            async for raw in ws:
                if isinstance(raw, bytes):
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    await self._send_error(ws, "invalid_json", "Message was not valid JSON")
                    continue
                if not isinstance(msg, Mapping):
                    await self._send_error(ws, "invalid_message", "Expected a JSON object")
                    continue
                await self._handle_client_message(ws, msg)
        except ConnectionClosed:
            pass
        finally:
            self._clients.pop(ws, None)
            if session.sender_task is not None:
                session.sender_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await session.sender_task

    async def _client_frame_sender(self, session: _ClientSession) -> None:
        """Send only the freshest queued binary frame per client to eliminate backpressure."""
        while True:
            await session.frame_event.wait()
            frame_bytes = session.latest_frame
            session.latest_frame = None
            session.frame_event.clear()
            if frame_bytes is None:
                continue
            try:
                await session.ws.send(frame_bytes)
                self._frames_sent += 1
            except ConnectionClosed:
                return
            except Exception as exc:
                logger.debug("Frame send error: %s", exc)
                return

    async def _send_json(self, ws: ServerConnection, payload: Mapping[str, Any]) -> None:
        try:
            await ws.send(json.dumps(payload, ensure_ascii=False))
        except ConnectionClosed:
            pass
        except Exception as exc:
            logger.debug("WS JSON send error: %s", exc)

    async def _send_error(self, ws: ServerConnection, code: str, message: str) -> None:
        await self._send_json(ws, {"type": "error", "code": code, "message": message})

    async def broadcast_json(self, payload: Mapping[str, Any]) -> None:
        """Broadcast a JSON message to all connected WebSocket clients."""
        if not self._clients:
            return
        encoded = json.dumps(payload, ensure_ascii=False)
        targets = list(self._clients.keys())
        await asyncio.gather(
            *(self._send_encoded_text(ws, encoded) for ws in targets),
            return_exceptions=True,
        )

    async def _send_encoded_text(self, ws: ServerConnection, text: str) -> None:
        try:
            await ws.send(text)
        except ConnectionClosed:
            pass
        except Exception as exc:
            logger.debug("Broadcast text error: %s", exc)

    async def _list_windows_dicts(self) -> list[dict[str, Any]]:
        if self._window_lister is None:
            return []
        extra = (self.config.target_process,) if self.config.target_process else ()
        try:
            windows = await asyncio.to_thread(self._window_lister, extra)
        except TypeError:
            windows = await asyncio.to_thread(self._window_lister)
        except Exception as exc:
            logger.debug("list_capturable_windows failed: %s", exc)
            return []
        return [_to_plain_dict(w) for w in windows]

    async def _handle_client_message(
        self, ws: ServerConnection, msg: Mapping[str, Any]
    ) -> None:
        cmd = str(msg.get("type") or "").strip()

        if cmd == "list_windows":
            windows = await self._list_windows_dicts()
            await self._send_json(ws, {"type": "windows", "windows": windows})
            return

        if cmd == "start_watch":
            patch: dict[str, Any] = {}
            if msg.get("fps") is not None:
                patch["fps"] = msg.get("fps")
            proc_hint = msg.get("processHint") or msg.get("process_hint")
            if isinstance(proc_hint, str) and proc_hint.strip():
                patch["targetProcess"] = proc_hint.strip()
            if patch:
                self.config = apply_patch(self.config, patch)
                save_config(self.config, self.config_path)
                if self._capture is not None:
                    self._capture.set_fps(self.config.fps)

            raw_hwnd = msg.get("hwnd")
            preferred_hwnd: int | None = None
            if raw_hwnd is not None and raw_hwnd != "":
                try:
                    preferred_hwnd = int(raw_hwnd)
                except (TypeError, ValueError):
                    preferred_hwnd = None

            self._watching = True
            self._preferred_hwnd = preferred_hwnd

            if (
                self._attached_window is not None
                and preferred_hwnd is not None
                and getattr(self._attached_window, "hwnd", None) != preferred_hwnd
            ):
                self._detach_capture()

            await self._try_attach()
            await self.broadcast_json(self.get_status_dict())
            return

        if cmd == "stop_watch":
            self._watching = False
            self._preferred_hwnd = None
            self._detach_capture()
            await self.broadcast_json(self.get_status_dict())
            return

        if cmd == "force_frame":
            if self._capture is not None:
                with contextlib.suppress(Exception):
                    self._capture.request_force_frame()
            return

        if cmd == "update_config":
            raw_patch = msg.get("patch")
            patch_dict = raw_patch if isinstance(raw_patch, Mapping) else msg
            old_hotkeys = (
                self.config.hotkey_toggle_overlay,
                self.config.hotkey_toggle_highlights,
                self.config.hotkey_save_snapshot,
            )
            old_snaps = self.snapshots_dir

            self.config = apply_patch(self.config, patch_dict)
            save_config(self.config, self.config_path)

            if self._capture is not None:
                with contextlib.suppress(Exception):
                    self._capture.set_fps(self.config.fps)

            self._apply_overlay_settings()

            if self.snapshots_dir != old_snaps:
                from desktop.overlay.storage import SnapshotStorage

                self._storage = SnapshotStorage(self.snapshots_dir)

            new_hotkeys = (
                self.config.hotkey_toggle_overlay,
                self.config.hotkey_toggle_highlights,
                self.config.hotkey_save_snapshot,
            )
            if new_hotkeys != old_hotkeys and self._hotkey_rebind is not None:
                bindings = {
                    "toggle_overlay": self.config.hotkey_toggle_overlay,
                    "toggle_highlights": self.config.hotkey_toggle_highlights,
                    "save_snapshot": self.config.hotkey_save_snapshot,
                }
                try:
                    self._hotkey_status = dict(self._hotkey_rebind(bindings))
                except Exception as exc:
                    logger.warning("Failed to rebind hotkeys: %s", exc)

            await self.broadcast_json(self.get_status_dict())
            return

        if cmd == "overlay_state":
            raw_payload = msg.get("payload")
            payload_dict = raw_payload if isinstance(raw_payload, Mapping) else msg
            try:
                from desktop.overlay import OverlayPayload

                payload = OverlayPayload.from_dict(dict(payload_dict))
            except Exception as exc:
                await self._send_error(ws, "invalid_overlay_payload", str(exc))
                return
            self._last_overlay_payload = payload
            self._overlay.update_payload(payload)
            return

        if cmd == "save_snapshot":
            raw_state = (
                msg.get("stateData")
                or msg.get("state_data")
                or msg.get("state")
                or msg.get("data")
                or {}
            )
            state_data: dict[str, Any] = dict(raw_state) if isinstance(raw_state, Mapping) else {}
            note = msg.get("note")
            if note:
                state_data["note"] = str(note)
            tag = _sanitize_tag(msg.get("tag") or note, default="snapshot")
            result = await self._save_snapshot_async(state_data, tag=tag)
            await self.broadcast_json(result)
            return

        if cmd == "open_snapshots_dir":
            if self._storage is not None:
                await asyncio.to_thread(self._storage.open_folder)
            return

        if cmd == "ping":
            await self._send_json(ws, {"type": "pong", "ts": int(time.time() * 1000)})
            return

        await self._send_error(ws, "unknown_command", f"Unsupported command: {cmd!r}")

    async def _save_snapshot_async(
        self, state_data: dict[str, Any], *, tag: str = "snapshot"
    ) -> dict[str, Any]:
        bgra = None
        if self._capture is not None:
            with contextlib.suppress(Exception):
                bgra = self._capture.get_latest_client_bgra()

        enriched = dict(state_data)
        enriched.setdefault("captureMeta", {})
        if isinstance(enriched["captureMeta"], Mapping):
            meta = dict(enriched["captureMeta"])
        else:
            meta = {}
        stats = self._capture_stats()
        meta.update(
            {
                "savedAtMs": int(time.time() * 1000),
                "backend": stats.get("backend", "idle"),
                "fps": stats.get("fps", self.config.fps),
                "window": _to_plain_dict(self._attached_window),
                "clientRect": _to_plain_dict(self._last_client_rect),
            }
        )
        enriched["captureMeta"] = meta

        try:
            res = await asyncio.to_thread(self._storage.save_snapshot, bgra, enriched, tag)
        except Exception as exc:
            logger.exception("Snapshot save failed")
            return {
                "type": "snapshot_saved",
                "ok": False,
                "pngPath": None,
                "jsonPath": None,
                "error": str(exc),
            }

        ok = bool(getattr(res, "ok", False))
        png_path = getattr(res, "png_path", None)
        json_path = getattr(res, "json_path", None)
        error = getattr(res, "error", None)

        if ok:
            with contextlib.suppress(Exception):
                self._overlay.show_toast("Snapshot saved!", duration_s=2.5)

        return {
            "type": "snapshot_saved",
            "ok": ok,
            "pngPath": str(png_path) if png_path else None,
            "jsonPath": str(json_path) if json_path else None,
            "error": str(error) if error else None,
        }

    async def _try_attach(self) -> bool:
        if not self._watching or self._attached_window is not None:
            return self._attached_window is not None
        if self._window_finder is None or self._capture is None:
            return False

        async with self._attach_lock:
            if not self._watching or self._attached_window is not None:
                return self._attached_window is not None

            try:
                win = await asyncio.to_thread(
                    self._window_finder,
                    self._preferred_hwnd,
                    self.config.target_process,
                )
            except Exception as exc:
                logger.debug("find_game_window error: %s", exc)
                return False

            if win is None:
                return False

            hwnd = int(getattr(win, "hwnd", 0))
            if hwnd <= 0:
                return False

            try:
                backend = await asyncio.to_thread(self._capture.start, hwnd, self.config.fps)
            except Exception as exc:
                logger.warning("Capture start failed for hwnd=%s: %s", hwnd, exc)
                return False

            self._attached_window = win
            self._last_client_rect = getattr(win, "client_rect", None)
            self._sync_overlay_rect_visibility()
            logger.info(
                "Attached capture (%s) to hwnd=%s (%s)",
                backend,
                hwnd,
                getattr(win, "title", ""),
            )
            return True

    def _detach_capture(self) -> None:
        if self._capture is not None:
            with contextlib.suppress(Exception):
                self._capture.stop()
        self._attached_window = None
        self._last_client_rect = None
        self._push_overlay_rect(0, 0, 0, 0, False)

    async def _watcher_loop(self) -> None:
        while self._running:
            try:
                if self._watching and self._attached_window is None:
                    attached = await self._try_attach()
                    if attached:
                        await self.broadcast_json(self.get_status_dict())
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("Watcher loop error: %s", exc)
            await asyncio.sleep(WATCHER_POLL_INTERVAL_S)

    async def _rect_tracker_loop(self) -> None:
        while self._running:
            try:
                if self._attached_window is None or self._rect_getter is None:
                    self._push_overlay_rect(0, 0, 0, 0, False)
                    await asyncio.sleep(RECT_IDLE_INTERVAL_S)
                    continue

                hwnd = int(getattr(self._attached_window, "hwnd", 0))
                rect = await asyncio.to_thread(self._rect_getter, hwnd)
                if rect is None or int(getattr(rect, "width", 0)) <= 0 or int(getattr(rect, "height", 0)) <= 0:
                    self._push_overlay_rect(0, 0, 0, 0, False)
                else:
                    self._last_client_rect = rect
                    if self.config.overlay_enabled:
                        self._push_overlay_rect(
                            int(rect.left),
                            int(rect.top),
                            int(rect.width),
                            int(rect.height),
                            True,
                        )
                    else:
                        self._push_overlay_rect(0, 0, 0, 0, False)

                await asyncio.sleep(RECT_TRACK_INTERVAL_S)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("Rect tracker error: %s", exc)
                await asyncio.sleep(RECT_IDLE_INTERVAL_S)

    def _on_capture_frame(self, packet: Any) -> None:
        """Thread-safe callback invoked by WindowCaptureEngine on each captured frame."""
        loop = self._loop
        if loop is None or not self._running or loop.is_closed():
            return
        with contextlib.suppress(RuntimeError):
            loop.call_soon_threadsafe(self._dispatch_frame_on_loop, packet)

    def _dispatch_frame_on_loop(self, packet: Any) -> None:
        if not self._running:
            return
        self._frames_received += 1
        client_rect = getattr(packet, "client_rect", None)
        if client_rect is not None:
            self._last_client_rect = client_rect

        if not self._clients:
            return

        prepared = packet.prepared
        header = {
            "type": "frame",
            "seq": int(getattr(packet, "seq", self._frames_received)),
            "width": int(prepared.width),
            "height": int(prepared.height),
            "frame": prepared.frame,
            "stitch": _to_plain_dict(prepared.stitch),
            "clientRect": _to_plain_dict(client_rect),
            "backend": str(getattr(packet, "backend", "wgc")),
            "captureMs": round(float(getattr(packet, "capture_ms", 0.0)), 2),
            "dirtyRois": list(getattr(packet, "dirty_rois", ())),
            "ts": int(getattr(packet, "ts_ms", int(time.time() * 1000))),
        }
        blob = pack_binary_frame(header, prepared.rgba)
        for session in list(self._clients.values()):
            if session.latest_frame is not None:
                self._frames_dropped += 1
            session.latest_frame = blob
            session.frame_event.set()

    def _on_capture_closed(self, reason: str) -> None:
        """Thread-safe callback invoked when the captured game window closes."""
        loop = self._loop
        if loop is None or not self._running or loop.is_closed():
            return
        with contextlib.suppress(RuntimeError):
            loop.call_soon_threadsafe(self._handle_capture_closed_on_loop, reason)

    def _handle_capture_closed_on_loop(self, reason: str) -> None:
        logger.info("Capture target closed: %s", reason)
        self._detach_capture()
        if self._running:
            asyncio.create_task(self.broadcast_json(self.get_status_dict()))

    def handle_hotkey(self, action: str) -> None:
        """Thread-safe entry point for GlobalHotkeyManager triggers."""
        loop = self._loop
        if loop is None or not self._running or loop.is_closed():
            return
        with contextlib.suppress(RuntimeError):
            loop.call_soon_threadsafe(self._schedule_hotkey_on_loop, str(action))

    def _schedule_hotkey_on_loop(self, action: str) -> None:
        if not self._running:
            return
        asyncio.create_task(self._handle_hotkey_async(action), name=f"scarlet-hotkey-{action}")

    async def _handle_hotkey_async(self, action: str) -> None:
        if action == "toggle_overlay":
            self.config = apply_patch(
                self.config, {"overlay_enabled": not self.config.overlay_enabled}
            )
            save_config(self.config, self.config_path)
            self._apply_overlay_settings()
            if self.config.overlay_enabled:
                with contextlib.suppress(Exception):
                    self._overlay.show_toast("Overlay ON", duration_s=1.8)
            await self.broadcast_json(
                {
                    "type": "hotkey",
                    "action": "toggle_overlay",
                    "overlayEnabled": self.config.overlay_enabled,
                    "highlightsOnly": self.config.highlights_only,
                    "config": to_frontend_dict(self.config, repo_root=self.repo_root),
                }
            )
            await self.broadcast_json(self.get_status_dict())
            return

        if action == "toggle_highlights":
            self.config = apply_patch(
                self.config, {"highlights_only": not self.config.highlights_only}
            )
            save_config(self.config, self.config_path)
            self._apply_overlay_settings()
            toast_msg = "Highlights Only" if self.config.highlights_only else "Full Overlay HUD"
            with contextlib.suppress(Exception):
                self._overlay.show_toast(toast_msg, duration_s=1.8)
            await self.broadcast_json(
                {
                    "type": "hotkey",
                    "action": "toggle_highlights",
                    "overlayEnabled": self.config.overlay_enabled,
                    "highlightsOnly": self.config.highlights_only,
                    "config": to_frontend_dict(self.config, repo_root=self.repo_root),
                }
            )
            await self.broadcast_json(self.get_status_dict())
            return

        if action == "save_snapshot":
            if self._clients:
                await self.broadcast_json({"type": "hotkey", "action": "save_snapshot"})
            else:
                minimal_state = {
                    "source": "hotkey_headless",
                    "ts": int(time.time() * 1000),
                }
                await self._save_snapshot_async(minimal_state, tag="hotkey")
            return

        logger.debug("Unhandled hotkey action: %s", action)
