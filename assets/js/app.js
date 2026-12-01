/* ============================================================
   app.js · 界面编排
   ============================================================ */

const state = {
  symbol: visibleUniverse()[0],
  daily: [],
  weekly: [],
  tf: '1D',
  source: 'tencent',
  fetchedAt: 0,
  tape: new LiveTape(),
  strategies: [],
  selectedId: null,
  range: 500,
  filter: 'none',
  cost: COST_ONE_WAY,
  aiSpec: null,
  busy: false,
  event: null,
  radarTab: 'events',
  logs: [],
  tickTimer: null,
  signalTick: 0
};

let priceChart = null;
let equityChart = null;
let scoreChart = null;
let currentDecision = null;

const el = {};

/* ============================================================
   启动
   ============================================================ */

function boot() {
  cacheEls();
  priceChart = new PriceChart(el.priceCanvas);
  equityChart = new EquityChart(el.equityCanvas);
  scoreChart = new ScoreChart(el.scoreCanvas);
  buildFactorRows();
  renderSymbolTabs();
  updateRestoreBtn();
  bindEvents();
  initChat();
  updateAIChrome();
  window.addEventListener('ai-state', updateAIChrome);
  startClock();
  renderEvents();
  log('引擎初始化完成，等待行情…', 'blue');
  loadSymbol(state.symbol.code);
  setTimeout(warmUniverse, 1200);
  setInterval(onTick, 1400);
  setInterval(refreshSession, 30000);
  refreshSession();
  window.addEventListener('error', (e) => {
    console.error(e.error || e.message);
    log('脚本异常：' + (e.message || '未知错误'), 'down');
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error(e.reason);
    log('异步异常：' + (e.reason && e.reason.message ? e.reason.message : '未知'), 'down');
  });
}

function cacheEls() {
  const ids = [
    'priceCanvas', 'equityCanvas', 'symbolTabs', 'symName', 'symCode', 'lastPrice', 'lastChange',
    'simTag', 'sourceBadge', 'chartPlaceholder', 'chartPlaceholderText', 'chartRange', 'chartLegend',
    'tfSeg', 'reloadBtn', 'codeForm', 'codeInput', 'signalMeta', 'gaugeArc', 'compositeScore',
    'verdictChip', 'verdictNote', 'factorList', 'posSize', 'kellyValue', 'evValue',
    'scoreCanvas', 'scoreDelta',
    'labMeta', 'rangeSel', 'filterSel', 'runBtn', 'optBtn', 'aiStrategyBtn', 'rankList', 'labNote',
    'reportMeta', 'reportName', 'reportFamily', 'btReturn', 'btVsBench', 'kpiGrid', 'tradeList',
    'reportNote', 'equityEmpty', 'radarBody', 'eventList', 'eventDetail', 'logBody', 'radarSeg',
    'radarFootText', 'aiEventBtn', 'sampleBadge', 'apiBtn', 'apiBtnText', 'apiModal', 'apiForm',
    'apiInput', 'apiClose', 'apiTest', 'apiClear', 'apiStatus',
    'apiBase', 'apiModel', 'apiModelList', 'llmProviders', 'llmNote', 'clock', 'sessionChip', 'sessionLabel',
    'statusSource', 'statusBars', 'statusMsg', 'toast', 'chartPanel', 'symRestore',
    'decisionBtn', 'decisionModal', 'decTitle', 'decMeta', 'decScore', 'decAction', 'decThesis',
    'decBadge', 'decTime', 'decNoPos', 'decHasPos', 'decPosition', 'decConf', 'decSource',
    'decLevels', 'decInvalidation', 'decTrend', 'decVolMeaning', 'decChip', 'decChipNote',
    'decPhase', 'decWatch', 'decRisks', 'decCatalysts', 'decGuardrailSec', 'decGuardrail',
    'decPlan', 'decChecklist', 'decBars', 'decAttrFoot', 'decCoverage', 'decOutlook', 'decLimits',
    'decClose', 'decAI', 'decCopy', 'decDownload'
  ];
  for (const id of ids) el[id] = document.getElementById(id);
  el.sessionChip = document.getElementById('sessionChip');
}

/* ============================================================
   行情加载
   ============================================================ */

async function loadSymbol(code, { force = false } = {}) {
  if (state.busy) return;
  const switching = state.symbol.code !== code;
  state.busy = true;
  el.chartPlaceholder.classList.remove('is-hidden');
  el.chartPlaceholderText.textContent = force ? 'DATA LINK · 重新抓取日线' : 'DATA LINK · 建立行情链路';
  el.reloadBtn.classList.add('is-busy');

  try {
    const data = await DataFeed.load(code, { force });
    state.symbol = data.symbol;
    if (switching) state.aiSpec = null;
    state.daily = data.bars;
    state.weekly = DataFeed.toWeekly(data.bars);
    state.source = data.source;
    state.fetchedAt = data.fetchedAt;

    const n = data.bars.length;
    const last = data.bars[n - 1];
    const prev = data.bars[n - 2] || last;
    state.tape.reset(last.close, prev.close);

    if (data.source === 'sim') {
      log(`真实日线不可用（${data.error || '网络异常'}），已切换模拟行情`, 'amber');
    } else if (data.source === 'eastmoney') {
      log(`腾讯接口不可用（${data.primaryError || '限流'}），已切换东方财富日线`, 'amber');
    } else {
      log(`已载入 ${data.symbol.name} ${n} 根日线 · ${last.date}`, 'blue');
    }

    renderActiveSymbol();
    renderChart(true);
    if (switching) playSwitchFx(data.symbol);
    updateSignal(true);
    buildAndRenderStrategies();
    updateTabQuote(data);
    el.symbolTabs.querySelectorAll('.sym-tab').forEach(b => {
      b.classList.toggle('is-active', b.dataset.code === data.symbol.code);
    });
    el.simTag.hidden = false;
    el.simTag.textContent = 'TICK 模拟';
    el.simTag.title = '日线为真实数据，盘中价格为由最后收盘价驱动的演示流';

    el.chartPlaceholder.classList.add('is-hidden');
    const srcLabel = state.source === 'tencent'
      ? '腾讯行情（前复权）'
      : state.source === 'eastmoney'
        ? '东方财富（前复权）'
        : '本地模拟（前复权）';
    setStatus(`数据源 · ${srcLabel}`, `${n} 根日线 · 最近 ${last.date}`);
  } catch (e) {
    console.error(e);
    el.chartPlaceholderText.textContent = '行情加载失败：' + e.message;
    el.chartPlaceholder.classList.remove('is-hidden');
    toast('行情加载失败：' + e.message);
    log('行情加载失败：' + e.message, 'down');
  } finally {
    state.busy = false;
    el.reloadBtn.classList.remove('is-busy');
  }
}

/* 切换标的的过场：扫描线掠过 + 主图重绘 + 信号/报告内容重播 */
function playSwitchFx(sym) {
  const panel = el.chartPanel;
  if (!panel || !sym) return;
  const tag = document.getElementById('switchFxTag');
  if (tag) tag.textContent = `${sym.code} // ${sym.name}`;

  panel.classList.remove('is-switching');
  document.body.classList.remove('is-switching');
  void panel.offsetWidth;          // 强制回流，连续切换也能重播
  panel.classList.add('is-switching');
  document.body.classList.add('is-switching');

  clearTimeout(playSwitchFx.panelTimer);
  clearTimeout(playSwitchFx.bodyTimer);
  playSwitchFx.panelTimer = setTimeout(() => panel.classList.remove('is-switching'), 700);
  playSwitchFx.bodyTimer = setTimeout(() => document.body.classList.remove('is-switching'), 620);
}

