# 第 3 批 PR21 验收：合同设置与审批设置开关

本文件是第 3 批 PR21 的验收依据。代码和测试按这里的清单写。假数据名称带「测试-勿用」。电子签、CA、短信、代付都不接真实通道。

依据：

- `docs/qft-replica/qft-spec.md` 第 15、16 节（本文 `spec:569-599`）
- `docs/qft-replica/qft-contract-status.md` 第 11–13 行（审批菜单、30 天租后限制、盖章人开关关闭）
- `docs/qft-replica/plan.md` 第 3.4、4 节（审核开关默认关；电子签只做未接入）
- 截图对照编号（截图不入库）：`218edf5188165c0dea5b5f70b7a30f819ac450e96aa6966e6c48cb3b43b1e1f4.png`（合同设置）、`c850d3f65937f39100ee0a82a75f359e585bafbd5853e510db91e3f884f9a704.png`、`6bb064c6b9f9b0f44d540d28962fa747726b3819c5c67693f9e2f1fb626ccc75.png`（业务审批）
- 现有实现（本 PR 只写开关和模板列，不改读取判定）：`contract-audit.helper.ts` 的 `loadContractAuditGates`、`packages/domain-rules/src/contract-lifecycle.ts` 的 `contractBeforeSigning` / `contractAuditRestriction` / `isAfterAuditOverdue`、`contract.service.ts` 的退房分支、`finance.service.ts` 的 `assertContractAllowsFinance`

`origin/main` 上 `apps/web/src/app/contracts/page.tsx` 仍是整页合同中心，不是 PR10 拆薄后的页面。本 PR 不改该文件。合同设置页面放在 `apps/web/src/app/settings/contract/page.tsx`（路径 `/settings/contract`）。

## 1. 对照验收表

| # | 项 | 全房通表现 | 依据 | 本 PR 结论 |
| --- | --- | --- | --- | --- |
| 1 | 合同设置 URL / 顶部 tab | `system-settings/contract`；模板设置 \| 公司主体/表单设置 \| 电子合同使用记录 | spec:569-570 | 已实现三个 tab，文案原文。页面路径 `/settings/contract`。后两个 tab 内容待采集（spec:577）：公司主体只读沿用现有 `legal-subjects`；电子合同使用记录只读沿用现有配额账本里的 `ELECTRONIC_CONTRACT`，没有则空态 |
| 2 | 模板子 tab | 电子合同模板 \| 纸质合同模板 \| 电子定金模板 | spec:571 | 已实现三个子 tab。电子定金模板内容待采集，固定空态且不请求列表 |
| 3 | 按钮 | + 新增标准合同、+ 新增非标准合同 | spec:572 | 已实现按钮原文。新增表单字段未采集（spec:577）：沿用现有创建模板表单（名称、业态、合同方向、契约类型），并标明待采集。标准 / 非标准写入 `contract_kind` |
| 4 | 筛选 | 合同类别、业务类型、合同种类 | spec:573 | 已实现三个筛选项。下拉选项待采集，只显示「待采集」，不编造选项，筛选不发猜测值 |
| 5 | 列 | 合同类别、模板名称、适用店面、房屋类型、合同种类、合同主体、业务类型、托管类型、操作（预览 / 修改 / 盖章设置 / 更多） | spec:574 | 已实现，列序与原文一致。适用店面 = `applicable_store_ids`，空数组显示「全部」。预览打开净化后的 `templateContentHtml`。盖章设置打开盖章弹窗 |
| 6 | 合同设置弹窗 | 「企业盖章人设置」开关（采集时关闭）。说明「开启后，在企业签约时，只能由设置的盖章人进行签约。」 | spec:575 | 已实现开关与说明原文，默认关。开启只保存配置，不接 CA。签约限制盖章人是内部约定：单独的标记已盖章接口检查当前用户是否在名单中；不改 `signContract` |
| 7 | 电子签按钮 | 标「未接入」 | spec:579；plan.md 第 4 节 | 已实现。按钮可见，点击只显示未接入，不调外部厂商 |
| 8 | 业务审批 URL / 顶部 | `approval/business`；整租合租类 \| 集中类；右上「审批设置」「批量审批」 | spec:585-586 | 已实现两个分类入口和「审批设置」。`main` 上没有批量通过可以沿用，批量审批按钮保留原文、禁用并标「待接入」，不发请求 |
| 9 | 左侧菜单 | 整租合租类十项；集中类至少租客租前审核、房东租前审核、租客退房审批 | spec:587-588 | 已有菜单包含这十项，本 PR 不删不改审批列表。集中类标签标「待采集」，列表暂与整租合租类同一组，不按未采集的业态规则过滤 |
| 10 | 审批设置弹窗 | tab：开房审批设置、审批扫描设置、审批排序。子 tab：租前租后审核、退房审核设置、代金券审批设置、交割单审批设置、定金审批设置、操作日志 | spec:593 | 已实现弹窗与 tab 结构。只有「租前租后审核」「退房审核设置」提交 `contract_gates`。其余子 tab 和另外两个主 tab 标「待接入」，不发请求 |
| 11 | 租前审核 | 启用房东租前审核、启用租客租前审核。审批人 = 各店店长审核 / 授权指定人员，可勾选「开启发送待办」。功能说明原文 | spec:595 | 开关 = `housingBefore` / `tenantsBefore`。说明原文。审批人选择与「开启发送待办」无后端字段，标待接入，不提交 |
| 12 | 租后审核 | 启用房东租后审核、启用租客租后审核。超 30 天未审核禁止收支房租、转续租 | spec:597；`qft-contract-status.md` | 开关 = `housingAfter` / `tenantsAfter`。30 天规则已在 `isAfterAuditOverdue` 实现，本 PR 不新增、不修改 |
| 13 | 退房审核 | 租客退房审批、房东退房审批 | spec:587 | 开关 = `tenantCheckout` / `landlordCheckout` |
| 14 | 默认状态 | 采集时四个租前租后开关全关。按钮：保存、关闭 | spec:597；spec:599 | 按钮文案原文。不更新任何已有租户的 `contract_gates`。新公司仍由已合并的 `seed_company_defaults` 写入四个 false |
| 15 | 复刻口径 | 做成可选开关，默认关闭；不把完整审批中心纳入本批 | spec:599；plan.md 3.4 | 遵守。不新增审批流程引擎，不改审批通过后的状态机 |

