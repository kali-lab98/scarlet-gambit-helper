"""Vision frame preparation (1440p cap + ultrawide 3-strip stitching) and fast ROI change detection."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

ALL_ROIS: tuple[str, ...] = ("hand", "hud", "shop", "sidebar")


@dataclass
class StitchMeta:
    """Metadata describing how a source client frame maps to the Vision canvas."""

    wide: bool
    src_w: int
    src_h: int
    dst_w: int
    dst_h: int
    L: int
    M: int
    R: int
    scale: float

    def to_dict(self) -> dict[str, Any]:
        """Serialize to the camelCase dictionary consumed by the JS overlay mapper."""
        return {
            "wide": bool(self.wide),
            "srcW": int(self.src_w),
            "srcH": int(self.src_h),
            "dstW": int(self.dst_w),
            "dstH": int(self.dst_h),
            "L": int(self.L),
            "M": int(self.M),
            "R": int(self.R),
            "scale": float(self.scale),
        }


@dataclass
class PreparedFrame:
    """Lossless/stitched Vision RGBA buffer plus raw client-rect BGRA for snapshots."""

    rgba: bytes
    width: int
    height: int
    frame: dict[str, Any]
    stitch: StitchMeta
    raw_bgra: np.ndarray


def prepare_vision_frame(bgra_client: np.ndarray, max_height: int = 1440) -> PreparedFrame:
    """Prepare a Win32 client-rect BGRA frame for the Scarlet Gambit Vision worker.

    Mirrors ``ScreenCapture.grab`` in ``src/ui/capture.ts``:
    - Caps height at ``k = min(h, max_height)``.
    - On ultrawide frames where ``round(w * k / h) > L + M + R``, stitches the
      left edge (``L = round(0.5 * k)``), center playfield (``M = round(1.32 * k)``),
      and right edge (``R = round(0.42 * k)``).
    - Uses direct zero-interpolation slicing when ``scale == 1.0`` and
      ``cv2.INTER_AREA`` when downscaling.
    - Converts BGRA -> RGBA with opaque alpha (255) and returns contiguous bytes.
    """
    if bgra_client.ndim != 3 or bgra_client.shape[2] != 4:
        raise ValueError(f"Expected BGRA array with shape (H, W, 4), got {bgra_client.shape}")

    h, w = int(bgra_client.shape[0]), int(bgra_client.shape[1])
    if h <= 0 or w <= 0:
        raise ValueError(f"Empty frame dimensions: {w}x{h}")

    raw_bgra = np.ascontiguousarray(bgra_client, dtype=np.uint8)

    k = min(h, max(1, int(max_height)))
    scale = k / float(h)
    w_scaled = max(1, int(round(w * scale)))
    L = int(round(0.5 * k))
    M = int(round(1.32 * k))
    R = int(round(0.42 * k))
    wide = w_scaled > (L + M + R)
    dst_w = (L + M + R) if wide else w_scaled
    dst_h = k

    if wide:
        if scale == 1.0:
            left_strip = raw_bgra[:, :L]
            mid_x0 = max(0, min(w - M, int(round(w / 2.0 - M / 2.0))))
            mid_strip = raw_bgra[:, mid_x0 : mid_x0 + M]
            right_strip = raw_bgra[:, w - R : w]
            stitched_bgra = np.concatenate((left_strip, mid_strip, right_strip), axis=1)
        else:
            lx1 = max(1, min(w, int(round(L / scale))))
            left_strip = cv2.resize(raw_bgra[:, :lx1], (L, k), interpolation=cv2.INTER_AREA)

            m_src_w = M / scale
            mx0 = max(0, int(round(w / 2.0 - m_src_w / 2.0)))
            mx1 = min(w, max(mx0 + 1, int(round(w / 2.0 + m_src_w / 2.0))))
            mid_strip = cv2.resize(raw_bgra[:, mx0:mx1], (M, k), interpolation=cv2.INTER_AREA)

            rx0 = max(0, min(w - 1, int(round(w - R / scale))))
            right_strip = cv2.resize(raw_bgra[:, rx0:w], (R, k), interpolation=cv2.INTER_AREA)

            stitched_bgra = np.concatenate((left_strip, mid_strip, right_strip), axis=1)
    else:
        if scale == 1.0 and dst_w == w and dst_h == h:
            stitched_bgra = raw_bgra
        else:
            stitched_bgra = cv2.resize(raw_bgra, (dst_w, dst_h), interpolation=cv2.INTER_AREA)

    rgba_arr = cv2.cvtColor(stitched_bgra, cv2.COLOR_BGRA2RGBA)
    rgba_arr[:, :, 3] = 255
    rgba_bytes = rgba_arr.tobytes()

    frame_dict: dict[str, Any] = {
        "k": k,
        "c": (L + M / 2.0) if wide else (w_scaled / 2.0),
        "l": 0,
        "r": dst_w,
        "y": 0,
        "full": True,
    }
    stitch = StitchMeta(
        wide=wide,
        src_w=w,
        src_h=h,
        dst_w=dst_w,
        dst_h=dst_h,
        L=L,
        M=M,
        R=R,
        scale=scale,
    )

    return PreparedFrame(
        rgba=rgba_bytes,
        width=dst_w,
        height=dst_h,
        frame=frame_dict,
        stitch=stitch,
        raw_bgra=raw_bgra,
    )


class RoiChangeDetector:
    """Sub-millisecond NumPy/OpenCV change detector for Scarlet Gambit UI regions.

    Monitors four semantic ROIs on the prepared Vision frame:
    - ``hand``: bottom card band (``y: 0.64..0.95``)
    - ``hud``: top score/round/money bar + plays/discards + bottom counters
    - ``shop``: center shop offers band (``y: 0.22..0.72``)
    - ``sidebar``: left and right Informants columns (``y: 0.10..0.88``)

    Combines a mean-absolute-difference gate (for broad visual changes) with a
    localized high-delta pixel count gate (so a single digit tick or raised card
    triggers immediately while micro-noise of ±1–4 LSBs is ignored).
    """

    def __init__(
        self,
        mad_threshold: float = 2.0,
        pixel_delta: int = 24,
        min_hot_samples: int = 18,
    ) -> None:
        self._mad_threshold = float(mad_threshold)
        self._pixel_delta = int(pixel_delta)
        self._min_hot_samples = int(min_hot_samples)
        self._last_shape: tuple[int, int] | None = None
        self._prev: dict[str, list[np.ndarray]] = {}

    def reset(self) -> None:
        """Clear cached ROI fingerprints so the next frame triggers all ROIs."""
        self._last_shape = None
        self._prev.clear()

    @staticmethod
    def _slice_roi(
        rgb: np.ndarray,
        y0: float,
        y1: float,
        x0: float,
        x1: float,
        stride_y: int,
        stride_x: int,
    ) -> np.ndarray:
        h, w = rgb.shape[:2]
        iy0 = max(0, min(h - 1, int(h * y0)))
        iy1 = max(iy0 + 1, min(h, int(h * y1)))
        ix0 = max(0, min(w - 1, int(w * x0)))
        ix1 = max(ix0 + 1, min(w, int(w * x1)))
        # Materialize compact contiguous fingerprint for SIMD cv2.absdiff
        return np.ascontiguousarray(rgb[iy0:iy1:stride_y, ix0:ix1:stride_x])

    def _extract_fingerprints(self, rgba_arr: np.ndarray) -> dict[str, list[np.ndarray]]:
        rgb = rgba_arr[:, :, :3]
        h, w = rgb.shape[:2]

        # Scale strides gently with resolution so 1080p stays <1 ms and small frames stay dense.
        s_coarse = max(1, min(6, h // 220))
        s_fine = max(1, min(4, h // 320))
        s_hand = max(1, min(5, h // 250))

        return {
            "hand": [
                self._slice_roi(rgb, 0.64, 0.95, 0.08, 0.92, s_hand, s_hand),
            ],
            "hud": [
                # Top bar: money (left), round/score/target (right)
                self._slice_roi(rgb, 0.02, 0.18, 0.00, 1.00, s_fine, s_fine),
                # Plays / discards action counters
                self._slice_roi(rgb, 0.60, 0.67, 0.25, 0.75, s_fine, s_fine),
                # Bottom hand-size / deck-left / reroll counters
                self._slice_roi(rgb, 0.87, 0.97, 0.22, 0.86, s_fine, s_fine),
            ],
            "shop": [
                self._slice_roi(rgb, 0.22, 0.72, 0.16, 0.84, s_coarse, s_coarse),
            ],
            "sidebar": [
                # Left Informants column
                self._slice_roi(rgb, 0.10, 0.88, 0.00, 0.26, s_coarse, s_coarse),
                # Right sidebar / secondary column
                self._slice_roi(rgb, 0.10, 0.88, 0.78, 1.00, s_coarse, s_coarse),
            ],
        }

    def _patch_changed(self, cur: np.ndarray, prev: np.ndarray) -> bool:
        if cur.shape != prev.shape:
            return True
        diff = cv2.absdiff(cur, prev)
        # Fast SIMD channel mean via OpenCV (avoids Python/float64 reduction overhead)
        mean_bgr = cv2.mean(diff)
        mad = (mean_bgr[0] + mean_bgr[1] + mean_bgr[2]) / 3.0
        if mad >= self._mad_threshold:
            return True
        # Catch small sharp changes (single digit tick, raised card edge) while ignoring micro-noise
        hot = int(np.count_nonzero(diff >= self._pixel_delta))
        return hot >= self._min_hot_samples

    def check(self, rgba_arr: np.ndarray, force: bool = False) -> list[str]:
        """Compare ``rgba_arr`` against prior fingerprints and return changed ROI names.

        Returns an empty list when no monitored ROI changed. Always returns all
        ROIs on the first frame, after resolution changes, or when ``force=True``.
        """
        if rgba_arr.ndim != 3 or rgba_arr.shape[2] < 3:
            raise ValueError(f"Expected (H, W, 3|4) array, got {rgba_arr.shape}")

        shape = (int(rgba_arr.shape[0]), int(rgba_arr.shape[1]))
        current = self._extract_fingerprints(rgba_arr)

        if force or not self._prev or self._last_shape != shape:
            self._prev = current
            self._last_shape = shape
            return list(ALL_ROIS)

        changed: list[str] = []
        for roi_name in ALL_ROIS:
            cur_patches = current[roi_name]
            prev_patches = self._prev.get(roi_name)
            if prev_patches is None or len(prev_patches) != len(cur_patches):
                changed.append(roi_name)
                self._prev[roi_name] = cur_patches
                continue

            if any(self._patch_changed(c, p) for c, p in zip(cur_patches, prev_patches)):
                changed.append(roi_name)
                self._prev[roi_name] = cur_patches

        return changed