function warmUniverse() {
  const others = visibleUniverse().filter(u => u.code !== state.symbol.code);
  (async () => {
    for (const u of others) {
      if (DataFeed.hasFresh(u.code)) continue;
      try {
        const d = await DataFeed.load(u.code);
        updateTabQuote(d);
      } catch (e) { /* 静默 */ }
      await new Promise(r => setTimeout(r, 260));
    }
  })();
}

/* ============================================================
   顶栏 / 头部
   ============================================================ */

/* ---------- 自选池：移除 / 恢复（存在 localStorage） ---------- */

const WATCH_KEY = 'quantdesk.hiddenSymbols';
const quoteCache = Object.create(null);

function hiddenCodes() {
  try {
    const raw = JSON.parse(localStorage.getItem(WATCH_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter(c => typeof c === 'string') : [];
  } catch (e) { return []; }
}

function saveHidden(list) {
  try { localStorage.setItem(WATCH_KEY, JSON.stringify(list)); } catch (e) { /* 隐私模式忽略 */ }
}

function visibleUniverse() {
  const hidden = hiddenCodes();
  const list = UNIVERSE.filter(u => !hidden.includes(u.code));
  return list.length ? list : UNIVERSE.slice(0, 1);
}

function renderSymbolTabs() {
  el.symbolTabs.innerHTML = visibleUniverse().map(u => {
    const q = quoteCache[u.code];
    const pctCls = q ? (q.chg >= 0 ? 'up' : 'down') : '';
    return `
    <div class="sym-tab-wrap">
      <button type="button" class="sym-tab${u.code === state.symbol.code ? ' is-active' : ''}" data-code="${u.code}">
        <span class="sym-tab-name">${escapeHtml(u.name)}</span>
        <span class="sym-tab-quote">
          <span class="mono" data-price>${q ? Fmt.price(q.price) : '--'}</span>
          <span class="mono ${pctCls}" data-pct>${q ? Fmt.pct(q.chg) : '--'}</span>
        </span>
      </button>
      <button type="button" class="sym-tab-del" data-del="${u.code}"
        title="从自选移除 ${escapeHtml(u.name)}" aria-label="从自选移除 ${escapeHtml(u.name)}">
        <svg viewBox="0 0 10 10" width="7" height="7" aria-hidden="true">
          <path d="M1.6 1.6l6.8 6.8M8.4 1.6l-6.8 6.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      </button>
    </div>`;
  }).join('');

  el.symbolTabs.querySelectorAll('.sym-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.code;
      if (code === state.symbol.code) return;
      if (state.busy) { toast('行情加载中，请稍候'); return; }
      loadSymbol(code);
    });
  });

  el.symbolTabs.querySelectorAll('.sym-tab-del').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      removeSymbol(btn.dataset.del);
    });
  });
}

function removeSymbol(code) {
  const list = visibleUniverse();
  const sym = UNIVERSE.find(u => u.code === code);
  const label = sym ? sym.name : code;
  if (list.length <= 1) { toast('至少保留一个标的'); return; }

  const hidden = hiddenCodes();
  if (!hidden.includes(code)) { hidden.push(code); saveHidden(hidden); }

  const node = el.symbolTabs.querySelector(`.sym-tab[data-code="${code}"]`);
  const wrap = node && node.closest('.sym-tab-wrap');
  if (wrap) wrap.remove(); else renderSymbolTabs();

  const wasActive = state.symbol.code === code;
  updateRestoreBtn();
  log(`已从自选移除 ${label}`, 'amber');
  toast(`已移除 ${label}`);

  if (wasActive) {
    const next = visibleUniverse()[0];
    const nextTab = next && el.symbolTabs.querySelector(`.sym-tab[data-code="${next.code}"]`);
    if (nextTab) nextTab.classList.add('is-active');
    if (next) loadSymbol(next.code);
  }
}

function restoreSymbols() {
  saveHidden([]);
  renderSymbolTabs();
  updateRestoreBtn();
  toast('已恢复全部自选');
  log('自选池已恢复', 'blue');
}

function updateRestoreBtn() {
  if (!el.symRestore) return;
  const n = hiddenCodes().length;
  el.symRestore.hidden = n === 0;
  el.symRestore.textContent = n ? `＋ 恢复自选 ${n}` : '＋ 恢复自选';
  el.symRestore.title = n ? `恢复 ${n} 个被移除的标的` : '恢复被移除的自选标的';
}

function updateTabQuote(data) {
  const bars = data.bars;
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2] || last;
  const chg = prev.close ? (last.close / prev.close - 1) * 100 : 0;
  quoteCache[data.symbol.code] = { price: last.close, chg };
  const tab = el.symbolTabs.querySelector(`.sym-tab[data-code="${data.symbol.code}"]`);
  if (!tab) return;
  const pPrice = tab.querySelector('[data-price]');
  const pPct = tab.querySelector('[data-pct]');
  pPrice.textContent = Fmt.price(last.close);
  pPct.textContent = Fmt.pct(chg);
  pPct.className = 'mono ' + (chg >= 0 ? 'up' : 'down');
}

function renderActiveSymbol() {
  const sym = state.symbol;
  el.symName.textContent = sym.name;
  el.symCode.textContent = `${sym.code}.${sym.market.toUpperCase()}${sym.currency && sym.currency !== 'CNY' ? ' · ' + sym.currency : ''}`;
  const real = state.source !== 'sim';
  el.sourceBadge.textContent = state.source === 'tencent' ? '腾讯日线' : state.source === 'eastmoney' ? '东财日线' : '模拟日线';
  el.sourceBadge.className = 'source-badge ' + (real ? 'is-real' : 'is-sim');
  el.sourceBadge.title = state.source === 'tencent'
    ? '腾讯行情接口，前复权日线'
    : state.source === 'eastmoney'
      ? '腾讯接口不可用时切换的东方财富前复权日线'
      : '真实接口不可用，使用按代码种子生成的模拟日线';

  const bars = state.daily;
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2] || last;
  updateChartRange();

  updateLiveHeader(last.close, prev.close);
}

function updateChartRange() {
  const bars = state.tf === '1D' ? state.daily : state.weekly;
  if (!bars.length) return;
  const suffix = state.tf === '1D' ? '' : '（周线）';
  el.chartRange.textContent = `${bars.length} 根${suffix} · ${bars[0].date} → ${bars[bars.length - 1].date}`;
}

function updateLiveHeader(price, prevClose) {
  const chg = prevClose ? (price / prevClose - 1) * 100 : 0;
  el.lastPrice.textContent = Fmt.price(price);
  el.lastChange.textContent = `${Fmt.pct(chg)}  ${Fmt.signed(price - prevClose)}`;
  el.lastChange.style.color = chg >= 0 ? 'var(--up)' : 'var(--down)';
  el.lastPrice.style.color = chg >= 0 ? 'var(--up)' : 'var(--down)';

}

/* ============================================================
   图表
   ============================================================ */

function renderChart(animate = false) {
  const bars = state.tf === '1D' ? state.daily : state.weekly;
  if (!bars.length) return;
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2] || last;
  priceChart.setData(bars, {
    prevClose: prev.close,
    live: state.tf === '1D' ? state.tape.price : null,
    animate,
    volumeUnit: state.symbol.currency === 'HKD' ? '股' : '手'
  });
  applyMarks();
}

