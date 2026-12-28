"""Parlor-styled RGBA & premultiplied-BGRA Pillow renderer for the in-game overlay."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Iterable

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .models import CardHighlight, HudBanner, OverlayPayload, OverlaySettings, ShopHighlight

# Parlor visual palette (RGBA)
COLOR_GOLD = (242, 201, 107)         # #F2C96B
COLOR_GOLD_LIGHT = (254, 240, 178)   # #FEF0B2
COLOR_EMERALD = (74, 222, 128)       # #4ADE80
COLOR_CRIMSON = (248, 113, 113)      # #F87171
COLOR_AMBER = (251, 146, 60)         # #FB923C
COLOR_VIOLET = (192, 132, 252)       # #C084FC
COLOR_SKY = (56, 189, 248)           # #38BDF8
COLOR_SLATE = (148, 163, 184)        # #94A3B8

COLOR_PARLOR_BG = (18, 14, 18)       # Dark parlor glass
COLOR_IVORY = (245, 238, 226)        # Crisp primary ink
COLOR_PARCHMENT = (207, 196, 181)    # Subline ink

ACTION_ACCENT: dict[str, tuple[int, int, int]] = {
    "play": COLOR_EMERALD,
    "discard": COLOR_CRIMSON,
    "buy": COLOR_GOLD,
    "win": COLOR_SKY,
    "wait": COLOR_SLATE,
}

ACTION_TAG: dict[str, str] = {
    "play": "PLAY",
    "discard": "DISCARD",
    "buy": "SHOP",
    "win": "VICTORY",
    "wait": "LIVE",
}

_WINDOWS_FONTS_DIR = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"


def rgba_image_to_premultiplied_bgra(img: Image.Image) -> bytes:
    """Convert an RGBA PIL Image to top-down premultiplied-alpha BGRA bytes.

    Win32 ``UpdateLayeredWindow`` with ``AC_SRC_ALPHA`` requires RGB channels
    premultiplied by the per-pixel alpha channel in BGRA byte order.
    """
    if img.mode != "RGBA":
        img = img.convert("RGBA")
    arr = np.asarray(img, dtype=np.uint8)
    alpha = arr[..., 3:4].astype(np.uint16)
    rgb_pm = ((arr[..., :3].astype(np.uint16) * alpha + 127) // 255).astype(np.uint8)
    bgra = np.empty_like(arr)
    bgra[..., 0] = rgb_pm[..., 2]
    bgra[..., 1] = rgb_pm[..., 1]
    bgra[..., 2] = rgb_pm[..., 0]
    bgra[..., 3] = arr[..., 3]
    return np.ascontiguousarray(bgra).tobytes()


class OverlayRenderer:
    """Renders Scarlet Gambit card highlights, shop markers, HUD banner, and toasts."""

    def __init__(self) -> None:
        self._font_cache: dict[tuple[int, bool], ImageFont.FreeTypeFont | ImageFont.ImageFont] = {}

    def _get_font(self, size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
        clamped = max(10, int(round(size)))
        key = (clamped, bold)
        cached = self._font_cache.get(key)
        if cached is not None:
            return cached

        candidates = (
            ("segoeuib.ttf", "arialbd.ttf", "segoeui.ttf", "arial.ttf")
            if bold
            else ("segoeui.ttf", "arial.ttf", "segoeuib.ttf", "arialbd.ttf")
        )
        font: ImageFont.FreeTypeFont | ImageFont.ImageFont | None = None
        for filename in candidates:
            full_path = _WINDOWS_FONTS_DIR / filename
            for candidate in (str(full_path), filename):
                try:
                    font = ImageFont.truetype(candidate, clamped)
                    break
                except OSError:
                    continue
            if font is not None:
                break

        if font is None:
            font = ImageFont.load_default()

        self._font_cache[key] = font
        return font

    def _text_size(
        self,
        draw: ImageDraw.ImageDraw,
        text: str,
        font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    ) -> tuple[int, int]:
        if not text:
            return (0, 0)
        bbox = draw.textbbox((0, 0), text, font=font)
        return (max(0, bbox[2] - bbox[0]), max(0, bbox[3] - bbox[1]))

    def _draw_text_centered(
        self,
        draw: ImageDraw.ImageDraw,
        box: tuple[int, int, int, int],
        text: str,
        font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
        fill: tuple[int, int, int, int],
    ) -> None:
        x0, y0, x1, y1 = box
        bbox = draw.textbbox((0, 0), text, font=font)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        tx = x0 + (x1 - x0 - tw) / 2.0 - bbox[0]
        ty = y0 + (y1 - y0 - th) / 2.0 - bbox[1]
        draw.text((round(tx), round(ty)), text, font=font, fill=fill)

    def _wrap_text(
        self,
        draw: ImageDraw.ImageDraw,
        text: str,
        font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
        max_width: int,
    ) -> list[str]:
        if not text:
            return []
        if max_width <= 40:
            return [text]
        words = text.split()
        if not words:
            return []
        lines: list[str] = []
        current = words[0]
        for word in words[1:]:
            trial = f"{current} {word}"
            tw, _ = self._text_size(draw, trial, font)
            if tw <= max_width:
                current = trial
            else:
                lines.append(current)
                current = word
        lines.append(current)
        return lines

    def _composite_glow_rect(
        self,
        canvas: Image.Image,
        rect: tuple[int, int, int, int],
        color: tuple[int, int, int],
        alpha: int,
        stroke_width: int,
        radius: int,
        blur_radius: float,
    ) -> None:
        """Render a soft local outer glow around ``rect`` without blurring the entire frame."""
        w, h = canvas.size
        pad = max(8, int(round(blur_radius * 3.0)) + stroke_width + 2)
        rx0, ry0, rx1, ry1 = rect
        cx0 = max(0, rx0 - pad)
        cy0 = max(0, ry0 - pad)
        cx1 = min(w, rx1 + pad)
        cy1 = min(h, ry1 + pad)
        if cx1 <= cx0 or cy1 <= cy0:
            return

        local = Image.new("RGBA", (cx1 - cx0, cy1 - cy0), (0, 0, 0, 0))
        ldraw = ImageDraw.Draw(local)
        lrect = (rx0 - cx0, ry0 - cy0, rx1 - cx0, ry1 - cy0)
        ldraw.rounded_rectangle(
            lrect,
            radius=radius,
            outline=(color[0], color[1], color[2], alpha),
            width=stroke_width,
        )
        blurred = local.filter(ImageFilter.GaussianBlur(radius=blur_radius))
        canvas.alpha_composite(blurred, dest=(cx0, cy0))

    def _composite_shadow_rect(
        self,
        canvas: Image.Image,
        rect: tuple[int, int, int, int],
        radius: int,
        blur_radius: float,
        alpha: int = 160,
        offset_y: int = 4,
    ) -> None:
        w, h = canvas.size
        pad = max(10, int(round(blur_radius * 3.0)) + abs(offset_y) + 4)
        rx0, ry0, rx1, ry1 = rect
        cx0 = max(0, rx0 - pad)
        cy0 = max(0, ry0 - pad)
        cx1 = min(w, rx1 + pad)
        cy1 = min(h, ry1 + pad)
        if cx1 <= cx0 or cy1 <= cy0:
            return

        local = Image.new("RGBA", (cx1 - cx0, cy1 - cy0), (0, 0, 0, 0))
        ldraw = ImageDraw.Draw(local)
        lrect = (rx0 - cx0, ry0 - cy0 + offset_y, rx1 - cx0, ry1 - cy0 + offset_y)
        ldraw.rounded_rectangle(lrect, radius=radius, fill=(0, 0, 0, alpha))
        blurred = local.filter(ImageFilter.GaussianBlur(radius=blur_radius))
        canvas.alpha_composite(blurred, dest=(cx0, cy0))

    def _draw_dashed_rounded_rect(
        self,
        draw: ImageDraw.ImageDraw,
        rect: tuple[int, int, int, int],
        color: tuple[int, int, int, int],
        width: int,
        dash: int,
        gap: int,
        inset: int = 0,
    ) -> None:
        x0, y0, x1, y1 = rect
        x0 += inset
        y0 += inset
        x1 -= inset
        y1 -= inset
        if x1 <= x0 + 4 or y1 <= y0 + 4:
            return
        step = max(4, dash + gap)

        # Top & bottom edges
        x = x0 + inset
        while x < x1 - inset:
            x_end = min(x + dash, x1 - inset)
            draw.line([(x, y0), (x_end, y0)], fill=color, width=width)
            draw.line([(x, y1), (x_end, y1)], fill=color, width=width)
            x += step

        # Left & right edges
        y = y0 + inset
        while y < y1 - inset:
            y_end = min(y + dash, y1 - inset)
            draw.line([(x0, y), (x0, y_end)], fill=color, width=width)
            draw.line([(x1, y), (x1, y_end)], fill=color, width=width)
            y += step

    def _draw_corner_brackets(
        self,
        draw: ImageDraw.ImageDraw,
        rect: tuple[int, int, int, int],
        color: tuple[int, int, int, int],
        length: int,
        width: int,
    ) -> None:
        x0, y0, x1, y1 = rect
        clen = max(6, min(length, (x1 - x0) // 3, (y1 - y0) // 3))
        # Top-left
        draw.line([(x0, y0 + clen), (x0, y0), (x0 + clen, y0)], fill=color, width=width, joint="curve")
        # Top-right
        draw.line([(x1 - clen, y0), (x1, y0), (x1, y0 + clen)], fill=color, width=width, joint="curve")
        # Bottom-left
        draw.line([(x0, y1 - clen), (x0, y1), (x0 + clen, y1)], fill=color, width=width, joint="curve")
        # Bottom-right
        draw.line([(x1 - clen, y1), (x1, y1), (x1, y1 - clen)], fill=color, width=width, joint="curve")

    def _draw_pill_badge(
        self,
        canvas: Image.Image,
        center_x: int,
        bottom_y: int,
        text: str,
        scale: float,
        bg_rgba: tuple[int, int, int, int],
        border_rgba: tuple[int, int, int, int],
        text_rgba: tuple[int, int, int, int],
        sub_text: str | None = None,
        sub_bg_rgba: tuple[int, int, int, int] | None = None,
        sub_text_rgba: tuple[int, int, int, int] | None = None,
    ) -> None:
        if not text and not sub_text:
            return
        w, h = canvas.size
        draw = ImageDraw.Draw(canvas)
        font = self._get_font(round(14 * scale), bold=True)
        sub_font = self._get_font(round(12.5 * scale), bold=True)

        pad_x = max(7, round(10 * scale))
        pad_y = max(3, round(4 * scale))
        border_w = max(1, round(1.8 * scale))

        tw, th = self._text_size(draw, text, font) if text else (0, 0)
        pill_h = max(round(24 * scale), th + 2 * pad_y)
        pill_w = tw + 2 * pad_x if text else 0

        gap = round(5 * scale) if (text and sub_text) else 0
        sub_w = 0
        if sub_text:
            stw, _ = self._text_size(draw, sub_text, sub_font)
            sub_w = stw + 2 * max(5, round(7 * scale))

        total_w = pill_w + gap + sub_w
        margin = max(4, round(6 * scale))
        start_x = int(round(center_x - total_w / 2.0))
        start_x = max(margin, min(w - margin - total_w, start_x))
        top_y = max(margin, min(h - margin - pill_h, bottom_y - pill_h))

        radius = pill_h // 2

        if text:
            pill_rect = (start_x, top_y, start_x + pill_w, top_y + pill_h)
            self._composite_shadow_rect(
                canvas, pill_rect, radius=radius, blur_radius=max(2.0, 3.0 * scale), alpha=150, offset_y=2
            )
            draw = ImageDraw.Draw(canvas)
            draw.rounded_rectangle(
                pill_rect,
                radius=radius,
                fill=bg_rgba,
                outline=border_rgba,
                width=border_w,
            )
            self._draw_text_centered(draw, pill_rect, text, font, text_rgba)

        if sub_text:
            sub_x0 = start_x + pill_w + gap
            sub_rect = (sub_x0, top_y, sub_x0 + sub_w, top_y + pill_h)
            self._composite_shadow_rect(
                canvas, sub_rect, radius=radius, blur_radius=max(2.0, 3.0 * scale), alpha=150, offset_y=2
            )
            draw = ImageDraw.Draw(canvas)
            s_bg = sub_bg_rgba or (COLOR_GOLD[0], COLOR_GOLD[1], COLOR_GOLD[2], 242)
            s_fg = sub_text_rgba or (24, 16, 8, 255)
            draw.rounded_rectangle(
                sub_rect,
                radius=radius,
                fill=s_bg,
                outline=(255, 248, 220, 210),
                width=max(1, round(1.2 * scale)),
            )
            self._draw_text_centered(draw, sub_rect, sub_text, sub_font, s_fg)

    def _draw_card_highlights(
        self,
        canvas: Image.Image,
        cards: Iterable[CardHighlight],
        scale: float,
    ) -> None:
        w, h = canvas.size
        radius = max(5, round(10 * scale))
        outer_w = max(2, round(3.0 * scale))
        inner_w = max(1, round(2.0 * scale))
        inset = max(2, round(3.5 * scale))
        glow_blur = max(2.5, 5.0 * scale)

        for card in cards:
            x0 = int(round(card.x * w))
            y0 = int(round(card.y * h))
            x1 = int(round((card.x + card.w) * w))
            y1 = int(round((card.y + card.h) * h))
            x0 = max(2, min(w - 3, x0))
            y0 = max(2, min(h - 3, y0))
            x1 = max(x0, min(w - 2, x1))
            y1 = max(y0, min(h - 2, y1))
            if (x1 - x0) < 6 or (y1 - y0) < 6:
                continue

            rect = (x0, y0, x1, y1)
            sub_badge = card.sub_badge
            if not card.sure and not sub_badge:
                sub_badge = "?"

            if card.role == "discard":
                # Crimson/amber dashed + corner-bracket style for unmistakable discard visuals
                self._composite_glow_rect(
                    canvas,
                    rect,
                    color=COLOR_CRIMSON,
                    alpha=145,
                    stroke_width=max(4, round(6.5 * scale)),
                    radius=radius,
                    blur_radius=glow_blur,
                )
                draw = ImageDraw.Draw(canvas)
                draw.rounded_rectangle(
                    rect,
                    radius=radius,
                    fill=(COLOR_CRIMSON[0], COLOR_CRIMSON[1], COLOR_CRIMSON[2], 28),
                )
                self._draw_dashed_rounded_rect(
                    draw,
                    rect,
                    color=(COLOR_CRIMSON[0], COLOR_CRIMSON[1], COLOR_CRIMSON[2], 235),
                    width=max(2, round(2.4 * scale)),
                    dash=max(6, round(10 * scale)),
                    gap=max(4, round(6 * scale)),
                    inset=max(1, round(2 * scale)),
                )
                self._draw_corner_brackets(
                    draw,
                    rect,
                    color=(COLOR_AMBER[0], COLOR_AMBER[1], COLOR_AMBER[2], 250),
                    length=round(18 * scale),
                    width=max(2, round(3.4 * scale)),
                )
                badge_text = card.badge or "DISCARD"
                self._draw_pill_badge(
                    canvas,
                    center_x=(x0 + x1) // 2,
                    bottom_y=y0 - round(6 * scale),
                    text=badge_text,
                    scale=scale,
                    bg_rgba=(32, 13, 17, 236),
                    border_rgba=(COLOR_CRIMSON[0], COLOR_CRIMSON[1], COLOR_CRIMSON[2], 245),
                    text_rgba=(254, 202, 202, 255),
                    sub_text=sub_badge,
                    sub_bg_rgba=(COLOR_AMBER[0], COLOR_AMBER[1], COLOR_AMBER[2], 238),
                    sub_text_rgba=(28, 12, 8, 255),
                )
            else:
                # Play role: warm gold outer glow + crisp gold/emerald double border
                self._composite_glow_rect(
                    canvas,
                    rect,
                    color=COLOR_GOLD,
                    alpha=170,
                    stroke_width=max(5, round(7.5 * scale)),
                    radius=radius,
                    blur_radius=glow_blur,
                )
                draw = ImageDraw.Draw(canvas)
                draw.rounded_rectangle(
                    rect,
                    radius=radius,
                    fill=(COLOR_EMERALD[0], COLOR_EMERALD[1], COLOR_EMERALD[2], 26),
                    outline=(COLOR_GOLD[0], COLOR_GOLD[1], COLOR_GOLD[2], 250),
                    width=outer_w,
                )
                inner_rect = (x0 + inset, y0 + inset, x1 - inset, y1 - inset)
                if inner_rect[2] > inner_rect[0] + 4 and inner_rect[3] > inner_rect[1] + 4:
                    draw.rounded_rectangle(
                        inner_rect,
                        radius=max(3, radius - inset),
                        outline=(COLOR_EMERALD[0], COLOR_EMERALD[1], COLOR_EMERALD[2], 235),
                        width=inner_w,
                    )
                badge_text = card.badge or "PLAY"
                sub_bg = (
                    (COLOR_AMBER[0], COLOR_AMBER[1], COLOR_AMBER[2], 240)
                    if sub_badge == "?"
                    else (COLOR_GOLD[0], COLOR_GOLD[1], COLOR_GOLD[2], 245)
                )
                self._draw_pill_badge(
                    canvas,
                    center_x=(x0 + x1) // 2,
                    bottom_y=y0 - round(6 * scale),
                    text=badge_text,
                    scale=scale,
                    bg_rgba=(18, 15, 14, 238),
                    border_rgba=(COLOR_GOLD[0], COLOR_GOLD[1], COLOR_GOLD[2], 250),
                    text_rgba=(COLOR_GOLD_LIGHT[0], COLOR_GOLD_LIGHT[1], COLOR_GOLD_LIGHT[2], 255),
                    sub_text=sub_badge,
                    sub_bg_rgba=sub_bg,
                    sub_text_rgba=(24, 15, 6, 255),
                )

    def _draw_shop_highlights(
        self,
        canvas: Image.Image,
        slots: Iterable[ShopHighlight],
        scale: float,
    ) -> None:
        w, h = canvas.size
        radius = max(5, round(10 * scale))
        outer_w = max(2, round(3.0 * scale))
        inner_w = max(1, round(1.8 * scale))
        inset = max(2, round(3.5 * scale))
        glow_blur = max(2.5, 5.0 * scale)

        for slot in slots:
            x0 = int(round(slot.x * w))
            y0 = int(round(slot.y * h))
            x1 = int(round((slot.x + slot.w) * w))
            y1 = int(round((slot.y + slot.h) * h))
            x0 = max(2, min(w - 3, x0))
            y0 = max(2, min(h - 3, y0))
            x1 = max(x0, min(w - 2, x1))
            y1 = max(y0, min(h - 2, y1))
            if (x1 - x0) < 6 or (y1 - y0) < 6:
                continue

            rect = (x0, y0, x1, y1)
            if slot.role == "swap":
                self._composite_glow_rect(
                    canvas,
                    rect,
                    color=COLOR_VIOLET,
                    alpha=160,
                    stroke_width=max(5, round(7.0 * scale)),
                    radius=radius,
                    blur_radius=glow_blur,
                )
                draw = ImageDraw.Draw(canvas)
                draw.rounded_rectangle(
                    rect,
                    radius=radius,
                    fill=(COLOR_VIOLET[0], COLOR_VIOLET[1], COLOR_VIOLET[2], 26),
                    outline=(COLOR_VIOLET[0], COLOR_VIOLET[1], COLOR_VIOLET[2], 245),
                    width=outer_w,
                )
                inner_rect = (x0 + inset, y0 + inset, x1 - inset, y1 - inset)
                if inner_rect[2] > inner_rect[0] + 4 and inner_rect[3] > inner_rect[1] + 4:
                    draw.rounded_rectangle(
                        inner_rect,
                        radius=max(3, radius - inset),
                        outline=(COLOR_AMBER[0], COLOR_AMBER[1], COLOR_AMBER[2], 210),
                        width=inner_w,
                    )
                self._draw_pill_badge(
                    canvas,
                    center_x=(x0 + x1) // 2,
                    bottom_y=y0 - round(6 * scale),
                    text=slot.badge or "SWAP",
                    scale=scale,
                    bg_rgba=(27, 15, 36, 238),
                    border_rgba=(COLOR_VIOLET[0], COLOR_VIOLET[1], COLOR_VIOLET[2], 245),
                    text_rgba=(233, 213, 255, 255),
                )
            else:
                self._composite_glow_rect(
                    canvas,
                    rect,
                    color=COLOR_GOLD,
                    alpha=175,
                    stroke_width=max(5, round(7.5 * scale)),
                    radius=radius,
                    blur_radius=glow_blur,
                )
                draw = ImageDraw.Draw(canvas)
                draw.rounded_rectangle(
                    rect,
                    radius=radius,
                    fill=(COLOR_GOLD[0], COLOR_GOLD[1], COLOR_GOLD[2], 28),
                    outline=(COLOR_GOLD[0], COLOR_GOLD[1], COLOR_GOLD[2], 250),
                    width=outer_w,
                )
                inner_rect = (x0 + inset, y0 + inset, x1 - inset, y1 - inset)
                if inner_rect[2] > inner_rect[0] + 4 and inner_rect[3] > inner_rect[1] + 4:
                    draw.rounded_rectangle(
                        inner_rect,
                        radius=max(3, radius - inset),
                        outline=(COLOR_GOLD_LIGHT[0], COLOR_GOLD_LIGHT[1], COLOR_GOLD_LIGHT[2], 215),
                        width=inner_w,
                    )
                self._draw_pill_badge(
                    canvas,
                    center_x=(x0 + x1) // 2,
                    bottom_y=y0 - round(6 * scale),
                    text=slot.badge or "BUY",
                    scale=scale,
                    bg_rgba=(24, 18, 12, 240),
                    border_rgba=(COLOR_GOLD[0], COLOR_GOLD[1], COLOR_GOLD[2], 250),
                    text_rgba=(COLOR_GOLD_LIGHT[0], COLOR_GOLD_LIGHT[1], COLOR_GOLD_LIGHT[2], 255),
                )

            if slot.label:
                self._draw_pill_badge(
                    canvas,
                    center_x=(x0 + x1) // 2,
                    bottom_y=min(h - 4, y1 + round(26 * scale)),
                    text=slot.label,
                    scale=scale * 0.9,
                    bg_rgba=(18, 14, 18, 224),
                    border_rgba=(COLOR_GOLD[0], COLOR_GOLD[1], COLOR_GOLD[2], 160),
                    text_rgba=(COLOR_IVORY[0], COLOR_IVORY[1], COLOR_IVORY[2], 245),
                )

    def _draw_hud_banner(
        self,
        canvas: Image.Image,
        hud: HudBanner,
        corner: str,
        scale: float,
    ) -> None:
        if not hud.headline and not hud.subline and not hud.tip and not hud.warning:
            return

        w, h = canvas.size
        accent = ACTION_ACCENT.get(hud.action, COLOR_SLATE)
        tag_text = ACTION_TAG.get(hud.action, "LIVE")

        margin_x = max(12, round(24 * scale))
        margin_y = max(10, round(18 * scale))
        pad_x = max(12, round(16 * scale))
        pad_y = max(8, round(11 * scale))
        stripe_w = max(4, round(5 * scale))
        radius = max(7, round(11 * scale))
        line_gap = max(3, round(5 * scale))

        headline_font = self._get_font(round(20 * scale), bold=True)
        sub_font = self._get_font(round(13.5 * scale), bold=False)
        extra_font = self._get_font(round(13 * scale), bold=True)
        tag_font = self._get_font(round(11 * scale), bold=True)

        max_card_w = min(round(620 * scale), max(220, w - 2 * margin_x))
        inner_max_w = max(140, max_card_w - stripe_w - 2 * pad_x - round(6 * scale))

        probe = ImageDraw.Draw(canvas)
        tag_tw, tag_th = self._text_size(probe, tag_text, tag_font)
        tag_pad_x = max(5, round(7 * scale))
        tag_w = tag_tw + 2 * tag_pad_x
        tag_h = max(round(18 * scale), tag_th + max(4, round(5 * scale)))
        tag_gap = round(9 * scale)

        icon_w = round(13 * scale)
        headline_text = hud.headline or tag_text
        headline_lines = self._wrap_text(
            probe, headline_text, headline_font, max(100, inner_max_w - tag_w - tag_gap)
        )
        sub_lines = self._wrap_text(probe, hud.subline, sub_font, inner_max_w) if hud.subline else []
        tip_lines = (
            self._wrap_text(probe, hud.tip, extra_font, max(100, inner_max_w - icon_w))
            if hud.tip
            else []
        )
        warn_lines = (
            self._wrap_text(probe, hud.warning, extra_font, max(100, inner_max_w - icon_w))
            if hud.warning
            else []
        )

        # Compute exact measured content width & height
        content_w = 0
        rows: list[tuple[str, str, ImageFont.FreeTypeFont | ImageFont.ImageFont, tuple[int, int, int, int], int]] = []
        # Tuple: (kind, text, font, fill, line_h)

        for idx, line in enumerate(headline_lines):
            tw, th = self._text_size(probe, line, headline_font)
            row_w = (tag_w + tag_gap + tw) if idx == 0 else tw
            content_w = max(content_w, row_w)
            line_h = max(th, tag_h if idx == 0 else th)
            rows.append(("headline" if idx == 0 else "headline_cont", line, headline_font, (*COLOR_IVORY, 255), line_h))

        for line in sub_lines:
            tw, th = self._text_size(probe, line, sub_font)
            content_w = max(content_w, tw)
            rows.append(("sub", line, sub_font, (*COLOR_PARCHMENT, 245), th))

        for idx, line in enumerate(tip_lines):
            tw, th = self._text_size(probe, line, extra_font)
            content_w = max(content_w, tw + icon_w)
            rows.append(("tip" if idx == 0 else "tip_cont", line, extra_font, (*COLOR_GOLD, 255), th))

        for idx, line in enumerate(warn_lines):
            tw, th = self._text_size(probe, line, extra_font)
            content_w = max(content_w, tw + icon_w)
            rows.append(("warn" if idx == 0 else "warn_cont", line, extra_font, (*COLOR_AMBER, 255), th))

        card_w = min(max_card_w, stripe_w + 2 * pad_x + content_w + round(6 * scale))
        card_h = 2 * pad_y + sum(r[4] for r in rows) + max(0, len(rows) - 1) * line_gap

        if corner == "top-left":
            x0 = margin_x
            y0 = margin_y
        elif corner == "top-right":
            x0 = max(margin_x, w - margin_x - card_w)
            y0 = margin_y
        elif corner == "bottom-center":
            x0 = max(margin_x, (w - card_w) // 2)
            y0 = max(margin_y, h - margin_y - card_h)
        else:  # top-center
            x0 = max(margin_x, (w - card_w) // 2)
            y0 = margin_y

        x1 = min(w - 4, x0 + card_w)
        y1 = min(h - 4, y0 + card_h)
        rect = (x0, y0, x1, y1)

        # Soft drop shadow
        self._composite_shadow_rect(
            canvas, rect, radius=radius, blur_radius=max(4.0, 7.0 * scale), alpha=170, offset_y=round(4 * scale)
        )

        # Draw glass body onto local mask so the left accent stripe respects rounded corners cleanly
        local_w = x1 - x0
        local_h = y1 - y0
        if local_w <= 4 or local_h <= 4:
            return

        card_img = Image.new("RGBA", (local_w, local_h), (0, 0, 0, 0))
        cdraw = ImageDraw.Draw(card_img)
        cdraw.rounded_rectangle(
            (0, 0, local_w - 1, local_h - 1),
            radius=radius,
            fill=(COLOR_PARLOR_BG[0], COLOR_PARLOR_BG[1], COLOR_PARLOR_BG[2], 224),
        )

        # Subtle top parlor glass sheen
        sheen_h = max(2, local_h // 3)
        cdraw.rounded_rectangle(
            (1, 1, local_w - 2, sheen_h),
            radius=max(1, radius - 1),
            fill=(255, 245, 225, 10),
        )

        # Left accent stripe clipped neatly to card rounded shape
        stripe_layer = Image.new("RGBA", (local_w, local_h), (0, 0, 0, 0))
        sdraw = ImageDraw.Draw(stripe_layer)
        sdraw.rectangle((0, 0, stripe_w + 1, local_h), fill=(accent[0], accent[1], accent[2], 250))

        card_mask = Image.new("L", (local_w, local_h), 0)
        mdraw = ImageDraw.Draw(card_mask)
        mdraw.rounded_rectangle((0, 0, local_w - 1, local_h - 1), radius=radius, fill=255)
        stripe_layer.putalpha(
            Image.fromarray(
                np.minimum(np.asarray(stripe_layer.getchannel("A")), np.asarray(card_mask))
            )
        )
        card_img.alpha_composite(stripe_layer)

        # Outer hairline parlor gold border
        cdraw = ImageDraw.Draw(card_img)
        cdraw.rounded_rectangle(
            (0, 0, local_w - 1, local_h - 1),
            radius=radius,
            outline=(COLOR_GOLD[0], COLOR_GOLD[1], COLOR_GOLD[2], 125),
            width=max(1, round(1.4 * scale)),
        )

        # Draw text rows
        text_x = stripe_w + pad_x
        cursor_y = pad_y
        for kind, text, font, fill, line_h in rows:
            if kind == "headline":
                # Action pill chip on the left of headline
                chip_y0 = cursor_y + max(0, (line_h - tag_h) // 2)
                chip_rect = (text_x, chip_y0, text_x + tag_w, chip_y0 + tag_h)
                cdraw.rounded_rectangle(
                    chip_rect,
                    radius=max(4, round(5 * scale)),
                    fill=(accent[0], accent[1], accent[2], 42),
                    outline=(accent[0], accent[1], accent[2], 210),
                    width=1,
                )
                self._draw_text_centered(
                    cdraw, chip_rect, tag_text, tag_font, (accent[0], accent[1], accent[2], 255)
                )
                bbox = cdraw.textbbox((0, 0), text, font=font)
                th = bbox[3] - bbox[1]
                ty = cursor_y + (line_h - th) / 2.0 - bbox[1]
                cdraw.text((text_x + tag_w + tag_gap, round(ty)), text, font=font, fill=fill)
            elif kind == "tip":
                # Crisp vector gold diamond icon (zero font glyph dependency)
                cy = cursor_y + line_h // 2
                r = max(3, round(3.8 * scale))
                cx = text_x + r + 1
                cdraw.polygon(
                    [(cx, cy - r), (cx + r, cy), (cx, cy + r), (cx - r, cy)],
                    fill=(*COLOR_GOLD, 255),
                )
                bbox = cdraw.textbbox((0, 0), text, font=font)
                ty = cursor_y - bbox[1]
                cdraw.text((text_x + icon_w, round(ty)), text, font=font, fill=fill)
            elif kind == "warn":
                # Crisp vector amber warning triangle icon
                cy = cursor_y + line_h // 2
                r = max(3, round(4.0 * scale))
                cx = text_x + r + 1
                cdraw.polygon(
                    [(cx, cy - r), (cx + r, cy + r), (cx - r, cy + r)],
                    fill=(*COLOR_AMBER, 255),
                )
                bbox = cdraw.textbbox((0, 0), text, font=font)
                ty = cursor_y - bbox[1]
                cdraw.text((text_x + icon_w, round(ty)), text, font=font, fill=fill)
            elif kind in ("tip_cont", "warn_cont"):
                bbox = cdraw.textbbox((0, 0), text, font=font)
                ty = cursor_y - bbox[1]
                cdraw.text((text_x + icon_w, round(ty)), text, font=font, fill=fill)
            else:
                bbox = cdraw.textbbox((0, 0), text, font=font)
                ty = cursor_y - bbox[1]
                cdraw.text((text_x, round(ty)), text, font=font, fill=fill)
            cursor_y += line_h + line_gap

        canvas.alpha_composite(card_img, dest=(x0, y0))

    def _draw_toast(
        self,
        canvas: Image.Image,
        toast_text: str,
        hud_corner: str,
        scale: float,
    ) -> None:
        w, h = canvas.size
        draw = ImageDraw.Draw(canvas)
        font = self._get_font(round(14.5 * scale), bold=True)
        tw, th = self._text_size(draw, toast_text, font)
        pad_x = max(14, round(18 * scale))
        pad_y = max(7, round(9 * scale))
        dot_space = round(14 * scale)
        pill_w = min(w - 24, tw + 2 * pad_x + dot_space)
        pill_h = th + 2 * pad_y
        radius = pill_h // 2

        x0 = max(12, (w - pill_w) // 2)
        if hud_corner == "bottom-center":
            y0 = max(14, round(24 * scale))
        else:
            y0 = max(14, h - pill_h - round(26 * scale))
        rect = (x0, y0, x0 + pill_w, y0 + pill_h)

        self._composite_shadow_rect(
            canvas, rect, radius=radius, blur_radius=max(3.5, 6.0 * scale), alpha=165, offset_y=3
        )
        draw = ImageDraw.Draw(canvas)
        draw.rounded_rectangle(
            rect,
            radius=radius,
            fill=(COLOR_PARLOR_BG[0], COLOR_PARLOR_BG[1], COLOR_PARLOR_BG[2], 238),
            outline=(COLOR_GOLD[0], COLOR_GOLD[1], COLOR_GOLD[2], 235),
            width=max(1, round(1.8 * scale)),
        )
        # Crisp vector gold diamond indicator on the left of the toast text
        r = max(3, round(3.8 * scale))
        dcx = x0 + pad_x + r
        dcy = (y0 + y0 + pill_h) // 2
        draw.polygon(
            [(dcx, dcy - r), (dcx + r, dcy), (dcx, dcy + r), (dcx - r, dcy)],
            fill=(*COLOR_GOLD, 255),
        )
        text_box = (x0 + pad_x + dot_space, y0, x0 + pill_w - pad_x, y0 + pill_h)
        self._draw_text_centered(
            draw, text_box, toast_text, font, (COLOR_GOLD_LIGHT[0], COLOR_GOLD_LIGHT[1], COLOR_GOLD_LIGHT[2], 255)
        )

    def render(
        self,
        width: int,
        height: int,
        payload: OverlayPayload,
        settings: OverlaySettings,
    ) -> Image.Image:
        """Render the complete overlay frame as a crisp RGBA ``PIL.Image``."""
        w = max(1, int(width))
        h = max(1, int(height))
        canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))

        has_toast = bool(payload.toast)
        if (not settings.enabled or not payload.visible) and not has_toast:
            return canvas

        scale = max(0.75, h / 1080.0)

        if settings.enabled and payload.visible:
            if settings.show_card_highlights and payload.cards:
                self._draw_card_highlights(canvas, payload.cards, scale)

            if settings.show_shop_highlights and payload.shop_slots:
                self._draw_shop_highlights(canvas, payload.shop_slots, scale)

            if settings.show_hud and not settings.highlights_only and payload.hud is not None:
                self._draw_hud_banner(canvas, payload.hud, settings.hud_corner, scale)

        if has_toast and payload.toast:
            self._draw_toast(canvas, payload.toast, settings.hud_corner, scale)

        if settings.opacity < 0.999:
            arr = np.array(canvas, dtype=np.uint8, copy=True)
            arr[..., 3] = np.clip(
                np.rint(arr[..., 3].astype(np.float32) * float(settings.opacity)), 0, 255
            ).astype(np.uint8)
            canvas = Image.fromarray(arr, mode="RGBA")

        return canvas

    def render_premultiplied_bgra(
        self,
        width: int,
        height: int,
        payload: OverlayPayload,
        settings: OverlaySettings,
    ) -> bytes:
        """Render the overlay directly into top-down premultiplied BGRA bytes for Win32."""
        img = self.render(width, height, payload, settings)
        return rgba_image_to_premultiplied_bgra(img)
