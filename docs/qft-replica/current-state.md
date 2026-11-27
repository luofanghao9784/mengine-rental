# mengine-rental 现状盘点（对照全房通 14 子模块复刻）

- 盘点时间：2026-11-27（Asia/Shanghai）
- 仓库：https://github.com/luofanghao9784/mengine-rental
- 分支 / 提交：`main` @ `56ea369`（《生产环境拒绝不安全的默认配置》，PR #3）
- 范围：只读。schema、API、Web、测试与 CI。未改代码、未提交。
- 方法：`git fetch && git checkout main && git pull` 后通读 `packages/database/prisma/schema.prisma`、`apps/api/src/modules/**`、`apps/web/src/**`、`.github/workflows/ci.yml` 与测试套件。

**先读这一段。** 仓库在四项加固 PR（#2/#4/#1/#3）之前，已经合入过一轮自称「全房通 1:1 复刻」的代码（`b3d4a08` 至 `5b98053`）。侧边栏里的 14 个子模块都有入口、后端模型和 API，不是从零开始。但那一轮是按当时理解做的布局与口径，是否与正在采集的全房通线上规格完全一致，仍需用规格对照。下文「已有」表示模块和主流程在代码里已经落地；「部分」表示有壳和主链路，但深度、外部通道或状态机与全房通可能不一致。14 项里没有「没有」。

---

## 1. Prisma schema：模型、关键字段与枚举

来源：`packages/database/prisma/schema.prisma`（3243 行，90 个 model、35 个 enum）。迁移由 Prisma Migrate 管理，基线在 `packages/database/prisma/migrations/20251126000000_baseline/`。

几乎所有业务表都有 `companyId`（租户隔离键）。人员证件、电话、银行卡等敏感字段采用「密文 + HMAC 盲索引 + 掩码」三件套（`*Encrypted` / `*Hash` / `*Masked`）。乐观锁字段多为 `version`。软删用 `deletedAt`。

### 1.1 与租赁 / 财务 / 合同直接相关的枚举

| 枚举 | 取值 | 用途 |
| --- | --- | --- |
| `BusinessType` | `CENTRALIZED` 集中、`WHOLE` 整租、`JOINT` 合租 | 房源/房间/合同业态 |
| `RoomLeaseState` | `VACANT` 未租、`RESERVED` 已定、`LEASED` 已租、`EXPIRED` 已到期 | 房间房态。另有布尔标记：`isFrozen` 冻结、`treatCheckOut` 待退、`treatSublease` 待转、`treatBarter` 待换、`treatRenewal` 待续 |
| `RentType` | `TENANT_RECEIVABLE` 租客应收、`LANDLORD_PAYABLE` 房东应付 | 合同与账单方向 |
| `ContractType` | `STANDARD_ELECTRONIC`、`PAPER_ARCHIVE`、`ENTRUST_MANAGED`、`SUBLEASE_AGREEMENT`、`ENTERPRISE_BULK` | 合同种类 |
| `ContractNature` | `NEW_SIGN`、`RENEWAL`、`SUBLEASE`、`ROOM_EXCHANGE`、`SUPPLEMENT` | 合同性质 |
| `ContractSignStatus` | `PENDING_SIGN`、`SIGNING_IN_PROGRESS`、`SIGNED`、`REJECTED`、`VOIDED` | 签字状态 |
| `ContractStatus` | `DRAFT`、`PENDING_BEFORE_AUDIT`、`TO_BE_SIGNED`、`PENDING_AFTER_AUDIT`、`RECTIFYING`、`ACTIVE`、`CHECKING_OUT`、`SETTLED_CLOSED`、`TERMINATED` | 合同业务状态。列表展示会再映射成「待签字 / 审核中 / 在租中」等中文 |
| `AuditGateStatus` | `NOT_REQUIRED`、`PENDING`、`APPROVED`、`REJECTED` | 租前/租后审核门 |
| `SignChannelProvider` | `HUIQIANYUE`、`BESTSIGN`、`INTERNAL_SEAL` | 电子签通道（配置层，签约时未真正调用厂商） |
| `TradeDirection` | `RECEIVABLE`、`PAYABLE` | 收/付 |
| `BillSourceType` | `CONTRACT_CYCLE`、`DEPOSIT_EARNEST`、`CHECKOUT_SETTLEMENT`、`WORK_ORDER`、`UTILITY_METER`、`MANUAL_ENTRY`、`OTHER_INCOME_EXPEND` | 账单来源 |
| `BillStatus` | `PENDING`、`OVERDUE`、`PARTIAL`、`SETTLED`、`CANCELLED`、`BAD_DEBT` | 账单状态 |
| `CostBearingParty` | `COMPANY`、`TENANT`、`LANDLORD`、`SHARED` | 费用承担方 |
| `FlowAuditStageStatus` | `PENDING`、`APPROVED`、`REJECTED`、`SKIPPED` | 流水四级审核（审核/复核/出纳/终审） |
| `LedgerStatus` | `NONE`、`PENDING_SPLIT`、`SPLIT_SUCCESS`、`SPLIT_FAILED` | 分账 |
| `PayoutPublicTag` | `PRIVATE_PERSON`、`CORPORATE_PUBLIC` | 代付公私标识 |
| `PayoutOrderStatus` | `QUEUED`、`PROCESSING`、`SUCCESS`、`BANK_RETURNED_FAILED`、`CANCELLED` | 代付单 |
| `InvoiceStatus` | `APPLIED`、`ISSUING`、`ISSUED`、`RED_OFFSET`、`FAILED`、`CANCELLED` | 发票 |
| `ApprovalBizScene` | `TENANT_BEFORE_SIGN`、`TENANT_AFTER_SIGN`、`LANDLORD_BEFORE_SIGN`、`LANDLORD_AFTER_SIGN`、`TENANT_CHECKOUT`、`LANDLORD_CHECKOUT`、`DELIVERY_ORDER`、`COUPON_GRANT`、`EARNEST_REFUND`、`EARNEST_REGISTER`、`RESERVE_HOUSING`、`REPAIR_PRE_AUDIT`、`REPAIR_CREDIT_POST` | 审批场景 |
| `ApprovalStatus` / `ApprovalDecision` | 待审/审中/通过/驳回/取消；通过/驳回/退回修改/转交/取消 | 审批单 |
| `IotDeviceType` | `SMART_LOCK`、`ELECTRICITY_METER`、`COLD_WATER_METER`、`HOT_WATER_METER`、`GATEWAY_COLLECTOR`、`GAS_METER` | 硬件类型 |
| `UtilityPayModel` | `PREPAID`、`POSTPAID` | 预付/后付 |
| `WorkOrderKind` | `REPAIR`、`CLEANING`、`PATROL` | 维修/保洁/巡房（巡房另有独立任务表） |
| `WorkOrderStatus` | `SUBMITTED`、`PRE_AUDIT_PENDING`、`DISPATCHED`、`IN_PROGRESS`、`COMPLETED_WAIT_CONFIRM`、`POSTED_TO_FINANCE`、`CLOSED_ARCHIVED`、`CANCELLED` | 工单状态 |
| `WorkOrderSource` / `WorkOrderResponsibility` / `CreditPostStatus` | PC/APP/微信/系统；公司/租客/房东/第三方；未入账/待入账/已入账/减免 | 工单来源、责任、入账 |

