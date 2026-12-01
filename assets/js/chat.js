/* ============================================================
   chat.js · 基于当前页面上下文的 AI 对话
   - 对话不等于万能问答：只喂当前标的的信号 / 点位 / 回测摘要
   - 流式输出，支持停止、重试、清空
   ============================================================ */

const CHAT_STORE = 'quantdesk.chat';
const CHAT_THINK_KEY = 'quantdesk.think';

/* 思考强度：DeepSeek 走 OpenAI 格式的 thinking + reasoning_effort
   关闭 = thinking.disabled；标准/深度/最高 = enabled + low/high/max */
const THINK_LEVELS = [
  { key: 'off',  label: '关闭', effort: null,   tokens: 900,  color: '#8B8677', glow: 'rgba(139, 134, 119, .35)',
    hint: '不思考，直接回答。最快也最省，复杂问题容易只给表面结论。' },
  { key: 'low',  label: '标准', effort: 'low',  tokens: 1400, color: '#2FC98F', glow: 'rgba(47, 201, 143, .45)',
    hint: '先把当前数据过一遍再开口，日常问答够用。' },
  { key: 'high', label: '深度', effort: 'high', tokens: 1800, color: '#4FD1CB', glow: 'rgba(79, 209, 203, .45)',
    hint: '会自己权衡信号与风险里互相矛盾的地方，回答慢一些。' },
  { key: 'max',  label: '最高', effort: 'max',  tokens: 2400, color: '#F7E03C', glow: 'rgba(247, 224, 60, .5)',
    hint: '像写研报一样先推演再答，最慢、也最费 token。' }
];

const chatState = {
  messages: [],
  busy: false,
  opened: false,
  controller: null,
  symbol: null,
  ticket: 0,
  thinking: 2,
  thinkUnsupported: false,
  msgSeq: 0
};

const chatEl = {};
let chatRenderTimer = null;

const CHAT_QUICK = [
  '解释当前信号',
  '现在能买吗',
  '最大风险是什么',
  '哪套回测策略更适合',
  '给我一个执行计划'
];

const CHAT_WELCOME_TAIL = `可以问我：
- 它现在的信号怎么解释？
- 现在能买吗？买点、止损在哪？
- 最大的风险是什么？
- 哪套回测策略更适合它？

页面没有的数据（实时新闻、财报、资金流），我会直接说没有。切换标的之后，我会自动跟着换。`;

function chatWelcome() {
  const sym = state.symbol;
  const head = sym
    ? `我是这个页面的研究助手，现在正在分析的是 ${sym.name}（${symbolSuffix(sym)}），只基于它的行情、信号、点位与回测数据回答。`
    : '我是这个页面的研究助手，只基于当前标的的行情、信号、点位与回测数据回答。';
  return `${head}

${CHAT_WELCOME_TAIL}`;
}

function symbolSuffix(sym) {
  if (!sym || !sym.code) return '';
  const market = String(sym.market || '').toUpperCase();
  return market ? `${sym.code}.${market}` : String(sym.code);
}

/* 名字和代码相同（自选代码没查到中文名）时，只显示代码，避免「600000 600000.SH」 */
function displayName(sym) {
  if (!sym || !sym.name) return '';
  return String(sym.name) === String(sym.code) ? '' : String(sym.name);
}

