"""Global Win32 hotkey parsing and message-pump manager."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import threading
from typing import Callable

# Win32 RegisterHotKey modifiers
MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_WIN = 0x0008
MOD_NOREPEAT = 0x4000

WM_HOTKEY = 0x0312
WM_QUIT = 0x0012
PM_NOREMOVE = 0x0000

_MODIFIER_MAP: dict[str, int] = {
    "ALT": MOD_ALT,
    "CTRL": MOD_CONTROL,
    "CONTROL": MOD_CONTROL,
    "SHIFT": MOD_SHIFT,
    "WIN": MOD_WIN,
    "WINDOWS": MOD_WIN,
    "SUPER": MOD_WIN,
    "META": MOD_WIN,
}

_SPECIAL_VK_MAP: dict[str, int] = {
    "BACKSPACE": 0x08,
    "BKSP": 0x08,
    "TAB": 0x09,
    "ENTER": 0x0D,
    "RETURN": 0x0D,
    "PAUSE": 0x13,
    "ESC": 0x1B,
    "ESCAPE": 0x1B,
    "SPACE": 0x20,
    "PAGEUP": 0x21,
    "PGUP": 0x21,
    "PAGEDOWN": 0x22,
    "PGDN": 0x22,
    "END": 0x23,
    "HOME": 0x24,
    "LEFT": 0x25,
    "UP": 0x26,
    "RIGHT": 0x27,
    "DOWN": 0x28,
    "PRINTSCREEN": 0x2C,
    "PRTSC": 0x2C,
    "INSERT": 0x2D,
    "INS": 0x2D,
    "DELETE": 0x2E,
    "DEL": 0x2E,
    "NUMPAD0": 0x60,
    "NUMPAD1": 0x61,
    "NUMPAD2": 0x62,
    "NUMPAD3": 0x63,
    "NUMPAD4": 0x64,
    "NUMPAD5": 0x65,
    "NUMPAD6": 0x66,
    "NUMPAD7": 0x67,
    "NUMPAD8": 0x68,
    "NUMPAD9": 0x69,
    "PLUS": 0xBB,
    "=": 0xBB,
    "MINUS": 0xBD,
    "-": 0xBD,
    ",": 0xBC,
    ".": 0xBE,
    "/": 0xBF,
    "`": 0xC0,
    "~": 0xC0,
    "[": 0xDB,
    "]": 0xDD,
    "\\": 0xDC,
    ";": 0xBA,
    "'": 0xDE,
}

# Add F1..F24 (0x70..0x87)
for _fn in range(1, 25):
    _SPECIAL_VK_MAP[f"F{_fn}"] = 0x6F + _fn


def parse_hotkey(combo: str, *, norepeat: bool = True) -> tuple[int, int]:
    """Parse a human-readable hotkey combo into Win32 ``(modifiers, vk_code)``.

    Examples:
        - ``"Alt+H"`` -> ``(MOD_ALT | MOD_NOREPEAT, 0x48)``
        - ``"Ctrl+Shift+O"`` -> ``(MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, 0x4F)``
        - ``"F8"`` -> ``(MOD_NOREPEAT, 0x77)``

    Raises:
        ValueError: If ``combo`` is empty, malformed, or contains unknown tokens.
    """
    if not isinstance(combo, str) or not combo.strip():
        raise ValueError("Hotkey string must be a non-empty string")

    tokens = [part.strip() for part in combo.split("+")]
    if any(not part for part in tokens):
        raise ValueError(f"Malformed hotkey combination: {combo!r}")

    modifiers = 0
    vk_code: int | None = None

    for raw in tokens:
        upper = raw.upper()
        if upper in _MODIFIER_MAP:
            modifiers |= _MODIFIER_MAP[upper]
            continue

        if vk_code is not None:
            raise ValueError(f"Multiple primary keys in hotkey combination: {combo!r}")

        if len(upper) == 1 and ("A" <= upper <= "Z" or "0" <= upper <= "9"):
            vk_code = ord(upper)
        elif upper in _SPECIAL_VK_MAP:
            vk_code = _SPECIAL_VK_MAP[upper]
        else:
            raise ValueError(f"Unknown key token {raw!r} in hotkey {combo!r}")

    if vk_code is None:
        raise ValueError(f"Hotkey combination missing primary key: {combo!r}")

    if norepeat:
        modifiers |= MOD_NOREPEAT

    return (modifiers, vk_code)


_user32 = ctypes.WinDLL("user32", use_last_error=True)
_kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

_kernel32.GetCurrentThreadId.argtypes = []
_kernel32.GetCurrentThreadId.restype = wintypes.DWORD

_user32.RegisterHotKey.argtypes = [
    wintypes.HWND,
    ctypes.c_int,
    wintypes.UINT,
    wintypes.UINT,
]
_user32.RegisterHotKey.restype = wintypes.BOOL

_user32.UnregisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int]
_user32.UnregisterHotKey.restype = wintypes.BOOL

_user32.PeekMessageW.argtypes = [
    ctypes.POINTER(wintypes.MSG),
    wintypes.HWND,
    wintypes.UINT,
    wintypes.UINT,
    wintypes.UINT,
]
_user32.PeekMessageW.restype = wintypes.BOOL

_user32.GetMessageW.argtypes = [
    ctypes.POINTER(wintypes.MSG),
    wintypes.HWND,
    wintypes.UINT,
    wintypes.UINT,
]
_user32.GetMessageW.restype = wintypes.BOOL

_user32.PostThreadMessageW.argtypes = [
    wintypes.DWORD,
    wintypes.UINT,
    wintypes.WPARAM,
    wintypes.LPARAM,
]
_user32.PostThreadMessageW.restype = wintypes.BOOL


class GlobalHotkeyManager:
    """Registers system-wide Windows hotkeys on a lightweight Win32 message thread."""

    def __init__(
        self,
        bindings: dict[str, str],
        on_trigger: Callable[[str], None],
    ) -> None:
        self._bindings = dict(bindings)
        self._on_trigger = on_trigger
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._thread_id: int | None = None
        self._ready = threading.Event()
        self._results: dict[str, bool] = {}

    def start(self) -> dict[str, bool]:
        """Start the hotkey pump thread and return a per-action registration status map."""
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return dict(self._results)
            self._ready.clear()
            self._results = {}
            self._thread = threading.Thread(
                target=self._run,
                name="ScarletGlobalHotkeys",
                daemon=True,
            )
            self._thread.start()

        self._ready.wait(timeout=5.0)
        with self._lock:
            return dict(self._results)

    def stop(self) -> None:
        """Unregister all hotkeys and stop the background message thread."""
        with self._lock:
            tid = self._thread_id
            thread = self._thread

        if tid:
            _user32.PostThreadMessageW(tid, WM_QUIT, 0, 0)

        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=3.0)

        with self._lock:
            self._thread = None
            self._thread_id = None

    def _run(self) -> None:
        msg = wintypes.MSG()
        # Force creation of this thread's Win32 message queue before exposing thread_id
        _user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_NOREMOVE)
        tid = int(_kernel32.GetCurrentThreadId())

        id_to_action: dict[int, str] = {}
        results: dict[str, bool] = {}
        next_id = 1

        for action, combo in self._bindings.items():
            try:
                mods, vk = parse_hotkey(combo)
            except ValueError:
                results[action] = False
                continue

            ok = bool(_user32.RegisterHotKey(None, next_id, mods, vk))
            results[action] = ok
            if ok:
                id_to_action[next_id] = action
                next_id += 1

        with self._lock:
            self._thread_id = tid
            self._results = results
        self._ready.set()

        try:
            while _user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                if msg.message == WM_HOTKEY:
                    action = id_to_action.get(int(msg.wParam))
                    if action is not None:
                        try:
                            self._on_trigger(action)
                        except Exception:
                            # Never allow user callback errors to crash the hotkey pump
                            pass
        finally:
            for hotkey_id in id_to_action:
                _user32.UnregisterHotKey(None, hotkey_id)
            with self._lock:
                self._thread_id = None
