import {
  buildChessComGameUrl,
  detectUserColor,
  extractChessComGameId,
  extractLichessGameId,
  hashString,
  parsePgnHeaders,
  parsePgnMovetext,
  validatePgn,
} from './shared/pgn-utils.js';
import {
  compareAnalysisSnapshots,
  evaluateAnnotatedPgnCompletion,
  evaluateLichessAnalysisCompletion,
  formatSummaryText,
  parseLichessAnnotatedPgn,
  parseLichessGameJson,
} from './shared/analysis-parser.js';
import {
  ACTIVE_STATUSES,
  TIMING,
  USER_ACTION_STATUSES,
  canSafelyCloseTab,
  canTransitionJobStatus,
  classifyLichessTabUrl,
  getOwnedTabIdsForJob,
  getPollDelayMs,
  isDomSummaryComplete,
  isJobTimedOut,
  shouldAcceptStableCandidate,
  shouldFinalizeWithDomFallback,
  shouldNotifyUser,
} from './shared/tab-lifecycle.js';

const DEFAULT_SETTINGS = {
  autoAnalyze: true,
  openInBackground: true,
  autoCloseTab: true,
  showOverlay: true,
  chessComUsername: '',
  settingsVersion: 2,
};

const STORAGE_KEYS = {
  settings: 'settings',
  jobsById: 'jobsById',
  tabToJobId: 'tabToJobId',
  ownedTabs: 'ownedTabs',
  analyzedByKey: 'analyzedByKey',
  history: 'history',
  latestJobId: 'latestJobId',
};

const MAX_HISTORY = 25;
const MAX_JOBS_STORED = 20;
const MAX_POLL_LOGS = 60;
const MAX_ACCURACY_HISTORY = 60;
const JOB_ALARM_NAME = 'chess-lichess-job-tick';
const NOTIFICATION_PREFIX = 'job-attn:';

// Ephemeral in-memory guards (persisted state always lives in chrome.storage.local).
let storeLockChain = Promise.resolve();
let wakeupTimer = null;
let reconciling = false;
const closingTabIds = new Set();
const inFlightTicks = new Set();

function withStoreLock(fn) {
  const next = storeLockChain.then(fn, fn);
  storeLockChain = next.catch(() => {});
  return next;
}

async function getStore() {
  const data = await chrome.storage.local.get(Object.values(STORAGE_KEYS));
  return {
    settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
    jobsById: data.jobsById || {},
    tabToJobId: data.tabToJobId || {},
    ownedTabs: data.ownedTabs || {},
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
  const isFinal = job.status === 'completed';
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
    ownedTabIds: Array.isArray(job.ownedTabIds) ? job.ownedTabIds : [],
    tabOwnedByExtension: Boolean(job.tabOwnedByExtension),
    lichessGameId: job.lichessGameId,
    lichessUrl: job.lichessUrl,
    error: job.error,
    // Strictly prevent partial or unfinalized results from reaching the overlay or popup.
    result: isFinal ? job.result : null,
    partialProgress: job.partialProgress || null,
    finalizationReport: isFinal ? (job.finalizationReport || null) : null,
    allowAnonymous: Boolean(job.allowAnonymous),
    fromCache: Boolean(job.fromCache),
  };
}

function appendBounded(arr, item, maxLen) {
  const next = Array.isArray(arr) ? arr.concat(item) : [item];
  return next.length > maxLen ? next.slice(next.length - maxLen) : next;
}

function logPollDiagnostic(entry) {
  try {
    console.info(
      `[ChessLichess:poll] job=${entry.jobId} game=${entry.lichessGameId || '-'} #${entry.attempt} ` +
      `src=${entry.source} cand=${entry.candidateKind} evals=${entry.evaluatedCount}/${entry.movesCount} ` +
      `missing=${entry.missingEvalCount} depth=${entry.depthStats?.avg ?? 'n/a'} ` +
      `acc=(W:${entry.whiteAccuracy ?? '-'},B:${entry.blackAccuracy ?? '-'}) ` +
      `domInProg=${entry.domInProgress} changed=${(entry.diff?.changedFields || []).join(',') || 'none'} ` +
      `decision=${entry.decision} reason=${entry.reason}`
    );
  } catch {
    // Ignore console errors.
  }
}

function buildFinalizationReport(job, completionPath, conditions, completedAt, finalResult) {
  const accHist = Array.isArray(job.accuracyHistory) ? job.accuracyHistory : [];
  const firstWithAcc = accHist.find((h) => h.white != null || h.black != null) || null;
  const finalWhiteAcc = finalResult?.players?.white?.accuracy ?? null;
  const finalBlackAcc = finalResult?.players?.black?.accuracy ?? null;

  let accuracyChangedDuringAnalysis = false;
  let lastSeenW = null;
  let lastSeenB = null;
  for (const h of accHist) {
    if (h.white != null) {
      if (lastSeenW != null && h.white !== lastSeenW) accuracyChangedDuringAnalysis = true;
      lastSeenW = h.white;
    }
    if (h.black != null) {
      if (lastSeenB != null && h.black !== lastSeenB) accuracyChangedDuringAnalysis = true;
      lastSeenB = h.black;
    }
  }
  if (firstWithAcc) {
    if (firstWithAcc.white != null && finalWhiteAcc != null && firstWithAcc.white !== finalWhiteAcc) {
      accuracyChangedDuringAnalysis = true;
    }
    if (firstWithAcc.black != null && finalBlackAcc != null && firstWithAcc.black !== finalBlackAcc) {
      accuracyChangedDuringAnalysis = true;
    }
  }

  return {
    jobId: job.jobId,
    lichessGameId: finalResult?.lichessGameId || job.lichessGameId || null,
    completionPath,
    conditions,
    finalizedAt: new Date(completedAt).toISOString(),
    finalizedAtMs: completedAt,
    elapsedSinceSubmitMs: completedAt - (job.submittedAt || job.analysisStartedAt || job.createdAt || completedAt),
    totalPolls: job.pollAttempts || 0,
    accuracyChangedDuringAnalysis,
    initialVsFinalAccuracy: {
      initialWhite: firstWithAcc?.white ?? null,
      finalWhite: finalWhiteAcc,
      initialBlack: firstWithAcc?.black ?? null,
      finalBlack: finalBlackAcc,
    },
    finalDepthStats: job.lastPollSnapshot?.depthStats || null,
    accuracyHistory: accHist,
  };
}

function clearJobNotification(jobId) {
  if (!jobId) return;
  try {
    if (chrome.notifications?.clear) {
      chrome.notifications.clear(`${NOTIFICATION_PREFIX}${jobId}`, () => {});
    }
  } catch {
    // Ignore notification errors.
  }
}

function notifyUserActionNeeded(job, title, message) {
  if (!job?.jobId) return;
  try {
    if (chrome.notifications?.create) {
      chrome.notifications.create(`${NOTIFICATION_PREFIX}${job.jobId}`, {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title,
        message,
        priority: 2,
      }, () => {
        // Swallow lastError if notifications are blocked at OS level.
        void chrome.runtime.lastError;
      });
    }
  } catch {
    // Ignore if notifications API is unavailable.
  }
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

async function updateJob(jobId, patch, { enforceTransition = true } = {}) {
  const updated = await withStoreLock(async () => {
    const store = await getStore();
    const existing = store.jobsById[jobId];
    if (!existing) return null;

    if (
      enforceTransition &&
      patch.status &&
      !canTransitionJobStatus(existing.status, patch.status)
    ) {
      return existing;
    }

    const next = {
      ...existing,
      ...patch,
      updatedAt: Date.now(),
    };
    const nextJobs = pruneJobs({ ...store.jobsById, [jobId]: next }, jobId);
    await setStore({
      jobsById: nextJobs,
      latestJobId: jobId,
    });
    return next;
  });

  if (!updated) return null;
  updateBadgeForJob(updated);
  await broadcastJobUpdate(updated);
  return updated;
}

function uniqueTabIds(list) {
  const seen = new Set();
  for (const raw of list || []) {
    if (raw == null) continue;
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0) seen.add(n);
  }
  return Array.from(seen);
}

/**
 * Remove a dead/missing tab ID from ownership tracking without touching live sibling tabs.
 */
async function pruneMissingOwnedTab(jobId, missingTabId) {
  await withStoreLock(async () => {
    const store = await getStore();
    const key = String(missingTabId);
    const nextOwned = { ...store.ownedTabs };
    const nextMap = { ...store.tabToJobId };
    if (nextOwned[key]?.jobId === jobId) delete nextOwned[key];
    if (nextMap[key] === jobId) delete nextMap[key];

    const existing = store.jobsById[jobId];
    const patch = { ownedTabs: nextOwned, tabToJobId: nextMap };
    if (existing) {
      const remainingIds = uniqueTabIds(existing.ownedTabIds).filter((id) => id !== missingTabId);
      const nextPrimary = existing.tabId === missingTabId
        ? (remainingIds[remainingIds.length - 1] ?? null)
        : existing.tabId;
      patch.jobsById = {
        ...store.jobsById,
        [jobId]: {
          ...existing,
          ownedTabIds: remainingIds,
          tabId: nextPrimary,
          updatedAt: Date.now(),
        },
      };
    }
    await setStore(patch);
  });
}

/**
 * Safely release (and close if eligible) EVERY tab strictly owned by `jobId`.
 * Handles initial /paste tab + any spawned child tabs + chrome.tabs.onReplaced tabs.
 * Never closes pre-existing user tabs, active tabs, visited tabs, or user-action tabs.
 */
