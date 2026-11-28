-- 合同模板补齐全房通合同设置用到的列。
-- 全部可空或带默认值，不回写、不更新已有租户的 business_rule_configs。
-- contract_templates 在基线迁移里已经 ENABLE + FORCE ROW LEVEL SECURITY，本迁移不改策略。

ALTER TABLE "contract_templates"
  ADD COLUMN "contract_kind" VARCHAR(32) NOT NULL DEFAULT 'STANDARD',
  ADD COLUMN "applicable_store_ids" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "stamp_person_only" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "stamp_config" JSONB;

ALTER TABLE "contract_templates"
  ADD CONSTRAINT "contract_templates_contract_kind_check"
  CHECK ("contract_kind" IN ('STANDARD', 'NON_STANDARD'));

COMMENT ON COLUMN "contract_templates"."contract_kind" IS '标准 STANDARD / 非标准 NON_STANDARD，默认标准';
COMMENT ON COLUMN "contract_templates"."applicable_store_ids" IS '适用店面编号数组，空数组表示全部店面';
COMMENT ON COLUMN "contract_templates"."stamp_person_only" IS '企业盖章人开关，默认关闭';
COMMENT ON COLUMN "contract_templates"."stamp_config" IS '盖章人名单与内部标记，不接 CA';
