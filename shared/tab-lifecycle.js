// Pure MV3 background tab lifecycle & job state-machine helpers (zero dependencies, ES module).

import { extractLichessGameId } from './pgn-utils.js';

export const ACTIVE_STATUSES = new Set([
  'opening_paste',
  'submitting',
  'waiting_redirect',
  'analyzing',
]);

export const TERMINAL_STATUSES = new Set([
  'completed',
  'completed_local',
  'cancelled',
  'error',
]);

export const USER_ACTION_STATUSES = new Set([
  'needs_login',
  'challenge',
]);

export const TIMING = {
  PASTE_LOAD_TIMEOUT_MS: 30_000,
  REDIRECT_TIMEOUT_MS: 45_000,
  ANALYSIS_TIMEOUT_MS: 300_000,     // 5 minutes for long games / busy Fishnet queues
  COMPLETION_GRACE_MS: 20_000,      // Minimum stability window after data looks complete (never proof alone)
  NEAR_COMPLETE_GRACE_MS: 30_000,   // Longer grace when last ply or accuracy is omitted
  PGN_FALLBACK_GRACE_MS: 30_000,    // Longer grace before accepting annotated PGN instead of JSON
  DOM_API_GRACE_MS: 60_000,         // Keep polling API well after .advice-summary appears
  MAX_DOM_API_RETRIES: 8,
  MIN_STABLE_CONFIRMATIONS: 3,      // >= 3 consecutive identical polls for strict JSON completion
  NEAR_COMPLETE_CONFIRMATIONS: 4,   // >= 4 consecutive identical polls for near-complete / PGN fallback
  STABILITY_POLL_DELAY_MS: 7_000,   // ~7s between confirmation polls (3 polls span ~21s cleanly)
  ALARM_MIN_MINUTES: 0.5,           // Chrome 120+ supports 30s alarms; older Chrome clamps to 1m
  INITIAL_POLL_DELAY_MS: 4_000,
  RATE_LIMIT_DELAY_MS: 20_000,
  FAST_WATCH_DELAY_MS: 1_800,
  MAX_POLL_DELAY_MS: 14_000,
  STALE_OWNED_TAB_MS: 15 * 60_000,
};

const STATUS_RANK = {
  opening_paste: 1,
  submitting: 2,
  waiting_redirect: 3,
  analyzing: 4,
};

/**
 * Guard job status transitions so concurrent events never regress state or overwrite terminal jobs.
 */
export function canTransitionJobStatus(fromStatus, toStatus) {
  if (!toStatus) return false;
  if (!fromStatus) return true;
  if (fromStatus === toStatus) return true;

  // Completed and cancelled jobs are strictly terminal (retries create a new jobId).
  if (fromStatus === 'completed' || fromStatus === 'cancelled' || fromStatus === 'completed_local') {
    return false;
  }

  // Error can be explicitly cancelled, or resumed only if an owned tab lands on a real game ID later.
  if (fromStatus === 'error') {
    return toStatus === 'cancelled' || toStatus === 'analyzing';
  }

  // User-action pauses can be cancelled, escalate to error, or resume once the user resolves them.
  if (USER_ACTION_STATUSES.has(fromStatus)) {
    return (
      toStatus === 'analyzing' ||
      toStatus === 'completed' ||
      toStatus === 'completed_local' ||
      toStatus === 'cancelled' ||
      toStatus === 'error' ||
      USER_ACTION_STATUSES.has(toStatus)
    );
  }

  // From active states, allow moving to terminal/user-action states or strictly forward in rank.
  if (TERMINAL_STATUSES.has(toStatus) || USER_ACTION_STATUSES.has(toStatus)) {
    return true;
  }

  const fromRank = STATUS_RANK[fromStatus] || 0;
  const toRank = STATUS_RANK[toStatus] || 0;
  return toRank >= fromRank;
}

/**
 * Classify a tab URL associated with an extension-owned Lichess analysis job.
 */