async function releaseOwnedTabs(jobId, reason) {
  const ownedTabIds = await withStoreLock(async () => {
    const store = await getStore();
    const job = store.jobsById[jobId];
    if (!job) return [];
    return getOwnedTabIdsForJob(store.ownedTabs, job);
  });

  if (ownedTabIds.length === 0) return { closed: [], kept: [] };

  const closed = [];
  const kept = [];

  for (const tabId of ownedTabIds) {
    let tabInfo = null;
    try {
      tabInfo = await chrome.tabs.get(tabId);
    } catch {
      await pruneMissingOwnedTab(jobId, tabId);
      continue;
    }

    // Stop content script observers/timers on our owned tab now that the job finished/stopped.
    chrome.tabs.sendMessage(tabId, { type: 'STOP_MONITORING', jobId }).catch(() => {});

    const decision = await withStoreLock(async () => {
      const store = await getStore();
      const latestJob = store.jobsById[jobId];
      const latestOwned = store.ownedTabs[String(tabId)] || null;
      if (!latestJob || !latestOwned || latestOwned.jobId !== jobId) {
        return { action: 'skip' };
      }

      const allowed = canSafelyCloseTab({
        tabId,
        job: latestJob,
        ownedEntry: latestOwned,
        tabInfo,
        settings: store.settings,
        reason,
      });

      if (allowed) {
        return { action: 'close' };
      }

      // If leaving an owned tab open on a terminal job, release ownership so we never touch it later.
      if (
        latestJob.status === 'completed' ||
        latestJob.status === 'cancelled' ||
        latestJob.status === 'completed_local'
      ) {
        const nextOwned = { ...store.ownedTabs };
        const nextMap = { ...store.tabToJobId };
        delete nextOwned[String(tabId)];
        if (nextMap[String(tabId)] === jobId) delete nextMap[String(tabId)];
        const remainingIds = uniqueTabIds(latestJob.ownedTabIds).filter((id) => id !== tabId);
        await setStore({
          ownedTabs: nextOwned,
          tabToJobId: nextMap,
          jobsById: {
            ...store.jobsById,
            [jobId]: {
              ...latestJob,
              ownedTabIds: remainingIds,
              tabReleasedAt: Date.now(),
              updatedAt: Date.now(),
            },
          },
        });
      }

      return { action: 'keep' };
    });

    if (decision.action === 'skip') continue;

    if (decision.action === 'keep') {
      kept.push(tabId);
      chrome.tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
      continue;
    }

    // Attempt tab removal FIRST; only clear ownership tracking once removal succeeds
    // (or the tab is confirmed gone) so a transient failure retries on next reconcile.
    closingTabIds.add(tabId);
    let removedOrGone = false;
    try {
      await chrome.tabs.remove(tabId);
      removedOrGone = true;
    } catch {
      try {
        await chrome.tabs.get(tabId);
      } catch {
        removedOrGone = true;
      }
    } finally {
      setTimeout(() => closingTabIds.delete(tabId), 2000);
    }

    if (removedOrGone) {
      closed.push(tabId);
      await pruneMissingOwnedTab(jobId, tabId);
    } else {
      kept.push(tabId);
    }
  }

  // Stamp tabClosedAt only after all eligible tabs for the completed job are gone.
  if (reason === 'completed' && closed.length > 0) {
    await withStoreLock(async () => {
      const store = await getStore();
      const job = store.jobsById[jobId];
      if (!job) return;
      const remainingOwned = getOwnedTabIdsForJob(store.ownedTabs, job);
      if (remainingOwned.length === 0) {
        await setStore({
          jobsById: {
            ...store.jobsById,
            [jobId]: {
              ...job,
              tabId: null,
              ownedTabIds: [],
              tabClosedAt: Date.now(),
              updatedAt: Date.now(),
            },
          },
        });
      }
    });
  }

  return { closed, kept };
}

async function releaseOwnedTab(jobId, reason) {
  const { closed } = await releaseOwnedTabs(jobId, reason);
  return closed.length > 0;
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
async function finalizeCompletedJob(jobId, result, finalizationMeta = null) {
  const updatedJob = await withStoreLock(async () => {
    const store = await getStore();
    const job = store.jobsById[jobId];
    if (!job || !canTransitionJobStatus(job.status, 'completed')) return null;

    const userColor =
      job.userColor ||
      detectUserColor(
        result.players.white.name,
        result.players.black.name,
        store.settings.chessComUsername
      );

    // Merge Chess.com player names if Lichess import left placeholders.
    const nextResult = {
      ...result,
      players: {
        white: {
          ...result.players.white,
          name: result.players.white.name === 'White' && job.players?.white ? job.players.white : result.players.white.name,
        },
        black: {
          ...result.players.black,
          name: result.players.black.name === 'Black' && job.players?.black ? job.players.black : result.players.black.name,
        },
      },
    };

    const completedAt = Date.now();
    const finalizationReport = buildFinalizationReport(
      job,
      finalizationMeta?.completionPath || 'unknown',
      finalizationMeta?.conditions || {},
      completedAt,
      nextResult
    );

    const next = {
      ...job,
      userColor,
      result: nextResult,
      finalizationReport,
      status: 'completed',
      statusMessage: 'Computer analysis complete',
      error: null,
      partialProgress: null,
      pendingApiCandidate: null,
      pendingPgnCandidate: null,
      updatedAt: completedAt,
      completedAt,
      nextPollAt: null,
    };

    const cacheKey = job.dedupeKey;
    const nextAnalyzed = { ...store.analyzedByKey };
    if (cacheKey) {
      nextAnalyzed[cacheKey] = {
        jobId,
        sourceGameId: job.sourceGameId,
        sourceUrl: job.sourceUrl,
        lichessGameId: nextResult.lichessGameId,
        lichessUrl: nextResult.lichessUrl,
        userColor,
        result: nextResult,
        completedAt,
      };
    }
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
      lichessGameId: nextResult.lichessGameId,
      lichessUrl: nextResult.lichessUrl,
      white: nextResult.players.white.name,
      black: nextResult.players.black.name,
      whiteAccuracy: nextResult.players.white.accuracy,
      blackAccuracy: nextResult.players.black.accuracy,
      whiteBlunders: nextResult.players.white.blunder,
      blackBlunders: nextResult.players.black.blunder,
      result: nextResult.result,
      opening: nextResult.opening,
      userColor,
      completedAt,
    };
    const nextHistory = [
      historyItem,
      ...store.history.filter((h) => h.key !== historyItem.key),
    ].slice(0, MAX_HISTORY);

    const nextJobs = pruneJobs({ ...store.jobsById, [jobId]: next }, jobId);
    await setStore({
      jobsById: nextJobs,
      analyzedByKey: nextAnalyzed,
      history: nextHistory,
      latestJobId: jobId,
    });
    return next;
  });

  if (!updatedJob) return null;

  try {
    console.info('[ChessLichess:finalized]', JSON.stringify(updatedJob.finalizationReport));
  } catch {
    // Ignore console errors.
  }

  clearJobNotification(jobId);
  updateBadgeForJob(updatedJob);
  await broadcastJobUpdate(updatedJob);

  // Safely close EVERY temporary background Lichess tab owned by this job.
  await releaseOwnedTabs(jobId, 'completed');
  await scheduleNextJobWakeup();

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
 * Single lightweight request per tick to avoid rate-limiting Lichess.
 * Rotates across API JSON, _ids NDJSON, web JSON, and annotated PGN.
 * Returns completion metadata so the caller NEVER finalizes partial Fishnet output.
 */
async function fetchLichessAnalysisTick(gameId, pgn, attempt = 1, forceStrategy = null) {
  if (!gameId) {
    return {
      source: 'none',
      kind: 'empty',
      result: null,
      completion: null,
      rateLimited: false,
      status: 0,
    };
  }

  const strategy = forceStrategy || (
    attempt % 4 === 0
      ? 'pgn'
      : attempt % 3 === 0
        ? 'ids'
        : attempt % 5 === 0
          ? 'web'
          : 'api'
  );

  const evaluateJsonPayload = (data, source) => {
    const completion = evaluateLichessAnalysisCompletion(data, pgn);
    if (completion.complete) {
      const parsed = parseLichessGameJson(data, pgn);
      if (parsed && parsed.hasAnalysis) {
        return { source, kind: 'complete', result: parsed, completion, rateLimited: false, status: 200 };
      }
    }
    if (completion.nearComplete) {
      const parsed = parseLichessGameJson(data, pgn);
      if (parsed && parsed.hasAnalysis) {
        return { source, kind: 'near_complete', result: parsed, completion, rateLimited: false, status: 200 };
      }
    }
    if (completion.hasAnyAnalysis) {
      return { source, kind: 'partial', result: null, completion, rateLimited: false, status: 200 };
    }
    return { source, kind: 'empty', result: null, completion, rateLimited: false, status: 200 };
  };

  if (strategy === 'api') {
    const url = `https://lichess.org/game/export/${encodeURIComponent(gameId)}?evals=true&accuracy=true&opening=true&clocks=true`;
    const res = await fetchJsonWithTimeout(url, { Accept: 'application/json' });
    if (res.status === 429) return { source: 'api', kind: 'rate_limited', result: null, completion: null, rateLimited: true, status: 429 };
    if (res.ok && res.data) return evaluateJsonPayload(res.data, 'api');
    return { source: 'api', kind: 'empty', result: null, completion: null, rateLimited: false, status: res.status };
  }

  if (strategy === 'web') {
    const url = `https://lichess.org/game/export/${encodeURIComponent(gameId)}?evals=true&accuracy=true&opening=true&clocks=true&pgnInJson=true`;
    const res = await fetchJsonWithTimeout(url, { Accept: 'application/json' });
    if (res.status === 429) return { source: 'web', kind: 'rate_limited', result: null, completion: null, rateLimited: true, status: 429 };
    if (res.ok && res.data) return evaluateJsonPayload(res.data, 'web');
    return { source: 'web', kind: 'empty', result: null, completion: null, rateLimited: false, status: res.status };
  }

  if (strategy === 'ids') {
    const url = 'https://lichess.org/api/games/export/_ids?evals=true&accuracy=true&opening=true&clocks=true';
    const res = await fetchTextWithTimeout(url, {
      method: 'POST',
      headers: {
        Accept: 'application/x-ndjson',
        'Content-Type': 'text/plain',
      },
      body: gameId,
    });
    if (res.status === 429) return { source: 'ids', kind: 'rate_limited', result: null, completion: null, rateLimited: true, status: 429 };
    if (res.ok && res.text.trim()) {
      try {
        const firstLine = res.text.trim().split('\n')[0];
        const obj = JSON.parse(firstLine);
        return evaluateJsonPayload(obj, 'ids');
      } catch {
        // Ignore NDJSON parse issues.
      }
    }
    return { source: 'ids', kind: 'empty', result: null, completion: null, rateLimited: false, status: res.status };
  }

  const pgnUrl = `https://lichess.org/game/export/${encodeURIComponent(gameId)}?evals=true&clocks=true&opening=true`;
  const res = await fetchTextWithTimeout(pgnUrl, {
    headers: { Accept: 'application/x-chess-pgn, text/plain' },
  });
  if (res.status === 429) return { source: 'pgn', kind: 'rate_limited', result: null, completion: null, rateLimited: true, status: 429 };
  if (res.ok && res.text.includes('[%eval')) {
    const parsedPgn = parseLichessAnnotatedPgn(res.text, {
      lichessGameId: gameId,
      lichessUrl: `https://lichess.org/${gameId}`,
    });
    if (parsedPgn && parsedPgn.hasAnalysis) {
      const expectedMoves = pgn ? parsePgnMovetext(pgn).moves : [];
      const completion = evaluateAnnotatedPgnCompletion(parsedPgn, expectedMoves.length, pgn);
      if (completion.complete) {
        return { source: 'pgn', kind: 'pgn_complete', result: parsedPgn, completion, rateLimited: false, status: res.status };
      }
      return { source: 'pgn', kind: 'partial', result: null, completion, rateLimited: false, status: res.status };
    }
  }
  return { source: 'pgn', kind: 'empty', result: null, completion: null, rateLimited: false, status: res.status };
}

async function handleNeedsUserAction(jobId, status, message, title) {
  const updated = await updateJob(jobId, {
    status,
    statusMessage: message,
    error: message,
    nextPollAt: null,
  });
  if (!updated) return null;

  // Notify cleanly without stealing tab focus.
  if (shouldNotifyUser(updated, status)) {
    notifyUserActionNeeded(updated, title, message);
    await updateJob(jobId, { notifiedStatus: status }, { enforceTransition: false });
  }

  await scheduleNextJobWakeup();
  return updated;
}

async function failJob(jobId, message, { closeOwnedPreRedirect = true } = {}) {
  const updated = await updateJob(jobId, {
    status: 'error',
    statusMessage: 'Analysis failed',
    error: message,
    nextPollAt: null,
  });
  if (!updated) return null;

  if (closeOwnedPreRedirect && !updated.lichessGameId) {
    await releaseOwnedTab(jobId, 'pre_redirect_error');
  }
  await scheduleNextJobWakeup();
  return updated;
}

async function handleDomSummary(
  jobId,
  domSummary,
  explicitGameId = null,
  tabUrl = null,
  { analysisInProgress = false, inProgressReason = null, skipImmediateTick = false } = {}
) {
  const store = await getStore();
  const job = store.jobsById[jobId];
  if (!job || !canTransitionJobStatus(job.status, 'analyzing')) return;
  if (
    !domSummary ||
    (domSummary.white?.acpl == null &&
      domSummary.black?.acpl == null &&
      domSummary.white?.accuracy == null &&
      domSummary.black?.accuracy == null)
  ) {
    return;
  }

  const gameId =
    explicitGameId ||
    (tabUrl ? extractLichessGameId(tabUrl) : null) ||
    job.lichessGameId ||
    null;

  const now = Date.now();
  const signature = JSON.stringify({
    white: {
      acpl: domSummary.white?.acpl ?? null,
      accuracy: domSummary.white?.accuracy ?? null,
      inaccuracy: domSummary.white?.inaccuracy ?? 0,
      mistake: domSummary.white?.mistake ?? 0,
      blunder: domSummary.white?.blunder ?? 0,
      phaseAccuracy: domSummary.white?.phaseAccuracy ?? null,
    },
    black: {
      acpl: domSummary.black?.acpl ?? null,
      accuracy: domSummary.black?.accuracy ?? null,
      inaccuracy: domSummary.black?.inaccuracy ?? 0,
      mistake: domSummary.black?.mistake ?? 0,
      blunder: domSummary.black?.blunder ?? 0,
      phaseAccuracy: domSummary.black?.phaseAccuracy ?? null,
    },
  });

  // Track stability: any change or in-progress indicator resets stability AND API candidates.
  const sameAsBefore =
    job.domSummarySignature === signature &&
    !analysisInProgress &&
    !job.domAnalysisInProgress;
  const domSummaryStableSince = analysisInProgress
    ? now
    : sameAsBefore
      ? (job.domSummaryStableSince || now)
      : now;
  const domSummaryStableCount = analysisInProgress
    ? 0
    : sameAsBefore
      ? (job.domSummaryStableCount || 1) + 1
      : 1;

  const domChanged = Boolean(job.domSummarySignature && job.domSummarySignature !== signature);
  const resetApiCandidates = Boolean(analysisInProgress || domChanged);

  const firstCapture = !job.pendingDomSummary;
  const completeDom = !analysisInProgress && isDomSummaryComplete(domSummary);

  const domAccEntry = {
    poll: job.pollAttempts || 0,
    at: now,
    elapsedMs: now - (job.submittedAt || job.analysisStartedAt || job.createdAt || now),
    source: 'dom',
    white: domSummary.white?.accuracy ?? null,
    black: domSummary.black?.accuracy ?? null,
    whiteAcpl: domSummary.white?.acpl ?? null,
    blackAcpl: domSummary.black?.acpl ?? null,
    domInProgress: Boolean(analysisInProgress),
  };

  await updateJob(jobId, {
    pendingDomSummary: domSummary,
    domSummarySignature: signature,
    domSummaryCapturedAt: job.domSummaryCapturedAt || now,
    domSummaryStableSince,
    domSummaryStableCount,
    domAnalysisInProgress: Boolean(analysisInProgress),
    domInProgressReason: analysisInProgress ? (inProgressReason || 'dom_busy') : null,
    domApiRetries: job.domApiRetries || 0,
    accuracyHistory: appendBounded(job.accuracyHistory, domAccEntry, MAX_ACCURACY_HISTORY),
    ...(resetApiCandidates ? { pendingApiCandidate: null, pendingPgnCandidate: null } : {}),
    ...(gameId ? { lichessGameId: gameId, lichessUrl: `https://lichess.org/${gameId}` } : {}),
    status: 'analyzing',
    statusMessage: analysisInProgress
      ? 'Lichess Stockfish still analyzing...'
      : completeDom
        ? 'Waiting for full Lichess eval graph & move data...'
        : 'Waiting for Lichess to finish analyzing both sides...',
    analysisStartedAt: job.analysisStartedAt || now,
    ...(firstCapture && !skipImmediateTick ? { nextPollAt: now } : {}),
  });

  if (firstCapture && !skipImmediateTick) {
    await runJobTick(jobId);
  } else if (!skipImmediateTick) {
    await scheduleNextJobWakeup();
  }
}

/**
 * Push SUBMIT_PASTE to a strictly extension-owned /paste tab (safe against load race).
 */
async function tryPushPasteSubmit(jobId, tabId) {
  const store = await getStore();
  const job = store.jobsById[jobId];
  const owned = store.ownedTabs[String(tabId)];
  if (!job || !owned || owned.jobId !== jobId) return false;
  if (job.status !== 'opening_paste') return false;

  const transitioned = await updateJob(jobId, {
    status: 'submitting',
    submitDispatchedAt: Date.now(),
    statusMessage: 'Filling PGN on lichess.org/paste...',
  });
  if (!transitioned || transitioned.status !== 'submitting') return false;

  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'SUBMIT_PASTE',
      jobId,
      pgn: transitioned.pgn,
      allowAnonymous: Boolean(transitioned.allowAnonymous),
    });
    return true;
  } catch {
    // Content script isn't ready yet; revert to opening_paste so pull/next load succeeds.
    await withStoreLock(async () => {
      const s = await getStore();
      const j = s.jobsById[jobId];
      if (j && j.status === 'submitting') {
        await setStore({
          jobsById: {
            ...s.jobsById,
            [jobId]: { ...j, status: 'opening_paste', updatedAt: Date.now() },
          },
        });
      }
    });
    return false;
  }
}

