// Zero-dependency ES module test suite (compatible with both `gjs -m` and `node`).

import {
  buildPgn,
  detectUserColor,
  extractChessComGameId,
  extractLichessGameId,
  extractPgnMoves,
  hashString,
  isLikelySan,
  normalizeResult,
  parsePgnHeaders,
  parsePgnMovetext,
  sanitizePgn,
  validatePgn,
} from '../shared/pgn-utils.js';

import {
  compareAnalysisSnapshots,
  cpToWinPercent,
  evaluateAnnotatedPgnCompletion,
  evaluateLichessAnalysisCompletion,
  formatEval,
  formatSummaryText,
  isLichessAnalysisComplete,
  parseLichessAnnotatedPgn,
  parseLichessGameJson,
  winDropToAccuracy,
} from '../shared/analysis-parser.js';

import {
  TIMING,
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
} from '../shared/tab-lifecycle.js';

let passed = 0;
let failed = 0;

function assert(cond, message) {
  if (!cond) {
    failed += 1;
    throw new Error(`FAIL: ${message}`);
  }
  passed += 1;
}

function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    failed += 1;
    throw new Error(`FAIL: ${message}\n  expected: ${e}\n  actual:   ${a}`);
  }
  passed += 1;
}

function run(name, fn) {
  try {
    fn();
    print(`PASS  ${name}`);
  } catch (err) {
    print(`FAIL  ${name}: ${err.message}`);
  }
}

// Compatibility shims when executed in Node or GJS.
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

// --- pgn-utils tests ---

run('parsePgnHeaders parses tags and unescapes quotes', () => {
  const pgn = '[Event "Live \\"Blitz\\""]\n[White "Alice"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 1-0';
  const h = parsePgnHeaders(pgn);
  assertEqual(h.Event, 'Live "Blitz"', 'unescaped Event');
  assertEqual(h.White, 'Alice', 'White');
  assertEqual(h.Black, 'Bob', 'Black');
  assertEqual(h.Result, '1-0', 'Result');
});

run('parsePgnMovetext strips comments, nested variations, clocks, NAGs', () => {
  const pgn = `
    [Event "Test"]
    [Result "1-0"]

    1. e4 {[%clk 0:05:00]} e5 (1... c5 {Sicilian (sharp)} 2. Nf3) 2. Nf3 $1 Nc6 3. 0-0 Nf6 4. Bb5+!? a6 1-0
  `;
  const parsed = parsePgnMovetext(pgn);
  assertEqual(parsed.moves, ['e4', 'e5', 'Nf3', 'Nc6', 'O-O', 'Nf6', 'Bb5+', 'a6'], 'clean mainline moves');
  assertEqual(parsed.result, '1-0', 'result');
});

run('buildPgn and validatePgn round-trip cleanly', () => {
  const pgn = buildPgn({
    headers: { White: 'Player1', Black: 'Player2', WhiteElo: 1450 },
    moves: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'],
    result: '1-0',
  });
  const v = validatePgn(pgn);
  assert(v.ok, 'valid PGN');
  assertEqual(v.moves.length, 7, 'move count');
  assertEqual(v.result, '1-0', 'result');
  assert(pgn.includes('[WhiteElo "1450"]'), 'WhiteElo header present');
});

run('validatePgn rejects empty or 1-ply games', () => {
  assert(!validatePgn('').ok, 'empty rejected');
  assert(!validatePgn('1. e4 *').ok, '1-ply rejected');
  assert(validatePgn('1. e4 e5').ok, '2-ply accepted');
});

run('sanitizePgn appends missing result', () => {
  const raw = '[White "A"]\n[Black "B"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4#';
  const clean = sanitizePgn(raw);
  assert(clean.trim().endsWith('0-1'), 'trailing result appended');
});

run('extractChessComGameId handles all URL variants', () => {
  assertEqual(
    extractChessComGameId('https://www.chess.com/game/live/123456789?tab=review'),
    { gameId: '123456789', gameType: 'live' },
    'live game'
  );
  assertEqual(
    extractChessComGameId('https://www.chess.com/analysis/game/daily/987654321#move'),
    { gameId: '987654321', gameType: 'daily' },
    'analysis daily'
  );
  assertEqual(
    extractChessComGameId('https://www.chess.com/game/112233'),
    { gameId: '112233', gameType: 'game' },
    'plain game'
  );
  assertEqual(extractChessComGameId('https://www.chess.com/home'), null, 'non-game returns null');
});

run('extractLichessGameId accepts game URLs and rejects reserved routes', () => {
  assertEqual(extractLichessGameId('https://lichess.org/AbCd1234'), 'AbCd1234', '8-char id');
  assertEqual(extractLichessGameId('https://lichess.org/AbCd1234EfGh'), 'AbCd1234', '12-char id');
  assertEqual(extractLichessGameId('https://lichess.org/AbCd1234/black#22'), 'AbCd1234', 'side+hash');
  assertEqual(extractLichessGameId('https://lichess.org/AbCd1234/analysis'), 'AbCd1234', 'analysis suffix');
  assertEqual(extractLichessGameId('https://lichess.org/game/AbCd1234'), 'AbCd1234', '/game/ prefix');
  assertEqual(extractLichessGameId('https://lichess.org/import/AbCd1234'), 'AbCd1234', '/import/ prefix');
  assertEqual(extractLichessGameId('https://lichess.org/paste'), null, 'reject /paste');
  assertEqual(extractLichessGameId('https://lichess.org/training'), null, 'reject /training');
  assertEqual(extractLichessGameId('https://lichess.org/analysis'), null, 'reject /analysis');
  assertEqual(extractLichessGameId('https://lichess.org/login'), null, 'reject /login');
  assertEqual(extractLichessGameId('https://example.com/AbCd1234'), null, 'reject other host');
});

