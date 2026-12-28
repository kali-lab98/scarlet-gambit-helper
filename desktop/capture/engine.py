"""Windows Graphics Capture (WGC) engine with automatic PrintWindow fallback."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
from dataclasses import dataclass
import threading
import time
from typing import Any, Callable

import numpy as np
from windows_capture import CaptureControl, Frame, InternalCaptureControl, WindowsCapture

from desktop.capture.roi import PreparedFrame, RoiChangeDetector, prepare_vision_frame
from desktop.win32_window import (
    ClientRect,
    get_client_crop_offsets,
    get_client_rect_screen,
    get_window_frame_bounds,
    is_window_alive,
)

# Win32 GDI / PrintWindow constants
PW_RENDERFULLCONTENT = 2
DIB_RGB_COLORS = 0
BI_RGB = 0
SRCCOPY = 0x00CC0020


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", ctypes.c_long),
        ("biHeight", ctypes.c_long),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", ctypes.c_long),
        ("biYPelsPerMeter", ctypes.c_long),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class _BITMAPINFO(ctypes.Structure):
    _fields_ = [
        ("bmiHeader", _BITMAPINFOHEADER),
        ("bmiColors", wintypes.DWORD * 3),
    ]


_user32 = ctypes.windll.user32
_gdi32 = ctypes.windll.gdi32

_user32.GetWindowDC.argtypes = [wintypes.HWND]
_user32.GetWindowDC.restype = wintypes.HDC

_user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
_user32.ReleaseDC.restype = ctypes.c_int

_user32.PrintWindow.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
_user32.PrintWindow.restype = wintypes.BOOL

_gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
_gdi32.CreateCompatibleDC.restype = wintypes.HDC

_gdi32.DeleteDC.argtypes = [wintypes.HDC]
_gdi32.DeleteDC.restype = wintypes.BOOL

_gdi32.CreateDIBSection.argtypes = [
    wintypes.HDC,
    ctypes.POINTER(_BITMAPINFO),
    wintypes.UINT,
    ctypes.POINTER(ctypes.c_void_p),
    wintypes.HANDLE,
    wintypes.DWORD,
]
_gdi32.CreateDIBSection.restype = wintypes.HBITMAP

_gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
_gdi32.SelectObject.restype = wintypes.HGDIOBJ

_gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
_gdi32.DeleteObject.restype = wintypes.BOOL

_gdi32.BitBlt.argtypes = [
    wintypes.HDC,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.HDC,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.DWORD,
]
_gdi32.BitBlt.restype = wintypes.BOOL


def capture_window_printwindow(hwnd: int) -> np.ndarray | None:
    """Capture ``hwnd`` via Win32 ``PrintWindow(PW_RENDERFULLCONTENT)`` as BGRA uint8."""
    bounds = get_window_frame_bounds(hwnd)
    if bounds is None:
        return None
    left, top, right, bottom = bounds
    width = right - left
    height = bottom - top
    if width <= 0 or height <= 0:
        return None

    wnd_dc = _user32.GetWindowDC(hwnd)
    if not wnd_dc:
        return None

    mem_dc = None
    hbmp = None
    old_obj = None
    try:
        mem_dc = _gdi32.CreateCompatibleDC(wnd_dc)
        if not mem_dc:
            return None

        bmi = _BITMAPINFO()
        bmi.bmiHeader.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth = width
        # Negative height produces a top-down DIB matching NumPy row order.
        bmi.bmiHeader.biHeight = -height
        bmi.bmiHeader.biPlanes = 1
        bmi.bmiHeader.biBitCount = 32
        bmi.bmiHeader.biCompression = BI_RGB

        bits_ptr = ctypes.c_void_p()
        hbmp = _gdi32.CreateDIBSection(
            mem_dc,
            ctypes.byref(bmi),
            DIB_RGB_COLORS,
            ctypes.byref(bits_ptr),
            None,
            0,
        )
        if not hbmp or not bits_ptr.value:
            return None

        old_obj = _gdi32.SelectObject(mem_dc, hbmp)

        ok = bool(_user32.PrintWindow(hwnd, mem_dc, PW_RENDERFULLCONTENT))
        if not ok:
            ok = bool(
                _gdi32.BitBlt(mem_dc, 0, 0, width, height, wnd_dc, 0, 0, SRCCOPY)
            )
        if not ok:
            return None

        nbytes = width * height * 4
        buf = (ctypes.c_ubyte * nbytes)()
        ctypes.memmove(buf, bits_ptr.value, nbytes)
        return np.frombuffer(buf, dtype=np.uint8).reshape((height, width, 4)).copy()
    finally:
        if mem_dc and old_obj:
            _gdi32.SelectObject(mem_dc, old_obj)
        if hbmp:
            _gdi32.DeleteObject(hbmp)
        if mem_dc:
            _gdi32.DeleteDC(mem_dc)
        _user32.ReleaseDC(hwnd, wnd_dc)


@dataclass
class CapturedFramePacket:
    """Captured, cropped, stitched, and ROI-diffed frame emitted to subscribers."""

    seq: int
    ts_ms: int
    backend: str
    prepared: PreparedFrame
    client_rect: ClientRect
    capture_ms: float
    dirty_rois: list[str]


class WindowCaptureEngine:
    """High-speed lossless window capture engine with WGC primary + PrintWindow fallback."""

    HEARTBEAT_INTERVAL_S: float = 2.0

    def __init__(
        self,
        on_frame: Callable[[CapturedFramePacket], None],
        on_closed: Callable[[str], None] | None = None,
    ) -> None:
        self._on_frame = on_frame
        self._on_closed = on_closed

        self._state_lock = threading.RLock()
        self._latest_lock = threading.Lock()
        self._roi_detector = RoiChangeDetector()

        self._hwnd: int | None = None
        self._backend: str = ""
        self._fps: float = 10.0
        self._attached: bool = False
        self._stopping: bool = False

        self._seq: int = 0
        self._last_capture_ms: float = 0.0
        self._last_emit_mono: float = 0.0
        self._last_process_mono: float = 0.0
        self._force_requested: bool = False
        self._latest_client_bgra: np.ndarray | None = None

        self._wgc_control: CaptureControl | None = None
        self._fallback_thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._session_id: int = 0

    def start(self, hwnd: int, fps: float = 10.0) -> str:
        """Start capturing ``hwnd`` using WGC, automatically falling back to PrintWindow."""
        if not isinstance(hwnd, int) or hwnd <= 0:
            raise ValueError(f"Invalid HWND: {hwnd!r}")

        self.stop()

        clamped_fps = max(1.0, min(60.0, float(fps)))
        with self._state_lock:
            self._session_id += 1
            session_id = self._session_id
            self._hwnd = int(hwnd)
            self._fps = clamped_fps
            self._stopping = False
            self._stop_event.clear()
            self._seq = 0
            self._last_capture_ms = 0.0
            self._last_emit_mono = 0.0
            self._last_process_mono = 0.0
            self._force_requested = True
            self._roi_detector.reset()

        with self._latest_lock:
            self._latest_client_bgra = None

        # Primary backend: Windows Graphics Capture
        try:
            control = self._start_wgc(int(hwnd), clamped_fps, session_id)
            with self._state_lock:
                self._wgc_control = control
                self._backend = "wgc"
                self._attached = True
            return "wgc"
        except Exception:
            pass

        # Automatic fallback backend: Win32 PrintWindow polling thread
        thread = threading.Thread(
            target=self._run_printwindow_loop,
            args=(int(hwnd), session_id),
            name=f"ScarletPrintWindow-{hwnd}",
            daemon=True,
        )
        with self._state_lock:
            self._fallback_thread = thread
            self._backend = "printwindow"
            self._attached = True
        thread.start()
        return "printwindow"

    def _start_wgc(self, hwnd: int, fps: float, session_id: int) -> CaptureControl:
        min_interval_ms = max(16, int(1000.0 / fps))
        capture = WindowsCapture(
            cursor_capture=False,
            draw_border=False,
            minimum_update_interval=min_interval_ms,
            dirty_region=True,
            window_hwnd=hwnd,
        )

        @capture.event
        def on_frame_arrived(frame: Frame, capture_control: InternalCaptureControl) -> None:
            t0 = time.perf_counter()
            if self._should_abort_session(session_id):
                capture_control.stop()
                return
            try:
                self._handle_raw_bgra(frame.frame_buffer, hwnd, "wgc", t0, session_id)
            except Exception:
                pass

        @capture.event
        def on_closed() -> None:
            self._handle_backend_closed(session_id, "window_closed")

        return capture.start_free_threaded()

    def _run_printwindow_loop(self, hwnd: int, session_id: int) -> None:
        while not self._stop_event.is_set():
            if self._should_abort_session(session_id):
                return

            t0 = time.perf_counter()
            if not is_window_alive(hwnd):
                self._handle_backend_closed(session_id, "window_closed")
                return

            try:
                raw_bgra = capture_window_printwindow(hwnd)
                if raw_bgra is not None:
                    self._handle_raw_bgra(raw_bgra, hwnd, "printwindow", t0, session_id)
            except Exception:
                pass

            with self._state_lock:
                fps = self._fps
            interval = 1.0 / max(1.0, fps)
            elapsed = time.perf_counter() - t0
            sleep_s = max(0.005, interval - elapsed)
            self._stop_event.wait(sleep_s)

    def _should_abort_session(self, session_id: int) -> bool:
        with self._state_lock:
            return self._stopping or self._session_id != session_id

    def _handle_backend_closed(self, session_id: int, reason: str) -> None:
        callback: Callable[[str], None] | None = None
        with self._state_lock:
            if self._session_id != session_id or self._stopping:
                return
            self._attached = False
            self._wgc_control = None
            callback = self._on_closed

        if callback is not None:
            try:
                callback(reason)
            except Exception:
                pass

    def _handle_raw_bgra(
        self,
        raw_frame_bgra: np.ndarray,
        hwnd: int,
        backend: str,
        t0_perf: float,
        session_id: int,
    ) -> None:
        if raw_frame_bgra is None or raw_frame_bgra.ndim != 3 or raw_frame_bgra.shape[2] < 4:
            return

        now_mono = time.perf_counter()
        with self._state_lock:
            if self._stopping or self._session_id != session_id:
                return
            fps = self._fps
            force_req = self._force_requested
            min_interval = 1.0 / max(1.0, fps)
            # Honor dynamically lowered FPS unless a forced frame was requested.
            if (
                not force_req
                and self._last_process_mono > 0.0
                and (now_mono - self._last_process_mono) < (min_interval * 0.85)
            ):
                return
            self._last_process_mono = now_mono

        client_rect = get_client_rect_screen(hwnd)
        if client_rect is None:
            return

        frame_h, frame_w = int(raw_frame_bgra.shape[0]), int(raw_frame_bgra.shape[1])
        crop_x, crop_y, crop_w, crop_h = get_client_crop_offsets(hwnd, frame_w, frame_h)
        if crop_w <= 0 or crop_h <= 0:
            return

        # Copy out of WGC's mapped frame buffer so memory stays valid after callback returns.
        client_bgra = np.ascontiguousarray(
            raw_frame_bgra[crop_y : crop_y + crop_h, crop_x : crop_x + crop_w, :4],
            dtype=np.uint8,
        )
        with self._latest_lock:
            self._latest_client_bgra = client_bgra

        prepared = prepare_vision_frame(client_bgra)
        rgba_view = np.frombuffer(prepared.rgba, dtype=np.uint8).reshape(
            (prepared.height, prepared.width, 4)
        )

        with self._state_lock:
            if self._stopping or self._session_id != session_id:
                return
            heartbeat_due = (
                self._seq == 0
                or (now_mono - self._last_emit_mono) >= self.HEARTBEAT_INTERVAL_S
            )
            force_now = self._force_requested or heartbeat_due
            dirty_rois = self._roi_detector.check(rgba_view, force=force_now)
            if not dirty_rois:
                return

            self._force_requested = False
            self._seq += 1
            seq = self._seq
            self._last_emit_mono = now_mono
            capture_ms = (time.perf_counter() - t0_perf) * 1000.0
            self._last_capture_ms = capture_ms

        packet = CapturedFramePacket(
            seq=seq,
            ts_ms=int(time.time() * 1000),
            backend=backend,
            prepared=prepared,
            client_rect=client_rect,
            capture_ms=capture_ms,
            dirty_rois=dirty_rois,
        )
        try:
            self._on_frame(packet)
        except Exception:
            pass

    def stop(self) -> None:
        """Cleanly stop the active WGC session or PrintWindow polling thread."""
        with self._state_lock:
            self._stopping = True
            self._stop_event.set()
            wgc_control = self._wgc_control
            self._wgc_control = None
            thread = self._fallback_thread
            self._fallback_thread = None
            self._attached = False
            self._backend = ""
            self._hwnd = None

        if wgc_control is not None:
            try:
                wgc_control.stop()
            except Exception:
                pass

        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=2.0)

    def set_fps(self, fps: float) -> None:
        """Update the target capture frame rate."""
        clamped = max(1.0, min(60.0, float(fps)))
        with self._state_lock:
            self._fps = clamped

    def request_force_frame(self) -> None:
        """Force the next captured frame to emit even if ROIs are unchanged."""
        with self._state_lock:
            self._force_requested = True

    def get_latest_client_bgra(self) -> np.ndarray | None:
        """Return a thread-safe copy of the latest lossless client-rect BGRA frame."""
        with self._latest_lock:
            if self._latest_client_bgra is None:
                return None
            return self._latest_client_bgra.copy()

    def stats(self) -> dict[str, Any]:
        """Return capture telemetry dictionary for status reporting."""
        with self._state_lock:
            return {
                "backend": self._backend,
                "fps": float(self._fps),
                "captureMs": round(self._last_capture_ms, 2),
                "attached": bool(self._attached),
                "hwnd": self._hwnd,
            }
