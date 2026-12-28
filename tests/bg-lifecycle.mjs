// Behavioral MV3 service worker lifecycle & premature-completion regression test suite.
// Uses mocked chrome.*, fetch, and deterministic fake Date.now() to verify:
//   - Tab ownership, multi-tab cleanup, pre-existing tab protection, visited tab protection
//   - Strict multi-poll + 20s stability gating & live DOM check before finalization
//   - Full diagnostic logging, accuracyHistory, depth tracking, and finalizationReport
//   - All 6 Phase 4 regression scenarios!
// Run with: gjs -m tests/bg-lifecycle.mjs (or node tests/bg-lifecycle.mjs)

if (typeof print !== 'function') {
  globalThis.print = console.log;
}
if (typeof URL !== 'function') {
  globalThis.URL = class {
    constructor(str) {
      const m = String(str).match(/^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)([^?#]*)(\?[^#]*)?(#.*)?$/i);
      if (!m) throw new TypeError(`Invalid URL: ${str}`);
      this.protocol = `${m[1]}:`;
      this.hostname = m[2].toLowerCase();
      this.pathname = m[3] || '/';
      this.search = m[4] || '';
      this.hash = m[5] || '';
    }
  };
}
if (!globalThis.crypto?.randomUUID) {
  let seq = 0;
  globalThis.crypto = { randomUUID: () => `uuid-${++seq}` };
}
if (typeof globalThis.setTimeout !== 'function') {
  globalThis.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};
}
if (typeof globalThis.AbortController !== 'function') {
  globalThis.AbortController = class {
    constructor() { this.signal = {}; }
    abort() {}
  };
}

// Deterministic fake clock for testing 20s+ stability windows & timeouts reliably.
let fakeNow = 1_700_000_000_000;
Date.now = () => fakeNow;

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    throw new Error(`FAIL: ${msg}`);
  }
  passed += 1;
}
function assertEqual(a, b, msg) {
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  if (ja !== jb) {
    failed += 1;
    throw new Error(`FAIL: ${msg}\n  expected: ${jb}\n  actual:   ${ja}`);
  }
  passed += 1;
}

// --- Mock chrome.* state ---
const storage = {};
let nextTabId = 200;
const tabs = new Map();
const broadcasts = [];
let domMockByTab = new Map();
const listeners = {
  runtimeOnMessage: [],
  tabsOnUpdated: [],
  tabsOnRemoved: [],
  tabsOnActivated: [],
  tabsOnCreated: [],
  tabsOnReplaced: [],
  alarmsOnAlarm: [],
  notifOnClicked: [],
};
const calls = {
  tabsCreate: [],
  tabsUpdate: [],
  tabsRemove: [],
  tabSendMessage: [],
  alarmsCreate: [],
  alarmsClear: [],
  notifCreate: [],
  notifClear: [],
};

// Pre-existing user Lichess tab that MUST NEVER be touched or closed!
tabs.set(100, { id: 100, windowId: 1, url: 'https://lichess.org/OldGame1', active: false, status: 'complete' });
// User's active Chess.com tab.
tabs.set(10, { id: 10, windowId: 1, url: 'https://www.chess.com/game/live/999', active: true, status: 'complete' });

globalThis.chrome = {
  storage: {
    local: {
      get: async (keys) => {
        const keyList = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || {});
        const out = {};
        for (const k of keyList) {
          if (k in storage) out[k] = JSON.parse(JSON.stringify(storage[k]));
        }
        return out;
      },
      set: async (patch) => {
        for (const [k, v] of Object.entries(patch)) {
          storage[k] = JSON.parse(JSON.stringify(v));
        }
      },
    },
  },
  action: {
    setBadgeText: () => {},
    setBadgeBackgroundColor: () => {},
  },
  runtime: {
    lastError: null,
    onMessage: { addListener: (fn) => listeners.runtimeOnMessage.push(fn) },
    onStartup: { addListener: () => {} },
    onInstalled: { addListener: () => {} },
    sendMessage: async (msg) => { broadcasts.push(msg); },
  },
  tabs: {
    create: async (opts) => {
      calls.tabsCreate.push(opts);
      const id = nextTabId++;
      const tab = { id, windowId: opts.windowId ?? 1, url: opts.url, active: Boolean(opts.active), status: 'loading' };
      tabs.set(id, tab);
      return tab;
    },
    get: async (id) => {
      const t = tabs.get(id);
      if (!t) throw new Error(`No tab ${id}`);
      return { ...t };
    },
    query: async ({ url }) => {
      const out = [];
      for (const t of tabs.values()) {
        if (url === 'https://www.chess.com/*' && t.url.includes('chess.com')) out.push({ ...t });
        if (url === 'https://lichess.org/*' && t.url.includes('lichess.org')) out.push({ ...t });
      }
      return out;
    },
    update: async (id, patch) => {
      calls.tabsUpdate.push({ id, patch });
      const t = tabs.get(id);
      if (!t) throw new Error(`No tab ${id}`);
      Object.assign(t, patch);
      return { ...t };
    },
    remove: async (id) => {
      calls.tabsRemove.push(id);
      tabs.delete(id);
      for (const fn of listeners.tabsOnRemoved) await fn(id);
    },
    sendMessage: async (id, msg) => {
      calls.tabSendMessage.push({ id, msg });
      if (msg?.type === 'CHECK_ANALYSIS_DOM') {
        const mock = domMockByTab.get(id) || {};
        return {
          ok: true,
          url: tabs.get(id)?.url || '',
          canonicalUrl: tabs.get(id)?.url || '',
          lichessGameId: mock.lichessGameId || null,
          summary: mock.summary || null,
          analysisInProgress: Boolean(mock.analysisInProgress),
          inProgressReason: mock.inProgressReason || null,
          summaryComplete: Boolean(mock.summary && !mock.analysisInProgress),
          requestState: null,
          challenge: false,
        };
      }
      return { ok: true };
    },
    onUpdated: { addListener: (fn) => listeners.tabsOnUpdated.push(fn) },
    onRemoved: { addListener: (fn) => listeners.tabsOnRemoved.push(fn) },
    onActivated: { addListener: (fn) => listeners.tabsOnActivated.push(fn) },
    onCreated: { addListener: (fn) => listeners.tabsOnCreated.push(fn) },
    onReplaced: { addListener: (fn) => listeners.tabsOnReplaced.push(fn) },
  },
  windows: { update: async () => {} },
  alarms: {
    create: async (name, info) => { calls.alarmsCreate.push({ name, info }); },
    clear: async (name) => { calls.alarmsClear.push(name); return true; },
    onAlarm: { addListener: (fn) => listeners.alarmsOnAlarm.push(fn) },
  },
  notifications: {
    create: (id, opts, cb) => { calls.notifCreate.push({ id, opts }); if (cb) cb(id); },
    clear: (id, cb) => { calls.notifClear.push(id); if (cb) cb(true); },
    onClicked: { addListener: (fn) => listeners.notifOnClicked.push(fn) },
  },
};