run('DOM advice-summary parser patterns match current Lichess layout', () => {
  const sampleWhite = 'mohamedsalem88v 2Inaccuracies 3Mistakes 5Blunders 79Average centipawn loss 64% Accuracy 89% Opening 80% Middlegame 56% Endgame';
  const sampleBlack = 'bhuts16 4 Inaccuracies 3 Mistakes 7 Blunders 94 Average centipawn loss 73% Accuracy 85% Opening 62% Middlegame 67% Endgame';
  const pick = (text, re) => {
    const m = text.match(re);
    return m ? Number(m[1]) : null;
  };
  assertEqual(pick(sampleWhite, /(\d+)\s*Inaccurac/i), 2, 'white inaccuracies (no space)');
  assertEqual(pick(sampleWhite, /(\d+)\s*Mistake/i), 3, 'white mistakes');
  assertEqual(pick(sampleWhite, /(\d+)\s*Blunder/i), 5, 'white blunders');
  assertEqual(pick(sampleWhite, /(\d+)\s*Average centipawn loss/i), 79, 'white acpl');
  assertEqual(pick(sampleWhite, /(\d+(?:\.\d+)?)\s*%\s*Accuracy/i), 64, 'white accuracy');
  assertEqual(pick(sampleWhite, /(\d+(?:\.\d+)?)\s*%\s*Opening/i), 89, 'white opening');
  assertEqual(pick(sampleWhite, /(\d+(?:\.\d+)?)\s*%\s*Middlegame/i), 80, 'white middlegame');
  assertEqual(pick(sampleWhite, /(\d+(?:\.\d+)?)\s*%\s*Endgame/i), 56, 'white endgame');

  assertEqual(pick(sampleBlack, /(\d+)\s*Inaccurac/i), 4, 'black inaccuracies');
  assertEqual(pick(sampleBlack, /(\d+)\s*Blunder/i), 7, 'black blunders');
  assertEqual(pick(sampleBlack, /(\d+)\s*Average centipawn loss/i), 94, 'black acpl');
  assertEqual(pick(sampleBlack, /(\d+(?:\.\d+)?)\s*%\s*Accuracy/i), 73, 'black accuracy');
  assertEqual(pick(sampleBlack, /(\d+(?:\.\d+)?)\s*%\s*Endgame/i), 67, 'black endgame');
});

run('normalizeResult, detectUserColor, hashString', () => {
  assertEqual(normalizeResult('White won by checkmate'), '1-0', 'white won');
  assertEqual(normalizeResult('Game drawn by repetition'), '1/2-1/2', 'draw');
  assertEqual(normalizeResult('½-½'), '1/2-1/2', 'unicode draw');
  assertEqual(detectUserColor('Alice', 'Bob', 'bob'), 'black', 'case-insensitive black');
  assertEqual(detectUserColor('Alice', 'Bob', 'charlie'), null, 'unmatched');
  assertEqual(hashString('abc'), hashString('abc'), 'deterministic hash');
  assert(hashString('abc') !== hashString('abd'), 'distinct hashes');
});

// --- analysis-parser tests ---

run('win% and accuracy formulas match Lichess constants', () => {
  const even = cpToWinPercent(0);
  assert(Math.abs(even - 50) < 0.01, `0cp should be 50%, got ${even}`);
  assert(cpToWinPercent(300) > 70 && cpToWinPercent(300) < 80, '300cp reasonable');
  const perfect = winDropToAccuracy(60, 60);
  assert(perfect >= 99.9 && perfect <= 100, `0 drop should be 100%, got ${perfect}`);
  const blunderAcc = winDropToAccuracy(65, 25);
  assert(blunderAcc < 20, `40% drop should be low accuracy, got ${blunderAcc}`);
});

run('formatEval formats cp and mate scores cleanly', () => {
  assertEqual(formatEval(0, null), '0.0', 'zero');
  assertEqual(formatEval(145, null), '+1.5', 'positive');
  assertEqual(formatEval(-230, null), '-2.3', 'negative');
  assertEqual(formatEval(null, 3), 'M3', 'mate for white');
  assertEqual(formatEval(null, -2), '-M2', 'mate for black');
});

run('parseLichessGameJson preserves official server metrics and key moments', () => {
  const sampleJson = {
    id: 'XyZ12345',
    status: 'mate',
    winner: 'white',
    speed: 'blitz',
    opening: { eco: 'C20', name: 'King\'s Pawn Game: Wayward Queen Attack' },
    players: {
      white: {
        user: { name: 'Alice' },
        rating: 1520,
        analysis: { inaccuracy: 0, mistake: 0, blunder: 0, acpl: 12, accuracy: 96.4 },
      },
      black: {
        user: { name: 'Bob' },
        rating: 1495,
        analysis: { inaccuracy: 1, mistake: 0, blunder: 1, acpl: 142, accuracy: 54.2 },
      },
    },
    moves: 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7',
    analysis: [
      { eval: 20 },
      { eval: 25 },
      { eval: 0 },
      { eval: 5 },
      { eval: -5 },
      {
        mate: 1,
        best: 'g7g6',
        variation: 'g6 Qf3 Nf6',
        judgment: { name: 'Blunder', comment: 'Blunder. g6 was best.' },
      },
      { mate: 0 },
    ],
  };

  assert(isLichessAnalysisComplete(sampleJson), 'detected complete');
  const res = parseLichessGameJson(sampleJson);
  assertEqual(res.metricsSource, 'lichess', 'uses official server stats');
  assertEqual(res.players.white.accuracy, 96.4, 'white accuracy');
  assertEqual(res.players.black.blunder, 1, 'black blunder count');
  assertEqual(res.keyMoments.length, 1, 'one key moment');
  assertEqual(res.keyMoments[0].san, 'Nf6', 'blunder move');
  assertEqual(res.keyMoments[0].bestSan, 'g6', 'best SAN extracted from variation');
  assertEqual(res.keyMoments[0].displayEval, 'M1', 'mate eval display');
  assertEqual(res.result, '1-0', 'result from winner');

  const summary = formatSummaryText(res, 'white');
  assert(summary.includes('96.4%'), 'summary contains white accuracy');
  assert(summary.includes('https://lichess.org/XyZ12345'), 'summary contains Lichess link');
  assert(summary.includes('Best: g6'), 'summary contains best move');
});

