# `mengine-rental` 系统架构与核心领域设计（Clean-Room Architecture）

> **设计依据**：全面继承 [Clean-Room 领域 ER 模型](../reverse/domain-er-model.md) 与 [全量接口契约参考](../reverse/api-catalog.md) 所沉淀的领域不变量，同时通过现代化工程设计彻底消除遗留系统中的 Iframe、四代混合路由、前端硬编码 AES 混淆、双套列表配置及分散审批表单债。

---

## 一、架构目标与对标现代化改造总览

| 维度 | 传统现网架构观察 | `mengine-rental` Clean-Room 方案 | 收益与风险消除 |
| :--- | :--- | :--- | :--- |
| **API 与页面契约** | `/web/*` Thymeleaf Iframe + `/web/api/v3/*` + `/lease/v1/*` + `/api/v4/*` 四代混跑 | **单一版本化 RESTful API (`/api/v1/*`) + OpenAPI 3.1.0 单一真相源** | 彻底消灭跨域/嵌套 Iframe、Token 透传与前端多套 axios 兼容逻辑 |
| **列表视图引擎** | `v3/list-config`（房态/合同/财务）与 `customlist`（储备/投诉/人事）两套并行 | **统一 `UserViewPreference` 模型**（`view_code` + `PERSONAL`/`COMPANY` 作用域 + 列冻结/显隐/筛选 JSONB） | 一套前后端通用表格偏好协议承载全系统全部列表页 |
| **传输安全与字段脱敏** | 前端硬编码 `AES-128-CBC` 加解密 17 个核心列表接口，同时前端自行读取 `view*` 掩码 | **HTTPS TLS + 短效 JWT + 后端强 RBAC + 服务端物理字段脱敏/裁剪** | 避免静态 JS 密钥暴露导致形同虚设，未授权员工在网络包中直接收不到敏感明文 |
| **审批流架构** | 10 个独立业务审批 Iframe 子页 + 外部 `DirectVendorView` BPM 令牌页 | **统一可插拔 `ApprovalInstance` + `ApprovalStepRecord` 状态机引擎** | 按 `biz_scene` 统一托管租前/租后/退房/交割/代金券/定金/储备/工单审批 |
| **规则与电水策略** | 规则开关散布在 `sets/default`、`sortSetPage`、`electricity/config` 等独立端口 | **显式配置继承链 (`COMPANY -> STORE -> COMMUNITY -> ROOM`)** | 运行时可审计、可追溯每一项押金/催缴/保电/水电单价的最终生效来源层级 |
| **高并发查询与审计** | 列表强依赖同步 ES 双写查询，存在 ES 刷新延迟状态指示器 | **PostgreSQL OLTP 强一致性事务 + `DomainOutboxEvent` 异步投递读模型/索引** | 事务提交零失败，搜索/统计宽表最终一致并暴露明确 `sync_status` 降级能力 |

---

## 二、Monorepo 拓扑与模块化单体架构

### 2.1 工作区目录规划（`pnpm` + Turborepo）

```text
mengine-rental/
├── apps/
│   ├── api/                        # NestJS 11 + Fastify 适配器模块化单体后端
│   │   └── src/
│   │       ├── common/             # 租户上下文、RLS Prisma 扩展、RBAC/DataScope Guard、幂等中间件、字段脱敏拦截器
│   │       └── modules/
│   │           ├── iam/            # 认证、多企业切换、城市/门店/分组、职位 RBAC 与 16 维可见范围、离职交接
│   │           ├── dictionary/     # 7 大类/29 编码业务字典、签约主体、统一视图偏好
│   │           ├── rules/          # 3 级配置继承解析器 (BusinessRuleConfig + UtilityRuleConfig)
│   │           ├── property/       # 小区楼盘、集中式/整租/合租统一房源、房间状态机与房态统计
│   │           ├── crm/            # 储备房源线索、公私客源 CRM、看房预约
│   │           ├── contract/       # 统一合同引擎、分期计划、签前签后审核、电子签适配、退房试算、企业包租
│   │           ├── finance/        # 三级费用科目、账单与子项、四级审核资金流水、4 段代付出款、钱包、开票
│   │           ├── approval/       # 统一 13 场景 ApprovalInstance 状态机与强制已读 AuditTodoAlert
│   │           ├── iot/            # [Phase 2 预留] IoTDeviceAdapter 抽象与厂商凭据加密仓
│   │           └── workorder/      # [Phase 2 预留] 维修保洁工单、微信投诉与自助退转申请
│   └── web/                        # Next.js App Router + React 19 + TypeScript 后台工作台
│       └── src/
│           ├── lib/api-client/     # 基于 docs/architecture/openapi/openapi.yaml 生成的类型安全 SDK
│           ├── features/           # 与后端域一一对应的前端业务切片（房态看板、合同中心、账务核销、审批工作台）
│           └── components/         # 通用 DataGrid (对接 UserViewPreference)、金额精度组件、权限门控按钮
├── packages/
│   ├── database/                   # Prisma Client、RLS 事务扩展、迁移与 Seed 工具
│   ├── contracts/                  # OpenAPI TypeScript 类型与共享错误码定义
│   └── domain-rules/               # 纯函数领域计算内核（账期拆分、违约金、分期租金、4 段代付净额验证、权限范围谓词）
└── docs/
    ├── reverse/                    # Clean-Room 领域逆向沉淀（只读基线）
    └── architecture/               # 本期交付：架构设计、全域 Schema/RLS DDL 与 OpenAPI 3.1.0 契约
```

