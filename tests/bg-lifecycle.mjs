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

function setApiResponse(payload) {
  fetchHandler = async (url) => {
    if (url.includes('export/')) {
      return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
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

if (canRestoreInfo) console.info = origInfo;
print(`\nBG LIFECYCLE PASS — assertions passed: ${passed}, failed: ${failed}`);
if (failed > 0) throw new Error(`${failed} failed`);
