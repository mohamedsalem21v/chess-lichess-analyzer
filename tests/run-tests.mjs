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
  evalToNormalized,
  evalToWinPercent,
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
  LICHESS_JSON_FIXTURES,
  LICHESS_PGN_FIXTURES,
} from './fixtures/lichess-accuracy-fixtures.js';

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

run('P1a: mate: 0 / [%eval #0] handled correctly for both White and Black checkmating', () => {
  const winCeiling = cpToWinPercent(1000);
  const lossFloor = cpToWinPercent(-1000);
  assert(winCeiling > 97 && winCeiling < 98, `mate win ceiling uses ±1000 cp (~97.54%), got ${winCeiling}`);
  assert(lossFloor > 2 && lossFloor < 3, `mate loss floor uses ±1000 cp (~2.46%), got ${lossFloor}`);
  assert(Math.abs(evalToWinPercent(null, 1) - winCeiling) < 1e-9, 'positive mate uses +1000 cp Win%');
  assert(Math.abs(evalToWinPercent(null, -1) - lossFloor) < 1e-9, 'negative mate uses -1000 cp Win%');
  assert(Math.abs(evalToWinPercent(null, 0, 'white') - winCeiling) < 1e-9, 'mate:0 with mover=white is White win');
  assert(Math.abs(evalToWinPercent(null, 0, 'black') - lossFloor) < 1e-9, 'mate:0 with mover=black is White loss');
  assertEqual(evalToWinPercent(null, 0), null, 'mate:0 without moverColor returns null (never silently assumes White lost)');
  assertEqual(evalToWinPercent(null, 0, 'invalid'), null, 'mate:0 with invalid moverColor returns null');
  assertEqual(evalToNormalized(null, 0), null, 'graph norm for mate:0 without moverColor returns null');
  assert(evalToNormalized(null, 0, 'white') > 0.9, 'graph norm for White mate:0 is near +1');
  assert(evalToNormalized(null, 0, 'black') < -0.9, 'graph norm for Black mate:0 is near -1');

  // White checkmates (4. Qxf7# with mate:0) in JSON without server stats.
  const whiteMateJson = {
    id: 'WMate001',
    status: 'mate',
    winner: 'white',
    moves: 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7',
    players: { white: { user: { name: 'Alice' } }, black: { user: { name: 'Bob' } } },
    analysis: [
      { eval: 20 }, { eval: 25 }, { eval: 0 }, { eval: 5 }, { eval: -5 },
      { mate: 1, judgment: { name: 'Blunder', comment: 'Blunder. g6 was best.' } },
      { mate: 0 },
    ],
  };
  const wm = parseLichessGameJson(whiteMateJson);
  const wmLast = wm.evalSeries[6];
  assertEqual(wmLast.winDrop, 0, 'White checkmate has 0 winDrop');
  assertEqual(wmLast.judgment, null, 'White checkmate has no false Blunder');
  assert(wmLast.norm > 0.9 && wmLast.norm === wm.evalSeries[5].norm, 'White mate:0 matches M1 graph norm');
  assert(wm.players.white.accuracy > 90, `White accuracy high on Scholar mate, got ${wm.players.white.accuracy}`);
  assert(wm.players.white.acpl < 20, `White ACPL low (no fake 1000 cp loss), got ${wm.players.white.acpl}`);
  assertEqual(wm.players.white.blunder, 0, 'White has 0 blunders');

  // Black checkmates (2... Qh4# with [%eval #0]) in annotated PGN.
  const blackMatePgn = `[White "Alice"]
[Black "Bob"]
[Result "0-1"]

1. f3 { [%eval -0.70] } 1... e5 { [%eval -0.50] }
2. g4 { [%eval #-1] } 2... Qh4# { [%eval #0] } 0-1
`;
  const bm = parseLichessAnnotatedPgn(blackMatePgn, { lichessGameId: 'BMate001' });
  const bmLast = bm.evalSeries[3];
  assertEqual(bmLast.winDrop, 0, 'Black checkmate has 0 winDrop');
  assertEqual(bmLast.judgment, null, 'Black checkmate has no false Blunder');
  assert(bmLast.norm < -0.9 && bmLast.norm === bm.evalSeries[2].norm, 'Black mate:0 matches -M1 graph norm');
  assert(bm.players.black.accuracy > 90, `Black accuracy high on Fool's mate, got ${bm.players.black.accuracy}`);
  assertEqual(bm.players.black.blunder, 0, 'Black has 0 blunders');
  assert(bm.players.black.acpl < 25, `Black ACPL low (no fake 1000 cp loss), got ${bm.players.black.acpl}`);
});