/**
 * Strictly inspect ONLY the tab owned by this job (never scans pre-existing user Lichess tabs).
 */
async function inspectOwnedTabNow(jobId, { skipImmediateTick = false } = {}) {
  const store = await getStore();
  const job = store.jobsById[jobId];
  if (!job || (!ACTIVE_STATUSES.has(job.status) && !USER_ACTION_STATUSES.has(job.status))) {
    return false;
  }
  if (job.tabId == null) return false;

  const ownedEntry = store.ownedTabs[String(job.tabId)];
  if (!ownedEntry || ownedEntry.jobId !== jobId) {
    return false;
  }

  let tab;
  try {
    tab = await chrome.tabs.get(job.tabId);
  } catch {
    // Owned tab is gone — prune ONLY that missing tab ID without cancelling active sibling tabs.
    await pruneMissingOwnedTab(jobId, job.tabId);
    return false;
  }

  const url = tab.url || '';
  const urlInfo = classifyLichessTabUrl(url);

  if (urlInfo.kind === 'network_error') {
    await failJob(
      jobId,
      'Network error loading Lichess. Check your internet connection and retry.'
    );
    return true;
  }

  if (urlInfo.kind === 'login') {
    await handleNeedsUserAction(
      jobId,
      'needs_login',
      'Sign in to Lichess (free) to enable server computer analysis, or import anyway for local browser Stockfish.',
      'Lichess sign-in needed'
    );
    return true;
  }

  if (urlInfo.kind === 'challenge') {
    await handleNeedsUserAction(
      jobId,
      'challenge',
      'Lichess requires verification. Click here or open the Lichess tab to complete it.',
      'Lichess verification needed'
    );
    return true;
  }

  if (urlInfo.kind === 'game' && urlInfo.gameId) {
    await handleLichessGameDetected(jobId, urlInfo.gameId, `https://lichess.org/${urlInfo.gameId}`);
  }

  if (urlInfo.kind === 'paste' && job.status === 'opening_paste' && tab.status === 'complete') {
    await tryPushPasteSubmit(jobId, tab.id);
    return true;
  }

  if (urlInfo.kind === 'unexpected' && job.status === 'waiting_redirect' && tab.status === 'complete') {
    const now = Date.now();
    if (!job.unexpectedSeenAt) {
      await updateJob(jobId, { unexpectedSeenAt: now });
    } else if (now - job.unexpectedSeenAt >= 4000) {
      await failJob(
        jobId,
        `Unexpected redirect from Lichess (${url}). Open the Lichess tab to inspect or retry.`,
        { closeOwnedPreRedirect: false }
      );
      return true;
    }
  }

  // Ask content script on our owned tab for canonical URL / DOM summary / in-progress state.
  if (ACTIVE_STATUSES.has(job.status)) {
    try {
      const domRes = await chrome.tabs.sendMessage(tab.id, {
        type: 'CHECK_ANALYSIS_DOM',
        jobId,
        lichessGameId: urlInfo.gameId || job.lichessGameId || null,
      });
      if (!domRes?.ok) return false;

      if (domRes.challenge) {
        await handleNeedsUserAction(
          jobId,
          'challenge',
          'Lichess requires verification. Click here or open the Lichess tab to complete it.',
          'Lichess verification needed'
        );
        return true;
      }

      const detectedId =
        domRes.lichessGameId ||
        extractLichessGameId(domRes.url) ||
        extractLichessGameId(domRes.canonicalUrl) ||
        urlInfo.gameId;

      if (detectedId) {
        await handleLichessGameDetected(jobId, detectedId, `https://lichess.org/${detectedId}`);
      }

      const inProg = Boolean(domRes.analysisInProgress);
      const inProgReason = inProg ? (domRes.inProgressReason || 'dom_busy') : null;

      if (domRes.summary) {
        await handleDomSummary(jobId, domRes.summary, detectedId, domRes.url, {
          analysisInProgress: inProg,
          inProgressReason: inProgReason,
          skipImmediateTick,
        });
        return true;
      }

      // Even without a summary block yet, persist live DOM in-progress state so API polling respects it.
      if (typeof domRes.analysisInProgress === 'boolean') {
        await updateJob(jobId, {
          domAnalysisInProgress: inProg,
          domInProgressReason: inProgReason,
          ...(inProg ? { pendingApiCandidate: null, pendingPgnCandidate: null } : {}),
        });
      }

      if (domRes.requestState === 'needs_login') {
        await handleNeedsUserAction(
          jobId,
          'needs_login',
          'Sign in to Lichess to run server computer analysis.',
          'Lichess sign-in needed'
        );
        return true;
      }

      return Boolean(detectedId);
    } catch {
      // Content script might still be loading/navigating.
    }
  }

  return false;
}

function trackStableCandidate(existing, signature, now, forceReset = false, source = null) {
  if (forceReset || !signature) {
    return { signature: signature || '', source, firstSeenAt: now, confirmations: 1 };
  }
  if (existing && existing.signature === signature) {
    return {
      signature,
      source: source || existing.source || null,
      firstSeenAt: existing.firstSeenAt || now,
      confirmations: (existing.confirmations || 1) + 1,
    };
  }
  return {
    signature,
    source,
    firstSeenAt: now,
    confirmations: 1,
  };
}

