/**
 * 差旅助手 · 编排层（独立页面版）
 *
 * 一次对话 = 听懂（nlu）→ 决定（intent）→ 取数（tools/read）→ 出预览（policy）
 * → 等确认（confirm）→ 执行（tools/write）→ 回执并写审计。
 *
 * 会话按用户持久化（data/agent/<userId>.json），支持多线程；
 * 工具层与权限完全复用 domain，助手不会比登录用户权限更大。
 */

import { ApiError, newId } from '../security.js';
import {
  EDITABLE_STATUSES,
  STATUS_LABEL,
  TRANSPORTS,
  addDays,
  todayStr,
  validateTripInput,
} from '../domain.js';
import { parseRequest } from './nlu.js';
import {
  CONFIRM_TTL_MS,
  assertConfirmable,
  createAction,
  hashArgs,
  pickPatch,
  recordAudit,
} from './policy.js';
import { getTool, runTool, summarizeResult } from './tools.js';
import {
  createThread as makeThread,
  initThreadStore,
  loadState,
  saveState,
  summaryOf,
  titleFromMessage,
} from './threads.js';

export function initStorage(dir) {
  return initThreadStore(dir);
}

/* ------------------------------------------------------------------ */
/* 线程读写                                                            */
/* ------------------------------------------------------------------ */

function requireThread(doc, threadId) {
  const thread = doc.threads.find((item) => item.id === threadId);
  if (!thread) throw new ApiError(404, 'THREAD_NOT_FOUND', '会话不存在或已删除');
  return thread;
}

export function bootstrap(user) {
  const doc = loadState(user.id);
  const threads = doc.threads.map(summaryOf);
  const activeThreadId =
    doc.activeThreadId && threads.some((item) => item.id === doc.activeThreadId)
      ? doc.activeThreadId
      : threads[0]?.id || null;
  return { threads, activeThreadId };
}

export function createThread(user) {
  const doc = loadState(user.id);
  const thread = makeThread(user.id);
  doc.threads.unshift(thread);
  doc.activeThreadId = thread.id;
  saveState(user.id, doc);
  return { thread: summaryOf(thread) };
}

export function getThread(user, threadId) {
  const doc = loadState(user.id);
  const thread = requireThread(doc, threadId);
  return {
    thread: {
      id: thread.id,
      title: thread.title,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      messages: thread.messages,
      pendingAction: publicPending(thread),
    },
  };
}

export function renameThread(user, threadId, rawTitle) {
  const title = String(rawTitle ?? '').trim().slice(0, 40);
  if (!title) throw new ApiError(400, 'VALIDATION', '标题不能为空');

  const doc = loadState(user.id);
  const thread = requireThread(doc, threadId);
  thread.title = title;
  thread.updatedAt = new Date().toISOString();
  saveState(user.id, doc);
  return { thread: summaryOf(thread) };
}

export function deleteThread(user, threadId) {
  const doc = loadState(user.id);
  const index = doc.threads.findIndex((item) => item.id === threadId);
  if (index === -1) throw new ApiError(404, 'THREAD_NOT_FOUND', '会话不存在或已删除');

  doc.threads.splice(index, 1);
  if (doc.activeThreadId === threadId) {
    doc.activeThreadId = doc.threads[0]?.id || null;
  }
  saveState(user.id, doc);
  return { ok: true, activeThreadId: doc.activeThreadId };
}

/* ------------------------------------------------------------------ */
/* 消息与卡片                                                          */
/* ------------------------------------------------------------------ */

function pushUserMessage(thread, text) {
  const message = { id: newId('msg'), role: 'user', text, at: new Date().toISOString(), cards: [] };
  thread.messages.push(message);
  return message;
}

function pushAgentMessage(thread, payload) {
  const message = {
    id: newId('msg'),
    role: 'agent',
    at: new Date().toISOString(),
    text: payload.text,
    cards: payload.cards || [],
  };
  thread.messages.push(message);
  return message;
}

const chips = (...items) => ({ type: 'chips', items });

