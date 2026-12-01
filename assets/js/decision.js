/* ============================================================
   decision.js · 决策仪表盘 v2
   骨架参考 daily_stock_analysis（ZhuLinsen）的「决策仪表盘」：
     核心结论 → 数据透视 → 情报 → 作战计划 → 阶段决策 → 信号归因
   原则：能算的全部本地算；算不出的（财务 / 实时新闻 / 换手率 / 逐笔筹码）
        一律显式标注「未接入」，不编造、不假装。
   价格、评分、点位仍由本地规则引擎决定，AI 只深化表述。
   ============================================================ */

const SECTOR_MAP = {
  '600036': { name: '银行', tags: ['银行', '宏观', '流动性'] },
  '600519': { name: '白酒', tags: ['消费', '白酒'] },
  '300750': { name: '锂电', tags: ['新能源', '锂电', '储能'] },
  '002594': { name: '汽车', tags: ['汽车', '新能源'] },
  '000300': { name: '宽基', tags: ['宏观', '指数'] },
  '510300': { name: '宽基ETF', tags: ['宏观', '指数'] },
  '00700': { name: '互联网', tags: ['算力', '海外', '消费'] },
  '09988': { name: '互联网', tags: ['消费', '海外'] }
};

const r2 = (v) => Math.round(v * 100) / 100;
const px = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');

function decisionSector(sym) {
  return SECTOR_MAP[sym.code] || { name: '未分类', tags: [] };
}

function localDateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function normDateKey(s) {
  const t = String(s || '').replace(/[^0-9]/g, '');
  if (t.length === 8) return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
  return String(s || '');
}

/* ============================================================
   交易阶段 · 按市场与本地时钟判断当前处在哪个动作窗口
   数据是日线收盘，阶段只决定「现在该做什么动作」，不改变结论
   ============================================================ */

function marketPhase(sym, now, lastDate) {
  const isHK = sym.market === 'hk';
  const day = now.getDay();
  const mins = now.getHours() * 60 + now.getMinutes();
  const dataDate = normDateKey(lastDate);
  const today = localDateKey(now);
  const stale = dataDate && dataDate !== today;
  const weekend = day === 0 || day === 6;

  /* A 股：集合竞价 9:15 · 上午 9:30–11:30 · 午休 · 下午 13:00–14:57 · 收盘竞价 14:57–15:00
     港股：集合竞价 9:00 · 上午 9:30–12:00 · 午休 · 下午 13:00–16:00 · 收盘竞价 16:00–16:10
     列：[起, 止, key, label, actionWindow, immediate, nextCheck] */
  const table = isHK
    ? [
        [0, 540, 'premarket', '盘前', '盘前计划', '核对隔夜消息与昨日收盘，写死今日计划', '09:00 集合竞价'],
        [540, 570, 'premarket', '集合竞价', '盘前计划', '只看不动，等开盘价确认方向', '09:30 开盘'],
        [570, 720, 'intraday', '盘中', '盘中跟踪', '按计划挂单，不追价', '12:00 午休'],
        [720, 780, 'lunch_break', '午间休市', '午间确认', '复核上午量价，必要时调整计划', '13:00 开盘'],
        [780, 960, 'intraday', '盘中', '盘中跟踪', '按计划挂单，不追价', '16:00 收盘竞价'],
        [960, 970, 'closing_auction', '收盘竞价', '收盘前风控', '确认收盘是否守住关键位', '16:10 收盘'],
        [970, 1440, 'postmarket', '盘后', '盘后复盘', '复盘今日执行，把明日计划写死', '明日开盘前']
      ]
    : [
        [0, 555, 'premarket', '盘前', '盘前计划', '核对隔夜消息与昨日收盘，写死今日计划', '09:15 集合竞价'],
        [555, 570, 'premarket', '集合竞价', '盘前计划', '只看不动，等开盘价确认方向', '09:30 开盘'],
        [570, 690, 'intraday', '盘中', '盘中跟踪', '按计划挂单，不追价', '11:30 午休'],
        [690, 780, 'lunch_break', '午间休市', '午间确认', '复核上午量价，必要时调整计划', '13:00 开盘'],
        [780, 897, 'intraday', '盘中', '盘中跟踪', '按计划挂单，不追价', '14:57 收盘竞价'],
        [897, 900, 'closing_auction', '收盘竞价', '收盘前风控', '确认收盘是否守住关键位', '15:00 收盘'],
        [900, 1440, 'postmarket', '盘后', '盘后复盘', '复盘今日执行，把明日计划写死', '明日开盘前']
      ];

  if (weekend) {
    return {
      key: 'non_trading',
      label: '非交易日',
      actionWindow: '休市 · 只做复盘与计划',
      immediate: '无盘中动作',
      nextCheck: '下一交易日开盘前',
      note: '周末不产生新的量价信息，结论沿用最后交易日收盘数据。',
      stale
    };
  }

  const row = table.find(([a, b]) => mins >= a && mins < b) || table[table.length - 1];
  return {
    key: row[2],
    label: row[3],
    actionWindow: row[4],
    immediate: row[5],
    nextCheck: row[6],
    note: '',
    stale
  };
}

/* ============================================================
   筹码结构（近似）
   用近 120 根日线的「典型价 × 成交量」当成本分布：
   - 平均成本 = 成交量加权均价
   - 获利比例 = 成本低于现价的成交量占比
   - 集中度 = 加权标准差 / 均价（越小越集中）
   这是日线级别的近似，真正的筹码分布需要逐笔或 L2 数据。
   ============================================================ */

