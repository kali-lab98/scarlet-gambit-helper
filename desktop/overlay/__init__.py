"""Native Windows click-through overlay, global hotkeys, and disk snapshot storage."""

from .hotkeys import GlobalHotkeyManager, parse_hotkey
from .models import (
    CardHighlight,
    HudBanner,
    OverlayPayload,
    OverlaySettings,
    ShopHighlight,
)
from .renderer import OverlayRenderer, rgba_image_to_premultiplied_bgra
from .storage import SnapshotResult, SnapshotStorage
from .window import NativeOverlayWindow

__all__ = [
    "CardHighlight",
    "GlobalHotkeyManager",
    "HudBanner",
    "NativeOverlayWindow",
    "OverlayPayload",
    "OverlayRenderer",
    "OverlaySettings",
    "ShopHighlight",
    "SnapshotResult",
    "SnapshotStorage",
    "parse_hotkey",
    "rgba_image_to_premultiplied_bgra",
]