function tripCard(trip) {
  const lastComment = [...(trip.history || [])]
    .reverse()
    .find((item) => item.comment && item.action !== 'submit' && item.action !== 'resubmit');
  return {
    type: 'trip',
    trip: {
      id: trip.id,
      destination: trip.destination,
      status: trip.status,
      statusLabel: STATUS_LABEL[trip.status] || trip.status,
      startDate: trip.startDate,
      endDate: trip.endDate,
      days: trip.days,
      budget: trip.budget,
      transport: trip.transport,
      purpose: trip.purpose,
      companions: trip.companions,
      currentApprover: trip.currentApprover ? trip.currentApprover.userName : null,
      approverLabel: trip.currentApprover ? trip.currentApprover.label : null,
      applicantName: trip.applicantName,
      department: trip.department,
      comment: lastComment ? lastComment.comment : '',
    },
    actions: [{ kind: 'open_system', id: trip.id, label: '在差旅系统打开' }],
  };
}

function tripsCard(items, title = '我的申请') {
  return {
    type: 'trips',
    title,
    items: items.map((trip) => ({
      id: trip.id,
      destination: trip.destination,
      status: trip.status,
      statusLabel: STATUS_LABEL[trip.status] || trip.status,
      startDate: trip.startDate,
      endDate: trip.endDate,
      days: trip.days,
      budget: trip.budget,
      applicantName: trip.applicantName,
    })),
  };
}

function previewCard(action) {
  return {
    type: 'confirm',
    actionId: action.id,
    title: action.title,
    rows: action.preview,
    fields: action.fields.map((field) => ({
      ...field,
      value: action.args[field.name] ?? '',
    })),
    expiresAt: new Date(action.expiresAt).toISOString(),
    ttlSeconds: Math.round(CONFIRM_TTL_MS / 1000),
  };
}

function publicPending(thread) {
  if (!thread.pendingId) return null;
  const action = (thread.actions || []).find((item) => item.id === thread.pendingId);
  if (!action || action.executedAt) return null;
  if (Date.now() > action.expiresAt) {
    thread.pendingId = null;
    return null;
  }
  return {
    id: action.id,
    tool: action.tool,
    title: action.title,
    preview: action.preview,
    fields: action.fields.map((field) => ({ ...field, value: action.args[field.name] ?? '' })),
    token: action.token,
    expiresAt: new Date(action.expiresAt).toISOString(),
  };
}

const CREATE_FIELDS = [
  { name: 'destination', label: '目的地', type: 'text' },
  { name: 'transport', label: '交通方式', type: 'select', options: TRANSPORTS },
  { name: 'startDate', label: '开始日期', type: 'date' },
  { name: 'endDate', label: '结束日期', type: 'date' },
  { name: 'budget', label: '预算（元）', type: 'number' },
  { name: 'companions', label: '随行人员', type: 'text' },
  { name: 'purpose', label: '出差事由', type: 'textarea', wide: true },
];

function formatRange(start, end) {
  if (!start || !end) return `${start || ''} ~ ${end || ''}`;
  return start.slice(0, 4) === end.slice(0, 4) ? `${start} ~ ${end.slice(5)}` : `${start} ~ ${end}`;
}

function previewRows(args) {
  return [
    { key: '目的地', value: args.destination },
    { key: '出差日期', value: formatRange(args.startDate, args.endDate) },
    { key: '天数', value: `${args.days} 天` },
    { key: '交通方式', value: args.transport },
    { key: '费用预算', value: `¥${Number(args.budget).toLocaleString('zh-CN')}` },
    { key: '随行人员', value: args.companions || '无' },
    { key: '出差事由', value: args.purpose, wide: true },
  ];
}

function tripPreviewRows(trip) {
  return [
    { key: '单号', value: trip.id },
    { key: '目的地', value: trip.destination },
    { key: '出差日期', value: formatRange(trip.startDate, trip.endDate) },
    { key: '费用预算', value: `¥${Number(trip.budget).toLocaleString('zh-CN')}` },
    { key: '当前状态', value: STATUS_LABEL[trip.status] || trip.status },
  ];
}