run('P1c: move accuracy (+1 bonus, after>=before), sliding volatility, harmonic floor removal, and window sizes', () => {
  // No win% decrease => exact 100%.
  assertEqual(winDropToAccuracy(50, 50), 100, 'equal win% gives exact 100%');
  assertEqual(winDropToAccuracy(50, 62.5), 100, 'improved win% gives exact 100%');
  // +1 uncertainty bonus on drop=10.
  const expectedDrop10 = 103.1668100711649 * Math.exp(-0.04354415386753951 * 10) - 3.166924740191411 + 1;
  assert(Math.abs(winDropToAccuracy(60, 50) - expectedDrop10) < 1e-9, 'includes +1 uncertainty bonus');
  assertEqual(winDropToAccuracy(100, 0), 0, 'extreme drop clamps to 0%');

  // scalalib Maths.harmonicMean applies Math.max(1, v) to harmonic-mean inputs ONLY,
  // while weighted mean keeps original un-floored move accuracies (0 or < 1).
  const extremeGame = {
    id: 'HarmZero',
    status: 'resign',
    winner: 'black',
    moves: 'e4 e5 Nf3 Nc6 Bc4 Nf6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [
      { eval: 1000 }, { eval: 1000 },
      { eval: -1000 }, // drop ~95.08% => move acc 0% (weighted uses 0, harmonic uses max(1, 0) = 1)
      { eval: -1000 }, { eval: -1000 }, { eval: -1000 },
    ],
  };
  const ez = parseLichessGameJson(extremeGame);
  // Compute expected White accuracy independently from AccuracyPercent.scala + Maths.scala:
  const win15 = cpToWinPercent(15);
  const winP = cpToWinPercent(1000);
  const winN = cpToWinPercent(-1000);
  const sd = (xs) => {
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
  };
  const w0 = Math.max(0.5, Math.min(12, sd([win15, winP])));
  const w2 = Math.max(0.5, Math.min(12, sd([winP, winN])));
  const w4 = Math.max(0.5, Math.min(12, sd([winN, winN])));
  const expectedWeighted = (100 * w0 + 0 * w2 + 100 * w4) / (w0 + w2 + w4);
  const expectedHarmonic = 3 / (1 / 100 + 1 / Math.max(1, 0) + 1 / 100);
  const expectedOverall = Math.round(((expectedWeighted + expectedHarmonic) / 2) * 10) / 10;
  assertEqual(ez.players.white.accuracy, expectedOverall, `harmonic floors 0->1 while weighted keeps 0 (${expectedOverall})`);

  // Also verify sub-1 accuracy (0 < acc < 1) strictly:
  // Calm opening move (15 -> 15) has low weight (0.5), huge blunder (95% -> 11%, drop=84% => acc ≈ 0.50)
  // has high weight (12), proving weighted mean keeps original sub-1 value while ONLY harmonic floors to 1.
  const subOneDrop = 84;
  const subOneAccCheck = winDropToAccuracy(95, 95 - subOneDrop);
  assert(subOneAccCheck > 0 && subOneAccCheck < 1, `sub-1 accuracy test value in (0, 1), got ${subOneAccCheck}`);
  const cpForWinPct = (pct) => {
    const x = (pct - 50) / 50;
    return Math.round(Math.log((1 + x) / (1 - x)) / 0.00368208);
  };
  const cp95 = cpForWinPct(95);
  const cp11 = cpForWinPct(95 - subOneDrop);
  const subOneGame = {
    id: 'HarmSubOne',
    status: 'resign',
    winner: 'black',
    moves: 'e4 e5 Nf3 Nc6 Bb5 a6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [
      { eval: 15 }, { eval: 15 },     // ply 1 White: 15 -> 15 (acc=100, calm window)
      { eval: 15 }, { eval: cp95 },   // ply 3 White: 15 -> 15 (acc=100), ply 4 Black lifts eval to cp95
      { eval: cp11 }, { eval: cp11 }, // ply 5 White: cp95 -> cp11 (acc ≈ 0.50 < 1, sharp window)
    ],
  };
  const sg = parseLichessGameJson(subOneGame);
  const sw95 = cpToWinPercent(cp95);
  const sw11 = cpToWinPercent(cp11);
  const sa4 = winDropToAccuracy(sw95, sw11);
  assert(sa4 > 0 && sa4 < 1, `derived ply-5 accuracy strictly in (0, 1), got ${sa4}`);
  const swgt0 = Math.max(0.5, Math.min(12, sd([win15, win15])));
  const swgt2 = Math.max(0.5, Math.min(12, sd([win15, win15])));
  const swgt4 = Math.max(0.5, Math.min(12, sd([sw95, sw11])));
  const expSubW = (100 * swgt0 + 100 * swgt2 + sa4 * swgt4) / (swgt0 + swgt2 + swgt4);
  const expSubH = 3 / (1 / 100 + 1 / 100 + 1 / Math.max(1, sa4));
  const expSubOverall = Math.round(((expSubW + expSubH) / 2) * 10) / 10;
  const wrongBothFlooredW = (100 * swgt0 + 100 * swgt2 + 1 * swgt4) / (swgt0 + swgt2 + swgt4);
  const wrongBothFloored = Math.round(((wrongBothFlooredW + expSubH) / 2) * 10) / 10;
  assert(
    expSubOverall !== wrongBothFloored,
    `fixture distinguishes un-floored weighted (${expSubOverall}) from floored weighted (${wrongBothFloored})`
  );
  assertEqual(
    sg.players.white.accuracy,
    expSubOverall,
    `strict sub-1 check: weighted uses ${sa4.toFixed(3)}, harmonic alone floors to 1`
  );

  // Sliding-window volatility weighting differs from single-move delta:
  // A small error surrounded by huge swings receives higher weight than an identical error in a calm phase.
  const calmEarlySharpLate = {
    id: 'VolA',
    moves: 'a3 a6 b3 b6 c3 c6 d3 d6 e3 e6 f3 f6 g3 g6 h3 h6 a4 a5 b4 b5',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [
      { eval: 15 }, { eval: 15 }, { eval: -60 }, { eval: -60 }, // W loses 75cp early (calm)
      { eval: -60 }, { eval: -60 }, { eval: -60 }, { eval: -60 },
      { eval: -60 }, { eval: -60 }, { eval: -60 }, { eval: -60 },
      { eval: 600 }, { eval: -600 }, { eval: 600 }, { eval: -600 }, // sharp late swings
      { eval: -600 }, { eval: -600 }, { eval: -600 }, { eval: -600 },
    ],
  };
  const parsedVol = parseLichessGameJson(calmEarlySharpLate);
  assert(parsedVol.players.white.accuracy > 0 && parsedVol.players.white.accuracy <= 100, 'sliding volatility stays bounded');

  // Direct sliding-window proof: White plays one 100% move and one blunder (-200cp).
  // Moving a sharp Black swing into the blunder's sliding window (windowSize=3) raises
  // the blunder's volatility weight relative to the 100% move, lowering White's accuracy.
  const buildVolFixture = (swingAtIdx) => {
    const an = Array.from({ length: 30 }, () => ({ eval: 0 }));
    an[2] = { eval: -200 }; // White blunder at ply 3 (0-based idx 2)
    an[3] = { eval: -200 };
    for (let i = 4; i < 30; i += 1) an[i] = { eval: -200 };
    // Put a huge temporary eval swing either next to the blunder or far away next to calm 100% moves.
    an[swingAtIdx] = { eval: 600 };
    return parseLichessGameJson({
      id: `Vol${swingAtIdx}`,
      moves: Array.from({ length: 30 }, () => 'Nf3').join(' '),
      players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
      analysis: an,
    }).players.white.accuracy;
  };
  const accSwingNearBlunder = buildVolFixture(1);
  const accSwingFar = buildVolFixture(15);
  assert(
    accSwingNearBlunder !== accSwingFar,
    `sliding-window volatility changes accuracy when surrounding swing shifts (${accSwingNearBlunder} vs ${accSwingFar})`
  );

  // Short games (2 plies, 7 plies, 20 plies) & long game (120 plies) exercise windowSize 2..8.
  for (const plies of [2, 7, 20, 30, 120]) {
    const an = Array.from({ length: plies }, (_, idx) => ({ eval: idx % 3 === 0 ? 40 : -20 }));
    const r = parseLichessGameJson({
      id: `Len${plies}`,
      moves: Array.from({ length: plies }, () => 'e4').join(' '),
      players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
      analysis: an,
    });
    assert(
      typeof r.players.white.accuracy === 'number' && r.players.white.accuracy >= 0 && r.players.white.accuracy <= 100 &&
      typeof r.players.black.accuracy === 'number' && r.players.black.accuracy >= 0 && r.players.black.accuracy <= 100,
      `valid accuracy for ${plies}-ply game`
    );
  }
});

