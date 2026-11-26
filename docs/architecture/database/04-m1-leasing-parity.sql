-- ============================================================================
-- SUPERSEDED for the normal path.
-- At ba1b885 this incremental DDL is already inside 01-schema.sql and therefore
-- inside packages/database/prisma/migrations/20251126000000_baseline/migration.sql.
-- Do not run this file on a database created or baselined from that migration.
-- The only remaining use is a pre-M1 database that `pnpm db:migrate:baseline`
-- refuses (missing butler_assignment_records or housings.trust_type). Apply this
-- file once as mengine_migrator, then baseline. There is no package script.
-- ============================================================================
-- mengine-rental: M1 Leasing Parity Incremental DDL (Idempotent)
-- Safely applies all M1 schema additions, 6 new RLS-isolated tables, indexes,
-- foreign keys, CHECK constraints, updated_at triggers, and mengine_app grants
-- without wiping existing demo or production data.
-- ============================================================================

BEGIN;

-- 1. Incremental Columns on Existing Tables
ALTER TABLE "store_fronts"
  ADD COLUMN IF NOT EXISTS "house_code_prefix" VARCHAR(24);

ALTER TABLE "housings"
  ADD COLUMN IF NOT EXISTS "helper_member_id" UUID,
  ADD COLUMN IF NOT EXISTS "creator_member_id" UUID,
  ADD COLUMN IF NOT EXISTS "trust_type" VARCHAR(32) NOT NULL DEFAULT 'LEASED_FROM_LANDLORD',
  ADD COLUMN IF NOT EXISTS "total_floor" INTEGER,
  ADD COLUMN IF NOT EXISTS "floor_number" INTEGER,
  ADD COLUMN IF NOT EXISTS "has_elevator" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "housing_type" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "landlord_nature" VARCHAR(16) NOT NULL DEFAULT 'PERSONAL',
  ADD COLUMN IF NOT EXISTS "landlord_name" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "landlord_card_type" VARCHAR(32) DEFAULT 'ID_CARD',
  ADD COLUMN IF NOT EXISTS "landlord_id_card_encrypted" VARCHAR(512),
  ADD COLUMN IF NOT EXISTS "landlord_id_card_hash" CHAR(64),
  ADD COLUMN IF NOT EXISTS "landlord_id_card_masked" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "landlord_contact_type" VARCHAR(16) NOT NULL DEFAULT 'MOBILE',
  ADD COLUMN IF NOT EXISTS "landlord_phone_encrypted" VARCHAR(512),
  ADD COLUMN IF NOT EXISTS "landlord_phone_hash" CHAR(64),
  ADD COLUMN IF NOT EXISTS "landlord_phone_masked" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "enterprise_name" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "enterprise_license_encrypted" VARCHAR(512),
  ADD COLUMN IF NOT EXISTS "enterprise_license_hash" CHAR(64),
  ADD COLUMN IF NOT EXISTS "enterprise_legal_person_name" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "enterprise_legal_person_card_type" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "enterprise_legal_person_id_encrypted" VARCHAR(512),
  ADD COLUMN IF NOT EXISTS "enterprise_operator_name" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "enterprise_operator_card_type" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "enterprise_operator_id_encrypted" VARCHAR(512),
  ADD COLUMN IF NOT EXISTS "payee_name" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "payee_bank_account_encrypted" VARCHAR(512),
  ADD COLUMN IF NOT EXISTS "payee_bank_account_masked" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "payee_bank_name" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "channel_dic_id" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "property_ownership_meta" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "delivery_card_numbers" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "delivery_meter_readings" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "room_types_config" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "project_description" TEXT,
  ADD COLUMN IF NOT EXISTS "landlord_remark" VARCHAR(1500),
  ADD COLUMN IF NOT EXISTS "internal_remark" VARCHAR(1500),
  ADD COLUMN IF NOT EXISTS "attachment_urls" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "rooms"
  ADD COLUMN IF NOT EXISTS "helper_member_id" UUID,
  ADD COLUMN IF NOT EXISTS "room_butler_member_id" UUID,
  ADD COLUMN IF NOT EXISTS "creator_member_id" UUID;

