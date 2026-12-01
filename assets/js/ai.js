/* ============================================================
   ai.js · 多供应商大模型接入（可选）
   DeepSeek / OpenAI / 通义 / Kimi / 智谱 / 硅基 / OpenRouter / Ollama / 自定义
   全部走 OpenAI 兼容 /chat/completions；无可用模型时全部退回本地引擎
   ============================================================ */

const AI_STORAGE_KEY = 'quantdesk.llm';
const AI_LEGACY_KEY = 'quantdesk.ds.key';

function normalizeBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function llmDetail(data, raw) {
  if (data && data.error) {
    if (typeof data.error === 'string') return data.error;
    if (data.error.message) return data.error.message;
  }
  if (data && data.message) return String(data.message);
  return raw ? String(raw).slice(0, 240) : '';
}

function llmFriendlyError(res, data, raw) {
  const detail = llmDetail(data, raw);
  const map = {
    400: '请求参数被接口拒绝',
    401: 'Key 无效或已过期',
    403: '没有访问权限',
    402: '账户余额不足',
    404: '接口路径或模型不存在',
    405: '接口不支持该请求方式',
    408: '请求超时',
    422: '请求参数不被支持',
    429: '请求过于频繁，请稍后再试',
    500: '模型服务暂时不可用',
    502: '模型服务暂时不可用',
    503: '模型服务暂时不可用',
    504: '模型服务暂时不可用'
  };
  const friendly = map[res.status];
  const simple = res.status === 401 || res.status === 403 || res.status === 402 ||
    res.status === 404 || res.status === 429 || res.status >= 500;
  if (friendly && simple) return friendly;
  return detail ? `接口错误（${res.status}）：${detail}` : (friendly || 'HTTP ' + res.status);
}

function llmMessageText(data) {
  const msg = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!msg) return '';
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content.map(part => (typeof part === 'string' ? part : part && part.text ? part.text : '')).join('');
  }
  return '';
}

/* 统一的 OpenAI 兼容请求；json 模式不被支持时自动降级重试一次 */
async function llmChat(cfg, messages, opts = {}) {
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);
  const model = String(cfg.model || '').trim();
  const key = String(cfg.key || '').trim();
  if (!baseUrl) throw new Error('请填写 Base URL');
  if (!model) throw new Error('请填写模型名');
  if (!key && !cfg.keyless) throw new Error('请填写 API Key');

  const url = baseUrl + '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = 'Bearer ' + key;

  const timeout = opts.timeout || 40000;
  const send = async (body) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      const raw = await res.text();
      let data = null;
      try { data = raw ? JSON.parse(raw) : null; } catch (e) { /* keep raw */ }
      return { res, data, raw };
    } finally {
      clearTimeout(timer);
    }
  };

  const body = {
    model,
    messages,
    stream: false,
    max_tokens: opts.maxTokens == null ? 1400 : opts.maxTokens
  };
  if (opts.temperature != null) body.temperature = opts.temperature;
  if (opts.json) body.response_format = { type: 'json_object' };

  let out;
  try {
    out = await send(body);
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('请求超时，模型可能响应较慢');
    if (e instanceof TypeError) throw new Error('网络不可达或被浏览器拦截（检查 Base URL / 代理 / CORS）');
    throw e;
  }

  if (!out.res.ok && (out.res.status === 400 || out.res.status === 422)) {
    const detail = llmDetail(out.data, out.raw);
    const retry = { ...body };
    let changed = false;
    if (retry.response_format && /response_format|json_object|json mode/i.test(detail)) {
      delete retry.response_format;
      changed = true;
    }
    if (retry.temperature != null && /temperature/i.test(detail)) {
      delete retry.temperature;
      changed = true;
    }
    if (changed) {
      try { out = await send(retry); }
      catch (e) {
        if (e.name === 'AbortError') throw new Error('请求超时');
        if (e instanceof TypeError) throw new Error('网络不可达或被浏览器拦截');
        throw e;
      }
    }
  }

  if (!out.res.ok) throw new Error(llmFriendlyError(out.res, out.data, out.raw));
  const content = llmMessageText(out.data);
  if (!content) {
    const reasoning = out.data && out.data.choices && out.data.choices[0] && out.data.choices[0].message
      ? out.data.choices[0].message.reasoning_content : '';
    if (reasoning) throw new Error('模型只返回了推理过程，没有最终答案，请换模型或降低推理强度');
    throw new Error('模型返回为空');
  }
  return content;
}