### 2.2 系统容器与数据流拓扑图

```mermaid
flowchart TD
    WebUI["运营管理工作台 (Next.js App Router)"] -->|"HTTPS / REST JSON (JWT Bearer)"| ApiGateway["业务 API 服务 (NestJS + Fastify)"]
    TenantMiniApp["租客端触点预留 (WeChat H5 / MiniProgram)"] -->|"HTTPS / REST JSON"| ApiGateway

    ApiGateway -->|"RLS 事务上下文 set_config + Prisma"| PgPrimary["主业务库 (PostgreSQL 16 + FORCE RLS)"]
    ApiGateway -->|"会话令牌 / 幂等锁 / 规则缓存"| RedisCache["缓存与分布式锁 (Redis)"]

    PgPrimary -->|"同事务写入 DomainOutboxEvent"| OutboxRelay["Outbox 中继投递器"]
    OutboxRelay -->|"异步任务队列 (BullMQ)"| WorkerPool["后台任务执行池 (Worker)"]

    WorkerPool -->|"异步构建宽表检索索引"| SearchIndex["财务与房态检索宽表 (PostgreSQL FTS / OpenSearch)"]
    WorkerPool -->|"Phase 2 事件驱动门锁发密 / 欠费跳闸"| IotGateway["IoT 设备网关适配器 (IoTDeviceAdapter)"]
    WorkerPool -->|"电子签章 / 支付渠道 / 短信通知"| ExternalIntegrations["第三方渠道网关 (CA / Payment / SMS)"]
```

---

## 三、多租户隔离与 PostgreSQL RLS 纵深防御

### 3.1 账号与企业成员二元分离（支持单账号多企业切换）

继承全房通登录与多企业切换模型，平台严格区分**全局自然人身份（`UserAccount`）**与**租户内雇员档案（`CompanyMember`）**：
1. 用户通过手机号/账号完成一次密码或验证码认证后，后端调用受控数据库函数 `auth_list_user_companies(p_user_id)`，返回其隶属且状态为 `ACTIVE` 的全部 `Company` 列表。
2. 客户端选定目标 `companyId`（如仅归属 1 家公司则自动选中），服务端签发绑定 `{ sub: userId, cid: companyId, mid: memberId, sid: sessionId }` 的短效 Access JWT（如 15 分钟）与轮换式 Refresh Token。
3. 切换企业调用 `POST /api/v1/auth/switch-company`，校验目标 `CompanyMember` 有效性后刷新 `RefreshSession.current_company_id` 并重签 JWT。
4. **单企业私有化零改造兼容**：当 `DEPLOYMENT_MODE=single_tenant` 时，系统在初始化部署时预置唯一 `Company` 记录，登录接口自动跳过企业选择步骤并隐式绑定该唯一租户 `company_id`，核心业务代码与 RLS SQL 完全一致、零分支差异。

### 3.2 主键选型与人类可读业务编码

- 所有表统一采用 **RFC 9562 UUIDv7（`@db.Uuid`，JSON 序列化为标准字符串）** 作为物理主键，兼顾 B-Tree 顺序写入局部性、避免 JavaScript 64 位整数精度丢失，并从根源阻断跨租户自增 ID 枚举遍历风险。
- 面向运营对账的高频实体额外维护**租户内唯一人类可读业务编号**（如 `house_code`、`contract_no`、`bill_code`、`serial_number`、`order_no`、`approval_no`、`order_no`），建立 `UNIQUE (company_id, biz_code)` 约束。