ALTER TABLE "contract_treaties"
  ADD COLUMN IF NOT EXISTS "helper_member_id" UUID,
  ADD COLUMN IF NOT EXISTS "creator_member_id" UUID,
  ADD COLUMN IF NOT EXISTS "counterparty_nature" VARCHAR(16) NOT NULL DEFAULT 'PERSONAL',
  ADD COLUMN IF NOT EXISTS "legal_person_name" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "legal_person_id_type" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "legal_person_id_encrypted" VARCHAR(512),
  ADD COLUMN IF NOT EXISTS "legal_person_id_masked" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "operator_name" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "operator_id_type" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "operator_id_encrypted" VARCHAR(512),
  ADD COLUMN IF NOT EXISTS "operator_id_masked" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "id_address" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "other_phone_encrypted" VARCHAR(512),
  ADD COLUMN IF NOT EXISTS "other_phone_masked" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "payee_name" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "payee_bank_account_encrypted" VARCHAR(512),
  ADD COLUMN IF NOT EXISTS "payee_bank_account_masked" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "payee_bank_name" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "channel_dic_id" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "use_type" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "price_unit" VARCHAR(24) NOT NULL DEFAULT 'PER_MONTH',
  ADD COLUMN IF NOT EXISTS "give_days" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "advance_type" VARCHAR(16) NOT NULL DEFAULT 'ADVANCE',
  ADD COLUMN IF NOT EXISTS "advance_days" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS "fixed_day" INTEGER,
  ADD COLUMN IF NOT EXISTS "free_rent_type" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "free_rent_config" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "escalation_type" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "escalation_config" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "irregular_pay_config" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "repair_plan_type" INTEGER,
  ADD COLUMN IF NOT EXISTS "repair_plan_days" INTEGER,
  ADD COLUMN IF NOT EXISTS "repair_plan_amount" DECIMAL(14,2),
  ADD COLUMN IF NOT EXISTS "other_deposits" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "other_info_data" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "internal_remark" VARCHAR(1500),
  ADD COLUMN IF NOT EXISTS "attachment_urls" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "finance_bills"
  ADD COLUMN IF NOT EXISTS "helper_member_id" UUID;

ALTER TABLE "smart_devices"
  ADD COLUMN IF NOT EXISTS "abnormal_notify_roles" JSONB NOT NULL DEFAULT '["BUTLER"]';

ALTER TABLE "repair_work_orders"
  ADD COLUMN IF NOT EXISTS "butler_member_id" UUID;

ALTER TABLE "patrol_rules"
  ADD COLUMN IF NOT EXISTS "rule_mode" VARCHAR(32) NOT NULL DEFAULT 'CUSTOM',
  ADD COLUMN IF NOT EXISTS "butler_member_id" UUID;

ALTER TABLE "patrol_tasks"
  ADD COLUMN IF NOT EXISTS "housing_id" UUID,
  ADD COLUMN IF NOT EXISTS "butler_member_id" UUID,
  ADD COLUMN IF NOT EXISTS "trigger_mode" VARCHAR(16) NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS "result_status" VARCHAR(24) NOT NULL DEFAULT 'NOT_STARTED';

ALTER TABLE "hotel_short_orders"
  ADD COLUMN IF NOT EXISTS "room_type_name" VARCHAR(64);

ALTER TABLE "marketing_coupon_issues"
  ADD COLUMN IF NOT EXISTS "store_id" UUID,
  ADD COLUMN IF NOT EXISTS "creator_member_id" UUID;

ALTER TABLE "marketing_promotion_listings"
  ADD COLUMN IF NOT EXISTS "store_id" UUID,
  ADD COLUMN IF NOT EXISTS "creator_member_id" UUID;

ALTER TABLE "marketing_tenant58_orders"
  ADD COLUMN IF NOT EXISTS "store_id" UUID,
  ADD COLUMN IF NOT EXISTS "creator_member_id" UUID;

ALTER TABLE "marketing_capital_supervisions"
  ADD COLUMN IF NOT EXISTS "store_id" UUID,
  ADD COLUMN IF NOT EXISTS "creator_member_id" UUID;

