"""Tests for native local disk snapshot storage."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image

from desktop.overlay.storage import SnapshotResult, SnapshotStorage


class TestSnapshotStorage:
    def test_save_snapshot_with_bgra_frame_and_clean_json(self, tmp_path: Path) -> None:
        storage = SnapshotStorage(tmp_path / "snapshots")

        # Build a synthetic BGRA image with distinct B, G, R channels & alpha=0 to verify WGC alpha safety
        bgra = np.zeros((48, 64, 4), dtype=np.uint8)
        bgra[:, :, 0] = 30   # B
        bgra[:, :, 1] = 140  # G
        bgra[:, :, 2] = 220  # R
        bgra[:, :, 3] = 0    # Alpha=0 shouldn't turn PNG transparent/blank

        state = {
            "state": {"round": 4, "score": 1200, "target": 2400},
            "runtime": {"seenN": 3},
            "calibration": {"rankThresh": 0.65},
            "lastReading": {"hand": ["A♠", "K♠"]},
            "framePngDataUrl": "data:image/png;base64," + ("A" * 1024),
            "nested": {"dataUrl": "data:image/jpeg;base64," + ("B" * 1024), "keep": "ok"},
        }

        res = storage.save_snapshot(bgra, state, tag="round 4 / test!")
        assert isinstance(res, SnapshotResult)
        assert res.ok is True
        assert res.error is None
        assert res.png_path is not None
        assert res.json_path is not None

        png_file = Path(res.png_path)
        json_file = Path(res.json_path)
        assert png_file.exists()
        assert json_file.exists()
        assert "round_4_test" in png_file.stem
        assert png_file.stem == json_file.stem

        # Verify lossless RGB fidelity (BGRA -> RGB)
        with Image.open(png_file) as saved_img:
            assert saved_img.format == "PNG"
            assert saved_img.size == (64, 48)
            rgb = np.asarray(saved_img.convert("RGB"), dtype=np.uint8)
            assert tuple(int(v) for v in rgb[10, 10]) == (220, 140, 30)

        # Verify clean pretty-printed JSON with bulky data URLs stripped
        parsed = json.loads(json_file.read_text(encoding="utf-8"))
        assert parsed["state"]["round"] == 4
        assert parsed["nested"]["keep"] == "ok"
        assert "framePngDataUrl" not in parsed
        assert "dataUrl" not in parsed["nested"]
        assert parsed["snapshotMeta"]["pngFile"] == png_file.name
        assert parsed["snapshotMeta"]["frameSize"] == [64, 48]

        # Verify to_dict()
        as_dict = res.to_dict()
        assert as_dict["ok"] is True
        assert as_dict["png_path"] == str(png_file)
        assert as_dict["json_path"] == str(json_file)

    def test_save_snapshot_data_url_fallback(self, tmp_path: Path) -> None:
        storage = SnapshotStorage(tmp_path)

        # Encode a tiny valid PNG into a data URL
        buf = io.BytesIO()
        Image.new("RGB", (16, 12), (242, 201, 107)).save(buf, format="PNG")
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        data_url = f"data:image/png;base64,{b64}"

        res = storage.save_snapshot(
            None,
            {"state": {"round": 1}, "framePngDataUrl": data_url},
            tag="fallback",
        )
        assert res.ok is True
        assert res.png_path is not None
        assert res.json_path is not None

        with Image.open(res.png_path) as saved:
            assert saved.size == (16, 12)
            assert saved.getpixel((5, 5)) == (242, 201, 107)

        parsed = json.loads(Path(res.json_path).read_text(encoding="utf-8"))
        assert "framePngDataUrl" not in parsed

    def test_save_snapshot_json_only_and_unique_stems(self, tmp_path: Path) -> None:
        storage = SnapshotStorage(tmp_path)

        r1 = storage.save_snapshot(None, {"round": 1}, tag="manual")
        r2 = storage.save_snapshot(None, {"round": 2}, tag="manual")
        assert r1.ok and r2.ok
        assert r1.png_path is None
        assert r2.png_path is None
        assert r1.json_path is not None and r2.json_path is not None
        assert r1.json_path != r2.json_path
        assert Path(r1.json_path).exists()
        assert Path(r2.json_path).exists()