run('P1c: missing interior evaluations are excluded (never treated as 0/50)', () => {
  const gapped = {
    id: 'GapTest',
    moves: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [
      { eval: 15 }, { eval: 15 },
      {}, // missing ply 3 (White)
      { eval: 15 }, { eval: 15 }, { eval: 15 }, { eval: 15 }, { eval: 15 }, { eval: 15 }, { eval: 15 },
    ],
  };
  const r = parseLichessGameJson(gapped);
  // Every remaining valid transition is 15 -> 15 (0 cp loss, 100% accuracy).
  assertEqual(r.players.white.accuracy, 100, 'missing interior eval does not cause false accuracy drop');
  assertEqual(r.players.black.accuracy, 100, 'missing interior eval does not cause false Black drop');
  assertEqual(r.players.white.acpl, 0, 'missing interior eval does not cause false ACPL');
  assertEqual(r.players.black.acpl, 0, 'missing interior eval does not cause false Black ACPL');

  // Sparse game where every sliding window overlaps a missing eval yields null accuracy (not NaN/0).
  const allMissing = parseLichessGameJson({
    id: 'AllGap',
    moves: 'e4 e5 Nf3 Nc6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [{}, { eval: 20 }, {}, { eval: 30 }],
  });
  assertEqual(allMissing.players.white.accuracy, null, 'all-gapped windows return null accuracy for White');
  assertEqual(allMissing.players.black.accuracy, null, 'all-gapped windows return null accuracy for Black');
});

