BEGIN;
SET LOCAL row_security = off;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, public;

DO $migration$
DECLARE
  filings regclass := to_regclass('public.contract_housing_filings');
  events regclass := to_regclass('public.contract_housing_filing_events');
  column_count integer;
  total_rows bigint;
  blocked_rows bigint;
  expected record;
  actual_column pg_attribute%ROWTYPE;
  actual_check pg_constraint%ROWTYPE;
BEGIN
  IF filings IS NULL OR events IS NULL THEN
    RAISE EXCEPTION 'housing filing dates: apply 20261206100345_contract_housing_filings first';
  END IF;

  SELECT count(*) INTO column_count
  FROM pg_attribute
  WHERE attrelid IN (filings, events) AND attname IN ('accepted_on', 'final_reviewed_on') AND NOT attisdropped;
  IF column_count NOT IN (0, 4) THEN
    RAISE EXCEPTION 'housing filing dates: partial structure (% of 4 columns)', column_count;
  END IF;

  IF column_count = 0 THEN
    SELECT count(*), count(*) FILTER (WHERE status <> 'PENDING_ENTRY')
      INTO total_rows, blocked_rows FROM public.contract_housing_filings;
    RAISE NOTICE 'filing_precheck total=% blocked=%', total_rows, blocked_rows;
    IF blocked_rows <> 0 OR EXISTS (SELECT FROM public.contract_housing_filing_events) THEN
      RAISE EXCEPTION 'housing filing dates: legacy data has no recoverable business dates';
    END IF;
  ELSE
    FOR expected IN SELECT * FROM (VALUES
      (filings, 'accepted_on', false), (filings, 'final_reviewed_on', false),
      (events, 'accepted_on', true), (events, 'final_reviewed_on', false)
    ) AS columns(relation, name, required) LOOP
      SELECT * INTO STRICT actual_column FROM pg_attribute
        WHERE attrelid = expected.relation AND attname = expected.name AND NOT attisdropped;
      IF actual_column.attgenerated <> '' THEN
        RAISE EXCEPTION 'housing filing dates: %.% is generated and cannot be written', expected.relation, expected.name;
      END IF;
      IF actual_column.atttypid <> 'date'::regtype OR actual_column.atttypmod <> -1
        OR actual_column.attnotnull <> expected.required OR actual_column.atthasdef OR actual_column.attidentity <> ''
      THEN
        RAISE EXCEPTION 'housing filing dates: incompatible column %.%', expected.relation, expected.name;
      END IF;
    END LOOP;
  END IF;

  -- Exact PostgreSQL 16 pg_get_constraintdef definitions under this search_path.
  FOR expected IN SELECT * FROM (VALUES
    (filings, 'housing_filings_accepted_on_check', ARRAY['accepted_on','status'],
      $check$CHECK ((status <> 'PENDING_ENTRY'::"ContractHousingFilingStatus") = (accepted_on IS NOT NULL))$check$),
    (filings, 'housing_filings_final_reviewed_on_check', ARRAY['final_reviewed_on','status'],
      $check$CHECK ((status = ANY (ARRAY['FILED'::"ContractHousingFilingStatus", 'FINAL_REJECTED'::"ContractHousingFilingStatus"])) = (final_reviewed_on IS NOT NULL))$check$),
    (filings, 'housing_filings_date_order_check', ARRAY['accepted_on','final_reviewed_on'],
      $check$CHECK (final_reviewed_on IS NULL OR final_reviewed_on >= accepted_on)$check$),
    (events, 'housing_filing_events_dates_check', ARRAY['final_reviewed_on','to_status'],
      $check$CHECK ((to_status = ANY (ARRAY['FILED'::"ContractHousingFilingStatus", 'FINAL_REJECTED'::"ContractHousingFilingStatus"])) = (final_reviewed_on IS NOT NULL))$check$),
    (events, 'housing_filing_events_date_order_check', ARRAY['accepted_on','final_reviewed_on'],
      $check$CHECK (final_reviewed_on IS NULL OR final_reviewed_on >= accepted_on)$check$)
  ) AS checks(relation, name, keys, definition) LOOP
    SELECT * INTO actual_check FROM pg_constraint WHERE conrelid = expected.relation AND conname = expected.name;
    IF column_count = 0 THEN
      IF FOUND THEN
        RAISE EXCEPTION 'housing filing dates: unexpected constraint %.%', expected.relation, expected.name;
      END IF;
    ELSIF NOT FOUND OR actual_check.contype <> 'c' OR NOT actual_check.convalidated
      OR NOT actual_check.conislocal OR actual_check.coninhcount <> 0 OR actual_check.conparentid <> 0
      OR actual_check.connoinherit OR actual_check.condeferrable
      OR pg_get_constraintdef(actual_check.oid, true) IS DISTINCT FROM expected.definition
      OR ARRAY(
        SELECT attname::text FROM pg_attribute
        WHERE attrelid = expected.relation AND attnum = ANY(actual_check.conkey) AND NOT attisdropped
        ORDER BY attname::text COLLATE "C"
      ) IS DISTINCT FROM expected.keys
    THEN
      RAISE EXCEPTION 'housing filing dates: incompatible constraint %.%', expected.relation, expected.name;
    END IF;
  END LOOP;
  IF column_count = 4 THEN RETURN; END IF;

  ALTER TABLE public.contract_housing_filings
    ADD COLUMN accepted_on date,
    ADD COLUMN final_reviewed_on date,
    ADD CONSTRAINT housing_filings_accepted_on_check CHECK ((status <> 'PENDING_ENTRY') = (accepted_on IS NOT NULL)),
    ADD CONSTRAINT housing_filings_final_reviewed_on_check CHECK ((status IN ('FILED','FINAL_REJECTED')) = (final_reviewed_on IS NOT NULL)),
    ADD CONSTRAINT housing_filings_date_order_check CHECK (final_reviewed_on IS NULL OR final_reviewed_on >= accepted_on);

  ALTER TABLE public.contract_housing_filing_events
    ADD COLUMN accepted_on date NOT NULL,
    ADD COLUMN final_reviewed_on date,
    ADD CONSTRAINT housing_filing_events_dates_check CHECK ((to_status IN ('FILED','FINAL_REJECTED')) = (final_reviewed_on IS NOT NULL)),
    ADD CONSTRAINT housing_filing_events_date_order_check CHECK (final_reviewed_on IS NULL OR final_reviewed_on >= accepted_on);
END
$migration$;

COMMIT;
