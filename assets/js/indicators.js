/* ============================================================
   indicators.js · 技术指标
   所有函数返回与输入等长的数组，预热期为 null
   ============================================================ */

const TA = {
  sma(values, n) {
    const out = new Array(values.length).fill(null);
    let acc = 0;
    for (let i = 0; i < values.length; i++) {
      acc += values[i];
      if (i >= n) acc -= values[i - n];
      if (i >= n - 1) out[i] = acc / n;
    }
    return out;
  },

  ema(values, n) {
    const out = new Array(values.length).fill(null);
    const k = 2 / (n + 1);
    let prev = null;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v == null || !Number.isFinite(v)) continue;
      if (prev == null) {
        if (i >= n - 1) {
          let s = 0;
          for (let j = i - n + 1; j <= i; j++) s += values[j];
          prev = s / n;
          out[i] = prev;
        }
      } else {
        prev = v * k + prev * (1 - k);
        out[i] = prev;
      }
    }
    return out;
  },

  rsi(values, n = 14) {
    const out = new Array(values.length).fill(null);
    let ag = 0, al = 0;
    for (let i = 1; i < values.length; i++) {
      const diff = values[i] - values[i - 1];
      const g = Math.max(diff, 0);
      const l = Math.max(-diff, 0);
      if (i <= n) {
        ag += g; al += l;
        if (i === n) {
          ag /= n; al /= n;
          out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
        }
      } else {
        ag = (ag * (n - 1) + g) / n;
        al = (al * (n - 1) + l) / n;
        out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
      }
    }
    return out;
  },

  tr(bars) {
    const out = new Array(bars.length).fill(null);
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (i === 0) { out[i] = b.high - b.low; continue; }
      const pc = bars[i - 1].close;
      out[i] = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    }
    return out;
  },

  atr(bars, n = 14) {
    const tr = TA.tr(bars);
    const out = new Array(bars.length).fill(null);
    let prev = null;
    for (let i = 0; i < tr.length; i++) {
      if (i < n - 1) continue;
      if (prev == null) {
        let s = 0;
        for (let j = 0; j <= i; j++) s += tr[j];
        prev = s / (i + 1);
      } else {
        prev = (prev * (n - 1) + tr[i]) / n;
      }
      out[i] = prev;
    }
    return out;
  },

  stdev(values, n, startIdx) {
    /* 以 startIdx 结尾、长度 n 的样本标准差 */
    if (startIdx < n - 1) return null;
    let s = 0;
    for (let i = startIdx - n + 1; i <= startIdx; i++) s += values[i];
    const m = s / n;
    let v = 0;
    for (let i = startIdx - n + 1; i <= startIdx; i++) v += (values[i] - m) ** 2;
    return Math.sqrt(v / n);
  },

  bollinger(values, n = 20, k = 2) {
    const mid = TA.sma(values, n);
    const upper = new Array(values.length).fill(null);
    const lower = new Array(values.length).fill(null);
    const width = new Array(values.length).fill(null);
    for (let i = 0; i < values.length; i++) {
      if (mid[i] == null) continue;
      const sd = TA.stdev(values, n, i);
      upper[i] = mid[i] + k * sd;
      lower[i] = mid[i] - k * sd;
      width[i] = mid[i] ? (upper[i] - lower[i]) / mid[i] : null;
    }
    return { mid, upper, lower, width };
  },

  rollingMax(values, n) {
    const out = new Array(values.length).fill(null);
    for (let i = n - 1; i < values.length; i++) {
      let m = -Infinity;
      for (let j = i - n + 1; j <= i; j++) if (values[j] > m) m = values[j];
      out[i] = m;
    }
    return out;
  },

  rollingMin(values, n) {
    const out = new Array(values.length).fill(null);
    for (let i = n - 1; i < values.length; i++) {
      let m = Infinity;
      for (let j = i - n + 1; j <= i; j++) if (values[j] < m) m = values[j];
      out[i] = m;
    }
    return out;
  },

  highestBefore(values, i, n) {
    let m = -Infinity;
    for (let j = Math.max(0, i - n); j < i; j++) if (values[j] > m) m = values[j];
    return m;
  },

  lowestBefore(values, i, n) {
    let m = Infinity;
    for (let j = Math.max(0, i - n); j < i; j++) if (values[j] < m) m = values[j];
    return m;
  },

  returns(values) {
    const out = [];
    for (let i = 1; i < values.length; i++) out.push(values[i] / values[i - 1] - 1);
    return out;
  },

  std(arr) {
    if (!arr.length) return 0;
    const m = mean(arr);
    return Math.sqrt(sum(arr.map(v => (v - m) ** 2)) / arr.length);
  },

  maxDrawdown(equity) {
    let peak = equity[0] || 1;
    let mdd = 0;
    for (let i = 1; i < equity.length; i++) {
      if (equity[i] > peak) peak = equity[i];
      const dd = (peak - equity[i]) / peak;
      if (dd > mdd) mdd = dd;
    }
    return mdd * 100;
  },

  sharpe(returns, periods = 252) {
    if (returns.length < 2) return 0;
    const m = mean(returns);
    const sd = TA.std(returns);
    return sd === 0 ? 0 : (m / sd) * Math.sqrt(periods);
  },

  macd(values, fast = 12, slow = 26, signal = 9) {
    const ef = TA.ema(values, fast);
    const es = TA.ema(values, slow);
    const dif = values.map((_, i) => (ef[i] != null && es[i] != null ? ef[i] - es[i] : null));
    const dea = new Array(values.length).fill(null);
    const k = 2 / (signal + 1);
    let prev = null, seed = [];
    for (let i = 0; i < values.length; i++) {
      if (dif[i] == null) continue;
      if (prev == null) {
        seed.push(dif[i]);
        if (seed.length === signal) {
          prev = sum(seed) / seed.length;
          dea[i] = prev;
        }
      } else {
        prev = dif[i] * k + prev * (1 - k);
        dea[i] = prev;
      }
    }
    const hist = values.map((_, i) => (dif[i] != null && dea[i] != null ? (dif[i] - dea[i]) * 2 : null));
    return { dif, dea, hist };
  },

  percentileRank(arr, value) {
    if (!arr.length) return 50;
    let below = 0;
    for (const v of arr) if (v <= value) below++;
    return (below / arr.length) * 100;
  }
};
