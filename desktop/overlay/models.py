"""Data models for the Scarlet Gambit Helper native Windows in-game overlay."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping

VALID_HUD_CORNERS = frozenset({"top-center", "top-left", "top-right", "bottom-center"})
VALID_HUD_ACTIONS = frozenset({"play", "discard", "buy", "win", "wait"})
VALID_CARD_ROLES = frozenset({"play", "discard"})
VALID_SHOP_ROLES = frozenset({"buy", "swap"})


def _clamp(value: float, lo: float, hi: float) -> float:
    if value < lo:
        return lo
    if value > hi:
        return hi
    return value


def _to_bool(value: Any, default: bool) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in {"1", "true", "yes", "on"}:
            return True
        if lowered in {"0", "false", "no", "off", ""}:
            return False
    return default


def _to_float(value: Any, default: float) -> float:
    if value is None:
        return default
    try:
        num = float(value)
        if num != num:  # NaN check
            return default
        return num
    except (TypeError, ValueError):
        return default


def _to_str(value: Any, default: str = "") -> str:
    if value is None:
        return default
    return str(value)


def _to_opt_str(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text if text else None


def _pick(data: Mapping[str, Any], *keys: str, default: Any = None) -> Any:
    for key in keys:
        if key in data and data[key] is not None:
            return data[key]
    return default


@dataclass
class OverlaySettings:
    """User-configurable display settings for the click-through overlay."""

    enabled: bool = True
    show_hud: bool = True
    show_card_highlights: bool = True
    show_shop_highlights: bool = True
    highlights_only: bool = False
    hud_corner: str = "top-center"
    opacity: float = 0.92

    def __post_init__(self) -> None:
        self.enabled = bool(self.enabled)
        self.show_hud = bool(self.show_hud)
        self.show_card_highlights = bool(self.show_card_highlights)
        self.show_shop_highlights = bool(self.show_shop_highlights)
        self.highlights_only = bool(self.highlights_only)
        corner = str(self.hud_corner or "top-center").strip().lower()
        self.hud_corner = corner if corner in VALID_HUD_CORNERS else "top-center"
        self.opacity = _clamp(_to_float(self.opacity, 0.92), 0.25, 1.0)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any] | None) -> OverlaySettings:
        """Construct settings from a snake_case or camelCase dictionary."""
        if not isinstance(data, Mapping):
            return cls()
        return cls(
            enabled=_to_bool(_pick(data, "enabled", "overlay_enabled", "overlayEnabled"), True),
            show_hud=_to_bool(_pick(data, "show_hud", "showHud"), True),
            show_card_highlights=_to_bool(
                _pick(data, "show_card_highlights", "showCardHighlights"), True
            ),
            show_shop_highlights=_to_bool(
                _pick(data, "show_shop_highlights", "showShopHighlights"), True
            ),
            highlights_only=_to_bool(_pick(data, "highlights_only", "highlightsOnly"), False),
            hud_corner=_to_str(_pick(data, "hud_corner", "hudCorner"), "top-center"),
            opacity=_to_float(
                _pick(data, "opacity", "overlay_opacity", "overlayOpacity"), 0.92
            ),
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize settings to a dictionary."""
        return {
            "enabled": self.enabled,
            "show_hud": self.show_hud,
            "show_card_highlights": self.show_card_highlights,
            "show_shop_highlights": self.show_shop_highlights,
            "highlights_only": self.highlights_only,
            "hud_corner": self.hud_corner,
            "opacity": self.opacity,
        }


