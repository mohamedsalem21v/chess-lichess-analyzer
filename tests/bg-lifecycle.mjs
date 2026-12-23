// Behavioral MV3 service worker lifecycle test using mocked chrome.* & fetch APIs.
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
const listeners = {
  runtimeOnMessage: [],
  tabsOnUpdated: [],
  tabsOnRemoved: [],
  tabsOnActivated: [],
  tabsOnCreated: [],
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
        const out = {};
        for (const k of keys) {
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
    sendMessage: async () => {},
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

function makeSamplePgn(id = '999') {
  return `[Event "Live"]\n[Site "https://www.chess.com/game/live/${id}"]\n[White "Alice"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n`;
}

// Load background.js AFTER mocks are installed.
await import('../background.js');

// --- Scenario 1: Full silent background analysis + pre-existing tab untouched + auto-close ---
const startRes = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '999',
  sourceUrl: 'https://www.chess.com/game/live/999',
  pgn: makeSamplePgn('999'),
  userColor: 'white',
  players: { white: 'Alice', black: 'Bob' },
}, tabs.get(10));

assert(startRes.ok && startRes.job, 'START_ANALYSIS succeeds');
const jobId1 = startRes.job.jobId;
assertEqual(calls.tabsCreate[0].url, 'https://lichess.org/paste', 'opens lichess.org/paste');
assertEqual(calls.tabsCreate[0].active, false, 'opens background tab with active: false');
assertEqual(calls.tabsCreate[0].windowId, 1, 'opens in same window behind Chess.com');

const ownedTabId1 = startRes.job.tabId;
assertEqual(ownedTabId1, 200, 'tracks owned tab id');
assert(calls.alarmsCreate.length > 0, 'schedules MV3 backup alarm');

// Pre-existing user Lichess tab asks -> strictly IDLE!
const userCheck = await sendMsg({ type: 'LICHESS_CHECK_TAB', url: 'https://lichess.org/OldGame1' }, tabs.get(100));
assertEqual(userCheck.action, 'IDLE', 'pre-existing user Lichess tab receives IDLE');

// Owned tab asks -> SUBMIT_PASTE once!
const ownCheck1 = await sendMsg({ type: 'LICHESS_CHECK_TAB', url: 'https://lichess.org/paste' }, tabs.get(ownedTabId1));
assertEqual(ownCheck1.action, 'SUBMIT_PASTE', 'owned paste tab receives SUBMIT_PASTE');
const ownCheck2 = await sendMsg({ type: 'LICHESS_CHECK_TAB', url: 'https://lichess.org/paste' }, tabs.get(ownedTabId1));
assertEqual(ownCheck2.action, 'WAIT', 'second check does not double-submit');

await sendMsg({ type: 'LICHESS_PASTE_SUBMITTED', jobId: jobId1 }, tabs.get(ownedTabId1));

// Redirect to imported game URL.
tabs.get(ownedTabId1).url = 'https://lichess.org/AbCd1234';
tabs.get(ownedTabId1).status = 'complete';
for (const fn of listeners.tabsOnUpdated) {
  await fn(ownedTabId1, { url: 'https://lichess.org/AbCd1234', status: 'complete' }, tabs.get(ownedTabId1));
}

// Verify API polling runs when MV3 alarm wakes the worker up.
fetchHandler = async (url) => {
  if (url.includes('/api/game/export/AbCd1234')) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: 'AbCd1234',
        status: 'mate',
        winner: 'white',
        moves: 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7',
        players: {
          white: { user: { name: 'Alice' }, analysis: { inaccuracy: 0, mistake: 0, blunder: 0, acpl: 10, accuracy: 97.1 } },
          black: { user: { name: 'Bob' }, analysis: { inaccuracy: 0, mistake: 0, blunder: 1, acpl: 120, accuracy: 55.0 } },
        },
        analysis: [{ eval: 20 }, { eval: 25 }, { eval: 0 }, { eval: 5 }, { eval: -5 }, { mate: 1, judgment: { name: 'Blunder', comment: 'Blunder. g6 was best.' } }, { mate: 0 }],
      }),
    };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
};

async function flushMicrotasks(turns = 120) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

