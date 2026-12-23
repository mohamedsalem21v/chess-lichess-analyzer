// Lichess computer analysis parser and formatting helpers (ES module).

import {
  cleanSan,
  isLikelySan,
  normalizeResult,
  parsePgnHeaders,
  parsePgnMovetext,
} from './pgn-utils.js';

const INITIAL_EVAL_CP = 15; // Typical small White opening edge matching Lichess start.

function clamp(num, min, max) {
  return Math.max(min, Math.min(max, num));
}

/**
 * Lichess open-source win probability formula (0..100 from White's perspective).
 */
export function cpToWinPercent(cp) {
  const clamped = clamp(cp, -1000, 1000);
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

/**
 * Convert an evaluation object { evalCp, mate } into win% from White's perspective.
 */
export function evalToWinPercent(evalCp, mate) {
  if (typeof mate === 'number' && !Number.isNaN(mate)) {
    if (mate === 0) return 50;
    return mate > 0 ? 100 : 0;
  }
  if (typeof evalCp === 'number' && !Number.isNaN(evalCp)) {
    return cpToWinPercent(evalCp);
  }
  return 50;
}

/**
 * Lichess open-source per-move accuracy formula from win% drop.
 */
export function winDropToAccuracy(winBefore, winAfter) {
  const drop = Math.max(0, winBefore - winAfter);
  const raw = 103.1668 * Math.exp(-0.04354 * drop) - 3.1669;
  return clamp(raw, 0, 100);
}

/**
 * Compute normalized chart value in [-1, 1] from White's perspective.
 */
export function evalToNormalized(evalCp, mate) {
  const win = evalToWinPercent(evalCp, mate);
  return clamp((win - 50) / 50, -1, 1);
}

/**
 * Human-readable evaluation string (+1.4, -0.2, 0.0, M3, -M2).
 */
export function formatEval(evalCp, mate) {
  if (typeof mate === 'number' && !Number.isNaN(mate)) {
    if (mate === 0) return '#';
    return mate > 0 ? `M${mate}` : `-M${Math.abs(mate)}`;
  }
  if (typeof evalCp === 'number' && !Number.isNaN(evalCp)) {
    const tenths = Math.round(evalCp / 10) / 10;
    if (Math.abs(tenths) < 0.05) return '0.0';
    return `${tenths > 0 ? '+' : ''}${tenths.toFixed(1)}`;
  }
  return '–';
}

/**
 * Compute side summary stats (accuracy, acpl, inaccuracy, mistake, blunder)
 * from per-move White-perspective evaluations when Lichess summary fields are absent.
 */
function computeDerivedSideMetrics(evalSeries, color) {
  const isWhite = color === 'white';
  const moveAccuracies = [];
  const cpLosses = [];
  let inaccuracy = 0;
  let mistake = 0;
  let blunder = 0;

  // Approximate Lichess win% thresholds for fallback classification.
  const winDropsForWeights = [];

  for (let i = 0; i < evalSeries.length; i += 1) {
    const entry = evalSeries[i];
    if (entry.color !== color) continue;

    if (entry.judgment === 'Inaccuracy') inaccuracy += 1;
    else if (entry.judgment === 'Mistake') mistake += 1;
    else if (entry.judgment === 'Blunder') blunder += 1;

    const prevEntry = i > 0 ? evalSeries[i - 1] : null;
    const prevCp = prevEntry ? prevEntry.evalCp : INITIAL_EVAL_CP;
    const prevMate = prevEntry ? prevEntry.mate : null;

    if (
      (entry.evalCp == null && entry.mate == null) ||
      (prevCp == null && prevMate == null)
    ) {
      continue;
    }

    const prevWinWhite = evalToWinPercent(prevCp, prevMate);
    const currWinWhite = evalToWinPercent(entry.evalCp, entry.mate);
    const winBefore = isWhite ? prevWinWhite : 100 - prevWinWhite;
    const winAfter = isWhite ? currWinWhite : 100 - currWinWhite;

    const acc = winDropToAccuracy(winBefore, winAfter);
    moveAccuracies.push(acc);
    winDropsForWeights.push(Math.abs(winBefore - winAfter));

    // Centipawn loss clamped to [0, 1000].
    const prevCpEffective = prevMate != null ? (prevMate > 0 ? 1000 : -1000) : clamp(prevCp, -1000, 1000);
    const currCpEffective = entry.mate != null ? (entry.mate > 0 ? 1000 : -1000) : clamp(entry.evalCp, -1000, 1000);
    const cpLoss = isWhite ? prevCpEffective - currCpEffective : currCpEffective - prevCpEffective;
    cpLosses.push(clamp(cpLoss, 0, 1000));
  }

  let accuracy = null;
  if (moveAccuracies.length > 0) {
    // Volatility-weighted + harmonic mean blend (approximates Lichess AccuracyPercent).
    const avg = moveAccuracies.reduce((a, b) => a + b, 0) / moveAccuracies.length;
    let wSum = 0;
    let wTotal = 0;
    for (let i = 0; i < moveAccuracies.length; i += 1) {
      const weight = clamp(winDropsForWeights[i], 0.5, 12);
      wSum += moveAccuracies[i] * weight;
      wTotal += weight;
    }
    const weighted = wTotal > 0 ? wSum / wTotal : avg;
    const harmonicDenom = moveAccuracies.reduce((acc, v) => acc + 1 / Math.max(v, 5), 0);
    const harmonic = moveAccuracies.length / harmonicDenom;
    accuracy = Math.round(((weighted + harmonic) / 2) * 10) / 10;
    accuracy = clamp(accuracy, 0, 100);
  }

  const acpl =
    cpLosses.length > 0
      ? Math.round(cpLosses.reduce((a, b) => a + b, 0) / cpLosses.length)
      : null;

  return { accuracy, acpl, inaccuracy, mistake, blunder };
}

/**
 * Derive judgment from win% drop when no explicit judgment is supplied.
 */
function inferJudgmentFromWinDrop(winBefore, winAfter) {
  const drop = winBefore - winAfter;
  if (drop >= 20) return 'Blunder';
  if (drop >= 10) return 'Mistake';
  if (drop >= 5) return 'Inaccuracy';
  return null;
}

/**
 * Extract best SAN move from variation string or judgment comment.
 */
function extractBestSan(analysisItem) {
  if (!analysisItem) return null;
  if (typeof analysisItem.variation === 'string' && analysisItem.variation.trim()) {
    const first = cleanSan(analysisItem.variation.trim().split(/\s+/)[0]);
    if (isLikelySan(first)) return first;
  }
  const comment = analysisItem.judgment && analysisItem.judgment.comment;
  if (typeof comment === 'string') {
    const match = comment.match(/(?:Inaccuracy|Mistake|Blunder)\.\s+([^\s]+)\s+was best/i);
    if (match) {
      const candidate = cleanSan(match[1]);
      if (isLikelySan(candidate)) return candidate;
    }
  }
  if (typeof analysisItem.best === 'string' && analysisItem.best.trim()) {
    return analysisItem.best.trim();
  }
  return null;
}

/**
 * Determine whether a Lichess JSON export contains completed server computer analysis.
 */
export function isLichessAnalysisComplete(json) {
  if (!json || typeof json !== 'object') return false;
  const hasAnalysisArray = Array.isArray(json.analysis) && json.analysis.length > 0;
  const whiteStats = json.players?.white?.analysis;
  const blackStats = json.players?.black?.analysis;
  const hasPlayerStats = Boolean(
    (whiteStats && typeof whiteStats.acpl === 'number') ||
    (blackStats && typeof blackStats.acpl === 'number')
  );

  if (hasPlayerStats && hasAnalysisArray) return true;

  // Sometimes a very short game or mate-line has analysis entries matching move count.
  if (hasAnalysisArray) {
    const movesCount = typeof json.moves === 'string' && json.moves.trim()
      ? json.moves.trim().split(/\s+/).length
      : 0;
    if (movesCount > 0 && json.analysis.length >= Math.max(2, movesCount - 2)) {
      return true;
    }
  }
  return false;
}

/**
 * Normalize a Lichess JSON game export into our extension's result shape.
 */
export function parseLichessGameJson(json, fallbackPgn = '') {
  if (!json || typeof json !== 'object') return null;

  const fallbackHeaders = fallbackPgn ? parsePgnHeaders(fallbackPgn) : {};
  const fallbackMoves = fallbackPgn ? parsePgnMovetext(fallbackPgn).moves : [];
  const moves =
    typeof json.moves === 'string' && json.moves.trim()
      ? json.moves.trim().split(/\s+/)
      : fallbackMoves;

  const rawAnalysis = Array.isArray(json.analysis) ? json.analysis : [];
  const evalSeries = [];
  let prevCp = INITIAL_EVAL_CP;
  let prevMate = null;

  for (let i = 0; i < moves.length; i += 1) {
    const san = moves[i];
    const color = i % 2 === 0 ? 'white' : 'black';
    const moveNumber = Math.floor(i / 2) + 1;
    const ply = i + 1;
    const item = rawAnalysis[i] || null;

    const evalCp = item && typeof item.eval === 'number' ? item.eval : null;
    const mate = item && typeof item.mate === 'number' ? item.mate : null;
    const hasEval = evalCp !== null || mate !== null;

    let judgment = item?.judgment?.name || null;
    const prevEvalDisplay = formatEval(prevCp, prevMate);
    const displayEval = hasEval ? formatEval(evalCp, mate) : '–';

    // Keep track of eval swing only when both sides exist.
    const prevWinWhite = evalToWinPercent(prevCp, prevMate);
    const currWinWhite = hasEval ? evalToWinPercent(evalCp, mate) : prevWinWhite;
    const winBefore = color === 'white' ? prevWinWhite : 100 - prevWinWhite;
    const winAfter = color === 'white' ? currWinWhite : 100 - currWinWhite;
    const winDrop = hasEval ? Math.max(0, Math.round((winBefore - winAfter) * 10) / 10) : 0;

    evalSeries.push({
      ply,
      moveNumber,
      color,
      san,
      evalCp,
      mate,
      prevDisplayEval: prevEvalDisplay,
      displayEval,
      norm: hasEval ? evalToNormalized(evalCp, mate) : evalToNormalized(prevCp, prevMate),
      judgment,
      bestSan: extractBestSan(item),
      variation: item?.variation || null,
      comment: item?.judgment?.comment || null,
      winDrop,
    });

    if (hasEval) {
      prevCp = evalCp;
      prevMate = mate;
    }
  }

  const derivedWhite = computeDerivedSideMetrics(evalSeries, 'white');
  const derivedBlack = computeDerivedSideMetrics(evalSeries, 'black');

  const serverWhite = json.players?.white?.analysis || null;
  const serverBlack = json.players?.black?.analysis || null;

  const whiteName =
    json.players?.white?.user?.name ||
    json.players?.white?.name ||
    fallbackHeaders.White ||
    'White';
  const blackName =
    json.players?.black?.user?.name ||
    json.players?.black?.name ||
    fallbackHeaders.Black ||
    'Black';

  const resultToken =
    json.winner === 'white'
      ? '1-0'
      : json.winner === 'black'
        ? '0-1'
        : json.status === 'draw' || json.status === 'stalemate'
          ? '1/2-1/2'
          : normalizeResult(fallbackHeaders.Result) || '*';

  const gameId = json.id || null;
  const hasServerAccuracy =
    typeof serverWhite?.accuracy === 'number' || typeof json.players?.white?.accuracy === 'number';

  const resolveSide = (sideJson, serverAnalysis, derived, fallbackName, fallbackRating) => {
    const rawAccuracy =
      typeof serverAnalysis?.accuracy === 'number'
        ? serverAnalysis.accuracy
        : typeof sideJson?.accuracy === 'number'
          ? sideJson.accuracy
          : derived.accuracy;

    return {
      name: fallbackName,
      rating: sideJson?.rating ?? (fallbackRating ? Number(fallbackRating) || null : null),
      accuracy: typeof rawAccuracy === 'number' ? Math.round(rawAccuracy * 10) / 10 : null,
      acpl: typeof serverAnalysis?.acpl === 'number' ? serverAnalysis.acpl : derived.acpl,
      inaccuracy:
        typeof serverAnalysis?.inaccuracy === 'number'
          ? serverAnalysis.inaccuracy
          : derived.inaccuracy,
      mistake:
        typeof serverAnalysis?.mistake === 'number'
          ? serverAnalysis.mistake
          : derived.mistake,
      blunder:
        typeof serverAnalysis?.blunder === 'number'
          ? serverAnalysis.blunder
          : derived.blunder,
    };
  };

  const keyMoments = evalSeries.filter(
    (m) => m.judgment === 'Inaccuracy' || m.judgment === 'Mistake' || m.judgment === 'Blunder'
  );

  const hasAnalysis = rawAnalysis.length > 0 || Boolean(serverWhite || serverBlack);

  return {
    lichessGameId: gameId,
    lichessUrl: gameId ? `https://lichess.org/${gameId}` : null,
    opening: json.opening
      ? { eco: json.opening.eco || '', name: json.opening.name || '' }
      : fallbackHeaders.Opening
        ? { eco: fallbackHeaders.ECO || '', name: fallbackHeaders.Opening }
        : null,
    result: resultToken,
    status: json.status || null,
    speed: json.speed || null,
    players: {
      white: resolveSide(
        json.players?.white,
        serverWhite,
        derivedWhite,
        whiteName,
        fallbackHeaders.WhiteElo
      ),
      black: resolveSide(
        json.players?.black,
        serverBlack,
        derivedBlack,
        blackName,
        fallbackHeaders.BlackElo
      ),
    },
    evalSeries,
    keyMoments,
    totalMoves: moves.length,
    analyzedPlies: rawAnalysis.length,
    hasAnalysis,
    metricsSource: hasServerAccuracy ? 'lichess' : serverWhite ? 'lichess_mixed' : 'computed_from_evals',
  };
}

/**
 * Parse a Lichess PGN export containing inline `[%eval ...]` comments and NAGs ($2, $4, $6).
 */
export function parseLichessAnnotatedPgn(pgn, meta = {}) {
  if (!pgn || typeof pgn !== 'string') return null;
  const headers = parsePgnHeaders(pgn);
  const body = pgn.replace(/\r\n?/g, '\n').replace(/^\s*\[[^\]]*\]\s*$/gm, '').trim();

  // Walk movetext tokenizing mainline moves, {...} comments, (...) variations, and $NAGs.
  const entries = [];
  let i = 0;
  let parenDepth = 0;
  let current = null;

  const pushCurrent = () => {
    if (current) {
      entries.push(current);
      current = null;
    }
  };

  while (i < body.length) {
    const ch = body[i];

    if (ch === '(') {
      // Save first SAN from variation right after a blunder/mistake as best move hint.
      let j = i + 1;
      parenDepth += 1;
      let varBuf = '';
      while (j < body.length && parenDepth > 0) {
        if (body[j] === '{') {
          while (j < body.length && body[j] !== '}') j += 1;
        } else if (body[j] === '(') {
          parenDepth += 1;
        } else if (body[j] === ')') {
          parenDepth -= 1;
        } else if (parenDepth === 1) {
          varBuf += body[j];
        }
        j += 1;
      }
      if (current && !current.bestSan) {
        const varTokens = varBuf
          .split(/\s+/)
          .map((t) => t.replace(/^\d+\.{1,3}/, ''))
          .filter(Boolean);
        for (const vt of varTokens) {
          const cleaned = cleanSan(vt);
          if (isLikelySan(cleaned)) {
            current.bestSan = cleaned;
            break;
          }
        }
      }
      i = j;
      continue;
    }

    if (ch === '{') {
      const end = body.indexOf('}', i + 1);
      const commentText = end === -1 ? body.slice(i + 1) : body.slice(i + 1, end);
      if (current) {
        current.rawComment = current.rawComment
          ? `${current.rawComment} ${commentText.trim()}`
          : commentText.trim();
        const evalMatch = commentText.match(/\[%eval\s+(#?-?\d+(?:\.\d+)?)\]/i);
        if (evalMatch) {
          const token = evalMatch[1];
          if (token.startsWith('#')) {
            current.mate = parseInt(token.slice(1), 10);
            current.evalCp = null;
          } else {
            current.evalCp = Math.round(parseFloat(token) * 100);
            current.mate = null;
          }
        }
        if (/Blunder\./i.test(commentText)) current.judgment = 'Blunder';
        else if (/Mistake\./i.test(commentText)) current.judgment = 'Mistake';
        else if (/Inaccuracy\./i.test(commentText)) current.judgment = 'Inaccuracy';

        const bestMatch = commentText.match(/(?:Inaccuracy|Mistake|Blunder)\.\s+([^\s]+)\s+was best/i);
        if (bestMatch) {
          const candidate = cleanSan(bestMatch[1]);
          if (isLikelySan(candidate)) current.bestSan = candidate;
        }
      }
      i = end === -1 ? body.length : end + 1;
      continue;
    }

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    let j = i;
    while (j < body.length && !/[\s{}()]/.test(body[j])) j += 1;
    const rawToken = body.slice(i, j);
    i = j;

    if (!rawToken) continue;
    if (/^(?:1-0|0-1|1\/2-1\/2|\*)$/.test(rawToken)) continue;
    if (/^\d+\.+$/.test(rawToken) || /^\.+$/.test(rawToken)) continue;

    if (/^\$\d+$/.test(rawToken)) {
      if (current) {
        if (rawToken === '$6') current.judgment = 'Inaccuracy';
        else if (rawToken === '$2') current.judgment = 'Mistake';
        else if (rawToken === '$4') current.judgment = 'Blunder';
      }
      continue;
    }

    const stripped = rawToken.replace(/^\d+\.{1,3}/, '');
    if (!stripped) continue;

    let inlineJudgment = null;
    if (stripped.endsWith('??')) inlineJudgment = 'Blunder';
    else if (stripped.endsWith('?')) inlineJudgment = 'Mistake';
    else if (stripped.endsWith('?!')) inlineJudgment = 'Inaccuracy';

    const san = cleanSan(stripped);
    if (isLikelySan(san)) {
      pushCurrent();
      current = {
        san,
        evalCp: null,
        mate: null,
        judgment: inlineJudgment,
        bestSan: null,
        rawComment: '',
      };
    }
  }
  pushCurrent();

  let evalCount = 0;
  let prevCp = INITIAL_EVAL_CP;
  let prevMate = null;
  const evalSeries = [];

  for (let idx = 0; idx < entries.length; idx += 1) {
    const e = entries[idx];
    const color = idx % 2 === 0 ? 'white' : 'black';
    const hasEval = e.evalCp !== null || e.mate !== null;
    if (hasEval) evalCount += 1;

    const prevWinWhite = evalToWinPercent(prevCp, prevMate);
    const currWinWhite = hasEval ? evalToWinPercent(e.evalCp, e.mate) : prevWinWhite;
    const winBefore = color === 'white' ? prevWinWhite : 100 - prevWinWhite;
    const winAfter = color === 'white' ? currWinWhite : 100 - currWinWhite;
    const winDrop = hasEval ? Math.max(0, Math.round((winBefore - winAfter) * 10) / 10) : 0;

    const judgment =
      e.judgment || (hasEval ? inferJudgmentFromWinDrop(winBefore, winAfter) : null);

    evalSeries.push({
      ply: idx + 1,
      moveNumber: Math.floor(idx / 2) + 1,
      color,
      san: e.san,
      evalCp: e.evalCp,
      mate: e.mate,
      prevDisplayEval: formatEval(prevCp, prevMate),
      displayEval: hasEval ? formatEval(e.evalCp, e.mate) : '–',
      norm: hasEval ? evalToNormalized(e.evalCp, e.mate) : evalToNormalized(prevCp, prevMate),
      judgment,
      bestSan: e.bestSan || null,
      variation: null,
      comment: e.rawComment ? e.rawComment.replace(/\[%[^\]]+\]/g, '').trim() || null : null,
      winDrop,
    });

    if (hasEval) {
      prevCp = e.evalCp;
      prevMate = e.mate;
    }
  }

  if (evalCount === 0) return null;

  const whiteMetrics = computeDerivedSideMetrics(evalSeries, 'white');
  const blackMetrics = computeDerivedSideMetrics(evalSeries, 'black');
  const gameId = meta.lichessGameId || null;

  return {
    lichessGameId: gameId,
    lichessUrl: meta.lichessUrl || (gameId ? `https://lichess.org/${gameId}` : null),
    opening: headers.Opening
      ? { eco: headers.ECO || '', name: headers.Opening }
      : null,
    result: normalizeResult(headers.Result) || '*',
    status: headers.Termination || null,
    speed: null,
    players: {
      white: {
        name: headers.White || 'White',
        rating: headers.WhiteElo ? Number(headers.WhiteElo) || null : null,
        ...whiteMetrics,
      },
      black: {
        name: headers.Black || 'Black',
        rating: headers.BlackElo ? Number(headers.BlackElo) || null : null,
        ...blackMetrics,
      },
    },
    evalSeries,
    keyMoments: evalSeries.filter(
      (m) => m.judgment === 'Inaccuracy' || m.judgment === 'Mistake' || m.judgment === 'Blunder'
    ),
    totalMoves: evalSeries.length,
    analyzedPlies: evalCount,
    hasAnalysis: true,
    metricsSource: 'computed_from_evals',
  };
}

/**
 * Format a compact plain-text summary suitable for copying to clipboard.
 */
export function formatSummaryText(result, userColor = null) {
  if (!result) return '';
  const w = result.players.white;
  const b = result.players.black;
  const lines = [
    `Lichess Computer Analysis: ${w.name} vs ${b.name} (${result.result})`,
  ];
  if (result.opening?.name) {
    lines.push(`Opening: ${result.opening.eco ? `${result.opening.eco} ` : ''}${result.opening.name}`);
  }
  const fmtSide = (label, side, isYou) =>
    `${label}${isYou ? ' (You)' : ''}: ${side.name} — Accuracy: ${side.accuracy != null ? `${side.accuracy}%` : '–'}, ACPL: ${side.acpl != null ? side.acpl : '–'} | ${side.inaccuracy}?! ${side.mistake}? ${side.blunder}??`;
  lines.push(fmtSide('White', w, userColor === 'white'));
  lines.push(fmtSide('Black', b, userColor === 'black'));

  const major = (result.keyMoments || []).filter(
    (m) => m.judgment === 'Blunder' || m.judgment === 'Mistake'
  );
  if (major.length > 0) {
    lines.push('');
    lines.push('Key Mistakes & Blunders:');
    for (const m of major.slice(0, 8)) {
      const prefix = m.color === 'white' ? `${m.moveNumber}.` : `${m.moveNumber}...`;
      const glyph = m.judgment === 'Blunder' ? '??' : '?';
      const best = m.bestSan ? ` (Best: ${m.bestSan})` : '';
      lines.push(`- ${prefix} ${m.san}${glyph} [${m.prevDisplayEval} → ${m.displayEval}]${best}`);
    }
  }
  if (result.lichessUrl) {
    lines.push('');
    lines.push(`Full analysis: ${result.lichessUrl}`);
  }
  return lines.join('\n');
}

/**
 * Format move glyph for a Lichess judgment.
 */
export function judgmentGlyph(judgment) {
  if (judgment === 'Blunder') return '??';
  if (judgment === 'Mistake') return '?';
  if (judgment === 'Inaccuracy') return '?!';
  return '';
}
