"""Pure-ctypes native Windows click-through layered overlay window."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import threading
import time
from typing import Any

from .models import OverlayPayload, OverlaySettings
from .renderer import OverlayRenderer

# Win32 window styles
WS_POPUP = 0x80000000
WS_EX_LAYERED = 0x00080000
WS_EX_TRANSPARENT = 0x00000020
WS_EX_TOPMOST = 0x00000008
WS_EX_NOACTIVATE = 0x08000000
WS_EX_TOOLWINDOW = 0x00000080

OVERLAY_EX_STYLE = (
    WS_EX_LAYERED
    | WS_EX_TRANSPARENT
    | WS_EX_TOPMOST
    | WS_EX_NOACTIVATE
    | WS_EX_TOOLWINDOW
)

# Messages
WM_DESTROY = 0x0002
WM_TIMER = 0x0113
WM_NCHITTEST = 0x0084
WM_MOUSEACTIVATE = 0x0021
WM_APP = 0x8000
WM_APP_REDRAW = WM_APP + 1
WM_APP_CLOSE = WM_APP + 2

HTTRANSPARENT = -1
MA_NOACTIVATE = 3

# ShowWindow & SetWindowPos flags
SW_HIDE = 0
SW_SHOWNOACTIVATE = 4

HWND_TOPMOST = wintypes.HWND(-1)
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040

# UpdateLayeredWindow & DIB constants
ULW_ALPHA = 0x00000002
AC_SRC_OVER = 0x00
AC_SRC_ALPHA = 0x01
BI_RGB = 0
DIB_RGB_COLORS = 0

TOAST_TIMER_ID = 1

LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(
    LRESULT, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM
)


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.UINT),
        ("style", wintypes.UINT),
        ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", wintypes.HINSTANCE),
        ("hIcon", wintypes.HICON),
        ("hCursor", wintypes.HICON),
        ("hbrBackground", wintypes.HBRUSH),
        ("lpszMenuName", wintypes.LPCWSTR),
        ("lpszClassName", wintypes.LPCWSTR),
        ("hIconSm", wintypes.HICON),
    ]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [
        ("bmiHeader", BITMAPINFOHEADER),
        ("bmiColors", wintypes.DWORD * 3),
    ]


class BLENDFUNCTION(ctypes.Structure):
    _fields_ = [
        ("BlendOp", ctypes.c_ubyte),
        ("BlendFlags", ctypes.c_ubyte),
        ("SourceConstantAlpha", ctypes.c_ubyte),
        ("AlphaFormat", ctypes.c_ubyte),
    ]


class SIZE(ctypes.Structure):
    _fields_ = [
        ("cx", wintypes.LONG),
        ("cy", wintypes.LONG),
    ]


_user32 = ctypes.WinDLL("user32", use_last_error=True)
_gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
_kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

# Configure explicit 64-bit-safe prototypes
_kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
_kernel32.GetModuleHandleW.restype = wintypes.HMODULE

_user32.RegisterClassExW.argtypes = [ctypes.POINTER(WNDCLASSEXW)]
_user32.RegisterClassExW.restype = wintypes.ATOM

_user32.UnregisterClassW.argtypes = [wintypes.LPCWSTR, wintypes.HINSTANCE]
_user32.UnregisterClassW.restype = wintypes.BOOL

_user32.CreateWindowExW.argtypes = [
    wintypes.DWORD,
    wintypes.LPCWSTR,
    wintypes.LPCWSTR,
    wintypes.DWORD,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.HWND,
    wintypes.HMENU,
    wintypes.HINSTANCE,
    wintypes.LPVOID,
]
_user32.CreateWindowExW.restype = wintypes.HWND

_user32.DefWindowProcW.argtypes = [
    wintypes.HWND,
    wintypes.UINT,
    wintypes.WPARAM,
    wintypes.LPARAM,
]
_user32.DefWindowProcW.restype = LRESULT

_user32.DestroyWindow.argtypes = [wintypes.HWND]
_user32.DestroyWindow.restype = wintypes.BOOL

_user32.PostQuitMessage.argtypes = [ctypes.c_int]
_user32.PostQuitMessage.restype = None

_user32.PostMessageW.argtypes = [
    wintypes.HWND,
    wintypes.UINT,
    wintypes.WPARAM,
    wintypes.LPARAM,
]
_user32.PostMessageW.restype = wintypes.BOOL

_user32.GetMessageW.argtypes = [
    ctypes.POINTER(wintypes.MSG),
    wintypes.HWND,
    wintypes.UINT,
    wintypes.UINT,
]
_user32.GetMessageW.restype = wintypes.BOOL

_user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
_user32.TranslateMessage.restype = wintypes.BOOL

_user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
_user32.DispatchMessageW.restype = LRESULT

_user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
_user32.ShowWindow.restype = wintypes.BOOL

_user32.SetWindowPos.argtypes = [
    wintypes.HWND,
    wintypes.HWND,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.UINT,
]
_user32.SetWindowPos.restype = wintypes.BOOL

_user32.SetTimer.argtypes = [
    wintypes.HWND,
    wintypes.WPARAM,
    wintypes.UINT,
    ctypes.c_void_p,
]
_user32.SetTimer.restype = wintypes.WPARAM

_user32.KillTimer.argtypes = [wintypes.HWND, wintypes.WPARAM]
_user32.KillTimer.restype = wintypes.BOOL

_user32.GetDC.argtypes = [wintypes.HWND]
_user32.GetDC.restype = wintypes.HDC

_user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
_user32.ReleaseDC.restype = ctypes.c_int

_user32.UpdateLayeredWindow.argtypes = [
    wintypes.HWND,
    wintypes.HDC,
    ctypes.POINTER(wintypes.POINT),
    ctypes.POINTER(SIZE),
    wintypes.HDC,
    ctypes.POINTER(wintypes.POINT),
    wintypes.COLORREF,
    ctypes.POINTER(BLENDFUNCTION),
    wintypes.DWORD,
]
_user32.UpdateLayeredWindow.restype = wintypes.BOOL

_gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
_gdi32.CreateCompatibleDC.restype = wintypes.HDC

_gdi32.DeleteDC.argtypes = [wintypes.HDC]
_gdi32.DeleteDC.restype = wintypes.BOOL

_gdi32.CreateDIBSection.argtypes = [
    wintypes.HDC,
    ctypes.POINTER(BITMAPINFO),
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


class NativeOverlayWindow:
    """Click-through, non-activating Win32 layered window locked to the game client rect."""

    def __init__(self, renderer: OverlayRenderer | None = None) -> None:
        self._renderer = renderer or OverlayRenderer()
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._ready = threading.Event()
        self._hwnd: int | None = None
        self._class_name: str = f"ScarletGambitOverlay_{id(self)}"
        self._hinstance: int = 0
        self._wndproc_ref: Any = None
        self._running = False
        self._redraw_queued = False

        # Overlay state guarded by self._lock
        self._target_left: int = 0
        self._target_top: int = 0
        self._target_width: int = 0
        self._target_height: int = 0
        self._target_visible: bool = False
        self._payload: OverlayPayload = OverlayPayload(visible=False)
        self._settings: OverlaySettings = OverlaySettings()
        self._toast_text: str | None = None
        self._toast_expires_at: float = 0.0

        # Render cache (owned exclusively by the GUI thread)
        self._is_shown: bool = False
        self._last_render_key: Any = None
        self._last_rect: tuple[int, int, int, int] | None = None

    def start(self) -> None:
        """Start the dedicated Win32 GUI message-pump thread and create the layered window."""
        with self._lock:
            if self._running and self._thread is not None and self._thread.is_alive():
                return
            self._running = True
            self._ready.clear()
            self._thread = threading.Thread(
                target=self._run_message_loop,
                name="ScarletOverlayWindow",
                daemon=True,
            )
            self._thread.start()

        self._ready.wait(timeout=5.0)

    def stop(self) -> None:
        """Destroy the overlay window and stop its Win32 message-pump thread."""
        with self._lock:
            hwnd = self._hwnd
            thread = self._thread
            self._running = False

        if hwnd:
            _user32.PostMessageW(hwnd, WM_APP_CLOSE, 0, 0)

        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=3.0)

        with self._lock:
            self._thread = None
            self._hwnd = None

    def set_target_rect(
        self,
        left: int,
        top: int,
        width: int,
        height: int,
        visible: bool = True,
    ) -> None:
        """Reposition/resize the overlay to match the game's physical screen client rect."""
        with self._lock:
            new_left = int(left)
            new_top = int(top)
            new_w = max(0, int(width))
            new_h = max(0, int(height))
            new_vis = bool(visible) and new_w > 0 and new_h > 0
            if (
                new_left == self._target_left
                and new_top == self._target_top
                and new_w == self._target_width
                and new_h == self._target_height
                and new_vis == self._target_visible
            ):
                return
            self._target_left = new_left
            self._target_top = new_top
            self._target_width = new_w
            self._target_height = new_h
            self._target_visible = new_vis
            self._post_redraw_locked()

    def update_payload(self, payload: OverlayPayload) -> None:
        """Update the overlay HUD, card highlights, and shop slot highlights."""
        with self._lock:
            self._payload = payload
            self._post_redraw_locked()

    def update_settings(self, settings: OverlaySettings) -> None:
        """Update visibility toggles, HUD corner, and opacity."""
        with self._lock:
            self._settings = settings
            self._post_redraw_locked()

    def show_toast(self, message: str, duration_s: float = 2.5) -> None:
        """Display a transient toast pill on the overlay for ``duration_s`` seconds."""
        cleaned = str(message or "").strip()
        if not cleaned:
            return
        duration = max(0.3, float(duration_s))
        with self._lock:
            self._toast_text = cleaned
            self._toast_expires_at = time.monotonic() + duration
            self._post_redraw_locked()

    def _post_redraw_locked(self) -> None:
        if self._hwnd and not self._redraw_queued:
            self._redraw_queued = True
            _user32.PostMessageW(self._hwnd, WM_APP_REDRAW, 0, 0)

    def _run_message_loop(self) -> None:
        self._hinstance = _kernel32.GetModuleHandleW(None)
        self._wndproc_ref = WNDPROC(self._wnd_proc)

        wc = WNDCLASSEXW()
        wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
        wc.lpfnWndProc = self._wndproc_ref
        wc.hInstance = self._hinstance
        wc.lpszClassName = self._class_name

        atom = _user32.RegisterClassExW(ctypes.byref(wc))
        if not atom:
            err = ctypes.get_last_error()
            # 1410 == ERROR_CLASS_ALREADY_EXISTS
            if err != 1410:
                self._ready.set()
                return

        hwnd = _user32.CreateWindowExW(
            OVERLAY_EX_STYLE,
            self._class_name,
            "Scarlet Gambit Overlay",
            WS_POPUP,
            0,
            0,
            1,
            1,
            None,
            None,
            self._hinstance,
            None,
        )

        if not hwnd:
            _user32.UnregisterClassW(self._class_name, self._hinstance)
            self._ready.set()
            return

        with self._lock:
            self._hwnd = hwnd
            should_draw = self._running
            if should_draw:
                self._post_redraw_locked()

        self._ready.set()

        msg = wintypes.MSG()
        try:
            while _user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                _user32.TranslateMessage(ctypes.byref(msg))
                _user32.DispatchMessageW(ctypes.byref(msg))
        finally:
            with self._lock:
                self._hwnd = None
                self._is_shown = False
                self._last_render_key = None
                self._last_rect = None
            _user32.UnregisterClassW(self._class_name, self._hinstance)

    def _wnd_proc(self, hwnd: int, msg: int, wparam: int, lparam: int) -> int:
        if msg == WM_NCHITTEST:
            return HTTRANSPARENT
        if msg == WM_MOUSEACTIVATE:
            return MA_NOACTIVATE
        if msg == WM_APP_REDRAW:
            self._handle_redraw(hwnd)
            return 0
        if msg == WM_TIMER:
            if wparam == TOAST_TIMER_ID:
                _user32.KillTimer(hwnd, TOAST_TIMER_ID)
                self._handle_redraw(hwnd)
            return 0
        if msg == WM_APP_CLOSE:
            _user32.KillTimer(hwnd, TOAST_TIMER_ID)
            _user32.DestroyWindow(hwnd)
            return 0
        if msg == WM_DESTROY:
            _user32.PostQuitMessage(0)
            return 0
        return _user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    def _handle_redraw(self, hwnd: int) -> None:
        now = time.monotonic()
        with self._lock:
            self._redraw_queued = False
            left = self._target_left
            top = self._target_top
            width = self._target_width
            height = self._target_height
            target_visible = self._target_visible
            payload = self._payload
            settings = self._settings

            active_toast: str | None = None
            toast_remaining_ms = 0
            if self._toast_text is not None:
                remaining = self._toast_expires_at - now
                if remaining > 0.02:
                    active_toast = self._toast_text
                    toast_remaining_ms = max(50, int(round(remaining * 1000)))
                else:
                    self._toast_text = None
                    self._toast_expires_at = 0.0

        if toast_remaining_ms > 0:
            _user32.SetTimer(hwnd, TOAST_TIMER_ID, toast_remaining_ms, None)
        else:
            _user32.KillTimer(hwnd, TOAST_TIMER_ID)

        effective_toast = active_toast or payload.toast
        should_show = (
            target_visible
            and width > 0
            and height > 0
            and ((settings.enabled and payload.visible) or bool(effective_toast))
        )

        if not should_show:
            if self._is_shown:
                _user32.ShowWindow(hwnd, SW_HIDE)
                self._is_shown = False
                self._last_rect = None
            return

        effective_payload = (
            payload
            if effective_toast == payload.toast
            else OverlayPayload(
                visible=payload.visible,
                phase=payload.phase,
                hud=payload.hud,
                cards=payload.cards,
                shop_slots=payload.shop_slots,
                toast=effective_toast,
            )
        )

        render_key = (
            width,
            height,
            effective_payload,
            settings,
        )
        new_rect = (left, top, width, height)

        # Fast path: only window position shifted while size & content are unchanged
        if self._is_shown and render_key == self._last_render_key:
            if new_rect != self._last_rect:
                _user32.SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    left,
                    top,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                )
                self._last_rect = new_rect
            return

        bgra_bytes = self._renderer.render_premultiplied_bgra(
            width, height, effective_payload, settings
        )
        self._present_bgra(hwnd, left, top, width, height, bgra_bytes)
        self._last_render_key = render_key
        self._last_rect = new_rect
        self._is_shown = True

    def _present_bgra(
        self,
        hwnd: int,
        left: int,
        top: int,
        width: int,
        height: int,
        bgra_bytes: bytes,
    ) -> None:
        screen_dc = _user32.GetDC(None)
        if not screen_dc:
            return
        mem_dc = _gdi32.CreateCompatibleDC(screen_dc)
        if not mem_dc:
            _user32.ReleaseDC(None, screen_dc)
            return

        bmi = BITMAPINFO()
        bmi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth = width
        bmi.bmiHeader.biHeight = -height  # top-down DIB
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
            _gdi32.DeleteDC(mem_dc)
            _user32.ReleaseDC(None, screen_dc)
            return

        old_bmp = _gdi32.SelectObject(mem_dc, hbmp)
        try:
            ctypes.memmove(bits_ptr.value, bgra_bytes, len(bgra_bytes))

            pt_dst = wintypes.POINT(left, top)
            size = SIZE(width, height)
            pt_src = wintypes.POINT(0, 0)
            blend = BLENDFUNCTION(AC_SRC_OVER, 0, 255, AC_SRC_ALPHA)

            _user32.UpdateLayeredWindow(
                hwnd,
                screen_dc,
                ctypes.byref(pt_dst),
                ctypes.byref(size),
                mem_dc,
                ctypes.byref(pt_src),
                0,
                ctypes.byref(blend),
                ULW_ALPHA,
            )
            _user32.SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                left,
                top,
                width,
                height,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
        finally:
            if old_bmp:
                _gdi32.SelectObject(mem_dc, old_bmp)
            _gdi32.DeleteObject(hbmp)
            _gdi32.DeleteDC(mem_dc)
            _user32.ReleaseDC(None, screen_dc)