run('P1c: inferJudgmentFromWinDrop aligns Blunder threshold with Lichess 15% Win% drop', () => {
  // Helper: convert target win% drop from 50% (0cp) into White-side eval cp.
  const cpForWinPct = (pct) => {
    const x = (pct - 50) / 50; // in (-1, 1)
    return Math.round(Math.log((1 + x) / (1 - x)) / 0.00368208);
  };
  const buildPgnWithWhiteDrop = (dropPct) => {
    const afterCp = cpForWinPct(50 - dropPct);
    const pawns = (afterCp / 100).toFixed(2);
    return `[White "A"]\n[Black "B"]\n[Result "*"]\n\n1. e4 { [%eval 0.00] } 1... e5 { [%eval 0.00] } 2. Nf3 { [%eval ${pawns}] } *\n`;
  };

  assertEqual(parseLichessAnnotatedPgn(buildPgnWithWhiteDrop(4.5)).evalSeries[2].judgment, null, '4.5% drop -> no judgment');
  assertEqual(parseLichessAnnotatedPgn(buildPgnWithWhiteDrop(5.5)).evalSeries[2].judgment, 'Inaccuracy', '5.5% drop -> Inaccuracy');
  assertEqual(parseLichessAnnotatedPgn(buildPgnWithWhiteDrop(9.5)).evalSeries[2].judgment, 'Inaccuracy', '9.5% drop -> Inaccuracy');
  assertEqual(parseLichessAnnotatedPgn(buildPgnWithWhiteDrop(10.5)).evalSeries[2].judgment, 'Mistake', '10.5% drop -> Mistake');
  assertEqual(parseLichessAnnotatedPgn(buildPgnWithWhiteDrop(14.5)).evalSeries[2].judgment, 'Mistake', '14.5% drop -> Mistake');
  assertEqual(parseLichessAnnotatedPgn(buildPgnWithWhiteDrop(15.5)).evalSeries[2].judgment, 'Blunder', '15.5% drop -> Blunder');
  assertEqual(parseLichessAnnotatedPgn(buildPgnWithWhiteDrop(19.0)).evalSeries[2].judgment, 'Blunder', '19.0% drop -> Blunder');
});

run('P1a+P1c: derived Accuracy and ACPL match captured offline Lichess fixtures within 0.5', () => {
  const fixtureIds = ['P7jkl96z', 'DUt9iPVq', '7ISyAVxc', 'bZc4825l', 'SkKLSeOh'];
  for (const id of fixtureIds) {
    const g = LICHESS_JSON_FIXTURES[id];
    const noStats = {
      ...g,
      players: {
        white: { user: g.players.white.user },
        black: { user: g.players.black.user },
      },
    };
    const derived = parseLichessGameJson(noStats);
    for (const color of ['white', 'black']) {
      const offAcc = g.players[color].analysis.accuracy;
      const offAcpl = g.players[color].analysis.acpl;
      const derAcc = derived.players[color].accuracy;
      const derAcpl = derived.players[color].acpl;
      assert(
        Math.abs(derAcc - offAcc) <= 0.5,
        `${id} ${color} derived accuracy ${derAcc} differs from official ${offAcc} by more than 0.5`
      );
      assertEqual(derAcpl, offAcpl, `${id} ${color} derived ACPL matches official ${offAcpl}`);
    }
  }

  // Annotated PGN parity (including White checkmate bZc4825l and Black checkmate SkKLSeOh with [%eval #0]).
  for (const id of ['P7jkl96z', 'bZc4825l', 'SkKLSeOh']) {
    const g = LICHESS_JSON_FIXTURES[id];
    const parsedPgn = parseLichessAnnotatedPgn(LICHESS_PGN_FIXTURES[id], { lichessGameId: id });
    for (const color of ['white', 'black']) {
      const offAcc = g.players[color].analysis.accuracy;
      const offAcpl = g.players[color].analysis.acpl;
      assert(
        Math.abs(parsedPgn.players[color].accuracy - offAcc) <= 0.5,
        `PGN ${id} ${color} accuracy ${parsedPgn.players[color].accuracy} vs official ${offAcc}`
      );
      assertEqual(parsedPgn.players[color].acpl, offAcpl, `PGN ${id} ${color} ACPL matches official ${offAcpl}`);
    }
    if (g.status === 'mate') {
      const last = parsedPgn.evalSeries[parsedPgn.evalSeries.length - 1];
      assertEqual(last.mate, 0, `PGN ${id} ends with #0`);
      assertEqual(last.judgment, null, `PGN ${id} checkmating move has no false Blunder`);
      assertEqual(last.winDrop, 0, `PGN ${id} checkmating move has 0 winDrop`);
    }
  }
});