// Suppress noisy console.info during test run when writable (GJS freezes console.info).
const origInfo = console.info;
let canRestoreInfo = false;
try {
  console.info = () => {};
  canRestoreInfo = true;
} catch {
  // Read-only console in GJS — leave as-is.
}

let fetchHandler = async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' });
globalThis.fetch = (url, opts) => fetchHandler(url, opts);

function sendMsg(msg, senderTab = null) {
  return new Promise((resolve) => {
    const sender = senderTab ? { tab: senderTab } : {};
    for (const fn of listeners.runtimeOnMessage) {
      fn(msg, sender, resolve);
    }
  });
}

async function flushMicrotasks(turns = 180) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

async function fireAlarm(jobId, advanceMs = 0) {
  fakeNow += advanceMs;
  if (jobId && storage.jobsById[jobId]) {
    storage.jobsById[jobId].nextPollAt = fakeNow - 1;
  }
  for (const fn of listeners.alarmsOnAlarm) {
    await fn({ name: 'chess-lichess-job-tick' });
  }
  await flushMicrotasks();
}

function makeSamplePgn(id = '999') {
  return `[Event "Live"]\n[Site "https://www.chess.com/game/live/${id}"]\n[White "Alice"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n`;
}

function makeCompleteJson(id = 'AbCd1234', { accuracyW = 97.1, accuracyB = 55.0, depth = null, evalShift = 0, acplW = 10 } = {}) {
  const withDepth = (obj, d) => (depth != null ? { ...obj, depth: d } : obj);
  return {
    id,
    status: 'mate',
    winner: 'white',
    moves: 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7',
    players: {
      white: { user: { name: 'Alice' }, analysis: { inaccuracy: 0, mistake: 0, blunder: 0, acpl: acplW, accuracy: accuracyW } },
      black: { user: { name: 'Bob' }, analysis: { inaccuracy: 0, mistake: 0, blunder: 1, acpl: 120, accuracy: accuracyB } },
    },
    analysis: [
      withDepth({ eval: 20 + evalShift }, depth),
      withDepth({ eval: 25 }, depth),
      withDepth({ eval: 0 }, depth),
      withDepth({ eval: 5 }, depth),
      withDepth({ eval: -5 }, depth),
      withDepth({ mate: 1, judgment: { name: 'Blunder', comment: 'Blunder. g6 was best.' } }, depth),
      withDepth({ mate: 0 }, depth),
    ],
  };
}

function makeCompleteAnnotatedPgn(id = 'PgnOnly1') {
  return `[Event "Imported game"]
[Site "https://lichess.org/${id}"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Qh5 { [%eval 0.00] } 2... Nc6 { [%eval 0.05] } 3. Bc4 { [%eval -0.05] } 3... Nf6?? { [%eval #1] Blunder. g6 was best. } 4. Qxf7# { [%eval #0] } 1-0
`;
}

// Track every requested URL so tests can assert we never hit nonexistent routes or oscillate.
const fetchedUrls = [];

// Mimic REAL Lichess routing strictly:
//   - GET /api/game/export/{id} -> ALWAYS 404 HTML (does not exist on Lichess!)
//   - GET /game/export/{id} (Accept: application/json) -> 200 JSON
//   - POST /api/games/export/_ids -> 200 NDJSON
//   - GET /game/export/{id} (Accept: application/x-chess-pgn...) -> 200 PGN
function setApiResponse(payload, { allowWebJson = true, allowIds = true, allowPgn = false, pgnText = '' } = {}) {
  fetchHandler = async (url, opts = {}) => {
    fetchedUrls.push({ url, method: opts?.method || 'GET', accept: opts?.headers?.Accept || '' });
    if (url.includes('/api/game/export/')) {
      return { ok: false, status: 404, json: async () => ({}), text: async () => '<html>404 Not Found</html>' };
    }
    if (url.includes('/api/games/export/_ids')) {
      if (!allowIds || !payload) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
      return { ok: true, status: 200, json: async () => payload, text: async () => `${JSON.stringify(payload)}\n` };
    }
    if (url.includes('/game/export/')) {
      const accept = String(opts?.headers?.Accept || '');
      if (accept.includes('json')) {
        if (!allowWebJson || !payload) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
        return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
      }
      if (!allowPgn || !pgnText) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
      return { ok: true, status: 200, json: async () => ({}), text: async () => pgnText };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
}

// Helper: advance a job cleanly through 3+ identical polls spanning >= 20s.
async function confirmStable(jobId) {
  await fireAlarm(jobId, 0);
  await fireAlarm(jobId, 7_000);
  await fireAlarm(jobId, 7_000);
  await fireAlarm(jobId, 7_000);
}

// Load background.js AFTER mocks are installed.
await import('../background.js');

// --- Regression Test 1: All eval slots exist, accuracy/ACPL exist, BUT depths are still increasing ---
// --- Regression Test 2 & 3 & 4 & 5 & 6 combined on Job 1! ---
const startRes = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '999',
  sourceUrl: 'https://www.chess.com/game/live/999',
  pgn: makeSamplePgn('999'),
  userColor: 'white',
  players: { white: 'Alice', black: 'Bob' },
}, tabs.get(10));

const jobId1 = startRes.job.jobId;
const pasteTab1 = startRes.job.tabId;
assertEqual(calls.tabsCreate[0].active, false, 'opens background tab with active: false');

// Pre-existing user tab strictly gets IDLE.
assertEqual(
  (await sendMsg({ type: 'LICHESS_CHECK_TAB', url: 'https://lichess.org/OldGame1' }, tabs.get(100))).action,
  'IDLE',
  'pre-existing user Lichess tab receives IDLE'
);

// Owned tab submits once.
assertEqual((await sendMsg({ type: 'LICHESS_CHECK_TAB', url: 'https://lichess.org/paste' }, tabs.get(pasteTab1))).action, 'SUBMIT_PASTE', 'SUBMIT_PASTE once');
assertEqual((await sendMsg({ type: 'LICHESS_CHECK_TAB', url: 'https://lichess.org/paste' }, tabs.get(pasteTab1))).action, 'WAIT', 'no double submit');
await sendMsg({ type: 'LICHESS_PASTE_SUBMITTED', jobId: jobId1 }, tabs.get(pasteTab1));

// Redirect to main game page.
tabs.get(pasteTab1).url = 'https://lichess.org/AbCd1234';
tabs.get(pasteTab1).status = 'complete';
for (const fn of listeners.tabsOnUpdated) {
  await fn(pasteTab1, { url: 'https://lichess.org/AbCd1234', status: 'complete' }, tabs.get(pasteTab1));
}

