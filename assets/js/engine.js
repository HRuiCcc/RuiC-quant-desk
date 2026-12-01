/* ============================================================
   engine.js · 信号与策略回测引擎
   - 10 个可解释的日线策略模板
   - 收盘出信号、次日开盘成交，含双边成本
   - 止损 / 最长持仓 / 入场过滤
   ============================================================ */

const COST_ONE_WAY = 0.0006; // 佣金 + 滑点 + 卖出印花税摊薄

const prepCache = new WeakMap();

function prep(bars) {
  let p = prepCache.get(bars);
  if (p) return p;
  const closes = bars.map(b => b.close);
  const highs = bars.map(b => b.high);
  const lows = bars.map(b => b.low);
  const vols = bars.map(b => b.volume);
  const ema20 = TA.ema(closes, 20);
  const ema60 = TA.ema(closes, 60);
  const ema120 = TA.ema(closes, 120);
  const rsi = TA.rsi(closes, 14);
  const atr = TA.atr(bars, 14);
  const volMa = TA.sma(vols, 20);
  const atrPct = atr.map((v, i) => (v && closes[i] ? (v / closes[i]) * 100 : null));
  const atrRank = new Array(bars.length).fill(null);
  for (let i = 60; i < bars.length; i++) {
    const win = [];
    for (let j = i - 59; j <= i; j++) if (atrPct[j] != null) win.push(atrPct[j]);
    const cur = atrPct[i];
    if (cur != null && win.length > 10) {
      let below = 0;
      for (const v of win) if (v <= cur) below++;
      atrRank[i] = (below / win.length) * 100;
    }
  }
  p = { closes, highs, lows, vols, ema20, ema60, ema120, rsi, atr, atrPct, atrRank, volMa };
  prepCache.set(bars, p);
  return p;
}

/* ============================================================
   策略模板
   signal(bars, params) -> 0/1 目标仓位（收盘时点）
   ============================================================ */

