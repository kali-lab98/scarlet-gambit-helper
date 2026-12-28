"""Tests for desktop.config, desktop.server (HTTP + WS bridge), and desktop.main helpers."""

from __future__ import annotations

import asyncio
import json
import struct
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from websockets.asyncio.client import connect as ws_connect

from desktop.config import (
    DesktopConfig,
    apply_patch,
    load_config,
    resolve_snapshots_dir,
    save_config,
    to_frontend_dict,
    to_overlay_settings,
)
from desktop.server import (
    DesktopBridgeServer,
    NullOverlay,
    pack_binary_frame,
    unpack_binary_frame,
)


# ---------------------------------------------------------------------------
# Lightweight mocks for headless server tests
# ---------------------------------------------------------------------------


@dataclass
class _MockClientRect:
    left: int = 100
    top: int = 50
    width: int = 1280
    height: int = 720

    def to_dict(self) -> dict[str, int]:
        return {
            "left": self.left,
            "top": self.top,
            "width": self.width,
            "height": self.height,
        }


@dataclass
class _MockWindowInfo:
    hwnd: int = 424242
    title: str = "Silver Palace"
    process: str = "SilverPalace.exe"
    pid: int = 9001
    client_rect: _MockClientRect = None  # type: ignore[assignment]
    is_minimized: bool = False
    is_game_candidate: bool = True

    def __post_init__(self) -> None:
        if self.client_rect is None:
            self.client_rect = _MockClientRect()

    def to_dict(self) -> dict[str, Any]:
        return {
            "hwnd": self.hwnd,
            "title": self.title,
            "process": self.process,
            "pid": self.pid,
            "clientRect": self.client_rect.to_dict(),
            "isMinimized": self.is_minimized,
            "isGameCandidate": self.is_game_candidate,
        }


@dataclass
class _MockStitchMeta:
    wide: bool = False
    src_w: int = 4
    src_h: int = 4
    dst_w: int = 4
    dst_h: int = 4
    L: int = 0
    M: int = 4
    R: int = 0
    scale: float = 1.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "wide": self.wide,
            "srcW": self.src_w,
            "srcH": self.src_h,
            "dstW": self.dst_w,
            "dstH": self.dst_h,
            "L": self.L,
            "M": self.M,
            "R": self.R,
            "scale": self.scale,
        }


@dataclass
class _MockPreparedFrame:
    rgba: bytes
    width: int
    height: int
    frame: dict[str, Any]
    stitch: _MockStitchMeta
    raw_bgra: np.ndarray


@dataclass
class _MockPacket:
    seq: int
    ts_ms: int
    backend: str
    prepared: _MockPreparedFrame
    client_rect: _MockClientRect
    capture_ms: float
    dirty_rois: list[str]


class _MockCaptureEngine:
    def __init__(self) -> None:
        self.started_hwnd: int | None = None
        self.fps: float = 10.0
        self.attached: bool = False
        self.force_count: int = 0
        self.stop_count: int = 0
        self.latest_bgra: np.ndarray = np.full((8, 8, 4), 200, dtype=np.uint8)

    def start(self, hwnd: int, fps: float = 10.0) -> str:
        self.started_hwnd = hwnd
        self.fps = fps
        self.attached = True
        return "wgc"

    def stop(self) -> None:
        self.attached = False
        self.stop_count += 1

    def set_fps(self, fps: float) -> None:
        self.fps = fps

    def request_force_frame(self) -> None:
        self.force_count += 1

    def get_latest_client_bgra(self) -> np.ndarray | None:
        return self.latest_bgra.copy()

    def stats(self) -> dict[str, Any]:
        return {
            "backend": "wgc" if self.attached else "idle",
            "fps": self.fps,
            "captureMs": 1.25,
            "attached": self.attached,
            "hwnd": self.started_hwnd,
        }


_NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _http_get(url: str) -> tuple[int, dict[str, str], bytes]:
    try:
        with _NO_PROXY_OPENER.open(url, timeout=5) as resp:
            headers = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, headers, resp.read()
    except urllib.error.HTTPError as err:
        headers = {k.lower(): v for k, v in err.headers.items()}
        return err.code, headers, err.read()


# ---------------------------------------------------------------------------
# 1. DesktopConfig tests
# ---------------------------------------------------------------------------


def test_config_defaults_and_clamping() -> None:
    cfg = DesktopConfig(fps=99.0, overlay_opacity=0.05, hud_corner="invalid-corner", port=-5)
    assert cfg.fps == 15.0
    assert cfg.overlay_opacity == 0.25
    assert cfg.hud_corner == "top-center"
    assert cfg.port == 17845

    cfg_low = DesktopConfig(fps=0.5, overlay_opacity=2.5, hud_corner="bottom-center", port=0)
    assert cfg_low.fps == 2.0
    assert cfg_low.overlay_opacity == 1.0
    assert cfg_low.hud_corner == "bottom-center"
    assert cfg_low.port == 0