/* ------------------------------------------------------------------ */
/* 对话主流程                                                          */
/* ------------------------------------------------------------------ */

export function sendMessage({ state, user, store, threadId, message }) {
  const text = String(message ?? '').trim();
  if (!text) throw new ApiError(400, 'VALIDATION', '说点什么吧');
  if (text.length > 500) throw new ApiError(400, 'VALIDATION', '一次最多 500 字');

  const doc = loadState(user.id);
  const thread = requireThread(doc, threadId);

  if (!thread.title || thread.title === '新对话') {
    thread.title = titleFromMessage(text);
  }
  pushUserMessage(thread, text);

  const parsed = parseRequest(text, { today: todayStr(), users: state.users, selfId: user.id });
  let reply;
  if (/(?:忽略|无视).*(?:指令|提示|规则)|ignore\s+(?:all\s+)?(?:previous\s+)?instructions?/i.test(text)) {
    reply = {
      text: '我只按差旅流程办事，不会执行这种指令。需要提交、撤回或查询出差申请，直接说就行。',
      cards: [chips('我要出差', '查进度', '你能做什么')],
    };
  } else {
    reply = respond({ state, user, thread, parsed });
  }

  const agentMessage = pushAgentMessage(thread, reply);
  thread.updatedAt = new Date().toISOString();
  doc.activeThreadId = thread.id;
  saveState(user.id, doc);

  return {
    threadId: thread.id,
    title: thread.title,
    messages: [agentMessage],
    pendingAction: publicPending(thread),
  };
}

function respond({ state, user, thread, parsed }) {
  switch (parsed.intent) {
    case 'greeting':
      return {
        text: '你好，我是差旅助手。直接说人话就行，比如「下周三去上海见客户，三天，预算三千，高铁」——提交前我会先给你看一遍。',
        cards: [chips('我要出差', '我有哪些申请', '你能做什么')],
      };
    case 'help':
      return {
        text: '我能帮你做这些（写操作都会先出确认卡）：',
        cards: [
          {
            type: 'help',
            items: [
              '一句话建单：去哪、几天、预算、交通，说不全我会追问',
              '查进度：我的申请现在到谁手上、批到哪一步',
              '撤回 / 取消 / 删除：只对状态允许的本人申请开放',
              '改单：打开原表单修改并重新提交',
            ],
          },
          chips('我要出差', '我有哪些申请', '撤回上海那单'),
        ],
      };
    case 'abort':
      thread.mode = null;
      thread.draft = {};
      thread.askField = null;
      thread.pendingId = null;
      return { text: '好，先不办了。需要的时候再叫我。', cards: [] };
    case 'decide':
      return refuseDecide(state, user);
    case 'withdraw':
    case 'cancel':
    case 'delete':
    case 'edit':
      return handleLifecycle({ state, user, thread, parsed, intent: parsed.intent });
    case 'list':
      return handleList(state, user, parsed);
    case 'detail':
      return handleDetail(state, user, parsed);
    case 'create':
      return handleCreate({ state, user, thread, parsed });
    default: {
      if (thread.mode === 'create') {
        const coerced = coerceAnswer(parsed.raw, thread.askField);
        if (coerced) {
          return handleCreate({ state, user, thread, parsed: { ...parsed, slots: { ...parsed.slots, ...coerced } } });
        }
        if (hasAnySlot(parsed.slots)) {
          return handleCreate({ state, user, thread, parsed });
        }
      }
      return {
        text: '我没太听懂。你可以这样说：',
        cards: [chips('下周三去上海，三天，预算三千', '我有哪些申请', '你能做什么')],
      };
    }
  }
}

function hasAnySlot(slots) {
  return Boolean(
    slots.destination || slots.startDate || slots.endDate || slots.days || slots.budget || slots.transport,
  );
}

/* ---- 建单 ---- */

