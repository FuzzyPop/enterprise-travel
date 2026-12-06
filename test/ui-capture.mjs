/**
 * 用本机 Chrome（CDP）对页面做真实渲染截图，用于人工核对视觉与交互。
 * 运行前需先启动服务：node server.js
 * 运行：node test/ui-capture.mjs
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'screens');
const profileDir = path.join(here, 'tmp', 'chrome-profile');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333;
const APP = process.env.APP_URL || 'http://127.0.0.1:8787';

fs.mkdirSync(outDir, { recursive: true });
fs.rmSync(profileDir, { recursive: true, force: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let chrome;

async function waitForDebugger(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (response.ok) return response.json();
    } catch {
      /* retry */
    }
    await sleep(200);
  }
  throw new Error('Chrome CDP 未就绪');
}

async function listTargets() {
  const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return response.json();
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let seq = 0;

    ws.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!message.id || !pending.has(message.id)) return;
      const { resolve: done, reject: fail } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) fail(new Error(`${message.error.code} ${message.error.message}`));
      else done(message.result);
    };
    ws.onerror = (error) => reject(error);
    ws.onopen = () => {
      const send = (method, params = {}) =>
        new Promise((done, fail) => {
          seq += 1;
          pending.set(seq, { resolve: done, reject: fail });
          ws.send(JSON.stringify({ id: seq, method, params }));
        });
      resolve({ send, ws });
    };
  });
}

