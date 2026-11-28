# 回滚巡房计划字段

这条迁移只给已有的 `patrol_rules` 加列，没有新表，也没有改行级安全策略。`patrol_rules` 原来的公司级行级安全保持原样。

1. 先把应用退回到这条迁移发布前的版本，确认没有实例还在读写这些列。
2. 确认没有业务还依赖 `plan_mode` 等新列之后，执行：

```sql
ALTER TABLE "patrol_rules"
  DROP COLUMN IF EXISTS "item_config",
  DROP COLUMN IF EXISTS "abnormal_remind",
  DROP COLUMN IF EXISTS "overdue_remind",
  DROP COLUMN IF EXISTS "plan_time_end",
  DROP COLUMN IF EXISTS "plan_time_start",
  DROP COLUMN IF EXISTS "skip_holidays",
  DROP COLUMN IF EXISTS "include_frozen",
  DROP COLUMN IF EXISTS "plan_mode";
```

删列会丢掉已经保存的计划模式、是否含冻结房源、是否过滤节假日、计划时间、提醒对象和事项配置。已经按计划生成的巡房任务不在这张表里，不会被这条回滚删除。