run('QA Rev: ACPL clamps individual evals to ±1000 BEFORE subtracting (max 2000 cp loss)', () => {
  // White swings +1000 -> -1000 on ply 3: losses = [0, 2000] => mean = 1000 (not 500!).
  const wSwing = parseLichessGameJson({
    id: 'AcplW2000',
    moves: 'e4 e5 Nf3 Nc6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [{ eval: 1000 }, { eval: 1000 }, { eval: -1000 }, { eval: -1000 }],
  });
  assertEqual(wSwing.players.white.acpl, 1000, 'White [1000,1000,-1000,-1000] ACPL is 1000');
  assertEqual(wSwing.players.black.acpl, 0, 'Black [1000,1000,-1000,-1000] ACPL is 0');

  // Black swings -1000 -> +1000 on ply 4: losses = [0, 2000] => mean = 1000.
  const bSwing = parseLichessGameJson({
    id: 'AcplB2000',
    moves: 'e4 e5 Nf3 Nc6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [{ eval: 1000 }, { eval: -1000 }, { eval: -1000 }, { eval: 1000 }],
  });
  assertEqual(bSwing.players.white.acpl, 0, 'White [1000,-1000,-1000,1000] ACPL is 0');
  assertEqual(bSwing.players.black.acpl, 1000, 'Black [1000,-1000,-1000,1000] ACPL is 1000');

  // Evaluations beyond ±1000 clamp to ±1000 before subtraction (still 2000 max loss).
  const beyondCeiling = parseLichessGameJson({
    id: 'AcplCeil',
    moves: 'e4 e5 Nf3 Nc6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [{ eval: 2500 }, { eval: 2500 }, { eval: -3000 }, { eval: -3000 }],
  });
  assertEqual(beyondCeiling.players.white.acpl, 1000, 'beyond-ceiling evals clamp before subtraction => ACPL 1000');
  assertEqual(beyondCeiling.players.black.acpl, 0, 'beyond-ceiling Black ACPL is 0');

  // Forced mate flip (mate: 2 -> mate: -3) yields 2000 cp loss => mean = 1000.
  const mateFlip = parseLichessGameJson({
    id: 'AcplMate',
    moves: 'e4 e5 Nf3 Nc6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [{ mate: 2 }, { mate: 2 }, { mate: -3 }, { mate: -3 }],
  });
  assertEqual(mateFlip.players.white.acpl, 1000, 'mate flip M2 -> -M3 yields ACPL 1000');
  assertEqual(mateFlip.players.black.acpl, 0, 'mate flip Black ACPL is 0');
});

run('QA Rev: PGN MateAdvice matches Lichess forced-mate judgments on captured fixtures', () => {
  const bzPgn = parseLichessAnnotatedPgn(LICHESS_PGN_FIXTURES.bZc4825l, { lichessGameId: 'bZc4825l' });
  const bzJson = LICHESS_JSON_FIXTURES.bZc4825l;
  assertEqual(bzPgn.evalSeries[65].san, 'Rc5', 'bZc4825l ply 66 is Rc5');
  assertEqual(bzPgn.evalSeries[65].judgment, bzJson.analysis[65].judgment.name, 'bZc4825l ply 66 Rc5 is Mistake');
  assertEqual(bzPgn.evalSeries[68].san, 'Bxe7+', 'bZc4825l ply 69 is Bxe7+');
  assertEqual(bzPgn.evalSeries[68].judgment, bzJson.analysis[68].judgment.name, 'bZc4825l ply 69 Bxe7+ is Inaccuracy');
  assertEqual(bzPgn.evalSeries[69].san, 'Ke8', 'bZc4825l ply 70 is Ke8');
  assertEqual(bzPgn.evalSeries[69].judgment, bzJson.analysis[69].judgment.name, 'bZc4825l ply 70 Ke8 is Inaccuracy');
  assertEqual(bzPgn.evalSeries[71].san, 'Rxc2', 'bZc4825l ply 72 is Rxc2');
  assertEqual(bzPgn.evalSeries[71].judgment, bzJson.analysis[71].judgment.name, 'bZc4825l ply 72 Rxc2 is Inaccuracy');
  assertEqual(bzPgn.evalSeries[72].judgment, null, 'bZc4825l ply 73 Qxc8# has no judgment');

  const skPgn = parseLichessAnnotatedPgn(LICHESS_PGN_FIXTURES.SkKLSeOh, { lichessGameId: 'SkKLSeOh' });
  const skJson = LICHESS_JSON_FIXTURES.SkKLSeOh;
  assertEqual(skPgn.evalSeries[52].san, 'Qxa7', 'SkKLSeOh ply 53 is Qxa7');
  assertEqual(skPgn.evalSeries[52].judgment, skJson.analysis[52].judgment.name, 'SkKLSeOh ply 53 Qxa7 is Mistake');
  assertEqual(skPgn.evalSeries[55].judgment, null, 'SkKLSeOh ply 56 Qg2# has no judgment');

  // Verify remaining Advice.scala MateAdvice branches: MateLost Mistake/Blunder, MateCreated Blunder, MateDelayed => null.
  const mateCases = parseLichessAnnotatedPgn(`[White "A"]\n[Black "B"]\n[Result "*"]\n\n` +
    `1. e4 { [%eval #2] } 1... e5 { [%eval #5] } ` +       // Black keeps mate against (-M2 -> -M5) => null
    `2. Nf3 { [%eval 8.00] } ` +                          // White MateLost (+800 > 700) => Mistake
    `2... Nc6 { [%eval #2] } ` +                          // Black MateCreated (-800 < -700) => Mistake
    `3. Bc4 { [%eval 3.00] } ` +                          // White MateLost (+300 <= 700) => Blunder
    `3... Nf6 { [%eval 0.00] } ` +                        // White-POV 0.00, Black-POV 0.00 (cp->cp)
    `4. d3 { [%eval #-2] } ` +                            // White MateCreated (0 -> -M2) => Blunder
    `4... Bc5 { [%eval #-4] } *\n`);                      // Black MateDelayed (+M2 -> +M4) => null
  assertEqual(mateCases.evalSeries[2].judgment, 'Mistake', 'MateLost to +8.00 => Mistake');
  assertEqual(mateCases.evalSeries[3].judgment, 'Mistake', 'MateCreated from -8.00 => Mistake');
  assertEqual(mateCases.evalSeries[4].judgment, 'Blunder', 'MateLost to +3.00 => Blunder');
  assertEqual(mateCases.evalSeries[6].judgment, 'Blunder', 'MateCreated from 0.00 => Blunder');
  assertEqual(mateCases.evalSeries[7].judgment, null, 'MateDelayed => null');
});

