BEGIN;

-- 受控建档与存量补齐共用；按公司执行，不改已有科目，不回填账单。
CREATE FUNCTION public.seed_tenant_registration_fee_subjects(p_company_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  fee record;
  matched integer;
  valid integer;
BEGIN
  PERFORM id FROM public.companies WHERE id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '公司不存在或不可见：%', p_company_id;
  END IF;
  FOR fee IN SELECT * FROM (VALUES
    ('tenant_brokerage', '中介费', 32), ('tenant_prepayment', '预存费', 33)
  ) AS defaults(code, name, sort_order) LOOP
    INSERT INTO public.fee_subjects
      (company_id, level, group_code, subject_code, subject_name, trade_direction, is_system_default, sort_order)
    SELECT p_company_id, 2, '57', fee.code, fee.name, 'RECEIVABLE', true, fee.sort_order
    WHERE NOT EXISTS (
      SELECT 1 FROM public.fee_subjects
      WHERE company_id = p_company_id AND group_code = '57'
        AND (subject_name = fee.name OR subject_code = fee.code)
    )
    ON CONFLICT (company_id, group_code, subject_code) DO NOTHING;

    SELECT count(*), count(*) FILTER (
      WHERE level = 2 AND is_active AND subject_name = fee.name
        AND (trade_direction IS NULL OR trade_direction = 'RECEIVABLE')
    ) INTO matched, valid
    FROM public.fee_subjects
    WHERE company_id = p_company_id AND group_code = '57'
      AND (subject_name = fee.name OR subject_code = fee.code);
    IF matched <> 1 OR valid <> 1 THEN
      RAISE EXCEPTION '公司 % 的 57/%（%）有停用、方向、层级或码名冲突，请核对后重试', p_company_id, fee.code, fee.name;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_tenant_registration_fee_subjects(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.seed_tenant_registration_fee_subjects(uuid) TO mengine_app;

-- 保留既有建档入口、权限和历次迁移后的公司默认值。
DO $$
DECLARE
  definition text := pg_get_functiondef('public.seed_company_defaults(uuid)'::regprocedure);
  marker constant text := '-- 3.4 Default Company-Wide Business Rules';
BEGIN
  IF strpos(definition, marker) = 0 THEN
    RAISE EXCEPTION '未找到公司建档的默认科目初始化位置';
  END IF;
  EXECUTE replace(definition, marker, 'PERFORM public.seed_tenant_registration_fee_subjects(p_company_id);' || chr(10) || marker);
END;
$$;

COMMIT;
