-- 复刻全房通储备房源列表与录入弹窗：只加可空列，不动已有列、不动 RLS。
-- 表 reserve_housings 已有 company_id 强制行级安全策略 tenant_isolation_reserve_housings，
-- 本次是同一张表加列，不需要重复 ENABLE / FORCE ROW LEVEL SECURITY。

ALTER TABLE "reserve_housings"
  ADD COLUMN IF NOT EXISTS "area_name" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "business_area_name" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "door_number" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "layout_rooms" INTEGER,
  ADD COLUMN IF NOT EXISTS "layout_halls" INTEGER,
  ADD COLUMN IF NOT EXISTS "layout_baths" INTEGER,
  ADD COLUMN IF NOT EXISTS "layout_kitchens" INTEGER,
  ADD COLUMN IF NOT EXISTS "building_area" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "inner_area" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "building_no" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "floor_no" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "unit_no" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "suitable_types" JSONB,
  ADD COLUMN IF NOT EXISTS "expected_payment" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "entrust_type" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "key_note" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "detail_info" JSONB,
  ADD COLUMN IF NOT EXISTS "creator_member_id" UUID;
