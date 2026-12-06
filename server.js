import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Store } from './lib/store.js';
import { seedData } from './lib/seed.js';
import { ApiError, newSessionId, parseCookies, verifyPassword } from './lib/security.js';
import * as domain from './lib/domain.js';
import * as agent from './lib/agent/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(__dirname, 'data', 'db.json');
const ATTACHMENTS_DIR = process.env.ATTACHMENTS_DIR
  ? path.resolve(process.env.ATTACHMENTS_DIR)
  : path.join(path.dirname(DATA_FILE), 'attachments');
const AGENT_DIR = process.env.AGENT_DIR
  ? path.resolve(process.env.AGENT_DIR)
  : path.join(path.dirname(DATA_FILE), 'agent');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const LOG_REQUESTS = process.env.LOG_REQUESTS !== '0';

const store = new Store(DATA_FILE);
store.init(() => seedData(ATTACHMENTS_DIR));
agent.initStorage(AGENT_DIR);

/* ------------------------------------------------------------------ */
/* 会话                                                                */
/* ------------------------------------------------------------------ */

const sessions = new Map();
const COOKIE_NAME = 'et_sid';
const SESSION_TTL = 8 * 3600 * 1000;

const loginAttempts = new Map();
const LOGIN_WINDOW = 5 * 60 * 1000;
const LOGIN_MAX = 10;

const agentChatHits = new Map();
const AGENT_WINDOW = 60 * 1000;
const AGENT_MAX_PER_MINUTE = 30;

function createSession(userId) {
  const sid = newSessionId();
  const now = Date.now();
  sessions.set(sid, { userId, createdAt: now, lastSeenAt: now });
  return sid;
}

function getSessionUser(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const sid = cookies[COOKIE_NAME];
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  if (Date.now() - session.lastSeenAt > SESSION_TTL) {
    sessions.delete(sid);
    return null;
  }
  const user = store.state.users.find((item) => item.id === session.userId);
  if (!user || user.active === false) {
    sessions.delete(sid);
    return null;
  }
  session.lastSeenAt = Date.now();
  return user;
}

setInterval(() => {
  const now = Date.now();
  for (const [sid, session] of sessions) {
    if (now - session.lastSeenAt > SESSION_TTL) sessions.delete(sid);
  }
  for (const [key, record] of loginAttempts) {
    if (record.resetAt <= now) loginAttempts.delete(key);
  }
  for (const [key, record] of agentChatHits) {
    if (record.resetAt <= now) agentChatHits.delete(key);
  }
}, 60 * 1000).unref();

/* ------------------------------------------------------------------ */
/* HTTP 工具                                                           */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, limit, tooLargeMessage) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let failed = false;

    const fail = (error) => {
      if (failed) return;
      failed = true;
      // 不销毁连接：继续把剩余数据读完丢弃，客户端才能稳定拿到 413 而不是连接被重置
      req.resume();
      reject(error);
    };

    const declared = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(declared) && declared > limit) {
      fail(new ApiError(413, 'PAYLOAD_TOO_LARGE', tooLargeMessage));
      return;
    }

    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        fail(new ApiError(413, 'PAYLOAD_TOO_LARGE', tooLargeMessage));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (failed) return;
      failed = true;
      reject(error);
    });
  });
}

async function readJson(req) {
  const raw = await readBody(req, 1024 * 1024, '请求体过大（上限 1MB）');
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw new ApiError(400, 'BAD_JSON', '请求体不是合法 JSON');
  }
}

function handleError(res, err) {
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
    return;
  }
  if (err instanceof ApiError) {
    sendJson(res, err.status, {
      error: { code: err.code, message: err.message, details: err.details || [] },
    });
    return;
  }
  console.error('[server] 未处理异常:', err);
  sendJson(res, 500, { error: { code: 'INTERNAL', message: '服务器内部错误' } });
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

const routes = [];

function route(method, pattern, handler, options = {}) {
  const keys = [];
  const source = pattern.replace(/:[a-zA-Z]+/g, (match) => {
    keys.push(match.slice(1));
    return '([^/]+)';
  });
  routes.push({ method, regex: new RegExp(`^${source}$`), keys, handler, ...options });
}

function requireUser(ctx) {
  if (!ctx.user) throw new ApiError(401, 'UNAUTHORIZED', '请先登录');
  return ctx.user;
}