function applyMarks() {
  const selected = state.strategies.find(s => s.id === state.selectedId);
  if (!selected || state.tf !== '1D') {
    priceChart.setMarks({ entries: [], exits: [] });
    return;
  }
  const res = selected.result;
  const entries = res.entries.map(i => state.daily[i] && state.daily[i].date).filter(Boolean);
  const exits = res.exits.map(i => state.daily[i] && state.daily[i].date).filter(Boolean);
  priceChart.setMarks({ entries, exits });
}

/* ============================================================
   信号引擎
   ============================================================ */

function buildFactorRows() {
  const defs = [
    ['trend', '趋势'], ['momentum', '动量'], ['volume', '量能'], ['range', '区间'], ['stability', '稳定']
  ];
  el.factorList.innerHTML = defs.map(([key, name]) => `
    <li>
      <span class="factor-name">${name}</span>
      <span class="factor-track"><i data-factor="${key}"></i></span>
      <b class="factor-value mono" data-value="${key}">--</b>
    </li>
  `).join('');
}

function updateSignal(force = false) {
  if (!state.daily.length) return;
  const sig = computeSignal(state.daily, state.tape.price);
  if (!sig) return;

  /* 分数与颜色 */
  const score = Math.round(sig.composite);
  el.compositeScore.textContent = score;
  const toneColor = sig.direction === 'long' ? 'var(--up)' : sig.direction === 'short' ? 'var(--down)' : 'var(--amber)';
  el.compositeScore.style.color = toneColor;

  /* 半圆仪表：半径 76，周长 πr ≈ 238.8 */
  const arcLen = 238.76;
  const dash = (clamp(sig.composite, 0, 100) / 100) * arcLen;
  el.gaugeArc.setAttribute('stroke-dasharray', `${dash.toFixed(1)} 400`);

  /* 方向 */
  const map = {
    long: ['is-long', '▲ 偏多'],
    short: ['is-short', '▼ 偏空'],
    wait: ['is-wait', '◆ 观望']
  };
  const [cls, label] = map[sig.direction];
  el.verdictChip.className = 'verdict-chip ' + cls;
  el.verdictChip.textContent = label;
  el.verdictNote.textContent = sig.detailText;

  /* 因子 */
  for (const f of sig.factors) {
    const bar = el.factorList.querySelector(`[data-factor="${f.key}"]`);
    const val = el.factorList.querySelector(`[data-value="${f.key}"]`);
    if (bar) {
      bar.style.width = clamp(f.score, 0, 100).toFixed(1) + '%';
      bar.style.backgroundColor = f.score >= 62 ? 'var(--up)' : f.score <= 38 ? 'var(--down)' : 'var(--amber)';
    }
    if (val) val.textContent = Math.round(f.score);
  }

  /* 仓位 */
  el.posSize.textContent = sig.position > 0 ? sig.position.toFixed(0) + '%' : '空仓';
  el.posSize.className = 'mono ' + (sig.direction === 'long' ? 'is-up' : sig.direction === 'short' ? 'is-down' : '');
  el.kellyValue.textContent = sig.halfKelly.toFixed(1) + '%';
  el.evValue.textContent = (sig.ev >= 0 ? '+' : '') + sig.ev.toFixed(2) + 'R';
  el.evValue.className = 'mono ' + (sig.ev >= 0 ? 'is-up' : 'is-down');

  /* 评分轨迹 */
  const hist = computeSignalSeries(state.daily, 60);
  if (hist.length) {
    hist[hist.length - 1] = sig.composite;
    scoreChart.setData(hist);
    const delta = hist[hist.length - 1] - hist[0];
    el.scoreDelta.textContent = (delta >= 0 ? '+' : '') + delta.toFixed(1);
    el.scoreDelta.style.color = delta >= 0 ? 'var(--up)' : 'var(--down)';
  }

  const now = new Date();
  el.signalMeta.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')} 重算`;

  if (force) log(`信号重算：综合 ${score} · ${label.replace(/[▲▼◆]\s*/, '')}`, 'blue');
}

/* ============================================================
   策略与回测
   ============================================================ */

function buildAndRenderStrategies() {
  if (!state.daily.length) return;
  const start = Math.max(0, state.daily.length - state.range);
  const opts = { filter: state.filter, start, cost: state.cost };

  const items = evaluateAll(state.daily, opts).map(r => ({
    id: r.template,
    template: r.template,
    name: r.name,
    family: r.family,
    result: r.result,
    source: 'builtin',
    params: r.result.spec.params
  }));

  if (state.aiSpec) {
    try {
      const res = runBacktest(state.daily, state.aiSpec, opts);
      items.push({
        id: 'ai',
        template: state.aiSpec.template,
        name: state.aiSpec.name,
        family: state.aiSpec.sourceLabel || (state.aiSpec.source === 'local' ? '本地寻优' : AI.provider().short),
        result: res,
        source: state.aiSpec.source || 'ai',
        spec: state.aiSpec,
        params: res.spec.params
      });
    } catch (e) {
      console.warn(e);
    }
  }

  items.sort((a, b) => b.result.metrics.sharpe - a.result.metrics.sharpe);
  state.strategies = items;

  if (!items.find(i => i.id === state.selectedId)) {
    state.selectedId = items.length ? items[0].id : null;
  }

  const rangeLabel = state.range >= 800 ? '全部' : `${state.range} 日`;
  el.labMeta.textContent = `${items.length} 策略 · ${rangeLabel} · 双边 ${(state.cost * 2 * 100).toFixed(2)}%`;
  renderRankList();
  renderReport(state.selectedId);
  applyMarks();
}

function renderRankList() {
  if (!state.strategies.length) {
    el.rankList.innerHTML = '<li class="lab-note">暂无回测结果</li>';
    return;
  }
  el.rankList.innerHTML = state.strategies.map((s, i) => {
    const m = s.result.metrics;
    const retCls = m.totalReturn >= 0 ? 'up' : 'down';
    return `
      <li class="rank-item${s.id === state.selectedId ? ' is-active' : ''}" data-id="${s.id}" tabindex="0" role="button">
        <div class="rank-name">
          <b>${escapeHtml(s.name)}</b>
          <span>${String(i + 1).padStart(2, '0')} · ${escapeHtml(s.family)}</span>
        </div>
        <span class="rank-val mono ${retCls}">${Fmt.pct(m.totalReturn, 1)}</span>
        <span class="rank-val mono dim">${m.sharpe.toFixed(2)}</span>
        <span class="rank-val mono down">-${m.maxDD.toFixed(1)}%</span>
      </li>
    `;
  }).join('');

  el.rankList.querySelectorAll('.rank-item').forEach(row => {
    const pick = () => selectStrategy(row.dataset.id);
    row.addEventListener('click', pick);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
    });
  });
}

function selectStrategy(id) {
  state.selectedId = id;
  el.rankList.querySelectorAll('.rank-item').forEach(r => r.classList.toggle('is-active', r.dataset.id === id));
  renderReport(id);
  applyMarks();
}