/* 思考模式参数（DeepSeek / OpenAI 兼容）：thinking 开关 + reasoning_effort 强度 */
function thinkingRequestFields(opts) {
  const level = opts && opts.thinking;
  if (!level) return {};
  if (level === 'off' || level === 'disabled' || level === 'none') return { thinking: { type: 'disabled' } };
  return { thinking: { type: 'enabled' }, reasoning_effort: String(level) };
}

/* 流式对话：OpenAI 兼容 SSE；不支持流式时自动退回普通请求 */
async function llmChatStream(cfg, messages, opts = {}) {
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);
  const model = String(cfg.model || '').trim();
  const key = String(cfg.key || '').trim();
  if (!baseUrl) throw new Error('请填写 Base URL');
  if (!model) throw new Error('请填写模型名');
  if (!key && !cfg.keyless) throw new Error('请填写 API Key');

  const url = baseUrl + '/chat/completions';
  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (key) headers.Authorization = 'Bearer ' + key;

  const ctrl = new AbortController();
  const timeout = opts.timeout || 90000;
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const external = opts.signal;
  const onAbort = () => ctrl.abort();
  if (external) {
    if (external.aborted) ctrl.abort();
    else external.addEventListener('abort', onAbort);
  }

  try {
    const thinkFields = thinkingRequestFields(opts);
    const buildBody = () => {
      const body = {
        model,
        messages,
        stream: true,
        max_tokens: opts.maxTokens == null ? 900 : opts.maxTokens
      };
      if (opts.temperature != null) body.temperature = opts.temperature;
      return { ...body, ...thinkFields };
    };
    const callApi = () => fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildBody()),
      signal: ctrl.signal
    });

    let res = await callApi();

    /* 有的厂商不认 thinking / reasoning_effort：去掉这两个字段重试一次，之后按普通模式回答 */
    if (!res.ok && (res.status === 400 || res.status === 422) && Object.keys(thinkFields).length) {
      const raw = await res.text();
      let data = null;
      try { data = JSON.parse(raw); } catch (e) { /* ignore */ }
      const detail = llmDetail(data, raw);
      if (/thinking|reasoning|unrecognized request argument|unknown (?:field|parameter)|extra fields?/i.test(detail)) {
        Object.keys(thinkFields).forEach(k => delete thinkFields[k]);
        if (typeof opts.onThinkingUnsupported === 'function') opts.onThinkingUnsupported();
        res = await callApi();
      } else {
        throw new Error(llmFriendlyError(res, data, raw));
      }
    }

    if (!res.ok) {
      const raw = await res.text();
      let data = null;
      try { data = JSON.parse(raw); } catch (e) { /* ignore */ }
      throw new Error(llmFriendlyError(res, data, raw));
    }

    const type = res.headers.get('content-type') || '';
    if (!res.body || type.includes('application/json')) {
      const raw = await res.text();
      let data = null;
      try { data = JSON.parse(raw); } catch (e) { /* ignore */ }
      const msg = data && data.choices && data.choices[0] && data.choices[0].message;
      const reasoning = msg && (typeof msg.reasoning_content === 'string' ? msg.reasoning_content
        : (typeof msg.reasoning === 'string' ? msg.reasoning : ''));
      if (reasoning && typeof opts.onReasoning === 'function') opts.onReasoning(reasoning, reasoning);
      const content = llmMessageText(data);
      if (content) {
        if (opts.onDelta) opts.onDelta(content, content);
        return content;
      }
      if (reasoning) return '';
      throw new Error('接口未返回可读内容');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    let reasoningFull = '';
    let sawDone = false;

    while (!sawDone) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':')) continue;
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') { sawDone = true; break; }
        let json = null;
        try { json = JSON.parse(payload); } catch (e) { continue; }
        const delta = json && json.choices && json.choices[0] && json.choices[0].delta;
        if (!delta) continue;
        const rPiece = typeof delta.reasoning_content === 'string' && delta.reasoning_content
          ? delta.reasoning_content
          : (typeof delta.reasoning === 'string' ? delta.reasoning : '');
        if (rPiece) {
          reasoningFull += rPiece;
          if (typeof opts.onReasoning === 'function') opts.onReasoning(rPiece, reasoningFull);
        }
        let piece = '';
        if (typeof delta.content === 'string') piece = delta.content;
        else if (Array.isArray(delta.content)) {
          piece = delta.content.map(part => (typeof part === 'string' ? part : part && part.text ? part.text : '')).join('');
        }
        if (piece) {
          full += piece;
          if (opts.onDelta) opts.onDelta(piece, full);
        }
      }
    }

    if (!full) {
      /* 思考把 token 用光了：只拿到思维链，没有最终答案 */
      if (reasoningFull) return '';
      /* 有些兼容接口忽略 stream:true，退回普通请求 */
      const content = await llmChat(cfg, messages, { ...opts, signal: undefined });
      if (opts.onDelta) opts.onDelta(content, content);
      return content;
    }
    return full;
  } catch (e) {
    if (e.name === 'AbortError') {
      if (external && external.aborted) {
        const err = new Error('已停止');
        err.name = 'AbortError';
        throw err;
      }
      throw new Error('请求超时，模型可能响应较慢');
    }
    if (e instanceof TypeError) throw new Error('网络不可达或被浏览器拦截（检查 Base URL / 代理 / CORS）');
    throw e;
  } finally {
    clearTimeout(timer);
    if (external) external.removeEventListener('abort', onAbort);
  }
}