### 3.3 事务级 PostgreSQL RLS 执行协议与角色分离

1. **数据库角色最小权限分离**：
   - `mengine_migrator`：仅用于 CI/CD DDL 迁移执行与系统初始化，具备建表及迁移权限。
   - `mengine_app`：**非 Superuser 且显式关闭 `BYPASSRLS`**，所有 NestJS 在线 API 与 Worker 均使用 `mengine_app` 连接池运行。
2. **全域表隔离边界明确化**：
   - 仅 4 张**平台全局表**不挂载 `company_id` 与 RLS：`user_accounts`（跨企业登录账号）、`refresh_sessions`（关联登录会话）、`platform_permission_catalog`（平台统一 10 大菜单与 `authCode` 目录）、`platform_iot_brands`（平台支持 32 家硬件品牌元数据）。
   - 其余租户业务表全部强制包含 `company_id`（`companies` 自身以 `id` 判定），并在基线迁移 [`20251126000000_baseline`](../../packages/database/prisma/migrations/20251126000000_baseline/migration.sql) 中启用 `ENABLE ROW LEVEL SECURITY` 与 `FORCE ROW LEVEL SECURITY`。新表必须在同一支迁移里补上策略，不能只靠 Prisma 生成的建表 SQL。
3. **事务本地变量注入（兼容 PgBouncer Transaction Pooling）**：
   - 统一经由 NestJS `TenantPrismaService.runInTenantTx()` 包装数据库访问，进入事务第一条语句必执行：
     `SELECT set_config('app.current_company_id', $1, true);`
   - 参数 `true`（`is_local = true`）保证会话变量随当前事务 `COMMIT` / `ROLLBACK` 自动失效销毁，绝不污染连接池复用状态；若未注入直接执行业务查询，`app_current_company_id()` 返回 `NULL`，RLS 策略拒绝一切读写，形成硬性兜底防线。

```mermaid
sequenceDiagram
    autonumber
    participant Client as 客户端 (Next.js / API 调用方)
    participant Guard as Auth与RBAC守卫
    participant PrismaTx as Prisma 事务拦截器
    participant PgRLS as PostgreSQL 16 (FORCE RLS)
    participant Masker as 行级字段脱敏序列化器

    Client->>Guard: 请求携带 Bearer JWT (含 userId 与 companyId)
    Guard->>Guard: 验签并校验功能权限 authCode
    Guard->>PrismaTx: 传入 TenantContext (companyId, memberId, policy)
    PrismaTx->>PgRLS: BEGIN; SELECT set_config('app.current_company_id', companyId, true)
    PrismaTx->>PgRLS: 执行带 DataScope 谓词的业务 SQL
    PgRLS->>PgRLS: 强制校验 row.company_id = app_current_company_id()
    PgRLS-->>PrismaTx: 返回仅属于本租户且符合可见范围的行
    PrismaTx->>PgRLS: COMMIT (本地事务变量自动释放)
    PrismaTx-->>Masker: 传递领域实体与字段授权策略
    Masker->>Masker: 物理抹除或掩码未授权敏感字段
    Masker-->>Client: 返回安全 JSON 与 _fieldPermissions 能力提示
```

---

## 四、三层纵深授权模型（RBAC + 16 维房态范围 + 字段级脱敏）

围绕职位（`PositionRole`）而非松散平铺角色构建，授权引擎在每次受保护请求中依次串联三层校验：

### 4.1 Layer 1 — 功能模块与动作权限码（`PlatformPermissionCatalog`）

- 延续已验证的 **10 大一级业务模块**（首页工作台 `home_page_manage`、租赁管理 `lease`、财务管理 `finance`、审批中心 `approval_center`、合同管理 `treaty_contract`、人事行政 `attendance`、微信管理 `weixin_manage`、营销推广 `other_service`、统计报表 `statistics`、系统设置 `system_code`）。
- 接口通过 NestJS 装饰器 `@RequirePermission('finance:bill:settle')` 声明所需 `authCode`，`RbacGuard` 校验当前成员所属 `PositionRole` 是否已授权（或具备 `is_super_manager` 特权且未越出企业开通能力开关）。

