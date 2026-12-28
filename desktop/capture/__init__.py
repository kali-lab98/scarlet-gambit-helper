"""Native Windows screen capture, ultrawide frame stitching, and ROI diffing."""

from __future__ import annotations

from .engine import CapturedFramePacket, WindowCaptureEngine
from .roi import PreparedFrame, RoiChangeDetector, StitchMeta, prepare_vision_frame

__all__ = [
    "CapturedFramePacket",
    "PreparedFrame",
    "RoiChangeDetector",
    "StitchMeta",
    "WindowCaptureEngine",
    "prepare_vision_frame",
]
