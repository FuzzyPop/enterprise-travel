/**
 * 差旅助手 · 独立页面入口
 * 状态：当前用户、线程列表、当前线程、待确认动作、忙碌标记。
 */

import { api, ApiError, streamMessage } from './api.js';
import { chatHtml, threadsHtml } from './render.js';

const $ = (selector, root = document) => root.querySelector(selector);

const state = {
  user: null,
  threads: [],
  activeId: null,
  thread: null,
  pending: null,
  busy: false,
  loginBusy: false,
};

/* ------------------------------------------------------------------ */
/* 基础反馈                                                            */
/* ------------------------------------------------------------------ */

function toast(message, type = 'info') {
  const root = $('#toast-root');
  const element = document.createElement('div');
  element.className = `toast toast-${type}`;
  element.textContent = message;
  root.appendChild(element);
  setTimeout(() => element.remove(), 3200);
}

function handleError(error) {
  if (error instanceof ApiError && error.status === 401) {
    showLogin();
    return;
  }
  toast(error?.message || '操作失败', 'error');
}

/* ------------------------------------------------------------------ */
/* 视图切换                                                            */
/* ------------------------------------------------------------------ */

function showLogin() {
  $('#agent-shell').hidden = true;
  $('#login-view').hidden = false;
  setTimeout(() => $('#login-username')?.focus(), 40);
}

function showApp() {
  $('#login-view').hidden = true;
  $('#agent-shell').hidden = false;
}

function updateUserChrome() {
  const user = state.user;
  if (!user) return;
  $('#user-name').textContent = user.name || '—';
  $('#user-dept').textContent = `${user.department || ''}${user.role ? ` · ${roleLabel(user.role)}` : ''}`;
  $('#user-avatar').textContent = String(user.name || '—').slice(0, 1);
}

