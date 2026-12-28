"""Unit tests for desktop Win32 window helpers, ROI preparation/diffing, and capture engine."""

from __future__ import annotations

import threading
import time
from typing import Any
from unittest.mock import patch

import numpy as np
import pytest

from desktop.capture.engine import CapturedFramePacket, WindowCaptureEngine
from desktop.capture.roi import (
    ALL_ROIS,
    PreparedFrame,
    RoiChangeDetector,
    StitchMeta,
    prepare_vision_frame,
)
from desktop.win32_window import (
    GAME_PROCESS_HINTS,
    GAME_TITLE_HINTS,
    ClientRect,
    WindowInfo,
    compute_client_crop_offsets,
    enable_dpi_awareness,
    find_game_window,
    get_client_crop_offsets,
    list_capturable_windows,
    matches_game_hints,
)


# ---------------------------------------------------------------------------
# 1. Client-rect border cropping math
# ---------------------------------------------------------------------------


def test_crop_offsets_standard_windowed_chrome() -> None:
    # 1920x1080 client inside window with 8px side/bottom borders & 31px titlebar
    win_rect = (100, 50, 100 + 1936, 50 + 1119)
    cli_rect = ClientRect(left=108, top=81, width=1920, height=1080)
    assert compute_client_crop_offsets(win_rect, cli_rect, 1936, 1119) == (8, 31, 1920, 1080)


def test_crop_offsets_borderless_fullscreen_negative_monitor() -> None:
    # Left secondary monitor at x = -2560
    win_rect = (-2560, 0, 0, 1440)
    cli_rect = ClientRect(left=-2560, top=0, width=2560, height=1440)
    assert compute_client_crop_offsets(win_rect, cli_rect, 2560, 1440) == (0, 0, 2560, 1440)


def test_crop_offsets_negative_relative_offset_clamps_safely() -> None:
    # Client reports 8px left and 4px above DWM frame bounds
    win_rect = (20, 30, 1020, 630)
    cli_rect = ClientRect(left=12, top=26, width=1000, height=600)
    crop_x, crop_y, crop_w, crop_h = compute_client_crop_offsets(win_rect, cli_rect, 1000, 600)
    assert (crop_x, crop_y, crop_w, crop_h) == (0, 0, 992, 596)
    assert 0 <= crop_x <= 1000
    assert 0 <= crop_y <= 600
    assert crop_x + crop_w <= 1000
    assert crop_y + crop_h <= 600


def test_crop_offsets_hidpi_scaling_discrepancy() -> None:
    # Win32 logical 150% DPI window (1296x759, client 1280x720 at +8,+31),
    # while WGC texture arrives at physical 1944x1138 (~1.5x).
    win_rect = (0, 0, 1296, 759)
    cli_rect = ClientRect(left=8, top=31, width=1280, height=720)
    crop_x, crop_y, crop_w, crop_h = compute_client_crop_offsets(win_rect, cli_rect, 1944, 1138)
    assert crop_x == 12
    assert crop_y in (46, 47)
    assert crop_w == 1920
    assert crop_h == 1080


def test_crop_offsets_invalid_or_zero_frame() -> None:
    assert compute_client_crop_offsets(None, None, 1280, 720) == (0, 0, 1280, 720)
    assert compute_client_crop_offsets((0, 0, 100, 100), ClientRect(0, 0, 100, 100), 0, 0) == (
        0,
        0,
        0,
        0,
    )
    # Invalid HWND falls back cleanly to full frame
    assert get_client_crop_offsets(0, 800, 600) == (0, 0, 800, 600)


# ---------------------------------------------------------------------------
# 2. Frame preparation, ultrawide 3-strip stitching & BGRA -> RGBA fidelity
# ---------------------------------------------------------------------------


