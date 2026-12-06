/**
 * 差旅通 · 冒烟测试
 * 启动一个独立端口的服务实例（临时数据文件），覆盖：
 * 登录 / 校验 / 提交 / 单级审批 / 退回修改 / 重新提交 / 撤回 / 取消 / 删除 /
 * 附件上传下载 / CSV 导出 / 数据权限隔离 / 用户管理 / 安全边界 / 持久化
 *
 * 运行：node test/smoke.mjs
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const port = Number(process.env.TEST_PORT || 8899);
const base = `http://127.0.0.1:${port}`;
const dataFile = path.join(here, 'tmp', `db-${Date.now()}.json`);

fs.mkdirSync(path.dirname(dataFile), { recursive: true });

const results = [];
function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  results.push({ name, ok, detail });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${ok || !detail ? '' : `\n       → ${detail}`}`);
  return ok;
}

class Client {
  constructor() {
    this.cookie = '';
  }

  async call(method, pathname, body) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cookie) headers.Cookie = this.cookie;
    const response = await fetch(base + pathname, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const pair = raw.split(';')[0];
      if (!pair.startsWith('et_sid=')) continue;
      this.cookie = pair === 'et_sid=' ? '' : pair;
    }
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data };
  }

  get(pathname) {
    return this.call('GET', pathname);
  }

  post(pathname, body = {}) {
    return this.call('POST', pathname, body);
  }

  patch(pathname, body = {}) {
    return this.call('PATCH', pathname, body);
  }

  remove(pathname) {
    return this.call('DELETE', pathname);
  }

  /** 原始二进制上传：附件走 application/octet-stream + X-File-Name */
  async upload(pathname, buffer, filename) {
    const headers = {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(filename),
    };
    if (this.cookie) headers.Cookie = this.cookie;
    const response = await fetch(base + pathname, { method: 'POST', headers, body: buffer });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data, headers: response.headers };
  }

  /** 原始响应（下载附件、导出 CSV 用） */
  async raw(pathname) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    const response = await fetch(base + pathname, { headers });
    return {
      status: response.status,
      headers: response.headers,
      buffer: Buffer.from(await response.arrayBuffer()),
    };
  }

  login(username, password) {
    return this.post('/api/auth/login', { username, password });
  }
}

function tomorrow(offset = 1) {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return date.toISOString().slice(0, 10);
}

