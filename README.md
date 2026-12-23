# Chess.com → Lichess Analyzer (Chrome / Edge / Brave Extension)

A Manifest V3 browser extension that automatically detects when your game finishes on **Chess.com**, extracts its PGN, submits it to **Lichess computer analysis** via [`https://lichess.org/paste`](https://lichess.org/paste), and displays the full results right over Chess.com and inside the extension popup.

> Strictly post-game only — it never reads or evaluates moves during an active game.

## Features

- **Automatic game-over detection** on Chess.com live, daily, and game-analysis pages (with SPA navigation support and deduplication so each game is analyzed once).
- **Multi-strategy PGN extraction**:
  1. Official Chess.com Public API (`api.chess.com/pub/player/...`)
  2. Direct Chess.com move-list DOM reconstruction (handles Web Component Shadow DOM & piece figurines)
  3. Share → PGN modal fallback on manual trigger
- **True `lichess.org/paste` integration**:
  - Opens `https://lichess.org/paste` (in a background tab by default, only when initiated by the extension — never touches your own Lichess tabs).
  - Fills the PGN, enables **"Request a computer analysis"**, and submits the form.
  - Detects redirects to `https://lichess.org/{gameId}` and polls Lichess until Stockfish finishes analyzing (with JSON export, `_ids` NDJSON, annotated PGN `[%eval]`, and DOM summary fallbacks).
- **Rich results panel (Shadow DOM overlay on Chess.com + Popup dashboard)**:
  - **Accuracy %** and **Average Centipawn Loss (ACPL)** for White and Black (highlighting **YOU**)
  - **Inaccuracy (`?!`), Mistake (`?`), and Blunder (`??`)** counts
  - Interactive **Advantage Evaluation Graph** (click blunder/mistake dots to jump straight to that move on Lichess!)
  - **Key Moments list** with filters (`Mine`, `? / ??`, `All`) showing eval swings and best-move suggestions; click any move to open `https://lichess.org/{gameId}#{ply}`
  - Copy formatted summary or annotated Lichess PGN
  - Recent games history & live toolbar badge showing your accuracy %
- **Manual PGN mode** in the popup so you can paste any PGN and send it through the same pipeline.
- **No build step, no external servers, zero tracking.**

## Installation (Developer Mode)

1. Open your Chromium browser (`chrome://extensions`, `edge://extensions`, or `brave://extensions`).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select this folder:
   ```
   chess-lichess-analyzer/
   ```
5. Make sure you are **signed in to a free Lichess account** (`https://lichess.org/login`) — Lichess requires a logged-in account to run server-side computer analysis on imported games. (If you're signed out, the extension lets you either sign in or import the game anyway to use Lichess's local browser Stockfish.)

## Settings

Click the extension icon → **Settings**:

- **Auto-analyze finished games** (default: On)
- **Run Lichess tab in background** (default: On — opens `lichess.org/paste` with `active: false` and never steals focus)
- **Auto-close Lichess tab when done** (default: On — safely closes only the extension's unvisited temporary tab; never closes pre-existing Lichess tabs or tabs you switched to)
- **Show Chess.com overlay panel** (default: On)
- **Chess.com username (optional)**: speeds up Public API lookup and always highlights your side.

## Project Structure

```
chess-lichess-analyzer/
├── manifest.json               # Manifest V3 configuration
├── background.js               # Service worker: jobs, /paste tab lifecycle, polling, cache
├── shared/
│   ├── pgn-utils.js            # PGN parsing, building, validation, URL helpers
│   ├── analysis-parser.js      # Lichess JSON & PGN-eval parsers, win%/accuracy math
│   └── tab-lifecycle.js        # Pure MV3 tab ownership, state machine & backoff helpers
├── content/
│   ├── chesscom.js             # Game-over detection, PGN extraction, Shadow DOM overlay
│   └── lichess.js              # Extension-scoped lichess.org/paste auto-submit & DOM fallback
├── popup/
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
├── icons/                      # 16, 32, 48, 128 px PNG icons
└── tests/
    └── run-tests.mjs           # Pure logic tests (run with `gjs -m` or `node`)
```

## Notes & Troubleshooting

- **CAPTCHA / verification**: If Lichess ever presents a bot check, verification prompt, or expired login session, the extension does **not** steal focus from Chess.com — it shows a browser notification (and marks the overlay/popup with `!`) so you can click to open the tab and complete it directly.
- **MV3 background reliability**: Active jobs and all owned temporary tab IDs (initial `/paste` tab, spawned child tabs, and `tabs.onReplaced` swaps) are persisted in `chrome.storage.local` and backed by `chrome.alarms`, so analysis continues and tabs are cleaned up even if Chrome suspends and restarts the service worker.
- **Complete analysis detection & diagnostics**: Lichess's export API does not expose a definitive `analysisComplete` boolean (and standard exports usually omit per-ply `depth`, though `depth` is tracked whenever present). The extension therefore never finalizes on a single complete-looking response or on `.advice-summary` alone: it checks live DOM in-progress state first, hashes **every** ply's `eval`/`mate`, `depth`, `best`, `variation`, and `judgment`, tracks both players' accuracies and ACPL across every poll, and requires at least **3 consecutive identical polls spanning ≥ 20 seconds** before finalizing (with stricter 4-poll / 30s rules for near-complete or PGN fallbacks and 8 retries / 60s for DOM fallback). You can inspect or export the full per-poll trace via **Settings → Copy Latest Diagnostic Log**.
- **Game not showing in overlay yet?**: Chess.com's UI changes periodically; click the extension icon → **Analyze Current Chess.com Game** to trigger extraction (which also checks the Share → PGN dialog), or paste the PGN manually in the popup.
- **Accuracy source**: Whenever Lichess's API returns server-computed accuracy/ACPL, those exact values are displayed. If a fallback path only receives per-move `[%eval]` tags, accuracy is computed locally using Lichess's published win%-drop formula.
