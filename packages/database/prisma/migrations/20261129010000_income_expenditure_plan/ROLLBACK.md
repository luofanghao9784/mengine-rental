# 回滚收支计划独立表

本迁移新建 `income_expenditure_plans` 与 `income_expenditure_plan_periods`，并启用 `ENABLE + FORCE ROW LEVEL SECURITY`。回滚会删除全部计划与期次数据。

1. 将应用退回到此迁移之前的版本，确认实例不再访问新表。
2. 备份两张表中已有数据（若有）。
3. 执行：

```sql
DROP TABLE IF EXISTS "income_expenditure_plan_periods";
DROP TABLE IF EXISTS "income_expenditure_plans";
DROP TYPE IF EXISTS "IncomeExpenditurePlanPeriodStatus";
DROP TYPE IF EXISTS "IncomeExpenditurePlanPayMode";
DROP TYPE IF EXISTS "IncomeExpenditurePlanAuditStatus";
```

不要改动 `finance_bills` 或其它已有表结构。