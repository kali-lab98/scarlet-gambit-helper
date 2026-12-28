"""Win32 window enumeration, DPI awareness, and client-rect geometry helpers.

Uses pure ``ctypes`` bindings against ``user32``, ``dwmapi``, and ``shcore`` so
no third-party pywin32 extension is required.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
from dataclasses import dataclass
import os
from typing import Any, Sequence

import psutil

# Win32 constants
DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = ctypes.c_void_p(-4)
PROCESS_PER_MONITOR_DPI_AWARE = 2
DWMWA_EXTENDED_FRAME_BOUNDS = 9
DWMWA_CLOAKED = 14
GWL_EXSTYLE = -20
WS_EX_TOOLWINDOW = 0x00000080

GAME_PROCESS_HINTS: tuple[str, ...] = (
    "silverpalace",
    "silver palace",
    "silver_palace",
)
GAME_TITLE_HINTS: tuple[str, ...] = (
    "silver palace",
    "scarlet gambit",
)

# Titles that belong to this companion app itself so auto-attach does not
# accidentally lock onto the helper UI window unless explicitly hinted.
_SELF_TITLE_EXCLUSIONS: tuple[str, ...] = ("scarlet gambit helper",)


class _RECT(ctypes.Structure):
    _fields_ = [
        ("left", ctypes.c_long),
        ("top", ctypes.c_long),
        ("right", ctypes.c_long),
        ("bottom", ctypes.c_long),
    ]


class _POINT(ctypes.Structure):
    _fields_ = [
        ("x", ctypes.c_long),
        ("y", ctypes.c_long),
    ]


_EnumWindowsProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

_user32 = ctypes.windll.user32
_dwmapi = ctypes.windll.dwmapi

# Configure Win32 function prototypes explicitly for 64-bit pointer safety.
_user32.IsWindow.argtypes = [wintypes.HWND]
_user32.IsWindow.restype = wintypes.BOOL

_user32.IsWindowVisible.argtypes = [wintypes.HWND]
_user32.IsWindowVisible.restype = wintypes.BOOL

_user32.IsIconic.argtypes = [wintypes.HWND]
_user32.IsIconic.restype = wintypes.BOOL

_user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
_user32.GetWindowTextLengthW.restype = ctypes.c_int

_user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
_user32.GetWindowTextW.restype = ctypes.c_int

_user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
_user32.GetWindowThreadProcessId.restype = wintypes.DWORD

_user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(_RECT)]
_user32.GetClientRect.restype = wintypes.BOOL

_user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(_RECT)]
_user32.GetWindowRect.restype = wintypes.BOOL

_user32.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(_POINT)]
_user32.ClientToScreen.restype = wintypes.BOOL

_user32.EnumWindows.argtypes = [_EnumWindowsProc, wintypes.LPARAM]
_user32.EnumWindows.restype = wintypes.BOOL

_user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
_user32.GetWindowLongW.restype = ctypes.c_long

_dwmapi.DwmGetWindowAttribute.argtypes = [
    wintypes.HWND,
    wintypes.DWORD,
    ctypes.c_void_p,
    wintypes.DWORD,
]
_dwmapi.DwmGetWindowAttribute.restype = ctypes.c_long


@dataclass
class ClientRect:
    """Physical screen-space rectangle of a window's client area."""

    left: int
    top: int
    width: int
    height: int

    def to_dict(self) -> dict[str, int]:
        """Serialize to a JSON-friendly dictionary."""
        return {
            "left": int(self.left),
            "top": int(self.top),
            "width": int(self.width),
            "height": int(self.height),
        }


@dataclass
class WindowInfo:
    """Metadata describing a capturable top-level Win32 window."""

    hwnd: int
    title: str
    process: str
    pid: int
    client_rect: ClientRect
    is_minimized: bool
    is_game_candidate: bool

    def to_dict(self) -> dict[str, Any]:
        """Serialize to a JSON-friendly camelCase dictionary for the UI bridge."""
        return {
            "hwnd": int(self.hwnd),
            "title": self.title,
            "process": self.process,
            "pid": int(self.pid),
            "clientRect": self.client_rect.to_dict(),
            "isMinimized": bool(self.is_minimized),
            "isGameCandidate": bool(self.is_game_candidate),
        }