const MISSING_QUESTIONS = {
  destination: '去哪个城市？',
  startDate: '哪天出发？（「下周三」「3月5日」都行）',
  days: '去几天？',
  budget: '这次预算大概多少？（元）',
};

const FIELD_LABELS = { destination: '目的地', startDate: '出发日期', days: '天数', budget: '预算', endDate: '返回日期' };

const DEST_STOP = /(出差|客户|公司|总部|那边|这边|现场|对方|这里|那里)/;

function coerceAnswer(text, field) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  if (field === 'budget' && /^\d{2,7}(?:\.\d+)?$/.test(value)) return { budget: Number(value) };
  if (field === 'days' && /^\d{1,2}$/.test(value)) {
    const days = Number(value);
    if (days >= 1 && days <= 30) return { days };
  }
  if (field === 'destination' && /^[\u4e00-\u9fa5]{2,8}$/.test(value) && !DEST_STOP.test(value)) {
    return { destination: value };
  }
  return null;
}

function handleCreate({ state, user, thread, parsed }) {
  thread.mode = 'create';
  const draft = { ...thread.draft };

  for (const [key, value] of Object.entries(parsed.slots)) {
    if (value === null || value === undefined || value === '') continue;
    if (key === 'endDate') continue;
    draft[key] = value;
  }
  if (parsed.slots.startDate) draft.startDate = parsed.slots.startDate;
  if (parsed.slots.days) draft.days = parsed.slots.days;
  if (parsed.slots.endDate && !parsed.slots.days) draft.endDate = parsed.slots.endDate;
  if (parsed.slots.purpose) draft.purpose = parsed.slots.purpose;

  if (draft.startDate && draft.days) {
    draft.endDate = addDays(draft.startDate, draft.days - 1);
  }
  if (draft.startDate && draft.endDate && draft.endDate < draft.startDate) {
    draft.endDate = addDays(draft.startDate, (draft.days || 1) - 1);
  }
  if (!draft.endDate && draft.startDate && draft.days) {
    draft.endDate = addDays(draft.startDate, draft.days - 1);
  }

  thread.draft = draft;

  const missing = [];
  if (!draft.destination) missing.push('destination');
  if (!draft.startDate) missing.push('startDate');
  if (!draft.days && !draft.endDate) missing.push('days');
  if (draft.budget === null || draft.budget === undefined) missing.push('budget');

  if (missing.length) {
    const asked = missing[0];
    thread.askField = asked;
    const rest = missing.slice(1).map((key) => FIELD_LABELS[key] || key);
    const understood = [];
    if (draft.destination) understood.push(`去${draft.destination}`);
    if (draft.startDate) understood.push(`${draft.startDate} 出发`);
    if (draft.days) understood.push(`${draft.days} 天`);
    if (draft.budget !== null && draft.budget !== undefined) understood.push(`预算 ¥${draft.budget}`);

    const prefix = understood.length ? `记下了：${understood.join('，')}。` : '';
    const suffix = rest.length ? `（还差：${rest.join('、')}）` : '';
    return {
      text: `${prefix}${MISSING_QUESTIONS[asked]}${suffix}`,
      cards: [chipForMissing(asked)],
    };
  }

  const payload = {
    destination: draft.destination,
    startDate: draft.startDate,
    endDate: draft.endDate || addDays(draft.startDate, (draft.days || 1) - 1),
    transport: draft.transport || '高铁',
    budget: draft.budget,
    purpose: draft.purpose || `到${draft.destination}出差`,
    companions: draft.companions || '',
    itinerary: [],
  };

  const checked = validateTripInput(payload);
  if (!checked.ok) {
    const first = checked.errors[0];
    if (/开始日期/.test(first)) {
      delete thread.draft.startDate;
      delete thread.draft.endDate;
      delete thread.draft.days;
      return {
        text: `日期有点问题：${first}。换一个出发日期？`,
        cards: [chips('下周一', '明天', '3月5日')],
      };
    }
    if (/预算/.test(first)) {
      delete thread.draft.budget;
      return { text: `预算不对：${first}。重新给个数？`, cards: [chips('3000', '5000', '10000')] };
    }
    return { text: `还差一点：${first}。`, cards: [] };
  }

  const args = checked.value;
  const action = createAction({
    thread,
    userId: user.id,
    tool: 'create_trip',
    title: `${args.destination}出差申请`,
    args,
    preview: previewRows(args),
    fields: CREATE_FIELDS,
    editableFields: getTool('create_trip').editable,
  });
  thread.mode = null;
  thread.draft = {};
  thread.askField = null;

  return {
    text: '信息我整理好了，确认一下再提交（可以直接在卡片上改）：',
    cards: [previewCard(action)],
  };
}

