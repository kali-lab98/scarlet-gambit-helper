# Scarlet Gambit Helper

A real-time companion, move/shop optimizer, and pixel-based screen reader for **Scarlet Gambit** (the poker-hand roguelike minigame in *Silver Palace*).

Runs completely locally in your browser with zero external runtime dependencies — nothing leaves your PC and it never clicks, injects into, or touches the game.

---

## Features

- **Play & Discard Solver (`src/engine`)**
  - Models all 9 hand types, 4 suits (`Rose`, `Feather`, `Snowflake`, `Moon`), Insignias, Emotions, 72 Informants, and 18 Wax Seals.
  - Evaluates immediate wins and uses Monte Carlo rollouts (`solve`) to recommend optimal plays and discards, including `Sacrifice` shatter risk and retriggers (`Encore`, `Odd`, `Even`).
  - Step-by-step `Chips × Integrity` breakdown, Informant ordering advice (`orderTip`), Wax Seal target tips (`sealTip`), and automatic score-mismatch diagnostics (`diagnose` + `explainGap`).
- **Table Service Shop Advisor**
  - Simulates upcoming rounds to recommend Informants, Lagers, Wax Seals, multi-item baskets, and Informant swaps when slots are full.
- **Live Screen Reader & Vision Inspector (`src/vision`, `src/ui/inspector.ts`)**
  - Zero-dependency pixel CV running in an inline Web Worker (`getDisplayMedia`, clipboard paste `Ctrl+V`, drag-and-drop, or file upload).
  - Reads cards (rank, suit, raised state, left-to-right screen order, Insignia watermarks), HUD counters, Table Service shop offers/prices, and owned Informants sidebar slots.
  - Built-in **Vision Inspector & Calibration** drawer with live ROI bounding boxes, persisted viewport calibration sliders, and 1-click JSON + PNG snapshot export.
- **Pure Sync State Machine & Persistence (`src/sync`)**
  - Debounced live frame reconciliation, automatic round/shop transitions, `localStorage` persistence, and a persisted 40-step Undo stack.

---

## Quick Start

### Use the standalone app (no install required)
Open **`Scarlet Gambit Helper.html`** directly in Chrome, Edge, or Firefox:
1. Click **Watch my screen** and share the monitor or window running the game (or paste screenshots with `Ctrl+V`).
2. Follow the highlighted **Play** / **Discard** suggestions, or click cards / use 2-key shortcuts (`K M` = King of Moon, `0 R` = 10 of Rose, `Enter` = confirm).
3. If your game runs windowed or scaled, expand **Vision Inspector & Calibration** to adjust viewport crop and inspect detected ROIs.

---

## Development

Requires Node.js 20+.

```bash
# Install dev dependencies
npm install

# Start Vite dev server
npm run dev

# Type-check (strict TypeScript)
npm run typecheck

# Run full 3-layer test suite (engine, vision, sync)
npm test

# Build production single-file bundle -> dist/index.html + Scarlet Gambit Helper.html
npm run build
```

> On Windows PowerShell with restricted script execution, use `npm.cmd` instead of `npm`.

---

## Project Structure

```text
├── Scarlet Gambit Helper.html   # Built standalone single-file HTML bundle
├── index.html                   # Vite entry HTML
├── scripts/sync-standalone.mjs  # Syncs dist/index.html -> Scarlet Gambit Helper.html
├── src/
│   ├── engine/                  # Rules, scoring, Monte Carlo solver, shop advisor, solver worker
│   ├── vision/                  # Pixel CV templates, card/shop/sidebar OCR, calibration, vision worker
│   ├── sync/                    # State schema, persistence, undo ring, pure live-watch reconciler
│   └── ui/                      # App controller, screen capture, Vision Inspector, ticker worker
└── tests/
    ├── engine/scoring.test.ts   # Scoring rules, solver, shop, and real-game regression tests
    ├── vision/vision.test.ts    # Templates, calibration, visual order, insignia, sidebar, debug ROIs
    └── sync/sync.test.ts        # Debouncing, full round+shop replay, score auto-fix, state resets
```
