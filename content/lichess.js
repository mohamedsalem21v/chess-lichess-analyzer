(() => {
  'use strict';

  // Prevent double-injection in the same frame.
  if (window.__chessComLichessExtLoaded) return;
  window.__chessComLichessExtLoaded = true;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function detectBotChallenge() {
    if (document.querySelector('#challenge-form, .cf-turnstile, iframe[src*="turnstile"], iframe[src*="hcaptcha"], iframe[src*="recaptcha"]')) {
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

    // Fallback: locate checkbox paired with a label mentioning computer analysis.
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
    const mentionsLoginForAnalysis =
      bodyText.includes('log in') && bodyText.includes('analysis');
    return hasSignInLink || mentionsLoginForAnalysis;
  }

  function triggerValueEvents(el) {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function handlePasteSubmission(instruction) {
    const { jobId, pgn, allowAnonymous } = instruction;

    if (detectBotChallenge()) {
      chrome.runtime.sendMessage({
        type: 'LICHESS_PASTE_NEEDS_USER',
        jobId,
        reason: 'challenge',
        message: 'Lichess requires verification. Please complete it directly in the Lichess tab.',
      });
      return;
    }

    // Wait briefly for the /paste form to render.
    let textarea = null;
    for (let i = 0; i < 16; i += 1) {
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

    const form = textarea.closest('form') || document.querySelector('form[action="/import"]') || document.querySelector('main form');
    const analyseCheckbox = findAnalyseCheckbox(form);

    // Server-side computer analysis on Lichess requires being signed in.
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

    // Fill PGN using the native value setter for compatibility.
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) {
      setter.call(textarea, pgn);
    } else {
      textarea.value = pgn;
    }
    triggerValueEvents(textarea);

    // Enable "Request a computer analysis" checkbox when available.
    if (analyseCheckbox && !analyseCheckbox.disabled) {
      if (!analyseCheckbox.checked) {
        analyseCheckbox.checked = true;
        triggerValueEvents(analyseCheckbox);
      }
    }

    const submitBtn = findSubmitButton(form);
    await chrome.runtime.sendMessage({ type: 'LICHESS_PASTE_SUBMITTED', jobId });

    // Submit the form cleanly.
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

    // If Lichess rejects the PGN and keeps us on /paste or /import, surface the error message.
    await sleep(3000);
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

  function extractDomSummary() {
    const summaryEl =
      document.querySelector('.advice-summary') ||
      document.querySelector('.game-analysis') ||
      document.querySelector('.analyse__underboard');
    if (!summaryEl) return null;

    const parseSide = (sideKey) => {
      const col =
        summaryEl.querySelector(`.advice-summary__side.${sideKey}`) ||
        summaryEl.querySelector(`.advice-summary__player[data-color="${sideKey}"]`) ||
        summaryEl.querySelector(`table.${sideKey}`) ||
        summaryEl.querySelector(`.${sideKey}`);
      if (!col) return null;

      const text = col.innerText || col.textContent || '';
      const pick = (re) => {
        const m = text.match(re);
        return m ? Number(m[1]) : null;
      };

      const acpl = pick(/(\d+)\s*Average centipawn loss/i) ?? pick(/ACPL\s*:?\s*(\d+)/i);
      const accuracy = pick(/(\d+(?:\.\d+)?)\s*%\s*Accuracy/i) ?? pick(/Accuracy\s*:?\s*(\d+(?:\.\d+)?)\s*%/i);
      const inaccuracy = pick(/(\d+)\s*Inaccurac/i);
      const mistake = pick(/(\d+)\s*Mistake/i);
      const blunder = pick(/(\d+)\s*Blunder/i);

      if (acpl == null && accuracy == null && blunder == null && mistake == null && inaccuracy == null) {
        return null;
      }

      return {
        accuracy,
        acpl,
        inaccuracy: inaccuracy ?? 0,
        mistake: mistake ?? 0,
        blunder: blunder ?? 0,
      };
    };

    const white = parseSide('white');
    const black = parseSide('black');
    if (!white && !black) return null;

    const openingEl = document.querySelector('.opening-name, .analyse__underboard .opening');
    const openingText = openingEl?.textContent?.trim() || '';
    let opening = null;
    if (openingText) {
      const m = openingText.match(/^([A-E]\d{2})\s+(.+)$/);
      opening = m ? { eco: m[1], name: m[2] } : { eco: '', name: openingText };
    }

    return { white, black, opening };
  }

  function inspectGameAnalysisState(jobId) {
    // Check if the imported game is waiting for a manual "Request a computer analysis" click.
    const buttons = Array.from(document.querySelectorAll('button, input[type="submit"], a.button'));
    const requestBtn = buttons.find((el) =>
      /request a computer analysis/i.test((el.textContent || el.value || '').trim())
    );
    if (requestBtn) {
      const loggedOut = Boolean(document.querySelector('a.signin, a[href^="/login"]'));
      if (loggedOut) {
        chrome.runtime.sendMessage({
          type: 'LICHESS_REQUEST_STATUS',
          jobId,
          status: 'needs_login',
        });
      } else {
        chrome.runtime.sendMessage({
          type: 'LICHESS_REQUEST_STATUS',
          jobId,
          status: 'not_requested',
          message: 'Open the Lichess tab and click "Request a computer analysis".',
        });
      }
      return;
    }

    // Check if Lichess already rendered analysis summary in the DOM.
    const summary = extractDomSummary();
    if (summary) {
      chrome.runtime.sendMessage({
        type: 'LICHESS_DOM_SUMMARY',
        jobId,
        summary,
      });
    }
  }

  // Listen for on-demand DOM checks from background worker.
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'CHECK_ANALYSIS_DOM' && msg.jobId) {
      const summary = extractDomSummary();
      if (summary) {
        chrome.runtime.sendMessage({
          type: 'LICHESS_DOM_SUMMARY',
          jobId: msg.jobId,
          summary,
        });
      }
    }
  });

  // On load, check whether THIS tab belongs to an extension-initiated job.
  chrome.runtime.sendMessage({ type: 'LICHESS_CHECK_TAB' }, (res) => {
    if (chrome.runtime.lastError || !res || res.action === 'IDLE') {
      return;
    }
    if (res.action === 'SUBMIT_PASTE') {
      handlePasteSubmission(res);
    } else if (res.action === 'MONITOR_GAME') {
      setTimeout(() => inspectGameAnalysisState(res.jobId), 2000);
    }
  });
})();
