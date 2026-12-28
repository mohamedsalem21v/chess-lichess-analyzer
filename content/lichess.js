(() => {
  'use strict';

  // Prevent double-injection in the same frame.
  if (window.__chessComLichessExtLoaded) return;
  window.__chessComLichessExtLoaded = true;

  let activeMonitorJobId = null;
  let monitorObserver = null;
  let monitorInterval = null;
  let lastReportedGameId = null;
  let lastReportedSummaryHash = null;
  const submittedJobIds = new Set();

  function stopMonitoring() {
    activeMonitorJobId = null;
    if (monitorObserver) {
      monitorObserver.disconnect();
      monitorObserver = null;
    }
    if (monitorInterval) {
      clearInterval(monitorInterval);
      monitorInterval = null;
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function getCanonicalUrl() {
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href');
    if (canonical) return canonical;
    const ogUrl = document.querySelector('meta[property="og:url"]')?.getAttribute('content');
    if (ogUrl) return ogUrl;
    return null;
  }

  function detectBotChallenge() {
    if (
      document.querySelector(
        '#challenge-form, .cf-turnstile, iframe[src*="turnstile"], iframe[src*="hcaptcha"], iframe[src*="recaptcha"]'
      )
    ) {
      return true;
    }
    const text = (document.body?.innerText || '').slice(0, 1200).toLowerCase();
    return (
      text.includes('verify you are human') ||
      text.includes('checking your browser') ||
      text.includes('complete the captcha')
    );
  }

  function findPgnTextarea() {
    return (
      document.querySelector('textarea[name="pgn"]') ||
      document.querySelector('#form3-pgn') ||
      document.querySelector('form[action="/import"] textarea') ||
      document.querySelector('main form textarea') ||
      document.querySelector('textarea')
    );
  }

  function findAnalyseCheckbox(form) {
    const scope = form || document;
    const direct =
      scope.querySelector('input[type="checkbox"][name="analyse"]') ||
      scope.querySelector('#form3-analyse');
    if (direct) return direct;

    const checkboxes = scope.querySelectorAll('input[type="checkbox"]');
    for (const cb of checkboxes) {
      const id = cb.id;
      const label =
        (id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null) ||
        cb.closest('label');
      const labelText = (label?.textContent || '').trim();
      if (/computer analysis|request.*analysis|analyse/i.test(labelText)) {
        return cb;
      }
    }
    return null;
  }

  function findSubmitButton(form) {
    const scope = form || document;
    return (
      scope.querySelector('button[type="submit"]') ||
      scope.querySelector('input[type="submit"]') ||
      scope.querySelector('.submit')
    );
  }

  function readFormErrorText(form) {
    const selectors = [
      '.error',
      '.form-error',
      '.flash',
      '.alert',
      '[role="alert"]',
      '.invalid',
    ];
    for (const sel of selectors) {
      const el = (form && form.querySelector(sel)) || document.querySelector(`main ${sel}`);
      const txt = el?.textContent?.trim();
      if (txt && txt.length > 3 && txt.length < 300) {
        return txt;
      }
    }
    return null;
  }

  function isLoggedOutPastePage() {
    const hasSignInLink = Boolean(
      document.querySelector('a.signin, a[href^="/login"]')
    );
    const bodyText = (document.querySelector('main')?.textContent || '').toLowerCase();
    return hasSignInLink || (bodyText.includes('log in') && bodyText.includes('analysis'));
  }

  function triggerValueEvents(el) {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function parseSideBlock(el) {
    if (!el) return null;
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) return null;

    const pick = (re) => {
      const m = text.match(re);
      return m ? Number(m[1]) : null;
    };

    const inaccuracy = pick(/(\d+)\s*Inaccurac/i);
    const mistake = pick(/(\d+)\s*Mistake/i);
    const blunder = pick(/(\d+)\s*Blunder/i);
    const acpl =
      pick(/(\d+)\s*Average centipawn loss/i) ??
      pick(/Average centipawn loss\s*:?\s*(\d+)/i) ??
      pick(/ACPL\s*:?\s*(\d+)/i);
    const accuracy =
      pick(/(\d+(?:\.\d+)?)\s*%\s*Accuracy/i) ??
      pick(/Accuracy\s*:?\s*(\d+(?:\.\d+)?)\s*%/i);

    const opening =
      pick(/(\d+(?:\.\d+)?)\s*%\s*Opening/i) ??
      pick(/Opening\s*:?\s*(\d+(?:\.\d+)?)\s*%/i);
    const middlegame =
      pick(/(\d+(?:\.\d+)?)\s*%\s*Middlegame/i) ??
      pick(/Middlegame\s*:?\s*(\d+(?:\.\d+)?)\s*%/i);
    const endgame =
      pick(/(\d+(?:\.\d+)?)\s*%\s*Endgame/i) ??
      pick(/Endgame\s*:?\s*(\d+(?:\.\d+)?)\s*%/i);

    if (
      acpl == null &&
      accuracy == null &&
      blunder == null &&
      mistake == null &&
      inaccuracy == null
    ) {
      return null;
    }

    const playerEl = el.querySelector(
      '.advice-summary__player, .user-link, .player, strong, a'
    );
    const rawName = (playerEl?.textContent || '').trim();
    const name = rawName && rawName.length <= 40 ? rawName : null;

    const phaseAccuracy =
      opening != null || middlegame != null || endgame != null
        ? { opening, middlegame, endgame }
        : null;

    return {
      name,
      accuracy,
      acpl,
      inaccuracy: inaccuracy ?? 0,
      mistake: mistake ?? 0,
      blunder: blunder ?? 0,
      phaseAccuracy,
    };
  }

  /**
   * Scrape Lichess's `.advice-summary` panel accurately (supports current layout without .white/.black classes).
   */
  function extractDomSummary() {
    const summaryEl =
      document.querySelector('.advice-summary') ||
      document.querySelector('.game-analysis .advice-summary') ||
      document.querySelector('.analyse__underboard .advice-summary');

    let white = null;
    let black = null;

    if (summaryEl) {
      // Lichess renders two `.advice-summary__side` containers: index 0 = White, index 1 = Black.
      const sides = Array.from(summaryEl.querySelectorAll('.advice-summary__side'));
      if (sides.length >= 2) {
        white = parseSideBlock(sides[0]);
        black = parseSideBlock(sides[1]);
      } else {
        // Explicit color class/attribute fallbacks.
        white = parseSideBlock(
          summaryEl.querySelector('.white, [data-color="white"]')
        );
        black = parseSideBlock(
          summaryEl.querySelector('.black, [data-color="black"]')
        );
      }

      // Check sibling layout where each player has a `.advice-summary__player` header and adjacent table.
      if (!white && !black) {
        const tables = Array.from(summaryEl.querySelectorAll('table'));
        if (tables.length >= 2) {
          white = parseSideBlock(tables[0].parentElement || tables[0]);
          black = parseSideBlock(tables[1].parentElement || tables[1]);
        }
      }

      // Last-resort text scan on full `.advice-summary` matching "White's / Black's" blocks.
      if (!white && !black) {
        const fullText = (summaryEl.innerText || summaryEl.textContent || '').replace(/\s+/g, ' ').trim();
        const matches = Array.from(
          fullText.matchAll(
            /([A-Za-z0-9_.-]{2,32})?\s*(\d+)\s*Inaccurac\w*\s*(\d+)\s*Mistake\w*\s*(\d+)\s*Blunder\w*\s*(\d+)\s*Average centipawn loss(?:\s*(\d+(?:\.\d+)?)\s*%\s*Accuracy)?(?:\s*(\d+(?:\.\d+)?)\s*%\s*Opening)?(?:\s*(\d+(?:\.\d+)?)\s*%\s*Middlegame)?(?:\s*(\d+(?:\.\d+)?)\s*%\s*Endgame)?/gi
          )
        );
        if (matches.length >= 2) {
          const toSide = (m) => ({
            name: m[1] || null,
            inaccuracy: Number(m[2]),
            mistake: Number(m[3]),
            blunder: Number(m[4]),
            acpl: Number(m[5]),
            accuracy: m[6] != null ? Number(m[6]) : null,
            phaseAccuracy:
              m[7] != null || m[8] != null || m[9] != null
                ? {
                    opening: m[7] != null ? Number(m[7]) : null,
                    middlegame: m[8] != null ? Number(m[8]) : null,
                    endgame: m[9] != null ? Number(m[9]) : null,
                  }
                : null,
          });
          white = toSide(matches[0]);
          black = toSide(matches[1]);
        }
      }
    }

    if (!white && !black) return null;

    const openingEl = document.querySelector(
      '.opening-name, .analyse__underboard .opening, .game__meta__infos .opening'
    );
    const openingText = openingEl?.textContent?.trim() || '';
    let opening = null;
    if (openingText) {
      const m = openingText.match(/^([A-E]\d{2})\s+(.+)$/);
      opening = m ? { eco: m[1], name: m[2] } : { eco: '', name: openingText };
    }

    return { white, black, opening };
  }

  function detectRequestButtonState() {
    const buttons = Array.from(
      document.querySelectorAll('button, input[type="submit"], a.button')
    );
    const requestBtn = buttons.find((el) =>
      /request a computer analysis/i.test((el.textContent || el.value || '').trim())
    );
    if (!requestBtn) return null;
    const loggedOut = Boolean(document.querySelector('a.signin, a[href^="/login"]'));
    return loggedOut ? 'needs_login' : 'not_requested';
  }

  function extractGameIdFromPage() {
    const candidates = [location.href, getCanonicalUrl()].filter(Boolean);
    const reserved = new Set([
      'paste', 'import', 'login', 'logout', 'signup', 'analysis', 'training',
      'study', 'player', 'games', 'account', 'api', 'forum', 'tv', 'swiss',
      'tournament', 'team', 'inbox', 'coach', 'blog', 'learn', 'practice',
      'features', 'about', 'puzzle', 'puzzles', 'opening', 'openings',
    ]);
    for (const urlStr of candidates) {
      try {
        const parsed = new URL(urlStr);
        if (!/(^|\.)lichess\.org$/i.test(parsed.hostname)) continue;
        const parts = parsed.pathname.split('/').filter(Boolean);
        if (parts.length === 0) continue;
        if ((parts[0] === 'game' || parts[0] === 'import') && parts[1]) {
          const m = parts[1].match(/^([A-Za-z0-9]{8})(?:[A-Za-z0-9]{4})?$/);
          if (m) return m[1];
        }
        if (reserved.has(parts[0].toLowerCase())) continue;
        const m = parts[0].match(/^([A-Za-z0-9]{8})(?:[A-Za-z0-9]{4})?$/);
        if (m) return m[1];
      } catch {
        // Ignore invalid URL.
      }
    }
    return null;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    let node = el;
    while (node && node.nodeType === 1) {
      if (node.hidden || node.getAttribute?.('aria-hidden') === 'true') return false;
      if (typeof window.getComputedStyle === 'function') {
        const style = window.getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
      }
      node = node.parentElement;
    }
    return true;
  }

  function getAnalysisInProgressReason() {
    const scope =
      document.querySelector('.analyse__underboard') ||
      document.querySelector('.game-analysis') ||
      document.querySelector('main') ||
      document;

    const progressSelectors = [
      'progress',
      '[role="progressbar"]',
      '.analysis__progress',
      '.analysis-progress',
      '.server-eval-pending',
      '.analyse__underboard [aria-busy="true"]',
      '.game-analysis [aria-busy="true"]',
    ];
    for (const sel of progressSelectors) {
      const matches = scope.querySelectorAll(sel);
      for (const el of matches) {
        if (el.closest?.('.eval-gauge, .ceval')) continue;
        if (isElementVisible(el)) {
          return `selector:${sel}`;
        }
      }
    }

    const spinnerSelectors = [
      '.future-game-analysis .spinner',
      '.advice-summary .spinner',
      '.game-analysis .spinner',
    ];
    for (const sel of spinnerSelectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (isElementVisible(el)) {
          return `selector:${sel}`;
        }
      }
    }

    const strictBannerSelectors = [
      '.future-game-analysis',
      '.game-analysis__status',
      '.advice-summary__status',
      '.advice-summary__progress',
      '.analyse__tools .status',
    ];
    const strictRe =
      /\b(?:analysing|analyzing|in progress|queued|waiting for fishnet|computing|pending|remaining)\b/i;
    const moveCountRe = /\b\d+\s*\/\s*\d+\s*(?:moves?|plies?|positions?)\b/i;
    for (const sel of strictBannerSelectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (!isElementVisible(el)) continue;
        const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (strictRe.test(txt) || moveCountRe.test(txt)) {
          return `banner:${sel}:${txt.slice(0, 80)}`;
        }
      }
    }

    // Generic containers can hold unrelated UI words like "remaining" (clock) or "pending" (invites).
    // Only treat them as busy when they contain explicit server-analysis progress phrasing.
    const containerBannerSelectors = [
      '.analyse__underboard .message',
      '.analyse__underboard .panel',
    ];
    const containerRe =
      /\b(?:computer|server)\s+analysis\s+(?:is\s+)?(?:in progress|queued|pending|running)\b|\b(?:analysing|analyzing)(?:\s*\.\.\.|\s*…|\s+(?:game|moves?|positions?|this|\d))|\bwaiting for (?:fishnet|analysis)\b|\bfishnet\b.*(?:analys|queue|progress)/i;
    for (const sel of containerBannerSelectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (!isElementVisible(el)) continue;
        const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (containerRe.test(txt) || moveCountRe.test(txt)) {
          return `banner:${sel}:${txt.slice(0, 80)}`;
        }
      }
    }

    // Check if the "Request a computer analysis" button exists and is disabled/busy.
    const buttons = Array.from(
      document.querySelectorAll('button, input[type="submit"], a.button')
    );
    const busyReqBtn = buttons.find((el) => {
      if (!isElementVisible(el)) return false;
      const label = (el.textContent || el.value || '').trim();
      return (
        /analysing|analyzing|requesting.*analysis/i.test(label) ||
        (/request a computer analysis/i.test(label) && (el.disabled || el.getAttribute('aria-busy') === 'true'))
      );
    });
    if (busyReqBtn) {
      return `button:${(busyReqBtn.textContent || busyReqBtn.value || '').trim().slice(0, 60)}`;
    }

    return null;
  }

  function isAnalysisInProgress() {
    return Boolean(getAnalysisInProgressReason());
  }

  function hasCompleteDomSummary(summary) {
    if (!summary || typeof summary !== 'object') return false;
    const okSide = (s) =>
      Boolean(
        s &&
        typeof s.acpl === 'number' && Number.isFinite(s.acpl) &&
        typeof s.accuracy === 'number' && Number.isFinite(s.accuracy)
      );
    return okSide(summary.white) && okSide(summary.black);
  }

  function reportCurrentState(jobId, forceSummary = false) {
    if (!jobId) return;
    const handleReply = (res) => {
      if (chrome.runtime.lastError || res?.stop) {
        stopMonitoring();
      }
    };

    const gameId = extractGameIdFromPage();
    if (gameId && gameId !== lastReportedGameId) {
      lastReportedGameId = gameId;
      chrome.runtime.sendMessage({
        type: 'LICHESS_GAME_DETECTED',
        jobId,
        lichessGameId: gameId,
        lichessUrl: `https://lichess.org/${gameId}`,
      }, handleReply);
    }

    if (detectBotChallenge()) {
      chrome.runtime.sendMessage({
        type: 'LICHESS_PASTE_NEEDS_USER',
        jobId,
        reason: 'challenge',
        message: 'Lichess requires verification. Click here or open the Lichess tab to complete it.',
      }, handleReply);
      return;
    }

    if (/^\/(?:login|signup)(?:\/|$)/i.test(location.pathname)) {
      chrome.runtime.sendMessage({
        type: 'LICHESS_PASTE_NEEDS_USER',
        jobId,
        reason: 'login',
        message: 'Sign in to Lichess (free) to enable server computer analysis, or import anyway for local browser Stockfish.',
      }, handleReply);
      return;
    }

    const summary = extractDomSummary();
    if (summary) {
      const inProgressReason = getAnalysisInProgressReason();
      const analysisInProgress = Boolean(inProgressReason);
      const complete = !analysisInProgress && hasCompleteDomSummary(summary);
      const hash = JSON.stringify({ summary, analysisInProgress, inProgressReason });
      if (forceSummary || hash !== lastReportedSummaryHash) {
        lastReportedSummaryHash = hash;
        chrome.runtime.sendMessage({
          type: 'LICHESS_DOM_SUMMARY',
          jobId,
          url: location.href,
          canonicalUrl: getCanonicalUrl(),
          lichessGameId: gameId,
          summary,
          analysisInProgress,
          inProgressReason,
          summaryComplete: complete,
        }, handleReply);
      }
      return;
    }

    const reqState = detectRequestButtonState();
    if (reqState) {
      chrome.runtime.sendMessage({
        type: 'LICHESS_REQUEST_STATUS',
        jobId,
        status: reqState,
        message:
          reqState === 'not_requested'
            ? 'Open the Lichess tab and click "Request a computer analysis".'
            : undefined,
      }, handleReply);
    }
  }

  function startMonitoring(jobId) {
    if (!jobId) return;
    stopMonitoring();
    activeMonitorJobId = jobId;

    reportCurrentState(jobId);

    monitorObserver = new MutationObserver(() => {
      if (activeMonitorJobId) reportCurrentState(activeMonitorJobId);
    });
    if (document.body) {
      monitorObserver.observe(document.body, { childList: true, subtree: true });
    }

    const startedAt = Date.now();
    monitorInterval = setInterval(() => {
      if (!activeMonitorJobId || Date.now() - startedAt > 180000) {
        stopMonitoring();
        return;
      }
      reportCurrentState(activeMonitorJobId);
    }, 2000);
  }

  async function handlePasteSubmission(instruction) {
    const { jobId, pgn, allowAnonymous } = instruction;
    if (!jobId || submittedJobIds.has(jobId)) return;
    submittedJobIds.add(jobId);

    if (detectBotChallenge()) {
      chrome.runtime.sendMessage({
        type: 'LICHESS_PASTE_NEEDS_USER',
        jobId,
        reason: 'challenge',
        message: 'Lichess requires verification. Please complete it directly in the Lichess tab.',
      });
      return;
    }

    let textarea = null;
    for (let i = 0; i < 20; i += 1) {
      textarea = findPgnTextarea();
      if (textarea) break;
      await sleep(250);
    }

    if (!textarea) {
      chrome.runtime.sendMessage({
        type: 'LICHESS_PASTE_NEEDS_USER',
        jobId,
        reason: 'error',
        message: 'Could not locate the PGN input field on lichess.org/paste.',
      });
      return;
    }

    const form =
      textarea.closest('form') ||
      document.querySelector('form[action="/import"]') ||
      document.querySelector('main form');
    const analyseCheckbox = findAnalyseCheckbox(form);

    if ((!analyseCheckbox || analyseCheckbox.disabled) && !allowAnonymous) {
      const msg = isLoggedOutPastePage()
        ? 'Sign in to Lichess (free) to enable server computer analysis, or import anyway for local browser Stockfish.'
        : 'The "Request a computer analysis" checkbox was unavailable on lichess.org/paste. Make sure you are signed in to Lichess.';
      chrome.runtime.sendMessage({
        type: 'LICHESS_PASTE_NEEDS_USER',
        jobId,
        reason: 'login',
        message: msg,
      });
      return;
    }

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(textarea, pgn);
    else textarea.value = pgn;
    triggerValueEvents(textarea);

    if (analyseCheckbox && !analyseCheckbox.disabled && !analyseCheckbox.checked) {
      analyseCheckbox.checked = true;
      triggerValueEvents(analyseCheckbox);
    }

    const submitBtn = findSubmitButton(form);
    await chrome.runtime.sendMessage({ type: 'LICHESS_PASTE_SUBMITTED', jobId });

    // Start watching for SPA/in-page redirects or errors immediately.
    startMonitoring(jobId);

    if (form && typeof form.requestSubmit === 'function') {
      try {
        form.requestSubmit(submitBtn || undefined);
      } catch {
        if (submitBtn) submitBtn.click();
        else form.submit();
      }
    } else if (submitBtn) {
      submitBtn.click();
    } else if (form) {
      form.submit();
    } else {
      chrome.runtime.sendMessage({
        type: 'LICHESS_PASTE_NEEDS_USER',
        jobId,
        reason: 'error',
        message: 'Could not locate the submit button on lichess.org/paste.',
      });
      return;
    }

    // If Lichess rejects the PGN and keeps us on /paste or /import, surface the error text.
    await sleep(3500);
    if (location.pathname.startsWith('/paste') || location.pathname.startsWith('/import')) {
      const errText = readFormErrorText(form);
      if (errText) {
        chrome.runtime.sendMessage({
          type: 'LICHESS_PASTE_NEEDS_USER',
          jobId,
          reason: 'error',
          message: `Lichess import error: ${errText}`,
        });
      }
    }
  }

  // Answer on-demand inspection, push submit, and stop commands from background worker.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'SUBMIT_PASTE' && msg.jobId) {
      handlePasteSubmission(msg);
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === 'STOP_MONITORING') {
      if (!msg.jobId || !activeMonitorJobId || msg.jobId === activeMonitorJobId) {
        stopMonitoring();
      }
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === 'CHECK_ANALYSIS_DOM') {
      const gameId = extractGameIdFromPage();
      const summary = extractDomSummary();
      const requestState = detectRequestButtonState();
      const challenge = detectBotChallenge();
      const inProgressReason = getAnalysisInProgressReason();
      const analysisInProgress = Boolean(inProgressReason);
      const summaryComplete = Boolean(summary && !analysisInProgress && hasCompleteDomSummary(summary));
      if (msg.stop) {
        stopMonitoring();
      } else if (msg.jobId) {
        activeMonitorJobId = msg.jobId;
        if (summary) {
          lastReportedSummaryHash = JSON.stringify({ summary, analysisInProgress, inProgressReason });
        }
      }
      sendResponse({
        ok: true,
        url: location.href,
        canonicalUrl: getCanonicalUrl(),
        lichessGameId: gameId,
        summary,
        analysisInProgress,
        inProgressReason,
        summaryComplete,
        requestState,
        challenge,
      });
      return false;
    }
  });

  // On load, check whether THIS tab belongs to an extension-initiated job.
  chrome.runtime.sendMessage(
    {
      type: 'LICHESS_CHECK_TAB',
      url: location.href,
      canonicalUrl: getCanonicalUrl(),
    },
    (res) => {
      if (chrome.runtime.lastError || !res || res.action === 'IDLE') {
        if (res?.stop) stopMonitoring();
        return;
      }
      if (res.action === 'SUBMIT_PASTE') {
        handlePasteSubmission(res);
      } else if (res.action === 'MONITOR_GAME' || res.action === 'WAIT') {
        startMonitoring(res.jobId);
      }
    }
  );
})();