function renderReport(id) {
  const item = state.strategies.find(s => s.id === id) || state.strategies[0];
  if (!item) {
    el.reportName.textContent = '—';
    el.reportFamily.textContent = '—';
    el.btReturn.textContent = '--';
    el.btVsBench.textContent = '基准 --';
    el.kpiGrid.innerHTML = '';
    el.tradeList.innerHTML = '';
    el.equityEmpty.style.display = 'flex';
    return;
  }

  const m = item.result.metrics;
  const res = item.result;
  el.reportName.textContent = item.name;
  el.reportFamily.textContent = item.family;
  el.reportMeta.textContent = `${res.equity.length} 交易日 · ${item.source === 'ai' ? 'AI 参数' : '内置参数'}`;

  el.btReturn.textContent = Fmt.pct(m.totalReturn, 1);
  el.btReturn.style.color = m.totalReturn >= 0 ? 'var(--up)' : 'var(--down)';
  const alpha = m.totalReturn - m.benchReturn;
  el.btVsBench.innerHTML = `买入持有 ${Fmt.pct(m.benchReturn, 1)} · <span style="color:${alpha >= 0 ? 'var(--up)' : 'var(--down)'}">超额 ${Fmt.pct(alpha, 1)}</span>`;

  const cells = [
    ['年化', Fmt.pct(m.cagr, 1), m.cagr],
    ['夏普', m.sharpe.toFixed(2), m.sharpe],
    ['最大回撤', `-${m.maxDD.toFixed(1)}%`, 0],
    ['胜率', `${m.winRate.toFixed(0)}%`, m.winRate - 50],
    ['盈亏比', m.profitFactor.toFixed(2), m.profitFactor - 1],
    ['暴露', `${m.exposure.toFixed(0)}%`, 0],
    ['持仓', `${m.avgHold.toFixed(0)} 天`, 0],
    ['交易', `${m.tradeCount} 笔`, 0]
  ];
  el.kpiGrid.innerHTML = cells.map(([k, v, tone]) => {
    const cls = k === '最大回撤' ? 'warn' : tone > 0.01 ? 'up' : tone < -0.01 ? 'down' : '';
    return `<div class="kpi-cell"><dt>${k}</dt><dd class="${cls}">${v}</dd></div>`;
  }).join('');

  /* 权益曲线 */
  if (res.equity.length > 2) {
    const startIdx = res.equityIndex;
    const base = state.daily[startIdx].close;
    const bench = state.daily.slice(startIdx).map(b => (b.close / base) * 100);
    el.equityEmpty.style.display = 'none';
    equityChart.setData(res.equity, bench, true, {
      start: state.daily[startIdx].date,
      end: state.daily[state.daily.length - 1].date
    });
  } else {
    equityChart.setData([], [], false);
    el.equityEmpty.style.display = 'flex';
  }

  /* 最近交易 */
  const trades = res.trades.slice(-3).reverse();
  el.tradeList.innerHTML = trades.length
    ? trades.map(t => `
        <li>
          <span>${shortDay(t.entryDate)} → ${shortDay(t.exitDate)} · ${escapeHtml(t.reason)}</span>
          <b class="${t.ret >= 0 ? 'up' : 'down'}">${Fmt.pct(t.ret, 2)}</b>
          <span>${t.barsHeld} 天</span>
        </li>`).join('')
    : '<li><span>样本内未触发完整交易</span><b>—</b><span>—</span></li>';

  /* 规则说明 */
  const spec = item.spec || { template: item.template, params: item.params };
  const lib = STRATEGY_LIB[item.template];
  const rules = lib ? lib.rules(res.spec.params) : { entry: '', exit: '' };
  el.reportNote.textContent = `${rules.entry} → ${rules.exit} · 次日开盘成交 · 双边 ${(state.cost * 2 * 100).toFixed(2)}%`;
  el.reportNote.title = item.spec && item.spec.thesis ? item.spec.thesis : (lib ? lib.thesis : '');
}

/* ============================================================
   操作：重跑 / 寻优 / AI 设计
   ============================================================ */

async function handleRun() {
  if (!state.daily.length) return;
  el.runBtn.classList.add('is-busy');
  await new Promise(r => setTimeout(r, 60));
  buildAndRenderStrategies();
  el.runBtn.classList.remove('is-busy');
  const sel = state.strategies.find(s => s.id === state.selectedId);
  toast(`已重算 ${state.strategies.length} 个策略${sel ? ' · ' + sel.name : ''}`);
  log(`重跑回测：${state.strategies.length} 策略 · 区间 ${state.range} 日 · 过滤 ${state.filter}`, 'amber');
}

async function handleOptimize() {
  if (!state.daily.length) return;
  const item = state.strategies.find(s => s.id === state.selectedId);
  if (!item) return;
  el.optBtn.classList.add('is-busy');
  await new Promise(r => setTimeout(r, 40));
  const opts = { filter: state.filter, start: Math.max(0, state.daily.length - state.range), cost: state.cost };
  try {
    const opt = optimizeTemplate(state.daily, item.template, opts);
    const id = item.id === 'ai' ? 'ai' : item.id;
    const updated = {
      ...item,
      id,
      name: item.name.includes('寻优') ? item.name : item.name + ' · 寻优',
      result: opt.res,
      params: opt.params,
      spec: { template: item.template, params: opt.params, filter: state.filter, name: item.name, thesis: '样本内网格寻优（存在过拟合）', source: 'opt' }
    };
    const idx = state.strategies.findIndex(s => s.id === id);
    if (idx >= 0) state.strategies[idx] = updated;
    state.strategies.sort((a, b) => b.result.metrics.sharpe - a.result.metrics.sharpe);
    state.selectedId = id;
    renderRankList();
    renderReport(id);
    applyMarks();
    toast(`寻优完成：夏普 ${updated.result.metrics.sharpe.toFixed(2)}${opt.improved ? ' · 优于默认' : ''}`);
    log(`参数寻优 ${item.name}：夏普 ${updated.result.metrics.sharpe.toFixed(2)}（样本内）`, 'amber');
  } catch (e) {
    toast('寻优失败：' + e.message);
  } finally {
    el.optBtn.classList.remove('is-busy');
  }
}

async function handleAIDesign() {
  if (!state.daily.length) return;
  const btn = el.aiStrategyBtn;
  if (btn.classList.contains('is-busy')) return;
  btn.classList.add('is-busy');

  try {
    let spec;
    if (AI.online) {
      toast(`${AI.provider().name} 正在读取市场状态…`);
      log(`调用 ${AI.provider().name}（${AI.model}）设计策略…`, 'blue');
      spec = await AI.designStrategy({
        bars: state.daily,
        symbol: state.symbol.code,
        name: state.symbol.name,
        market: state.symbol.market === 'hk' ? '港股' : state.symbol.market === 'bj' ? '北交所' : 'A股',
        brief: ''
      });
      spec.sourceLabel = AI.provider().short;
      log(`AI 选择 ${STRATEGY_LIB[spec.template].name} · 置信度 ${spec.confidence}`, 'amber');
    } else {
      spec = localDesign(state.daily, {
        filter: state.filter,
        start: Math.max(0, state.daily.length - state.range),
        cost: state.cost
      });
      toast('未连接大模型，已用本地引擎寻优');
      log('未配置 Key，使用本地样本内寻优生成策略', 'amber');
    }

    state.aiSpec = spec;
    buildAndRenderStrategies();
    const aiItem = state.strategies.find(s => s.id === 'ai');
    if (aiItem) {
      state.selectedId = 'ai';
      renderRankList();
      renderReport('ai');
      applyMarks();
      const best = state.strategies
        .filter(s => s.id !== 'ai')
        .reduce((a, b) => (!a || b.result.metrics.sharpe > a.result.metrics.sharpe ? b : a), null);
      const sh = aiItem.result.metrics.sharpe;
      const weaker = best && sh < best.result.metrics.sharpe;
      toast(`已生成「${aiItem.name}」· 夏普 ${sh.toFixed(2)}${weaker ? ' · 低于内置最优，仅作参考' : ''}`);
      if (weaker) log(`AI 参数样本内夏普 ${sh.toFixed(2)}，低于最优 ${best.name} ${best.result.metrics.sharpe.toFixed(2)}`, 'amber');
    }
  } catch (e) {
    console.error(e);
    toast('AI 设计失败：' + e.message + '，已回退本地寻优');
    log('AI 设计失败：' + e.message, 'down');
    try {
      state.aiSpec = localDesign(state.daily, {
        filter: state.filter,
        start: Math.max(0, state.daily.length - state.range),
        cost: state.cost
      });
      buildAndRenderStrategies();
      const aiItem = state.strategies.find(s => s.id === 'ai');
      if (aiItem) { state.selectedId = 'ai'; renderRankList(); renderReport('ai'); applyMarks(); }
    } catch (e2) { /* ignore */ }
  } finally {
    btn.classList.remove('is-busy');
  }
}