### 4.2 Layer 2 — 房源与跨店 16 维数据范围裁剪（`VisibleRangePolicy`）

`VisibleRangePolicy` 与 `PositionRole` 1:1 强绑定，彻底建模全房通精细化房态可见边界，并由单一共享内核组件 `DataScopePredicateBuilder` 统一编译为 Prisma/SQL `WHERE` 条件，确保**房态列表、房态汇总统计卡片、房源导出三者口径 100% 一致**：

1. **基础归属维度 (`data_range`)**：`SELF`（本人负责房源/合同）、`GROUP`（所属门店小组 `can_see_store_group_ids`）、`STORE`（所属门店）、`CITY`（同城跨店）、`COMPANY`（全公司）。
2. **本门店/本组他人敏感流转态开关（5 项布尔）**：
   - `can_see_other_deposit_status`（查看他人已定房源）
   - `can_see_other_treat_checkout`（查看他人待退房源）
   - `can_see_other_treat_barter`（查看他人待换房源）
   - `can_see_other_treat_sublease`（查看他人待转租房源）
   - `can_see_room_is_freeze`（查看被冻结房源）
3. **跨店房态协作矩阵（8 项布尔 + `other_store_group_ids` 白名单）**：
   - 精确控制能否跨店查看：`other_store_not_rented`（跨店未租空房）、`other_store_oneself_deposit_status` / `already_rented` / `already_received`（跨店本人或特定业务员定金/已租/收房房源）、`other_store_other_treat_checkout` / `barter` / `sublease`（跨店退/换/转租流转房源）及 `other_store_room_is_freeze`。

### 4.3 Layer 3 — 服务端行级字段脱敏与员工离职交接

- **服务端物理裁剪**：传统体系下 19 项 `view*` 字段授权布尔由服务端下发但敏感值仍随 `encryptedData` 下传风险过高。`mengine-rental` 的 `FieldProjectionInterceptor` 直接依据 `PositionRole.field_masking_config`（如 `viewTenantsPhone`、`viewIdCard`、`viewHouseJoePrice`、`viewTenantsDepositMoney` 等）在服务端序列化的前一刻**将未授权敏感字段物理置 `null` 或脱敏掩码（如 `138****0000`）**，同时附加 `_fieldPermissions` 元对象指导前端隐藏对应编辑入口或渲染“无权查看”占位。
- **离职员工资产强制交接闭环**：员工离职停用（`POST /api/v1/org/members/{memberId}/resign-transfer`）必须在单一事务内将名下未结清责任的**房源（`salesmanMemberId`/`butlerMemberId`）、在途合同、客户线索（`ReserveHousing`/`ReserveCustomer`）及在办工单**批量原子移交给指定接任成员，并同步撤销其 `RefreshSession`。

---

## 五、三级配置继承引擎（`Company -> Store/Community -> Room`）

在遗留系统的 `sets/default/{businessType}?housingId=` 与 `electricity/config` 的 `payModelSourceType` 基础上，正式抽象出**四层递进规则继承引擎**（核心三层为公司 -> 门店/楼盘小区 -> 房间）：

1. **适用域**：
   - **`BusinessRuleConfig`**：覆盖 `RENTAL_DEFAULT`（催缴提前天数、固定交租日、默认押金月数、默认杂费科目数组 `tenantOtherFee`、租客年龄校验、烧房/到期预警天数、合同对齐业主到期日）、`REALNAME_VERIFY`（租客/同住人/房东实名与人脸开关）、`CRM_PROTECT`（私客上限、掉公池天数、业主姓氏/门牌隐私保护）、`FINANCE_POLICY`（23 组审复控制、禁止直接修改应收额、允许直接删账单开关、尾款阈值、强制凭证图等）、`AUDIT_GATE`（签前/签后双审核开关）、`APPROVAL_WORKFLOW`（10 类审批流开启配置）。
   - **`UtilityRuleConfig`**：专管智能电表、冷/热水表及燃气表计费规则，显式持久化预/后付费模式 `pay_model`、基础单价与附加价、峰谷分时、起租/退租清零（`lease_start_clear` / `lease_end_clear`）、保电时间窗（`low_power_protection_enabled`, `protection_start_hour`..`end_hour`）、逾期/合同到期断电、最大功率限流及跨设备**欠水费联动断电（`control_electric_on_water_debt`）**。