// Case 2: Accuracy & ACPL exist while partial (3/7 evals) -> MUST stay analyzing!
setApiResponse({ ...makeCompleteJson('AbCd1234', { accuracyW: 85.0 }), analysis: [{ eval: 20 }, { eval: 25 }, { eval: 0 }] });
await fireAlarm(jobId1, 4_000);
assertEqual(storage.jobsById[jobId1].status, 'analyzing', 'Case 2: partial 3/7 with accuracy/ACPL does NOT finalize');
assertEqual((await sendMsg({ type: 'GET_STATE' })).activeJob.result, null, 'GET_STATE hides unfinalized result');

// Case 6: DOM says analysis is in progress while API looks complete -> MUST NOT finalize!
domMockByTab.set(pasteTab1, { lichessGameId: 'AbCd1234', analysisInProgress: true, inProgressReason: 'selector:progress' });
setApiResponse(makeCompleteJson('AbCd1234', { accuracyW: 90.0, depth: 12 }));
await fireAlarm(jobId1, 7_000);
await fireAlarm(jobId1, 25_000);
assertEqual(storage.jobsById[jobId1].status, 'analyzing', 'Case 6: DOM in-progress blocks finalization even when API looks complete');
assert(
  storage.jobsById[jobId1].pollLogs.some((l) => l.decision === 'rejected' && l.reason.startsWith('dom_in_progress')),
  'logs exact dom_in_progress rejection reason'
);

// Case 1: All eval slots exist & DOM no longer says in progress, BUT depths keep increasing (12 -> 16 -> 20)!
domMockByTab.set(pasteTab1, { lichessGameId: 'AbCd1234', analysisInProgress: false });
setApiResponse(makeCompleteJson('AbCd1234', { accuracyW: 90.0, depth: 12 }));
await fireAlarm(jobId1, 7_000);
setApiResponse(makeCompleteJson('AbCd1234', { accuracyW: 90.0, depth: 16 }));
await fireAlarm(jobId1, 7_000);
setApiResponse(makeCompleteJson('AbCd1234', { accuracyW: 90.0, depth: 20 }));
await fireAlarm(jobId1, 7_000);
assertEqual(storage.jobsById[jobId1].status, 'analyzing', 'Case 1: increasing depths keep resetting stability and do NOT finalize');
assert(
  storage.jobsById[jobId1].pollLogs.some((l) => l.diff?.depthIncreased === true),
  'diagnostic log detects depthIncreased'
);

// Case 3: Evaluation values change between polls (even with identical accuracy/ACPL!) -> MUST reset stability!
setApiResponse(makeCompleteJson('AbCd1234', { accuracyW: 90.0, depth: 20, evalShift: 45 }));
await fireAlarm(jobId1, 7_000);
assertEqual(storage.jobsById[jobId1].status, 'analyzing', 'Case 3: eval value change resets stability');
assert(
  storage.jobsById[jobId1].pollLogs.some((l) => l.diff?.evalsChanged === true),
  'diagnostic log detects evalsChanged'
);

// Case 4: Data appears stable briefly (2 polls, 7s) and then accuracy changes (90.0 -> 97.1) -> MUST reset and NOT finalize early!
await fireAlarm(jobId1, 7_000); // same evalShift=45 (poll 2 of candidate)
assertEqual(storage.jobsById[jobId1].status, 'analyzing', 'Case 4: 2 polls / 7s does NOT finalize prematurely');

setApiResponse(makeCompleteJson('AbCd1234', { accuracyW: 97.1, accuracyB: 55.0, depth: 22, evalShift: 50, acplW: 10 }));
await fireAlarm(jobId1, 7_000); // accuracy + depth + eval changed!
assertEqual(storage.jobsById[jobId1].status, 'analyzing', 'Case 4: change after brief stability resets clock');
assert(
  storage.jobsById[jobId1].pollLogs.some((l) => l.diff?.whiteAccuracyChanged === true),
  'diagnostic log detects whiteAccuracyChanged'
);

// Case 5: Now truly complete & stable across 3+ consecutive polls spanning >= 20s -> FINALIZES!
await fireAlarm(jobId1, 7_000); // stable poll 2 (7s)
assertEqual(storage.jobsById[jobId1].status, 'analyzing', 'still confirming at 2 polls / 7s');
await fireAlarm(jobId1, 7_000); // stable poll 3 (14s < 20s grace)
assertEqual(storage.jobsById[jobId1].status, 'analyzing', 'still waiting for 20s grace window at 14s');
await fireAlarm(jobId1, 7_000); // stable poll 4 (21s >= 20s grace) -> FINALIZE!

assertEqual(storage.jobsById[jobId1].status, 'completed', 'Case 5: completes after 3+ identical polls AND >= 20s');
assertEqual(storage.jobsById[jobId1].result.players.white.accuracy, 97.1, 'finalizes with final updated accuracy, not earlier 85.0/90.0');
assertEqual(storage.jobsById[jobId1].finalizationReport.completionPath, 'json_complete_stable', 'logs exact completion path');
assert(storage.jobsById[jobId1].finalizationReport.accuracyChangedDuringAnalysis, 'report flags accuracy changed during analysis');
assertEqual(storage.jobsById[jobId1].finalizationReport.initialVsFinalAccuracy.initialWhite, 85.0, 'records initial accuracy');
assertEqual(storage.jobsById[jobId1].finalizationReport.initialVsFinalAccuracy.finalWhite, 97.1, 'records final accuracy');
assert(storage.jobsById[jobId1].finalizationReport.accuracyHistory.length >= 6, 'tracks full accuracyHistory across polls');
assert(!tabs.has(pasteTab1), 'main Lichess game analysis tab is closed after completion');
assert(tabs.has(100), 'pre-existing user Lichess tab remains open');
assert(!calls.tabsRemove.includes(100), 'NEVER calls remove on pre-existing user tab');
assert(
  broadcasts.every((b) => b.type !== 'JOB_UPDATED' || b.job.status === 'completed' || b.job.result === null),
  'no JOB_UPDATED broadcast ever leaks partial result'
);

// Verify GET_DIAGNOSTICS endpoint returns full log & report.
const diagRes = await sendMsg({ type: 'GET_DIAGNOSTICS', jobId: jobId1 });
assert(diagRes.ok && diagRes.diagnostics.pollLogs.length >= 8, 'GET_DIAGNOSTICS returns detailed pollLogs');
assertEqual(diagRes.diagnostics.finalizationReport.completionPath, 'json_complete_stable', 'GET_DIAGNOSTICS exposes finalizationReport');

