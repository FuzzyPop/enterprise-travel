import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { hashPassword, newId } from './security.js';
import { addDays, applyDecision, createTrip, todayStr } from './domain.js';

const hoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
const daysAgo = (days) => hoursAgo(days * 24);

/* ------------------------------------------------------------------ */
/* 演示附件：现场生成可下载的最小 PDF（ASCII 内容，避免字体依赖）        */
/* ------------------------------------------------------------------ */

const pdfEscape = (text) => String(text).replace(/([\\()])/g, '\\$1');

function buildDemoPdf(title, lines) {
  const parts = [`BT /F1 18 Tf 56 780 Td (${pdfEscape(title)}) Tj ET`];
  lines.forEach((line, index) => {
    parts.push(`BT /F1 11 Tf 56 ${746 - index * 18} Td (${pdfEscape(line)}) Tj ET`);
  });
  const stream = parts.join('\n');

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

function attachDemoPdf(attachmentsDir, trip, uploader, { name, title, lines, at }) {
  const buffer = buildDemoPdf(title, lines);
  const attachment = {
    id: newId('att'),
    name,
    ext: 'pdf',
    mime: 'application/pdf',
    size: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    uploadedById: uploader.id,
    uploadedByName: uploader.name,
    uploadedAt: at,
  };
  const dir = path.join(attachmentsDir, encodeURIComponent(trip.id));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${attachment.id}.pdf`), buffer);
  trip.attachments.push(attachment);
  return attachment;
}

/**
 * 首次启动种子数据：
 * 2 个部门 / 7 个账号 / 6 条覆盖不同状态的申请，以及 2 个演示附件。
 * 传入 attachmentsDir 时会把演示 PDF 真正写到磁盘，保证附件可下载。
 */
export function seedData(attachmentsDir) {
  const mk = (id, username, name, department, role, managerId, password) => {
    const { salt, hash } = hashPassword(password);
    const at = daysAgo(90);
    return {
      id,
      username,
      name,
      department,
      role,
      managerId,
      active: true,
      passwordSalt: salt,
      passwordHash: hash,
      createdAt: at,
      updatedAt: at,
    };
  };

  const users = [
    mk('u_admin', 'admin', '系统管理员', '行政部', 'admin', null, 'admin123'),
    mk('u_mgr1', 'manager', '王建国', '研发部', 'manager', null, 'manager123'),
    mk('u_mgr2', 'manager2', '赵敏', '市场部', 'manager', null, 'manager123'),
    mk('u_fin', 'finance', '李慧', '财务部', 'finance', null, 'finance123'),
    mk('u_emp1', 'zhangsan', '张三', '研发部', 'employee', 'u_mgr1', '123456'),
    mk('u_emp2', 'lisi', '李四', '研发部', 'employee', 'u_mgr1', '123456'),
    mk('u_emp3', 'wangwu', '王五', '市场部', 'employee', 'u_mgr2', '123456'),
  ];

  const state = { users, trips: [], meta: { seededAt: new Date().toISOString(), schema: 1 } };
  const find = (id) => users.find((user) => user.id === id);
  const today = todayStr();

  const create = (applicantId, data, createdAt) => {
    const trip = createTrip(state, find(applicantId), data);
    trip.createdAt = createdAt;
    trip.updatedAt = createdAt;
    trip.history[0].at = createdAt;
    return trip;
  };

  // 1) 张三：待审批（研发部单级审批待办）
  const shanghaiTrip = create(
    'u_emp1',
    {
      destination: '上海',
      startDate: addDays(today, 4),
      endDate: addDays(today, 6),
      purpose: '客户现场交付支持，配合上线验收与问题复盘',
      transport: '高铁',
      companions: '',
      budget: 3200,
      itinerary: [
        { date: addDays(today, 4), city: '上海', plan: '上午客户现场沟通，下午环境部署' },
        { date: addDays(today, 5), city: '上海', plan: '上线验收与问题复盘' },
      ],
    },
    hoursAgo(2),
  );

  // 2) 李四：已通过（不论金额大小，统一由直属上级审批）
  const approvedBig = create(
    'u_emp2',
    {
      destination: '深圳',
      startDate: addDays(today, 10),
      endDate: addDays(today, 13),
      purpose: '参加行业峰会并拜访华南区重点客户',
      transport: '飞机',
      companions: '张三',
      budget: 15000,
      itinerary: [{ date: addDays(today, 10), city: '深圳', plan: '峰会签到与展台交流' }],
    },
    daysAgo(5),
  );
  applyDecision(approvedBig, find('u_mgr1'), 'approve', '同意，注意控制差旅成本', hoursAgo(108));

  // 3) 王五：已驳回
  const rejected = create(
    'u_emp3',
    {
      destination: '成都',
      startDate: addDays(today, 3),
      endDate: addDays(today, 5),
      purpose: '西南区渠道商走访与季度销售复盘',
      transport: '飞机',
      companions: '',
      budget: 8000,
      itinerary: [],
    },
    daysAgo(3),
  );
  applyDecision(rejected, find('u_mgr2'), 'reject', '预算明细不足，请补充客户名单与行程安排后重新提交', hoursAgo(60));

  // 4) 张三：已通过（单级审批，可用于演示「取消行程」）
  const upcoming = create(
    'u_emp1',
    {
      destination: '北京',
      startDate: addDays(today, 20),
      endDate: addDays(today, 22),
      purpose: '总部季度技术分享会，汇报平台架构升级方案',
      transport: '高铁',
      companions: '',
      budget: 2600,
      itinerary: [{ date: addDays(today, 21), city: '北京', plan: '技术分享会主题演讲' }],
    },
    daysAgo(7),
  );
  applyDecision(upcoming, find('u_mgr1'), 'approve', '同意，提前订票', hoursAgo(150));

  // 5) 李四：待审批（大额也只走直属上级）
  create(
    'u_emp2',
    {
      destination: '杭州',
      startDate: addDays(today, 8),
      endDate: addDays(today, 9),
      purpose: '与阿里云团队对接联合解决方案，洽谈年度合作',
      transport: '高铁',
      companions: '',
      budget: 20000,
      itinerary: [{ date: addDays(today, 8), city: '杭州', plan: '技术对接会与商务洽谈' }],
    },
    hoursAgo(26),
  );

  // 6) 王五：已退回（审批人退回修改，申请人可编辑后重新提交）
  const returned = create(
    'u_emp3',
    {
      destination: '广州',
      startDate: addDays(today, 12),
      endDate: addDays(today, 13),
      purpose: '参加广州客户年度答谢会并跟进续约事宜',
      transport: '飞机',
      companions: '',
      budget: 5000,
      itinerary: [],
    },
    daysAgo(2),
  );
  applyDecision(returned, find('u_mgr2'), 'return', '行程安排不完整，请补充客户拜访计划后重新提交', hoursAgo(40));

  // 7) 演示附件：真实写入磁盘的 PDF，详情页可直接下载
  if (attachmentsDir) {
    attachDemoPdf(attachmentsDir, shanghaiTrip, find('u_emp1'), {
      name: '客户邀请函.pdf',
      title: 'CUSTOMER INVITATION LETTER',
      lines: [
        'To: R&D Department, Demo Technology Co., Ltd.',
        'We hereby invite Mr. Zhang San to visit our Shanghai office for the',
        `platform go-live acceptance from ${shanghaiTrip.startDate} to ${shanghaiTrip.endDate}.`,
        '',
        'Contact: Mr. Chen  /  +86 21 0000 0000',
        '',
        'This document is generated for the travel approval demo.',
      ],
      at: hoursAgo(1.9),
    });

    attachDemoPdf(attachmentsDir, approvedBig, find('u_emp2'), {
      name: '机票行程单.pdf',
      title: 'FLIGHT ITINERARY',
      lines: [
        'Passenger: Li Si',
        `Route: Beijing - Shenzhen - Beijing  (${approvedBig.startDate} ~ ${approvedBig.endDate})`,
        'Flight: CA1301  /  Departure 08:30',
        'Booking reference: DEMO7X2K',
        '',
        'This document is generated for the travel approval demo.',
      ],
      at: hoursAgo(107),
    });
  }

  return state;
}
