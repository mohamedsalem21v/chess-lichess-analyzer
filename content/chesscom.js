(() => {
  'use strict';

  if (window.__chessComLichessAnalyzerLoaded) return;
  window.__chessComLichessAnalyzerLoaded = true;

  const ACTIVE_STATUSES = new Set([
    'opening_paste',
    'submitting',
    'waiting_redirect',
    'analyzing',
  ]);

  const STATE = {
    settings: {
      autoAnalyze: true,
      openInBackground: true,
      autoCloseTab: false,
      showOverlay: true,
      chessComUsername: '',
    },
    currentGameId: null,
    currentGameType: null,
    currentJob: null,
    autoTriggeredGames: new Set(),
    extractingGameId: null,
    minimized: false,
    dismissedForGame: null,
    momentFilter: 'auto', // 'auto' | 'mine' | 'all' | 'major'
    lastUrl: location.href,
    lastCallbackCheckId: null,
  };

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function queryAllDeep(selector, root = document) {
    const results = [];
    const seen = new Set();
    const visit = (node) => {
      if (!node || typeof node.querySelectorAll !== 'function') return;
      try {
        for (const el of node.querySelectorAll(selector)) {
          if (!seen.has(el)) {
            seen.add(el);
            results.push(el);
          }
        }
      } catch {
        // Ignore invalid selector errors.
      }
      let all = [];
      try {
        all = node.querySelectorAll('*');
      } catch {
        return;
      }
      for (const el of all) {
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(root);
    return results;
  }

  function parseGameFromUrl(urlStr = location.href) {
    let pathname = '';
    try {
      pathname = new URL(urlStr).pathname;
    } catch {
      pathname = urlStr;
    }
    const patterns = [
      { re: /\/analysis\/game\/(live|daily|computer)\/(\d+)/i, typeIdx: 1, idIdx: 2, isAnalysis: true },
      { re: /\/game\/(live|daily|computer)\/(\d+)/i, typeIdx: 1, idIdx: 2, isAnalysis: false },
      { re: /\/(live|daily)\/game\/(\d+)/i, typeIdx: 1, idIdx: 2, isAnalysis: false },
      { re: /\/game\/(\d+)/i, typeIdx: null, idIdx: 1, isAnalysis: false },
    ];
    for (const p of patterns) {
      const m = pathname.match(p.re);
      if (m) {
        return {
          gameId: m[p.idIdx],
          gameType: p.typeIdx ? m[p.typeIdx].toLowerCase() : 'live',
          isAnalysisPage: p.isAnalysis,
        };
      }
    }
    return null;
  }

  function normalizeResultToken(text) {
    if (!text) return null;
    const s = String(text).trim();
    if (s === '1-0' || s === '0-1' || s === '1/2-1/2') return s;
    if (s === '½-½' || s === '0.5-0.5') return '1/2-1/2';
    if (/white won/i.test(s)) return '1-0';
    if (/black won/i.test(s)) return '0-1';
    if (/\b(draw|drawn|stalemate|repetition|insufficient material|50-move)\b/i.test(s)) return '1/2-1/2';
    return null;
  }

  function isBoardFlipped() {
    const board =
      document.querySelector('wc-chess-board, chess-board, .board') ||
      queryAllDeep('wc-chess-board, chess-board')[0];
    if (!board) return false;
    return (
      board.classList.contains('flipped') ||
      board.hasAttribute('flipped') ||
      board.getAttribute('data-flipped') === 'true'
    );
  }

  function extractPlayersFromDom() {
    const topEl =
      document.querySelector('#board-layout-player-top, .board-layout-player-top, [data-cy="board-player-top"]') ||
      null;
    const bottomEl =
      document.querySelector('#board-layout-player-bottom, .board-layout-player-bottom, [data-cy="board-player-bottom"]') ||
      null;

    const readPlayerInfo = (container) => {
      if (!container) return { name: null, rating: null };
      const nameEl = container.querySelector(
        '[data-test-element="user-tagline-username"], .user-username-component, .user-tagline-username, a[href*="/member/"], .player-name'
      );
      const ratingEl = container.querySelector(
        '[data-test-element="user-tagline-rating"], .user-tagline-rating, .cc-user-rating-white, .cc-user-rating-black, .player-rating'
      );
      let name = nameEl?.textContent?.trim() || null;
      if (name && name.includes('\n')) name = name.split('\n')[0].trim();
      let rating = null;
      const rText = ratingEl?.textContent?.trim() || '';
      const rMatch = rText.match(/(\d{3,4})/);
      if (rMatch) rating = Number(rMatch[1]);
      return { name, rating };
    };

    const top = readPlayerInfo(topEl);
    const bottom = readPlayerInfo(bottomEl);
    const flipped = isBoardFlipped();

    // Also try to detect logged-in user from sidebar/header or bottom player.
    let selfUsername = STATE.settings.chessComUsername || null;
    if (!selfUsername) {
      const metaUser = document.querySelector('meta[name="username"]')?.getAttribute('content');
      if (metaUser) selfUsername = metaUser.trim();
    }
    if (!selfUsername) {
      const navProfile = document.querySelector(
        '.nav-user-info a[href*="/member/"], [data-user-activity-key], a.user-popover-link[href*="/member/"]'
      );
      const href = navProfile?.getAttribute('href') || '';
      const m = href.match(/\/member\/([^/?#]+)/i);
      if (m) selfUsername = decodeURIComponent(m[1]);
    }

    const realWhite = flipped ? top : bottom;
    const realBlack = flipped ? bottom : top;

    let userColor = null;
    if (selfUsername) {
      const s = selfUsername.toLowerCase();
      if (realWhite.name && realWhite.name.toLowerCase() === s) userColor = 'white';
      else if (realBlack.name && realBlack.name.toLowerCase() === s) userColor = 'black';
    }
    if (!userColor && bottom.name) {
      userColor = flipped ? 'black' : 'white';
    }

    const usernames = [selfUsername, bottom.name, top.name].filter(
      (u) => u && /^[a-z0-9_-]{2,40}$/i.test(u)
    );

    return {
      white: realWhite.name,
      black: realBlack.name,
      whiteElo: realWhite.rating,
      blackElo: realBlack.rating,
      userColor,
      usernames: [...new Set(usernames)],
    };
  }

  function detectGameOverUi() {
    const modalSelectors = [
      '.game-over-modal-content',
      '[data-cy="game-over-modal"]',
      '.game-over-dialog',
      '.game-over-header-component',
      '.game-over-header-title',
      '.game-over-buttons-component',
      '.live-game-over-buttons',
      '.game-review-buttons-review',
      '.board-modal-container [class*="game-over"]',
    ];
    for (const sel of modalSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        const text = (el.textContent || '').trim();
        if (/aborted/i.test(text)) {
          return { finished: false, aborted: true, text };
        }
        return { finished: true, aborted: false, text, reason: 'modal' };
      }
    }

    // Check move-list terminal result node (e.g. "1-0", "0-1", "1/2-1/2").
    const resultNodes = queryAllDeep(
      '.game-result, .result-row, wc-simple-move-list .result, wc-move-list .result'
    );
    for (const el of resultNodes) {
      const token = normalizeResultToken(el.textContent);
      if (token) {
        return { finished: true, aborted: false, text: token, result: token, reason: 'result_node' };
      }
    }

    // Check analysis URL directly (always a finished game view).
    const parsed = parseGameFromUrl();
    if (parsed?.isAnalysisPage) {
      return { finished: true, aborted: false, text: '', reason: 'analysis_url' };
    }

    return { finished: false, aborted: false, text: '' };
  }

  function inferResultFromUi(gameOverInfo, playerInfo) {
    if (gameOverInfo?.result) return gameOverInfo.result;
    const text = (
      gameOverInfo?.text ||
      document.querySelector('.game-over-modal-content, .game-over-header-component')?.textContent ||
      ''
    ).trim();

    const direct = normalizeResultToken(text);
    if (direct) return direct;

    // Infer from "You Won!" / "You Lost" using bottom player's color.
    if (playerInfo?.userColor === 'white') {
      if (/\byou won\b/i.test(text)) return '1-0';
      if (/\byou lost\b/i.test(text)) return '0-1';
    } else if (playerInfo?.userColor === 'black') {
      if (/\byou won\b/i.test(text)) return '0-1';
      if (/\byou lost\b/i.test(text)) return '1-0';
    }
    return '*';
  }

  function mapFigurineClassToPiece(el) {
    const cls = (el?.className || '').toString().toLowerCase();
    if (cls.includes('knight')) return 'N';
    if (cls.includes('bishop')) return 'B';
    if (cls.includes('rook')) return 'R';
    if (cls.includes('queen')) return 'Q';
    if (cls.includes('king')) return 'K';
    return '';
  }

  function isSanMove(str) {
    return /^(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?)$/.test(str);
  }

  function extractMoveFromNode(node) {
    if (!node) return null;
    const clone = node.cloneNode(true);

    let piece = '';
    const figEl = clone.querySelector('[data-figurine]');
    if (figEl) {
      piece = (figEl.getAttribute('data-figurine') || '').trim().toUpperCase();
    }
    if (!piece) {
      const iconEl = clone.querySelector('.icon-font-chess, [class*="knight"], [class*="bishop"], [class*="rook"], [class*="queen"], [class*="king"]');
      if (iconEl) piece = mapFigurineClassToPiece(iconEl);
    }

    // Remove clocks, figurines, badges, and annotation elements before reading move text.
    clone
      .querySelectorAll('.move-time, [class*="timestamp"], .icon-font-chess, [data-figurine], .move-node-highlight-content, [class*="eval"], .annotation, .badge')
      .forEach((el) => el.remove());

    let text = (clone.textContent || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, '')
      .replace(/0-0-0/g, 'O-O-O')
      .replace(/0-0/g, 'O-O')
      .replace(/[!?]+$/g, '')
      .trim();

    if (!text) return null;
    // Skip pure move numbers or result tokens.
    if (/^\d+\.+$/.test(text) || /^(1-0|0-1|1\/2-1\/2|\*)$/.test(text)) return null;

    if (piece && !/^[KQRBNO]/.test(text)) {
      text = `${piece}${text}`;
    }

    return isSanMove(text) ? text : null;
  }

  function buildPgnFromMoves({ moves, playerInfo, result, gameId }) {
    const today = new Date();
    const dateStr = [
      today.getUTCFullYear(),
      String(today.getUTCMonth() + 1).padStart(2, '0'),
      String(today.getUTCDate()).padStart(2, '0'),
    ].join('.');
    const headers = [
      `[Event "Chess.com Game"]`,
      `[Site "${gameId ? `https://www.chess.com/game/live/${gameId}` : location.href}"]`,
      `[Date "${dateStr}"]`,
      `[Round "-"]`,
      `[White "${(playerInfo.white || 'White').replace(/"/g, '\\"')}"]`,
      `[Black "${(playerInfo.black || 'Black').replace(/"/g, '\\"')}"]`,
      `[Result "${result || '*'}"]`,
    ];
    if (playerInfo.whiteElo) headers.push(`[WhiteElo "${playerInfo.whiteElo}"]`);
    if (playerInfo.blackElo) headers.push(`[BlackElo "${playerInfo.blackElo}"]`);

    const parts = [];
    for (let i = 0; i < moves.length; i += 1) {
      if (i % 2 === 0) parts.push(`${Math.floor(i / 2) + 1}. ${moves[i]}`);
      else parts.push(moves[i]);
    }
    parts.push(result || '*');
    return `${headers.join('\n')}\n\n${parts.join(' ')}\n`;
  }

  function extractPgnFromDom(gameOverInfo, gameId) {
    const playerInfo = extractPlayersFromDom();
    const nodes = queryAllDeep(
      'wc-simple-move-list .node, wc-move-list .node, .move-list .node, .vertical-move-list .node, [data-ply]'
    );

    const byPly = new Map();
    const sequential = [];

    for (const node of nodes) {
      // Skip variation/comment nodes.
      if (node.closest('.variation, .comment, .move-list-comment')) continue;
      // Ignore outer wrapper nodes containing nested .node children.
      if (node.querySelector('.node')) continue;

      const san = extractMoveFromNode(node);
      if (!san) continue;

      const plyAttr = node.getAttribute('data-ply');
      if (plyAttr && /^\d+$/.test(plyAttr)) {
        const plyNum = Number(plyAttr);
        if (!byPly.has(plyNum)) byPly.set(plyNum, san);
      } else {
        sequential.push(san);
      }
    }

    const moves =
      byPly.size >= 2
        ? Array.from(byPly.entries())
            .sort((a, b) => a[0] - b[0])
            .map((e) => e[1])
        : sequential;

    if (moves.length < 2) return null;

    const result = inferResultFromUi(gameOverInfo, playerInfo);
    return {
      pgn: buildPgnFromMoves({ moves, playerInfo, result, gameId }),
      players: {
        white: playerInfo.white,
        black: playerInfo.black,
        whiteElo: playerInfo.whiteElo,
        blackElo: playerInfo.blackElo,
      },
      userColor: playerInfo.userColor,
      source: 'dom',
    };
  }

  async function extractPgnViaShareModal() {
    const shareBtn = document.querySelector(
      '[aria-label="Share"], [data-cy="share-menu-button"], button.share, [data-tooltip="Share"]'
    );
    if (!shareBtn) return null;

    shareBtn.click();
    await sleep(450);

    // Click the PGN tab inside the share modal if present.
    const tabs = Array.from(
      document.querySelectorAll('[data-cy="share-menu-tab-pgn"], button[role="tab"], .share-menu-tab-selector-tab')
    );
    const pgnTab = tabs.find((t) => /\bpgn\b/i.test((t.textContent || '').trim()));
    if (pgnTab) {
      pgnTab.click();
      await sleep(300);
    }

    let pgn = null;
    const pgnEl = document.querySelector(
      'textarea.share-menu-tab-pgn-textarea, textarea[name="pgn"], [pgn], .share-menu-textarea textarea, .share-menu-modal textarea'
    );
    if (pgnEl) {
      pgn = (pgnEl.value || pgnEl.getAttribute('pgn') || '').trim();
    }
    if (!pgn) {
      const candidates = Array.from(document.querySelectorAll('textarea'));
      const found = candidates.find((ta) => /\[Event\s+"/.test(ta.value || ''));
      if (found) pgn = found.value.trim();
    }

    // Close share dialog cleanly.
    const closeBtn = document.querySelector(
      '.share-menu-modal .ui_outside-close-icon, .modal-dialog-component button[aria-label="Close"], .icon-font-chess.x'
    );
    if (closeBtn) closeBtn.click();
    else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    if (!pgn || pgn.length < 20) return null;
    const playerInfo = extractPlayersFromDom();
    return {
      pgn,
      players: {
        white: playerInfo.white,
        black: playerInfo.black,
        whiteElo: playerInfo.whiteElo,
        blackElo: playerInfo.blackElo,
      },
      userColor: playerInfo.userColor,
      source: 'share_modal',
    };
  }

  async function extractBestPgn({ gameId, gameType, gameOverInfo, allowShareModal = false }) {
    const playerInfo = extractPlayersFromDom();

    // Strategy 1: Official Chess.com Public API (via background worker).
    if (gameId) {
      const pubRes = await chrome.runtime.sendMessage({
        type: 'LOOKUP_CHESSCOM_PGN',
        gameId,
        gameType: gameType || 'live',
        usernames: playerInfo.usernames,
        userColor: playerInfo.userColor,
      });
      if (pubRes?.found && pubRes.pgn) {
        return {
          pgn: pubRes.pgn,
          sourceUrl: pubRes.url || location.href,
          players: {
            white: pubRes.white || playerInfo.white,
            black: pubRes.black || playerInfo.black,
            whiteElo: pubRes.whiteElo ?? playerInfo.whiteElo,
            blackElo: pubRes.blackElo ?? playerInfo.blackElo,
          },
          userColor: pubRes.userColor || playerInfo.userColor,
          source: 'pubapi',
        };
      }
    }

    // Strategy 2: Reconstruct clean PGN directly from Chess.com move list DOM.
    const domExtracted = extractPgnFromDom(gameOverInfo, gameId);
    if (domExtracted) {
      return {
        ...domExtracted,
        sourceUrl: location.href,
      };
    }

    // Strategy 3: Brief retry of PubAPI in case game just ended moments ago.
    if (gameId) {
      await sleep(2200);
      const retryRes = await chrome.runtime.sendMessage({
        type: 'LOOKUP_CHESSCOM_PGN',
        gameId,
        gameType: gameType || 'live',
        usernames: playerInfo.usernames,
        userColor: playerInfo.userColor,
      });
      if (retryRes?.found && retryRes.pgn) {
        return {
          pgn: retryRes.pgn,
          sourceUrl: retryRes.url || location.href,
          players: {
            white: retryRes.white || playerInfo.white,
            black: retryRes.black || playerInfo.black,
            whiteElo: retryRes.whiteElo ?? playerInfo.whiteElo,
            blackElo: retryRes.blackElo ?? playerInfo.blackElo,
          },
          userColor: retryRes.userColor || playerInfo.userColor,
          source: 'pubapi',
        };
      }
    }

    // Strategy 4: Share modal extraction (only when explicitly triggered by the user).
    if (allowShareModal) {
      const shareExtracted = await extractPgnViaShareModal();
      if (shareExtracted) {
        return { ...shareExtracted, sourceUrl: location.href };
      }
    }

    return null;
  }

  async function triggerAnalysis({ force = false, allowShareModal = true, gameOverInfo = null } = {}) {
    const parsed = parseGameFromUrl();
    const gameId = parsed?.gameId || null;
    const gameType = parsed?.gameType || 'live';
    const info = gameOverInfo || detectGameOverUi();

    if (!force && info.aborted) return { ok: false, error: 'Game was aborted.' };

    STATE.extractingGameId = gameId;
    STATE.dismissedForGame = null;
    STATE.minimized = false;
    STATE.currentJob = {
      status: 'extracting',
      statusMessage: 'Extracting game PGN from Chess.com...',
      sourceGameId: gameId,
      sourceUrl: location.href,
      error: null,
      result: null,
    };
    renderOverlay();

    const extracted = await extractBestPgn({
      gameId,
      gameType,
      gameOverInfo: info,
      allowShareModal,
    });

    STATE.extractingGameId = null;

    if (!extracted) {
      STATE.currentJob = {
        status: 'error',
        statusMessage: 'Could not extract PGN',
        error: 'Could not extract the PGN from this game yet. Wait a second for the game to finish saving or open the Share → PGN menu and retry.',
        sourceGameId: gameId,
      };
      renderOverlay();
      return { ok: false, error: STATE.currentJob.error };
    }

    const res = await chrome.runtime.sendMessage({
      type: 'START_ANALYSIS',
      sourceGameId: gameId,
      sourceUrl: extracted.sourceUrl || location.href,
      pgn: extracted.pgn,
      players: extracted.players,
      userColor: extracted.userColor,
      force,
    });

    if (res?.job) {
      STATE.currentJob = res.job;
      renderOverlay();
    } else if (!res?.ok) {
      STATE.currentJob = {
        status: 'error',
        statusMessage: 'Analysis failed',
        error: res?.error || 'Failed to start Lichess analysis.',
        sourceGameId: gameId,
      };
      renderOverlay();
    }
    return res;
  }

  // ---- Shadow DOM Overlay Panel ----

  let hostEl = null;
  let shadow = null;
  let dragOffset = null;

  const OVERLAY_CSS = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      color: #e6edf3;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    .panel {
      position: fixed;
      right: 18px;
      bottom: 18px;
      width: 348px;
      max-height: 78vh;
      display: flex;
      flex-direction: column;
      background: rgba(18, 22, 29, 0.96);
      backdrop-filter: blur(14px);
      border: 1px solid rgba(129, 182, 76, 0.35);
      border-radius: 14px;
      box-shadow: 0 18px 46px rgba(0, 0, 0, 0.55);
      z-index: 2147483000;
      overflow: hidden;
      font-size: 13px;
      line-height: 1.4;
      color: #e6edf3;
    }
    .pill {
      position: fixed;
      right: 18px;
      bottom: 18px;
      z-index: 2147483000;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      background: rgba(18, 22, 29, 0.95);
      color: #f0f6fc;
      border: 1px solid rgba(129, 182, 76, 0.55);
      border-radius: 999px;
      padding: 8px 14px;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      transition: transform 0.14s ease, border-color 0.14s ease, background 0.14s ease;
    }
    .pill:hover {
      transform: translateY(-1px);
      border-color: #81b64c;
      background: rgba(24, 30, 40, 0.98);
    }
    .pill-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #81b64c;
      flex-shrink: 0;
    }
    .pill-dot.spin {
      background: #3b82f6;
      animation: pulse 1.1s infinite ease-in-out;
    }
    .pill-dot.warn {
      background: #f59e0b;
    }
    .pill-dot.err {
      background: #ef4444;
    }
    @keyframes pulse {
      0%, 100% { transform: scale(1); opacity: 1; }
      50% { transform: scale(1.4); opacity: 0.55; }
    }
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px;
      background: linear-gradient(135deg, rgba(129, 182, 76, 0.16), rgba(59, 130, 246, 0.08));
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      cursor: grab;
      user-select: none;
    }
    .header:active {
      cursor: grabbing;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 7px;
      font-weight: 700;
      font-size: 12.5px;
      color: #f3f7fb;
      letter-spacing: 0.01em;
    }
    .brand-mark {
      width: 18px;
      height: 18px;
      border-radius: 5px;
      background: #81b64c;
      color: #11161d;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      font-weight: 800;
    }
    .header-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .icon-btn {
      background: transparent;
      border: none;
      color: #9ba7b4;
      width: 24px;
      height: 24px;
      border-radius: 6px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      line-height: 1;
    }
    .icon-btn:hover {
      background: rgba(255, 255, 255, 0.1);
      color: #fff;
    }
    .body {
      padding: 12px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .body::-webkit-scrollbar {
      width: 6px;
    }
    .body::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.16);
      border-radius: 4px;
    }
    .status-box {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 10px;
    }
    .spinner {
      width: 18px;
      height: 18px;
      border: 2.5px solid rgba(255, 255, 255, 0.16);
      border-top-color: #81b64c;
      border-radius: 50%;
      animation: spin 0.75s linear infinite;
      flex-shrink: 0;
    }
    .status-title {
      font-weight: 600;
      font-size: 12.5px;
      color: #f3f7fb;
    }
    .status-sub {
      font-size: 11.5px;
      color: #9ba7b4;
      margin-top: 2px;
    }
    .notice {
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 12px;
      line-height: 1.45;
      border: 1px solid rgba(245, 158, 11, 0.4);
      background: rgba(245, 158, 11, 0.12);
      color: #fde68a;
    }
    .notice.error {
      border-color: rgba(239, 68, 68, 0.4);
      background: rgba(239, 68, 68, 0.12);
      color: #fecaca;
    }
    .meta-line {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11.5px;
      color: #9ba7b4;
    }
    .opening {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .result-badge {
      flex-shrink: 0;
      padding: 1px 7px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.1);
      color: #e6edf3;
      font-weight: 600;
      font-size: 11px;
    }
    .cards {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .side-card {
      padding: 9px 10px;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .side-card.you {
      border-color: rgba(129, 182, 76, 0.65);
      background: rgba(129, 182, 76, 0.08);
    }
    .side-name-row {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 11.5px;
      font-weight: 600;
      color: #dce4ec;
      min-width: 0;
    }
    .piece-swatch {
      width: 9px;
      height: 9px;
      border-radius: 2px;
      flex-shrink: 0;
      border: 1px solid rgba(255, 255, 255, 0.35);
    }
    .piece-swatch.white { background: #f3f4f6; }
    .piece-swatch.black { background: #1f242d; }
    .side-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
    }
    .you-tag {
      font-size: 9px;
      font-weight: 700;
      padding: 1px 4px;
      border-radius: 4px;
      background: #81b64c;
      color: #11161d;
      flex-shrink: 0;
    }
    .acc-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 4px;
    }
    .acc-val {
      font-size: 22px;
      font-weight: 800;
      letter-spacing: -0.02em;
      color: #f9fafb;
    }
    .acc-val.high { color: #86efac; }
    .acc-val.mid { color: #fde047; }
    .acc-val.low { color: #fca5a5; }
    .acpl {
      font-size: 10.5px;
      color: #9ba7b4;
    }
    .acc-bar {
      height: 4px;
      width: 100%;
      border-radius: 99px;
      background: rgba(255, 255, 255, 0.1);
      overflow: hidden;
      margin: 2px 0;
    }
    .acc-bar-fill {
      height: 100%;
      border-radius: 99px;
      background: #81b64c;
    }
    .counts {
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 10.5px;
      font-weight: 700;
    }
    .chip {
      padding: 1px 5px;
      border-radius: 4px;
      display: inline-flex;
      align-items: center;
      gap: 2px;
    }
    .chip.inacc { background: rgba(86, 180, 233, 0.18); color: #7dd3fc; }
    .chip.mistake { background: rgba(245, 158, 11, 0.18); color: #fcd34d; }
    .chip.blunder { background: rgba(239, 68, 68, 0.22); color: #fca5a5; }
    .phase-row {
      margin-top: 2px;
      font-size: 9.8px;
      color: #9ba7b4;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .chart-wrap {
      background: rgba(11, 14, 19, 0.72);
      border: 1px solid rgba(255, 255, 255, 0.07);
      border-radius: 10px;
      padding: 6px 8px 4px;
    }
    .chart-title {
      display: flex;
      justify-content: space-between;
      font-size: 10.5px;
      color: #8b98a5;
      margin-bottom: 3px;
    }
    .chart-svg {
      width: 100%;
      height: 68px;
      display: block;
    }
    .chart-dot {
      cursor: pointer;
    }
    .chart-dot:hover {
      r: 4.5;
    }
    .moments-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .section-label {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #9ba7b4;
    }
    .filter-pills {
      display: flex;
      gap: 4px;
    }
    .filter-pill {
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.08);
      color: #9ba7b4;
      border-radius: 6px;
      font-size: 10.5px;
      padding: 2px 7px;
      cursor: pointer;
    }
    .filter-pill.active {
      background: rgba(129, 182, 76, 0.22);
      border-color: rgba(129, 182, 76, 0.6);
      color: #d9f99d;
      font-weight: 600;
    }
    .moments-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 156px;
      overflow-y: auto;
    }
    .moment-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      text-align: left;
      background: rgba(255, 255, 255, 0.035);
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 7px;
      padding: 5px 8px;
      color: #e6edf3;
      cursor: pointer;
      font-size: 11.5px;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .moment-row:hover {
      background: rgba(255, 255, 255, 0.09);
      border-color: rgba(129, 182, 76, 0.5);
    }
    .moment-left {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .moment-move {
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .moment-move.blunder { color: #fca5a5; }
    .moment-move.mistake { color: #fcd34d; }
    .moment-move.inaccuracy { color: #7dd3fc; }
    .moment-best {
      color: #9ba7b4;
      font-size: 11px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .moment-eval {
      font-size: 10.5px;
      color: #b6c2cf;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .empty-moments {
      font-size: 11.5px;
      color: #86efac;
      text-align: center;
      padding: 8px;
      background: rgba(34, 197, 94, 0.08);
      border-radius: 7px;
    }
    .footer-note {
      font-size: 10px;
      color: #6e7b89;
      text-align: center;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 10px 12px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
      background: rgba(12, 16, 22, 0.72);
    }
    .btn {
      flex: 1;
      min-width: 90px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 7px 10px;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.06);
      color: #e6edf3;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .btn:hover {
      background: rgba(255, 255, 255, 0.12);
    }
    .btn.primary {
      background: #81b64c;
      border-color: #81b64c;
      color: #10151c;
    }
    .btn.primary:hover {
      background: #92c85c;
    }
    .btn.small {
      flex: 0 0 auto;
      min-width: 0;
      padding: 7px 9px;
    }
  `;

  function ensureShadowHost() {
    if (hostEl && document.body.contains(hostEl)) return shadow;
    hostEl = document.createElement('div');
    hostEl.id = 'chesscom-lichess-ext-host';
    shadow = hostEl.attachShadow({ mode: 'open' });
    const styleEl = document.createElement('style');
    styleEl.textContent = OVERLAY_CSS;
    shadow.appendChild(styleEl);
    document.body.appendChild(hostEl);
    return shadow;
  }

  function clearShadowContent() {
    if (!shadow) return;
    const styleEl = shadow.querySelector('style');
    shadow.textContent = '';
    if (styleEl) shadow.appendChild(styleEl);
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') node.className = v;
      else if (k === 'textContent') node.textContent = v;
      else if (k === 'onClick') node.addEventListener('click', v);
      else if (v != null) node.setAttribute(k, String(v));
    }
    for (const child of children) {
      if (child == null) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v != null) node.setAttribute(k, String(v));
    }
    return node;
  }

  function openUrl(url) {
    chrome.runtime.sendMessage({ type: 'OPEN_TAB', url, active: true });
  }

  function buildEvalChart(evalSeries, lichessUrl) {
    if (!Array.isArray(evalSeries) || evalSeries.length < 2) return null;

    const W = 304;
    const H = 64;
    const midY = H / 2;
    const padX = 2;
    const stepX = (W - padX * 2) / Math.max(1, evalSeries.length - 1);

    const pts = evalSeries.map((e, idx) => {
      const x = padX + idx * stepX;
      const y = midY - Math.max(-1, Math.min(1, e.norm ?? 0)) * (midY - 5);
      return { x, y, entry: e };
    });

    const lineD = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ');
    const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${H} L${pts[0].x.toFixed(1)},${H} Z`;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'chart-svg',
      preserveAspectRatio: 'none',
    });

    // Dark base (Black advantage background).
    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: W, height: H, rx: 4, fill: '#19202a' }));
    // White advantage area filled softly underneath curve.
    svg.appendChild(svgEl('path', { d: areaD, fill: 'rgba(235, 240, 245, 0.78)' }));
    // Midline.
    svg.appendChild(svgEl('line', {
      x1: 0, y1: midY, x2: W, y2: midY,
      stroke: 'rgba(129, 182, 76, 0.45)',
      'stroke-width': 1,
      'stroke-dasharray': '3,3',
    }));
    // Evaluation curve stroke.
    svg.appendChild(svgEl('path', {
      d: lineD,
      fill: 'none',
      stroke: '#81b64c',
      'stroke-width': 1.4,
    }));

    // Plot blunder / mistake markers.
    for (const p of pts) {
      const j = p.entry.judgment;
      if (j !== 'Blunder' && j !== 'Mistake') continue;
      const dot = svgEl('circle', {
        cx: p.x.toFixed(1),
        cy: p.y.toFixed(1),
        r: j === 'Blunder' ? 3.2 : 2.5,
        fill: j === 'Blunder' ? '#ef4444' : '#f59e0b',
        stroke: '#0d1117',
        'stroke-width': 0.9,
        class: 'chart-dot',
      });
      const moveLabel = p.entry.color === 'white'
        ? `${p.entry.moveNumber}. ${p.entry.san}`
        : `${p.entry.moveNumber}... ${p.entry.san}`;
      const title = svgEl('title');
      title.textContent = `${moveLabel} (${j}) ${p.entry.displayEval}`;
      dot.appendChild(title);
      if (lichessUrl) {
        dot.addEventListener('click', () => openUrl(`${lichessUrl}#${p.entry.ply}`));
      }
      svg.appendChild(dot);
    }

    return el('div', { className: 'chart-wrap' }, [
      el('div', { className: 'chart-title' }, [
        el('span', { textContent: 'Advantage (White ↑ / Black ↓)' }),
        el('span', { textContent: `${evalSeries.length} plies` }),
      ]),
      svg,
    ]);
  }

  function buildSideCard(side, color, isYou) {
    const acc = typeof side.accuracy === 'number' ? side.accuracy : null;
    const accClass = acc == null ? '' : acc >= 85 ? 'high' : acc >= 70 ? 'mid' : 'low';
    const fillColor = acc == null ? '#64748b' : acc >= 85 ? '#22c55e' : acc >= 70 ? '#eab308' : '#ef4444';

    return el('div', { className: `side-card${isYou ? ' you' : ''}` }, [
      el('div', { className: 'side-name-row' }, [
        el('span', { className: `piece-swatch ${color}` }),
        el('span', { className: 'side-name', textContent: side.name || color, title: side.name || color }),
        isYou ? el('span', { className: 'you-tag', textContent: 'YOU' }) : null,
      ]),
      el('div', { className: 'acc-row' }, [
        el('span', {
          className: `acc-val ${accClass}`,
          textContent: acc != null ? `${acc.toFixed(1)}%` : '–',
        }),
        el('span', {
          className: 'acpl',
          textContent: side.acpl != null ? `ACPL ${side.acpl}` : '',
        }),
      ]),
      el('div', { className: 'acc-bar' }, [
        (() => {
          const fill = el('div', { className: 'acc-bar-fill' });
          fill.style.width = `${acc != null ? Math.max(4, Math.min(100, acc)) : 0}%`;
          fill.style.background = fillColor;
          return fill;
        })(),
      ]),
      el('div', { className: 'counts' }, [
        el('span', { className: 'chip inacc', title: 'Inaccuracies', textContent: `${side.inaccuracy ?? 0}?!` }),
        el('span', { className: 'chip mistake', title: 'Mistakes', textContent: `${side.mistake ?? 0}?` }),
        el('span', { className: 'chip blunder', title: 'Blunders', textContent: `${side.blunder ?? 0}??` }),
      ]),
      side.phaseAccuracy
        ? el('div', {
            className: 'phase-row',
            textContent: [
              side.phaseAccuracy.opening != null ? `Opn ${side.phaseAccuracy.opening}%` : null,
              side.phaseAccuracy.middlegame != null ? `Mid ${side.phaseAccuracy.middlegame}%` : null,
              side.phaseAccuracy.endgame != null ? `End ${side.phaseAccuracy.endgame}%` : null,
            ]
              .filter(Boolean)
              .join(' · '),
          })
        : null,
    ]);
  }

  function attachDragging(panel, header) {
    header.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      const rect = panel.getBoundingClientRect();
      dragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };

      const onMove = (ev) => {
        if (!dragOffset) return;
        const left = Math.max(8, Math.min(window.innerWidth - panel.offsetWidth - 8, ev.clientX - dragOffset.x));
        const top = Math.max(8, Math.min(window.innerHeight - 60, ev.clientY - dragOffset.y));
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
      };
      const onUp = () => {
        dragOffset = null;
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  function renderOverlay() {
    if (!STATE.settings.showOverlay) {
      if (hostEl) hostEl.style.display = 'none';
      return;
    }

    const parsed = parseGameFromUrl();
    const gameOver = detectGameOverUi();
    const job = STATE.currentJob;

    // Only display overlay when we have a job OR we are on a finished game page.
    if (!job && (!parsed || !gameOver.finished)) {
      if (hostEl) hostEl.style.display = 'none';
      return;
    }

    if (hostEl) hostEl.style.display = '';
    const root = ensureShadowHost();
    clearShadowContent();

    // If dismissed, cancelled, or minimized, show a compact unobtrusive pill button.
    const showPillOnly =
      !job ||
      job.status === 'cancelled' ||
      STATE.minimized ||
      (STATE.dismissedForGame && STATE.dismissedForGame === STATE.currentGameId);

    if (showPillOnly) {
      let label = 'Analyze on Lichess';
      let dotClass = 'pill-dot';

      if (job && job.status !== 'cancelled') {
        if (ACTIVE_STATUSES.has(job.status) || job.status === 'extracting') {
          label = 'Lichess analyzing...';
          dotClass = 'pill-dot spin';
        } else if (job.status === 'completed' && job.result) {
          const mySide =
            job.userColor === 'black' ? job.result.players.black : job.result.players.white;
          label =
            typeof mySide?.accuracy === 'number'
              ? `Lichess: ${mySide.accuracy.toFixed(1)}%`
              : 'Lichess results ready';
        } else if (job.status === 'completed_local') {
          label = 'Open Lichess Board';
        } else if (job.status === 'needs_login' || job.status === 'challenge') {
          label = 'Lichess action needed';
          dotClass = 'pill-dot warn';
        } else if (job.status === 'error') {
          label = 'Lichess retry';
          dotClass = 'pill-dot err';
        }
      }

      const pill = el('button', {
        className: 'pill',
        onClick: () => {
          if (!job || job.status === 'cancelled') {
            triggerAnalysis({ force: Boolean(job?.status === 'cancelled'), allowShareModal: true });
          } else {
            STATE.minimized = false;
            STATE.dismissedForGame = null;
            renderOverlay();
          }
        },
      }, [
        el('span', { className: dotClass }),
        el('span', { textContent: label }),
      ]);
      root.appendChild(pill);
      return;
    }

    // Expanded panel.
    const header = el('div', { className: 'header' }, [
      el('div', { className: 'brand' }, [
        el('span', { className: 'brand-mark', textContent: '♞' }),
        el('span', { textContent: 'Lichess Analysis' }),
      ]),
      el('div', { className: 'header-actions' }, [
        job.lichessUrl
          ? el('button', {
              className: 'icon-btn',
              title: 'Open on Lichess',
              textContent: '↗',
              onClick: () => openUrl(job.lichessUrl),
            })
          : null,
        el('button', {
          className: 'icon-btn',
          title: 'Minimize',
          textContent: '–',
          onClick: () => {
            STATE.minimized = true;
            renderOverlay();
          },
        }),
        el('button', {
          className: 'icon-btn',
          title: 'Hide for this game',
          textContent: '×',
          onClick: () => {
            STATE.dismissedForGame = STATE.currentGameId;
            renderOverlay();
          },
        }),
      ]),
    ]);

    const body = el('div', { className: 'body' });
    const actions = el('div', { className: 'actions' });

    if (ACTIVE_STATUSES.has(job.status) || job.status === 'extracting') {
      body.appendChild(
        el('div', { className: 'status-box' }, [
          el('div', { className: 'spinner' }),
          el('div', {}, [
            el('div', { className: 'status-title', textContent: job.statusMessage || 'Analyzing on Lichess...' }),
            el('div', {
              className: 'status-sub',
              textContent: 'Using lichess.org/paste computer analysis',
            }),
          ]),
        ])
      );
      if (job.jobId) {
        actions.appendChild(
          el('button', {
            className: 'btn',
            textContent: 'View Lichess Tab',
            onClick: () => chrome.runtime.sendMessage({ type: 'FOCUS_JOB_TAB', jobId: job.jobId }),
          })
        );
        actions.appendChild(
          el('button', {
            className: 'btn small',
            textContent: '↻',
            title: 'Check Lichess tab now',
            onClick: () => chrome.runtime.sendMessage({ type: 'REFRESH_JOB_TAB', jobId: job.jobId }),
          })
        );
        actions.appendChild(
          el('button', {
            className: 'btn small',
            textContent: 'Cancel',
            onClick: () => {
              chrome.runtime.sendMessage({ type: 'CANCEL_JOB', jobId: job.jobId });
              STATE.currentJob = null;
              renderOverlay();
            },
          })
        );
      }
    } else if (job.status === 'needs_login') {
      body.appendChild(
        el('div', {
          className: 'notice',
          textContent:
            job.error ||
            'Sign in to Lichess (free account) to run server-side computer analysis.',
        })
      );
      actions.appendChild(
        el('button', {
          className: 'btn primary',
          textContent: 'Sign in to Lichess',
          onClick: () => openUrl('https://lichess.org/login'),
        })
      );
      if (job.jobId) {
        actions.appendChild(
          el('button', {
            className: 'btn',
            textContent: 'Local Board Only',
            onClick: () =>
              chrome.runtime.sendMessage({
                type: 'IMPORT_WITHOUT_SERVER_ANALYSIS',
                jobId: job.jobId,
              }),
          })
        );
        actions.appendChild(
          el('button', {
            className: 'btn small',
            textContent: 'Retry',
            onClick: () => triggerAnalysis({ force: true, allowShareModal: true }),
          })
        );
      }
    } else if (job.status === 'challenge') {
      body.appendChild(
        el('div', {
          className: 'notice',
          textContent:
            job.error ||
            'Please complete the verification check directly on the Lichess tab.',
        })
      );
      actions.appendChild(
        el('button', {
          className: 'btn primary',
          textContent: 'Open Lichess Tab',
          onClick: () => chrome.runtime.sendMessage({ type: 'FOCUS_JOB_TAB', jobId: job.jobId }),
        })
      );
    } else if (job.status === 'completed_local') {
      body.appendChild(
        el('div', {
          className: 'status-box',
        }, [
          el('div', {}, [
            el('div', { className: 'status-title', textContent: 'Imported to Lichess Board' }),
            el('div', {
              className: 'status-sub',
              textContent: 'Toggle the local Stockfish switch on Lichess for instant browser engine analysis.',
            }),
          ]),
        ])
      );
      actions.appendChild(
        el('button', {
          className: 'btn primary',
          textContent: 'Open Lichess Board',
          onClick: () => openUrl(job.lichessUrl || 'https://lichess.org'),
        })
      );
      actions.appendChild(
        el('button', {
          className: 'btn small',
          textContent: 'Retry Full',
          onClick: () => triggerAnalysis({ force: true, allowShareModal: true }),
        })
      );
    } else if (job.status === 'error') {
      body.appendChild(
        el('div', {
          className: 'notice error',
          textContent: job.error || 'Could not complete Lichess analysis.',
        })
      );
      actions.appendChild(
        el('button', {
          className: 'btn primary',
          textContent: 'Retry Analysis',
          onClick: () => triggerAnalysis({ force: true, allowShareModal: true }),
        })
      );
      if (job.lichessUrl) {
        actions.appendChild(
          el('button', {
            className: 'btn',
            textContent: 'Open Lichess',
            onClick: () => openUrl(job.lichessUrl),
          })
        );
      }
    } else if (job.status === 'completed' && job.result) {
      const r = job.result;
      const openingLabel = r.opening?.name
        ? `${r.opening.eco ? `${r.opening.eco} ` : ''}${r.opening.name}`
        : 'Lichess Computer Analysis';

      body.appendChild(
        el('div', { className: 'meta-line' }, [
          el('span', { className: 'opening', textContent: openingLabel, title: openingLabel }),
          el('span', { className: 'result-badge', textContent: r.result || '*' }),
        ])
      );

      body.appendChild(
        el('div', { className: 'cards' }, [
          buildSideCard(r.players.white, 'white', job.userColor === 'white'),
          buildSideCard(r.players.black, 'black', job.userColor === 'black'),
        ])
      );

      const chart = buildEvalChart(r.evalSeries, r.lichessUrl);
      if (chart) body.appendChild(chart);

      // Key moments filter & list.
      const allMoments = Array.isArray(r.keyMoments) ? r.keyMoments : [];
      if (allMoments.length > 0) {
        const activeFilter =
          STATE.momentFilter === 'auto'
            ? job.userColor
              ? 'mine'
              : 'all'
            : STATE.momentFilter;

        const filtered = allMoments.filter((m) => {
          if (activeFilter === 'mine' && job.userColor) return m.color === job.userColor;
          if (activeFilter === 'major') return m.judgment === 'Blunder' || m.judgment === 'Mistake';
          return true;
        });

        const makeFilterBtn = (id, label) =>
          el('button', {
            className: `filter-pill${activeFilter === id ? ' active' : ''}`,
            textContent: label,
            onClick: () => {
              STATE.momentFilter = id;
              renderOverlay();
            },
          });

        body.appendChild(
          el('div', { className: 'moments-header' }, [
            el('span', { className: 'section-label', textContent: `Key Moments (${filtered.length})` }),
            el('div', { className: 'filter-pills' }, [
              job.userColor ? makeFilterBtn('mine', 'Mine') : null,
              makeFilterBtn('major', '? / ??'),
              makeFilterBtn('all', 'All'),
            ]),
          ])
        );

        const list = el('div', { className: 'moments-list' });
        if (filtered.length === 0) {
          list.appendChild(
            el('div', {
              className: 'empty-moments',
              textContent:
                activeFilter === 'mine'
                  ? 'Clean game! No inaccuracies, mistakes, or blunders detected for you.'
                  : 'No moments match this filter.',
            })
          );
        } else {
          for (const m of filtered.slice(0, 20)) {
            const glyph =
              m.judgment === 'Blunder' ? '??' : m.judgment === 'Mistake' ? '?' : '?!';
            const prefix = m.color === 'white' ? `${m.moveNumber}.` : `${m.moveNumber}...`;
            const jClass = (m.judgment || '').toLowerCase();
            list.appendChild(
              el('button', {
                className: 'moment-row',
                title: 'Jump to this move on Lichess',
                onClick: () => {
                  if (r.lichessUrl) openUrl(`${r.lichessUrl}#${m.ply}`);
                },
              }, [
                el('span', { className: 'moment-left' }, [
                  el('span', { className: `moment-move ${jClass}`, textContent: `${prefix} ${m.san}${glyph}` }),
                  m.bestSan
                    ? el('span', { className: 'moment-best', textContent: `Best: ${m.bestSan}` })
                    : null,
                ]),
                el('span', {
                  className: 'moment-eval',
                  textContent: `${m.prevDisplayEval} → ${m.displayEval}`,
                }),
              ])
            );
          }
        }
        body.appendChild(list);
      } else if (r.metricsSource === 'lichess_dom') {
        body.appendChild(
          el('div', {
            className: 'footer-note',
            textContent: 'Summary read from Lichess page — open Lichess for move-by-move lines.',
          })
        );
      }

      if (r.metricsSource === 'computed_from_evals') {
        body.appendChild(
          el('div', {
            className: 'footer-note',
            textContent: 'Accuracy estimated using Lichess win% formula from Lichess evals.',
          })
        );
      } else if (job.fromCache) {
        body.appendChild(
          el('div', {
            className: 'footer-note',
            textContent: 'Loaded from cached Lichess analysis.',
          })
        );
      }

      actions.appendChild(
        el('button', {
          className: 'btn primary',
          textContent: 'Open on Lichess ↗',
          onClick: () => openUrl(r.lichessUrl || 'https://lichess.org'),
        })
      );
      actions.appendChild(
        el('button', {
          className: 'btn small',
          textContent: 'Copy',
          onClick: async (e) => {
            const btn = e.currentTarget;
            const res = await chrome.runtime.sendMessage({
              type: 'FORMAT_SUMMARY',
              result: r,
              userColor: job.userColor,
            });
            if (res?.text) {
              try {
                await navigator.clipboard.writeText(res.text);
                btn.textContent = 'Copied!';
                setTimeout(() => {
                  btn.textContent = 'Copy';
                }, 1400);
              } catch {
                btn.textContent = 'Failed';
              }
            }
          },
        })
      );
      actions.appendChild(
        el('button', {
          className: 'btn small',
          textContent: '↻',
          title: 'Re-analyze on Lichess',
          onClick: () => triggerAnalysis({ force: true, allowShareModal: true }),
        })
      );
    }

    const panel = el('div', { className: 'panel' }, [header, body, actions]);
    attachDragging(panel, header);
    root.appendChild(panel);
  }

  // ---- Lifecycle & Game Detection Loop ----

  async function syncWithBackgroundForGame(gameId) {
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'CHECK_CACHED_GAME',
        sourceGameId: gameId,
      });
      if (!res?.ok) return;
      if (res.settings) STATE.settings = res.settings;
      if (res.activeJob && gameId === STATE.currentGameId) {
        STATE.currentJob = res.activeJob;
      } else if (res.cached && gameId === STATE.currentGameId) {
        STATE.currentJob = res.cached;
      }
      renderOverlay();
    } catch {
      // Extension context may be reloading.
    }
  }

  async function checkPageState() {
    const parsed = parseGameFromUrl();

    if (location.href !== STATE.lastUrl) {
      STATE.lastUrl = location.href;
    }

    const nextGameId = parsed?.gameId || null;
    if (nextGameId !== STATE.currentGameId) {
      STATE.currentGameId = nextGameId;
      STATE.currentGameType = parsed?.gameType || null;
      STATE.currentJob = null;
      STATE.momentFilter = 'auto';
      if (nextGameId) {
        await syncWithBackgroundForGame(nextGameId);
      } else {
        renderOverlay();
      }
    }

    if (!parsed) return;

    const gameOver = detectGameOverUi();

    if (gameOver.finished) {
      // If we already have a job for this game, just keep overlay fresh.
      if (STATE.currentJob) {
        renderOverlay();
        return;
      }

      if (
        STATE.settings.autoAnalyze &&
        !parsed.isAnalysisPage &&
        !STATE.autoTriggeredGames.has(parsed.gameId) &&
        STATE.extractingGameId !== parsed.gameId
      ) {
        STATE.autoTriggeredGames.add(parsed.gameId);
        // Short delay lets Chess.com finish writing the game-over UI & API record.
        setTimeout(() => {
          if (STATE.currentGameId === parsed.gameId && !STATE.currentJob) {
            triggerAnalysis({ force: false, allowShareModal: false, gameOverInfo: gameOver });
          }
        }, 900);
      } else {
        renderOverlay();
      }
    }
  }

  // Receive live updates from background worker & popup commands.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'JOB_UPDATED' && msg.job) {
      const sameGame =
        !STATE.currentGameId ||
        !msg.job.sourceGameId ||
        msg.job.sourceGameId === STATE.currentGameId;
      if (sameGame) {
        STATE.currentJob = msg.job;
        if (msg.job.status === 'completed' || msg.job.status === 'needs_login' || msg.job.status === 'challenge') {
          STATE.minimized = false;
        }
        renderOverlay();
      }
    } else if (msg?.type === 'MANUAL_ANALYZE_REQUEST') {
      triggerAnalysis({ force: Boolean(msg.force), allowShareModal: true }).then((res) => {
        sendResponse(res || { ok: false });
      });
      return true;
    } else if (msg?.type === 'SETTINGS_UPDATED' && msg.settings) {
      STATE.settings = msg.settings;
      renderOverlay();
    } else if (msg?.type === 'GET_PAGE_GAME_INFO') {
      const parsed = parseGameFromUrl();
      const gameOver = detectGameOverUi();
      sendResponse({
        ok: true,
        isGamePage: Boolean(parsed),
        gameId: parsed?.gameId || null,
        gameType: parsed?.gameType || null,
        isFinished: gameOver.finished,
      });
    }
  });

  // Load initial settings and start observing Chess.com SPA updates.
  chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (res) => {
    if (res?.settings) STATE.settings = res.settings;
    checkPageState();
  });

  let checkTimer = null;
  const scheduleCheck = () => {
    if (checkTimer) return;
    checkTimer = setTimeout(() => {
      checkTimer = null;
      checkPageState();
    }, 350);
  };

  const observer = new MutationObserver(scheduleCheck);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('popstate', scheduleCheck);
  setInterval(scheduleCheck, 1500);
})();