function requireRole(ctx, roles) {
  const user = requireUser(ctx);
  if (!roles.includes(user.role)) throw new ApiError(403, 'FORBIDDEN', '没有权限执行该操作');
  return user;
}

function findTrip(id) {
  const trip = store.state.trips.find((item) => item.id === id && !item.deletedAt);
  if (!trip) throw new ApiError(404, 'NOT_FOUND', '出差申请不存在');
  return trip;
}

/* ---- 附件存储 ---- */

function attachmentsDirFor(tripId) {
  return path.join(ATTACHMENTS_DIR, encodeURIComponent(tripId));
}

function attachmentFilePath(trip, attachment) {
  return path.join(attachmentsDirFor(trip.id), domain.attachmentStorageName(attachment));
}

/** RFC 5987 编码：中文文件名在 Content-Disposition 里也能还原 */
function encodeRfc5987(text) {
  return encodeURIComponent(text).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(filename)}`;
}

function sendAttachment(res, attachment, data) {
  res.writeHead(200, {
    'Content-Type': attachment.mime,
    'Content-Length': data.length,
    'Content-Disposition': contentDisposition(attachment.name),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  res.end(data);
}

function sendCsv(res, { csv, filename, count }) {
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': contentDisposition(filename),
    'Content-Length': Buffer.byteLength(csv, 'utf8'),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Export-Count': String(count),
  });
  res.end(csv);
}

/* ---- 认证 ---- */

route('POST', '/api/auth/login', async (req, res, ctx) => {
  const username = String(ctx.body?.username ?? '').trim();
  const password = String(ctx.body?.password ?? '');
  const key = `${req.socket.remoteAddress || 'unknown'}|${username.toLowerCase()}`;
  const now = Date.now();
  const record = loginAttempts.get(key);
  if (record && record.resetAt > now && record.count >= LOGIN_MAX) {
    throw new ApiError(429, 'RATE_LIMITED', '尝试过于频繁，请 5 分钟后再试');
  }

  const user = store.state.users.find(
    (item) => item.username.toLowerCase() === username.toLowerCase(),
  );
  const ok = Boolean(user) && user.active !== false && verifyPassword(password, user.passwordSalt, user.passwordHash);

  if (!ok) {
    const entry = record && record.resetAt > now ? record : { count: 0, resetAt: now + LOGIN_WINDOW };
    entry.count += 1;
    loginAttempts.set(key, entry);
    throw new ApiError(401, 'BAD_CREDENTIALS', '账号或密码不正确');
  }

  loginAttempts.delete(key);
  const sid = createSession(user.id);
  sendJson(res, 200, { user: domain.presentUser(store.state, user) }, {
    'Set-Cookie': `${COOKIE_NAME}=${sid}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL / 1000)}`,
  });
});

route('POST', '/api/auth/logout', async (req, res, ctx) => {
  const cookies = parseCookies(req.headers.cookie || '');
  const sid = cookies[COOKIE_NAME];
  if (sid) sessions.delete(sid);
  sendJson(res, 200, { ok: true }, {
    'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`,
  });
});

route('GET', '/api/auth/me', async (req, res, ctx) => {
  if (!ctx.user) return sendJson(res, 200, { user: null });
  return sendJson(res, 200, { user: domain.presentUser(store.state, ctx.user) });
});

/* ---- 元数据 ---- */

route('GET', '/api/meta', async (req, res, ctx) => {
  requireUser(ctx);
  const departments = Array.from(
    new Set([...domain.DEPARTMENTS, ...store.state.users.map((user) => user.department)]),
  ).filter(Boolean);
  sendJson(res, 200, {
    version: domain.VERSION,
    transports: domain.TRANSPORTS,
    departments,
    roles: domain.ROLES,
    statusLabel: domain.STATUS_LABEL,
    actionLabel: domain.ACTION_LABEL,
    editableStatuses: domain.EDITABLE_STATUSES,
    maxTripDays: domain.MAX_TRIP_DAYS,
    maxItineraryRows: domain.MAX_ITINERARY_ROWS,
    attachments: {
      maxBytes: domain.ATTACHMENT_LIMITS.maxBytes,
      maxPerTrip: domain.ATTACHMENT_LIMITS.maxPerTrip,
      extensions: domain.ATTACHMENT_EXTENSIONS,
    },
    today: domain.todayStr(),
  });
});

