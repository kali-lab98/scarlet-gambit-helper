"""Entry point for the Scarlet Gambit Helper Phase 4 Desktop Host."""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
import os
import shutil
import signal
import subprocess
import sys
import webbrowser
from pathlib import Path
from typing import Sequence
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

# Ensure repo root is on sys.path whether run as `python desktop/main.py` or `python -m desktop.main`.
_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from desktop.config import (  # noqa: E402
    DEFAULT_CONFIG_PATH,
    DesktopConfig,
    load_config,
    resolve_snapshots_dir,
)
from desktop.overlay import (  # noqa: E402
    GlobalHotkeyManager,
    NativeOverlayWindow,
    SnapshotStorage,
)
from desktop.server import DesktopBridgeServer, NullOverlay  # noqa: E402
from desktop.win32_window import enable_dpi_awareness  # noqa: E402

logger = logging.getLogger("scarlet.desktop.main")


def _find_chromium_app_browser() -> str | None:
    """Return path to Microsoft Edge (preferred) or Google Chrome for `--app` mode."""
    program_files = os.environ.get("ProgramFiles", r"C:\Program Files")
    program_files_x86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
    local_app_data = os.environ.get("LOCALAPPDATA", "")

    candidates = [
        Path(program_files_x86) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(program_files) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(local_app_data) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(program_files) / "Google" / "Chrome" / "Application" / "chrome.exe",
        Path(program_files_x86) / "Google" / "Chrome" / "Application" / "chrome.exe",
        Path(local_app_data) / "Google" / "Chrome" / "Application" / "chrome.exe",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)

    for exe in ("msedge", "chrome"):
        found = shutil.which(exe)
        if found:
            return found
    return None


def build_companion_url(bound_port: int, dev_url: str | None = None) -> str:
    """Build the companion UI launch URL for either local bridge or Vite dev server."""
    if not dev_url:
        return f"http://127.0.0.1:{bound_port}/?desktop=1"
    parsed = urlsplit(dev_url)
    params = dict(parse_qsl(parsed.query, keep_blank_values=True))
    params["desktop"] = "1"
    params["ws"] = f"ws://127.0.0.1:{bound_port}/ws"
    return urlunsplit(
        (parsed.scheme, parsed.netloc, parsed.path or "/", urlencode(params), parsed.fragment)
    )


def launch_companion_window(url: str) -> subprocess.Popen[bytes] | None:
    """Launch the companion UI in Edge/Chrome `--app` mode, falling back to default browser."""
    browser = _find_chromium_app_browser()
    if browser:
        try:
            creationflags = getattr(subprocess, "DETACHED_PROCESS", 0)
            return subprocess.Popen(
                [browser, f"--app={url}", "--window-size=1220,860"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creationflags,
            )
        except OSError as exc:
            logger.warning("Failed to launch app window via %s: %s", browser, exc)

    webbrowser.open(url)
    return None


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="scarlet-gambit-desktop",
        description="Scarlet Gambit Helper Phase 4 Desktop Host & In-Game Overlay",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help="Loopback HTTP/WS port (default from config.local.json or 17845; 0 = ephemeral)",
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Run bridge headless without opening the companion app window",
    )
    parser.add_argument(
        "--no-overlay",
        action="store_true",
        help="Disable the native Win32 click-through overlay (useful for headless testing)",
    )
    parser.add_argument(
        "--dev-url",
        type=str,
        default=None,
        help="Optional Vite dev server URL (e.g. http://localhost:5173) to open in app mode",
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=DEFAULT_CONFIG_PATH,
        help="Path to local desktop config JSON file",
    )
    parser.add_argument(
        "--log-level",
        type=str,
        default="INFO",
        choices=("DEBUG", "INFO", "WARNING", "ERROR"),
        help="Logging verbosity",
    )
    return parser.parse_args(argv)


def _build_hotkey_bindings(cfg: DesktopConfig) -> dict[str, str]:
    return {
        "toggle_overlay": cfg.hotkey_toggle_overlay,
        "toggle_highlights": cfg.hotkey_toggle_highlights,
        "save_snapshot": cfg.hotkey_save_snapshot,
    }


async def run_desktop_host(args: argparse.Namespace) -> int:
    enable_dpi_awareness()

    cfg = load_config(args.config)
    overlay: NativeOverlayWindow | NullOverlay = (
        NullOverlay() if args.no_overlay else NativeOverlayWindow()
    )
    storage = SnapshotStorage(resolve_snapshots_dir(cfg, repo_root=_REPO_ROOT))

    hotkey_holder: list[GlobalHotkeyManager | None] = [None]
    server_holder: list[DesktopBridgeServer | None] = [None]

    def _rebind_hotkeys(bindings: dict[str, str]) -> dict[str, bool]:
        if hotkey_holder[0] is not None:
            with contextlib.suppress(Exception):
                hotkey_holder[0].stop()
            hotkey_holder[0] = None
        srv = server_holder[0]
        if srv is None or args.no_overlay:
            return {k: False for k in bindings}
        mgr = GlobalHotkeyManager(bindings, srv.handle_hotkey)
        status = mgr.start()
        hotkey_holder[0] = mgr
        return status

    server = DesktopBridgeServer(
        config=cfg,
        config_path=args.config,
        repo_root=_REPO_ROOT,
        port=args.port,
        overlay=overlay,
        storage=storage,
        hotkey_rebind=_rebind_hotkeys,
    )
    server_holder[0] = server

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()

    def _request_stop(*_sig_args: object) -> None:
        loop.call_soon_threadsafe(stop_event.set)

    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is None:
            continue
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except (NotImplementedError, RuntimeError):
            with contextlib.suppress(ValueError, OSError):
                signal.signal(sig, _request_stop)

    try:
        overlay.start()
        bound_port = await server.start()

        if not args.no_overlay:
            try:
                mgr = GlobalHotkeyManager(_build_hotkey_bindings(cfg), server.handle_hotkey)
                reg_status = mgr.start()
                hotkey_holder[0] = mgr
                server.set_hotkey_status(reg_status)
            except Exception as exc:
                logger.warning("Global hotkeys unavailable: %s", exc)

        companion_url = build_companion_url(bound_port, args.dev_url)
        print(f"Scarlet Gambit Helper Desktop Host ready on {companion_url}")
        print(f"  WebSocket bridge : ws://127.0.0.1:{bound_port}/ws")
        print(f"  Snapshots folder : {server.snapshots_dir}")
        print(
            f"  Hotkeys          : {cfg.hotkey_toggle_overlay} (Overlay) | "
            f"{cfg.hotkey_toggle_highlights} (Highlights Only) | "
            f"{cfg.hotkey_save_snapshot} (Save Snapshot)"
        )
        print("Press Ctrl+C to stop.")

        if not args.no_browser:
            launch_companion_window(companion_url)

        await stop_event.wait()
        return 0
    finally:
        if hotkey_holder[0] is not None:
            with contextlib.suppress(Exception):
                hotkey_holder[0].stop()
        await server.stop()
        with contextlib.suppress(Exception):
            overlay.stop()


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(
        level=getattr(logging, args.log_level, logging.INFO),
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )
    try:
        return asyncio.run(run_desktop_host(args))
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