/* ============================================================
   决策仪表盘
   ============================================================ */

function openDecision() {
  if (!state.daily.length) {
    toast('行情尚未加载完成');
    return;
  }
  const sig = computeSignal(state.daily, state.tape.price);
  currentDecision = buildDecision(state.daily, state.symbol, sig, state.source);
  currentDecision.sourceLabel = '本地规则';
  if (state.strategies.length) {
    const best = state.strategies[0];
    currentDecision.bestStrategy = {
      name: best.name,
      sharpe: best.result.metrics.sharpe,
      totalReturn: best.result.metrics.totalReturn
    };
  }
  renderDecision();
  el.decisionModal.hidden = false;
  log(`决策卡 · ${currentDecision.symbol.name} · ${currentDecision.action} · 评分 ${currentDecision.score}`, 'amber');
}

function closeDecision() {
  el.decisionModal.hidden = true;
}

function renderDecision() {
  const dec = currentDecision;
  if (!dec) return;
  const suffix = `${dec.symbol.code}.${dec.symbol.market.toUpperCase()}`;
  const toneColor = dec.tone === 'buy' ? 'var(--up)' : dec.tone === 'hold' || dec.tone === 'wait' ? 'var(--amber)' : 'var(--down)';

  el.decTitle.textContent = `${dec.symbol.name} · ${suffix}`;
  const ccy = dec.symbol.currency && dec.symbol.currency !== 'CNY' ? ` · ${dec.symbol.currency}` : '';
  el.decMeta.textContent = `${dec.date} · 收盘 ${px(dec.price)} ${Fmt.pct(dec.chg)}${ccy}`;
  el.decScore.textContent = dec.score;
  el.decScore.style.color = toneColor;
  el.decAction.textContent = dec.action;
  el.decAction.className = 'dec-action is-' + dec.tone;

  /* 信号徽记 + 时效 */
  el.decBadge.textContent = dec.core.signalLabel;
  el.decBadge.className = 'dec-badge is-' + dec.core.signalType;
  el.decTime.textContent = `${dec.core.timeSensitivity} · ${dec.core.timeReason}`;

  el.decThesis.textContent = dec.thesis;
  el.decNoPos.textContent = dec.core.positionAdvice.noPosition;
  el.decHasPos.textContent = dec.core.positionAdvice.hasPosition;
  el.decPosition.textContent = dec.plan.position.suggestion;
  el.decConf.textContent = `${dec.confidence}% · ${dec.confidenceLabel}`;
  el.decSource.textContent = dec.sourceLabel || '本地规则';

  /* ---- 关键点位 ---- */
  const L = dec.levels;
  const levels = [
    ['理想买入', L.buy == null ? '暂无（趋势未修复）' : px(L.buy), L.buy != null],
    ['次优买入', px(L.buy2), false],
    [dec.bearish ? '破位离场' : '止损', `${px(L.stop)} · 风险 ${L.stopRiskPct.toFixed(1)}%`, false],
    [dec.bearish ? '反抽压力' : '目标', `${px(L.target)} · ${L.upsidePct >= 0 ? '+' : ''}${L.upsidePct.toFixed(1)}%`, false],
    ['支撑 / 压力', `${px(L.support)} / ${px(L.resistance)}`, false],
    ['60 日支撑 / 压力', `${px(L.support60)} / ${px(L.resistance60)}`, false],
    ['盈亏比 / ATR', `${L.rr > 0 ? '1 : ' + L.rr.toFixed(1) : '—'} · ${px(L.atr)}`, false]
  ];
  el.decLevels.innerHTML = levels.map(([k, v, up]) => `
    <div><dt>${k}</dt><dd class="${up ? 'is-up' : ''}">${escapeHtml(v)}</dd></div>
  `).join('');
  el.decInvalidation.innerHTML = `<b>失效条件</b>${escapeHtml(dec.invalidation || '—')}`;

  /* ---- 趋势与量能 ---- */
  const T = dec.trend;
  const trend = [
    ['均线排列', T.label],
    ['MA5 / MA10 / MA20', `${px(T.ma5)} / ${px(T.ma10)} / ${px(T.ma20)}`],
    ['MA60', T.ma60 == null ? '—' : px(T.ma60)],
    ['MA20 乖离', `${T.bias20.toFixed(2)}%`],
    ['MACD', `${T.macd}${T.dif == null ? '' : ' · DIF ' + px(T.dif)}`],
    ['量比', `${dec.volume.ratio.toFixed(2)}× · ${dec.volume.status}`],
    ['ATR / 波动分位', `${dec.volume.atrPct.toFixed(2)}% · ${dec.volume.atrRank.toFixed(0)}%`],
    ['区间位置', `${T.rangePos.toFixed(0)}%（20 日）`],
    ['距 120 日高点', `${T.drawdown.toFixed(1)}%`]
  ];
  if (dec.bestStrategy) {
    trend.push(['样本内最优', `${dec.bestStrategy.name} · 夏普 ${dec.bestStrategy.sharpe.toFixed(2)}`]);
  }
  el.decTrend.innerHTML = trend.map(([k, v]) => `
    <div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>
  `).join('');
  el.decVolMeaning.innerHTML = `<b>量能含义</b>${escapeHtml(dec.volume.meaning)}`;

  /* ---- 筹码结构 ---- */
  if (dec.chip) {
    el.decChip.innerHTML = [
      ['获利盘比例', `约 ${dec.chip.profitRatio.toFixed(0)}%`],
      ['平均成本', `${px(dec.chip.avgCost)}（${dec.chip.againstPrice >= 0 ? '+' : ''}${dec.chip.againstPrice.toFixed(1)}%）`],
      ['成本集中度', `${dec.chip.concentration.toFixed(1)}%`],
      ['筹码健康度', dec.chip.health]
    ].map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('');
    el.decChipNote.innerHTML = `<b>解读</b>${escapeHtml(dec.chip.note)}`;
  } else {
    el.decChip.innerHTML = '<div><dt>数据</dt><dd>不足 20 根，未计算</dd></div>';
    el.decChipNote.textContent = '';
  }

  /* ---- 阶段决策 ---- */
  const P = dec.phase;
  el.decPhase.innerHTML = [
    ['当前阶段', P.label],
    ['动作窗口', P.actionWindow],
    ['立即动作', P.immediate],
    ['下次检查', P.nextCheck]
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('');
  el.decWatch.innerHTML = P.watch.map(w => `<li>${escapeHtml(w)}</li>`).join('');

  /* ---- 风险 / 催化 ---- */
  el.decRisks.innerHTML = dec.risks.map(r => `
    <li class="lv-${r.level}">${escapeHtml(r.text)}</li>
  `).join('');

  el.decCatalysts.innerHTML = dec.catalysts.map(c => `
    <li>${escapeHtml(c.text)}${c.source ? `<span class="dec-src">${escapeHtml(c.source)}</span>` : ''}</li>
  `).join('');

  /* ---- 纪律校验 ---- */
  if (dec.guardrail) {
    el.decGuardrailSec.hidden = false;
    el.decGuardrail.textContent = dec.guardrail;
  } else {
    el.decGuardrailSec.hidden = true;
  }

  /* ---- 作战计划 ---- */
  const plan = dec.plan;
  el.decPlan.innerHTML = `
    <div class="dp-row"><span class="dp-k">仓位</span><span class="dp-v">${escapeHtml(plan.position.suggestion)}</span></div>
    <div class="dp-row"><span class="dp-k">建仓</span><span class="dp-v">${escapeHtml(plan.position.entryPlan)}</span></div>
    <div class="dp-row"><span class="dp-k">风控</span><span class="dp-v">${escapeHtml(plan.position.riskControl)}</span></div>
  `;

  /* ---- 执行清单（分组） ---- */
  const groups = ['结构', '位置', '量价', '纪律'];
  el.decChecklist.innerHTML = groups.map(g => {
    const items = dec.checklist.filter(c => c.group === g);
    if (!items.length) return '';
    const lis = items.map(c => {
      const cls = c.pass === true ? 'is-pass' : c.pass === null ? 'is-warn' : 'is-fail';
      const mk = c.pass === true ? '✓' : c.pass === null ? '!' : '✗';
      return `<li class="${cls}"><span class="mk">${mk}</span><span>${escapeHtml(c.item)}</span><span class="note">${escapeHtml(c.note)}</span></li>`;
    }).join('');
    return `<div class="dcg"><h4>${g}</h4><ul class="dec-check">${lis}</ul></div>`;
  }).join('');

  /* ---- 信号归因 ---- */
  const A = dec.attribution;
  el.decBars.innerHTML = A.factors.map(f => `
    <div class="dbar">
      <span class="dbar-name">${escapeHtml(f.name)}</span>
      <span class="dbar-track"><i style="width:${Math.max(2, Math.min(100, f.score))}%"></i></span>
      <span class="dbar-val">${f.score}</span>
    </div>
  `).join('');
  el.decAttrFoot.innerHTML = `
    <span class="attr-up">看多 ${escapeHtml(A.strongestBullish)}</span>
    <span class="attr-down">看空 ${escapeHtml(A.strongestBearish)}</span>
  `;
  el.decCoverage.innerHTML = A.coverage.map(c => {
    const tag = c.status === 'full' ? '已接入' : c.status === 'sample' ? '仅样本' : '未接入';
    return `<span class="cov is-${c.status}" title="${escapeHtml(c.note)}"><b>${escapeHtml(c.name)}</b>${tag}</span>`;
  }).join('');

  /* ---- 展望 ---- */
  el.decOutlook.innerHTML = [
    ['1–3 日', dec.outlook.shortTerm],
    ['1–2 周', dec.outlook.mediumTerm]
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('');

  el.decLimits.innerHTML = dec.limits.map(t => `<li>${escapeHtml(t)}</li>`).join('');

  el.decAI.textContent = dec.sourceLabel && dec.sourceLabel !== '本地规则' ? '重新深化' : 'AI 深化';
}

async function deepenDecision() {
  if (!currentDecision) return;
  if (!AI.online) {
    toast('先在右上角「AI 未连接」里配置大模型，再使用 AI 深化');
    return;
  }
  el.decAI.classList.add('is-busy');
  try {
    const out = await AI.deepenDecision(currentDecision);
    if (out.thesis) currentDecision.thesis = out.thesis;
    if (out.summary) currentDecision.summary = out.summary;
    if (out.risks.length) currentDecision.risks = out.risks.map(text => ({ level: 'mid', text }));
    if (out.catalysts.length) currentDecision.catalysts = out.catalysts.map(text => ({ text, source: '' }));
    if (out.plan) {
      currentDecision.positionText = out.plan;
      currentDecision.plan.position.suggestion = out.plan;
    }
    if (out.noPosition) currentDecision.core.positionAdvice.noPosition = out.noPosition;
    if (out.hasPosition) currentDecision.core.positionAdvice.hasPosition = out.hasPosition;
    if (out.invalidation) currentDecision.invalidation = out.invalidation;
    if (out.watch.length) currentDecision.phase.watch = out.watch;
    currentDecision.confidence = out.confidence || currentDecision.confidence;
    currentDecision.confidenceLabel = currentDecision.confidence >= 68 ? '中高' : currentDecision.confidence >= 50 ? '中等' : '偏低';
    currentDecision.sourceLabel = out.source;
    renderDecision();
    toast('AI 深化完成');
    log(`${AI.provider().name} 已深化决策卡表述（价位未改）`, 'blue');
  } catch (e) {
    toast('AI 深化失败：' + e.message);
    log('AI 决策深化失败：' + e.message, 'down');
  } finally {
    el.decAI.classList.remove('is-busy');
  }
}

async function copyDecisionMarkdown() {
  if (!currentDecision) return;
  const md = decisionMarkdown(currentDecision);
  try {
    await navigator.clipboard.writeText(md);
    toast('Markdown 已复制');
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = md;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('Markdown 已复制'); }
    catch (e2) { toast('复制失败，请手动选择'); }
    document.body.removeChild(ta);
  }
}

function downloadDecisionMarkdown() {
  if (!currentDecision) return;
  const md = decisionMarkdown(currentDecision);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `决策卡_${currentDecision.symbol.code}_${currentDecision.date}.md`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  toast('报告已下载');
}

/* ============================================================
   事件雷达
   ============================================================ */

function renderEvents() {
  el.eventList.innerHTML = SAMPLE_EVENTS.map(ev => {
    const toneCls = ev.bias > 0 ? 'up' : ev.bias < 0 ? 'down' : '';
    return `
      <li class="event-item${state.event && state.event.id === ev.id ? ' is-active' : ''}" data-id="${ev.id}" tabindex="0" role="button">
        <div class="event-meta">
          <span class="event-sector">${escapeHtml(ev.sector)}</span>
          <span class="event-heat ${toneCls}"><i></i>${ev.heat}</span>
          <span class="event-time mono">${ev.time}</span>
        </div>
        <p class="event-title">${escapeHtml(ev.title)}</p>
      </li>
    `;
  }).join('');

  el.eventList.querySelectorAll('.event-item').forEach(item => {
    const open = () => showEvent(item.dataset.id);
    item.addEventListener('click', open);
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    });
  });
}

