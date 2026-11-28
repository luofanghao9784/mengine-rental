# 第 3 批 PR19b：房间详情 / 经典分栏的工单金额遮蔽

本文件是 PR19 合并后补的权限修复底稿，只覆盖 `getRoomProfile`、`getHousingClassicBundle` 两个接口里的工单金额，以及 `listWorkOrders` 的分页定序。金额期望值手算后写成字面量，不用被测函数回写。

## 1. 问题与修法

`getRoomProfile` 的 `repairOrders` / `cleaningOrders`，和 `getHousingClassicBundle` 的 `repairs` / `cleanings` / `renovationRecords`，PR19 之后仍直接把 `collect_cost`、`parts_cost` 原样返回。这两个接口只要求 `lease:housing:view`，所以没有财务账单查看权限的人也能在房间详情、房东详情、经典分栏里看到收租客费与配件费。

修法不另起口径，直接复用 PR19 已在 `operations.service.ts` 导出的两件东西：

- 判断：`workOrderMoneyVisible(tenant)`（超管，或持有 `FINANCE_BILL_VIEW`）。
- 取值：`redactMoney(value, visible)`，不可见时返回 `REDACTED_MONEY`（`'***'`）。

没有新增星号字面量，`scripts/ci/baselines/redaction-literals.json` 不需要改。

## 2. 双向权限验收表

| # | 接口 / 字段 | 无金额权限 | 有金额权限 |
| --- | --- | --- | --- |
| 1 | `GET /rooms/:id/profile` → `repairOrders[].collectCost` / `partsCost` | `'***'` | `'200.00'` / `'80.00'` |
| 2 | `GET /rooms/:id/profile` → `cleaningOrders[].collectCost` | `'***'` | 保洁 `'60.00'`、装修 `'45.00'` |
| 3 | `GET /housings/:id/classic-bundle` → `repairs[].collectCost` | `'***'` | `'200.00'` |
| 4 | `GET /housings/:id/classic-bundle` → `cleanings[].collectCost` | `'***'` | `'60.00'` |
| 5 | `GET /housings/:id/classic-bundle` → `renovationRecords[].collectCost` | `'***'` | `'45.00'` |
| 6 | 编号、描述、状态、指派人在两侧 | 照常可见 | 照常可见 |
| 7 | 他店账号读同一房间 / 房源 | 404，不回退成空数组 | 404 |
| 8 | 他公司账号读同一房间 / 房源 | 404 | 404 |

前端不重新判断权限，只渲染服务端返回值：数字加 `¥`，非数字（掩码）原样输出，不把 `***` 塞进 `¥` 后面，也不 `Number()` 解析。

## 3. 分页定序

`listWorkOrders` 原来只有 `orderBy: { createdAt: 'desc' }`。同一毫秒内创建的工单在 Postgres 里顺序不保证，导出按 100 条翻页时会重复或漏掉。

改为 `orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]`。导出复用 `listWorkOrders` 逐页取，因此次级键一次生效，列表与导出同一口径。

验收：130 条 `created_at` 完全相同的工单，按 `pageSize=100` 取两页，合计 130 个互不相同的 id，与写入的 id 集合相等，且顺序等于 id 降序。同一筛选导出 xlsx，`维修编号` 列 130 条互不重复、合计与写入集合相等。

## 4. 待采集

1. `cleaningOrders` 现在把 `CLEANING` 与 `PATROL` 一起返回、`cleaningOrders` 里没有 `partsCost`，PR19 之前的形状即如此，本 PR 不改结构。
2. `renovationRecords` 的筛选条件是 `kind = PATROL` 或 `categoryCode = 'DECORATION'`，属于既有行为，本 PR 只加遮蔽。
3. 收租客费可见权限是否就是 `FINANCE_BILL_VIEW`，沿用 PR19 的待确认项。
