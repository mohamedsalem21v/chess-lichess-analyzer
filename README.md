# Chess.com → Lichess Analyzer

A Manifest V3 browser extension (Chrome / Edge / Brave) that automatically detects finished games on **Chess.com**, extracts the PGN, submits it to **Lichess server-side computer analysis** via [`https://lichess.org/paste`](https://lichess.org/paste) silently in a background tab, and displays the completed results directly over Chess.com and in the extension popup.

> **Version:** `1.3.0` · **Post-game only** — never reads or evaluates moves during an active game.  
> **Zero build step · No external backend · No tracking.**

---

## Features

- **Automatic game-over detection** on Chess.com live, daily, and game-analysis pages, with SPA navigation support and deduplication so each game is analyzed once.
- **Multi-strategy PGN extraction**:
  1. Official Chess.com Public API (`api.chess.com/pub/player/...`)
  2. Direct Chess.com move-list DOM reconstruction (supports Web Component Shadow DOM and piece figurines)
  3. Share → PGN modal fallback on manual trigger
- **Silent `lichess.org/paste` background workflow**:
  - Opens `https://lichess.org/paste` in the same window with `active: false` and `autoDiscardable: false` so you stay on Chess.com uninterrupted.
  - Fills the PGN, enables **"Request a computer analysis"**, and submits the form (strictly scoped to extension-owned tabs — never touches your own Lichess tabs).
  - Tracks redirects across 8- and 12-character Lichess game URLs, spawned child tabs (`openerTabId`), and `chrome.tabs.onReplaced` swaps.
  - Safely auto-closes every temporary tab it created once the final analysis is saved — never closing pre-existing tabs, active tabs, or tabs you switched to.
- **Strict completion gating & MV3 reliability**:
  - Persists active jobs and owned tab IDs in `chrome.storage.local` with `chrome.alarms` recovery so jobs survive service worker suspension.
  - Polls Lichess one request per tick with progressive backoff (`4s → 5.5s → 7.5s → 10s → 14s`, `20s` on HTTP 429) across `/game/export/{id}` (JSON), `/api/games/export/_ids` (NDJSON), `/game/export/{id}?pgnInJson=true`, and annotated `[%eval]` PGN, plus `.advice-summary` DOM fallback. While confirming stability, it pins to the same endpoint that produced the candidate so consecutive snapshots compare like-for-like fields without oscillating.
  - Validates annotated PGN fallbacks against the original Chess.com game's exact ply count and normalized SAN mainline (failing closed if original game context is missing), rejecting truncated or mismatched responses.
  - Checks visible live DOM in-progress indicators first (ignoring hidden elements, `.eval-gauge`/`.ceval`, and unrelated panel text), hashes every ply's `eval`/`mate`, `depth`, `best`, `variation`, and `judgment`, tracks both players' accuracies and ACPL across polls, and keeps polling if anything changes.
  - Keeps partial/unfinalized results hidden from the overlay and popup until completion is confirmed.
- **Rich results UI (draggable Shadow DOM overlay on Chess.com + popup dashboard)**:
  - **Accuracy %**, **ACPL**, **Inaccuracy (`?!`) / Mistake (`?`) / Blunder (`??`)** counts for White and Black (highlighting **YOU**)
  - **Opening / Middlegame / Endgame** phase accuracy when available from Lichess
  - Interactive **Advantage Evaluation Graph** (click blunder/mistake dots to jump straight to that move on Lichess)
  - Filterable **Key Moments** list (`Mine`, `? / ??`, `All`) with eval swings and best-move suggestions linking to `https://lichess.org/{gameId}#{ply}`
  - Copy formatted summary or annotated Lichess PGN
  - Recent games history, caching, and live accuracy badge on the toolbar icon
- **Manual PGN analysis** directly from the popup.
- **Non-intrusive notifications** when Lichess requires sign-in or CAPTCHA verification (never steals tab focus).
- **Per-poll diagnostic logging** exportable from **Settings → Copy Latest Diagnostic Log**.

---

## How It Works

1. When a Chess.com game finishes, the extension extracts its PGN (Public API → DOM → Share modal on manual trigger).
2. The background service worker creates a temporary background tab at `https://lichess.org/paste` (`active: false`), marks it owned, and submits the PGN with **"Request a computer analysis"** enabled.
3. Once redirected to `https://lichess.org/{gameId}`, the worker polls Lichess until analysis is confirmed complete:
   - **Complete JSON API export**: both players have finite `acpl`, counts, and `accuracy`, at least `N - 1` plies have numeric `eval`/`mate` with zero interior gaps, live DOM does **not** report in-progress, and **≥ 3 consecutive identical polls spanning ≥ 20 seconds** match.
   - **Near-complete JSON / annotated PGN fallback**: requires **≥ 4 consecutive identical polls spanning ≥ 30 seconds**. Annotated PGNs must match the original game's ply count and mainline SAN sequence with `[%eval]` on every ply (except the terminal checkmate move `#`, where Lichess may omit `[%eval]`).
   - **Last-resort DOM summary fallback**: requires both players complete, no in-progress indicator, **≥ 8 API retries**, **≥ 60 seconds** since first capture, and **≥ 3 unchanged polls spanning ≥ 20 seconds**.
   - Timeout is **5 minutes** (`error` status with last-seen progress; never silently marked complete).
4. Final results are saved to history/cache and pushed to the Chess.com overlay, popup, and toolbar badge.
5. `STOP_MONITORING` halts content-script observers, the backup alarm clears when idle, and owned unvisited background tabs are safely closed.

---

## Installation (Developer Mode)

1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select the `chess-lichess-analyzer/` folder.
5. Sign in to a free account at [`https://lichess.org/login`](https://lichess.org/login) — Lichess requires a signed-in account to queue server-side computer analysis on `/paste`. (If signed out, you can sign in or choose **Local Board** to open Lichess's browser Stockfish board.)

### Permissions

| Permission | Why it's needed |
| --- | --- |
| `storage` | Persists settings, active jobs, owned tab IDs, cache, history, and diagnostic logs |
| `tabs` / `activeTab` | Opens/tracks the extension's background `/paste` tab, handles redirects, and safely closes only its own unvisited tabs |
| `alarms` | Resumes active analysis jobs and cleans up tabs if Chrome suspends the MV3 service worker |
| `notifications` | Alerts you when Lichess needs login or CAPTCHA verification without stealing tab focus |
| Host access (`chess.com`, `api.chess.com`, `lichess.org`) | Reads finished game PGNs, submits `/paste`, and polls Lichess export results |

---

## Settings

Open the extension popup → **Settings**:

- **Auto-analyze finished games** *(default: On)* — automatically submits finished Chess.com games to Lichess.
- **Run Lichess tab in background** *(default: On)* — opens `lichess.org/paste` with `active: false`.
- **Auto-close Lichess tab when done** *(default: On)* — closes only extension-owned, unvisited, inactive temporary tabs.
- **Show Chess.com overlay panel** *(default: On)* — displays results directly over Chess.com.
- **Chess.com username (optional)** — speeds up Public API lookup and always highlights your color.
- **Copy Latest Diagnostic Log** — copies the full JSON poll trace, accuracy history, depth stats, and `finalizationReport` for the latest job.

---

## Project Structure

```text
chess-lichess-analyzer/
├── manifest.json               # Manifest V3 configuration (v1.3.0)
├── background.js               # Service worker: jobs, owned tabs, alarms, polling, diagnostics
├── shared/
│   ├── pgn-utils.js            # PGN parsing, building, validation, and URL helpers
│   ├── analysis-parser.js      # Lichess JSON/PGN parsers, completion checks, diffing, accuracy math
│   └── tab-lifecycle.js        # Pure MV3 state machine, close safety, timeouts, and backoff helpers
├── content/
│   ├── chesscom.js             # Game-over detection, PGN extraction, Shadow DOM results overlay
│   └── lichess.js              # Extension-scoped /paste submitter, DOM summary & in-progress checks
├── popup/
│   ├── popup.html              # Popup markup (Latest, History, Settings)
│   ├── popup.css               # Popup styling
│   └── popup.js                # Popup UI logic and diagnostics export
├── icons/                      # 16, 32, 48, 128 px PNG icons
└── tests/
    ├── fixtures/
    │   └── lichess-accuracy-fixtures.js # Captured offline Lichess JSON/PGN parity fixtures
    ├── run-tests.mjs           # Unit & offline parity tests (PGN, parser, accuracy, lifecycle)
    └── bg-lifecycle.mjs        # Mocked MV3 service worker lifecycle & regression tests
```

---

## Running Tests

No dependencies or build step required. Run with either **GJS** or **Node.js**:

```bash
# Unit tests (PGN, analysis parser, completion & diffing, tab lifecycle)
gjs -m tests/run-tests.mjs
# or: node tests/run-tests.mjs

# Mocked MV3 service worker lifecycle & premature-completion regression tests
gjs -m tests/bg-lifecycle.mjs
# or: node tests/bg-lifecycle.mjs
```

---

## Troubleshooting & Limitations

- **CAPTCHA / login prompt**: Lichess requires an authenticated session for server-side analysis and may occasionally show a verification check. The extension leaves that tab open and shows a notification — click the notification (or **Open Lichess Tab**) to complete it directly.
- **No official `analysisComplete` flag**: Lichess's export API does not expose a definitive completion boolean (and standard `/game/export/{id}` responses typically omit per-ply `depth`, though `depth` is tracked whenever present). Completion is therefore inferred using structural completeness + live DOM busy checks + multi-poll eval/depth/accuracy stability with minimum grace windows.
- **Accuracy source & derived parity**: Official Lichess server accuracy/ACPL values are displayed whenever returned. When a fallback path only provides per-move `[%eval]` tags, derived Accuracy and ACPL match Lichess's open-source formulas (`AccuracyPercent.scala`, `AccuracyCP.scala`, `Maths.scala`, `eval.scala`): `mate: 0` resolved from mover perspective, non-zero mate at `±1000 cp`, `+1` move-accuracy uncertainty bonus, sliding-window population std-dev volatility weighting, `Math.max(1, v)` applied only inside the harmonic mean, and per-eval `±1000 cp` clamping before subtraction (max `2000 cp` loss). Missing interior evaluations are excluded instead of reusing stale evaluations.
- **Judgment inference & provenance**: PGN fallback judgments mirror Lichess's `Advice.scala` (`CpAdvice` using raw unclamped `winningChances(cp)` with `0.3 / 0.2 / 0.1` thresholds, plus `MateAdvice` using `±999 / ±700 cp`). Because plain `[%eval]` PGN exports omit `info.hasVariation`, locally inferred judgments are tagged `judgmentSource: 'inferred'` (and labeled `(inferred)` in copied summaries) to distinguish them from `'official'` Lichess annotations.
- **Game not detected on Chess.com**: If Chess.com updates its UI, click the extension icon → **Analyze Current Chess.com Game** (which also tries the Share → PGN dialog), or paste the PGN manually in the popup.
- **Debugging early/late results**: Use **Settings → Copy Latest Diagnostic Log** to inspect each poll's source, eval coverage, depths, accuracy history, DOM in-progress reason, and exact accept/reject decision.
- **Older Chromium alarm clamping**: Chrome 109–119 clamps `chrome.alarms` below 1 minute to 1 minute while the service worker sleeps (Chrome 120+ honors 30s alarms).
