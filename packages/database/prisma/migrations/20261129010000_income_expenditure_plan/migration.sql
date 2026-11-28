-- 收支计划独立表与期次表（与房源无关本批先落地；housing_id 可空留给 PR7）。

CREATE TYPE "IncomeExpenditurePlanAuditStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE "IncomeExpenditurePlanPayMode" AS ENUM ('EVEN', 'IRREGULAR');
CREATE TYPE "IncomeExpenditurePlanPeriodStatus" AS ENUM ('PENDING', 'PARTIAL', 'COMPLETED');

CREATE TABLE "income_expenditure_plans" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "plan_direction" "TradeDirection" NOT NULL,
    "housing_id" UUID,
    "kind_code" VARCHAR(120) NOT NULL,
    "reason_text" VARCHAR(500) NOT NULL,
    "related_party_type" VARCHAR(32) NOT NULL,
    "related_party_name" VARCHAR(200) NOT NULL,
    "total_amount" DECIMAL(14,2) NOT NULL,
    "period_count" INTEGER NOT NULL,
    "interval_months" INTEGER NOT NULL,
    "pay_mode" "IncomeExpenditurePlanPayMode" NOT NULL DEFAULT 'EVEN',
    "first_due_date" DATE NOT NULL,
    "remark" VARCHAR(500),
    "audit_status" "IncomeExpenditurePlanAuditStatus" NOT NULL DEFAULT 'PENDING',
    "created_by_member_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "income_expenditure_plans_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "income_expenditure_plans_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "income_expenditure_plans_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "income_expenditure_plans_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "income_expenditure_plans_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "income_expenditure_plan_periods" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "due_date" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "completed_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "bill_id" UUID,
    "status" "IncomeExpenditurePlanPeriodStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "income_expenditure_plan_periods_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "income_expenditure_plan_periods_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "income_expenditure_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "income_expenditure_plan_periods_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "finance_bills"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "income_expenditure_plan_periods_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "income_expenditure_plan_periods_plan_id_seq_key" UNIQUE ("plan_id", "seq"),
    CONSTRAINT "income_expenditure_plan_periods_completed_lte_amount" CHECK ("completed_amount" <= "amount")
);

CREATE INDEX "income_expenditure_plans_company_store_dir_audit_idx" ON "income_expenditure_plans"("company_id", "store_id", "plan_direction", "audit_status");
CREATE INDEX "income_expenditure_plans_company_housing_idx" ON "income_expenditure_plans"("company_id", "housing_id");
CREATE INDEX "income_expenditure_plans_company_creator_idx" ON "income_expenditure_plans"("company_id", "created_by_member_id");
CREATE INDEX "income_expenditure_plan_periods_company_plan_idx" ON "income_expenditure_plan_periods"("company_id", "plan_id");
CREATE INDEX "income_expenditure_plan_periods_company_due_idx" ON "income_expenditure_plan_periods"("company_id", "due_date");

ALTER TABLE "income_expenditure_plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "income_expenditure_plans" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_income_expenditure_plans ON "income_expenditure_plans";
CREATE POLICY tenant_isolation_income_expenditure_plans ON "income_expenditure_plans"
  USING ("company_id" = app_current_company_id())
  WITH CHECK ("company_id" = app_current_company_id());

ALTER TABLE "income_expenditure_plan_periods" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "income_expenditure_plan_periods" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_income_expenditure_plan_periods ON "income_expenditure_plan_periods";
CREATE POLICY tenant_isolation_income_expenditure_plan_periods ON "income_expenditure_plan_periods"
  USING ("company_id" = app_current_company_id())
  WITH CHECK ("company_id" = app_current_company_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON "income_expenditure_plans" TO mengine_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "income_expenditure_plan_periods" TO mengine_app;