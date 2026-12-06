/**
 * 差旅助手 · 工具层
 *
 * 每个工具 = 一个带 schema 的原子能力。要点：
 * 1. 全部复用 domain 的校验与权限（canView / canDecide / validateTripInput），
 *    Agent 不是旁路，永远不会比登录用户本人权限更大；
 * 2. risk=read 直接执行，risk=write 必须先出预览 + 一次性确认；
 * 3. 新增业务能力只需要加一个工具，对话编排逻辑不用改。
 */

import { ApiError } from '../security.js';
import * as domain from '../domain.js';

const findVisibleTrip = (state, user, id) => {
  const trip = state.trips.find((item) => item.id === id && !item.deletedAt);
  if (!trip) throw new ApiError(404, 'NOT_FOUND', '没有找到这条申请');
  if (!domain.canView(user, trip)) throw new ApiError(403, 'FORBIDDEN', '这条申请不在你的可见范围内');
  return trip;
};

const myTrips = (state, user) =>
  state.trips.filter((trip) => !trip.deletedAt && trip.applicantId === user.id);

export const TOOLS = {
  list_my_trips: {
    name: 'list_my_trips',
    title: '查询我的申请',
    risk: 'read',
    run({ state, user }, args = {}) {
      const status = args.status || null;
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 8));
      const all = myTrips(state, user);
      const filtered = status ? all.filter((trip) => trip.status === status) : all;
      filtered.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || b.id.localeCompare(a.id));
      return {
        total: filtered.length,
        status: status || null,
        items: filtered.slice(0, limit).map(domain.presentTrip),
      };
    },
  },

  get_trip: {
    name: 'get_trip',
    title: '查看申请详情',
    risk: 'read',
    run({ state, user }, args = {}) {
      const trip = findVisibleTrip(state, user, String(args.id || ''));
      return { trip: domain.presentTrip(trip) };
    },
  },

  todo_trips: {
    name: 'todo_trips',
    title: '待我审批',
    risk: 'read',
    run({ state, user }) {
      const items = state.trips
        .filter((trip) => !trip.deletedAt && domain.canDecide(user, trip))
        .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
        .map(domain.presentTrip);
      return { total: items.length, items };
    },
  },

  my_summary: {
    name: 'my_summary',
    title: '我的出差统计',
    risk: 'read',
    run({ state, user }) {
      const all = myTrips(state, user);
      const counts = {};
      for (const trip of all) counts[trip.status] = (counts[trip.status] || 0) + 1;
      const approvedAmount = all
        .filter((trip) => trip.status === 'approved')
        .reduce((sum, trip) => sum + (Number(trip.budget) || 0), 0);
      return {
        total: all.length,
        counts,
        approvedAmount,
        pending: counts.pending || 0,
      };
    },
  },

  create_trip: {
    name: 'create_trip',
    title: '提交出差申请',
    risk: 'write',
    editable: ['destination', 'startDate', 'endDate', 'transport', 'budget', 'purpose', 'companions'],
    run({ state, user }, args = {}) {
      const trip = domain.createTrip(state, user, args);
      return { trip: domain.presentTrip(trip) };
    },
  },

  withdraw_trip: {
    name: 'withdraw_trip',
    title: '撤回申请',
    risk: 'write',
    editable: [],
    run({ state, user }, args = {}) {
      const trip = findVisibleTrip(state, user, String(args.id || ''));
      domain.withdrawTrip(state, trip, user);
      return { trip: domain.presentTrip(trip) };
    },
  },

  cancel_trip: {
    name: 'cancel_trip',
    title: '取消行程',
    risk: 'write',
    editable: [],
    run({ state, user }, args = {}) {
      const trip = findVisibleTrip(state, user, String(args.id || ''));
      domain.cancelTrip(state, trip, user);
      return { trip: domain.presentTrip(trip) };
    },
  },

  delete_trip: {
    name: 'delete_trip',
    title: '删除申请',
    risk: 'write',
    editable: [],
    run({ state, user }, args = {}) {
      const trip = findVisibleTrip(state, user, String(args.id || ''));
      domain.deleteTrip(state, trip, user);
      return { trip: domain.presentTrip(trip) };
    },
  },
};

export function getTool(name) {
  const tool = TOOLS[name];
  if (!tool) throw new ApiError(500, 'TOOL_NOT_FOUND', `工具 ${name} 不存在`);
  return tool;
}

export function runTool(name, ctx, args) {
  const tool = getTool(name);
  return tool.run(ctx, args);
}

/** 写操作后的回执摘要：只放真实存在的字段，不回显模型猜测 */
export function summarizeResult(name, result = {}) {
  const trip = result.trip || null;
  if (!trip) return { title: '已完成', lines: [] };
  return {
    tripId: trip.id,
    status: trip.status,
    statusLabel: domain.STATUS_LABEL[trip.status] || trip.status,
    destination: trip.destination,
    startDate: trip.startDate,
    endDate: trip.endDate,
    days: trip.days,
    budget: trip.budget,
    tool: name,
  };
}
