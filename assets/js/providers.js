/* ============================================================
   providers.js · 大模型供应商注册表
   全部走 OpenAI 兼容的 /chat/completions；模型名可自由输入
   ============================================================ */

const LLM_PROVIDERS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    short: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    keyless: false,
    note: '官方接口；flash 便宜、带视觉，v4-pro 推理更强。思考模式默认开启，可在对话里调强度。'
  },
  {
    id: 'openai',
    name: 'OpenAI',
    short: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    keyless: false,
    note: '需要可访问 api.openai.com 的网络与 OpenAI Key。'
  },
  {
    id: 'qwen',
    name: '通义千问',
    short: '通义',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo'],
    keyless: false,
    note: '阿里云百炼 DashScope 兼容模式，Key 以 sk- 开头。'
  },
  {
    id: 'kimi',
    name: 'Kimi / Moonshot',
    short: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
    keyless: false,
    note: 'Moonshot 开放平台；长上下文模型按 token 计费。'
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    short: '智谱',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-flash', 'glm-4-plus', 'glm-4-air'],
    keyless: false,
    note: 'BigModel 开放平台；glm-4-flash 适合低成本演示。'
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    short: '硅基',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct', 'THUDM/glm-4-9b-chat'],
    keyless: false,
    note: '聚合多家开源模型，同一 Key 可切模型。'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    short: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet', 'google/gemini-2.0-flash-001'],
    keyless: false,
    note: '一个 Key 调多家模型；模型名用 provider/model 格式。'
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    short: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen2.5:7b', 'llama3.1:8b', 'deepseek-r1:7b'],
    keyless: true,
    note: '本机 11434 端口，默认不需要 Key；模型需先 pull。'
  },
  {
    id: 'custom',
    name: '自定义兼容',
    short: '自定义',
    baseUrl: '',
    models: [],
    keyless: true,
    note: '任意 OpenAI 兼容接口：填 Base URL（含 /v1）、模型名与可选 Key。'
  }
];

const LLM_PROVIDER_MAP = Object.fromEntries(LLM_PROVIDERS.map(p => [p.id, p]));

function llmProvider(id) {
  return LLM_PROVIDER_MAP[id] || LLM_PROVIDER_MAP.custom;
}