const STRATEGY_LIB = {
  ema_trend: {
    name: '双均线趋势',
    family: '趋势跟踪',
    defaults: { fast: 20, slow: 60, atrStop: 0 },
    grid: [{ key: 'fast', values: [10, 20, 30] }, { key: 'slow', values: [40, 60, 90] }],
    thesis: '快慢均线定义趋势方向，只站在多头一侧，放弃震荡段的来回磨损。',
    rules(p) {
      return { entry: `EMA${p.fast} 位于 EMA${p.slow} 上方`, exit: `EMA${p.fast} 跌破 EMA${p.slow}` };
    },
    signal(bars, p) {
      /* 实际实现见文件下方（需要按 fast/slow 重新计算 EMA） */
      return new Array(bars.length).fill(0);
    }
  },

  donchian: {
    name: '唐奇安突破',
    family: '突破',
    defaults: { entry: 20, exit: 10, atrStop: 2.2 },
    grid: [{ key: 'entry', values: [10, 20, 40] }, { key: 'exit', values: [5, 10, 20] }],
    thesis: '价格创出 N 日新高时追入，跌破 M 日新低离场，用波动止损过滤假突破。',
    rules(p) {
      return { entry: `收盘突破 ${p.entry} 日最高价`, exit: `收盘跌破 ${p.exit} 日最低价` };
    },
    signal(bars, p) {
      const d = prep(bars);
      const out = new Array(bars.length).fill(0);
      let holding = false;
      for (let i = 1; i < bars.length; i++) {
        const hi = TA.highestBefore(d.highs, i, p.entry);
        const lo = TA.lowestBefore(d.lows, i, p.exit);
        if (!holding && Number.isFinite(hi) && d.closes[i] > hi) holding = true;
        else if (holding && Number.isFinite(lo) && d.closes[i] < lo) holding = false;
        out[i] = holding ? 1 : 0;
      }
      return out;
    }
  },

  bollinger: {
    name: '布林均值回归',
    family: '均值回归',
    defaults: { period: 20, k: 2, atrStop: 2.5 },
    grid: [{ key: 'period', values: [10, 20, 30] }, { key: 'k', values: [1.5, 2, 2.5] }],
    thesis: '价格偏离均值到统计极端时反向介入，回到中轨即离场，赚震荡区间里的赔率。',
    rules(p) {
      return { entry: `收盘跌破布林下轨（${p.period},${p.k}）`, exit: '收盘回到布林中轨上方' };
    },
    signal(bars, p) {
      const d = prep(bars);
      const bb = TA.bollinger(d.closes, p.period, p.k);
      const out = new Array(bars.length).fill(0);
      let holding = false;
      for (let i = p.period; i < bars.length; i++) {
        if (!holding && d.closes[i] < bb.lower[i]) holding = true;
        else if (holding && d.closes[i] > bb.mid[i]) holding = false;
        out[i] = holding ? 1 : 0;
      }
      return out;
    }
  },

  rsi_reversal: {
    name: 'RSI 超卖反转',
    family: '反转',
    defaults: { period: 14, oversold: 30, exitLevel: 60, atrStop: 0 },
    grid: [{ key: 'oversold', values: [20, 30, 40] }, { key: 'exitLevel', values: [55, 60, 70] }],
    thesis: '在超卖区等待动能拐头再进，避免接飞刀；动能修复到中强区就兑现。',
    rules(p) {
      return { entry: `RSI${p.period} 低于 ${p.oversold} 后回升`, exit: `RSI 高于 ${p.exitLevel}` };
    },
    signal(bars, p) {
      const d = prep(bars);
      const rsi = TA.rsi(d.closes, p.period);
      const out = new Array(bars.length).fill(0);
      let holding = false;
      for (let i = p.period + 1; i < bars.length; i++) {
        if (!holding && rsi[i] != null && rsi[i - 1] != null && rsi[i] < p.oversold && rsi[i] > rsi[i - 1]) holding = true;
        else if (holding && rsi[i] != null && rsi[i] > p.exitLevel) holding = false;
        out[i] = holding ? 1 : 0;
      }
      return out;
    }
  },

  momentum: {
    name: '动量趋势',
    family: '动量',
    defaults: { lookback: 60, ma: 120, atrStop: 0 },
    grid: [{ key: 'lookback', values: [20, 40, 60] }, { key: 'ma', values: [60, 120, 200] }],
    thesis: '中期动量为正且价格站在长期均线上方时持有，赚趋势的延续而不是反转。',
    rules(p) {
      return { entry: `${p.lookback} 日收益为正且站上 MA${p.ma}`, exit: `${p.lookback} 日收益转负` };
    },
    signal(bars, p) {
      const d = prep(bars);
      const ma = TA.sma(d.closes, p.ma);
      const out = new Array(bars.length).fill(0);
      for (let i = p.lookback; i < bars.length; i++) {
        const mom = d.closes[i] / d.closes[i - p.lookback] - 1;
        out[i] = (mom > 0 && ma[i] != null && d.closes[i] > ma[i]) ? 1 : 0;
      }
      return out;
    }
  },

  atr_channel: {
    name: 'ATR 通道',
    family: '波动突破',
    defaults: { period: 20, mult: 2, atrStop: 0 },
    grid: [{ key: 'period', values: [10, 20, 30] }, { key: 'mult', values: [1.5, 2, 2.5] }],
    thesis: '以均线为轴、ATR 定宽度，向上突破通道视为波动扩张的信号，回到轴心离场。',
    rules(p) {
      return { entry: `收盘高于 MA${p.period}+${p.mult}×ATR`, exit: `收盘跌回 MA${p.period} 下方` };
    },
    signal(bars, p) {
      const d = prep(bars);
      const ma = TA.sma(d.closes, p.period);
      const out = new Array(bars.length).fill(0);
      let holding = false;
      for (let i = p.period; i < bars.length; i++) {
        const upper = ma[i] + p.mult * d.atr[i];
        if (!holding && d.closes[i] > upper) holding = true;
        else if (holding && d.closes[i] < ma[i]) holding = false;
        out[i] = holding ? 1 : 0;
      }
      return out;
    }
  },

  volume_breakout: {
    name: '放量突破',
    family: '突破',
    defaults: { lookback: 20, volMult: 1.8, atrStop: 2 },
    grid: [{ key: 'lookback', values: [10, 20, 40] }, { key: 'volMult', values: [1.4, 1.8, 2.2] }],
    thesis: '突破 N 日高点且量能显著放大才跟进，跌破短均线或 10 日低点离场。',
    rules(p) {
      return { entry: `收盘突破 ${p.lookback} 日高点且量能 > ${p.volMult}× 均量`, exit: '收盘跌破 MA10 或 10 日低点' };
    },
    signal(bars, p) {
      const d = prep(bars);
      const ma10 = TA.sma(d.closes, 10);
      const out = new Array(bars.length).fill(0);
      let holding = false;
      for (let i = p.lookback; i < bars.length; i++) {
        const hi = TA.highestBefore(d.highs, i, p.lookback);
        const lo = TA.lowestBefore(d.lows, i, 10);
        const heavy = d.volMa[i] ? d.vols[i] > p.volMult * d.volMa[i] : false;
        if (!holding && Number.isFinite(hi) && d.closes[i] > hi && heavy) holding = true;
        else if (holding && (d.closes[i] < ma10[i] || d.closes[i] < lo)) holding = false;
        out[i] = holding ? 1 : 0;
      }
      return out;
    }
  },

  shrink_pullback: {
    name: '缩量回踩',
    family: '趋势低吸',
    defaults: { ma: 10, tolerance: 1.5, volMax: 0.75, atrStop: 2 },
    grid: [{ key: 'ma', values: [5, 10, 20] }, { key: 'tolerance', values: [0.8, 1.5, 2.5] }],
    thesis: '上升趋势中缩量回踩均线支撑再介入，跌破 MA20 承认趋势失效。',
    rules(p) {
      return { entry: `MA5>MA10>MA20 且缩量回踩 MA${p.ma}（±${p.tolerance}%）`, exit: '收盘跌破 MA20' };
    },
    signal(bars, p) {
      const d = prep(bars);
      const ma5 = TA.sma(d.closes, 5);
      const ma10 = TA.sma(d.closes, 10);
      const ma20 = TA.sma(d.closes, 20);
      const vol5 = TA.sma(d.vols, 5);
      const target = p.ma === 5 ? ma5 : p.ma === 20 ? ma20 : ma10;
      const out = new Array(bars.length).fill(0);
      let holding = false;
      for (let i = 25; i < bars.length; i++) {
        const bull = ma5[i] > ma10[i] && ma10[i] > ma20[i];
        const near = target[i] ? Math.abs(d.closes[i] / target[i] - 1) * 100 <= p.tolerance : false;
        const shrink = vol5[i] ? d.vols[i] < p.volMax * vol5[i] : false;
        if (!holding && bull && near && shrink && d.closes[i] > ma20[i]) holding = true;
        else if (holding && d.closes[i] < ma20[i]) holding = false;
        out[i] = holding ? 1 : 0;
      }
      return out;
    }
  },

  golden_cross: {
    name: '均线金叉',
    family: '均线',
    defaults: { fast: 5, slow: 10, atrStop: 0 },
    grid: [{ key: 'fast', values: [3, 5, 10] }, { key: 'slow', values: [10, 20, 30] }],
    thesis: '短均线上穿长均线且站上 MA20 时跟进，死叉即离场，吃趋势启动段。',
    rules(p) {
      return { entry: `MA${p.fast} 上穿 MA${p.slow} 且收盘站上 MA20`, exit: `MA${p.fast} 下穿 MA${p.slow}` };
    },
    signal(bars, p) {
      const d = prep(bars);
      const fast = TA.sma(d.closes, p.fast);
      const slow = TA.sma(d.closes, p.slow);
      const ma20 = TA.sma(d.closes, 20);
      const out = new Array(bars.length).fill(0);
      let holding = false;
      for (let i = p.slow + 1; i < bars.length; i++) {
        const up = fast[i - 1] != null && slow[i - 1] != null && fast[i - 1] <= slow[i - 1] && fast[i] > slow[i];
        if (!holding && up && d.closes[i] > ma20[i]) holding = true;
        else if (holding && fast[i] < slow[i]) holding = false;
        out[i] = holding ? 1 : 0;
      }
      return out;
    }
  },

  box_range: {
    name: '箱体震荡',
    family: '区间',
    defaults: { lookback: 60, edge: 3, atrStop: 2.5 },
    grid: [{ key: 'lookback', values: [40, 60, 120] }, { key: 'edge', values: [2, 3, 5] }],
    thesis: '箱底附近低吸、箱顶附近兑现，跌破箱底承认失败，赚区间内的重复波动。',
    rules(p) {
      return { entry: `回踩 ${p.lookback} 日箱底 ${p.edge}% 以内`, exit: `反弹至箱顶 ${p.edge}% 以内或跌破箱底` };
    },
    signal(bars, p) {
      const d = prep(bars);
      const out = new Array(bars.length).fill(0);
      let holding = false;
      for (let i = p.lookback; i < bars.length; i++) {
        const hi = TA.highestBefore(d.highs, i, p.lookback);
        const lo = TA.lowestBefore(d.lows, i, p.lookback);
        if (!Number.isFinite(hi) || !Number.isFinite(lo) || hi <= lo) { out[i] = 0; continue; }
        if (!holding && d.closes[i] <= lo * (1 + p.edge / 100) && d.closes[i] > lo * 0.96) holding = true;
        else if (holding && (d.closes[i] >= hi * (1 - p.edge / 100) || d.closes[i] < lo * 0.96)) holding = false;
        out[i] = holding ? 1 : 0;
      }
      return out;
    }
  }
};

