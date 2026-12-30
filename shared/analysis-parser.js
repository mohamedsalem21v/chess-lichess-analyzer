// Lichess computer analysis parser and formatting helpers (ES module).

import {
  cleanSan,
  hashString,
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
 * Lichess open-source raw winning chances in [-1, +1] (scalachess WinPercent.winningChances).
 * Intentionally does NOT clamp cp to ±1000 so CpAdvice matches Advice.scala on large evals.
 */
function rawCpToWinningChances(cp) {
  const MULTIPLIER = -0.00368208; // https://github.com/lichess-org/lila/pull/11148
  return clamp(2 / (1 + Math.exp(MULTIPLIER * cp)) - 1, -1, 1);
}

/**
 * Lichess open-source win probability formula (0..100 from White's perspective).
 * Clamps cp to ±1000 for Accuracy, ACPL, and graph normalization (WinPercent.fromCentiPawns).
 */
export function cpToWinPercent(cp) {
  return 50 + 50 * rawCpToWinningChances(clamp(cp, -1000, 1000));
}

/**
 * Convert an evaluation { evalCp, mate } into effective centipawns clamped to [-1000, 1000]
 * from White's perspective, matching scalachess Eval.Cp.CEILING and WinPercent.fromMate.
 *
 * Lichess exports `mate: 0` when the side TO MOVE is checkmated (the opponent of `moverColor`):
 * - If `moverColor === 'white'`, White delivered checkmate (White won: +1000).
 * - If `moverColor === 'black'`, Black delivered checkmate (White lost: -1000).
 * - If `moverColor` is omitted/invalid, perspective is ambiguous, so returns `null`
 *   rather than silently assuming either side lost.
 */
function evalToEffectiveCp(evalCp, mate, moverColor = null) {
  if (typeof mate === 'number' && !Number.isNaN(mate)) {
    if (mate === 0) {
      if (moverColor === 'white') return 1000;
      if (moverColor === 'black') return -1000;
      return null;
    }
    return mate > 0 ? 1000 : -1000;
  }
  if (typeof evalCp === 'number' && !Number.isNaN(evalCp)) {
    return clamp(evalCp, -1000, 1000);
  }
  return null;
}

/**
 * Convert an evaluation { evalCp, mate } into win% (0..100) from White's perspective.
 * Uses scalachess WinPercent.fromMate semantics (±1000 cp ceiling).
 * Pass `moverColor` ('white' | 'black') when known so `mate: 0` reflects the winning side;
 * returns `null` for `mate: 0` when `moverColor` is missing/invalid.
 */
export function evalToWinPercent(evalCp, mate, moverColor = null) {
  if (mate === 0 && moverColor !== 'white' && moverColor !== 'black') {
    return null;
  }
  const effectiveCp = evalToEffectiveCp(evalCp, mate, moverColor);
  if (effectiveCp !== null) {
    return cpToWinPercent(effectiveCp);
  }
  return 50;
}

/**
 * Lichess open-source per-move accuracy formula from win% before/after (AccuracyPercent.scala).
 */
export function winDropToAccuracy(winBefore, winAfter) {
  if (winAfter >= winBefore) return 100;
  const drop = winBefore - winAfter;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * drop) - 3.166924740191411;
  return clamp(raw + 1, 0, 100);
}

/**
 * Compute normalized chart value in [-1, 1] from White's perspective.
 * Returns `null` when `mate === 0` is given without a valid `moverColor`.
 */
