# 差旅通 · 企业差旅申请与审批系统

**一套可运行的企业差旅 Demo：在线出差申请 → 单级审批 → 全链路留痕，附带附件、CSV 导出，以及一个完全独立的差旅助手页面。**

[![Node](https://img.shields.io/badge/Node.js-%E2%89%A518-3c873a?logo=node.js&logoColor=white)](https://nodejs.org)
[![Dependencies](https://img.shields.io/badge/dependencies-0-2f6df6)](#为什么是零依赖)
[![Test](https://github.com/FuzzyPop/enterprise-travel/actions/workflows/test.yml/badge.svg)](https://github.com/FuzzyPop/enterprise-travel/actions/workflows/test.yml)
[![Tests](https://img.shields.io/badge/tests-179%20passed-0f9d58)](#测试)
[![Version](https://img.shields.io/badge/version-1.3.0-6b46c1)](#版本)

![差旅助手](./test/screens/13-agent-page.png)

## 这是什么

两个入口，一套后端：

| 入口 | 地址 | 定位 |
| --- | --- | --- |
| 差旅业务系统 | `http://127.0.0.1:8787/` | 员工提交、审批人处理、财务对账、管理员维护 |
| 差旅助手 | `http://127.0.0.1:8787/agent` | 独立页面，说一句话就能建单 / 查进度 / 撤回 |

- **业务侧**：申请提交、直属上级审批（通过 / 退回修改 / 驳回）、撤回 / 取消 / 删除 / 改单重提、附件留档、CSV 导出、审批时间线。
- **助手侧**：自然语言解析中文日期与预算（「下周三」「三天」「预算三千」），缺字段就追问，出确认卡，确认后提交；工具链路复用业务系统的校验与权限。
- **零依赖**：不需要 `npm install`，不需要构建，不需要数据库，克隆下来 `node server.js` 就能跑。

> 数据库就是 `data/db.json`，附件在 `data/attachments/`，助手会话在 `data/agent/`；删掉 `data/` 重启即恢复演示数据。

## 快速开始

```bash
git clone https://github.com/FuzzyPop/enterprise-travel.git
cd enterprise-travel
node server.js
```

打开 <http://127.0.0.1:8787>（业务系统）和 <http://127.0.0.1:8787/agent>（差旅助手）。

> Windows 下如果 npm 提示「禁止运行脚本」，是 `npm.ps1` 被执行策略拦截，直接用 `node server.js` 即可，效果一样。

**演示账号**（登录页可点击自动填入）：

| 账号 | 密码 | 角色 | 说明 |
| --- | --- | --- | --- |
| `zhangsan` | `123456` | 员工 | 研发部，直属上级王建国 |
| `lisi` | `123456` | 员工 | 研发部，有 2 条不同状态的申请 |
| `wangwu` | `123456` | 员工 | 市场部，有一条「已退回」可体验修改重提 |
| `manager` | `manager123` | 部门经理 | 王建国，研发部审批人 |
| `manager2` | `manager123` | 部门经理 | 赵敏，市场部审批人 |
| `finance` | `finance123` | 财务总监 | 李慧，只读查看全公司（不参与审批） |
| `admin` | `admin123` | 系统管理员 | 用户管理、全公司数据、审批兜底 |

## 功能一览

### 差旅业务系统

| 模块 | 能力 |
| --- | --- |
| 登录 | 账号密码、8 小时会话、登录限流、演示账号一键填入 |
| 工作台 | 我的申请 / 待审批 / 已通过 / 已退回指标卡、待办快捷处理、即将出行 |
| 新建申请 | 目的地、日期、交通、随行、事由、预算、行程（≤10 行）、自动算天数 |
| 我的出差 | 状态标签 + 搜索 + 分页 + 详情 + 导出 CSV |
| 待我审批 | 只看当前节点是我的申请，显示金额与等待时长 |
| 审批 | 通过 / 退回修改 / 驳回；退回与驳回强制填意见；重复、越权审批被拦截 |
| 留痕 | 提交 / 退回 / 重提 / 撤回 / 取消 / 审批，全部带人、时间、意见 |
| 自助操作 | 待审批可撤回；已通过未开始可取消；已撤回/退回/驳回可改单重提或软删除 |
| 全部申请 | 经理看本部门、财务/管理员看全公司，支持部门/状态/关键词筛选 |
| 用户管理 | 新建用户、改角色/部门/直属上级、停用、重置密码 |
| 附件 | 行程单/邀请函上传下载，文件头校验、8MB×5 个、中文名不乱码 |
| 导出 | 当前筛选结果导出 CSV（BOM + CRLF，Excel 直接打开） |

### 差旅助手（独立页面 `/agent`）

| 场景 | 你说 | 它做 |
| --- | --- | --- |
| 建单 | 「下周三去上海见客户，三天，预算三千，高铁」 | 解析目的地/日期/天数/预算/交通，缺什么问什么，出确认卡 |
| 查进度 | 「我有哪些申请」「上海那单怎么样了」 | 列表 / 说明现在卡在谁手上 |
| 撤回 | 「撤回上海那单」 | 仅对本人待审批单出确认卡 |
| 取消 / 删除 | 「取消北京那单」「删掉广州那单」 | 按状态规则判断，能办才出确认卡 |
| 改单 | 「改一下广州那单」 | 提示去业务系统改完重提 |

**刻意不做**：不代替审批、不操作他人申请、不做批量通过、不猜事实（单号/金额/状态只来自工具返回）。

**护栏**：写操作预览卡可改字段 → 一次性确认令牌（10 分钟）→ 幂等执行；字段白名单拦截 `status`/`id` 篡改；提示词注入直接拒绝；每次工具调用写审计。

## 截图

| 工作台 | 新建申请 |
| --- | --- |
| ![工作台](./test/screens/02-dashboard-employee.png) | ![新建申请](./test/screens/04-new-trip.png) |

| 申请详情 · 附件与时间线 | 待我审批 |
| --- | --- |
| ![详情](./test/screens/05-trip-detail.png) | ![待办](./test/screens/06-todo-list.png) |

| 已退回（可改单重提） | 审批人视角 |
| --- | --- |
| ![已退回](./test/screens/10-returned-detail.png) | ![审批](./test/screens/12-manager-detail.png) |

| 差旅助手 | 一句话建单 · 确认卡 |
| --- | --- |
| ![助手](./test/screens/13-agent-page.png) | ![确认](./test/screens/14-agent-confirm.png) |

## 部署

### Docker（推荐）

```bash
docker build -t enterprise-travel .
docker run -d --name travel -p 8787:8787 -v travel-data:/app/data enterprise-travel
```

打开 <http://127.0.0.1:8787>。`/app/data` 建议挂载卷，否则容器重建会丢数据。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 容器/云主机部署时设为 `0.0.0.0` |
| `PORT` | `8787` | 监听端口 |
| `DATA_FILE` | `<项目>/data/db.json` | 主数据文件 |
| `ATTACHMENTS_DIR` | `<DATA_FILE 目录>/attachments` | 附件目录 |
| `AGENT_DIR` | `<DATA_FILE 目录>/agent` | 助手会话目录 |
| `LOG_REQUESTS` | `1` | 设为 `0` 关闭访问日志 |

### 免费云主机

Render / Railway / Fly.io 都能直接跑 Docker：

1. 新建 Web Service，选择本仓库；
2. 运行环境选 Docker（会自动使用根目录 `Dockerfile`）；
3. 环境变量加 `HOST=0.0.0.0`（端口用平台注入的 `PORT`）；
4. 注意免费实例磁盘是临时的，重启后数据回到演示数据；要持久化请挂载卷或换 SQLite。

## 架构

```
浏览器
 ├── /            业务系统 SPA（public/，原生 JS，无框架无构建）
 └── /agent       差旅助手独立页（public/agent/，独立 HTML/CSS/JS）

Node.js 单进程（server.js）
 ├── 路由 / 会话 / 静态资源 / 附件 / CSV
 ├── lib/domain.js      领域逻辑：校验、审批链、状态机、权限、附件、CSV
 ├── lib/store.js       JSON 原子写（tmp + rename，损坏自动备份）
 └── lib/agent/         助手：nlu（理解）→ tools（能力）→ policy（确认/审计）→ index（编排）

data/
 ├── db.json            用户 + 申请 + 审计
 ├── attachments/       附件，按单号分目录
 └── agent/             助手会话，按用户分文件
```

**助手工具层复用 `domain`**：`canView` / `canDecide` / `validateTripInput` 全部走同一份实现，助手不会比登录用户权限更大；接大模型时只替换「理解层」，确认、权限、审计都不用动。

## 接口

统一前缀 `/api`，JSON + Cookie 会话（`et_sid`，HttpOnly + SameSite=Lax）。

<details>
<summary>业务接口</summary>

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/auth/login` | 登录（5 分钟 10 次限流） |
| POST | `/auth/logout` | 退出 |
| GET | `/auth/me` | 当前用户 |
| GET | `/meta` | 字典：交通方式、部门、角色、状态、附件限制 |
| GET | `/dashboard` | 工作台统计 |
| GET | `/trips?scope=mine\|todo\|processed\|all` | 申请列表 |
| POST | `/trips` | 新建申请 |
| GET | `/trips/:id` | 详情（含审批链、时间线、附件） |
| POST | `/trips/:id/approve` | 通过 |
| POST | `/trips/:id/return` | 退回修改（意见必填） |
| POST | `/trips/:id/reject` | 驳回（意见必填） |
| POST | `/trips/:id/resubmit` | 修改后重新提交 |
| POST | `/trips/:id/withdraw` | 撤回 |
| POST | `/trips/:id/cancel` | 取消 |
| DELETE | `/trips/:id` | 软删除 |
| POST | `/trips/:id/attachments` | 上传附件 |
| GET | `/trips/:id/attachments/:aid` | 下载附件 |
| DELETE | `/trips/:id/attachments/:aid` | 删除附件 |
| GET | `/export/trips.csv` | 导出筛选结果 |
| GET | `/users`、`POST /users`、`PATCH /users/:id` | 用户管理（管理员） |
| GET | `/health` | 健康检查 |

</details>

<details>
<summary>助手接口（v1）</summary>

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/agent/v1/me` | 当前用户 + 会话列表 |
| POST | `/agent/v1/threads` | 新建会话 |
| GET | `/agent/v1/threads/:id` | 会话消息 + 待确认动作 |
| PATCH | `/agent/v1/threads/:id` | 重命名 |
| DELETE | `/agent/v1/threads/:id` | 删除 |
| POST | `/agent/v1/threads/:id/messages` | 发消息（`Accept: text/event-stream` 走 SSE） |
| POST | `/agent/v1/threads/:id/confirm` | 确认执行（令牌 + 字段补丁） |
| POST | `/agent/v1/threads/:id/cancel` | 放弃确认 |
| GET | `/agent/v1/audit` | 审计（管理员） |

</details>

错误格式统一：`{ "error": { "code": "VALIDATION", "message": "…", "details": ["…"] } }`。

## 测试

```bash
node test/smoke.mjs         # 110 个业务用例
node test/agent.mjs         # 69 个助手用例
npm test                    # 依次跑上面两套
node test/ui-capture.mjs    # 需要本机 Chrome，输出 test/screens/*.png（只读，不改数据）
```

两套测试都会各自在独立端口起实例，用临时数据文件 / 临时附件目录 / 临时会话目录，不影响 `data/`。

覆盖重点：

- 业务：登录限流、字段校验、单级审批、退回重提、撤回/取消/删除、权限隔离、附件类型伪装与超限、CSV 转义与公式注入、持久化；
- 助手：NLU 意图与槽位（中文日期/预算）、多轮补槽、预览不落库、确认令牌、幂等、TTL 过期、跨用户隔离、提示词注入、SSE 事件流、审计。

## 一些设计取舍

| 决策 | 原因 |
| --- | --- |
| **单级审批**（直属上级，不看金额） | 业务要求：大额不走财务加签；财务是只读角色 |
| **软删除**（`deletedAt`） | 不合规申请不能一键抹掉，保留审计 |
| **附件存本地磁盘** | 单机 Demo 够用；上云可换对象存储，元数据模型不变 |
| **助手页面独立、部署不拆** | 页面与前端代码零共享，工具复用同一后端；将来拆独立部署只改 `api.js` 的 baseURL |
| **规则引擎优先，LLM 可插拔** | 零依赖、离线可跑、可单测；理解层是唯一替换点 |
| **写操作必须确认** | Copilot 而非 Autopilot：预览卡 + 一次性令牌 + 幂等 |

### 为什么是零依赖

没有 `npm install`、没有 `node_modules`、没有构建产物。所有能力用 Node 内置模块实现：`http`、`crypto`（scrypt 密码哈希）、`fs`（原子写）。这让项目在受限环境（比如公司电脑装不了包）也能直接跑。

## 目录结构

```
enterprise-travel/
├── server.js            # HTTP 服务、路由、会话、静态资源、附件、导出、助手 BFF
├── lib/
│   ├── domain.js        # 校验、审批链、状态流转、权限、附件、CSV
│   ├── security.js      # scrypt 哈希、会话 id、Cookie 解析、ApiError
│   ├── store.js         # JSON 原子存储
│   ├── seed.js          # 演示数据（7 账号 / 6 申请 / 2 附件）
│   └── agent/
│       ├── nlu.js       # 意图与槽位解析
│       ├── tools.js     # 原子工具（复用 domain）
│       ├── policy.js    # 确认令牌、TTL、字段白名单、审计
│       ├── threads.js   # 会话持久化
│       └── index.js     # 编排
├── public/
│   ├── index.html / app.js / styles.css     # 业务系统
│   └── agent/                               # 助手独立页面
│       ├── index.html / app.css
│       └── app.js / api.js / render.js
├── test/
│   ├── smoke.mjs / agent.mjs / ui-capture.mjs
│   └── screens/         # 截图
├── data/                # 运行时生成（已 gitignore）
├── PRD.md               # 产品需求文档
└── README.md
```

## 已知限制

- 单人单进程、JSON 文件存储；并发大或上线生产建议换 SQLite/PostgreSQL；
- 登录会话在内存，重启需重新登录（助手聊天记录已落盘）；
- 审批固定单级，暂不支持多级/会签；
- 附件、CSV、助手都按单机 Demo 设计（附件不共享、导出不分页、助手规则引擎）；
- 助手不代审批，也不做批量通过这类高风险自动化。

## Roadmap

- [ ] 助手接大模型（OpenAI 兼容 / 本地模型），只替换理解层
- [ ] 审批助手：待办速览、退回意见草稿、逐条确认
- [ ] 主动性：每日简报、超时催办、出行提醒
- [ ] 附件对象存储 + 病毒扫描
- [ ] CSV 流式导出
- [ ] SQLite/PostgreSQL 存储层

## 文档

- 产品需求：[PRD.md](./PRD.md)（角色权限矩阵、状态机、业务规则、接口清单、版本规划）
- 交互截图：`test/screens/`

## 说明

本项目为演示用途，账号密码与数据均为虚构，请勿直接用于生产环境。
