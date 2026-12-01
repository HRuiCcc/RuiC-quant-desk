/* ============================================================
   util.js · 基础工具
   ============================================================ */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;
const sum = (arr) => arr.reduce((a, b) => a + b, 0);
const mean = (arr) => (arr.length ? sum(arr) / arr.length : 0);

const Fmt = {
  price(v, digits = 2) {
    if (v == null || !Number.isFinite(v)) return '--';
    return v.toFixed(digits);
  },
  pct(v, digits = 2, signed = true) {
    if (v == null || !Number.isFinite(v)) return '--';
    const s = `${v > 0 && signed ? '+' : ''}${v.toFixed(digits)}%`;
    return s;
  },
  num(v, digits = 0) {
    if (v == null || !Number.isFinite(v)) return '--';
    return v.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  },
  compact(v) {
    if (v == null || !Number.isFinite(v)) return '--';
    const abs = Math.abs(v);
    if (abs >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (abs >= 1e4) return (v / 1e4).toFixed(1) + '万';
    return v.toFixed(0);
  },
  volumeLots(v, unit = '手') {
    if (!Number.isFinite(v)) return '--';
    if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿' + unit;
    if (v >= 1e4) return (v / 1e4).toFixed(0) + '万' + unit;
    return v.toFixed(0) + unit;
  },
  signed(v, digits = 2) {
    if (!Number.isFinite(v)) return '--';
    return (v > 0 ? '+' : '') + v.toFixed(digits);
  },
  dirClass(v) {
    if (!Number.isFinite(v) || v === 0) return '';
    return v > 0 ? 'up' : 'down';
  }
};

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ---------- 伪随机（可复现） ---------- */

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeGauss(rnd) {
  let spare = null;
  return function () {
    if (spare != null) { const v = spare; spare = null; return v; }
    let u = 0, v = 0, s = 0;
    do {
      u = rnd() * 2 - 1;
      v = rnd() * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const mul = Math.sqrt(-2 * Math.log(s) / s);
    spare = v * mul;
    return u * mul;
  };
}

/* ---------- 日期 ---------- */

const DAY_MS = 86400000;

function parseDay(str) {
  const [y, m, d] = String(str).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

function dayKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shortDay(str) {
  const [, m, d] = String(str).split('-');
  return `${m}-${d}`;
}

function longDay(str) {
  const [y, m, d] = String(str).split('-');
  return `${y}年${Number(m)}月${Number(d)}日`;
}

function isWeekend(date) {
  const w = date.getDay();
  return w === 0 || w === 6;
}

/* 最近 count 个工作日，升序 */
function recentTradingDays(count, endDate = new Date()) {
  const out = [];
  const d = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate(), 12);
  while (out.length < count) {
    if (!isWeekend(d)) out.unshift(dayKey(d));
    d.setTime(d.getTime() - DAY_MS);
  }
  return out;
}

/* 市场时段（本地时区按 Asia/Shanghai 使用） */
function marketSession(now = new Date()) {
  const w = now.getDay();
  if (w === 0 || w === 6) return { open: false, label: '休市', tone: 'closed' };
  const mins = now.getHours() * 60 + now.getMinutes();
  if (mins >= 555 && mins < 570) return { open: false, label: '集合竞价', tone: 'pre' };
  if ((mins >= 570 && mins < 690) || (mins >= 780 && mins < 900)) return { open: true, label: '盘中', tone: 'open' };
  if (mins >= 690 && mins < 780) return { open: false, label: '午间休市', tone: 'break' };
  if (mins >= 540 && mins < 555) return { open: false, label: '盘前', tone: 'pre' };
  if (mins >= 900) return { open: false, label: '已收盘', tone: 'closed' };
  return { open: false, label: '休息', tone: 'closed' };
}

/* ---------- 其他 ---------- */

function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function rafThrottle(fn) {
  let queued = false, lastArgs = null;
  return function (...args) {
    lastArgs = args;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fn.apply(null, lastArgs);
    });
  };
}

const Store = {
  get(key, fallback = '') {
    try { const v = localStorage.getItem(key); return v == null ? fallback : v; }
    catch (e) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); return true; }
    catch (e) { return false; }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }
};
