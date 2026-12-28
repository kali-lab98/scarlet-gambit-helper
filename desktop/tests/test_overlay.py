"""Tests for overlay models, Pillow renderer, Win32 overlay window, and global hotkeys."""

from __future__ import annotations

import time

import numpy as np
from PIL import Image
import pytest

from desktop.overlay.hotkeys import (
    GlobalHotkeyManager,
    MOD_ALT,
    MOD_CONTROL,
    MOD_NOREPEAT,
    MOD_SHIFT,
    MOD_WIN,
    parse_hotkey,
)
from desktop.overlay.models import (
    CardHighlight,
    HudBanner,
    OverlayPayload,
    OverlaySettings,
    ShopHighlight,
)
from desktop.overlay.renderer import OverlayRenderer, rgba_image_to_premultiplied_bgra
from desktop.overlay.window import NativeOverlayWindow


class TestOverlayModels:
    def test_overlay_settings_clamping_and_camel_case(self) -> None:
        settings = OverlaySettings.from_dict(
            {
                "overlayEnabled": True,
                "showHud": False,
                "showCardHighlights": True,
                "showShopHighlights": False,
                "highlightsOnly": True,
                "hudCorner": "bottom-center",
                "overlayOpacity": 0.10,  # clamped up to 0.25
            }
        )
        assert settings.enabled is True
        assert settings.show_hud is False
        assert settings.show_card_highlights is True
        assert settings.show_shop_highlights is False
        assert settings.highlights_only is True
        assert settings.hud_corner == "bottom-center"
        assert settings.opacity == pytest.approx(0.25)

        hi = OverlaySettings.from_dict({"opacity": 2.5, "hud_corner": "invalid-corner"})
        assert hi.opacity == pytest.approx(1.0)
        assert hi.hud_corner == "top-center"

    def test_overlay_payload_camel_case_and_snake_case(self) -> None:
        camel_raw = {
            "visible": True,
            "phase": "hand",
            "hud": {
                "action": "play",
                "headline": "PLAY Straight · 2,280",
                "subline": "Round 4 · 1,200 / 2,400 · 2 plays · 3 disc · 92% win",
                "tip": "Move ×Int Informants to bottom",
            },
            "cards": [
                {
                    "x": 0.20,
                    "y": 0.68,
                    "w": 0.08,
                    "h": 0.21,
                    "role": "play",
                    "badge": "PLAY #1",
                    "subBadge": "×2!",
                    "label": "A♠",
                    "sure": True,
                },
                {
                    "x": 0.30,
                    "y": 0.68,
                    "w": 0.08,
                    "h": 0.21,
                    "role": "discard",
                    "badge": "DISCARD",
                    "sure": False,
                },
            ],
            "shopSlots": [
                {
                    "x": 0.35,
                    "y": 0.30,
                    "w": 0.12,
                    "h": 0.26,
                    "role": "buy",
                    "badge": "BUY · $8",
                    "label": "Solitary Crown",
                }
            ],
            "toast": "Snapshot saved!",
        }
        payload = OverlayPayload.from_dict(camel_raw)
        assert payload.visible is True
        assert payload.phase == "hand"
        assert payload.hud is not None
        assert payload.hud.action == "play"
        assert payload.hud.tip == "Move ×Int Informants to bottom"
        assert payload.hud.warning is None
        assert len(payload.cards) == 2
        assert payload.cards[0].sub_badge == "×2!"
        assert payload.cards[1].role == "discard"
        assert payload.cards[1].sure is False
        assert len(payload.shop_slots) == 1
        assert payload.shop_slots[0].badge == "BUY · $8"
        assert payload.toast == "Snapshot saved!"

        # Snake-case roundtrip
        roundtrip = OverlayPayload.from_dict(payload.to_dict())
        assert roundtrip == payload

    def test_overlay_payload_tolerant_of_missing_fields(self) -> None:
        empty = OverlayPayload.from_dict({})
        assert empty.visible is True
        assert empty.phase == "idle"
        assert empty.hud is None
        assert empty.cards == []
        assert empty.shop_slots == []
        assert empty.toast is None

        none_payload = OverlayPayload.from_dict(None)
        assert none_payload.visible is True