def enable_dpi_awareness() -> None:
    """Enable Per-Monitor DPI Awareness v2 with safe Win32 fallbacks.

    Must be called early at process startup so all ``GetClientRect``,
    ``ClientToScreen``, ``DwmGetWindowAttribute``, and WGC frame coordinates
    operate in exact physical pixels.
    """
    try:
        fn = _user32.SetProcessDpiAwarenessContext
        fn.argtypes = [ctypes.c_void_p]
        fn.restype = wintypes.BOOL
        if fn(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2):
            return
    except (AttributeError, OSError):
        pass

    try:
        shcore = ctypes.windll.shcore
        fn_sh = shcore.SetProcessDpiAwareness
        fn_sh.argtypes = [ctypes.c_int]
        fn_sh.restype = ctypes.c_long
        # S_OK (0) or E_ACCESSDENIED (-2147024891, already set)
        if fn_sh(PROCESS_PER_MONITOR_DPI_AWARE) in (0, -2147024891):
            return
    except (AttributeError, OSError):
        pass

    try:
        fn_old = _user32.SetProcessDPIAware
        fn_old.argtypes = []
        fn_old.restype = wintypes.BOOL
        fn_old()
    except (AttributeError, OSError):
        pass


def is_window_alive(hwnd: int) -> bool:
    """Return True if ``hwnd`` refers to an existing Win32 window."""
    if not isinstance(hwnd, int) or hwnd <= 0:
        return False
    return bool(_user32.IsWindow(hwnd))


def get_client_rect_screen(hwnd: int) -> ClientRect | None:
    """Return exact screen-coordinate client rect for ``hwnd``.

    Returns ``None`` if the handle is invalid, the window is minimized
    (``IsIconic``), or the client area has zero width/height.
    """
    if not is_window_alive(hwnd):
        return None
    if _user32.IsIconic(hwnd):
        return None

    rc = _RECT()
    if not _user32.GetClientRect(hwnd, ctypes.byref(rc)):
        return None
    width = int(rc.right - rc.left)
    height = int(rc.bottom - rc.top)
    if width <= 0 or height <= 0:
        return None

    origin = _POINT(0, 0)
    if not _user32.ClientToScreen(hwnd, ctypes.byref(origin)):
        return None

    return ClientRect(
        left=int(origin.x),
        top=int(origin.y),
        width=width,
        height=height,
    )


def get_window_frame_bounds(hwnd: int) -> tuple[int, int, int, int] | None:
    """Return ``(left, top, right, bottom)`` window bounds via DWM or GetWindowRect."""
    if not is_window_alive(hwnd):
        return None

    rc = _RECT()
    hr = _dwmapi.DwmGetWindowAttribute(
        hwnd,
        DWMWA_EXTENDED_FRAME_BOUNDS,
        ctypes.byref(rc),
        ctypes.sizeof(rc),
    )
    if hr == 0 and rc.right > rc.left and rc.bottom > rc.top:
        return (int(rc.left), int(rc.top), int(rc.right), int(rc.bottom))

    if _user32.GetWindowRect(hwnd, ctypes.byref(rc)):
        if rc.right > rc.left and rc.bottom > rc.top:
            return (int(rc.left), int(rc.top), int(rc.right), int(rc.bottom))

    return None


