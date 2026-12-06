/* ==========================================================================
   差旅通 · 前端应用（原生 JS，无框架 / 无构建）
   ========================================================================== */

const DEMO_ACCOUNTS = [
  { username: 'zhangsan', password: '123456', name: '张三', role: '员工' },
  { username: 'manager', password: 'manager123', name: '王建国', role: '研发部经理' },
  { username: 'finance', password: 'finance123', name: '李慧', role: '财务总监' },
  { username: 'admin', password: 'admin123', name: '管理员', role: '系统管理员' },
  { username: 'manager2', password: 'manager123', name: '赵敏', role: '市场部经理' },
  { username: 'lisi', password: '123456', name: '李四', role: '员工' },
];

const ICONS = {
  grid: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  doc: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>',
  inbox: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
  list: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>',
  users: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
};

const VIEW_META = {
  dashboard: { title: '工作台', sub: '出差申请与审批概览' },
  mine: { title: '我的出差', sub: '提交与管理自己的出差申请' },
  todo: { title: '待我审批', sub: '当前流转到你手上的申请' },
  all: { title: '全部申请', sub: '按数据权限查看的申请列表' },
  users: { title: '用户管理', sub: '账号、角色与汇报关系' },
};

/** 这些状态的申请，申请人可以修改后重新提交或删除 */
const EDITABLE_STATUSES = ['withdrawn', 'returned', 'rejected'];

const state = {
  user: null,
  meta: null,
  view: 'dashboard',
  dashboard: null,
  trips: { items: [], total: 0, counts: {}, page: 1, pageSize: 10 },
  filters: { scope: 'mine', status: '', q: '', page: 1, department: '' },
  users: [],
};

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return map[ch];
  });
}

function money(value) {
  const number = Number(value) || 0;
  return `¥${number.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
}

function fmtTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function waitingText(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff) || diff < 0) return '刚刚提交';
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 1) return '刚刚提交';
  if (hours < 24) return `已等待 ${hours} 小时`;
  return `已等待 ${Math.floor(hours / 24)} 天`;
}

function statusLabel(status) {
  return state.meta?.statusLabel?.[status] || status;
}

function statusBadge(status) {
  return `<span class="badge badge-${esc(status)}">${esc(statusLabel(status))}</span>`;
}

function actionLabel(action) {
  return state.meta?.actionLabel?.[action] || action;
}

function roleLabel(role) {
  return state.meta?.roles?.[role] || role;
}

function canApproveTrip(trip) {
  return Boolean(
    trip &&
      trip.status === 'pending' &&
      trip.currentApprover &&
      trip.currentApprover.userId === state.user?.id,
  );
}

/* ---- 附件 ---- */

function attachmentLimits() {
  return state.meta?.attachments || { maxBytes: 8 * 1024 * 1024, maxPerTrip: 5, extensions: [] };
}

function fmtBytes(size) {
  const bytes = Number(size) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function extOf(name) {
  const text = String(name || '');
  return text.includes('.') ? text.slice(text.lastIndexOf('.') + 1).toLowerCase() : '';
}

function attachmentIcon(ext) {
  const key = String(ext || '').toLowerCase();
  const known = ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'docx', 'xlsx'];
  return `<span class="attach-icon ${known.includes(key) ? esc(key) : 'file'}">${esc(key.slice(0, 4).toUpperCase() || 'FILE')}</span>`;
}

function canEditAttachments(trip) {
  return Boolean(trip && trip.applicantId === state.user?.id && trip.status !== 'cancelled');
}

function attachmentRowsHtml(trip, { editable }) {
  const items = trip.attachments || [];
  if (!items.length) {
    return `<div class="attach-empty">暂无附件${editable ? '，可上传行程单、邀请函等材料' : ''}</div>`;
  }
  return `<div class="attach-list">${items
    .map(
      (att) => `
      <div class="attach-row">
        ${attachmentIcon(att.ext)}
        <div class="attach-main">
          <a class="attach-name" href="${esc(att.url)}" download="${esc(att.name)}" title="下载 ${esc(att.name)}">${esc(att.name)}</a>
          <div class="attach-sub">${esc(fmtBytes(att.size))} · ${esc(att.uploadedByName)} 上传于 ${esc(fmtTime(att.uploadedAt))}</div>
        </div>
        ${
          editable
            ? `<button class="icon-btn" data-action="delete-attachment" data-id="${esc(trip.id)}" data-attachment="${esc(att.id)}" type="button" aria-label="删除附件" title="删除附件">✕</button>`
            : ''
        }
      </div>`,
    )
    .join('')}</div>`;
}

const FILE_ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx';

function filePickLabel(text, inputId) {
  return `<label class="btn btn-sm file-pick">${esc(text)}<input type="file" id="${inputId}" multiple hidden accept="${FILE_ACCEPT}" /></label>`;
}

/** 客户端预校验，减少无效上传（服务端仍然完整校验） */
function pickAttachments(files, currentCount) {
  const limits = attachmentLimits();
  const allowed = new Set((limits.extensions || []).map((item) => String(item).toLowerCase()));
  const accepted = [];
  const errors = [];
  let remaining = Math.max(0, (limits.maxPerTrip || 5) - currentCount);

  for (const file of files) {
    const ext = extOf(file.name);
    if (allowed.size && !allowed.has(ext)) {
      errors.push(`${file.name}：不支持的文件类型`);
      continue;
    }
    if (file.size === 0) {
      errors.push(`${file.name}：文件内容为空`);
      continue;
    }
    if (file.size > limits.maxBytes) {
      errors.push(`${file.name}：超过 ${Math.round(limits.maxBytes / 1024 / 1024)}MB`);
      continue;
    }
    if (remaining <= 0) {
      errors.push(`每条申请最多 ${limits.maxPerTrip} 个附件，多余的已忽略`);
      break;
    }
    accepted.push(file);
    remaining -= 1;
  }
  return { accepted, errors };
}

function uploadAttachment(tripId, file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/trips/${tripId}/attachments`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.addEventListener('load', () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data?.error?.message || `上传失败（${xhr.status}）`));
    });
    xhr.addEventListener('error', () => reject(new Error('网络异常，上传失败')));
    xhr.send(file);
  });
}

async function deleteAttachment(tripId, attachmentId) {
  const { trip } = await api(`/api/trips/${tripId}/attachments/${attachmentId}`, { method: 'DELETE' });
  toast('已删除该附件', 'success');
  renderTripModal(trip);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
    body: options.body ? JSON.stringify(options.body) : undefined,
    credentials: 'same-origin',
  });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    if (response.status === 401 && state.user && path !== '/api/auth/login') {
      state.user = null;
      showLogin();
    }
    const error = new Error(data?.error?.message || `请求失败（${response.status}）`);
    error.status = response.status;
    error.details = data?.error?.details || [];
    throw error;
  }
  return data;
}

function toast(message, type = 'info') {
  const root = $('#toast-root');
  const element = document.createElement('div');
  element.className = `toast toast-${type}`;
  element.textContent = message;
  root.appendChild(element);
  setTimeout(() => {
    element.style.transition = 'opacity .2s ease';
    element.style.opacity = '0';
    setTimeout(() => element.remove(), 220);
  }, 3200);
}

/* ------------------------------------------------------------------ */
/* 弹窗                                                                */
/* ------------------------------------------------------------------ */