-- 2. Six New Tenant-Isolated Tables
CREATE TABLE IF NOT EXISTS "butler_assignment_records" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "target_scope" VARCHAR(16) NOT NULL,
  "business_type" "BusinessType" NOT NULL,
  "housing_id" UUID NOT NULL,
  "room_id" UUID,
  "previous_butler_member_id" UUID,
  "next_butler_member_id" UUID,
  "creator_member_id" UUID NOT NULL,
  "insert_type" INTEGER NOT NULL DEFAULT 1,
  "cover_type" INTEGER,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "butler_assignment_records_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "suppliers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "supplier_code" VARCHAR(48) NOT NULL,
  "supplier_name" VARCHAR(160) NOT NULL,
  "supplier_type" VARCHAR(32) NOT NULL DEFAULT 'REPAIR',
  "contact_name" VARCHAR(80),
  "contact_phone_encrypted" VARCHAR(512),
  "contact_phone_hash" CHAR(64),
  "contact_phone_masked" VARCHAR(32),
  "address" VARCHAR(255),
  "settlement_bank_name" VARCHAR(120),
  "settlement_account_name" VARCHAR(120),
  "settlement_account_encrypted" VARCHAR(512),
  "settlement_account_masked" VARCHAR(32),
  "is_enabled" BOOLEAN NOT NULL DEFAULT true,
  "remark" VARCHAR(500),
  "deleted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "supplier_workers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "supplier_id" UUID NOT NULL,
  "worker_name" VARCHAR(80) NOT NULL,
  "phone_encrypted" VARCHAR(512) NOT NULL,
  "phone_hash" CHAR(64) NOT NULL,
  "phone_masked" VARCHAR(32) NOT NULL,
  "skill_tags" JSONB NOT NULL DEFAULT '[]',
  "is_enabled" BOOLEAN NOT NULL DEFAULT true,
  "remark" VARCHAR(300),
  "deleted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supplier_workers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "decorate_reports" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "report_no" VARCHAR(48) NOT NULL,
  "store_id" UUID,
  "housing_id" UUID,
  "room_id" UUID,
  "business_type" "BusinessType",
  "house_code" VARCHAR(64),
  "room_address" VARCHAR(255) NOT NULL,
  "decorate_status" VARCHAR(32) NOT NULL DEFAULT 'NO_DECORATION_PENDING',
  "audit_status" VARCHAR(32) NOT NULL DEFAULT 'PENDING_SUBMIT',
  "ledger_status" VARCHAR(24) NOT NULL DEFAULT 'PENDING_LEDGER',
  "foreman_name" VARCHAR(80),
  "supplier_id" UUID,
  "start_date" DATE,
  "end_date" DATE,
  "decorate_total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "plan_count" INTEGER NOT NULL DEFAULT 0,
  "plan_items" JSONB NOT NULL DEFAULT '[]',
  "attachment_urls" JSONB NOT NULL DEFAULT '[]',
  "remark" VARCHAR(500),
  "creator_member_id" UUID,
  "auditor_member_id" UUID,
  "reviewer_member_id" UUID,
  "audited_at" TIMESTAMPTZ(6),
  "reviewed_at" TIMESTAMPTZ(6),
  "deleted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "decorate_reports_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "property_assets" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "asset_code" VARCHAR(48) NOT NULL,
  "store_id" UUID,
  "housing_id" UUID,
  "room_id" UUID,
  "room_address" VARCHAR(255),
  "asset_name" VARCHAR(120) NOT NULL,
  "category_code" VARCHAR(64) NOT NULL,
  "brand_model" VARCHAR(120),
  "source_type" VARCHAR(32) NOT NULL DEFAULT 'NEW_PURCHASE',
  "quantity" INTEGER NOT NULL DEFAULT 1,
  "unit_price" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "total_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "asset_status" VARCHAR(32) NOT NULL DEFAULT 'IN_USE',
  "purchase_date" DATE,
  "warranty_until" DATE,
  "remark" VARCHAR(300),
  "deleted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "property_assets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "goods_work_orders" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "company_id" UUID NOT NULL,
  "order_no" VARCHAR(48) NOT NULL,
  "store_id" UUID,
  "housing_id" UUID,
  "room_id" UUID,
  "target_room_id" UUID,
  "room_address" VARCHAR(255) NOT NULL,
  "operation_type" VARCHAR(32) NOT NULL,
  "channel_source" VARCHAR(32) NOT NULL,
  "asset_id" UUID,
  "item_name" VARCHAR(120) NOT NULL,
  "quantity" INTEGER NOT NULL DEFAULT 1,
  "unit_price" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "order_status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  "handler_member_id" UUID,
  "handler_name" VARCHAR(80),
  "executed_at" TIMESTAMPTZ(6),
  "remark" VARCHAR(500),
  "deleted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "goods_work_orders_pkey" PRIMARY KEY ("id")
);