def test_config_load_save_and_camelcase_patch(tmp_path: Path) -> None:
    cfg_path = tmp_path / "config.local.json"
    # Missing file falls back cleanly to defaults
    default_cfg = load_config(cfg_path)
    assert default_cfg.port == 17845
    assert default_cfg.target_process == "Silver Palace"

    patched = apply_patch(
        default_cfg,
        {
            "fps": 12.5,
            "targetProcess": "Scarlet Gambit Test",
            "autoAttach": False,
            "overlayEnabled": False,
            "showHud": False,
            "showCardHighlights": True,
            "showShopHighlights": False,
            "highlightsOnly": True,
            "hudCorner": "top-right",
            "overlayOpacity": 0.78,
            "hotkeyToggleOverlay": "Alt+O",
            "hotkeyToggleHighlights": "Alt+X",
            "hotkeySaveSnapshot": "F9",
            "snapshotsDir": str(tmp_path / "my_snaps"),
        },
    )
    assert patched.fps == 12.5
    assert patched.target_process == "Scarlet Gambit Test"
    assert patched.auto_attach is False
    assert patched.overlay_enabled is False
    assert patched.show_hud is False
    assert patched.show_shop_highlights is False
    assert patched.highlights_only is True
    assert patched.hud_corner == "top-right"
    assert patched.overlay_opacity == 0.78
    assert patched.hotkey_toggle_overlay == "Alt+O"
    assert patched.hotkey_toggle_highlights == "Alt+X"
    assert patched.hotkey_save_snapshot == "F9"

    save_config(patched, cfg_path)
    reloaded = load_config(cfg_path)
    assert reloaded == patched

    fe = to_frontend_dict(reloaded)
    assert fe["targetProcess"] == "Scarlet Gambit Test"
    assert fe["overlayEnabled"] is False
    assert fe["highlightsOnly"] is True
    assert fe["hudCorner"] == "top-right"
    assert fe["overlayOpacity"] == 0.78
    assert fe["hotkeySaveSnapshot"] == "F9"
    assert Path(fe["snapshotsDir"]) == (tmp_path / "my_snaps").resolve()

    # Corrupt JSON falls back safely to defaults
    cfg_path.write_text("{not-json", encoding="utf-8")
    assert load_config(cfg_path) == DesktopConfig()


def test_config_to_overlay_settings_and_snapshots_dir(tmp_path: Path) -> None:
    cfg = DesktopConfig(
        overlay_enabled=False,
        show_hud=True,
        show_card_highlights=False,
        show_shop_highlights=True,
        highlights_only=True,
        hud_corner="top-left",
        overlay_opacity=0.65,
    )
    settings = to_overlay_settings(cfg)
    assert settings.enabled is False
    assert settings.show_hud is True
    assert settings.show_card_highlights is False
    assert settings.show_shop_highlights is True
    assert settings.highlights_only is True
    assert settings.hud_corner == "top-left"
    assert settings.opacity == pytest.approx(0.65)
    assert resolve_snapshots_dir(cfg, repo_root=tmp_path) == (tmp_path / "snapshots").resolve()


# ---------------------------------------------------------------------------
# 2. Binary frame packing roundtrip tests
# ---------------------------------------------------------------------------


def test_pack_and_unpack_binary_frame_roundtrip() -> None:
    header = {
        "type": "frame",
        "seq": 7,
        "width": 2,
        "height": 2,
        "backend": "wgc",
        "dirtyRois": ["hand", "hud"],
        "captureMs": 1.42,
    }
    rgba = bytes([255, 0, 128, 255] * 4)
    blob = pack_binary_frame(header, rgba)

    (hdr_len,) = struct.unpack("<I", blob[:4])
    assert hdr_len == len(blob) - 4 - len(rgba)

    decoded_header, decoded_rgba = unpack_binary_frame(blob)
    assert decoded_header == header
    assert decoded_rgba == rgba

    with pytest.raises(ValueError):
        unpack_binary_frame(b"\x01\x02")
    with pytest.raises(ValueError):
        unpack_binary_frame(struct.pack("<I", 500) + b"{}")


# ---------------------------------------------------------------------------
# 3. Live HTTP + WebSocket DesktopBridgeServer tests
# ---------------------------------------------------------------------------