export function classifyLichessTabUrl(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') {
    return { kind: 'empty', gameId: null };
  }

  if (/^(?:chrome-error|edge-error|about:neterror)/i.test(urlStr)) {
    return { kind: 'network_error', gameId: null };
  }

  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { kind: 'other', gameId: null };
  }

  const host = parsed.hostname.toLowerCase();
  if (!/(^|\.)lichess\.org$/i.test(host)) {
    if (parsed.protocol === 'about:' || parsed.protocol === 'chrome:') {
      return { kind: 'other', gameId: null };
    }
    return { kind: 'unexpected', gameId: null };
  }

  const path = parsed.pathname.toLowerCase();
  if (path === '/paste' || path.startsWith('/paste/')) {
    return { kind: 'paste', gameId: null };
  }
  if (path === '/import' || path.startsWith('/import/')) {
    const maybeId = extractLichessGameId(urlStr);
    return maybeId ? { kind: 'game', gameId: maybeId } : { kind: 'import', gameId: null };
  }
  if (path === '/login' || path.startsWith('/login/') || path === '/signup' || path.startsWith('/signup/')) {
    return { kind: 'login', gameId: null };
  }
  if (path.includes('captcha') || path.startsWith('/verify') || path.startsWith('/appeal')) {
    return { kind: 'challenge', gameId: null };
  }

  const gameId = extractLichessGameId(urlStr);
  if (gameId) {
    return { kind: 'game', gameId };
  }

  return { kind: 'unexpected', gameId: null };
}

/**
 * Collect every unique tab ID strictly owned by `jobId` (handles /paste + spawned/replaced tabs).
 */
export function getOwnedTabIdsForJob(ownedTabs = {}, job = null) {
  if (!job?.jobId) return [];
  const ids = new Set();

  for (const [tabIdStr, entry] of Object.entries(ownedTabs || {})) {
    if (entry?.jobId === job.jobId) {
      const id = Number(tabIdStr);
      if (Number.isInteger(id) && id >= 0) ids.add(id);
    }
  }

  // Include recorded job tab IDs ONLY if ownership map confirms they belong to this job.
  const candidates = [
    ...(Array.isArray(job.ownedTabIds) ? job.ownedTabIds : []),
    job.tabId,
  ];
  for (const rawId of candidates) {
    if (rawId == null) continue;
    const id = Number(rawId);
    if (!Number.isInteger(id) || id < 0) continue;
    const entry = ownedTabs?.[String(id)];
    if (entry?.jobId === job.jobId) {
      ids.add(id);
    }
  }

  return Array.from(ids);
}

/**
 * Strictly decide whether it is safe to close a Lichess tab.
 * Supports multi-tab ownership per job while NEVER closing pre-existing, visited,
 * active, or user-action tabs.
 */
export function canSafelyCloseTab({
  tabId,
  job,
  ownedEntry,
  tabInfo = null,
  settings = {},
  reason,
}) {
  if (tabId == null || !job || !ownedEntry) return false;
  if (ownedEntry.jobId !== job.jobId) return false;

  // Never close a tab the user actively visited or switched to.
  if (ownedEntry.userVisited === true) return false;
  if (tabInfo && tabInfo.active === true) return false;

  // Never close tabs awaiting user interaction or local board analysis.
  if (USER_ACTION_STATUSES.has(job.status) || job.status === 'completed_local') {
    return false;
  }

  if (reason === 'completed') {
    return job.status === 'completed' && settings.autoCloseTab !== false;
  }

  if (reason === 'cancelled') {
    return job.status === 'cancelled';
  }

  if (reason === 'superseded') {
    return true;
  }

  if (reason === 'pre_redirect_error') {
    return job.status === 'error' && !job.lichessGameId;
  }

  return false;
}

/**
 * Progressive, resource-conscious backoff delay for polling Lichess server-side analysis.
 */
export function getPollDelayMs(
  attempt,
  { rateLimited = false, hasDomSummary = false, nearComplete = false, confirmingStability = false } = {}
) {
  if (rateLimited) return TIMING.RATE_LIMIT_DELAY_MS;
  if (confirmingStability || nearComplete) return TIMING.STABILITY_POLL_DELAY_MS;
  if (hasDomSummary) return 6_000;
  const n = Math.max(1, attempt || 1);
  if (n <= 2) return TIMING.INITIAL_POLL_DELAY_MS;
  if (n <= 5) return 5_500;
  if (n <= 10) return 7_500;
  if (n <= 16) return 10_000;
  return TIMING.MAX_POLL_DELAY_MS;
}

