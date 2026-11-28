# 回滚维修保洁回访时间与派单时间

本迁移只给已有表 `repair_work_orders` 增加两列可空时间，不新建租户表，也不改该公司表上已经启用的行级安全策略。

1. 先把应用退回到此迁移发布前的版本，确认实例不再读写 `visit_rating_at`、`dispatch_at`。
2. 备份这两列里已经写入的时间（如果有）。删列后无法恢复。
3. 执行：

```sql
ALTER TABLE "repair_work_orders" DROP COLUMN IF EXISTS "dispatch_at";
ALTER TABLE "repair_work_orders" DROP COLUMN IF EXISTS "visit_rating_at";
```

`credit_post_status`、`direct_enter_repair`、`dispatcher_member_id` 是原有列，不要在这次回滚里删除。
