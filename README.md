# Scarlet Gambit Helper

A real-time companion, move/shop optimizer, pixel-based screen reader, and optional native Windows **click-through in-game overlay** for **Scarlet Gambit** (the poker-hand roguelike minigame in *Silver Palace*).

Runs completely locally on your PC with zero external runtime dependencies — nothing leaves your machine and it never clicks, injects into, or touches the game.

> **Branch Guide:**
> - `main` — Standalone single-file HTML/browser edition (`Scarlet Gambit Helper.html` only, zero Python setup).
> - `phase-4-desktop` (this branch) — Full **Phase 4 Desktop Companion & In-Game Overlay** edition (includes both the standalone HTML app and the native Windows capture + click-through overlay host).

---

## Features

- **Play & Discard Solver (`src/engine`)**
  - Models all 9 hand types, 4 suits (`Rose`, `Feather`, `Snowflake`, `Moon`), Insignias, Emotions, 72 Informants, and 18 Wax Seals.
  - Evaluates immediate wins and uses Monte Carlo rollouts (`solve`) to recommend optimal plays and discards, including `Sacrifice` shatter risk and retriggers (`Encore`, `Odd`, `Even`).
  - Step-by-step `Chips × Integrity` breakdown, Informant ordering advice (`orderTip`), Wax Seal target tips (`sealTip`), and automatic score-mismatch diagnostics (`diagnose` + `explainGap`).
- **Table Service Shop Advisor**
  - Simulates upcoming rounds to recommend Informants, Lagers, Wax Seals, multi-item baskets, and Informant swaps when slots are full.
- **Native Windows Desktop Companion & Click-Through Overlay (`desktop/`, Phase 4)**
  - **Lossless Windows Graphics Capture (WGC)** (`desktop/capture`): Auto-attaches to *Silver Palace* (with automatic `PrintWindow` fallback), strips Win32 titlebar/borders to exact client-rect coordinates, handles 21:9/32:9 ultrawide 3-strip stitching, and uses sub-2ms ROI change detection to stream up to 15 FPS raw RGBA frames over local loopback WebSockets with zero browser share prompt.
  - **Click-Through In-Game Overlay (`desktop/overlay`)**: Frameless layered Win32 window (`WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE`) locked pixel-exact to the game client area at ~15 Hz. Renders glowing **PLAY #1 / DISCARD** highlights directly over your cards, **BUY / SWAP** frames in Table Service, and an optional compact floating HUD banner (plus a **Highlights-Only** mode so you never have to glance at a second monitor).
  - **Global Hotkeys**:
    - `Alt+H` — Toggle In-Game Overlay On/Off
    - `Alt+C` — Toggle Highlights-Only vs. Full Overlay HUD
    - `Alt+S` — Save Lossless Debug Snapshot (PNG + full JSON state) directly to disk
  - **1-Click Local Disk Snapshots (`snapshots/`)**: Saves lossless client-rect PNG + clean UTF-8 state/vision JSON straight to `snapshots/` with a subtle on-screen confirmation toast and 1-click Explorer folder access.
- **Live Browser Screen Reader & Vision Inspector (`src/vision`, `src/ui/inspector.ts`)**
  - Zero-dependency pixel CV running in an inline Web Worker — works seamlessly with either the Phase 4 native WGC bridge or standalone browser `getDisplayMedia`, clipboard paste (`Ctrl+V`), drag-and-drop, and file upload.
  - Built-in **Vision Inspector & Calibration** drawer with live ROI bounding boxes and persisted viewport calibration sliders.
- **Pure Sync State Machine & Persistence (`src/sync`)**
  - High-FPS time-aware live frame reconciliation, automatic round/shop transitions, `localStorage` persistence, and a persisted 40-step Undo stack.

---

## Quick Start

