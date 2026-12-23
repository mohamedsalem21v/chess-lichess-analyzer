import { formatSummaryText, judgmentGlyph } from '../shared/analysis-parser.js';

const ACTIVE_STATUSES = new Set([
  'opening_paste',
  'submitting',
  'waiting_redirect',
  'analyzing',
]);

let appState = {
  settings: {},
  activeJob: null,
  latestJob: null,
  history: [],
};

let toastTimer = null;

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') node.className = v;
    else if (k === 'textContent') node.textContent = v;
    else if (k === 'onClick') node.addEventListener('click', v);
    else if (v != null) node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child == null) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) node.setAttribute(k, String(v));
  }
  return node;
}

function openUrl(url) {
  chrome.runtime.sendMessage({ type: 'OPEN_TAB', url, active: true });
}

function formatTimeAgo(ts) {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString();
}

function buildEvalChart(evalSeries, lichessUrl) {
  if (!Array.isArray(evalSeries) || evalSeries.length < 2) return null;
  const W = 330;
  const H = 60;
  const midY = H / 2;
  const stepX = (W - 4) / Math.max(1, evalSeries.length - 1);

  const pts = evalSeries.map((e, idx) => ({
    x: 2 + idx * stepX,
    y: midY - Math.max(-1, Math.min(1, e.norm ?? 0)) * (midY - 4),
    entry: e,
  }));
  const lineD = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');
  const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${H} L${pts[0].x.toFixed(1)},${H} Z`;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'chart-svg',
    preserveAspectRatio: 'none',
  });
  svg.appendChild(svgEl('rect', { x: 0, y: 0, width: W, height: H, rx: 4, fill: '#18202a' }));
  svg.appendChild(svgEl('path', { d: areaD, fill: 'rgba(235, 240, 245, 0.78)' }));
  svg.appendChild(svgEl('line', {
    x1: 0, y1: midY, x2: W, y2: midY,
    stroke: 'rgba(129, 182, 76, 0.45)',
    'stroke-width': 1,
    'stroke-dasharray': '3,3',
  }));
  svg.appendChild(svgEl('path', { d: lineD, fill: 'none', stroke: '#81b64c', 'stroke-width': 1.4 }));

  for (const p of pts) {
    if (p.entry.judgment !== 'Blunder' && p.entry.judgment !== 'Mistake') continue;
    const dot = svgEl('circle', {
      cx: p.x.toFixed(1),
      cy: p.y.toFixed(1),
      r: p.entry.judgment === 'Blunder' ? 3 : 2.3,
      fill: p.entry.judgment === 'Blunder' ? '#ef4444' : '#f59e0b',
      stroke: '#0f141b',
      'stroke-width': 0.8,
      style: 'cursor:pointer',
    });
    if (lichessUrl) {
      dot.addEventListener('click', () => openUrl(`${lichessUrl}#${p.entry.ply}`));
    }
    svg.appendChild(dot);
  }

  return el('div', { className: 'chart-wrap' }, [svg]);
}

function renderStatusPill(job) {
  const pill = document.getElementById('login-hint');
  if (!pill) return;
  const label = pill.querySelector('span:last-child');
  pill.className = 'status-pill';
  if (!job) {
    label.textContent = 'Ready';
    return;
  }
  if (ACTIVE_STATUSES.has(job.status)) {
    pill.classList.add('busy');
    label.textContent = 'Analyzing';
  } else if (job.status === 'needs_login' || job.status === 'challenge') {
    pill.classList.add('warn');
    label.textContent = 'Action needed';
  } else if (job.status === 'error') {
    pill.classList.add('err');
    label.textContent = 'Error';
  } else if (job.status === 'completed') {
    label.textContent = 'Done';
  } else {
    label.textContent = 'Ready';
  }
}

