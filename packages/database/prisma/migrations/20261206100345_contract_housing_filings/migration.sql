BEGIN;
SET LOCAL search_path = pg_catalog, public;

DO $migration$
DECLARE
  target text;
  target_oid oid;
  owner_oid oid;
BEGIN
  -- A replay may skip creation only after validating the existing objects below.
  IF to_regclass('public.contract_housing_filings') IS NULL
    AND to_regclass('public.contract_housing_filing_events') IS NULL
    AND to_regtype('public."ContractHousingFilingStatus"') IS NULL
    AND to_regtype('public."ContractHousingFilingResult"') IS NULL
  THEN
    CREATE TYPE public."ContractHousingFilingStatus" AS ENUM (
      'PENDING_ENTRY', 'ENTERED', 'FINAL_REVIEW', 'FILED', 'FINAL_REJECTED'
    );
    CREATE TYPE public."ContractHousingFilingResult" AS ENUM ('TERMINATE_CONTRACT', 'RESUBMIT_MATERIALS');

    CREATE TABLE public.contract_housing_filings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      contract_id uuid NOT NULL,
      status public."ContractHousingFilingStatus" NOT NULL DEFAULT 'PENDING_ENTRY',
      filed_at timestamptz(6),
      final_review_result public."ContractHousingFilingResult",
      final_review_reason text,
      version integer NOT NULL DEFAULT 1,
      UNIQUE (company_id, contract_id),
      CONSTRAINT housing_filings_contract_fkey FOREIGN KEY (company_id, contract_id)
        REFERENCES public.contract_treaties (company_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
      CONSTRAINT housing_filings_filed_at_check CHECK (status <> 'FILED' OR filed_at IS NOT NULL),
      CONSTRAINT housing_filings_final_review_check CHECK (
        status = 'FINAL_REJECTED' OR (final_review_result IS NULL AND final_review_reason IS NULL)
      ),
      CONSTRAINT housing_filings_version_check CHECK (version > 0)
    );

    CREATE TABLE public.contract_housing_filing_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL,
      contract_id uuid NOT NULL,
      from_status public."ContractHousingFilingStatus" NOT NULL,
      to_status public."ContractHousingFilingStatus" NOT NULL,
      final_review_result public."ContractHousingFilingResult",
      note text,
      operator_company_id uuid,
      operator_user_id uuid,
      occurred_at timestamptz(6) NOT NULL DEFAULT now(),
      CONSTRAINT housing_filing_events_filing_fkey FOREIGN KEY (company_id, contract_id)
        REFERENCES public.contract_housing_filings (company_id, contract_id) ON DELETE CASCADE ON UPDATE RESTRICT,
      CONSTRAINT housing_filing_events_operator_fkey FOREIGN KEY (operator_company_id, operator_user_id)
        REFERENCES public.company_members (company_id, user_id) ON DELETE SET NULL ON UPDATE RESTRICT,
      CONSTRAINT housing_filing_events_operator_check CHECK (
        (operator_company_id IS NULL AND operator_user_id IS NULL)
        OR (operator_company_id IS NOT NULL AND operator_user_id IS NOT NULL AND operator_company_id = company_id)
      )
    );
    CREATE INDEX housing_filing_events_contract_time_idx
      ON public.contract_housing_filing_events (company_id, contract_id, occurred_at, id);
    CREATE INDEX housing_filing_events_operator_idx
      ON public.contract_housing_filing_events (operator_company_id, operator_user_id);

    FOREACH target IN ARRAY ARRAY['contract_housing_filings', 'contract_housing_filing_events'] LOOP
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', target);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', target);
      EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (company_id = public.app_current_company_id())
        WITH CHECK (company_id = public.app_current_company_id())', target);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, mengine_app', target);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO mengine_app', target);
    END LOOP;
  END IF;

  IF ARRAY(SELECT enumlabel::text FROM pg_enum WHERE enumtypid = to_regtype('public."ContractHousingFilingStatus"') ORDER BY enumsortorder)
      <> ARRAY['PENDING_ENTRY', 'ENTERED', 'FINAL_REVIEW', 'FILED', 'FINAL_REJECTED']
    OR ARRAY(SELECT enumlabel::text FROM pg_enum WHERE enumtypid = to_regtype('public."ContractHousingFilingResult"') ORDER BY enumsortorder)
      <> ARRAY['TERMINATE_CONTRACT', 'RESUBMIT_MATERIALS']
  THEN
    RAISE EXCEPTION 'housing filing structure drift: enum definition';
  END IF;

  FOREACH target IN ARRAY ARRAY['contract_housing_filings', 'contract_housing_filing_events'] LOOP
    SELECT c.oid, c.relowner INTO target_oid, owner_oid
    FROM pg_class c
    WHERE c.oid = to_regclass(format('public.%I', target)) AND c.relkind = 'r' AND c.relpersistence = 'p'
      AND c.relrowsecurity AND c.relforcerowsecurity;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'housing filing structure drift: missing table or RLS flags on %', target;
    END IF;

    IF ARRAY(
      SELECT format('%s %s%s%s', a.attname, format_type(a.atttypid, a.atttypmod),
        CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END,
        CASE WHEN a.attgenerated <> '' THEN ' GENERATED'
          ELSE COALESCE(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), '') END)
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = target_oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum
    ) <> (CASE target WHEN 'contract_housing_filings' THEN ARRAY[
      'id uuid NOT NULL DEFAULT gen_random_uuid()', 'company_id uuid NOT NULL', 'contract_id uuid NOT NULL',
      'status "ContractHousingFilingStatus" NOT NULL DEFAULT ''PENDING_ENTRY''::"ContractHousingFilingStatus"',
      'filed_at timestamp(6) with time zone', 'final_review_result "ContractHousingFilingResult"',
      'final_review_reason text', 'version integer NOT NULL DEFAULT 1'
    ] ELSE ARRAY[
      'id uuid NOT NULL DEFAULT gen_random_uuid()', 'company_id uuid NOT NULL', 'contract_id uuid NOT NULL',
      'from_status "ContractHousingFilingStatus" NOT NULL', 'to_status "ContractHousingFilingStatus" NOT NULL',
      'final_review_result "ContractHousingFilingResult"', 'note text', 'operator_company_id uuid', 'operator_user_id uuid',
      'occurred_at timestamp(6) with time zone NOT NULL DEFAULT now()'
    ] END) THEN
      RAISE EXCEPTION 'housing filing structure drift: columns on %', target;
    END IF;

    IF ARRAY(
      SELECT conname::text || ': ' || pg_get_constraintdef(oid, true)
      FROM pg_constraint WHERE conrelid = target_oid AND contype <> 'n' ORDER BY conname::text COLLATE "C"
    ) <> (CASE target WHEN 'contract_housing_filings' THEN ARRAY[
      'contract_housing_filings_company_id_contract_id_key: UNIQUE (company_id, contract_id)',
      'contract_housing_filings_pkey: PRIMARY KEY (id)',
      'housing_filings_contract_fkey: FOREIGN KEY (company_id, contract_id) REFERENCES contract_treaties(company_id, id) ON UPDATE RESTRICT ON DELETE CASCADE',
      'housing_filings_filed_at_check: CHECK (status <> ''FILED''::"ContractHousingFilingStatus" OR filed_at IS NOT NULL)',
      'housing_filings_final_review_check: CHECK (status = ''FINAL_REJECTED''::"ContractHousingFilingStatus" OR final_review_result IS NULL AND final_review_reason IS NULL)',
      'housing_filings_version_check: CHECK (version > 0)'
    ] ELSE ARRAY[
      'contract_housing_filing_events_pkey: PRIMARY KEY (id)',
      'housing_filing_events_filing_fkey: FOREIGN KEY (company_id, contract_id) REFERENCES contract_housing_filings(company_id, contract_id) ON UPDATE RESTRICT ON DELETE CASCADE',
      'housing_filing_events_operator_check: CHECK (operator_company_id IS NULL AND operator_user_id IS NULL OR operator_company_id IS NOT NULL AND operator_user_id IS NOT NULL AND operator_company_id = company_id)',
      'housing_filing_events_operator_fkey: FOREIGN KEY (operator_company_id, operator_user_id) REFERENCES company_members(company_id, user_id) ON UPDATE RESTRICT ON DELETE SET NULL'
    ] END) THEN
      RAISE EXCEPTION 'housing filing structure drift: constraints on %', target;
    END IF;

    IF ARRAY(
      SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indrelid = target_oid AND i.indisvalid AND i.indisready ORDER BY c.relname::text COLLATE "C"
    ) <> (CASE target WHEN 'contract_housing_filings' THEN ARRAY[
      'CREATE UNIQUE INDEX contract_housing_filings_company_id_contract_id_key ON public.contract_housing_filings USING btree (company_id, contract_id)',
      'CREATE UNIQUE INDEX contract_housing_filings_pkey ON public.contract_housing_filings USING btree (id)'
    ] ELSE ARRAY[
      'CREATE UNIQUE INDEX contract_housing_filing_events_pkey ON public.contract_housing_filing_events USING btree (id)',
      'CREATE INDEX housing_filing_events_contract_time_idx ON public.contract_housing_filing_events USING btree (company_id, contract_id, occurred_at, id)',
      'CREATE INDEX housing_filing_events_operator_idx ON public.contract_housing_filing_events USING btree (operator_company_id, operator_user_id)'
    ] END) OR EXISTS (SELECT FROM pg_index WHERE indrelid = target_oid AND NOT (indisvalid AND indisready))
      OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid = target_oid AND NOT tgisinternal)
      OR EXISTS (
        SELECT FROM pg_trigger t JOIN pg_constraint c ON c.oid = t.tgconstraint
        WHERE c.conrelid = target_oid AND t.tgenabled <> 'O'
      )
      OR EXISTS (SELECT FROM pg_rewrite WHERE ev_class = target_oid)
    THEN
      RAISE EXCEPTION 'housing filing structure drift: indexes, triggers or rules on %', target;
    END IF;

    IF (SELECT count(*) FROM pg_policy WHERE polrelid = target_oid) <> 1 OR NOT EXISTS (
      SELECT FROM pg_policy WHERE polrelid = target_oid AND polname = 'tenant_isolation'
        AND polcmd = '*' AND polpermissive AND polroles = ARRAY[0::oid]
        AND pg_get_expr(polqual, polrelid, true) = 'company_id = app_current_company_id()'
        AND pg_get_expr(polwithcheck, polrelid, true) = 'company_id = app_current_company_id()'
    ) THEN
      RAISE EXCEPTION 'housing filing structure drift: RLS policy on %', target;
    END IF;

    IF ARRAY(
      SELECT format('%s:%s:%s:%s', acl.grantee, acl.grantor, acl.privilege_type, acl.is_grantable::text)
      FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
      WHERE c.oid = target_oid AND acl.grantee <> owner_oid ORDER BY acl.privilege_type
    ) <> ARRAY(
      SELECT format('%s:%s:%s:false', 'mengine_app'::regrole::oid, owner_oid, privilege)
      FROM unnest(ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']) AS grant_list(privilege)
    ) OR EXISTS (SELECT FROM pg_attribute WHERE attrelid = target_oid AND attacl IS NOT NULL) THEN
      RAISE EXCEPTION 'housing filing ACL drift on %', target;
    END IF;
  END LOOP;
END
$migration$;

COMMIT;