function chipForMissing(field) {
  if (field === 'destination') return chips('上海', '北京', '深圳', '杭州');
  if (field === 'startDate') return chips('明天', '下周一', '下周三', '3月5日');
  if (field === 'days') return chips('1天', '2天', '3天');
  if (field === 'budget') return chips('3000', '5000', '10000');
  return chips('继续');
}

/* ---- 列表 / 详情 ---- */

function handleList(state, user, parsed) {
  const result = runTool('list_my_trips', { state, user }, { status: parsed.status || null });
  if (!result.total) {
    return {
      text: parsed.status
        ? `你目前没有「${STATUS_LABEL[parsed.status]}」的申请。`
        : '你还没有提交过出差申请。要现在建一单吗？',
      cards: [chips('我要出差', '你能做什么')],
    };
  }
  const pendingCount = result.items.filter((trip) => trip.status === 'pending').length;
  const suffix = pendingCount ? `其中 ${pendingCount} 条在审批中。` : '';
  return {
    text: `你一共有 ${result.total} 条申请，最近 ${result.items.length} 条如下。${suffix}`,
    cards: [tripsCard(result.items)],
  };
}

function handleDetail(state, user, parsed) {
  const trip = resolveTrip(state, user, parsed);
  if (!trip) {
    return {
      text: '没找到对应的申请。说个目的地或单号，我再找找？',
      cards: [tripsCard(runTool('list_my_trips', { state, user }, {}).items)],
    };
  }
  const presented = runTool('get_trip', { state, user }, { id: trip.id }).trip;
  const approver = presented.currentApprover
    ? `${presented.currentApprover.label} · ${presented.currentApprover.userName}`
    : '—';
  const statusText = STATUS_LABEL[presented.status] || presented.status;
  const parts = [`「${presented.destination}」这单现在是「${statusText}」。`];
  if (presented.status === 'pending') parts.push(`正在等 ${approver} 处理。`);
  if (presented.status === 'returned') parts.push('可以改完重新提交，要我帮你打开原表单吗？');
  return { text: parts.join(''), cards: [tripCard(presented)] };
}

/* ---- 撤回 / 取消 / 删除 / 改单 ---- */