function showEvent(id) {
  const ev = SAMPLE_EVENTS.find(e => e.id === id);
  if (!ev) return;
  state.event = ev;
  switchRadar('events');
  el.logBody.hidden = true;
  el.radarBody.hidden = false;
  el.eventList.hidden = true;
  el.eventDetail.hidden = false;
  renderEventDetail(ev, ev._ai || localInference(ev));
  renderEvents();
}

function closeEvent() {
  state.event = null;
  el.eventDetail.hidden = true;
  el.eventList.hidden = false;
  el.radarFootText.textContent = '点击事件查看规则推演';
  el.aiEventBtn.hidden = true;
  renderEvents();
}

function renderEventDetail(ev, inf) {
  const dirClass = inf.tone > 0 ? 'up' : inf.tone < 0 ? 'down' : '';
  const nameButtons = (inf.names || []).map(n => {
    const u = UNIVERSE.find(x => x.name === n);
    return u
      ? `<button type="button" data-code="${u.code}">${escapeHtml(n)}</button>`
      : `<span class="chip">${escapeHtml(n)}</span>`;
  }).join(' ');

  el.eventDetail.innerHTML = `
    <button class="detail-back" type="button" data-act="back">← 返回事件列表</button>
    <p class="detail-title">${escapeHtml(ev.title)}</p>
    <dl>
      <div class="detail-row"><dt>方向</dt><dd><span class="chip ${dirClass}">${escapeHtml(inf.direction)}</span> · 置信度 ${inf.confidence}%</dd></div>
      <div class="detail-row"><dt>时效</dt><dd>${escapeHtml(inf.horizon)}</dd></div>
      <div class="detail-row"><dt>影响</dt><dd>${escapeHtml((inf.themes || []).join(' · ') || '—')}</dd></div>
      <div class="detail-row"><dt>标的</dt><dd class="link-list">${nameButtons || '—'}</dd></div>
      <div class="detail-row"><dt>逻辑</dt><dd>${escapeHtml(inf.why || '—')}</dd></div>
      <div class="detail-row"><dt>动作</dt><dd>${escapeHtml(inf.action || '—')}</dd></div>
      ${inf.risk ? `<div class="detail-row"><dt>风险</dt><dd>${escapeHtml(inf.risk)}</dd></div>` : ''}
    </dl>
    <p class="detail-note">${escapeHtml(inf.source)} · 事件为演示样本，不是实时新闻；判断仅供研究。</p>
  `;

  el.eventDetail.querySelector('[data-act="back"]').addEventListener('click', closeEvent);
  el.eventDetail.querySelectorAll('button[data-code]').forEach(b => {
    b.addEventListener('click', () => loadSymbol(b.dataset.code));
  });

  el.radarFootText.textContent = `示例事件 · ${inf.source}`;
  el.aiEventBtn.hidden = !AI.online;
  el.aiEventBtn.textContent = ev._ai ? '重新推演' : 'AI 推演';
}

