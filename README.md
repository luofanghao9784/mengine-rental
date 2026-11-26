# Mengine 租住（mengine-rental）

**智慧公寓与房屋租赁经营工作台** —— 面向分散式整租/合租运营商与集中式公寓品牌的多租户 SaaS 业务系统，覆盖房源房态、租客与房东全生命周期签约、财务账务清算、审批风控、智能硬件运维、客源 CRM 及细粒度组织权限治理。

---

## 核心功能模块

| 模块 | 主要能力 |
| --- | --- |
| **租赁管理** | 整租管理、合租管理、集中管理（列表 / 房态图 / 经典分屏三视图、登记房东与项目、登记租客、退/转/换/续/延、双端管家与收出房业务员分工、批量调价/转员/门店转移）、储备房源、储备客源、巡房管理、维修保洁、智能硬件（门锁/电表/冷热水表/采集器） |
| **合同管理** | 租客合同、房东合同、企业合同、电子合同模板、租前/租后双门审核与履约状态机 |
| **财务管理** | 流水账、欠款统计、收支计划、代付管理、开票管理、财务审核与高敏账务红冲审计提醒 |
| **审批中心** | 业务审批（签前/签后/退房/定金/交割/维修入账）、储备审批、申请管理与多级审批流 |
| **扩展业务能力** | 房源批量核验、装修报表与审核入账、供应商与工人台账、房间资产管理与物品工单、酒店短租订单 |
| **协同与治理** | 人事行政（人事/薪资/考勤/库房）、微信管理、营销推广（代金券/推广渠道）、商务中心、统计报表、系统设置（店面/员工授权/核心字段脱敏/字典/回收站/黑名单） |

---

## 技术架构与安全设计

### 技术栈

- **工程架构**：`pnpm` Monorepo Workspace + TypeScript 5.7
- **前端应用（`@mengine/web`）**：Next.js 15（App Router）、React 19、Tailwind CSS、TanStack Query v5、Lucide Icons
- **后端服务（`@mengine/api`）**：NestJS 11、Fastify 5、Prisma 6、Zod、Decimal.js、ioredis
- **数据基础设施**：PostgreSQL 16 + Redis 7
- **测试框架**：Vitest 3 + 无头 Chrome（CDP）端到端 UI 自动化测试

### 多租户与安全基线

1. **数据库级强租户隔离**：PostgreSQL 16 全业务表启用 `ENABLE + FORCE ROW LEVEL SECURITY (RLS)`，通过会话上下文隔离租户数据；运行时严格分离应用角色（`mengine_app`，`NOBYPASSRLS`）与结构迁移角色（`mengine_migrator`）。
2. **细粒度权限与数据范围控制**：基于 RBAC 权限码与 5 级数据范围（仅本人 / 门店分组 / 所属门店 / 同城跨门店 / 全企业），支持收房业务员、出房业务员、协助人员与房源/出房双端管家权限拆分。
3. **敏感信息保护**：手机号、证件号、收款账号等 PII 字段采用 AES 加密存储与盲索引检索，并支持按岗位配置核心字段脱敏展示。
4. **账务精度与并发防护**：财务金额统一使用高精度十进制计算与乐观锁版本控制，防止并发写冲突与精度漂移。

---

## 目录结构

```text
mengine-rental/
├── apps/
│   ├── api/                 # NestJS + Fastify 后端 API 服务（默认端口 4000）
│   └── web/                 # Next.js 15 App Router 前端工作台（默认端口 3000）
├── packages/
│   ├── contracts/           # 共享权限码、RBAC 目录与 Zod 请求/响应契约
│   ├── database/            # Prisma Schema、数据库初始化/迁移脚本与 RLS 隔离测试
│   └── domain-rules/        # 核心租赁、合同、财务与数据范围业务规则引擎
├── docs/
│   └── architecture/        # 数据库架构 SQL、RLS 约束与参考种子定义
├── tests/
│   └── e2e/                 # Tier 1–5 分层端到端集成、安全对抗与无头浏览器测试套件
├── docker-compose.yml       # 本地 PostgreSQL 16 与 Redis 7 编排文件
└── .env.example             # 环境变量模板
```

---

## 本地快速启动

### 1. 环境准备

- Node.js `>= 20.x`
- pnpm `9.15+`
- Docker & Docker Compose

### 2. 安装依赖与配置环境变量

```bash
pnpm install
cp .env.example .env
```

> 生产部署时请务必替换 `.env` 中的 `JWT_SECRET`、`JWT_REFRESH_SECRET`、`PII_ENCRYPTION_KEY` 与 `PII_BLIND_INDEX_KEY`。

### 3. 启动数据库与初始化数据