run('parseLichessAnnotatedPgn parses inline [%eval], NAGs, and variations', () => {
  const pgn = `
[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]
[ECO "C20"]
[Opening "King's Pawn Game"]

1. e4 { [%eval 0.20] [%clk 0:05:00] } 1... e5 { [%eval 0.25] }
2. Qh5 { [%eval -0.10] } 2... Nc6 { [%eval 0.05] }
3. Bc4 { [%eval -0.05] } 3... Nf6?? { [%eval #1] Blunder. g6 was best. } (3... g6 4. Qf3)
4. Qxf7# { [%eval #0] } 1-0
`;
  const parsed = parseLichessAnnotatedPgn(pgn, { lichessGameId: 'Ab12Cd34' });
  assert(parsed !== null && parsed.hasAnalysis, 'parsed PGN has analysis');
  assertEqual(parsed.lichessGameId, 'Ab12Cd34', 'meta game id');
  assertEqual(parsed.metricsSource, 'computed_from_evals', 'derived metrics label');
  assertEqual(parsed.players.black.blunder, 1, 'detected black blunder');
  assertEqual(parsed.keyMoments[0].bestSan, 'g6', 'bestSan from comment/variation');
  assert(parsed.players.white.accuracy > parsed.players.black.accuracy, 'white higher accuracy than black');
});

// --- tab-lifecycle tests ---

run('canTransitionJobStatus enforces monotonic forward state machine', () => {
  assert(canTransitionJobStatus('opening_paste', 'submitting'), 'opening -> submitting');
  assert(canTransitionJobStatus('submitting', 'waiting_redirect'), 'submitting -> waiting');
  assert(canTransitionJobStatus('waiting_redirect', 'analyzing'), 'waiting -> analyzing');
  assert(canTransitionJobStatus('analyzing', 'completed'), 'analyzing -> completed');
  assert(!canTransitionJobStatus('analyzing', 'waiting_redirect'), 'no regress analyzing -> waiting');
  assert(!canTransitionJobStatus('analyzing', 'opening_paste'), 'no regress analyzing -> opening');
  assert(!canTransitionJobStatus('completed', 'analyzing'), 'completed is terminal');
  assert(!canTransitionJobStatus('completed', 'error'), 'completed cannot become error');
  assert(!canTransitionJobStatus('cancelled', 'analyzing'), 'cancelled is terminal');
  assert(canTransitionJobStatus('challenge', 'analyzing'), 'challenge resumes on game redirect');
  assert(canTransitionJobStatus('needs_login', 'analyzing'), 'needs_login resumes on game redirect');
  assert(!canTransitionJobStatus('error', 'waiting_redirect'), 'error cannot regress to waiting');
  assert(canTransitionJobStatus('error', 'analyzing'), 'error can recover if owned tab yields game');
});

run('classifyLichessTabUrl detects paste, game, login, challenge, network error, unexpected', () => {
  assertEqual(classifyLichessTabUrl('https://lichess.org/paste'), { kind: 'paste', gameId: null }, 'paste');
  assertEqual(classifyLichessTabUrl('https://lichess.org/import'), { kind: 'import', gameId: null }, 'import');
  assertEqual(classifyLichessTabUrl('https://lichess.org/AbCd1234/black'), { kind: 'game', gameId: 'AbCd1234' }, 'game');
  assertEqual(classifyLichessTabUrl('https://lichess.org/AbCd1234EfGh'), { kind: 'game', gameId: 'AbCd1234' }, '12-char game');
  assertEqual(classifyLichessTabUrl('https://lichess.org/login?referrer=/paste'), { kind: 'login', gameId: null }, 'login');
  assertEqual(classifyLichessTabUrl('https://lichess.org/verify'), { kind: 'challenge', gameId: null }, 'verify challenge');
  assertEqual(classifyLichessTabUrl('chrome-error://chromewebdata/'), { kind: 'network_error', gameId: null }, 'network error');
  assertEqual(classifyLichessTabUrl('https://lichess.org/'), { kind: 'unexpected', gameId: null }, 'home redirect unexpected');
  assertEqual(classifyLichessTabUrl('https://example.com/other'), { kind: 'unexpected', gameId: null }, 'external unexpected');
});