-- 3. Indexes
CREATE INDEX IF NOT EXISTS "housings_company_id_salesman_member_id_idx" ON "housings"("company_id", "salesman_member_id");
CREATE INDEX IF NOT EXISTS "housings_company_id_butler_member_id_idx" ON "housings"("company_id", "butler_member_id");
CREATE INDEX IF NOT EXISTS "housings_company_id_helper_member_id_idx" ON "housings"("company_id", "helper_member_id");
CREATE INDEX IF NOT EXISTS "rooms_company_id_salesman_member_id_idx" ON "rooms"("company_id", "salesman_member_id");
CREATE INDEX IF NOT EXISTS "rooms_company_id_room_butler_member_id_idx" ON "rooms"("company_id", "room_butler_member_id");
CREATE INDEX IF NOT EXISTS "rooms_company_id_helper_member_id_idx" ON "rooms"("company_id", "helper_member_id");
CREATE INDEX IF NOT EXISTS "contract_treaties_company_id_salesman_member_id_idx" ON "contract_treaties"("company_id", "salesman_member_id");
CREATE INDEX IF NOT EXISTS "contract_treaties_company_id_helper_member_id_idx" ON "contract_treaties"("company_id", "helper_member_id");
CREATE INDEX IF NOT EXISTS "finance_bills_company_id_helper_member_id_idx" ON "finance_bills"("company_id", "helper_member_id");
CREATE INDEX IF NOT EXISTS "repair_work_orders_company_id_butler_member_id_idx" ON "repair_work_orders"("company_id", "butler_member_id");
CREATE INDEX IF NOT EXISTS "patrol_tasks_company_id_butler_member_id_status_idx" ON "patrol_tasks"("company_id", "butler_member_id", "status");