function openModal(html, options = {}) {
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal ${options.narrow ? 'narrow' : ''}" role="dialog" aria-modal="true">
        ${html}
      </div>
    </div>`;
  document.body.classList.add('modal-open');
  if (typeof options.onMount === 'function') options.onMount(root);
}

function closeModal() {
  $('#modal-root').innerHTML = '';
  document.body.classList.remove('modal-open');
}

function confirmModal({ title, message, confirmLabel = '确认', danger = false, onConfirm }) {
  openModal(
    `
    <div class="modal-head">
      <h2>${esc(title)}</h2>
      <button class="icon-btn" data-action="close-modal" aria-label="关闭" type="button">✕</button>
    </div>
    <p class="muted">${esc(message)}</p>
    <div class="modal-actions">
      <button class="btn" data-action="close-modal" type="button">取消</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="confirm-ok" type="button">${esc(confirmLabel)}</button>
    </div>
  `,
    {
      narrow: true,
      onMount(root) {
        $('#confirm-ok', root).addEventListener('click', onConfirm);
      },
    },
  );
}

/* ------------------------------------------------------------------ */
/* 登录                                                                */
/* ------------------------------------------------------------------ */

function renderDemoAccounts() {
  const box = $('#demo-accounts');
  if (box.childElementCount > 0) return;
  box.innerHTML = DEMO_ACCOUNTS.map(
    (account) => `
      <button class="demo-item" type="button" data-action="fill-demo" data-username="${esc(account.username)}" data-password="${esc(account.password)}">
        <strong>${esc(account.name)} · ${esc(account.role)}</strong>
        <span>${esc(account.username)} / ${esc(account.password)}</span>
      </button>`,
  ).join('');
}

function showLogin() {
  state.user = null;
  $('#app-view').hidden = true;
  $('#login-view').hidden = false;
  renderDemoAccounts();
  const input = $('#login-username');
  if (input) input.focus();
}

async function enterApp(user) {
  state.user = user;
  state.meta = await api('/api/meta');
  state.filters = { scope: 'mine', status: '', q: '', page: 1, department: '' };

  $('#login-view').hidden = true;
  $('#app-view').hidden = false;
  $('#me-name').textContent = user.name;
  $('#me-avatar').textContent = String(user.name).slice(0, 1);
  $('#me-role').textContent = `${user.department} · ${roleLabel(user.role)}`;

  renderNav();
  await setView('dashboard');
}

/* ------------------------------------------------------------------ */
/* 导航与骨架                                                          */
/* ------------------------------------------------------------------ */

function navItems() {
  const role = state.user.role;
  const items = [
    { view: 'dashboard', label: '工作台', icon: 'grid' },
    { view: 'mine', label: '我的出差', icon: 'doc' },
  ];
  if (['manager', 'admin'].includes(role)) {
    items.push({ view: 'todo', label: '待我审批', icon: 'inbox', badge: state.dashboard?.pendingForMe || 0 });
  }
  if (['manager', 'finance', 'admin'].includes(role)) {
    items.push({ view: 'all', label: '全部申请', icon: 'list' });
  }
  if (role === 'admin') items.push({ view: 'users', label: '用户管理', icon: 'users' });
  return items;
}

function renderNav() {
  if (!state.user) return;
  $('#nav').innerHTML = navItems()
    .map(
      (item) => `
      <button class="nav-item ${state.view === item.view ? 'active' : ''}" data-action="nav" data-view="${item.view}" type="button">
        ${ICONS[item.icon] || ''}
        <span>${esc(item.label)}</span>
        ${item.badge ? `<span class="nav-badge">${item.badge}</span>` : ''}
      </button>`,
    )
    .join('');
}

async function setView(view) {
  state.view = view;
  state.filters.page = 1;
  state.filters.status = '';
  state.filters.q = '';
  state.filters.department = '';

  const meta = VIEW_META[view] || VIEW_META.dashboard;
  $('#page-title').textContent = meta.title;
  $('#page-sub').textContent = meta.sub;
  $('#topbar-actions').innerHTML =
    view === 'mine'
      ? '<button class="btn btn-primary" data-action="new-trip" type="button">+ 新建出差申请</button>'
      : '';
  renderNav();

  if (view === 'dashboard') {
    await loadDashboard();
    renderDashboard();
    renderNav();
    return;
  }
  if (view === 'users') {
    await loadUsers();
    renderUsers();
    return;
  }

  state.filters.scope = view;
  await loadTrips();
  renderTrips();
  renderNav();
}

async function refresh() {
  await loadDashboard();
  renderNav();
  if (state.view === 'dashboard') {
    renderDashboard();
    return;
  }
  if (state.view === 'users') {
    await loadUsers();
    renderUsers();
    return;
  }
  await loadTrips();
  renderTrips();
}

async function loadDashboard() {
  state.dashboard = await api('/api/dashboard');
}

async function loadTrips() {
  const { scope, status, q, page, department } = state.filters;
  const params = new URLSearchParams({ scope, page: String(page), pageSize: '10' });
  if (status) params.set('status', status);
  if (q) params.set('q', q);
  if (department) params.set('department', department);
  state.trips = await api(`/api/trips?${params.toString()}`);
}

async function loadUsers() {
  const data = await api('/api/users');
  state.users = data.items || [];
}

/* ------------------------------------------------------------------ */
/* 工作台                                                              */
/* ------------------------------------------------------------------ */

function renderDashboard() {
  const dashboard = state.dashboard;
  const content = $('#content');
  if (!dashboard) {
    content.innerHTML = '<div class="skeleton"></div>';
    return;
  }

  const orgLabel = dashboard.org.scopeLabel;
  const role = state.user.role;
  const isApprover = ['manager', 'admin'].includes(role);
  const isViewer = role === 'finance';
  const myCounts = dashboard.myCounts;

  const stats = isApprover
    ? [
        {
          label: '我的申请',
          value: dashboard.myTotal,
          hint: `待审批 ${myCounts.pending} · 已通过 ${myCounts.approved}`,
          tone: '',
        },
        {
          label: '待我审批',
          value: dashboard.pendingForMe,
          hint: dashboard.pendingForMe ? '点击下方快捷处理' : '暂无待办，全部处理完了',
          tone: dashboard.pendingForMe ? 'tone-amber' : 'tone-slate',
        },
        {
          label: `${orgLabel}已通过`,
          value: dashboard.org.counts.approved,
          hint: `预算合计 ${money(dashboard.org.approvedAmount)}`,
          tone: 'tone-green',
        },
        {
          label: `${orgLabel}申请总数`,
          value: dashboard.org.total,
          hint: `待审批 ${dashboard.org.counts.pending} · 退回 ${dashboard.org.counts.returned} · 驳回 ${dashboard.org.counts.rejected}`,
          tone: 'tone-slate',
        },
      ]
    : isViewer
      ? [
          {
            label: '我的申请',
            value: dashboard.myTotal,
            hint: `待审批 ${myCounts.pending} · 已通过 ${myCounts.approved}`,
            tone: '',
          },
          {
            label: '全公司待审批',
            value: dashboard.org.counts.pending,
            hint: '等待各部门经理处理',
            tone: dashboard.org.counts.pending ? 'tone-amber' : 'tone-slate',
          },
          {
            label: '全公司已通过',
            value: dashboard.org.counts.approved,
            hint: `预算合计 ${money(dashboard.org.approvedAmount)}`,
            tone: 'tone-green',
          },
          {
            label: '申请总数',
            value: dashboard.org.total,
            hint: `退回 ${dashboard.org.counts.returned} · 驳回 ${dashboard.org.counts.rejected}`,
            tone: 'tone-slate',
          },
        ]
      : [
          {
            label: '我的申请',
            value: dashboard.myTotal,
            hint: `待审批 ${myCounts.pending} · 已通过 ${myCounts.approved}`,
            tone: '',
          },
          {
            label: '待审批',
            value: myCounts.pending,
            hint: myCounts.pending ? '等待上级处理，可撤回' : '暂无待审批的申请',
            tone: myCounts.pending ? 'tone-amber' : 'tone-slate',
          },
          {
            label: '已通过',
            value: myCounts.approved,
            hint: `预算合计 ${money(dashboard.myApprovedAmount || 0)}`,
            tone: 'tone-green',
          },
          {
            label: '已退回 / 已驳回',
            value: (myCounts.returned || 0) + (myCounts.rejected || 0),
            hint: `已撤回 ${myCounts.withdrawn || 0} · 已取消 ${myCounts.cancelled || 0}`,
            tone: 'tone-slate',
          },
        ];

  const pendingRow = (trip) => `
    <div class="list-row" data-action="open-trip" data-id="${esc(trip.id)}">
      <div>
        <div class="list-main">${esc(trip.applicantName ? `${trip.applicantName} · ` : '')}${esc(trip.destination)} · ${esc(trip.days)} 天</div>
        <div class="list-sub">${esc(trip.startDate)} ~ ${esc(trip.endDate)} · ${money(trip.budget)} · ${waitingText(trip.createdAt)}</div>
      </div>
      <div class="list-right"><span class="badge badge-pending">审批中</span></div>
    </div>`;

  const todoRows = dashboard.todoTop?.length
    ? dashboard.todoTop.map(todoRow).join('')
    : '<div class="empty">暂无待办，喝口水吧</div>';

  const pendingRows = dashboard.pendingMine?.length
    ? dashboard.pendingMine.map(pendingRow).join('')
    : '<div class="empty">没有待审批的申请</div>';

  const scopePendingRows = dashboard.pendingScope?.length
    ? dashboard.pendingScope.map(pendingRow).join('')
    : '<div class="empty">全公司暂无待审批的申请</div>';

  const leftCard = isApprover
    ? { title: '待我审批', rows: todoRows, view: 'todo', actionLabel: '查看全部' }
    : isViewer
      ? { title: '全公司待审批', rows: scopePendingRows, view: 'all', actionLabel: '查看全部' }
      : { title: '待审批的申请', rows: pendingRows, view: 'mine', actionLabel: '查看全部' };

  const upcomingRows = dashboard.upcoming.length
    ? dashboard.upcoming
        .map(
          (trip) => `
        <div class="list-row" data-action="open-trip" data-id="${esc(trip.id)}">
          <div>
            <div class="list-main">${esc(trip.destination)} · ${esc(trip.days)} 天</div>
            <div class="list-sub">${esc(trip.startDate)} 出发 · ${esc(trip.transport)} · ${money(trip.budget)}</div>
          </div>
          <div class="list-right"><span class="badge badge-approved">已通过</span></div>
        </div>`,
        )
        .join('')
    : '<div class="empty">暂时没有已通过、待出行的行程</div>';

  const recentRows = dashboard.recent.length
    ? dashboard.recent
        .map(
          (trip) => `
        <div class="list-row" data-action="open-trip" data-id="${esc(trip.id)}">
          <div>
            <div class="list-main">${esc(trip.destination)} · ${esc(trip.days)} 天</div>
            <div class="list-sub">${esc(trip.id)} · ${esc(trip.startDate)} ~ ${esc(trip.endDate)}</div>
          </div>
          <div class="list-right">${statusBadge(trip.status)}</div>
        </div>`,
        )
        .join('')
    : '<div class="empty">还没有提交过出差申请</div>';

  content.innerHTML = `
    <div class="stat-grid">
      ${stats
        .map(
          (stat) => `
        <div class="stat-card ${stat.tone}">
          <div class="stat-label">${esc(stat.label)}</div>
          <div class="stat-value">${esc(stat.value)}</div>
          <div class="stat-hint">${esc(stat.hint)}</div>
        </div>`,
        )
        .join('')}
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <h3>${esc(leftCard.title)}</h3>
          <button class="btn btn-sm btn-ghost" data-action="nav" data-view="${esc(leftCard.view)}" type="button">${esc(leftCard.actionLabel)}</button>
        </div>
        <div class="card-body tight">${leftCard.rows}</div>
      </div>
      <div class="card">
        <div class="card-head">
          <h3>即将出行</h3>
          <span class="muted small">已通过的行程</span>
        </div>
        <div class="card-body tight">${upcomingRows}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h3>我的最近申请</h3>
        <button class="btn btn-sm btn-ghost" data-action="nav" data-view="mine" type="button">全部申请</button>
      </div>
      <div class="card-body tight">${recentRows}</div>
    </div>
  `;
}

function todoRow(trip) {
  return `
    <div class="list-row" data-action="open-trip" data-id="${esc(trip.id)}">
      <div>
        <div class="list-main">${esc(trip.applicantName)} · ${esc(trip.destination)}</div>
        <div class="list-sub">${esc(trip.startDate)} ~ ${esc(trip.endDate)} · ${money(trip.budget)} · ${waitingText(trip.createdAt)}</div>
      </div>
      <div class="list-right">
        <button class="btn btn-sm btn-primary" data-action="open-trip" data-id="${esc(trip.id)}" type="button">去审批</button>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* 申请列表                                                            */
/* ------------------------------------------------------------------ */

function renderTrips() {
  const content = $('#content');
  const { items, total, counts, page, pageSize } = state.trips;
  const scope = state.filters.scope;
  const showApplicant = scope !== 'mine';
  const showApprover = scope !== 'todo';

  const totalCount = Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
  const tabs = [
    { key: '', label: '全部', count: totalCount },
    { key: 'pending', label: '待审批', count: counts.pending || 0 },
    { key: 'approved', label: '已通过', count: counts.approved || 0 },
    { key: 'returned', label: '已退回', count: counts.returned || 0 },
    { key: 'rejected', label: '已驳回', count: counts.rejected || 0 },
    { key: 'withdrawn', label: '已撤回', count: counts.withdrawn || 0 },
    { key: 'cancelled', label: '已取消', count: counts.cancelled || 0 },
  ];

  const departmentFilter =
    scope === 'all' && ['admin', 'finance'].includes(state.user.role)
      ? `<select id="dept-filter" style="width:140px;height:34px">
           <option value="">全部部门</option>
           ${(state.meta?.departments || [])
             .map(
               (dept) =>
                 `<option value="${esc(dept)}" ${state.filters.department === dept ? 'selected' : ''}>${esc(dept)}</option>`,
             )
             .join('')}
         </select>`
      : '';

  const columnCount = 6 + (showApplicant ? 1 : 0) + (showApprover ? 1 : 0);
  const rows = items.length
    ? items.map((trip) => tripRow(trip, { showApplicant, showApprover, scope })).join('')
    : `<tr><td colspan="${columnCount}"><div class="empty">没有符合条件的申请</div></td></tr>`;

  content.innerHTML = `
    <div class="card">
      <div class="toolbar">
        <div class="tabs">
          ${tabs
            .map(
              (tab) => `
            <button class="tab ${state.filters.status === tab.key ? 'active' : ''}" data-action="filter-status" data-status="${tab.key}" type="button">
              ${esc(tab.label)}<span class="tab-count">${esc(tab.count)}</span>
            </button>`,
            )
            .join('')}
        </div>
        <div class="search-box">
          ${departmentFilter}
          <input id="trip-search" type="text" placeholder="搜索单号 / 目的地 / 事由" value="${esc(state.filters.q)}" />
          <button class="btn btn-sm" data-action="search-trips" type="button">搜索</button>
          <button class="btn btn-sm btn-ghost" data-action="export-csv" type="button" title="导出当前筛选结果（CSV，Excel 可直接打开）">导出 CSV</button>
        </div>
      </div>

      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>单号</th>
              <th>目的地</th>
              ${showApplicant ? '<th>申请人</th>' : ''}
              <th>出差日期</th>
              <th>天数</th>
              <th>预算</th>
              <th>状态</th>
              ${showApprover ? '<th>当前审批</th>' : ''}
              <th class="actions">操作</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>

      ${paginationHtml(total, page, pageSize)}
    </div>
  `;

  const searchInput = $('#trip-search');
  if (searchInput) {
    searchInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      state.filters.q = searchInput.value.trim();
      state.filters.page = 1;
      loadTrips().then(renderTrips).catch((err) => toast(err.message, 'error'));
    });
  }

  const deptFilter = $('#dept-filter');
  if (deptFilter) {
    deptFilter.addEventListener('change', () => {
      state.filters.department = deptFilter.value;
      state.filters.page = 1;
      loadTrips().then(renderTrips).catch((err) => toast(err.message, 'error'));
    });
  }
}

