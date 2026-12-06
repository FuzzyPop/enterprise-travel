/**
 * 差旅助手 · 策略层（护栏）
 *
 * 这里是「能不能做」的唯一裁决点：
 * - 写操作必须有一次性的确认令牌，且令牌绑定动作 id；
 * - 只允许修改工具声明的可编辑字段，避免确认卡被篡改成任意 payload；
 * - 所有工具调用写审计（谁、哪个会话、什么工具、参数摘要、耗时、结果）；
 * - 动作有 TTL，过期即失效，执行过的动作可幂等重放（返回同一结果，不重复执行）。
 */

import crypto from 'node:crypto';

import { ApiError, newId } from '../security.js';
import { MAX_ACTIONS } from './threads.js';

/** 确认有效期：默认 10 分钟，测试可用环境变量压缩 */
export const CONFIRM_TTL_MS = Math.max(50, Number(process.env.AGENT_CONFIRM_TTL_MS || 10 * 60 * 1000));
export const MAX_AUDIT_ENTRIES = 200;

export function hashArgs(args) {
  return crypto.createHash('sha256').update(JSON.stringify(args ?? {})).digest('hex').slice(0, 16);
}

export function createAction({ thread, userId, tool, title, args, preview, fields, editableFields = [] }) {
  const now = Date.now();
  const action = {
    id: newId('act'),
    threadId: thread.id,
    userId,
    tool,
    title,
    args,
    argsHash: hashArgs(args),
    preview: preview || [],
    fields: fields || [],
    editableFields,
    token: crypto.randomBytes(16).toString('hex'),
    createdAt: now,
    expiresAt: now + CONFIRM_TTL_MS,
    executedAt: null,
    result: null,
  };

  thread.actions = thread.actions || [];
  thread.actions.push(action);
  while (thread.actions.length > MAX_ACTIONS) thread.actions.shift();
  thread.pendingId = action.id;
  return action;
}

/** 只接受工具声明过的可编辑字段，并按字段类型归一 */
export function pickPatch(action, patch) {
  if (!patch || typeof patch !== 'object') return {};
  const editable = action.editableFields || [];
  const out = {};
  for (const key of editable) {
    if (!Object.hasOwn(patch, key)) continue;
    const raw = patch[key];
    if (key === 'budget') {
      const value = Number(raw);
      if (Number.isFinite(value)) out[key] = value;
    } else if (raw !== null && raw !== undefined) {
      out[key] = String(raw).trim();
    }
  }
  return out;
}

export function recordAudit(state, entry) {
  state.agentAudit = state.agentAudit || [];
  state.agentAudit.push({
    id: newId('aud'),
    at: new Date().toISOString(),
    provider: 'rule',
    ...entry,
  });
  if (state.agentAudit.length > MAX_AUDIT_ENTRIES) {
    state.agentAudit.splice(0, state.agentAudit.length - MAX_AUDIT_ENTRIES);
  }
}

export function assertConfirmable(action, userId, token) {
  if (!action) throw new ApiError(409, 'NO_ACTION', '这个确认已经失效，请重新发起');
  if (action.userId !== userId) throw new ApiError(403, 'FORBIDDEN', '不能确认别人的操作');
  if (!token || String(token) !== action.token) {
    throw new ApiError(400, 'BAD_TOKEN', '确认令牌无效');
  }
  if (Date.now() > action.expiresAt) {
    throw new ApiError(409, 'EXPIRED', '确认已超时，请重新发起');
  }
}