const AI = {
  providerId: 'deepseek',
  baseUrl: '',
  model: '',
  key: '',
  keys: {},
  verified: false,

  init() {
    let saved = null;
    try { saved = JSON.parse(Store.get(AI_STORAGE_KEY, '') || 'null'); } catch (e) { saved = null; }

    if (saved && saved.provider) {
      const p = llmProvider(saved.provider);
      this.providerId = p.id;
      this.baseUrl = normalizeBaseUrl(saved.baseUrl || p.baseUrl);
      this.model = saved.model || p.models[0] || '';
      this.keys = saved.keys && typeof saved.keys === 'object' ? saved.keys : {};
      this.key = this.keys[this.providerId] || '';
      this.verified = !!saved.verified;
      /* 旧模型名迁移：deepseek-chat / deepseek-reasoner 已下线 */
      if (this.providerId === 'deepseek') {
        const alias = {
          'deepseek-chat': 'deepseek-flash',
          'deepseek-reasoner': 'deepseek-v4-pro',
          'deepseek-v4-flash': 'deepseek-flash',
          'deepseek-v4-flash-vision-exp': 'deepseek-flash'
        };
        if (alias[this.model]) {
          this.model = alias[this.model];
          this.verified = false;
          this.persist();
        }
      }
    } else {
      /* 兼容旧版只存 DeepSeek Key 的格式 */
      const legacy = Store.get(AI_LEGACY_KEY, '');
      const p = llmProvider('deepseek');
      this.providerId = 'deepseek';
      this.baseUrl = p.baseUrl;
      this.model = p.models[0];
      this.keys = legacy ? { deepseek: legacy } : {};
      this.key = legacy;
      this.verified = false;
      if (legacy) {
        this.persist();
        Store.remove(AI_LEGACY_KEY);
      }
    }
  },

  provider() { return llmProvider(this.providerId); },

  get online() {
    return !!this.baseUrl && !!this.model && (!!this.key || !!this.provider().keyless);
  },

  snapshot() {
    return {
      baseUrl: this.baseUrl,
      model: this.model,
      key: this.key,
      keyless: !!this.provider().keyless,
      name: this.provider().name
    };
  },

  persist() {
    Store.set(AI_STORAGE_KEY, JSON.stringify({
      version: 1,
      provider: this.providerId,
      baseUrl: this.baseUrl,
      model: this.model,
      keys: this.keys,
      verified: this.verified
    }));
    this.emit();
  },

  emit() {
    try { window.dispatchEvent(new CustomEvent('ai-state')); } catch (e) { /* ignore */ }
  },

  applyConfig({ provider, baseUrl, model, key }) {
    const p = llmProvider(provider);
    this.providerId = p.id;
    this.baseUrl = normalizeBaseUrl(baseUrl || p.baseUrl);
    this.model = String(model || '').trim();
    this.key = String(key || '').trim();
    if (this.key) this.keys[p.id] = this.key;
    else delete this.keys[p.id];
    this.verified = false;
    this.persist();
  },

  setModel(model) {
    const next = String(model || '').trim();
    if (!next || next === this.model) return;
    this.model = next;
    this.verified = false;
    this.persist();
  },

  setKey(v) {
    this.key = String(v || '').trim();
    if (this.key) this.keys[this.providerId] = this.key;
    else delete this.keys[this.providerId];
    this.verified = false;
    this.persist();
  },

  clearKey(providerId = this.providerId) {
    delete this.keys[providerId];
    if (this.providerId === providerId) this.key = '';
    this.verified = false;
    this.persist();
  },

  async chat(messages, opts = {}) {
    const content = await llmChat(this.snapshot(), messages, opts);
    if (!this.verified) {
      this.verified = true;
      this.persist();
    }
    return content;
  },

  async chatStream(messages, opts = {}) {
    const content = await llmChatStream(this.snapshot(), messages, opts);
    if (!this.verified) {
      this.verified = true;
      this.persist();
    }
    return content;
  },

  async testWith(cfg) {
    const p = llmProvider(cfg.provider || 'custom');
    await llmChat({
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      key: cfg.key,
      keyless: !!p.keyless,
      name: p.name
    }, [{ role: 'user', content: '只回复 OK' }], {
      maxTokens: 256,
      temperature: 0,
      timeout: 30000
    });
    return true;
  },

  async test() {
    await this.testWith({
      provider: this.providerId,
      baseUrl: this.baseUrl,
      model: this.model,
      key: this.key
    });
    return true;
  },

  /* ---------- AI 策略设计 ---------- */

  async designStrategy({ bars, symbol, name, market, brief }) {
    const d = prep(bars);
    const n = bars.length;
    const closes = d.closes;
    const r20 = closes[n - 1] / closes[n - 21] - 1;
    const r60 = closes[n - 1] / closes[n - 61] - 1;
    const rets = TA.returns(closes.slice(-120));
    const vol = TA.std(rets) * Math.sqrt(252) * 100;
    const high120 = Math.max(...closes.slice(-120));
    const drawdown = (closes[n - 1] / high120 - 1) * 100;
    const atrPct = d.atrPct[n - 1] || 0;

    const context = [
      `标的：${name}（${symbol}，${market || 'A股/港股'}）`,
      `最新价：${closes[n - 1].toFixed(2)}`,
      `近 20 日收益：${(r20 * 100).toFixed(2)}%`,
      `近 60 日收益：${(r60 * 100).toFixed(2)}%`,
      `年化波动率：${vol.toFixed(1)}%`,
      `距 120 日高点：${drawdown.toFixed(1)}%`,
      `ATR/价格：${atrPct.toFixed(2)}%`,
      `近 60 日 ATR 分位：${(d.atrRank[n - 1] || 50).toFixed(0)}%`,
      `RSI14：${(d.rsi[n - 1] || 50).toFixed(1)}`,
      `样本长度：${n} 根日线`
    ].join('\n');

    const prompt = `你是一名严谨的 A 股/港股量化策略研究员。请基于给定的市场状态，从固定模板库中选择一个模板并给出参数，供本地回测引擎执行。

【模板库】
1. ema_trend 双均线趋势：params {fast: 5-40, slow: 30-200, atrStop: 0-4}
2. donchian 唐奇安突破：params {entry: 5-60, exit: 3-30, atrStop: 0-4}
3. bollinger 布林均值回归：params {period: 10-40, k: 1.2-3, atrStop: 0-4}
4. rsi_reversal RSI 超卖反转：params {period: 7-21, oversold: 15-40, exitLevel: 45-80, atrStop: 0-4}
5. momentum 动量趋势：params {lookback: 10-120, ma: 20-200, atrStop: 0-4}
6. atr_channel ATR 通道：params {period: 10-40, mult: 1-3.5, atrStop: 0-4}
7. volume_breakout 放量突破：params {lookback: 5-80, volMult: 1.1-4, atrStop: 0-4}
8. shrink_pullback 缩量回踩：params {ma: 5/10/20, tolerance: 0.3-5, volMax: 0.3-1.2, atrStop: 0-4}
9. golden_cross 均线金叉：params {fast: 2-20, slow: 5-60, atrStop: 0-4}
10. box_range 箱体震荡：params {lookback: 20-150, edge: 1-8, atrStop: 0-4}

【当前市场】
${context}

【用户要求】
${brief || '无额外要求，按市场状态选择最匹配的模板与参数。'}

【约束】
- 只选一个模板，参数必须落在范围内且为数字；
- fast 必须小于 slow；
- filter 只能是 none、trend、calm 之一；
- 逻辑必须可被日线回测验证，不要空话。

只输出一个 JSON 对象，不要 markdown，不要解释：
{"template":"模板id","params":{},"filter":"none","name":"中文策略名，不超过8字","thesis":"一句话逻辑，不超过50字","confidence":0到100的整数}`;

    const content = await this.chat([{ role: 'user', content: prompt }], {
      temperature: 0.35, maxTokens: 700, json: true
    });
    const parsed = extractJSON(content);
    if (!parsed) throw new Error('模型未返回可解析的 JSON');
    return normalizeAISpec(parsed, 'ai');
  },

  /* ---------- AI 深化决策卡 ---------- */

  async deepenDecision(dec) {
    const facts = {
      name: dec.symbol.name,
      code: dec.symbol.code,
      market: dec.symbol.market.toUpperCase(),
      date: dec.date,
      price: dec.price,
      chg: dec.chg,
      score: dec.score,
      action: dec.action,
      signal: dec.core.signalLabel,
      timeSensitivity: dec.core.timeSensitivity,
      confidence: dec.confidence,
      levels: dec.levels,
      trend: dec.trend,
      volume: dec.volume,
      chip: dec.chip ? {
        profitRatio: Math.round(dec.chip.profitRatio),
        avgCost: Math.round(dec.chip.avgCost * 100) / 100,
        concentration: Math.round(dec.chip.concentration * 10) / 10,
        health: dec.chip.health
      } : null,
      position: dec.plan.position.suggestion,
      entryPlan: dec.plan.position.entryPlan,
      riskControl: dec.plan.position.riskControl,
      noPosition: dec.core.positionAdvice.noPosition,
      hasPosition: dec.core.positionAdvice.hasPosition,
      invalidation: dec.invalidation,
      guardrail: dec.guardrail,
      phase: { label: dec.phase.label, window: dec.phase.actionWindow, immediate: dec.phase.immediate },
      sentiment: { score: dec.intelligence.sentimentScore, label: dec.intelligence.sentimentLabel, note: dec.intelligence.note },
      factors: dec.attribution.factors,
      localRisks: dec.risks.map(r => r.text),
      localCatalysts: dec.catalysts.map(c => c.text),
      checklist: dec.checklist.map(c => ({ group: c.group, item: c.item, note: c.note, pass: c.pass }))
    };

    const prompt = `你是严谨的 A 股交易研究员。下面是一份已经由规则引擎计算好的决策仪表盘，包含评分、点位、筹码、量价与执行清单。

【已计算事实】
${JSON.stringify(facts, null, 2)}

请在事实基础上深化表述，要求：
1. 不得修改任何价格、评分、仓位与点位，不得自行编造新的价位或百分比；
2. 不得编造新闻、财报、政策或资金数据（你没有实时新闻源，消息面只有演示样本）；
3. 风险与催化要具体到技术结构、量价与筹码关系，不写空话；
4. 空仓者与持仓者要给不同动作，且与上面「仓位/建仓/风控」口径一致；
5. 失效条件必须写清「跌破/站上哪个价位、逻辑就作废」；
6. 语言克制，不喊单，不用"必涨/稳赚"这类表述。

只输出 JSON，不要 markdown：
{"thesis":"一句话结论，80字内","summary":"100字内综合摘要","risks":["风险1","风险2","风险3"],"catalysts":["观察点1","观察点2"],"plan":"仓位一句话，60字内","noPosition":"空仓者动作，80字内","hasPosition":"持仓者动作，80字内","invalidation":"失效条件，80字内","watch":["盘中观察条件1","盘中观察条件2"],"confidence":0到100整数}`;

    const content = await this.chat([{ role: 'user', content: prompt }], {
      temperature: 0.35, maxTokens: 1200, json: true
    });
    const parsed = extractJSON(content);
    if (!parsed) throw new Error('模型未返回可解析的 JSON');

    const arr = (v, max) => Array.isArray(v)
      ? v.filter(x => typeof x === 'string' && x.trim()).slice(0, max).map(x => x.slice(0, 160))
      : [];

    return {
      thesis: typeof parsed.thesis === 'string' ? parsed.thesis.slice(0, 180) : '',
      summary: typeof parsed.summary === 'string' ? parsed.summary.slice(0, 220) : '',
      risks: arr(parsed.risks, 5),
      catalysts: arr(parsed.catalysts, 4),
      plan: typeof parsed.plan === 'string' ? parsed.plan.slice(0, 180) : '',
      noPosition: typeof parsed.noPosition === 'string' ? parsed.noPosition.slice(0, 220) : '',
      hasPosition: typeof parsed.hasPosition === 'string' ? parsed.hasPosition.slice(0, 220) : '',
      invalidation: typeof parsed.invalidation === 'string' ? parsed.invalidation.slice(0, 220) : '',
      watch: arr(parsed.watch, 4),
      confidence: clamp(Math.round(+parsed.confidence || dec.confidence), 0, 100),
      source: this.provider().short + ' 深化'
    };
  },

  /* ---------- AI 事件推演 ---------- */

  async inferEvent(ev) {
    const prompt = `你是 A 股宏观与行业研究员。请对下面这条事件做短线推演，输出可执行、克制的判断，不要夸大。

事件：${ev.title}
板块：${ev.sector}
热度（0-100）：${ev.heat}
相关标签：${(ev.tags || []).join('、')}

只输出 JSON，不要 markdown：
{"direction":"偏多/偏空/中性","confidence":0到100整数,"horizon":"例如 1-3 个交易日","themes":["受益或承压方向"],"names":["A股相关标的，最多3个，没有就空数组"],"why":"推演逻辑，60字内","action":"给交易者的动作建议，50字内","risk":"最大风险点，40字内"}`;

    const content = await this.chat([{ role: 'user', content: prompt }], {
      temperature: 0.4, maxTokens: 700, json: true
    });
    const parsed = extractJSON(content);
    if (!parsed) throw new Error('模型未返回可解析的 JSON');
    const dir = ['偏多', '偏空', '中性'].includes(parsed.direction) ? parsed.direction : '中性';
    return {
      direction: dir,
      tone: dir === '偏多' ? 1 : dir === '偏空' ? -1 : 0,
      confidence: clamp(Math.round(+parsed.confidence || 55), 0, 100),
      horizon: String(parsed.horizon || '1–3 个交易日').slice(0, 24),
      themes: Array.isArray(parsed.themes) ? parsed.themes.slice(0, 4).map(String) : [],
      names: Array.isArray(parsed.names) ? parsed.names.slice(0, 3).map(String) : [],
      why: String(parsed.why || '').slice(0, 120),
      action: String(parsed.action || '').slice(0, 100),
      risk: String(parsed.risk || '').slice(0, 80),
      source: this.provider().short + ' 推演'
    };
  }
};