2. **覆盖优先级解析算法**：
   - 对任一目标资产上下文 `(companyId, storeId, communityId, roomId, businessType)` 按优先级由高到低查找：**`ROOM` > `COMMUNITY` > `STORE` > `COMPANY`**；
   - JSONB 条目级深合并（Leaf Key Override），并返回 `{ ruleKey, effectiveValue, sourceScope, overriddenFromCompany }` 溯源元数据，前端可直观呈现“继承自公司默认”或“本门店/本房间已独立覆写”。

---

## 六、核心领域引擎与生命周期状态机

### 6.1 统一多业态房态状态机（`Room` + 正交控制标）

通过单一正交字段 `business_type` (`CENTRALIZED` 集中式 / `WHOLE` 整租 / `JOINT` 合租) 驱动 `Housing`（物理套房）与 `Room`（可租房间）二级资产模型，彻底消除三套冗余 CRUD；房间主租赁态（`lease_state`）与运营风控标（`is_dirty`, `is_configuring`, `is_frozen`）及流转子标（`treat_*`）完全正交解耦：

```mermaid
stateDiagram-v2
    [*] --> VACANT: 录房并通过拿房审核
    VACANT --> RESERVED: 登记定金锁定房间
    RESERVED --> VACANT: 退定审核通过或违约作废
    VACANT --> LEASED: 签约租客并生效
    RESERVED --> LEASED: 定金转正式签约
    LEASED --> LEASED: 标记待退房或待转租或待换房 (treat_*)
    LEASED --> EXPIRED: 到达合同截止日未续未退
    EXPIRED --> LEASED: 续约或延期生成新契约
    LEASED --> VACANT: 退房结算平账完成
    EXPIRED --> VACANT: 逾期清退平账完成
```

- **可用动作计算规则**：由无副作用纯函数 `RoomActionMatrixEvaluator` 根据 `(lease_state, is_frozen, treat_*, position_permissions)` 计算并返回 `availableActions[]`（如未租房间仅开放 `register_tenant`、`register_deposit`、`dirty_room`、`freeze_room`；在租房间额外开放 `e_contract`、`checkout`、`transfer`、`exchange`、`renew`、`quick_bill`）。

### 6.2 统一双方向合同引擎与双门审核（`ContractTreaty`）

单一表模型 `contract_treaties` 以 `rent_type` 区分方向（`TENANT_RECEIVABLE` 租客收款合同 vs `LANDLORD_PAYABLE` 房东托管合同），内建三大强制不变量：
1. **签约时点全量快照**：在 `property_address_snapshot`、`house_code_snapshot`、`counterparty_name_snapshot` 及加密证件号中固化的签约现场数据，不随日后房间改号、调租或软删除而漂移；房东合同额外生成 `ContractRentStage` 逐期记录应付业主租金与 `free_rent_days`（免租期抵扣天数）。
2. **同房互斥激活保护**：数据库部分唯一索引保证同一 `room_id` 在同一时间最多存在 **1 份未软删除且处于执行/在租状态的租客合同**，彻底杜绝并发重复签约冲突。
3. **签前/签后双门审核（Before / After Audit Gates）**：由 `AUDIT_GATE` 规则决定签约前是否阻断发起电子签（`PENDING_BEFORE_AUDIT`），以及签署回执后是否需经过合规财务复核（`PENDING_AFTER_AUDIT` -> 异常则 `RECTIFYING` 并自动关联 `is_frozen` 冻结账务与出款）。

```mermaid
stateDiagram-v2
    [*] --> DRAFT: 起草签约单或房东托管单
    DRAFT --> PENDING_BEFORE_AUDIT: 规则开启签前审核
    PENDING_BEFORE_AUDIT --> DRAFT: 审单驳回退回修改
    PENDING_BEFORE_AUDIT --> TO_BE_SIGNED: 签前审通过
    DRAFT --> TO_BE_SIGNED: 免签前审核直通待签

    TO_BE_SIGNED --> PENDING_AFTER_AUDIT: 电子签回执或上传纸质合同 (签后审开启)
    TO_BE_SIGNED --> ACTIVE: 签后审关闭直接生效执行
    PENDING_AFTER_AUDIT --> RECTIFYING: 签后复核不通过并触发冻结
    RECTIFYING --> PENDING_AFTER_AUDIT: 补充凭证重提复核
    PENDING_AFTER_AUDIT --> ACTIVE: 签后复核通过正式生效

    ACTIVE --> ACTIVE: 续约触发新周期契约关联
    ACTIVE --> CHECKING_OUT: 发起退房或转租换房清算
    CHECKING_OUT --> SETTLED_CLOSED: 结算账单全额结清完成归档
    TO_BE_SIGNED --> TERMINATED: 签约前作废撤销
```

