"""Configuration persistence and frontend/overlay mapping for Scarlet Gambit Desktop."""

from __future__ import annotations

import json
import os
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from desktop.overlay import OverlaySettings

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG_PATH = Path(__file__).resolve().parent / "config.local.json"
DEFAULT_SNAPSHOTS_DIR = REPO_ROOT / "snapshots"

MIN_FPS = 2.0
MAX_FPS = 15.0
MIN_OPACITY = 0.25
MAX_OPACITY = 1.0
VALID_HUD_CORNERS = ("top-center", "top-left", "top-right", "bottom-center")


def _clamp_float(value: Any, low: float, high: float, default: float) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if num != num:  # NaN guard
        return default
    return max(low, min(high, num))


def _coerce_bool(value: Any, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("1", "true", "yes", "on"):
            return True
        if lowered in ("0", "false", "no", "off"):
            return False
    return default


def _coerce_port(value: Any, default: int = 17845) -> int:
    try:
        port = int(value)
    except (TypeError, ValueError):
        return default
    if 0 <= port <= 65535:
        return port
    return default


def _coerce_str(value: Any, default: str) -> str:
    if value is None:
        return default
    return str(value).strip()


@dataclass
class DesktopConfig:
    """Persisted desktop companion, capture, overlay, and hotkey settings."""

    port: int = 17845
    fps: float = 10.0
    target_process: str = "Silver Palace"
    auto_attach: bool = True
    overlay_enabled: bool = True
    show_hud: bool = True
    show_card_highlights: bool = True
    show_shop_highlights: bool = True
    highlights_only: bool = False
    hud_corner: str = "top-center"
    overlay_opacity: float = 0.92
    hotkey_toggle_overlay: str = "Alt+H"
    hotkey_toggle_highlights: str = "Alt+C"
    hotkey_save_snapshot: str = "Alt+S"
    snapshots_dir: str = ""

    def __post_init__(self) -> None:
        self.port = _coerce_port(self.port, 17845)
        self.fps = round(_clamp_float(self.fps, MIN_FPS, MAX_FPS, 10.0), 2)
        self.target_process = _coerce_str(self.target_process, "Silver Palace") or "Silver Palace"
        self.auto_attach = _coerce_bool(self.auto_attach, True)
        self.overlay_enabled = _coerce_bool(self.overlay_enabled, True)
        self.show_hud = _coerce_bool(self.show_hud, True)
        self.show_card_highlights = _coerce_bool(self.show_card_highlights, True)
        self.show_shop_highlights = _coerce_bool(self.show_shop_highlights, True)
        self.highlights_only = _coerce_bool(self.highlights_only, False)
        corner = _coerce_str(self.hud_corner, "top-center")
        self.hud_corner = corner if corner in VALID_HUD_CORNERS else "top-center"
        self.overlay_opacity = round(
            _clamp_float(self.overlay_opacity, MIN_OPACITY, MAX_OPACITY, 0.92), 3
        )
        self.hotkey_toggle_overlay = _coerce_str(self.hotkey_toggle_overlay, "Alt+H") or "Alt+H"
        self.hotkey_toggle_highlights = (
            _coerce_str(self.hotkey_toggle_highlights, "Alt+C") or "Alt+C"
        )
        self.hotkey_save_snapshot = _coerce_str(self.hotkey_save_snapshot, "Alt+S") or "Alt+S"
        self.snapshots_dir = _coerce_str(self.snapshots_dir, "")


_PATCH_KEY_MAP: dict[str, str] = {
    "port": "port",
    "fps": "fps",
    "target_process": "target_process",
    "targetProcess": "target_process",
    "process_hint": "target_process",
    "processHint": "target_process",
    "auto_attach": "auto_attach",
    "autoAttach": "auto_attach",
    "overlay_enabled": "overlay_enabled",
    "overlayEnabled": "overlay_enabled",
    "enabled": "overlay_enabled",
    "show_hud": "show_hud",
    "showHud": "show_hud",
    "show_card_highlights": "show_card_highlights",
    "showCardHighlights": "show_card_highlights",
    "show_shop_highlights": "show_shop_highlights",
    "showShopHighlights": "show_shop_highlights",
    "highlights_only": "highlights_only",
    "highlightsOnly": "highlights_only",
    "hud_corner": "hud_corner",
    "hudCorner": "hud_corner",
    "overlay_opacity": "overlay_opacity",
    "overlayOpacity": "overlay_opacity",
    "opacity": "overlay_opacity",
    "hotkey_toggle_overlay": "hotkey_toggle_overlay",
    "hotkeyToggleOverlay": "hotkey_toggle_overlay",
    "hotkey_toggle_highlights": "hotkey_toggle_highlights",
    "hotkeyToggleHighlights": "hotkey_toggle_highlights",
    "hotkey_save_snapshot": "hotkey_save_snapshot",
    "hotkeySaveSnapshot": "hotkey_save_snapshot",
    "snapshots_dir": "snapshots_dir",
    "snapshotsDir": "snapshots_dir",
}


def resolve_snapshots_dir(cfg: DesktopConfig, repo_root: Path | None = None) -> Path:
    """Resolve the active snapshot output directory (defaults to `<repo>/snapshots`)."""
    if cfg.snapshots_dir:
        path = Path(cfg.snapshots_dir).expanduser()
        if not path.is_absolute():
            path = (repo_root or REPO_ROOT) / path
        return path.resolve()
    return ((repo_root or REPO_ROOT) / "snapshots").resolve()


def apply_patch(cfg: DesktopConfig, patch_dict: Mapping[str, Any] | None) -> DesktopConfig:
    """Return a new DesktopConfig with validated snake_case and camelCase updates applied."""
    data = asdict(cfg)
    if not isinstance(patch_dict, Mapping):
        return DesktopConfig(**data)

    flat: dict[str, Any] = {}
    for key, value in patch_dict.items():
        if key == "overlay" and isinstance(value, Mapping):
            for sub_key, sub_val in value.items():
                flat[sub_key] = sub_val
        elif key == "hotkeys" and isinstance(value, Mapping):
            hotkey_aliases = {
                "toggleOverlay": "hotkey_toggle_overlay",
                "toggle_overlay": "hotkey_toggle_overlay",
                "toggleHighlights": "hotkey_toggle_highlights",
                "toggle_highlights": "hotkey_toggle_highlights",
                "saveSnapshot": "hotkey_save_snapshot",
                "save_snapshot": "hotkey_save_snapshot",
            }
            for sub_key, sub_val in value.items():
                mapped_hk = hotkey_aliases.get(sub_key, sub_key)
                flat[mapped_hk] = sub_val
        else:
            flat[key] = value

    for key, value in flat.items():
        field_name = _PATCH_KEY_MAP.get(key)
        if field_name is None or value is None:
            continue
        data[field_name] = value

    return DesktopConfig(**data)


def load_config(path: str | Path | None = None) -> DesktopConfig:
    """Load DesktopConfig from JSON on disk, returning defaults if missing or malformed."""
    cfg_path = Path(path) if path is not None else DEFAULT_CONFIG_PATH
    if not cfg_path.exists():
        return DesktopConfig()
    try:
        raw = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError):
        return DesktopConfig()
    if not isinstance(raw, Mapping):
        return DesktopConfig()
    return apply_patch(DesktopConfig(), raw)