function chipProfile(bars, price) {
  const look = bars.slice(-120);
  if (look.length < 20) return null;
  const tp = (b) => (b.high + b.low + b.close) / 3;
  const totalV = look.reduce((s, b) => s + (b.volume || 0), 0);
  if (!totalV) return null;

  const avgCost = look.reduce((s, b) => s + tp(b) * b.volume, 0) / totalV;
  const profitV = look.reduce((s, b) => s + (tp(b) <= price ? b.volume : 0), 0);
  const profitRatio = (profitV / totalV) * 100;
  const variance = look.reduce((s, b) => s + b.volume * Math.pow(tp(b) - avgCost, 2), 0) / totalV;
  const concentration = avgCost ? (Math.sqrt(variance) / avgCost) * 100 : 0;

  let health = '一般';
  let note = '';
  if (profitRatio >= 90) {
    health = '警惕';
    note = '几乎全员浮盈，获利了结压力最大，追高容易接到派发';
  } else if (profitRatio >= 60) {
    health = concentration <= 12 ? '健康' : '一般';
    note = concentration <= 12 ? '多数筹码在成本区上方，浮盈适中且成本集中，回踩有承接' : '浮盈健康但成本分散，震荡时换手会放大';
  } else if (profitRatio >= 30) {
    health = '一般';
    note = '约一半筹码处于套牢状态，反弹到成本区会有解套抛压';
  } else {
    health = '警惕';
    note = '大部分筹码被套，上方套牢盘构成持续压力，反弹需放量消化';
  }

  return {
    profitRatio,
    avgCost,
    concentration,
    health,
    note,
    againstPrice: (price / avgCost - 1) * 100,
    window: look.length,
    approx: true
  };
}

/* ============================================================
   主函数
   ============================================================ */