function buildPlayerCard(side, color, isYou) {
  const acc = typeof side.accuracy === 'number' ? side.accuracy : null;
  const accClass = acc == null ? '' : acc >= 85 ? 'high' : acc >= 70 ? 'mid' : 'low';
  return el('div', { className: `player-card${isYou ? ' you' : ''}` }, [
    el('div', { className: 'player-head' }, [
      el('span', { className: `swatch ${color}` }),
      el('span', { className: 'pname', textContent: side.name || color, title: side.name || color }),
      isYou ? el('span', { className: 'you-tag', textContent: 'YOU' }) : null,
    ]),
    el('div', { className: 'acc-row' }, [
      el('span', {
        className: `acc-val ${accClass}`,
        textContent: acc != null ? `${acc.toFixed(1)}%` : '–',
      }),
      el('span', {
        className: 'acpl',
        textContent: side.acpl != null ? `ACPL ${side.acpl}` : '',
      }),
    ]),
    el('div', { className: 'chips' }, [
      el('span', { className: 'chip inacc', textContent: `${side.inaccuracy ?? 0}?!` }),
      el('span', { className: 'chip mistake', textContent: `${side.mistake ?? 0}?` }),
      el('span', { className: 'chip blunder', textContent: `${side.blunder ?? 0}??` }),
    ]),
    side.phaseAccuracy
      ? el('div', {
          className: 'phase-row',
          textContent: [
            side.phaseAccuracy.opening != null ? `Opn ${side.phaseAccuracy.opening}%` : null,
            side.phaseAccuracy.middlegame != null ? `Mid ${side.phaseAccuracy.middlegame}%` : null,
            side.phaseAccuracy.endgame != null ? `End ${side.phaseAccuracy.endgame}%` : null,
          ]
            .filter(Boolean)
            .join(' · '),
        })
      : null,
  ]);
}