### 6.3 财务账单、四级审复流水与四段净额代付清算

1. **账单与三级分录拆解（`FinanceBill` + `FinanceBillItem`）**：
   - 每个 `FinanceBillItem` 强制关联 `FeeSubject`（覆盖 `121` 财务基础、`104` 水电气、`57` 租客杂费、`56` 房东扣款、`122` 其他收支、`38` 支出种类、`102` 付房东其他费用 7 大体系）。
   - 明确持久化所有抵扣项：**`coupon_money`（代金券）、`earnest_money`（定金）、`arrears_carry_money`（结转欠款）、`discount_money`（减免）、`rent_free_money`（免租）、`late_money` / `reduction_late_money`（滞纳金与减免）与 `cost_bearing_party`（承担方）**，保证账目可加总回算、零黑盒差额。
2. **资金流水四级审核流与不可变红冲（`FinanceFlowRecord`）**：
   - 遵循严格单向推进或按租户规则跳级：**`audit_status`（初审）-> `review_status`（复核）-> `cashier_status`（出纳确认）-> `final_audit_status`（终审锁定）**。
   - **禁止物理销毁已审流水**：已终审或已产生线上通道回执的流水严禁直接删除，回退/冲正（`POST /api/v1/finance/flows/{flowId}/reverse`）必须生成负向冲正流水关联 `reversed_from_flow_id`，重算关联 `FinanceBill` 的 `real_amount` 与 `debt_amount`，并同步产生一条强制已读 `AuditTodoAlert`。
3. **四段净额代付出款清算（`EntrustPayoutOrder`）**：
   - 强制绑定 `finance_flow_id` 与收款商户钱包 `wallet_id`，通过数据库 `CHECK` 约束保障数学等式：
     `final_net_amount = should_amount - platform_fee - channel_fee` 且各项非负。

```mermaid
stateDiagram-v2
    [*] --> PENDING: 合同周期生成或工单入账或手工制单
    PENDING --> OVERDUE: 逾期扫描任务越过 trade_date 触发
    PENDING --> PARTIAL: 部分核销 (real_amount 小于 receivable_amount)
    OVERDUE --> PARTIAL: 补缴部分款项
    PENDING --> SETTLED: 全额核销平账或线上支付分账成功
    OVERDUE --> SETTLED: 欠费本金与滞纳金全额清偿
    PARTIAL --> SETTLED: 尾款结清平账
    PENDING --> CANCELLED: 未收付前审核作废

    state EntrustPayoutLifecycle {
        [*] --> QUEUED: 应付业主或退房退款加入代付批次
        QUEUED --> PROCESSING: 校验四段净额并提交支付通道
        PROCESSING --> SUCCESS: 通道回执打款成功并更新银行时间
        PROCESSING --> BANK_RETURNED_FAILED: 银行退票写回原因等待重提
    }
```

### 6.4 统一多场景审批引擎（`ApprovalInstance`）

通过单一泛型契约表 `approval_instances`（以 `biz_scene` 区分全部 13 类审批：租客/房东签前审与签后审、租客/房东退房审、交割单审、代金券审、定金登记/退款审、储备拿房审、工单前置审核与入账审核）+ `approval_step_records` 统一承接审批动作，前端只需维护一套通用审批抽屉与业务快照预览卡片。

---

## 七、异步事件总线、Transactional Outbox 与二期预留域扩展

### 7.1 Outbox 投递与异步读模型分离

所有跨聚合副作用严禁以同步长事务阻塞主请求，统一在业务主事务提交同一时刻向 `domain_outbox_events` 写入领域事件：
1. **财务/房态宽表同步事件**（`bill.updated`, `flow.settled`, `room.state_changed`）：Worker 消费后更新检索宽表/统计物化视图，并将主表 `sync_status` 标记为 `SYNCED`（避免同步阻塞又保留“索引同步中”状态透明反馈）。
2. **定时逾期扫描与违约金核算**：独立调度 Worker 扫描过期 `PENDING`/`PARTIAL` 账单 -> 更新 `is_overdue`、`overdue_days`、`late_fee_amount` -> 投递 `bill.overdue` 事件。
3. **强制审计待办与短信通知（`AuditTodoAlert` & SMS Trigger）**：当发生修改应收额、反平账冲正、银行退票等高敏事件时，向门店店长/财务责任人推送不可直接忽略关闭的待办条目。