function snapshotSymbol() {
  const sym = state.symbol;
  return sym && sym.code ? { name: sym.name, code: sym.code, market: sym.market } : null;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function initChat() {
  const ids = ['chatFab', 'chatDrawer', 'chatBackdrop', 'chatClose', 'chatClear',
    'chatLog', 'chatContext', 'chatMeta', 'chatModel', 'chatForm', 'chatInput',
    'chatSend', 'chatStop', 'chatQuick', 'chatTitle', 'chatTools', 'chatThink',
    'chatThinkValue', 'chatThinkModel', 'thinkPop', 'thinkPopValue', 'thinkRange', 'thinkHint', 'thinkTrack', 'mpSearch', 'mpList', 'mpMore', 'mpProvider'];
  for (const id of ids) chatEl[id] = document.getElementById(id);
  if (!chatEl.chatFab) return;

  chatEl.chatQuick.innerHTML = CHAT_QUICK.map(q => `<button type="button" data-q="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('');
  chatEl.chatQuick.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => sendChat(btn.dataset.q));
  });

  initThinkControls();
  initChatFabDrag();
  chatEl.chatClose.addEventListener('click', closeChat);
  chatEl.chatBackdrop.addEventListener('click', closeChat);
  chatEl.chatClear.addEventListener('click', clearChat);
  chatEl.chatStop.addEventListener('click', stopChat);
  chatEl.chatModel.addEventListener('click', openApiSettings);
  chatEl.chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    sendChat(chatEl.chatInput.value);
  });

  chatEl.chatInput.addEventListener('input', () => {
    autoGrowChat();
    updateChatSend();
  });
  chatEl.chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendChat(chatEl.chatInput.value);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !chatState.opened) return;
    if (chatEl.thinkPop && !chatEl.thinkPop.hidden) {
      e.stopPropagation();
      toggleThinkPop(false);
      return;
    }
    const apiOpen = el.apiModal && !el.apiModal.hidden;
    const decOpen = el.decisionModal && !el.decisionModal.hidden;
    if (apiOpen || decOpen) return;
    e.stopPropagation();
    closeChat();
  }, true);

  window.addEventListener('ai-state', () => {
    updateChatChrome();
    if (chatState.opened) renderChat();
  });

  restoreChat();
  updateChatChrome();
  setInterval(() => {
    if (!chatState.opened) return;
    if (chatState.busy) {
      chatEl.chatLog.querySelectorAll('.think-dur[data-start]').forEach(node => {
        const start = Number(node.dataset.start) || 0;
        if (!start) return;
        const text = formatThinkDur(Date.now() - start);
        if (text) node.textContent = text;
      });
    }
    const code = state.symbol ? state.symbol.code : '';
    if (code && chatState.symbol && code !== chatState.symbol) {
      pushSwitchNote(state.symbol);
      chatState.symbol = code;
      updateChatChrome();
      renderChat(true);
    }
    updateContextBar();
  }, 3000);
}

/* ---------- 模型与思考强度 ---------- */

function initThinkControls() {
  if (!chatEl.chatThink || !chatEl.thinkRange) return;

  chatEl.thinkRange.addEventListener('input', () => {
    applyThinkLevel(chatEl.thinkRange.value);
  });

  chatEl.chatThink.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleThinkPop(chatEl.thinkPop.hidden);
  });

  chatEl.mpSearch.addEventListener('input', () => renderModelList(chatEl.mpSearch.value));
  chatEl.mpSearch.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const typed = chatEl.mpSearch.value.trim();
    if (!typed) return;
    const exact = listModels().find(m => m.name.toLowerCase() === typed.toLowerCase());
    pickModel(exact ? exact.name : typed);
  });

  chatEl.mpMore.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleThinkPop(false);
    openApiSettings();
  });

  chatEl.mpList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-model]');
    if (!btn) return;
    e.stopPropagation();
    pickModel(btn.dataset.model);
  });

  document.addEventListener('click', (e) => {
    if (!chatEl.thinkPop || chatEl.thinkPop.hidden) return;
    if (!e.target.isConnected) return;
    if (chatEl.chatTools && chatEl.chatTools.contains(e.target)) return;
    toggleThinkPop(false);
  });

  let saved = 2;
  try {
    const raw = localStorage.getItem(CHAT_THINK_KEY);
    if (raw !== null && raw !== '') saved = Number(raw);
  } catch (e) { /* ignore */ }
  applyThinkLevel(saved, false);
  updateChatModelPill();
}

function listModels() {
  const p = AI.provider();
  const names = [...(p.models || [])];
  const seen = new Set(names.map(n => String(n).toLowerCase()));
  if (AI.model && !seen.has(String(AI.model).toLowerCase())) names.unshift(AI.model);
  return names.map(name => ({
    name: String(name),
    tag: /reason|r1|thinking/i.test(name) ? '推理' : ''
  }));
}

function renderModelList(filter) {
  if (!chatEl.mpList) return;
  const q = String(filter || '').trim().toLowerCase();
  const models = listModels().filter(m => !q || m.name.toLowerCase().includes(q));
  if (!models.length) {
    chatEl.mpList.innerHTML = AI.online
      ? '<p class="mp-empty">没有匹配的模型，回车直接使用输入的名字</p>'
      : '<p class="mp-empty">还没接模型 · 点右上角「更多设置」配置接口</p>';
    return;
  }
  const current = String(AI.model || '').toLowerCase();
  chatEl.mpList.innerHTML = models.map(m => {
    const on = m.name.toLowerCase() === current;
    return `<button class="mp-item${on ? ' is-current' : ''}" type="button" role="option"
      aria-selected="${on}" data-model="${escapeHtml(m.name)}">
      <span class="mp-item-name">${escapeHtml(m.name)}</span>
      ${m.tag ? `<span class="mp-item-tag">${m.tag}</span>` : ''}
      <svg class="mp-item-check" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M2.4 6.2l2.4 2.4 4.8-5"/></svg>
    </button>`;
  }).join('');
}

function pickModel(name) {
  const next = String(name || '').trim();
  if (!next) return;
  if (next !== AI.model) {
    AI.setModel(next);
    updateChatModelPill();
    renderChat();
    toast(`已切到 ${next}`);
  }
  chatEl.mpSearch.value = '';
  renderModelList('');
}

function updateChatModelPill() {
  if (!chatEl.chatThinkModel) return;
  chatEl.chatThinkModel.textContent = AI.online ? (AI.model || '未配置模型') : '未配置模型';
  if (chatEl.chatThink) chatEl.chatThink.title = AI.online
    ? `当前模型 ${AI.model} · 点这里换模型或调思考强度`
    : '还没配置模型 · 点这里选择';
}

function applyThinkLevel(index, persist = true) {
  if (!chatEl.chatThink) return;
  const idx = clamp(Math.round(Number(index) || 0), 0, THINK_LEVELS.length - 1);
  const lv = THINK_LEVELS[idx];
  const pct = THINK_LEVELS.length > 1 ? (idx / (THINK_LEVELS.length - 1)) * 100 : 0;

  chatState.thinking = idx;
  chatEl.chatTools.style.setProperty('--think-color', lv.color);
  chatEl.chatTools.style.setProperty('--think-glow', lv.glow);
  if (chatEl.thinkTrack) chatEl.thinkTrack.style.setProperty('--p', pct + '%');
  chatEl.thinkRange.value = String(idx);
  chatEl.chatThinkValue.textContent = lv.label;
  chatEl.thinkPopValue.textContent = lv.label;
  chatEl.thinkPopValue.style.color = lv.color;
  chatEl.thinkHint.textContent = chatState.thinkUnsupported
    ? '当前接口不接受 thinking 参数，已自动按普通模式回答。换 DeepSeek 官方接口可恢复思考强度控制。'
    : lv.hint;
  chatEl.chatThink.setAttribute('aria-label', `思考强度：${lv.label}`);

  if (persist) {
    try { localStorage.setItem(CHAT_THINK_KEY, String(idx)); } catch (e) { /* ignore */ }
  }
}

function toggleThinkPop(open) {
  if (!chatEl.thinkPop) return;
  const show = open === undefined ? chatEl.thinkPop.hidden : !!open;
  chatEl.thinkPop.hidden = !show;
  chatEl.chatThink.classList.toggle('is-open', show);
  chatEl.chatThink.setAttribute('aria-expanded', String(show));
  if (show) {
    chatEl.mpSearch.value = '';
    if (chatEl.mpProvider) chatEl.mpProvider.textContent = AI.provider().short;
    renderModelList('');
  }
}

/* ---------- 悬浮按钮：拖动 / 位置记忆 ---------- */

function initChatFabDrag() {
  const fab = chatEl.chatFab;
  if (!fab) return;
  restoreFabPosition();

  let drag = null;

  const clampFab = (left, top) => {
    const w = fab.offsetWidth || 110;
    const h = fab.offsetHeight || 46;
    return {
      left: clamp(left, 8, window.innerWidth - w - 8),
      top: clamp(top, 8, window.innerHeight - h - 8)
    };
  };

  const applyPos = (left, top) => {
    const p = clampFab(left, top);
    fab.style.left = p.left + 'px';
    fab.style.top = p.top + 'px';
    fab.style.right = 'auto';
    fab.style.bottom = 'auto';
  };

  fab.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const r = fab.getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false };
    fab.setPointerCapture(e.pointerId);
    fab.classList.add('is-dragging');
    e.preventDefault();
  });

  fab.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    applyPos(drag.left + dx, drag.top + dy);
  });

  const finish = (e) => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    fab.classList.remove('is-dragging');
    if (fab.hasPointerCapture && fab.hasPointerCapture(e.pointerId)) fab.releasePointerCapture(e.pointerId);
    if (moved) {
      saveFabPosition();
    } else {
      openChat();
    }
  };
  fab.addEventListener('pointerup', finish);
  fab.addEventListener('pointercancel', () => {
    if (!drag) return;
    drag = null;
    fab.classList.remove('is-dragging');
  });

  fab.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openChat();
    }
  });

  window.addEventListener('resize', () => {
    if (!fab.style.left) return;
    const r = fab.getBoundingClientRect();
    applyPos(r.left, r.top);
  });
}

function saveFabPosition() {
  const r = chatEl.chatFab.getBoundingClientRect();
  try {
    localStorage.setItem('quantdesk.chatFab', JSON.stringify({ left: r.left, top: r.top }));
  } catch (e) { /* ignore */ }
}

function restoreFabPosition() {
  try {
    const raw = localStorage.getItem('quantdesk.chatFab');
    if (!raw) return;
    const p = JSON.parse(raw);
    if (!p || !Number.isFinite(p.left) || !Number.isFinite(p.top)) return;
    const w = chatEl.chatFab.offsetWidth || 110;
    const h = chatEl.chatFab.offsetHeight || 46;
    chatEl.chatFab.style.left = clamp(p.left, 8, window.innerWidth - w - 8) + 'px';
    chatEl.chatFab.style.top = clamp(p.top, 8, window.innerHeight - h - 8) + 'px';
    chatEl.chatFab.style.right = 'auto';
    chatEl.chatFab.style.bottom = 'auto';
  } catch (e) { /* ignore */ }
}

/* ---------- 打开 / 关闭 ---------- */

function openChat() {
  if (chatState.opened) return;
  chatState.opened = true;
  chatEl.chatDrawer.hidden = false;
  chatEl.chatFab.classList.add('is-hidden');
  requestAnimationFrame(() => {
    chatEl.chatDrawer.classList.add('is-open');
    if (window.innerWidth <= 860) chatEl.chatBackdrop.classList.add('is-open');
    document.body.classList.add('chat-open');
  });

  const code = state.symbol ? state.symbol.code : '';
  if (chatState.messages.length && chatState.symbol && chatState.symbol !== code) {
    pushSwitchNote(state.symbol);
  }
  chatState.symbol = code;

  if (!chatState.messages.length) {
    chatState.messages.push({ role: 'assistant', content: chatWelcome(), welcome: true });
  }

  updateChatChrome();
  updateContextBar();
  renderChat(true);
  updateChatSend();
  setTimeout(() => chatEl.chatInput.focus(), 260);
}

function closeChat() {
  if (!chatState.opened) return;
  chatState.opened = false;
  chatEl.chatDrawer.classList.remove('is-open');
  chatEl.chatBackdrop.classList.remove('is-open');
  chatEl.chatFab.classList.remove('is-hidden');
  document.body.classList.remove('chat-open');
  if (chatState.busy) stopChat();
  setTimeout(() => {
    if (!chatState.opened) chatEl.chatDrawer.hidden = true;
  }, 320);
}

function clearChat() {
  chatState.ticket++;
  if (chatState.controller) chatState.controller.abort();
  chatState.busy = false;
  chatState.controller = null;
  chatState.messages = [{ role: 'assistant', content: chatWelcome(), welcome: true }];
  chatState.symbol = state.symbol ? state.symbol.code : null;
  try { sessionStorage.removeItem(CHAT_STORE); } catch (e) { /* ignore */ }
  renderChat(true);
  updateChatSend();
  toast('对话已清空');
}

/* ---------- 顶部状态 ---------- */

function updateChatChrome() {
  const sym = state.symbol;
  if (chatEl.chatMeta) {
    if (sym && sym.code) {
      const full = symbolSuffix(sym);
      const nm = displayName(sym);
      chatEl.chatMeta.className = 'chat-meta';
      chatEl.chatMeta.title = `AI 正在分析：${nm || full}${nm ? ' ' + full : ''}`;
      chatEl.chatMeta.innerHTML = `
        <span class="stock-now">
          <i class="stock-now-dot" aria-hidden="true"></i>
          <span class="stock-now-label">正在分析</span>
          <b class="stock-now-name">${escapeHtml(nm || full)}</b>
          ${nm ? `<span class="stock-now-code">${escapeHtml(full)}</span>` : ''}
        </span>`;
    } else {
      chatEl.chatMeta.className = 'chat-meta is-wait';
      chatEl.chatMeta.title = '';
      chatEl.chatMeta.textContent = '等待行情';
    }
  }
  if (chatEl.chatModel) {
    chatEl.chatModel.textContent = AI.online
      ? `${AI.provider().short} · ${AI.model}`
      : '未配置模型';
    chatEl.chatModel.title = AI.online ? `${AI.provider().name} · ${AI.model}` : '点击底部「AI 未连接」配置';
  }
  chatEl.chatFab.classList.toggle('is-online', AI.online);
  updateChatModelPill();
}

function updateContextBar() {
  if (!chatEl.chatContext) return;
  const sym = state.symbol;
  if (!state.daily || !state.daily.length || !sym) {
    chatEl.chatContext.innerHTML = '<span>等待行情加载…</span>';
    return;
  }
  const prices = state.daily;
  const last = prices[prices.length - 1];
  const prev = prices[prices.length - 2] || last;
  const price = state.tape && state.tape.price ? state.tape.price : last.close;
  const chg = prev.close ? (price / prev.close - 1) * 100 : 0;
  const sig = computeSignal(state.daily, price);
  const dec = sig ? buildDecision(state.daily, sym, sig, state.source) : null;
  const cls = chg >= 0 ? 'up' : 'down';
  const ccName = displayName(sym);
  chatEl.chatContext.innerHTML = `
    <span class="cc-stock"><b class="stock-inline is-current">${escapeHtml(ccName || sym.code)}</b>${ccName ? `<span class="cc-code">${escapeHtml(symbolSuffix(sym))}</span>` : ''}</span>
    <b class="cc-${dec ? dec.tone : 'wait'}">${dec ? `决策 ${dec.score} · ${escapeHtml(dec.action)}` : '信号计算中'}</b>
    <span class="cc-price ${cls}">${price.toFixed(2)} ${Fmt.pct(chg)}</span>
    <span class="cc-source">${state.source === 'tencent' ? '腾讯日线' : state.source === 'eastmoney' ? '东财日线' : '模拟日线'}</span>
  `;
}

/* ---------- 上下文 ---------- */

function chatSourceLabel() {
  return state.source === 'tencent' ? '腾讯行情（前复权日线）'
    : state.source === 'eastmoney' ? '东方财富（前复权日线）'
      : '本地模拟日线';
}

function buildChatContext() {
  const sym = state.symbol;
  if (!sym || !state.daily || !state.daily.length) return '行情尚未加载完成。';
  const bars = state.daily;
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2] || last;
  const price = state.tape && state.tape.price ? state.tape.price : last.close;
  const chg = prev.close ? (price / prev.close - 1) * 100 : 0;
  const sig = computeSignal(bars, price);
  const dec = buildDecision(bars, sym, sig, state.source);

  const strategyLines = state.strategies.slice(0, 4).map((s, i) => {
    const m = s.result.metrics;
    return `${i + 1}. ${s.name}：区间收益 ${m.totalReturn.toFixed(1)}%，夏普 ${m.sharpe.toFixed(2)}，最大回撤 -${m.maxDD.toFixed(1)}%，交易 ${m.tradeCount} 笔`;
  });
  const selected = state.strategies.find(s => s.id === state.selectedId);

  const lines = [
    `标的：${sym.name}（${sym.code}.${sym.market.toUpperCase()}），现价 ${price.toFixed(2)}，当日 ${Fmt.pct(chg)}`,
    `数据：${chatSourceLabel()}，${bars.length} 根日线，最新交易日 ${last.date}；盘中价格为演示流`,
    `信号：综合评分 ${sig ? Math.round(sig.composite) : '—'}/100，方向 ${sig ? ({ long: '偏多', short: '偏空', wait: '观望' }[sig.direction] || sig.direction) : '—'}`,
    `决策卡：评分 ${dec.score}，结论「${dec.action}」，置信度 ${dec.confidence}%（${dec.confidenceLabel}）`,
    `五因子：${sig ? sig.factors.map(f => `${f.name} ${Math.round(f.score)}`).join(' / ') : '—'}`,
    `趋势：${dec.trend.label}，MA5 ${dec.trend.ma5} / MA10 ${dec.trend.ma10} / MA20 ${dec.trend.ma20} / MA60 ${dec.trend.ma60 == null ? '—' : dec.trend.ma60}，MA20 乖离 ${dec.trend.bias20}%，MACD ${dec.trend.macd}`,
    `量能：量比 ${dec.volume.ratio.toFixed(2)}×（${dec.volume.status}），ATR/价格 ${dec.volume.atrPct.toFixed(2)}%，波动分位 ${dec.volume.atrRank.toFixed(0)}%`,
    `点位：支撑 ${dec.levels.support}，压力 ${dec.levels.resistance}，理想买入 ${dec.levels.buy == null ? '暂无' : dec.levels.buy}，止损 ${dec.levels.stop}（风险 ${dec.levels.stopRiskPct.toFixed(1)}%），目标 ${dec.levels.target}，盈亏比 ${dec.levels.rr > 0 ? '1:' + dec.levels.rr.toFixed(1) : '—'}`,
    dec.chip ? `筹码（日线近似）：获利盘 ${dec.chip.profitRatio.toFixed(0)}%，平均成本 ${dec.chip.avgCost.toFixed(2)}，集中度 ${dec.chip.concentration.toFixed(1)}%，${dec.chip.health}` : '筹码：数据不足',
    `仓位：${dec.plan.position.suggestion}；建仓 ${dec.plan.position.entryPlan}；风控 ${dec.plan.position.riskControl}`,
    `分持仓：空仓者 ${dec.core.positionAdvice.noPosition}；持仓者 ${dec.core.positionAdvice.hasPosition}`,
    `失效条件：${dec.invalidation}`,
    `阶段：${dec.phase.label}（${dec.phase.immediate}），下次检查 ${dec.phase.nextCheck}`,
    `归因：${dec.attribution.factors.map(f => f.name + ' ' + f.score).join(' / ')}；最强看多「${dec.attribution.strongestBullish}」，最强看空「${dec.attribution.strongestBearish}」`,
    `证据覆盖：${dec.attribution.coverage.map(c => c.name + (c.status === 'full' ? '（已接入）' : c.status === 'sample' ? '（仅样本）' : '（未接入）')).join('，')}`,
    `风险：${dec.risks.map(r => r.text).join('；')}`,
    `催化/观察：${dec.catalysts.map(c => c.text).join('；')}`,
    `事件样本情绪：${dec.intelligence.sentimentLabel}${dec.intelligence.sentimentScore == null ? '' : '（' + dec.intelligence.sentimentScore + '/100）'}；${dec.intelligence.note}`,
    ...(strategyLines.length ? [`回测（近 ${state.range >= 800 ? '全部' : state.range + ' 日'}）：`, ...strategyLines] : []),
    selected ? `当前选中策略：${selected.name}，收益 ${selected.result.metrics.totalReturn.toFixed(1)}%，夏普 ${selected.result.metrics.sharpe.toFixed(2)}` : '',
    state.event ? `当前打开的事件样本：${state.event.title}（${state.event.sector}，热度 ${state.event.heat}）` : ''
  ];
  return lines.filter(Boolean).join('\n');
}

function buildChatSystemPrompt() {
  return `你是 QUANT DESK 内置的 A股/港股研究助手。你只能基于下方「页面上下文」和用户对话回答。

规则：
1. 不得编造实时新闻、财报、政策、资金流；上下文没有的数据直接说“页面没有这项数据”。
2. 不得修改页面给出的评分、点位与仓位；引用数字时保持一致。
3. 先给结论，再给理由；最多 4 个要点，必要时用短列表；中文回答。
4. 不喊单，不用“必涨/稳赚/一定”这类表述；这是研究讨论，不是投资建议。
5. 用户问与当前标的无关的问题可以回答，但要说明它不来自页面数据。
6. 不要用“该股 / 这只票 / 它”含糊指代：第一次提到当前标的时写全名称与代码（如“招商银行 600036.SH”）；如果同时提到别的标的，别的标的也写全名称，方便用户分清哪只是正在分析的。

【页面上下文】
${buildChatContext()}`;
}

function messageText(m) {
  return m && m.welcome ? chatWelcome() : (m ? m.content : '');
}

function buildChatApiMessages() {
  const history = chatState.messages
    .filter(m => m.role === 'user' || m.role === 'assistant')
    .map(m => ({ role: m.role, content: String(messageText(m) || '') }))
    .filter(m => m.content.trim())
    .slice(-12)
    .map(m => ({ role: m.role, content: m.content.slice(0, 4000) }));
  return [{ role: 'system', content: buildChatSystemPrompt() }, ...history];
}

/* ---------- 发送 ---------- */

function sendChat(raw) {
  const text = String(raw || '').trim();
  if (!text || chatState.busy) return;
  if (!AI.online) {
    toast('先在右上角配置一个大模型，再开始对话');
    openApiSettings();
    return;
  }
  if (!state.daily || !state.daily.length) {
    toast('行情尚未加载完成');
    return;
  }

  const level = THINK_LEVELS[chatState.thinking] || THINK_LEVELS[2];
  const useThinking = level.key !== 'off' && !chatState.thinkUnsupported;

  chatEl.chatInput.value = '';
  autoGrowChat();
  chatState.messages.push({ role: 'user', content: text, symbol: snapshotSymbol() });
  chatState.messages.push({
    id: ++chatState.msgSeq,
    role: 'assistant',
    content: '',
    streaming: true,
    symbol: snapshotSymbol(),
    thinking: level.key,
    reasoning: '',
    thinkOpen: true,
    thinkStart: Date.now()
  });
  chatState.busy = true;
  const ticket = ++chatState.ticket;
  const controller = new AbortController();
  chatState.controller = controller;
  updateChatSend();
  renderChat(true);

  const apiMessages = buildChatApiMessages();
  const msg = chatState.messages[chatState.messages.length - 1];

  AI.chatStream(apiMessages, {
    temperature: 0.45,
    maxTokens: level.tokens,
    thinking: useThinking ? level.effort : (level.key === 'off' ? 'off' : undefined),
    signal: controller.signal,
    onDelta: (piece, full) => {
      if (ticket !== chatState.ticket) return;
      msg.content = full;
      if (!msg.thinkEnd) msg.thinkEnd = Date.now();
      if (msg.reasoning && msg.thinkOpen && !msg.thinkPinned) msg.thinkOpen = false;
      scheduleChatRender();
    },
    onReasoning: (piece, full) => {
      if (ticket !== chatState.ticket) return;
      msg.reasoning = full;
      scheduleChatRender();
    },
    onThinkingUnsupported: () => {
      if (chatState.thinkUnsupported) return;
      chatState.thinkUnsupported = true;
      applyThinkLevel(chatState.thinking, false);
      if (ticket === chatState.ticket) toast('这个接口不认思考参数，已按普通模式回答');
    }
  }).then((full) => {
    if (ticket !== chatState.ticket) return;
    if (!full && msg.reasoning) {
      msg.content = '（这次只输出了思考过程，没有给出最终结论 —— 把思考强度调低一档，或点重试）';
    } else {
      msg.content = full;
    }
    msg.streaming = false;
    if (!msg.thinkEnd) msg.thinkEnd = Date.now();
    chatState.busy = false;
    chatState.controller = null;
    updateChatSend();
    renderChat();
    saveChat();
  }).catch((err) => {
    if (ticket !== chatState.ticket) return;
    msg.streaming = false;
    chatState.busy = false;
    chatState.controller = null;

    if (err && err.name === 'AbortError') {
      if (msg.content) msg.content += '\n\n（已停止）';
      else if (msg.reasoning) {
        msg.content = '（已停止：只生成了思考过程，没有最终结论）';
      } else {
        chatState.messages.pop();
        chatState.messages.push({ role: 'note', content: '已停止生成' });
      }
      if (!msg.thinkEnd) msg.thinkEnd = Date.now();
    } else if (msg.content) {
      msg.content += `\n\n（连接中断：${err.message}）`;
    } else {
      chatState.messages.pop();
      chatState.messages.push({ role: 'error', content: err.message, retry: text });
      toast('对话失败：' + err.message);
    }
    updateChatSend();
    renderChat();
    saveChat();
  });
}

function stopChat() {
  if (chatState.controller) chatState.controller.abort();
}

function retryChat(question) {
  for (let i = chatState.messages.length - 1; i >= 0; i--) {
    if (chatState.messages[i].role === 'error') chatState.messages.splice(i, 1);
  }
  for (let i = chatState.messages.length - 1; i >= 0; i--) {
    if (chatState.messages[i].role === 'user' && chatState.messages[i].content === question) {
      chatState.messages.splice(i, 1);
      break;
    }
  }
  sendChat(question);
}

function pushSwitchNote(sym) {
  if (!sym || !sym.code) return;
  const content = `已切换到 ${sym.name} · ${symbolSuffix(sym)}`;
  const last = chatState.messages[chatState.messages.length - 1];
  if (last && last.role === 'note' && String(last.content).startsWith('已切换到')) {
    last.content = content;
    return;
  }
  chatState.messages.push({ role: 'note', content, symbol: snapshotSymbol() });
}

/* ---------- 渲染 ---------- */

function scheduleChatRender() {
  if (chatRenderTimer) return;
  chatRenderTimer = setTimeout(() => {
    chatRenderTimer = null;
    renderChat();
  }, 70);
}

/* ---------- 股票名高亮 ---------- */

const stockRegexCache = new Map();

function buildStockRegex(sym) {
  sym = sym || state.symbol || {};
  const key = [sym.name, sym.code, sym.market].join('|');
  const cached = stockRegexCache.get(key);
  if (cached) return cached;

  const names = new Set();
  const codes = new Set();
  const addName = (name) => {
    if (!name) return;
    names.add(name);
    const base = String(name).replace(/[-－].*$/, '');
    if (base && base !== name && base.length >= 2) names.add(base);
  };
  if (typeof UNIVERSE !== 'undefined') {
    for (const u of UNIVERSE) {
      if (!u) continue;
      addName(u.name);
      if (u.code) codes.add(String(u.code));
    }
  }
  addName(sym.name);
  if (sym.code) codes.add(String(sym.code));

  const parts = [];
  const nameAlt = [...names].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
  if (nameAlt) parts.push(`(?:${nameAlt})`);
  parts.push('[0-9]{5,6}\\.(?:SH|SZ|HK|BJ|SS)');
  const codeAlt = [...codes].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
  if (codeAlt) parts.push(`\\b(?:${codeAlt})\\b`);

  const re = new RegExp(parts.join('|'), 'g');
  if (stockRegexCache.size > 16) stockRegexCache.clear();
  stockRegexCache.set(key, re);
  return re;
}

/* 只标正文里的文字，跳过标签与代码块；这条消息在分析的那只用琥珀色，其它票用中性底 */
function highlightStockHtml(html, refSym) {
  const src = String(html == null ? '' : html);
  if (!src) return src;

  const sym = refSym || state.symbol || {};
  const re = buildStockRegex(sym);
  const curCodes = new Set([sym.name, sym.code, symbolSuffix(sym), String(sym.name || '').replace(/[-－].*$/, '')].filter(Boolean));

  const tokens = src.split(/(<[^>]*>)/);
  const out = [];
  let skip = 0;

  for (const tok of tokens) {
    if (!tok) continue;
    if (tok.charCodeAt(0) === 60) { /* '<' */
      if (/^<\/(?:code|pre|script|style)\s*>/i.test(tok)) skip = Math.max(0, skip - 1);
      else if (/^<(?:code|pre|script|style)(?:\s|>)/i.test(tok)) skip += 1;
      out.push(tok);
      continue;
    }
    if (skip > 0) { out.push(tok); continue; }

    out.push(tok.replace(re, (match) => {
      const isCode = /^[0-9]/.test(match);
      const isCurrent = curCodes.has(match);
      return `<span class="stock-inline${isCode ? ' is-code' : ''}${isCurrent ? ' is-current' : ''}">${match}</span>`;
    }));
  }
  return out.join('');
}

function formatThinkDur(ms) {
  const secs = Math.max(0, ms) / 1000;
  if (secs < 1) return '';
  return (secs < 10 ? secs.toFixed(1) : String(Math.round(secs))) + ' 秒';
}

function renderThinkBlock(m, refSym) {
  const lv = THINK_LEVELS.find(l => l.key === m.thinking) || THINK_LEVELS[2];
  const dur = m.thinkStart
    ? formatThinkDur((m.thinkEnd || Date.now()) - m.thinkStart)
    : formatThinkDur(m.thinkMs || 0);
  const pending = m.streaming && !m.content;
  const open = m.streaming ? m.thinkOpen !== false : m.thinkOpen === true;
  return `<div class="think-block${open ? ' is-open' : ''}" style="--think-color:${lv.color}">
    <button class="think-toggle" type="button" data-think="${m.id}" aria-expanded="${open}">
      <svg class="think-caret" viewBox="0 0 10 10" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3.5 1.5L7 5l-3.5 3.5"/></svg>
      <span>${pending ? '思考中' : '思考过程'}</span>
      <span class="think-level" style="color:${lv.color}">${lv.label}</span>
      ${dur ? `<span class="think-dur"${pending && m.thinkStart ? ` data-start="${m.thinkStart}"` : ''}>${dur}</span>` : ''}
    </button>
    <div class="think-body">${m.reasoning ? highlightStockHtml(escapeHtml(m.reasoning), refSym) : '<span class="think-wait"><i></i><i></i><i></i></span>'}</div>
  </div>`;
}

function renderChat(forceScroll = false) {
  if (!chatEl.chatLog) return;
  const nearBottom = chatEl.chatLog.scrollHeight - chatEl.chatLog.scrollTop - chatEl.chatLog.clientHeight < 100;
  const parts = [];

  for (const m of chatState.messages) {
    const snap = m.welcome ? snapshotSymbol() : (m.symbol || snapshotSymbol());
    if (m.role === 'note') {
      parts.push(`<div class="msg-note">${highlightStockHtml(escapeHtml(m.content), m.symbol || snap)}</div>`);
      continue;
    }
    if (m.role === 'error') {
      parts.push(`
        <div class="msg msg--error">
          <span class="msg-role">错误</span>
          <div class="msg-bubble">
            ${escapeHtml(m.content)}
            <br><button class="msg-retry" type="button" data-retry="${escapeHtml(m.retry || '')}">重试</button>
          </div>
        </div>`);
      continue;
    }
    const isUser = m.role === 'user';
    const text = String(messageText(m) || '');
    const rawBody = isUser
      ? escapeHtml(text).replace(/\n/g, '<br>')
      : (text ? renderChatMarkdown(text) : '<span class="chat-typing"><i></i><i></i><i></i></span>');
    const body = highlightStockHtml(rawBody, snap);
    const think = !isUser && (m.reasoning || (m.streaming && m.thinking && m.thinking !== 'off'))
      ? renderThinkBlock(m, snap)
      : '';
    const snapName = snap ? displayName(snap) : '';
    const role = isUser
      ? '你'
      : `研究助手${snap ? ` · ${snapName ? `<b class="msg-role-stock">${escapeHtml(snapName)}</b> ` : ''}<span class="msg-role-code">${escapeHtml(symbolSuffix(snap))}</span>` : ''}`;
    parts.push(`
      <div class="msg ${isUser ? 'msg--user' : 'msg--ai'}${m.streaming ? ' is-streaming' : ''}">
        <span class="msg-role">${role}</span>
        <div class="msg-bubble">${think}${body}</div>
      </div>`);
  }

  if (!AI.online) {
    parts.push('<button class="chat-config-cta" type="button" data-config>配置大模型后开始对话</button>');
  }

  chatEl.chatLog.innerHTML = parts.join('');
  chatEl.chatLog.querySelectorAll('[data-retry]').forEach(btn => {
    btn.addEventListener('click', () => retryChat(btn.dataset.retry));
  });
  chatEl.chatLog.querySelectorAll('[data-config]').forEach(btn => {
    btn.addEventListener('click', openApiSettings);
  });
  chatEl.chatLog.querySelectorAll('[data-think]').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = chatState.messages.find(x => x && x.id === Number(btn.dataset.think));
      if (!m) return;
      m.thinkOpen = m.thinkOpen === false;
      m.thinkPinned = true;
      renderChat();
    });
  });

  if (forceScroll || nearBottom) {
    requestAnimationFrame(() => { chatEl.chatLog.scrollTop = chatEl.chatLog.scrollHeight; });
  }
}

function renderChatMarkdown(text) {
  const lines = String(text || '').split('\n');
  let html = '';
  let list = null;
  let fence = false;
  let code = [];

  const closeList = () => {
    if (list) { html += `</${list}>`; list = null; }
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (/^```/.test(line.trim())) {
      if (!fence) {
        closeList();
        fence = true;
        code = [];
      } else {
        html += `<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`;
        fence = false;
        code = [];
      }
      continue;
    }
    if (fence) { code.push(raw); continue; }

    if (!line.trim()) { closeList(); continue; }
    const h = line.match(/^#{1,4}\s+(.*)$/);
    if (h) { closeList(); html += `<h4>${mdInline(h[1])}</h4>`; continue; }

    const ul = line.match(/^\s*[-*]\s+(.*)$/);
    if (ul) {
      if (list !== 'ul') { closeList(); html += '<ul>'; list = 'ul'; }
      html += `<li>${mdInline(ul[1])}</li>`;
      continue;
    }
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ol) {
      if (list !== 'ol') { closeList(); html += '<ol>'; list = 'ol'; }
      html += `<li>${mdInline(ol[1])}</li>`;
      continue;
    }
    closeList();
    html += `<p>${mdInline(line)}</p>`;
  }
  closeList();
  if (fence) html += `<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`;
  return html || '<p></p>';
}

