// Behavioral MV3 service worker lifecycle & completion-gating test suite.
// Uses mocked chrome.* & fetch APIs to verify all 10 required scenarios.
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

async function flushMicrotasks(turns = 160) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeSamplePgn(id = '999') {
  return `[Event "Live"]\n[Site "https://www.chess.com/game/live/${id}"]\n[White "Alice"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n`;
}

function makeCompleteJson(id = 'AbCd1234', accuracyW = 97.1) {
  return {
    id,
    status: 'mate',
    winner: 'white',
    moves: 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7',
    players: {
      white: { user: { name: 'Alice' }, analysis: { inaccuracy: 0, mistake: 0, blunder: 0, acpl: 10, accuracy: accuracyW } },
      black: { user: { name: 'Bob' }, analysis: { inaccuracy: 0, mistake: 0, blunder: 1, acpl: 120, accuracy: 55.0 } },
    },
    analysis: [
      { eval: 20 },
      { eval: 25 },
      { eval: 0 },
      { eval: 5 },
      { eval: -5 },
      { mate: 1, judgment: { name: 'Blunder', comment: 'Blunder. g6 was best.' } },
      { mate: 0 },
    ],
  };
}

// Load background.js AFTER mocks are installed.
await import('../background.js');

// --- Scenario 1 & 5 & 6 & 7 & 10: Partial API response keeps polling, only finalized results reach UI, main game tab closes ---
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
const userCheck = await sendMsg({ type: 'LICHESS_CHECK_TAB', url: 'https://lichess.org/OldGame1' }, tabs.get(100));
assertEqual(userCheck.action, 'IDLE', 'pre-existing user Lichess tab receives IDLE');

// Owned tab submits once.
assertEqual((await sendMsg({ type: 'LICHESS_CHECK_TAB', url: 'https://lichess.org/paste' }, tabs.get(pasteTab1))).action, 'SUBMIT_PASTE', 'SUBMIT_PASTE once');
assertEqual((await sendMsg({ type: 'LICHESS_CHECK_TAB', url: 'https://lichess.org/paste' }, tabs.get(pasteTab1))).action, 'WAIT', 'no double submit');
await sendMsg({ type: 'LICHESS_PASTE_SUBMITTED', jobId: jobId1 }, tabs.get(pasteTab1));

// Redirect to main Lichess game page.
tabs.get(pasteTab1).url = 'https://lichess.org/AbCd1234';
tabs.get(pasteTab1).status = 'complete';
for (const fn of listeners.tabsOnUpdated) {
  await fn(pasteTab1, { url: 'https://lichess.org/AbCd1234', status: 'complete' }, tabs.get(pasteTab1));
}

// Feed PARTIAL API response (only 3/7 plies evaluated, even with stats!).
let apiCallCount = 0;
fetchHandler = async (url) => {
  apiCallCount += 1;
  if (url.includes('export/AbCd1234') || url.includes('export/_ids')) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ...makeCompleteJson('AbCd1234'),
        analysis: [{ eval: 20 }, { eval: 25 }, { eval: 0 }],
      }),
      text: async () => '',
    };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
};

// Also send DOM summary claiming "in progress" -> must NOT finalize!
await sendMsg({
  type: 'LICHESS_DOM_SUMMARY',
  jobId: jobId1,
  url: 'https://lichess.org/AbCd1234',
  lichessGameId: 'AbCd1234',
  analysisInProgress: true,
  summary: {
    white: { accuracy: 88, acpl: 20, inaccuracy: 0, mistake: 0, blunder: 0 },
    black: { accuracy: 60, acpl: 90, inaccuracy: 0, mistake: 0, blunder: 1 },
  },
}, tabs.get(pasteTab1));
await flushMicrotasks();

assertEqual(storage.jobsById[jobId1].status, 'analyzing', 'partial API + in-progress DOM stays analyzing');
assert(apiCallCount >= 1, 'polled API on partial response');
assertEqual(storage.jobsById[jobId1].partialProgress?.evaluatedCount, 3, 'tracks partial progress 3/7');

// Confirm overlay/popup NEVER receive partial results via GET_STATE or JOB_UPDATED broadcasts.
const stateDuringPartial = await sendMsg({ type: 'GET_STATE' });
assertEqual(stateDuringPartial.activeJob.result, null, 'GET_STATE hides unfinalized result');
assert(
  broadcasts.every((b) => b.type !== 'JOB_UPDATED' || b.job.status === 'completed' || b.job.result === null),
  'no JOB_UPDATED broadcast ever leaks partial result'
);

// Now return COMPLETE API response -> must finalize and close the main Lichess game tab!
const callsBeforeComplete = apiCallCount;
fetchHandler = async (url) => {
  apiCallCount += 1;
  if (url.includes('export/AbCd1234') || url.includes('export/_ids')) {
    const body = makeCompleteJson('AbCd1234', 97.1);
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
};

storage.jobsById[jobId1].nextPollAt = Date.now() - 1;
for (const fn of listeners.alarmsOnAlarm) {
  await fn({ name: 'chess-lichess-job-tick' });
}
await flushMicrotasks();

assert(apiCallCount > callsBeforeComplete, 'performed another polling attempt after partial data');
assertEqual(storage.jobsById[jobId1].status, 'completed', 'complete API finalizes job');
assertEqual(storage.jobsById[jobId1].result.players.white.accuracy, 97.1, 'preserves server accuracy');
assert(!tabs.has(pasteTab1), 'main Lichess game analysis tab is closed after completion');
assert(tabs.has(100), 'pre-existing user Lichess tab remains open');
assert(!calls.tabsRemove.includes(100), 'NEVER calls remove on pre-existing user tab');
assert(calls.tabSendMessage.some((c) => c.id === pasteTab1 && c.msg.type === 'STOP_MONITORING'), 'stops monitoring before closing');

// --- Scenario 2: Multiple extension-owned tabs (/paste + spawned child + tabs.onReplaced) ALL closed ---
const startRes2 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '2000',
  sourceUrl: 'https://www.chess.com/game/live/2000',
  pgn: makeSamplePgn('2000'),
  userColor: 'white',
}, tabs.get(10));
const jobId2 = startRes2.job.jobId;
const pasteTab2 = startRes2.job.tabId;