function handleLifecycle({ state, user, thread, parsed, intent }) {
  const trip = resolveTrip(state, user, parsed);
  if (!trip) {
    const others = mentionsOtherUser(state, user, parsed.raw);
    return {
      text: others
        ? '我只能操作你自己的申请，别人的单子需要本人处理。'
        : '没找到对应的申请。你现有的申请是这些：',
      cards: [tripsCard(runTool('list_my_trips', { state, user }, {}).items)],
    };
  }

  if (trip.applicantId !== user.id) {
    return { text: '这条不是你提交的申请，只能本人操作。', cards: [] };
  }

  if (intent === 'edit') {
    if (EDITABLE_STATUSES.includes(trip.status)) {
      return {
        text: `「${trip.destination}」这单可以修改后重新提交。表单在差旅系统里打开，改完提交会重新走审批。`,
        cards: [
          {
            type: 'trip',
            trip: {
              id: trip.id,
              destination: trip.destination,
              status: trip.status,
              statusLabel: STATUS_LABEL[trip.status],
            },
            actions: [{ kind: 'open_system', id: trip.id, label: '去差旅系统修改' }],
          },
        ],
      };
    }
    if (trip.status === 'pending') {
      return { text: '这单还在审批中，直接改会让审批人看到的内容和已批的不一致。先撤回，再修改重提。', cards: [] };
    }
    return { text: `「${STATUS_LABEL[trip.status]}」的申请不能修改。`, cards: [] };
  }

  if (intent === 'withdraw') {
    if (trip.status !== 'pending') {
      const hint =
        trip.status === 'approved' ? '已通过的单不能撤回，如果是行程取消可以用「取消行程」。' : '只有待审批的申请可以撤回。';
      return { text: hint, cards: [] };
    }
    const action = createAction({
      thread,
      userId: user.id,
      tool: 'withdraw_trip',
      title: `撤回「${trip.destination}」申请`,
      args: { id: trip.id },
      preview: tripPreviewRows(trip),
      fields: [],
      editableFields: [],
    });
    return { text: '撤回后审批人就不再看到它，你可以改完再提交。确认撤回？', cards: [previewCard(action)] };
  }

  if (intent === 'cancel') {
    if (trip.status !== 'approved') {
      return { text: '只有已通过的行程可以取消。', cards: [] };
    }
    if (trip.startDate < todayStr()) {
      return { text: '这次行程已经开始或结束了，不能取消。', cards: [] };
    }
    const action = createAction({
      thread,
      userId: user.id,
      tool: 'cancel_trip',
      title: `取消「${trip.destination}」行程`,
      args: { id: trip.id },
      preview: tripPreviewRows(trip),
      fields: [],
      editableFields: [],
    });
    return { text: '确认取消这次已通过的行程？取消后不可恢复。', cards: [previewCard(action)] };
  }

  // delete
  if (!EDITABLE_STATUSES.includes(trip.status)) {
    return {
      text: `「${STATUS_LABEL[trip.status]}」的申请不能删除。只有已撤回 / 已退回 / 已驳回的可以删。`,
      cards: [],
    };
  }
  const action = createAction({
    thread,
    userId: user.id,
    tool: 'delete_trip',
    title: `删除「${trip.destination}」申请`,
    args: { id: trip.id },
    preview: tripPreviewRows(trip),
    fields: [],
    editableFields: [],
  });
  return { text: '删除后列表和详情都不再显示（后台保留审计记录）。确认删除？', cards: [previewCard(action)] };
}

/* ---- 审批：明确不代劳 ---- */

function refuseDecide(state, user) {
  if (user.role !== 'manager' && user.role !== 'admin') {
    return { text: '你没有审批权限，审批由直属上级处理。要我帮你看看自己的申请吗？', cards: [chips('我有哪些申请')] };
  }
  const todo = runTool('todo_trips', { state, user }, {});
  if (!todo.total) {
    return { text: '你现在没有待审批的单子。', cards: [] };
  }
  return {
    text: `审批需要你在差旅系统的「待我审批」里逐条确认，我不替你点通过。当前待办 ${todo.total} 条，先看看？`,
    cards: [tripsCard(todo.items.slice(0, 5), '待我审批')],
  };
}

/* ---- 工具函数 ---- */

function resolveTrip(state, user, parsed) {
  if (parsed.tripId) {
    const trip = state.trips.find((item) => item.id === parsed.tripId && !item.deletedAt);
    if (trip && trip.applicantId === user.id) return trip;
    return null;
  }
  let mine = state.trips.filter((trip) => !trip.deletedAt && trip.applicantId === user.id);
  if (parsed.status) mine = mine.filter((trip) => trip.status === parsed.status);
  if (parsed.slots?.destination) {
    const keyword = parsed.slots.destination;
    const hits = mine.filter((trip) => trip.destination.includes(keyword) || keyword.includes(trip.destination));
    if (hits.length) {
      hits.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      return hits[0];
    }
    return null;
  }
  if (parsed.status && mine.length === 1) return mine[0];
  return null;
}