function buildDecision(bars, sym, sig, source) {
  const n = bars.length;
  const d = prep(bars);
  const closes = d.closes;
  const last = bars[n - 1];
  const prev = bars[n - 2] || last;
  const price = last.close;
  const chg = prev.close ? (price / prev.close - 1) * 100 : 0;

  const ma5 = TA.sma(closes, 5)[n - 1];
  const ma10 = TA.sma(closes, 10)[n - 1];
  const ma20 = TA.sma(closes, 20)[n - 1];
  const ma60 = TA.sma(closes, 60)[n - 1];
  const macd = TA.macd(closes);
  const dif = macd.dif[n - 1];
  const dea = macd.dea[n - 1];
  const macdBull = dif != null && dea != null && dif > dea;
  const rsi = d.rsi[n - 1] == null ? 50 : d.rsi[n - 1];
  const atr = d.atr[n - 1] || price * 0.02;
  const atrPct = d.atrPct[n - 1] || 2;
  const atrRank = d.atrRank[n - 1] == null ? 50 : d.atrRank[n - 1];
  const volRatio = d.volMa[n - 1] ? d.vols[n - 1] / d.volMa[n - 1] : 1;

  const hi20 = Math.max(...d.highs.slice(-20));
  const lo20 = Math.min(...d.lows.slice(-20));
  const hi60 = Math.max(...d.highs.slice(-60));
  const lo60 = Math.min(...d.lows.slice(-60));
  const high120 = Math.max(...closes.slice(-120));
  const dd120 = (price / high120 - 1) * 100;

  const bull = ma5 > ma10 && ma10 > ma20;
  const bear = ma5 < ma10 && ma10 < ma20;
  const above20 = price > ma20;
  const above60 = ma60 == null || price > ma60;
  const bias20 = (price / ma20 - 1) * 100;
  const rangePos = hi20 > lo20 ? ((price - lo20) / (hi20 - lo20)) * 100 : 50;

  /* ---------- 评分与动作 ---------- */

  let score = Math.round(sig ? sig.composite : 50);
  if (bull) score = Math.min(100, score + 4);
  if (bear) score = Math.max(0, score - 4);
  score += macdBull ? 2 : -2;
  score = clamp(score, 0, 100);

  const dir = sig ? sig.direction : 'wait';
  let action = '观望';
  let tone = 'wait';
  let guardrail = '';

  if (dir === 'short') {
    action = score < 28 ? '卖出' : '减仓';
    tone = action === '卖出' ? 'sell' : 'reduce';
  } else if (dir === 'long') {
    if (score >= 72 && !bear) { action = '买入'; tone = 'buy'; }
    else if (score >= 58 && !bear) { action = '持有'; tone = 'hold'; }
    else if (bear) {
      action = '观望';
      tone = 'wait';
      guardrail = `评分 ${score} 落在偏多区间，但 MA5 ${px(ma5)} < MA10 ${px(ma10)} < MA20 ${px(ma20)} 为空头排列，按趋势纪律降级为观望，不做逆势买入`;
    }
  } else if (score < 30 && bear) {
    action = '减仓';
    tone = 'reduce';
    guardrail = `方向信号为观望，但评分 ${score} 与空头排列同时出现，按风险优先原则降级为减仓`;
  }
  if (dir === 'short' && score >= 28) {
    guardrail = `方向偏空但评分 ${score} 未进入卖出区间（<28），按纪律只减不清，保留观察仓位`;
  }

  const bearish = action === '减仓' || action === '卖出';

  /* ---------- 点位 ---------- */

  let buy = null, buy2 = null, stop = null, target = null;
  if (action === '买入' || action === '持有') {
    buy = Math.min(price, Math.max(ma10, ma20));
    buy = clamp(buy, lo20, price);
    buy2 = Math.max(lo20, buy - atr * 0.8);
    stop = Math.min(lo20, buy) - atr * 0.6;
    target = Math.max(hi20, buy + atr * 2.4);
  } else if (action === '观望') {
    buy = lo20;
    buy2 = lo20 - atr * 0.5;
    stop = lo20 - atr;
    target = hi20;
  } else {
    buy = null;
    buy2 = lo20;
    stop = lo20 - atr * 0.5;
    target = hi20;
  }
  const rr = buy && stop && target && buy > stop ? (target - buy) / (buy - stop) : 0;
  const stopRiskPct = stop && price > stop ? ((price - stop) / price) * 100 : 0;
  const buyRiskPct = buy && stop && buy > stop ? ((buy - stop) / buy) * 100 : 0;
  const upsidePct = target ? ((target / price - 1) * 100) : 0;
  const downsidePct = stop ? ((stop / price - 1) * 100) : 0;

  /* ---------- 筹码 / 量价 ---------- */

  const chip = chipProfile(bars, price);

  let volStatus = '平量';
  if (volRatio >= 1.5) volStatus = '放量';
  else if (volRatio >= 1.1) volStatus = '温和放量';
  else if (volRatio <= 0.7) volStatus = '缩量';
  else if (volRatio <= 0.9) volStatus = '温和缩量';

  let volMeaning;
  const upDay = chg >= 0;
  if (volStatus === '放量') {
    volMeaning = upDay ? '放量上涨，资金参与度高，突破更容易被确认' : '放量下跌，抛压释放中，短线不宜接飞刀';
  } else if (volStatus === '温和放量') {
    volMeaning = upDay ? '量价温和同步，属于健康的推进节奏' : '小幅放量回落，需观察是否演变为恐慌抛售';
  } else if (volStatus === '缩量') {
    volMeaning = upDay ? '缩量上行，追高意愿不足，突破容易假' : '缩量回调，抛压减轻，但缺乏承接也算不上有效止跌';
  } else if (volStatus === '温和缩量') {
    volMeaning = upDay ? '温和缩量上行，属于整理中的正常回抽' : '温和缩量回落，多空都在观望';
  } else {
    volMeaning = '量能与 20 日均值持平，方向由价格结构决定';
  }

  /* ---------- 风险 ---------- */

  const risks = [];
  if (bear) risks.push({ level: 'high', text: `均线空头排列（MA5 ${px(ma5)} < MA10 ${px(ma10)} < MA20 ${px(ma20)}），中期趋势向下` });
  else if (!above20) risks.push({ level: 'mid', text: `收盘价 ${px(price)} 位于 MA20 ${px(ma20)} 下方，趋势尚未修复` });
  if (!above60) risks.push({ level: 'high', text: `价格跌破 MA60 ${px(ma60)}，中期支撑失守` });
  if (atrRank >= 85) risks.push({ level: 'mid', text: `ATR 波动处于近 60 日 ${atrRank.toFixed(0)}% 分位，止损容易被日内波动扫掉` });
  if (rsi >= 75) risks.push({ level: 'mid', text: `RSI ${rsi.toFixed(1)} 进入超买区，追高性价比下降` });
  if (rsi <= 30) risks.push({ level: 'mid', text: `RSI ${rsi.toFixed(1)} 处于超卖区，但下跌趋势中可能持续钝化` });
  if (dd120 <= -15) risks.push({ level: 'high', text: `距 120 日高点回撤 ${dd120.toFixed(1)}%，套牢盘构成上方压力` });
  if (volRatio < 0.6) risks.push({ level: 'mid', text: `成交量为 20 日均值的 ${volRatio.toFixed(2)}×，量能不足` });
  if (price >= hi20 * 0.985) risks.push({ level: 'low', text: `价格逼近 20 日压力 ${px(hi20)}，突破需要放量确认` });
  if (chip && chip.profitRatio >= 90) risks.push({ level: 'mid', text: `获利盘比例约 ${chip.profitRatio.toFixed(0)}%，浮盈兑现压力集中在当前价位上方` });
  if (chip && chip.profitRatio <= 30) risks.push({ level: 'mid', text: `获利盘仅约 ${chip.profitRatio.toFixed(0)}%，上方套牢盘密集，反弹到 ${px(chip.avgCost)} 一带会遇到解套抛压` });
  if (Math.abs(bias20) >= 12) risks.push({ level: 'mid', text: `MA20 乖离 ${bias20.toFixed(1)}%，价格偏离中枢过远，存在均值回归压力` });
  if (!risks.length) risks.push({ level: 'low', text: '技术面未发现显著风险，仍需按纪律设置止损' });

  /* ---------- 催化 ---------- */

  const catalysts = [];
  if (bull) catalysts.push({ text: 'MA5 / MA10 / MA20 多头排列，趋势结构完整', source: '技术面' });
  if (macdBull) catalysts.push({ text: dif != null && dif > 0 ? 'MACD 零轴上方金叉，动能偏强' : 'MACD 金叉，动能由弱转强', source: '技术面' });
  if (price > hi20) catalysts.push({ text: `收盘突破 20 日高点 ${px(hi20)}，短线打开空间`, source: '技术面' });
  if (volRatio >= 1.5) catalysts.push({ text: `成交量为 20 日均值的 ${volRatio.toFixed(2)}×，放量配合`, source: '技术面' });
  if (rsi > 30 && rsi < 45) catalysts.push({ text: 'RSI 自超卖区修复，存在技术性反弹需求', source: '技术面' });
  if (chip && chip.profitRatio >= 95) catalysts.push({ text: '成本区全面低于现价，抛压释放充分，回踩容易获得承接', source: '筹码近似' });

  const sector = decisionSector(sym);
  const related = SAMPLE_EVENTS
    .filter(e => e.tags.some(t => sector.tags.includes(t)) || e.sector === sector.name)
    .slice(0, 3);
  for (const e of related) {
    catalysts.push({ text: `${e.title}（热度 ${e.heat}，样本事件）`, source: '事件样本' });
  }
  if (!catalysts.length) catalysts.push({ text: '暂无明确催化，等待量价与事件共振', source: '技术面' });

  /* ---------- 情报（仅演示样本，非实时新闻） ---------- */

  const relatedAll = SAMPLE_EVENTS.filter(e => e.tags.some(t => sector.tags.includes(t)) || e.sector === sector.name);
  const biasSum = relatedAll.reduce((s, e) => s + e.bias * (e.heat / 100), 0);
  const sentimentScore = relatedAll.length ? clamp(50 + biasSum * 8, 0, 100) : null;
  const sentimentLabel = sentimentScore == null ? '无样本'
    : sentimentScore >= 60 ? '偏多' : sentimentScore <= 40 ? '偏空' : '中性';

  const negativeEvents = relatedAll.filter(e => e.bias < 0);

  /* ---------- 检查清单（分组，全部可复核） ---------- */

  const biasPass = Math.abs(bias20) <= 5 ? true : Math.abs(bias20) <= 10 ? null : false;
  const atrPass = atrRank <= 70 ? true : atrRank <= 85 ? null : false;
  const stopRiskPass = stopRiskPct >= 1.5 && stopRiskPct <= 8 ? true : stopRiskPct > 8 ? null : false;
  const newsPass = !relatedAll.length ? null : negativeEvents.length === 0 ? true : negativeEvents.length === 1 ? null : false;

  const checklist = [
    { group: '结构', item: '均线排列', pass: bull ? true : bear ? false : null, note: bull ? '多头排列' : bear ? '空头排列' : '均线纠缠' },
    { group: '结构', item: '站上 MA20', pass: above20, note: `现价 ${px(price)} / MA20 ${px(ma20)}` },
    { group: '结构', item: 'MACD 方向', pass: macdBull, note: `${macdBull ? '金叉' : '死叉'}${dif == null ? '' : ' · DIF ' + px(dif)}` },

    { group: '位置', item: 'RSI 舒适区', pass: rsi >= 40 && rsi <= 70 ? true : rsi >= 30 && rsi <= 78 ? null : false, note: `RSI ${rsi.toFixed(1)}` },
    { group: '位置', item: 'MA20 乖离', pass: biasPass, note: `${bias20 >= 0 ? '+' : ''}${bias20.toFixed(1)}%${Math.abs(bias20) > 10 ? ' · 偏离过大' : ''}` },
    { group: '位置', item: '回撤控制', pass: dd120 > -12 ? true : dd120 > -20 ? null : false, note: `距 120 日高点 ${dd120.toFixed(1)}%` },

    { group: '量价', item: '量能确认', pass: volRatio >= 1 ? true : volRatio >= 0.7 ? null : false, note: `${volStatus} · 量比 ${volRatio.toFixed(2)}×` },
    { group: '量价', item: '波动可控', pass: atrPass, note: `ATR ${atrPct.toFixed(2)}% · 分位 ${atrRank.toFixed(0)}%` },

    { group: '纪律', item: '盈亏比 ≥ 2', pass: rr >= 2 ? true : rr >= 1.5 ? null : false, note: rr > 0 ? `约 1 : ${rr.toFixed(1)}` : '当前价位不适合建仓' },
    { group: '纪律', item: '止损空间', pass: stopRiskPass, note: stopRiskPct ? `现价至止损 ${stopRiskPct.toFixed(1)}%` : '—' },
    { group: '纪律', item: '无重大利空（样本）', pass: newsPass, note: relatedAll.length ? `相关样本 ${relatedAll.length} 条 · 负向 ${negativeEvents.length} 条` : '无相关样本，不能当作通过' }
  ];

  /* ---------- 分持仓建议 ---------- */

  const posRaw = sig ? sig.position : 8;
  const pos = clamp(Math.round(posRaw * 10) / 10, 0, 30);
  const posCheng = (pos / 10).toFixed(1);
  /* 半仓：halfPos 单位「成」，halfPct 单位「%」；pos 本身是百分数 */
  const halfPos = Math.max(0.5, Math.round(pos / 2) / 10);
  const halfPct = Math.max(5, Math.round(pos / 2));

  let noPosition, hasPosition, suggestion, entryPlan, riskControl;

  if (action === '买入') {
    noPosition = `等回踩 ${px(buy)} 附近分两批建仓，首批不超过 ${halfPos} 成；不追高于 ${px(Math.min(hi20, price * 1.03))}，一日内涨超 5% 就放弃当日建仓。`;
    hasPosition = `已有仓位继续持有，可在 ${px(buy2)}–${px(buy)} 区间加至 ${posCheng} 成；止损 ${px(stop)}，跌破先减半。`;
    suggestion = `约 ${pos}% 仓（${posCheng} 成），单标的不超过 3 成`;
    entryPlan = `第一批 ${halfPos} 成在 ${px(buy)} 试仓；第二批在回踩 ${px(buy2)} 或放量站上 ${px(hi20)} 后补足`;
    riskControl = `止损 ${px(stop)}（距现价 ${stopRiskPct.toFixed(1)}%）；浮盈超过 1 个 ATR 后止损上移到成本价，之后按 ${px(atr * 1.5)} 的步长移动`;
  } else if (action === '持有') {
    noPosition = `不新建仓。等回踩 ${px(buy2)}–${px(buy)} 出现缩量止跌，或放量站上 ${px(hi20)} 再考虑，当前追高赔率不足。`;
    hasPosition = `持有为主，仓位不超过 ${posCheng} 成；跌破 ${px(stop)} 减半，反抽 ${px(hi20)} 不过量则先兑现一部分。`;
    suggestion = `持有不超过 ${posCheng} 成，不加仓`;
    entryPlan = `不主动加仓；若必须建仓，只在 ${px(buy2)} 下方小仓试，且总仓位不超过 ${halfPos} 成`;
    riskControl = `止损上移至 ${px(stop)}；单日跌破 MA20 ${px(ma20)} 且收在下方，先降一半`;
  } else if (action === '观望') {
    noPosition = `空仓等待。区间 ${px(lo20)}–${px(hi20)} 内不参与，等放量突破 ${px(hi20)} 或回踩 ${px(lo20)} 出现止跌信号再决策。`;
    hasPosition = `仓位降到 ${halfPct}% 以内（约 ${(halfPct / 10).toFixed(1)} 成），不加仓；跌破 ${px(lo20)} 无条件减半。`;
    suggestion = `空仓或不超过 ${halfPct}% 的试仓`;
    entryPlan = `突破 ${px(hi20)} 且量比 ≥ 1.5 才算有效突破；回踩 ${px(lo20)} 需缩量止跌，两者都不满足就不动手`;
    riskControl = `试仓止损 ${px(stop)}；区间内不补仓、不摊平`;
  } else if (action === '减仓') {
    noPosition = `不参与。趋势与量能都不支持做多，等结构重建（站上 MA20 且均线转多）再回到观察名单。`;
    hasPosition = `反抽 ${px(hi20)} 附近分批减仓，先减一半；跌破 ${px(lo20)} 直接清掉剩余，不摊平。`;
    suggestion = `降至 5% 以下（0.5 成以内）`;
    entryPlan = `不建新仓；已有仓位按「反抽减、破位清」执行`;
    riskControl = `硬止损 ${px(stop)}；跌破 ${px(lo20)} 视为区间破位，不留博弈仓`;
  } else {
    noPosition = `回避。空头排列且跌破关键支撑，不接飞刀，等站回 MA60 ${ma60 == null ? '—' : px(ma60)} 再评估。`;
    hasPosition = `清仓离场，不保留博弈仓；若一定要留，不超过 0.5 成并设硬止损 ${px(stop)}。`;
    suggestion = `清仓（0 成）`;
    entryPlan = `不建仓；等价格重新站上 MA20 且 MA5 上穿 MA10 后再说`;
    riskControl = `无条件止损 ${px(stop)}；下跌趋势中不补仓、不抢反弹`;
  }

  /* ---------- 失效条件 ---------- */

  let invalidation;
  if (action === '买入') {
    invalidation = `收盘跌破 ${px(stop)}（距现价 ${Math.abs(downsidePct).toFixed(1)}%），或放量跌破 MA20 ${px(ma20)} 且三日内收不回来 → 买入逻辑失效，转为观望并离场。`;
  } else if (action === '持有') {
    invalidation = `收盘跌破 ${px(stop)}，或 MA5 下穿 MA10 且量能放大 → 持有逻辑失效，先减半再评估。`;
  } else if (action === '观望') {
    invalidation = `放量站上 ${px(hi20)}（突破成立）或跌破 ${px(lo20)}（区间下破）→ 观望假设失效，按新方向重新出卡。`;
  } else {
    invalidation = `放量收复 ${px(ma20)} 并站稳三日，或重新站上 ${px(hi20)} → 空头逻辑失效，停止减仓并重新评估。`;
  }

  /* ---------- 时效性 ---------- */

  let timeSensitivity = '不急';
  let timeReason = '没有接近关键位的即时触发条件，按周内节奏跟踪即可';
  const nearLevel = Math.min(Math.abs(price / hi20 - 1), Math.abs(price / lo20 - 1)) * 100;
  if (action === '卖出' || action === '减仓') {
    timeSensitivity = '今日内';
    timeReason = '减仓/离场属于风险动作，越晚执行滑点越大';
  } else if (Math.abs(chg) >= 4) {
    timeSensitivity = '今日内';
    timeReason = `当日振幅 ${Math.abs(chg).toFixed(1)}%，价格已在异动，计划不能拖到明天`;
  } else if (nearLevel <= 1.5 && (action === '买入' || action === '观望')) {
    timeSensitivity = '今日内';
    timeReason = `距关键位（${px(hi20)} / ${px(lo20)}）仅 ${nearLevel.toFixed(1)}%，突破或破位可能就在一两个交易日内发生`;
  } else if (action === '买入') {
    timeSensitivity = '本周内';
    timeReason = '回踩区间尚未到达，本周内出现理想买点再执行';
  } else if (action === '持有') {
    timeSensitivity = '本周内';
    timeReason = '趋势未破坏，按周内节奏跟踪止损位即可';
  }

  /* ---------- 阶段决策 ---------- */

  const now = new Date();
  const phase = marketPhase(sym, now, last.date);
  const phaseWatch = [
    `收盘能否守在支撑 ${px(lo20)} 上方`,
    `量能能否回到 20 日均量上方（当前 ${volRatio.toFixed(2)}×）`,
    `价格站上 ${px(hi20)} 后是否放量确认`,
    `RSI ${rsi.toFixed(1)} 是否回到 40–70 舒适区`
  ];
  if (action === '减仓' || action === '卖出') {
    phaseWatch.unshift(`反抽 ${px(hi20)} 遇阻即减，不等更高价`);
  }

  const dataLimitations = [];
  if (source === 'sim') dataLimitations.push('行情为本地确定性模拟日线，不是真实成交数据');
  if (phase.stale) dataLimitations.push(`行情最新只到 ${last.date}，与当前日期（${localDateKey(now)}）不一致，阶段判断仅作窗口参考`);
  dataLimitations.push('日线收盘数据，不包含盘中逐笔与盘口，盘中动作只能按计划挂单');
  dataLimitations.push('未接入实时新闻、公告、资金流与财务数据');

  let confidenceReason;
  if (source === 'tencent') confidenceReason = `腾讯前复权日线 ${n} 根，数据完整；结论完全建立在技术面上`;
  else if (source === 'eastmoney') confidenceReason = `东方财富前复权日线 ${n} 根；来源为备用通道，置信度略降`;
  else confidenceReason = '本地模拟日线，量价关系不具备真实市场含义，置信度按最低档处理';

  /* ---------- 信号归因 ---------- */

  const factors = sig ? sig.factors : [];
  const factorSorted = factors.slice().sort((a, b) => b.score - a.score);
  let strongestBullish = factorSorted.length ? `${factorSorted[0].name}（${Math.round(factorSorted[0].score)} 分）` : '无明显看多信号';
  let strongestBearish = factorSorted.length ? `${factorSorted[factorSorted.length - 1].name}（${Math.round(factorSorted[factorSorted.length - 1].score)} 分）` : '无明显看空信号';
  const hiRisk = risks.find(r => r.level === 'high');
  if (hiRisk) strongestBearish = hiRisk.text;
  else if (risks.length && risks[0].level === 'mid') strongestBearish = risks[0].text;
  const firstCatalyst = catalysts.find(c => c.source === '技术面');
  if (firstCatalyst) strongestBullish = firstCatalyst.text;

  /* ---------- 短期 / 中期展望 ---------- */

  const shortTerm = (() => {
    if (rangePos >= 85) return `位于 20 日区间上沿（${rangePos.toFixed(0)}%），1–3 日内以能否放量突破 ${px(hi20)} 为分水岭；突破失败大概率回到 ${px(lo20)} 附近震荡。`;
    if (rangePos <= 15) return `位于 20 日区间下沿（${rangePos.toFixed(0)}%），1–3 日内关注 ${px(lo20)} 是否被有效跌破；缩量止跌则可能反抽 ${px((lo20 + hi20) / 2)}。`;
    return `处于 20 日区间中部（${rangePos.toFixed(0)}%），1–3 日内方向不明，量能 ${volStatus}，以 ${px(lo20)}–${px(hi20)} 的箱体思路对待。`;
  })();

  const mediumTerm = (() => {
    const parts = [];
    if (ma60 != null) {
      parts.push(price > ma60 ? `价格在 MA60 ${px(ma60)} 上方，中期结构未破坏` : `价格在 MA60 ${px(ma60)} 下方，中期结构偏弱`);
    }
    parts.push(bull ? '均线多头排列，1–2 周内以回踩 MA10/MA20 作为加仓窗口' : bear ? '均线空头排列，1–2 周内反抽 MA20 是减仓窗口' : '均线纠缠，1–2 周内大概率维持震荡');
    if (chip) parts.push(`筹码平均成本约 ${px(chip.avgCost)}，现价${chip.againstPrice >= 0 ? '高于' : '低于'}成本 ${Math.abs(chip.againstPrice).toFixed(1)}%`);
    return parts.join('；') + '。';
  })();

  /* ---------- 置信度 ---------- */

  let conf = 58;
  if (source === 'tencent') conf += 10;
  else if (source === 'eastmoney') conf += 8;
  else conf -= 14;
  if (n >= 500) conf += 5;
  if (sig && sig.direction === 'wait') conf -= 4;
  if (atrRank >= 85) conf -= 6;
  if (factors.length >= 2) {
    if (Math.abs(factors[0].score - 50) > 18 && Math.abs(factors[1].score - 50) > 18) {
      const same = (factors[0].score > 50) === (factors[1].score > 50);
      conf += same ? 5 : -7;
    }
  }
  /* 分项一致性：五因子方向是否一致 */
  const upCount = factors.filter(f => f.score >= 60).length;
  const downCount = factors.filter(f => f.score <= 40).length;
  if (upCount >= 4 || downCount >= 4) conf += 4;
  else if (upCount >= 2 && downCount >= 2) conf -= 5;
  conf = clamp(Math.round(conf), 25, 85);
  const confLabel = conf >= 68 ? '中高' : conf >= 50 ? '中等' : '偏低';

  /* ---------- 一句话与摘要 ---------- */

  let thesis;
  if (action === '买入') {
    thesis = `均线${bull ? '多头排列' : '结构转强'}，价格站上 MA20，${volRatio >= 1 ? '量能配合' : '量能一般'}；回踩 ${px(buy)} 附近分批，跌破 ${px(stop)} 离场。`;
  } else if (action === '持有') {
    thesis = `趋势仍偏多但${atrRank >= 85 ? '波动放大' : '上方接近压力'}，持有不追高；跌破 ${px(stop)} 减仓。`;
  } else if (action === '观望') {
    thesis = `多空信号互相抵消，价格处于 ${px(lo20)}–${px(hi20)} 区间；等站上 ${px(hi20)} 或回踩 ${px(lo20)} 再决策。`;
  } else if (action === '减仓') {
    thesis = `均线走弱且量能不足，反抽 ${px(hi20)} 附近是减仓窗口；跌破 ${px(lo20)} 坚决离场。`;
  } else {
    thesis = `空头排列，价格 ${px(price)}；反抽 ${px(hi20)} 是减仓机会，不建议逆势抄底。`;
  }

  const keyPoints = [
    `${bull ? '多头排列' : bear ? '空头排列' : '均线纠缠'} · RSI ${rsi.toFixed(1)} · 量比 ${volRatio.toFixed(2)}×`,
    `区间位置 ${rangePos.toFixed(0)}%（${px(lo20)}–${px(hi20)}）· 距 120 日高点 ${dd120.toFixed(1)}%`,
    chip ? `筹码：获利盘约 ${chip.profitRatio.toFixed(0)}%，平均成本 ${px(chip.avgCost)}，${chip.health}` : '筹码数据不足',
    `盈亏比 1 : ${rr > 0 ? rr.toFixed(1) : '—'} · 止损空间 ${stopRiskPct.toFixed(1)}%`
  ];

  const summary = (() => {
    const dirWord = action === '买入' ? '偏多可建仓' : action === '持有' ? '偏多持有' : action === '观望' ? '方向不明' : action === '减仓' ? '转弱需降仓' : '空头需离场';
    return `${sym.name} 最新收于 ${px(price)}（${Fmt.pct(chg)}），评分 ${score}，结论「${action}」，属于${dirWord}。` +
      `${bull ? '均线多头排列' : bear ? '均线空头排列' : '均线纠缠'}，RSI ${rsi.toFixed(1)}，${volStatus}${volRatio >= 1.1 ? '（量比 ' + volRatio.toFixed(2) + '×）' : ''}。` +
      `参考点位：买入 ${buy == null ? '暂无' : px(buy)}，止损 ${px(stop)}，目标 ${px(target)}，盈亏比 1 : ${rr > 0 ? rr.toFixed(1) : '—'}。`;
  })();

  const sectorName = sector.name;

  return {
    /* 基础 */
    symbol: sym,
    date: last.date,
    price,
    chg,
    score,
    action,
    tone,
    thesis,
    summary,
    confidence: conf,
    confidenceLabel: confLabel,
    bearish,

    /* 核心结论 */
    core: {
      signalType: action === '买入' ? 'buy' : action === '持有' ? 'hold' : action === '减仓' || action === '卖出' ? 'sell' : (bear ? 'alert' : 'hold'),
      signalLabel: action === '买入' ? '买入信号' : action === '持有' ? '持有观望' : action === '减仓' || action === '卖出' ? '卖出信号' : (bear ? '风险警告' : '观望等待'),
      timeSensitivity,
      timeReason,
      positionAdvice: { noPosition, hasPosition }
    },

    /* 关键点位 */
    levels: {
      buy: buy == null ? null : r2(buy),
      buy2: buy2 == null ? null : r2(buy2),
      stop: stop == null ? null : r2(stop),
      target: target == null ? null : r2(target),
      support: r2(lo20),
      resistance: r2(hi20),
      support60: r2(lo60),
      resistance60: r2(hi60),
      rr,
      stopRiskPct,
      buyRiskPct,
      upsidePct,
      downsidePct,
      atr: r2(atr)
    },

    /* 趋势与量能 */
    trend: {
      label: bull ? '多头排列' : bear ? '空头排列' : '均线纠缠',
      ma5: r2(ma5), ma10: r2(ma10), ma20: r2(ma20), ma60: ma60 == null ? null : r2(ma60),
      above20, above60, macd: macdBull ? '金叉' : '死叉', dif: dif == null ? null : r2(dif),
      bias20: r2(bias20),
      strength: Math.round(sig ? sig.composite : 50),
      drawdown: r2(dd120),
      rangePos: r2(rangePos)
    },
    volume: {
      ratio: volRatio,
      status: volStatus,
      meaning: volMeaning,
      atrPct,
      atrRank,
      volMa: d.volMa[n - 1] ? Math.round(d.volMa[n - 1]) : null
    },

    /* 数据透视 · 筹码近似 */
    chip,

    /* 情报（样本） */
    intelligence: {
      sentimentScore: sentimentScore == null ? null : Math.round(sentimentScore),
      sentimentLabel,
      events: relatedAll.map(e => ({ time: e.time, title: e.title, heat: e.heat, bias: e.bias, sector: e.sector })),
      note: '事件为内置演示样本，不是实时新闻；接入新闻源前，消息面不参与评分',
      earningsNote: '未接入财报与业绩预告，基本面未计入评分'
    },

    risks,
    catalysts,
    checklist,
    invalidation,
    guardrail,

    /* 作战计划 */
    plan: {
      sniper: {
        idealBuy: buy == null ? null : r2(buy),
        idealBuyNote: buy == null ? '趋势未修复，暂不给理想买点' : `距现价 ${(((buy / price) - 1) * 100).toFixed(1)}%，止损空间 ${buyRiskPct.toFixed(1)}%`,
        secondaryBuy: buy2 == null ? null : r2(buy2),
        stopLoss: stop == null ? null : r2(stop),
        takeProfit: target == null ? null : r2(target),
        takeProfitNote: `距现价 ${upsidePct >= 0 ? '+' : ''}${upsidePct.toFixed(1)}%`
      },
      position: { pos, posCheng, suggestion, entryPlan, riskControl }
    },

    /* 阶段决策 */
    phase: {
      key: phase.key,
      label: phase.label,
      actionWindow: phase.actionWindow,
      immediate: phase.immediate,
      nextCheck: phase.nextCheck,
      watch: phaseWatch,
      confidenceReason,
      dataLimitations
    },

    /* 信号归因 */
    attribution: {
      factors: factors.map(f => ({ name: f.name, score: Math.round(f.score), weight: f.weight, detail: f.detail })),
      strongestBullish,
      strongestBearish,
      coverage: [
        { name: '技术面', status: 'full', note: '均线 / 动量 / 量价 / 波动 / 区间，全部本地计算' },
        { name: '事件样本', status: relatedAll.length ? 'sample' : 'none', note: relatedAll.length ? `命中 ${relatedAll.length} 条演示事件，仅作情绪参考` : '无相关样本' },
        { name: '基本面', status: 'none', note: '未接入财报与业绩预告' },
        { name: '大盘环境', status: 'none', note: '未接入指数与资金流' }
      ]
    },

    /* 展望 */
    outlook: { shortTerm, mediumTerm },
    keyPoints,

    positionText: suggestion,
    limits: [
      `数据：${source === 'tencent' ? '腾讯行情（前复权日线）' : source === 'eastmoney' ? '东方财富（前复权日线）' : '本地模拟日线'}，共 ${n} 根，最新 ${last.date}`,
      '盘中价格为基于最后收盘价的演示流，不是真实逐笔成交',
      chip ? `筹码结构由近 ${chip.window} 根日线的「典型价 × 成交量」近似，真实筹码分布需要逐笔或 L2 数据` : '筹码数据不足 20 根，未计算',
      '未接入换手率（需流通股本）、财务、实时新闻与资金流；基本面与消息面未纳入评分',
      '点位由均线、ATR 与区间高低点推演，仅用于研究'
    ],
    sector
  };
}