// --- Multi-tab cleanup (/paste + spawned child + tabs.onReplaced) ---
const startRes2 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '2000',
  sourceUrl: 'https://www.chess.com/game/live/2000',
  pgn: makeSamplePgn('2000'),
  userColor: 'white',
}, tabs.get(10));
const jobId2 = startRes2.job.jobId;
const pasteTab2 = startRes2.job.tabId;

const childTab2 = 500;
tabs.set(childTab2, { id: childTab2, openerTabId: pasteTab2, windowId: 1, url: 'https://lichess.org/EfGh5678', active: false, status: 'complete' });
for (const fn of listeners.tabsOnCreated) await fn(tabs.get(childTab2));
await flushMicrotasks();

const replacedTab2 = 501;
tabs.delete(childTab2);
tabs.set(replacedTab2, { id: replacedTab2, windowId: 1, url: 'https://lichess.org/EfGh5678', active: false, status: 'complete' });
for (const fn of listeners.tabsOnReplaced) await fn(replacedTab2, childTab2);
await flushMicrotasks();

for (const fn of listeners.tabsOnUpdated) {
  await fn(replacedTab2, { url: 'https://lichess.org/EfGh5678', status: 'complete' }, tabs.get(replacedTab2));
}
setApiResponse(makeCompleteJson('EfGh5678', { accuracyW: 94.5 }));
await confirmStable(jobId2);

assertEqual(storage.jobsById[jobId2].status, 'completed', 'multi-tab job completes after stability');
assert(!tabs.has(pasteTab2), 'closes initial /paste tab in multi-tab workflow');
assert(!tabs.has(replacedTab2), 'closes replaced game analysis tab in multi-tab workflow');
assert(tabs.has(100), 'pre-existing user tab still untouched');

// --- User-visited tab MUST stay open ---
const startRes3 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '3000',
  sourceUrl: 'https://www.chess.com/game/live/3000',
  pgn: makeSamplePgn('3000'),
  userColor: 'white',
}, tabs.get(10));
const jobId3 = startRes3.job.jobId;
const visitedTab3 = startRes3.job.tabId;

tabs.get(visitedTab3).active = true;
for (const fn of listeners.tabsOnActivated) await fn({ tabId: visitedTab3 });
tabs.get(visitedTab3).url = 'https://lichess.org/IjKl9012';
for (const fn of listeners.tabsOnUpdated) {
  await fn(visitedTab3, { url: 'https://lichess.org/IjKl9012', status: 'complete' }, tabs.get(visitedTab3));
}
setApiResponse(makeCompleteJson('IjKl9012', { accuracyW: 91.0 }));
await confirmStable(jobId3);

assertEqual(storage.jobsById[jobId3].status, 'completed', 'visited tab job completes');
assert(tabs.has(visitedTab3), 'user-visited tab remains open');

// --- SW suspension recovery sweeps leftover completed tab ---
const leftoverTab = 777;
const leftoverJobId = 'job-sw-recover';
tabs.set(leftoverTab, { id: leftoverTab, windowId: 1, url: 'https://lichess.org/Recover1', active: false, status: 'complete' });
storage.jobsById[leftoverJobId] = {
  jobId: leftoverJobId,
  status: 'completed',
  tabId: leftoverTab,
  ownedTabIds: [leftoverTab],
  updatedAt: fakeNow - 5000,
  result: { players: { white: { name: 'A' }, black: { name: 'B' } } },
};
storage.ownedTabs[String(leftoverTab)] = { jobId: leftoverJobId, createdAt: fakeNow - 10_000, userVisited: false, role: 'paste' };
storage.tabToJobId[String(leftoverTab)] = leftoverJobId;

await fireAlarm(null, 0);
assert(!tabs.has(leftoverTab), 'SW recovery alarm cleans up leftover unvisited completed tab');
assert(!storage.ownedTabs[String(leftoverTab)], 'cleans up ownedTabs entry after sweep');

// --- Timeout handling when analysis never completes ---
const startRes4 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '4000',
  sourceUrl: 'https://www.chess.com/game/live/4000',
  pgn: makeSamplePgn('4000'),
  userColor: 'white',
}, tabs.get(10));
const jobId4 = startRes4.job.jobId;
const tab4 = startRes4.job.tabId;
tabs.get(tab4).url = 'https://lichess.org/Timeout1';
for (const fn of listeners.tabsOnUpdated) {
  await fn(tab4, { url: 'https://lichess.org/Timeout1', status: 'complete' }, tabs.get(tab4));
}
storage.jobsById[jobId4].analysisStartedAt = fakeNow - 350_000;
storage.jobsById[jobId4].partialProgress = { evaluatedCount: 4, movesCount: 7 };
await fireAlarm(jobId4, 0);

assertEqual(storage.jobsById[jobId4].status, 'error', 'timeout marks job error (never silently completed)');
assert(storage.jobsById[jobId4].error.includes('4/7 moves evaluated'), 'timeout error includes partial progress context');
assertEqual((await sendMsg({ type: 'GET_STATE' })).latestJob.result, null, 'timeout exposes null result to UI');

// --- CAPTCHA notifies without stealing focus ---
const startRes5 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '5000',
  sourceUrl: 'https://www.chess.com/game/live/5000',
  pgn: makeSamplePgn('5000'),
  userColor: 'white',
}, tabs.get(10));
const jobId5 = startRes5.job.jobId;
const tab5 = startRes5.job.tabId;
await sendMsg({
  type: 'LICHESS_PASTE_NEEDS_USER',
  jobId: jobId5,
  reason: 'challenge',
  message: 'Please verify you are human.',
}, tabs.get(tab5));

assertEqual(storage.jobsById[jobId5].status, 'challenge', 'challenge status recorded');
assert(calls.notifCreate.some((n) => n.id === `job-attn:${jobId5}`), 'notification shown for challenge');
assert(!calls.tabsUpdate.some((u) => u.patch?.active === true), 'never auto-activates any tab during silent operation');
assert(tabs.has(tab5), 'challenge tab stays open for user verification');
assert(calls.alarmsClear.length > 0, 'clears backup alarm once idle');

// --- Regression Test 7: Never requests nonexistent /api/game/export/ route ---
assert(
  !fetchedUrls.some((f) => f.url.includes('/api/game/export/')),
  'never requests nonexistent /api/game/export/{id} endpoint'
);

