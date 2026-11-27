BEGIN;

CREATE TYPE "WorkScopeMode" AS ENUM ('STORE', 'CITY', 'COMPANY');

ALTER TABLE "refresh_sessions"
    ADD COLUMN "current_work_city_id" UUID,
    ADD COLUMN "current_work_store_id" UUID,
    ADD COLUMN "work_scope_mode" "WorkScopeMode";

COMMIT;
