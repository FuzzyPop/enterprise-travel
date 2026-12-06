/**
 * 差旅助手 · 会话存储
 *
 * 每个用户一个文件：data/agent/<userId>.json
 * - 多线程（最多 30 个），每线程最多 200 条消息、10 个动作记录；
 * - 原子写入（tmp + rename），与主数据文件互不影响；
 * - 只存消息、卡片、草稿与动作，不存密码等敏感字段。
 */

import fs from 'node:fs';
import path from 'node:path';

import { newId } from '../security.js';

export const MAX_THREADS = 30;
export const MAX_MESSAGES = 200;
export const MAX_ACTIONS = 10;

let baseDir = null;

export function initThreadStore(dir) {
  baseDir = path.resolve(dir);
  fs.mkdirSync(baseDir, { recursive: true });
  return baseDir;
}

function assertReady() {
  if (!baseDir) throw new Error('会话存储未初始化：请先调用 initThreadStore');
}

function userFile(userId) {
  return path.join(baseDir, `${String(userId).replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
}

function emptyState(userId) {
  return { userId, activeThreadId: null, threads: [] };
}

export function loadState(userId) {
  assertReady();
  const file = userFile(userId);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || !Array.isArray(parsed.threads)) return emptyState(userId);
    return parsed;
  } catch {
    return emptyState(userId);
  }
}

export function saveState(userId, state) {
  assertReady();
  const file = userFile(userId);

  state.threads.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  if (state.threads.length > MAX_THREADS) {
    state.threads = state.threads.slice(0, MAX_THREADS);
  }
  for (const thread of state.threads) {
    if (thread.messages.length > MAX_MESSAGES) {
      thread.messages = thread.messages.slice(-MAX_MESSAGES);
    }
    if (Array.isArray(thread.actions) && thread.actions.length > MAX_ACTIONS) {
      thread.actions = thread.actions.slice(-MAX_ACTIONS);
    }
  }

  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return state;
}

export function createThread(userId, { title = '新对话' } = {}) {
  const now = new Date().toISOString();
  return {
    id: newId('thr'),
    userId,
    title,
    createdAt: now,
    updatedAt: now,
    messages: [],
    draft: {},
    mode: null,
    askField: null,
    pendingId: null,
    actions: [],
  };
}

export function summaryOf(thread) {
  return {
    id: thread.id,
    title: thread.title || '新对话',
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    messageCount: thread.messages.length,
  };
}

/** 用第一条用户消息生成标题 */
export function titleFromMessage(text, limit = 18) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '新对话';
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}
