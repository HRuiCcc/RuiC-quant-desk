/* ============================================================
   data.js · 行情数据层
   真实日线：腾讯行情（前复权）
   兜底：按代码种子的确定性模拟行情（界面会明确标注）
   ============================================================ */

const UNIVERSE = [
  { code: '600036', name: '招商银行', market: 'sh', kind: 'stock' },
  { code: '600519', name: '贵州茅台', market: 'sh', kind: 'stock' },
  { code: '300750', name: '宁德时代', market: 'sz', kind: 'stock' },
  { code: '002594', name: '比亚迪', market: 'sz', kind: 'stock' },
  { code: '000300', name: '沪深300', market: 'sh', kind: 'index' },
  { code: '510300', name: '沪深300ETF', market: 'sh', kind: 'etf' },
  { code: '00700', name: '腾讯控股', market: 'hk', kind: 'stock', currency: 'HKD' },
  { code: '09988', name: '阿里巴巴-W', market: 'hk', kind: 'stock', currency: 'HKD' }
];

const PRICE_ANCHOR = {
  '600036': 42,
  '600519': 1460,
  '300750': 220,
  '002594': 105,
  '000300': 4100,
  '510300': 4.1,
  '00700': 360,
  '09988': 89
};

const INDEX_CODES = new Set(['000300', '000016', '000905', '000852', '000688', '000922']);

function inferMarket(code) {
  if (INDEX_CODES.has(code)) return 'sh';
  if (/^(60|68|51|50|56|58|11)/.test(code)) return 'sh';
  if (/^(00|30|12|15|16|18|159)/.test(code)) return 'sz';
  if (/^(4|8|9)/.test(code)) return 'bj';
  return 'sh';
}

function resolveSymbol(input) {
  let raw = String(input || '').trim().toUpperCase();
  if (/^[A-Z]+$/.test(raw)) return null; // 美股暂未接入
  raw = raw.replace(/[^0-9]/g, '');

  /* 港股：5 位代码，允许 3~4 位简写 */
  if (raw.length >= 3 && raw.length <= 5) {
    const code = raw.padStart(5, '0');
    const known = UNIVERSE.find(u => u.code === code);
    if (known) return { ...known };
    return { code, name: code, market: 'hk', kind: 'stock', currency: 'HKD' };
  }

  const code = raw.slice(0, 6);
  if (code.length !== 6) return null;
  const known = UNIVERSE.find(u => u.code === code);
  if (known) return { ...known };
  return {
    code,
    name: code,
    market: inferMarket(code),
    kind: code.startsWith('5') || code.startsWith('15') ? 'etf' : 'stock'
  };
}

function parseTencentRows(raw) {
  const bars = [];
  let lastDate = '';
  for (const r of raw) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const open = +r[1], close = +r[2], high = +r[3], low = +r[4];
    if (!Number.isFinite(open) || !Number.isFinite(close) || close <= 0) continue;
    const volume = Number.isFinite(+r[5]) ? +r[5] : 0;
    if (r[0] === lastDate) continue;
    lastDate = r[0];
    bars.push({
      date: r[0],
      open,
      close,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      volume
    });
  }
  bars.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return bars;
}

const TENCENT_HOSTS = [
  'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get',
  'https://ifzq.gtimg.cn/appstock/app/fqkline/get',
  'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get'
];