其它枚举（组织与平台）：`CompanyStatus`、`UserAccountStatus`、`QuotaType`、`PermissionOperType`、`DataRangeScope`（SELF/GROUP/STORE/CITY/COMPANY）、`EmploymentStatus`、`ConfigScopeType`、`RuleDomain`、`ViewScope`、`OutboxStatus`、`ReadSyncStatus`。

### 1.2 按域归类的模型与关键字段

#### 租赁：房源与房间

- **`PropertyCommunity`**：小区，归属城市/区域。
- **`Housing`**（`housings`）：一套房子。关键字段：`businessType`、`houseCode`、`building`/`unitName`/`doorNumber`、户型与面积、`trustType`（默认 `LEASED_FROM_LANDLORD`）、楼层电梯、房东/企业主体（姓名及证件电话密文）、业务员/助理/管家、定价相关。按店面+业态、房源编号、人员索引。
- **`Room`**（`rooms`）：可出租单元。关键字段：`businessType`、`houseCode`、`roomNumber`/`childRoomNumber`、面积朝向配套、`leaseState`、脏房/配置中/冻结、待退待转待换待续标记、`pricingAmount`/`lowPriceAmount`、`activeContractId`、业务员/管家、空置天数、水电欠费天数、`version`。
- **`RoomDeliveryAsset` / `RoomMediaAsset` / `RoomFollowUpRecord` / `RoomMemoReminder`**：交割物品、图片视频、跟进、备忘。
- **`ButlerAssignmentRecord`**：管家调配历史。

#### 租赁：储备房源 / 储备客源

- **`ReserveHousing`**：储备房源，含地址、业主、状态、审批、业务员，可提交审批并转化为正式 `Housing`。
- **`ReserveCustomer`**：储备客源，含意向、紧急程度、`clientState`（默认 `FOLLOWING`）、公私盘、跟进日志、保护相关由规则表配置。
- **`ViewingAppointment`**：预约看房（更多被微信/租赁预约使用）。

#### 租赁：巡房、维修保洁、智能硬件

- **`PatrolRule` / `PatrolTask`**：巡房规则与任务。任务含 `triggerMode`、`resultStatus`、`status`、得分、检查结果 JSON、可转为维修工单。
- **`RepairWorkOrder`**：维修/保洁工单（`WorkOrderKind`）。状态机见上；可预审、派单、完工确认、入账、关闭。
- **`Supplier` / `SupplierWorker`**：维修保洁供应商与工人。
- **`PlatformIotBrand` / `IotVendorAccount` / `SmartDevice` / `LockPasswordAuth` / `UtilityRuleConfig` / `IotMeterRecord`**：品牌、厂商账号、设备、门锁密码、水电规则（含停电保护时段）、抄表记录。

#### 租赁周边（侧边栏不在这 14 项内，但同域）

- **`PropertyVerifyRecord`**：房源核验。
- **`HotelShortOrder`**：酒店/短租订单。
- **`DecorateReport`**：装修报备。
- **`PropertyAsset` / `GoodsWorkOrder`**：物品资产与物品工单。
- **`CheckoutSubleaseRequest`**：微信侧退房/转租申请。

#### 财务

