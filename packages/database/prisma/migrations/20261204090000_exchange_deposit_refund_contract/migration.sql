BEGIN;

ALTER TABLE public.finance_bill_items
  ADD COLUMN IF NOT EXISTS current_refund_contract_id UUID;

CREATE UNIQUE INDEX IF NOT EXISTS contract_treaties_company_id_id_key
  ON public.contract_treaties (company_id, id);

CREATE INDEX IF NOT EXISTS finance_bill_items_company_id_current_refund_contract_id_idx
  ON public.finance_bill_items (company_id, current_refund_contract_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.finance_bill_items'::regclass
      AND conname = 'finance_bill_items_company_id_current_refund_contract_id_fkey'
  ) THEN
    ALTER TABLE public.finance_bill_items
      ADD CONSTRAINT finance_bill_items_company_id_current_refund_contract_id_fkey
      FOREIGN KEY (company_id, current_refund_contract_id) REFERENCES public.contract_treaties (company_id, id)
      ON DELETE RESTRICT ON UPDATE RESTRICT;
  END IF;
END $$;

COMMIT;