run('canSafelyCloseTab protects pre-existing, active, visited, and user-action tabs', () => {
  const baseJob = { jobId: 'j1', tabId: 42, status: 'completed', lichessGameId: 'AbCd1234' };
  const owned = { jobId: 'j1', userVisited: false };
  const bgTab = { id: 42, active: false };
  const fgTab = { id: 42, active: true };

  // Safe auto-close on completed background owned tab.
  assert(
    canSafelyCloseTab({ tabId: 42, job: baseJob, ownedEntry: owned, tabInfo: bgTab, settings: { autoCloseTab: true }, reason: 'completed' }),
    'closes owned unvisited inactive tab on completed'
  );
  // Respects autoCloseTab: false.
  assert(
    !canSafelyCloseTab({ tabId: 42, job: baseJob, ownedEntry: owned, tabInfo: bgTab, settings: { autoCloseTab: false }, reason: 'completed' }),
    'keeps tab open when autoCloseTab is false'
  );
  // Never closes pre-existing / unowned tab.
  assert(
    !canSafelyCloseTab({ tabId: 42, job: baseJob, ownedEntry: null, tabInfo: bgTab, settings: { autoCloseTab: true }, reason: 'completed' }),
    'never closes unowned tab'
  );
  assert(
    !canSafelyCloseTab({ tabId: 42, job: baseJob, ownedEntry: { jobId: 'other', userVisited: false }, tabInfo: bgTab, settings: { autoCloseTab: true }, reason: 'completed' }),
    'never closes tab owned by different job'
  );
  // Never closes tab the user switched to or is actively viewing.
  assert(
    !canSafelyCloseTab({ tabId: 42, job: baseJob, ownedEntry: { jobId: 'j1', userVisited: true }, tabInfo: bgTab, settings: { autoCloseTab: true }, reason: 'completed' }),
    'never closes visited tab'
  );
  assert(
    !canSafelyCloseTab({ tabId: 42, job: baseJob, ownedEntry: owned, tabInfo: fgTab, settings: { autoCloseTab: true }, reason: 'completed' }),
    'never closes currently active tab'
  );
  // Never closes tabs awaiting user action or local board.
  assert(
    !canSafelyCloseTab({ tabId: 42, job: { ...baseJob, status: 'challenge' }, ownedEntry: owned, tabInfo: bgTab, settings: { autoCloseTab: true }, reason: 'superseded' }),
    'never closes challenge tab via superseded without cancelling first'
  );
  assert(
    !canSafelyCloseTab({ tabId: 42, job: { ...baseJob, status: 'needs_login' }, ownedEntry: owned, tabInfo: bgTab, settings: { autoCloseTab: true }, reason: 'completed' }),
    'never closes login tab'
  );
  assert(
    !canSafelyCloseTab({ tabId: 42, job: { ...baseJob, status: 'completed_local' }, ownedEntry: owned, tabInfo: bgTab, settings: { autoCloseTab: true }, reason: 'completed' }),
    'never closes local board tab'
  );
  // Cleans up cancelled or pre-redirect errors safely.
  assert(
    canSafelyCloseTab({ tabId: 42, job: { ...baseJob, status: 'cancelled' }, ownedEntry: owned, tabInfo: bgTab, settings: { autoCloseTab: false }, reason: 'cancelled' }),
    'cleans up cancelled unvisited owned tab'
  );
  assert(
    canSafelyCloseTab({ tabId: 42, job: { ...baseJob, status: 'error', lichessGameId: null }, ownedEntry: owned, tabInfo: bgTab, settings: { autoCloseTab: true }, reason: 'pre_redirect_error' }),
    'cleans up unvisited pre-redirect error tab'
  );
  assert(
    !canSafelyCloseTab({ tabId: 42, job: { ...baseJob, status: 'error', lichessGameId: 'AbCd1234' }, ownedEntry: owned, tabInfo: bgTab, settings: { autoCloseTab: true }, reason: 'pre_redirect_error' }),
    'does not treat post-redirect error as pre_redirect_error'
  );
});

run('getPollDelayMs, shouldFinalizeWithDomFallback, isJobTimedOut, shouldNotifyUser', () => {
  assert(getPollDelayMs(1) < getPollDelayMs(12), 'backoff increases with attempts');
  assertEqual(getPollDelayMs(2, { rateLimited: true }), TIMING.RATE_LIMIT_DELAY_MS, '429 backoff');
  assertEqual(getPollDelayMs(10, { hasDomSummary: true }), 6000, 'moderate retry while awaiting API');
  assertEqual(getPollDelayMs(10, { nearComplete: true }), TIMING.STABILITY_POLL_DELAY_MS, 'stability poll delay while confirming');
  assertEqual(getPollDelayMs(10, { confirmingStability: true }), TIMING.STABILITY_POLL_DELAY_MS, 'stability poll delay for complete candidates');

  const now = 1_000_000;
  const fullDom = { white: { acpl: 25, accuracy: 86 }, black: { acpl: 42, accuracy: 78 } };
  const oneSideDom = { white: { acpl: 25, accuracy: 86 }, black: null };

  assert(!isDomSummaryComplete(oneSideDom), 'one-side DOM summary is incomplete');
  assert(isDomSummaryComplete(fullDom), 'both-side DOM summary with acpl+accuracy is complete');

  // Cannot finalize early (12s is no longer enough), cannot finalize while analyzing,
  // cannot finalize if one side missing or unstable.
  assert(
    !shouldFinalizeWithDomFallback({
      pendingDomSummary: fullDom,
      domAnalysisInProgress: false,
      domSummaryCapturedAt: now - 12_000,
      domSummaryStableSince: now - 12_000,
      domSummaryStableCount: 3,
      domApiRetries: 6,
    }, now),
    'does not finalize before extended DOM_API_GRACE_MS'
  );
  assert(
    !shouldFinalizeWithDomFallback({
      pendingDomSummary: fullDom,
      domAnalysisInProgress: true,
      domSummaryCapturedAt: now - TIMING.DOM_API_GRACE_MS - 1000,
      domSummaryStableSince: now - TIMING.COMPLETION_GRACE_MS - 1000,
      domSummaryStableCount: 5,
      domApiRetries: 10,
    }, now),
    'never finalizes while DOM shows analysis in progress'
  );
  assert(
    !shouldFinalizeWithDomFallback({
      pendingDomSummary: oneSideDom,
      domAnalysisInProgress: false,
      domSummaryCapturedAt: now - TIMING.DOM_API_GRACE_MS - 1000,
      domSummaryStableSince: now - TIMING.COMPLETION_GRACE_MS - 1000,
      domSummaryStableCount: 5,
      domApiRetries: 10,
    }, now),
    'never finalizes when one side is missing'
  );
  assert(
    shouldFinalizeWithDomFallback({
      pendingDomSummary: fullDom,
      domAnalysisInProgress: false,
      domSummaryCapturedAt: now - TIMING.DOM_API_GRACE_MS,
      domSummaryStableSince: now - TIMING.COMPLETION_GRACE_MS,
      domSummaryStableCount: TIMING.MIN_STABLE_CONFIRMATIONS,
      domApiRetries: TIMING.MAX_DOM_API_RETRIES,
    }, now),
    'finalizes fallback only after grace, retries, complete both sides, no progress flag, and stability'
  );

  // Near-complete / PGN stability check (default requires 3 confirmations for strict, 4 for fallback).
  assert(!shouldAcceptStableCandidate({ signature: 'a', confirmations: 2, firstSeenAt: now - 30_000 }, now), 'strict needs >=3 confirmations');
  assert(!shouldAcceptStableCandidate({ signature: 'a', confirmations: 3, firstSeenAt: now - 5_000 }, now), 'strict needs >=20s grace window');
  assert(shouldAcceptStableCandidate({ signature: 'a', confirmations: 3, firstSeenAt: now - TIMING.COMPLETION_GRACE_MS }, now), 'accepts stable candidate after 3 confirmations + 20s grace');
  assert(!shouldAcceptStableCandidate({ signature: 'a', confirmations: 3, firstSeenAt: now - TIMING.NEAR_COMPLETE_GRACE_MS }, now, TIMING.NEAR_COMPLETE_GRACE_MS, TIMING.NEAR_COMPLETE_CONFIRMATIONS), 'near-complete needs >=4 confirmations');
  assert(shouldAcceptStableCandidate({ signature: 'a', confirmations: 4, firstSeenAt: now - TIMING.NEAR_COMPLETE_GRACE_MS }, now, TIMING.NEAR_COMPLETE_GRACE_MS, TIMING.NEAR_COMPLETE_CONFIRMATIONS), 'near-complete accepts after 4 confirmations + 30s');

  assertEqual(isJobTimedOut({ status: 'waiting_redirect', submittedAt: now - 1000 }, now), null, 'redirect not timed out');
  assert(isJobTimedOut({ status: 'waiting_redirect', submittedAt: now - TIMING.REDIRECT_TIMEOUT_MS - 1 }, now)?.timedOut, 'redirect timed out');
  assert(isJobTimedOut({ status: 'analyzing', analysisStartedAt: now - TIMING.ANALYSIS_TIMEOUT_MS - 1 }, now)?.timedOut, 'analysis timed out');
  assertEqual(isJobTimedOut({ status: 'completed', createdAt: 0 }, now), null, 'completed never times out');

  assert(shouldNotifyUser({ notifiedStatus: null }, 'challenge'), 'notifies on challenge');
  assert(!shouldNotifyUser({ notifiedStatus: 'challenge' }, 'challenge'), 'dedupes same challenge notification');
  assert(shouldNotifyUser({ notifiedStatus: 'needs_login' }, 'challenge'), 'notifies on status change');
  assert(!shouldNotifyUser({ notifiedStatus: null }, 'analyzing'), 'never notifies on normal analyzing state');
});

