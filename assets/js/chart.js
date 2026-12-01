/* ============================================================
   chart.js · 自绘 Canvas 图表
   - PriceChart：K 线 + 成交量 + 均线 + 买卖点 + 十字光标 + 缩放平移
   - EquityChart：权益曲线 vs 买入持有
   ============================================================ */

const C_UP = '#FF5443';
const C_DOWN = '#2FC98F';
const C_AMBER = '#F7E03C';
const C_BLUE = '#4FD1CB';
const C_VIOLET = '#D8D3C2';
const C_TEXT = '#EAE6D9';
const C_MUTED = '#8B8677';
const C_DIM = '#5C594F';
const C_GRID = 'rgba(233,229,216,.045)';
const C_GRID_STRONG = 'rgba(233,229,216,.08)';

const MONO_FONT = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const SANS_FONT = '-apple-system, "PingFang SC", "Noto Sans SC", sans-serif';

function sizeCanvas(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h, dpr };
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function weekLabelOf(d) {
  return ['日', '一', '二', '三', '四', '五', '六'][parseDay(d).getDay()];
}

/* ============================================================
   PriceChart
   ============================================================ */

class PriceChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.bars = [];
    this.prevClose = null;
    this.live = null;
    this.ma = { 5: [], 20: [], 60: [] };
    this.marks = { entries: [], exits: [] };
    this.count = 140;
    this.end = 0;
    this.hover = null;
    this.drag = null;
    this.reveal = 1;
    this._animFrom = 0;
    this._raf = null;
    this.size = null;

    this._bind();
    this._ro = new ResizeObserver(() => {
      this.size = null;
      this.resize();
    });
    this._ro.observe(canvas.parentElement);
  }

  destroy() {
    this._ro && this._ro.disconnect();
    if (this._raf) cancelAnimationFrame(this._raf);
  }

  setData(bars, { prevClose = null, live = null, animate = true, volumeUnit = '手' } = {}) {
    this.bars = bars || [];
    this.volumeUnit = volumeUnit;
    this.prevClose = prevClose;
    this.live = live;
    this.end = this.bars.length;
    this.count = Math.min(this.bars.length, Math.max(60, Math.min(150, this.bars.length)));
    this.marks = { entries: [], exits: [] };
    this.hover = null;
    const closes = this.bars.map(b => b.close);
    this.ma = {
      5: TA.sma(closes, 5),
      20: TA.sma(closes, 20),
      60: TA.sma(closes, 60)
    };
    this._updateLegend();
    if (animate && !prefersReducedMotion()) this._animate(); else { this.reveal = 1; this.render(); }
  }

  setMarks(marks) {
    this.marks = marks || { entries: [], exits: [] };
    this.render();
  }

  setLive(price, prevClose) {
    this.live = price;
    if (prevClose != null) this.prevClose = prevClose;
    this.render();
  }

  _updateLegend() {
    const el = document.getElementById('chartLegend');
    if (!el) return;
    const n = this.bars.length;
    for (const k of [5, 20, 60]) {
      const b = el.querySelector(`[data-ma="${k}"]`);
      if (b) b.textContent = this.ma[k] && this.ma[k][n - 1] != null ? Fmt.price(this.ma[k][n - 1]) : '--';
    }
  }

  _animate() {
    this.reveal = 0;
    this._animFrom = performance.now();
    const tick = () => {
      const t = clamp((performance.now() - this._animFrom) / 620, 0, 1);
      this.reveal = 1 - Math.pow(1 - t, 3);
      this.render();
      if (t < 1) this._raf = requestAnimationFrame(tick);
      else this._raf = null;
    };
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(tick);
  }

  resize() {
    this.size = null;
    this.render();
  }

  _measure() {
    if (!this.size) {
      const { ctx, w, h } = sizeCanvas(this.canvas);
      this.size = { ctx, w, h };
    }
    return this.size;
  }

  _plot() {
    const { w, h } = this._measure();
    const padTop = 26;
    const padBottom = 20;
    const axisW = 58;
    const volH = clamp(Math.round(h * 0.2), 40, 84);
    const gap = 12;
    const priceH = Math.max(40, h - padTop - padBottom - volH - gap);
    return {
      x: 6,
      w: w - axisW - 6,
      priceY: padTop,
      priceH,
      volY: padTop + priceH + gap,
      volH,
      axisX: w - axisW + 6
    };
  }

  _visible() {
    const n = this.bars.length;
    const count = clamp(this.count, 20, Math.max(20, n));
    const end = clamp(this.end || n, Math.min(count, n), n);
    const start = Math.max(0, end - count);
    return { start, end, bars: this.bars.slice(start, end), count: end - start };
  }

  render() {
    const { ctx, w, h } = this._measure();
    ctx.clearRect(0, 0, w, h);
    if (!this.bars.length) return;

    const view = this._visible();
    const plot = this._plot();
    if (view.count < 2) return;

    let lo = Infinity, hi = -Infinity;
    for (const b of view.bars) {
      if (b.low < lo) lo = b.low;
      if (b.high > hi) hi = b.high;
    }
    if (this.live != null) {
      lo = Math.min(lo, this.live);
      hi = Math.max(hi, this.live);
    }
    const pad = (hi - lo) * 0.07 || hi * 0.01 || 1;
    lo -= pad; hi += pad;

    const spacing = plot.w / view.count;
    const xOf = (i) => plot.x + (i + 0.5) * spacing;
    const yOf = (p) => plot.priceY + (hi - p) / (hi - lo) * plot.priceH;

    /* ---- 网格与坐标 ---- */
    ctx.save();
    ctx.font = `9px ${MONO_FONT}`;
    ctx.textBaseline = 'middle';
    const liveY = this.live != null ? yOf(this.live) : null;
    for (let t = 0; t <= 4; t++) {
      const p = lo + (hi - lo) * (t / 4);
      const y = Math.round(yOf(p)) + 0.5;
      ctx.strokeStyle = C_GRID;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x + plot.w, y);
      ctx.stroke();
      if (liveY != null && Math.abs(y - liveY) < 10) continue;
      ctx.fillStyle = C_DIM;
      ctx.textAlign = 'left';
      ctx.fillText(p >= 100 ? p.toFixed(1) : p.toFixed(2), plot.axisX + 4, y);
    }
    ctx.restore();

    /* ---- 成交量 ---- */
    let vMax = 0;
    for (const b of view.bars) if (b.volume > vMax) vMax = b.volume;
    ctx.save();
    ctx.font = `8px ${MONO_FONT}`;
    ctx.fillStyle = 'rgba(233,229,216,.28)';
    ctx.textAlign = 'left';
    ctx.fillText('VOL', plot.x + 2, plot.volY - 2);
    const vw = Math.max(1, Math.min(14, spacing * 0.62));
    for (let i = 0; i < view.bars.length; i++) {
      const b = view.bars[i];
      const hgt = vMax ? (b.volume / vMax) * (plot.volH - 8) : 0;
      ctx.fillStyle = b.close >= b.open ? 'rgba(255,84,67,.34)' : 'rgba(47,201,143,.34)';
      ctx.fillRect(xOf(i) - vw / 2, plot.volY + plot.volH - hgt, vw, Math.max(1, hgt));
    }
    ctx.restore();

    /* ---- 动画裁剪 ---- */
    ctx.save();
    if (this.reveal < 1) {
      ctx.beginPath();
      ctx.rect(plot.x, 0, plot.w * this.reveal, h);
      ctx.clip();
    }

    /* ---- K 线 ---- */
    const bw = Math.max(1, Math.min(13, spacing * 0.62));
    for (let i = 0; i < view.bars.length; i++) {
      const b = view.bars[i];
      const cx = xOf(i);
      const up = b.close >= b.open;
      const color = up ? C_UP : C_DOWN;
      const yHigh = yOf(b.high), yLow = yOf(b.low);
      const yOpen = yOf(b.open), yClose = yOf(b.close);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, yHigh);
      ctx.lineTo(Math.round(cx) + 0.5, yLow);
      ctx.stroke();

      const top = Math.min(yOpen, yClose);
      const bh = Math.max(1.2, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(cx - bw / 2, top, Math.max(1, bw), bh);
    }

    /* ---- 均线 ---- */
    const drawMA = (series, color) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.1;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < view.bars.length; i++) {
        const idx = view.start + i;
        const v = series[idx];
        if (v == null) { started = false; continue; }
        const x = xOf(i), y = yOf(v);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };
    drawMA(this.ma[5], C_AMBER);
    drawMA(this.ma[20], C_BLUE);
    drawMA(this.ma[60], C_VIOLET);

    /* ---- 买卖点（按日期映射，兼容周线） ---- */
    const markUp = new Set(this.marks.entries || []);
    const markDown = new Set(this.marks.exits || []);

    for (let i = 0; i < view.bars.length; i++) {
      const b = view.bars[i];
      const cx = xOf(i);
      if (markUp.has(b.date)) this._marker(ctx, cx, yOf(b.low) + 8, 'B', C_UP, 1);
      if (markDown.has(b.date)) this._marker(ctx, cx, yOf(b.high) - 8, 'S', C_DOWN, -1);
    }
    ctx.restore(); /* 结束动画裁剪 */

    /* ---- 最新价参考线 ---- */
    if (this.live != null) {
      const liveUp = this.prevClose == null || this.live >= this.prevClose;
      const color = liveUp ? C_UP : C_DOWN;
      const y = Math.round(yOf(this.live)) + 0.5;
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = liveUp ? 'rgba(255,84,67,.45)' : 'rgba(47,201,143,.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x + plot.w, y);
      ctx.stroke();
      ctx.setLineDash([]);

      const label = Fmt.price(this.live);
      ctx.font = `10px ${MONO_FONT}`;
      const tw = ctx.measureText(label).width + 10;
      ctx.fillStyle = color;
      roundRectPath(ctx, plot.axisX, y - 8, tw, 16, 2);
      ctx.fill();
      ctx.fillStyle = '#0A0A09';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, plot.axisX + 5, y + 0.5);

      /* 右端脉冲点 */
      const dotX = plot.x + plot.w - 2;
      ctx.beginPath();
      ctx.arc(dotX, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = liveUp ? 'rgba(255,84,67,.18)' : 'rgba(47,201,143,.18)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(dotX, y, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();
    }

    /* ---- 时间轴 ---- */
    ctx.save();
    ctx.font = `9px ${MONO_FONT}`;
    ctx.fillStyle = C_DIM;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const ticks = Math.min(5, view.count);
    const spanDays = (parseDay(view.bars[view.count - 1].date) - parseDay(view.bars[0].date)) / DAY_MS;
    const longSpan = spanDays > 320;
    for (let t = 0; t < ticks; t++) {
      const i = Math.round((view.count - 1) * (t / (ticks - 1 || 1)));
      const b = view.bars[i];
      const label = longSpan ? b.date.slice(2, 7) : shortDay(b.date);
      const x = clamp(xOf(i), plot.x + 18, plot.x + plot.w - 18);
      ctx.fillText(label, x, plot.volY + plot.volH + 6);
    }
    ctx.restore();

    /* ---- 十字光标 ---- */
    if (this.hover && this.hover.x >= plot.x && this.hover.x <= plot.x + plot.w) {
      const i = clamp(Math.floor((this.hover.x - plot.x) / spacing), 0, view.count - 1);
      const b = view.bars[i];
      const cx = Math.round(xOf(i)) + 0.5;
      const cy = clamp(this.hover.y, plot.priceY, plot.priceY + plot.priceH);

      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(233,229,216,.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, plot.priceY);
      ctx.lineTo(cx, plot.volY + plot.volH);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(plot.x, Math.round(cy) + 0.5);
      ctx.lineTo(plot.x + plot.w, Math.round(cy) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);

      /* 右侧价格 */
      const priceVal = hi - ((cy - plot.priceY) / plot.priceH) * (hi - lo);
      const ptxt = priceVal.toFixed(2);
      ctx.font = `9.5px ${MONO_FONT}`;
      const pw = ctx.measureText(ptxt).width + 10;
      ctx.fillStyle = '#141310';
      roundRectPath(ctx, plot.axisX, cy - 8, pw, 16, 2);
      ctx.fill();
      ctx.fillStyle = C_TEXT;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(ptxt, plot.axisX + 5, cy);

      /* 底部日期 */
      const dtxt = b.date;
      ctx.font = `9px ${MONO_FONT}`;
      const dw = ctx.measureText(dtxt).width + 12;
      const dx = clamp(cx - dw / 2, plot.x, plot.x + plot.w - dw);
      ctx.fillStyle = '#141310';
      roundRectPath(ctx, dx, plot.volY + plot.volH + 2, dw, 15, 2);
      ctx.fill();
      ctx.fillStyle = C_TEXT;
      ctx.textAlign = 'center';
      ctx.fillText(dtxt, dx + dw / 2, plot.volY + plot.volH + 10);

      this._tooltip(ctx, plot, b, i, view, xOf, spacing);
      ctx.restore();
    }
  }

  _marker(ctx, x, y, label, color, dir) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    if (dir > 0) {
      ctx.moveTo(x, y - 5);
      ctx.lineTo(x - 3.5, y + 1);
      ctx.lineTo(x + 3.5, y + 1);
    } else {
      ctx.moveTo(x, y + 5);
      ctx.lineTo(x - 3.5, y - 1);
      ctx.lineTo(x + 3.5, y - 1);
    }
    ctx.closePath();
    ctx.fill();
    ctx.font = `8px ${MONO_FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = dir > 0 ? 'top' : 'bottom';
    ctx.fillText(label, x, dir > 0 ? y + 2 : y - 2);
    ctx.restore();
  }

  _tooltip(ctx, plot, bar, i, view, xOf, spacing) {
    const boxW = 172, boxH = 90;
    const cx = xOf(i);
    let bx = cx + 16;
    if (bx + boxW > plot.x + plot.w - 4) bx = cx - boxW - 16;
    bx = clamp(bx, plot.x + 4, plot.x + plot.w - boxW - 4);
    let by = this.hover.y - boxH / 2;
    by = clamp(by, plot.priceY + 4, plot.priceY + plot.priceH - boxH - 4);

    const chg = bar.close / bar.open - 1;
    const color = bar.close >= bar.open ? C_UP : C_DOWN;

    ctx.save();
    ctx.fillStyle = 'rgba(10,13,17,.96)';
    ctx.strokeStyle = 'rgba(233,229,216,.12)';
    ctx.lineWidth = 1;
    roundRectPath(ctx, bx, by, boxW, boxH, 3);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `9px ${SANS_FONT}`;
    ctx.fillStyle = C_MUTED;
    ctx.fillText(`${bar.date} 周${weekLabelOf(bar.date)}`, bx + 10, by + 13);

    const cells = [
      ['开', Fmt.price(bar.open), C_TEXT],
      ['高', Fmt.price(bar.high), C_UP],
      ['低', Fmt.price(bar.low), C_DOWN],
      ['收', Fmt.price(bar.close), C_TEXT]
    ];
    cells.forEach((c, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = bx + 10 + col * 82;
      const y = by + 33 + row * 18;
      ctx.font = `9px ${SANS_FONT}`;
      ctx.fillStyle = C_DIM;
      ctx.fillText(c[0], x, y);
      ctx.font = `10px ${MONO_FONT}`;
      ctx.fillStyle = c[2];
      ctx.fillText(c[1], x + 14, y);
    });

    ctx.font = `9px ${SANS_FONT}`;
    ctx.fillStyle = C_DIM;
    ctx.fillText('涨跌', bx + 10, by + 71);
    ctx.font = `10px ${MONO_FONT}`;
    ctx.fillStyle = color;
    ctx.fillText(Fmt.pct(chg * 100), bx + 36, by + 71);

    ctx.font = `9px ${SANS_FONT}`;
    ctx.fillStyle = C_DIM;
    ctx.fillText('量', bx + 100, by + 71);
    ctx.font = `9px ${MONO_FONT}`;
    ctx.fillStyle = C_MUTED;
    ctx.fillText(Fmt.volumeLots(bar.volume, this.volumeUnit || '手'), bx + 112, by + 71);
    ctx.restore();
  }

  /* ---------- 交互 ---------- */

  _bind() {
    const c = this.canvas;

    c.addEventListener('pointermove', (e) => {
      const rect = c.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (this.drag) {
        const plot = this._plot();
        const view = this._visible();
        const spacing = plot.w / Math.max(1, view.count);
        const dx = e.clientX - this.drag.x;
        const shift = Math.round(dx / Math.max(1, spacing));
        if (shift !== 0) {
          const n = this.bars.length;
          this.end = clamp(this.drag.end - shift, view.count, n);
          this.drag.lastShift = shift;
          this.render();
        }
        this.hover = { x, y };
        return;
      }
      this.hover = { x, y };
      this.render();
    });

    c.addEventListener('pointerleave', () => {
      this.hover = null;
      this.render();
    });

    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      c.setPointerCapture(e.pointerId);
      this.drag = { x: e.clientX, end: this._visible().end, lastShift: 0 };
      c.style.cursor = 'grabbing';
    });

    const endDrag = (e) => {
      if (!this.drag) return;
      this.drag = null;
      c.style.cursor = '';
      if (e && c.hasPointerCapture && c.hasPointerCapture(e.pointerId)) c.releasePointerCapture(e.pointerId);
    };
    c.addEventListener('pointerup', endDrag);
    c.addEventListener('pointercancel', endDrag);

    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = c.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const plot = this._plot();
      const view = this._visible();
      const n = this.bars.length;
      const ratio = clamp((x - plot.x) / plot.w, 0, 1);
      const factor = e.deltaY > 0 ? 1.16 : 0.86;
      const newCount = clamp(Math.round(view.count * factor), 30, n);
      const anchor = view.start + ratio * view.count;
      this.count = newCount;
      this.end = clamp(Math.round(anchor + (1 - ratio) * newCount), newCount, n);
      this.render();
    }, { passive: false });

    c.addEventListener('dblclick', () => {
      this.count = Math.min(this.bars.length, Math.max(60, Math.min(150, this.bars.length)));
      this.end = this.bars.length;
      this.render();
    });
  }
}

/* ============================================================
   EquityChart
   ============================================================ */

class EquityChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.equity = [];
    this.bench = [];
    this.reveal = 1;
    this._raf = null;
    this.size = null;
    this._ro = new ResizeObserver(() => { this.size = null; this.render(); });
    this._ro.observe(canvas.parentElement);
  }

  setData(equity, bench = [], animate = true, dates = null) {
    this.equity = equity || [];
    this.bench = bench || [];
    this.dates = dates || null;
    if (animate && !prefersReducedMotion()) this._animate(); else { this.reveal = 1; this.render(); }
  }

  _animate() {
    this.reveal = 0;
    const t0 = performance.now();
    const step = () => {
      const t = clamp((performance.now() - t0) / 650, 0, 1);
      this.reveal = 1 - Math.pow(1 - t, 3);
      this.render();
      if (t < 1) this._raf = requestAnimationFrame(step);
      else this._raf = null;
    };
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(step);
  }

  _measure() {
    if (!this.size) {
      const { ctx, w, h } = sizeCanvas(this.canvas);
      this.size = { ctx, w, h };
    }
    return this.size;
  }

  render() {
    const { ctx, w, h } = this._measure();
    ctx.clearRect(0, 0, w, h);
    if (this.equity.length < 2) return;

    const pad = { l: 6, r: 40, t: 10, b: 12 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    const all = this.equity.concat(this.bench.length ? this.bench : []);
    let lo = Math.min(...all), hi = Math.max(...all);
    if (hi - lo < 1e-6) { hi += 1; lo -= 1; }
    const padv = (hi - lo) * 0.12;
    lo -= padv; hi += padv;

    const xOf = (i) => pad.l + (i / (this.equity.length - 1)) * pw;
    const yOf = (v) => pad.t + (hi - v) / (hi - lo) * ph;

    /* 网格 */
    ctx.save();
    ctx.font = `8px ${MONO_FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (let t = 0; t <= 3; t++) {
      const v = lo + (hi - lo) * (t / 3);
      const y = Math.round(yOf(v)) + 0.5;
      ctx.strokeStyle = C_GRID;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.fillStyle = C_DIM;
      ctx.fillText(v.toFixed(0), pad.l + pw + 6, y);
    }
    /* 100 基线 */
    if (lo < 100 && hi > 100) {
      const y = Math.round(yOf(100)) + 0.5;
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(233,229,216,.16)';
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, 0, pw * this.reveal, h);
    ctx.clip();

    /* 基准 */
    if (this.bench.length > 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(79,209,203,.6)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      this.bench.forEach((v, i) => {
        const x = pad.l + (i / (this.bench.length - 1)) * pw;
        const y = yOf(v);
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    /* 主体 + 面积 */
    const last = this.equity[this.equity.length - 1];
    const gain = last >= 100;
    const lineColor = gain ? C_UP : C_DOWN;

    const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + ph);
    grad.addColorStop(0, gain ? 'rgba(255,84,67,.20)' : 'rgba(47,201,143,.20)');
    grad.addColorStop(1, 'rgba(255,84,67,0)');

    ctx.beginPath();
    this.equity.forEach((v, i) => {
      const x = xOf(i), y = yOf(v);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.lineTo(pad.l + pw, pad.t + ph);
    ctx.lineTo(pad.l, pad.t + ph);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    this.equity.forEach((v, i) => {
      const x = xOf(i), y = yOf(v);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1.4;
    ctx.lineJoin = 'round';
    ctx.stroke();

    const ex = xOf(this.equity.length - 1);
    const ey = yOf(last);
    ctx.beginPath();
    ctx.arc(ex, ey, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = lineColor;
    ctx.fill();
    ctx.restore();

    /* 起止标注 */
    ctx.save();
    ctx.font = `8px ${SANS_FONT}`;
    ctx.fillStyle = C_DIM;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = C_DIM;
    ctx.fillText(this.dates ? `${this.dates.start} 起` : '起点 100', pad.l + 2, h - 1);
    if (this.dates && this.dates.end) {
      ctx.textAlign = 'right';
      ctx.fillText(this.dates.end, pad.l + pw, h - 1);
    }
    ctx.restore();
  }
}


/* ============================================================
   ScoreChart · 综合评分轨迹
   ============================================================ */

class ScoreChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.values = [];
    this.size = null;
    this._ro = new ResizeObserver(() => { this.size = null; this.render(); });
    this._ro.observe(canvas.parentElement);
  }

  setData(values) {
    this.values = values || [];
    this.render();
  }

  _measure() {
    if (!this.size) {
      const { ctx, w, h } = sizeCanvas(this.canvas);
      this.size = { ctx, w, h };
    }
    return this.size;
  }

  render() {
    const { ctx, w, h } = this._measure();
    ctx.clearRect(0, 0, w, h);
    if (this.values.length < 2) return;

    const vals = this.values;
    let lo = Math.min(...vals), hi = Math.max(...vals);
    lo = Math.min(lo, 50); hi = Math.max(hi, 50);
    const padV = Math.max(3, (hi - lo) * 0.25);
    lo -= padV; hi += padV;

    const xOf = (i) => 1 + (i / (vals.length - 1)) * (w - 2);
    const yOf = (v) => 2 + (hi - v) / (hi - lo) * (h - 4);

    /* 50 中线 */
    if (lo < 50 && hi > 50) {
      const y = Math.round(yOf(50)) + 0.5;
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(233,229,216,.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      ctx.restore();
    }

    const last = vals[vals.length - 1];
    const color = last >= 50 ? C_UP : C_DOWN;

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, last >= 50 ? 'rgba(255,84,67,.18)' : 'rgba(47,201,143,.18)');
    grad.addColorStop(1, 'rgba(233,229,216,0)');

    ctx.save();
    ctx.beginPath();
    vals.forEach((v, i) => { i ? ctx.lineTo(xOf(i), yOf(v)) : ctx.moveTo(xOf(i), yOf(v)); });
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    vals.forEach((v, i) => { i ? ctx.lineTo(xOf(i), yOf(v)) : ctx.moveTo(xOf(i), yOf(v)); });
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(xOf(vals.length - 1), yOf(last), 2, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }
}