function formatProgressText(prefix, progress, elapsedSec) {
  const evaluated = progress?.evaluatedCount ?? progress?.analyzedPlies;
  const total = progress?.movesCount ?? progress?.totalPlies;
  if (typeof evaluated === 'number' && typeof total === 'number' && total > 0 && evaluated > 0) {
    return `${prefix} (${evaluated}/${total} moves, ${elapsedSec}s)`;
  }
  return `${prefix} (${elapsedSec}s)`;
}

function formatCompletionRejectReason(fetched) {
  const c = fetched?.completion;
  if (!c?.reason) return fetched?.kind || 'no_analysis_yet';
  if (c.reason === 'truncated_mainline' || c.reason === 'move_count_mismatch') {
    return `${c.reason}:${c.actualPlies}/${c.expectedPlies}`;
  }
  if (c.reason === 'move_sequence_mismatch' && c.mismatchIndex != null) {
    return `${c.reason}:ply${c.mismatchIndex + 1}:${c.expectedSan || '?'}!=${c.actualSan || '?'}`;
  }
  if (c.reason === 'missing_final_eval') {
    return `${c.reason}:${c.analyzedPlies}/${c.totalPlies}`;
  }
  return c.reason;
}

function makePollLogEntry({
  job,
  attempt,
  tickNow,
  source,
  candidateKind,
  completion,
  diff,
  domInProgress,
  domInProgressReason,
  decision,
  reason,
  stableConfirmations = 0,
  stableMs = 0,
}) {
  const elapsedMs = tickNow - (job.submittedAt || job.analysisStartedAt || job.createdAt || tickNow);
  return {
    jobId: job.jobId,
    lichessGameId: job.lichessGameId || null,
    attempt,
    timestamp: new Date(tickNow).toISOString(),
    timestampMs: tickNow,
    elapsedMs,
    source,
    status: job.status,
    candidateKind,
    movesCount: completion?.movesCount ?? completion?.totalPlies ?? 0,
    evaluatedCount: completion?.evaluatedCount ?? completion?.analyzedPlies ?? 0,
    expectedPlies: completion?.expectedPlies ?? null,
    actualPlies: completion?.actualPlies ?? null,
    mainlineMatches: typeof completion?.mainlineMatches === 'boolean' ? completion.mainlineMatches : null,
    missingEvalCount: completion?.missingEvalCount ?? 0,
    missingInteriorCount: completion?.missingInteriorCount ?? 0,
    whiteAccuracy: completion?.white?.accuracy ?? completion?.snapshot?.white?.accuracy ?? null,
    blackAccuracy: completion?.black?.accuracy ?? completion?.snapshot?.black?.accuracy ?? null,
    whiteAcpl: completion?.white?.acpl ?? completion?.snapshot?.white?.acpl ?? null,
    blackAcpl: completion?.black?.acpl ?? completion?.snapshot?.black?.acpl ?? null,
    whiteHasStats: Boolean(completion?.white?.hasStats),
    blackHasStats: Boolean(completion?.black?.hasStats),
    whiteHasAccuracy: Boolean(completion?.white?.hasAccuracy),
    blackHasAccuracy: Boolean(completion?.black?.hasAccuracy),
    depthStats: completion?.depthStats || { hasDepth: false, count: 0, min: null, max: null, avg: null },
    diff,
    domInProgress: Boolean(domInProgress),
    domInProgressReason: domInProgressReason || null,
    decision,
    reason,
    stableConfirmations,
    stableMs,
  };
}

/**
 * Execute one persisted, idempotent tick for an active job (safe across MV3 SW restarts).
 * Logs full per-poll diagnostics and requires multi-poll stability + live DOM check +
 * minimum 20s grace window across ALL completion paths.
 */