function tripRow(trip, options) {
  const { showApplicant, showApprover, scope } = options;
  const me = state.user;
  const isMine = trip.applicantId === me.id;

  const buttons = [];
  if (scope === 'todo' && canApproveTrip(trip)) {
    buttons.push(`<button class="btn btn-sm btn-primary" data-action="approve" data-id="${esc(trip.id)}" type="button">通过</button>`);
    buttons.push(`<button class="btn btn-sm btn-danger" data-action="reject" data-id="${esc(trip.id)}" type="button">驳回</button>`);
  }
  if (isMine && EDITABLE_STATUSES.includes(trip.status)) {
    buttons.push(`<button class="btn btn-sm btn-primary" data-action="edit-trip" data-id="${esc(trip.id)}" type="button">修改重提</button>`);
  }
  buttons.push(`<button class="btn btn-sm" data-action="open-trip" data-id="${esc(trip.id)}" type="button">查看</button>`);
  if (isMine && trip.status === 'pending') {
    buttons.push(`<button class="btn btn-sm btn-ghost" data-action="withdraw" data-id="${esc(trip.id)}" type="button">撤回</button>`);
  }
  if (isMine && trip.status === 'approved' && trip.startDate >= (state.meta?.today || '')) {
    buttons.push(`<button class="btn btn-sm btn-ghost" data-action="cancel" data-id="${esc(trip.id)}" type="button">取消</button>`);
  }

  const approver = trip.currentApprover
    ? `${esc(trip.currentApprover.label)}<br /><span class="muted small">${esc(trip.currentApprover.userName)}</span>`
    : '<span class="muted">—</span>';

  return `
    <tr data-action="open-trip" data-id="${esc(trip.id)}">
      <td><span class="trip-id">${esc(trip.id)}</span></td>
      <td class="trip-dest">${esc(trip.destination)}<span>${esc(trip.transport)}</span></td>
      ${showApplicant ? `<td>${esc(trip.applicantName)}<br /><span class="muted small">${esc(trip.department)}</span></td>` : ''}
      <td>${esc(trip.startDate)}<br /><span class="muted small">至 ${esc(trip.endDate)}</span></td>
      <td>${esc(trip.days)} 天</td>
      <td class="money">${money(trip.budget)}</td>
      <td>${statusBadge(trip.status)}</td>
      ${showApprover ? `<td>${approver}</td>` : ''}
      <td class="actions"><div class="row-actions">${buttons.join('')}</div></td>
    </tr>`;
}