### 1.1 内部约定（规格没写死、本 PR 写明的口径）

1. 电子合同模板对应 `contractType` 为 `STANDARD_ELECTRONIC`、`ENTRUST_MANAGED`、`SUBLEASE_AGREEMENT`、`ENTERPRISE_BULK`；纸质合同模板对应 `PAPER_ARCHIVE`。电子定金没有枚举，列表恒为空。常量名 `QFT_TEMPLATE_MEDIUM_CONTRACT_TYPES`，注释写明待与全房通核对。
2. `applicable_store_ids` 空数组 = 全部店面。省略该字段的旧创建请求仍写入空数组，避免旧合同页创建模板被拒绝。显式传入的店面必须属于当前公司且落在当前工作范围，否则 400 或 404。
3. 企业盖章人限制不进入 `signContract`。`POST /contract-templates/:id/stamp-mark` 在开关打开时检查当前用户是否在 `stamp_config.personMemberIds`，通过后只写内部标记，`channelStatus = NOT_CONNECTED`。
4. 集中类左侧菜单与整租合租类使用同一组已有场景，标签标「待采集」。不删除现有「报修前置审」「维修入账审」两项，以免改动审批列表。不按业态猜测过滤。
5. 模板 HTML 预览去掉脚本、事件属性和 `http(s)://`、`javascript:` 外链。占位符（如 `{{counterpartyName}}`）原样保留，不替换成租客数据。

### 1.2 现有判定（只读，本 PR 不改）

租客租前审核打开后，新登记租客合同由 `contractBeforeSigning` 写成 `contractStatus = PENDING_BEFORE_AUDIT`、`beforeAuditStatus = PENDING`。

- 「不能生成合同」的现有表现：`POST /contracts/:id/sign` 返回 409，消息为 `Contract must be TO_BE_SIGNED to sign (current: PENDING_BEFORE_AUDIT)`。
- 「不能生成应收房租」的现有表现：此后 `POST /api/v1/finance/bills` 若明细科目含 `rent` / `overdue_rent` / `landlord_rent`，`assertContractAllowsFinance` 返回 409，消息为 `租前审核通过后才可操作应收应支`。
- 登记事务里的 `generateScheduleBillsInTx` 仍会写入分期账单。这是现有代码，本 PR 不改。全房通是否要求登记当下就不落账单，待采集。

租客退房审批打开后，`executeCheckout` 把合同改为 `CHECKING_OUT` 并挂 `TENANT_CHECKOUT` 审批，不调用 `finalizeCheckoutInTx`。关闭后同一接口直接结算到 `SETTLED_CLOSED`。

租后 30 天：`isAfterAuditOverdue` 在生命周期版本 2、状态属于 `PENDING_AFTER_AUDIT` / `RECTIFYING` / `CHECKING_OUT`、租后审核为 `PENDING` 或 `REJECTED`、且 `signedAt` 早于 30 天时成立。`contractAuditRestriction` 对租金科目返回 `租后审核超时，请先完成审核`；`contractAllowedActions` 关闭续租和转租。本 PR 不新增这条规则。

## 2. 双向权限验收清单