// --- Regression Test 8: Depth unavailable (null/omitted) still completes cleanly after stability ---
const startRes6 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '6000',
  sourceUrl: 'https://www.chess.com/game/live/6000',
  pgn: makeSamplePgn('6000'),
  userColor: 'white',
}, tabs.get(10));
const jobId6 = startRes6.job.jobId;
const tab6 = startRes6.job.tabId;
tabs.get(tab6).url = 'https://lichess.org/NoDepth1';
for (const fn of listeners.tabsOnUpdated) {
  await fn(tab6, { url: 'https://lichess.org/NoDepth1', status: 'complete' }, tabs.get(tab6));
}
setApiResponse(makeCompleteJson('NoDepth1', { accuracyW: 93.4, depth: null }));
await confirmStable(jobId6);
assertEqual(storage.jobsById[jobId6].status, 'completed', 'completes cleanly when depth is unavailable');
assertEqual(storage.jobsById[jobId6].finalizationReport.completionPath, 'json_complete_stable', 'no-depth job uses json_complete_stable');
assertEqual(storage.jobsById[jobId6].finalizationReport.finalDepthStats.hasDepth, false, 'records hasDepth=false accurately');
assert(!tabs.has(tab6), 'closes tab after no-depth completion');

// --- Regression Test 9: Source pinning when 'ids' succeeds while /game/export/{id} 404s ---
// Previously in v1.3.0 this oscillated forever (ids 1/3 -> forced 'api' 404 -> wiped -> ids 1/3).
fetchedUrls.length = 0;
const startRes7 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '7000',
  sourceUrl: 'https://www.chess.com/game/live/7000',
  pgn: makeSamplePgn('7000'),
  userColor: 'white',
}, tabs.get(10));
const jobId7 = startRes7.job.jobId;
const tab7 = startRes7.job.tabId;
tabs.get(tab7).url = 'https://lichess.org/IdsPin01';
for (const fn of listeners.tabsOnUpdated) {
  await fn(tab7, { url: 'https://lichess.org/IdsPin01', status: 'complete' }, tabs.get(tab7));
}
setApiResponse(makeCompleteJson('IdsPin01', { accuracyW: 95.8, depth: 18 }), { allowWebJson: false, allowIds: true });
await fireAlarm(jobId7, 4_000);  // attempt 1: api -> 404
await fireAlarm(jobId7, 4_000);  // attempt 2: api -> 404
await fireAlarm(jobId7, 4_000);  // attempt 3: ids -> 200 complete (1/3), pins to 'ids'!
assertEqual(storage.jobsById[jobId7].pendingApiCandidate?.source, 'ids', 'pins pendingApiCandidate source to ids');
await fireAlarm(jobId7, 7_000);  // attempt 4: pinned 'ids' -> 2/3
assertEqual(storage.jobsById[jobId7].pendingApiCandidate?.confirmations, 2, 'reaches 2/3 without oscillating to api');
await fireAlarm(jobId7, 7_000);  // attempt 5: pinned 'ids' -> 3/3 (14s < 20s)
assertEqual(storage.jobsById[jobId7].status, 'analyzing', 'waits for 20s grace at 14s on pinned ids');
await fireAlarm(jobId7, 7_000);  // attempt 6: pinned 'ids' -> 4/3 (21s >= 20s) -> FINALIZE!
assertEqual(storage.jobsById[jobId7].status, 'completed', 'ids-sourced candidate finalizes cleanly without oscillation');
assertEqual(storage.jobsById[jobId7].finalizationReport.conditions.source, 'ids', 'finalized from pinned ids source');
assert(!tabs.has(tab7), 'closes tab after ids-pinned completion');

// --- Regression Test 10: Source pinning for 'pgn' fallback when JSON endpoints return 404 ---
const startRes8 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '8000',
  sourceUrl: 'https://www.chess.com/game/live/8000',
  pgn: makeSamplePgn('8000'),
  userColor: 'white',
}, tabs.get(10));
const jobId8 = startRes8.job.jobId;
const tab8 = startRes8.job.tabId;
tabs.get(tab8).url = 'https://lichess.org/PgnPin01';
for (const fn of listeners.tabsOnUpdated) {
  await fn(tab8, { url: 'https://lichess.org/PgnPin01', status: 'complete' }, tabs.get(tab8));
}
setApiResponse(null, { allowWebJson: false, allowIds: false, allowPgn: true, pgnText: makeCompleteAnnotatedPgn('PgnPin01') });
await fireAlarm(jobId8, 4_000);  // attempt 1: api -> 404
await fireAlarm(jobId8, 4_000);  // attempt 2: api -> 404
await fireAlarm(jobId8, 4_000);  // attempt 3: ids -> 404
await fireAlarm(jobId8, 4_000);  // attempt 4: pgn -> 200 pgn_complete (1/4), pins to 'pgn'!
assertEqual(storage.jobsById[jobId8].pendingPgnCandidate?.source, 'pgn', 'pins pendingPgnCandidate source to pgn');
await fireAlarm(jobId8, 7_000);  // 2/4 (7s)
await fireAlarm(jobId8, 7_000);  // 3/4 (14s)
await fireAlarm(jobId8, 7_000);  // 4/4 (21s < 30s)
assertEqual(storage.jobsById[jobId8].status, 'analyzing', 'pgn fallback still enforces 30s grace window');
await fireAlarm(jobId8, 7_000);  // 5/4 (28s < 30s)
await fireAlarm(jobId8, 7_000);  // 6/4 (35s >= 30s) -> FINALIZE!
assertEqual(storage.jobsById[jobId8].status, 'completed', 'pgn-pinned candidate completes after 4+ polls and 30s');
assertEqual(storage.jobsById[jobId8].finalizationReport.completionPath, 'pgn_complete_stable_fallback', 'logs pgn_complete_stable_fallback');
assert(!tabs.has(tab8), 'closes tab after pgn completion');

// --- Regression Test 11: Persistent DOM progress indicator stays analyzing until timeout -> error ---
const startRes9 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '9000',
  sourceUrl: 'https://www.chess.com/game/live/9000',
  pgn: makeSamplePgn('9000'),
  userColor: 'white',
}, tabs.get(10));
const jobId9 = startRes9.job.jobId;
const tab9 = startRes9.job.tabId;
tabs.get(tab9).url = 'https://lichess.org/BusyStuk';
for (const fn of listeners.tabsOnUpdated) {
  await fn(tab9, { url: 'https://lichess.org/BusyStuk', status: 'complete' }, tabs.get(tab9));
}
domMockByTab.set(tab9, {
  lichessGameId: 'BusyStuk',
  analysisInProgress: true,
  inProgressReason: 'banner:.future-game-analysis:Analysing...',
  summary: { white: { acpl: 10, accuracy: 95 }, black: { acpl: 90, accuracy: 60 } },
});
setApiResponse(makeCompleteJson('BusyStuk', { accuracyW: 95.0, depth: 18 }));
await fireAlarm(jobId9, 10_000);
await fireAlarm(jobId9, 40_000);
await fireAlarm(jobId9, 40_000);
assertEqual(storage.jobsById[jobId9].status, 'analyzing', 'persistent DOM busy indicator blocks completion indefinitely');
// Advance past 5-minute analysis timeout -> MUST transition to error (never silently complete via DOM fallback!).
await fireAlarm(jobId9, 250_000);
assertEqual(storage.jobsById[jobId9].status, 'error', 'persistent DOM busy indicator transitions to error on 5-min timeout');
assertEqual(storage.jobsById[jobId9].result, null, 'error after timeout exposes null result');

