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
│   ├── database/            # Prisma Schema（唯一模型）、版本化迁移（含 RLS/角色/GRANT）与种子脚本
│   └── domain-rules/        # 核心租赁、合同、财务与数据范围业务规则引擎
├── docs/
│   └── architecture/        # 架构说明、参考种子 SQL；可执行 DDL 在 packages/database/prisma/migrations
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

> 开发环境未配置密钥时会使用 `.env.example` 中的默认值，并在 API 启动时打印 `[mengine-security] WARNING`。
> `NODE_ENV=production` 时，若 `JWT_SECRET`、`PII_ENCRYPTION_KEY`、`PII_BLIND_INDEX_KEY`、`CORS_ORIGINS`、`IOT_WEBHOOK_HMAC_SECRET` 或 `mengine_app` 数据库密码缺失，或仍等于这些开发默认值，API 会拒绝启动。
> PII 加解密仍直接使用 64 位十六进制密钥的 32 字节（AES-256-GCM / HMAC-SHA256，无额外派生）。已有密文必须继续配置当初加密它的那把密钥；换成新密钥后旧数据无法解密。

### 3. 启动数据库、迁移与种子

结构迁移和种子数据是两条命令。迁移只改 schema（含 RLS、角色和 GRANT）；`db:seed` 才写入平台目录和演示租户。

```bash
# 启动 PostgreSQL 16 (127.0.0.1:5432) 与 Redis 7 (127.0.0.1:6379)
pnpm db:up

# 生成 Prisma Client
pnpm db:generate

# 空库：按版本顺序执行迁移（部署用这条，不会交互，也不会写演示数据）
pnpm db:migrate

# 平台权限/IoT 目录 + Clean-Room 演示租户（可重复执行；不要对正式生产库执行）
pnpm db:seed
```

`pnpm db:bootstrap` 只是空库上的 `db:migrate` + `db:seed`。它不再在“表已经存在”时跳过 DDL。已经按旧脚本初始化过的库请走下面的升级步骤，不要再跑 bootstrap。

本地根据 `schema.prisma` 起草下一支迁移（会连影子库做 diff）：

```bash
pnpm db:migrate:dev -- --name <change_name>
```

`db:migrate:dev` 只会生成 Prisma 能表达的表、列和索引。新建租户表时，必须在同一支 `migration.sql` 里补上 `ENABLE` + `FORCE ROW LEVEL SECURITY` 和 `tenant_isolation_*` 策略。`20251126000100_index_names_and_default_privileges` 已为 `mengine_migrator` 之后新建的表和序列预授予 `mengine_app` 的 DML，但不会自动创建 RLS 策略；追加写的表还要再 `REVOKE UPDATE, DELETE`。

为什么用 Prisma Migrate，而不是另写一套迁移器：仓库已经依赖 Prisma 6；`migrate deploy` 和 `migrate resolve --applied` 就是版本历史和“已有库打基线、不重放 SQL”的现成能力。对当前 schema 实测，Prisma 6.19 的 diff 不会删除迁移 SQL 里的 RLS 策略、CHECK、部分唯一索引、触发器或函数，所以这些对象写在 `migration.sql` 里会随历史回放保留。应用角色的口令不是 schema，不进迁移文件。

### 3.1 已有部署升级（含当前测试环境）

适用于已经用旧 `pnpm db:bootstrap` 初始化、数据要保留的 PostgreSQL 16 库（测试环境即 `ba1b885` 上 bootstrap 的结果：`01-schema.sql` + `02-rls-and-constraints.sql` + `03-seed-reference.sql` + 演示种子）。基线 SQL 与该结果相同，因此只登记、不重放。

不要 `DROP DATABASE`，不要 `db:bootstrap --reset`，不要在未打基线时执行 `pnpm db:migrate`（它会拒绝，避免把 `CREATE TABLE` 再跑一遍）。

```bash
# 1. 拉下含 prisma/migrations 的代码，安装依赖
pnpm install
cp -n .env.example .env   # 已有 .env 就不要覆盖

# 2. .env 里两套连接都要在：
#    DATABASE_URL          = mengine_app（NOBYPASSRLS，运行时）
#    MIGRATOR_DATABASE_URL = mengine_migrator（只跑迁移；需能 CREATE ROLE / DDL）

# 3. 生成 Client
pnpm db:generate

# 4. 打基线并部署基线之后的迁移（索引改名 + 默认权限，不改业务行）
pnpm db:migrate:baseline
```

`db:migrate:baseline` 会先检查库是否真是这份基线（`companies`、`housings.trust_type`、`butler_assignment_records`、`app_current_company_id()`、`seed_company_defaults(uuid)`、`companies` 上的 FORCE RLS、`mengine_app` 为非超级用户且 `NOBYPASSRLS`）。通过后执行：