AI.init();

/* ============================================================
   解析与校验
   ============================================================ */

function extractJSON(text) {
  if (!text) return null;
  let s = String(text).trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(s); } catch (e) { /* continue */ }
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(s.slice(start, end + 1)); } catch (e) { /* ignore */ }
  }
  return null;
}

const PARAM_BOUNDS = {
  ema_trend: { fast: [3, 60], slow: [20, 250], atrStop: [0, 5] },
  donchian: { entry: [5, 80], exit: [3, 40], atrStop: [0, 5] },
  bollinger: { period: [8, 50], k: [1, 3.5], atrStop: [0, 5] },
  rsi_reversal: { period: [5, 25], oversold: [10, 45], exitLevel: [40, 85], atrStop: [0, 5] },
  momentum: { lookback: [5, 150], ma: [10, 250], atrStop: [0, 5] },
  atr_channel: { period: [8, 50], mult: [1, 4], atrStop: [0, 5] },
  volume_breakout: { lookback: [5, 80], volMult: [1.1, 4], atrStop: [0, 5] },
  shrink_pullback: { ma: [5, 20], tolerance: [0.3, 5], volMax: [0.3, 1.2], atrStop: [0, 5] },
  golden_cross: { fast: [2, 20], slow: [5, 60], atrStop: [0, 5] },
  box_range: { lookback: [20, 150], edge: [1, 8], atrStop: [0, 5] }
};