### Option A: Phase 4 Desktop Companion + In-Game Overlay (Recommended on Windows)
Double-click **`Launch Scarlet Gambit Helper.bat`**!
- Automatically builds `dist/index.html` if missing, sets up `desktop/.venv` from `desktop/requirements.txt` on first run, starts the local loopback host + click-through overlay, and opens the companion in a sleek frameless app window (Edge/Chrome `--app` mode).
- Launch *Silver Palace* (borderless windowed or windowed mode) — the companion auto-attaches to the game window, highlights recommended cards/shop picks in-game, and responds to `Alt+H`, `Alt+C`, and `Alt+S`.

Or launch from a terminal:
```powershell
npm.cmd run desktop
```

Useful CLI flags for `desktop/main.py`:
```powershell
# Headless bridge only (no browser window, no Win32 overlay)
desktop\.venv\Scripts\python.exe desktop/main.py --port 17845 --no-browser --no-overlay

# Pair with Vite dev server for live frontend iteration
desktop\.venv\Scripts\python.exe desktop/main.py --dev-url http://localhost:5173
```

### Option B: Standalone Browser App (No Python required)
Open **`Scarlet Gambit Helper.html`** directly in Chrome, Edge, or Firefox:
1. Click **Watch my screen** and share the monitor or window running the game (or paste screenshots with `Ctrl+V`).
2. Follow the highlighted **Play** / **Discard** suggestions, or click cards / use 2-key shortcuts (`K M` = King of Moon, `0 R` = 10 of Rose, `Enter` = confirm).

---

## Development

Requires Node.js 20+ (and Python 3.11+ for the Phase 4 desktop host).

```powershell
# Install frontend dev dependencies
npm.cmd install

# Type-check (strict TypeScript)
npm.cmd run typecheck

# Run full frontend Vitest suite (engine, vision, sync, overlay-mapper)
npm.cmd run test

# Run Phase 4 Python desktop host test suite (capture, overlay, storage, server)
npm.cmd run desktop:test

# Build production single-file bundle -> dist/index.html + Scarlet Gambit Helper.html
npm.cmd run build

# Start Vite dev server
npm.cmd run dev

# Start Phase 4 Desktop Companion
npm.cmd run desktop
```

> On Windows PowerShell with restricted script execution, use `npm.cmd` instead of `npm`.

---

## Project Structure

```text
├── Launch Scarlet Gambit Helper.bat  # 1-click Windows launcher (auto-setup + launch)
├── Scarlet Gambit Helper.html        # Built standalone single-file HTML bundle
├── index.html                        # Vite entry HTML (+ Phase 4 Desktop & Overlay control bar)
├── desktop/
│   ├── main.py                       # Desktop host entry point, CLI flags, Edge/Chrome --app launcher
│   ├── server.py                     # Single-port loopback HTTP + binary/JSON WebSocket bridge
│   ├── config.py                     # Persisted desktop/overlay/hotkey config (config.local.json)
│   ├── win32_window.py               # Per-Monitor DPI v2, window discovery, client-rect border math
│   ├── requirements.txt              # Python desktop host dependencies
│   ├── capture/                      # Windows Graphics Capture (WGC), PrintWindow fallback, ROI diffing
│   ├── overlay/                      # Click-through layered Win32 overlay, Pillow renderer, hotkeys, snapshots
│   └── tests/                        # Pytest suites (capture, overlay, storage, server)
├── scripts/sync-standalone.mjs       # Syncs dist/index.html -> Scarlet Gambit Helper.html
├── src/
│   ├── engine/                       # Rules, scoring, Monte Carlo solver, shop advisor, solver worker
│   ├── vision/                       # Pixel CV templates, card/shop/sidebar OCR, full card boxes, worker
│   ├── sync/                         # State schema, persistence, undo ring, time-aware live reconciler
│   └── ui/                           # App controller, native WS bridge, overlay mapper, Vision Inspector
└── tests/
    ├── engine/scoring.test.ts        # Scoring rules, solver, shop, and real-game regression tests
    ├── vision/vision.test.ts         # Templates, calibration, visual order, insignia, sidebar, debug ROIs
    ├── sync/sync.test.ts             # Debouncing (700ms + high-FPS native), round+shop replay, auto-fix
    └── ui/overlay-mapper.test.ts     # Ultrawide coordinate unmapping & overlay highlight generation
```