async function runJobTick(jobId) {
  if (!jobId || inFlightTicks.has(jobId)) return;
  inFlightTicks.add(jobId);

  try {
    const store = await getStore();
    const job = store.jobsById[jobId];
    if (!job || !ACTIVE_STATUSES.has(job.status)) return;

    const now = Date.now();
    const timeout = isJobTimedOut(job, now);
    if (timeout?.timedOut) {
      // On timeout, only finalize from DOM if the DOM summary is complete, NOT in progress, and stable.
      if (
        job.pendingDomSummary &&
        job.domAnalysisInProgress !== true &&
        isDomSummaryComplete(job.pendingDomSummary) &&
        (job.domSummaryStableCount || 0) >= TIMING.MIN_STABLE_CONFIRMATIONS &&
        now - (job.domSummaryStableSince || now) >= TIMING.COMPLETION_GRACE_MS
      ) {
        await finalizeCompletedJob(
          jobId,
          buildResultFromDomSummary(job, job.pendingDomSummary),
          {
            completionPath: 'dom_fallback_on_timeout',
            conditions: {
              domAnalysisInProgress: false,
              domSummaryStableCount: job.domSummaryStableCount,
              domStableMs: now - (job.domSummaryStableSince || now),
              domApiRetries: job.domApiRetries || 0,
            },
          }
        );
        return;
      }
      const p = job.partialProgress;
      const suffix =
        p && p.movesCount > 0 && p.evaluatedCount > 0
          ? ` (last seen: ${p.evaluatedCount}/${p.movesCount} moves evaluated)`
          : '';
      await failJob(jobId, `${timeout.message}${suffix}`, { closeOwnedPreRedirect: !job.lichessGameId });
      return;
    }

    // Paste / redirect stages: inspect owned tab only.
    if (job.status === 'opening_paste' || job.status === 'submitting' || job.status === 'waiting_redirect') {
      await inspectOwnedTabNow(jobId, { skipImmediateTick: true });
      const latest = (await getStore()).jobsById[jobId];
      if (latest && latest.status !== 'analyzing' && ACTIVE_STATUSES.has(latest.status)) {
        const elapsed = Math.round((Date.now() - (latest.submittedAt || latest.createdAt)) / 1000);
        await updateJob(jobId, {
          nextPollAt: Date.now() + TIMING.FAST_WATCH_DELAY_MS,
          ...(latest.status === 'waiting_redirect' && elapsed >= 6
            ? { statusMessage: `Waiting for Lichess to import & analyze... (${elapsed}s)` }
            : {}),
        });
      }
      return;
    }

    // Analyzing stage: one lightweight Lichess API call per tick.
    if (job.status === 'analyzing' && job.lichessGameId) {
      const attempt = (job.pollAttempts || 0) + 1;

      // Once a JSON or PGN candidate is being confirmed for stability, keep polling the
      // same source that produced it so consecutive snapshots compare like-for-like fields
      // instead of oscillating across endpoints and wiping stability.
      const forceStrategy = job.pendingApiCandidate
        ? (job.pendingApiCandidate.source || 'api')
        : job.pendingPgnCandidate
          ? (job.pendingPgnCandidate.source || 'pgn')
          : job.pendingDomSummary
            ? (['api', 'ids', 'web', 'pgn'][(job.domApiRetries || 0) % 4])
            : null;

      const fetched = await fetchLichessAnalysisTick(job.lichessGameId, job.pgn, attempt, forceStrategy);
      const tickNow = Date.now();

      // Always refresh live DOM state BEFORE any candidate can finalize so we never rely on stale flags.
      if (
        (fetched.kind === 'complete' || fetched.kind === 'near_complete' || fetched.kind === 'pgn_complete') &&
        job.tabId != null
      ) {
        await inspectOwnedTabNow(jobId, { skipImmediateTick: true });
      }

      const freshStore = await getStore();
      const freshJob = freshStore.jobsById[jobId];
      if (!freshJob || freshJob.status !== 'analyzing') return;

      const elapsedSec = Math.round((tickNow - (freshJob.analysisStartedAt || freshJob.createdAt)) / 1000);
      const domInProgress = freshJob.domAnalysisInProgress === true;
      const domInProgressReason = freshJob.domInProgressReason || null;
      const currSnapshot = fetched.completion?.snapshot || null;
      const prevSnapshot = freshJob.lastPollSnapshot || null;
      const diff = compareAnalysisSnapshots(prevSnapshot, currSnapshot);

      const nextAccHistory = currSnapshot
        ? appendBounded(
            freshJob.accuracyHistory,
            {
              poll: attempt,
              at: tickNow,
              elapsedMs: tickNow - (freshJob.submittedAt || freshJob.analysisStartedAt || freshJob.createdAt || tickNow),
              source: fetched.source,
              white: currSnapshot.white?.accuracy ?? null,
              black: currSnapshot.black?.accuracy ?? null,
              whiteAcpl: currSnapshot.white?.acpl ?? null,
              blackAcpl: currSnapshot.black?.acpl ?? null,
              evaluatedCount: currSnapshot.evaluatedCount,
              movesCount: currSnapshot.movesCount,
              avgDepth: currSnapshot.depthStats?.avg ?? null,
              maxDepth: currSnapshot.depthStats?.max ?? null,
            },
            MAX_ACCURACY_HISTORY
          )
        : (freshJob.accuracyHistory || []);

      const recordPoll = (decision, reason, stableConfirmations = 0, stableMs = 0) => {
        const entry = makePollLogEntry({
          job: freshJob,
          attempt,
          tickNow,
          source: fetched.source,
          candidateKind: fetched.kind,
          completion: fetched.completion,
          diff,
          domInProgress,
          domInProgressReason,
          decision,
          reason,
          stableConfirmations,
          stableMs,
        });
        logPollDiagnostic(entry);
        return appendBounded(freshJob.pollLogs, entry, MAX_POLL_LOGS);
      };

      const progressPatch = fetched.completion
        ? {
            partialProgress: {
              evaluatedCount: fetched.completion.evaluatedCount ?? fetched.completion.analyzedPlies ?? 0,
              movesCount: fetched.completion.movesCount ?? fetched.completion.totalPlies ?? 0,
            },
            lastPollSnapshot: currSnapshot || freshJob.lastPollSnapshot || null,
          }
        : {};

      // Gate 0: NEVER finalize while the Lichess tab DOM explicitly says analysis is still running.
      if (
        domInProgress &&
        (fetched.kind === 'complete' || fetched.kind === 'near_complete' || fetched.kind === 'pgn_complete')
      ) {
        const nextLogs = recordPoll(
          'rejected',
          `dom_in_progress:${domInProgressReason || 'unknown'}`,
          0,
          0
        );
        await updateJob(jobId, {
          ...progressPatch,
          pollAttempts: attempt,
          accuracyHistory: nextAccHistory,
          pollLogs: nextLogs,
          pendingApiCandidate: null,
          pendingPgnCandidate: null,
          nextPollAt: tickNow + getPollDelayMs(attempt, { confirmingStability: true }),
          statusMessage: formatProgressText(
            'Lichess Stockfish still analyzing...',
            fetched.completion,
            elapsedSec
          ),
        });
        return;
      }

      // 1. Structurally complete JSON API export — MUST pass multi-poll stability (evals, depths,
      //    judgments, ACPL, and BOTH players' accuracies unchanged) + >= 20s grace window.
      if (fetched.kind === 'complete' && fetched.result && fetched.completion) {
        const changed = Boolean(diff.hasPrevious && diff.anyChange);
        const nextCand = trackStableCandidate(
          freshJob.pendingApiCandidate,
          fetched.completion.signature,
          tickNow,
          changed,
          fetched.source
        );
        const stableMs = tickNow - (nextCand.firstSeenAt || tickNow);

        if (
          !changed &&
          shouldAcceptStableCandidate(
            nextCand,
            tickNow,
            TIMING.COMPLETION_GRACE_MS,
            TIMING.MIN_STABLE_CONFIRMATIONS
          )
        ) {
          const nextLogs = recordPoll(
            'accepted',
            'json_complete_stable_confirmed',
            nextCand.confirmations,
            stableMs
          );
          await updateJob(jobId, {
            ...progressPatch,
            pollAttempts: attempt,
            accuracyHistory: nextAccHistory,
            pollLogs: nextLogs,
          });
          const enriched = freshJob.pendingDomSummary
            ? mergeDomSummaryIntoResult(fetched.result, freshJob.pendingDomSummary, freshJob)
            : fetched.result;
          await finalizeCompletedJob(jobId, enriched, {
            completionPath: 'json_complete_stable',
            conditions: {
              source: fetched.source,
              movesCount: fetched.completion.movesCount,
              evaluatedCount: fetched.completion.evaluatedCount,
              missingEvalCount: fetched.completion.missingEvalCount,
              missingInteriorCount: fetched.completion.missingInteriorCount,
              hasBothSideStats: true,
              hasBothAccuracy: true,
              depthStats: fetched.completion.depthStats,
              domInProgress: false,
              stableConfirmations: nextCand.confirmations,
              minRequiredConfirmations: TIMING.MIN_STABLE_CONFIRMATIONS,
              stableMs,
              minGraceMs: TIMING.COMPLETION_GRACE_MS,
            },
          });
          return;
        }

        const rejectReason = changed
          ? `data_changed:${diff.changedFields.join(',') || 'signature'}`
          : nextCand.confirmations < TIMING.MIN_STABLE_CONFIRMATIONS
            ? `awaiting_stability_polls:${nextCand.confirmations}/${TIMING.MIN_STABLE_CONFIRMATIONS}`
            : `awaiting_grace_window:${Math.round(stableMs / 1000)}s/${Math.round(TIMING.COMPLETION_GRACE_MS / 1000)}s`;

        const nextLogs = recordPoll('rejected', rejectReason, nextCand.confirmations, stableMs);
        await updateJob(jobId, {
          ...progressPatch,
          pollAttempts: attempt,
          accuracyHistory: nextAccHistory,
          pollLogs: nextLogs,
          pendingApiCandidate: nextCand,
          pendingPgnCandidate: null,
          nextPollAt: tickNow + getPollDelayMs(attempt, { confirmingStability: true }),
          statusMessage: formatProgressText(
            changed
              ? 'Lichess updating analysis — waiting...'
              : `Confirming final Lichess analysis (${nextCand.confirmations}/${TIMING.MIN_STABLE_CONFIRMATIONS})`,
            fetched.completion,
            elapsedSec
          ),
        });
        return;
      }

      // 2. Near-complete JSON export (e.g. final mate ply omitted / accuracy omitted on ultra-short game).
      //    Stricter requirement: >= 4 consecutive unchanged polls AND >= 30s grace window.
      if (fetched.kind === 'near_complete' && fetched.result && fetched.completion) {
        const changed = Boolean(diff.hasPrevious && diff.anyChange);
        const nextCand = trackStableCandidate(
          freshJob.pendingApiCandidate,
          fetched.completion.signature,
          tickNow,
          changed,
          fetched.source
        );
        const stableMs = tickNow - (nextCand.firstSeenAt || tickNow);

        if (
          !changed &&
          shouldAcceptStableCandidate(
            nextCand,
            tickNow,
            TIMING.NEAR_COMPLETE_GRACE_MS,
            TIMING.NEAR_COMPLETE_CONFIRMATIONS
          )
        ) {
          const nextLogs = recordPoll(
            'accepted',
            'json_near_complete_stable_confirmed',
            nextCand.confirmations,
            stableMs
          );
          await updateJob(jobId, {
            ...progressPatch,
            pollAttempts: attempt,
            accuracyHistory: nextAccHistory,
            pollLogs: nextLogs,
          });
          const enriched = freshJob.pendingDomSummary
            ? mergeDomSummaryIntoResult(fetched.result, freshJob.pendingDomSummary, freshJob)
            : fetched.result;
          await finalizeCompletedJob(jobId, enriched, {
            completionPath: 'json_near_complete_stable',
            conditions: {
              source: fetched.source,
              movesCount: fetched.completion.movesCount,
              evaluatedCount: fetched.completion.evaluatedCount,
              missingEvalCount: fetched.completion.missingEvalCount,
              missingInteriorCount: fetched.completion.missingInteriorCount,
              hasBothSideStats: fetched.completion.hasBothSideStats,
              hasBothAccuracy: fetched.completion.hasBothAccuracy,
              depthStats: fetched.completion.depthStats,
              domInProgress: false,
              stableConfirmations: nextCand.confirmations,
              minRequiredConfirmations: TIMING.NEAR_COMPLETE_CONFIRMATIONS,
              stableMs,
              minGraceMs: TIMING.NEAR_COMPLETE_GRACE_MS,
            },
          });
          return;
        }

        const rejectReason = changed
          ? `near_complete_changed:${diff.changedFields.join(',') || 'signature'}`
          : `awaiting_near_complete_stability:${nextCand.confirmations}/${TIMING.NEAR_COMPLETE_CONFIRMATIONS}:${Math.round(stableMs / 1000)}s`;

        const nextLogs = recordPoll('rejected', rejectReason, nextCand.confirmations, stableMs);
        await updateJob(jobId, {
          ...progressPatch,
          pollAttempts: attempt,
          accuracyHistory: nextAccHistory,
          pollLogs: nextLogs,
          pendingApiCandidate: nextCand,
          nextPollAt: tickNow + getPollDelayMs(attempt, { nearComplete: true }),
          statusMessage: formatProgressText(
            'Confirming final Lichess analysis...',
            fetched.completion,
            elapsedSec
          ),
        });
        return;
      }

      // 3. Complete annotated PGN export (secondary fallback when JSON export lags).
      //    Requires >= 4 identical consecutive polls AND >= 30s grace window.
      if (fetched.kind === 'pgn_complete' && fetched.result && fetched.completion) {
        const changed = Boolean(diff.hasPrevious && diff.anyChange);
        const nextPgnCand = trackStableCandidate(
          freshJob.pendingPgnCandidate,
          fetched.completion.signature,
          tickNow,
          changed,
          fetched.source
        );
        const stableMs = tickNow - (nextPgnCand.firstSeenAt || tickNow);

        if (
          !changed &&
          shouldAcceptStableCandidate(
            nextPgnCand,
            tickNow,
            TIMING.PGN_FALLBACK_GRACE_MS,
            TIMING.NEAR_COMPLETE_CONFIRMATIONS
          )
        ) {
          const nextLogs = recordPoll(
            'accepted',
            'pgn_complete_stable_confirmed',
            nextPgnCand.confirmations,
            stableMs
          );
          await updateJob(jobId, {
            ...progressPatch,
            pollAttempts: attempt,
            accuracyHistory: nextAccHistory,
            pollLogs: nextLogs,
          });
          const enriched = freshJob.pendingDomSummary
            ? mergeDomSummaryIntoResult(fetched.result, freshJob.pendingDomSummary, freshJob)
            : fetched.result;
          await finalizeCompletedJob(jobId, enriched, {
            completionPath: 'pgn_complete_stable_fallback',
            conditions: {
              source: fetched.source,
              totalPlies: fetched.completion.totalPlies,
              analyzedPlies: fetched.completion.analyzedPlies,
              missingEvalCount: fetched.completion.missingEvalCount,
              domInProgress: false,
              stableConfirmations: nextPgnCand.confirmations,
              minRequiredConfirmations: TIMING.NEAR_COMPLETE_CONFIRMATIONS,
              stableMs,
              minGraceMs: TIMING.PGN_FALLBACK_GRACE_MS,
            },
          });
          return;
        }

        const rejectReason = changed
          ? `pgn_changed:${diff.changedFields.join(',') || 'signature'}`
          : `awaiting_pgn_stability:${nextPgnCand.confirmations}/${TIMING.NEAR_COMPLETE_CONFIRMATIONS}:${Math.round(stableMs / 1000)}s`;

        const nextLogs = recordPoll('rejected', rejectReason, nextPgnCand.confirmations, stableMs);
        await updateJob(jobId, {
          ...progressPatch,
          pollAttempts: attempt,
          accuracyHistory: nextAccHistory,
          pollLogs: nextLogs,
          pendingPgnCandidate: nextPgnCand,
          nextPollAt: tickNow + getPollDelayMs(attempt, { nearComplete: true }),
          statusMessage: formatProgressText(
            'Waiting for official Lichess JSON metrics...',
            { evaluatedCount: fetched.completion.analyzedPlies, movesCount: fetched.completion.totalPlies },
            elapsedSec
          ),
        });
        return;
      }

      // 4. Partial / empty / rate-limited response — NEVER finalize; keep polling and report progress.
      if (freshJob.tabId != null) {
        await inspectOwnedTabNow(jobId, { skipImmediateTick: true });
      }

      const afterDom = (await getStore()).jobsById[jobId];
      if (!afterDom || afterDom.status !== 'analyzing') return;

      const effectiveProgress = progressPatch.partialProgress || afterDom.partialProgress;

      // 5. Last-resort DOM summary fallback (ONLY after extended grace + not in progress + both sides + stability).
      if (afterDom.pendingDomSummary) {
        const nextRetries = (afterDom.domApiRetries || 0) + 1;
        const candidateJob = {
          ...afterDom,
          ...progressPatch,
          domApiRetries: nextRetries,
        };
        if (shouldFinalizeWithDomFallback(candidateJob, tickNow)) {
          const domStableMs = tickNow - (candidateJob.domSummaryStableSince || tickNow);
          const nextLogs = recordPoll(
            'accepted',
            'dom_fallback_last_resort',
            candidateJob.domSummaryStableCount || 0,
            domStableMs
          );
          await updateJob(jobId, {
            ...progressPatch,
            pollAttempts: attempt,
            accuracyHistory: nextAccHistory,
            pollLogs: nextLogs,
          });
          await finalizeCompletedJob(
            jobId,
            buildResultFromDomSummary(candidateJob, candidateJob.pendingDomSummary),
            {
              completionPath: 'dom_fallback_last_resort',
              conditions: {
                domAnalysisInProgress: false,
                domApiRetries: nextRetries,
                domApiGraceMs: tickNow - (candidateJob.domSummaryCapturedAt || tickNow),
                domSummaryStableCount: candidateJob.domSummaryStableCount || 0,
                domStableMs,
                lastApiReason: fetched.completion?.reason || fetched.kind,
              },
            }
          );
          return;
        }
        const rejectReason = fetched.rateLimited
          ? 'rate_limited_429'
          : afterDom.domAnalysisInProgress
            ? `dom_in_progress:${afterDom.domInProgressReason || 'unknown'}`
            : formatCompletionRejectReason(fetched);
        const nextLogs = recordPoll('rejected', rejectReason, 0, 0);
        await updateJob(jobId, {
          ...progressPatch,
          pollAttempts: attempt,
          domApiRetries: nextRetries,
          accuracyHistory: nextAccHistory,
          pollLogs: nextLogs,
          pendingApiCandidate: null,
          pendingPgnCandidate: null,
          nextPollAt: tickNow + getPollDelayMs(attempt, { rateLimited: fetched.rateLimited, hasDomSummary: true }),
          statusMessage: fetched.rateLimited
            ? 'Rate limited by Lichess — waiting before retry...'
            : afterDom.domAnalysisInProgress
              ? formatProgressText('Lichess Stockfish still analyzing...', effectiveProgress, elapsedSec)
              : formatProgressText('Waiting for full Lichess eval graph...', effectiveProgress, elapsedSec),
        });
        return;
      }

      const rejectReason = fetched.rateLimited
        ? 'rate_limited_429'
        : formatCompletionRejectReason(fetched);
      const nextLogs = recordPoll('rejected', rejectReason, 0, 0);
      await updateJob(jobId, {
        ...progressPatch,
        pollAttempts: attempt,
        accuracyHistory: nextAccHistory,
        pollLogs: nextLogs,
        pendingApiCandidate: null,
        pendingPgnCandidate: null,
        nextPollAt: tickNow + getPollDelayMs(attempt, { rateLimited: fetched.rateLimited }),
        statusMessage: fetched.rateLimited
          ? 'Rate limited by Lichess — backing off...'
          : formatProgressText('Lichess Stockfish analyzing...', effectiveProgress, elapsedSec),
      });
    }
  } finally {
    inFlightTicks.delete(jobId);
    await scheduleNextJobWakeup();
  }
}