### 7.2 Phase 2 智能硬件（IoT）与租后工单扩展架构

全域数据库表已在本次 Schema 中完整建齐，业务流经由 Outbox 领域事件解耦挂载：
- **统一设备适配器 `IoTDeviceAdapter`**：隔离门锁/电表/冷热水表/燃气表/网关采集器 32 家生态厂商差异；凭据按 `IotVendorAccount`（租户可为同一品牌按不同门店绑定多套加密子账号）存储。
  - **签约/续约生效事件** -> 自动按房间 `auto_authorize_flag` 下发或延期租期门锁密码（`LockPasswordAuth`）。
  - **账单逾期 / 预付费欠费事件** -> 读取 `UtilityRuleConfig` 检查夜间/周末保电窗口（`low_power_protection_enabled`）及跨表规则（`control_electric_on_water_debt`）后，下发限流或断电指令；缴清平账后自动合闸恢复。
  - **退房结清事件** -> 强制失活租客门锁密码（`auto_frozen`）并按 `lease_end_clear` 规则冻结/清零房间表计余量。
- **全渠道维修保洁工单与财务闭环（`RepairWorkOrder`）**：
  - 记录 `direct_enter_repair`（租客是否允许未在场直接进门），作为安全派单下发一次性临时密码的风控前提；
  - 完工确认后明确责任归属（`responsibility`：`COMPANY`/`TENANT`/`LANDLORD`），经过 `credit_post_status` 审核后直接生成或冲抵 `FinanceBill`（`source_type = WORK_ORDER`），消灭维修私单坏账。

---

## 八、安全基线、金融防重与工程护栏

| 防护域 | 工程强制约束 |
| :--- | :--- |
| **金额计算精度与序列化** | 账务与合同金额一律采用 PostgreSQL `NUMERIC(14, 2)`（费率与水电单价采用 `NUMERIC(14, 4)`）；应用层采用 `decimal.js` 精确运算，REST JSON 一律序列化为 **定长十进制字符串**（如 `"1500.00"`），严禁 JS `number` 浮点计算 |
| **写操作幂等与并发控制** | 所有收付款核销、批量制单、代付提交、退房结算接口强制要求 `Idempotency-Key` 请求头（对应 DB 部分唯一索引 `(company_id, idempotency_key)`），同时实体更新校验乐观锁 `version` |
| **敏感 PII 与渠道凭据落盘** | 手机号、身份证号、银行卡号及三方 IoT/支付密钥在应用层使用 **AES-256-GCM 信封加密**存库，精确检索字段附加 **HMAC-SHA256 盲索引 (`*_hash`)** 与前端安全掩码值（`*_masked`），日志脱敏中间件自动屏蔽敏感键 |
| **不可篡改审计与软删边界** | `financial_audit_logs` 在在线应用角色下仅授予 `INSERT` 与 `SELECT`，禁止 `UPDATE`/`DELETE`；核心业务实体删除采用 `deleted_at` 软删并支持房东回收站恢复追溯 |
| **契约驱动联调与校验** | 后端 DTO 校验（Zod / `class-validator`）与前端 TypeScript 类型从 [openapi.yaml](./openapi/openapi.yaml) 自动化派生校验，保障字段名、枚举、可空性与错误包络零漂移 |

---

## 九、阶段一至阶段三实施路线图

1. **阶段一（当前阶段 — 设计与契约冻结）**：完成仓库基线提交、系统架构设计、全域 54 表 Prisma + PostgreSQL RLS/Seed 验证，以及核心 5 域 OpenAPI 3.1.0 契约评审确认。
2. **阶段二（核心 5 域 MVP 工程化交付）**：搭建 `pnpm` + Turborepo Monorepo、Docker Compose（Postgres 16 + Redis）、Prisma RLS 上下文封装、全局错误/脱敏拦截器，并按切片交付组织权限 -> 房源房态 -> 统一合同 -> 财务流水代付 -> 统一审批与前端管理后台。
3. **阶段三（IoT 物联网、租后工单与生态扩展）**：上线 `IoTDeviceAdapter` 多厂商适配器与事件联动断复电引擎、微信端租客报修/投诉/看房/自助退房、以及人事分段发薪批处理模块。
