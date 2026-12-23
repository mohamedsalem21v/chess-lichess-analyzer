// Pure PGN and URL helper utilities (zero dependencies, ES module).

const RESULT_TOKENS = new Set(['1-0', '0-1', '1/2-1/2', '*']);

const LICHESS_RESERVED_PATHS = new Set([
  'paste', 'import', 'login', 'logout', 'signup', 'analysis', 'training',
  'study', 'player', 'games', 'account', 'api', 'forum', 'tv', 'swiss',
  'tournament', 'team', 'inbox', 'coach', 'blog', 'streamer', 'learn',
  'practice', 'coordinate', 'features', 'about', 'contact', 'privacy',
  'terms', 'source', 'faq', 'mobile', 'patron', 'donate', 'broadcast',
  'simul', 'insights', 'stat', 'timeline', 'report', 'mod', 'racer',
  'storm', 'streak', 'verify', 'captcha', 'oauth', 'assets', 'piece',
  'sound', 'lag', 'network', 'editor', 'board', 'challenge', 'lobby',
  'seek', 'hook', 'setup', 'opening', 'openings', 'puzzle', 'puzzles',
  'settings', 'preferences', 'kid', 'appeal', 'class', 'classroom',
  'fide', 'title', 'dm', 'search', 'follow', 'notify', 'game', 'export',
]);

/**
 * Compute a deterministic FNV-1a 32-bit hex hash.
 */