/**
 * Keep both a responsive in-memory timer and a persistent MV3 chrome.alarms backup
 * while active jobs exist. Clears both immediately when idle.
 */
async function scheduleNextJobWakeup() {
  if (wakeupTimer) {
    clearTimeout(wakeupTimer);
    wakeupTimer = null;
  }

  const store = await getStore();
  const activeJobs = Object.values(store.jobsById).filter((j) => ACTIVE_STATUSES.has(j.status));

  if (activeJobs.length === 0) {
    if (chrome.alarms?.clear) {
      chrome.alarms.clear(JOB_ALARM_NAME).catch(() => {});
    }
    return;
  }

  // Ensure persistent backup alarm survives MV3 service worker suspension.
  if (chrome.alarms?.create) {
    chrome.alarms.create(JOB_ALARM_NAME, { delayInMinutes: TIMING.ALARM_MIN_MINUTES });
  }

  // Find earliest due job for snappy updates while SW is awake.
  const now = Date.now();
  let earliest = Infinity;
  for (const j of activeJobs) {
    const due = j.nextPollAt || now;
    if (due < earliest) earliest = due;
  }
  const delay = Math.max(250, Math.min(10_000, earliest - now));
  wakeupTimer = setTimeout(() => {
    wakeupTimer = null;
    reconcileActiveJobs().catch(() => {});
  }, delay);
}

/**
 * Reconcile persisted active jobs & stale owned-tab records (called on SW startup, alarm, timer).
 */
async function reconcileActiveJobs() {
  if (reconciling) return;
  reconciling = true;
  try {
    const store = await getStore();
    const now = Date.now();

    // Sweep any leftover unvisited owned tabs belonging to completed/cancelled jobs
    // (recovers cleanly if the MV3 service worker suspended right before tab removal).
    const terminalJobIdsToClean = new Set();
    for (const entry of Object.values(store.ownedTabs)) {
      const job = store.jobsById[entry?.jobId];
      if (job && (job.status === 'completed' || job.status === 'cancelled')) {
        terminalJobIdsToClean.add(job.jobId);
      }
    }
    for (const jobId of terminalJobIdsToClean) {
      const job = (await getStore()).jobsById[jobId];
      if (job) {
        await releaseOwnedTabs(jobId, job.status);
      }
    }

    // Clean up orphaned ownedTabs entries whose job record no longer exists (never closes user tabs).
    const freshStore = await getStore();
    const orphanTabIds = [];
    for (const [tabIdStr, entry] of Object.entries(freshStore.ownedTabs)) {
      const job = freshStore.jobsById[entry?.jobId];
      if (!job) orphanTabIds.push(tabIdStr);
    }
    if (orphanTabIds.length > 0) {
      await withStoreLock(async () => {
        const s = await getStore();
        const nextOwned = { ...s.ownedTabs };
        const nextMap = { ...s.tabToJobId };
        for (const id of orphanTabIds) {
          delete nextOwned[id];
          delete nextMap[id];
        }
        await setStore({ ownedTabs: nextOwned, tabToJobId: nextMap });
      });
    }

    // Run ticks for any active jobs that are due.
    const activeJobs = Object.values((await getStore()).jobsById).filter((j) =>
      ACTIVE_STATUSES.has(j.status)
    );
    const dueJobs = activeJobs.filter((j) => !j.nextPollAt || j.nextPollAt <= now);

    for (const job of dueJobs) {
      await runJobTick(job.jobId);
    }
  } finally {
    reconciling = false;
    await scheduleNextJobWakeup();
  }
}

/**
 * Create a new Lichess paste/import analysis job and open https://lichess.org/paste silently in background.
 */
async function startAnalysisJob(payload, senderTab = null) {
  const validated = validatePgn(payload.pgn, 2);
  if (!validated.ok) {
    return { ok: false, error: validated.reason };
  }

  const pgnHash = hashString(validated.pgn);
  const parsedFromUrl = payload.sourceUrl ? extractChessComGameId(payload.sourceUrl) : null;
  const sourceGameId = payload.sourceGameId || parsedFromUrl?.gameId || null;
  const dedupeKey = sourceGameId ? `chesscom:${sourceGameId}` : `pgn:${pgnHash}`;

  const preflight = await withStoreLock(async () => {
    const store = await getStore();

    // Return cached analysis unless force=true (also sweep any stray unvisited owned tabs for this game).
    if (!payload.force && store.analyzedByKey[dedupeKey]) {
      const strayJobIds = [];
      for (const [id, existing] of Object.entries(store.jobsById)) {
        if (existing.dedupeKey === dedupeKey && existing.status !== 'analyzing') {
          if (getOwnedTabIdsForJob(store.ownedTabs, existing).length > 0) {
            strayJobIds.push(id);
          }
        }
      }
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
        ownedTabIds: [],
        tabOwnedByExtension: false,
        lichessGameId: cached.lichessGameId,
        lichessUrl: cached.lichessUrl,
        error: null,
        result: cached.result,
        fromCache: true,
      };
      const nextJobs = pruneJobs({ ...store.jobsById, [cachedJob.jobId]: cachedJob }, cachedJob.jobId);
      await setStore({ jobsById: nextJobs, latestJobId: cachedJob.jobId });
      return { kind: 'cached', job: cachedJob, strayJobIds };
    }

    // Return active job if already running for this exact game.
    if (!payload.force) {
      const existingActive = Object.values(store.jobsById).find(
        (j) => j.dedupeKey === dedupeKey && ACTIVE_STATUSES.has(j.status)
      );
      if (existingActive) {
        return { kind: 'existing', job: existingActive };
      }
    }

    // Collect superseded jobs for this same game so we can safely close ALL their unvisited owned tabs.
    const supersededJobIds = [];
    const nextJobsMap = { ...store.jobsById };
    if (payload.force) {
      for (const [id, existing] of Object.entries(nextJobsMap)) {
        const hasOwned = getOwnedTabIdsForJob(store.ownedTabs, existing).length > 0;
        if (existing.dedupeKey === dedupeKey && (hasOwned || existing.tabId != null) && existing.status !== 'completed') {
          if (ACTIVE_STATUSES.has(existing.status) || USER_ACTION_STATUSES.has(existing.status)) {
            nextJobsMap[id] = {
              ...existing,
              status: 'cancelled',
              statusMessage: 'Superseded by retry',
              updatedAt: Date.now(),
            };
          }
          supersededJobIds.push(id);
        }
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

    const now = Date.now();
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
      statusMessage: 'Opening lichess.org/paste in background...',
      createdAt: now,
      updatedAt: now,
      submittedAt: null,
      analysisStartedAt: null,
      nextPollAt: now + TIMING.FAST_WATCH_DELAY_MS,
      pollAttempts: 0,
      domApiRetries: 0,
      domSummaryCapturedAt: null,
      domSummarySignature: null,
      domSummaryStableSince: null,
      domSummaryStableCount: 0,
      domAnalysisInProgress: false,
      domInProgressReason: null,
      pendingDomSummary: null,
      pendingApiCandidate: null,
      pendingPgnCandidate: null,
      lastPollSnapshot: null,
      pollLogs: [],
      accuracyHistory: [],
      finalizationReport: null,
      partialProgress: null,
      unexpectedSeenAt: null,
      notifiedStatus: null,
      tabId: null,
      ownedTabIds: [],
      tabOwnedByExtension: false,
      lichessGameId: null,
      lichessUrl: null,
      error: null,
      result: null,
      allowAnonymous: Boolean(payload.allowAnonymous),
      fromCache: false,
    };

    const pruned = pruneJobs({ ...nextJobsMap, [jobId]: job }, jobId);
    await setStore({
      jobsById: pruned,
      latestJobId: jobId,
    });
    return { kind: 'created', job, shouldFocus, supersededJobIds };
  });

  if (preflight.kind === 'cached') {
    for (const oldId of preflight.strayJobIds || []) {
      await releaseOwnedTabs(oldId, 'completed');
    }
    updateBadgeForJob(preflight.job);
    await broadcastJobUpdate(preflight.job);
    return { ok: true, cached: true, job: sanitizeJobForClient(preflight.job) };
  }

  if (preflight.kind === 'existing') {
    return { ok: true, existing: true, job: sanitizeJobForClient(preflight.job) };
  }

  const { job, shouldFocus, supersededJobIds } = preflight;

  // Safely clean up any superseded unvisited owned tabs from previous failed/retried attempts.
  for (const oldId of supersededJobIds) {
    clearJobNotification(oldId);
    await releaseOwnedTab(oldId, 'superseded');
  }

  updateBadgeForJob(job);
  await broadcastJobUpdate(job);

  try {
    const createOpts = {
      url: 'https://lichess.org/paste',
      active: Boolean(shouldFocus),
    };
    if (senderTab?.windowId != null) {
      createOpts.windowId = senderTab.windowId;
    }

    let tab;
    try {
      tab = await chrome.tabs.create(createOpts);
    } catch {
      // Fallback if originating window was closed.
      delete createOpts.windowId;
      tab = await chrome.tabs.create(createOpts);
    }

    // Prevent Chrome Memory Saver from discarding this hidden background tab mid-import.
    chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});

    const updated = await withStoreLock(async () => {
      const store = await getStore();
      const existing = store.jobsById[job.jobId];
      if (!existing) return null;
      const nextOwned = {
        ...store.ownedTabs,
        [String(tab.id)]: {
          jobId: job.jobId,
          createdAt: Date.now(),
          userVisited: Boolean(shouldFocus),
          role: 'paste',
        },
      };
      const nextMap = { ...store.tabToJobId, [String(tab.id)]: job.jobId };
      const nextJob = {
        ...existing,
        tabId: tab.id,
        ownedTabIds: uniqueTabIds([...(existing.ownedTabIds || []), tab.id]),
        tabOwnedByExtension: true,
        statusMessage: 'Submitting PGN to lichess.org/paste...',
        updatedAt: Date.now(),
        nextPollAt: Date.now() + TIMING.FAST_WATCH_DELAY_MS,
      };
      await setStore({
        ownedTabs: nextOwned,
        tabToJobId: nextMap,
        jobsById: pruneJobs({ ...store.jobsById, [job.jobId]: nextJob }, job.jobId),
        latestJobId: job.jobId,
      });
      return nextJob;
    });

    if (updated) {
      updateBadgeForJob(updated);
      await broadcastJobUpdate(updated);
      // If tab finished loading immediately before mapping settled, push SUBMIT_PASTE now.
      if (tab.status === 'complete') {
        tryPushPasteSubmit(job.jobId, tab.id).catch(() => {});
      }
    }

    await scheduleNextJobWakeup();
    return { ok: true, job: sanitizeJobForClient(updated || job) };
  } catch (err) {
    const failed = await failJob(
      job.jobId,
      `Failed to open lichess.org/paste: ${err.message || err}`,
      { closeOwnedPreRedirect: false }
    );
    return { ok: false, error: failed?.error || String(err), job: sanitizeJobForClient(failed) };
  }
}