function renderLatest() {
  const container = document.getElementById('latest-container');
  container.textContent = '';

  const job = appState.activeJob || appState.latestJob;
  renderStatusPill(job);

  if (!job) {
    container.appendChild(
      el('div', { className: 'empty-state' }, [
        el('div', { className: 'emoji', textContent: '♞' }),
        el('strong', { textContent: 'No analyzed game yet' }),
        el('span', {
          textContent:
            'Finish a game on Chess.com and it will automatically be submitted to lichess.org/paste for computer analysis.',
        }),
      ])
    );
    return;
  }

  if (ACTIVE_STATUSES.has(job.status)) {
    container.appendChild(
      el('div', { className: 'card' }, [
        el('div', { className: 'spinner-row' }, [
          el('div', { className: 'spinner' }),
          el('div', {}, [
            el('div', { style: 'font-weight:700', textContent: job.statusMessage || 'Analyzing on Lichess...' }),
            el('div', {
              style: 'font-size:11.5px;color:#93a1b1',
              textContent: `${job.players?.white || 'White'} vs ${job.players?.black || 'Black'}`,
            }),
          ]),
        ]),
        el('div', { className: 'card-actions' }, [
          el('button', {
            className: 'btn primary',
            textContent: 'Focus Lichess Tab',
            onClick: () => chrome.runtime.sendMessage({ type: 'FOCUS_JOB_TAB', jobId: job.jobId }),
          }),
          el('button', {
            className: 'btn',
            textContent: 'Refresh',
            title: 'Check Lichess tab for completed analysis now',
            onClick: async () => {
              const res = await chrome.runtime.sendMessage({
                type: 'REFRESH_JOB_TAB',
                jobId: job.jobId,
              });
              showToast(res?.found ? 'Checked Lichess tab' : 'Still waiting on Lichess tab');
              await loadState();
            },
          }),
          el('button', {
            className: 'btn',
            textContent: 'Cancel',
            onClick: async () => {
              await chrome.runtime.sendMessage({ type: 'CANCEL_JOB', jobId: job.jobId });
              loadState();
            },
          }),
        ]),
      ])
    );
    return;
  }

  if (job.status === 'needs_login') {
    container.appendChild(
      el('div', { className: 'card' }, [
        el('div', {
          className: 'notice',
          textContent: job.error || 'Please sign in to Lichess (free) for server-side computer analysis.',
        }),
        el('div', { className: 'card-actions' }, [
          el('button', {
            className: 'btn primary',
            textContent: 'Sign in to Lichess',
            onClick: () => openUrl('https://lichess.org/login'),
          }),
          el('button', {
            className: 'btn',
            textContent: 'Local Board',
            onClick: () =>
              chrome.runtime.sendMessage({
                type: 'IMPORT_WITHOUT_SERVER_ANALYSIS',
                jobId: job.jobId,
              }),
          }),
        ]),
      ])
    );
    return;
  }

  if (job.status === 'challenge') {
    container.appendChild(
      el('div', { className: 'card' }, [
        el('div', {
          className: 'notice',
          textContent: job.error || 'Complete the verification check directly on the Lichess tab.',
        }),
        el('button', {
          className: 'btn primary',
          textContent: 'Open Lichess Tab',
          onClick: () => chrome.runtime.sendMessage({ type: 'FOCUS_JOB_TAB', jobId: job.jobId }),
        }),
      ])
    );
    return;
  }

  if (job.status === 'completed_local') {
    container.appendChild(
      el('div', { className: 'card' }, [
        el('div', { style: 'font-weight:700', textContent: 'Imported to Lichess Board' }),
        el('div', {
          style: 'font-size:11.5px;color:#93a1b1',
          textContent: 'Toggle local Stockfish on Lichess for instant evaluation.',
        }),
        el('button', {
          className: 'btn primary',
          textContent: 'Open Lichess Board ↗',
          onClick: () => openUrl(job.lichessUrl || 'https://lichess.org'),
        }),
      ])
    );
    return;
  }

  if (job.status === 'error' || job.status === 'cancelled') {
    container.appendChild(
      el('div', { className: 'card' }, [
        el('div', {
          className: `notice${job.status === 'error' ? ' error' : ''}`,
          textContent: job.error || job.statusMessage || 'Analysis did not finish.',
        }),
        job.lichessUrl
          ? el('button', {
              className: 'btn primary',
              textContent: 'Open Lichess Game',
              onClick: () => openUrl(job.lichessUrl),
            })
          : null,
      ])
    );
    return;
  }

  if (job.status === 'completed' && job.result) {
    const r = job.result;
    const openingText = r.opening?.name
      ? `${r.opening.eco ? `${r.opening.eco} ` : ''}${r.opening.name}`
      : 'Lichess Computer Analysis';

    const card = el('div', { className: 'card' }, [
      el('div', { className: 'meta-line' }, [
        el('span', { className: 'opening', textContent: openingText, title: openingText }),
        el('span', { className: 'badge', textContent: r.result || '*' }),
      ]),
      el('div', { className: 'players-grid' }, [
        buildPlayerCard(r.players.white, 'white', job.userColor === 'white'),
        buildPlayerCard(r.players.black, 'black', job.userColor === 'black'),
      ]),
    ]);

    const chart = buildEvalChart(r.evalSeries, r.lichessUrl);
    if (chart) card.appendChild(chart);

    const keyMoments = (r.keyMoments || []).filter(
      (m) => !job.userColor || m.color === job.userColor || m.judgment === 'Blunder'
    );
    if (keyMoments.length > 0) {
      const list = el('div', { className: 'moments-list' });
      for (const m of keyMoments.slice(0, 8)) {
        const prefix = m.color === 'white' ? `${m.moveNumber}.` : `${m.moveNumber}...`;
        const glyph = judgmentGlyph(m.judgment);
        const cls = (m.judgment || '').toLowerCase();
        list.appendChild(
          el('button', {
            className: 'moment-row',
            onClick: () => {
              if (r.lichessUrl) openUrl(`${r.lichessUrl}#${m.ply}`);
            },
          }, [
            el('span', { className: `moment-move ${cls}`, textContent: `${prefix} ${m.san}${glyph}` }),
            el('span', {
              className: 'moment-meta',
              textContent: `${m.bestSan ? `Best ${m.bestSan} · ` : ''}${m.prevDisplayEval}→${m.displayEval}`,
            }),
          ])
        );
      }
      card.appendChild(list);
    }

    card.appendChild(
      el('div', { className: 'card-actions' }, [
        el('button', {
          className: 'btn primary',
          textContent: 'Open on Lichess ↗',
          onClick: () => openUrl(r.lichessUrl || 'https://lichess.org'),
        }),
        el('button', {
          className: 'btn',
          textContent: 'Copy',
          onClick: async () => {
            const text = formatSummaryText(r, job.userColor);
            try {
              await navigator.clipboard.writeText(text);
              showToast('Summary copied to clipboard');
            } catch {
              showToast('Clipboard write failed');
            }
          },
        }),
        r.lichessGameId
          ? el('button', {
              className: 'btn',
              textContent: 'PGN',
              title: 'Copy annotated Lichess PGN',
              onClick: async () => {
                const res = await chrome.runtime.sendMessage({
                  type: 'FETCH_ANNOTATED_PGN',
                  lichessGameId: r.lichessGameId,
                });
                if (res?.ok && res.pgn) {
                  await navigator.clipboard.writeText(res.pgn);
                  showToast('Annotated PGN copied');
                } else {
                  showToast(res?.error || 'Could not fetch PGN');
                }
              },
            })
          : null,
      ])
    );

    container.appendChild(card);
  }
}

