-- 巡房计划补齐全房通字段。只给已有表加可空列或带默认值的列，不新建租户表。
-- patrol_rules 在基线迁移里已经 ENABLE + FORCE ROW LEVEL SECURITY，这里不改策略。

ALTER TABLE "patrol_rules"
  ADD COLUMN "plan_mode" VARCHAR(24),
  ADD COLUMN "include_frozen" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "skip_holidays" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "plan_time_start" VARCHAR(8),
  ADD COLUMN "plan_time_end" VARCHAR(8),
  ADD COLUMN "overdue_remind" VARCHAR(24),
  ADD COLUMN "abnormal_remind" VARCHAR(24),
  ADD COLUMN "item_config" JSONB;