```bash
# 启动 PostgreSQL 16 (127.0.0.1:5432) 与 Redis 7 (127.0.0.1:6379)
pnpm db:up

# 生成 Prisma Client
pnpm db:generate

# 初始化数据库表结构、RLS 策略与演示租户数据
pnpm db:bootstrap
```

### 4. 启动前后端服务

**开发模式（热重载）：**

```bash
# 终端 1：启动后端 API（http://127.0.0.1:4000）
pnpm dev:api

# 终端 2：启动前端 Web（http://localhost:3000）
pnpm dev:web
```

**生产构建与启动：**

```bash
pnpm build
pnpm --filter @mengine/api start
pnpm --filter @mengine/web start
```

访问 `http://localhost:3000`，可使用本地演示管理员账号登录体验：

- 账号：`admin@demo.local`
- 密码：`DemoPass123!`

---

## 常用脚本与测试验证

| 命令 | 说明 |
| --- | --- |
| `pnpm typecheck` | 全仓 TypeScript 类型检查（全部 5 个子包） |
| `pnpm test` | 运行领域规则单元测试、PostgreSQL RLS 租户隔离测试与 API 集成测试。每套数据库测试开始前会把本机 `mengine_rental` 的业务表截断并重放到 bootstrap 种子（保留 `_prisma_migrations`）；API 文件串行执行，避免共享 `AUDIT_GATE` 与唯一键互相覆盖 |
| `pnpm test:all` | **从干净库跑完全部测试的唯一入口**：`db:bootstrap --reset`、`seed:qft`、`pnpm test`，再启动已编译 API 与 Web，跑完 Tier 1–5。需要本机 PostgreSQL、Redis，以及 `E2E_CHROME_PATH` 或 PATH 上的 Chrome/Chromium |
| `pnpm build` | 按依赖顺序编译全部共享包、后端服务与 Next.js 前端生产包 |
| `E2E_CHROME_PATH=<chrome> ./node_modules/.bin/vitest run --config tests/e2e/vitest.config.ts` | 只跑 Tier 1–5（需已启动 DB、`:4000` 的编译后 API、`:3000` Web）。API 请用 `node apps/api/dist/main.js`：`tsx` 不发射装饰器元数据，守卫注入会失败 |
| `pnpm db:down` | 停止本地 Docker 数据库与 Redis 容器 |

### 分层 E2E 测试覆盖

- **Tier 1**：核心租赁业务主流程（员工与角色、管家/业务员批量流转、门店转移、房东/租客全生命周期、运维与扩展子模块）
- **Tier 2**：参数边界、跨租户 RLS 隔离、跨门店权限与状态机非法跃迁校验
- **Tier 3**：跨模块数据一致性联动验证
- **Tier 4**：真实经营闭环场景 + 无头 Chrome 前端页面渲染与视觉规范检查
- **Tier 5**：白盒安全对抗与权限绕过防护门禁

演示种子 `seed_company_defaults()` 的 `AUDIT_GATE.contract_gates` 为 `tenantsAfter: true`、`housingAfter: true`。签署进入 `PENDING_AFTER_AUDIT`（审核中）；审批通过后合同才是 `ACTIVE`（在租中）。续租、延期、退房、转租都要求在租中。端到端用例在签署后完成签后审批，再断言在租中或已退租。签后审核保持种子里的开启状态。

---

## 关键环境变量说明

| 变量名 | 默认示例（仅限本地开发） | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql://mengine_app:...@127.0.0.1:5432/mengine_rental` | 运行时数据库连接（非超级用户 `NOBYPASSRLS` 角色） |
| `MIGRATOR_DATABASE_URL` | `postgresql://mengine_migrator:...@127.0.0.1:5432/mengine_rental` | 仅用于 Schema 初始化与迁移的高权限连接 |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis 缓存与会话存储地址 |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | `32+ 字节随机密钥` | Access / Refresh Token 签名密钥 |
| `PII_ENCRYPTION_KEY` / `PII_BLIND_INDEX_KEY` | `64 位十六进制密钥` | 敏感字段对称加密与盲索引密钥 |
| `DEPLOYMENT_MODE` | `multi_tenant` | 部署模式 |
| `API_PORT` | `4000` | 后端 API 监听端口 |
| `API_INTERNAL_URL` | `http://127.0.0.1:4000` | Next.js 服务端代理后端 API 地址 |
| `MENGINE_ALLOW_DEMO_DB_RESET` | 未设置 | 设为 `1` 时，测试重置允许连接非本机或非 `mengine_rental` 的库。默认只接受 `localhost` / `127.0.0.1` 上的 `mengine_rental` |