// --- Regression Test 12: SW suspension & recovery resumes persisted pinned candidate via chrome.alarms ---
const recJobId = 'job-sw-resume-pinned';
const recTabId = 888;
const recGameId = 'SwResum1';
const recPayload = makeCompleteJson(recGameId, { accuracyW: 96.2, depth: 20 });
const { evaluateLichessAnalysisCompletion } = await import('../shared/analysis-parser.js');
const recEval = evaluateLichessAnalysisCompletion(recPayload, makeSamplePgn('9100'));
tabs.set(recTabId, { id: recTabId, windowId: 1, url: `https://lichess.org/${recGameId}`, active: false, status: 'complete' });
domMockByTab.set(recTabId, { lichessGameId: recGameId, analysisInProgress: false });
storage.ownedTabs[String(recTabId)] = { jobId: recJobId, createdAt: fakeNow - 25_000, userVisited: false, role: 'paste' };
storage.tabToJobId[String(recTabId)] = recJobId;
storage.jobsById[recJobId] = {
  jobId: recJobId,
  dedupeKey: 'chesscom:9100',
  sourceGameId: '9100',
  pgn: makeSamplePgn('9100'),
  players: { white: 'Alice', black: 'Bob' },
  userColor: 'white',
  status: 'analyzing',
  statusMessage: 'Confirming final Lichess analysis (2/3)',
  createdAt: fakeNow - 30_000,
  updatedAt: fakeNow - 7_000,
  analysisStartedAt: fakeNow - 28_000,
  nextPollAt: fakeNow - 1,
  pollAttempts: 4,
  lichessGameId: recGameId,
  lichessUrl: `https://lichess.org/${recGameId}`,
  tabId: recTabId,
  ownedTabIds: [recTabId],
  tabOwnedByExtension: true,
  domAnalysisInProgress: false,
  pendingApiCandidate: { signature: recEval.signature, source: 'ids', firstSeenAt: fakeNow - 21_000, confirmations: 2 },
  lastPollSnapshot: recEval.snapshot,
  pollLogs: [],
  accuracyHistory: [],
};
setApiResponse(recPayload, { allowWebJson: false, allowIds: true });
await fireAlarm(recJobId, 0); // Alarm wakes SW -> runs pinned 'ids' poll -> 3/3 at 21s -> FINALIZES!
assertEqual(storage.jobsById[recJobId].status, 'completed', 'SW recovery via alarm finishes persisted pinned candidate');
assertEqual(storage.jobsById[recJobId].finalizationReport.conditions.source, 'ids', 'preserves pinned source across SW recovery');
assert(!tabs.has(recTabId), 'closes recovered tab after completion');

// --- Regression Test 13: DOM progress indicator that appears then disappears ---
const startRes10 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '9200',
  sourceUrl: 'https://www.chess.com/game/live/9200',
  pgn: makeSamplePgn('9200'),
  userColor: 'white',
}, tabs.get(10));
const jobId10 = startRes10.job.jobId;
const tab10 = startRes10.job.tabId;
tabs.get(tab10).url = 'https://lichess.org/DomClr01';
for (const fn of listeners.tabsOnUpdated) {
  await fn(tab10, { url: 'https://lichess.org/DomClr01', status: 'complete' }, tabs.get(tab10));
}
domMockByTab.set(tab10, { lichessGameId: 'DomClr01', analysisInProgress: true, inProgressReason: 'selector:progress' });
setApiResponse(makeCompleteJson('DomClr01', { accuracyW: 94.1, depth: 18 }));
await fireAlarm(jobId10, 4_000);
await fireAlarm(jobId10, 25_000);
assertEqual(storage.jobsById[jobId10].status, 'analyzing', 'DOM busy indicator blocks completion while visible');
// Progress indicator disappears -> next 3+ polls across >= 20s finalize cleanly!
domMockByTab.set(tab10, { lichessGameId: 'DomClr01', analysisInProgress: false });
await confirmStable(jobId10);
assertEqual(storage.jobsById[jobId10].status, 'completed', 'finalizes cleanly once DOM progress indicator disappears');
assert(!tabs.has(tab10), 'closes tab after DOM indicator disappears and analysis completes');

