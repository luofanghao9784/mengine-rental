-- 复刻全房通储备客源：只加可空列与 demand_kind 默认值，不动已有列。
-- 表 reserve_customers 已有 company_id 强制行级安全策略，本次是同一张表加列。

ALTER TABLE "reserve_customers"
  ADD COLUMN IF NOT EXISTS "demand_kind" VARCHAR(16) NOT NULL DEFAULT 'RENT',
  ADD COLUMN IF NOT EXISTS "contact_type" VARCHAR(16),
  ADD COLUMN IF NOT EXISTS "data_source" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "created_by_member_id" UUID;