def save_config(cfg: DesktopConfig, path: str | Path | None = None) -> None:
    """Persist DesktopConfig as pretty-printed UTF-8 JSON."""
    cfg_path = Path(path) if path is not None else DEFAULT_CONFIG_PATH
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(asdict(cfg), indent=2, ensure_ascii=False) + "\n"
    tmp_path = cfg_path.with_suffix(cfg_path.suffix + ".tmp")
    try:
        tmp_path.write_text(payload, encoding="utf-8")
        os.replace(tmp_path, cfg_path)
    except OSError:
        cfg_path.write_text(payload, encoding="utf-8")


def to_frontend_dict(cfg: DesktopConfig, repo_root: Path | None = None) -> dict[str, Any]:
    """Serialize DesktopConfig to the camelCase dictionary consumed by the JS frontend."""
    return {
        "port": cfg.port,
        "fps": cfg.fps,
        "targetProcess": cfg.target_process,
        "autoAttach": cfg.auto_attach,
        "overlayEnabled": cfg.overlay_enabled,
        "showHud": cfg.show_hud,
        "showCardHighlights": cfg.show_card_highlights,
        "showShopHighlights": cfg.show_shop_highlights,
        "highlightsOnly": cfg.highlights_only,
        "hudCorner": cfg.hud_corner,
        "overlayOpacity": cfg.overlay_opacity,
        "hotkeyToggleOverlay": cfg.hotkey_toggle_overlay,
        "hotkeyToggleHighlights": cfg.hotkey_toggle_highlights,
        "hotkeySaveSnapshot": cfg.hotkey_save_snapshot,
        "snapshotsDir": str(resolve_snapshots_dir(cfg, repo_root=repo_root)),
    }


def to_overlay_settings(cfg: DesktopConfig) -> OverlaySettings:
    """Convert DesktopConfig into the native overlay's OverlaySettings dataclass."""
    from desktop.overlay import OverlaySettings

    return OverlaySettings(
        enabled=cfg.overlay_enabled,
        show_hud=cfg.show_hud,
        show_card_highlights=cfg.show_card_highlights,
        show_shop_highlights=cfg.show_shop_highlights,
        highlights_only=cfg.highlights_only,
        hud_corner=cfg.hud_corner,
        opacity=cfg.overlay_opacity,
    )