route('GET', '/api/dashboard', async (req, res, ctx) => {
  const user = requireUser(ctx);
  sendJson(res, 200, domain.buildDashboard(store.state, user));
});

/* ---- 出差申请 ---- */

route('GET', '/api/trips', async (req, res, ctx) => {
  const user = requireUser(ctx);
  sendJson(res, 200, domain.listTrips(store.state, user, ctx.query));
});

route('POST', '/api/trips', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = domain.createTrip(store.state, user, ctx.body || {});
  store.flush();
  sendJson(res, 201, { trip: domain.presentTrip(trip) });
});

route('GET', '/api/trips/:id', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = findTrip(ctx.params.id);
  if (!domain.canView(user, trip)) throw new ApiError(403, 'FORBIDDEN', '无权查看该申请');
  sendJson(res, 200, { trip: domain.presentTrip(trip) });
});

route('POST', '/api/trips/:id/approve', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = findTrip(ctx.params.id);
  if (!domain.canView(user, trip)) throw new ApiError(403, 'FORBIDDEN', '无权操作该申请');
  domain.decideTrip(store.state, trip, user, 'approve', ctx.body?.comment);
  store.flush();
  sendJson(res, 200, { trip: domain.presentTrip(trip) });
});

route('POST', '/api/trips/:id/reject', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = findTrip(ctx.params.id);
  if (!domain.canView(user, trip)) throw new ApiError(403, 'FORBIDDEN', '无权操作该申请');
  domain.decideTrip(store.state, trip, user, 'reject', ctx.body?.comment);
  store.flush();
  sendJson(res, 200, { trip: domain.presentTrip(trip) });
});

route('POST', '/api/trips/:id/return', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = findTrip(ctx.params.id);
  if (!domain.canView(user, trip)) throw new ApiError(403, 'FORBIDDEN', '无权操作该申请');
  domain.decideTrip(store.state, trip, user, 'return', ctx.body?.comment);
  store.flush();
  sendJson(res, 200, { trip: domain.presentTrip(trip) });
});

route('POST', '/api/trips/:id/resubmit', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = findTrip(ctx.params.id);
  domain.resubmitTrip(store.state, trip, user, ctx.body || {});
  store.flush();
  sendJson(res, 200, { trip: domain.presentTrip(trip) });
});

route('DELETE', '/api/trips/:id', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = findTrip(ctx.params.id);
  domain.deleteTrip(store.state, trip, user);
  store.flush();
  sendJson(res, 200, { ok: true, id: trip.id });
});

route('POST', '/api/trips/:id/withdraw', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = findTrip(ctx.params.id);
  domain.withdrawTrip(store.state, trip, user);
  store.flush();
  sendJson(res, 200, { trip: domain.presentTrip(trip) });
});

route('POST', '/api/trips/:id/cancel', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = findTrip(ctx.params.id);
  domain.cancelTrip(store.state, trip, user);
  store.flush();
  sendJson(res, 200, { trip: domain.presentTrip(trip) });
});

/* ---- 附件 ---- */

route(
  'POST',
  '/api/trips/:id/attachments',
  async (req, res, ctx) => {
    const user = requireUser(ctx);
    const trip = findTrip(ctx.params.id);

    let rawName = String(req.headers['x-file-name'] || '');
    try {
      rawName = decodeURIComponent(rawName);
    } catch {
      /* 客户端没编码就原样使用 */
    }

    const limit = domain.ATTACHMENT_LIMITS.maxBytes;
    const buffer = await readBody(req, limit, `单个附件不能超过 ${Math.round(limit / 1024 / 1024)}MB`);

    const attachment = domain.buildAttachment(trip, user, { name: rawName, buffer });
    fs.mkdirSync(attachmentsDirFor(trip.id), { recursive: true });
    fs.writeFileSync(attachmentFilePath(trip, attachment), buffer, { mode: 0o600 });

    trip.attachments = trip.attachments || [];
    trip.attachments.push(attachment);
    trip.updatedAt = new Date().toISOString();
    store.flush();

    sendJson(res, 201, {
      attachment: domain.presentAttachment(trip, attachment),
      trip: domain.presentTrip(trip),
    });
  },
  { rawBody: true },
);

