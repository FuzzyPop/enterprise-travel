/**
 * 差旅助手 · 规则版自然语言解析
 *
 * 设计原则：
 * 1. 纯函数、无 IO、无 Date.now 依赖（today 由调用方注入），便于单测与回放；
 * 2. 只负责「听懂」：意图 + 槽位（目的地/日期/天数/预算/交通/随行/事由草稿）；
 * 3. 听不懂就明说，绝不猜测后直接执行——写操作永远交给确认环节。
 */

import { addDays, isValidDate, todayStr } from '../domain.js';

/* ------------------------------------------------------------------ */
/* 数字与日期基础                                                       */
/* ------------------------------------------------------------------ */

const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNITS = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
const WEEKDAY_CN = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

const pad2 = (value) => String(value).padStart(2, '0');

/** 阿拉伯数字或中文数字（三千 / 一万二 / 十五）转数字 */
export function cnNumber(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);

  let total = 0;
  let current = 0;
  for (const char of text) {
    if (Object.hasOwn(CN_DIGITS, char)) {
      current = CN_DIGITS[char];
      continue;
    }
    if (Object.hasOwn(CN_UNITS, char)) {
      const unit = CN_UNITS[char];
      if (unit === 10000) {
        total = (total + (current || 1)) * unit;
      } else {
        total += (current || 1) * unit;
      }
      current = 0;
      continue;
    }
    return null;
  }
  return total + current;
}