1. `prisma migrate resolve --applied 20251126000000_baseline` — 只往 `_prisma_migrations` 插入记录，不执行基线 SQL。
2. `prisma migrate deploy` — 只跑其后的 `20251126000100_index_names_and_default_privileges`（`ALTER INDEX RENAME`、重复 GRANT、`ALTER DEFAULT PRIVILEGES`）。
3. 若 `mengine_app` 还是 `NOLOGIN`，用 `DATABASE_URL` 里的口令把它改成 `LOGIN`。已经能登录则不改口令。需要强制把口令改成 `DATABASE_URL` 中的值时，加 `--sync-password`。

已有演示数据不用重灌。`pnpm db:seed` 是幂等的，但会在库里没有 Demo Alpha 时插入演示公司，正式库不要跑。

若基线检查报缺少 M1 对象，说明这库早于 `ba1b885` 的全量 DDL。用 migrator 手动执行一次 `docs/architecture/database/04-m1-leasing-parity.sql`，再跑 `pnpm db:migrate:baseline`。

之后的版本只使用：

```bash
pnpm db:migrate          # 生产 / CI：应用未执行的迁移
pnpm db:migrate:dev -- --name <change_name>   # 本地起草下一支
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

访问 `http://localhost:3000`。本地开发构建会在登录页预填并提供演示账号快捷填充；`NODE_ENV=production` 的前端构建不会预填、也不会展示这些账号。本地演示管理员：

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
| `pnpm db:migrate` | 部署迁移：执行尚未应用的版本化 SQL（`prisma migrate deploy`）。不写种子数据。加 `-- --sync-password` 时，即使 `mengine_app` 已能登录也会按 `APP_DB_PASSWORD`（或 `DATABASE_URL`）同步口令 |
| `pnpm db:migrate:dev -- --name <name>` | 本地开发：把 `schema.prisma` 的结构差异起草成新迁移并应用到本机库。RLS 需手写进同一支 SQL |
| `pnpm db:migrate:baseline` | 已有库打基线：不执行基线 SQL、不删数据，只把基线记为已应用，再部署其后的迁移。同样支持 `-- --sync-password` |
| `pnpm db:seed` | 仅种子：平台目录 + 演示租户。与迁移分开 |
| `pnpm db:bootstrap` | 空库便捷入口 = `db:migrate` + `db:seed`。已有未打基线的库会直接拒绝。`-- --sync-password` 会在角色已能登录时仍同步 `mengine_app` 口令 |
| `pnpm db:down` | 停止本地 Docker 数据库与 Redis 容器 |

### 分层 E2E 测试覆盖

- **Tier 1**：核心租赁业务主流程（员工与角色、管家/业务员批量流转、门店转移、房东/租客全生命周期、运维与扩展子模块）
- **Tier 2**：参数边界、跨租户 RLS 隔离、跨门店权限与状态机非法跃迁校验
- **Tier 3**：跨模块数据一致性联动验证
- **Tier 4**：真实经营闭环场景 + 无头 Chrome 前端页面渲染与视觉规范检查
- **Tier 5**：白盒安全对抗与权限绕过防护门禁

新公司通过 `seed_company_defaults()` 初始化 `AUDIT_GATE.contract_gates`，租客和房东的租前、租后审核默认关闭。启用租后审核后，签字进入 `PENDING_AFTER_AUDIT`，审批通过后进入 `ACTIVE`。签字时租客房间即设为已租。用例需要审核时会显式开启对应开关。

### 测试环境部署后浏览器点检（#283）

在 tailnet 内的部署执行机上，部署完成后运行 `bash scripts/post-deploy/run-ui-check.sh`。需安装仓库依赖、支持 `WebSocket` 的 Node.js（22+）、Chrome，并能以 `BatchMode` SSH 到 `mengine-test`。脚本退出码 `0` 表示点检及清理都通过；非 `0` 时查看失败步骤、期望/实际值和相关 Network 数据。若清理失败，日志会列出可能残留的 ID 及清理清单位置。