function renderHistory() {
  const list = document.getElementById('history-list');
  const countEl = document.getElementById('history-count');
  list.textContent = '';

  const items = appState.history || [];
  countEl.textContent = `Recent Games (${items.length})`;

  if (items.length === 0) {
    list.appendChild(
      el('div', { className: 'empty-state' }, [
        el('strong', { textContent: 'History is empty' }),
        el('span', { textContent: 'Analyzed games will be saved here for quick review.' }),
      ])
    );
    return;
  }

  for (const item of items) {
    const accW = item.whiteAccuracy != null ? `${item.whiteAccuracy}%` : '–';
    const accB = item.blackAccuracy != null ? `${item.blackAccuracy}%` : '–';
    list.appendChild(
      el('div', { className: 'history-item' }, [
        el('div', { className: 'history-top' }, [
          el('span', { className: 'history-players', textContent: `${item.white} vs ${item.black}` }),
          el('span', { className: 'badge', textContent: item.result || '*' }),
        ]),
        el('div', { className: 'history-bottom' }, [
          el('span', { textContent: `W ${accW} · B ${accB} · ${formatTimeAgo(item.completedAt)}` }),
          el('div', { className: 'history-links' }, [
            item.lichessUrl
              ? el('button', {
                  className: 'link-btn',
                  textContent: 'Lichess ↗',
                  onClick: () => openUrl(item.lichessUrl),
                })
              : null,
            el('button', {
              className: 'link-btn danger',
              textContent: 'Remove',
              onClick: async () => {
                await chrome.runtime.sendMessage({ type: 'DELETE_HISTORY_ITEM', key: item.key });
                loadState();
              },
            }),
          ]),
        ]),
      ])
    );
  }
}

function renderSettings() {
  const s = appState.settings || {};
  document.getElementById('opt-auto-analyze').checked = s.autoAnalyze !== false;
  document.getElementById('opt-bg-tab').checked = s.openInBackground !== false;
  document.getElementById('opt-auto-close').checked = s.autoCloseTab !== false;
  document.getElementById('opt-show-overlay').checked = s.showOverlay !== false;
  document.getElementById('opt-username').value = s.chessComUsername || '';
}

async function saveSetting(patch) {
  const res = await chrome.runtime.sendMessage({ type: 'UPDATE_SETTINGS', patch });
  if (res?.ok && res.settings) {
    appState.settings = res.settings;
    showToast('Setting saved');
  }
}

async function loadState() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
  if (!res?.ok) return;
  appState = {
    settings: res.settings || {},
    activeJob: res.activeJob || null,
    latestJob: res.latestJob || null,
    history: res.history || [],
  };
  renderLatest();
  renderHistory();
  renderSettings();
}

