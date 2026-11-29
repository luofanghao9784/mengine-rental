-- 账单催收记录：账单行「更多 → 添加催收过程」与查看详情「添加催收记录」共用。

CREATE TABLE "finance_collection_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "registered_by_member_id" UUID NOT NULL,
    "registered_at" DATE NOT NULL,
    "remark" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_collection_records_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "finance_collection_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "finance_collection_records_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "finance_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "finance_collection_records_registered_by_member_id_fkey" FOREIGN KEY ("registered_by_member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "finance_collection_records_company_bill_time_idx" ON "finance_collection_records"("company_id", "bill_id", "registered_at", "created_at");

ALTER TABLE "finance_collection_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "finance_collection_records" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_finance_collection_records ON "finance_collection_records";
CREATE POLICY tenant_isolation_finance_collection_records ON "finance_collection_records"
  USING ("company_id" = app_current_company_id())
  WITH CHECK ("company_id" = app_current_company_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON "finance_collection_records" TO mengine_app;