- **`FeeSubject`**：三级科目树（`groupCode`/`subjectCode`/`tradeDirection`）。
- **`PaymentMerchantWallet`**：商户钱包（母/子商户号、微信支付宝授权、可分账、余额与冻结、凭证密文）。
- **`FinanceBill`**：账单。关键字段：`billCode`、关联店/房/合同/工单、`sourceType`、`tradeDirection`、收付款人、账期与应收付日、`receivableAmount`/`realAmount`/`debtAmount`、`billStatus`、逾期天数与滞纳金、业务员。子项在 **`FinanceBillItem`**。
- **`FinanceFlowRecord` / `FinanceFlowAllocation`**：实收付流水及分摊；带四级审核状态。
- **`EntrustPayoutOrder`**：代付单，含公私标识、四段金额（受 CHECK 约束守恒）、批次号、状态。
- **`InvoiceRecord`**：开票记录。
- **`FinancialAuditLog`**：只追加审计日志（运行角色对这张表禁止 UPDATE/DELETE）。

没有独立的「收支计划」表。计划页是按账单 `tradeDate` 的月份聚合。

#### 合同

- **`LegalContractSubject`**：签约公司主体。
- **`ContractTemplate` / `CaSignatureChannel`**：电子合同模板与 CA 通道配置。
- **`EnterpriseContract`**：企业整包合同。
- **`ContractTreaty`**（核心）：`contractNo`、`rentType`、`businessType`、`contractType`、`contractNature`、房源/房间快照、相对方姓名及电话证件密文、租期、租金押金、缴费方式、免租天数、其它费用与退租条款 JSON、`signStatus`/`contractStatus`、租前/租后 `AuditGateStatus`、`isFrozen`/`isRenewed`、退租时间与类型、`version`。租客合同与房东合同是同一张表，用 `rentType` 区分。
- **`ContractRentStage`**：分期应付/应收计划。
- **`TenantBlacklist`**：按电话/证件哈希拦截签约与转租。

#### 组织、权限、审批与其它（简表，90 个模型中的其余部分）

租户与配额：`Company`、`CompanyFeatureFlag`、`TenantQuotaLedger`、`TenantQuotaTransaction`。  
账号与会话：`UserAccount`、`RefreshSession`。  
组织与 RBAC：`PlatformPermissionCatalog`、`CompanyCity`、`StoreFront`、`StoreGroup`、`OrgDepartment`、`PositionRole`、`PositionPermission`、`VisibleRangePolicy`、`CompanyMember`。  
配置：`SysDictionaryCategory`、`SysDictionaryItem`、`BusinessRuleConfig`、`UserViewPreference`。  
审批：`ApprovalInstance`、`ApprovalStepRecord`、`AdminApprovalApplication`、`AuditTodoAlert`。  
人事/微信/营销/商务：`Hr*`、`Wechat*`、`Marketing*`、`BusinessServiceOrder`、`BusinessAppSubscription` 等。  
基础设施：`DomainOutboxEvent`、`SystemAnnouncement`。

---

## 2. API 模块、路由与业务规则

技术栈：NestJS 11 + Fastify，统一前缀 `/api/v1`，权限装饰器 `RequirePermission`，租户上下文通过 `TenantPrismaService` 在事务里 `set_config('app.current_company_id', companyId, true)`，由 Postgres RLS 强制隔离。

控制器分布在 `apps/api/src/modules/`：`iam`、`property`、`contract`、`finance`、`crm`、`operations`（含租赁子菜单、巡房/核验/酒店订单、营销商务）、`iot`、`governance`，另有 `health`。全库约 **432** 条路由。

### 2.1 与 14 子模块直接相关的路由（方法 + 路径 + 用途）

