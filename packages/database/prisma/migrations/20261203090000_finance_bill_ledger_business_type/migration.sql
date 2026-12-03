BEGIN;

ALTER TABLE "finance_bills" ADD COLUMN "ledger_business_type" "BusinessType";
ALTER TABLE "finance_flow_records" ADD COLUMN "remark_tenant_name" VARCHAR(120),
                                  ADD COLUMN "remark_template" TEXT;

-- 表所有者在同一事务内回填所有租户；应用角色的策略不变。
ALTER TABLE "finance_bills" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "finance_flow_allocations" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "finance_flow_records" NO FORCE ROW LEVEL SECURITY;

-- 候选来自旧系统标识，或有商户手续费的正常线上应收。后者也覆盖改过标识的备注。
-- 姓名只取自同企业的分摊账单，不从备注提取。一个账单有多条分摊仍是同一来源。
WITH sources AS (
  SELECT f.id, count(DISTINCT b.id) AS bills,
         bool_and(b.counterparty_type <> 'TENANT') AS non_tenant,
         bool_and(b.source_type = 'CHECKOUT_SETTLEMENT') AS checkout,
         min(b.counterparty_name) AS name
  FROM finance_flow_records f
  LEFT JOIN finance_flow_allocations a ON a.company_id = f.company_id AND a.flow_id = f.id
  LEFT JOIN finance_bills b ON b.company_id = f.company_id AND b.id = a.bill_id
  WHERE f.remark IS NOT NULL AND (
    starts_with(f.remark, '【应收账单】') OR
    (f.company_service_fee > 0 AND f.trade_direction = 'RECEIVABLE' AND f.nature_code = 'NORMAL'
     AND f.payment_method_code IN ('online_collect', 'wechat_pay', 'alipay'))
  )
  GROUP BY f.id
)
UPDATE finance_flow_records f
SET remark_tenant_name = CASE WHEN s.bills = 1 THEN s.name ELSE '' END,
    remark_template = CASE WHEN s.bills = 1 AND s.name <> '' THEN
      array_to_string(ARRAY(
        SELECT replace(part, '%', '%%') FROM unnest(string_to_array(f.remark, s.name)) WITH ORDINALITY p(part, n)
        ORDER BY n
      ), '%n') END
FROM sources s
WHERE f.id = s.id AND s.non_tenant IS NOT TRUE
  AND (s.checkout IS NOT TRUE OR starts_with(f.remark, '【应收账单】'));

ALTER TABLE "finance_flow_records" FORCE ROW LEVEL SECURITY;
ALTER TABLE "finance_flow_allocations" FORCE ROW LEVEL SECURITY;
ALTER TABLE "finance_bills" FORCE ROW LEVEL SECURITY;
COMMIT;
