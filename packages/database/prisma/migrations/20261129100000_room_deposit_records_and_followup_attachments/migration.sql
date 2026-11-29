-- 第 6 批 6.4：房间侧「添加定金」明细与「添加跟进」录音/图片附件。

CREATE TABLE "room_deposit_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "bill_id" UUID,
    "deposit_amount" DECIMAL(14,2) NOT NULL,
    "deposit_at" TIMESTAMPTZ(6) NOT NULL,
    "valid_until" DATE NOT NULL,
    "payment_mode" VARCHAR(16) NOT NULL DEFAULT 'OFFLINE',
    "customer_name" VARCHAR(80) NOT NULL,
    "id_type" VARCHAR(32) NOT NULL,
    "id_number_encrypted" VARCHAR(512),
    "id_number_hash" CHAR(64),
    "id_number_masked" VARCHAR(64),
    "customer_phone_hash" CHAR(64),
    "customer_phone_masked" VARCHAR(32),
    "contract_start" DATE NOT NULL,
    "contract_end" DATE NOT NULL,
    "lease_term_code" VARCHAR(16) NOT NULL,
    "agreed_rent" DECIMAL(14,2) NOT NULL,
    "payment_method_code" VARCHAR(16) NOT NULL,
    "agreed_deposit" DECIMAL(14,2) NOT NULL,
    "gift_days" INTEGER NOT NULL DEFAULT 0,
    "salesman_member_id" UUID,
    "helper_member_id" UUID,
    "remark" TEXT,
    "created_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_deposit_records_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "room_deposit_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "room_deposit_records_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "room_deposit_records_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "finance_bills"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "room_deposit_records_bill_id_key" ON "room_deposit_records"("bill_id");
CREATE INDEX "room_deposit_records_company_id_room_id_created_at_idx" ON "room_deposit_records"("company_id", "room_id", "created_at");

ALTER TABLE "room_deposit_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "room_deposit_records" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_room_deposit_records ON "room_deposit_records";
CREATE POLICY tenant_isolation_room_deposit_records ON "room_deposit_records"
  USING ("company_id" = app_current_company_id())
  WITH CHECK ("company_id" = app_current_company_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON "room_deposit_records" TO mengine_app;

ALTER TABLE "room_follow_up_records" ADD COLUMN "audio_url" VARCHAR(512);
ALTER TABLE "room_follow_up_records" ADD COLUMN "image_urls" JSONB;