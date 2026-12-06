import crypto from 'node:crypto';

import { ApiError, hashPassword, newId } from './security.js';

export const VERSION = '1.3.0';

export const TRANSPORTS = ['飞机', '高铁', '火车', '汽车', '自驾', '其他'];
export const DEPARTMENTS = ['研发部', '市场部', '财务部', '行政部'];

export const ROLES = Object.freeze({
  employee: '员工',
  manager: '部门经理',
  finance: '财务总监',
  admin: '管理员',
});

export const STATUS_LABEL = Object.freeze({
  pending: '待审批',
  approved: '已通过',
  returned: '已退回',
  rejected: '已驳回',
  withdrawn: '已撤回',
  cancelled: '已取消',
});

export const ACTION_LABEL = Object.freeze({
  submit: '提交申请',
  approve: '通过',
  reject: '驳回',
  return: '退回修改',
  resubmit: '重新提交',
  withdraw: '撤回',
  cancel: '取消',
  delete: '删除',
});

/** 处于这些状态的申请，申请人可以修改后重新提交或删除 */
export const EDITABLE_STATUSES = Object.freeze(['withdrawn', 'returned', 'rejected']);

export const MAX_TRIP_DAYS = 30;
export const MAX_ADVANCE_DAYS = 180;
export const MAX_ITINERARY_ROWS = 10;