function mdInline(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
}

function updateChatSend() {
  if (!chatEl.chatSend) return;
  chatEl.chatSend.disabled = chatState.busy || !chatEl.chatInput.value.trim();
  chatEl.chatStop.hidden = !chatState.busy;
  chatEl.chatSend.hidden = chatState.busy;
}

function autoGrowChat() {
  const t = chatEl.chatInput;
  t.style.height = 'auto';
  t.style.height = Math.min(128, Math.max(38, t.scrollHeight)) + 'px';
}

/* ---------- 会话内持久化 ---------- */

function saveChat() {
  try {
    const messages = chatState.messages
      .filter(m => (m.role === 'user' || m.role === 'assistant'))
      .map(m => ({
        role: m.role,
        content: String(messageText(m) || '').slice(0, 6000),
        welcome: !!m.welcome,
        symbol: m.symbol || null,
        thinking: m.thinking || null,
        reasoning: (m.reasoning || '').slice(0, 4000),
        thinkMs: m.thinkStart ? Math.max(0, (m.thinkEnd || Date.now()) - m.thinkStart) : 0
      }))
      .filter(m => m.content.trim())
      .slice(-24);
    sessionStorage.setItem(CHAT_STORE, JSON.stringify({
      symbol: chatState.symbol || (state.symbol ? state.symbol.code : ''),
      at: Date.now(),
      messages
    }));
  } catch (e) { /* ignore */ }
}

function restoreChat() {
  try {
    const raw = sessionStorage.getItem(CHAT_STORE);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved || !Array.isArray(saved.messages) || !saved.messages.length) return;
    chatState.messages = saved.messages.filter(m => m.role === 'user' || m.role === 'assistant');
    chatState.symbol = saved.symbol || null;
  } catch (e) { /* ignore */ }
}
