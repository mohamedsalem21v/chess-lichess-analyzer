import {
  buildChessComGameUrl,
  detectUserColor,
  extractChessComGameId,
  extractLichessGameId,
  hashString,
  parsePgnHeaders,
  validatePgn,
} from './shared/pgn-utils.js';
import {
  formatSummaryText,
  isLichessAnalysisComplete,
  parseLichessAnnotatedPgn,
  parseLichessGameJson,
} from './shared/analysis-parser.js';

const DEFAULT_SETTINGS = {
  autoAnalyze: true,
  openInBackground: true,
  autoCloseTab: false,
  showOverlay: true,
  chessComUsername: '',
};

const STORAGE_KEYS = {
  settings: 'settings',
  jobsById: 'jobsById',
  tabToJobId: 'tabToJobId',
  analyzedByKey: 'analyzedByKey',
  history: 'history',
  latestJobId: 'latestJobId',
};

const MAX_HISTORY = 25;
const MAX_JOBS_STORED = 20;
const ACTIVE_STATUSES = new Set(['opening_paste', 'submitting', 'waiting_redirect', 'analyzing']);

// Active in-memory poll tokens to avoid duplicate polling/redirect loops for the same job.
const activePolls = new Map();
const activeRedirectWatchers = new Map();

async function getStore() {
  const data = await chrome.storage.local.get(Object.values(STORAGE_KEYS));
  return {
    settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
    jobsById: data.jobsById || {},
    tabToJobId: data.tabToJobId || {},
    analyzedByKey: data.analyzedByKey || {},
    history: Array.isArray(data.history) ? data.history : [],
    latestJobId: data.latestJobId || null,
  };
}

async function setStore(patch) {
  await chrome.storage.local.set(patch);
}

function pruneJobs(jobsById, keepId) {
  const entries = Object.entries(jobsById);
  if (entries.length <= MAX_JOBS_STORED) return jobsById;
  entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
  const next = {};
  for (const [id, job] of entries.slice(0, MAX_JOBS_STORED)) {
    next[id] = job;
  }
  if (keepId && jobsById[keepId]) {
    next[keepId] = jobsById[keepId];
  }
  return next;
}

function setBadge(text, color) {
  try {
    chrome.action.setBadgeText({ text: text ? String(text) : '' });
    if (color) {
      chrome.action.setBadgeBackgroundColor({ color });
    }
  } catch {
    // Ignore badge errors in contexts without action support.
  }
}

function updateBadgeForJob(job) {
  if (!job) {
    setBadge('', '#4c566a');
    return;
  }
  if (ACTIVE_STATUSES.has(job.status)) {
    setBadge('...', '#3b82f6');
    return;
  }
  if (job.status === 'completed' && job.result) {
    const side = job.userColor === 'black' ? job.result.players.black : job.result.players.white;
    if (typeof side?.accuracy === 'number') {
      const pct = Math.round(side.accuracy);
      const color = pct >= 85 ? '#22c55e' : pct >= 70 ? '#eab308' : '#ef4444';
      setBadge(String(pct), color);
      return;
    }
    setBadge('OK', '#22c55e');
    return;
  }
  if (job.status === 'needs_login' || job.status === 'challenge') {
    setBadge('!', '#f59e0b');
    return;
  }
  if (job.status === 'error') {
    setBadge('ERR', '#ef4444');
    return;
  }
  setBadge('', '#4c566a');
}

function sanitizeJobForClient(job) {
  if (!job) return null;
  return {
    jobId: job.jobId,
    dedupeKey: job.dedupeKey,
    sourceGameId: job.sourceGameId,
    sourceUrl: job.sourceUrl,
    sourceTabId: job.sourceTabId,
    players: job.players,
    userColor: job.userColor,
    status: job.status,
    statusMessage: job.statusMessage,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    tabId: job.tabId,
    lichessGameId: job.lichessGameId,
    lichessUrl: job.lichessUrl,
    error: job.error,
    result: job.result,
    allowAnonymous: Boolean(job.allowAnonymous),
    fromCache: Boolean(job.fromCache),
  };
}

async function broadcastJobUpdate(job) {
  const payload = { type: 'JOB_UPDATED', job: sanitizeJobForClient(job) };
  // Send to popup / extension pages.
  chrome.runtime.sendMessage(payload).catch(() => {});

  // Send to the originating Chess.com tab (and any open Chess.com tabs showing this game).
  try {
    const tabs = await chrome.tabs.query({ url: 'https://www.chess.com/*' });
    for (const tab of tabs) {
      if (tab.id == null) continue;
      if (tab.id === job.sourceTabId || (job.sourceGameId && tab.url && tab.url.includes(job.sourceGameId))) {
        chrome.tabs.sendMessage(tab.id, payload).catch(() => {});
      }
    }
  } catch {
    // Ignore tab broadcast errors.
  }
}

async function updateJob(jobId, patch) {
  const store = await getStore();
  const existing = store.jobsById[jobId];
  if (!existing) return null;
  const updated = {
    ...existing,
    ...patch,
    updatedAt: Date.now(),
  };
  const nextJobs = pruneJobs({ ...store.jobsById, [jobId]: updated }, jobId);
  await setStore({
    jobsById: nextJobs,
    latestJobId: jobId,
  });
  updateBadgeForJob(updated);
  await broadcastJobUpdate(updated);
  return updated;
}

function getMonthPairsToSearch() {
  const now = new Date();
  const months = [
    { year: now.getUTCFullYear(), month: String(now.getUTCMonth() + 1).padStart(2, '0') },
  ];
  // Around month boundary in UTC, a just-finished game may be in the previous month.
  if (now.getUTCDate() <= 2) {
    const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    months.push({
      year: prev.getUTCFullYear(),
      month: String(prev.getUTCMonth() + 1).padStart(2, '0'),
    });
  }
  return months;
}

/**
 * Look up a finished Chess.com game's official PGN via Chess.com's public API.
 */