/* 上面 ema_trend 的 signal 需要用到 fast/slow，单独实现避免重复计算 */
STRATEGY_LIB.ema_trend.signal = function (bars, p) {
  const d = prep(bars);
  const fast = TA.ema(d.closes, p.fast);
  const slow = TA.ema(d.closes, p.slow);
  const out = new Array(bars.length).fill(0);
  for (let i = 0; i < bars.length; i++) {
    if (fast[i] != null && slow[i] != null) out[i] = fast[i] > slow[i] ? 1 : 0;
  }
  return out;
};

const TEMPLATE_ORDER = [
  'ema_trend', 'donchian', 'volume_breakout', 'golden_cross', 'shrink_pullback',
  'bollinger', 'rsi_reversal', 'momentum', 'atr_channel', 'box_range'
];

function specParams(template, params) {
  const lib = STRATEGY_LIB[template];
  const out = { ...lib.defaults, ...(params || {}) };
  for (const k of Object.keys(out)) {
    if (!Number.isFinite(+out[k])) out[k] = lib.defaults[k];
    out[k] = +out[k];
  }
  if (out.fast && out.slow && out.fast >= out.slow) out.fast = Math.max(3, Math.floor(out.slow / 2));
  return out;
}

function buildFilter(bars, kind) {
  const n = bars.length;
  const ok = new Array(n).fill(true);
  if (!kind || kind === 'none') return ok;
  const d = prep(bars);
  if (kind === 'trend') {
    for (let i = 0; i < n; i++) ok[i] = d.ema120[i] != null && d.closes[i] > d.ema120[i];
  } else if (kind === 'calm') {
    for (let i = 0; i < n; i++) ok[i] = d.atrRank[i] != null ? d.atrRank[i] < 70 : false;
  }
  return ok;
}