async function handleAIEvent() {
  if (!state.event) return;
  if (!AI.online) { openApiSettings(); return; }
  const ev = state.event;
  el.aiEventBtn.classList.add('is-busy');
  try {
    const inf = await AI.inferEvent(ev);
    ev._ai = inf;
    renderEventDetail(ev, inf);
    log(`${AI.provider().name} 推演：${ev.sector} · ${inf.direction}（${inf.confidence}%）`, 'blue');
    toast('AI 推演完成');
  } catch (e) {
    toast('AI 推演失败：' + e.message);
    log('AI 事件推演失败：' + e.message, 'down');
  } finally {
    el.aiEventBtn.classList.remove('is-busy');
  }
}

function switchRadar(tab) {
  state.radarTab = tab;
  el.radarSeg.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('is-active', b.dataset.tab === tab));
  const isLog = tab === 'log';
  el.logBody.hidden = !isLog;
  el.radarBody.hidden = isLog;
  el.sampleBadge.hidden = isLog;
  el.aiEventBtn.hidden = isLog || !state.event || !AI.online;
  if (isLog) renderLog();
  else if (!state.event) el.radarFootText.textContent = '点击事件查看规则推演';
}

function renderLog() {
  el.logBody.innerHTML = state.logs.map(l => `
    <div class="log-line is-${l.tone}"><span class="t">${l.time}</span><span class="m">${escapeHtml(l.msg)}</span></div>
  `).join('');
  el.logBody.scrollTop = el.logBody.scrollHeight;
}

/* ============================================================
   日志 / 状态
   ============================================================ */

function log(msg, tone = '') {
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
  state.logs.push({ time, msg, tone });
  if (state.logs.length > 80) state.logs.shift();
  if (state.radarTab === 'log') renderLog();
  el.statusMsg.textContent = msg;
}

function setStatus(source, bars) {
  el.statusSource.textContent = source;
  el.statusBars.textContent = bars;
}

function refreshSession() {
  const s = marketSession(new Date());
  el.sessionLabel.textContent = s.label;
  el.sessionChip.classList.toggle('is-open', s.open);
  el.simTag.title = s.open
    ? '日线为真实数据；盘中价格由最后收盘价驱动的演示流，非真实逐笔'
    : '已收盘：价格为演示用模拟流，非真实逐笔';
}

function startClock() {
  const tick = () => {
    const now = new Date();
    el.clock.textContent = now.toLocaleTimeString('zh-CN', { hour12: false });
  };
  tick();
  setInterval(tick, 1000);
}

/* ============================================================
   模拟逐笔
   ============================================================ */

function onTick() {
  if (!state.daily.length) return;
  const prevClose = state.daily[state.daily.length - 2] || state.daily[state.daily.length - 1];
  state.tape.step(1400);
  const price = state.tape.price;

  updateLiveHeader(price, prevClose.close);
  if (state.tf === '1D') priceChart.setLive(price, prevClose.close);

  state.signalTick++;
  if (state.signalTick % 2 === 0) updateSignal();

  const tab = el.symbolTabs.querySelector(`.sym-tab[data-code="${state.symbol.code}"]`);
  if (tab) {
    const chg = (price / prevClose.close - 1) * 100;
    tab.querySelector('[data-price]').textContent = Fmt.price(price);
    const pct = tab.querySelector('[data-pct]');
    pct.textContent = Fmt.pct(chg);
    pct.className = 'mono ' + (chg >= 0 ? 'up' : 'down');
  }
}

/* ============================================================
   交互绑定
   ============================================================ */

function bindEvents() {
  el.tfSeg.querySelectorAll('.seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tf = btn.dataset.tf;
      if (tf === state.tf) return;
      state.tf = tf;
      el.tfSeg.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('is-active', b === btn));
      renderChart(true);
      updateChartRange();
      log(tf === '1D' ? '切换到日线' : '切换到周线（由日线聚合）', 'blue');
    });
  });

  el.reloadBtn.addEventListener('click', () => loadSymbol(state.symbol.code, { force: true }));
  if (el.symRestore) el.symRestore.addEventListener('click', restoreSymbols);

  el.codeForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = el.codeInput.value.replace(/\D/g, '');
    if (code.length < 3 || code.length > 6) { toast('请输入 A 股 6 位或港股 5 位代码'); return; }
    el.codeInput.value = '';
    loadSymbol(code);
  });

  el.rangeSel.addEventListener('change', () => {
    state.range = +el.rangeSel.value;
    buildAndRenderStrategies();
    log(`回测区间切换为 ${state.range} 个交易日`, 'amber');
  });

  el.filterSel.addEventListener('change', () => {
    state.filter = el.filterSel.value;
    buildAndRenderStrategies();
    log(`入场过滤：${el.filterSel.options[el.filterSel.selectedIndex].text}`, 'amber');
  });

  el.decisionBtn.addEventListener('click', openDecision);
  el.decClose.addEventListener('click', closeDecision);
  el.decisionModal.addEventListener('click', (e) => { if (e.target === el.decisionModal) closeDecision(); });
  el.decAI.addEventListener('click', deepenDecision);
  el.decCopy.addEventListener('click', copyDecisionMarkdown);
  el.decDownload.addEventListener('click', downloadDecisionMarkdown);

  el.runBtn.addEventListener('click', handleRun);
  el.optBtn.addEventListener('click', handleOptimize);
  el.aiStrategyBtn.addEventListener('click', handleAIDesign);

  el.radarSeg.querySelectorAll('.seg-btn').forEach(btn => {
    btn.addEventListener('click', () => switchRadar(btn.dataset.tab));
  });
  el.aiEventBtn.addEventListener('click', handleAIEvent);

  el.apiBtn.addEventListener('click', openApiSettings);
  el.apiClose.addEventListener('click', closeApiSettings);
  el.apiModal.addEventListener('click', (e) => { if (e.target === el.apiModal) closeApiSettings(); });
  el.apiForm.addEventListener('submit', saveApiKey);
  el.apiTest.addEventListener('click', testApiKey);
  el.apiClear.addEventListener('click', clearApiKey);
  el.apiBase.addEventListener('input', () => { if (llmDraft) llmDraft.baseUrl = el.apiBase.value; });
  el.apiModel.addEventListener('input', () => { if (llmDraft) llmDraft.model = el.apiModel.value; });
  el.apiInput.addEventListener('input', () => { if (llmDraft) llmDraft.key = el.apiInput.value; });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!el.apiModal.hidden) closeApiSettings();
      else if (!el.decisionModal.hidden) closeDecision();
      else if (state.event) closeEvent();
    }
  });

  el.chartPanel.addEventListener('dblclick', (e) => { e.stopPropagation(); });
}