async function handleLichessGameDetected(jobId, lichessGameId, lichessUrl) {
  const cleanUrl = lichessUrl || `https://lichess.org/${lichessGameId}`;

  const outcome = await withStoreLock(async () => {
    const store = await getStore();
    const job = store.jobsById[jobId];
    if (!job || job.status === 'cancelled' || job.status === 'completed' || job.status === 'completed_local') {
      return null;
    }

    // If the user explicitly chose anonymous import (local Stockfish board), stop here cleanly.
    if (job.allowAnonymous) {
      const next = {
        ...job,
        lichessGameId,
        lichessUrl: cleanUrl,
        status: 'completed_local',
        statusMessage: 'Imported to Lichess — turn on local Stockfish on the Lichess tab.',
        error: null,
        nextPollAt: null,
        updatedAt: Date.now(),
      };
      await setStore({
        jobsById: pruneJobs({ ...store.jobsById, [jobId]: next }, jobId),
        latestJobId: jobId,
      });
      return { kind: 'local', job: next };
    }

    if (!canTransitionJobStatus(job.status, 'analyzing')) {
      return null;
    }

    const alreadyAnalyzingSame =
      job.lichessGameId === lichessGameId && job.status === 'analyzing';
    if (alreadyAnalyzingSame) {
      return { kind: 'unchanged', job };
    }

    const now = Date.now();
    const next = {
      ...job,
      lichessGameId,
      lichessUrl: cleanUrl,
      status: 'analyzing',
      statusMessage: 'Lichess Stockfish analyzing in background...',
      analysisStartedAt: job.analysisStartedAt || now,
      nextPollAt: now + TIMING.INITIAL_POLL_DELAY_MS,
      unexpectedSeenAt: null,
      error: null,
      updatedAt: now,
    };
    await setStore({
      jobsById: pruneJobs({ ...store.jobsById, [jobId]: next }, jobId),
      latestJobId: jobId,
    });
    return { kind: 'analyzing', job: next };
  });

  if (!outcome || outcome.kind === 'unchanged') return;

  clearJobNotification(jobId);
  updateBadgeForJob(outcome.job);
  await broadcastJobUpdate(outcome.job);

  if (outcome.kind === 'local') {
    await releaseOwnedTab(jobId, 'completed_local');
  }
  await scheduleNextJobWakeup();
}

// Track child tabs spawned directly by an unvisited extension-owned tab (e.g. target="_blank").
// Preserves the parent tab ID in job.ownedTabIds so BOTH tabs are cleaned up on completion.
chrome.tabs.onCreated.addListener(async (newTab) => {
  if (newTab?.id == null || newTab.openerTabId == null) return;
  await withStoreLock(async () => {
    const store = await getStore();
    const parentOwned = store.ownedTabs[String(newTab.openerTabId)];
    if (!parentOwned || parentOwned.userVisited) return;
    const job = store.jobsById[parentOwned.jobId];
    if (!job || !ACTIVE_STATUSES.has(job.status)) return;

    const nextOwned = {
      ...store.ownedTabs,
      [String(newTab.id)]: {
        jobId: job.jobId,
        createdAt: Date.now(),
        userVisited: false,
        role: 'child',
      },
    };
    const nextMap = { ...store.tabToJobId, [String(newTab.id)]: job.jobId };
    await setStore({
      ownedTabs: nextOwned,
      tabToJobId: nextMap,
      jobsById: {
        ...store.jobsById,
        [job.jobId]: {
          ...job,
          tabId: newTab.id,
          ownedTabIds: uniqueTabIds([...(job.ownedTabIds || []), newTab.openerTabId, newTab.id]),
          tabOwnedByExtension: true,
          updatedAt: Date.now(),
        },
      },
    });
  });
  // Keep spawned background tab from being discarded by Memory Saver while analysis runs.
  chrome.tabs.update(newTab.id, { autoDiscardable: false }).catch(() => {});
});

// Transfer ownership seamlessly when Chrome swaps a prerendered/speculative tab ID.
if (chrome.tabs.onReplaced?.addListener) {
  chrome.tabs.onReplaced.addListener(async (addedTabId, removedTabId) => {
    if (addedTabId == null || removedTabId == null) return;
    await withStoreLock(async () => {
      const store = await getStore();
      const oldKey = String(removedTabId);
      const oldOwned = store.ownedTabs[oldKey];
      if (!oldOwned) return;

      const job = store.jobsById[oldOwned.jobId];
      const nextOwned = { ...store.ownedTabs };
      const nextMap = { ...store.tabToJobId };
      delete nextOwned[oldKey];
      delete nextMap[oldKey];
      nextOwned[String(addedTabId)] = {
        ...oldOwned,
        role: 'replaced',
        replacedFrom: removedTabId,
      };
      nextMap[String(addedTabId)] = oldOwned.jobId;

      const patch = { ownedTabs: nextOwned, tabToJobId: nextMap };
      if (job) {
        const nextIds = uniqueTabIds(
          (job.ownedTabIds || []).filter((id) => id !== removedTabId).concat(addedTabId)
        );
        patch.jobsById = {
          ...store.jobsById,
          [job.jobId]: {
            ...job,
            tabId: job.tabId === removedTabId ? addedTabId : job.tabId,
            ownedTabIds: nextIds,
            tabOwnedByExtension: true,
            updatedAt: Date.now(),
          },
        };
      }
      await setStore(patch);
    });
    chrome.tabs.update(addedTabId, { autoDiscardable: false }).catch(() => {});
  });
}

// Mark an owned tab as user-visited if the user switches to it, so auto-close never yanks it away.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  if (tabId == null) return;
  await withStoreLock(async () => {
    const store = await getStore();
    const entry = store.ownedTabs[String(tabId)];
    if (!entry || entry.userVisited) return;
    await setStore({
      ownedTabs: {
        ...store.ownedTabs,
        [String(tabId)]: { ...entry, userVisited: true },
      },
    });
  });
});

// Track redirects, /paste load completion, login/challenge pages, and network errors on OWNED tabs only.
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const url = changeInfo.url || tab?.url;
  if (!url) return;

  const store = await getStore();
  const ownedEntry = store.ownedTabs[String(tabId)];
  if (!ownedEntry) return; // Strictly ignore pre-existing / user-opened tabs!

  const jobId = ownedEntry.jobId;
  const job = store.jobsById[jobId];
  if (!job || (!ACTIVE_STATUSES.has(job.status) && !USER_ACTION_STATUSES.has(job.status))) {
    return;
  }

  const info = classifyLichessTabUrl(url);

  if (info.kind === 'game' && info.gameId) {
    await handleLichessGameDetected(jobId, info.gameId, `https://lichess.org/${info.gameId}`);
    return;
  }

  if (info.kind === 'paste' && changeInfo.status === 'complete' && job.status === 'opening_paste') {
    await tryPushPasteSubmit(jobId, tabId);
    return;
  }

  if (info.kind === 'network_error') {
    await failJob(
      jobId,
      'Network error loading Lichess. Check your internet connection and retry.'
    );
    return;
  }

  if (info.kind === 'login' && ACTIVE_STATUSES.has(job.status)) {
    await handleNeedsUserAction(
      jobId,
      'needs_login',
      'Sign in to Lichess (free) to enable server computer analysis, or import anyway for local browser Stockfish.',
      'Lichess sign-in needed'
    );
    return;
  }

  if (info.kind === 'challenge' && ACTIVE_STATUSES.has(job.status)) {
    await handleNeedsUserAction(
      jobId,
      'challenge',
      'Lichess requires verification. Click here or open the Lichess tab to complete it.',
      'Lichess verification needed'
    );
    return;
  }

  if (info.kind === 'unexpected' && job.status === 'waiting_redirect' && changeInfo.status === 'complete') {
    if (!job.unexpectedSeenAt) {
      await updateJob(jobId, { unexpectedSeenAt: Date.now() });
      await scheduleNextJobWakeup();
    }
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const closedByUs = closingTabIds.has(tabId);

  const cancelledJob = await withStoreLock(async () => {
    const store = await getStore();
    const key = String(tabId);
    const ownedEntry = store.ownedTabs[key];
    const mappedJobId = store.tabToJobId[key];
    const jobId = ownedEntry?.jobId || mappedJobId;
    if (!jobId) return null;

    const nextOwned = { ...store.ownedTabs };
    const nextMap = { ...store.tabToJobId };
    delete nextOwned[key];
    delete nextMap[key];

    const job = store.jobsById[jobId];
    if (!job) {
      await setStore({ ownedTabs: nextOwned, tabToJobId: nextMap });
      return null;
    }

    const remainingIds = uniqueTabIds(
      getOwnedTabIdsForJob(nextOwned, { ...job, tabId: null })
    );
    const nextPrimaryTabId = job.tabId === tabId
      ? (remainingIds[remainingIds.length - 1] ?? null)
      : job.tabId;

    // If we closed the tab ourselves, only clean up tracking entries.
    if (closedByUs) {
      const nextJob = {
        ...job,
        tabId: nextPrimaryTabId,
        ownedTabIds: remainingIds,
        ...(remainingIds.length === 0 && job.status === 'completed' ? { tabClosedAt: job.tabClosedAt || Date.now() } : {}),
        updatedAt: Date.now(),
      };
      await setStore({
        ownedTabs: nextOwned,
        tabToJobId: nextMap,
        jobsById: { ...store.jobsById, [jobId]: nextJob },
      });
      return null;
    }

    // If the user closed the LAST paste tab before Lichess created a game ID, cancel cleanly.
    if (
      remainingIds.length === 0 &&
      (job.status === 'opening_paste' || job.status === 'submitting' || job.status === 'waiting_redirect')
    ) {
      const nextJob = {
        ...job,
        tabId: null,
        ownedTabIds: [],
        status: 'cancelled',
        statusMessage: 'Lichess tab was closed before submission finished.',
        nextPollAt: null,
        updatedAt: Date.now(),
      };
      await setStore({
        ownedTabs: nextOwned,
        tabToJobId: nextMap,
        jobsById: pruneJobs({ ...store.jobsById, [jobId]: nextJob }, jobId),
        latestJobId: jobId,
      });
      return nextJob;
    }

    // Either a sibling owned tab is still open, or gameId was already created on Lichess servers.
    const nextJob = {
      ...job,
      tabId: nextPrimaryTabId,
      ownedTabIds: remainingIds,
      updatedAt: Date.now(),
    };
    await setStore({
      ownedTabs: nextOwned,
      tabToJobId: nextMap,
      jobsById: { ...store.jobsById, [jobId]: nextJob },
    });
    return null;
  });

  if (cancelledJob) {
    clearJobNotification(cancelledJob.jobId);
    updateBadgeForJob(cancelledJob);
    await broadcastJobUpdate(cancelledJob);
  }
  await scheduleNextJobWakeup();
});