/* ============================================================
   回测
   ============================================================ */

function runBacktest(bars, spec, opts = {}) {
  const n = bars.length;
  const lib = STRATEGY_LIB[spec.template];
  if (!lib) throw new Error('未知策略模板：' + spec.template);

  const params = specParams(spec.template, spec.params);
  const d = prep(bars);
  const sig = lib.signal(bars, params);
  const filterOk = buildFilter(bars, opts.filter || 'none');
  const cost = opts.cost == null ? COST_ONE_WAY : opts.cost;
  const start = clamp(opts.start || 0, 0, Math.max(0, n - 30));

  let cash = 100, shares = 0, entry = null;
  let pending = null;
  let cooldown = -1;
  let stoppedThisBar = false;

  const equity = new Array(n).fill(null);
  const trades = [];
  const entries = [];
  const exits = [];
  const posFlags = new Array(n).fill(0);

  const closeTrade = (i, px, reason) => {
    const ret = px / entry.price - 1;
    trades.push({
      entryIdx: entry.idx, exitIdx: i,
      entryDate: bars[entry.idx].date, exitDate: bars[i].date,
      entryPrice: entry.price, exitPrice: px,
      ret: ret * 100, barsHeld: i - entry.idx, reason
    });
    cash = shares * px;
    shares = 0;
    entry = null;
    exits.push(i);
  };

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    stoppedThisBar = false;

    if (i >= start) {
      if (pending === 'buy' && shares === 0 && i > cooldown) {
        const px = b.open * (1 + cost);
        if (px > 0 && cash > 0) {
          shares = cash / px;
          cash = 0;
          const atrForStop = params.atrStop ? (d.atr[i - 1] || d.atr[i] || 0) : 0;
          entry = {
            idx: i,
            price: px,
            stop: params.atrStop && atrForStop ? b.open - params.atrStop * atrForStop : null
          };
          entries.push(i);
        }
        pending = null;
      } else if (pending === 'sell' && shares > 0) {
        const px = b.open * (1 - cost);
        closeTrade(i, px, '信号离场');
        pending = null;
      }

      if (shares > 0 && entry && entry.stop && b.low <= entry.stop) {
        const px = Math.min(b.open, entry.stop) * (1 - cost);
        if (px > 0) {
          closeTrade(i, px, 'ATR 止损');
          stoppedThisBar = true;
          cooldown = i + 1;
        }
      }

      if (shares > 0 && i - entry.idx >= 60) {
        const px = b.close * (1 - cost);
        closeTrade(i, px, '最长持仓');
        stoppedThisBar = true;
      }
    }

    if (i >= start + 1) {
      const want = sig[i] && filterOk[i] ? 1 : 0;
      if (shares === 0 && want === 1 && !stoppedThisBar && i > cooldown) pending = 'buy';
      else if (shares > 0 && want === 0) pending = 'sell';
    }

    equity[i] = i >= start ? cash + shares * b.close : null;
    posFlags[i] = shares > 0 ? 1 : 0;
  }

  if (shares > 0) {
    const px = bars[n - 1].close * (1 - cost);
    closeTrade(n - 1, px, '持仓至结束');
    equity[n - 1] = cash;
  }

  const eq = equity.slice(start).filter(v => v != null);
  const base = 100;
  const rets = [];
  for (let i = 1; i < eq.length; i++) rets.push(eq[i] / eq[i - 1] - 1);

  const wins = trades.filter(t => t.ret > 0);
  const losses = trades.filter(t => t.ret <= 0);
  const grossWin = sum(wins.map(t => t.ret));
  const grossLoss = Math.abs(sum(losses.map(t => t.ret)));
  const years = eq.length / 252;

  const metrics = {
    totalReturn: (eq[eq.length - 1] / base - 1) * 100,
    cagr: years > 0 ? (Math.pow(eq[eq.length - 1] / base, 1 / years) - 1) * 100 : 0,
    sharpe: TA.sharpe(rets),
    maxDD: TA.maxDrawdown(eq),
    winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: grossLoss === 0 ? (grossWin > 0 ? 9.99 : 0) : grossWin / grossLoss,
    tradeCount: trades.length,
    avgHold: trades.length ? mean(trades.map(t => t.barsHeld)) : 0,
    exposure: mean(posFlags.slice(start)) * 100,
    avgWin: wins.length ? mean(wins.map(t => t.ret)) : 0,
    avgLoss: losses.length ? mean(losses.map(t => t.ret)) : 0,
    bestTrade: trades.length ? Math.max(...trades.map(t => t.ret)) : 0,
    worstTrade: trades.length ? Math.min(...trades.map(t => t.ret)) : 0,
    benchReturn: (bars[n - 1].close / bars[start].close - 1) * 100
  };

  return {
    spec: { ...spec, params, filter: opts.filter || 'none' },
    equity: eq,
    equityIndex: start,
    trades, entries, exits, metrics,
    bounds: { start, end: n - 1 }
  };
}