function normalizeAISpec(raw, source) {
  const template = STRATEGY_LIB[raw.template] ? raw.template : null;
  if (!template) throw new Error('模型选择的模板不存在');
  const bounds = PARAM_BOUNDS[template];
  const defaults = STRATEGY_LIB[template].defaults;
  const params = {};
  for (const k of Object.keys(bounds)) {
    const v = Number(raw.params && raw.params[k]);
    const fallback = defaults[k];
    params[k] = Number.isFinite(v) ? clamp(Math.round(v * 100) / 100, bounds[k][0], bounds[k][1]) : fallback;
  }
  if ((template === 'ema_trend' || template === 'golden_cross') && params.fast >= params.slow) {
    params.fast = Math.max(2, Math.floor(params.slow / 2));
  }
  if (template === 'shrink_pullback') {
    params.ma = [5, 10, 20].reduce((a, b) => (Math.abs(b - params.ma) < Math.abs(a - params.ma) ? b : a), 10);
  }
  const filter = ['none', 'trend', 'calm'].includes(raw.filter) ? raw.filter : 'none';
  return {
    template,
    params,
    filter,
    name: String(raw.name || STRATEGY_LIB[template].name).slice(0, 12),
    thesis: String(raw.thesis || '').slice(0, 90),
    confidence: clamp(Math.round(+raw.confidence || 60), 0, 100),
    source
  };
}

/* ============================================================
   本地降级：样本内寻优（不调用模型）
   ============================================================ */

function localDesign(bars, opts = {}) {
  const ranked = evaluateAll(bars, opts);
  const candidates = ranked.filter(r => r.result.metrics.tradeCount >= 4).slice(0, 3);
  let best = null;
  for (const c of candidates) {
    const opt = optimizeTemplate(bars, c.template, opts);
    const sh = opt.res.metrics.sharpe;
    if (!best || sh > best.result.metrics.sharpe) {
      best = {
        template: c.template,
        params: opt.params,
        filter: opts.filter || 'none',
        name: '本地寻优 · ' + STRATEGY_LIB[c.template].name,
        thesis: '未接入模型，按样本内夏普筛选模板并做参数网格寻优；结果存在过拟合风险。',
        source: 'local',
        confidence: 55
      };
    }
  }
  if (!best) {
    best = {
      template: 'ema_trend',
      params: STRATEGY_LIB.ema_trend.defaults,
      filter: 'none',
      name: '本地寻优 · 双均线',
      thesis: '样本内无有效候选，退回默认双均线参数。',
      source: 'local',
      confidence: 40
    };
  }
  return best;
}