/**
 * Check whether a DOM summary includes complete stats for both White and Black.
 */
export function isDomSummaryComplete(domSummary) {
  if (!domSummary || typeof domSummary !== 'object') return false;
  const okSide = (side) =>
    Boolean(
      side &&
      typeof side.acpl === 'number' && Number.isFinite(side.acpl) &&
      typeof side.accuracy === 'number' && Number.isFinite(side.accuracy)
    );
  return okSide(domSummary.white) && okSide(domSummary.black);
}

/**
 * Determine whether a candidate snapshot has stayed completely unchanged across enough
 * consecutive polls AND for at least `graceMs`. NEVER triggers on delay alone.
 */
export function shouldAcceptStableCandidate(
  candidate,
  now = Date.now(),
  graceMs = TIMING.COMPLETION_GRACE_MS,
  minConfirmations = TIMING.MIN_STABLE_CONFIRMATIONS
) {
  if (!candidate || !candidate.signature) return false;
  const confirmations = candidate.confirmations || 0;
  const firstSeenAt = candidate.firstSeenAt || now;
  return confirmations >= minConfirmations && now - firstSeenAt >= graceMs;
}

/**
 * Determine whether we should finalize with Lichess's DOM summary as a last-resort fallback.
 * Never accepts DOM summary while Lichess reports analysis in progress, when only one side
 * is populated, or before the extended API grace period + stability window elapses.
 */
export function shouldFinalizeWithDomFallback(job, now = Date.now()) {
  if (!job || !job.pendingDomSummary) return false;
  if (job.domAnalysisInProgress === true) return false;
  if (!isDomSummaryComplete(job.pendingDomSummary)) return false;

  const capturedAt = job.domSummaryCapturedAt || now;
  const stableSince = job.domSummaryStableSince || capturedAt;
  const retries = job.domApiRetries || 0;
  const stablePolls = job.domSummaryStableCount || 0;

  return (
    retries >= TIMING.MAX_DOM_API_RETRIES &&
    now - capturedAt >= TIMING.DOM_API_GRACE_MS &&
    stablePolls >= TIMING.MIN_STABLE_CONFIRMATIONS &&
    now - stableSince >= TIMING.COMPLETION_GRACE_MS
  );
}

/**
 * Check whether an active job has exceeded its phase timeout.
 */
export function isJobTimedOut(job, now = Date.now()) {
  if (!job || !ACTIVE_STATUSES.has(job.status)) return null;

  if (job.status === 'opening_paste' || job.status === 'submitting') {
    const start = job.createdAt || now;
    if (now - start >= TIMING.PASTE_LOAD_TIMEOUT_MS) {
      return {
        timedOut: true,
        phase: 'paste',
        message: 'Timed out loading lichess.org/paste. Check your connection and retry.',
      };
    }
    return null;
  }

  if (job.status === 'waiting_redirect') {
    const start = job.submittedAt || job.createdAt || now;
    if (now - start >= TIMING.REDIRECT_TIMEOUT_MS) {
      return {
        timedOut: true,
        phase: 'redirect',
        message: 'Timed out waiting for Lichess to import the PGN. Open the Lichess tab to check or retry.',
      };
    }
    return null;
  }

  if (job.status === 'analyzing') {
    const start = job.analysisStartedAt || job.createdAt || now;
    if (now - start >= TIMING.ANALYSIS_TIMEOUT_MS) {
      return {
        timedOut: true,
        phase: 'analysis',
        message: 'Timed out waiting for Lichess computer analysis results. Open the Lichess game link or click Retry.',
      };
    }
    return null;
  }

  return null;
}

/**
 * Avoid sending duplicate user-action notifications for the same job & status.
 */
export function shouldNotifyUser(job, nextStatus) {
  if (!job || !USER_ACTION_STATUSES.has(nextStatus)) return false;
  return job.notifiedStatus !== nextStatus;
}