/* ============================================================
   组合评估 / 排序 / 寻优
   ============================================================ */

function evaluateAll(bars, opts = {}) {
  const out = [];
  for (const id of TEMPLATE_ORDER) {
    const lib = STRATEGY_LIB[id];
    try {
      const res = runBacktest(bars, { template: id, params: lib.defaults, source: 'builtin' }, opts);
      out.push({ id, template: id, name: lib.name, family: lib.family, result: res, source: 'builtin' });
    } catch (e) {
      console.warn('回测失败', id, e);
    }
  }
  return out.sort((a, b) => b.result.metrics.sharpe - a.result.metrics.sharpe);
}

function optimizeTemplate(bars, template, opts = {}) {
  const lib = STRATEGY_LIB[template];
  const grid = lib.grid;
  const combos = [];
  for (const a of grid[0].values) {
    for (const b of grid[1].values) {
      if (grid[0].key === 'fast' && a >= b) continue;
      combos.push({ ...lib.defaults, [grid[0].key]: a, [grid[1].key]: b });
    }
  }

  let best = null;
  for (const params of combos) {
    const res = runBacktest(bars, { template, params }, opts);
    const m = res.metrics;
    if (m.tradeCount < 4) continue;
    const score = m.sharpe - (m.tradeCount < 6 ? 0.25 : 0);
    if (!best || score > best.score) best = { params, res, score };
  }
  if (!best) {
    const res = runBacktest(bars, { template, params: lib.defaults }, opts);
    return { params: lib.defaults, res, improved: false };
  }
  const base = runBacktest(bars, { template, params: lib.defaults }, opts);
  return {
    params: best.params,
    res: best.res,
    improved: best.res.metrics.sharpe > base.metrics.sharpe + 0.02,
    base
  };
}