function weekdayOf(dateStr) {
  const day = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

function lastDayOfMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function safeDate(year, month, day) {
  const text = `${year}-${pad2(month)}-${pad2(day)}`;
  return isValidDate(text) ? text : null;
}

/**
 * 从一句话里抽取全部日期表达（返回按出现位置排序的 [{ date, index, length }]）。
 * 支持：2026-03-05 / 3月5日 / 5号 / 今天·明天·后天·大后天 / 下周三 / 本周五 / 3天后 / 月底 / 下月初
 */
export function extractDates(text, today = todayStr()) {
  let work = String(text ?? '');
  const found = [];

  const take = (regex, type, resolve) => {
    let match = regex.exec(work);
    while (match) {
      const date = resolve(match);
      if (date) {
        found.push({ date, index: match.index, length: match[0].length, type });
      }
      work = `${work.slice(0, match.index)}${' '.repeat(match[0].length)}${work.slice(match.index + match[0].length)}`;
      regex.lastIndex = 0;
      match = regex.exec(work);
    }
  };

  const year = Number(today.slice(0, 4));

  // 2026-03-05
  take(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/g, 'iso', (m) => safeDate(Number(m[1]), Number(m[2]), Number(m[3])));

  // 3月5日
  take(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g, 'month-day', (m) => {
    const month = Number(m[1]);
    const day = Number(m[2]);
    let date = safeDate(year, month, day);
    if (date && date < today) date = safeDate(year + 1, month, day);
    return date;
  });

  // 15号（默认本月，已过则下月）
  take(/(\d{1,2})\s*[日号]/g, 'day-only', (m) => {
    const day = Number(m[1]);
    const month = Number(today.slice(5, 7));
    let date = safeDate(year, month, day);
    if (!date) return null;
    if (date < today) {
      const nextMonth = month === 12 ? 1 : month + 1;
      const nextYear = month === 12 ? year + 1 : year;
      date = safeDate(nextYear, nextMonth, day);
    }
    return date;
  });

  // N 天后（必须早于「后天」，否则「三天后」会被误判）
  take(/(\d+|[一二两三四五六七八九十百]+)\s*天后/g, 'offset', (m) => {
    const value = cnNumber(m[1]);
    return value === null ? null : addDays(today, value);
  });

  take(/(大后天|后天|明天|明日|今天|今日)/g, 'relative', (m) => {
    const offset = { 今天: 0, 今日: 0, 明天: 1, 明日: 1, 后天: 2, 大后天: 3 }[m[1]];
    return addDays(today, offset);
  });

  // 下周三 / 本周五 / 周三
  take(/(下下|下周|下个?周|本周|这周)?\s*(?:周|星期|礼拜)\s*([一二三四五六日天1-7])/g, 'weekday', (m) => {
    const target = WEEKDAY_CN[m[2]] ?? Number(m[2]);
    if (!target) return null;
    const base = weekdayOf(today);
    const weekStart = addDays(today, -(base - 1)); // 本周一
    const prefix = m[1] || '';
    let offsetWeeks = 0;
    if (prefix.startsWith('下下')) offsetWeeks = 2;
    else if (prefix.startsWith('下')) offsetWeeks = 1;
    else if (!prefix && target < base) offsetWeeks = 1; // 说「周三」时本周已过，指下周
    return addDays(weekStart, offsetWeeks * 7 + (target - 1));
  });

  // 月底 / 下月初
  take(/(月底|月末|下月初)/g, 'month-edge', (m) => {
    const month = Number(today.slice(5, 7));
    if (m[1] === '下月初') {
      const nextMonth = month === 12 ? 1 : month + 1;
      const nextYear = month === 12 ? year + 1 : year;
      return safeDate(nextYear, nextMonth, 1);
    }
    return safeDate(year, month, lastDayOfMonth(year, month));
  });

  return found.sort((a, b) => a.index - b.index);
}

/* ------------------------------------------------------------------ */
/* 槽位抽取                                                            */
/* ------------------------------------------------------------------ */

const CITY_WORDS = [
  '北京', '上海', '广州', '深圳', '杭州', '成都', '武汉', '西安', '南京', '天津', '重庆', '苏州',
  '青岛', '厦门', '长沙', '郑州', '济南', '合肥', '福州', '昆明', '贵阳', '南宁', '海口', '三亚',
  '大连', '沈阳', '哈尔滨', '长春', '石家庄', '太原', '南昌', '兰州', '西宁', '银川', '乌鲁木齐',
  '拉萨', '呼和浩特', '珠海', '东莞', '佛山', '宁波', '无锡', '常州', '温州', '泉州', '烟台', '洛阳',
  '徐州', '香港', '澳门', '台北', '雄安', '昆山', '嘉兴', '中山', '惠州',
];

const DEST_BLOCKLIST = /(客户|公司|总部|那边|这边|现场|对方|这里|那里|出差)/;

/** 天数：「三天」「3天」（排除「3天后」这种日期偏移） */
export function extractDuration(text) {
  const match = /(\d+|[一二两三四五六七八九十]+)\s*天/.exec(String(text ?? ''));
  if (!match) return null;
  const after = String(text).slice(match.index + match[0].length);
  if (after.startsWith('后')) return null;
  const days = cnNumber(match[1]);
  if (!days || days < 1 || days > 30) return null;
  return { days, index: match.index };
}

/** 预算：「预算三千」「预算 1.5 万」「预算3000元」「3000 块」 */
export function extractBudget(text) {
  const source = String(text ?? '');
  const withKeyword = /(?:预算|费用|花费|花销|金额)\s*(?:大概|大约|约|是|为|[:：])?\s*(\d+(?:\.\d+)?|[一二两三四五六七八九十百千万]+)\s*(万|千)?/.exec(source);
  if (withKeyword) {
    const base = cnNumber(withKeyword[1]);
    if (base === null) return null;
    const unit = withKeyword[2];
    const value = base * (unit === '万' ? 10000 : unit === '千' ? 1000 : 1);
    if (Number.isFinite(value) && value >= 0 && value <= 1000000) return { budget: Math.round(value * 100) / 100 };
  }
  const moneyOnly = /(\d{3,6})\s*(?:元|块)/.exec(source);
  if (moneyOnly) {
    const value = Number(moneyOnly[1]);
    if (value <= 1000000) return { budget: value };
  }
  return null;
}

export function extractTransport(text) {
  const source = String(text ?? '');
  if (/飞机|机票|航班|飞过去|坐飞机/.test(source)) return '飞机';
  if (/高铁|动车/.test(source)) return '高铁';
  if (/火车|卧铺/.test(source)) return '火车';
  if (/自驾|开车/.test(source)) return '自驾';
  if (/汽车|大巴|客车/.test(source)) return '汽车';
  return null;
}

/** 目的地：优先「去/到/前往」后面的词，其次全句里出现的城市名 */
export function extractDestination(text) {
  const source = String(text ?? '');
  const afterVerb = /(?:去|到|前往|飞往|飞去|出差去|出差到|赶去)\s*([\u4e00-\u9fa5]{2,8})/.exec(source);
  if (afterVerb) {
    const raw = afterVerb[1];
    const dictHit = CITY_WORDS.find((city) => raw.startsWith(city));
    if (dictHit) return { destination: dictHit, index: afterVerb.index };
    const trimmed = raw.replace(/(出差|一趟|见|拜访|开会|参加|培训|支持|对接|谈|办事|处理|出差).*$/, '');
    if (trimmed.length >= 2 && trimmed.length <= 6 && !DEST_BLOCKLIST.test(trimmed)) {
      return { destination: trimmed, index: afterVerb.index };
    }
  }

  const hits = CITY_WORDS.filter((city) => source.includes(city)).sort((a, b) => b.length - a.length);
  if (hits.length) return { destination: hits[0], index: source.indexOf(hits[0]) };
  return null;
}

/** 随行人员：只认通讯录里真实存在的名字，避免把「和客户」当成同事 */
export function extractCompanions(text, users = [], selfId = null) {
  const source = String(text ?? '');
  const names = users
    .filter((user) => user.id !== selfId && user.name && String(user.name).length >= 2)
    .filter((user) => source.includes(user.name))
    .map((user) => user.name);
  return names.length ? [...new Set(names)].join('、') : null;
}

/** 事由草稿：命中常见出差目的就写成人话，否则「到X出差」兜底 */
export function draftPurpose(text, slots = {}) {
  const source = String(text ?? '');
  const explicit = /(?:事由|目的)\s*[:：]\s*([^\n，。；;]{5,60})/.exec(source);
  if (explicit) return explicit[1].trim();

  const rules = [
    [/见客户|拜访|客户拜访|走访/, '客户拜访与需求沟通'],
    [/验收|上线|驻场|现场支持/, '客户现场支持与上线验收'],
    [/峰会|大会|论坛|展会/, '参加行业会议与客户交流'],
    [/开会|会议/, '参加业务会议'],
    [/培训|学习|研讨/, '参加培训与学习'],
    [/对接|洽谈|谈判|合作/, '业务对接与商务洽谈'],
    [/招聘|面试|校招/, '参加校园招聘'],
    [/复盘|汇报|述职/, '季度复盘与工作汇报'],
  ];
  for (const [pattern, purpose] of rules) {
    if (pattern.test(source)) return purpose;
  }
  if (slots.destination) return `到${slots.destination}出差`;
  return '';
}

/* ------------------------------------------------------------------ */
/* 意图识别                                                            */
/* ------------------------------------------------------------------ */

export const INTENTS = Object.freeze([
  'greeting',
  'help',
  'create',
  'list',
  'detail',
  'withdraw',
  'cancel',
  'delete',
  'edit',
  'decide',
  'abort',
  'unknown',
]);

const INTENT_RULES = [
  ['help', /(?:你能做什么|能做什么|能干什么|帮助|怎么用|使用说明|支持哪些|会什么)/],
  ['greeting', /^\s*(?:你好|您好|hi|hello|嗨|哈喽|在吗)[!！。.?？~\s]*$/i],
  ['abort', /(?:算了|先不|不用了|取消刚才|重新来)/],
  ['decide', /(?:审批|批准|批一下|批了|驳回|退回|通过一下|直接通过|帮我批)/],
  ['withdraw', /撤回/],
  ['delete', /(?:删除|删掉|删了|作废)/],
  ['cancel', /取消/],
  ['edit', /(?:修改|改一下|改下|改单|重提|重新提交)/],
  ['detail', /(?:TR\d{8}-\d{4}|那单|这单|那一单|这一单)/],
  ['list', /(?:我的申请|我的出差|我的行程|我有哪些|有哪些申请|申请列表|查一下|查询|多少条|进度|全部申请|列表)/],
  ['detail', /(?:怎么样|到哪了|到哪一步|详情|状态|批到哪)/],
];

export function detectIntent(text) {
  const source = String(text ?? '');
  for (const [intent, pattern] of INTENT_RULES) {
    if (pattern.test(source)) return intent;
  }
  return null;
}

const STATUS_WORDS = [
  ['pending', /待审批|审批中|还没批|等待审批/],
  ['approved', /已通过|通过了|批了/],
  ['returned', /已退回|被退回/],
  ['rejected', /已驳回|被驳回/],
  ['withdrawn', /已撤回/],
  ['cancelled', /已取消/],
];

/**
 * 一次解析：意图 + 槽位 + 引用的单号/状态。
 * @param {string} text 用户这一句话
 * @param {{ today?: string, users?: Array, selfId?: string }} options
 */
export function parseRequest(text, options = {}) {
  const source = String(text ?? '');
  const today = options.today || todayStr();
  const users = options.users || [];
  const selfId = options.selfId || null;

  const dates = extractDates(source, today);
  const duration = extractDuration(source);
  const budget = extractBudget(source);
  const destination = extractDestination(source);
  const transport = extractTransport(source);
  const companions = extractCompanions(source, users, selfId);
  const tripIdMatch = /TR\d{8}-\d{4}/.exec(source);

  let status = null;
  for (const [value, pattern] of STATUS_WORDS) {
    if (pattern.test(source)) {
      status = value;
      break;
    }
  }

  const startDate = dates[0] ? dates[0].date : null;
  let endDate = dates[1] ? dates[1].date : null;

  // 「3月5日到8日」：第二个日期沿用第一个日期的年月
  if (startDate && endDate && endDate < startDate && dates[1].type === 'day-only') {
    const day = Number(endDate.slice(8));
    const year = Number(startDate.slice(0, 4));
    const month = Number(startDate.slice(5, 7));
    let candidate = safeDate(year, month, day);
    if (!candidate || candidate < startDate) {
      const nextMonth = month === 12 ? 1 : month + 1;
      candidate = safeDate(month === 12 ? year + 1 : year, nextMonth, day);
    }
    endDate = candidate;
  }
  if (startDate && endDate && endDate < startDate) endDate = null;
  if (!endDate && startDate && duration) endDate = addDays(startDate, duration.days - 1);

  const slots = {
    destination: destination ? destination.destination : null,
    startDate,
    endDate,
    days: duration ? duration.days : null,
    budget: budget ? budget.budget : null,
    transport: transport || null,
    companions: companions || null,
  };
  slots.purpose = draftPurpose(source, slots) || null;

  let intent = detectIntent(source);
  if (!intent) {
    const hasTravelSignal = /出差|去|到|前往/.test(source);
    const hasSlots = Boolean(slots.destination && (slots.startDate || slots.days || slots.budget));
    intent = hasSlots || hasTravelSignal ? 'create' : 'unknown';
  }
  // 「出差要准备什么」这类问句不是要建单
  if (intent === 'create' && !slots.destination && !slots.startDate && !slots.days && /[？?]|什么|怎么|如何|为什么|能不能/.test(source)) {
    intent = 'unknown';
  }

  return {
    raw: source,
    intent,
    slots,
    tripId: tripIdMatch ? tripIdMatch[0] : null,
    status,
    dates,
  };
}