async function main() {
  chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1440,960',
      'about:blank',
    ],
    { stdio: 'ignore', detached: false },
  );

  await waitForDebugger();
  const targets = await listTargets();
  const page = targets.find((target) => target.type === 'page');
  if (!page) throw new Error('没有可用的页面 target');

  const { send, ws } = await connect(page.webSocketDebuggerUrl);
  const errors = [];
  const consoleErrors = [];

  ws.addEventListener('message', (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') {
        errors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text);
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        consoleErrors.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '));
      }
    } catch {
      /* ignore */
    }
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 960,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const evaluate = async (expression, awaitPromise = false) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(`页面脚本异常: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`);
    }
    return result.result.value;
  };

  const shot = async (name) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, button: 'none' });
    // 触发一次重绘，避免 headless 截到上一帧的合成色块
    await evaluate('window.scrollBy(0, 1); window.scrollBy(0, -1);');
    await sleep(180);
    const { data } = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const file = path.join(outDir, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`  截图 → test/screens/${name}.png`);
  };

  const navigate = async (url = APP) => {
    await send('Page.navigate', { url });
    await sleep(1100);
  };

  const login = async (username, password) => {
    await evaluate(`(() => {
      const form = document.getElementById('login-form');
      if (!form) return 'no-form';
      document.getElementById('login-username').value = ${JSON.stringify(username)};
      document.getElementById('login-password').value = ${JSON.stringify(password)};
      form.requestSubmit();
      return 'ok';
    })()`);
    await sleep(1200);
  };

  const logout = async () => {
    await evaluate(
      `fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(() => true)`,
      true,
    );
    await navigate();
  };

  const click = async (selector, wait = 700) => {
    const found = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!found) throw new Error(`未找到元素: ${selector}`);
    await sleep(wait);
  };

  console.log('\n[1] 登录页');
  await navigate();
  await shot('01-login');
  const loginText = await evaluate(`document.querySelector('.login-brand h1')?.innerText || ''`);
  console.log(`  品牌标题: ${loginText.replace(/\n/g, ' / ')}`);

  console.log('\n[2] 员工张三 · 工作台');
  await login('zhangsan', '123456');
  const stats = await evaluate(`Array.from(document.querySelectorAll('.stat-card')).map(c => c.querySelector('.stat-label').innerText + '=' + c.querySelector('.stat-value').innerText)`,
  );
  console.log(`  指标卡: ${stats.join(' | ')}`);
  await shot('02-dashboard-employee');

  console.log('\n[3] 我的出差');
  await click('[data-action="nav"][data-view="mine"]');
  const rows = await evaluate(`document.querySelectorAll('tbody tr').length`);
  console.log(`  列表行数: ${rows}`);
  const exportButton = await evaluate(`document.querySelector('[data-action="export-csv"]')?.innerText || ''`);
  console.log(`  导出按钮: ${exportButton || '未找到'}`);
  const csvInfo = await evaluate(
    "fetch('/api/export/trips.csv?scope=mine').then(async (r) => { const buf = new Uint8Array(await r.arrayBuffer()); const t = new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf); return { status: r.status, rows: t.trim().split('\\r\\n').length - 1, type: r.headers.get('content-type'), bom: buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf }; })",
    true,
  );
  console.log(`  CSV 导出: status=${csvInfo.status} rows=${csvInfo.rows} bom=${csvInfo.bom} type=${csvInfo.type}`);
  await shot('03-my-trips');

  console.log('\n[4] 新建申请弹窗');
  await click('[data-action="new-trip"]', 400);
  await evaluate(`(() => {
    const form = document.getElementById('trip-form');
    const iso = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toISOString().slice(0, 10); };
    const set = (name, value) => {
      const el = form.querySelector('[name="' + name + '"]');
      if (!el) return;
      el.value = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set('destination', '上海');
    set('transport', '高铁');
    set('startDate', iso(5));
    set('endDate', iso(7));
    set('companions', '李四');
    set('purpose', '客户现场交付支持，配合上线验收与问题复盘，需要与客户技术团队连续沟通三天');
    set('budget', '3200');
    form.querySelector('[data-name="city"]').value = '上海';
    form.querySelector('[data-name="plan"]').value = '客户现场沟通需求、环境部署';
    return true;
  })()`);
  await sleep(300);
  const days = await evaluate(`document.getElementById('days-hint')?.innerText || ''`);
  console.log(`  天数提示: ${days}`);
  await shot('04-new-trip');

  console.log('\n[5] 打开申请详情（种子数据，不做写操作）');
  await click('[data-action="close-modal"]', 400);
  const firstId = await evaluate(`document.querySelector('tbody tr[data-action="open-trip"]')?.dataset.id || ''`);
  console.log(`  打开单号: ${firstId}`);
  await click(`tbody tr[data-action="open-trip"][data-id="${firstId}"]`, 800);
  const timeline = await evaluate(`Array.from(document.querySelectorAll('.timeline-item .timeline-title')).map(n => n.innerText)`);
  console.log(`  审批链: ${timeline.join(' → ')}`);
  const attachments = await evaluate(
    `Array.from(document.querySelectorAll('.attach-row')).map((row) => row.querySelector('.attach-name').innerText)`,
  );
  console.log(`  附件: ${attachments.length ? attachments.join(' / ') : '无'}`);
  await shot('05-trip-detail');

  console.log('\n[6] 经理王建国 · 待我审批');
  await evaluate(`document.querySelector('[data-action="close-modal"]')?.click()`);
  await logout();
  await login('manager', 'manager123');
  await click('[data-action="nav"][data-view="todo"]');
  const todoRows = await evaluate(`document.querySelectorAll('tbody tr').length`);
  console.log(`  待办行数: ${todoRows}`);
  await shot('06-todo-list');

  console.log('\n[7] 审批操作');
  await click('tbody tr[data-action="open-trip"]', 800);
  const managerActions = await evaluate(
    `Array.from(document.querySelectorAll('.modal-actions .btn')).map((b) => b.innerText)`,
  );
  console.log(`  审批可用操作: ${managerActions.join(' / ')}`);
  await shot('12-manager-detail');
  await click('[data-action="approve"]', 500);
  const decisionTitle = await evaluate(`document.querySelector('.modal h2')?.innerText || ''`);
  console.log(`  弹窗标题: ${decisionTitle}`);
  await evaluate(`document.getElementById('decision-comment').value = '同意，注意控制差旅成本'`);
  await shot('07-approve-modal');
  await click('[data-action="close-modal"]', 300);
  console.log('  （只截图，未真正提交审批，避免改动演示数据）');

  console.log('\n[8] 管理员 · 用户管理');
  await logout();
  await login('admin', 'admin123');
  await click('[data-action="nav"][data-view="users"]');
  const userRows = await evaluate(`document.querySelectorAll('tbody tr').length`);
  console.log(`  用户行数: ${userRows}`);
  await shot('08-users');

  console.log('\n[9] 移动端视图');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 900,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await navigate();
  await sleep(900);
  const mobileTitle = await evaluate(`document.querySelector('.topbar h1')?.innerText || ''`);
  console.log(`  移动端标题: ${mobileTitle}`);
  await shot('09-mobile-dashboard');

  const overflow = await evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
  console.log(`  横向溢出像素: ${overflow}`);

  console.log('\n[10] 员工王五 · 已退回申请与修改重提');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 960,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await navigate();
  await logout();
  await login('wangwu', '123456');
  await click('[data-action="nav"][data-view="mine"]');
  await click('[data-action="filter-status"][data-status="returned"]', 600);
  const returnedRows = await evaluate(`document.querySelectorAll('tbody tr').length`);
  console.log(`  已退回行数: ${returnedRows}`);
  await click('tbody tr[data-action="open-trip"]', 800);
  const detailActions = await evaluate(
    `Array.from(document.querySelectorAll('.modal-actions .btn')).map((b) => b.innerText)`,
  );
  console.log(`  可用操作: ${detailActions.join(' / ')}`);
  await shot('10-returned-detail');

  await click('[data-action="edit-trip"]', 700);
  const prefill = await evaluate(`(() => {
    const form = document.getElementById('trip-form');
    if (!form) return null;
    return {
      title: document.querySelector('.modal-head h2')?.innerText,
      destination: form.querySelector('[name="destination"]').value,
      budget: form.querySelector('[name="budget"]').value,
      rows: form.querySelectorAll('.itinerary-row').length,
    };
  })()`);
  console.log(`  重提表单: ${prefill?.title} / 目的地=${prefill?.destination} / 预算=${prefill?.budget} / 行程行=${prefill?.rows}`);
  await shot('11-resubmit-form');
  await click('[data-action="close-modal"]', 300);

  console.log('\n[11] 差旅助手（独立页面 /agent）');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 960,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Page.navigate', { url: `${APP}/agent` });
  await sleep(1400);
  const agentWelcome = await evaluate(`(() => ({
    title: document.getElementById('thread-title')?.innerText || '',
    cards: document.querySelectorAll('.welcome-card').length,
    threads: document.querySelectorAll('.thread-item').length,
  }))()`);
  console.log(`  助手页: 标题=${agentWelcome.title} 引导卡=${agentWelcome.cards} 会话=${agentWelcome.threads}`);
  await shot('13-agent-page');

  await evaluate(`(() => { document.querySelectorAll('.welcome-card')[0]?.click(); return true; })()`);
  await sleep(1200);
  const agentCard = await evaluate(`(() => {
    const card = document.querySelector('.confirm-card');
    if (!card) return null;
    return {
      title: card.querySelector('.card-title strong')?.innerText,
      rows: Array.from(card.querySelectorAll('.kv')).map((row) => row.innerText.replace(/\\n/g, '=')),
      fields: Boolean(document.getElementById('confirm-fields')),
      threadTitle: document.querySelector('.thread-item.active .thread-title')?.innerText || '',
    };
  })()`);
  console.log(
    `  确认卡: ${agentCard ? `${agentCard.title} / ${agentCard.rows.join('，')}` : '未生成'}`,
  );
  console.log(`  会话标题: ${agentCard?.threadTitle || '—'}`);
  await shot('14-agent-confirm');

  // 清理这次截图产生的会话，保持演示数据干净
  const cleanupThread = await evaluate(
    `fetch('/api/agent/v1/me').then((r) => r.json()).then((data) => {
      const id = data.threads?.[0]?.id;
      if (!id) return 'none';
      return fetch('/api/agent/v1/threads/' + id, { method: 'DELETE' }).then((res) => String(res.status));
    })`,
    true,
  );
  console.log(`  清理截图会话: ${cleanupThread}`);
  console.log('  （只截图，未点确认，不新增申请）');

  console.log('\n[12] 页面错误检查');
  console.log(`  未捕获异常: ${errors.length}${errors.length ? ' → ' + errors.join(' | ') : ''}`);
  console.log(`  console.error: ${consoleErrors.length}${consoleErrors.length ? ' → ' + consoleErrors.join(' | ') : ''}`);

  ws.close();
}

main()
  .catch((error) => {
    console.error('UI 采集失败:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (chrome) chrome.kill();
    await sleep(300);
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