| 环境变量 | 用途 |
| --- | --- |
| `E2E_WEB_BASE_URL` | 测试环境 Web 地址，默认 `http://mengine-test.tail368a7a.ts.net:8080` |
| `E2E_API_BASE_URL` | 测试环境 API 地址，默认与 Web 同址 |
| `E2E_CHROME_PATH` | 无头 Chrome 可执行文件，默认 `/usr/bin/google-chrome` |
| `E2E_SEED_PASSWORD` / `SEED_DEMO_TS` | 可从环境注入演示口令；否则从 `SEED_DEMO_TS` 指定的种子文件或 `origin/main` 的演示种子读取，仅在进程环境中使用 |
| `POST_DEPLOY_SSH_HOST` | 清理用 SSH 别名，默认 `mengine-test`；必须与 Web/API 是同一测试环境 |
| `POST_DEPLOY_SCREENSHOT_DIR` | 可选，将 #234 的夹具弹窗截图保存到此目录 |

新增钱、日期或权限点检时，在 `tests/post-deploy/` 的 `*.ui-check.ts` 中按已核实的步骤追加场景，复用浏览器和夹具工具；新增夹具关系时同步补充 `scripts/post-deploy/cleanup-fixtures.mjs` 的清理和核对。此套件独立于现有 CI 分片。合并且随一次真实部署自动跑通前，钱、日期和权限类 PR 仍按原流程手工点检。

---

## 关键环境变量说明

| 变量名 | 默认示例（仅限本地开发） | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql://mengine_app:...@127.0.0.1:5432/mengine_rental` | 运行时数据库连接（非超级用户 `NOBYPASSRLS` 角色）。生产环境拒绝密码 `mengine_app_dev` |
| `APP_DB_PASSWORD` | `mengine_app_dev` | `mengine_app` 角色口令。优先于 `DATABASE_URL` 中的口令；两者都设置时必须一致。未设置时从 `DATABASE_URL` 读取。角色已能登录时，只有 `db:bootstrap`、`db:migrate` 或 `db:migrate:baseline` 带上 `--sync-password` 才会改口令 |
| `MIGRATOR_DATABASE_URL` | `postgresql://mengine_migrator:...@127.0.0.1:5432/mengine_rental` | 仅 Prisma Migrate 使用的高权限连接（`directUrl`）。需要能建角色和执行 DDL |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis 缓存与会话存储地址 |
| `JWT_SECRET` | `32+ 字节随机密钥` | Access Token 签名密钥。生产环境必填，且不能使用仓库中的开发默认值 |
| `JWT_REFRESH_SECRET` | 示例字符串 | 当前代码不读取。Refresh Token 是随机串，只存哈希 |
| `PII_ENCRYPTION_KEY` / `PII_BLIND_INDEX_KEY` | `64 位十六进制密钥` | 敏感字段 AES-256-GCM 与盲索引 HMAC 的原始 32 字节密钥。生产环境必填且不能使用开发默认值 |
| `CORS_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | 允许携带凭证的浏览器来源白名单（逗号分隔）。禁止 `*`。生产环境必填 |
| `IOT_WEBHOOK_HMAC_SECRET` | 开发默认字符串 | `POST /api/v1/iot/webhooks/:brandNo` 的 HMAC 密钥。请求头 `X-Iot-Timestamp`（Unix 秒，允许偏差 300 秒）与 `X-Iot-Signature`（`HMAC-SHA256(secret, "{timestamp}.{原始请求体}")` 的十六进制，可带 `sha256=` 前缀）。生产环境必填且至少 32 字符，不能使用开发默认值 |
| `TRUST_PROXY` | 未设置（关闭） | 设为 `true` 或 `1` 时只信任紧邻的一跳反向代理。`X-Forwarded-For` 里更靠左的地址会被忽略，客户端不能靠改写整条头绕过登录 IP 限流 |
| `DEPLOYMENT_MODE` | `multi_tenant` | 部署模式 |
| `API_PORT` | `4000` | 后端 API 监听端口 |
| `API_INTERNAL_URL` | `http://127.0.0.1:4000` | Next.js 服务端代理后端 API 地址 |
| `MENGINE_ALLOW_DEMO_DB_RESET` | 未设置 | 设为 `1` 时，测试重置允许连接非本机或非 `mengine_rental` 的库。默认只接受 `localhost` / `127.0.0.1` 上的 `mengine_rental` |

登录失败会按来源 IP 计数（进程内内存，多实例不共享）。同一 IP 超过阈值时返回 `429`，错误码 `RATE_LIMITED`，并带 `Retry-After`。账号连续失败 5 次后写入 `locked_until`（60 秒起、逐次翻倍、最长 15 分钟），但账号不存在、密码错误、以及锁定中（无论密码对错）对外都是同一条 `401`：`Invalid account or password`。锁定期间不会签发会话。成功登录清零该账号的失败次数。API 同时发送 Helmet 安全响应头（`X-Content-Type-Options`、`X-Frame-Options: DENY`、`Content-Security-Policy`、`Referrer-Policy: no-referrer`；仅生产环境启用 HSTS）。
