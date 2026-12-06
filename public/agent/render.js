/**
 * 差旅助手 · 渲染层
 * 输入后端返回的消息/卡片数据，输出 HTML 字符串；不持有状态、不发请求。
 */

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return map[ch];
  });
}

export function money(value) {
  return `¥${(Number(value) || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
}

export function fmtRange(start, end) {
  if (!start || !end) return esc(start || end || '');
  return start.slice(0, 4) === end.slice(0, 4)
    ? `${esc(start)} ~ ${esc(end.slice(5))}`
    : `${esc(start)} ~ ${esc(end)}`;
}

export function fmtClock(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fmtThreadTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const pad = (n) => String(n).padStart(2, '0');
  if (sameDay) return `今天 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const badge = (status, label) =>
  `<span class="badge badge-${esc(status || 'pending')}">${esc(label || status || '')}</span>`;

/* ------------------------------------------------------------------ */
/* 线程列表                                                            */
/* ------------------------------------------------------------------ */

export function threadsHtml(threads, activeId) {
  if (!threads.length) {
    return '<p class="thread-empty" style="padding:10px;color:#7f8ea9;font-size:12.5px">还没有对话</p>';
  }
  return threads
    .map(
      (thread) => `
      <div class="thread-item ${thread.id === activeId ? 'active' : ''}" data-action="select-thread" data-id="${esc(thread.id)}" role="button" tabindex="0">
        <span class="thread-text">
          <span class="thread-title">${esc(thread.title)}</span>
          <span class="thread-time">${esc(fmtThreadTime(thread.updatedAt))} · ${thread.messageCount} 条</span>
        </span>
        <button class="thread-del" data-action="delete-thread" data-id="${esc(thread.id)}" type="button" aria-label="删除会话" title="删除会话">✕</button>
      </div>`,
    )
    .join('');
}

/* ------------------------------------------------------------------ */
/* 消息与卡片                                                          */
/* ------------------------------------------------------------------ */

const WELCOME_EXAMPLES = [
  { title: '我要出差', desc: '一句话把申请单填好', text: '下周三去上海见客户，三天，预算三千，高铁' },
  { title: '查我的申请', desc: '看进度、卡在谁那里', text: '我有哪些申请' },
  { title: '撤回申请', desc: '待审批的单可以撤回', text: '撤回上海那单' },
  { title: '改一单', desc: '已退回的可以改完重提', text: '我要出差' },
];

function welcomeHtml() {
  return `<div class="welcome">
    <h2>你好，我是差旅助手</h2>
    <p>说人话就行：去哪、几天、预算多少。提交前我会先给你看一遍，确认了才提交。</p>
    <div class="welcome-grid">
      ${WELCOME_EXAMPLES.map(
        (item) => `<button class="welcome-card" data-action="example" data-text="${esc(item.text)}" type="button">
          <strong>${esc(item.title)}</strong><span>${esc(item.desc)}</span>
        </button>`,
      ).join('')}
    </div>
  </div>`;
}

function tripCardHtml(card) {
  const trip = card.trip || {};
  const rows = [
    { k: '目的地', v: trip.destination },
    { k: '当前状态', v: trip.statusLabel, badge: trip.status },
    { k: '出差日期', v: `${trip.startDate || ''} ~ ${trip.endDate || ''}${trip.days ? `（${trip.days} 天）` : ''}`, wide: true },
    { k: '费用预算', v: money(trip.budget) },
    { k: '交通方式', v: trip.transport },
    { k: '当前审批人', v: trip.currentApprover ? `${trip.approverLabel || ''} · ${trip.currentApprover}` : '—' },
    { k: '随行人员', v: trip.companions || '无' },
    { k: '出差事由', v: trip.purpose || '—', wide: true },
    trip.comment ? { k: '最近意见', v: trip.comment, wide: true } : null,
  ].filter(Boolean);

  return `<div class="card">
    <div class="card-title">
      <strong>${esc(trip.destination || '出差申请')}</strong>
      ${badge(trip.status, trip.statusLabel)}
    </div>
    <div class="kv-grid">
      ${rows
        .map(
          (row) => `<div class="kv ${row.wide ? 'wide' : ''}"><span>${esc(row.k)}</span><b>${
            row.badge ? badge(row.badge, row.v) : esc(row.v)
          }</b></div>`,
        )
        .join('')}
    </div>
    <div class="card-actions">
      <a class="btn btn-sm" href="/" target="_blank" rel="noopener">在差旅系统打开</a>
    </div>
  </div>`;
}

function tripsCardHtml(card) {
  const items = card.items || [];
  if (!items.length) return '<div class="card"><p class="expired">没有找到申请</p></div>';
  return `<div class="card">
    <div class="card-title"><strong>${esc(card.title || '我的申请')}</strong><span class="expired">${items.length} 条</span></div>
    <div class="trip-list">
      ${items
        .map(
          (trip) => `<button class="trip-row" data-action="example" data-text="${esc(`${trip.destination}那单怎么样了`)}" type="button">
            <span class="trip-row-main">
              <strong>${esc(trip.destination)}${trip.days ? ` · ${trip.days} 天` : ''}</strong>
              <small>${esc(trip.startDate)} ~ ${esc(trip.endDate)} · ${money(trip.budget)}</small>
            </span>
            ${badge(trip.status, trip.statusLabel)}
          </button>`,
        )
        .join('')}
    </div>
  </div>`;
}

function confirmCardHtml(card, pending) {
  const active = pending && pending.id === card.actionId;
  if (!active) {
    return `<div class="card"><p class="expired">这条确认已失效${card.title ? `（${esc(card.title)}）` : ''}，需要的话重新发起一次。</p></div>`;
  }

  const rows = (card.rows || [])
    .map(
      (row) =>
        `<div class="kv ${row.wide ? 'wide' : ''}"><span>${esc(row.key)}</span><b>${esc(row.value)}</b></div>`,
    )
    .join('');

  const fields = (card.fields || [])
    .map((field) => {
      const value = field.value ?? '';
      const attr = `data-field="${esc(field.name)}"`;
      let control;
      if (field.type === 'select') {
        control = `<select ${attr}>${(field.options || [])
          .map((option) => `<option value="${esc(option)}" ${String(value) === String(option) ? 'selected' : ''}>${esc(option)}</option>`)
          .join('')}</select>`;
      } else if (field.type === 'textarea') {
        control = `<textarea rows="2" maxlength="500" ${attr}>${esc(value)}</textarea>`;
      } else if (field.type === 'number') {
        control = `<input type="number" min="0" max="1000000" step="1" ${attr} value="${esc(value)}" />`;
      } else if (field.type === 'date') {
        control = `<input type="date" ${attr} value="${esc(value)}" />`;
      } else {
        control = `<input type="text" maxlength="60" ${attr} value="${esc(value)}" />`;
      }
      return `<label class="field ${field.wide ? 'wide' : ''}"><span>${esc(field.label)}</span>${control}</label>`;
    })
    .join('');

  return `<div class="card confirm-card">
    <div class="card-title"><strong>${esc(card.title || '确认执行')}</strong>${badge('pending', '待你确认')}</div>
    <div class="kv-grid">${rows}</div>
    ${
      fields
        ? `<details class="fields"><summary>改一下再提交</summary><div class="field-grid" id="confirm-fields">${fields}</div></details>`
        : ''
    }
    <div class="card-actions">
      <button class="btn btn-sm" data-action="cancel-confirm" type="button">取消</button>
      <button class="btn btn-sm btn-primary" data-action="confirm" type="button">${
        fields ? '确认并提交' : '确认执行'
      }</button>
    </div>
  </div>`;
}

function receiptHtml(card) {
  const lines = [];
  if (card.destination) {
    lines.push(`${esc(card.destination)} ${esc(card.startDate || '')} ~ ${esc(card.endDate || '')}${card.days ? `（${esc(card.days)} 天）` : ''}`);
  }
  if (card.tripId) lines.push(`单号 ${esc(card.tripId)}`);
  if (card.statusLabel) lines.push(`状态：${esc(card.statusLabel)}`);
  return `<div class="card receipt">
    <div class="receipt-title">✓ ${esc(card.title || '已完成')}</div>
    <div class="receipt-lines">${lines.map((line) => `<span>${line}</span>`).join('')}</div>
    <div class="card-actions">
      <a class="btn btn-sm" href="/" target="_blank" rel="noopener">在差旅系统查看</a>
    </div>
  </div>`;
}

function helpCardHtml(card) {
  return `<div class="card"><ul style="margin:0;padding-left:18px;color:var(--text-2);font-size:13px;display:flex;flex-direction:column;gap:4px">
    ${(card.items || []).map((item) => `<li>${esc(item)}</li>`).join('')}
  </ul></div>`;
}

function cardHtml(card, pending) {
  if (!card) return '';
  if (card.type === 'trips') return tripsCardHtml(card);
  if (card.type === 'trip') return tripCardHtml(card);
  if (card.type === 'confirm') return confirmCardHtml(card, pending);
  if (card.type === 'receipt') return receiptHtml(card);
  if (card.type === 'help') return helpCardHtml(card);
  return '';
}

function chipsHtml(cards) {
  const chipCard = (cards || []).find((card) => card.type === 'chips');
  if (!chipCard) return '';
  return `<div class="chips">${(chipCard.items || [])
    .map((item) => `<button class="chip" data-action="example" data-text="${esc(item)}" type="button">${esc(item)}</button>`)
    .join('')}</div>`;
}

function messageHtml(message, pending) {
  const mine = message.role === 'user';
  const cards = (message.cards || []).filter((card) => card.type !== 'chips');
  return `<div class="msg ${mine ? 'user' : 'agent'}">
    ${mine ? '' : '<span class="msg-avatar">AI</span>'}
    <div class="msg-body">
      ${message.text ? `<div class="bubble">${esc(message.text)}</div>` : ''}
      ${cards.map((card) => cardHtml(card, pending)).join('')}
      ${mine ? '' : chipsHtml(message.cards)}
      <span class="msg-time">${fmtClock(message.at)}</span>
    </div>
  </div>`;
}

export function chatHtml(thread, pending, { busy = false } = {}) {
  const messages = thread?.messages || [];
  if (!messages.length) return welcomeHtml();
  const last = messages[messages.length - 1];
  const html = messages.map((message) => messageHtml(message, pending)).join('');
  const typing =
    busy && last?.role === 'user'
      ? `<div class="msg agent"><span class="msg-avatar">AI</span><div class="msg-body"><div class="bubble"><span class="typing"><span></span><span></span><span></span></span></div></div></div>`
      : '';
  return html + typing;
}