/* ============================================================
   AI 设置
   ============================================================ */

let llmDraft = null;

function updateAIChrome() {
  const on = AI.online;
  const p = AI.provider();
  el.apiBtn.classList.toggle('is-online', on && AI.verified);
  el.apiBtn.classList.toggle('is-pending', on && !AI.verified);
  el.apiBtnText.textContent = !on
    ? 'AI 未连接'
    : AI.verified
      ? `AI · ${p.short}`
      : 'AI 待验证';
  el.apiBtn.title = on
    ? `${p.name} · ${AI.model} · ${AI.baseUrl}`
    : '配置大模型（可选，支持 DeepSeek / OpenAI / 通义 / Kimi / 智谱 / Ollama 等）';
  if (state.event) el.aiEventBtn.hidden = !on;
}

function openApiSettings() {
  llmDraft = {
    provider: AI.providerId,
    baseUrl: AI.baseUrl,
    model: AI.model,
    key: AI.key
  };
  renderLLMForm();
  el.apiModal.hidden = false;
  setTimeout(() => el.apiModel.focus(), 30);
}

function renderLLMForm() {
  if (!llmDraft) return;
  const p = llmProvider(llmDraft.provider);
  el.llmProviders.innerHTML = LLM_PROVIDERS.map(x => `
    <button type="button" class="llm-chip${x.id === llmDraft.provider ? ' is-active' : ''}" data-provider="${x.id}">${escapeHtml(x.short)}</button>
  `).join('');
  el.llmProviders.querySelectorAll('.llm-chip').forEach(btn => {
    btn.addEventListener('click', () => chooseLLMProvider(btn.dataset.provider));
  });

  el.apiBase.value = llmDraft.baseUrl;
  el.apiModel.value = llmDraft.model;
  el.apiInput.value = llmDraft.key;
  el.apiModelList.innerHTML = (p.models || []).map(m => `<option value="${escapeHtml(m)}"></option>`).join('');
  el.llmNote.textContent = p.note || '';

  el.apiStatus.className = 'api-status mono';
  if (AI.online) {
    el.apiStatus.textContent = `当前：${AI.provider().name} · ${AI.model}${AI.verified ? ' · 已验证' : ' · 待验证'}`;
  } else {
    el.apiStatus.textContent = '未配置 · 当前为本地引擎';
  }
}

function chooseLLMProvider(id) {
  if (!llmDraft) return;
  const p = llmProvider(id);
  llmDraft.provider = p.id;
  llmDraft.baseUrl = p.baseUrl;
  llmDraft.model = p.models[0] || '';
  llmDraft.key = AI.keys[p.id] || '';
  renderLLMForm();
  el.apiStatus.className = 'api-status mono';
  el.apiStatus.textContent = p.baseUrl
    ? `已选择 ${p.name} · 点击「保存并使用」生效`
    : '自定义接口：填写 Base URL 与模型名后保存';
}

function llmDraftConfig() {
  return {
    provider: llmDraft ? llmDraft.provider : AI.providerId,
    baseUrl: normalizeBaseUrl(llmDraft ? llmDraft.baseUrl : AI.baseUrl),
    model: String(llmDraft ? llmDraft.model : AI.model).trim(),
    key: String(llmDraft ? llmDraft.key : AI.key).trim()
  };
}

function validateLLM(cfg) {
  const p = llmProvider(cfg.provider);
  if (!/^https?:\/\//i.test(cfg.baseUrl)) return 'Base URL 需要以 http:// 或 https:// 开头';
  if (!cfg.model) return '请填写模型名';
  if (!cfg.key && !p.keyless) return `${p.name} 需要 API Key`;
  return '';
}

function closeApiSettings() {
  el.apiModal.hidden = true;
}

async function saveApiKey(e) {
  e.preventDefault();
  const cfg = llmDraftConfig();
  const invalid = validateLLM(cfg);
  if (invalid) {
    el.apiStatus.textContent = invalid;
    el.apiStatus.className = 'api-status mono is-err';
    return;
  }

  AI.applyConfig(cfg);
  updateAIChrome();
  const p = AI.provider();
  el.apiStatus.textContent = `配置已保存，正在测试 ${p.name} · ${AI.model}…`;
  el.apiStatus.className = 'api-status mono';

  try {
    await AI.test();
    AI.verified = true;
    AI.persist();
    updateAIChrome();
    el.apiStatus.textContent = `连接成功 · ${p.name} · ${AI.model} 已启用`;
    el.apiStatus.className = 'api-status mono is-ok';
    toast(`连接成功：${p.name} · ${AI.model}`);
    log(`${p.name} 已连接（${AI.model}），AI 策略 / 事件 / 决策深化可用`, 'blue');
    setTimeout(closeApiSettings, 800);
  } catch (err) {
    AI.verified = false;
    AI.persist();
    updateAIChrome();
    el.apiStatus.textContent = '配置已保存，但连接失败：' + err.message;
    el.apiStatus.className = 'api-status mono is-err';
    toast('配置已保存，连接未通过：' + err.message);
    log(`模型连接失败（${p.name}）：${err.message}`, 'down');
  }
}

async function testApiKey() {
  const cfg = llmDraftConfig();
  const invalid = validateLLM(cfg);
  if (invalid) {
    el.apiStatus.textContent = invalid;
    el.apiStatus.className = 'api-status mono is-err';
    return;
  }
  const p = llmProvider(cfg.provider);
  el.apiTest.classList.add('is-busy');
  el.apiStatus.textContent = `正在测试 ${p.name} · ${cfg.model}…`;
  el.apiStatus.className = 'api-status mono';
  try {
    await AI.testWith(cfg);
    el.apiStatus.textContent = '连接成功 · 点击「保存并使用」后生效';
    el.apiStatus.className = 'api-status mono is-ok';
    toast('连接测试通过');
  } catch (err) {
    el.apiStatus.textContent = '连接失败：' + err.message;
    el.apiStatus.className = 'api-status mono is-err';
  } finally {
    el.apiTest.classList.remove('is-busy');
  }
}

function clearApiKey() {
  const providerId = llmDraft ? llmDraft.provider : AI.providerId;
  AI.clearKey(providerId);
  if (llmDraft) llmDraft.key = '';
  el.apiInput.value = '';
  updateAIChrome();
  el.apiStatus.textContent = '已清除当前供应商的 Key';
  el.apiStatus.className = 'api-status mono';
  toast('已清除当前供应商的 Key');
}

/* ============================================================
   Toast
   ============================================================ */

let toastTimer = null;
function toast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('is-show'), 2600);
}

/* ============================================================
   启动
   ============================================================ */

boot();