function paginationHtml(total, page, pageSize) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0) return '';
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);

  const windowStart = Math.max(1, Math.min(page - 2, pages - 4));
  const windowEnd = Math.min(pages, windowStart + 4);
  const pageButtons = [];
  for (let p = windowStart; p <= windowEnd; p += 1) {
    pageButtons.push(
      `<button class="page-btn ${p === page ? 'active' : ''}" data-action="trip-page" data-page="${p}" type="button">${p}</button>`,
    );
  }

  return `
    <div class="pagination">
      <span>共 ${total} 条，当前 ${start}-${end}</span>
      <div class="pages">
        <button class="page-btn" data-action="trip-page" data-page="${page - 1}" type="button" ${page <= 1 ? 'disabled' : ''}>上一页</button>
        ${pageButtons.join('')}
        <button class="page-btn" data-action="trip-page" data-page="${page + 1}" type="button" ${page >= pages ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* 申请详情                                                            */
/* ------------------------------------------------------------------ */

function buildTimeline(trip) {
  const clsByAction = {
    submit: 'done',
    approve: 'done',
    resubmit: 'done',
    reject: 'rejected',
    return: 'returned',
    withdraw: 'stopped',
    cancel: 'stopped',
    delete: 'stopped',
  };

  const items = (trip.history || [])
    .filter((record) => record.action !== 'delete')
    .map((record) => {
      let title;
      if (record.action === 'submit') title = `提交申请 · ${record.actorName}`;
      else if (record.action === 'resubmit') title = `修改后重新提交 · ${record.actorName}`;
      else title = `${actionLabel(record.action)} · ${record.actorName}`;
      const autoComment = record.action === 'submit' || record.action === 'resubmit';
      return {
        cls: clsByAction[record.action] || '',
        title,
        meta: fmtTime(record.at),
        comment: autoComment ? '' : record.comment || '',
      };
    });

  if (trip.status === 'pending' && trip.currentApprover) {
    items.push({
      cls: 'current',
      title: `${trip.currentApprover.label} · ${trip.currentApprover.userName}`,
      meta: '审批中',
      comment: '',
    });
  }

  return items;
}

function renderTripModal(trip) {
  const me = state.user;
  const isMine = trip.applicantId === me.id;
  const canApprove = canApproveTrip(trip);
  const canWithdraw = isMine && trip.status === 'pending';
  const canCancel = isMine && trip.status === 'approved' && trip.startDate >= (state.meta?.today || '');
  const canEdit = isMine && EDITABLE_STATUSES.includes(trip.status);
  const canEditAttach = canEditAttachments(trip);
  const attachCount = (trip.attachments || []).length;
  const attachMax = attachmentLimits().maxPerTrip || 5;

  const itinerary = trip.itinerary || [];
  const itineraryHtml = itinerary.length
    ? `<table class="table" style="min-width:0">
         <thead><tr><th>日期</th><th>城市</th><th>安排</th></tr></thead>
         <tbody>${itinerary
           .map(
             (row) =>
               `<tr><td>${esc(row.date || '—')}</td><td>${esc(row.city || '—')}</td><td>${esc(row.plan || '—')}</td></tr>`,
           )
           .join('')}</tbody>
       </table>`
    : '<p class="muted small">未填写行程安排</p>';

  const timelineHtml = buildTimeline(trip)
    .map(
      (item) => `
      <li class="timeline-item ${item.cls}">
        <div class="timeline-title">${esc(item.title)}</div>
        <div class="timeline-meta">${esc(item.meta)}</div>
        ${item.comment ? `<div class="timeline-comment">${esc(item.comment)}</div>` : ''}
      </li>`,
    )
    .join('');

  const actions = [];
  if (canApprove) {
    actions.push(`<button class="btn" data-action="return" data-id="${esc(trip.id)}" type="button">退回修改</button>`);
    actions.push(`<button class="btn btn-danger" data-action="reject" data-id="${esc(trip.id)}" type="button">驳回</button>`);
    actions.push(`<button class="btn btn-primary" data-action="approve" data-id="${esc(trip.id)}" type="button">通过</button>`);
  }
  if (canEdit) {
    actions.push(`<button class="btn btn-primary" data-action="edit-trip" data-id="${esc(trip.id)}" type="button">修改并重新提交</button>`);
    actions.push(`<button class="btn btn-ghost" data-action="delete-trip" data-id="${esc(trip.id)}" type="button">删除</button>`);
  }
  if (canWithdraw) {
    actions.push(`<button class="btn" data-action="withdraw" data-id="${esc(trip.id)}" type="button">撤回申请</button>`);
  }
  if (canCancel) {
    actions.push(`<button class="btn" data-action="cancel" data-id="${esc(trip.id)}" type="button">取消行程</button>`);
  }
  actions.push(`<button class="btn btn-ghost" data-action="close-modal" type="button">关闭</button>`);

  openModal(
    `
    <div class="modal-head">
      <div>
        <h2>${esc(trip.destination)} 出差申请</h2>
        <p class="modal-sub"><span class="trip-id">${esc(trip.id)}</span> · 提交于 ${esc(fmtTime(trip.createdAt))}</p>
      </div>
      <div style="display:flex;align-items:center;gap:8px">
        ${statusBadge(trip.status)}
        <button class="icon-btn" data-action="close-modal" aria-label="关闭" type="button">✕</button>
      </div>
    </div>

    <div class="detail-grid">
      <div class="detail-item"><div class="k">申请人</div><div class="v">${esc(trip.applicantName)} · ${esc(trip.department)}</div></div>
      <div class="detail-item"><div class="k">交通方式</div><div class="v">${esc(trip.transport)}</div></div>
      <div class="detail-item"><div class="k">出差日期</div><div class="v">${esc(trip.startDate)} ~ ${esc(trip.endDate)}（${esc(trip.days)} 天）</div></div>
      <div class="detail-item"><div class="k">费用预算</div><div class="v money">${money(trip.budget)}</div></div>
      <div class="detail-item"><div class="k">随行人员</div><div class="v">${esc(trip.companions || '无')}</div></div>
      <div class="detail-item"><div class="k">当前节点</div><div class="v">${
        trip.currentApprover
          ? `${esc(trip.currentApprover.label)} · ${esc(trip.currentApprover.userName)}`
          : esc(statusLabel(trip.status))
      }</div></div>
      <div class="detail-item wide"><div class="k">出差事由</div><div class="v" style="font-weight:400">${esc(trip.purpose)}</div></div>
    </div>

    <div class="detail-section">
      <h3>行程安排</h3>
      ${itineraryHtml}
    </div>

    <div class="detail-section">
      <div class="section-head">
        <h3>附件 <span class="muted small">（${attachCount}/${attachMax}）</span></h3>
        ${canEditAttach && attachCount < attachMax ? filePickLabel('+ 上传附件', 'detail-file-input') : ''}
      </div>
      ${attachmentRowsHtml(trip, { editable: canEditAttach })}
      ${
        canEditAttach && attachCount >= attachMax
          ? '<p class="hint">已达附件数量上限，删除后可重新上传。</p>'
          : ''
      }
      <p class="hint" id="detail-upload-hint" hidden></p>
    </div>

    <div class="detail-section">
      <h3>审批流程</h3>
      <ul class="timeline">${timelineHtml}</ul>
    </div>

    <div class="modal-actions">${actions.join('')}</div>
  `,
    {
      onMount(root) {
        const input = $('#detail-file-input', root);
        if (!input) return;
        input.addEventListener('change', async () => {
          const files = Array.from(input.files || []);
          input.value = '';
          if (!files.length) return;

          const { accepted, errors } = pickAttachments(files, attachCount);
          if (errors.length) toast(errors[0], 'error');
          if (!accepted.length) return;

          const hint = $('#detail-upload-hint', root);
          let done = 0;
          const failures = [];
          for (const file of accepted) {
            if (hint) {
              hint.hidden = false;
              hint.textContent = `正在上传 ${done + 1}/${accepted.length}：${file.name}`;
            }
            try {
              await uploadAttachment(trip.id, file);
              done += 1;
            } catch (err) {
              failures.push(`${file.name}：${err.message}`);
            }
          }

          if (failures.length) toast(failures[0], 'error');
          if (done > 0) toast(`已上传 ${done} 个附件`, 'success');

          const { trip: fresh } = await api(`/api/trips/${trip.id}`);
          renderTripModal(fresh);
        });
      },
    },
  );
}

async function openTrip(id) {
  const { trip } = await api(`/api/trips/${id}`);
  renderTripModal(trip);
}

/* ------------------------------------------------------------------ */
/* 审批 / 撤回 / 取消                                                  */
/* ------------------------------------------------------------------ */

const DECISION_META = {
  approve: {
    title: '通过申请',
    required: false,
    placeholder: '可填写补充说明（选填）',
    confirmLabel: '确认通过',
    buttonClass: 'btn-primary',
    successText: '已通过该申请',
    requiredError: '',
  },
  return: {
    title: '退回修改',
    required: true,
    placeholder: '请说明需要修改的内容，至少 2 个字，例如「请补充客户拜访计划」',
    confirmLabel: '确认退回',
    buttonClass: '',
    successText: '已退回，申请人可修改后重新提交',
    requiredError: '退回必须填写意见（至少 2 个字）',
  },
  reject: {
    title: '驳回申请',
    required: true,
    placeholder: '请说明驳回原因，至少 2 个字',
    confirmLabel: '确认驳回',
    buttonClass: 'btn-danger',
    successText: '已驳回该申请',
    requiredError: '驳回必须填写意见（至少 2 个字）',
  },
};

function openDecisionModal(trip, decision) {
  const meta = DECISION_META[decision];
  openModal(
    `
    <div class="modal-head">
      <h2>${esc(meta.title)}</h2>
      <button class="icon-btn" data-action="close-modal" aria-label="关闭" type="button">✕</button>
    </div>
    <p class="modal-sub">${esc(trip.applicantName)} · ${esc(trip.destination)} · ${esc(trip.startDate)} ~ ${esc(trip.endDate)} · ${money(trip.budget)}</p>
    <label class="field">
      <span>审批意见 ${meta.required ? '<em>*</em>' : '<span class="muted small">（选填）</span>'}</span>
      <textarea id="decision-comment" rows="3" maxlength="300" placeholder="${esc(meta.placeholder)}"></textarea>
    </label>
    <p class="form-error" id="decision-error" hidden></p>
    <div class="modal-actions">
      <button class="btn" data-action="close-modal" type="button">取消</button>
      <button class="btn ${meta.buttonClass}" id="decision-confirm" type="button">${esc(meta.confirmLabel)}</button>
    </div>
  `,
    {
      narrow: true,
      onMount(root) {
        const input = $('#decision-comment', root);
        const error = $('#decision-error', root);
        input.focus();
        $('#decision-confirm', root).addEventListener('click', async () => {
          const comment = input.value.trim();
          if (meta.required && comment.length < 2) {
            error.textContent = meta.requiredError;
            error.hidden = false;
            input.focus();
            return;
          }
          const button = $('#decision-confirm', root);
          button.disabled = true;
          button.textContent = '处理中…';
          try {
            await api(`/api/trips/${trip.id}/${decision}`, { method: 'POST', body: { comment } });
            closeModal();
            toast(meta.successText, 'success');
            await refresh();
          } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
            button.disabled = false;
            button.textContent = meta.confirmLabel;
          }
        });
      },
    },
  );
}

async function approveById(id) {
  const { trip } = await api(`/api/trips/${id}`);
  openDecisionModal(trip, 'approve');
}

async function rejectById(id) {
  const { trip } = await api(`/api/trips/${id}`);
  openDecisionModal(trip, 'reject');
}

async function returnById(id) {
  const { trip } = await api(`/api/trips/${id}`);
  openDecisionModal(trip, 'return');
}

function withdrawById(id) {
  confirmModal({
    title: '撤回申请',
    message: '撤回后审批人不再看到它，你可以修改后重新提交，也可以直接删除。',
    confirmLabel: '确认撤回',
    onConfirm: async () => {
      try {
        await api(`/api/trips/${id}/withdraw`, { method: 'POST', body: {} });
        closeModal();
        toast('已撤回，可修改后重新提交', 'success');
        await refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },
  });
}

function cancelById(id) {
  confirmModal({
    title: '取消行程',
    message: '确认取消这次已通过的出差行程吗？取消后不可恢复。',
    confirmLabel: '确认取消',
    danger: true,
    onConfirm: async () => {
      try {
        await api(`/api/trips/${id}/cancel`, { method: 'POST', body: {} });
        closeModal();
        toast('已取消行程', 'success');
        await refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },
  });
}

function deleteTripById(id) {
  confirmModal({
    title: '删除申请',
    message: '删除后该申请不再出现在列表中（后台仍保留记录用于审计）。确定删除吗？',
    confirmLabel: '确认删除',
    danger: true,
    onConfirm: async () => {
      try {
        await api(`/api/trips/${id}`, { method: 'DELETE' });
        closeModal();
        toast('已删除该申请', 'success');
        await refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },
  });
}

async function editTripById(id) {
  const { trip } = await api(`/api/trips/${id}`);
  openTripFormModal(trip);
}

/* ------------------------------------------------------------------ */
/* 新建申请                                                            */
/* ------------------------------------------------------------------ */

function itineraryRowHtml(row = {}) {
  return `
    <div class="itinerary-row">
      <input type="date" data-name="date" value="${esc(row.date || '')}" aria-label="日期" />
      <input type="text" data-name="city" placeholder="城市" value="${esc(row.city || '')}" aria-label="城市" />
      <input type="text" data-name="plan" placeholder="当天安排" value="${esc(row.plan || '')}" aria-label="安排" maxlength="200" />
      <button class="icon-btn" data-action="remove-row" type="button" aria-label="删除该行">✕</button>
    </div>`;
}

function openTripFormModal(existing = null) {
  const today = state.meta?.today || '';
  const maxRows = state.meta?.maxItineraryRows || 10;
  const trip = existing;
  const isEdit = Boolean(trip);
  const managerName = state.user?.managerName || '管理员';
  const initialRows = trip?.itinerary?.length ? trip.itinerary : [{}];
  const attachMax = attachmentLimits().maxPerTrip;
  const existingAttachments = (trip?.attachments || []).length;

  openModal(
    `
    <form id="trip-form" novalidate>
      <div class="modal-head">
        <div>
          <h2>${isEdit ? '修改并重新提交' : '新建出差申请'}</h2>
          <p class="modal-sub">${
            isEdit
              ? `修改后该申请将重新进入审批流程，此前的审批记录会完整保留`
              : '提交后由直属上级审批，审批通过前可撤回或修改'
          }</p>
        </div>
        <button class="icon-btn" data-action="close-modal" aria-label="关闭" type="button">✕</button>
      </div>

      <div class="form-section">
        <h3>出差信息</h3>
        <div class="grid-2col">
          <label class="field">
            <span>目的地 <em>*</em></span>
            <input type="text" name="destination" maxlength="40" placeholder="如 上海" value="${esc(trip?.destination || '')}" required />
          </label>
          <label class="field">
            <span>交通方式 <em>*</em></span>
            <select name="transport" required>
              ${(state.meta?.transports || [])
                .map(
                  (item) =>
                    `<option value="${esc(item)}" ${trip?.transport === item ? 'selected' : ''}>${esc(item)}</option>`,
                )
                .join('')}
            </select>
          </label>
          <label class="field">
            <span>开始日期 <em>*</em></span>
            <input type="date" name="startDate" min="${today}" value="${esc(trip?.startDate || '')}" required />
          </label>
          <label class="field">
            <span>结束日期 <em>*</em></span>
            <input type="date" name="endDate" min="${today}" value="${esc(trip?.endDate || '')}" required />
          </label>
          <label class="field span-2">
            <span>随行人员 <span class="muted small">（选填）</span></span>
            <input type="text" name="companions" maxlength="100" placeholder="多人用顿号分隔，如 李四、王五" value="${esc(trip?.companions || '')}" />
          </label>
        </div>
        <div class="days-hint" id="days-hint">选择起止日期后自动计算天数</div>
      </div>

      <div class="form-section">
        <h3>出差事由 <em>*</em></h3>
        <textarea name="purpose" rows="3" maxlength="500" placeholder="说明出差目的与预期成果（5-500 字），审批人据此判断必要性">${esc(trip?.purpose || '')}</textarea>
      </div>

      <div class="form-section">
        <h3>费用预算 <em>*</em></h3>
        <div class="grid-2col">
          <label class="field">
            <span>预算金额（元）</span>
            <input type="number" name="budget" min="0" max="1000000" step="1" placeholder="如 3200" value="${trip ? esc(trip.budget) : ''}" required />
          </label>
          <div class="field" style="justify-content:flex-end">
            <p class="hint">提交后由 <b>${esc(managerName)}</b> 审批。</p>
          </div>
        </div>
      </div>

      <div class="form-section">
        <h3>行程安排 <span class="muted small">（选填，最多 ${maxRows} 行）</span></h3>
        <div id="itinerary-rows"></div>
        <button class="btn btn-sm btn-ghost" id="add-itinerary" type="button">+ 添加一行</button>
      </div>

      <div class="form-section">
        <h3>附件 <span class="muted small">（选填，最多 ${attachMax} 个，单个 ≤ ${Math.round(
          attachmentLimits().maxBytes / 1024 / 1024,
        )}MB）</span></h3>
        <div id="pending-attachments" class="attach-list"></div>
        <p class="hint" style="margin-bottom:10px">支持 PDF / PNG / JPG / WEBP / Word / Excel，提交后自动上传。${
          existingAttachments ? `该申请已有 ${existingAttachments} 个附件。` : ''
        }</p>
        ${
          existingAttachments < attachMax
            ? filePickLabel('+ 选择文件', 'trip-files')
            : '<p class="hint">附件已达上限，如需更换请先在申请详情里删除。</p>'
        }
      </div>

      <p class="form-error" id="trip-error" hidden></p>

      <div class="modal-actions">
        <button class="btn" data-action="close-modal" type="button">取消</button>
        <button class="btn btn-primary" type="submit">${isEdit ? '保存并重新提交' : '提交申请'}</button>
      </div>
    </form>
  `,
    {
      onMount(root) {
        const form = $('#trip-form', root);
        const rowsBox = $('#itinerary-rows', root);
        const hint = $('#days-hint', root);
        const error = $('#trip-error', root);
        const max = maxRows;

        const pendingBox = $('#pending-attachments', root);
        const fileInput = $('#trip-files', root);
        const existingCount = existingAttachments;
        const pendingFiles = [];

        const renderPending = () => {
          pendingBox.innerHTML = pendingFiles
            .map(
              (file, index) => `
              <div class="attach-row">
                ${attachmentIcon(extOf(file.name))}
                <div class="attach-main">
                  <span class="attach-name">${esc(file.name)}</span>
                  <div class="attach-sub">${esc(fmtBytes(file.size))} · 待上传</div>
                </div>
                <button class="icon-btn" data-drop-index="${index}" type="button" aria-label="移除">✕</button>
              </div>`,
            )
            .join('');
        };

        pendingBox.addEventListener('click', (event) => {
          const button = event.target.closest('[data-drop-index]');
          if (!button) return;
          event.stopPropagation();
          const index = Number(button.dataset.dropIndex);
          if (!Number.isInteger(index)) return;
          pendingFiles.splice(index, 1);
          renderPending();
        });

        fileInput?.addEventListener('change', () => {
          const files = Array.from(fileInput.files || []);
          fileInput.value = '';
          if (!files.length) return;
          const { accepted, errors } = pickAttachments(files, existingCount + pendingFiles.length);
          if (errors.length) toast(errors[0], 'error');
          if (!accepted.length) return;
          pendingFiles.push(...accepted);
          renderPending();
        });

        const startInput = form.querySelector('[name="startDate"]');
        const endInput = form.querySelector('[name="endDate"]');

        const updateDays = () => {
          const start = startInput.value;
          const end = endInput.value;
          if (!start || !end) {
            hint.innerHTML = '选择起止日期后自动计算天数';
            return;
          }
          if (end < start) {
            hint.innerHTML = '<span style="color:var(--red)">结束日期不能早于开始日期</span>';
            return;
          }
          const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
          hint.innerHTML = `共 <strong>${days}</strong> 天${days > (state.meta?.maxTripDays || 30) ? '（超过单次上限）' : ''}`;
        };

        startInput.addEventListener('change', () => {
          endInput.min = startInput.value || today;
          updateDays();
        });
        endInput.addEventListener('change', updateDays);

        const addRow = () => {
          if (rowsBox.childElementCount >= max) {
            toast(`最多 ${max} 行行程`, 'error');
            return;
          }
          rowsBox.insertAdjacentHTML('beforeend', itineraryRowHtml());
        };

        initialRows.slice(0, max).forEach((row) => {
          rowsBox.insertAdjacentHTML('beforeend', itineraryRowHtml(row));
        });
        if (!rowsBox.childElementCount) addRow();
        updateDays();

        $('#add-itinerary', root).addEventListener('click', addRow);

        form.addEventListener('click', (event) => {
          const button = event.target.closest('[data-action="remove-row"]');
          if (!button) return;
          const row = button.closest('.itinerary-row');
          if (row) row.remove();
        });

        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          error.hidden = true;

          const itinerary = $$('.itinerary-row', rowsBox)
            .map((row) => ({
              date: row.querySelector('[data-name="date"]').value,
              city: row.querySelector('[data-name="city"]').value.trim(),
              plan: row.querySelector('[data-name="plan"]').value.trim(),
            }))
            .filter((row) => row.date || row.city || row.plan);

          const payload = {
            destination: form.querySelector('[name="destination"]').value.trim(),
            transport: form.querySelector('[name="transport"]').value,
            startDate: startInput.value,
            endDate: endInput.value,
            companions: form.querySelector('[name="companions"]').value.trim(),
            purpose: form.querySelector('[name="purpose"]').value.trim(),
            budget: form.querySelector('[name="budget"]').value,
            itinerary,
          };

          const submitButton = form.querySelector('button[type="submit"]');
          const originalText = submitButton.textContent;
          submitButton.disabled = true;
          submitButton.textContent = '提交中…';

          try {
            const result = isEdit
              ? await api(`/api/trips/${trip.id}/resubmit`, { method: 'POST', body: payload })
              : await api('/api/trips', { method: 'POST', body: payload });

            const tripId = result.trip.id;
            const failures = [];
            let uploaded = 0;
            for (const file of pendingFiles) {
              submitButton.textContent = `上传附件 ${uploaded + failures.length}/${pendingFiles.length}…`;
              try {
                await uploadAttachment(tripId, file);
                uploaded += 1;
              } catch (err) {
                failures.push(`${file.name}：${err.message}`);
              }
            }

            closeModal();
            const base = isEdit ? `已重新提交，单号 ${tripId}` : `提交成功，单号 ${tripId}`;
            if (failures.length) {
              toast(`${base}；${uploaded} 个附件上传成功，${failures.length} 个失败（${failures[0]}）`, 'error');
            } else if (uploaded > 0) {
              toast(`${base}，附 ${uploaded} 个附件`, 'success');
            } else {
              toast(base, 'success');
            }
            await refresh();
          } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
            submitButton.disabled = false;
            submitButton.textContent = originalText;
          }
        });

        form.querySelector('[name="destination"]').focus();
      },
    },
  );
}

/* ------------------------------------------------------------------ */
/* 用户管理                                                            */
/* ------------------------------------------------------------------ */

function renderUsers() {
  const content = $('#content');
  const rows = state.users
    .map(
      (user) => `
      <tr>
        <td>
          <div class="user-cell">
            <div class="avatar">${esc(String(user.name).slice(0, 1))}</div>
            <div>${esc(user.name)}<small>${esc(user.username)}</small></div>
          </div>
        </td>
        <td>${esc(user.department)}</td>
        <td><span class="badge badge-role">${esc(roleLabel(user.role))}</span></td>
        <td>${esc(user.managerName || '—')}</td>
        <td>${user.active === false ? '<span class="badge badge-off">已停用</span>' : '<span class="badge badge-approved">正常</span>'}</td>
        <td class="actions">
          <div class="row-actions">
            <button class="btn btn-sm" data-action="edit-user" data-id="${esc(user.id)}" type="button">编辑</button>
            <button class="btn btn-sm btn-ghost" data-action="toggle-user" data-id="${esc(user.id)}" type="button">
              ${user.active === false ? '启用' : '停用'}
            </button>
          </div>
        </td>
      </tr>`,
    )
    .join('');

  content.innerHTML = `
    <div class="card">
      <div class="toolbar">
        <div>
          <h3 style="margin:0">账号列表</h3>
          <p class="muted small">共 ${state.users.length} 个账号</p>
        </div>
        <div class="search-box">
          <button class="btn btn-primary btn-sm" data-action="new-user" type="button">+ 新建用户</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>姓名 / 账号</th>
              <th>部门</th>
              <th>角色</th>
              <th>直属上级</th>
              <th>状态</th>
              <th class="actions">操作</th>
            </tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="6"><div class="empty">暂无账号</div></td></tr>'}</tbody>
        </table>
      </div>
    </div>
  `;
}

function openUserModal(user = null) {
  const isEdit = Boolean(user);
  const managers = state.users.filter(
    (item) => item.active !== false && (!user || item.id !== user.id),
  );
  const departments = state.meta?.departments || [];
  const roles = state.meta?.roles || {};

  openModal(
    `
    <form id="user-form" novalidate>
      <div class="modal-head">
        <div>
          <h2>${isEdit ? '编辑用户' : '新建用户'}</h2>
          <p class="modal-sub">${isEdit ? '可调整角色、部门、直属上级或重置密码' : '新账号创建后即可登录'}</p>
        </div>
        <button class="icon-btn" data-action="close-modal" aria-label="关闭" type="button">✕</button>
      </div>

      <div class="grid-2col">
        <label class="field">
          <span>姓名 <em>*</em></span>
          <input type="text" name="name" maxlength="20" value="${esc(user?.name || '')}" required />
        </label>
        <label class="field">
          <span>账号 <em>*</em></span>
          <input type="text" name="username" maxlength="20" value="${esc(user?.username || '')}" ${isEdit ? 'disabled' : ''} required />
        </label>
        <label class="field">
          <span>部门 <em>*</em></span>
          <input type="text" name="department" maxlength="20" list="dept-list" value="${esc(user?.department || '')}" required />
          <datalist id="dept-list">
            ${departments.map((dept) => `<option value="${esc(dept)}"></option>`).join('')}
          </datalist>
        </label>
        <label class="field">
          <span>角色 <em>*</em></span>
          <select name="role">
            ${Object.entries(roles)
              .map(
                ([key, label]) =>
                  `<option value="${esc(key)}" ${user?.role === key ? 'selected' : ''}>${esc(label)}</option>`,
              )
              .join('')}
          </select>
        </label>
        <label class="field span-2">
          <span>直属上级 <span class="muted small">（决定谁来审批他的申请）</span></span>
          <select name="managerId">
            <option value="">无（由管理员兜底审批）</option>
            ${managers
              .map(
                (item) =>
                  `<option value="${esc(item.id)}" ${user?.managerId === item.id ? 'selected' : ''}>${esc(item.name)}（${esc(roleLabel(item.role))} · ${esc(item.department)}）</option>`,
              )
              .join('')}
          </select>
        </label>
        <label class="field span-2">
          <span>${isEdit ? '重置密码' : '初始密码'} ${isEdit ? '<span class="muted small">（留空则不修改）</span>' : '<em>*</em>'}</span>
          <input type="password" name="password" minlength="6" autocomplete="new-password" placeholder="至少 6 位" ${isEdit ? '' : 'required'} />
        </label>
        ${
          isEdit
            ? `<label class="check-row span-2" style="margin-bottom:14px">
                 <input type="checkbox" name="active" ${user.active !== false ? 'checked' : ''} />
                 <span>账号启用（取消勾选即停用，停用后无法登录）</span>
               </label>`
            : ''
        }
      </div>

      <p class="form-error" id="user-error" hidden></p>

      <div class="modal-actions">
        <button class="btn" data-action="close-modal" type="button">取消</button>
        <button class="btn btn-primary" type="submit">${isEdit ? '保存修改' : '创建用户'}</button>
      </div>
    </form>
  `,
    {
      onMount(root) {
        const form = $('#user-form', root);
        const error = $('#user-error', root);

        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          error.hidden = true;

          const data = new FormData(form);
          const payload = {
            name: String(data.get('name') || '').trim(),
            department: String(data.get('department') || '').trim(),
            role: String(data.get('role') || ''),
            managerId: String(data.get('managerId') || '') || null,
          };

          const password = String(data.get('password') || '');
          if (!isEdit) {
            payload.username = String(data.get('username') || '').trim();
            payload.password = password;
          } else if (password) {
            payload.password = password;
            payload.active = data.get('active') !== null;
          } else {
            payload.active = data.get('active') !== null;
          }

          const submitButton = form.querySelector('button[type="submit"]');
          submitButton.disabled = true;
          submitButton.textContent = '保存中…';

          try {
            if (isEdit) {
              await api(`/api/users/${user.id}`, { method: 'PATCH', body: payload });
            } else {
              await api('/api/users', { method: 'POST', body: payload });
            }
            closeModal();
            toast(isEdit ? '已保存修改' : '已创建用户', 'success');
            await loadUsers();
            renderUsers();
          } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
            submitButton.disabled = false;
            submitButton.textContent = isEdit ? '保存修改' : '创建用户';
          }
        });
      },
    },
  );
}

async function toggleUser(id) {
  const user = state.users.find((item) => item.id === id);
  if (!user) return;
  try {
    await api(`/api/users/${id}`, { method: 'PATCH', body: { active: user.active === false } });
    toast(user.active === false ? '已启用该账号' : '已停用该账号', 'success');
    await loadUsers();
    renderUsers();
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ------------------------------------------------------------------ */
/* 事件绑定                                                            */
/* ------------------------------------------------------------------ */

async function handleAction(element) {
  const action = element.dataset.action;
  switch (action) {
    case 'close-modal':
      closeModal();
      return;
    case 'nav':
      await setView(element.dataset.view);
      return;
    case 'logout': {
      await api('/api/auth/logout', { method: 'POST', body: {} });
      showLogin();
      toast('已退出登录');
      return;
    }
    case 'new-trip':
      openTripFormModal();
      return;
    case 'open-trip':
      await openTrip(element.dataset.id);
      return;
    case 'edit-trip':
      await editTripById(element.dataset.id);
      return;
    case 'filter-status':
      state.filters.status = element.dataset.status || '';
      state.filters.page = 1;
      await loadTrips();
      renderTrips();
      return;
    case 'trip-page': {
      const page = Number(element.dataset.page);
      if (!Number.isFinite(page) || page < 1) return;
      state.filters.page = page;
      await loadTrips();
      renderTrips();
      return;
    }
    case 'search-trips': {
      const input = $('#trip-search');
      state.filters.q = input ? input.value.trim() : '';
      state.filters.page = 1;
      await loadTrips();
      renderTrips();
      return;
    }
    case 'approve':
      await approveById(element.dataset.id);
      return;
    case 'return':
      await returnById(element.dataset.id);
      return;
    case 'reject':
      await rejectById(element.dataset.id);
      return;
    case 'withdraw':
      withdrawById(element.dataset.id);
      return;
    case 'cancel':
      cancelById(element.dataset.id);
      return;
    case 'delete-trip':
      deleteTripById(element.dataset.id);
      return;
    case 'delete-attachment':
      await deleteAttachment(element.dataset.id, element.dataset.attachment);
      return;
    case 'export-csv': {
      const params = new URLSearchParams({ scope: state.filters.scope });
      if (state.filters.status) params.set('status', state.filters.status);
      if (state.filters.q) params.set('q', state.filters.q);
      if (state.filters.department) params.set('department', state.filters.department);
      const link = document.createElement('a');
      link.href = `/api/export/trips.csv?${params.toString()}`;
      link.download = '';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      toast('已开始导出当前筛选结果', 'success');
      return;
    }
    case 'fill-demo': {
      $('#login-username').value = element.dataset.username;
      $('#login-password').value = element.dataset.password;
      $('#login-password').focus();
      return;
    }
    case 'new-user':
      openUserModal();
      return;
    case 'edit-user': {
      const user = state.users.find((item) => item.id === element.dataset.id);
      if (user) openUserModal(user);
      return;
    }
    case 'toggle-user':
      await toggleUser(element.dataset.id);
      return;
    default:
      return;
  }
}

document.addEventListener('click', (event) => {
  const backdrop = event.target.closest('.modal-backdrop');
  if (backdrop && event.target === backdrop) {
    closeModal();
    return;
  }
  const element = event.target.closest('[data-action]');
  if (!element) return;
  handleAction(element).catch((err) => {
    console.error(err);
    toast(err.message || '操作失败', 'error');
  });
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  closeModal();
});

$('#logout-btn').addEventListener('click', () => {
  handleAction({ dataset: { action: 'logout' } }).catch((err) => toast(err.message, 'error'));
});

$('#logout-btn-mobile')?.addEventListener('click', () => {
  handleAction({ dataset: { action: 'logout' } }).catch((err) => toast(err.message, 'error'));
});

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorBox = $('#login-error');
  const button = $('#login-submit');
  errorBox.hidden = true;

  const username = $('#login-username').value.trim();
  const password = $('#login-password').value;
  if (!username || !password) {
    errorBox.textContent = '请输入账号和密码';
    errorBox.hidden = false;
    return;
  }

  button.disabled = true;
  button.textContent = '登录中…';
  try {
    const { user } = await api('/api/auth/login', { method: 'POST', body: { username, password } });
    await enterApp(user);
  } catch (err) {
    errorBox.textContent = err.message;
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = '登 录';
  }
});

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  renderDemoAccounts();
  try {
    const { user } = await api('/api/auth/me');
    if (user) await enterApp(user);
    else showLogin();
  } catch {
    showLogin();
  }
}

boot();