@dataclass
class HudBanner:
    """Compact floating recommendation HUD banner content."""

    action: str = "wait"
    headline: str = ""
    subline: str = ""
    tip: str | None = None
    warning: str | None = None

    def __post_init__(self) -> None:
        action = str(self.action or "wait").strip().lower()
        self.action = action if action in VALID_HUD_ACTIONS else "wait"
        self.headline = _to_str(self.headline, "")
        self.subline = _to_str(self.subline, "")
        self.tip = _to_opt_str(self.tip)
        self.warning = _to_opt_str(self.warning)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any] | None) -> HudBanner:
        """Construct a HUD banner from a dictionary."""
        if not isinstance(data, Mapping):
            return cls()
        return cls(
            action=_to_str(_pick(data, "action"), "wait"),
            headline=_to_str(_pick(data, "headline"), ""),
            subline=_to_str(_pick(data, "subline"), ""),
            tip=_to_opt_str(_pick(data, "tip")),
            warning=_to_opt_str(_pick(data, "warning")),
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize HUD banner to a dictionary."""
        return {
            "action": self.action,
            "headline": self.headline,
            "subline": self.subline,
            "tip": self.tip,
            "warning": self.warning,
        }


@dataclass
class CardHighlight:
    """Normalized on-screen card highlight rectangle and badge metadata."""

    x: float
    y: float
    w: float
    h: float
    role: str = "play"
    badge: str = ""
    sub_badge: str | None = None
    label: str = ""
    sure: bool = True

    def __post_init__(self) -> None:
        self.x = _clamp(_to_float(self.x, 0.0), 0.0, 1.0)
        self.y = _clamp(_to_float(self.y, 0.0), 0.0, 1.0)
        self.w = _clamp(_to_float(self.w, 0.0), 0.0, 1.0)
        self.h = _clamp(_to_float(self.h, 0.0), 0.0, 1.0)
        role = str(self.role or "play").strip().lower()
        self.role = role if role in VALID_CARD_ROLES else "play"
        self.badge = _to_str(self.badge, "")
        self.sub_badge = _to_opt_str(self.sub_badge)
        self.label = _to_str(self.label, "")
        self.sure = bool(self.sure)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any] | None) -> CardHighlight:
        """Construct a card highlight from a snake_case or camelCase dictionary."""
        if not isinstance(data, Mapping):
            return cls(0.0, 0.0, 0.0, 0.0)
        return cls(
            x=_to_float(_pick(data, "x"), 0.0),
            y=_to_float(_pick(data, "y"), 0.0),
            w=_to_float(_pick(data, "w", "width"), 0.0),
            h=_to_float(_pick(data, "h", "height"), 0.0),
            role=_to_str(_pick(data, "role"), "play"),
            badge=_to_str(_pick(data, "badge"), ""),
            sub_badge=_to_opt_str(_pick(data, "sub_badge", "subBadge")),
            label=_to_str(_pick(data, "label"), ""),
            sure=_to_bool(_pick(data, "sure"), True),
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize card highlight to a dictionary."""
        return {
            "x": self.x,
            "y": self.y,
            "w": self.w,
            "h": self.h,
            "role": self.role,
            "badge": self.badge,
            "sub_badge": self.sub_badge,
            "label": self.label,
            "sure": self.sure,
        }


@dataclass
class ShopHighlight:
    """Normalized on-screen shop slot highlight rectangle and badge metadata."""

    x: float
    y: float
    w: float
    h: float
    role: str = "buy"
    badge: str = ""
    label: str = ""

    def __post_init__(self) -> None:
        self.x = _clamp(_to_float(self.x, 0.0), 0.0, 1.0)
        self.y = _clamp(_to_float(self.y, 0.0), 0.0, 1.0)
        self.w = _clamp(_to_float(self.w, 0.0), 0.0, 1.0)
        self.h = _clamp(_to_float(self.h, 0.0), 0.0, 1.0)
        role = str(self.role or "buy").strip().lower()
        self.role = role if role in VALID_SHOP_ROLES else "buy"
        self.badge = _to_str(self.badge, "")
        self.label = _to_str(self.label, "")

    @classmethod
    def from_dict(cls, data: Mapping[str, Any] | None) -> ShopHighlight:
        """Construct a shop slot highlight from a dictionary."""
        if not isinstance(data, Mapping):
            return cls(0.0, 0.0, 0.0, 0.0)
        return cls(
            x=_to_float(_pick(data, "x"), 0.0),
            y=_to_float(_pick(data, "y"), 0.0),
            w=_to_float(_pick(data, "w", "width"), 0.0),
            h=_to_float(_pick(data, "h", "height"), 0.0),
            role=_to_str(_pick(data, "role"), "buy"),
            badge=_to_str(_pick(data, "badge"), ""),
            label=_to_str(_pick(data, "label"), ""),
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize shop highlight to a dictionary."""
        return {
            "x": self.x,
            "y": self.y,
            "w": self.w,
            "h": self.h,
            "role": self.role,
            "badge": self.badge,
            "label": self.label,
        }


@dataclass
class OverlayPayload:
    """Complete overlay frame state pushed from the companion UI."""

    visible: bool = True
    phase: str = "idle"
    hud: HudBanner | None = None
    cards: list[CardHighlight] = field(default_factory=list)
    shop_slots: list[ShopHighlight] = field(default_factory=list)
    toast: str | None = None

    def __post_init__(self) -> None:
        self.visible = bool(self.visible)
        self.phase = _to_str(self.phase, "idle")
        self.toast = _to_opt_str(self.toast)

    @classmethod
    def from_dict(cls, d: Mapping[str, Any] | None) -> OverlayPayload:
        """Construct an overlay payload from snake_case or camelCase JSON data."""
        if not isinstance(d, Mapping):
            return cls()

        raw_hud = d.get("hud")
        hud: HudBanner | None
        if isinstance(raw_hud, HudBanner):
            hud = raw_hud
        elif isinstance(raw_hud, Mapping):
            hud = HudBanner.from_dict(raw_hud)
        else:
            hud = None

        raw_cards = d.get("cards")
        cards: list[CardHighlight] = []
        if isinstance(raw_cards, list):
            for item in raw_cards:
                if isinstance(item, CardHighlight):
                    cards.append(item)
                elif isinstance(item, Mapping):
                    cards.append(CardHighlight.from_dict(item))

        raw_shop = _pick(d, "shop_slots", "shopSlots")
        shop_slots: list[ShopHighlight] = []
        if isinstance(raw_shop, list):
            for item in raw_shop:
                if isinstance(item, ShopHighlight):
                    shop_slots.append(item)
                elif isinstance(item, Mapping):
                    shop_slots.append(ShopHighlight.from_dict(item))

        return cls(
            visible=_to_bool(d.get("visible"), True),
            phase=_to_str(d.get("phase"), "idle"),
            hud=hud,
            cards=cards,
            shop_slots=shop_slots,
            toast=_to_opt_str(d.get("toast")),
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize overlay payload to a dictionary."""
        return {
            "visible": self.visible,
            "phase": self.phase,
            "hud": self.hud.to_dict() if self.hud is not None else None,
            "cards": [c.to_dict() for c in self.cards],
            "shop_slots": [s.to_dict() for s in self.shop_slots],
            "toast": self.toast,
        }