route('GET', '/api/trips/:id/attachments/:attachmentId', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = findTrip(ctx.params.id);
  if (!domain.canView(user, trip)) throw new ApiError(403, 'FORBIDDEN', '无权查看该申请的附件');

  const attachment = domain.getAttachment(trip, ctx.params.attachmentId);
  let data;
  try {
    data = fs.readFileSync(attachmentFilePath(trip, attachment));
  } catch {
    throw new ApiError(404, 'NOT_FOUND', '附件文件已丢失，请重新上传');
  }
  sendAttachment(res, attachment, data);
});

route('DELETE', '/api/trips/:id/attachments/:attachmentId', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const trip = findTrip(ctx.params.id);
  const attachment = domain.removeAttachment(trip, user, ctx.params.attachmentId);

  try {
    fs.unlinkSync(attachmentFilePath(trip, attachment));
  } catch {
    /* 文件已不存在时忽略，元数据仍然要清掉 */
  }
  store.flush();
  sendJson(res, 200, { ok: true, id: attachment.id, trip: domain.presentTrip(trip) });
});

/* ---- 导出 ---- */

route('GET', '/api/export/trips.csv', async (req, res, ctx) => {
  const user = requireUser(ctx);
  sendCsv(res, domain.buildTripCsv(store.state, user, ctx.query));
});

/* ---- 差旅助手（独立页面 /agent 的 BFF） ---- */

function agentRateLimit(user) {
  const now = Date.now();
  let record = agentChatHits.get(user.id);
  if (!record || record.resetAt <= now) {
    record = { count: 0, resetAt: now + AGENT_WINDOW };
    agentChatHits.set(user.id, record);
  }
  record.count += 1;
  if (record.count > AGENT_MAX_PER_MINUTE) {
    throw new ApiError(429, 'RATE_LIMITED', '说得有点快，歇一分钟再聊');
  }
}

route('GET', '/api/agent/v1/me', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const { threads, activeThreadId } = agent.bootstrap(user);
  sendJson(res, 200, {
    user: domain.presentUser(store.state, user),
    threads,
    activeThreadId,
    meta: {
      examples: ['下周三去上海，三天，预算三千', '我有哪些申请', '撤回上海那单'],
      maxMessageLength: 500,
    },
  });
});

route('POST', '/api/agent/v1/threads', async (req, res, ctx) => {
  const user = requireUser(ctx);
  sendJson(res, 201, agent.createThread(user));
});

route('GET', '/api/agent/v1/threads/:id', async (req, res, ctx) => {
  const user = requireUser(ctx);
  sendJson(res, 200, agent.getThread(user, ctx.params.id));
});

route('PATCH', '/api/agent/v1/threads/:id', async (req, res, ctx) => {
  const user = requireUser(ctx);
  sendJson(res, 200, agent.renameThread(user, ctx.params.id, ctx.body?.title));
});

route('DELETE', '/api/agent/v1/threads/:id', async (req, res, ctx) => {
  const user = requireUser(ctx);
  sendJson(res, 200, agent.deleteThread(user, ctx.params.id));
});

route('POST', '/api/agent/v1/threads/:id/messages', async (req, res, ctx) => {
  const user = requireUser(ctx);
  agentRateLimit(user);

  const result = agent.sendMessage({
    state: store.state,
    user,
    store,
    threadId: ctx.params.id,
    message: ctx.body?.message,
  });

  const wantsStream = String(req.headers.accept || '').includes('text/event-stream');
  if (!wantsStream) {
    sendJson(res, 200, result);
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });

  const emit = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  emit('meta', { threadId: result.threadId, title: result.title });
  for (const message of result.messages) emit('message', message);
  emit('pending', result.pendingAction);
  emit('done', { ok: true });
  res.end();
});

route('POST', '/api/agent/v1/threads/:id/confirm', async (req, res, ctx) => {
  const user = requireUser(ctx);
  const result = agent.confirm({
    state: store.state,
    user,
    store,
    threadId: ctx.params.id,
    actionId: ctx.body?.actionId,
    token: ctx.body?.token,
    patch: ctx.body?.patch,
  });
  sendJson(res, 200, result);
});

route('POST', '/api/agent/v1/threads/:id/cancel', async (req, res, ctx) => {
  const user = requireUser(ctx);
  sendJson(
    res,
    200,
    agent.cancelAction({ user, threadId: ctx.params.id, actionId: ctx.body?.actionId }),
  );
});