def compute_client_crop_offsets(
    window_rect: tuple[int, int, int, int] | None,
    client_rect: ClientRect | None,
    frame_w: int,
    frame_h: int,
) -> tuple[int, int, int, int]:
    """Compute clamped ``(crop_x, crop_y, crop_w, crop_h)`` inside a captured frame.

    Handles standard titlebars/borders, multi-monitor negative screen
    coordinates, negative crop offsets, and HiDPI scaling mismatches between
    Win32 reported rectangles and WGC texture dimensions.
    """
    fw = max(0, int(frame_w))
    fh = max(0, int(frame_h))
    if fw == 0 or fh == 0:
        return (0, 0, 0, 0)
    if window_rect is None or client_rect is None:
        return (0, 0, fw, fh)

    win_l, win_t, win_r, win_b = window_rect
    win_w = win_r - win_l
    win_h = win_b - win_t
    if win_w <= 0 or win_h <= 0 or client_rect.width <= 0 or client_rect.height <= 0:
        return (0, 0, fw, fh)

    # Borderless / client-only capture already matches exact client origin & size.
    if (
        fw == client_rect.width
        and fh == client_rect.height
        and win_w == client_rect.width
        and win_h == client_rect.height
        and client_rect.left == win_l
        and client_rect.top == win_t
    ):
        return (0, 0, fw, fh)

    # Detect uniform HiDPI scale discrepancy between Win32 rects and capture buffer.
    sx = fw / float(win_w)
    sy = fh / float(win_h)
    if (
        abs(fw - win_w) > 2
        and abs(fh - win_h) > 2
        and abs(sx - sy) <= 0.05
        and abs(sx - 1.0) > 0.05
    ):
        dx = int(round((client_rect.left - win_l) * sx))
        dy = int(round((client_rect.top - win_t) * sy))
        cw = int(round(client_rect.width * sx))
        ch = int(round(client_rect.height * sy))
    else:
        dx = int(client_rect.left - win_l)
        dy = int(client_rect.top - win_t)
        cw = int(client_rect.width)
        ch = int(client_rect.height)

    # If client rect starts before the captured frame origin, trim the visible span.
    if dx < 0:
        cw += dx
        dx = 0
    if dy < 0:
        ch += dy
        dy = 0

    if dx >= fw or dy >= fh or cw <= 0 or ch <= 0:
        return (0, 0, fw, fh)

    cw = min(cw, fw - dx)
    ch = min(ch, fh - dy)
    if cw <= 0 or ch <= 0:
        return (0, 0, fw, fh)

    return (dx, dy, cw, ch)


def get_client_crop_offsets(hwnd: int, frame_w: int, frame_h: int) -> tuple[int, int, int, int]:
    """Compute exact ``(crop_x, crop_y, crop_w, crop_h)`` to strip window chrome.

    Compares ``DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)`` (falling
    back to ``GetWindowRect``) against ``get_client_rect_screen(hwnd)`` and
    clamps safely to ``[0..frame_w, 0..frame_h]``.
    """
    win_rect = get_window_frame_bounds(hwnd)
    cli_rect = get_client_rect_screen(hwnd)
    return compute_client_crop_offsets(win_rect, cli_rect, frame_w, frame_h)


def _is_window_cloaked(hwnd: int) -> bool:
    cloaked = wintypes.DWORD(0)
    hr = _dwmapi.DwmGetWindowAttribute(
        hwnd,
        DWMWA_CLOAKED,
        ctypes.byref(cloaked),
        ctypes.sizeof(cloaked),
    )
    return hr == 0 and cloaked.value != 0


def _get_window_title(hwnd: int) -> str:
    length = _user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buf = ctypes.create_unicode_buffer(length + 1)
    _user32.GetWindowTextW(hwnd, buf, length + 1)
    return buf.value.strip()


def _get_process_info(hwnd: int) -> tuple[int, str]:
    pid = wintypes.DWORD(0)
    _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    pid_int = int(pid.value)
    if pid_int <= 0:
        return 0, ""
    try:
        name = psutil.Process(pid_int).name()
    except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess, OSError):
        name = ""
    return pid_int, name


