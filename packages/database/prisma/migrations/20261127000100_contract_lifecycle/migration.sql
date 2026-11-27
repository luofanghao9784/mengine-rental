BEGIN;

-- 旧行沿用版本 1，合同状态保持原值。
ALTER TABLE "contract_treaties" ADD COLUMN "lifecycle_version" INTEGER NOT NULL DEFAULT 1;

-- 仅更新引导函数，新公司四项审核默认关闭。
DO $$
DECLARE
  definition text := pg_get_functiondef('public.seed_company_defaults(uuid)'::regprocedure);
  updated_definition text;
BEGIN
  updated_definition := replace(
    replace(definition, '"tenantsAfter": true', '"tenantsAfter": false'),
    '"housingAfter": true', '"housingAfter": false'
  );
  IF strpos(definition, '"tenantsAfter": true') = 0 OR strpos(definition, '"housingAfter": true') = 0 THEN
    RAISE EXCEPTION '未找到公司引导函数的租后审核默认值';
  END IF;
  EXECUTE updated_definition;
END;
$$;

COMMIT;