async function fetchTencentDaily(sym, count = 800) {
  const key = sym.market + sym.code;
  const params = `param=${key},day,,,${count},qfq`;
  let lastError = null;

  for (const base of TENCENT_HOSTS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const res = await fetch(`${base}?${params}`, { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      if (!json || json.code !== 0 || !json.data) throw new Error('接口返回异常');
      const node = json.data[key];
      if (!node) throw new Error('无该标的行情');
      const raw = node.qfqday || node.day || [];
      const bars = parseTencentRows(raw);
      if (bars.length < 60) throw new Error('日线不足 60 根');
      return bars.slice(-count);
    } catch (e) {
      lastError = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('腾讯行情不可用');
}

/* ---------- 东方财富（腾讯被限流时的第二真实源） ---------- */

async function fetchEastmoneyDaily(sym, count = 800) {
  const secid = sym.market === 'hk'
    ? `116.${sym.code}`
    : sym.market === 'sh'
      ? `1.${sym.code}`
      : `0.${sym.code}`;
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}` +
    `&fields1=f1,f2,f3,f4,f5&fields2=f51,f52,f53,f54,f55,f56&klt=101&fqt=1&end=20500101&lmt=${count}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  let json;
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    json = await res.json();
  } finally {
    clearTimeout(timer);
  }
  const rows = json && json.data && json.data.klines;
  if (!rows || !rows.length) throw new Error('东方财富无日线数据');
  const bars = [];
  for (const line of rows) {
    const parts = String(line).split(',');
    if (parts.length < 6) continue;
    const [date, open, close, high, low, volume] = parts;
    const o = +open, c = +close;
    if (!Number.isFinite(o) || !Number.isFinite(c) || c <= 0) continue;
    bars.push({
      date,
      open: o,
      close: c,
      high: Math.max(+high, o, c),
      low: Math.min(+low, o, c),
      volume: Number.isFinite(+volume) ? +volume : 0
    });
  }
  if (bars.length < 60) throw new Error('日线不足 60 根');
  bars.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return bars.slice(-count);
}

/* ---------- 确定性模拟行情 ---------- */

function simulateDaily(sym, count = 800) {
  const rnd = mulberry32(hashSeed(sym.code + '|v1'));
  const gauss = makeGauss(rnd);
  const dates = recentTradingDays(count);
  const anchor = PRICE_ANCHOR[sym.code] || (sym.kind === 'index' ? 3500 : sym.code.startsWith('688') ? 55 : 30);
  const isIndex = sym.kind === 'index';

  let price = anchor * (0.72 + rnd() * 0.5);
  const phase = rnd() * Math.PI * 2;
  const volBase = isIndex ? 0.009 : 0.015;
  const bars = [];

  for (let i = 0; i < count; i++) {
    const t = i + (count - 800);
    /* 慢周期趋势 + 快周期噪声，形成牛熊段落 */
    const drift =
      0.00055 * Math.sin(t / 118 + phase) +
      0.00028 * Math.sin(t / 37 + phase * 2.3) +
      0.00012 * Math.cos(t / 11 + phase);
    const vol = volBase * (0.65 + 0.55 * Math.abs(Math.sin(t / 53 + phase)));
    let ret = drift + vol * gauss();
    if (rnd() < 0.008) ret += (rnd() > 0.5 ? 1 : -1) * (0.03 + rnd() * 0.04);

    const gap = ret * 0.28 + vol * 0.25 * gauss();
    const open = price * (1 + gap);
    const close = price * (1 + ret);
    const wick = Math.abs(ret) * 0.6 + vol * (0.45 + rnd() * 0.5);
    const high = Math.max(open, close) * (1 + wick * (0.35 + rnd() * 0.5));
    const low = Math.min(open, close) * (1 - wick * (0.35 + rnd() * 0.5));

    const turnover = (isIndex ? 2.2e8 : 9e5) * (0.55 + Math.abs(ret) * 26) * (0.7 + rnd() * 0.8);
    bars.push({
      date: dates[i],
      open: +open.toFixed(isIndex ? 2 : 2),
      close: +close.toFixed(isIndex ? 2 : 2),
      high: +high.toFixed(2),
      low: +low.toFixed(2),
      volume: Math.round(turnover)
    });
    price = close;
  }
  return bars;
}

/* ---------- 数据源 ---------- */

const DataFeed = {
  cache: new Map(),
  TTL: 10 * 60 * 1000,

  async load(input, { force = false, count = 800 } = {}) {
    const sym = resolveSymbol(input);
    if (!sym) throw new Error('请输入 A 股 6 位或港股 5 位代码');

    const hit = this.cache.get(sym.code);
    if (hit && !force && Date.now() - hit.fetchedAt < this.TTL) return hit;

    let bars = null;
    let source = 'tencent';
    let error = null;
    let primaryError = null;

    try {
      bars = await fetchTencentDaily(sym, count);
    } catch (e) {
      primaryError = e;
    }
    if (!bars || !bars.length) {
      try {
        bars = await fetchEastmoneyDaily(sym, count);
        source = 'eastmoney';
      } catch (e) {
        error = e;
      }
    }
    if (!bars || !bars.length) {
      bars = simulateDaily(sym, count);
      source = 'sim';
    }

    const data = {
      symbol: sym,
      bars,
      source,
      error: error ? error.message : null,
      primaryError: primaryError ? primaryError.message : null,
      fetchedAt: Date.now()
    };
    this.cache.set(sym.code, data);
    return data;
  },

  hasFresh(input) {
    const sym = resolveSymbol(input);
    if (!sym) return false;
    const hit = this.cache.get(sym.code);
    return !!hit && Date.now() - hit.fetchedAt < this.TTL;
  },

  peek(input) {
    const sym = resolveSymbol(input);
    return sym ? this.cache.get(sym.code) || null : null;
  },

  toWeekly(bars) {
    if (!bars.length) return [];
    const out = [];
    let bucket = null;
    for (const b of bars) {
      const d = parseDay(b.date);
      const offset = (d.getDay() + 6) % 7;
      const monday = new Date(d);
      monday.setDate(d.getDate() - offset);
      const key = dayKey(monday);

      if (!bucket || bucket.key !== key) {
        if (bucket) out.push(bucket.bar);
        bucket = {
          key,
          bar: { date: b.date, open: b.open, close: b.close, high: b.high, low: b.low, volume: b.volume }
        };
      } else {
        bucket.bar.high = Math.max(bucket.bar.high, b.high);
        bucket.bar.low = Math.min(bucket.bar.low, b.low);
        bucket.bar.close = b.close;
        bucket.bar.volume += b.volume;
        bucket.bar.date = b.date;
      }
    }
    if (bucket) out.push(bucket.bar);
    return out;
  }
};

/* ---------- 盘中模拟流（基于最后收盘价的均值回复随机游走） ---------- */

class LiveTape {
  constructor() {
    this.price = 0;
    this.anchor = 0;
    this.prevClose = 0;
    this.vol = 0.0022;
    this.ticks = 0;
  }

  reset(lastClose, prevClose) {
    this.anchor = lastClose;
    this.prevClose = prevClose || lastClose;
    this.price = lastClose;
    this.ticks = 0;
  }

  step(dtMs = 1400) {
    const rnd = (Math.random() * 2 - 1);
    const shock = rnd * this.vol * Math.sqrt(clamp(dtMs / 60000, 0.05, 4));
    const pull = (this.anchor - this.price) * 0.06;
    this.price = this.price + pull + this.price * shock;
    /* 限制在锚点附近，且不越过涨跌停 */
    const lo = Math.max(this.prevClose * 0.9, this.anchor * 0.97);
    const hi = Math.min(this.prevClose * 1.1, this.anchor * 1.03);
    this.price = lo <= hi ? clamp(this.price, lo, hi) : this.anchor;
    if (!Number.isFinite(this.price) || this.price <= 0) this.price = this.anchor;
    this.ticks++;
    return this.price;
  }

  changePct() {
    return this.prevClose ? ((this.price - this.prevClose) / this.prevClose) * 100 : 0;
  }
}
