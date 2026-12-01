/* ============================================================
   events.js · 事件样本与规则推演
   事件为演示样本（非实时新闻），推演规则写在本地，AI 接入后可选深度推演
   ============================================================ */

const SAMPLE_EVENTS = [
  { id: 'ev1', time: '10:24', sector: '算力', heat: 94, bias: 1, title: '国产 AI 芯片新一轮流片落地，算力链询单回暖', tags: ['AI 算力', '半导体'] },
  { id: 'ev2', time: '10:02', sector: '宏观', heat: 91, bias: 1, title: '央行超额续作 MLF，资金面维持宽松', tags: ['流动性', '银行'] },
  { id: 'ev3', time: '09:48', sector: '新能源', heat: 88, bias: 1, title: '动力电池排产环比抬升，材料端价格企稳', tags: ['锂电', '储能'] },
  { id: 'ev4', time: '09:31', sector: '消费', heat: 84, bias: 0, title: '白酒渠道库存继续去化，批价小幅回落', tags: ['白酒', '消费'] },
  { id: 'ev5', time: '09:18', sector: '地产', heat: 79, bias: -1, title: '重点城市二手房成交环比走弱', tags: ['地产链', '建材'] },
  { id: 'ev6', time: '08:56', sector: '海外', heat: 87, bias: -1, title: '海外科技股回调，纳指期货走低', tags: ['美股', '风险偏好'] },
  { id: 'ev7', time: '08:40', sector: '黄金', heat: 82, bias: 1, title: '实际利率下行，金价站上阶段新高', tags: ['贵金属', '避险'] },
  { id: 'ev8', time: '08:22', sector: '汽车', heat: 77, bias: 1, title: '新能源车周度上险量好于季节性', tags: ['整车', '零部件'] },
  { id: 'ev9', time: '08:05', sector: '医药', heat: 73, bias: 0, title: '创新药海外授权谈判推进，情绪修复', tags: ['创新药', 'CXO'] },
  { id: 'ev10', time: '07:58', sector: '光伏', heat: 71, bias: -1, title: '组件价格再度下探，产能出清仍需时间', tags: ['光伏', '电力设备'] },
  { id: 'ev11', time: '07:40', sector: '军工', heat: 68, bias: 1, title: '订单节奏改善，部分主机厂排产上调', tags: ['军工', '高端制造'] },
  { id: 'ev12', time: '07:20', sector: '汇率', heat: 76, bias: 1, title: '人民币中间价连续调升，北向资金转为净流入', tags: ['汇率', '外资'] },
  { id: 'ev13', time: '07:02', sector: '煤炭', heat: 64, bias: 0, title: '港口库存回升，动力煤价格窄幅震荡', tags: ['煤炭', '公用事业'] },
  { id: 'ev14', time: '06:45', sector: '券商', heat: 66, bias: 0, title: '两市成交额连续三日低于万亿', tags: ['券商', '情绪'] },
  { id: 'ev15', time: '06:30', sector: '农业', heat: 61, bias: -1, title: '生猪现货价格回落，养殖利润收窄', tags: ['养殖', '农业'] },
  { id: 'ev16', time: '06:12', sector: '数据', heat: 69, bias: 0, title: '制造业 PMI 位于荣枯线附近，结构分化', tags: ['宏观', '周期'] }
];