async function fetchChessComPubApiPgn(gameId, usernames = []) {
  const cleanUsers = [...new Set(
    usernames
      .map((u) => (u ? String(u).trim().toLowerCase() : ''))
      .filter((u) => /^[a-z0-9_-]{2,40}$/i.test(u))
  )];
  if (!gameId || cleanUsers.length === 0) return null;

  const months = getMonthPairsToSearch();

  for (const username of cleanUsers) {
    for (const { year, month } of months) {
      const apiUrl = `https://api.chess.com/pub/player/${encodeURIComponent(username)}/games/${year}/${month}`;
      try {
        const res = await fetch(apiUrl, { cache: 'no-store' });
        if (!res.ok) continue;
        const data = await res.json();
        const games = Array.isArray(data?.games) ? data.games : [];
        const matched = games.find((g) => {
          if (!g || !g.url) return false;
          return g.url.endsWith(`/${gameId}`) || g.url.includes(`/${gameId}?`);
        });
        if (matched && matched.pgn) {
          return {
            pgn: matched.pgn,
            url: matched.url,
            white: matched.white?.username || null,
            black: matched.black?.username || null,
            whiteElo: matched.white?.rating ?? null,
            blackElo: matched.black?.rating ?? null,
            source: 'pubapi',
            matchedUsername: username,
          };
        }
      } catch {
        // Ignore transient network errors and continue to next fallback.
      }
    }
  }
  return null;
}

/**
 * Check Chess.com internal callback for player metadata & finished status (no TCN decoding needed).
 */