function roleLabel(role) {
  const map = { employee: '员工', manager: '部门经理', finance: '财务总监', admin: '管理员' };
  return map[role] || role;
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

function renderThreads() {
  $('#thread-list').innerHTML = threadsHtml(state.threads, state.activeId);
}

function renderChat() {
  const inner = $('#chat-inner');
  inner.innerHTML = chatHtml(state.thread, state.pending, { busy: state.busy });
  const scroller = $('#chat-scroll');
  scroller.scrollTop = scroller.scrollHeight;
  $('#send').disabled = state.busy;
}

function updateTitle() {
  const thread = state.thread;
  $('#thread-title').textContent = thread?.title && thread.title !== '新对话' ? thread.title : '差旅助手';
  const count = thread?.messages?.length || 0;
  $('#thread-sub').textContent = count
    ? `${count} 条消息 · 写操作都要你确认`
    : '说人话，我来办事 · 写操作先给你看';
}

/* ------------------------------------------------------------------ */
/* 数据                                                                */
/* ------------------------------------------------------------------ */

function applyBootstrap(data) {
  state.user = data.user;
  state.threads = data.threads || [];
  state.activeId = data.activeThreadId;
  updateUserChrome();
  renderThreads();
}

async function refreshThreads() {
  try {
    const data = await api.me();
    state.threads = data.threads || [];
    if (!state.activeId) state.activeId = data.activeThreadId;
    renderThreads();
  } catch (error) {
    handleError(error);
  }
}

async function openThread(threadId) {
  const data = await api.getThread(threadId);
  state.activeId = threadId;
  state.thread = data.thread;
  state.pending = data.thread.pendingAction;
  renderThreads();
  updateTitle();
  renderChat();
}

async function ensureThread() {
  if (state.activeId) {
    try {
      await openThread(state.activeId);
      return;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
  }
  await newThread();
}

async function newThread() {
  const data = await api.createThread();
  state.activeId = data.thread.id;
  state.thread = { ...data.thread, messages: [], pendingAction: null };
  state.pending = null;
  state.threads = [data.thread, ...state.threads.filter((item) => item.id !== data.thread.id)];
  renderThreads();
  updateTitle();
  renderChat();
  closeRail();
  $('#composer-input').focus();
}

async function removeThread(threadId) {
  if (!window.confirm('删除这个对话？聊天记录会一起删除。')) return;
  try {
    const result = await api.deleteThread(threadId);
    state.threads = state.threads.filter((item) => item.id !== threadId);
    if (state.activeId === threadId) {
      state.thread = null;
      state.pending = null;
      state.activeId = result.activeThreadId || null;
      if (state.activeId) await openThread(state.activeId);
      else await newThread();
    } else {
      renderThreads();
    }
  } catch (error) {
    handleError(error);
  }
}

async function renameActiveThread() {
  if (!state.thread || state.thread.id === undefined) return;
  const next = window.prompt('会话名称', state.thread.title || '新对话');
  if (next === null) return;
  const title = next.trim();
  if (!title) return;
  try {
    const data = await api.renameThread(state.thread.id, title);
    state.thread.title = data.thread.title;
    state.threads = state.threads.map((item) => (item.id === data.thread.id ? { ...item, title: data.thread.title } : item));
    renderThreads();
    updateTitle();
  } catch (error) {
    handleError(error);
  }
}

/* ------------------------------------------------------------------ */
/* 发送与确认                                                          */
/* ------------------------------------------------------------------ */

async function send(rawText) {
  const text = String(rawText ?? '').trim();
  if (!text || state.busy) return;
  if (!state.thread) {
    await newThread();
  }

  const input = $('#composer-input');
  input.value = '';
  input.style.height = 'auto';

  state.busy = true;
  state.thread.messages.push({ id: `local-${Date.now()}`, role: 'user', text, at: new Date().toISOString(), cards: [] });
  renderChat();

  try {
    await streamMessage(state.thread.id, text, {
      onMeta(meta) {
        if (meta?.title) {
          state.thread.title = meta.title;
          updateTitle();
        }
      },
      onMessage(message) {
        state.thread.messages.push(message);
        state.busy = false;
        renderChat();
        state.busy = true;
      },
      onPending(pending) {
        state.pending = pending || null;
        renderChat();
      },
    });
    await refreshThreads();
  } catch (error) {
    handleError(error);
  } finally {
    state.busy = false;
    renderChat();
    updateTitle();
  }
}

async function confirmPending() {
  const pending = state.pending;
  if (!pending || state.busy) return;

  const patch = {};
  document.querySelectorAll('#confirm-fields [data-field]').forEach((element) => {
    patch[element.dataset.field] = element.value;
  });

  state.busy = true;
  renderChat();
  try {
    const data = await api.confirm(state.thread.id, {
      actionId: pending.id,
      token: pending.token,
      patch,
    });
    if (data.messages?.length) state.thread.messages.push(...data.messages);
    state.pending = null;
    toast(data.duplicate ? '这个操作已经执行过了' : '已执行', 'success');
    await refreshThreads();
  } catch (error) {
    handleError(error);
    if (error instanceof ApiError && [400, 403, 409].includes(error.status)) {
      state.pending = null;
    }
  } finally {
    state.busy = false;
    renderChat();
    updateTitle();
  }
}

async function cancelPending() {
  const pending = state.pending;
  if (!pending || state.busy) return;
  state.busy = true;
  renderChat();
  try {
    await api.cancel(state.thread.id, { actionId: pending.id });
    state.pending = null;
    state.thread.messages.push({
      id: `local-${Date.now()}`,
      role: 'agent',
      text: '好，这次不提交了。要改哪里直接说。',
      at: new Date().toISOString(),
      cards: [],
    });
  } catch (error) {
    handleError(error);
  } finally {
    state.busy = false;
    renderChat();
  }
}

/* ------------------------------------------------------------------ */
/* 响应式侧栏                                                          */
/* ------------------------------------------------------------------ */

function openRail() {
  $('#agent-shell').classList.add('rail-open');
  $('#rail-mask').hidden = false;
}

function closeRail() {
  $('#agent-shell').classList.remove('rail-open');
  $('#rail-mask').hidden = true;
}

/* ------------------------------------------------------------------ */
/* 登录                                                                */
/* ------------------------------------------------------------------ */

async function login(event) {
  event.preventDefault();
  if (state.loginBusy) return;

  const username = $('#login-username').value.trim();
  const password = $('#login-password').value;
  const errorBox = $('#login-error');
  const button = $('#login-submit');
  errorBox.hidden = true;

  if (!username || !password) {
    errorBox.textContent = '请输入账号和密码';
    errorBox.hidden = false;
    return;
  }

  state.loginBusy = true;
  button.disabled = true;
  button.textContent = '登录中…';
  try {
    const data = await api.login(username, password);
    state.user = data.user;
    await bootApp();
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    state.loginBusy = false;
    button.disabled = false;
    button.textContent = '登录';
  }
}

async function logout() {
  try {
    await api.logout();
  } catch {
    /* 忽略退出失败，直接刷新 */
  }
  window.location.href = '/agent';
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function bootApp() {
  showApp();
  updateUserChrome();
  const data = await api.me();
  applyBootstrap(data);
  if (!state.activeId) {
    await newThread();
  } else {
    await openThread(state.activeId);
  }
  $('#composer-input').focus();
}

async function boot() {
  try {
    const data = await api.me();
    state.user = data.user;
    await bootApp();
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) console.error(error);
    showLogin();
  }
}

/* ------------------------------------------------------------------ */
/* 事件绑定                                                            */
/* ------------------------------------------------------------------ */

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-action]');
  if (!trigger) return;
  const { action } = trigger.dataset;

  if (action === 'select-thread') {
    openThread(trigger.dataset.id).catch(handleError);
    closeRail();
    return;
  }
  if (action === 'delete-thread') {
    event.stopPropagation();
    removeThread(trigger.dataset.id);
    return;
  }
  if (action === 'example') {
    send(trigger.dataset.text);
    return;
  }
  if (action === 'confirm') {
    confirmPending();
    return;
  }
  if (action === 'cancel-confirm') {
    cancelPending();
    return;
  }
});

$('#composer').addEventListener('submit', (event) => {
  event.preventDefault();
  send($('#composer-input').value);
});

$('#composer-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('#composer').requestSubmit();
  }
});

$('#composer-input').addEventListener('input', (event) => {
  const element = event.target;
  element.style.height = 'auto';
  element.style.height = `${Math.min(132, element.scrollHeight)}px`;
});

$('#new-thread').addEventListener('click', () => {
  newThread().catch(handleError);
});

$('#thread-title').addEventListener('click', () => {
  renameActiveThread();
});

$('#rail-toggle').addEventListener('click', () => {
  if ($('#agent-shell').classList.contains('rail-open')) closeRail();
  else openRail();
});

$('#rail-mask').addEventListener('click', closeRail);

$('#logout').addEventListener('click', logout);

$('#login-form').addEventListener('submit', login);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeRail();
});

boot();
