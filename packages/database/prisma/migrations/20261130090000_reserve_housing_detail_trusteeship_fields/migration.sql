-- batch-E 9.1 储备房源下半截：称谓、托管信息、备注、房源状态。
-- 只加可空列，不动已有列与 RLS；同表加列不需要重复 ENABLE / FORCE ROW LEVEL SECURITY。

ALTER TABLE "reserve_housings"
  ADD COLUMN IF NOT EXISTS "owner_salutation" VARCHAR(24),
  ADD COLUMN IF NOT EXISTS "trusteeship_info" JSONB,
  ADD COLUMN IF NOT EXISTS "remark" VARCHAR(2000),
  ADD COLUMN IF NOT EXISTS "housing_status" VARCHAR(32);