// --- Regression Test 14: Verify content/lichess.js visibility & container-text filtering ---
{
  const makeEl = ({ tag = 'div', text = '', hidden = false, attrs = {}, style = {}, parent = null, closestMatches = new Set() } = {}) => ({
    tagName: tag.toUpperCase(),
    nodeType: 1,
    isConnected: true,
    hidden,
    textContent: text,
    innerText: text,
    parentElement: parent,
    value: '',
    disabled: false,
    getAttribute: (k) => attrs[k] ?? null,
    closest: (sel) => {
      for (const s of String(sel).split(',').map((x) => x.trim())) {
        if (closestMatches.has(s)) return {};
      }
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    _style: style,
  });

  let checkDomHandler = null;
  let selectorMap = {};
  const fakeLocation = { href: 'https://lichess.org/DomTest1', pathname: '/DomTest1' };
  const fakeWindow = {
    getComputedStyle: (el) => el?._style || { display: 'block', visibility: 'visible' },
  };
  const fakeDocument = {
    body: { innerText: '' },
    querySelector: (sel) => (selectorMap[sel] && selectorMap[sel][0]) || null,
    querySelectorAll: (sel) => selectorMap[sel] || [],
  };
  const fakeChrome = {
    runtime: {
      lastError: null,
      sendMessage: (_m, cb) => { if (cb) cb({ action: 'IDLE' }); },
      onMessage: { addListener: (fn) => { checkDomHandler = fn; } },
    },
  };

  let lichessSrc = '';
  if (typeof imports !== 'undefined' && imports.gi?.Gio) {
    const file = imports.gi.Gio.File.new_for_path('content/lichess.js');
    const [ok, bytes] = file.load_contents(null);
    assert(ok, 'loaded content/lichess.js');
    lichessSrc = new TextDecoder().decode(bytes);
  } else {
    const fs = await import('node:fs');
    lichessSrc = fs.readFileSync(new globalThis.URL('../content/lichess.js', import.meta.url), 'utf8');
  }
  const runLichessContent = new Function('window', 'document', 'location', 'chrome', lichessSrc);
  runLichessContent(fakeWindow, fakeDocument, fakeLocation, fakeChrome);

  const queryDom = () => {
    let out = null;
    checkDomHandler({ type: 'CHECK_ANALYSIS_DOM', jobId: 'dom-test' }, {}, (res) => { out = res; });
    return out;
  };

  // Hidden progress bar & hidden parent must NOT block completion.
  const hiddenParent = makeEl({ style: { display: 'none' } });
  const childProgress = makeEl({ tag: 'progress', parent: hiddenParent });
  selectorMap = { progress: [childProgress] };
  assertEqual(queryDom().analysisInProgress, false, 'hidden progress ancestor does NOT mark analysis in progress');

  // Local eval gauge progressbar must NOT block server analysis completion.
  const evalBar = makeEl({ attrs: { role: 'progressbar' }, closestMatches: new Set(['.eval-gauge']) });
  selectorMap = { '[role="progressbar"]': [evalBar] };
  assertEqual(queryDom().analysisInProgress, false, 'eval-gauge progressbar does NOT mark server analysis in progress');

  // Unrelated text ("remaining" / "pending") in .analyse__underboard .panel must NOT block completion.
  const panelUnrelated = makeEl({ text: '2m remaining on clock · Pending rematch offer' });
  selectorMap = { '.analyse__underboard .panel': [panelUnrelated] };
  assertEqual(queryDom().analysisInProgress, false, 'unrelated "remaining"/"pending" in underboard panel does NOT block');

  // Real visible progress banner inside .analyse__underboard .panel MUST block completion.
  const panelBusy = makeEl({ text: 'Analysing game... 12/40 moves' });
  selectorMap = { '.analyse__underboard .panel': [panelBusy] };
  assertEqual(queryDom().analysisInProgress, true, 'real visible "Analysing game... 12/40 moves" in panel DOES block');

  // Real visible .future-game-analysis banner MUST block completion.
  const futureBanner = makeEl({ text: 'Waiting for Fishnet' });
  selectorMap = { '.future-game-analysis': [futureBanner] };
  assertEqual(queryDom().analysisInProgress, true, 'visible .future-game-analysis banner DOES block');

  // Hidden .future-game-analysis banner must NOT block completion.
  const hiddenFuture = makeEl({ text: 'Waiting for Fishnet', hidden: true });
  selectorMap = { '.future-game-analysis': [hiddenFuture] };
  assertEqual(queryDom().analysisInProgress, false, 'hidden .future-game-analysis banner does NOT block');
}

// --- Regression Test 15: Exact QA defect — 10-ply game with stable truncated 4-ply annotated PGN ---
{
  const original10Pgn = `[Event "Live"]
[Site "https://www.chess.com/game/live/9300"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. d3 Bc5 5. c3 d6 1-0
`;
  const truncated4Pgn = `[Event "Imported game"]
[Site "https://lichess.org/Trunc004"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] } 1-0
`;

  const startRes11 = await sendMsg({
    type: 'START_ANALYSIS',
    sourceGameId: '9300',
    sourceUrl: 'https://www.chess.com/game/live/9300',
    pgn: original10Pgn,
    userColor: 'white',
  }, tabs.get(10));
  const jobId11 = startRes11.job.jobId;
  const tab11 = startRes11.job.tabId;
  tabs.get(tab11).url = 'https://lichess.org/Trunc004';
  for (const fn of listeners.tabsOnUpdated) {
    await fn(tab11, { url: 'https://lichess.org/Trunc004', status: 'complete' }, tabs.get(tab11));
  }

  setApiResponse(null, { allowWebJson: false, allowIds: false, allowPgn: true, pgnText: truncated4Pgn });
  // Poll 24 times spanning > 160s so 'pgn' returns the identical 4-ply PGN 6 separate times.
  for (let i = 0; i < 24; i += 1) {
    await fireAlarm(jobId11, 7_000);
  }

  const midJob11 = storage.jobsById[jobId11];
  assertEqual(midJob11.status, 'analyzing', 'QA repro: stable 4-ply PGN for 10-ply game is NEVER marked completed');
  assertEqual(midJob11.pendingPgnCandidate, null, 'QA repro: truncated PGN never accumulates stability candidate');
  assertEqual((await sendMsg({ type: 'GET_STATE' })).activeJob.result, null, 'QA repro: GET_STATE exposes null result');
  const truncLogs = midJob11.pollLogs.filter((l) => l.source === 'pgn' && l.reason === 'truncated_mainline:4/10');
  assert(truncLogs.length >= 5, `QA repro: logs truncated_mainline:4/10 rejection across repeated PGN polls (got ${truncLogs.length})`);
  assertEqual(truncLogs[0].expectedPlies, 10, 'QA repro: diagnostic log records expectedPlies=10');
  assertEqual(truncLogs[0].actualPlies, 4, 'QA repro: diagnostic log records actualPlies=4');
  assertEqual(truncLogs[0].mainlineMatches, false, 'QA repro: diagnostic log records mainlineMatches=false');

  // Timeout behavior preserved: advances cleanly to error with last seen progress (4/10).
  await fireAlarm(jobId11, 200_000);
  assertEqual(storage.jobsById[jobId11].status, 'error', 'QA repro: truncated PGN job times out cleanly to error');
  assertEqual(storage.jobsById[jobId11].result, null, 'QA repro: timed-out truncated job exposes null result');
  assert(
    storage.jobsById[jobId11].error.includes('4/10 moves evaluated'),
    'QA repro: timeout error reports 4/10 moves evaluated'
  );
}

// --- Regression Test 16: 10-ply PGN rejects 9/10 & missing final eval, then accepts matching 10/10 ---
{
  const original10Pgn = `[Event "Live"]
[Site "https://www.chess.com/game/live/9400"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. d3 Bc5 5. c3 d6 1-0
`;
  const truncated9Pgn = `[Event "Imported game"]
[Site "https://lichess.org/Full0010"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] }
3. Bc4 { [%eval 0.30] } 3... Nf6 { [%eval 0.28] } 4. d3 { [%eval 0.12] } 4... Bc5 { [%eval 0.18] }
5. c3 { [%eval 0.22] } 1-0
`;
  const missingFinalEval10Pgn = `[Event "Imported game"]
[Site "https://lichess.org/Full0010"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] }
3. Bc4 { [%eval 0.30] } 3... Nf6 { [%eval 0.28] } 4. d3 { [%eval 0.12] } 4... Bc5 { [%eval 0.18] }
5. c3 { [%eval 0.22] } 5... d6 1-0
`;
  const complete10Pgn = `[Event "Imported game"]
[Site "https://lichess.org/Full0010"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] }
3. Bc4 { [%eval 0.30] } 3... Nf6 { [%eval 0.28] } 4. d3 { [%eval 0.12] } 4... Bc5 { [%eval 0.18] }
5. c3 { [%eval 0.22] } 5... d6 { [%eval 0.24] } 1-0
`;

  const startRes12 = await sendMsg({
    type: 'START_ANALYSIS',
    sourceGameId: '9400',
    sourceUrl: 'https://www.chess.com/game/live/9400',
    pgn: original10Pgn,
    userColor: 'white',
  }, tabs.get(10));
  const jobId12 = startRes12.job.jobId;
  const tab12 = startRes12.job.tabId;
  tabs.get(tab12).url = 'https://lichess.org/Full0010';
  for (const fn of listeners.tabsOnUpdated) {
    await fn(tab12, { url: 'https://lichess.org/Full0010', status: 'complete' }, tabs.get(tab12));
  }

  // Attempts 1..4: 9/10 missing final move -> rejected on attempt 4 ('pgn').
  setApiResponse(null, { allowWebJson: false, allowIds: false, allowPgn: true, pgnText: truncated9Pgn });
  for (let i = 0; i < 4; i += 1) await fireAlarm(jobId12, 4_000);
  assertEqual(storage.jobsById[jobId12].status, 'analyzing', '9/10 PGN missing final move stays analyzing');
  assert(
    storage.jobsById[jobId12].pollLogs.some((l) => l.source === 'pgn' && l.reason === 'truncated_mainline:9/10'),
    'logs truncated_mainline:9/10 when final move is dropped from PGN'
  );

  // Attempts 5..8: 10/10 moves present, non-checkmate final move missing [%eval] -> rejected on attempt 8 ('pgn').
  setApiResponse(null, { allowWebJson: false, allowIds: false, allowPgn: true, pgnText: missingFinalEval10Pgn });
  for (let i = 0; i < 4; i += 1) await fireAlarm(jobId12, 4_000);
  assertEqual(storage.jobsById[jobId12].status, 'analyzing', '10/10 non-checkmate PGN missing final [%eval] stays analyzing');
  assert(
    storage.jobsById[jobId12].pollLogs.some((l) => l.source === 'pgn' && l.reason === 'missing_final_eval:9/10'),
    'logs missing_final_eval:9/10 when non-checkmate final move lacks [%eval]'
  );

  // Attempts 9..12: full matching 10/10 PGN -> picked up on attempt 12 ('pgn'), pins, confirms >= 4 polls & >= 30s!
  setApiResponse(null, { allowWebJson: false, allowIds: false, allowPgn: true, pgnText: complete10Pgn });
  for (let i = 0; i < 4; i += 1) await fireAlarm(jobId12, 4_000); // attempt 12 -> 1/4
  assertEqual(storage.jobsById[jobId12].pendingPgnCandidate?.source, 'pgn', 'complete 10/10 PGN starts confirmation pinned to pgn');
  await fireAlarm(jobId12, 7_000); // 2/4 (7s)
  await fireAlarm(jobId12, 7_000); // 3/4 (14s)
  await fireAlarm(jobId12, 7_000); // 4/4 (21s < 30s)
  assertEqual(storage.jobsById[jobId12].status, 'analyzing', 'complete 10/10 PGN still enforces 30s grace');
  await fireAlarm(jobId12, 7_000); // 5/4 (28s < 30s)
  await fireAlarm(jobId12, 7_000); // 6/4 (35s >= 30s) -> FINALIZE!
  assertEqual(storage.jobsById[jobId12].status, 'completed', 'complete matching 10/10 PGN finalizes cleanly');
  assertEqual(storage.jobsById[jobId12].finalizationReport.completionPath, 'pgn_complete_stable_fallback', 'uses pgn_complete_stable_fallback');
  assertEqual(storage.jobsById[jobId12].result.totalMoves, 10, 'completed result contains all 10 plies');
  assert(!tabs.has(tab12), 'closes tab after matching 10/10 PGN completion');
}

// --- Regression Test 17: Corrupted persisted job with missing original PGN fails closed ---
{
  const orphanPgnJobId = 'job-missing-pgn-ctx';
  const orphanTabId = 889;
  const orphanGameId = 'NoCtx001';
  const validLooking4Pgn = `[Event "Imported game"]
[Site "https://lichess.org/${orphanGameId}"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] } 1-0
`;
  tabs.set(orphanTabId, { id: orphanTabId, windowId: 1, url: `https://lichess.org/${orphanGameId}`, active: false, status: 'complete' });
  domMockByTab.set(orphanTabId, { lichessGameId: orphanGameId, analysisInProgress: false });
  storage.ownedTabs[String(orphanTabId)] = { jobId: orphanPgnJobId, createdAt: fakeNow - 10_000, userVisited: false, role: 'paste' };
  storage.tabToJobId[String(orphanTabId)] = orphanPgnJobId;
  storage.jobsById[orphanPgnJobId] = {
    jobId: orphanPgnJobId,
    dedupeKey: 'chesscom:9500',
    sourceGameId: '9500',
    pgn: '',
    players: { white: 'Alice', black: 'Bob' },
    userColor: 'white',
    status: 'analyzing',
    statusMessage: 'Analyzing...',
    createdAt: fakeNow - 10_000,
    updatedAt: fakeNow - 4_000,
    analysisStartedAt: fakeNow - 8_000,
    nextPollAt: fakeNow - 1,
    pollAttempts: 3, // Next poll (attempt 4) hits 'pgn'
    lichessGameId: orphanGameId,
    lichessUrl: `https://lichess.org/${orphanGameId}`,
    tabId: orphanTabId,
    ownedTabIds: [orphanTabId],
    tabOwnedByExtension: true,
    domAnalysisInProgress: false,
    pendingApiCandidate: null,
    pendingPgnCandidate: null,
    pollLogs: [],
    accuracyHistory: [],
  };
  setApiResponse(null, { allowWebJson: false, allowIds: false, allowPgn: true, pgnText: validLooking4Pgn });
  await fireAlarm(orphanPgnJobId, 4_000);
  const orphanJob = storage.jobsById[orphanPgnJobId];
  assertEqual(orphanJob.status, 'analyzing', 'missing original PGN context never finalizes via PGN fallback');
  assertEqual(orphanJob.pendingPgnCandidate, null, 'missing original PGN context sets no stability candidate');
  assert(
    orphanJob.pollLogs.some((l) => l.source === 'pgn' && l.reason === 'missing_expected_context'),
    'logs missing_expected_context when persisted job.pgn is empty'
  );
  // Cancel cleanly so no stray active job remains.
  await sendMsg({ type: 'CANCEL_JOB', jobId: orphanPgnJobId });
}

if (canRestoreInfo) console.info = origInfo;
print(`\nBG LIFECYCLE PASS — assertions passed: ${passed}, failed: ${failed}`);
if (failed > 0) throw new Error(`${failed} failed`);