| # | 角色 | 应看到 / 应能做 | 不应看到 / 不应能做 | 计划测试 |
| --- | --- | --- | --- | --- |
| 1 | R1 超管 | 全部设置页；改开关、模板、盖章设置 | — | `清单1 R1超管可以改模板、盖章设置和审批开关` |
| 2 | R2 公司管理（有设置权限） | 本公司设置；改开关 | 无设置权限者：接口 403。开关写入在服务端校验 | `清单2 R2有设置权限可以改本公司开关`、`清单2b 无设置权限写开关返回403` |
| 3 | R3 店长 | 只读查看本店适用模板 | 不能改 `contract_gates`；不能改他店适用范围 | `清单3 R3店长只读本店模板且不能改公司开关和他店范围`、`清单3b 本店设置员不能改全部店面或含他店的模板` |
| 4 | R4 / R6 | 无设置写入入口 | 直接调写入接口 403；响应不含他人盖章人名单，只返回是否在名单 | `清单4 R4和R6写入403且响应没有他人盖章人名单` |
| 5 | 模板预览 | 有权者见内容 | 脚本和外链被净化；占位符不展开真实租客 | `清单5 模板预览净化脚本和外链且不展开占位符` |
| 6 | 审批开关 | 公司级，保存后立即生效 | 不影响他公司；不覆盖未提交的其它键 | `清单6 保存开关只合并本弹窗的键且不影响他公司` |
| 7 | 适用店面 | 只能选自己范围内的店 | 选他店或不存在的店 → 400 / 404 | `清单7 适用店面超出工作范围返回400不存在返回404` |
| 8 | 操作日志 | 保存开关写审计：谁、何时、改前改后 | 日志不含电话、证件、银行账号 | `清单8 保存开关写入审计且日志没有敏感值` |
| 9 | R7 无权限 | — | 模板与开关接口全部 403 | `清单9 R7无模块权限全部403` |
| 10 | R8 他店 / R9 他公司 | — | 他店详情 404；他公司 404 | `清单10 R8他店详情404且R9他公司404` |

工作范围：R1 切到单店后，列表只保留该店适用模板和「全部」模板；切到无权门店由现有工作范围接口返回 403。本模块没有金额汇总和导出。

脱敏：本模块不返回金额、电话、证件、银行账号。盖章配置对无设置权限的调用方只给 `viewerIsStampPerson` 布尔值。

## 3. 金额核对

无金额。行为核对用下面的字面量，不用被测函数的输出当期望：

| # | 步骤 | 期望 |
| --- | --- | --- |
| 1 | 打开 `tenantsBefore` 后登记租客 | `contractStatus` 为 `PENDING_BEFORE_AUDIT`，`beforeAuditStatus` 为 `PENDING`。签字 409，消息等于 `Contract must be TO_BE_SIGNED to sign (current: PENDING_BEFORE_AUDIT)`。再记一笔租金账单 409，消息等于 `租前审核通过后才可操作应收应支`。关闭 `tenantsBefore` 后再登记，`contractStatus` 为 `TO_BE_SIGNED`，`beforeAuditStatus` 为 `NOT_REQUIRED`，签字返回 200 |
| 2 | 打开 `tenantCheckout` 后退房 | 合同状态为 `CHECKING_OUT`，存在待审 `TENANT_CHECKOUT`。关闭开关后再退一份合同，状态为 `SETTLED_CLOSED` |
| 3 | 保存开关前后对同一份合同和它的账单做快照 | `contractStatus`、`version`、账单 `id`、`receivableAmount`、`billStatus` 不变 |
| 4 | 本 PR 迁移不更新 `business_rule_configs` | 用例开始时读到的 `contract_gates` 与恢复后一致。`seed_company_defaults` 函数体仍包含四个 `false` |
| 5 | 全房通账号核对 | 待采集。不得在真实账号里打开开关 |

## 4. 待采集

1. 公司主体 / 表单设置的表单字段与编辑交互（spec:577）。
2. 电子合同使用记录的列和筛选（spec:577）。本 PR 只读配额账本。
3. 电子定金模板的列、按钮和数据来源（spec:571）。
4. 新增标准 / 非标准合同的完整表单（spec:577）。
5. 合同类别、业务类型、合同种类三个筛选项的下拉原文（spec:573）。
6. 子 tab 与 `contractType` 的官方对应关系（见内部约定 1）。
7. 审批人「各店店长 / 指定人员」和「开启发送待办」的后端字段。
8. 代金券、交割单、定金三个审批子 tab，以及开房之外的「审批扫描设置」「审批排序」没有对应开关。
9. 集中类左侧其余菜单是否与整租合租类完全一致（spec:588）。
10. 全房通「不能生成应收房租」是否要求登记事务内不落账单。
11. 用全房通测试账号核对四个开关默认全关。不得在真实经营账号上打开开关。
