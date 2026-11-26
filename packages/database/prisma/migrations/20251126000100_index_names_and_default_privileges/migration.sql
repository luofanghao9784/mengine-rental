-- Safe follow-up for every database, including one that only resolved the baseline.
-- No table is rewritten and no row is updated.
--
-- 1. PostgreSQL truncates the two index names emitted by the baseline DDL to 63 bytes.
--    Prisma's datamodel expects a different 63-byte truncation. Renaming them removes
--    the only schema drift `prisma migrate dev` reports against this baseline.
-- 2. Repeat runtime grants (idempotent) and revoke them on _prisma_migrations.
-- 3. Default privileges so later migrations that create tables or sequences as
--    mengine_migrator also grant DML to mengine_app. RLS policies are NOT implied
--    by these grants. A new tenant table still needs ENABLE + FORCE ROW LEVEL
--    SECURITY and a tenant_isolation policy in the same migration. An append-only
--    table still needs its UPDATE/DELETE revoke repeated.

GRANT USAGE ON SCHEMA public TO mengine_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mengine_app;
-- Shadow replay has no _prisma_migrations table. Deploy does, and the grant above includes it.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON TABLE public._prisma_migrations FROM mengine_app';
  END IF;
END
$$;
REVOKE UPDATE, DELETE, TRUNCATE ON "financial_audit_logs" FROM mengine_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mengine_app;
GRANT EXECUTE ON FUNCTION auth_list_user_companies(uuid) TO mengine_app;
GRANT EXECUTE ON FUNCTION seed_company_defaults(uuid) TO mengine_app;

ALTER DEFAULT PRIVILEGES FOR ROLE mengine_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mengine_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mengine_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO mengine_app;

ALTER INDEX IF EXISTS "admin_approval_applications_company_id_category_status_creat_id"
  RENAME TO "admin_approval_applications_company_id_category_status_crea_idx";

ALTER INDEX IF EXISTS "hr_warehouse_transactions_company_id_warehouse_id_created_at_id"
  RENAME TO "hr_warehouse_transactions_company_id_warehouse_id_created_a_idx";