class TestOverlayRenderer:
    def _sample_hand_payload(self) -> OverlayPayload:
        return OverlayPayload(
            visible=True,
            phase="hand",
            hud=HudBanner(
                action="play",
                headline="PLAY Straight · 2,280",
                subline="Round 4 · 1,200 / 2,400 · 2 plays · 3 disc · 92% win",
                tip="Move ×Int Informants to bottom",
                warning="1 uncertain card — verify before playing",
            ),
            cards=[
                CardHighlight(
                    x=0.22,
                    y=0.68,
                    w=0.08,
                    h=0.21,
                    role="play",
                    badge="PLAY #1",
                    sub_badge="×2!",
                    sure=True,
                ),
                CardHighlight(
                    x=0.32,
                    y=0.68,
                    w=0.08,
                    h=0.21,
                    role="play",
                    badge="PLAY #2",
                    sure=False,
                ),
                CardHighlight(
                    x=0.52,
                    y=0.68,
                    w=0.08,
                    h=0.21,
                    role="discard",
                    badge="DISCARD",
                    sure=True,
                ),
            ],
            toast="Snapshot saved!",
        )

    def test_render_rgba_and_premultiplied_bgra(self) -> None:
        renderer = OverlayRenderer()
        payload = self._sample_hand_payload()
        settings = OverlaySettings(enabled=True, opacity=0.92)

        img = renderer.render(1280, 720, payload, settings)
        assert isinstance(img, Image.Image)
        assert img.mode == "RGBA"
        assert img.size == (1280, 720)

        arr = np.asarray(img, dtype=np.uint8)
        assert arr.shape == (720, 1280, 4)

        # HUD region (top-center) has visible pixels
        hud_slice = arr[10:150, 340:940, 3]
        assert int(hud_slice.max()) > 150

        # Card highlight #1 (play) region has visible border pixels
        card1_slice = arr[470:650, 270:395, 3]
        assert int(card1_slice.max()) > 180

        # Card highlight #3 (discard) region has visible crimson/amber border pixels
        card3_slice = arr[470:650, 655:780, 3]
        assert int(card3_slice.max()) > 180

        # Toast region (bottom-center) has visible pixels
        toast_slice = arr[640:715, 480:800, 3]
        assert int(toast_slice.max()) > 150

        # Premultiplied BGRA byte buffer checks
        bgra_bytes = renderer.render_premultiplied_bgra(1280, 720, payload, settings)
        assert len(bgra_bytes) == 1280 * 720 * 4
        bgra = np.frombuffer(bgra_bytes, dtype=np.uint8).reshape((720, 1280, 4))
        # Premultiplied invariant: B, G, R <= A everywhere
        assert bool(np.all(bgra[..., 0] <= bgra[..., 3]))
        assert bool(np.all(bgra[..., 1] <= bgra[..., 3]))
        assert bool(np.all(bgra[..., 2] <= bgra[..., 3]))

    def test_premultiplied_bgra_channel_order_exact(self) -> None:
        img = Image.new("RGBA", (2, 1), (0, 0, 0, 0))
        # Pixel 0: pure red at ~50% alpha (R=200, G=100, B=50, A=128)
        img.putpixel((0, 0), (200, 100, 50, 128))
        # Pixel 1: opaque blue (R=10, G=20, B=240, A=255)
        img.putpixel((1, 0), (10, 20, 240, 255))

        raw = rgba_image_to_premultiplied_bgra(img)
        bgra = np.frombuffer(raw, dtype=np.uint8).reshape((1, 2, 4))

        # Pixel 0 premultiplied: (channel * 128 + 127) // 255
        assert tuple(int(v) for v in bgra[0, 0]) == (
            (50 * 128 + 127) // 255,
            (100 * 128 + 127) // 255,
            (200 * 128 + 127) // 255,
            128,
        )
        # Pixel 1 opaque: exact BGRA order
        assert tuple(int(v) for v in bgra[0, 1]) == (240, 20, 10, 255)

    def test_highlights_only_hides_hud_but_keeps_cards(self) -> None:
        renderer = OverlayRenderer()
        payload = self._sample_hand_payload()
        payload.toast = None

        settings = OverlaySettings(enabled=True, show_hud=True, highlights_only=True)
        img = renderer.render(1280, 720, payload, settings)
        arr = np.asarray(img, dtype=np.uint8)

        # Top HUD area must be completely transparent
        assert int(arr[0:180, :, 3].max()) == 0
        # Card highlight area must still be visible
        assert int(arr[460:660, 260:400, 3].max()) > 180

    def test_shop_highlights_render(self) -> None:
        renderer = OverlayRenderer()
        payload = OverlayPayload(
            visible=True,
            phase="shop",
            hud=HudBanner(action="buy", headline="BUY Solitary Crown ($8)", subline="$12 left"),
            shop_slots=[
                ShopHighlight(
                    x=0.25, y=0.28, w=0.14, h=0.28, role="buy", badge="BUY · $8", label="Solitary Crown"
                ),
                ShopHighlight(
                    x=0.45, y=0.28, w=0.14, h=0.28, role="swap", badge="SWAP", label="Silver Bell"
                ),
            ],
        )
        settings = OverlaySettings(enabled=True, show_shop_highlights=True)
        img = renderer.render(1280, 720, payload, settings)
        arr = np.asarray(img, dtype=np.uint8)

        # Both shop slot regions have non-zero alpha
        assert int(arr[190:420, 310:510, 3].max()) > 180
        assert int(arr[190:420, 560:760, 3].max()) > 180

    def test_disabled_overlay_and_opacity_scaling(self) -> None:
        renderer = OverlayRenderer()
        payload = self._sample_hand_payload()
        payload.toast = None

        disabled_img = renderer.render(800, 600, payload, OverlaySettings(enabled=False))
        assert int(np.asarray(disabled_img)[..., 3].max()) == 0

        full_img = renderer.render(800, 600, payload, OverlaySettings(enabled=True, opacity=1.0))
        half_img = renderer.render(800, 600, payload, OverlaySettings(enabled=True, opacity=0.5))
        full_max = int(np.asarray(full_img)[..., 3].max())
        half_max = int(np.asarray(half_img)[..., 3].max())
        assert full_max == 255
        assert 120 <= half_max <= 135

    @pytest.mark.parametrize("corner", ["top-center", "top-left", "top-right", "bottom-center"])
    def test_hud_corners_render_without_error(self, corner: str) -> None:
        renderer = OverlayRenderer()
        payload = OverlayPayload(
            visible=True,
            phase="hand",
            hud=HudBanner(action="win", headline="Round Won!", subline="Score 2,640 / 2,400"),
            toast="Overlay ready",
        )
        img = renderer.render(1280, 720, payload, OverlaySettings(hud_corner=corner))
        assert int(np.asarray(img)[..., 3].max()) > 180