// Persistent MV3 alarm handler (survives service worker suspension).
if (chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm?.name === JOB_ALARM_NAME) {
      reconcileActiveJobs().catch(() => {});
    }
  });
}

// Notification click explicitly focuses the tab needing login or CAPTCHA verification.
async function focusJobTab(jobId) {
  const store = await getStore();
  const job = store.jobsById[jobId];
  if (job?.tabId != null) {
    try {
      const owned = store.ownedTabs[String(job.tabId)];
      if (owned && owned.jobId === jobId) {
        await withStoreLock(async () => {
          const s = await getStore();
          if (s.ownedTabs[String(job.tabId)]) {
            await setStore({
              ownedTabs: {
                ...s.ownedTabs,
                [String(job.tabId)]: { ...s.ownedTabs[String(job.tabId)], userVisited: true },
              },
            });
          }
        });
      }
      const tab = await chrome.tabs.update(job.tabId, { active: true });
      if (tab?.windowId != null) {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      return;
    } catch {
      // Tab may have been closed; fall through to opening URL.
    }
  }
  const fallbackUrl = job?.lichessUrl || (job?.status === 'needs_login' ? 'https://lichess.org/login' : 'https://lichess.org/paste');
  await chrome.tabs.create({ url: fallbackUrl, active: true });
}

if (chrome.notifications?.onClicked) {
  chrome.notifications.onClicked.addListener((notificationId) => {
    if (typeof notificationId === 'string' && notificationId.startsWith(NOTIFICATION_PREFIX)) {
      const jobId = notificationId.slice(NOTIFICATION_PREFIX.length);
      clearJobNotification(jobId);
      focusJobTab(jobId).catch(() => {});
    }
  });
}

if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    reconcileActiveJobs().catch(() => {});
  });
}

if (chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(async () => {
    // One-time migration for pre-v1.1 installs where autoCloseTab defaulted to false
    // and may have been persisted unintentionally when saving another setting.
    try {
      await withStoreLock(async () => {
        const raw = await chrome.storage.local.get('settings');
        const saved = raw?.settings;
        if (saved && (saved.settingsVersion || 0) < 2) {
          await setStore({
            settings: {
              ...DEFAULT_SETTINGS,
              ...saved,
              autoCloseTab: true,
              settingsVersion: 2,
            },
          });
        }
      });
    } catch {
      // Ignore migration errors.
    }
    reconcileActiveJobs().catch(() => {});
  });
}

// Reconcile any persisted in-progress jobs whenever the MV3 service worker wakes up.
reconcileActiveJobs().catch(() => {});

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
          const settings = { ...store.settings, ...(msg.patch || {}), settingsVersion: 2 };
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
          const initialActive = Object.values(initialStore.jobsById).filter((j) =>
            ACTIVE_STATUSES.has(j.status)
          );
          for (const j of initialActive) {
            await inspectOwnedTabNow(j.jobId);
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
          const targetId = msg.jobId || (await getStore()).latestJobId;
          const found = targetId ? await inspectOwnedTabNow(targetId) : false;
          if (targetId) {
            await runJobTick(targetId);
          }
          const store = await getStore();
          const job = targetId ? store.jobsById[targetId] || null : null;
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
          const ownedEntry = store.ownedTabs[String(tabId)];
          if (!ownedEntry) {
            // Strictly ignore any Lichess tab not created by this extension.
            sendResponse({ ok: true, action: 'IDLE' });
            return;
          }
          const jobId = ownedEntry.jobId;
          const job = store.jobsById[jobId];
          if (!job || (!ACTIVE_STATUSES.has(job.status) && !USER_ACTION_STATUSES.has(job.status))) {
            sendResponse({ ok: true, action: 'IDLE', stop: true });
            return;
          }

          const url = msg.url || msg.canonicalUrl || sender.tab?.url || '';
          const urlInfo = classifyLichessTabUrl(url);
          const gameId =
            urlInfo.gameId ||
            (msg.canonicalUrl ? extractLichessGameId(msg.canonicalUrl) : null) ||
            (sender.tab?.url ? extractLichessGameId(sender.tab.url) : null);
          if (gameId) {
            await handleLichessGameDetected(jobId, gameId, `https://lichess.org/${gameId}`);
            sendResponse({ ok: true, action: 'MONITOR_GAME', jobId, lichessGameId: gameId });
            return;
          }

          if (urlInfo.kind === 'paste' && job.status === 'opening_paste') {
            const transitioned = await updateJob(jobId, {
              status: 'submitting',
              submitDispatchedAt: Date.now(),
              statusMessage: 'Filling PGN on lichess.org/paste...',
            });
            if (transitioned?.status === 'submitting') {
              sendResponse({
                ok: true,
                action: 'SUBMIT_PASTE',
                jobId,
                pgn: transitioned.pgn,
                allowAnonymous: Boolean(transitioned.allowAnonymous),
              });
              return;
            }
          }

          if (urlInfo.kind === 'login' && ACTIVE_STATUSES.has(job.status)) {
            await handleNeedsUserAction(
              jobId,
              'needs_login',
              'Sign in to Lichess (free) to enable server computer analysis, or import anyway for local browser Stockfish.',
              'Lichess sign-in needed'
            );
          } else if (urlInfo.kind === 'challenge' && ACTIVE_STATUSES.has(job.status)) {
            await handleNeedsUserAction(
              jobId,
              'challenge',
              'Lichess requires verification. Click here or open the Lichess tab to complete it.',
              'Lichess verification needed'
            );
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
          if (job && !job.lichessGameId && (job.status === 'opening_paste' || job.status === 'submitting')) {
            const now = Date.now();
            await updateJob(msg.jobId, {
              status: 'waiting_redirect',
              submittedAt: now,
              nextPollAt: now + TIMING.FAST_WATCH_DELAY_MS,
              statusMessage: 'Waiting for Lichess to import & queue analysis...',
            });
            await scheduleNextJobWakeup();
          }
          sendResponse({ ok: true });
          return;
        }

        case 'LICHESS_PASTE_NEEDS_USER': {
          const reason = msg.reason || 'error';
          if (reason === 'login') {
            await handleNeedsUserAction(
              msg.jobId,
              'needs_login',
              msg.message || 'Sign in to Lichess (free) to enable server computer analysis.',
              'Lichess sign-in needed'
            );
          } else if (reason === 'challenge') {
            // Do NOT forcibly switch tabs; notify clearly and keep the tab open for user verification.
            await handleNeedsUserAction(
              msg.jobId,
              'challenge',
              msg.message || 'Lichess requires verification. Click here or open the Lichess tab to complete it.',
              'Lichess verification needed'
            );
          } else {
            await failJob(msg.jobId, msg.message || 'Lichess import failed.');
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
          const senderTabId = sender.tab?.id;
          const store = await getStore();
          const owned = senderTabId != null ? store.ownedTabs[String(senderTabId)] : null;
          if (owned && owned.jobId === msg.jobId && msg.lichessGameId) {
            await handleLichessGameDetected(msg.jobId, msg.lichessGameId, msg.lichessUrl);
            sendResponse({ ok: true });
          } else {
            sendResponse({ ok: true, stop: true });
          }
          return;
        }

        case 'LICHESS_REQUEST_STATUS': {
          const store = await getStore();
          const senderTabId = sender.tab?.id;
          const owned = senderTabId != null ? store.ownedTabs[String(senderTabId)] : null;
          const job = store.jobsById[msg.jobId];
          if (!owned || owned.jobId !== msg.jobId || !job || job.status === 'completed' || job.status === 'cancelled') {
            sendResponse({ ok: true, stop: true });
            return;
          }
          if (msg.status === 'needs_login') {
            await handleNeedsUserAction(
              msg.jobId,
              'needs_login',
              'Sign in to Lichess to run server computer analysis (board is ready for local engine).',
              'Lichess sign-in needed'
            );
          } else if (msg.status === 'not_requested') {
            await updateJob(msg.jobId, {
              statusMessage: msg.message || 'Open Lichess tab and click "Request a computer analysis".',
            });
          }
          sendResponse({ ok: true });
          return;
        }

        case 'LICHESS_DOM_SUMMARY': {
          const senderTabId = sender.tab?.id;
          const store = await getStore();
          const owned = senderTabId != null ? store.ownedTabs[String(senderTabId)] : null;
          if (!owned || owned.jobId !== msg.jobId) {
            sendResponse({ ok: true, stop: true });
            return;
          }
          await handleDomSummary(
            msg.jobId,
            msg.summary,
            msg.lichessGameId || null,
            msg.url || msg.canonicalUrl || null,
            {
              analysisInProgress: Boolean(msg.analysisInProgress),
              inProgressReason: msg.inProgressReason || null,
            }
          );
          sendResponse({ ok: true });
          return;
        }

        case 'GET_DIAGNOSTICS': {
          const store = await getStore();
          const targetId = msg.jobId || store.latestJobId;
          const job = targetId ? store.jobsById[targetId] || null : null;
          if (!job) {
            sendResponse({ ok: true, diagnostics: null });
            return;
          }
          sendResponse({
            ok: true,
            diagnostics: {
              jobId: job.jobId,
              sourceGameId: job.sourceGameId,
              lichessGameId: job.lichessGameId,
              status: job.status,
              statusMessage: job.statusMessage,
              finalizationReport: job.finalizationReport || null,
              accuracyHistory: job.accuracyHistory || [],
              pollLogs: job.pollLogs || [],
            },
          });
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
          await focusJobTab(msg.jobId);
          sendResponse({ ok: true });
          return;
        }

        case 'CANCEL_JOB': {
          clearJobNotification(msg.jobId);
          await updateJob(msg.jobId, {
            status: 'cancelled',
            statusMessage: 'Cancelled',
            nextPollAt: null,
          });
          await releaseOwnedTab(msg.jobId, 'cancelled');
          await scheduleNextJobWakeup();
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