async function fetchChessComCallbackMeta(gameId, gameType = 'live') {
  if (!gameId || (gameType !== 'live' && gameType !== 'daily')) return null;
  const endpoint = `https://www.chess.com/callback/${gameType}/game/${encodeURIComponent(gameId)}`;
  try {
    const res = await fetch(endpoint, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    const game = data?.game || data;
    if (!game) return null;
    const headers = game.pgnHeaders || {};
    const top = data?.players?.top;
    const bottom = data?.players?.bottom;
    const usernames = [
      headers.White,
      headers.Black,
      top?.username,
      bottom?.username,
    ].filter(Boolean);
    return {
      isFinished: Boolean(game.isFinished || game.gameEndReason || (headers.Result && headers.Result !== '*')),
      pgnHeaders: headers,
      usernames: [...new Set(usernames)],
      white: headers.White || null,
      black: headers.Black || null,
      whiteElo: headers.WhiteElo ?? null,
      blackElo: headers.BlackElo ?? null,
      result: headers.Result || null,
    };
  } catch {
    return null;
  }
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithTimeout(url, headers = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers,
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    const data = await res.json();
    return { ok: true, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, error: String(err), data: null };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, text: '' };
    }
    const text = await res.text();
    return { ok: true, status: res.status, text };
  } catch (err) {
    return { ok: false, status: 0, error: String(err), text: '' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Save a completed analysis result to history and cache, then optionally close Lichess tab.
 */
async function finalizeCompletedJob(jobId, result) {
  const store = await getStore();
  const job = store.jobsById[jobId];
  if (!job || job.status === 'cancelled') return null;

  const userColor =
    job.userColor ||
    detectUserColor(
      result.players.white.name,
      result.players.black.name,
      store.settings.chessComUsername
    );

  // Merge Chess.com player names if Lichess import left placeholders.
  if (result.players.white.name === 'White' && job.players?.white) {
    result.players.white.name = job.players.white;
  }
  if (result.players.black.name === 'Black' && job.players?.black) {
    result.players.black.name = job.players.black;
  }

  const completedAt = Date.now();
  const updatedJob = {
    ...job,
    userColor,
    result,
    status: 'completed',
    statusMessage: 'Computer analysis complete',
    error: null,
    updatedAt: completedAt,
    completedAt,
  };

  const cacheKey = job.dedupeKey;
  const nextAnalyzed = { ...store.analyzedByKey };
  if (cacheKey) {
    nextAnalyzed[cacheKey] = {
      jobId,
      sourceGameId: job.sourceGameId,
      sourceUrl: job.sourceUrl,
      lichessGameId: result.lichessGameId,
      lichessUrl: result.lichessUrl,
      userColor,
      result,
      completedAt,
    };
  }
  // Keep cache bounded.
  const cacheEntries = Object.entries(nextAnalyzed);
  if (cacheEntries.length > 50) {
    cacheEntries.sort((a, b) => (b[1].completedAt || 0) - (a[1].completedAt || 0));
    const trimmed = {};
    for (const [k, v] of cacheEntries.slice(0, 50)) trimmed[k] = v;
    Object.keys(nextAnalyzed).forEach((k) => {
      if (!(k in trimmed)) delete nextAnalyzed[k];
    });
  }

  const historyItem = {
    key: cacheKey || jobId,
    jobId,
    sourceGameId: job.sourceGameId,
    sourceUrl: job.sourceUrl,
    lichessGameId: result.lichessGameId,
    lichessUrl: result.lichessUrl,
    white: result.players.white.name,
    black: result.players.black.name,
    whiteAccuracy: result.players.white.accuracy,
    blackAccuracy: result.players.black.accuracy,
    whiteBlunders: result.players.white.blunder,
    blackBlunders: result.players.black.blunder,
    result: result.result,
    opening: result.opening,
    userColor,
    completedAt,
  };
  const nextHistory = [
    historyItem,
    ...store.history.filter((h) => h.key !== historyItem.key),
  ].slice(0, MAX_HISTORY);

  const nextJobs = pruneJobs({ ...store.jobsById, [jobId]: updatedJob }, jobId);
  await setStore({
    jobsById: nextJobs,
    analyzedByKey: nextAnalyzed,
    history: nextHistory,
    latestJobId: jobId,
  });

  updateBadgeForJob(updatedJob);
  await broadcastJobUpdate(updatedJob);

  if (store.settings.autoCloseTab && updatedJob.tabId != null) {
    chrome.tabs.remove(updatedJob.tabId).catch(() => {});
  }

  return updatedJob;
}

function namesMatch(a, b) {
  if (!a || !b) return false;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function mergeSideWithDom(apiSide, domSide) {
  if (!domSide) return apiSide;
  return {
    ...apiSide,
    accuracy: apiSide.accuracy ?? domSide.accuracy ?? null,
    acpl: apiSide.acpl ?? domSide.acpl ?? null,
    inaccuracy: apiSide.inaccuracy ?? domSide.inaccuracy ?? 0,
    mistake: apiSide.mistake ?? domSide.mistake ?? 0,
    blunder: apiSide.blunder ?? domSide.blunder ?? 0,
    phaseAccuracy: domSide.phaseAccuracy || apiSide.phaseAccuracy || null,
  };
}

function alignDomSides(domSummary, whiteExpected, blackExpected) {
  let w = domSummary?.white || null;
  let b = domSummary?.black || null;
  if (
    w && b && w.name && b.name && whiteExpected && blackExpected &&
    namesMatch(w.name, blackExpected) && namesMatch(b.name, whiteExpected)
  ) {
    const tmp = w;
    w = b;
    b = tmp;
  }
  return { white: w, black: b };
}

function mergeDomSummaryIntoResult(result, domSummary, job) {
  if (!result || !domSummary) return result;
  const aligned = alignDomSides(
    domSummary,
    result.players.white.name || job?.players?.white,
    result.players.black.name || job?.players?.black
  );
  return {
    ...result,
    opening: result.opening || domSummary.opening || null,
    players: {
      white: mergeSideWithDom(result.players.white, aligned.white),
      black: mergeSideWithDom(result.players.black, aligned.black),
    },
  };
}

function buildResultFromDomSummary(job, domSummary, explicitGameId = null) {
  const headers = parsePgnHeaders(job.pgn || '');
  const expectedWhite = job.players?.white || headers.White || 'White';
  const expectedBlack = job.players?.black || headers.Black || 'Black';
  const aligned = alignDomSides(domSummary, expectedWhite, expectedBlack);
  const gameId = explicitGameId || job.lichessGameId || null;

  return {
    lichessGameId: gameId,
    lichessUrl: gameId ? `https://lichess.org/${gameId}` : job.lichessUrl || null,
    opening: domSummary.opening || (headers.Opening ? { eco: headers.ECO || '', name: headers.Opening } : null),
    result: headers.Result || '*',
    status: null,
    speed: null,
    players: {
      white: {
        name: expectedWhite !== 'White' ? expectedWhite : (aligned.white?.name || 'White'),
        rating: job.players?.whiteElo ?? (headers.WhiteElo ? Number(headers.WhiteElo) || null : null),
        accuracy: aligned.white?.accuracy ?? null,
        acpl: aligned.white?.acpl ?? null,
        inaccuracy: aligned.white?.inaccuracy ?? 0,
        mistake: aligned.white?.mistake ?? 0,
        blunder: aligned.white?.blunder ?? 0,
        phaseAccuracy: aligned.white?.phaseAccuracy || null,
      },
      black: {
        name: expectedBlack !== 'Black' ? expectedBlack : (aligned.black?.name || 'Black'),
        rating: job.players?.blackElo ?? (headers.BlackElo ? Number(headers.BlackElo) || null : null),
        accuracy: aligned.black?.accuracy ?? null,
        acpl: aligned.black?.acpl ?? null,
        inaccuracy: aligned.black?.inaccuracy ?? 0,
        mistake: aligned.black?.mistake ?? 0,
        blunder: aligned.black?.blunder ?? 0,
        phaseAccuracy: aligned.black?.phaseAccuracy || null,
      },
    },
    evalSeries: [],
    keyMoments: [],
    totalMoves: 0,
    analyzedPlies: 0,
    hasAnalysis: true,
    metricsSource: 'lichess_dom',
  };
}

/**
 * Try fetching a Lichess game's analysis from official API export, web export, _ids NDJSON, and PGN.
 */
async function tryFetchLichessResultOnce(gameId, pgn) {
  if (!gameId) return { result: null, rateLimited: false };

  // 1a. Official API JSON export.
  const apiUrl = `https://lichess.org/api/game/export/${encodeURIComponent(gameId)}?evals=true&accuracy=true&opening=true&clocks=true`;
  const apiRes = await fetchJsonWithTimeout(apiUrl, { Accept: 'application/json' });
  if (apiRes.status === 429) return { result: null, rateLimited: true };
  if (apiRes.ok && apiRes.data && isLichessAnalysisComplete(apiRes.data)) {
    const parsed = parseLichessGameJson(apiRes.data, pgn);
    if (parsed && parsed.hasAnalysis) return { result: parsed, rateLimited: false };
  }

  // 1b. Web export route with JSON Accept header.
  const webUrl = `https://lichess.org/game/export/${encodeURIComponent(gameId)}?evals=true&accuracy=true&opening=true&clocks=true&pgnInJson=true`;
  const webRes = await fetchJsonWithTimeout(webUrl, { Accept: 'application/json' });
  if (webRes.status === 429) return { result: null, rateLimited: true };
  if (webRes.ok && webRes.data && isLichessAnalysisComplete(webRes.data)) {
    const parsed = parseLichessGameJson(webRes.data, pgn);
    if (parsed && parsed.hasAnalysis) return { result: parsed, rateLimited: false };
  }

  // 2. _ids NDJSON batch export (works well for imported games).
  const idsUrl = 'https://lichess.org/api/games/export/_ids?evals=true&accuracy=true&opening=true&clocks=true';
  const ndjsonRes = await fetchTextWithTimeout(idsUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/x-ndjson',
      'Content-Type': 'text/plain',
    },
    body: gameId,
  });
  if (ndjsonRes.status === 429) return { result: null, rateLimited: true };
  if (ndjsonRes.ok && ndjsonRes.text.trim()) {
    try {
      const firstLine = ndjsonRes.text.trim().split('\n')[0];
      const obj = JSON.parse(firstLine);
      if (isLichessAnalysisComplete(obj)) {
        const parsed = parseLichessGameJson(obj, pgn);
        if (parsed && parsed.hasAnalysis) return { result: parsed, rateLimited: false };
      }
    } catch {
      // Ignore NDJSON parse issues.
    }
  }

  // 3. PGN export with inline [%eval] comments.
  const pgnUrl = `https://lichess.org/game/export/${encodeURIComponent(gameId)}?evals=true&clocks=true&opening=true`;
  const pgnRes = await fetchTextWithTimeout(pgnUrl, {
    headers: { Accept: 'application/x-chess-pgn, text/plain' },
  });
  if (pgnRes.status === 429) return { result: null, rateLimited: true };
  if (pgnRes.ok && pgnRes.text.includes('[%eval')) {
    const parsedPgn = parseLichessAnnotatedPgn(pgnRes.text, {
      lichessGameId: gameId,
      lichessUrl: `https://lichess.org/${gameId}`,
    });
    if (parsedPgn && parsedPgn.hasAnalysis) return { result: parsedPgn, rateLimited: false };
  }

  return { result: null, rateLimited: false };
}

/**
 * Poll Lichess export API (JSON, _ids NDJSON, and annotated PGN fallbacks) until analysis completes.
 */
async function pollLichessAnalysis(jobId) {
  if (activePolls.has(jobId)) return;
  const pollToken = Symbol('poll');
  activePolls.set(jobId, pollToken);

  const maxAttempts = 28; // ~2 minutes with gentle backoff
  let attempt = 0;

  try {
    while (activePolls.get(jobId) === pollToken && attempt < maxAttempts) {
      attempt += 1;
      const store = await getStore();
      const job = store.jobsById[jobId];
      if (!job || job.status === 'cancelled' || job.status === 'completed' || !job.lichessGameId) {
        break;
      }

      const gameId = job.lichessGameId;
      const fetched = await tryFetchLichessResultOnce(gameId, job.pgn);

      if (fetched.result) {
        const enriched = job.pendingDomSummary
          ? mergeDomSummaryIntoResult(fetched.result, job.pendingDomSummary, job)
          : fetched.result;
        await finalizeCompletedJob(jobId, enriched);
        break;
      }

      if (fetched.rateLimited) {
        await updateJob(jobId, { statusMessage: 'Rate limited by Lichess — backing off...' });
        await sleep(12000);
        continue;
      }

      // Ask the open Lichess tab for DOM summary right away (don't wait until attempt 4).
      if (job.tabId != null) {
        try {
          const domRes = await chrome.tabs.sendMessage(job.tabId, {
            type: 'CHECK_ANALYSIS_DOM',
            jobId,
            lichessGameId: gameId,
          });
          if (domRes?.summary && (domRes.summary.white?.acpl != null || domRes.summary.black?.acpl != null)) {
            await handleDomSummary(jobId, domRes.summary, domRes.lichessGameId || gameId, domRes.url);
            break;
          }
        } catch {
          // Tab might still be loading or closed.
        }
      }

      const elapsedSec = Math.round((Date.now() - (job.analysisStartedAt || job.createdAt)) / 1000);
      await updateJob(jobId, {
        statusMessage: `Lichess Stockfish analyzing... (${elapsedSec}s)`,
      });

      const delay = attempt <= 4 ? 2500 : attempt <= 10 ? 4000 : 6000;
      await sleep(delay);
    }

    const finalStore = await getStore();
    const finalJob = finalStore.jobsById[jobId];
    if (
      activePolls.get(jobId) === pollToken &&
      finalJob &&
      finalJob.status === 'analyzing'
    ) {
      if (finalJob.pendingDomSummary) {
        await finalizeCompletedJob(
          jobId,
          buildResultFromDomSummary(finalJob, finalJob.pendingDomSummary)
        );
      } else {
        await updateJob(jobId, {
          status: 'error',
          error: 'Timed out waiting for Lichess computer analysis results. Open the Lichess game tab to check progress or click Retry.',
          statusMessage: 'Analysis timed out',
        });
      }
    }
  } finally {
    if (activePolls.get(jobId) === pollToken) {
      activePolls.delete(jobId);
    }
  }
}

async function handleDomSummary(jobId, domSummary, explicitGameId = null, tabUrl = null) {
  const store = await getStore();
  const job = store.jobsById[jobId];
  if (!job || job.status === 'cancelled' || job.status === 'completed') return;
  if (!domSummary || (domSummary.white?.acpl == null && domSummary.black?.acpl == null && domSummary.white?.accuracy == null && domSummary.black?.accuracy == null)) {
    return;
  }

  const gameId =
    explicitGameId ||
    (tabUrl ? extractLichessGameId(tabUrl) : null) ||
    job.lichessGameId ||
    null;

  // Save DOM summary immediately so phaseAccuracy (Opening/Middlegame/Endgame) is never lost.
  await updateJob(jobId, {
    pendingDomSummary: domSummary,
    ...(gameId ? { lichessGameId: gameId, lichessUrl: `https://lichess.org/${gameId}` } : {}),
    status: 'analyzing',
    statusMessage: 'Fetching eval graph & move breakdown from Lichess...',
  });

  // Do one quick API export attempt so we include the eval graph & key moments if available.
  if (gameId) {
    const fetched = await tryFetchLichessResultOnce(gameId, job.pgn);
    if (fetched.result) {
      const merged = mergeDomSummaryIntoResult(fetched.result, domSummary, job);
      await finalizeCompletedJob(jobId, merged);
      return;
    }
  }

  // Otherwise finalize immediately using Lichess's real DOM summary (including phase accuracy!).
  const latestStore = await getStore();
  const latestJob = latestStore.jobsById[jobId];
  if (!latestJob || latestJob.status === 'completed' || latestJob.status === 'cancelled') return;
  await finalizeCompletedJob(jobId, buildResultFromDomSummary(latestJob, domSummary, gameId));
}

function domSummaryMatchesJobPlayers(domSummary, job) {
  if (!domSummary || !job?.players) return false;
  const expected = [job.players.white, job.players.black]
    .filter(Boolean)
    .map((s) => s.trim().toLowerCase());
  const actual = [domSummary.white?.name, domSummary.black?.name]
    .filter(Boolean)
    .map((s) => s.trim().toLowerCase());
  if (expected.length === 0 || actual.length === 0) return false;
  return expected.some((name) => name !== 'white' && name !== 'black' && actual.includes(name));
}

/**
 * Actively inspect a job's tracked Lichess tab (and fallback-scan open Lichess tabs)
 * so redirects or completed DOM summaries are never missed.
 */
async function inspectActiveJobNow(jobId = null) {
  const store = await getStore();
  const job = jobId
    ? store.jobsById[jobId]
    : Object.values(store.jobsById).find((j) => ACTIVE_STATUSES.has(j.status));
  if (!job || !ACTIVE_STATUSES.has(job.status)) return null;

  const tryInspectTab = async (tab) => {
    if (!tab?.id) return false;
    const url = tab.url || '';
    const urlGameId = extractLichessGameId(url);
    if (urlGameId && tab.id === job.tabId) {
      await handleLichessGameDetected(job.jobId, urlGameId, `https://lichess.org/${urlGameId}`);
    }
    try {
      const domRes = await chrome.tabs.sendMessage(tab.id, {
        type: 'CHECK_ANALYSIS_DOM',
        jobId: job.jobId,
        lichessGameId: urlGameId || job.lichessGameId || null,
      });
      if (!domRes?.ok) return false;
      const detectedId =
        domRes.lichessGameId ||
        extractLichessGameId(domRes.url) ||
        extractLichessGameId(domRes.canonicalUrl) ||
        urlGameId;

      const isTrackedTab = tab.id === job.tabId;
      const matchesPlayers = domRes.summary ? domSummaryMatchesJobPlayers(domRes.summary, job) : false;

      if (detectedId && (isTrackedTab || matchesPlayers || (job.lichessGameId && detectedId === job.lichessGameId))) {
        if (!isTrackedTab) {
          const curStore = await getStore();
          await setStore({
            tabToJobId: { ...curStore.tabToJobId, [String(tab.id)]: job.jobId },
          });
          await updateJob(job.jobId, { tabId: tab.id });
        }
        await handleLichessGameDetected(job.jobId, detectedId, `https://lichess.org/${detectedId}`);
      }

      if (domRes.summary && (isTrackedTab || matchesPlayers || (job.lichessGameId && detectedId === job.lichessGameId))) {
        await handleDomSummary(job.jobId, domRes.summary, detectedId, domRes.url);
        return true;
      }

      if (isTrackedTab && detectedId) {
        return true;
      }
    } catch {
      // Content script not ready in that tab.
    }
    return false;
  };

  // 1. Check the tracked tab first.
  if (job.tabId != null) {
    try {
      const trackedTab = await chrome.tabs.get(job.tabId);
      if (await tryInspectTab(trackedTab)) return true;
    } catch {
      // Tab may have been closed or replaced.
    }
  }

  // 2. Fallback: scan open Lichess tabs in case the game opened in another tab.
  try {
    const lichessTabs = await chrome.tabs.query({ url: 'https://lichess.org/*' });
    for (const tab of lichessTabs) {
      if (tab.id === job.tabId) continue;
      if (await tryInspectTab(tab)) return true;
    }
  } catch {
    // Ignore tab query errors.
  }

  return false;
}

/**
 * Poll tab URL briefly after submitting lichess.org/paste so redirect detection never hangs.
 */
async function watchForPasteRedirect(jobId, tabId) {
  if (!jobId || activeRedirectWatchers.has(jobId)) return;
  const token = Symbol('redirect');
  activeRedirectWatchers.set(jobId, token);

  try {
    for (let i = 0; i < 30; i += 1) {
      if (activeRedirectWatchers.get(jobId) !== token) break;
      await sleep(1200);
      const store = await getStore();
      const job = store.jobsById[jobId];
      if (!job || job.status !== 'waiting_redirect') break;

      const resolved = await inspectActiveJobNow(jobId);
      if (resolved) break;

      const elapsed = Math.round((Date.now() - (job.submittedAt || job.createdAt)) / 1000);
      if (elapsed >= 8 && tabId != null) {
        await updateJob(jobId, {
          statusMessage: `Waiting for Lichess to import & analyze... (${elapsed}s)`,
        });
      }
    }
  } finally {
    if (activeRedirectWatchers.get(jobId) === token) {
      activeRedirectWatchers.delete(jobId);
    }
  }
}

/**
 * Create a new Lichess paste/import analysis job and open https://lichess.org/paste.
 */
async function startAnalysisJob(payload, senderTab = null) {
  const store = await getStore();
  const validated = validatePgn(payload.pgn, 2);
  if (!validated.ok) {
    return { ok: false, error: validated.reason };
  }

  const pgnHash = hashString(validated.pgn);
  const parsedFromUrl = payload.sourceUrl ? extractChessComGameId(payload.sourceUrl) : null;
  const sourceGameId = payload.sourceGameId || parsedFromUrl?.gameId || null;
  const dedupeKey = sourceGameId ? `chesscom:${sourceGameId}` : `pgn:${pgnHash}`;

  // Return cached analysis unless force=true.
  if (!payload.force && store.analyzedByKey[dedupeKey]) {
    const cached = store.analyzedByKey[dedupeKey];
    const cachedJob = {
      jobId: cached.jobId || crypto.randomUUID(),
      dedupeKey,
      sourceGameId: cached.sourceGameId || sourceGameId,
      sourceUrl: cached.sourceUrl || payload.sourceUrl || null,
      sourceTabId: senderTab?.id ?? null,
      players: {
        white: cached.result.players.white.name,
        black: cached.result.players.black.name,
        whiteElo: cached.result.players.white.rating,
        blackElo: cached.result.players.black.rating,
      },
      userColor: payload.userColor || cached.userColor || null,
      status: 'completed',
      statusMessage: 'Loaded cached Lichess analysis',
      createdAt: cached.completedAt || Date.now(),
      updatedAt: Date.now(),
      tabId: null,
      lichessGameId: cached.lichessGameId,
      lichessUrl: cached.lichessUrl,
      error: null,
      result: cached.result,
      fromCache: true,
    };
    const nextJobs = pruneJobs({ ...store.jobsById, [cachedJob.jobId]: cachedJob }, cachedJob.jobId);
    await setStore({ jobsById: nextJobs, latestJobId: cachedJob.jobId });
    updateBadgeForJob(cachedJob);
    await broadcastJobUpdate(cachedJob);
    return { ok: true, cached: true, job: sanitizeJobForClient(cachedJob) };
  }

  // Return active job if already running for this exact game.
  if (!payload.force) {
    const existingActive = Object.values(store.jobsById).find(
      (j) => j.dedupeKey === dedupeKey && ACTIVE_STATUSES.has(j.status)
    );
    if (existingActive) {
      return { ok: true, existing: true, job: sanitizeJobForClient(existingActive) };
    }
  }

  const headers = validated.headers;
  const whiteName = payload.players?.white || headers.White || 'White';
  const blackName = payload.players?.black || headers.Black || 'Black';
  const userColor =
    payload.userColor ||
    detectUserColor(whiteName, blackName, store.settings.chessComUsername);

  const jobId = crypto.randomUUID();
  const shouldFocus =
    typeof payload.openFocus === 'boolean'
      ? payload.openFocus
      : !store.settings.openInBackground;

  const job = {
    jobId,
    dedupeKey,
    sourceGameId,
    sourceUrl:
      payload.sourceUrl ||
      (sourceGameId ? buildChessComGameUrl(sourceGameId, parsedFromUrl?.gameType || 'live') : null),
    sourceTabId: senderTab?.id ?? payload.sourceTabId ?? null,
    pgn: validated.pgn,
    pgnHash,
    players: {
      white: whiteName,
      black: blackName,
      whiteElo: payload.players?.whiteElo ?? (headers.WhiteElo ? Number(headers.WhiteElo) || null : null),
      blackElo: payload.players?.blackElo ?? (headers.BlackElo ? Number(headers.BlackElo) || null : null),
    },
    userColor,
    status: 'opening_paste',
    statusMessage: 'Opening lichess.org/paste...',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    analysisStartedAt: null,
    tabId: null,
    lichessGameId: null,
    lichessUrl: null,
    error: null,
    result: null,
    allowAnonymous: Boolean(payload.allowAnonymous),
    fromCache: false,
  };

  const nextJobs = pruneJobs({ ...store.jobsById, [jobId]: job }, jobId);
  await setStore({
    jobsById: nextJobs,
    latestJobId: jobId,
  });

  updateBadgeForJob(job);
  await broadcastJobUpdate(job);

  try {
    const tab = await chrome.tabs.create({
      url: 'https://lichess.org/paste',
      active: shouldFocus,
    });
    const latestStore = await getStore();
    const nextTabMap = { ...latestStore.tabToJobId, [String(tab.id)]: jobId };
    await setStore({ tabToJobId: nextTabMap });
    const updated = await updateJob(jobId, {
      tabId: tab.id,
      statusMessage: 'Submitting PGN to lichess.org/paste...',
    });
    return { ok: true, job: sanitizeJobForClient(updated) };
  } catch (err) {
    const failed = await updateJob(jobId, {
      status: 'error',
      error: `Failed to open lichess.org/paste: ${err.message || err}`,
      statusMessage: 'Failed to open Lichess',
    });
    return { ok: false, error: failed.error, job: sanitizeJobForClient(failed) };
  }
}

async function handleLichessGameDetected(jobId, lichessGameId, lichessUrl) {
  const store = await getStore();
  const job = store.jobsById[jobId];
  if (!job || job.status === 'cancelled' || job.status === 'completed') return;

  const cleanUrl = lichessUrl || `https://lichess.org/${lichessGameId}`;

  // If the user explicitly chose anonymous import (local Stockfish board), stop here cleanly.
  if (job.allowAnonymous) {
    await updateJob(jobId, {
      lichessGameId,
      lichessUrl: cleanUrl,
      status: 'completed_local',
      statusMessage: 'Imported to Lichess — turn on local Stockfish on the Lichess tab.',
      error: null,
    });
    return;
  }

  const alreadyAnalyzingSame =
    job.lichessGameId === lichessGameId && job.status === 'analyzing';

  await updateJob(jobId, {
    lichessGameId,
    lichessUrl: cleanUrl,
    status: 'analyzing',
    statusMessage: 'Lichess Stockfish analyzing...',
    analysisStartedAt: job.analysisStartedAt || Date.now(),
    error: null,
  });

  if (!alreadyAnalyzingSame || !activePolls.has(jobId)) {
    pollLichessAnalysis(jobId);
  }
}

// Track tab redirects to https://lichess.org/{gameId} immediately (on URL change or load complete).
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const url = changeInfo.url || (changeInfo.status === 'complete' ? tab?.url : null);
  if (!url || !url.includes('lichess.org/')) return;
  const gameId = extractLichessGameId(url);
  if (!gameId) return;

  const store = await getStore();
  const jobId = store.tabToJobId[String(tabId)];
  if (!jobId) return;
  const job = store.jobsById[jobId];
  if (!job || !ACTIVE_STATUSES.has(job.status)) return;

  activeRedirectWatchers.delete(jobId);
  await handleLichessGameDetected(jobId, gameId, `https://lichess.org/${gameId}`);
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const store = await getStore();
  const key = String(tabId);
  const jobId = store.tabToJobId[key];
  if (!jobId) return;

  const nextTabMap = { ...store.tabToJobId };
  delete nextTabMap[key];
  await setStore({ tabToJobId: nextTabMap });

  const job = store.jobsById[jobId];
  // If user closed the paste tab before redirect, cancel the job.
  if (job && (job.status === 'opening_paste' || job.status === 'submitting' || job.status === 'waiting_redirect')) {
    await updateJob(jobId, {
      tabId: null,
      status: 'cancelled',
      statusMessage: 'Lichess tab was closed before submission finished.',
    });
  } else if (job) {
    // Keep polling if gameId was already created on Lichess servers.
    await updateJob(jobId, { tabId: null });
  }
});

