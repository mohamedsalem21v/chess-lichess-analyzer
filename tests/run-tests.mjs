// Zero-dependency ES module test suite (compatible with both `gjs -m` and `node`).

import {
  buildPgn,
  detectUserColor,
  extractChessComGameId,
  extractLichessGameId,
  extractPgnMoves,
  hashString,
  normalizeResult,
  parsePgnHeaders,
  parsePgnMovetext,
  sanitizePgn,
  validatePgn,
} from '../shared/pgn-utils.js';

import {
  cpToWinPercent,
  formatEval,
  formatSummaryText,
  isLichessAnalysisComplete,
  parseLichessAnnotatedPgn,
  parseLichessGameJson,
  winDropToAccuracy,
} from '../shared/analysis-parser.js';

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

print(`\nTotal assertions passed: ${passed}, failed: ${failed}`);
if (failed > 0) {
  throw new Error(`${failed} test assertion(s) failed`);
}