run('QA Rev: missing interior evals do not reuse stale previous eval for winDrop or inferred judgments', () => {
  // JSON: ply 3 is missing; ply 4 MUST NOT compare against stale ply 2 (+3.00).
  const gappedJson = parseLichessGameJson({
    id: 'StaleJsonGap',
    moves: 'e4 e5 Nf3 Nc6 Bb5 a6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [
      { eval: 15 }, { eval: 300 },
      {}, // missing ply 3
      { eval: -200 }, { eval: -200 }, { eval: -200 },
    ],
  });
  assertEqual(gappedJson.evalSeries[2].displayEval, '–', 'JSON missing ply 3 displays dash');
  assertEqual(gappedJson.evalSeries[2].winDrop, null, 'JSON missing ply 3 winDrop is null');
  assertEqual(gappedJson.evalSeries[3].prevDisplayEval, '–', 'JSON ply 4 prevDisplayEval is dash (no stale +3.0)');
  assertEqual(gappedJson.evalSeries[3].winDrop, null, 'JSON ply 4 winDrop is null (no stale comparison)');
  assertEqual(gappedJson.players.white.acpl, 0, 'JSON White ACPL excludes gapped ply 3');
  // Black losses: ply 2 (15 -> 300 = 285 cp), ply 4 excluded (prev ply 3 missing), ply 6 (-200 -> -200 = 0 cp) => Math.round((285+0)/2) = 143.
  assertEqual(gappedJson.players.black.acpl, 143, 'JSON Black ACPL excludes gapped ply 4 (mean of [285, 0])');

  // PGN: ply 3 has no [%eval]; ply 4 drops from stale +3.00 to -2.00 — MUST NOT infer judgment or winDrop!
  const gappedPgn = parseLichessAnnotatedPgn(
    `[White "A"]\n[Black "B"]\n[Result "*"]\n\n` +
    `1. e4 { [%eval 0.15] } 1... e5 { [%eval 3.00] } ` +
    `2. Nf3 2... Nc6 { [%eval -2.00] } ` +
    `3. Bb5 { [%eval -2.00] } 3... a6 { [%eval -2.00] } *\n`
  );
  assertEqual(gappedPgn.evalSeries[2].displayEval, '–', 'PGN missing ply 3 displays dash');
  assertEqual(gappedPgn.evalSeries[2].winDrop, null, 'PGN missing ply 3 winDrop is null');
  assertEqual(gappedPgn.evalSeries[2].judgment, null, 'PGN missing ply 3 judgment is null');
  assertEqual(gappedPgn.evalSeries[3].prevDisplayEval, '–', 'PGN ply 4 prevDisplayEval is dash (no stale +3.0)');
  assertEqual(gappedPgn.evalSeries[3].winDrop, null, 'PGN ply 4 winDrop is null (no stale comparison)');
  assertEqual(gappedPgn.evalSeries[3].judgment, null, 'PGN ply 4 suppresses unsupported inferred judgment');
  assertEqual(gappedPgn.players.white.acpl, 0, 'PGN White ACPL excludes gapped ply 3');
  // Black losses: ply 2 (15 -> 300 = 285 cp), ply 4 excluded (prev ply 3 missing), ply 6 (-200 -> -200 = 0 cp) => Math.round((285+0)/2) = 143.
  assertEqual(gappedPgn.players.black.acpl, 143, 'PGN Black ACPL excludes gapped ply 4 (mean of [285, 0])');
});