export function hashString(input) {
  const str = String(input ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Parse PGN tag pairs ([Key "Value"]).
 */
export function parsePgnHeaders(pgn) {
  const headers = {};
  if (!pgn || typeof pgn !== 'string') return headers;
  const headerRe = /^\s*\[\s*([A-Za-z0-9_]+)\s+"((?:\\.|[^"\\])*)"\s*\]\s*$/gm;
  let match;
  while ((match = headerRe.exec(pgn)) !== null) {
    const key = match[1];
    const value = match[2].replace(/\\(["\\])/g, '$1');
    headers[key] = value;
  }
  return headers;
}

/**
 * Remove PGN header lines, returning only movetext.
 */
export function stripPgnHeaders(pgn) {
  if (!pgn || typeof pgn !== 'string') return '';
  return pgn
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*\[[^\]]*\]\s*$/gm, '')
    .trim();
}

/**
 * Remove nested {...} comments and (...) RAV variations safely.
 */
export function stripCommentsAndVariations(movetext) {
  let out = '';
  let inBrace = false;
  let parenDepth = 0;
  for (let i = 0; i < movetext.length; i += 1) {
    const ch = movetext[i];
    if (inBrace) {
      if (ch === '}') inBrace = false;
      continue;
    }
    if (ch === ';') {
      // Rest-of-line PGN comment.
      while (i < movetext.length && movetext[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (ch === '{') {
      inBrace = true;
      out += ' ';
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      out += ' ';
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth -= 1;
      out += ' ';
      continue;
    }
    if (parenDepth === 0) {
      out += ch;
    }
  }
  return out;
}

/**
 * Clean a single SAN token of trailing annotations like !, ?, !?, ?!.
 */
export function cleanSan(token) {
  if (!token) return '';
  return token
    .replace(/0-0-0/g, 'O-O-O')
    .replace(/0-0/g, 'O-O')
    .replace(/[!?]+$/g, '')
    .trim();
}

/**
 * Check whether a token looks like a valid SAN move.
 */
export function isLikelySan(token) {
  const san = cleanSan(token);
  if (!san) return false;
  return /^(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?)$/.test(san);
}

/**
 * Extract mainline SAN moves and result from raw PGN text.
 */
export function parsePgnMovetext(pgn) {
  const body = stripPgnHeaders(pgn);
  const clean = stripCommentsAndVariations(body);
  const tokens = clean.split(/\s+/).filter(Boolean);
  const moves = [];
  let result = null;

  for (const rawToken of tokens) {
    if (RESULT_TOKENS.has(rawToken)) {
      result = rawToken;
      continue;
    }
    // Strip leading move numbers attached to SAN (e.g. "1.e4" or "12...Nf6").
    const stripped = rawToken.replace(/^\d+\.{1,3}/, '');
    if (!stripped) continue;
    // Skip numeric annotation glyphs ($1, $4, etc.).
    if (/^\$\d+$/.test(stripped)) continue;
    // Skip standalone ellipses.
    if (/^\.+$/.test(stripped)) continue;

    if (RESULT_TOKENS.has(stripped)) {
      result = stripped;
      continue;
    }

    const san = cleanSan(stripped);
    if (isLikelySan(san)) {
      moves.push(san);
    }
  }

  return { moves, result };
}

/**
 * Extract just the mainline SAN move list from a PGN string.
 */
export function extractPgnMoves(pgn) {
  return parsePgnMovetext(pgn).moves;
}

/**
 * Normalize common result representations to standard PGN result token.
 */
export function normalizeResult(value) {
  if (!value) return null;
  const s = String(value).trim();
  if (RESULT_TOKENS.has(s)) return s;
  if (s === '½-½' || s === '0.5-0.5' || s === '1/2 - 1/2') return '1/2-1/2';
  if (/^1\s*-\s*0$/.test(s)) return '1-0';
  if (/^0\s*-\s*1$/.test(s)) return '0-1';
  if (/^1\/2\s*-\s*1\/2$/.test(s)) return '1/2-1/2';
  if (/\bwhite won\b/i.test(s)) return '1-0';
  if (/\bblack won\b/i.test(s)) return '0-1';
  if (/\b(draw|drawn|stalemate|repetition|insufficient material|50-move)\b/i.test(s)) return '1/2-1/2';
  return null;
}

/**
 * Escape a PGN header value.
 */
function escapeHeaderValue(val) {
  return String(val ?? '?')
    .replace(/\r?\n/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .trim();
}

/**
 * Build a clean standard-compliant PGN string from headers and moves.
 */
export function buildPgn({ headers = {}, moves = [], result = null } = {}) {
  const today = new Date();
  const defaultDate = [
    today.getUTCFullYear(),
    String(today.getUTCMonth() + 1).padStart(2, '0'),
    String(today.getUTCDate()).padStart(2, '0'),
  ].join('.');

  const resolvedResult = normalizeResult(result || headers.Result) || '*';

  const merged = {
    Event: headers.Event || 'Chess.com Game',
    Site: headers.Site || 'https://www.chess.com',
    Date: headers.Date || defaultDate,
    Round: headers.Round || '-',
    White: headers.White || 'White',
    Black: headers.Black || 'Black',
    Result: resolvedResult,
  };

  for (const [k, v] of Object.entries(headers)) {
    if (k in merged || v == null || String(v).trim() === '') continue;
    merged[k] = v;
  }

  const headerLines = Object.entries(merged).map(
    ([k, v]) => `[${k} "${escapeHeaderValue(v)}"]`
  );

  const movetextParts = [];
  for (let i = 0; i < moves.length; i += 1) {
    const san = cleanSan(moves[i]);
    if (!san) continue;
    if (i % 2 === 0) {
      movetextParts.push(`${Math.floor(i / 2) + 1}. ${san}`);
    } else {
      movetextParts.push(san);
    }
  }
  movetextParts.push(resolvedResult);

  // Wrap movetext loosely around 80 chars for readability.
  const wrappedLines = [];
  let line = '';
  for (const part of movetextParts) {
    if (!line) {
      line = part;
    } else if (line.length + 1 + part.length > 80) {
      wrappedLines.push(line);
      line = part;
    } else {
      line += ` ${part}`;
    }
  }
  if (line) wrappedLines.push(line);

  return `${headerLines.join('\n')}\n\n${wrappedLines.join('\n')}\n`;
}

/**
 * Normalize line endings and ensure a valid trailing result token.
 */
export function sanitizePgn(rawPgn) {
  if (!rawPgn || typeof rawPgn !== 'string') return '';
  let pgn = rawPgn.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  const headers = parsePgnHeaders(pgn);
  const { moves, result } = parsePgnMovetext(pgn);
  const finalResult = normalizeResult(result || headers.Result) || '*';

  // If the PGN already looks cleanly structured with headers, preserve it (just ensure result).
  if (Object.keys(headers).length > 0 && moves.length > 0) {
    const body = stripPgnHeaders(pgn);
    const hasTrailingResult = /(?:1-0|0-1|1\/2-1\/2|\*)\s*$/.test(body);
    return hasTrailingResult ? `${pgn}\n` : `${pgn} ${finalResult}\n`;
  }

  // Otherwise rebuild into clean PGN for reliable Lichess import.
  if (moves.length > 0) {
    return buildPgn({ headers, moves, result: finalResult });
  }
  return pgn;
}

/**
 * Validate raw PGN input before sending to Lichess.
 */
export function validatePgn(rawPgn, minPlies = 2) {
  const pgn = sanitizePgn(rawPgn);
  if (!pgn) {
    return { ok: false, reason: 'Empty PGN.', pgn: '', headers: {}, moves: [], result: null };
  }
  const headers = parsePgnHeaders(pgn);
  const { moves, result } = parsePgnMovetext(pgn);
  if (moves.length < minPlies) {
    return {
      ok: false,
      reason: `Game has only ${moves.length} move${moves.length === 1 ? '' : 's'} (need at least ${minPlies} half-moves to analyze).`,
      pgn,
      headers,
      moves,
      result: normalizeResult(result || headers.Result),
    };
  }
  return {
    ok: true,
    reason: null,
    pgn,
    headers,
    moves,
    result: normalizeResult(result || headers.Result) || '*',
  };
}

/**
 * Extract numeric game ID and game type from a Chess.com URL.
 */
export function extractChessComGameId(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return null;
  let pathname;
  try {
    pathname = new URL(urlStr).pathname;
  } catch {
    pathname = urlStr;
  }

  const patterns = [
    { re: /\/analysis\/game\/(live|daily|computer)\/(\d+)/i, typeIdx: 1, idIdx: 2 },
    { re: /\/game\/(live|daily|computer)\/(\d+)/i, typeIdx: 1, idIdx: 2 },
    { re: /\/(live|daily)\/game\/(\d+)/i, typeIdx: 1, idIdx: 2 },
    { re: /\/game\/(\d+)/i, typeIdx: null, idIdx: 1 },
  ];

  for (const { re, typeIdx, idIdx } of patterns) {
    const match = pathname.match(re);
    if (match) {
      return {
        gameId: match[idIdx],
        gameType: typeIdx ? match[typeIdx].toLowerCase() : 'game',
      };
    }
  }
  return null;
}

/**
 * Extract the canonical 8-char Lichess game ID from a URL (supports 8-char and 12-char IDs).
 */
export function extractLichessGameId(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    return null;
  }
  if (!/(^|\.)lichess\.org$/i.test(parsed.hostname)) return null;

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0) return null;

  const GAME_ID_RE = /^[A-Za-z0-9]{8}(?:[A-Za-z0-9]{4})?$/;
  const ALLOWED_SECOND = /^(white|black|analysis|review|overview|practice)$/i;

  const first = segments[0];
  const firstLower = first.toLowerCase();

  // Handle /game/{id} or /import/{id} routes if ever encountered.
  if ((firstLower === 'game' || firstLower === 'import') && segments.length >= 2) {
    if (GAME_ID_RE.test(segments[1])) {
      return segments[1].slice(0, 8);
    }
    return null;
  }

  if (LICHESS_RESERVED_PATHS.has(firstLower)) return null;
  if (!GAME_ID_RE.test(first)) return null;
  if (segments.length > 2) return null;
  if (segments.length === 2 && !ALLOWED_SECOND.test(segments[1])) return null;

  return first.slice(0, 8);
}

/**
 * Build canonical chess.com game URL.
 */
export function buildChessComGameUrl(gameId, gameType = 'live') {
  const safeType = gameType === 'daily' ? 'daily' : 'live';
  return `https://www.chess.com/game/${safeType}/${gameId}`;
}

/**
 * Determine user color ('white' | 'black' | null) given player names and target username.
 */
export function detectUserColor(whiteName, blackName, username) {
  if (!username) return null;
  const target = String(username).trim().toLowerCase();
  if (!target) return null;
  if (whiteName && String(whiteName).trim().toLowerCase() === target) return 'white';
  if (blackName && String(blackName).trim().toLowerCase() === target) return 'black';
  return null;
}