// Simulate alarm wake-up with nextPollAt expired.
storage.jobsById[jobId1].nextPollAt = Date.now() - 1;
for (const fn of listeners.alarmsOnAlarm) {
  await fn({ name: 'chess-lichess-job-tick' });
}
await flushMicrotasks();

assertEqual(storage.jobsById[jobId1].status, 'completed', 'alarm tick completes job');
assertEqual(storage.jobsById[jobId1].result.players.white.accuracy, 97.1, 'preserves server accuracy');
assert(calls.tabsRemove.includes(200), `auto-closes owned temporary tab after completion (removed=${JSON.stringify(calls.tabsRemove)}, tabId=${storage.jobsById[jobId1].tabId}, owned=${JSON.stringify(storage.ownedTabs)})`);
assert(!calls.tabsRemove.includes(100), 'NEVER closes pre-existing user Lichess tab');
assert(tabs.has(100), 'pre-existing user Lichess tab remains open');
assert(!tabs.has(200), 'temporary tab is removed');
assert(calls.tabSendMessage.some((c) => c.id === 200 && c.msg.type === 'STOP_MONITORING'), 'sends STOP_MONITORING before closing');
assert(calls.alarmsClear.length > 0, 'clears backup alarm when idle');

// Ensure no active: true update was ever called during silent background flow.
assert(
  !calls.tabsUpdate.some((u) => u.patch && u.patch.active === true),
  'never activates/switches tab during normal background operation'
);

// --- Scenario 2: CAPTCHA / challenge notifies without stealing focus ---
const startRes2 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '1000',
  sourceUrl: 'https://www.chess.com/game/live/1000',
  pgn: makeSamplePgn('1000'),
  userColor: 'white',
}, tabs.get(10));
const jobId2 = startRes2.job.jobId;
const ownedTabId2 = startRes2.job.tabId;

await sendMsg({
  type: 'LICHESS_PASTE_NEEDS_USER',
  jobId: jobId2,
  reason: 'challenge',
  message: 'Please verify you are human.',
}, tabs.get(ownedTabId2));

assertEqual(storage.jobsById[jobId2].status, 'challenge', 'challenge status recorded');
assert(calls.notifCreate.some((n) => n.id === `job-attn:${jobId2}`), 'notification shown for challenge');
assert(
  !calls.tabsUpdate.some((u) => u.id === ownedTabId2 && u.patch?.active === true),
  'does NOT steal tab focus on challenge'
);
assert(tabs.has(ownedTabId2), 'keeps challenge tab open for user verification');

// --- Scenario 3: User visits owned tab -> auto-close MUST leave it open ---
const startRes3 = await sendMsg({
  type: 'START_ANALYSIS',
  sourceGameId: '1001',
  sourceUrl: 'https://www.chess.com/game/live/1001',
  pgn: makeSamplePgn('1001'),
  userColor: 'white',
}, tabs.get(10));
const jobId3 = startRes3.job.jobId;
const ownedTabId3 = startRes3.job.tabId;

// User manually clicks into tab 202.
tabs.get(ownedTabId3).active = true;
for (const fn of listeners.tabsOnActivated) {
  await fn({ tabId: ownedTabId3 });
}
tabs.get(ownedTabId3).url = 'https://lichess.org/AbCd1234';
for (const fn of listeners.tabsOnUpdated) {
  await fn(ownedTabId3, { url: 'https://lichess.org/AbCd1234', status: 'complete' }, tabs.get(ownedTabId3));
}
storage.jobsById[jobId3].nextPollAt = Date.now() - 1;
for (const fn of listeners.alarmsOnAlarm) {
  await fn({ name: 'chess-lichess-job-tick' });
}
await flushMicrotasks();

assertEqual(storage.jobsById[jobId3].status, 'completed', 'visited job completes');
assert(!calls.tabsRemove.includes(ownedTabId3), 'does NOT close tab user switched to');
assert(tabs.has(ownedTabId3), 'visited tab remains open');

print(`\nBG LIFECYCLE PASS — assertions passed: ${passed}, failed: ${failed}`);
if (failed > 0) throw new Error(`${failed} failed`);