run('Final Rev: CpAdvice uses raw unclamped cp (e.g. +2000 -> +450 is Blunder) without changing Accuracy/ACPL', () => {
  // White +2000 -> +450: raw winningChances delta ≈ 0.3191 (15.954%) => Blunder (clamped would give 13.56% Mistake).
  const whiteRaw = parseLichessAnnotatedPgn(
    `[White "A"]\n[Black "B"]\n[Result "*"]\n\n` +
    `1. e4 { [%eval 20.00] } 1... e5 { [%eval 20.00] } 2. Nf3 { [%eval 4.50] } *\n`
  );
  assertEqual(whiteRaw.evalSeries[2].judgment, 'Blunder', 'White +2000 -> +450 => Blunder via raw cp');
  assertEqual(whiteRaw.evalSeries[2].judgmentSource, 'inferred', 'White +2000 -> +450 marked inferred');

  // Equivalent Black perspective: -2000 -> -450 => Blunder.
  const blackRaw = parseLichessAnnotatedPgn(
    `[White "A"]\n[Black "B"]\n[Result "*"]\n\n` +
    `1. e4 { [%eval -20.00] } 1... e5 { [%eval -4.50] } *\n`
  );
  assertEqual(blackRaw.evalSeries[1].judgment, 'Blunder', 'Black -2000 -> -450 => Blunder via raw cp');
  assertEqual(blackRaw.evalSeries[1].judgmentSource, 'inferred', 'Black -2000 -> -450 marked inferred');

  // Values above +1000 and below -1000: Accuracy & ACPL remain clamped to ±1000!
  const clampedStats = parseLichessGameJson({
    id: 'RawVsClamped',
    moves: 'e4 e5 Nf3 Nc6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [{ eval: 2000 }, { eval: 2000 }, { eval: 450 }, { eval: 450 }],
  });
  const eqAt1000 = parseLichessGameJson({
    id: 'EqAt1000',
    moves: 'e4 e5 Nf3 Nc6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [{ eval: 1000 }, { eval: 1000 }, { eval: 450 }, { eval: 450 }],
  });
  assertEqual(clampedStats.players.white.acpl, eqAt1000.players.white.acpl, 'ACPL still clamps +2000 to +1000');
  assertEqual(clampedStats.players.white.accuracy, eqAt1000.players.white.accuracy, 'Accuracy still clamps +2000 to +1000');
  assertEqual(clampedStats.evalSeries[2].winDrop, eqAt1000.evalSeries[2].winDrop, 'winDrop still uses clamped win%');

  // Threshold checks on raw winningChances delta (0.1 / 0.2 / 0.3 => 5% / 10% / 15%) for White & Black.
  // Above +1000 and below -1000 transitions stay below 0.1 delta when both sides remain far beyond ±1000.
  const mildHigh = parseLichessAnnotatedPgn(
    `[White "A"]\n[Black "B"]\n[Result "*"]\n\n` +
    `1. e4 { [%eval 20.00] } 1... e5 { [%eval 20.00] } 2. Nf3 { [%eval 10.00] } *\n`
  );
  assertEqual(mildHigh.evalSeries[2].judgment, null, 'White +2000 -> +1000 (delta ≈ 0.048) => no judgment');
  const mildLow = parseLichessAnnotatedPgn(
    `[White "A"]\n[Black "B"]\n[Result "*"]\n\n` +
    `1. e4 { [%eval -20.00] } 1... e5 { [%eval -10.00] } *\n`
  );
  assertEqual(mildLow.evalSeries[1].judgment, null, 'Black -2000 -> -1000 (delta ≈ 0.048) => no judgment');
});

run('Final Rev: exact MateAdvice boundaries (±700, ±701, ±999, ±1000) for both White and Black', () => {
  const evalMoveWhite = (prevTag, currTag) =>
    parseLichessAnnotatedPgn(
      `[White "A"]\n[Black "B"]\n[Result "*"]\n\n` +
      `1. e4 { [%eval ${prevTag}] } 1... e5 { [%eval ${prevTag}] } 2. Nf3 { [%eval ${currTag}] } *\n`
    ).evalSeries[2].judgment;
  const evalMoveBlack = (prevTag, currTag) =>
    parseLichessAnnotatedPgn(
      `[White "A"]\n[Black "B"]\n[Result "*"]\n\n` +
      `1. e4 { [%eval ${prevTag}] } 1... e5 { [%eval ${currTag}] } *\n`
    ).evalSeries[1].judgment;

  // MateCreated: prevPovCp < -999 => Inaccuracy, < -700 => Mistake, else Blunder.
  assertEqual(evalMoveWhite('-10.00', '#-2'), 'Inaccuracy', 'White MateCreated prev=-1000 => Inaccuracy');
  assertEqual(evalMoveWhite('-9.99', '#-2'), 'Mistake', 'White MateCreated prev=-999 => Mistake');
  assertEqual(evalMoveWhite('-7.01', '#-2'), 'Mistake', 'White MateCreated prev=-701 => Mistake');
  assertEqual(evalMoveWhite('-7.00', '#-2'), 'Blunder', 'White MateCreated prev=-700 => Blunder');

  assertEqual(evalMoveBlack('10.00', '#2'), 'Inaccuracy', 'Black MateCreated prevPov=-1000 => Inaccuracy');
  assertEqual(evalMoveBlack('9.99', '#2'), 'Mistake', 'Black MateCreated prevPov=-999 => Mistake');
  assertEqual(evalMoveBlack('7.01', '#2'), 'Mistake', 'Black MateCreated prevPov=-701 => Mistake');
  assertEqual(evalMoveBlack('7.00', '#2'), 'Blunder', 'Black MateCreated prevPov=-700 => Blunder');

  // MateLost: currPovCp > 999 => Inaccuracy, > 700 => Mistake, else Blunder.
  assertEqual(evalMoveWhite('#2', '10.00'), 'Inaccuracy', 'White MateLost curr=+1000 => Inaccuracy');
  assertEqual(evalMoveWhite('#2', '9.99'), 'Mistake', 'White MateLost curr=+999 => Mistake');
  assertEqual(evalMoveWhite('#2', '7.01'), 'Mistake', 'White MateLost curr=+701 => Mistake');
  assertEqual(evalMoveWhite('#2', '7.00'), 'Blunder', 'White MateLost curr=+700 => Blunder');

  assertEqual(evalMoveBlack('#-2', '-10.00'), 'Inaccuracy', 'Black MateLost currPov=+1000 => Inaccuracy');
  assertEqual(evalMoveBlack('#-2', '-9.99'), 'Mistake', 'Black MateLost currPov=+999 => Mistake');
  assertEqual(evalMoveBlack('#-2', '-7.01'), 'Mistake', 'Black MateLost currPov=+701 => Mistake');
  assertEqual(evalMoveBlack('#-2', '-7.00'), 'Blunder', 'Black MateLost currPov=+700 => Blunder');
});