run('evaluateLichessAnalysisCompletion rejects partial, gapped, and single-side JSON responses', () => {
  const fullMoves = 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Bc5 c3 d6'; // 10 plies
  const fullStats = { inaccuracy: 0, mistake: 0, blunder: 0, acpl: 15, accuracy: 95.2 };
  const fullAnalysis = Array.from({ length: 10 }, (_, idx) => ({ eval: idx * 5 }));

  // Partial Fishnet chunk: only 4 of 10 moves evaluated, even with stats present!
  const partialJson = {
    moves: fullMoves,
    players: { white: { analysis: fullStats }, black: { analysis: fullStats } },
    analysis: fullAnalysis.slice(0, 4),
  };
  const partialEval = evaluateLichessAnalysisCompletion(partialJson);
  assert(!partialEval.complete && !partialEval.nearComplete, 'rejects partial 4/10 evals');
  assert(partialEval.hasAnyAnalysis, 'reports hasAnyAnalysis for progress UI');
  assertEqual(partialEval.evaluatedCount, 4, 'counts evaluated plies');

  // Interior gap (null or empty object inside analysis array).
  const gapped = [...fullAnalysis];
  gapped[3] = {};
  gapped[4] = null;
  const gappedEval = evaluateLichessAnalysisCompletion({
    moves: fullMoves,
    players: { white: { analysis: fullStats }, black: { analysis: fullStats } },
    analysis: gapped,
  });
  assert(!gappedEval.complete && !gappedEval.nearComplete, 'rejects analysis with interior gaps');
  assertEqual(gappedEval.missingInteriorCount, 2, 'counts interior gaps accurately');

  // Only White stats present.
  const oneSideEval = evaluateLichessAnalysisCompletion({
    moves: fullMoves,
    players: { white: { analysis: fullStats }, black: {} },
    analysis: fullAnalysis,
  });
  assert(!oneSideEval.complete && !oneSideEval.nearComplete, 'rejects single-side summary stats');

  // Strict complete (9 of 10 plies for terminal move omission, zero interior gaps, both accuracy+stats).
  const nineEval = evaluateLichessAnalysisCompletion({
    moves: fullMoves,
    players: { white: { analysis: fullStats }, black: { analysis: fullStats } },
    analysis: fullAnalysis.slice(0, 9),
  });
  assert(nineEval.complete, 'accepts complete 9/10 coverage with both player accuracy and zero interior gaps');

  // Full 10 of 10 plies without accuracy -> nearComplete (requires stability grace).
  const noAccStats = { inaccuracy: 0, mistake: 0, blunder: 0, acpl: 15 };
  const noAccEval = evaluateLichessAnalysisCompletion({
    moves: fullMoves,
    players: { white: { analysis: noAccStats }, black: { analysis: noAccStats } },
    analysis: fullAnalysis,
  });
  assert(!noAccEval.complete && noAccEval.nearComplete, 'missing accuracy is nearComplete, not immediately complete');
});

run('evaluateAnnotatedPgnCompletion rejects partial [%eval] PGNs', () => {
  const original6 = `
[White "A"]
[Black "B"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 1-0
`;
  const partialPgn = `
[White "A"]
[Black "B"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 Nc6 3. Bc4 Nf6 1-0
`;
  const parsedPartial = parseLichessAnnotatedPgn(partialPgn);
  assert(parsedPartial !== null, 'parser reads available evals');
  const compPartial = evaluateAnnotatedPgnCompletion(parsedPartial, 6, original6);
  assert(!compPartial.complete, 'rejects PGN with only 2/6 evals');

  const fullPgn = `
[White "A"]
[Black "B"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] } 3. Bc4 { [%eval 0.30] } 3... Nf6 { [%eval 0.22] } 1-0
`;
  const parsedFull = parseLichessAnnotatedPgn(fullPgn);
  const compFull = evaluateAnnotatedPgnCompletion(parsedFull, 6, original6);
  assert(compFull.complete, 'accepts PGN covering all 6/6 plies matching original game');
});