const SECTOR_RULES = {
  算力: { tone: 1, horizon: '1–3 个交易日', themes: ['AI 算力', '光模块', '服务器'], names: ['中际旭创', '寒武纪', '浪潮信息'], note: '主题弹性大，但拥挤度高，适合等回踩而非追高。' },
  宏观: { tone: 1, horizon: '2–5 个交易日', themes: ['银行', '券商', '高股息'], names: ['招商银行', '中国平安'], note: '流动性宽松利好权重与高股息，指数层面更敏感。' },
  新能源: { tone: 1, horizon: '3–10 个交易日', themes: ['锂电', '储能', '材料'], names: ['宁德时代', '比亚迪'], note: '排产改善需要价格配合，关注库存去化速度。' },
  消费: { tone: 0, horizon: '3–10 个交易日', themes: ['白酒', '食品饮料'], names: ['贵州茅台'], note: '批价与库存是核心变量，短期缺催化时容易横盘。' },
  地产: { tone: -1, horizon: '1–5 个交易日', themes: ['地产链', '建材', '家电'], names: ['保利发展', '东方雨虹'], note: '成交走弱直接影响估值修复节奏，政策对冲是关键。' },
  海外: { tone: -1, horizon: '1–2 个交易日', themes: ['出口链', '科技成长'], names: [], note: '外盘波动主要通过风险偏好传导，开盘半小时最关键。' },
  黄金: { tone: 1, horizon: '3–15 个交易日', themes: ['贵金属', '避险资产'], names: ['山东黄金', '紫金矿业'], note: '实际利率下行是中期逻辑，但短线追高赔率一般。' },
  汽车: { tone: 1, horizon: '3–10 个交易日', themes: ['整车', '零部件', '智驾'], names: ['比亚迪'], note: '上险量改善需要连续验证，单周数据噪音较大。' },
  医药: { tone: 0, horizon: '5–20 个交易日', themes: ['创新药', 'CXO'], names: ['药明康德', '恒瑞医药'], note: '授权落地前情绪先行，兑现时波动会放大。' },
  光伏: { tone: -1, horizon: '5–20 个交易日', themes: ['光伏', '电力设备'], names: ['隆基绿能', '通威股份'], note: '价格战未结束，反弹以交易性机会为主。' },
  军工: { tone: 1, horizon: '5–20 个交易日', themes: ['军工', '高端制造'], names: ['中航沈飞'], note: '订单节奏决定持续性，需跟踪合同负债。' },
  汇率: { tone: 1, horizon: '1–5 个交易日', themes: ['外资偏好', '核心资产'], names: ['贵州茅台', '招商银行'], note: '汇率走强利于外资回流，权重股弹性更直接。' },
  煤炭: { tone: 0, horizon: '5–10 个交易日', themes: ['煤炭', '公用事业'], names: ['中国神华'], note: '库存与日耗决定价格，股息逻辑提供下限。' },
  券商: { tone: 0, horizon: '1–3 个交易日', themes: ['券商', '金融IT'], names: [], note: '成交额是券商行情的直接变量，缩量时弹性有限。' },
  农业: { tone: -1, horizon: '5–15 个交易日', themes: ['养殖', '饲料'], names: ['牧原股份'], note: '猪价回落压制盈利预期，产能去化进度是变量。' },
  数据: { tone: 0, horizon: '5–15 个交易日', themes: ['周期', '制造'], names: [], note: 'PMI 结构分化，顺周期需要更强的需求侧信号。' }
};

function localInference(ev) {
  const rule = SECTOR_RULES[ev.sector] || { tone: ev.bias || 0, horizon: '1–5 个交易日', themes: ev.tags || [], names: [], note: '样本规则未覆盖该板块，按情绪中性处理。' };
  const tone = ev.bias != null ? ev.bias : rule.tone;
  const strength = clamp(ev.heat / 100, 0, 1);
  const direction = tone > 0 ? '偏多' : tone < 0 ? '偏空' : '中性';
  const confidence = Math.round(48 + strength * 34);
  return {
    direction,
    tone,
    confidence,
    horizon: rule.horizon,
    themes: rule.themes,
    names: rule.names,
    why: rule.note,
    action: tone > 0
      ? '优先观察开盘 30 分钟的量能确认，回踩不破前一日低点再考虑参与。'
      : tone < 0
        ? '避免在利空未被消化前抢反弹，等待缩量止跌或政策对冲信号。'
        : '不急于定向押注，等板块内出现放量领涨个股后再跟随。',
    source: '本地规则推演'
  };
}