export function evalToNormalized(evalCp, mate, moverColor = null) {
  const win = evalToWinPercent(evalCp, mate, moverColor);
  if (win === null) return null;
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

function standardDeviation(values) {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Compute side summary stats (accuracy, acpl, inaccuracy, mistake, blunder)
 * from per-move White-perspective evaluations when Lichess summary fields are absent.
 * Mirrors lila's AccuracyPercent.gameAccuracy and AccuracyCP.mean semantics.
 */
function computeDerivedSideMetrics(evalSeries, color) {
  const isWhite = color === 'white';
  const moveAccuracies = [];
  const moveWeights = [];
  const cpLosses = [];
  let inaccuracy = 0;
  let mistake = 0;
  let blunder = 0;

  // Build White-perspective WinPercent list seeded with initial position (cp = 15).
  // Missing evaluations remain `null` and are never coerced to 0 or 50.
  const allWinPercents = [cpToWinPercent(INITIAL_EVAL_CP)];
  for (let i = 0; i < evalSeries.length; i += 1) {
    const entry = evalSeries[i];
    const effectiveCp = evalToEffectiveCp(entry.evalCp, entry.mate, entry.color);
    allWinPercents.push(effectiveCp !== null ? cpToWinPercent(effectiveCp) : null);
  }

  // Sliding-window volatility weights matching AccuracyPercent.scala:
  // windowSize = ((cps.size - 1) / 10).squeeze(2, 8)
  // windows = fill(min(windowSize, len) - 2, take(windowSize)) ::: sliding(windowSize)
  const windowSize = clamp(Math.floor((allWinPercents.length - 1) / 10), 2, 8);
  const padCount = Math.max(0, Math.min(windowSize, allWinPercents.length) - 2);
  const windows = [];
  if (allWinPercents.length >= windowSize) {
    const firstWindow = allWinPercents.slice(0, windowSize);
    for (let i = 0; i < padCount; i += 1) {
      windows.push(firstWindow);
    }
    for (let i = 0; i + windowSize <= allWinPercents.length; i += 1) {
      windows.push(allWinPercents.slice(i, i + windowSize));
    }
  }
  const weights = windows.map((xs) => {
    if (xs.some((v) => v === null)) return null;
    return clamp(standardDeviation(xs), 0.5, 12);
  });

  for (let i = 0; i < evalSeries.length; i += 1) {
    const entry = evalSeries[i];
    if (entry.color !== color) continue;

    if (entry.judgment === 'Inaccuracy') inaccuracy += 1;
    else if (entry.judgment === 'Mistake') mistake += 1;
    else if (entry.judgment === 'Blunder') blunder += 1;

    const prevEntry = i > 0 ? evalSeries[i - 1] : null;
    const prevCpEffective = prevEntry
      ? evalToEffectiveCp(prevEntry.evalCp, prevEntry.mate, prevEntry.color)
      : clamp(INITIAL_EVAL_CP, -1000, 1000);
    const currCpEffective = evalToEffectiveCp(entry.evalCp, entry.mate, entry.color);

    if (prevCpEffective === null || currCpEffective === null) {
      continue;
    }

    // Clamp individual evaluations to [-1000, 1000] BEFORE subtracting (AccuracyCP.scala);
    // only floor the loss at 0, so a swing from +1000 to -1000 yields 2000 cp loss.
    const cpLoss = isWhite ? prevCpEffective - currCpEffective : currCpEffective - prevCpEffective;
    cpLosses.push(Math.max(0, cpLoss));

    const prevWinWhite = allWinPercents[i];
    const currWinWhite = allWinPercents[i + 1];
    const weight = weights[i];
    if (prevWinWhite === null || currWinWhite === null || weight == null) {
      continue;
    }

    const winBefore = isWhite ? prevWinWhite : 100 - prevWinWhite;
    const winAfter = isWhite ? currWinWhite : 100 - currWinWhite;
    moveAccuracies.push(winDropToAccuracy(winBefore, winAfter));
    moveWeights.push(weight);
  }

  let accuracy = null;
  if (moveAccuracies.length > 0) {
    // Mean of volatility-weighted mean (original un-floored accuracies) and harmonic mean
    // (scalalib Maths.harmonicMean applies Math.max(1, v) to harmonic-mean inputs only).
    let wSum = 0;
    let wTotal = 0;
    for (let i = 0; i < moveAccuracies.length; i += 1) {
      wSum += moveAccuracies[i] * moveWeights[i];
      wTotal += moveWeights[i];
    }
    const weighted = wSum / wTotal;
    const harmonicDenom = moveAccuracies.reduce((acc, v) => acc + 1 / Math.max(1, v), 0);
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
 * Derive move judgment from the immediately preceding and current position evaluations,
 * mirroring lila's Advice.scala (CpAdvice + MateAdvice):
 * - CpAdvice (both evals are cp): winning-chance delta 0.3 / 0.2 / 0.1 on [-1, 1] => 15% / 10% / 5%.
 * - MateAdvice (from mover's POV, using raw unclamped cp):
 *     MateCreated: prevPovCp < -999 => Inaccuracy, < -700 => Mistake, else Blunder.
 *     MateLost:    currPovCp >  999 => Inaccuracy, >  700 => Mistake, else Blunder.
 * Note: lila gates Advice on `info.hasVariation`; plain [%eval] PGN exports omit that flag.
 */
function inferJudgmentFromEvalTransition(prevCp, prevMate, currCp, currMate, color) {
  const isWhite = color === 'white';
  const prevIsMate = typeof prevMate === 'number' && !Number.isNaN(prevMate);
  const currIsMate = typeof currMate === 'number' && !Number.isNaN(currMate);
  const prevIsCp = !prevIsMate && typeof prevCp === 'number' && !Number.isNaN(prevCp);
  const currIsCp = !currIsMate && typeof currCp === 'number' && !Number.isNaN(currCp);

  if (prevIsCp && currIsCp) {
    // Advice.scala CpAdvice uses raw winningChances(cp) (NOT ceiled to ±1000).
    const delta =
      (rawCpToWinningChances(currCp) - rawCpToWinningChances(prevCp)) * (isWhite ? -1 : 1);
    if (delta >= 0.3) return 'Blunder';
    if (delta >= 0.2) return 'Mistake';
    if (delta >= 0.1) return 'Inaccuracy';
    return null;
  }

  const toPov = (cp, mate, isAfterMoverMove) => {
    if (typeof mate === 'number' && !Number.isNaN(mate)) {
      if (mate === 0) return { kind: isAfterMoverMove ? 'mate_given' : 'mated' };
      return { kind: 'mate', mate: isWhite ? mate : -mate };
    }
    if (typeof cp === 'number' && !Number.isNaN(cp)) {
      return { kind: 'cp', cp: isWhite ? cp : -cp };
    }
    return null;
  };

  const prevPov = toPov(prevCp, prevMate, false);
  const currPov = toPov(currCp, currMate, true);
  if (!prevPov || !currPov) return null;

  const isMateCreated =
    prevPov.kind === 'cp' &&
    ((currPov.kind === 'mate' && currPov.mate < 0) || currPov.kind === 'mated');
  if (isMateCreated) {
    if (prevPov.cp < -999) return 'Inaccuracy';
    if (prevPov.cp < -700) return 'Mistake';
    return 'Blunder';
  }

  const isMateLost =
    prevPov.kind === 'mate' &&
    prevPov.mate > 0 &&
    (currPov.kind === 'cp' ||
      (currPov.kind === 'mate' && currPov.mate < 0) ||
      currPov.kind === 'mated');
  if (isMateLost) {
    const currPovCpOrZero = currPov.kind === 'cp' ? currPov.cp : 0;
    if (currPovCpOrZero > 999) return 'Inaccuracy';
    if (currPovCpOrZero > 700) return 'Mistake';
    return 'Blunder';
  }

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

function hasNumericEval(item) {
  if (!item || typeof item !== 'object') return false;
  const hasCp = typeof item.eval === 'number' && Number.isFinite(item.eval);
  const hasMate = typeof item.mate === 'number' && Number.isFinite(item.mate);
  return hasCp || hasMate;
}

function getPlyDepth(item, step = null) {
  if (item && typeof item.depth === 'number' && Number.isFinite(item.depth)) return item.depth;
  if (step && typeof step.depth === 'number' && Number.isFinite(step.depth)) return step.depth;
  return null;
}

function getSideAccuracy(sideObj, sideAnalysis) {
  if (sideAnalysis && typeof sideAnalysis.accuracy === 'number' && Number.isFinite(sideAnalysis.accuracy)) {
    return sideAnalysis.accuracy;
  }
  if (sideObj && typeof sideObj.accuracy === 'number' && Number.isFinite(sideObj.accuracy)) {
    return sideObj.accuracy;
  }
  return null;
}

function hasCompleteSideStats(sideObj, sideAnalysis, { requireAccuracy = true } = {}) {
  if (!sideAnalysis || typeof sideAnalysis !== 'object') return false;
  const hasAcpl = typeof sideAnalysis.acpl === 'number' && Number.isFinite(sideAnalysis.acpl);
  const hasCounts =
    typeof sideAnalysis.inaccuracy === 'number' && Number.isFinite(sideAnalysis.inaccuracy) &&
    typeof sideAnalysis.mistake === 'number' && Number.isFinite(sideAnalysis.mistake) &&
    typeof sideAnalysis.blunder === 'number' && Number.isFinite(sideAnalysis.blunder);
  const accuracy = getSideAccuracy(sideObj, sideAnalysis);
  const hasAccuracy = accuracy !== null;
  return hasAcpl && hasCounts && (!requireAccuracy || hasAccuracy);
}

function computeDepthStats(depths) {
  const valid = depths.filter((d) => typeof d === 'number' && Number.isFinite(d));
  if (valid.length === 0) {
    return { hasDepth: false, count: 0, min: null, max: null, avg: null };
  }
  let min = valid[0];
  let max = valid[0];
  let sum = 0;
  for (const d of valid) {
    if (d < min) min = d;
    if (d > max) max = d;
    sum += d;
  }
  return {
    hasDepth: true,
    count: valid.length,
    min,
    max,
    avg: Math.round((sum / valid.length) * 100) / 100,
  };
}

/**
 * Compare two poll snapshots to detect any changes in evaluations, depths, judgments,
 * ACPL, or either player's accuracy.
 */
export function compareAnalysisSnapshots(prevSnapshot, currSnapshot) {
  if (!prevSnapshot || !currSnapshot) {
    return {
      hasPrevious: false,
      evalsChanged: false,
      depthsChanged: false,
      depthIncreased: false,
      whiteAccuracyChanged: false,
      blackAccuracyChanged: false,
      whiteAccuracyDelta: null,
      blackAccuracyDelta: null,
      whiteAcplChanged: false,
      blackAcplChanged: false,
      judgmentsChanged: false,
      evaluatedCountDelta: 0,
      missingEvalCountDelta: 0,
      anyChange: false,
      changedFields: [],
    };
  }

  const changedFields = [];

  const evalsChanged =
    prevSnapshot.evalHash !== currSnapshot.evalHash ||
    prevSnapshot.evaluatedCount !== currSnapshot.evaluatedCount;
  if (evalsChanged) changedFields.push('evals');

  const depthsChanged =
    prevSnapshot.depthHash !== currSnapshot.depthHash ||
    prevSnapshot.depthStats?.min !== currSnapshot.depthStats?.min ||
    prevSnapshot.depthStats?.max !== currSnapshot.depthStats?.max ||
    prevSnapshot.depthStats?.avg !== currSnapshot.depthStats?.avg;
  if (depthsChanged) changedFields.push('depths');

  const prevMax = prevSnapshot.depthStats?.max;
  const currMax = currSnapshot.depthStats?.max;
  const prevAvg = prevSnapshot.depthStats?.avg;
  const currAvg = currSnapshot.depthStats?.avg;
  const prevMin = prevSnapshot.depthStats?.min;
  const currMin = currSnapshot.depthStats?.min;
  const depthIncreased = Boolean(
    depthsChanged &&
    currSnapshot.depthStats?.hasDepth &&
    (
      !prevSnapshot.depthStats?.hasDepth ||
      (currMax != null && prevMax != null && currMax > prevMax) ||
      (currAvg != null && prevAvg != null && currAvg > prevAvg) ||
      (currMin != null && prevMin != null && currMin > prevMin)
    )
  );

  const prevWAcc = prevSnapshot.white?.accuracy ?? null;
  const currWAcc = currSnapshot.white?.accuracy ?? null;
  const prevBAcc = prevSnapshot.black?.accuracy ?? null;
  const currBAcc = currSnapshot.black?.accuracy ?? null;

  const whiteAccuracyChanged = prevWAcc !== currWAcc;
  const blackAccuracyChanged = prevBAcc !== currBAcc;
  if (whiteAccuracyChanged) changedFields.push('white_accuracy');
  if (blackAccuracyChanged) changedFields.push('black_accuracy');

  const whiteAccuracyDelta =
    prevWAcc != null && currWAcc != null ? Math.round((currWAcc - prevWAcc) * 100) / 100 : null;
  const blackAccuracyDelta =
    prevBAcc != null && currBAcc != null ? Math.round((currBAcc - prevBAcc) * 100) / 100 : null;

  const whiteAcplChanged = (prevSnapshot.white?.acpl ?? null) !== (currSnapshot.white?.acpl ?? null);
  const blackAcplChanged = (prevSnapshot.black?.acpl ?? null) !== (currSnapshot.black?.acpl ?? null);
  if (whiteAcplChanged) changedFields.push('white_acpl');
  if (blackAcplChanged) changedFields.push('black_acpl');

  const judgmentsChanged = prevSnapshot.judgmentHash !== currSnapshot.judgmentHash;
  if (judgmentsChanged) changedFields.push('judgments');

  return {
    hasPrevious: true,
    evalsChanged,
    depthsChanged,
    depthIncreased,
    whiteAccuracyChanged,
    blackAccuracyChanged,
    whiteAccuracyDelta,
    blackAccuracyDelta,
    whiteAcplChanged,
    blackAcplChanged,
    judgmentsChanged,
    evaluatedCountDelta: (currSnapshot.evaluatedCount ?? 0) - (prevSnapshot.evaluatedCount ?? 0),
    missingEvalCountDelta: (currSnapshot.missingEvalCount ?? 0) - (prevSnapshot.missingEvalCount ?? 0),
    anyChange: changedFields.length > 0 || prevSnapshot.signature !== currSnapshot.signature,
    changedFields,
  };
}

/**
 * Strictly evaluate whether a Lichess JSON game export contains a structurally complete
 * server analysis, and emit a full-game snapshot covering EVERY ply's eval, depth,
 * judgment, best move, and both players' accuracy/ACPL for cross-poll stability checks.
 */
export function evaluateLichessAnalysisCompletion(json, fallbackPgn = '') {
  const empty = (reason) => ({
    complete: false,
    nearComplete: false,
    hasAnyAnalysis: false,
    reason,
    movesCount: 0,
    analysisLength: 0,
    evaluatedCount: 0,
    missingEvalCount: 0,
    missingInteriorCount: 0,
    lastEvaluatedIndex: -1,
    hasBothSideStats: false,
    hasBothAccuracy: false,
    coverageRatio: 0,
    depthStats: { hasDepth: false, count: 0, min: null, max: null, avg: null },
    white: { acpl: null, accuracy: null, inaccuracy: null, mistake: null, blunder: null, hasStats: false, hasAccuracy: false },
    black: { acpl: null, accuracy: null, inaccuracy: null, mistake: null, blunder: null, hasStats: false, hasAccuracy: false },
    evalHash: '',
    depthHash: '',
    judgmentHash: '',
    signature: '',
    snapshot: null,
  });

  if (!json || typeof json !== 'object') return empty('invalid_json');

  const movesFromJson =
    typeof json.moves === 'string' && json.moves.trim()
      ? json.moves.trim().split(/\s+/).length
      : 0;
  const movesFromPgn = fallbackPgn ? parsePgnMovetext(fallbackPgn).moves.length : 0;
  const movesCount = Math.max(movesFromJson, movesFromPgn);

  const rawAnalysis = Array.isArray(json.analysis) ? json.analysis : [];
  const rawSteps = Array.isArray(json.steps) ? json.steps : [];
  const analysisLength = rawAnalysis.length;

  let evaluatedCount = 0;
  let lastEvaluatedIndex = -1;
  const evalParts = [];
  const depthParts = [];
  const depthValues = [];
  const judgmentParts = [];

  const maxIdx = Math.max(analysisLength, movesCount);
  for (let i = 0; i < maxIdx; i += 1) {
    const item = rawAnalysis[i] || null;
    const step = rawSteps[i] || null;
    if (hasNumericEval(item)) {
      evaluatedCount += 1;
      lastEvaluatedIndex = i;
      evalParts.push(`${i}:${item.eval ?? ''}:${item.mate ?? ''}`);
    } else if (i < movesCount) {
      evalParts.push(`${i}:_`);
    }

    const depth = getPlyDepth(item, step);
    if (depth !== null) {
      depthValues.push(depth);
      depthParts.push(`${i}:${depth}`);
    }

    if (item && (item.judgment?.name || item.best || item.variation)) {
      judgmentParts.push(`${i}:${item.judgment?.name ?? ''}:${item.best ?? ''}:${item.variation ?? ''}`);
    }
  }

  const depthStats = computeDepthStats(depthValues);

  const whiteObj = json.players?.white || null;
  const blackObj = json.players?.black || null;
  const whiteStats = whiteObj?.analysis || null;
  const blackStats = blackObj?.analysis || null;

  const whiteAccuracy = getSideAccuracy(whiteObj, whiteStats);
  const blackAccuracy = getSideAccuracy(blackObj, blackStats);

  const whiteHasStats = hasCompleteSideStats(whiteObj, whiteStats, { requireAccuracy: false });
  const blackHasStats = hasCompleteSideStats(blackObj, blackStats, { requireAccuracy: false });
  const whiteHasAccuracy = hasCompleteSideStats(whiteObj, whiteStats, { requireAccuracy: true });
  const blackHasAccuracy = hasCompleteSideStats(blackObj, blackStats, { requireAccuracy: true });

  const hasBothSideStats = whiteHasStats && blackHasStats;
  const hasBothAccuracy = whiteHasAccuracy && blackHasAccuracy;

  const whiteSummary = {
    acpl: typeof whiteStats?.acpl === 'number' ? whiteStats.acpl : null,
    accuracy: whiteAccuracy,
    inaccuracy: typeof whiteStats?.inaccuracy === 'number' ? whiteStats.inaccuracy : null,
    mistake: typeof whiteStats?.mistake === 'number' ? whiteStats.mistake : null,
    blunder: typeof whiteStats?.blunder === 'number' ? whiteStats.blunder : null,
    hasStats: whiteHasStats,
    hasAccuracy: whiteHasAccuracy,
  };
  const blackSummary = {
    acpl: typeof blackStats?.acpl === 'number' ? blackStats.acpl : null,
    accuracy: blackAccuracy,
    inaccuracy: typeof blackStats?.inaccuracy === 'number' ? blackStats.inaccuracy : null,
    mistake: typeof blackStats?.mistake === 'number' ? blackStats.mistake : null,
    blunder: typeof blackStats?.blunder === 'number' ? blackStats.blunder : null,
    hasStats: blackHasStats,
    hasAccuracy: blackHasAccuracy,
  };

  const hasAnyAnalysis =
    evaluatedCount > 0 ||
    whiteSummary.acpl !== null ||
    blackSummary.acpl !== null ||
    whiteSummary.accuracy !== null ||
    blackSummary.accuracy !== null;

  if (movesCount < 2) {
    return {
      ...empty('insufficient_moves'),
      hasAnyAnalysis,
      analysisLength,
      evaluatedCount,
      lastEvaluatedIndex,
      hasBothSideStats,
      hasBothAccuracy,
      depthStats,
      white: whiteSummary,
      black: blackSummary,
    };
  }

  // Count missing evals across the full game AND strictly across interior plies (0 .. N-2).
  let missingEvalCount = 0;
  let missingInteriorCount = 0;
  const minRequiredPlies = movesCount - 1;
  for (let i = 0; i < movesCount; i += 1) {
    if (!hasNumericEval(rawAnalysis[i])) {
      missingEvalCount += 1;
      if (i < minRequiredPlies) {
        missingInteriorCount += 1;
      }
    }
  }

  const coverageRatio = Math.min(1, evaluatedCount / Math.max(1, movesCount));
  const tailCovered = lastEvaluatedIndex >= Math.max(0, movesCount - 2);
  const lastEval = lastEvaluatedIndex >= 0 ? rawAnalysis[lastEvaluatedIndex] : null;
  const endsAtTerminalMate = Boolean(
    lastEval && typeof lastEval.mate === 'number' && Math.abs(lastEval.mate) <= 1
  );

  // Hash EVERY ply's eval/mate, depth, and judgment/best/variation so any interior change
  // immediately breaks stability even if rounded ACPL/accuracy stay unchanged.
  const evalHash = hashString(evalParts.join(','));
  const depthHash = depthParts.length > 0 ? hashString(depthParts.join(',')) : 'none';
  const judgmentHash = judgmentParts.length > 0 ? hashString(judgmentParts.join(',')) : 'none';

  const signature = [
    movesCount,
    evaluatedCount,
    missingEvalCount,
    lastEvaluatedIndex,
    whiteSummary.acpl ?? 'na',
    blackSummary.acpl ?? 'na',
    whiteSummary.accuracy ?? 'na',
    blackSummary.accuracy ?? 'na',
    whiteSummary.inaccuracy ?? 'na',
    whiteSummary.mistake ?? 'na',
    whiteSummary.blunder ?? 'na',
    blackSummary.inaccuracy ?? 'na',
    blackSummary.mistake ?? 'na',
    blackSummary.blunder ?? 'na',
    evalHash,
    depthHash,
    judgmentHash,
  ].join('|');

  const snapshot = {
    source: 'json',
    movesCount,
    evaluatedCount,
    missingEvalCount,
    missingInteriorCount,
    lastEvaluatedIndex,
    depthStats,
    white: {
      acpl: whiteSummary.acpl,
      accuracy: whiteSummary.accuracy,
      inaccuracy: whiteSummary.inaccuracy,
      mistake: whiteSummary.mistake,
      blunder: whiteSummary.blunder,
    },
    black: {
      acpl: blackSummary.acpl,
      accuracy: blackSummary.accuracy,
      inaccuracy: blackSummary.inaccuracy,
      mistake: blackSummary.mistake,
      blunder: blackSummary.blunder,
    },
    evalHash,
    depthHash,
    judgmentHash,
    signature,
  };

  if (!hasAnyAnalysis) {
    return {
      complete: false,
      nearComplete: false,
      hasAnyAnalysis: false,
      reason: 'no_analysis',
      movesCount,
      analysisLength,
      evaluatedCount,
      missingEvalCount,
      missingInteriorCount,
      lastEvaluatedIndex,
      hasBothSideStats,
      hasBothAccuracy,
      coverageRatio,
      depthStats,
      white: whiteSummary,
      black: blackSummary,
      evalHash,
      depthHash,
      judgmentHash,
      signature,
      snapshot,
    };
  }

  // Structural completeness: both players have complete stats + accuracy, every ply up to N-1
  // has a numeric eval/mate with zero interior gaps, and the end of the game is covered.
  // NOTE: Caller MUST still enforce multi-poll stability + DOM check + grace window because
  // Lichess has no definitive `analysisComplete` boolean and can update evals/depths after this.
  const allPliesCovered =
    evaluatedCount >= minRequiredPlies &&
    missingInteriorCount === 0 &&
    tailCovered;

  if (allPliesCovered && hasBothAccuracy) {
    return {
      complete: true,
      nearComplete: false,
      hasAnyAnalysis: true,
      reason: 'structurally_complete',
      movesCount,
      analysisLength,
      evaluatedCount,
      missingEvalCount,
      missingInteriorCount: 0,
      lastEvaluatedIndex,
      hasBothSideStats: true,
      hasBothAccuracy: true,
      coverageRatio,
      depthStats,
      white: whiteSummary,
      black: blackSummary,
      evalHash,
      depthHash,
      judgmentHash,
      signature,
      snapshot,
    };
  }

  const allowedTrailingShortfall =
    endsAtTerminalMate
      ? evaluatedCount >= Math.max(2, movesCount - 2)
      : evaluatedCount >= Math.max(2, movesCount - 2) && coverageRatio >= 0.95;

  const nearComplete =
    hasBothSideStats &&
    ((allPliesCovered && !hasBothAccuracy) ||
      (allowedTrailingShortfall && missingInteriorCount <= 1 && lastEvaluatedIndex >= Math.max(0, movesCount - 3)));

  let reason = 'incomplete_evals';
  if (!hasBothSideStats) reason = 'missing_player_stats';
  else if (missingInteriorCount > 0) reason = 'missing_interior_evals';
  else if (!allPliesCovered) reason = 'partial_eval_coverage';
  else if (!hasBothAccuracy) reason = 'missing_accuracy';

  return {
    complete: false,
    nearComplete,
    hasAnyAnalysis: true,
    reason,
    movesCount,
    analysisLength,
    evaluatedCount,
    missingEvalCount,
    missingInteriorCount,
    lastEvaluatedIndex,
    hasBothSideStats,
    hasBothAccuracy,
    coverageRatio,
    depthStats,
    white: whiteSummary,
    black: blackSummary,
    evalHash,
    depthHash,
    judgmentHash,
    signature,
    snapshot,
  };
}

/**
 * Determine whether a Lichess JSON export contains structurally complete server computer analysis.
 */
export function isLichessAnalysisComplete(json, fallbackPgn = '') {
  return evaluateLichessAnalysisCompletion(json, fallbackPgn).complete;
}

function normalizeSanForComparison(san) {
  return cleanSan(san).replace(/[+#]+$/, '');
}

/**
 * Evaluate whether an annotated Lichess PGN export (`[%eval]`) covers the entire game,
 * including a full per-ply eval/judgment hash and player accuracy/ACPL snapshot.
 *
 * When `expectedPlies` and/or `expectedPgn` from the original game are provided:
 * - Fails closed (`missing_expected_context`) if neither is supplied.
 * - Rejects truncated mainlines (`actualPlies < expectedPlies`) and longer mismatches.
 * - Rejects mismatched mainline move sequences (comparing normalized SANs).
 * - Requires `[%eval]` on the final ply too, except on a terminal checkmate move (`#`),
 *   where Lichess may omit the trailing `[%eval]` comment (lichess-org/lila#11207).
 */
export function evaluateAnnotatedPgnCompletion(parsedPgn, expectedPlies = 0, expectedPgn = '') {
  const emptyResult = (reason, extra = {}) => ({
    complete: false,
    reason,
    analyzedPlies: 0,
    actualPlies: 0,
    expectedPlies: Math.max(0, Number(expectedPlies) || 0),
    totalPlies: 0,
    missingEvalCount: 0,
    missingInteriorCount: 0,
    lastEvaluatedIndex: -1,
    mainlineMatches: false,
    mismatchIndex: null,
    expectedSan: null,
    actualSan: null,
    missingFinalEvalAllowed: false,
    depthStats: { hasDepth: false, count: 0, min: null, max: null, avg: null },
    signature: '',
    snapshot: null,
    ...extra,
  });

  if (!parsedPgn || typeof parsedPgn !== 'object' || !Array.isArray(parsedPgn.evalSeries)) {
    return emptyResult('invalid_pgn_analysis');
  }

  const series = parsedPgn.evalSeries;
  const actualPlies = series.length;
  const expectedMoves =
    typeof expectedPgn === 'string' && expectedPgn.trim()
      ? parsePgnMovetext(expectedPgn).moves
      : [];
  const numericExpectedPlies =
    typeof expectedPlies === 'number' && Number.isFinite(expectedPlies) && expectedPlies > 0
      ? Math.floor(expectedPlies)
      : 0;
  const resolvedExpectedPlies = Math.max(numericExpectedPlies, expectedMoves.length);
  if (resolvedExpectedPlies === 0) {
    return emptyResult('missing_expected_context', {
      analyzedPlies: parsedPgn.analyzedPlies || 0,
      actualPlies,
      expectedPlies: 0,
      totalPlies: actualPlies,
    });
  }

  const totalPlies = Math.max(actualPlies, resolvedExpectedPlies);

  if (totalPlies < 2) {
    return emptyResult('insufficient_moves', {
      analyzedPlies: parsedPgn.analyzedPlies || 0,
      actualPlies,
      expectedPlies: resolvedExpectedPlies,
      totalPlies,
      missingEvalCount: totalPlies,
      missingInteriorCount: totalPlies,
    });
  }

  const minRequiredPlies = totalPlies - 1;
  let analyzedPlies = 0;
  let missingEvalCount = 0;
  let missingInteriorCount = 0;
  let lastEvaluatedIndex = -1;
  const evalParts = [];
  const judgmentParts = [];

  for (let i = 0; i < totalPlies; i += 1) {
    const entry = series[i] || null;
    const hasEval =
      entry &&
      ((typeof entry.evalCp === 'number' && Number.isFinite(entry.evalCp)) ||
        (typeof entry.mate === 'number' && Number.isFinite(entry.mate)));
    if (hasEval) {
      analyzedPlies += 1;
      lastEvaluatedIndex = i;
      evalParts.push(`${i}:${entry.evalCp ?? ''}:${entry.mate ?? ''}`);
    } else {
      missingEvalCount += 1;
      if (i < minRequiredPlies) {
        missingInteriorCount += 1;
      }
      evalParts.push(`${i}:_`);
    }
    if (entry && (entry.judgment || entry.bestSan)) {
      judgmentParts.push(`${i}:${entry.judgment ?? ''}:${entry.bestSan ?? ''}`);
    }
  }

  const evalHash = hashString(evalParts.join(','));
  const judgmentHash = judgmentParts.length > 0 ? hashString(judgmentParts.join(',')) : 'none';
  const depthStats = { hasDepth: false, count: 0, min: null, max: null, avg: null };
  const w = parsedPgn.players?.white || {};
  const b = parsedPgn.players?.black || {};

  const signature = [
    totalPlies,
    analyzedPlies,
    missingEvalCount,
    lastEvaluatedIndex,
    w.acpl ?? 'na',
    b.acpl ?? 'na',
    w.accuracy ?? 'na',
    b.accuracy ?? 'na',
    evalHash,
    judgmentHash,
  ].join('|');

  const snapshot = {
    source: 'pgn',
    movesCount: totalPlies,
    evaluatedCount: analyzedPlies,
    missingEvalCount,
    missingInteriorCount,
    lastEvaluatedIndex,
    depthStats,
    white: {
      acpl: w.acpl ?? null,
      accuracy: w.accuracy ?? null,
      inaccuracy: w.inaccuracy ?? null,
      mistake: w.mistake ?? null,
      blunder: w.blunder ?? null,
    },
    black: {
      acpl: b.acpl ?? null,
      accuracy: b.accuracy ?? null,
      inaccuracy: b.inaccuracy ?? null,
      mistake: b.mistake ?? null,
      blunder: b.blunder ?? null,
    },
    evalHash,
    depthHash: 'none',
    judgmentHash,
    signature,
  };

  let mainlineMatches = true;
  let mismatchIndex = null;
  let expectedSan = null;
  let actualSan = null;

  if (resolvedExpectedPlies > 0 && actualPlies !== resolvedExpectedPlies) {
    mainlineMatches = false;
  } else if (expectedMoves.length > 0) {
    for (let i = 0; i < expectedMoves.length; i += 1) {
      const exp = normalizeSanForComparison(expectedMoves[i]);
      const act = normalizeSanForComparison(series[i]?.san || '');
      if (exp !== act) {
        mainlineMatches = false;
        mismatchIndex = i;
        expectedSan = expectedMoves[i];
        actualSan = series[i]?.san || null;
        break;
      }
    }
  }

  const lastEntry = actualPlies > 0 ? series[actualPlies - 1] : null;
  const lastExpectedMove = expectedMoves.length > 0 ? expectedMoves[expectedMoves.length - 1] : '';
  const isTerminalCheckmate =
    /#$/.test(cleanSan(lastEntry?.san || '')) || /#$/.test(cleanSan(lastExpectedMove));
  const tailCovered = lastEvaluatedIndex >= Math.max(0, totalPlies - 2);

  let complete = false;
  let reason = 'incomplete_evals';
  let missingFinalEvalAllowed = false;

  if (resolvedExpectedPlies > 0 && actualPlies < resolvedExpectedPlies) {
    reason = 'truncated_mainline';
  } else if (resolvedExpectedPlies > 0 && actualPlies > resolvedExpectedPlies) {
    reason = 'move_count_mismatch';
  } else if (!mainlineMatches) {
    reason = 'move_sequence_mismatch';
  } else if (missingInteriorCount > 0) {
    reason = 'partial_eval_coverage';
  } else if (missingEvalCount === 0 && analyzedPlies === totalPlies) {
    complete = true;
    reason = 'structurally_complete_pgn';
  } else if (analyzedPlies >= minRequiredPlies && tailCovered) {
    if (isTerminalCheckmate) {
      // Documented exception (lichess-org/lila#11207): Lichess omits [%eval] on checkmate moves.
      complete = true;
      missingFinalEvalAllowed = true;
      reason = 'structurally_complete_pgn_terminal_checkmate_no_eval';
    } else {
      reason = 'missing_final_eval';
    }
  }

  return {
    complete,
    reason,
    analyzedPlies,
    actualPlies,
    expectedPlies: resolvedExpectedPlies,
    totalPlies,
    missingEvalCount,
    missingInteriorCount,
    lastEvaluatedIndex,
    mainlineMatches,
    mismatchIndex,
    expectedSan,
    actualSan,
    missingFinalEvalAllowed,
    depthStats,
    evalHash,
    judgmentHash,
    signature,
    snapshot,
  };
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
  const rawSteps = Array.isArray(json.steps) ? json.steps : [];
  const evalSeries = [];
  let prevCp = INITIAL_EVAL_CP;
  let prevMate = null;
  let prevColor = null;
  let prevHasEval = true;
  let lastNorm = evalToNormalized(INITIAL_EVAL_CP, null);

  for (let i = 0; i < moves.length; i += 1) {
    const san = moves[i];
    const color = i % 2 === 0 ? 'white' : 'black';
    const moveNumber = Math.floor(i / 2) + 1;
    const ply = i + 1;
    const item = rawAnalysis[i] || null;
    const depth = getPlyDepth(item, rawSteps[i] || null);

    const evalCp = item && typeof item.eval === 'number' ? item.eval : null;
    const mate = item && typeof item.mate === 'number' ? item.mate : null;
    const hasEval = evalCp !== null || mate !== null;

    let judgment = item?.judgment?.name || null;
    const judgmentSource = judgment ? 'official' : 'none';
    const prevEvalDisplay = prevHasEval ? formatEval(prevCp, prevMate) : '–';
    const displayEval = hasEval ? formatEval(evalCp, mate) : '–';

    // Only compute winDrop against the immediately preceding position evaluation (never stale).
    let winDrop = null;
    if (hasEval && prevHasEval) {
      const prevWinWhite = evalToWinPercent(prevCp, prevMate, prevColor);
      const currWinWhite = evalToWinPercent(evalCp, mate, color);
      if (prevWinWhite !== null && currWinWhite !== null) {
        const winBefore = color === 'white' ? prevWinWhite : 100 - prevWinWhite;
        const winAfter = color === 'white' ? currWinWhite : 100 - currWinWhite;
        winDrop = Math.max(0, Math.round((winBefore - winAfter) * 10) / 10);
      }
    }

    const currNorm = hasEval ? evalToNormalized(evalCp, mate, color) : null;
    if (currNorm !== null) {
      lastNorm = currNorm;
    }

    evalSeries.push({
      ply,
      moveNumber,
      color,
      san,
      evalCp,
      mate,
      ...(depth !== null ? { depth } : {}),
      prevDisplayEval: prevEvalDisplay,
      displayEval,
      norm: currNorm !== null ? currNorm : lastNorm,
      judgment,
      judgmentSource,
      bestSan: extractBestSan(item),
      variation: item?.variation || null,
      comment: item?.judgment?.comment || null,
      winDrop,
    });

    if (hasEval) {
      prevCp = evalCp;
      prevMate = mate;
      prevColor = color;
      prevHasEval = true;
    } else {
      prevCp = null;
      prevMate = null;
      prevColor = null;
      prevHasEval = false;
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
  let prevColor = null;
  let prevHasEval = true;
  let lastNorm = evalToNormalized(INITIAL_EVAL_CP, null);
  const evalSeries = [];

  for (let idx = 0; idx < entries.length; idx += 1) {
    const e = entries[idx];
    const color = idx % 2 === 0 ? 'white' : 'black';
    const hasEval = e.evalCp !== null || e.mate !== null;
    if (hasEval) evalCount += 1;

    // Only compute winDrop and infer judgments against the immediately preceding position eval.
    let winDrop = null;
    let inferredJudgment = null;
    if (hasEval && prevHasEval) {
      const prevWinWhite = evalToWinPercent(prevCp, prevMate, prevColor);
      const currWinWhite = evalToWinPercent(e.evalCp, e.mate, color);
      if (prevWinWhite !== null && currWinWhite !== null) {
        const winBefore = color === 'white' ? prevWinWhite : 100 - prevWinWhite;
        const winAfter = color === 'white' ? currWinWhite : 100 - currWinWhite;
        winDrop = Math.max(0, Math.round((winBefore - winAfter) * 10) / 10);
      }
      inferredJudgment = inferJudgmentFromEvalTransition(
        prevCp,
        prevMate,
        e.evalCp,
        e.mate,
        color
      );
    }

    const judgment = e.judgment || inferredJudgment;
    const judgmentSource = e.judgment ? 'official' : inferredJudgment ? 'inferred' : 'none';
    const currNorm = hasEval ? evalToNormalized(e.evalCp, e.mate, color) : null;
    if (currNorm !== null) {
      lastNorm = currNorm;
    }

    evalSeries.push({
      ply: idx + 1,
      moveNumber: Math.floor(idx / 2) + 1,
      color,
      san: e.san,
      evalCp: e.evalCp,
      mate: e.mate,
      prevDisplayEval: prevHasEval ? formatEval(prevCp, prevMate) : '–',
      displayEval: hasEval ? formatEval(e.evalCp, e.mate) : '–',
      norm: currNorm !== null ? currNorm : lastNorm,
      judgment,
      judgmentSource,
      bestSan: e.bestSan || null,
      variation: null,
      comment: e.rawComment ? e.rawComment.replace(/\[%[^\]]+\]/g, '').trim() || null : null,
      winDrop,
    });

    if (hasEval) {
      prevCp = e.evalCp;
      prevMate = e.mate;
      prevColor = color;
      prevHasEval = true;
    } else {
      prevCp = null;
      prevMate = null;
      prevColor = null;
      prevHasEval = false;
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
      const inferredTag = m.judgmentSource === 'inferred' ? ' (inferred)' : '';
      lines.push(`- ${prefix} ${m.san}${glyph}${inferredTag} [${m.prevDisplayEval} → ${m.displayEval}]${best}`);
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