// Tab switching.
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    document.querySelectorAll('.tab').forEach((t) => {
      const active = t.dataset.tab === target;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.panel').forEach((p) => {
      p.classList.toggle('active', p.id === `panel-${target}`);
    });
  });
});

// Analyze current active Chess.com tab.
document.getElementById('btn-analyze-tab').addEventListener('click', async () => {
  const btn = document.getElementById('btn-analyze-tab');
  btn.disabled = true;
  btn.textContent = 'Checking active tab...';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url || !tab.url.includes('chess.com')) {
      showToast('Open a finished Chess.com game tab first');
      return;
    }
    const res = await chrome.tabs.sendMessage(tab.id, {
      type: 'MANUAL_ANALYZE_REQUEST',
      force: true,
    });
    if (res?.ok) {
      showToast('Sent game to lichess.org/paste');
      await loadState();
    } else {
      showToast(res?.error || 'Could not extract game PGN');
    }
  } catch {
    showToast('Refresh your Chess.com tab and try again');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Analyze Current Chess.com Game';
  }
});

// Manual PGN paste controls.
const manualBox = document.getElementById('manual-box');
document.getElementById('btn-toggle-manual').addEventListener('click', () => {
  manualBox.classList.toggle('hidden');
});
document.getElementById('btn-cancel-manual').addEventListener('click', () => {
  manualBox.classList.add('hidden');
});
document.getElementById('btn-submit-manual').addEventListener('click', async () => {
  const raw = document.getElementById('manual-pgn').value.trim();
  if (!raw) {
    showToast('Paste a PGN first');
    return;
  }
  const res = await chrome.runtime.sendMessage({
    type: 'START_ANALYSIS',
    pgn: raw,
    force: true,
  });
  if (res?.ok) {
    document.getElementById('manual-pgn').value = '';
    manualBox.classList.add('hidden');
    showToast('Submitted to lichess.org/paste');
    await loadState();
  } else {
    showToast(res?.error || 'Invalid PGN');
  }
});

// History clear.
document.getElementById('btn-clear-history').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' });
  showToast('History cleared');
  loadState();
});

// Settings bindings.
document.getElementById('opt-auto-analyze').addEventListener('change', (e) => {
  saveSetting({ autoAnalyze: e.target.checked });
});
document.getElementById('opt-bg-tab').addEventListener('change', (e) => {
  saveSetting({ openInBackground: e.target.checked });
});
document.getElementById('opt-auto-close').addEventListener('change', (e) => {
  saveSetting({ autoCloseTab: e.target.checked });
});
document.getElementById('opt-show-overlay').addEventListener('change', (e) => {
  saveSetting({ showOverlay: e.target.checked });
});
document.getElementById('btn-save-username').addEventListener('click', () => {
  const val = document.getElementById('opt-username').value.trim();
  saveSetting({ chessComUsername: val });
});
document.getElementById('link-lichess-login').addEventListener('click', (e) => {
  e.preventDefault();
  openUrl('https://lichess.org/login');
});
document.getElementById('btn-copy-diagnostics').addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: 'GET_DIAGNOSTICS' });
  if (!res?.ok || !res.diagnostics) {
    showToast('No diagnostic log recorded yet');
    return;
  }
  try {
    await navigator.clipboard.writeText(JSON.stringify(res.diagnostics, null, 2));
    showToast('Diagnostic log copied to clipboard');
  } catch {
    showToast('Clipboard write failed');
  }
});

// Live updates while popup is open.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'JOB_UPDATED' && msg.job) {
    if (ACTIVE_STATUSES.has(msg.job.status)) {
      appState.activeJob = msg.job;
    } else if (appState.activeJob?.jobId === msg.job.jobId) {
      appState.activeJob = null;
    }
    appState.latestJob = msg.job;
    renderLatest();
    if (msg.job.status === 'completed') {
      loadState();
    }
  }
});

loadState();