def test_bridge_server_http_and_ws_roundtrips(tmp_path: Path) -> None:
    async def _run() -> None:
        from desktop.overlay.storage import SnapshotStorage

        repo = tmp_path / "repo"
        (repo / "dist").mkdir(parents=True)
        (repo / "dist" / "index.html").write_text(
            "<!doctype html><html><body>Scarlet Dist Bundle</body></html>",
            encoding="utf-8",
        )
        (repo / "Scarlet Gambit Helper.html").write_text(
            "<!doctype html><html><body>Scarlet Standalone Fallback</body></html>",
            encoding="utf-8",
        )

        cfg_path = tmp_path / "config.local.json"
        snaps_dir = tmp_path / "snaps"
        cfg = DesktopConfig(port=0, auto_attach=False, snapshots_dir=str(snaps_dir))
        overlay = NullOverlay()
        capture = _MockCaptureEngine()
        storage = SnapshotStorage(snaps_dir)
        mock_win = _MockWindowInfo()

        server = DesktopBridgeServer(
            config=cfg,
            config_path=cfg_path,
            repo_root=repo,
            port=0,
            overlay=overlay,
            capture_engine=capture,
            storage=storage,
            window_finder=lambda preferred_hwnd=None, process_hint="": mock_win,
            window_lister=lambda extra_hints=(): [mock_win],
            rect_getter=lambda hwnd: mock_win.client_rect,
            auto_start_watch=False,
        )

        port = await server.start()
        try:
            assert port > 0
            assert server.bound_port == port

            # 1. HTTP `/` serves dist/index.html
            status, headers, body = await asyncio.to_thread(
                _http_get, f"http://127.0.0.1:{port}/?desktop=1"
            )
            assert status == 200
            assert "text/html" in headers.get("content-type", "")
            assert b"Scarlet Dist Bundle" in body

            # Fallback to standalone HTML when dist/index.html is removed
            (repo / "dist" / "index.html").unlink()
            status2, _, body2 = await asyncio.to_thread(_http_get, f"http://127.0.0.1:{port}/")
            assert status2 == 200
            assert b"Scarlet Standalone Fallback" in body2

            # 2. HTTP `/health`
            h_status, h_headers, h_body = await asyncio.to_thread(
                _http_get, f"http://127.0.0.1:{port}/health"
            )
            assert h_status == 200
            assert "application/json" in h_headers.get("content-type", "")
            health = json.loads(h_body.decode("utf-8"))
            assert health["ok"] is True
            assert health["port"] == port
            assert health["watching"] is False

            # Unknown path -> 404
            nf_status, _, _ = await asyncio.to_thread(
                _http_get, f"http://127.0.0.1:{port}/does-not-exist"
            )
            assert nf_status == 404

            # 3. WebSocket `/ws` roundtrips
            async with ws_connect(f"ws://127.0.0.1:{port}/ws", proxy=None) as ws:
                hello = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
                assert hello["type"] == "hello"
                assert hello["port"] == port
                assert hello["config"]["targetProcess"] == "Silver Palace"
                assert len(hello["windows"]) == 1
                assert hello["windows"][0]["hwnd"] == mock_win.hwnd

                # list_windows
                await ws.send(json.dumps({"type": "list_windows"}))
                win_msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
                assert win_msg["type"] == "windows"
                assert win_msg["windows"][0]["title"] == "Silver Palace"

                # update_config (camelCase patch)
                await ws.send(
                    json.dumps(
                        {
                            "type": "update_config",
                            "patch": {
                                "fps": 14,
                                "hudCorner": "bottom-center",
                                "overlayOpacity": 0.8,
                                "highlightsOnly": True,
                            },
                        }
                    )
                )
                status_msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
                assert status_msg["type"] == "status"
                assert status_msg["config"]["fps"] == 14.0
                assert status_msg["config"]["hudCorner"] == "bottom-center"
                assert status_msg["highlightsOnly"] is True
                assert capture.fps == 14.0
                assert overlay.last_settings is not None
                assert overlay.last_settings.highlights_only is True
                assert load_config(cfg_path).hud_corner == "bottom-center"

                # overlay_state (camelCase payload)
                await ws.send(
                    json.dumps(
                        {
                            "type": "overlay_state",
                            "payload": {
                                "visible": True,
                                "phase": "hand",
                                "hud": {
                                    "action": "play",
                                    "headline": "PLAY Flush · 4,200",
                                    "subline": "Round 3 · 96% win",
                                },
                                "cards": [
                                    {
                                        "x": 0.2,
                                        "y": 0.7,
                                        "w": 0.08,
                                        "h": 0.18,
                                        "role": "play",
                                        "badge": "PLAY #1",
                                        "subBadge": "×2!",
                                        "sure": True,
                                    }
                                ],
                                "shopSlots": [],
                            },
                        }
                    )
                )
                # Send ping after overlay_state to synchronize completion
                await ws.send(json.dumps({"type": "ping"}))
                pong = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
                assert pong["type"] == "pong"
                assert overlay.last_payload is not None
                assert overlay.last_payload.phase == "hand"
                assert overlay.last_payload.cards[0].sub_badge == "×2!"

                # start_watch -> attaches mocked window and streams binary frame
                await ws.send(json.dumps({"type": "start_watch", "hwnd": mock_win.hwnd, "fps": 10}))
                watch_status = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
                assert watch_status["type"] == "status"
                assert watch_status["watching"] is True
                assert watch_status["attached"] is True
                assert watch_status["hwnd"] == mock_win.hwnd
                assert watch_status["windowTitle"] == "Silver Palace"
                assert watch_status["process"] == "SilverPalace.exe"
                assert capture.started_hwnd == mock_win.hwnd

                rgba_pixels = bytes([10, 20, 30, 255] * 16)
                packet = _MockPacket(
                    seq=1,
                    ts_ms=1700000000000,
                    backend="wgc",
                    prepared=_MockPreparedFrame(
                        rgba=rgba_pixels,
                        width=4,
                        height=4,
                        frame={"k": 4, "c": 2, "l": 0, "r": 4, "y": 0, "full": True},
                        stitch=_MockStitchMeta(),
                        raw_bgra=capture.latest_bgra,
                    ),
                    client_rect=mock_win.client_rect,
                    capture_ms=1.1,
                    dirty_rois=["hand"],
                )
                server._on_capture_frame(packet)
                raw_bin = await asyncio.wait_for(ws.recv(), timeout=3)
                assert isinstance(raw_bin, bytes)
                hdr, payload_rgba = unpack_binary_frame(raw_bin)
                assert hdr["type"] == "frame"
                assert hdr["width"] == 4
                assert hdr["height"] == 4
                assert hdr["backend"] == "wgc"
                assert hdr["dirtyRois"] == ["hand"]
                assert payload_rgba == rgba_pixels

                # force_frame
                await ws.send(json.dumps({"type": "force_frame"}))

                # save_snapshot
                await ws.send(
                    json.dumps(
                        {
                            "type": "save_snapshot",
                            "note": "test run",
                            "stateData": {"round": 4, "score": 1200},
                        }
                    )
                )
                snap_msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
                assert snap_msg["type"] == "snapshot_saved"
                assert snap_msg["ok"] is True
                assert snap_msg["pngPath"] and Path(snap_msg["pngPath"]).is_file()
                assert snap_msg["jsonPath"] and Path(snap_msg["jsonPath"]).is_file()
                assert any("Snapshot saved!" in t[0] for t in overlay.toasts)
                assert capture.force_count >= 1

                # Global hotkeys (toggle_overlay + save_snapshot with connected client)
                server.handle_hotkey("toggle_overlay")
                hk_msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
                hk_status = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
                assert hk_msg["type"] == "hotkey"
                assert hk_msg["action"] == "toggle_overlay"
                assert hk_msg["overlayEnabled"] is False
                assert hk_status["type"] == "status"
                assert hk_status["overlayEnabled"] is False

                server.handle_hotkey("save_snapshot")
                hk_snap = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
                assert hk_snap == {"type": "hotkey", "action": "save_snapshot"}

                # stop_watch
                await ws.send(json.dumps({"type": "stop_watch"}))
                stop_status = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
                assert stop_status["watching"] is False
                assert stop_status["attached"] is False
                assert capture.stop_count >= 1
                assert overlay.target_rect is not None
                assert overlay.target_rect[4] is False

            # Headless hotkey save_snapshot (0 clients connected) writes directly to disk
            await asyncio.sleep(0.05)
            before_files = set(snaps_dir.glob("*.json"))
            server.handle_hotkey("save_snapshot")
            for _ in range(40):
                after_files = set(snaps_dir.glob("*.json"))
                if len(after_files) > len(before_files):
                    break
                await asyncio.sleep(0.05)
            assert len(set(snaps_dir.glob("*.json"))) == len(before_files) + 1
        finally:
            await server.stop()

    asyncio.run(_run())


def test_main_helpers() -> None:
    from desktop.main import build_companion_url, parse_args

    assert build_companion_url(17845) == "http://127.0.0.1:17845/?desktop=1"
    dev_built = build_companion_url(17845, "http://localhost:5173/?foo=bar")
    assert dev_built.startswith("http://localhost:5173/?")
    assert "foo=bar" in dev_built
    assert "desktop=1" in dev_built
    assert "ws=ws%3A%2F%2F127.0.0.1%3A17845%2Fws" in dev_built
    args = parse_args(["--port", "19000", "--no-browser", "--no-overlay"])
    assert args.port == 19000
    assert args.no_browser is True
    assert args.no_overlay is True