route('GET', '/api/agent/v1/audit', async (req, res, ctx) => {
  requireRole(ctx, ['admin']);
  sendJson(res, 200, { items: agent.listAudit(store.state, Number(ctx.query.limit) || 20) });
});

/* ---- 用户管理 ---- */

route('GET', '/api/users', async (req, res, ctx) => {
  requireRole(ctx, ['admin']);
  sendJson(res, 200, { items: domain.listUsers(store.state, ctx.query) });
});

route('POST', '/api/users', async (req, res, ctx) => {
  requireRole(ctx, ['admin']);
  const user = domain.createUser(store.state, ctx.body || {});
  store.flush();
  sendJson(res, 201, { user: domain.presentUser(store.state, user) });
});

route('PATCH', '/api/users/:id', async (req, res, ctx) => {
  const actor = requireRole(ctx, ['admin']);
  const user = domain.updateUser(store.state, actor, ctx.params.id, ctx.body || {});
  store.flush();
  sendJson(res, 200, { user: domain.presentUser(store.state, user) });
});

/* ---- 健康检查 ---- */

route('GET', '/api/health', async (req, res) => {
  sendJson(res, 200, {
    ok: true,
    version: domain.VERSION,
    users: store.state.users.length,
    trips: store.state.trips.length,
    uptimeSeconds: Math.round(process.uptime()),
  });
});

/* ------------------------------------------------------------------ */
/* 静态资源                                                            */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveStatic(res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return true;
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  res.end(fs.readFileSync(filePath));
  return true;
}

/* ------------------------------------------------------------------ */
/* 主处理                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const startedAt = Date.now();
  let pathname = '/';
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    pathname = decodeURIComponent(url.pathname);

    res.on('finish', () => {
      if (LOG_REQUESTS) {
        console.log(`${req.method} ${pathname} ${res.statusCode} ${Date.now() - startedAt}ms`);
      }
    });

    if (pathname.startsWith('/api/')) {
      const ctx = {
        user: getSessionUser(req),
        params: {},
        query: Object.fromEntries(url.searchParams.entries()),
        body: {},
      };
      // 先匹配路由，再按路由需要读取请求体：附件上传要原始字节，其余按 JSON 解析
      const candidates = [];
      for (const item of routes) {
        const match = item.regex.exec(pathname);
        if (match) candidates.push({ item, match });
      }
      if (candidates.length === 0) throw new ApiError(404, 'NOT_FOUND', '接口不存在');

      const target = candidates.find(({ item }) => item.method === req.method);
      if (!target) {
        const allowed = [...new Set(candidates.map(({ item }) => item.method))];
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', `不支持的请求方法：${req.method}（允许：${allowed.join(', ')}）`);
      }

      const { item, match } = target;
      item.keys.forEach((key, index) => {
        ctx.params[key] = match[index + 1];
      });
      if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && !item.rawBody) {
        ctx.body = await readJson(req);
      }
      await item.handler(req, res, ctx);
      return;
    }

    if (req.method !== 'GET') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    // 差旅助手独立页面（与主应用共用同一个进程与登录态）
    if (pathname === '/agent' || pathname === '/agent/') {
      if (serveStatic(res, '/agent/index.html')) return;
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Agent page not found');
      return;
    }

    if (serveStatic(res, pathname)) return;
    if (pathname !== '/' && serveStatic(res, '/index.html')) return;

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  } catch (err) {
    handleError(res, err);
  }
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  差旅通 · 企业差旅申请与审批系统 V' + domain.VERSION);
  console.log('  ─────────────────────────────────────────────');
  console.log(`  地址   http://${HOST}:${PORT}`);
  console.log(`  数据   ${DATA_FILE}`);
  console.log(`  附件   ${ATTACHMENTS_DIR}`);
  console.log('  助手   http://' + HOST + ':' + PORT + '/agent（独立页面 · 规则引擎 · 写操作需确认）');
  console.log('  演示账号（账号 / 密码）');
  console.log('    admin     / admin123     系统管理员');
  console.log('    manager   / manager123   研发部经理（审批人）');
  console.log('    manager2  / manager123   市场部经理（审批人）');
  console.log('    finance   / finance123   财务总监（只读查看全公司）');
  console.log('    zhangsan  / 123456       员工');
  console.log('    lisi      / 123456       员工');
  console.log('    wangwu    / 123456       员工');
  console.log('');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    try {
      store.flush();
    } catch {
      /* ignore */
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