#### 合同 `ContractController`

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/contracts` | 租客/房东合同列表（`rentType` 过滤） |
| GET | `/api/v1/contracts/export` | 导出 Excel |
| GET | `/api/v1/contracts/summary-counts` | 状态汇总计数 |
| POST | `/api/v1/contracts/preview-bills` | 签约前账单试算 |
| POST | `/api/v1/contracts/register-tenant/check` | 登记租客预检（黑名单、年龄等） |
| POST | `/api/v1/contracts/register-tenant` | 登记租客并生成合同 |
| POST | `/api/v1/contracts` | 创建合同 |
| GET/PATCH | `/api/v1/contracts/:contractId` | 详情 / 更新 |
| PUT | `/api/v1/contracts/:contractId/tenant` | 更新租客资料（禁止提交掩码值） |
| POST | `.../sign` | 签字 |
| POST | `.../renew` | 续租（生成新合同） |
| GET/POST | `.../checkout-preview`、`.../checkout` | 退租试算与执行 |
| POST | `.../exchange` | 换房 |
| POST | `.../sublease` | 转租（可只打标，或换新租客关旧开新） |
| POST | `.../extend` | 延期（原合同续期并补一期账单） |
| POST | `.../terminate` | 解约，取消未付账单，房间回空 |
| POST | `.../toggle-freeze` | 冻结/解冻 |
| GET/POST/DELETE | `/api/v1/contracts/blacklist` | 租客黑名单 |
| GET | `/api/v1/legal-subjects` | 签约主体 |
| GET/POST | `/api/v1/contract-channels` | CA 通道配置 |
| GET/POST | `/api/v1/contract-templates` | 电子合同模板 |
| GET/POST/PATCH | `/api/v1/enterprise-contracts` | 企业合同及状态 |

#### 财务 `FinanceController`（前缀 `/api/v1/finance`）

- 账单：`GET/POST /bills`，`GET /bills/:billId`，`PATCH/DELETE /bills/:billId`，`POST /bills/:billId/settle`，`POST /bills/batch-settle`，`POST /bills/batch-remind`，导入导出与模板。
- 流水：`GET /flows`，导出、备注导入，`POST /flows/:flowId/audit-transition` 四级审核流转，`POST /flows/:flowId/reverse` 冲红。
- 代付：`GET/POST /payouts`，`GET /payouts/summary`，导入导出与模板。
- 欠款：`GET /arrears`、`GET /arrears/export`（未结清账单聚合 + 逾期分桶）。
- 收支计划：`GET /plan`、`GET /plan/export`（按账单月份聚合，无独立计划实体）。
- 钱包与开票：`GET/POST /wallets`，`GET/POST /invoices`，`PATCH /invoices/:invoiceId`。
- 科目与明细：`GET /fee-subjects`，`GET /bill-items`。

#### 储备 CRM `CrmController`（`/api/v1/crm`）

储备房源：列表、创建、修改、删除、批量改业务员、提交审批、转化为正式房源。  
储备客源：列表、创建、修改、删除、批量改业务员。  
另有 `GET /rankings`、`GET/PUT /protect-rules`（公海/保护规则）。

#### 房源/房间 `PropertyController`（租赁三业态的数据面）

主要前缀：

- `/api/v1/housings`：列表、创建、详情、更新、批量改价/改业务员/调店、软删等。
- `/api/v1/rooms`：列表、详情、更新、定金登记与退定、运营标记、交割物品、跟进与备忘、发券、软删、媒体上传。
- `/api/v1/media/*`：公开媒体与扫码上传会话。
- `/api/v1/recycle-bin/*`：房源/房间回收站恢复与彻底删除。
- `/api/v1/rules/effective`、`PUT /api/v1/rules/:scopeType/:scopeId`：公司/店/小区/房间规则继承。
- `/api/v1/views/:viewCode`：列表视图与列偏好。

#### 维修保洁 `OperationsController` 中的工单

`/api/v1/work-orders`：汇总、列表、创建、详情、派单/状态流转、批量删除、班次计划 CRUD。

#### 巡房 `LeaseExtensionsController`

`/api/v1/patrol/overview`，规则 CRUD，按规则生成任务，任务创建/完成/改巡房人/取消/转维修/删除/导出。

#### 智能硬件 `IotController`（`/api/v1/iot`）

品牌、厂商账号、设备汇总与异常、统一列表、绑定/解绑/更新、抄表、下发指令（开锁/通断电/充值/清除异常）、门锁密码签发与冻结、水电规则与强制执行、厂商 webhook（需 HMAC）。

### 2.2 其它 API 模块（复刻范围外，但会共用）

- **IAM**（约 53 条）：登录/刷新/登出/切公司、组织树、员工入职与调动、RBAC 职位权限、邀请码。邀请员工默认密码仍为固定演示口令（已知缺口）。
- **Governance**：业务审批决策（通过后可把租后审核合同打成 `ACTIVE`）、字典、审计待办、短信模板（含 simulate）、微信配置。
- **租赁周边**：装修报备、供应商、资产、物品工单、房源核验、酒店短租订单、管家调配、工作台指标。
- **人事 / 微信 / 营销 / 商务 / 报表**：各自成套 CRUD。
- **健康检查**：`GET /api/v1/health`。

### 2.3 重要业务规则

规则引擎在 `packages/domain-rules`（身份证与年龄、空置天数、递增租金、缴费方式与租期校验、房东/租客账单试算、退租结算、流水四级审核、16 旗数据范围与字段脱敏、金额四则与代付四段守恒），服务层在 `contract.service.ts` / `finance.service.ts` / `governance.service.ts`。

**合同创建与审核门**

- 审核开关来自 `BusinessRuleConfig`，`ruleDomain=AUDIT_GATE`，`ruleKey=contract_gates`（`tenantsBefore` / `housingBefore` / `tenantsAfter` / `housingAfter` / `tenantCheckout` / `landlordCheckout`）。
- 新建合同：若开租前审核 → `PENDING_BEFORE_AUDIT` + 生成审批单；否则 → `TO_BE_SIGNED`。
- 签字前提：合同必须是 `TO_BE_SIGNED`。电子签会扣 `ELECTRONIC_CONTRACT` 配额，但没有调用会签约/上上签实签接口，只写 `signStatus=SIGNED`。
- 签字后：若开租后审核 → 合同变为 `PENDING_AFTER_AUDIT` 并生成 `TENANT_AFTER_SIGN` / `LANDLORD_AFTER_SIGN` 审批；否则直接 `ACTIVE`。
- **关键不一致（产品问题）：租客合同签字时，无论是否进入租后审核，房间都会立刻写成 `leaseState=LEASED` 且 `activeContractId` 指向该合同。** 续租、退租、转租、换房、延期都要求合同是 `ACTIVE`（退租在已是 `CHECKING_OUT` 且 `bypassApprovalGate` 时除外）。因此「房已租、合同还在待审核」时，后续动作会被拦截。审批通过时，`governance.service` 会把合同改为 `ACTIVE`，但不会再改一次房态（房态早已是已租）。

**续租 / 延期 / 解约 / 冻结**

- 续租：仅 `ACTIVE` 且 `isRenewed=false`。旧合同标已续并 `SETTLED_CLOSED`，新合同性质 `RENEWAL`；若开租前审核则新合同进 `PENDING_BEFORE_AUDIT`，否则直接 `ACTIVE`，房间保持 `LEASED`。
- 延期：仅 `ACTIVE` 且未冻结；拉长 `contractEnd` 并补一期账单；若房间已是 `EXPIRED` 则拉回 `LEASED`。
- 解约：非已结/已终止即可；取消 `PENDING` 账单；租客房间在仍指向该合同时回 `VACANT`，门锁密码冻结。
- 冻结：切换 `isFrozen`。

**退租 / 换房 / 转租**

- 退租：默认要求 `ACTIVE`。若配置了退房审批且未 bypass，合同先到 `CHECKING_OUT`，房间打 `treatCheckOut`，生成审批；通过后再结算。结算用 `calculateCheckoutPreview`（押金 − 未付 − 按 30 日折算租金 ± 调整项），最终房间回空。
- 换房：仅 `ACTIVE` 的租客合同；目标房必须 `VACANT` 且未冻结。旧合同结清，旧房回空打脏房，新合同 `ROOM_EXCHANGE` 直接 `ACTIVE`，新房 `LEASED`。
- 转租：仅 `ACTIVE` 且未冻结的租客合同。`markOnly` 只打 `treatSublease`；完整转租则关旧开新（新租客要过黑名单），新合同 `ACTIVE`、新房已租。

**定金与房态**

- 空房可登记定金，房态改为 `RESERVED`；退定后回到 `VACANT`。签约时可扣定金。已租/已定房间不能直接删除。

**财务**

- 流水审核顺序：审核 → 复核 → 出纳 → 终审（`evaluateFlowAuditTransition`）。
- 代付四段金额必须守恒（RLS 测试里有 CHECK 约束用例）。
- 批量催收只写审计日志和 outbox，不发真实短信/微信。
- 收支计划不是可编辑的计划表，只是账单按月汇总。

**数据范围与字段权限**

- 列表和写操作走 `DataRangeScope`（本人/组/店/城市/公司）及 16 旗可见范围。合同核心字段（姓名、电话、证件、地址、银行卡等）按职位字段权限脱敏。

---

## 3. Web 前端：路由、布局、设计令牌与可复用组件

技术栈：Next.js 15 App Router、React 19、Tailwind CSS 3.4、TanStack React Query 5、lucide-react、zod。没有使用 shadcn/antd/MUI；组件是项目内的 MengineWork（`mw-*`）体系。无独立 CSS-in-JS。

### 3.1 路由与页面清单

根布局：`apps/web/src/app/layout.tsx`（中文 `zh-CN`，包裹 `AuthProvider` + `WorkspaceTabsProvider`）。`/` 会进入工作台。登录页 `/login` 不走壳层。

| 路由 | 页面文件（约行数） | 对应能力 |
| --- | --- | --- |
| `/property?mode=WHOLE\|JOINT\|CENTRALIZED` | `property/page.tsx`（5461） | 整租 / 合租 / 集中，三态共用一页 |
| `/crm?tab=housings\|customers` | `crm/page.tsx`（2620） | 储备房源 / 储备客源 |
| `/patrol` | `patrol/page.tsx`（1672） | 巡房 |
| `/work-orders` | `work-orders/page.tsx`（2070） | 维修保洁 |
| `/iot` | `iot/page.tsx`（1931） | 智能硬件 |
| `/finance?tab=...` | `finance/page.tsx`（4098） | 流水账/账单/冲红、欠款、收支计划、代付、钱包与开票 |
| `/contracts?tab=tenant\|landlord\|enterprise\|templates` | `contracts/page.tsx`（2645） | 租客/房东/企业合同、模板 |
| `/dashboard` | 工作台 | 全房通风格指标与页签设置 |
| `/approvals` | 审批中心 | 业务 / 储备 / 申请管理 |
| `/hr` `/wechat` `/marketing` `/business` `/reports` `/settings` | 各页 | 人事、微信、营销、商务、报表、系统设置（含 RBAC） |
| `/property-verify` `/hotel-orders` `/decorate-report` `/suppliers` `/assets` | 各页 | 核验、酒店订单、装修、供应商、资产（租赁周边） |
| `/mobile-upload` | 扫码上传 | 房间媒体 |

财务页内部 tab：`bills`、`flows`、`reversals`、`arrears`、`plan`、`payouts`、`wallets`（开票也挂在这个 tab 下）。侧边栏把 `bills/flows/reversals` 都算作「流水账」。

### 3.2 整体布局结构

实现于 `apps/web/src/components/app-shell.tsx`（约 1291 行）+ `workspace-tabs-provider.tsx`。仿全房通多页签工作台，视觉用 MengineWork。

```
┌───────────┬──────────────────────────────────────────────┐
│ 左侧边栏  │ 顶栏 46px（城市、页签条、告警铃、二维码、帮助、用户） │
│ 188px     ├──────────────────────────────────────────────┤
│ 可收起到  │ 内容区：各业务页，常用 mw-saas-sheet 铺满视口   │
│ 60px      │ （工具条 / 筛选条 / 表体 / 底部分页）            │
│ 一级模块  │                                              │
│ + 子菜单  │                                              │
└───────────┴──────────────────────────────────────────────┘
```

- 侧栏可折叠；折叠后悬停弹出 flyout 子菜单。默认展开「租赁管理」。
- 租赁子菜单正是这 8 项：整租、合租、集中、储备房源、储备客源、巡房、维修保洁、智能硬件。
- 财务子菜单：流水账、欠款统计、收支计划、代付管理，外加「开票管理」（指向 `tab=wallets`）。
- 合同子菜单：租客合同、房东合同，外加企业合同、电子合同模板。
- 顶栏是可钉、可关闭、可右键「关闭其它/右侧/全部」的工作区页签，不是浏览器原生 tab。
- 登录后未登录会跳 `/login`。权限不够的模块不显示。

房源页另有「经典分屏」（`classic-split-view.tsx`）、房间/房东信息页签、综合查询、默认视图、批量操作、偏好设置（号称 15 专题）、登记房东/租客、33 维筛选抽屉、列冻结。

### 3.3 UI 库与设计令牌

定义在 `apps/web/tailwind.config.ts`（`mw.*` 色板与阴影）和 `apps/web/src/app/globals.css`（CSS 变量与组件类，727 行）。

| 令牌 | 值 |
| --- | --- |
| 画布 | `#f4f6fb` / `#f6f7fa`（`--mw-canvas` / `mw-canvas`） |
| 登录画布 | `#ebf0f8` |
| 主文字 / 次文字 / 弱文字 | `#191b2e` / `#4f5368` / `#8b8fa3` |
| 品牌蓝 / 悬停 | `#245ce5` / `#1949c7` |
| 强调蓝 / 悬停 | `#3a7af0` / `#2d68dc` |
| 选中底 / 字 | `#e4eeff` / `#185bb1` |
| 边框 | `#dce4ec` |
| 字体 | Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif |
| 工作台圆角 | 内容卡片常见 `12px`（`.mw-saas-sheet`）；小按钮 `4px`；部分主操作按钮 `8px` |
| 表格 | 12px 字号、表头/行高 36px、粘性表头、右侧操作列冻结、行悬停 `#f5f9ff` |

主要样式类：`.mw-saas-sheet`（整页表单工作区）、`.mw-qft-table`、`.mw-qft-btn-view` / `register` / `more`、`.mw-btn-primary` / `secondary`、`.mw-glass-header` / `rail` / `panel`、`.mw-tab-item`、`.mw-card`、`.mw-select-trigger`、`.mw-popover`、入场动画 `.mw-page-enter` / `.mw-stagger`。个别危险操作（如退定）使用砖红 `#a43e42`，不是主色。

### 3.4 可复用的表格 / 表单 / 弹窗组件

| 组件 | 路径 | 作用 |
| --- | --- | --- |
| `QftDetailModal` | `components/qft-detail-modal.tsx` | 居中多页签详情弹窗（标题、徽标、页签、可选右栏），房间/房东/合同/财务/工单/CRM/审批等共用 |
| `QftPagination` | `components/qft-pagination.tsx` | 底部分页：页码、每页条数、跳转、左侧汇总 |
| `MwSelect` | `components/mw-select.tsx` | 替代原生 select |
| `MwConfirmDialog` | `components/mw-confirm-dialog.tsx` | 确认对话框 |
| `.mw-qft-table` 等 CSS | `globals.css` | 高密度表，不是独立 React 表格库 |
| `ClassicSplitView` | `property/classic-split-view.tsx` | 租赁经典左右分屏 |
| `MoreFiltersDrawer` / `PreferenceSettingsModal` | `property/` | 多维筛选与列/专题偏好 |
| 登记/详情弹窗 | `register-tenant-modal.tsx`、`register-landlord-modal.tsx`、`room-detail-modal.tsx`、`landlord-detail-modal.tsx` | 租客/房东登记与房间 360 档案（多页签） |
| `SearchableMemberSelect` | 人员搜索下拉 | 业务员/管家等 |
| 批量弹窗 | 调店、批量转业务员、管家分配、房间导入 | 租赁批量操作 |
| `ContractBillPreviewPanel` | 签约账单试算面板 | 合同 |
| `RoomMediaSection` | 房间媒体与扫码上传 | 租赁 |

新增页面应优先复用上述壳、表、分页和弹窗，不要另起一套视觉。

---

## 4. 与全房通 14 个子模块的粗对照

判定口径：已有 = 有独立入口 + 数据模型 + 主路径 API/页面，可在系统内走通主要 CRUD 或生命周期；部分 = 有壳和主链路，但状态机、外部通道、或布局深度明显弱于「完全 1:1」；没有 = 代码中不存在（本批 14 项均不是）。

「对应代码」只列主入口，相关模型见第 1 节，路由见第 2 节。

| # | 全房子模块 | 判定 | 对应代码 | 说明与缺口 |
| --- | --- | --- | --- | --- |
| 1 | 整租管理 | 部分 | 前端 `/property?mode=WHOLE`，`apps/web/src/app/property/page.tsx` + `components/property/*`；API `PropertyController` + 登记/合同服务 | 与合租/集中共用同一巨页，靠 `BusinessType=WHOLE` 过滤。已有列表/卡片/经典分屏、筛选与列偏好、登记房东/租客、房间详情、定金、批量改价/调店/转业务员。是否与全房通整租专属布局、列、筛选项 1:1，需用正在采集的规格核对。 |
| 2 | 合租管理 | 部分 | 同上，`mode=JOINT`（默认） | 合租有房间号/子间、公区图片等处理，但仍是同一套页面，不是独立布局。 |
| 3 | 集中管理 | 部分 | 同上，`mode=CENTRALIZED` | 代码里有集中房态筛（全部/可租/已定/冻结/未租/已租/已到期）和「已租完/未租完」。酒店式楼栋/房型/短租是否达到全房通集中管理深度，待规格对照。短租订单在独立页 `/hotel-orders`，不在这 14 项导航里。 |
| 4 | 储备房源 | 已有 | `/crm?tab=housings`，`crm/page.tsx`；API `/api/v1/crm/reserve-housings*`；模型 `ReserveHousing` | 列表、增删改、改业务员、提交审批、转为正式房源均已实现。 |
| 5 | 储备客源 | 已有 | `/crm?tab=customers`；API `/api/v1/crm/reserve-customers*`、`protect-rules`、`rankings`；模型 `ReserveCustomer` | CRUD、保护规则、排行已有。 |
| 6 | 巡房管理 | 已有 | `/patrol`；API `/api/v1/patrol/*`；模型 `PatrolRule`/`PatrolTask` | 规则、生成任务、完成/改人/取消/转维修/导出已有。 |
| 7 | 维修保洁 | 已有 | `/work-orders`；API `/api/v1/work-orders*`；模型 `RepairWorkOrder`，供应商在 `/suppliers` | 预审、派单、完工、入账、关闭及班次计划已有。供应商/工人是配套页，不在这 14 项导航内。 |
| 8 | 智能硬件 | 部分 | `/iot`；API `/api/v1/iot/*`；模型 `SmartDevice` 等；网关 `iot-gateway.adapter.ts` | 设备、抄表、指令、门锁密码、水电规则、webhook 签名校验已有。默认是 **模拟适配器**（智房电表/通通锁只在配置了环境变量时标记为 LIVE_CONFIGURED，仍不发真实厂商协议）。这是硬件模块最大的缺口。 |
| 9 | 流水账 | 已有 | `/finance?tab=bills`（侧栏把 `flows`/`reversals` 也算进来）；`finance/page.tsx`；API `/api/v1/finance/bills*`、`/flows*` | 手工记账、核销、导入导出、流水四级审核、冲红已有。需对照全房通：其「流水账」是否等于本系统的账单+流水，还是单独一本流水账。 |
| 10 | 欠款统计 | 部分 | `/finance?tab=arrears`；`GET /api/v1/finance/arrears` | 由未结清账单聚合，带 1–3/4–7/8–15/15+ 天分桶和导出。催收只写日志/outbox，不发短信。是否具备全房通按店/业务员/账龄的更细报表与跟进动作，待规格核对。 |
| 11 | 收支计划 | 部分 | `/finance?tab=plan`；`GET /api/v1/finance/plan` | **没有计划表。** 仅按账单交易月汇总应收应付与已结/未结。若全房通支持编制/调整计划，这里还缺实体和写接口。 |
| 12 | 代付管理 | 部分 | `/finance?tab=payouts`；API `/payouts*`；模型 `EntrustPayoutOrder` | 列表、提交、汇总、导入导出、公私标识、四段金额守恒已有。未见真实银行/支付通道，状态机停在系统内部。 |
| 13 | 租客合同 | 部分 | `/contracts?tab=tenant`；`contract.service.ts`；模型 `ContractTreaty`（`TENANT_RECEIVABLE`） | 列表、试算、登记、签字、续租、退租、换房、转租、延期、冻结、解约、黑名单、导出已有。主要缺口：① 签字后房态立刻已租，合同却可能停在 `PENDING_AFTER_AUDIT`，而续/退/转/换/延都要求 `ACTIVE`；② 电子签只扣配额，不走 CA；③ 列表状态口径（待签字/审核中/在租中等）与全房通「将搬入/将到期/已被续约/房源已删除」及「待签字也可退房换房续约」可能不一致，需用线上规格对齐。 |
| 14 | 房东合同 | 部分 | `/contracts?tab=landlord`，同一套 API 与表，`rentType=LANDLORD_PAYABLE` | 与租客合同共享工作台，列和操作略少。登记走「登记房东」。审核门与签字后房态问题同样存在（房东合同一般不改房间 `LEASED`）。企业合同、模板是额外子菜单。 |

**这一批里最大的缺口，按影响排序：**

1. **合同状态机与全房通运营口径可能打架**（租客/房东合同，也连带整租/合租/集中的房态）。签字立刻改房态、后续动作却卡在 `ACTIVE`，是已经写进代码的行为；全房通线上更可能是「待签字房间已是已租，且待签字也可以退房/换房/续约」，租后审核超时才限制收支和转续租。这会在复刻时成为必须拍板的产品规则。
2. **外部通道基本是空转**：智能硬件网关、电子签、催收短信、代付打款、开票都没有真实对接。页面可以点，链路在系统内结束。
3. **收支计划不是一等公民**，只有账单月报。
4. **整租/合租/集中共用一页**，布局 1:1 仍要对照规格，不能因为已经有 mode 切换就当成复刻完成。
5. 侧栏信息架构的小差异：财务「流水账」混合了账单与流水；「开票管理」指向钱包 tab。

仓库里另外已经有审批中心、人事、微信、营销、商务、报表、核验、酒店订单、装修、供应商、资产等工作台，超出这 14 项，复刻时不要误删，但也不是本批范围。

---

## 5. 测试与 CI：加新模块时必须遵守的约束

### 5.1 CI 硬门槛

`.github/workflows/ci.yml`，PR 和 `main` 推送都会跑，两个 job：

1. **Lint, typecheck, build**：`pnpm lint`（ESLint，`--max-warnings 0`）、`pnpm typecheck`、`pnpm build`、`@mengine/domain-rules` 单测。
2. **Postgres tests**（依赖上一 job）：拉起 Postgres 16，用 `pnpm db:migrate` + `pnpm db:seed` 初始化（不要用会丢掉 `_prisma_migrations` 的 bootstrap --reset），然后：
   - `@mengine/database` 测试（含 RLS）
   - `@mengine/api` 测试
   - 重置演示库后启动 API/Web，跑 `tests/e2e`（Chrome）。任一步失败即红。

本地一键：`pnpm test:all`（`scripts/test-all.sh`）。会重建库，先检查 4000/3000 端口必须空闲。

相关测试目录：

- 领域规则：`packages/domain-rules/test/*`
- RLS 与迁移角色：`packages/database/test/rls-isolation.spec.ts` 等
- API：`apps/api/test/m2-leasing-core.spec.ts`、`m3-leasing-submenus.spec.ts`、`core-e2e.spec.ts`、`security-guards.spec.ts`
- E2E：`tests/e2e/tier1`–`tier5`（含租赁生命周期、越权、对抗用例）

改租赁/财务/合同，至少要保持租赁生命周期与 RLS 边界测试为绿；新状态流转应补 API 或 E2E，而不是只改页面。

### 5.2 迁移方式

- 只允许 **Prisma Migrate 版本化 SQL**，目录 `packages/database/prisma/migrations/`。命令：`pnpm db:migrate`（deploy）、`pnpm db:migrate:dev`、`pnpm db:migrate:baseline`。
- 运行时角色必须是 `mengine_app`：`LOGIN`、`NOSUPERUSER`、`NOBYPASSRLS`。迁移角色是 `mengine_migrator`。`migrate.ts` 若发现 app 角色可绕过 RLS 会拒绝继续。
- **新租户表必须在同一条迁移里**写入：`ENABLE + FORCE ROW LEVEL SECURITY`，以及 `USING ("company_id" = app_current_company_id()) WITH CHECK (...)` 的隔离策略。`ALTER DEFAULT PRIVILEGES` 只会给 `mengine_app` 自动发 DML 权限，**不会**自动加 RLS。只追加、不许改的表还要重复 `REVOKE UPDATE, DELETE`（参见 `financial_audit_logs`）。
- 生产环境拒绝默认密钥与默认库口令（`PII_ENCRYPTION_KEY`、`PII_BLIND_INDEX_KEY`、`JWT_*`、`CORS_ORIGINS`、`IOT_WEBHOOK_HMAC_SECRET`、`APP_DB_PASSWORD` 等）。

### 5.3 租户隔离与 RLS

- API 禁止用未绑定租户上下文的 Prisma 客户端读业务表。必须走 `withTenant(companyId, ...)`。
- RLS 单测会验证：未设置 `app.current_company_id` 时看不到租户行；Alpha/Beta 公司互不可见；跨租户 INSERT 被拒；几乎所有非全局表都是 ENABLE+FORCE 且至少一条 policy。
- 列表过滤还要叠加职位数据范围，不能只靠 RLS。

### 5.4 PII 加密

- 电话、证件、银行卡等入库必须 `encryptPii`，查询用 `hmacBlindIndex`，展示用掩码字段。更新接口会拒绝把已掩码的值写回去。
- 密钥来自环境变量，生产禁止使用代码里的开发默认 hex。更换密钥需要数据迁移，不能只改环境变量（测试机升级时尤其要注意）。

### 5.5 测试库重置

- `tests/support/reset-demo-database.ts` 会 TRUNCATE 公共业务表并重新 seed，但 **跳过 `_prisma_migrations`**。
- 默认只允许对主机为 localhost/127.0.0.1/::1、库名为 `mengine_rental` 的库执行。其它环境必须显式设置 `MENGINE_ALLOW_DEMO_DB_RESET=1`。
- 各测试套件自行清理/重种，不要依赖「上一个套件留下的数据」。

### 5.6 其它已知约束（安全残留，正式给真用户前要修，但不挡本批复刻开工）

- 前端 token 仍放在 `localStorage`。
- 邀请员工默认密码仍是固定演示口令。
- 基线检测是指纹校验，不是全库比对。
- `ALTER DEFAULT PRIVILEGES` 会给未来新表自动发 DML，所以漏写 RLS 会成为高风险漏洞——CI 的 RLS 全表扫描是最后一道闸。

---

## 附录：盘点时的阅读入口

- Schema：`packages/database/prisma/schema.prisma`
- 领域规则：`packages/domain-rules/src/leasing-rules.ts`、`contract-finance.ts`、`data-scope.ts`、`crypto.ts`
- 合同状态机：`apps/api/src/modules/contract/contract.service.ts`（`signContract` / `renewContract` / `executeCheckout` / `exchangeContract` / `subleaseContract` / `extendContract`）
- 租后审核落地：`apps/api/src/modules/governance/governance.service.ts`
- 壳层导航：`apps/web/src/components/app-shell.tsx`
- 设计令牌：`apps/web/src/app/globals.css`、`apps/web/tailwind.config.ts`