/* ============================================================
   Markdown 导出
   ============================================================ */

function decisionMarkdown(dec) {
  const s = dec.symbol;
  const mark = (pass) => (pass === true ? '✅' : pass === null ? '⚠️' : '❌');
  const groups = ['结构', '位置', '量价', '纪律'];
  const checkLines = [];
  for (const g of groups) {
    const items = dec.checklist.filter(c => c.group === g);
    if (!items.length) continue;
    checkLines.push(`**${g}**`, '');
    for (const c of items) checkLines.push(`- ${mark(c.pass)} ${c.item}：${c.note}`);
    checkLines.push('');
  }

  const out = [
    `# 决策仪表盘 · ${s.name}（${s.code}.${s.market.toUpperCase()}）`,
    '',
    `> ${dec.date} · 收盘 ${px(dec.price)}（${Fmt.pct(dec.chg)}） · 综合评分 ${dec.score} · ${dec.action}`,
    '',
    `**信号**：${dec.core.signalLabel} · **时效**：${dec.core.timeSensitivity}（${dec.core.timeReason}）`,
    '',
    '## 一句话结论',
    '',
    dec.thesis,
    '',
    `**置信度**：${dec.confidence}%（${dec.confidenceLabel}） · **仓位**：${dec.plan.position.suggestion}`,
    '',
    '## 分持仓建议',
    '',
    `- **空仓者**：${dec.core.positionAdvice.noPosition}`,
    `- **持仓者**：${dec.core.positionAdvice.hasPosition}`,
    ''
  ];

  if (dec.guardrail) {
    out.push('## 纪律校验', '', `> ${dec.guardrail}`, '');
  }

  out.push(
    '## 关键点位',
    '',
    '| 项目 | 价格 | 说明 |',
    '| --- | --- | --- |',
    `| 理想买入 | ${dec.levels.buy == null ? '暂无（趋势未修复）' : px(dec.levels.buy)} | ${dec.plan.sniper.idealBuyNote} |`,
    `| 次优买入 | ${px(dec.levels.buy2)} | 回踩更保守的加仓位 |`,
    `| ${dec.bearish ? '破位离场' : '止损'} | ${px(dec.levels.stop)} | 风险 ${dec.levels.stopRiskPct.toFixed(1)}% |`,
    `| ${dec.bearish ? '反抽压力' : '目标'} | ${px(dec.levels.target)} | ${dec.plan.sniper.takeProfitNote} |`,
    `| 支撑 / 压力 | ${px(dec.levels.support)} / ${px(dec.levels.resistance)} | 20 日区间 |`,
    `| 60 日支撑 / 压力 | ${px(dec.levels.support60)} / ${px(dec.levels.resistance60)} | 中期结构 |`,
    `| 盈亏比 | ${dec.levels.rr > 0 ? '1 : ' + dec.levels.rr.toFixed(1) : '—'} | ATR ${px(dec.levels.atr)} |`,
    '',
    '## 趋势与量能',
    '',
    `- 均线：${dec.trend.label}（MA5 ${px(dec.trend.ma5)} / MA10 ${px(dec.trend.ma10)} / MA20 ${px(dec.trend.ma20)} / MA60 ${dec.trend.ma60 == null ? '—' : px(dec.trend.ma60)}）`,
    `- MACD：${dec.trend.macd}${dec.trend.dif == null ? '' : '，DIF ' + px(dec.trend.dif)}`,
    `- MA20 乖离：${dec.trend.bias20.toFixed(2)}%`,
    `- 量比：${dec.volume.ratio.toFixed(2)}×（${dec.volume.status}）；ATR/价格：${dec.volume.atrPct.toFixed(2)}%，波动分位 ${dec.volume.atrRank.toFixed(0)}%`,
    `- 量能含义：${dec.volume.meaning}`,
    `- 区间位置：20 日区间 ${dec.trend.rangePos.toFixed(0)}%`,
    `- 趋势强度：${dec.trend.strength}/100`,
    ...(dec.bestStrategy ? [`- 样本内最优策略：${dec.bestStrategy.name}（夏普 ${dec.bestStrategy.sharpe.toFixed(2)}）`] : [])
  );

  if (dec.chip) {
    out.push(
      '',
      '## 筹码结构（日线近似）',
      '',
      `- 获利盘比例：约 ${dec.chip.profitRatio.toFixed(0)}%`,
      `- 平均成本：${px(dec.chip.avgCost)}（现价较成本 ${dec.chip.againstPrice >= 0 ? '+' : ''}${dec.chip.againstPrice.toFixed(1)}%）`,
      `- 成本集中度：${dec.chip.concentration.toFixed(1)}%（越小越集中）`,
      `- 健康度：${dec.chip.health} — ${dec.chip.note}`
    );
  }

  out.push(
    '',
    '## 风险警报',
    '',
    ...dec.risks.map(r => `- [${r.level === 'high' ? '高' : r.level === 'mid' ? '中' : '低'}] ${r.text}`),
    '',
    '## 催化与观察',
    '',
    ...dec.catalysts.map(c => `- ${c.text}${c.source ? '（' + c.source + '）' : ''}`)
  );

  out.push(
    '',
    '## 作战计划',
    '',
    `- **仓位**：${dec.plan.position.suggestion}`,
    `- **建仓计划**：${dec.plan.position.entryPlan}`,
    `- **风控**：${dec.plan.position.riskControl}`,
    '',
    '### 失效条件',
    '',
    dec.invalidation,
    '',
    '## 执行清单',
    '',
    ...checkLines
  );

  out.push(
    '## 阶段决策',
    '',
    `- 当前阶段：${dec.phase.label}（${dec.phase.actionWindow}）`,
    `- 立即动作：${dec.phase.immediate}`,
    `- 下次检查：${dec.phase.nextCheck}`,
    ...dec.phase.watch.map(w => `- 观察条件：${w}`),
    '',
    '## 信号归因',
    '',
    ...dec.attribution.factors.map(f => `- ${f.name} ${f.score} 分（权重 ${(f.weight * 100).toFixed(0)}%）：${f.detail}`),
    '',
    `- 最强看多：${dec.attribution.strongestBullish}`,
    `- 最强看空：${dec.attribution.strongestBearish}`,
    '',
    '### 证据覆盖',
    '',
    ...dec.attribution.coverage.map(c => `- ${c.name}：${c.status === 'full' ? '已接入' : c.status === 'sample' ? '仅样本' : '未接入'} — ${c.note}`)
  );

  out.push(
    '',
    '## 展望',
    '',
    `**1–3 日**：${dec.outlook.shortTerm}`,
    '',
    `**1–2 周**：${dec.outlook.mediumTerm}`,
    '',
    '## 数据边界',
    '',
    ...dec.limits.map(l => `- ${l}`),
    '',
    `> 本报告由${dec.sourceLabel && dec.sourceLabel !== '本地规则' ? '本地规则引擎计算 + ' + dec.sourceLabel + ' 表述' : '本地规则引擎生成'}，仅供研究，不构成投资建议。`
  );

  return out.join('\n');
}