/* ------------------------------------------------------------------ */
/* 日期工具                                                             */
/* ------------------------------------------------------------------ */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function todayStr(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidDate(value) {
  const text = String(value ?? '');
  if (!DATE_RE.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return false;
  return date.toISOString().slice(0, 10) === text;
}

export function addDays(dateStr, days) {
  const date = new Date(`${dateStr}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Number(days));
  return date.toISOString().slice(0, 10);
}

export function dayDiff(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

const str = (value) => (value === null || value === undefined ? '' : String(value).trim());

/* ------------------------------------------------------------------ */
/* 出差申请：校验                                                        */
/* ------------------------------------------------------------------ */

export function validateTripInput(input = {}) {
  const errors = [];
  const value = {};

  value.destination = str(input.destination);
  value.purpose = str(input.purpose);
  value.transport = str(input.transport);
  value.startDate = str(input.startDate);
  value.endDate = str(input.endDate);
  value.companions = str(input.companions).slice(0, 100);

  if (value.destination.length < 2 || value.destination.length > 40) {
    errors.push('目的地需为 2-40 个字符');
  }
  if (value.purpose.length < 5 || value.purpose.length > 500) {
    errors.push('出差事由需为 5-500 个字符');
  }
  if (!TRANSPORTS.includes(value.transport)) {
    errors.push('请选择有效的交通方式');
  }

  const today = todayStr();
  if (!value.startDate) {
    errors.push('请选择开始日期');
  } else if (!isValidDate(value.startDate)) {
    errors.push('开始日期格式应为 YYYY-MM-DD');
  } else if (value.startDate < today) {
    errors.push('开始日期不能早于今天');
  } else if (value.startDate > addDays(today, MAX_ADVANCE_DAYS)) {
    errors.push(`开始日期不能超过今天 ${MAX_ADVANCE_DAYS} 天`);
  }

  if (!value.endDate) {
    errors.push('请选择结束日期');
  } else if (!isValidDate(value.endDate)) {
    errors.push('结束日期格式应为 YYYY-MM-DD');
  } else if (isValidDate(value.startDate) && value.endDate < value.startDate) {
    errors.push('结束日期不能早于开始日期');
  }

  let days = 0;
  if (isValidDate(value.startDate) && isValidDate(value.endDate) && value.endDate >= value.startDate) {
    days = dayDiff(value.startDate, value.endDate) + 1;
    if (days > MAX_TRIP_DAYS) errors.push(`单次出差不能超过 ${MAX_TRIP_DAYS} 天`);
  }
  value.days = days;

  if (input.budget === '' || input.budget === null || input.budget === undefined) {
    errors.push('请填写费用预算');
    value.budget = 0;
  } else {
    const budget = Number(input.budget);
    if (!Number.isFinite(budget) || budget < 0 || budget > 1000000) {
      errors.push('费用预算需为 0-1000000 之间的数字');
      value.budget = 0;
    } else {
      value.budget = Math.round(budget * 100) / 100;
    }
  }

  const rows = Array.isArray(input.itinerary) ? input.itinerary : [];
  if (rows.length > MAX_ITINERARY_ROWS) {
    errors.push(`行程安排最多 ${MAX_ITINERARY_ROWS} 行`);
  }
  value.itinerary = rows
    .slice(0, MAX_ITINERARY_ROWS)
    .map((row) => ({
      date: str(row && row.date).slice(0, 20),
      city: str(row && row.city).slice(0, 20),
      plan: str(row && row.plan).slice(0, 200),
    }))
    .filter((row) => row.date || row.city || row.plan);

  return { ok: errors.length === 0, errors, value };
}

/* ------------------------------------------------------------------ */
/* 审批链                                                               */
/* ------------------------------------------------------------------ */

/**
 * 提交时固化审批链：
 *   1) 直属上级（不管金额多少，统一由直属上级审批）
 *   2) 无上级时管理员兜底
 */
export function buildChain(state, applicant) {
  const isActive = (user) => user && user.active !== false;
  const chain = [];

  const manager = state.users.find(
    (user) => user.id === applicant.managerId && user.id !== applicant.id && isActive(user),
  );
  if (manager) {
    chain.push({ userId: manager.id, userName: manager.name, role: manager.role, label: '直属上级' });
  }

  if (chain.length === 0) {
    const admin = state.users.find((user) => user.role === 'admin' && isActive(user));
    if (admin) {
      chain.push({ userId: admin.id, userName: admin.name, role: admin.role, label: '管理员兜底' });
    }
  }

  return chain.map((node, index) => ({
    ...node,
    level: index + 1,
    status: 'pending',
    decidedAt: null,
    comment: '',
  }));
}

export function nextTripId(state, startDate) {
  const stamp = String(startDate).replaceAll('-', '');
  const prefix = `TR${stamp}-`;
  const used = state.trips
    .filter((trip) => trip.id.startsWith(prefix))
    .map((trip) => Number(trip.id.slice(prefix.length)) || 0);
  const next = (used.length ? Math.max(...used) : 0) + 1;
  return `${prefix}${String(next).padStart(4, '0')}`;
}

/* ------------------------------------------------------------------ */
/* 出差申请：写操作                                                      */
/* ------------------------------------------------------------------ */

function pushHistory(trip, action, actor, comment = '') {
  trip.history.push({
    at: new Date().toISOString(),
    action,
    actorId: actor.id,
    actorName: actor.name,
    comment: comment || '',
  });
}

export function createTrip(state, applicant, input) {
  const { ok, errors, value } = validateTripInput(input);
  if (!ok) throw new ApiError(400, 'VALIDATION', errors[0], errors);

  const chain = buildChain(state, applicant);
  if (chain.length === 0) {
    throw new ApiError(409, 'NO_APPROVER', '未找到可用审批人，请联系管理员配置直属上级');
  }

  const now = new Date().toISOString();
  const trip = {
    id: nextTripId(state, value.startDate),
    applicantId: applicant.id,
    applicantName: applicant.name,
    department: applicant.department,
    destination: value.destination,
    startDate: value.startDate,
    endDate: value.endDate,
    days: value.days,
    purpose: value.purpose,
    transport: value.transport,
    companions: value.companions,
    budget: value.budget,
    itinerary: value.itinerary,
    attachments: [],
    status: 'pending',
    step: 0,
    chain,
    history: [],
    createdAt: now,
    updatedAt: now,
  };

  pushHistory(trip, 'submit', applicant, '提交出差申请');
  state.trips.unshift(trip);
  return trip;
}

/** 仅做状态流转，不校验权限（供内部与种子数据复用） */
export function applyDecision(trip, approver, decision, comment = '', at = new Date().toISOString()) {
  const node = trip.chain[trip.step];
  if (!node) return trip;

  const nextNodeStatus = decision === 'approve' ? 'approved' : decision === 'return' ? 'returned' : 'rejected';
  node.status = nextNodeStatus;
  node.decidedAt = at;
  node.comment = comment || '';
  trip.updatedAt = at;

  if (decision === 'reject') {
    trip.status = 'rejected';
  } else if (decision === 'return') {
    trip.status = 'returned';
  } else if (trip.step >= trip.chain.length - 1) {
    trip.status = 'approved';
  } else {
    trip.step += 1;
  }

  trip.history.push({
    at,
    action: decision,
    actorId: approver.id,
    actorName: approver.name,
    comment: comment || '',
  });
  return trip;
}

export function currentApprover(trip) {
  if (trip.status !== 'pending') return null;
  return trip.chain[trip.step] || null;
}

export function canDecide(user, trip) {
  const node = currentApprover(trip);
  return Boolean(node && node.userId === user.id);
}

export function decideTrip(state, trip, user, decision, comment = '') {
  if (trip.status !== 'pending') {
    throw new ApiError(409, 'STATE_CONFLICT', `该申请当前状态为「${STATUS_LABEL[trip.status] || trip.status}」，无法审批`);
  }
  const node = trip.chain[trip.step];
  if (!node) throw new ApiError(409, 'STATE_CONFLICT', '该申请没有待处理的审批节点');
  if (node.userId !== user.id) throw new ApiError(403, 'FORBIDDEN', '你不是当前审批人');

  const text = str(comment);
  if ((decision === 'reject' || decision === 'return') && text.length < 2) {
    throw new ApiError(400, 'VALIDATION', `${decision === 'return' ? '退回' : '驳回'}必须填写意见（至少 2 个字）`);
  }
  if (text.length > 300) {
    throw new ApiError(400, 'VALIDATION', '审批意见最多 300 字');
  }

  return applyDecision(trip, user, decision, text);
}

/**
 * 申请人修改后重新提交：仅限「已撤回 / 已退回 / 已驳回」的本人申请。
 * 重新提交会按当前汇报关系重建审批链，并回到待审批。
 */
export function resubmitTrip(state, trip, user, input) {
  if (trip.applicantId !== user.id) throw new ApiError(403, 'FORBIDDEN', '只有申请人本人可以修改申请');
  if (!EDITABLE_STATUSES.includes(trip.status)) {
    throw new ApiError(409, 'STATE_CONFLICT', `「${STATUS_LABEL[trip.status] || trip.status}」的申请不能修改，请先撤回`);
  }

  const { ok, errors, value } = validateTripInput(input);
  if (!ok) throw new ApiError(400, 'VALIDATION', errors[0], errors);

  const chain = buildChain(state, user);
  if (chain.length === 0) {
    throw new ApiError(409, 'NO_APPROVER', '未找到可用审批人，请联系管理员配置直属上级');
  }

  const now = new Date().toISOString();
  trip.destination = value.destination;
  trip.startDate = value.startDate;
  trip.endDate = value.endDate;
  trip.days = value.days;
  trip.purpose = value.purpose;
  trip.transport = value.transport;
  trip.companions = value.companions;
  trip.budget = value.budget;
  trip.itinerary = value.itinerary;
  trip.status = 'pending';
  trip.step = 0;
  trip.chain = chain;
  trip.updatedAt = now;

  trip.history.push({
    at: now,
    action: 'resubmit',
    actorId: user.id,
    actorName: user.name,
    comment: '修改后重新提交',
  });
  return trip;
}

/** 删除只做软删除：数据保留用于审计，但不再出现在任何列表与详情里 */
export function deleteTrip(state, trip, user) {
  if (trip.applicantId !== user.id) throw new ApiError(403, 'FORBIDDEN', '只有申请人本人可以删除申请');
  if (!EDITABLE_STATUSES.includes(trip.status)) {
    throw new ApiError(409, 'STATE_CONFLICT', '只有已撤回 / 已退回 / 已驳回的申请可以删除');
  }

  const now = new Date().toISOString();
  trip.deletedAt = now;
  trip.updatedAt = now;
  trip.history.push({
    at: now,
    action: 'delete',
    actorId: user.id,
    actorName: user.name,
    comment: '申请人删除申请',
  });
  return trip;
}

export function withdrawTrip(state, trip, user) {
  if (trip.applicantId !== user.id) throw new ApiError(403, 'FORBIDDEN', '只有申请人本人可以撤回');
  if (trip.status !== 'pending') throw new ApiError(409, 'STATE_CONFLICT', '只有待审批的申请可以撤回');

  trip.status = 'withdrawn';
  trip.updatedAt = new Date().toISOString();
  pushHistory(trip, 'withdraw', user, '申请人撤回申请');
  return trip;
}

export function cancelTrip(state, trip, user) {
  if (trip.applicantId !== user.id) throw new ApiError(403, 'FORBIDDEN', '只有申请人本人可以取消');
  if (trip.status !== 'approved') throw new ApiError(409, 'STATE_CONFLICT', '只有已通过的申请可以取消');
  if (trip.startDate < todayStr()) throw new ApiError(409, 'STATE_CONFLICT', '行程已开始，无法取消');

  trip.status = 'cancelled';
  trip.updatedAt = new Date().toISOString();
  pushHistory(trip, 'cancel', user, '申请人取消行程');
  return trip;
}

/* ------------------------------------------------------------------ */
/* 附件                                                                */
/* ------------------------------------------------------------------ */

/** 附件限制：单文件 8MB、每条申请最多 5 个；类型按扩展名 + 文件头双重校验 */
export const ATTACHMENT_LIMITS = Object.freeze({
  maxBytes: 8 * 1024 * 1024,
  maxPerTrip: 5,
  maxNameLength: 80,
});

const ATTACHMENT_TYPES = Object.freeze({
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
});

export const ATTACHMENT_EXTENSIONS = Object.freeze(Object.keys(ATTACHMENT_TYPES));

export function attachmentTypeLabel(ext) {
  return String(ext || '').toUpperCase();
}

/** 去掉路径、控制字符与多余空白，超长时保留扩展名截断文件名 */
export function sanitizeAttachmentName(raw) {
  let name = String(raw ?? '')
    .replaceAll('\\', '/')
    .split('/')
    .pop();
  name = String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  if (!name) name = '附件';

  if (name.length > ATTACHMENT_LIMITS.maxNameLength) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot) : '';
    const base = dot > 0 ? name.slice(0, dot) : name;
    const keep = Math.max(1, ATTACHMENT_LIMITS.maxNameLength - ext.length);
    name = `${base.slice(0, keep)}${ext}`;
  }
  return name;
}

/** 只认文件头，不信任客户端给的 Content-Type */
function sniffFileKind(buffer) {
  if (buffer.length >= 4 && buffer.toString('latin1', 0, 4) === '%PDF') return 'pdf';
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (
    buffer.length >= 12 &&
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) return 'zip';
  return null;
}

function extensionMatchesContent(ext, kind, buffer) {
  if (ext === 'pdf') return kind === 'pdf';
  if (ext === 'png') return kind === 'png';
  if (ext === 'jpg' || ext === 'jpeg') return kind === 'jpg';
  if (ext === 'webp') return kind === 'webp';
  if (ext === 'docx') return kind === 'zip' && buffer.includes('word/', 0, 'latin1');
  if (ext === 'xlsx') return kind === 'zip' && buffer.includes('xl/', 0, 'latin1');
  return false;
}

/**
 * 校验并生成附件元数据（不写磁盘、不修改 trip）。
 * 调用方负责写文件成功后把返回值 push 进 trip.attachments。
 */
export function buildAttachment(trip, user, { name, buffer } = {}) {
  if (trip.applicantId !== user.id) {
    throw new ApiError(403, 'FORBIDDEN', '只有申请人本人可以上传附件');
  }
  if (trip.status === 'cancelled') {
    throw new ApiError(409, 'STATE_CONFLICT', '行程已取消，不能再添加附件');
  }

  const existing = trip.attachments || [];
  if (existing.length >= ATTACHMENT_LIMITS.maxPerTrip) {
    throw new ApiError(
      409,
      'TOO_MANY_ATTACHMENTS',
      `每条申请最多上传 ${ATTACHMENT_LIMITS.maxPerTrip} 个附件，请先删除不用的附件`,
    );
  }
  if (!buffer || buffer.length === 0) {
    throw new ApiError(400, 'VALIDATION', '文件内容为空');
  }
  if (buffer.length > ATTACHMENT_LIMITS.maxBytes) {
    throw new ApiError(
      413,
      'PAYLOAD_TOO_LARGE',
      `单个附件不能超过 ${Math.round(ATTACHMENT_LIMITS.maxBytes / 1024 / 1024)}MB`,
    );
  }

  const safeName = sanitizeAttachmentName(name);
  const ext = safeName.includes('.') ? safeName.slice(safeName.lastIndexOf('.') + 1).toLowerCase() : '';
  if (!Object.hasOwn(ATTACHMENT_TYPES, ext)) {
    throw new ApiError(400, 'VALIDATION', '只支持 PDF / PNG / JPG / WEBP / Word / Excel 类型的附件');
  }
  if (!extensionMatchesContent(ext, sniffFileKind(buffer), buffer)) {
    throw new ApiError(400, 'VALIDATION', '文件内容与扩展名不一致，请重新选择文件');
  }

  return {
    id: newId('att'),
    name: safeName,
    ext,
    mime: ATTACHMENT_TYPES[ext],
    size: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    uploadedById: user.id,
    uploadedByName: user.name,
    uploadedAt: new Date().toISOString(),
  };
}

/** 磁盘上的文件名：<附件id>.<扩展名>，与用户文件名解耦，避免路径穿越 */
export function attachmentStorageName(attachment) {
  return `${attachment.id}.${attachment.ext}`;
}

export function getAttachment(trip, attachmentId) {
  const found = (trip.attachments || []).find((item) => item.id === attachmentId);
  if (!found) throw new ApiError(404, 'NOT_FOUND', '附件不存在');
  return found;
}

export function removeAttachment(trip, user, attachmentId) {
  const attachment = getAttachment(trip, attachmentId);
  if (trip.applicantId !== user.id) {
    throw new ApiError(403, 'FORBIDDEN', '只有申请人本人可以删除附件');
  }
  if (trip.status === 'cancelled') {
    throw new ApiError(409, 'STATE_CONFLICT', '行程已取消，不能修改附件');
  }
  trip.attachments = (trip.attachments || []).filter((item) => item.id !== attachmentId);
  trip.updatedAt = new Date().toISOString();
  return attachment;
}

export function presentAttachment(trip, attachment) {
  return {
    id: attachment.id,
    name: attachment.name,
    ext: attachment.ext,
    mime: attachment.mime,
    size: attachment.size,
    sha256: attachment.sha256,
    uploadedById: attachment.uploadedById,
    uploadedByName: attachment.uploadedByName,
    uploadedAt: attachment.uploadedAt,
    url: `/api/trips/${trip.id}/attachments/${attachment.id}`,
  };
}

/* ------------------------------------------------------------------ */
/* 查询与可见性                                                          */
/* ------------------------------------------------------------------ */

export function canView(user, trip) {
  if (!user) return false;
  if (user.role === 'admin' || user.role === 'finance') return true;
  if (trip.applicantId === user.id) return true;
  if (trip.chain.some((node) => node.userId === user.id)) return true;
  if (user.role === 'manager' && trip.department === user.department) return true;
  return false;
}

export function presentTrip(trip) {
  const node = currentApprover(trip);
  return {
    ...trip,
    attachments: (trip.attachments || []).map((attachment) => presentAttachment(trip, attachment)),
    currentApprover: node ? { userId: node.userId, userName: node.userName, label: node.label } : null,
  };
}

function countByStatus(trips) {
  const counts = { pending: 0, approved: 0, returned: 0, rejected: 0, withdrawn: 0, cancelled: 0 };
  for (const trip of trips) {
    if (counts[trip.status] === undefined) counts[trip.status] = 0;
    counts[trip.status] += 1;
  }
  return counts;
}

const SCOPES = new Set(['mine', 'todo', 'processed', 'all']);

/** 列表与导出共用的筛选逻辑（分页之前） */
function filterTrips(state, user, query = {}) {
  const scope = SCOPES.has(String(query.scope)) ? String(query.scope) : 'mine';
  const status = String(query.status || '').trim();
  const keyword = String(query.q || '').trim().toLowerCase();
  const department = String(query.department || '').trim();

  let scoped = state.trips.filter((trip) => !trip.deletedAt);

  if (scope === 'mine') {
    scoped = scoped.filter((trip) => trip.applicantId === user.id);
  } else if (scope === 'todo') {
    scoped = scoped.filter((trip) => canDecide(user, trip));
  } else if (scope === 'processed') {
    scoped = scoped.filter(
      (trip) => trip.applicantId !== user.id && trip.chain.some((node) => node.userId === user.id && node.status !== 'pending'),
    );
  } else if (user.role === 'manager') {
    scoped = scoped.filter(
      (trip) => trip.department === user.department || trip.chain.some((node) => node.userId === user.id),
    );
  } else if (user.role !== 'admin' && user.role !== 'finance') {
    // 普通员工请求“全部”，降级为本人可见范围
    scoped = scoped.filter((trip) => trip.applicantId === user.id);
  }

  if (department && (user.role === 'admin' || user.role === 'finance')) {
    scoped = scoped.filter((trip) => trip.department === department);
  }

  const counts = countByStatus(scoped);

  let filtered = scoped;
  if (status && STATUS_LABEL[status]) {
    filtered = filtered.filter((trip) => trip.status === status);
  }
  if (keyword) {
    filtered = filtered.filter((trip) => {
      const haystack = [trip.id, trip.destination, trip.purpose, trip.applicantName, trip.department, trip.transport]
        .join(' ')
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }

  filtered.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || b.id.localeCompare(a.id));
  return { trips: filtered, scope, counts };
}

export function listTrips(state, user, query = {}) {
  const { trips, scope, counts } = filterTrips(state, user, query);
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));

  const total = trips.length;
  const start = (page - 1) * pageSize;
  const items = trips.slice(start, start + pageSize).map(presentTrip);

  return { items, total, page, pageSize, scope, counts };
}

/* ------------------------------------------------------------------ */
/* CSV 导出                                                            */
/* ------------------------------------------------------------------ */

export const CSV_COLUMNS = Object.freeze([
  '申请单号',
  '申请人',
  '部门',
  '目的地',
  '开始日期',
  '结束日期',
  '天数',
  '交通方式',
  '随行人员',
  '费用预算(元)',
  '状态',
  '当前审批人',
  '提交时间',
  '最近审批时间',
  '附件数',
  '出差事由',
  '行程安排',
]);

export function fmtDateTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 单元格转义：引号翻倍、含分隔符时加引号；并阻断 CSV 公式注入 */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) text = `"${text.replaceAll('"', '""')}"`;
  return text;
}

/**
 * 导出当前筛选结果（与列表同一套权限与筛选规则），返回带 BOM 的 CSV 文本。
 * BOM + CRLF 让 Excel 直接双击打开不乱码、不串行。
 */
export function buildTripCsv(state, user, query = {}) {
  const { trips } = filterTrips(state, user, query);

  const rows = trips.map((trip) => {
    const node = currentApprover(trip);
    const lastDecision = [...(trip.history || [])]
      .reverse()
      .find((item) => item.action === 'approve' || item.action === 'reject' || item.action === 'return');
    const itinerary = (trip.itinerary || [])
      .map((row) => [row.date, row.city, row.plan].filter(Boolean).join(' '))
      .join('；');

    return [
      trip.id,
      trip.applicantName,
      trip.department,
      trip.destination,
      trip.startDate,
      trip.endDate,
      trip.days,
      trip.transport,
      trip.companions || '',
      Number(trip.budget) || 0,
      STATUS_LABEL[trip.status] || trip.status,
      node ? `${node.label}·${node.userName}` : '',
      fmtDateTime(trip.createdAt),
      lastDecision ? fmtDateTime(lastDecision.at) : '',
      (trip.attachments || []).length,
      trip.purpose,
      itinerary,
    ];
  });

  const lines = [CSV_COLUMNS, ...rows].map((row) => row.map(csvCell).join(','));
  return {
    csv: `\uFEFF${lines.join('\r\n')}\r\n`,
    count: trips.length,
    filename: `出差申请-${todayStr()}.csv`,
  };
}

export function buildDashboard(state, user) {
  const today = todayStr();
  const active = state.trips.filter((trip) => !trip.deletedAt);
  const mine = active.filter((trip) => trip.applicantId === user.id);
  const todo = active.filter((trip) => canDecide(user, trip));
  const processed = active.filter(
    (trip) => trip.applicantId !== user.id && trip.chain.some((node) => node.userId === user.id && node.status !== 'pending'),
  );

  let orgScope;
  if (user.role === 'manager') {
    orgScope = active.filter((trip) => trip.department === user.department);
  } else if (user.role === 'employee') {
    orgScope = mine;
  } else {
    orgScope = active.slice();
  }

  const orgCounts = countByStatus(orgScope);
  const approvedAmount = orgScope
    .filter((trip) => trip.status === 'approved')
    .reduce((sum, trip) => sum + (Number(trip.budget) || 0), 0);

  const upcoming = mine
    .filter((trip) => trip.status === 'approved' && trip.startDate >= today)
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .slice(0, 5)
    .map(presentTrip);

  const recent = mine
    .slice()
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
    .slice(0, 5)
    .map(presentTrip);

  const todoTop = todo
    .slice()
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
    .slice(0, 5)
    .map(presentTrip);

  const pendingMine = mine
    .filter((trip) => trip.status === 'pending')
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
    .slice(0, 5)
    .map(presentTrip);

  const myApprovedAmount = mine
    .filter((trip) => trip.status === 'approved')
    .reduce((sum, trip) => sum + (Number(trip.budget) || 0), 0);

  const pendingScope = orgScope
    .filter((trip) => trip.status === 'pending')
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
    .slice(0, 5)
    .map(presentTrip);

  return {
    today,
    myCounts: countByStatus(mine),
    myTotal: mine.length,
    myApprovedAmount,
    pendingForMe: todo.length,
    processedCount: processed.length,
    org: {
      role: user.role,
      scopeLabel: user.role === 'manager' ? '本部门' : user.role === 'employee' ? '我的' : '全公司',
      total: orgScope.length,
      counts: orgCounts,
      approvedAmount,
    },
    todoTop,
    pendingMine,
    pendingScope,
    recent,
    upcoming,
  };
}

/* ------------------------------------------------------------------ */
/* 用户                                                                 */
/* ------------------------------------------------------------------ */

export function presentUser(state, user) {
  if (!user) return null;
  const manager = state.users.find((item) => item.id === user.managerId);
  const { passwordHash, passwordSalt, ...rest } = user;
  return { ...rest, managerName: manager ? manager.name : null };
}

export function listUsers(state, query = {}) {
  const keyword = String(query.q || '').trim().toLowerCase();
  const department = String(query.department || '').trim();
  let items = state.users.slice();
  if (department) items = items.filter((user) => user.department === department);
  if (keyword) {
    items = items.filter((user) =>
      [user.name, user.username, user.department, ROLES[user.role] || user.role]
        .join(' ')
        .toLowerCase()
        .includes(keyword),
    );
  }
  items.sort((a, b) => {
    const order = { admin: 0, finance: 1, manager: 2, employee: 3 };
    return (order[a.role] ?? 9) - (order[b.role] ?? 9) || a.name.localeCompare(b.name, 'zh-Hans-CN');
  });
  return items.map((user) => presentUser(state, user));
}

export function createUser(state, input = {}) {
  const username = str(input.username);
  const name = str(input.name);
  const department = str(input.department).slice(0, 20);
  const role = str(input.role) || 'employee';
  const password = String(input.password ?? '');
  const managerId = str(input.managerId) || null;

  const errors = [];
  if (!/^[a-zA-Z0-9_.-]{3,20}$/.test(username)) {
    errors.push('账号需为 3-20 位字母、数字或 _ . -');
  } else if (state.users.some((user) => user.username.toLowerCase() === username.toLowerCase())) {
    errors.push('账号已存在');
  }
  if (name.length < 2 || name.length > 20) errors.push('姓名需为 2-20 个字符');
  if (!department) errors.push('请填写部门');
  if (!Object.hasOwn(ROLES, role)) errors.push('角色不合法');
  if (password.length < 6) errors.push('密码至少 6 位');
  if (managerId && !state.users.some((user) => user.id === managerId)) errors.push('直属上级不存在');
  if (errors.length) throw new ApiError(400, 'VALIDATION', errors[0], errors);

  const { salt, hash } = hashPassword(password);
  const user = {
    id: newId('u'),
    username,
    name,
    department,
    role,
    managerId,
    active: true,
    passwordSalt: salt,
    passwordHash: hash,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  state.users.push(user);
  return user;
}

export function updateUser(state, actor, userId, patch = {}) {
  const user = state.users.find((item) => item.id === userId);
  if (!user) throw new ApiError(404, 'NOT_FOUND', '用户不存在');

  const errors = [];
  const next = {};

  if (patch.name !== undefined) {
    const name = str(patch.name);
    if (name.length < 2 || name.length > 20) errors.push('姓名需为 2-20 个字符');
    else next.name = name;
  }

  if (patch.department !== undefined) {
    const department = str(patch.department).slice(0, 20);
    if (!department) errors.push('部门不能为空');
    else next.department = department;
  }

  if (patch.role !== undefined) {
    const role = str(patch.role);
    if (!Object.hasOwn(ROLES, role)) errors.push('角色不合法');
    else if (user.id === actor.id && role !== 'admin') errors.push('不能修改自己的管理员角色');
    else next.role = role;
  }

  if (patch.managerId !== undefined) {
    const managerId = patch.managerId ? String(patch.managerId) : null;
    if (managerId === user.id) {
      errors.push('直属上级不能是自己');
    } else if (managerId && !state.users.some((item) => item.id === managerId)) {
      errors.push('直属上级不存在');
    } else {
      next.managerId = managerId;
    }
  }

  if (patch.active !== undefined) {
    const active = Boolean(patch.active);
    if (!active && user.id === actor.id) errors.push('不能停用当前登录账号');
    else if (!active && state.users.some((item) => item.managerId === user.id && item.active !== false)) {
      errors.push('该用户仍是其他员工的直属上级，请先调整下属的上级');
    } else next.active = active;
  }

  let newPassword = null;
  if (patch.password !== undefined && String(patch.password) !== '') {
    const password = String(patch.password);
    if (password.length < 6) errors.push('密码至少 6 位');
    else newPassword = password;
  }

  if (errors.length) throw new ApiError(400, 'VALIDATION', errors[0], errors);

  Object.assign(user, next);
  if (newPassword) {
    const { salt, hash } = hashPassword(newPassword);
    user.passwordSalt = salt;
    user.passwordHash = hash;
  }
  user.updatedAt = new Date().toISOString();
  return user;
}
