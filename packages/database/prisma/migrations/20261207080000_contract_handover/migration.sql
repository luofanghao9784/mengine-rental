BEGIN;
SET LOCAL search_path = public;

CREATE TABLE contract_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  contract_id uuid NOT NULL UNIQUE,
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  store_id uuid NOT NULL REFERENCES store_fronts(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status varchar(16) NOT NULL CHECK (status IN ('DRAFT', 'COMPLETED')),
  template_code varchar(32) NOT NULL CHECK (template_code IN ('ROOM_ASSETS_V1', 'SAMPLE_G024_V1')),
  handover_at timestamptz(6),
  lock_state varchar(16) NOT NULL DEFAULT 'PENDING' CHECK (lock_state IN ('PENDING', 'GRANTED', 'NOT_APPLICABLE')),
  lock_device_count integer NOT NULL DEFAULT 0 CHECK (lock_device_count >= 0),
  tenant_confirm_name varchar(80),
  tenant_confirm_at timestamptz(6),
  operator_member_id uuid,
  completed_by_member_id uuid,
  completed_at timestamptz(6),
  reopen_count integer NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  remark varchar(255),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CONSTRAINT handovers_contract_fkey FOREIGN KEY (company_id, contract_id)
    REFERENCES contract_treaties(company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX contract_handovers_company_room_idx ON contract_handovers(company_id, room_id);
CREATE INDEX contract_handovers_company_status_idx ON contract_handovers(company_id, status);

CREATE TABLE contract_handover_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  handover_id uuid NOT NULL,
  source_kind varchar(16) NOT NULL CHECK (source_kind IN ('ROOM_ASSET', 'SAMPLE')),
  source_asset_id uuid REFERENCES room_delivery_assets(id) ON DELETE SET NULL ON UPDATE RESTRICT,
  source_key varchar(120) NOT NULL,
  item_code varchar(64) NOT NULL,
  item_name varchar(120) NOT NULL,
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  expected_quantity integer NOT NULL CHECK (expected_quantity >= 0),
  confirmed_quantity integer CHECK (confirmed_quantity >= 0),
  condition varchar(16) NOT NULL DEFAULT 'PENDING' CHECK (condition IN ('PENDING', 'GOOD', 'DAMAGED', 'MISSING', 'NOT_APPLICABLE')),
  unit_value decimal(14,2),
  remark varchar(255),
  confirmed_at timestamptz(6),
  UNIQUE (handover_id, source_key),
  UNIQUE (company_id, handover_id, id),
  CONSTRAINT handover_items_handover_fkey FOREIGN KEY (company_id, handover_id)
    REFERENCES contract_handovers(company_id, id) ON DELETE CASCADE ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX contract_handover_items_known_asset_key
  ON contract_handover_items(handover_id, source_asset_id) WHERE source_asset_id IS NOT NULL;
CREATE INDEX contract_handover_items_company_order_idx ON contract_handover_items(company_id, handover_id, sort_order);

CREATE TABLE contract_handover_meter_readings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  handover_id uuid NOT NULL,
  device_id uuid NOT NULL REFERENCES smart_devices(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reading decimal(14,4) NOT NULL CHECK (reading >= 0),
  source varchar(16) NOT NULL CHECK (source IN ('MANUAL', 'DEVICE_SNAPSHOT')),
  read_at timestamptz(6) NOT NULL,
  UNIQUE (handover_id, device_id),
  CONSTRAINT handover_meter_handover_fkey FOREIGN KEY (company_id, handover_id)
    REFERENCES contract_handovers(company_id, id) ON DELETE CASCADE ON UPDATE RESTRICT
);
CREATE INDEX contract_handover_meter_readings_company_handover_idx ON contract_handover_meter_readings(company_id, handover_id);

CREATE TABLE contract_checkout_damage_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  handover_id uuid NOT NULL,
  handover_item_id uuid NOT NULL,
  handover_version integer NOT NULL CHECK (handover_version > 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  amount decimal(14,2) NOT NULL CHECK (amount > 0),
  reason varchar(255),
  unit_value_snapshot decimal(14,2),
  fee_subject_id uuid NOT NULL REFERENCES fee_subjects(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  level1_code varchar(32) NOT NULL,
  level2_code varchar(64) NOT NULL,
  status varchar(16) NOT NULL CHECK (status IN ('PENDING', 'SETTLED', 'REJECTED')),
  settlement_bill_id uuid REFERENCES finance_bills(id) ON DELETE SET NULL ON UPDATE RESTRICT,
  finance_bill_item_id uuid REFERENCES finance_bill_items(id) ON DELETE SET NULL ON UPDATE RESTRICT,
  checkout_date date,
  created_by_member_id uuid,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  settled_at timestamptz(6),
  CHECK (unit_value_snapshot IS NOT NULL OR reason IS NOT NULL),
  CONSTRAINT handover_damage_contract_fkey FOREIGN KEY (company_id, contract_id)
    REFERENCES contract_treaties(company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT handover_damage_item_fkey FOREIGN KEY (company_id, handover_id, handover_item_id)
    REFERENCES contract_handover_items(company_id, handover_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX contract_checkout_damage_items_active_item_key
  ON contract_checkout_damage_items(company_id, handover_item_id) WHERE status IN ('PENDING', 'SETTLED');
CREATE INDEX contract_checkout_damage_items_company_contract_status_idx
  ON contract_checkout_damage_items(company_id, contract_id, status);

DO $migration$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'contract_handovers', 'contract_handover_items', 'contract_handover_meter_readings', 'contract_checkout_damage_items'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', target);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (company_id = public.app_current_company_id()) WITH CHECK (company_id = public.app_current_company_id())', target);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, mengine_app', target);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO mengine_app', target);
  END LOOP;
END $migration$;
COMMIT;