// Simulate /paste spawning a background child tab for the game analysis page.
const childTab2 = 500;
tabs.set(childTab2, { id: childTab2, openerTabId: pasteTab2, windowId: 1, url: 'https://lichess.org/EfGh5678', active: false, status: 'complete' });
for (const fn of listeners.tabsOnCreated) {
  await fn(tabs.get(childTab2));
}
await flushMicrotasks();

// Simulate Chrome swapping childTab2 -> replacedTab2 via chrome.tabs.onReplaced.
const replacedTab2 = 501;
tabs.delete(childTab2);
tabs.set(replacedTab2, { id: replacedTab2, windowId: 1, url: 'https://lichess.org/EfGh5678', active: false, status: 'complete' });
for (const fn of listeners.tabsOnReplaced) {
  await fn(replacedTab2, childTab2);
}
await flushMicrotasks();

// Trigger game detection & completion.
for (const fn of listeners.tabsOnUpdated) {
  await fn(replacedTab2, { url: 'https://lichess.org/EfGh5678', status: 'complete' }, tabs.get(replacedTab2));
}
fetchHandler = async () => {
  const body = makeCompleteJson('EfGh5678', 94.5);
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
};
storage.jobsById[jobId2].nextPollAt = Date.now() - 1;
for (const fn of listeners.alarmsOnAlarm) {
  await fn({ name: 'chess-lichess-job-tick' });
}
await flushMicrotasks();

assertEqual(storage.jobsById[jobId2].status, 'completed', 'multi-tab job completes');
assert(!tabs.has(pasteTab2), 'closes initial /paste tab in multi-tab workflow');
assert(!tabs.has(replacedTab2), 'closes replaced game analysis tab in multi-tab workflow');
assert(tabs.has(100), 'pre-existing user tab still untouched');

// --- Scenario 4: User visits owned tab -> MUST remain open ---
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
for (const fn of listeners.tabsOnActivated) {
  await fn({ tabId: visitedTab3 });
}
tabs.get(visitedTab3).url = 'https://lichess.org/IjKl9012';
for (const fn of listeners.tabsOnUpdated) {
  await fn(visitedTab3, { url: 'https://lichess.org/IjKl9012', status: 'complete' }, tabs.get(visitedTab3));
}
fetchHandler = async () => {
  const body = makeCompleteJson('IjKl9012', 91.0);
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
};
storage.jobsById[jobId3].nextPollAt = Date.now() - 1;
for (const fn of listeners.alarmsOnAlarm) {
  await fn({ name: 'chess-lichess-job-tick' });
}
await flushMicrotasks();

assertEqual(storage.jobsById[jobId3].status, 'completed', 'visited tab job completes');
assert(tabs.has(visitedTab3), 'user-visited tab remains open');

// --- Scenario 8: Service worker suspension/recovery sweeps leftover completed tab ---
const leftoverTab = 777;
const leftoverJobId = 'job-sw-recover';
tabs.set(leftoverTab, { id: leftoverTab, windowId: 1, url: 'https://lichess.org/Recover1', active: false, status: 'complete' });
storage.jobsById[leftoverJobId] = {
  jobId: leftoverJobId,
  status: 'completed',
  tabId: leftoverTab,
  ownedTabIds: [leftoverTab],
  updatedAt: Date.now() - 5000,
  result: { players: { white: { name: 'A' }, black: { name: 'B' } } },
};
storage.ownedTabs[String(leftoverTab)] = { jobId: leftoverJobId, createdAt: Date.now() - 10_000, userVisited: false, role: 'paste' };
storage.tabToJobId[String(leftoverTab)] = leftoverJobId;

for (const fn of listeners.alarmsOnAlarm) {
  await fn({ name: 'chess-lichess-job-tick' });
}
await flushMicrotasks();

assert(!tabs.has(leftoverTab), 'SW recovery alarm cleans up leftover unvisited completed tab');
assert(!storage.ownedTabs[String(leftoverTab)], 'cleans up ownedTabs entry after sweep');

// --- Scenario 9: Timeout when analysis never completes -> error, never silent completion ---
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
// Simulate partial progress & expired timeout (> 4 minutes).
storage.jobsById[jobId4].analysisStartedAt = Date.now() - 300_000;
storage.jobsById[jobId4].nextPollAt = Date.now() - 1;
storage.jobsById[jobId4].partialProgress = { evaluatedCount: 4, movesCount: 7 };
for (const fn of listeners.alarmsOnAlarm) {
  await fn({ name: 'chess-lichess-job-tick' });
}
await flushMicrotasks();

assertEqual(storage.jobsById[jobId4].status, 'error', 'timeout marks job error (never silently completed)');
assert(storage.jobsById[jobId4].error.includes('4/7 moves evaluated'), 'timeout error includes partial progress context');
const stateAfterTimeout = await sendMsg({ type: 'GET_STATE' });
assertEqual(stateAfterTimeout.latestJob.result, null, 'timeout exposes null result to UI');

// --- Scenario: CAPTCHA notifies without stealing focus ---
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

print(`\nBG LIFECYCLE PASS — assertions passed: ${passed}, failed: ${failed}`);
if (failed > 0) throw new Error(`${failed} failed`);