/* ============================================================
   实时信号引擎
   ============================================================ */

function computeSignal(bars, livePrice) {
  const n = bars.length;
  if (n < 130) return null;
  const d = prep(bars);
  const closes = d.closes.slice();
  const live = Number.isFinite(livePrice) && livePrice > 0 ? livePrice : closes[n - 1];
  closes[n - 1] = live;

  const ema20 = TA.ema(closes, 20);
  const ema60 = TA.ema(closes, 60);
  const rsi = TA.rsi(closes, 14);
  const atr = TA.atr(bars, 14);
  const bb = TA.bollinger(closes, 20, 2);

  const spread = ema60[n - 1] ? ema20[n - 1] / ema60[n - 1] - 1 : 0;
  const trendScore = clamp(50 + Math.tanh(spread / 0.025) * 50, 0, 100);

  const rsiNow = rsi[n - 1] == null ? 50 : rsi[n - 1];
  const momentumScore = clamp(((rsiNow - 30) / 40) * 100, 0, 100);

  const hi20 = Math.max(...closes.slice(-20));
  const lo20 = Math.min(...closes.slice(-20));
  const rangePos = hi20 > lo20 ? ((live - lo20) / (hi20 - lo20)) * 100 : 50;

  const atrPctNow = atr[n - 1] && live ? (atr[n - 1] / live) * 100 : 0;
  const atrWindow = [];
  for (let i = n - 60; i < n; i++) if (d.atrPct[i] != null) atrWindow.push(d.atrPct[i]);
  const atrRank = TA.percentileRank(atrWindow, atrPctNow);
  const stabilityScore = clamp(100 - atrRank, 0, 100);

  const volAvg = mean(bars.slice(-20, -1).map(b => b.volume)) || 1;
  const volRatio = bars[n - 1].volume / volAvg;
  const volumeScore = clamp(50 + (volRatio - 1) * 45, 0, 100);

  const factors = [
    { key: 'trend', name: '趋势', score: trendScore, detail: `EMA20 相对 EMA60 ${Fmt.pct(spread * 100, 2)}`, weight: 0.34 },
    { key: 'momentum', name: '动量', score: momentumScore, detail: `RSI14 ${rsiNow.toFixed(1)}`, weight: 0.24 },
    { key: 'volume', name: '量能', score: volumeScore, detail: `成交量为 20 日均值 ${volRatio.toFixed(2)}×`, weight: 0.14 },
    { key: 'range', name: '区间', score: rangePos, detail: `位于 20 日区间 ${rangePos.toFixed(0)}%`, weight: 0.16 },
    { key: 'stability', name: '稳定', score: stabilityScore, detail: `ATR 波动分位 ${atrRank.toFixed(0)}%`, weight: 0.12 }
  ];

  const composite = sum(factors.map(f => f.score * f.weight));

  let direction = 'wait';
  if (composite >= 62) direction = 'long';
  else if (composite <= 38) direction = 'short';

  const p = clamp(0.35 + (composite / 100) * 0.42, 0.25, 0.8);
  const b = 1.9 + (1 - atrRank / 100) * 1.1;
  const kelly = clamp((p * b - (1 - p)) / b, 0, 0.6);
  const halfKelly = kelly * 0.5 * 100;
  const ev = p * b - (1 - p);

  let position = halfKelly;
  if (direction === 'short') position = 0;
  if (atrRank > 85) position = Math.min(position, 8);
  position = clamp(position, 0, 28);

  const detailText = direction === 'long'
    ? `EMA20 高于 EMA60 ${(spread * 100).toFixed(2)}%，RSI ${rsiNow.toFixed(0)}，${atrRank > 70 ? '波动偏大，轻仓试探' : '波动温和，可顺势持有'}。`
    : direction === 'short'
      ? `均线结构走弱，RSI ${rsiNow.toFixed(0)}，${atrRank > 70 ? '波动放大，避免抢反弹' : '空头占优，观望为主'}。`
      : `多空信号互相抵消：趋势 ${trendScore.toFixed(0)} / 动量 ${momentumScore.toFixed(0)}，等待方向选择。`;

  return {
    live, composite, direction, factors, p, b, kelly: kelly * 100, halfKelly,
    position, ev, atrRank, atrPct: atrPctNow, rsi: rsiNow, spread,
    volRatio, rangePos, bb, ema20: ema20[n - 1], ema60: ema60[n - 1],
    detailText
  };
}