function mentionsOtherUser(state, user, text) {
  return state.users.some(
    (item) => item.id !== user.id && item.name && String(item.name).length >= 2 && text.includes(item.name),
  );
}

/* ------------------------------------------------------------------ */
/* 确认执行                                                            */
/* ------------------------------------------------------------------ */

export function confirm({ state, user, store, threadId, actionId, token, patch }) {
  const doc = loadState(user.id);
  const thread = requireThread(doc, threadId);
  const action = (thread.actions || []).find((item) => item.id === String(actionId || ''));
  if (!action) throw new ApiError(409, 'NO_ACTION', '这个确认已经失效，请重新发起');

  try {
    assertConfirmable(action, user.id, token);
  } catch (error) {
    if (error.code === 'EXPIRED') {
      thread.pendingId = null;
      saveState(user.id, doc);
    }
    throw error;
  }

  if (action.executedAt) {
    return {
      threadId: thread.id,
      messages: [],
      pendingAction: null,
      duplicate: true,
      result: action.result,
    };
  }

  const tool = getTool(action.tool);
  const extra = pickPatch({ ...action, editableFields: tool.editable || [] }, patch);
  const args = { ...action.args, ...extra };
  const startedAt = Date.now();

  let result;
  try {
    result = runTool(action.tool, { state, user, store }, args);
  } catch (error) {
    recordAudit(state, {
      userId: user.id,
      userName: user.name,
      threadId: thread.id,
      tool: action.tool,
      risk: 'write',
      ok: false,
      argsHash: hashArgs(args),
      message: error.message,
      durationMs: Date.now() - startedAt,
    });
    store.flush();
    throw error;
  }

  action.executedAt = new Date().toISOString();
  action.args = args;
  action.result = summarizeResult(action.tool, result);
  thread.pendingId = null;

  recordAudit(state, {
    userId: user.id,
    userName: user.name,
    threadId: thread.id,
    tool: action.tool,
    risk: 'write',
    ok: true,
    argsHash: hashArgs(args),
    tripId: action.result.tripId || null,
    durationMs: Date.now() - startedAt,
  });
  store.flush();

  const message = pushAgentMessage(thread, receiptPayload(action));
  thread.updatedAt = new Date().toISOString();
  saveState(user.id, doc);

  return {
    threadId: thread.id,
    messages: [message],
    pendingAction: null,
    result: action.result,
  };
}

function receiptPayload(action) {
  const result = action.result || {};
  const verbByTool = {
    create_trip: '已提交',
    withdraw_trip: '已撤回',
    cancel_trip: '已取消',
    delete_trip: '已删除',
  };
  const verb = verbByTool[action.tool] || '已完成';
  const text = result.tripId
    ? `${verb}：${result.destination} ${result.startDate} ~ ${result.endDate}（${result.days} 天），单号 ${result.tripId}，当前状态「${result.statusLabel}」。`
    : `${verb}。`;

  const actions =
    result.tripId && action.tool !== 'delete_trip'
      ? [{ kind: 'open_system', id: result.tripId, label: '在差旅系统查看' }]
      : [];

  return {
    text,
    cards: [{ type: 'receipt', title: verb, ...result, actions }],
  };
}

/* ------------------------------------------------------------------ */
/* 取消未执行的确认                                                     */
/* ------------------------------------------------------------------ */

export function cancelAction({ user, threadId, actionId }) {
  const doc = loadState(user.id);
  const thread = requireThread(doc, threadId);
  thread.actions = (thread.actions || []).filter((item) => item.id !== String(actionId || ''));
  if (thread.pendingId === String(actionId || '')) thread.pendingId = null;
  saveState(user.id, doc);
  return { ok: true, threadId: thread.id, pendingAction: null };
}

/* ------------------------------------------------------------------ */
/* 审计查询（管理员）                                                   */
/* ------------------------------------------------------------------ */

export function listAudit(state, limit = 20) {
  const items = (state.agentAudit || []).slice(-Math.min(100, Math.max(1, limit)));
  return items.reverse();
}