function tripPayload(overrides = {}) {
  return {
    destination: '上海',
    startDate: tomorrow(5),
    endDate: tomorrow(7),
    purpose: '客户现场支持与上线验收，需与客户技术团队连续沟通',
    transport: '高铁',
    companions: '',
    budget: 3200,
    itinerary: [{ date: tomorrow(5), city: '上海', plan: '客户现场沟通' }],
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* 启动服务                                                            */
/* ------------------------------------------------------------------ */

const child = spawn(process.execPath, [path.join(root, 'server.js')], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_FILE: dataFile,
    LOG_REQUESTS: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverLog = '';
child.stdout.on('data', (chunk) => {
  serverLog += chunk.toString();
});
child.stderr.on('data', (chunk) => {
  serverLog += chunk.toString();
});

async function waitForServer(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

function shutdown() {
  try {
    child.kill();
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(path.dirname(dataFile), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

process.on('exit', shutdown);
process.on('SIGINT', () => {
  shutdown();
  process.exit(130);
});

/* ------------------------------------------------------------------ */
/* 用例                                                                */
/* ------------------------------------------------------------------ */

async function run() {
  console.log('\n【0】服务启动与健康检查');
  const ready = await waitForServer();
  check('服务在 15 秒内启动', ready, serverLog.slice(-800));
  if (!ready) return;

  const health = await new Client().get('/api/health');
  check('GET /api/health 返回 ok', health.status === 200 && health.data.ok === true, JSON.stringify(health.data));
  check('种子数据为 7 个账号 / 6 条申请', health.data.users === 7 && health.data.trips === 6, JSON.stringify(health.data));

  console.log('\n【1】未登录访问被拦截');
  const anonymous = new Client();
  const tripsAnonymous = await anonymous.get('/api/trips');
  check('未登录访问申请列表返回 401', tripsAnonymous.status === 401, JSON.stringify(tripsAnonymous.data));

  console.log('\n【2】登录');
  const badLogin = await new Client().login('zhangsan', 'wrong-password');
  check('错误密码返回 401', badLogin.status === 401, JSON.stringify(badLogin.data));

  const zhang = new Client();
  const zhangLogin = await zhang.login('zhangsan', '123456');
  check('员工张三登录成功', zhangLogin.status === 200 && zhangLogin.data.user.name === '张三', JSON.stringify(zhangLogin.data));
  check('登录响应不含密码字段', !JSON.stringify(zhangLogin.data).includes('passwordHash'));

  const me = await zhang.get('/api/auth/me');
  check('GET /api/auth/me 返回当前用户', me.status === 200 && me.data.user.username === 'zhangsan');

  const meta = await zhang.get('/api/meta');
  check(
    'GET /api/meta 返回字典与可编辑状态',
    meta.status === 200 && Array.isArray(meta.data.transports) && Array.isArray(meta.data.editableStatuses),
    JSON.stringify(meta.data),
  );

  console.log('\n【3】提交校验');
  const empty = await zhang.post('/api/trips', {});
  check('空表单返回 400', empty.status === 400 && empty.data.error.code === 'VALIDATION', JSON.stringify(empty.data));

  const past = await zhang.post('/api/trips', tripPayload({ startDate: '2020-01-01', endDate: '2020-01-03' }));
  check('开始日期早于今天返回 400', past.status === 400, JSON.stringify(past.data));

  const tooLong = await zhang.post('/api/trips', tripPayload({ startDate: tomorrow(1), endDate: tomorrow(40) }));
  check('超过 30 天返回 400', tooLong.status === 400, JSON.stringify(tooLong.data));

  const tooMuch = await zhang.post('/api/trips', tripPayload({ budget: 2_000_000 }));
  check('预算超上限返回 400', tooMuch.status === 400, JSON.stringify(tooMuch.data));

  const reversed = await zhang.post('/api/trips', tripPayload({ startDate: tomorrow(8), endDate: tomorrow(5) }));
  check('结束日期早于开始返回 400', reversed.status === 400, JSON.stringify(reversed.data));

  console.log('\n【4】正常提交（单级审批）');
  const created = await zhang.post('/api/trips', tripPayload({ destination: '上海' }));
  const trip = created.data?.trip;
  check('提交成功返回 201', created.status === 201, JSON.stringify(created.data));
  check('单号规则 TRYYYYMMDD-000N', /^TR\d{8}-\d{4}$/.test(trip?.id || ''), trip?.id);
  check('初始状态为待审批', trip?.status === 'pending');
  check('审批链只有一级', trip?.chain.length === 1, JSON.stringify(trip?.chain));
  check('审批链指向直属上级王建国', trip?.currentApprover?.userName === '王建国', JSON.stringify(trip?.currentApprover));
  check('留痕包含提交记录', trip?.history?.[0]?.action === 'submit');

  console.log('\n【5】审批权限与通过');
  const zhangSelfApprove = await zhang.post(`/api/trips/${trip.id}/approve`, { comment: '自己批自己' });
  check('申请人不能审批自己的单', zhangSelfApprove.status === 403, JSON.stringify(zhangSelfApprove.data));

  const manager = new Client();
  await manager.login('manager', 'manager123');

  const todo = await manager.get('/api/trips?scope=todo');
  check('经理待办包含该申请', todo.data.items.some((item) => item.id === trip.id), JSON.stringify(todo.data.items?.map((i) => i.id)));

  const rejectNoComment = await manager.post(`/api/trips/${trip.id}/reject`, { comment: '' });
  check('驳回必须填意见（空意见 400）', rejectNoComment.status === 400, JSON.stringify(rejectNoComment.data));

  const approved = await manager.post(`/api/trips/${trip.id}/approve`, { comment: '同意，注意控制成本' });
  check('经理通过后申请变为已通过', approved.status === 200 && approved.data.trip.status === 'approved', JSON.stringify(approved.data));
  check('审批意见已留痕', approved.data.trip.chain[0].comment === '同意，注意控制成本');

  const afterApprove = await manager.post(`/api/trips/${trip.id}/approve`, { comment: '再批一次' });
  check('重复审批返回 409', afterApprove.status === 409, JSON.stringify(afterApprove.data));

  console.log('\n【6】金额不影响审批链（不再加签财务）');
  const lisi = new Client();
  await lisi.login('lisi', '123456');
  const bigCreated = await lisi.post('/api/trips', tripPayload({ destination: '深圳', startDate: tomorrow(20), endDate: tomorrow(22), budget: 20_000 }));
  const bigTrip = bigCreated.data?.trip;
  check('20000 元预算也只有一级审批', bigTrip?.chain.length === 1, JSON.stringify(bigTrip?.chain));
  check('审批人仍是直属上级', bigTrip?.chain[0].label === '直属上级', JSON.stringify(bigTrip?.chain));

  const finance = new Client();
  await finance.login('finance', 'finance123');
  const financeTodo = await finance.get('/api/trips?scope=todo');
  check('财务不再有审批待办', financeTodo.status === 200 && financeTodo.data.items.length === 0, JSON.stringify(financeTodo.data.items?.length));

  const financeApprove = await finance.post(`/api/trips/${bigTrip.id}/approve`, { comment: '越权审批' });
  check('财务不能审批他人申请', financeApprove.status === 403, JSON.stringify(financeApprove.data));

  const bigApprove = await manager.post(`/api/trips/${bigTrip.id}/approve`, { comment: '同意' });
  check('经理通过后大额申请直接生效', bigApprove.data?.trip.status === 'approved', JSON.stringify(bigApprove.data));

  console.log('\n【7】退回修改与重新提交');
  const toReturn = await lisi.post(
    '/api/trips',
    tripPayload({ destination: '天津', startDate: tomorrow(15), endDate: tomorrow(16), budget: 3000 }),
  );
  const returnId = toReturn.data?.trip?.id;

  const returnNoComment = await manager.post(`/api/trips/${returnId}/return`, { comment: '' });
  check('退回必须填意见（空意见 400）', returnNoComment.status === 400, JSON.stringify(returnNoComment.data));

  const returned = await manager.post(`/api/trips/${returnId}/return`, { comment: '请补充客户拜访计划' });
  check('审批人退回成功', returned.data?.trip.status === 'returned', JSON.stringify(returned.data));
  check('退回意见已记录', returned.data?.trip.chain[0].comment === '请补充客户拜访计划');

  const strangerResubmit = await zhang.post(`/api/trips/${returnId}/resubmit`, tripPayload());
  check('他人不能重新提交我的申请', strangerResubmit.status === 403, JSON.stringify(strangerResubmit.data));

  const managerResubmit = await manager.post(`/api/trips/${returnId}/resubmit`, tripPayload());
  check('审批人也不能替申请人重提', managerResubmit.status === 403, JSON.stringify(managerResubmit.data));

  const resubmitted = await lisi.post(
    `/api/trips/${returnId}/resubmit`,
    tripPayload({
      destination: '天津',
      startDate: tomorrow(17),
      endDate: tomorrow(18),
      budget: 4500,
      purpose: '补充三家客户拜访计划后重新提交，含客户现场演示',
    }),
  );
  check('申请人修改后重新提交成功', resubmitted.status === 200 && resubmitted.data.trip.status === 'pending', JSON.stringify(resubmitted.data));
  check('修改后的字段已生效', resubmitted.data.trip.budget === 4500 && resubmitted.data.trip.destination === '天津');
  check('重提后审批链重新生成', resubmitted.data.trip.chain.length === 1 && resubmitted.data.trip.step === 0);
  check(
    '留痕包含重新提交记录',
    resubmitted.data.trip.history.some((item) => item.action === 'resubmit'),
    JSON.stringify(resubmitted.data.trip.history?.map((h) => h.action)),
  );

  const approveAfterResubmit = await manager.post(`/api/trips/${returnId}/approve`, { comment: '这次可以' });
  check('重提后经理可再次审批', approveAfterResubmit.data?.trip.status === 'approved');

  const resubmitApproved = await lisi.post(`/api/trips/${returnId}/resubmit`, tripPayload());
  check('已通过的申请不能重提', resubmitApproved.status === 409, JSON.stringify(resubmitApproved.data));

  console.log('\n【8】数据权限隔离');
  const crossView = await lisi.get(`/api/trips/${trip.id}`);
  check('同级员工不能查看他人申请', crossView.status === 403, JSON.stringify(crossView.data));

  const marketManager = new Client();
  await marketManager.login('manager2', 'manager123');
  const crossDept = await marketManager.get(`/api/trips/${trip.id}`);
  check('其他部门经理不能查看研发部申请', crossDept.status === 403, JSON.stringify(crossDept.data));

  const managerAll = await manager.get('/api/trips?scope=all&pageSize=100');
  const departments = new Set(managerAll.data.items.map((item) => item.department));
  check('经理「全部申请」仅限本部门', managerAll.data.items.length > 0 && !departments.has('市场部'), JSON.stringify([...departments]));

  const employeeUsers = await zhang.get('/api/users');
  check('员工访问用户管理返回 403', employeeUsers.status === 403, JSON.stringify(employeeUsers.data));

  const employeeAll = await zhang.get('/api/trips?scope=all&pageSize=100');
  check('员工请求全部范围自动降级为本人', employeeAll.data.items.every((item) => item.applicantId === 'u_emp1'));

  const financeAll = await finance.get('/api/trips?scope=all&pageSize=100');
  check('财务（只读）可查看全公司申请', financeAll.status === 200 && financeAll.data.total >= 6, JSON.stringify(financeAll.data.total));

  console.log('\n【9】撤回 / 取消 / 删除');
  const toWithdraw = await zhang.post(
    '/api/trips',
    tripPayload({ destination: '广州', startDate: tomorrow(12), endDate: tomorrow(13) }),
  );
  const withdrawId = toWithdraw.data.trip.id;
  const withdrawn = await zhang.post(`/api/trips/${withdrawId}/withdraw`);
  check('待审批申请可撤回', withdrawn.data?.trip.status === 'withdrawn', JSON.stringify(withdrawn.data));

  const withdrawAgain = await zhang.post(`/api/trips/${withdrawId}/withdraw`);
  check('重复撤回返回 409', withdrawAgain.status === 409, JSON.stringify(withdrawAgain.data));

  const cancelPending = await zhang.post(`/api/trips/${withdrawId}/cancel`);
  check('未通过的申请不能取消', cancelPending.status === 409, JSON.stringify(cancelPending.data));

  const cancelApproved = await zhang.post(`/api/trips/${trip.id}/cancel`);
  check('已通过且未开始的行程可取消', cancelApproved.data?.trip.status === 'cancelled', JSON.stringify(cancelApproved.data));

  const otherCancel = await lisi.post(`/api/trips/${trip.id}/cancel`);
  check('他人不能取消我的行程', otherCancel.status === 403, JSON.stringify(otherCancel.data));

  const deleteCancelled = await zhang.remove(`/api/trips/${trip.id}`);
  check('已取消的申请不能删除（保留审计）', deleteCancelled.status === 409, JSON.stringify(deleteCancelled.data));

  const deleted = await zhang.remove(`/api/trips/${withdrawId}`);
  check('已撤回的申请可删除', deleted.status === 200 && deleted.data.ok === true, JSON.stringify(deleted.data));

  const deletedDetail = await zhang.get(`/api/trips/${withdrawId}`);
  check('删除后详情返回 404', deletedDetail.status === 404, JSON.stringify(deletedDetail.data));

  const mineAfterDelete = await zhang.get('/api/trips?scope=mine&pageSize=100');
  check('删除后不再出现在列表里', !mineAfterDelete.data.items.some((item) => item.id === withdrawId));

  const deleteApproved = await lisi.remove(`/api/trips/${bigTrip.id}`);
  check('已通过的申请不能删除', deleteApproved.status === 409, JSON.stringify(deleteApproved.data));

  console.log('\n【10】驳回链路');
  const wangwu = new Client();
  await wangwu.login('wangwu', '123456');
  const toReject = await wangwu.post(
    '/api/trips',
    tripPayload({ destination: '成都', startDate: tomorrow(3), endDate: tomorrow(4), budget: 5000 }),
  );
  const rejectId = toReject.data.trip.id;

  const wrongApprover = await manager.post(`/api/trips/${rejectId}/reject`, { comment: '越权驳回' });
  check('非当前审批人不能驳回', wrongApprover.status === 403, JSON.stringify(wrongApprover.data));

  const rejected = await marketManager.post(`/api/trips/${rejectId}/reject`, { comment: '预算明细不足，补充后重提' });
  check('当前审批人驳回成功', rejected.data?.trip.status === 'rejected', JSON.stringify(rejected.data));
  check('驳回意见已记录', rejected.data?.trip.chain[0].comment === '预算明细不足，补充后重提');

  const resubmitRejected = await wangwu.post(
    `/api/trips/${rejectId}/resubmit`,
    tripPayload({
      destination: '成都',
      startDate: tomorrow(6),
      endDate: tomorrow(7),
      purpose: '按审批意见补充预算明细与客户名单后重新提交',
      budget: 5200,
    }),
  );
  check('已驳回的申请可修改后重提', resubmitRejected.status === 200 && resubmitRejected.data.trip.status === 'pending', JSON.stringify(resubmitRejected.data));

  console.log('\n【11】用户管理');
  const admin = new Client();
  await admin.login('admin', 'admin123');
  const userList = await admin.get('/api/users');
  check('管理员可读取用户列表', userList.status === 200 && userList.data.items.length === 7, JSON.stringify(userList.data.items?.length));

  const createdUser = await admin.post('/api/users', {
    username: 'test01',
    name: '测试员',
    department: '研发部',
    role: 'employee',
    managerId: 'u_mgr1',
    password: 'test123',
  });
  check('管理员创建用户成功', createdUser.status === 201, JSON.stringify(createdUser.data));

  const duplicate = await admin.post('/api/users', {
    username: 'test01',
    name: '重复账号',
    department: '研发部',
    role: 'employee',
    password: 'test123',
  });
  check('重复账号被拒绝', duplicate.status === 400, JSON.stringify(duplicate.data));

  const tester = new Client();
  const testerLogin = await tester.login('test01', 'test123');
  check('新用户可登录', testerLogin.status === 200, JSON.stringify(testerLogin.data));

  const selfDemote = await admin.patch('/api/users/u_admin', { role: 'employee' });
  check('管理员不能修改自己的角色', selfDemote.status === 400, JSON.stringify(selfDemote.data));

  const deactivate = await admin.patch(`/api/users/${createdUser.data.user.id}`, { active: false });
  check('管理员可停用账号', deactivate.status === 200 && deactivate.data.user.active === false);

  const testerMe = await tester.get('/api/auth/me');
  check('停用后会话失效', testerMe.data?.user === null, JSON.stringify(testerMe.data));

  const testerRelogin = await new Client().login('test01', 'test123');
  check('停用账号无法登录', testerRelogin.status === 401, JSON.stringify(testerRelogin.data));

  console.log('\n【12】附件上传 / 下载 / 删除');
  const attachCreated = await zhang.post(
    '/api/trips',
    tripPayload({ destination: '南京', startDate: tomorrow(30), endDate: tomorrow(31), budget: 2600 }),
  );
  const attachTripId = attachCreated.data.trip.id;
  const pdfBytes = Buffer.from(
    '%PDF-1.4\n1 0 obj<</Type /Catalog /Pages 2 0 R>>endobj\n2 0 obj<</Type /Pages /Count 0 /Kids []>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
    'latin1',
  );

  const uploaded = await zhang.upload(`/api/trips/${attachTripId}/attachments`, pdfBytes, '客户邀请函.pdf');
  const firstAttachment = uploaded.data?.attachment;
  check('申请人上传 PDF 附件成功', uploaded.status === 201 && firstAttachment?.name === '客户邀请函.pdf', JSON.stringify(uploaded.data));
  check(
    '附件记录大小与 sha256 指纹',
    firstAttachment?.size === pdfBytes.length && /^[a-f0-9]{64}$/.test(firstAttachment?.sha256 || ''),
    JSON.stringify(firstAttachment),
  );
  check('详情里能看到附件', uploaded.data?.trip?.attachments?.length === 1, JSON.stringify(uploaded.data?.trip?.attachments));

  const download = await zhang.raw(`/api/trips/${attachTripId}/attachments/${firstAttachment.id}`);
  check('附件可下载且内容一致', download.status === 200 && download.buffer.equals(pdfBytes), String(download.status));
  check(
    '下载响应带类型与中文文件名',
    download.headers.get('content-type') === 'application/pdf' &&
      (download.headers.get('content-disposition') || '').includes("filename*=UTF-8''"),
    String(download.headers.get('content-disposition')),
  );

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const pngUpload = await zhang.upload(`/api/trips/${attachTripId}/attachments`, pngBytes, '登机牌.png');
  check('图片附件上传成功', pngUpload.status === 201 && pngUpload.data.attachment.mime === 'image/png', JSON.stringify(pngUpload.data));

  const fakePdf = await zhang.upload(`/api/trips/${attachTripId}/attachments`, Buffer.from('<html>hi</html>'), 'fake.pdf');
  check('文件头与扩展名不符被拒绝', fakePdf.status === 400, JSON.stringify(fakePdf.data));

  const exeUpload = await zhang.upload(`/api/trips/${attachTripId}/attachments`, Buffer.from('MZ\x90\x00binary'), 'virus.exe');
  check('不支持的文件类型被拒绝', exeUpload.status === 400, JSON.stringify(exeUpload.data));

  const emptyUpload = await zhang.upload(`/api/trips/${attachTripId}/attachments`, Buffer.alloc(0), '空文件.pdf');
  check('空文件被拒绝', emptyUpload.status === 400, JSON.stringify(emptyUpload.data));

  const strangerUpload = await lisi.upload(`/api/trips/${attachTripId}/attachments`, pdfBytes, 'x.pdf');
  check('他人不能给我上传附件', strangerUpload.status === 403, JSON.stringify(strangerUpload.data));

  const financeUpload = await finance.upload(`/api/trips/${attachTripId}/attachments`, pdfBytes, 'x.pdf');
  check('财务（只读）不能上传附件', financeUpload.status === 403, JSON.stringify(financeUpload.data));

  const financeDownload = await finance.raw(`/api/trips/${attachTripId}/attachments/${firstAttachment.id}`);
  check('财务可下载全公司申请的附件', financeDownload.status === 200 && financeDownload.buffer.equals(pdfBytes));

  const anonymousUpload = await new Client().upload(`/api/trips/${attachTripId}/attachments`, pdfBytes, 'x.pdf');
  check('未登录不能上传附件', anonymousUpload.status === 401, String(anonymousUpload.status));

  const oversize = Buffer.alloc(8 * 1024 * 1024 + 1024, 0x25);
  const tooBig = await zhang.upload(`/api/trips/${attachTripId}/attachments`, oversize, 'big.pdf');
  check('超过 8MB 的附件返回 413', tooBig.status === 413, String(tooBig.status));

  for (let i = 1; i <= 3; i += 1) {
    await zhang.upload(`/api/trips/${attachTripId}/attachments`, pdfBytes, `补充材料${i}.pdf`);
  }
  const overLimit = await zhang.upload(`/api/trips/${attachTripId}/attachments`, pdfBytes, '第六个.pdf');
  check('超过 5 个附件被拒绝', overLimit.status === 409, JSON.stringify(overLimit.data));

  const cancelledUpload = await zhang.upload(`/api/trips/${trip.id}/attachments`, pdfBytes, 'x.pdf');
  check('已取消的行程不能上传附件', cancelledUpload.status === 409, JSON.stringify(cancelledUpload.data));

  const strangerDelete = await lisi.call('DELETE', `/api/trips/${attachTripId}/attachments/${firstAttachment.id}`);
  check('他人不能删除我的附件', strangerDelete.status === 403, JSON.stringify(strangerDelete.data));

  const removedAttachment = await zhang.call('DELETE', `/api/trips/${attachTripId}/attachments/${firstAttachment.id}`);
  check(
    '申请人删除附件成功',
    removedAttachment.status === 200 && removedAttachment.data.trip.attachments.length === 4,
    JSON.stringify(removedAttachment.data?.trip?.attachments?.length),
  );

  const attachmentDir = path.join(path.dirname(dataFile), 'attachments', encodeURIComponent(attachTripId));
  check(
    '删除后磁盘文件同步清理，其余文件仍在',
    !fs.existsSync(path.join(attachmentDir, `${firstAttachment.id}.pdf`)) &&
      fs.readdirSync(attachmentDir).length === 4,
    attachmentDir,
  );

  const goneDownload = await zhang.raw(`/api/trips/${attachTripId}/attachments/${firstAttachment.id}`);
  check('删除后下载返回 404', goneDownload.status === 404, String(goneDownload.status));

  console.log('\n【13】CSV 导出');
  const mineList = await zhang.get('/api/trips?scope=mine&pageSize=100');
  const csvResponse = await zhang.raw('/api/export/trips.csv?scope=mine');
  const csvText = csvResponse.buffer.toString('utf8');
  const csvLines = csvText.replace(/^\uFEFF/, '').trim().split('\r\n');

  check(
    '导出返回 200 + text/csv',
    csvResponse.status === 200 && (csvResponse.headers.get('content-type') || '').startsWith('text/csv'),
    String(csvResponse.status),
  );
  check('CSV 带 UTF-8 BOM（Excel 不乱码）', csvText.charCodeAt(0) === 0xfeff, String(csvText.charCodeAt(0)));
  check(
    'CSV 表头包含关键列',
    csvLines[0].includes('申请单号') && csvLines[0].includes('费用预算(元)') && csvLines[0].includes('附件数'),
    csvLines[0],
  );
  check('行数 = 本人申请数 + 表头', csvLines.length === mineList.data.total + 1, `${csvLines.length} vs ${mineList.data.total + 1}`);
  check('员工导出只包含本人数据', !csvText.includes('李四') && !csvText.includes('王五'));
  check('导出数量响应头正确', csvResponse.headers.get('x-export-count') === String(mineList.data.total), String(csvResponse.headers.get('x-export-count')));

  const managerCsv = (await manager.raw('/api/export/trips.csv?scope=all')).buffer.toString('utf8');
  check('经理导出仅含本部门数据', managerCsv.includes('张三') && !managerCsv.includes('王五'));

  const financeCsv = await finance.raw('/api/export/trips.csv?scope=all');
  const financeCsvText = financeCsv.buffer.toString('utf8');
  check('财务可导出全公司数据', financeCsv.status === 200 && financeCsvText.includes('王五'));

  const approvedCsv = (await finance.raw('/api/export/trips.csv?scope=all&status=approved')).buffer.toString('utf8');
  const approvedRows = approvedCsv.replace(/^\uFEFF/, '').trim().split('\r\n').length - 1;
  const approvedList = await finance.get('/api/trips?scope=all&status=approved&pageSize=100');
  check('状态筛选在导出中生效', approvedRows === approvedList.data.total, `${approvedRows} vs ${approvedList.data.total}`);

  const anonymousCsv = await new Client().raw('/api/export/trips.csv');
  check('未登录不能导出', anonymousCsv.status === 401, String(anonymousCsv.status));

  await zhang.post(
    '/api/trips',
    tripPayload({
      destination: '=1+1',
      startDate: tomorrow(42),
      endDate: tomorrow(43),
      purpose: '含逗号,A与引号"以及\n换行的需求说明',
    }),
  );
  const trickyCsv = (await zhang.raw('/api/export/trips.csv?scope=mine')).buffer.toString('utf8');
  check('CSV 公式注入被前缀单引号阻断', trickyCsv.includes("'=1+1"), '未找到 \'=1+1');
  check(
    'CSV 逗号 / 引号 / 换行被正确转义',
    trickyCsv.includes('"含逗号,A与引号""以及\n换行的需求说明"'),
    '未找到转义后的单元格',
  );

  console.log('\n【14】安全边界');
  const traversal = await new Client().get('/..%2Fdata%2Fdb.json');
  check('静态资源路径穿越被拒绝', traversal.status === 403, String(traversal.status));

  const badMethod = await zhang.call('PUT', '/api/trips');
  check('不支持的方法返回 405', badMethod.status === 405, String(badMethod.status));

  const spam = new Client();
  let lastStatus = 0;
  for (let i = 0; i < 11; i += 1) {
    const attempt = await spam.login('nobody', `wrong-${i}`);
    lastStatus = attempt.status;
  }
  check('连续错误登录触发限流 429', lastStatus === 429, String(lastStatus));

  const logoutClient = new Client();
  await logoutClient.login('zhangsan', '123456');
  await logoutClient.post('/api/auth/logout');
  const afterLogout = await logoutClient.get('/api/trips');
  check('退出登录后会话失效', afterLogout.status === 401, String(afterLogout.status));

  console.log('\n【15】持久化');
  const dbRaw = fs.readFileSync(dataFile, 'utf8');
  const db = JSON.parse(dbRaw);
  check('数据已落盘（含 users / trips）', Array.isArray(db.users) && Array.isArray(db.trips), 'db.json');
  check('落盘数据包含退回重提的申请', db.trips.some((item) => item.id === returnId && item.history.some((h) => h.action === 'return')));
  check('删除为软删除，审计记录仍在', db.trips.some((item) => item.id === withdrawId && item.deletedAt));
  check(
    '附件元数据已落盘（含 sha256）',
    db.trips.some((item) => (item.attachments || []).some((att) => /^[a-f0-9]{64}$/.test(att.sha256))),
    'db.json 中未找到附件记录',
  );
}

/* ------------------------------------------------------------------ */
/* 收尾                                                                */
/* ------------------------------------------------------------------ */

let failed = 0;
try {
  await run();
} catch (error) {
  failed += 1;
  console.error('\n测试执行异常:', error);
  if (serverLog) console.error('--- 服务端日志 ---\n' + serverLog.slice(-4000));
} finally {
  const failedCases = results.filter((item) => !item.ok);
  failed += failedCases.length;
  console.log('\n─────────────────────────────────────────────');
  console.log(`用例 ${results.length} 个，通过 ${results.length - failedCases.length} 个，失败 ${failedCases.length} 个`);
  if (failedCases.length) {
    console.log('失败用例：');
    for (const item of failedCases) console.log(`  · ${item.name} ${item.detail ? `→ ${item.detail}` : ''}`);
  }
  console.log('─────────────────────────────────────────────\n');
  shutdown();
  process.exit(failed === 0 ? 0 : 1);
}