/* 历史综合评分序列（用于面板里的评分轨迹） */
function computeSignalSeries(bars, span = 60) {
  const n = bars.length;
  if (n < 70) return [];
  const d = prep(bars);
  const closes = d.closes;
  const ema20 = TA.ema(closes, 20);
  const ema60 = TA.ema(closes, 60);
  const rsi = TA.rsi(closes, 14);
  const out = [];
  for (let i = Math.max(60, n - span); i < n; i++) {
    const spread = ema60[i] ? ema20[i] / ema60[i] - 1 : 0;
    const trend = clamp(50 + Math.tanh(spread / 0.025) * 50, 0, 100);
    const mom = clamp((((rsi[i] == null ? 50 : rsi[i]) - 30) / 40) * 100, 0, 100);
    let hi = -Infinity, lo = Infinity;
    for (let j = Math.max(0, i - 19); j <= i; j++) {
      if (closes[j] > hi) hi = closes[j];
      if (closes[j] < lo) lo = closes[j];
    }
    const pos = hi > lo ? ((closes[i] - lo) / (hi - lo)) * 100 : 50;
    const volR = d.volMa[i] ? d.vols[i] / d.volMa[i] : 1;
    const volScore = clamp(50 + (volR - 1) * 45, 0, 100);
    const stab = clamp(100 - (d.atrRank[i] == null ? 50 : d.atrRank[i]), 0, 100);
    out.push(trend * 0.34 + mom * 0.24 + volScore * 0.14 + pos * 0.16 + stab * 0.12);
  }
  return out;
}