def test_prepare_vision_frame_1080p_lossless_bgra_to_rgba() -> None:
    h, w = 1080, 1920
    bgra = np.zeros((h, w, 4), dtype=np.uint8)
    # Distinct pixel in BGRA format with alpha=0 (typical GDI/PrintWindow quirk)
    bgra[:, :, 0] = 15   # B
    bgra[:, :, 1] = 120  # G
    bgra[:, :, 2] = 235  # R
    bgra[:, :, 3] = 0    # A (must become 255 in RGBA output)
    # Unique marker pixel
    bgra[500, 960] = [11, 22, 33, 44]

    prepared = prepare_vision_frame(bgra)
    assert isinstance(prepared, PreparedFrame)
    assert prepared.width == 1920
    assert prepared.height == 1080
    assert prepared.stitch.wide is False
    assert prepared.stitch.scale == pytest.approx(1.0)
    assert prepared.stitch.to_dict() == {
        "wide": False,
        "srcW": 1920,
        "srcH": 1080,
        "dstW": 1920,
        "dstH": 1080,
        "L": 540,
        "M": 1426,
        "R": 454,
        "scale": 1.0,
    }
    assert prepared.frame == {
        "k": 1080,
        "c": 960.0,
        "l": 0,
        "r": 1920,
        "y": 0,
        "full": True,
    }

    rgba = np.frombuffer(prepared.rgba, dtype=np.uint8).reshape((1080, 1920, 4))
    # Verify exact BGRA -> RGBA channel swap and alpha=255
    assert tuple(int(v) for v in rgba[0, 0]) == (235, 120, 15, 255)
    assert tuple(int(v) for v in rgba[500, 960]) == (33, 22, 11, 255)
    # raw_bgra remains lossless BGRA
    assert tuple(int(v) for v in prepared.raw_bgra[500, 960]) == (11, 22, 33, 44)


def test_prepare_vision_frame_4k_downscale_cap() -> None:
    bgra = np.full((2160, 3840, 4), [40, 80, 160, 255], dtype=np.uint8)
    prepared = prepare_vision_frame(bgra, max_height=1440)
    assert prepared.width == 2560
    assert prepared.height == 1440
    assert prepared.stitch.wide is False
    assert prepared.stitch.scale == pytest.approx(1440 / 2160)
    assert prepared.frame["k"] == 1440
    assert prepared.frame["c"] == pytest.approx(1280.0)
    assert prepared.frame["full"] is True