run('getOwnedTabIdsForJob returns all owned tabs for a job and excludes foreign tabs', () => {
  const ownedTabs = {
    '10': { jobId: 'j1', userVisited: false },
    '11': { jobId: 'j1', userVisited: false },
    '20': { jobId: 'j2', userVisited: false },
  };
  const job = { jobId: 'j1', tabId: 11, ownedTabIds: [10, 11, 999] };
  assertEqual(getOwnedTabIdsForJob(ownedTabs, job), [10, 11], 'returns only verified owned tabs for j1');
});

run('canSafelyCloseTab allows closing non-primary owned tab (multi-tab cleanup)', () => {
  const job = { jobId: 'j1', tabId: 11, ownedTabIds: [10, 11], status: 'completed' };
  assert(
    canSafelyCloseTab({
      tabId: 10,
      job,
      ownedEntry: { jobId: 'j1', userVisited: false },
      tabInfo: { id: 10, active: false },
      settings: { autoCloseTab: true },
      reason: 'completed',
    }),
    'allows closing initial /paste tab even when job.tabId moved to spawned game tab 11'
  );
});

run('compareAnalysisSnapshots catches interior eval changes, depth increases, and accuracy shifts', () => {
  const moves = 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Bc5';
  const statsA = { inaccuracy: 0, mistake: 0, blunder: 0, acpl: 18, accuracy: 91.2 };

  const shallow = evaluateLichessAnalysisCompletion({
    moves,
    players: { white: { analysis: statsA }, black: { analysis: statsA } },
    analysis: [
      { eval: 20, depth: 12 },
      { eval: 15, depth: 12 },
      { eval: 25, depth: 12 },
      { eval: 10, depth: 12 },
      { eval: 30, depth: 12 },
      { eval: 18, depth: 12 },
      { eval: 22, depth: 12 },
      { eval: 14, depth: 12 },
    ],
  });

  // Same evals, same accuracy, same ACPL — only depth increased!
  const deeper = evaluateLichessAnalysisCompletion({
    moves,
    players: { white: { analysis: statsA }, black: { analysis: statsA } },
    analysis: [
      { eval: 20, depth: 12 },
      { eval: 15, depth: 12 },
      { eval: 25, depth: 20 },
      { eval: 10, depth: 18 },
      { eval: 30, depth: 12 },
      { eval: 18, depth: 12 },
      { eval: 22, depth: 12 },
      { eval: 14, depth: 12 },
    ],
  });

  const depthDiff = compareAnalysisSnapshots(shallow.snapshot, deeper.snapshot);
  assert(depthDiff.anyChange, 'depth increase marks snapshot changed');
  assert(depthDiff.depthsChanged && depthDiff.depthIncreased, 'flags depthsChanged and depthIncreased');
  assert(!depthDiff.evalsChanged, 'evals unchanged in pure depth test');
  assertEqual(deeper.depthStats.max, 20, 'tracks max depth');
  assert(deeper.depthStats.avg > shallow.depthStats.avg, 'tracks increased avg depth');

  // Same lastEval, same count, same rounded ACPL/accuracy — interior eval changed!
  const interiorChanged = evaluateLichessAnalysisCompletion({
    moves,
    players: { white: { analysis: statsA }, black: { analysis: statsA } },
    analysis: [
      { eval: 20, depth: 20 },
      { eval: 15, depth: 20 },
      { eval: 95, depth: 20 }, // interior eval changed drastically
      { eval: 10, depth: 20 },
      { eval: 30, depth: 20 },
      { eval: 18, depth: 20 },
      { eval: 22, depth: 20 },
      { eval: 14, depth: 20 },
    ],
  });
  const evalDiff = compareAnalysisSnapshots(deeper.snapshot, interiorChanged.snapshot);
  assert(evalDiff.anyChange && evalDiff.evalsChanged, 'detects interior eval change even with identical accuracy/ACPL/lastEval');

  // Accuracy changed for Black only -> flagged!
  const accChanged = evaluateLichessAnalysisCompletion({
    moves,
    players: {
      white: { analysis: statsA },
      black: { analysis: { ...statsA, accuracy: 88.7 } },
    },
    analysis: [
      { eval: 20, depth: 20 },
      { eval: 15, depth: 20 },
      { eval: 95, depth: 20 },
      { eval: 10, depth: 20 },
      { eval: 30, depth: 20 },
      { eval: 18, depth: 20 },
      { eval: 22, depth: 20 },
      { eval: 14, depth: 20 },
    ],
  });
  const accDiff = compareAnalysisSnapshots(interiorChanged.snapshot, accChanged.snapshot);
  assert(accDiff.anyChange && !accDiff.whiteAccuracyChanged && accDiff.blackAccuracyChanged, 'detects Black accuracy change');
  assertEqual(accDiff.blackAccuracyDelta, -2.5, 'records exact Black accuracy delta');

  // Accuracy placed on players.white.accuracy (top-level) is also recognized.
  const topLevelAcc = evaluateLichessAnalysisCompletion({
    moves,
    players: {
      white: { accuracy: 92.4, analysis: { inaccuracy: 0, mistake: 0, blunder: 0, acpl: 18 } },
      black: { accuracy: 88.7, analysis: { inaccuracy: 0, mistake: 0, blunder: 0, acpl: 22 } },
    },
    analysis: [
      { eval: 20 }, { eval: 15 }, { eval: 25 }, { eval: 10 },
      { eval: 30 }, { eval: 18 }, { eval: 22 }, { eval: 14 },
    ],
  });
  assert(topLevelAcc.complete && topLevelAcc.hasBothAccuracy, 'supports top-level players.{color}.accuracy');
  assertEqual(topLevelAcc.white.accuracy, 92.4, 'reads top-level White accuracy');
});