CREATE INDEX IF NOT EXISTS "butler_assignment_records_company_id_housing_id_target_scop_idx" ON "butler_assignment_records"("company_id", "housing_id", "target_scope", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "butler_assignment_records_company_id_room_id_created_at_idx" ON "butler_assignment_records"("company_id", "room_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "butler_assignment_records_company_id_next_butler_member_id_idx" ON "butler_assignment_records"("company_id", "next_butler_member_id");

CREATE UNIQUE INDEX IF NOT EXISTS "suppliers_company_id_supplier_code_key" ON "suppliers"("company_id", "supplier_code");
CREATE INDEX IF NOT EXISTS "suppliers_company_id_supplier_type_is_enabled_idx" ON "suppliers"("company_id", "supplier_type", "is_enabled");
CREATE INDEX IF NOT EXISTS "supplier_workers_company_id_supplier_id_is_enabled_idx" ON "supplier_workers"("company_id", "supplier_id", "is_enabled");

CREATE UNIQUE INDEX IF NOT EXISTS "decorate_reports_company_id_report_no_key" ON "decorate_reports"("company_id", "report_no");
CREATE INDEX IF NOT EXISTS "decorate_reports_company_id_decorate_status_audit_status_le_idx" ON "decorate_reports"("company_id", "decorate_status", "audit_status", "ledger_status");
CREATE INDEX IF NOT EXISTS "decorate_reports_company_id_housing_id_room_id_idx" ON "decorate_reports"("company_id", "housing_id", "room_id");

CREATE UNIQUE INDEX IF NOT EXISTS "property_assets_company_id_asset_code_key" ON "property_assets"("company_id", "asset_code");
CREATE INDEX IF NOT EXISTS "property_assets_company_id_room_id_asset_status_idx" ON "property_assets"("company_id", "room_id", "asset_status");
CREATE INDEX IF NOT EXISTS "property_assets_company_id_category_code_idx" ON "property_assets"("company_id", "category_code");

CREATE UNIQUE INDEX IF NOT EXISTS "goods_work_orders_company_id_order_no_key" ON "goods_work_orders"("company_id", "order_no");
CREATE INDEX IF NOT EXISTS "goods_work_orders_company_id_operation_type_order_status_idx" ON "goods_work_orders"("company_id", "operation_type", "order_status");
CREATE INDEX IF NOT EXISTS "goods_work_orders_company_id_room_id_idx" ON "goods_work_orders"("company_id", "room_id");

-- 4. Foreign Keys & CHECK Constraints (Idempotent Guards)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'housings_helper_member_id_fkey') THEN
    ALTER TABLE "housings" ADD CONSTRAINT "housings_helper_member_id_fkey" FOREIGN KEY ("helper_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'housings_creator_member_id_fkey') THEN
    ALTER TABLE "housings" ADD CONSTRAINT "housings_creator_member_id_fkey" FOREIGN KEY ("creator_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rooms_helper_member_id_fkey') THEN
    ALTER TABLE "rooms" ADD CONSTRAINT "rooms_helper_member_id_fkey" FOREIGN KEY ("helper_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rooms_room_butler_member_id_fkey') THEN
    ALTER TABLE "rooms" ADD CONSTRAINT "rooms_room_butler_member_id_fkey" FOREIGN KEY ("room_butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rooms_creator_member_id_fkey') THEN
    ALTER TABLE "rooms" ADD CONSTRAINT "rooms_creator_member_id_fkey" FOREIGN KEY ("creator_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contract_treaties_helper_member_id_fkey') THEN
    ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_helper_member_id_fkey" FOREIGN KEY ("helper_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contract_treaties_creator_member_id_fkey') THEN
    ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_creator_member_id_fkey" FOREIGN KEY ("creator_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_bills_helper_member_id_fkey') THEN
    ALTER TABLE "finance_bills" ADD CONSTRAINT "finance_bills_helper_member_id_fkey" FOREIGN KEY ("helper_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'repair_work_orders_butler_member_id_fkey') THEN
    ALTER TABLE "repair_work_orders" ADD CONSTRAINT "repair_work_orders_butler_member_id_fkey" FOREIGN KEY ("butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patrol_rules_butler_member_id_fkey') THEN
    ALTER TABLE "patrol_rules" ADD CONSTRAINT "patrol_rules_butler_member_id_fkey" FOREIGN KEY ("butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patrol_tasks_housing_id_fkey') THEN
    ALTER TABLE "patrol_tasks" ADD CONSTRAINT "patrol_tasks_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patrol_tasks_butler_member_id_fkey') THEN
    ALTER TABLE "patrol_tasks" ADD CONSTRAINT "patrol_tasks_butler_member_id_fkey" FOREIGN KEY ("butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- New table foreign keys
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'butler_assignment_records_company_id_fkey') THEN
    ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'butler_assignment_records_housing_id_fkey') THEN
    ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'butler_assignment_records_room_id_fkey') THEN
    ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'butler_assignment_records_previous_butler_member_id_fkey') THEN
    ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_previous_butler_member_id_fkey" FOREIGN KEY ("previous_butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'butler_assignment_records_next_butler_member_id_fkey') THEN
    ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_next_butler_member_id_fkey" FOREIGN KEY ("next_butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'butler_assignment_records_creator_member_id_fkey') THEN
    ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_creator_member_id_fkey" FOREIGN KEY ("creator_member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'suppliers_company_id_fkey') THEN
    ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'supplier_workers_company_id_fkey') THEN
    ALTER TABLE "supplier_workers" ADD CONSTRAINT "supplier_workers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'supplier_workers_supplier_id_fkey') THEN
    ALTER TABLE "supplier_workers" ADD CONSTRAINT "supplier_workers_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'decorate_reports_company_id_fkey') THEN
    ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'decorate_reports_store_id_fkey') THEN
    ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'decorate_reports_housing_id_fkey') THEN
    ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'decorate_reports_room_id_fkey') THEN
    ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'decorate_reports_supplier_id_fkey') THEN
    ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'decorate_reports_creator_member_id_fkey') THEN
    ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_creator_member_id_fkey" FOREIGN KEY ("creator_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'decorate_reports_auditor_member_id_fkey') THEN
    ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_auditor_member_id_fkey" FOREIGN KEY ("auditor_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'decorate_reports_reviewer_member_id_fkey') THEN
    ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_reviewer_member_id_fkey" FOREIGN KEY ("reviewer_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'property_assets_company_id_fkey') THEN
    ALTER TABLE "property_assets" ADD CONSTRAINT "property_assets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'property_assets_store_id_fkey') THEN
    ALTER TABLE "property_assets" ADD CONSTRAINT "property_assets_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'property_assets_housing_id_fkey') THEN
    ALTER TABLE "property_assets" ADD CONSTRAINT "property_assets_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'property_assets_room_id_fkey') THEN
    ALTER TABLE "property_assets" ADD CONSTRAINT "property_assets_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'goods_work_orders_company_id_fkey') THEN
    ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'goods_work_orders_store_id_fkey') THEN
    ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'goods_work_orders_housing_id_fkey') THEN
    ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'goods_work_orders_room_id_fkey') THEN
    ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'goods_work_orders_target_room_id_fkey') THEN
    ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_target_room_id_fkey" FOREIGN KEY ("target_room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'goods_work_orders_asset_id_fkey') THEN
    ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "property_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'goods_work_orders_handler_member_id_fkey') THEN
    ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_handler_member_id_fkey" FOREIGN KEY ("handler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- Domain CHECK constraints
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_housing_classification_invariants') THEN
    ALTER TABLE "housings" ADD CONSTRAINT "chk_housing_classification_invariants" CHECK (
      "trust_type" IN ('LEASED_FROM_LANDLORD', 'SELF_OWNED')
      AND "landlord_nature" IN ('PERSONAL', 'ENTERPRISE')
      AND "landlord_contact_type" IN ('MOBILE', 'LANDLINE')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_contract_treaty_m1_terms') THEN
    ALTER TABLE "contract_treaties" ADD CONSTRAINT "chk_contract_treaty_m1_terms" CHECK (
      "counterparty_nature" IN ('PERSONAL', 'ENTERPRISE')
      AND "advance_type" IN ('ADVANCE', 'POSTPONE', 'FIXED')
      AND "advance_days" >= 0
      AND ("fixed_day" IS NULL OR ("fixed_day" BETWEEN 1 AND 31))
      AND "give_days" >= 0
      AND "free_rent_type" BETWEEN 0 AND 5
      AND "escalation_type" BETWEEN 0 AND 3
      AND ("repair_plan_days" IS NULL OR "repair_plan_days" >= 0)
      AND ("repair_plan_amount" IS NULL OR "repair_plan_amount" >= 0)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_butler_assign_scope') THEN
    ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "chk_butler_assign_scope" CHECK (
      "target_scope" IN ('HOUSING', 'ROOM')
      AND ("target_scope" = 'HOUSING' OR "room_id" IS NOT NULL)
      AND "insert_type" IN (0, 1, 2, 3)
      AND ("cover_type" IS NULL OR "cover_type" IN (1, 2))
    );
  END IF;
  ALTER TABLE "decorate_reports" DROP CONSTRAINT IF EXISTS "chk_decorate_report_bounds";
  ALTER TABLE "decorate_reports" ADD CONSTRAINT "chk_decorate_report_bounds" CHECK (
    "decorate_status" IN ('DECORATED', 'NO_DECORATION_PENDING', 'NO_DECORATION_UNNEEDED')
    AND "audit_status" IN ('PENDING_SUBMIT', 'PENDING_AUDIT', 'AUDIT_REJECTED', 'PENDING_RECHECK', 'RECHECK_REJECTED', 'APPROVED')
    AND "ledger_status" IN ('PENDING_LEDGER', 'POSTED')
    AND "decorate_total_amount" >= 0
    AND "plan_count" >= 0
    AND ("end_date" IS NULL OR "start_date" IS NULL OR "end_date" >= "start_date")
  );
  ALTER TABLE "property_assets" DROP CONSTRAINT IF EXISTS "chk_property_asset_bounds";
  ALTER TABLE "property_assets" ADD CONSTRAINT "chk_property_asset_bounds" CHECK (
    "quantity" > 0
    AND "unit_price" >= 0
    AND "total_value" >= 0
  );
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_goods_work_order_bounds') THEN
    ALTER TABLE "goods_work_orders" ADD CONSTRAINT "chk_goods_work_order_bounds" CHECK (
      "operation_type" IN ('ADD_ITEM', 'REMOVE_ITEM', 'REPLACE_ITEM')
      AND "quantity" > 0
      AND "unit_price" >= 0
      AND "total_amount" >= 0
    );
  END IF;
END
$$;

-- 5. ENABLE + FORCE ROW LEVEL SECURITY, Policies, updated_at Triggers, and Runtime Grants
DO $$
DECLARE
  t text;
  m1_tables text[] := ARRAY[
    'butler_assignment_records',
    'suppliers',
    'supplier_workers',
    'decorate_reports',
    'property_assets',
    'goods_work_orders'
  ];
BEGIN
  FOREACH t IN ARRAY m1_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', 'tenant_isolation_' || t, t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING ("company_id" = app_current_company_id()) WITH CHECK ("company_id" = app_current_company_id());',
      'tenant_isolation_' || t, t
    );
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON %I;', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at();',
      t, t
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO mengine_app;', t);
  END LOOP;
END
$$;

COMMIT;
