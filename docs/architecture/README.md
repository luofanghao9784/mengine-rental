# `mengine-rental` 阶段一系统架构与契约基线

> **文档性质**：严格基于 [Clean-Room 领域分析](../reverse/README.md) 与 [统一 ER 模型](../reverse/domain-er-model.md) 编写的全新自研架构设计与契约基线，面向 **TypeScript 全栈 Monorepo + PostgreSQL RLS + OpenAPI 3.1**，彻底剥离遗留系统的 Iframe、双重列表引擎、硬编码 AES 混淆传输与散落审批页签等技术债。

---

## 一、核心选型确认（Phase 1 基线）

| 决策维度 | 最终确认方案 | 核心理由与兼容说明 |
| :--- | :--- | :--- |
| **Monorepo 与全栈技术栈** | `pnpm` Workspaces + **NestJS（Fastify 适配器）** + **Prisma 6** + **PostgreSQL 16+** + **Next.js App Router** | 类型端到端共享、模块化 DI、RBAC Guard 与财务审计拦截器清晰解耦；Fastify 适配器提供高吞吐 JSON 序列化 |
| **多租户与数据隔离** | **共享 PostgreSQL + `company_id` 行级隔离 + PostgreSQL `FORCE ROW LEVEL SECURITY` 兜底** | 100% 对齐多企业 SaaS 模型（单人多公司切换、9 类商用配额桶、16 维房态可见范围），同时通过 `DEPLOYMENT_MODE=single_tenant` 零改造兼容单企业私有化部署 |
| **Phase 1 业务域覆盖策略** | **全域 9 域数据库 Schema 一次建全** + **OpenAPI 3.1 精写核心 5 域**（预留 IoT 与工单 Phase 2 契约位） | 避免一期之后对核心外键/账务/房态表结构做破坏性重迁；保障审阅焦点集中在核心业务闭环上 |

---

## 二、阶段一交付物索引

| 交付文件 | 内容说明 | 对应阶段 |
| :--- | :--- | :--- |
| [system-design.md](./system-design.md) | 系统拓扑、多租户 RLS 事务机制、三层权限引擎（RBAC + 16 维房态范围 + 列级脱敏）、三级配置继承链、核心状态机、Outbox/异步读模型与财务安全护栏 | Phase 1 核心设计 |
| [`packages/database/prisma/schema.prisma`](../../packages/database/prisma/schema.prisma) | 唯一 Prisma 关系数据模型（ORM 源）。`docs/architecture/database/schema.prisma` 已删除，避免双份漂移 | 全域数据库基线 |
| [`packages/database/prisma/migrations/`](../../packages/database/prisma/migrations/) | 版本化迁移。基线文件含原 `01-schema.sql`、`02-rls-and-constraints.sql`（RLS / 角色 / GRANT / CHECK / 部分唯一索引）以及 `seed_company_defaults()` | 可执行结构历史 |
| [database/03-seed-reference.sql](./database/03-seed-reference.sql) | 幂等平台权限树与 IoT 品牌目录（仅数据）。由 `pnpm db:seed` 执行，不进入迁移 | 参考种子 |
| [openapi/openapi.yaml](./openapi/openapi.yaml) | 经 Redocly Lint 通过的 OpenAPI 3.1.0 契约：完整定义核心 5 域全部端点 + `x-phase: 2` 预留 IoT/工单扩展端点 | Phase 1 核心契约 |

---

## 三、分期实施边界与演进路线图

1. **Phase 1（当前已完成待审阅）**：Clean-Room 系统架构设计、全域 9 域 Prisma + PostgreSQL DDL/RLS/Seed、核心 5 域 OpenAPI 3.1 契约与静态校验通过。
2. **Phase 2（审阅确认后启动编码）**：初始化 `apps/api`（NestJS + Fastify）、`apps/web`（Next.js App Router）、`packages/*` 工程骨架与本地 PostgreSQL/Redis Docker Compose 环境，端到端交付核心 5 域 MVP：
   - IAM 多公司登录切换 + 组织架构（城市/门店/分组）+ 职位 RBAC 与 16 维可见范围 + 离职一键交接；
   - 集中式/整租/合租统一房源房态引擎 + 动态列视图 + 三级规则继承；
   - 统一合同引擎（租客收款/房东托管、不可变签约快照、签前/签后双审核、退房试算结算、企业包租）；
   - 财务账单与实收付流水（三级科目、显式减免项、四级审复核销、4 段净额代付清算、开票）；
   - 统一 `ApprovalInstance` 状态机审批中心（合并原 10 类审批场景）、全局字典树与强提醒财务审计待办。
3. **Phase 3（IoT 物联网与租后生态闭环）**：基于预留域模型与 `DomainOutboxEvent` 总线，接入 `IoTDeviceAdapter`（门锁自动发密/失活、电表保电窗口、欠水联动断电）、全渠道/微信报修工单与财务入账联动、微信投诉/预约看房/自助退转、以及人事考勤与三批发薪结算。
