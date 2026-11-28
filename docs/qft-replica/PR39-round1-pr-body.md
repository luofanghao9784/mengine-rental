## 范围

- 房东列表按 **raw1:67** 对齐列/筛选：合同种类 = 电子/纸质（`contractType`），合同类型 = 新签/续签（`contractNature`）
- 补强 `landlord-contract-list-qft.spec.ts`（排序/tab/电话/R3/R6/清理/blast-radius）
- 补强 `landlord-contract-list.test.tsx`（请求参数、导出、权限、行操作、列语义）
- 验收文档与 afterAll：软删账单、删 rent_stages、软删门店
- 租客页列错位 **不在本 PR 修改**（后续 PR 单列）

## 双向权限验收清单

| # | 用例（API / 前端） |
| --- | --- |
| 1 R1 | `R1 超管可见房东合同全部金额字段` |
| 2 R2 | `R2 公司财务可见全公司房东合同金额` |
| 3 R3 | `R3 本店可见、他店 storeId 403…` |
| 4 R4 | `R4 业务员 SELF…` → 杀 **M1** |
| 5 R6 金额 | `R6 无房东租金押金权限…` |
| 5 R6 名电话 | `R6 无房东姓名电话权限时列表掩码` |
| 6 | `不对称权限…` |
| 7 | `综合查询：无电话…` / `无姓名…` / `有权 11 位电话…` / `业务员姓名…` → 杀 **M2/M5/M6** |
| 8 | `landlord-contract-list.test.tsx` → `没有登记与签字权限…` + 行操作用例 |
| 9 R7 | `R7 无 CONTRACT_TREATY_VIEW…` |
| 10 | `R3…` + `R9…` |
| 11 | `R6…` 导出段 |

- [x] 1 R1
- [x] 2 R2
- [x] 3 R3
- [x] 4 R4
- [x] 5 R6
- [x] 6 不对称
- [x] 7 综合查询
- [x] 8 签字/登记（见上表第 8 行前端测试）
- [x] 9 R7
- [x] 10 R8/R9
- [x] 11 导出

### 变异 ↔ 用例（一审要求）

| 变异 | 杀死的用例 |
| --- | --- |
| **M1** SELF 房间范围去掉 | `R4 业务员 SELF…` |
| **M2** 关键字忽略姓名电话可见性 | `综合查询：无姓名权限…` / `无电话权限…` |
| **M3** 去掉默认排序 `id desc` | `列表相同 createdAt 时六条房东合同按 id desc…` |
| **M4** 合约中 tab OR 空 | `tabStatus 合约中…排除待签字` |
| **M5** 去掉业务员名分支 | `综合查询：业务员姓名命中…` |
| **M6** 去掉 11 位电话哈希 | `综合查询：有权角色用完整 11 位电话命中…` |
| **F1** `contractType` 错接为筛选种类 | `筛选与分页会发送对应 query 参数…`（`contractNature`/`contractType`） |
| **F2** 无权限仍显示登记 | `没有登记与签字权限时不显示对应按钮` |
| **F3** 去掉 `storeId` | 同上筛选用例 `storeId=store-a` |
| **F4** 导出带 `page` | `导出请求去掉 page/pageSize…` |

## 对照验收表

| 项 | 结论 |
| --- | --- |
| 五 tab「合约中」 | 已实现 + 测试 |
| 列种类/类型 raw1:67 | 已实现 + `合同种类是电子/纸质，合同类型是新签/续签` |
| 综合查询占位 | 无房间号 |
| 行操作 | 待签字/合约中/已退房覆盖；**无转租** |

### 旧内嵌房东表格移除项（`8d8f37c` → 本 PR）

| 原能力 | 结论 |
| --- | --- |
| 合同详情弹窗（多页签） | 不做：改「查看」占位弹窗；完整详情仍可从房源侧进入 |
| 更多：修改/完善房东 | 不做：登记弹窗 `RegisterLandlordModal` 仍在 |
| 纸质签约独立流程 | 不做：行内签字走统一 `handleSign` 电子签 |
| 合同延期/冻结/作废/纸质归档弹窗 | **page.tsx 内相关 state/弹窗已无入口**（与租客 #26 同期去掉表格）；清理迁入后续 housekeeping PR |
| 月租合计/押金合计、将到期/已到期快捷筛 | 不做：全房通待采集/后续批 |
| 业务员列协助人/管家 | 不做：列仅业务员 |
| 内嵌表格 `contractStatus`+前端分页 | 替换为服务端 `tabStatus`/`expireSort` + `landlord-contract-list` |

## 金额核对

不变：`1000.00` / `2000.00`；R6 与不对称见 API 用例。

## 自检

- [x] lint / typecheck
- [x] web：`landlord-contract-list.test.tsx` 9 条 + 租客列表回归
- [x] Postgres API（CI）：含 `landlord-contract-list-qft.spec.ts`

本地：`pnpm exec vitest run --config apps/web/vitest.config.ts apps/web/src/components/contracts/landlord-contract-list.test.tsx`

## blast-radius

- `contractListOrder` 次级 `id desc`：`blast-radius：租客列表字段与连续两次请求顺序一致`
- 列语义仅改房东组件，未改租客 `tenant-contract-list.tsx` 列显示

## 待采集

- 电话：部分号码、组合关键词、空格拆分（当前仅 11 位全号；文档已写实）
- 租客页「合同类型=电子/纸质」列错位修复（后续 PR）
- 行操作与全房通人工对照（假房东合同）
- 合同性质/上传/签字筛选
- `page.tsx` 无入口的延期/纸质/作废弹窗代码删除（后续 PR）

## 合并后点页步骤

1. R1 → 合同 → 房东：五 tab、种类/类型列与筛选一致。
2. 登记假房东，核对列序与 `***` 金额。
3. 状态说明七条。
4. 导出不带 page。
5. 不对称权限双 tab 对照。

### afterAll 残留核对 SQL（spec 单独跑完后）

```sql
-- 测试合同均已软删
SELECT count(*) FROM contract_treaties WHERE deleted_at IS NULL AND contract_no LIKE '测试-勿用%';
-- 挂账账单软删
SELECT count(*) FROM finance_bills fb JOIN contract_treaties c ON c.id = fb.contract_id
 WHERE c.contract_no LIKE '测试-勿用%' AND fb.deleted_at IS NULL;
-- 租金阶段（应 0，afterAll deleteMany）
SELECT count(*) FROM contract_rent_stages rs JOIN contract_treaties c ON c.id = rs.contract_id
 WHERE c.contract_no LIKE '测试-勿用%';
-- 测试门店软删
SELECT count(*) FROM store_fronts WHERE store_name LIKE '测试-勿用 门店%' AND deleted_at IS NULL;
```

期望：以上 count 均为 **0**（成员/职位为硬删）。