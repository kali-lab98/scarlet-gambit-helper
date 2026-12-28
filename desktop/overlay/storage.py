"""Native local disk storage for lossless Scarlet Gambit debug snapshots."""

from __future__ import annotations

import base64
from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path
import re
from typing import Any

import numpy as np
from PIL import Image

_TAG_SAFE_RE = re.compile(r"[^A-Za-z0-9_-]+")
_STRIPPED_DATA_URL_KEYS = frozenset(
    {
        "framePngDataUrl",
        "frame_png_data_url",
        "imageDataUrl",
        "image_data_url",
        "pngDataUrl",
        "png_data_url",
        "dataUrl",
        "data_url",
    }
)


@dataclass
class SnapshotResult:
    """Result of saving a snapshot pair (lossless PNG + structured JSON) to disk."""

    ok: bool
    png_path: str | None = None
    json_path: str | None = None
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """Serialize snapshot result to a dictionary."""
        return {
            "ok": self.ok,
            "png_path": self.png_path,
            "json_path": self.json_path,
            "error": self.error,
        }


def _sanitize_tag(tag: str) -> str:
    cleaned = _TAG_SAFE_RE.sub("_", str(tag or "").strip()).strip("_")
    return cleaned[:48] if cleaned else "snapshot"


def _strip_large_data_urls(obj: Any) -> Any:
    """Recursively omit bulky base64 image data URLs so snapshot JSON stays clean."""
    if isinstance(obj, dict):
        cleaned: dict[str, Any] = {}
        for key, value in obj.items():
            if key in _STRIPPED_DATA_URL_KEYS and isinstance(value, str):
                continue
            if isinstance(value, str) and value.startswith("data:image/") and len(value) > 256:
                continue
            cleaned[key] = _strip_large_data_urls(value)
        return cleaned
    if isinstance(obj, list):
        return [_strip_large_data_urls(item) for item in obj]
    if isinstance(obj, tuple):
        return [_strip_large_data_urls(item) for item in obj]
    return obj


def _decode_png_data_url(data_url: str) -> bytes | None:
    if not isinstance(data_url, str) or "base64," not in data_url:
        return None
    _, b64_part = data_url.split("base64,", 1)
    try:
        return base64.b64decode(b64_part, validate=False)
    except Exception:
        return None


def _bgra_to_rgb_image(bgra_frame: np.ndarray) -> Image.Image:
    arr = np.asarray(bgra_frame)
    if arr.ndim != 3 or arr.shape[2] not in (3, 4):
        raise ValueError(
            f"Expected BGRA/BGR image with shape (H, W, 3|4), got {arr.shape!r}"
        )
    if arr.dtype != np.uint8:
        arr = np.clip(arr, 0, 255).astype(np.uint8)
    # Convert BGRA/BGR -> RGB (lossless, immune to WGC alpha=0 artifacts)
    rgb = np.ascontiguousarray(arr[:, :, [2, 1, 0]])
    return Image.fromarray(rgb, mode="RGB")


class SnapshotStorage:
    """Saves lossless PNG screenshots paired with clean UTF-8 JSON state dumps."""

    def __init__(self, base_dir: str | Path) -> None:
        self.base_dir = Path(base_dir)

    def _allocate_stem(self, tag: str) -> tuple[str, datetime]:
        now = datetime.now()
        ms = now.microsecond // 1000
        safe_tag = _sanitize_tag(tag)
        base_stem = f"{now:%Y%m%d_%H%M%S}_{ms:03d}_{safe_tag}"
        stem = base_stem
        suffix = 1
        while (self.base_dir / f"{stem}.json").exists() or (self.base_dir / f"{stem}.png").exists():
            stem = f"{base_stem}_{suffix}"
            suffix += 1
        return stem, now

    def save_snapshot(
        self,
        bgra_frame: np.ndarray | None,
        state_data: dict[str, Any] | None,
        tag: str = "snapshot",
    ) -> SnapshotResult:
        """Persist a lossless PNG frame (when provided) and clean UTF-8 JSON metadata."""
        png_path: Path | None = None
        json_path: Path | None = None
        frame_size: list[int] | None = None

        try:
            self.base_dir.mkdir(parents=True, exist_ok=True)
            stem, saved_at = self._allocate_stem(tag)
            data_dict = dict(state_data) if isinstance(state_data, dict) else {}

            if bgra_frame is not None:
                img = _bgra_to_rgb_image(bgra_frame)
                frame_size = [img.width, img.height]
                png_path = self.base_dir / f"{stem}.png"
                img.save(png_path, format="PNG", compress_level=6)
            else:
                raw_url = data_dict.get("framePngDataUrl") or data_dict.get("frame_png_data_url")
                if isinstance(raw_url, str):
                    png_bytes = _decode_png_data_url(raw_url)
                    if png_bytes:
                        png_path = self.base_dir / f"{stem}.png"
                        png_path.write_bytes(png_bytes)

            clean_state = _strip_large_data_urls(data_dict)
            if not isinstance(clean_state, dict):
                clean_state = {"data": clean_state}

            clean_state.setdefault(
                "snapshotMeta",
                {
                    "savedAt": saved_at.isoformat(timespec="milliseconds"),
                    "tag": _sanitize_tag(tag),
                    "pngFile": png_path.name if png_path is not None else None,
                    "frameSize": frame_size,
                },
            )

            json_path = self.base_dir / f"{stem}.json"
            json_text = json.dumps(clean_state, indent=2, ensure_ascii=False, default=str)
            json_path.write_text(json_text, encoding="utf-8")

            return SnapshotResult(
                ok=True,
                png_path=str(png_path) if png_path is not None else None,
                json_path=str(json_path),
                error=None,
            )
        except Exception as exc:
            return SnapshotResult(
                ok=False,
                png_path=str(png_path) if png_path is not None and png_path.exists() else None,
                json_path=str(json_path) if json_path is not None and json_path.exists() else None,
                error=str(exc),
            )

    def open_folder(self) -> bool:
        """Open the snapshot directory in Windows Explorer."""
        try:
            self.base_dir.mkdir(parents=True, exist_ok=True)
            if hasattr(os, "startfile"):
                os.startfile(str(self.base_dir))
                return True
            return False
        except Exception:
            return False