// Unified runtime message router.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg?.type) {
        case 'GET_SETTINGS': {
          const { settings } = await getStore();
          sendResponse({ ok: true, settings });
          return;
        }

        case 'UPDATE_SETTINGS': {
          const store = await getStore();
          const settings = { ...store.settings, ...(msg.patch || {}) };
          await setStore({ settings });
          // Push updated settings live to open Chess.com tabs.
          chrome.tabs.query({ url: 'https://www.chess.com/*' }).then((tabs) => {
            for (const tab of tabs) {
              if (tab.id != null) {
                chrome.tabs.sendMessage(tab.id, { type: 'SETTINGS_UPDATED', settings }).catch(() => {});
              }
            }
          }).catch(() => {});
          sendResponse({ ok: true, settings });
          return;
        }

        case 'GET_STATE': {
          const initialStore = await getStore();
          const initialActive = Object.values(initialStore.jobsById).find((j) =>
            ACTIVE_STATUSES.has(j.status)
          ) || null;
          // Auto-recover any waiting/analyzing job right when the popup opens.
          if (initialActive) {
            await inspectActiveJobNow(initialActive.jobId);
          }
          const store = await getStore();
          const latestJob = store.latestJobId ? store.jobsById[store.latestJobId] || null : null;
          const activeJob = Object.values(store.jobsById).find((j) =>
            ACTIVE_STATUSES.has(j.status)
          ) || null;
          sendResponse({
            ok: true,
            settings: store.settings,
            activeJob: sanitizeJobForClient(activeJob),
            latestJob: sanitizeJobForClient(latestJob),
            history: store.history,
          });
          return;
        }

        case 'REFRESH_JOB_TAB': {
          const found = await inspectActiveJobNow(msg.jobId || null);
          const store = await getStore();
          const job = msg.jobId
            ? store.jobsById[msg.jobId] || null
            : store.latestJobId
              ? store.jobsById[store.latestJobId] || null
              : null;
          sendResponse({
            ok: true,
            found: Boolean(found),
            job: sanitizeJobForClient(job),
          });
          return;
        }

        case 'CHECK_CACHED_GAME': {
          const store = await getStore();
          const key = msg.sourceGameId ? `chesscom:${msg.sourceGameId}` : null;
          const cached = key ? store.analyzedByKey[key] || null : null;
          const active = key
            ? Object.values(store.jobsById).find(
                (j) => j.dedupeKey === key && ACTIVE_STATUSES.has(j.status)
              ) || null
            : null;
          sendResponse({
            ok: true,
            settings: store.settings,
            cached: cached
              ? {
                  jobId: cached.jobId,
                  sourceGameId: cached.sourceGameId,
                  sourceUrl: cached.sourceUrl,
                  lichessGameId: cached.lichessGameId,
                  lichessUrl: cached.lichessUrl,
                  userColor: cached.userColor,
                  result: cached.result,
                  status: 'completed',
                  statusMessage: 'Loaded cached Lichess analysis',
                  fromCache: true,
                }
              : null,
            activeJob: sanitizeJobForClient(active),
          });
          return;
        }

        case 'LOOKUP_CHESSCOM_PGN': {
          const { settings } = await getStore();
          const usernames = [...(msg.usernames || [])];
          if (settings.chessComUsername) {
            usernames.unshift(settings.chessComUsername);
          }

          // Try Chess.com PubAPI directly first.
          let found = await fetchChessComPubApiPgn(msg.gameId, usernames);
          let callbackMeta = null;

          if (!found) {
            callbackMeta = await fetchChessComCallbackMeta(msg.gameId, msg.gameType || 'live');
            if (callbackMeta?.usernames?.length) {
              found = await fetchChessComPubApiPgn(msg.gameId, callbackMeta.usernames);
            }
          }

          if (found) {
            const headers = parsePgnHeaders(found.pgn);
            const resolvedColor =
              msg.userColor ||
              detectUserColor(headers.White || found.white, headers.Black || found.black, settings.chessComUsername);
            sendResponse({
              ok: true,
              found: true,
              ...found,
              userColor: resolvedColor,
              callbackMeta,
            });
          } else {
            sendResponse({ ok: true, found: false, callbackMeta });
          }
          return;
        }

        case 'START_ANALYSIS': {
          const res = await startAnalysisJob(msg, sender.tab || null);
          sendResponse(res);
          return;
        }

        case 'LICHESS_CHECK_TAB': {
          const tabId = sender.tab?.id;
          if (tabId == null) {
            sendResponse({ ok: true, action: 'IDLE' });
            return;
          }
          const store = await getStore();
          const jobId = store.tabToJobId[String(tabId)];
          if (!jobId) {
            sendResponse({ ok: true, action: 'IDLE' });
            return;
          }
          const job = store.jobsById[jobId];
          if (!job || !ACTIVE_STATUSES.has(job.status)) {
            sendResponse({ ok: true, action: 'IDLE' });
            return;
          }

          const url = msg.url || msg.canonicalUrl || sender.tab?.url || '';
          const gameId =
            extractLichessGameId(url) ||
            (msg.canonicalUrl ? extractLichessGameId(msg.canonicalUrl) : null) ||
            (sender.tab?.url ? extractLichessGameId(sender.tab.url) : null);
          if (gameId) {
            activeRedirectWatchers.delete(jobId);
            await handleLichessGameDetected(jobId, gameId, `https://lichess.org/${gameId}`);
            sendResponse({ ok: true, action: 'MONITOR_GAME', jobId, lichessGameId: gameId });
            return;
          }

          if (url.includes('lichess.org/paste') && job.status === 'opening_paste') {
            await updateJob(jobId, {
              status: 'submitting',
              statusMessage: 'Filling PGN on lichess.org/paste...',
            });
            sendResponse({
              ok: true,
              action: 'SUBMIT_PASTE',
              jobId,
              pgn: job.pgn,
              allowAnonymous: Boolean(job.allowAnonymous),
            });
            return;
          }

          sendResponse({
            ok: true,
            action: 'WAIT',
            jobId,
            status: job.status,
          });
          return;
        }

        case 'LICHESS_PASTE_SUBMITTED': {
          const store = await getStore();
          const job = store.jobsById[msg.jobId];
          // Never regress if redirect detection already moved the job forward.
          if (job && !job.lichessGameId && (job.status === 'opening_paste' || job.status === 'submitting')) {
            await updateJob(msg.jobId, {
              status: 'waiting_redirect',
              submittedAt: Date.now(),
              statusMessage: 'Waiting for Lichess to import & queue analysis...',
            });
            watchForPasteRedirect(msg.jobId, job.tabId ?? sender.tab?.id ?? null);
          }
          sendResponse({ ok: true });
          return;
        }

        case 'LICHESS_PASTE_NEEDS_USER': {
          const reason = msg.reason || 'error';
          const status =
            reason === 'login' ? 'needs_login' : reason === 'challenge' ? 'challenge' : 'error';
          await updateJob(msg.jobId, {
            status,
            statusMessage: msg.message || 'Action needed on Lichess',
            error: msg.message || 'Action needed on Lichess',
          });
          // Bring the Lichess tab into view only for CAPTCHA challenges; login gives button choice.
          if (reason === 'challenge') {
            const store = await getStore();
            const job = store.jobsById[msg.jobId];
            if (job?.tabId != null) {
              chrome.tabs.update(job.tabId, { active: true }).catch(() => {});
            }
          }
          sendResponse({ ok: true });
          return;
        }

        case 'IMPORT_WITHOUT_SERVER_ANALYSIS': {
          const store = await getStore();
          const job = store.jobsById[msg.jobId];
          if (!job) {
            sendResponse({ ok: false, error: 'Job not found' });
            return;
          }
          const updated = await startAnalysisJob({
            sourceGameId: job.sourceGameId,
            sourceUrl: job.sourceUrl,
            sourceTabId: job.sourceTabId,
            pgn: job.pgn,
            userColor: job.userColor,
            players: job.players,
            force: true,
            allowAnonymous: true,
            openFocus: true,
          });
          sendResponse(updated);
          return;
        }

        case 'LICHESS_GAME_DETECTED': {
          if (msg.jobId && msg.lichessGameId) {
            await handleLichessGameDetected(msg.jobId, msg.lichessGameId, msg.lichessUrl);
          }
          sendResponse({ ok: true });
          return;
        }

        case 'LICHESS_REQUEST_STATUS': {
          const store = await getStore();
          const job = store.jobsById[msg.jobId];
          if (!job || job.status === 'completed' || job.status === 'cancelled') {
            sendResponse({ ok: true });
            return;
          }
          if (msg.status === 'needs_login') {
            await updateJob(msg.jobId, {
              status: 'needs_login',
              statusMessage: 'Sign in to Lichess to run server computer analysis (board is ready for local engine).',
              error: 'Sign in to Lichess to run server computer analysis.',
            });
          } else if (msg.status === 'not_requested') {
            await updateJob(msg.jobId, {
              statusMessage: msg.message || 'Open Lichess tab and click "Request a computer analysis".',
            });
          }
          sendResponse({ ok: true });
          return;
        }

        case 'LICHESS_DOM_SUMMARY': {
          await handleDomSummary(msg.jobId, msg.summary, msg.lichessGameId || null, msg.url || msg.canonicalUrl || null);
          sendResponse({ ok: true });
          return;
        }

        case 'FETCH_ANNOTATED_PGN': {
          const gameId = msg.lichessGameId;
          if (!gameId) {
            sendResponse({ ok: false, error: 'Missing Lichess game ID' });
            return;
          }
          const url = `https://lichess.org/game/export/${encodeURIComponent(gameId)}?evals=true&clocks=true&opening=true`;
          const res = await fetchTextWithTimeout(url, {
            headers: { Accept: 'application/x-chess-pgn, text/plain' },
          });
          if (!res.ok) {
            sendResponse({ ok: false, error: `Lichess returned HTTP ${res.status}` });
            return;
          }
          sendResponse({ ok: true, pgn: res.text });
          return;
        }

        case 'FORMAT_SUMMARY': {
          const text = formatSummaryText(msg.result, msg.userColor || null);
          sendResponse({ ok: true, text });
          return;
        }

        case 'OPEN_TAB': {
          if (msg.url && /^https?:\/\//i.test(msg.url)) {
            await chrome.tabs.create({ url: msg.url, active: msg.active !== false });
            sendResponse({ ok: true });
          } else {
            sendResponse({ ok: false, error: 'Invalid URL' });
          }
          return;
        }

        case 'FOCUS_JOB_TAB': {
          const store = await getStore();
          const job = store.jobsById[msg.jobId];
          if (job?.tabId != null) {
            try {
              const tab = await chrome.tabs.update(job.tabId, { active: true });
              if (tab?.windowId != null) {
                await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
              }
              sendResponse({ ok: true });
              return;
            } catch {
              // Tab may have been closed; fall through to opening URL.
            }
          }
          const fallbackUrl = job?.lichessUrl || 'https://lichess.org/paste';
          await chrome.tabs.create({ url: fallbackUrl, active: true });
          sendResponse({ ok: true });
          return;
        }

        case 'CANCEL_JOB': {
          activePolls.delete(msg.jobId);
          activeRedirectWatchers.delete(msg.jobId);
          await updateJob(msg.jobId, {
            status: 'cancelled',
            statusMessage: 'Cancelled',
          });
          sendResponse({ ok: true });
          return;
        }

        case 'DELETE_HISTORY_ITEM': {
          const store = await getStore();
          const nextHistory = store.history.filter((h) => h.key !== msg.key);
          const nextAnalyzed = { ...store.analyzedByKey };
          delete nextAnalyzed[msg.key];
          await setStore({ history: nextHistory, analyzedByKey: nextAnalyzed });
          sendResponse({ ok: true, history: nextHistory });
          return;
        }

        case 'CLEAR_HISTORY': {
          await setStore({ history: [], analyzedByKey: {}, latestJobId: null });
          setBadge('', '#4c566a');
          sendResponse({ ok: true });
          return;
        }

        default:
          sendResponse({ ok: false, error: `Unknown message type: ${msg?.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();

  return true; // Keep MV3 message channel open for async sendResponse.
});
