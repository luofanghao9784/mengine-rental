BEGIN;

DO $$
BEGIN
  IF to_regtype('public."ContractTreatyCategory"') IS NULL THEN
    CREATE TYPE public."ContractTreatyCategory" AS ENUM ('TWO_PARTY', 'THREE_PARTY');
  END IF;
  IF to_regtype('public."ContractTreatyKind"') IS NULL THEN
    CREATE TYPE public."ContractTreatyKind" AS ENUM ('LEASE', 'NON_LEASE');
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public."ContractTreatyCategory"'::regtype, ARRAY['TWO_PARTY', 'THREE_PARTY']),
      ('public."ContractTreatyKind"'::regtype, ARRAY['LEASE', 'NON_LEASE'])
    ) AS expected(type_id, labels)
    WHERE expected.labels IS DISTINCT FROM (
      SELECT array_agg(enumlabel::text ORDER BY enumsortorder)
      FROM pg_enum WHERE enumtypid = expected.type_id
    )
  ) THEN
    RAISE EXCEPTION '合同类别或种类的枚举定义不符';
  END IF;
END $$;

ALTER TABLE public.contract_treaties
  ADD COLUMN IF NOT EXISTS contract_category public."ContractTreatyCategory",
  ADD COLUMN IF NOT EXISTS contract_kind public."ContractTreatyKind";

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('contract_category', 'public."ContractTreatyCategory"'::regtype),
      ('contract_kind', 'public."ContractTreatyKind"'::regtype)
    ) AS expected(column_name, type_id)
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = 'public.contract_treaties'::regclass AND NOT a.attisdropped
        AND a.attname = expected.column_name AND a.atttypid = expected.type_id
        AND NOT a.attnotnull AND NOT a.atthasdef
    )
  ) THEN
    RAISE EXCEPTION '合同分类列必须使用对应的专用枚举、允许 NULL 且无默认值';
  END IF;
END $$;

COMMIT;