class TestHotkeys:
    def test_parse_hotkey_combinations(self) -> None:
        assert parse_hotkey("Alt+H") == (MOD_ALT | MOD_NOREPEAT, ord("H"))
        assert parse_hotkey("Alt+C") == (MOD_ALT | MOD_NOREPEAT, ord("C"))
        assert parse_hotkey("Alt+S") == (MOD_ALT | MOD_NOREPEAT, ord("S"))
        assert parse_hotkey("Ctrl+Shift+O") == (
            MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT,
            ord("O"),
        )
        assert parse_hotkey("F8") == (MOD_NOREPEAT, 0x77)
        assert parse_hotkey("  control + alt + f12 ") == (
            MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
            0x7B,
        )
        assert parse_hotkey("Win+1") == (MOD_WIN | MOD_NOREPEAT, ord("1"))
        assert parse_hotkey("Shift+Space", norepeat=False) == (MOD_SHIFT, 0x20)

    @pytest.mark.parametrize(
        "bad_combo",
        ["", "   ", "Alt+", "+H", "Alt", "Ctrl+Shift", "Ctrl+A+B", "Alt+NotAKey"],
    )
    def test_parse_hotkey_rejects_invalid(self, bad_combo: str) -> None:
        with pytest.raises(ValueError):
            parse_hotkey(bad_combo)

    def test_global_hotkey_manager_lifecycle(self) -> None:
        triggered: list[str] = []
        # Include one valid exotic hotkey (unlikely to conflict) + one invalid hotkey
        mgr = GlobalHotkeyManager(
            {
                "test_valid": "Ctrl+Alt+Shift+F20",
                "test_invalid": "BadMod+???",
            },
            on_trigger=triggered.append,
        )
        results = mgr.start()
        try:
            assert "test_valid" in results
            assert results["test_invalid"] is False
            assert isinstance(results["test_valid"], bool)
        finally:
            mgr.stop()
            # Calling stop twice must be safe
            mgr.stop()


class TestNativeOverlayWindow:
    def test_window_lifecycle_and_thread_safe_updates(self) -> None:
        win = NativeOverlayWindow()
        win.start()
        try:
            win.set_target_rect(100, 100, 640, 360, visible=False)
            win.update_settings(OverlaySettings(enabled=True, opacity=0.9))
            win.update_payload(
                OverlayPayload(
                    visible=True,
                    phase="hand",
                    hud=HudBanner(action="play", headline="PLAY Pair · 420"),
                )
            )
            win.show_toast("Test toast", duration_s=0.4)
            time.sleep(0.05)
            # Hide cleanly
            win.set_target_rect(100, 100, 0, 0, visible=False)
            time.sleep(0.02)
        finally:
            win.stop()
            win.stop()