def matches_game_hints(
    title: str,
    process: str,
    extra_hints: Sequence[str] = (),
) -> bool:
    """Return True if a window title or process matches game hints."""
    title_l = title.lower().strip()
    proc_l = process.lower().strip()
    proc_stem = proc_l[:-4] if proc_l.endswith(".exe") else proc_l

    # Explicit extra hints always take precedence.
    for raw_hint in extra_hints:
        hint = raw_hint.lower().strip()
        if not hint:
            continue
        if hint in title_l or hint in proc_l or hint in proc_stem:
            return True

    # Built-in process hints.
    for hint in GAME_PROCESS_HINTS:
        if hint in proc_l or hint in proc_stem:
            return True

    # Built-in title hints (excluding our own companion UI title).
    is_self_helper = any(excl in title_l for excl in _SELF_TITLE_EXCLUSIONS)
    if not is_self_helper:
        for hint in GAME_TITLE_HINTS:
            if hint in title_l:
                return True

    return False


def _inspect_hwnd(hwnd: int, extra_hints: Sequence[str] = ()) -> WindowInfo | None:
    """Inspect a single HWND and build a ``WindowInfo`` if capturable."""
    if not is_window_alive(hwnd) or not _user32.IsWindowVisible(hwnd):
        return None
    if _is_window_cloaked(hwnd):
        return None

    title = _get_window_title(hwnd)
    if not title:
        return None

    is_minimized = bool(_user32.IsIconic(hwnd))
    client_rect = get_client_rect_screen(hwnd)
    if client_rect is None or client_rect.width <= 0 or client_rect.height <= 0:
        return None

    pid, process = _get_process_info(hwnd)
    if pid == os.getpid():
        return None

    ex_style = _user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
    if (ex_style & WS_EX_TOOLWINDOW) and not matches_game_hints(title, process, extra_hints):
        return None

    return WindowInfo(
        hwnd=int(hwnd),
        title=title,
        process=process,
        pid=pid,
        client_rect=client_rect,
        is_minimized=is_minimized,
        is_game_candidate=matches_game_hints(title, process, extra_hints),
    )


def list_capturable_windows(extra_hints: Sequence[str] = ()) -> list[WindowInfo]:
    """Enumerate visible top-level windows with non-zero client areas.

    Game candidates matching built-in or ``extra_hints`` are marked with
    ``is_game_candidate=True`` and sorted first, followed by descending client
    pixel area and alphabetical title.
    """
    windows: list[WindowInfo] = []
    hints_tuple = tuple(h for h in extra_hints if h and h.strip())

    def _callback(hwnd: int, _lparam: int) -> bool:
        info = _inspect_hwnd(int(hwnd), hints_tuple)
        if info is not None:
            windows.append(info)
        return True

    _user32.EnumWindows(_EnumWindowsProc(_callback), 0)

    windows.sort(
        key=lambda w: (
            not w.is_game_candidate,
            -(w.client_rect.width * w.client_rect.height),
            w.title.lower(),
        )
    )
    return windows


def find_game_window(
    preferred_hwnd: int | None = None,
    process_hint: str = "",
) -> WindowInfo | None:
    """Locate the best matching game window.

    Returns ``preferred_hwnd`` when it is still alive and capturable; otherwise
    picks the best matching candidate (prioritizing explicit ``process_hint``
    matches over default hints).
    """
    hint_clean = process_hint.strip()
    extra_hints: tuple[str, ...] = (hint_clean,) if hint_clean else ()

    windows = list_capturable_windows(extra_hints=extra_hints)

    if preferred_hwnd is not None and preferred_hwnd > 0:
        for win in windows:
            if win.hwnd == preferred_hwnd:
                return win
        # Fall back to direct inspection in case preferred_hwnd was filtered by tool-window style.
        direct = _inspect_hwnd(preferred_hwnd, extra_hints=extra_hints)
        if direct is not None:
            return direct

    if hint_clean:
        hint_l = hint_clean.lower()
        for win in windows:
            proc_l = win.process.lower()
            proc_stem = proc_l[:-4] if proc_l.endswith(".exe") else proc_l
            if hint_l in win.title.lower() or hint_l in proc_l or hint_l in proc_stem:
                return win

    for win in windows:
        if win.is_game_candidate:
            return win

    return None