run('evaluateAnnotatedPgnCompletion rejects truncated, mismatched, and non-terminal missing-final-eval PGNs', () => {
  const original10 = `[Event "Live"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. d3 Bc5 5. c3 d6 1-0
`;
  const truncated4 = `[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] } 1-0
`;
  const truncated9 = `[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] }
3. Bc4 { [%eval 0.30] } 3... Nf6 { [%eval 0.28] } 4. d3 { [%eval 0.12] } 4... Bc5 { [%eval 0.18] }
5. c3 { [%eval 0.22] } 1-0
`;
  const longer11 = `[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] }
3. Bc4 { [%eval 0.30] } 3... Nf6 { [%eval 0.28] } 4. d3 { [%eval 0.12] } 4... Bc5 { [%eval 0.18] }
5. c3 { [%eval 0.22] } 5... d6 { [%eval 0.24] } 6. O-O { [%eval 0.31] } 1-0
`;
  const different10 = `[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... c5 { [%eval 0.30] } 2. Nf3 { [%eval 0.25] } 2... Nc6 { [%eval 0.20] }
3. Bc4 { [%eval 0.15] } 3... Nf6 { [%eval 0.18] } 4. d3 { [%eval 0.10] } 4... Bc5 { [%eval 0.14] }
5. c3 { [%eval 0.22] } 5... d6 { [%eval 0.24] } 1-0
`;
  const missingFinalEval10 = `[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] }
3. Bc4 { [%eval 0.30] } 3... Nf6 { [%eval 0.28] } 4. d3 { [%eval 0.12] } 4... Bc5 { [%eval 0.18] }
5. c3 { [%eval 0.22] } 5... d6 1-0
`;
  const complete10 = `[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] }
3. Bc4 { [%eval 0.30] } 3... Nf6 { [%eval 0.28] } 4. d3 { [%eval 0.12] } 4... Bc5 { [%eval 0.18] }
5. c3 { [%eval 0.22] } 5... d6 { [%eval 0.24] } 1-0
`;

  const resTrunc4 = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(truncated4), 10, original10);
  assert(!resTrunc4.complete, 'rejects 4-ply annotated PGN for 10-ply original game');
  assertEqual(resTrunc4.reason, 'truncated_mainline', 'flags truncated_mainline for 4/10');
  assertEqual(resTrunc4.actualPlies, 4, 'reports actualPlies=4');
  assertEqual(resTrunc4.expectedPlies, 10, 'reports expectedPlies=10');
  assertEqual(resTrunc4.totalPlies, 10, 'reports totalPlies=10');
  assertEqual(resTrunc4.mainlineMatches, false, 'reports mainlineMatches=false');

  const resTrunc9 = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(truncated9), 10, original10);
  assert(!resTrunc9.complete, 'rejects 9-ply annotated PGN missing final move from 10-ply game');
  assertEqual(resTrunc9.reason, 'truncated_mainline', 'flags truncated_mainline for 9/10');
  assertEqual(resTrunc9.actualPlies, 9, 'reports actualPlies=9');

  const resLong11 = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(longer11), 10, original10);
  assert(!resLong11.complete, 'rejects 11-ply annotated PGN for 10-ply game');
  assertEqual(resLong11.reason, 'move_count_mismatch', 'flags move_count_mismatch for 11/10');

  const resDiff = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(different10), 10, original10);
  assert(!resDiff.complete, 'rejects 10-ply PGN with different move sequence');
  assertEqual(resDiff.reason, 'move_sequence_mismatch', 'flags move_sequence_mismatch');
  assertEqual(resDiff.mismatchIndex, 1, 'reports first differing ply index');
  assertEqual(resDiff.expectedSan, 'e5', 'reports expected SAN');
  assertEqual(resDiff.actualSan, 'c5', 'reports actual SAN');

  const resNoFinalEval = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(missingFinalEval10), 10, original10);
  assert(!resNoFinalEval.complete, 'rejects non-checkmate 10-ply PGN missing final [%eval]');
  assertEqual(resNoFinalEval.reason, 'missing_final_eval', 'flags missing_final_eval for non-checkmate ending');
  assertEqual(resNoFinalEval.missingFinalEvalAllowed, false, 'does not allow missing final eval on non-checkmate');

  const resFull10 = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(complete10), 10, original10);
  assert(resFull10.complete, 'accepts complete 10-ply annotated PGN matching original game');
  assertEqual(resFull10.reason, 'structurally_complete_pgn', 'reports structurally_complete_pgn');
  assertEqual(resFull10.mainlineMatches, true, 'reports mainlineMatches=true');

  // Documented exception (lichess-org/lila#11207): terminal checkmate move may omit [%eval].
  const originalMate7 = `[Event "Live"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0
`;
  const mateNoFinalEval7 = `[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Qh5 { [%eval 0.00] } 2... Nc6 { [%eval 0.05] }
3. Bc4 { [%eval -0.05] } 3... Nf6?? { [%eval #1] Blunder. g6 was best. } 4. Qxf7# 1-0
`;
  const resMate = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(mateNoFinalEval7), 7, originalMate7);
  assert(resMate.complete, 'accepts full 7-ply checkmate PGN when only terminal checkmate [%eval] is omitted');
  assertEqual(resMate.reason, 'structurally_complete_pgn_terminal_checkmate_no_eval', 'documents terminal checkmate exception reason');
  assertEqual(resMate.missingFinalEvalAllowed, true, 'marks missingFinalEvalAllowed=true');

  // Truncated checkmate PGN (6/7 missing Qxf7#) must still be rejected.
  const mateTruncated6 = `[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Qh5 { [%eval 0.00] } 2... Nc6 { [%eval 0.05] }
3. Bc4 { [%eval -0.05] } 3... Nf6?? { [%eval #1] } 1-0
`;
  const resMateTrunc = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(mateTruncated6), 7, originalMate7);
  assert(!resMateTrunc.complete, 'rejects 6-ply PGN missing terminal checkmate move');
  assertEqual(resMateTrunc.reason, 'truncated_mainline', 'flags truncated_mainline when checkmate move itself is missing');
});

