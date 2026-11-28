# 回滚：20261129040000_reserve_customer_qft_fields

## 操作

在确认无代码依赖以下列后执行：

```sql
ALTER TABLE "reserve_customers"
  DROP COLUMN IF EXISTS "demand_kind",
  DROP COLUMN IF EXISTS "contact_type",
  DROP COLUMN IF EXISTS "data_source",
  DROP COLUMN IF EXISTS "created_by_member_id";

DELETE FROM "_prisma_migrations"
WHERE migration_name = '20261129040000_reserve_customer_qft_fields';
```

## 风险

- 回滚后 API 若仍读写信列会报错，需先回退应用版本。
- `demand_kind` 有 NOT NULL 默认值，回滚会丢失求租 / 求购区分。