@pytest.mark.parametrize("src_w,src_h", [(3440, 1440), (5120, 1440)])
def test_prepare_vision_frame_ultrawide_3strip_stitch_lossless(src_w: int, src_h: int) -> None:
    bgra = np.zeros((src_h, src_w, 4), dtype=np.uint8)
    L = round(0.5 * src_h)    # 720
    M = round(1.32 * src_h)   # 1901
    R = round(0.42 * src_h)   # 605
    mid_x0 = round(src_w / 2.0 - M / 2.0)

    # Paint distinct solid BGR colors into left, center, and right target strips
    bgra[:, :L] = [200, 10, 20, 255]                    # Left  -> RGBA (20, 10, 200, 255)
    bgra[:, mid_x0 : mid_x0 + M] = [30, 210, 40, 255]   # Mid   -> RGBA (40, 210, 30, 255)
    bgra[:, src_w - R :] = [50, 60, 220, 255]           # Right -> RGBA (220, 60, 50, 255)

    prepared = prepare_vision_frame(bgra)
    assert prepared.stitch.wide is True
    assert prepared.stitch.src_w == src_w
    assert prepared.stitch.src_h == src_h
    assert prepared.stitch.L == L
    assert prepared.stitch.M == M
    assert prepared.stitch.R == R
    assert prepared.width == L + M + R
    assert prepared.height == src_h
    assert prepared.stitch.scale == pytest.approx(1.0)
    assert prepared.frame["c"] == pytest.approx(L + M / 2.0)
    assert prepared.frame["r"] == L + M + R

    rgba = np.frombuffer(prepared.rgba, dtype=np.uint8).reshape((prepared.height, prepared.width, 4))
    assert tuple(int(v) for v in rgba[100, L // 2]) == (20, 10, 200, 255)
    assert tuple(int(v) for v in rgba[100, L + M // 2]) == (40, 210, 30, 255)
    assert tuple(int(v) for v in rgba[100, L + M + R // 2]) == (220, 60, 50, 255)


def test_prepare_vision_frame_ultrawide_scaled_5120x2160() -> None:
    src_w, src_h = 5120, 2160
    bgra = np.zeros((src_h, src_w, 4), dtype=np.uint8)
    bgra[:, :1000] = [250, 0, 0, 255]       # Left blue -> RGBA (0, 0, 250, 255)
    bgra[:, 1500:3620] = [0, 250, 0, 255]   # Center green -> RGBA (0, 250, 0, 255)
    bgra[:, 4200:] = [0, 0, 250, 255]       # Right red -> RGBA (250, 0, 0, 255)

    prepared = prepare_vision_frame(bgra, max_height=1440)
    assert prepared.stitch.wide is True
    assert prepared.height == 1440
    assert prepared.width == prepared.stitch.L + prepared.stitch.M + prepared.stitch.R
    assert prepared.stitch.scale == pytest.approx(1440 / 2160)

    rgba = np.frombuffer(prepared.rgba, dtype=np.uint8).reshape((prepared.height, prepared.width, 4))
    L, M, R = prepared.stitch.L, prepared.stitch.M, prepared.stitch.R
    assert tuple(int(v) for v in rgba[720, L // 2]) == (0, 0, 250, 255)
    assert tuple(int(v) for v in rgba[720, L + M // 2]) == (0, 250, 0, 255)
    assert tuple(int(v) for v in rgba[720, L + M + R // 2]) == (250, 0, 0, 255)


# ---------------------------------------------------------------------------
# 3. RoiChangeDetector accuracy & <2ms 1080p performance
# ---------------------------------------------------------------------------


def test_roi_change_detector_accuracy_and_noise_immunity() -> None:
    detector = RoiChangeDetector()
    base = np.full((1080, 1920, 4), [30, 35, 45, 255], dtype=np.uint8)

    # First frame always marks all ROIs
    assert detector.check(base) == list(ALL_ROIS)
    # Identical frame emits nothing
    assert detector.check(base) == []

    # Micro-noise (±1 LSB) should NOT spam triggers
    rng = np.random.default_rng(42)
    noisy = np.clip(base.astype(np.int16) + rng.integers(-1, 2, size=base.shape), 0, 255).astype(
        np.uint8
    )
    assert detector.check(noisy) == []

    # Small single digit tick in top-right HUD score box
    hud_frame = base.copy()
    hud_frame[145:172, 1620:1665, :3] = [245, 240, 230]
    dirty_hud = detector.check(hud_frame)
    assert "hud" in dirty_hud
    assert "hand" not in dirty_hud
    assert "shop" not in dirty_hud

    # Raised card in hand band (y: 0.74..0.91 -> cleanly below shop band 0.22..0.72)
    hand_frame = hud_frame.copy()
    hand_frame[800:980, 880:980, :3] = [240, 220, 180]
    dirty_hand = detector.check(hand_frame)
    assert "hand" in dirty_hand
    assert "shop" not in dirty_hand

    # Shop card update in center shop region
    shop_frame = hand_frame.copy()
    shop_frame[320:480, 720:920, :3] = [220, 180, 90]
    dirty_shop = detector.check(shop_frame)
    assert "shop" in dirty_shop

    # Informant update in left sidebar
    sb_frame = shop_frame.copy()
    sb_frame[250:340, 40:260, :3] = [180, 120, 240]
    dirty_sb = detector.check(sb_frame)
    assert "sidebar" in dirty_sb

    # Force always returns all ROIs
    assert detector.check(sb_frame, force=True) == list(ALL_ROIS)


def test_roi_change_detector_speed_under_2ms_on_1080p() -> None:
    detector = RoiChangeDetector()
    frame = np.full((1080, 1920, 4), [25, 30, 38, 255], dtype=np.uint8)
    # Warm up
    detector.check(frame)

    iterations = 50
    t0 = time.perf_counter()
    for _ in range(iterations):
        detector.check(frame)
    avg_ms = ((time.perf_counter() - t0) * 1000.0) / iterations
    assert avg_ms < 2.0, f"RoiChangeDetector took {avg_ms:.3f} ms/frame (budget < 2.0 ms)"


# ---------------------------------------------------------------------------
# 4. Window candidate matching & Win32 helpers
# ---------------------------------------------------------------------------


def test_enable_dpi_awareness_and_hints() -> None:
    enable_dpi_awareness()

    assert "silverpalace" in GAME_PROCESS_HINTS
    assert "silver palace" in GAME_TITLE_HINTS
    assert "scarlet gambit" in GAME_TITLE_HINTS

    assert matches_game_hints("Silver Palace", "SilverPalace-Win64-Shipping.exe") is True
    assert matches_game_hints("Scarlet Gambit", "game.exe") is True
    assert matches_game_hints("Notepad", "notepad.exe") is False
    # Companion UI itself is excluded from default auto-matching
    assert matches_game_hints("Scarlet Gambit Helper", "msedge.exe") is False
    # Explicit hint still matches if requested
    assert matches_game_hints("Custom Game", "mygame.exe", extra_hints=("mygame",)) is True


def test_find_game_window_priority_and_serialization() -> None:
    w_other = WindowInfo(
        hwnd=101,
        title="Notepad",
        process="notepad.exe",
        pid=1001,
        client_rect=ClientRect(0, 0, 800, 600),
        is_minimized=False,
        is_game_candidate=False,
    )
    w_game = WindowInfo(
        hwnd=202,
        title="Silver Palace",
        process="SilverPalace.exe",
        pid=2002,
        client_rect=ClientRect(10, 20, 1920, 1080),
        is_minimized=False,
        is_game_candidate=True,
    )
    w_custom = WindowInfo(
        hwnd=303,
        title="Test Harness Window",
        process="harness.exe",
        pid=3003,
        client_rect=ClientRect(0, 0, 1280, 720),
        is_minimized=False,
        is_game_candidate=True,
    )

    assert w_game.to_dict() == {
        "hwnd": 202,
        "title": "Silver Palace",
        "process": "SilverPalace.exe",
        "pid": 2002,
        "clientRect": {"left": 10, "top": 20, "width": 1920, "height": 1080},
        "isMinimized": False,
        "isGameCandidate": True,
    }

    with patch("desktop.win32_window.list_capturable_windows", return_value=[w_game, w_custom, w_other]):
        # Preferred HWND wins even if not a game candidate
        assert find_game_window(preferred_hwnd=101) == w_other
        # Custom process hint wins over generic candidate
        assert find_game_window(process_hint="harness") == w_custom
        # Default finds Silver Palace candidate
        assert find_game_window() == w_game

    with patch("desktop.win32_window.list_capturable_windows", return_value=[w_other]):
        assert find_game_window() is None

    # Smoke-test real Win32 enumeration never crashes
    real_windows = list_capturable_windows()
    assert isinstance(real_windows, list)


# ---------------------------------------------------------------------------
# 5. WindowCaptureEngine WGC primary & PrintWindow fallback lifecycle
# ---------------------------------------------------------------------------


def test_capture_engine_wgc_lifecycle_and_cropping() -> None:
    packets: list[CapturedFramePacket] = []
    closed_reasons: list[str] = []

    class _FakeControl:
        def __init__(self) -> None:
            self.stopped = False

        def stop(self) -> None:
            self.stopped = True

    class _FakeFrame:
        def __init__(self, arr: np.ndarray) -> None:
            self.frame_buffer = arr
            self.height, self.width = arr.shape[:2]

    created_instances: list[Any] = []

    class _FakeWGC:
        def __init__(self, **kwargs: Any) -> None:
            self.kwargs = kwargs
            self.frame_handler: Any = None
            self.closed_handler: Any = None
            self.control = _FakeControl()
            created_instances.append(self)

        def event(self, fn: Any) -> Any:
            if fn.__name__ == "on_frame_arrived":
                self.frame_handler = fn
            elif fn.__name__ == "on_closed":
                self.closed_handler = fn
            return fn

        def start_free_threaded(self) -> _FakeControl:
            return self.control

    engine = WindowCaptureEngine(on_frame=packets.append, on_closed=closed_reasons.append)

    with (
        patch("desktop.capture.engine.WindowsCapture", _FakeWGC),
        patch(
            "desktop.capture.engine.get_client_rect_screen",
            return_value=ClientRect(108, 81, 640, 360),
        ),
        patch(
            "desktop.capture.engine.get_client_crop_offsets",
            return_value=(8, 31, 640, 360),
        ),
    ):
        backend = engine.start(hwnd=4242, fps=10.0)
        assert backend == "wgc"
        assert engine.stats()["attached"] is True
        assert engine.stats()["backend"] == "wgc"
        assert engine.stats()["hwnd"] == 4242

        wgc_inst = created_instances[0]
        assert wgc_inst.kwargs["window_hwnd"] == 4242
        assert wgc_inst.kwargs["cursor_capture"] is False
        assert wgc_inst.kwargs["draw_border"] is False

        # Build a framed window image (656x399) with distinct client pixels inside (8, 31, 640, 360)
        full_bgra = np.zeros((399, 656, 4), dtype=np.uint8)
        full_bgra[31 : 31 + 360, 8 : 8 + 640] = [10, 50, 200, 255]

        class _DummyInternalCtrl:
            def stop(self) -> None:
                pass

        # Frame 1 emits immediately
        wgc_inst.frame_handler(_FakeFrame(full_bgra), _DummyInternalCtrl())
        assert len(packets) == 1
        pkt = packets[0]
        assert pkt.seq == 1
        assert pkt.backend == "wgc"
        assert pkt.prepared.width == 640
        assert pkt.prepared.height == 360
        assert pkt.dirty_rois == list(ALL_ROIS)
        latest = engine.get_latest_client_bgra()
        assert latest is not None
        assert latest.shape == (360, 640, 4)
        assert tuple(int(v) for v in latest[0, 0]) == (10, 50, 200, 255)

        # Unchanged frame right after is suppressed
        engine.set_fps(60.0)
        time.sleep(0.02)
        wgc_inst.frame_handler(_FakeFrame(full_bgra), _DummyInternalCtrl())
        assert len(packets) == 1

        # request_force_frame forces emission even when unchanged
        engine.request_force_frame()
        wgc_inst.frame_handler(_FakeFrame(full_bgra), _DummyInternalCtrl())
        assert len(packets) == 2

        # Unexpected backend close triggers on_closed
        wgc_inst.closed_handler()
        assert closed_reasons == ["window_closed"]
        assert engine.stats()["attached"] is False

        # Explicit stop is idempotent and cleans up control
        engine.stop()
        assert engine.stats()["attached"] is False


def test_capture_engine_printwindow_fallback_and_close() -> None:
    packets: list[CapturedFramePacket] = []
    got_frame = threading.Event()
    got_closed = threading.Event()
    closed_reasons: list[str] = []

    def _on_frame(pkt: CapturedFramePacket) -> None:
        packets.append(pkt)
        got_frame.set()

    def _on_closed(reason: str) -> None:
        closed_reasons.append(reason)
        got_closed.set()

    alive = {"flag": True}
    sample_bgra = np.full((360, 640, 4), [20, 40, 60, 0], dtype=np.uint8)

    def _failing_wgc(**_kwargs: Any) -> Any:
        raise RuntimeError("WGC unavailable for test window")

    engine = WindowCaptureEngine(on_frame=_on_frame, on_closed=_on_closed)

    with (
        patch("desktop.capture.engine.WindowsCapture", side_effect=_failing_wgc),
        patch("desktop.capture.engine.is_window_alive", side_effect=lambda _h: alive["flag"]),
        patch("desktop.capture.engine.capture_window_printwindow", return_value=sample_bgra),
        patch(
            "desktop.capture.engine.get_client_rect_screen",
            return_value=ClientRect(0, 0, 640, 360),
        ),
        patch("desktop.capture.engine.get_client_crop_offsets", return_value=(0, 0, 640, 360)),
    ):
        backend = engine.start(hwnd=7777, fps=30.0)
        assert backend == "printwindow"
        assert got_frame.wait(timeout=2.0), "Expected fallback PrintWindow frame"
        assert packets[0].backend == "printwindow"
        assert packets[0].prepared.width == 640
        assert packets[0].prepared.height == 360

        # Simulate target window closing -> engine invokes on_closed cleanly
        alive["flag"] = False
        assert got_closed.wait(timeout=2.0), "Expected on_closed when window disappears"
        assert closed_reasons == ["window_closed"]

        engine.stop()
        assert engine.stats()["attached"] is False