run('Final Rev: per-move judgmentSource distinguishes official, inferred, and none', () => {
  // Explicit JSON judgments are official; absent ones are none.
  const j = parseLichessGameJson({
    id: 'JudgProvJson',
    moves: 'e4 e5 Nf3 Nc6',
    players: { white: { user: { name: 'A' } }, black: { user: { name: 'B' } } },
    analysis: [
      { eval: 15 },
      { eval: 200, judgment: { name: 'Mistake', comment: 'Mistake. d6 was best.' } },
      { eval: 200 },
      { eval: 200 },
    ],
  });
  assertEqual(j.evalSeries[0].judgmentSource, 'none', 'JSON move with no judgment => none');
  assertEqual(j.evalSeries[1].judgmentSource, 'official', 'JSON explicit judgment => official');
  assertEqual(j.keyMoments[0].judgmentSource, 'official', 'keyMoments preserves official judgmentSource');

  // PGN: explicit NAG/comment => official; inferred CpAdvice/MateAdvice => inferred; missing/clean => none.
  const p = parseLichessAnnotatedPgn(
    `[White "A"]\n[Black "B"]\n[Result "*"]\n\n` +
    `1. e4 { [%eval 0.15] } 1... e5 $2 { [%eval 1.50] } ` +       // explicit NAG => official
    `2. Nf3 { [%eval -2.00] } ` +                                  // inferred CpAdvice => inferred
    `2... Nc6 ` +                                                  // missing eval => none
    `3. Bb5 { [%eval #-2] } ` +                                    // prev eval missing => none (suppressed)
    `3... a6 { [%eval #3] } *\n`                                   // inferred MateAdvice (MateLost -M2 -> +M3) => inferred
  );
  assertEqual(p.evalSeries[0].judgmentSource, 'none', 'clean PGN move => none');
  assertEqual(p.evalSeries[1].judgment, 'Mistake', 'explicit NAG $2 => Mistake');
  assertEqual(p.evalSeries[1].judgmentSource, 'official', 'explicit NAG $2 => official');
  assertEqual(p.evalSeries[2].judgment, 'Blunder', 'CpAdvice => Blunder');
  assertEqual(p.evalSeries[2].judgmentSource, 'inferred', 'CpAdvice => inferred');
  assertEqual(p.evalSeries[3].judgmentSource, 'none', 'missing eval => none');
  assertEqual(p.evalSeries[4].judgmentSource, 'none', 'missing prev eval => none');
  assertEqual(p.evalSeries[5].judgment, 'Blunder', 'MateAdvice => Blunder');
  assertEqual(p.evalSeries[5].judgmentSource, 'inferred', 'MateAdvice => inferred');

  // formatSummaryText tags inferred judgments without modifying official ones.
  const summary = formatSummaryText(p, 'white');
  assert(summary.includes('Nf3?? (inferred)'), 'summary tags inferred PGN judgment');
  assert(summary.includes('e5? ['), 'summary does not tag explicit NAG judgment as inferred');

  // bZc4825l ply 71 Rh7 limitation: clearly labeled inferred (not official) when official JSON omits judgment.
  const bzPgn = parseLichessAnnotatedPgn(LICHESS_PGN_FIXTURES.bZc4825l, { lichessGameId: 'bZc4825l' });
  const bzJson = parseLichessGameJson(LICHESS_JSON_FIXTURES.bZc4825l);
  assertEqual(bzJson.evalSeries[70].san, 'Rh7', 'bZc4825l ply 71 is Rh7');
  assertEqual(bzJson.evalSeries[70].judgment, null, 'official JSON Rh7 has no judgment');
  assertEqual(bzJson.evalSeries[70].judgmentSource, 'none', 'official JSON Rh7 judgmentSource is none');
  assertEqual(bzPgn.evalSeries[70].judgment, 'Inaccuracy', 'plain PGN Rh7 infers Inaccuracy');
  assertEqual(bzPgn.evalSeries[70].judgmentSource, 'inferred', 'plain PGN Rh7 is labeled inferred, not official');
});

print(`\nTotal assertions passed: ${passed}, failed: ${failed}`);
if (failed > 0) {
  throw new Error(`${failed} test assertion(s) failed`);
}
