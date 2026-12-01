/* ============================================================
   decision.js · 决策仪表盘
   决策卡结构：一句话结论 → 分量表 → 点位 → 风险 → 催化 → 清单 → 边界
   结论 / 评分 / 点位 / 风险 / 催化 / 清单 / 数据边界
   本地规则引擎可独立生成，AI 只负责深化表述，不改价位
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

  let score = Math.round(sig ? sig.composite : 50);
  if (bull) score = Math.min(100, score + 4);
  if (bear) score = Math.max(0, score - 4);
  score += macdBull ? 2 : -2;
  score = clamp(score, 0, 100);

  let action = '观望';
  let tone = 'wait';
  const dir = sig ? sig.direction : 'wait';
  if (dir === 'short') {
    action = score < 28 ? '卖出' : '减仓';
    tone = action === '卖出' ? 'sell' : 'reduce';
  } else if (dir === 'long') {
    if (score >= 72 && !bear) { action = '买入'; tone = 'buy'; }
    else if (score >= 58 && !bear) { action = '持有'; tone = 'hold'; }
  } else if (score < 30 && bear) {
    action = '减仓';
    tone = 'reduce';
  }

  /* ---- 点位 ---- */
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

  /* ---- 风险 ---- */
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
  if (!risks.length) risks.push({ level: 'low', text: '技术面未发现显著风险，仍需按纪律设置止损' });

  /* ---- 催化 ---- */
  const catalysts = [];
  if (bull) catalysts.push({ text: 'MA5 / MA10 / MA20 多头排列，趋势结构完整', source: '技术面' });
  if (macdBull) catalysts.push({ text: dif != null && dif > 0 ? 'MACD 零轴上方金叉，动能偏强' : 'MACD 金叉，动能由弱转强', source: '技术面' });
  if (price > hi20) catalysts.push({ text: `收盘突破 20 日高点 ${px(hi20)}，短线打开空间`, source: '技术面' });
  if (volRatio >= 1.5) catalysts.push({ text: `成交量为 20 日均值的 ${volRatio.toFixed(2)}×，放量配合`, source: '技术面' });
  if (rsi > 30 && rsi < 45) catalysts.push({ text: 'RSI 自超卖区修复，存在技术性反弹需求', source: '技术面' });

  const sector = decisionSector(sym);
  const related = SAMPLE_EVENTS
    .filter(e => e.tags.some(t => sector.tags.includes(t)) || e.sector === sector.name)
    .slice(0, 2);
  for (const e of related) {
    catalysts.push({ text: `${e.title}（热度 ${e.heat}）`, source: '事件样本' });
  }
  if (!catalysts.length) catalysts.push({ text: '暂无明确催化，等待量价与事件共振', source: '技术面' });

  /* ---- 清单 ---- */
  const checklist = [
    {
      item: '均线排列',
      pass: bull ? true : bear ? false : null,
      note: bull ? '多头排列' : bear ? '空头排列' : '均线纠缠'
    },
    {
      item: '站上 MA20',
      pass: above20,
      note: `现价 ${px(price)} / MA20 ${px(ma20)}`
    },
    {
      item: '量能确认',
      pass: volRatio >= 1 ? true : volRatio >= 0.7 ? null : false,
      note: `量比 ${volRatio.toFixed(2)}×`
    },
    {
      item: 'RSI 舒适区',
      pass: rsi >= 40 && rsi <= 70 ? true : rsi >= 30 && rsi <= 78 ? null : false,
      note: `RSI ${rsi.toFixed(1)}`
    },
    {
      item: '回撤控制',
      pass: dd120 > -12 ? true : dd120 > -20 ? null : false,
      note: `距 120 日高点 ${dd120.toFixed(1)}%`
    },
    {
      item: '盈亏比 ≥ 2',
      pass: rr >= 2 ? true : rr >= 1.5 ? null : false,
      note: rr > 0 ? `约 1 : ${rr.toFixed(1)}` : '当前价位不适合建仓'
    }
  ];

  /* ---- 仓位 ---- */
  let positionText = '';
  if (action === '买入') positionText = `建议 ${Math.max(5, sig ? sig.position : 8).toFixed(0)}% 仓位，分两批建仓`;
  else if (action === '持有') positionText = `持有为主，仓位不超过 ${Math.max(5, sig ? sig.position : 8).toFixed(0)}%，不追高`;
  else if (action === '观望') positionText = '以空仓或不超过 5% 的试仓为主，等区间突破';
  else if (action === '减仓') positionText = '降至 5% 以下，反弹分批兑现';
  else positionText = '清仓离场，不逆势抄底';

  /* ---- 置信度 ---- */
  let conf = 58;
  if (source === 'tencent') conf += 10;
  else if (source === 'eastmoney') conf += 8;
  else conf -= 14;
  if (n >= 500) conf += 5;
  if (sig && sig.direction === 'wait') conf -= 4;
  if (atrRank >= 85) conf -= 6;
  if (sig && Math.abs(sig.factors[0].score - 50) > 18 && Math.abs(sig.factors[1].score - 50) > 18) {
    const same = (sig.factors[0].score > 50) === (sig.factors[1].score > 50);
    conf += same ? 5 : -7;
  }
  conf = clamp(Math.round(conf), 25, 85);
  const confLabel = conf >= 68 ? '中高' : conf >= 50 ? '中等' : '偏低';

  /* ---- 一句话 ---- */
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

  return {
    symbol: sym,
    date: last.date,
    price,
    chg,
    score,
    action,
    tone,
    thesis,
    confidence: conf,
    confidenceLabel: confLabel,
    bearish: action === '减仓' || action === '卖出',
    levels: {
      buy: buy == null ? null : r2(buy),
      buy2: buy2 == null ? null : r2(buy2),
      stop: stop == null ? null : r2(stop),
      target: target == null ? null : r2(target),
      support: r2(lo20),
      resistance: r2(hi20),
      rr
    },
    trend: {
      label: bull ? '多头排列' : bear ? '空头排列' : '均线纠缠',
      ma5: r2(ma5), ma10: r2(ma10), ma20: r2(ma20), ma60: ma60 == null ? null : r2(ma60),
      above20, above60, macd: macdBull ? '金叉' : '死叉', dif: dif == null ? null : r2(dif),
      bias20: r2((price / ma20 - 1) * 100),
      strength: Math.round(sig ? sig.composite : 50),
      drawdown: r2(dd120)
    },
    volume: { ratio: volRatio, atrPct, atrRank },
    risks,
    catalysts,
    checklist,
    positionText,
    limits: [
      `数据：${source === 'tencent' ? '腾讯行情（前复权日线）' : source === 'eastmoney' ? '东方财富（前复权日线）' : '本地模拟日线'}，共 ${n} 根，最新 ${last.date}`,
      '盘中价格为基于最后收盘价的演示流，不是真实逐笔成交',
      '未接入财务、筹码与实时新闻，基本面与消息面未纳入评分',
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
  return [
    `# 决策仪表盘 · ${s.name}（${s.code}.${s.market.toUpperCase()}）`,
    '',
    `> ${dec.date} · 收盘 ${px(dec.price)}（${Fmt.pct(dec.chg)}） · 综合评分 ${dec.score} · ${dec.action}`,
    '',
    '## 一句话结论',
    '',
    dec.thesis,
    '',
    `**置信度**：${dec.confidence}%（${dec.confidenceLabel}） · **仓位**：${dec.positionText}`,
    '',
    '## 关键点位',
    '',
    '| 项目 | 价格 |',
    '| --- | --- |',
    `| 理想买入 | ${dec.levels.buy == null ? '暂无（趋势未修复）' : px(dec.levels.buy)} |`,
    `| 次优买入 | ${px(dec.levels.buy2)} |`,
    `| ${dec.bearish ? '破位离场' : '止损'} | ${px(dec.levels.stop)} |`,
    `| ${dec.bearish ? '反抽压力' : '目标'} | ${px(dec.levels.target)} |`,
    `| 支撑 / 压力 | ${px(dec.levels.support)} / ${px(dec.levels.resistance)} |`,
    `| 盈亏比 | ${dec.levels.rr > 0 ? '1 : ' + dec.levels.rr.toFixed(1) : '—'} |`,
    '',
    '## 趋势与量能',
    '',
    `- 均线：${dec.trend.label}（MA5 ${px(dec.trend.ma5)} / MA10 ${px(dec.trend.ma10)} / MA20 ${px(dec.trend.ma20)} / MA60 ${dec.trend.ma60 == null ? '—' : px(dec.trend.ma60)}）`,
    `- MACD：${dec.trend.macd}${dec.trend.dif == null ? '' : '，DIF ' + px(dec.trend.dif)}`,
    `- MA20 乖离：${dec.trend.bias20.toFixed(2)}%`,
    `- 量比：${dec.volume.ratio.toFixed(2)}×；ATR/价格：${dec.volume.atrPct.toFixed(2)}%，波动分位 ${dec.volume.atrRank.toFixed(0)}%`,
    `- 趋势强度：${dec.trend.strength}/100`,
    ...(dec.bestStrategy ? [`- 样本内最优策略：${dec.bestStrategy.name}（夏普 ${dec.bestStrategy.sharpe.toFixed(2)}）`] : []),
    '',
    '## 风险警报',
    '',
    ...dec.risks.map(r => `- ${r.text}`),
    '',
    '## 催化与观察',
    '',
    ...dec.catalysts.map(c => `- ${c.text}${c.source ? '（' + c.source + '）' : ''}`),
    '',
    '## 执行清单',
    '',
    ...dec.checklist.map(c => `- ${mark(c.pass)} ${c.item}：${c.note}`),
    '',
    '## 数据边界',
    '',
    ...dec.limits.map(l => `- ${l}`),
    '',
    `> 本报告由${dec.sourceLabel && dec.sourceLabel !== '本地规则' ? '本地规则引擎计算 + ' + dec.sourceLabel + ' 表述' : '本地规则引擎生成'}，仅供研究，不构成投资建议。`
  ].join('\n');
}
