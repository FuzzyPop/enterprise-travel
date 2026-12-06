/**
 * 差旅助手 · API 客户端
 * 页面唯一的网络出口；将来把 /api/agent/v1 换成别的 baseURL 即可独立部署。
 */

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function request(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    throw new ApiError(
      data?.error?.message || `请求失败（${response.status}）`,
      response.status,
      data?.error?.code,
    );
  }
  return data;
}

export const api = {
  me: () => request('/api/agent/v1/me'),
  login: (username, password) => request('/api/auth/login', { method: 'POST', body: { username, password } }),
  logout: () => request('/api/auth/logout', { method: 'POST', body: {} }),
  createThread: () => request('/api/agent/v1/threads', { method: 'POST', body: {} }),
  getThread: (id) => request(`/api/agent/v1/threads/${encodeURIComponent(id)}`),
  renameThread: (id, title) =>
    request(`/api/agent/v1/threads/${encodeURIComponent(id)}`, { method: 'PATCH', body: { title } }),
  deleteThread: (id) => request(`/api/agent/v1/threads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  confirm: (id, body) =>
    request(`/api/agent/v1/threads/${encodeURIComponent(id)}/confirm`, { method: 'POST', body }),
  cancel: (id, body) =>
    request(`/api/agent/v1/threads/${encodeURIComponent(id)}/cancel`, { method: 'POST', body }),
};

function parseEvent(chunk) {
  let type = 'message';
  const dataLines = [];
  for (const line of chunk.split('\n')) {
    if (line.startsWith('event:')) type = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
  }
  if (!dataLines.length) return null;
  try {
    return { type, data: JSON.parse(dataLines.join('\n')) };
  } catch {
    return null;
  }
}

/**
 * 发消息并读取 SSE。
 * 目前规则引擎一次返回完整消息；协议保留 delta 供以后接大模型逐字输出。
 */
export async function streamMessage(threadId, message, handlers = {}) {
  const response = await fetch(`/api/agent/v1/threads/${encodeURIComponent(threadId)}/messages`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ message }),
  });

  if (!response.ok) {
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    throw new ApiError(
      data?.error?.message || `发送失败（${response.status}）`,
      response.status,
      data?.error?.code,
    );
  }
  if (!response.body) throw new ApiError('当前浏览器不支持流式响应', 0);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let index = buffer.indexOf('\n\n');
    while (index !== -1) {
      const chunk = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const event = parseEvent(chunk);
      if (event) {
        if (event.type === 'meta') handlers.onMeta?.(event.data);
        else if (event.type === 'message') handlers.onMessage?.(event.data);
        else if (event.type === 'pending') handlers.onPending?.(event.data);
        else if (event.type === 'done') handlers.onDone?.(event.data);
        else if (event.type === 'error') throw new ApiError(event.data?.message || '助手处理失败', 500);
      }
      index = buffer.indexOf('\n\n');
    }
  }
}