run('evaluateAnnotatedPgnCompletion fails closed when original game context is missing', () => {
  const fullPgn = `[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 { [%eval 0.10] } 1-0
`;
  const nMinusOnePgn = `[Event "Imported game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 { [%eval 0.20] } 1... e5 { [%eval 0.25] } 2. Nf3 { [%eval 0.15] } 2... Nc6 1-0
`;
  const parsedFull = parseLichessAnnotatedPgn(fullPgn);
  const parsedNMinusOne = parseLichessAnnotatedPgn(nMinusOnePgn);

  for (const [label, res] of [
    ['omitted args', evaluateAnnotatedPgnCompletion(parsedFull)],
    ['zero and empty PGN', evaluateAnnotatedPgnCompletion(parsedFull, 0, '')],
    ['NaN and whitespace PGN', evaluateAnnotatedPgnCompletion(parsedFull, NaN, '   ')],
    ['N-1 PGN with no context', evaluateAnnotatedPgnCompletion(parsedNMinusOne)],
  ]) {
    assert(!res.complete, `fails closed for ${label}`);
    assertEqual(res.reason, 'missing_expected_context', `reports missing_expected_context for ${label}`);
    assertEqual(res.mainlineMatches, false, `mainlineMatches=false for ${label}`);
    assertEqual(res.snapshot, null, `snapshot=null for ${label}`);
  }
});

run('SAN parsing and comparison handle castling, promotions, disambiguation, and check/mate', () => {
  assert(isLikelySan('O-O'), 'accepts O-O');
  assert(isLikelySan('O-O-O'), 'accepts O-O-O');
  assert(isLikelySan('O-O+'), 'accepts O-O+');
  assert(isLikelySan('O-O#'), 'accepts O-O#');
  assert(isLikelySan('O-O-O+'), 'accepts O-O-O+');
  assert(isLikelySan('O-O-O#'), 'accepts O-O-O#');
  assert(isLikelySan('0-0-0#?!'), 'accepts 0-0-0#?!');
  assert(isLikelySan('exd8=Q+'), 'accepts promotion capture check');
  assert(isLikelySan('Qh4xe1#'), 'accepts double-disambiguated capture mate');

  const original = `[White "A"]
[Black "B"]
[Result "1-0"]

1. 0-0 0-0-0+ 2. Nbd2 R1a3 3. Qh4xe1 exd8=Q+ 4. O-O-O# 1-0
`;
  // Same moves with O-O/O-O-O notation and toggled check/mate suffixes should match.
  const annotatedSame = `[White "A"]
[Black "B"]
[Result "1-0"]

1. O-O { [%eval 0.1] } 1... O-O-O { [%eval 0.2] } 2. Nbd2 { [%eval 0.0] } 2... R1a3 { [%eval 0.3] }
3. Qh4xe1+ { [%eval 0.4] } 3... exd8=Q { [%eval -0.5] } 4. O-O-O# { [%eval #0] } 1-0
`;
  const parsedSame = parseLichessAnnotatedPgn(annotatedSame);
  assertEqual(parsedSame.evalSeries.length, 7, 'parses all 7 SAN moves including castling checks/mate');
  const okSame = evaluateAnnotatedPgnCompletion(parsedSame, 7, original);
  assert(okSame.complete, 'matches castling, promotion, disambiguated, and check/mate notation');

  // Changing promotion piece (exd8=Q -> exd8=N) must fail.
  const badPromo = annotatedSame.replace('exd8=Q', 'exd8=N');
  const resPromo = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(badPromo), 7, original);
  assert(!resPromo.complete && resPromo.reason === 'move_sequence_mismatch', 'rejects promotion piece mismatch');
  assertEqual(resPromo.mismatchIndex, 5, 'reports promotion mismatch index');

  // Changing file disambiguation (Nbd2 -> Nfd2) must fail.
  const badFileDis = annotatedSame.replace('Nbd2', 'Nfd2');
  const resFileDis = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(badFileDis), 7, original);
  assert(!resFileDis.complete && resFileDis.reason === 'move_sequence_mismatch', 'rejects file disambiguation mismatch');
  assertEqual(resFileDis.mismatchIndex, 2, 'reports file disambiguation mismatch index');

  // Changing rank disambiguation (R1a3 -> R8a3) must fail.
  const badRankDis = annotatedSame.replace('R1a3', 'R8a3');
  const resRankDis = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(badRankDis), 7, original);
  assert(!resRankDis.complete && resRankDis.reason === 'move_sequence_mismatch', 'rejects rank disambiguation mismatch');
  assertEqual(resRankDis.mismatchIndex, 3, 'reports rank disambiguation mismatch index');

  // Checkmate castling move (4. O-O-O#) omitting only its terminal [%eval] follows documented exception.
  const mateCastleNoEval = annotatedSame.replace('4. O-O-O# { [%eval #0] }', '4. O-O-O#');
  const resCastleMate = evaluateAnnotatedPgnCompletion(parseLichessAnnotatedPgn(mateCastleNoEval), 7, original);
  assert(resCastleMate.complete && resCastleMate.missingFinalEvalAllowed, 'allows omitted terminal [%eval] on O-O-O#');
  assertEqual(resCastleMate.reason, 'structurally_complete_pgn_terminal_checkmate_no_eval', 'uses terminal checkmate exception reason');
});

print(`\nTotal assertions passed: ${passed}, failed: ${failed}`);
if (failed > 0) {
  throw new Error(`${failed} test assertion(s) failed`);
}
