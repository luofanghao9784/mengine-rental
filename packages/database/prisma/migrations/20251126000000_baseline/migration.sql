-- Baseline migration equal to a database bootstrapped at ba1b885.
-- Contents, in order:
--   1. docs/architecture/database/01-schema.sql (Prisma DDL, already including M1 leasing columns and tables)
--   2. docs/architecture/database/02-rls-and-constraints.sql (roles, grants, RLS, triggers, CHECKs, partial unique indexes)
--   3. seed_company_defaults(uuid), previously created only as a side effect of the reference seed
--   4. sequence and function grants that bootstrap-db.ts applied after those files
--
-- The app-role password is intentionally absent. It is environment configuration, not schema.
-- `pnpm db:migrate` sets LOGIN + password from DATABASE_URL only when mengine_app cannot log in yet.
--
-- An existing database that already matches this baseline must not execute this file.
-- `pnpm db:migrate:baseline` records it with `prisma migrate resolve --applied` and then deploys
-- only later migrations.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "CompanyStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "UserAccountStatus" AS ENUM ('ACTIVE', 'LOCKED', 'DISABLED');

-- CreateEnum
CREATE TYPE "QuotaType" AS ENUM ('ROOM_COUNT', 'SMS_COUNT', 'ELECTRONIC_CONTRACT', 'THIRD_PARTY_CONTRACT', 'IMAGE_COUNT', 'FACE_RECOGNITION', 'REALNAME_CERT', 'ROOM_VIDEO', 'PERSON_REPORT', 'INVOICE_SUBJECT');

-- CreateEnum
CREATE TYPE "PermissionOperType" AS ENUM ('MODULE', 'MENU', 'ACTION', 'FIELD');

-- CreateEnum
CREATE TYPE "DataRangeScope" AS ENUM ('SELF', 'GROUP', 'STORE', 'CITY', 'COMPANY');

-- CreateEnum
CREATE TYPE "EmploymentStatus" AS ENUM ('PROBATION', 'ACTIVE', 'RESIGNED', 'TRANSFERRED');

-- CreateEnum
CREATE TYPE "ConfigScopeType" AS ENUM ('COMPANY', 'STORE', 'COMMUNITY', 'ROOM');

-- CreateEnum
CREATE TYPE "RuleDomain" AS ENUM ('RENTAL_DEFAULT', 'REALNAME_VERIFY', 'CRM_PROTECT', 'FINANCE_POLICY', 'AUDIT_GATE', 'APPROVAL_WORKFLOW', 'LIST_VIEW', 'WECHAT_CONFIG', 'HR_ATTENDANCE');

-- CreateEnum
CREATE TYPE "ViewScope" AS ENUM ('PERSONAL', 'COMPANY');

-- CreateEnum
CREATE TYPE "BusinessType" AS ENUM ('CENTRALIZED', 'WHOLE', 'JOINT');

-- CreateEnum
CREATE TYPE "RentType" AS ENUM ('TENANT_RECEIVABLE', 'LANDLORD_PAYABLE');

-- CreateEnum
CREATE TYPE "RoomLeaseState" AS ENUM ('VACANT', 'RESERVED', 'LEASED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ContractType" AS ENUM ('STANDARD_ELECTRONIC', 'PAPER_ARCHIVE', 'ENTRUST_MANAGED', 'SUBLEASE_AGREEMENT', 'ENTERPRISE_BULK');

-- CreateEnum
CREATE TYPE "ContractNature" AS ENUM ('NEW_SIGN', 'RENEWAL', 'SUBLEASE', 'ROOM_EXCHANGE', 'SUPPLEMENT');

-- CreateEnum
CREATE TYPE "ContractSignStatus" AS ENUM ('PENDING_SIGN', 'SIGNING_IN_PROGRESS', 'SIGNED', 'REJECTED', 'VOIDED');

-- CreateEnum
CREATE TYPE "ContractStatus" AS ENUM ('DRAFT', 'PENDING_BEFORE_AUDIT', 'TO_BE_SIGNED', 'PENDING_AFTER_AUDIT', 'RECTIFYING', 'ACTIVE', 'CHECKING_OUT', 'SETTLED_CLOSED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "AuditGateStatus" AS ENUM ('NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "SignChannelProvider" AS ENUM ('HUIQIANYUE', 'BESTSIGN', 'INTERNAL_SEAL');

-- CreateEnum
CREATE TYPE "TradeDirection" AS ENUM ('RECEIVABLE', 'PAYABLE');

-- CreateEnum
CREATE TYPE "BillSourceType" AS ENUM ('CONTRACT_CYCLE', 'DEPOSIT_EARNEST', 'CHECKOUT_SETTLEMENT', 'WORK_ORDER', 'UTILITY_METER', 'MANUAL_ENTRY', 'OTHER_INCOME_EXPEND');

-- CreateEnum
CREATE TYPE "BillStatus" AS ENUM ('PENDING', 'OVERDUE', 'PARTIAL', 'SETTLED', 'CANCELLED', 'BAD_DEBT');

-- CreateEnum
CREATE TYPE "CostBearingParty" AS ENUM ('COMPANY', 'TENANT', 'LANDLORD', 'SHARED');

-- CreateEnum
CREATE TYPE "FlowAuditStageStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "LedgerStatus" AS ENUM ('NONE', 'PENDING_SPLIT', 'SPLIT_SUCCESS', 'SPLIT_FAILED');

-- CreateEnum
CREATE TYPE "PayoutPublicTag" AS ENUM ('PRIVATE_PERSON', 'CORPORATE_PUBLIC');

-- CreateEnum
CREATE TYPE "PayoutOrderStatus" AS ENUM ('QUEUED', 'PROCESSING', 'SUCCESS', 'BANK_RETURNED_FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('APPLIED', 'ISSUING', 'ISSUED', 'RED_OFFSET', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ApprovalBizScene" AS ENUM ('TENANT_BEFORE_SIGN', 'TENANT_AFTER_SIGN', 'LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN', 'TENANT_CHECKOUT', 'LANDLORD_CHECKOUT', 'DELIVERY_ORDER', 'COUPON_GRANT', 'EARNEST_REFUND', 'EARNEST_REGISTER', 'RESERVE_HOUSING', 'REPAIR_PRE_AUDIT', 'REPAIR_CREDIT_POST');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ApprovalDecision" AS ENUM ('APPROVE', 'REJECT', 'RETURN_FOR_REVISION', 'TRANSFER', 'CANCEL');

-- CreateEnum
CREATE TYPE "IotDeviceType" AS ENUM ('SMART_LOCK', 'ELECTRICITY_METER', 'COLD_WATER_METER', 'HOT_WATER_METER', 'GATEWAY_COLLECTOR', 'GAS_METER');

-- CreateEnum
CREATE TYPE "UtilityPayModel" AS ENUM ('PREPAID', 'POSTPAID');

-- CreateEnum
CREATE TYPE "WorkOrderKind" AS ENUM ('REPAIR', 'CLEANING', 'PATROL');

-- CreateEnum
CREATE TYPE "WorkOrderSource" AS ENUM ('PC', 'APP', 'WECHAT_TENANT', 'SYSTEM_AUTO');

-- CreateEnum
CREATE TYPE "WorkOrderStatus" AS ENUM ('SUBMITTED', 'PRE_AUDIT_PENDING', 'DISPATCHED', 'IN_PROGRESS', 'COMPLETED_WAIT_CONFIRM', 'POSTED_TO_FINANCE', 'CLOSED_ARCHIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WorkOrderResponsibility" AS ENUM ('COMPANY', 'TENANT', 'LANDLORD', 'THIRD_PARTY');

-- CreateEnum
CREATE TYPE "CreditPostStatus" AS ENUM ('UNPOSTED', 'PENDING_POST', 'POSTED', 'WAIVED');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'PUBLISHED', 'DEAD_LETTER');

-- CreateEnum
CREATE TYPE "ReadSyncStatus" AS ENUM ('SYNCED', 'PENDING_SYNC', 'FAILED');

-- CreateTable
CREATE TABLE "companies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_code" VARCHAR(64) NOT NULL,
    "company_name" VARCHAR(200) NOT NULL,
    "abbreviation" VARCHAR(80),
    "logo_url" VARCHAR(500),
    "status" "CompanyStatus" NOT NULL DEFAULT 'ACTIVE',
    "use_start_at" TIMESTAMPTZ(6) NOT NULL,
    "use_end_at" TIMESTAMPTZ(6) NOT NULL,
    "currency_code" VARCHAR(12) NOT NULL DEFAULT 'CNY',
    "map_provider" VARCHAR(24) NOT NULL DEFAULT 'BAIDU',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_feature_flags" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "flag_key" VARCHAR(120) NOT NULL,
    "flag_value" VARCHAR(255) NOT NULL,
    "value_type" VARCHAR(24) NOT NULL DEFAULT 'STRING',
    "description" VARCHAR(255),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_feature_flags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_quota_ledgers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "quota_type" "QuotaType" NOT NULL,
    "total_purchased" INTEGER NOT NULL DEFAULT 0,
    "used_amount" INTEGER NOT NULL DEFAULT 0,
    "reserved_amount" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_quota_ledgers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_quota_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "ledger_id" UUID NOT NULL,
    "quota_type" "QuotaType" NOT NULL,
    "delta" INTEGER NOT NULL,
    "balance_after" INTEGER NOT NULL,
    "biz_ref_type" VARCHAR(64) NOT NULL,
    "biz_ref_id" UUID,
    "operator_member_id" UUID,
    "remark" VARCHAR(255),
    "idempotency_key" VARCHAR(128),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_quota_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "username" VARCHAR(64) NOT NULL,
    "phone_encrypted" VARCHAR(512) NOT NULL,
    "phone_hash" CHAR(64) NOT NULL,
    "phone_masked" VARCHAR(32) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "real_name" VARCHAR(80) NOT NULL,
    "id_card_encrypted" VARCHAR(512),
    "id_card_hash" CHAR(64),
    "avatar_url" VARCHAR(500),
    "is_platform_admin" BOOLEAN NOT NULL DEFAULT false,
    "status" "UserAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "failed_login_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "last_login_at" TIMESTAMPTZ(6),
    "last_login_ip" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "current_company_id" UUID,
    "token_hash" CHAR(64) NOT NULL,
    "terminal_mode" VARCHAR(24) NOT NULL DEFAULT 'PC',
    "ip_address" VARCHAR(64),
    "user_agent" VARCHAR(500),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_permission_catalog" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "parent_id" UUID,
    "module_code" VARCHAR(64) NOT NULL,
    "auth_code" VARCHAR(128) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "oper_type" "PermissionOperType" NOT NULL,
    "route_path" VARCHAR(255),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_permission_catalog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_cities" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "city_code" VARCHAR(32) NOT NULL,
    "city_name" VARCHAR(64) NOT NULL,
    "province_name" VARCHAR(64),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_cities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_fronts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "city_id" UUID NOT NULL,
    "store_code" VARCHAR(64) NOT NULL,
    "store_name" VARCHAR(120) NOT NULL,
    "grouping_mode" INTEGER NOT NULL DEFAULT 0,
    "is_headquarters" BOOLEAN NOT NULL DEFAULT false,
    "store_manager_member_id" UUID,
    "default_group_id" UUID,
    "house_code_prefix" VARCHAR(24),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_fronts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "parent_group_id" UUID,
    "group_name" VARCHAR(120) NOT NULL,
    "leader_member_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_departments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "parent_id" UUID,
    "dept_name" VARCHAR(120) NOT NULL,
    "manager_member_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "org_departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "position_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "role_code" VARCHAR(64) NOT NULL,
    "role_name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(255),
    "is_super_manager" BOOLEAN NOT NULL DEFAULT false,
    "data_range" "DataRangeScope" NOT NULL DEFAULT 'STORE',
    "view_housing_data_mode" INTEGER NOT NULL DEFAULT 1,
    "field_masking_config" JSONB NOT NULL DEFAULT '{}',
    "core_permissions" JSONB NOT NULL DEFAULT '{}',
    "updated_by_name" VARCHAR(80),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "position_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "position_permissions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "position_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,
    "auth_code" VARCHAR(128) NOT NULL,
    "granted_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "position_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visible_range_policies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "position_id" UUID NOT NULL,
    "view_refine_data_mode" INTEGER NOT NULL DEFAULT 1,
    "primary_scope_mode" VARCHAR(24) NOT NULL DEFAULT 'ALL',
    "can_see_city_ids" JSONB NOT NULL DEFAULT '[]',
    "can_see_store_ids" JSONB NOT NULL DEFAULT '[]',
    "can_see_store_group_ids" JSONB NOT NULL DEFAULT '[]',
    "can_see_other_deposit_status" BOOLEAN NOT NULL DEFAULT false,
    "can_see_other_treat_checkout" BOOLEAN NOT NULL DEFAULT false,
    "can_see_other_treat_barter" BOOLEAN NOT NULL DEFAULT false,
    "can_see_other_treat_sublease" BOOLEAN NOT NULL DEFAULT false,
    "can_see_room_is_freeze" BOOLEAN NOT NULL DEFAULT false,
    "other_store_city_ids" JSONB NOT NULL DEFAULT '[]',
    "other_store_ids" JSONB NOT NULL DEFAULT '[]',
    "other_store_group_ids" JSONB NOT NULL DEFAULT '[]',
    "other_store_not_rented" BOOLEAN NOT NULL DEFAULT false,
    "other_store_oneself_deposit_status" BOOLEAN NOT NULL DEFAULT false,
    "other_store_oneself_already_rented" BOOLEAN NOT NULL DEFAULT false,
    "other_store_oneself_already_received" BOOLEAN NOT NULL DEFAULT false,
    "other_store_other_treat_checkout" BOOLEAN NOT NULL DEFAULT false,
    "other_store_other_treat_barter" BOOLEAN NOT NULL DEFAULT false,
    "other_store_other_treat_sublease" BOOLEAN NOT NULL DEFAULT false,
    "other_store_room_is_freeze" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visible_range_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "group_id" UUID,
    "department_id" UUID,
    "position_id" UUID NOT NULL,
    "user_number" VARCHAR(64) NOT NULL,
    "display_name" VARCHAR(80) NOT NULL,
    "info_card_no" VARCHAR(64),
    "employment_status" "EmploymentStatus" NOT NULL DEFAULT 'ACTIVE',
    "is_disabled" BOOLEAN NOT NULL DEFAULT false,
    "pending_assign" BOOLEAN NOT NULL DEFAULT false,
    "app_login_enabled" BOOLEAN NOT NULL DEFAULT true,
    "auto_lock_days" INTEGER NOT NULL DEFAULT 0,
    "last_pc_login_at" TIMESTAMPTZ(6),
    "last_app_login_at" TIMESTAMPTZ(6),
    "last_login_ip" VARCHAR(64),
    "is_regular_worker" BOOLEAN NOT NULL DEFAULT true,
    "hire_date" DATE,
    "regular_date" DATE,
    "leave_date" DATE,
    "leave_reason" VARCHAR(255),
    "working_years" DECIMAL(5,2),
    "base_salary" DECIMAL(14,2),
    "probation_salary" DECIMAL(14,2),
    "education_level" VARCHAR(32),
    "referrer_member_id" UUID,
    "data_integrity_pct" INTEGER NOT NULL DEFAULT 100,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sys_dictionary_categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "category_code" VARCHAR(64) NOT NULL,
    "category_name" VARCHAR(80) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sys_dictionary_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sys_dictionary_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "dict_code" VARCHAR(64) NOT NULL,
    "item_key" VARCHAR(80) NOT NULL,
    "item_label" VARCHAR(120) NOT NULL,
    "parent_item_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sys_dictionary_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_contract_subjects" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "subject_name" VARCHAR(200) NOT NULL,
    "credit_code_encrypted" VARCHAR(512),
    "credit_code_hash" CHAR(64),
    "legal_person_name" VARCHAR(80),
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_contract_subjects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_rule_configs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "scope_type" "ConfigScopeType" NOT NULL,
    "scope_id" UUID NOT NULL,
    "rule_domain" "RuleDomain" NOT NULL,
    "business_type" "BusinessType",
    "rule_key" VARCHAR(80) NOT NULL,
    "rule_payload" JSONB NOT NULL DEFAULT '{}',
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_rule_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_view_preferences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "view_code" VARCHAR(64) NOT NULL,
    "scope" "ViewScope" NOT NULL DEFAULT 'PERSONAL',
    "member_id" UUID,
    "view_name" VARCHAR(100) NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "row_height" VARCHAR(16) NOT NULL DEFAULT 'DEFAULT',
    "filter_config" JSONB NOT NULL DEFAULT '{}',
    "column_config" JSONB NOT NULL DEFAULT '[]',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_view_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "property_communities" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "city_id" UUID NOT NULL,
    "area_code" VARCHAR(32),
    "area_name" VARCHAR(80),
    "community_name" VARCHAR(160) NOT NULL,
    "address" VARCHAR(255) NOT NULL,
    "latitude" DECIMAL(10,7),
    "longitude" DECIMAL(10,7),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "property_communities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "housings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "group_id" UUID,
    "community_id" UUID NOT NULL,
    "business_type" "BusinessType" NOT NULL,
    "house_code" VARCHAR(64) NOT NULL,
    "building" VARCHAR(40),
    "unit_name" VARCHAR(40),
    "door_number" VARCHAR(40) NOT NULL,
    "huxing" VARCHAR(64),
    "bedroom_count" INTEGER NOT NULL DEFAULT 1,
    "living_room_count" INTEGER NOT NULL DEFAULT 1,
    "kitchen_count" INTEGER NOT NULL DEFAULT 1,
    "bathroom_count" INTEGER NOT NULL DEFAULT 1,
    "total_area_sqm" DECIMAL(10,2),
    "decoration_state_code" VARCHAR(64),
    "owner_floor_price" DECIMAL(14,2),
    "salesman_member_id" UUID,
    "helper_member_id" UUID,
    "butler_member_id" UUID,
    "creator_member_id" UUID,
    "trust_type" VARCHAR(32) NOT NULL DEFAULT 'LEASED_FROM_LANDLORD',
    "total_floor" INTEGER,
    "floor_number" INTEGER,
    "has_elevator" BOOLEAN NOT NULL DEFAULT false,
    "housing_type" VARCHAR(64),
    "landlord_nature" VARCHAR(16) NOT NULL DEFAULT 'PERSONAL',
    "landlord_name" VARCHAR(120),
    "landlord_card_type" VARCHAR(32) DEFAULT 'ID_CARD',
    "landlord_id_card_encrypted" VARCHAR(512),
    "landlord_id_card_hash" CHAR(64),
    "landlord_id_card_masked" VARCHAR(32),
    "landlord_contact_type" VARCHAR(16) NOT NULL DEFAULT 'MOBILE',
    "landlord_phone_encrypted" VARCHAR(512),
    "landlord_phone_hash" CHAR(64),
    "landlord_phone_masked" VARCHAR(32),
    "enterprise_name" VARCHAR(200),
    "enterprise_license_encrypted" VARCHAR(512),
    "enterprise_license_hash" CHAR(64),
    "enterprise_legal_person_name" VARCHAR(80),
    "enterprise_legal_person_card_type" VARCHAR(32),
    "enterprise_legal_person_id_encrypted" VARCHAR(512),
    "enterprise_operator_name" VARCHAR(80),
    "enterprise_operator_card_type" VARCHAR(32),
    "enterprise_operator_id_encrypted" VARCHAR(512),
    "payee_name" VARCHAR(120),
    "payee_bank_account_encrypted" VARCHAR(512),
    "payee_bank_account_masked" VARCHAR(32),
    "payee_bank_name" VARCHAR(120),
    "channel_dic_id" VARCHAR(64),
    "property_ownership_meta" JSONB NOT NULL DEFAULT '{}',
    "delivery_card_numbers" JSONB NOT NULL DEFAULT '{}',
    "delivery_meter_readings" JSONB NOT NULL DEFAULT '{}',
    "room_types_config" JSONB NOT NULL DEFAULT '[]',
    "project_description" TEXT,
    "landlord_remark" VARCHAR(1500),
    "internal_remark" VARCHAR(1500),
    "attachment_urls" JSONB NOT NULL DEFAULT '[]',
    "takeover_audit_status" "AuditGateStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
    "filing_status_code" VARCHAR(32),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "housings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rooms" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "housing_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "group_id" UUID,
    "business_type" "BusinessType" NOT NULL,
    "house_code" VARCHAR(64) NOT NULL,
    "room_number" VARCHAR(32) NOT NULL,
    "child_room_number" VARCHAR(32),
    "room_type_name" VARCHAR(64),
    "floor_number" INTEGER,
    "inside_area_sqm" DECIMAL(10,2),
    "orientation" VARCHAR(32),
    "has_private_bath" BOOLEAN NOT NULL DEFAULT false,
    "has_balcony" BOOLEAN NOT NULL DEFAULT false,
    "has_air_conditioner" BOOLEAN NOT NULL DEFAULT false,
    "house_tags" JSONB NOT NULL DEFAULT '[]',
    "lease_state" "RoomLeaseState" NOT NULL DEFAULT 'VACANT',
    "is_dirty" BOOLEAN NOT NULL DEFAULT false,
    "is_configuring" BOOLEAN NOT NULL DEFAULT false,
    "is_frozen" BOOLEAN NOT NULL DEFAULT false,
    "treat_checkout" BOOLEAN NOT NULL DEFAULT false,
    "treat_sublease" BOOLEAN NOT NULL DEFAULT false,
    "treat_barter" BOOLEAN NOT NULL DEFAULT false,
    "treat_renewal" BOOLEAN NOT NULL DEFAULT false,
    "pricing_amount" DECIMAL(14,2) NOT NULL,
    "low_price_amount" DECIMAL(14,2),
    "owner_floor_price" DECIMAL(14,2),
    "active_contract_id" UUID,
    "salesman_member_id" UUID,
    "helper_member_id" UUID,
    "butler_member_id" UUID,
    "room_butler_member_id" UUID,
    "creator_member_id" UUID,
    "vacant_days" INTEGER NOT NULL DEFAULT 0,
    "cumulative_vacant_days" INTEGER NOT NULL DEFAULT 0,
    "burn_house_flag" BOOLEAN NOT NULL DEFAULT false,
    "weg_arrears_days" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "room_delivery_assets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "item_code" VARCHAR(64) NOT NULL,
    "item_name" VARCHAR(120) NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_value" DECIMAL(14,2),
    "condition" VARCHAR(32) NOT NULL DEFAULT 'GOOD',
    "is_verified" BOOLEAN NOT NULL DEFAULT true,
    "remark" VARCHAR(255),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_delivery_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reserve_housings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "group_id" UUID,
    "business_type" "BusinessType" NOT NULL,
    "plate_type" VARCHAR(16) NOT NULL DEFAULT 'PRIVATE',
    "audit_status" "AuditGateStatus" NOT NULL DEFAULT 'PENDING',
    "property_address" VARCHAR(255) NOT NULL,
    "owner_surname" VARCHAR(64),
    "owner_phone_encrypted" VARCHAR(512),
    "owner_phone_masked" VARCHAR(32),
    "source_channel_code" VARCHAR(64),
    "renovation_state" VARCHAR(64),
    "expected_price" DECIMAL(14,2),
    "salesman_member_id" UUID,
    "follower_member_id" UUID,
    "follow_up_at" TIMESTAMPTZ(6),
    "follow_up_logs" JSONB NOT NULL DEFAULT '[]',
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reserve_housings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reserve_customers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "group_id" UUID,
    "client_surname" VARCHAR(64) NOT NULL,
    "salutation" VARCHAR(24),
    "phone_encrypted" VARCHAR(512),
    "phone_hash" CHAR(64),
    "phone_masked" VARCHAR(32),
    "seek_rent_address" VARCHAR(255),
    "business_type" "BusinessType",
    "demand_type_code" VARCHAR(64),
    "purpose_code" VARCHAR(64),
    "source_channel_code" VARCHAR(64),
    "min_area" DECIMAL(10,2),
    "max_area" DECIMAL(10,2),
    "min_money" DECIMAL(14,2),
    "max_money" DECIMAL(14,2),
    "urgency_level" VARCHAR(32),
    "client_state" VARCHAR(32) NOT NULL DEFAULT 'FOLLOWING',
    "public_or_private" INTEGER NOT NULL DEFAULT 1,
    "salesman_member_id" UUID,
    "follower_member_id" UUID,
    "follow_up_at" TIMESTAMPTZ(6),
    "follow_up_logs" JSONB NOT NULL DEFAULT '[]',
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reserve_customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "viewing_appointments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "agent_member_id" UUID,
    "visitor_name" VARCHAR(80) NOT NULL,
    "visitor_phone_masked" VARCHAR(32) NOT NULL,
    "looking_time" TIMESTAMPTZ(6) NOT NULL,
    "time_slot" VARCHAR(32),
    "allow_direct_enter" BOOLEAN NOT NULL DEFAULT false,
    "channel_source" VARCHAR(64),
    "result_code" VARCHAR(64),
    "result_remark" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "viewing_appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "legal_subject_id" UUID,
    "template_name" VARCHAR(160) NOT NULL,
    "business_type" "BusinessType" NOT NULL,
    "rent_type" "RentType" NOT NULL,
    "contract_type" "ContractType" NOT NULL,
    "house_type_code" VARCHAR(64),
    "subject_count" INTEGER NOT NULL DEFAULT 2,
    "trust_type" INTEGER,
    "template_content_html" TEXT,
    "signer_positions_json" JSONB NOT NULL DEFAULT '[]',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contract_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ca_signature_channels" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "legal_subject_id" UUID NOT NULL,
    "provider_code" "SignChannelProvider" NOT NULL,
    "external_account_id" VARCHAR(128),
    "seal_type" VARCHAR(64),
    "seal_url" VARCHAR(500),
    "enterprise_status" VARCHAR(32) NOT NULL DEFAULT 'UNVERIFIED',
    "applicable_store_ids" JSONB NOT NULL DEFAULT '[]',
    "no_ca_sign_enabled" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ca_signature_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enterprise_contracts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "contract_no" VARCHAR(64) NOT NULL,
    "enterprise_name" VARCHAR(200) NOT NULL,
    "bundle_count" INTEGER NOT NULL DEFAULT 1,
    "rent_price_per_period" DECIMAL(14,2) NOT NULL,
    "deposit_money" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "deposit_method_code" VARCHAR(64),
    "payment_method_code" VARCHAR(64),
    "contract_start" DATE NOT NULL,
    "contract_end" DATE NOT NULL,
    "signed_at" TIMESTAMPTZ(6),
    "customer_state" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "contact_name" VARCHAR(80) NOT NULL,
    "contact_phone_encrypted" VARCHAR(512),
    "contact_phone_masked" VARCHAR(32),
    "store_id" UUID,
    "salesman_member_id" UUID,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enterprise_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_treaties" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "contract_no" VARCHAR(64) NOT NULL,
    "rent_type" "RentType" NOT NULL,
    "business_type" "BusinessType" NOT NULL,
    "contract_type" "ContractType" NOT NULL,
    "contract_nature" "ContractNature" NOT NULL DEFAULT 'NEW_SIGN',
    "store_id" UUID NOT NULL,
    "housing_id" UUID NOT NULL,
    "room_id" UUID,
    "enterprise_contract_id" UUID,
    "template_id" UUID,
    "legal_subject_id" UUID,
    "ca_channel_id" UUID,
    "external_envelope_id" VARCHAR(128),
    "sign_status" "ContractSignStatus" NOT NULL DEFAULT 'PENDING_SIGN',
    "contract_status" "ContractStatus" NOT NULL DEFAULT 'DRAFT',
    "before_audit_status" "AuditGateStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
    "after_audit_status" "AuditGateStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
    "property_address_snapshot" VARCHAR(255) NOT NULL,
    "house_code_snapshot" VARCHAR(64) NOT NULL,
    "room_number_snapshot" VARCHAR(32),
    "counterparty_name_snapshot" VARCHAR(120) NOT NULL,
    "counterparty_phone_encrypted" VARCHAR(512) NOT NULL,
    "counterparty_phone_hash" CHAR(64) NOT NULL,
    "counterparty_phone_masked" VARCHAR(32) NOT NULL,
    "counterparty_id_type" VARCHAR(32) NOT NULL DEFAULT 'ID_CARD',
    "counterparty_id_encrypted" VARCHAR(512),
    "counterparty_id_hash" CHAR(64),
    "contract_start" DATE NOT NULL,
    "contract_end" DATE NOT NULL,
    "lease_start" DATE,
    "lease_end" DATE,
    "signed_at" TIMESTAMPTZ(6),
    "checkout_at" TIMESTAMPTZ(6),
    "checkout_type_code" VARCHAR(64),
    "rent_price" DECIMAL(14,2) NOT NULL,
    "deposit_money" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "payment_method_code" VARCHAR(64),
    "free_rent_days" INTEGER NOT NULL DEFAULT 0,
    "non_rental_period_status" VARCHAR(32),
    "other_expenses_snapshot" JSONB NOT NULL DEFAULT '[]',
    "withdraw_terms_snapshot" JSONB NOT NULL DEFAULT '[]',
    "refund_account_snapshot" JSONB,
    "is_frozen" BOOLEAN NOT NULL DEFAULT false,
    "is_renewed" BOOLEAN NOT NULL DEFAULT false,
    "renewed_from_contract_id" UUID,
    "declared_status" VARCHAR(32),
    "paper_files_json" JSONB NOT NULL DEFAULT '[]',
    "contract_extras_json" JSONB NOT NULL DEFAULT '{}',
    "salesman_member_id" UUID,
    "helper_member_id" UUID,
    "housekeeper_member_id" UUID,
    "creator_member_id" UUID,
    "counterparty_nature" VARCHAR(16) NOT NULL DEFAULT 'PERSONAL',
    "legal_person_name" VARCHAR(80),
    "legal_person_id_type" VARCHAR(32),
    "legal_person_id_encrypted" VARCHAR(512),
    "legal_person_id_masked" VARCHAR(32),
    "operator_name" VARCHAR(80),
    "operator_id_type" VARCHAR(32),
    "operator_id_encrypted" VARCHAR(512),
    "operator_id_masked" VARCHAR(32),
    "id_address" VARCHAR(255),
    "other_phone_encrypted" VARCHAR(512),
    "other_phone_masked" VARCHAR(32),
    "payee_name" VARCHAR(120),
    "payee_bank_account_encrypted" VARCHAR(512),
    "payee_bank_account_masked" VARCHAR(32),
    "payee_bank_name" VARCHAR(120),
    "channel_dic_id" VARCHAR(64),
    "use_type" VARCHAR(32),
    "price_unit" VARCHAR(24) NOT NULL DEFAULT 'PER_MONTH',
    "give_days" INTEGER NOT NULL DEFAULT 0,
    "advance_type" VARCHAR(16) NOT NULL DEFAULT 'ADVANCE',
    "advance_days" INTEGER NOT NULL DEFAULT 5,
    "fixed_day" INTEGER,
    "free_rent_type" INTEGER NOT NULL DEFAULT 0,
    "free_rent_config" JSONB NOT NULL DEFAULT '{}',
    "escalation_type" INTEGER NOT NULL DEFAULT 0,
    "escalation_config" JSONB NOT NULL DEFAULT '{}',
    "irregular_pay_config" JSONB NOT NULL DEFAULT '[]',
    "repair_plan_type" INTEGER,
    "repair_plan_days" INTEGER,
    "repair_plan_amount" DECIMAL(14,2),
    "other_deposits" JSONB NOT NULL DEFAULT '[]',
    "other_info_data" JSONB NOT NULL DEFAULT '[]',
    "internal_remark" VARCHAR(1500),
    "attachment_urls" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contract_treaties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_rent_stages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "pay_count" INTEGER NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "free_rent_days" INTEGER NOT NULL DEFAULT 0,
    "stage_amount" DECIMAL(14,2) NOT NULL,
    "generated_bill_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contract_rent_stages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_blacklists" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "person_name" VARCHAR(80) NOT NULL,
    "phone_encrypted" VARCHAR(512),
    "phone_hash" CHAR(64),
    "phone_masked" VARCHAR(32),
    "id_type" VARCHAR(32) NOT NULL DEFAULT 'ID_CARD',
    "id_no_encrypted" VARCHAR(512),
    "id_no_hash" CHAR(64),
    "gender" VARCHAR(16),
    "reason" VARCHAR(500) NOT NULL,
    "created_by_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_blacklists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_subjects" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "parent_id" UUID,
    "level" INTEGER NOT NULL DEFAULT 1,
    "group_code" VARCHAR(32) NOT NULL,
    "subject_code" VARCHAR(64) NOT NULL,
    "subject_name" VARCHAR(120) NOT NULL,
    "trade_direction" "TradeDirection",
    "is_system_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_subjects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_merchant_wallets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "legal_subject_id" UUID NOT NULL,
    "wallet_name" VARCHAR(120) NOT NULL,
    "mother_merchant_no" VARCHAR(64),
    "son_merchant_no" VARCHAR(64),
    "wechat_auth_status" VARCHAR(32) NOT NULL DEFAULT 'UNBOUND',
    "alipay_auth_status" VARCHAR(32) NOT NULL DEFAULT 'UNBOUND',
    "is_credit_enabled" BOOLEAN NOT NULL DEFAULT false,
    "is_ledger_enabled" BOOLEAN NOT NULL DEFAULT false,
    "channel_fee_rate" DECIMAL(8,4) NOT NULL DEFAULT 0,
    "able_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "freeze_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "settling_able_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "settling_freeze_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "applicable_store_ids" JSONB NOT NULL DEFAULT '[]',
    "encrypted_credentials" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_merchant_wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_bills" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "bill_code" VARCHAR(64) NOT NULL,
    "store_id" UUID NOT NULL,
    "housing_id" UUID,
    "room_id" UUID,
    "contract_id" UUID,
    "work_order_id" UUID,
    "source_type" "BillSourceType" NOT NULL,
    "trade_direction" "TradeDirection" NOT NULL,
    "counterparty_type" VARCHAR(32) NOT NULL,
    "counterparty_name" VARCHAR(120) NOT NULL,
    "property_address_snapshot" VARCHAR(255),
    "house_code_snapshot" VARCHAR(64),
    "bill_term" VARCHAR(32),
    "bill_period_start" DATE,
    "bill_period_end" DATE,
    "trade_date" DATE NOT NULL,
    "receivable_amount" DECIMAL(14,2) NOT NULL,
    "real_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "debt_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "late_fee_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "service_fee_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "bill_status" "BillStatus" NOT NULL DEFAULT 'PENDING',
    "flow_audit_status" "FlowAuditStageStatus" NOT NULL DEFAULT 'PENDING',
    "is_overdue" BOOLEAN NOT NULL DEFAULT false,
    "overdue_days" INTEGER NOT NULL DEFAULT 0,
    "is_bad_debt" BOOLEAN NOT NULL DEFAULT false,
    "bad_debt_remark" VARCHAR(255),
    "is_frozen" BOOLEAN NOT NULL DEFAULT false,
    "is_invalid" BOOLEAN NOT NULL DEFAULT false,
    "refund_account_snapshot" JSONB,
    "evidence_pictures" JSONB NOT NULL DEFAULT '[]',
    "profits_split_json" JSONB NOT NULL DEFAULT '[]',
    "merits_split_json" JSONB NOT NULL DEFAULT '[]',
    "salesman_member_id" UUID,
    "helper_member_id" UUID,
    "butler_member_id" UUID,
    "sync_status" "ReadSyncStatus" NOT NULL DEFAULT 'PENDING_SYNC',
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_bill_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "bill_item_code" VARCHAR(64) NOT NULL,
    "fee_subject_id" UUID NOT NULL,
    "level1_code" VARCHAR(32) NOT NULL,
    "level2_code" VARCHAR(64) NOT NULL,
    "level3_code" VARCHAR(64),
    "trade_direction" "TradeDirection" NOT NULL,
    "item_trade_date" DATE NOT NULL,
    "period_start" DATE,
    "period_end" DATE,
    "amount" DECIMAL(14,2) NOT NULL,
    "real_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "coupon_money" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "earnest_money" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "arrears_carry_money" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "discount_money" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "rent_free_money" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "unfinance_money" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "late_money" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "reduction_late_money" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cost_bearing_party" "CostBearingParty" NOT NULL DEFAULT 'TENANT',
    "remark" VARCHAR(255),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_bill_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_flow_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "serial_number" VARCHAR(64) NOT NULL,
    "out_trade_no" VARCHAR(128),
    "wallet_id" UUID,
    "store_id" UUID NOT NULL,
    "trade_direction" "TradeDirection" NOT NULL,
    "payment_method_code" VARCHAR(64) NOT NULL,
    "nature_code" VARCHAR(32) NOT NULL DEFAULT 'NORMAL',
    "trade_amount" DECIMAL(14,2) NOT NULL,
    "late_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "company_service_fee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "tenant_service_fee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "payee_service_fee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "coupon_applied" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "earnest_applied" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "audit_status" "FlowAuditStageStatus" NOT NULL DEFAULT 'PENDING',
    "auditor_member_id" UUID,
    "audited_at" TIMESTAMPTZ(6),
    "review_status" "FlowAuditStageStatus" NOT NULL DEFAULT 'PENDING',
    "reviewer_member_id" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "cashier_status" "FlowAuditStageStatus" NOT NULL DEFAULT 'PENDING',
    "cashier_member_id" UUID,
    "cashier_confirmed_at" TIMESTAMPTZ(6),
    "final_audit_status" "FlowAuditStageStatus" NOT NULL DEFAULT 'PENDING',
    "final_auditor_member_id" UUID,
    "final_audited_at" TIMESTAMPTZ(6),
    "ledger_status" "LedgerStatus" NOT NULL DEFAULT 'NONE',
    "is_reversed" BOOLEAN NOT NULL DEFAULT false,
    "reversed_from_flow_id" UUID,
    "reverse_reason" VARCHAR(255),
    "remark" VARCHAR(255),
    "idempotency_key" VARCHAR(128),
    "transaction_at" TIMESTAMPTZ(6) NOT NULL,
    "sync_status" "ReadSyncStatus" NOT NULL DEFAULT 'PENDING_SYNC',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_flow_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_flow_allocations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "flow_id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "bill_item_id" UUID NOT NULL,
    "allocated_amount" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_flow_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entrust_payout_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "finance_flow_id" UUID NOT NULL,
    "wallet_id" UUID NOT NULL,
    "legal_subject_id" UUID,
    "store_id" UUID NOT NULL,
    "order_no" VARCHAR(64) NOT NULL,
    "batch_no" VARCHAR(64),
    "public_tag" "PayoutPublicTag" NOT NULL DEFAULT 'PRIVATE_PERSON',
    "should_amount" DECIMAL(14,2) NOT NULL,
    "platform_fee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "channel_fee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "final_net_amount" DECIMAL(14,2) NOT NULL,
    "payee_name" VARCHAR(120) NOT NULL,
    "bank_account_encrypted" VARCHAR(512) NOT NULL,
    "bank_account_masked" VARCHAR(32) NOT NULL,
    "bank_name" VARCHAR(120) NOT NULL,
    "order_status" "PayoutOrderStatus" NOT NULL DEFAULT 'QUEUED',
    "channel_ret_msg" VARCHAR(255),
    "actual_paid_at" TIMESTAMPTZ(6),
    "idempotency_key" VARCHAR(128),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entrust_payout_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "bill_id" UUID,
    "legal_subject_id" UUID,
    "invoice_no" VARCHAR(64),
    "invoice_type" VARCHAR(32) NOT NULL,
    "business_type" "BusinessType",
    "buyer_title" VARCHAR(200) NOT NULL,
    "buyer_tax_no" VARCHAR(64) NOT NULL,
    "invoice_amount" DECIMAL(14,2) NOT NULL,
    "applicant_member_id" UUID,
    "invoice_status" "InvoiceStatus" NOT NULL DEFAULT 'APPLIED',
    "issued_at" TIMESTAMPTZ(6),
    "pdf_url" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_instances" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "approval_no" VARCHAR(64) NOT NULL,
    "biz_scene" "ApprovalBizScene" NOT NULL,
    "biz_entity_type" VARCHAR(64) NOT NULL,
    "biz_entity_id" UUID NOT NULL,
    "required_auth_code" VARCHAR(128) NOT NULL,
    "store_id" UUID,
    "applicant_member_id" UUID NOT NULL,
    "current_step_no" INTEGER NOT NULL DEFAULT 1,
    "audit_status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "payload_snapshot" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_instances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_step_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "step_no" INTEGER NOT NULL,
    "actor_member_id" UUID NOT NULL,
    "decision" "ApprovalDecision" NOT NULL,
    "comment" VARCHAR(500),
    "decided_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_step_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_iot_brands" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "brand_no" VARCHAR(32) NOT NULL,
    "brand_name" VARCHAR(120) NOT NULL,
    "adapter_key" VARCHAR(64) NOT NULL,
    "supported_device_types" JSONB NOT NULL DEFAULT '[]',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_iot_brands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "iot_vendor_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "brand_no" VARCHAR(32) NOT NULL,
    "account_alias" VARCHAR(120) NOT NULL,
    "encrypted_credentials" TEXT NOT NULL,
    "applicable_store_ids" JSONB NOT NULL DEFAULT '[]',
    "auth_status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iot_vendor_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "smart_devices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "vendor_account_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "store_id" UUID,
    "housing_id" UUID,
    "room_id" UUID,
    "public_area_code" VARCHAR(64),
    "device_type" "IotDeviceType" NOT NULL,
    "brand_no" VARCHAR(32) NOT NULL,
    "device_serial_no" VARCHAR(128) NOT NULL,
    "device_name" VARCHAR(120),
    "online_state" INTEGER NOT NULL DEFAULT 1,
    "relay_state" INTEGER,
    "battery_pct" INTEGER,
    "low_battery_flag" BOOLEAN NOT NULL DEFAULT false,
    "pay_model" "UtilityPayModel",
    "unit_price" DECIMAL(14,4),
    "surplus_quantity" DECIMAL(14,4),
    "unpaid_quantity" DECIMAL(14,4),
    "auto_authorize_flag" BOOLEAN NOT NULL DEFAULT true,
    "abnormal_code" VARCHAR(64),
    "abnormal_message" VARCHAR(255),
    "abnormal_notify_roles" JSONB NOT NULL DEFAULT '["BUTLER"]',
    "butler_member_id" UUID,
    "last_synced_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "smart_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lock_password_auths" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "out_password_id" VARCHAR(128),
    "holder_name" VARCHAR(80) NOT NULL,
    "auth_mode" INTEGER NOT NULL,
    "password_type" INTEGER NOT NULL,
    "credential_encrypted" VARCHAR(512),
    "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "auto_frozen" BOOLEAN NOT NULL DEFAULT false,
    "contract_id" UUID,
    "valid_start_at" TIMESTAMPTZ(6) NOT NULL,
    "valid_end_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lock_password_auths_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "utility_rule_configs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "scope_type" "ConfigScopeType" NOT NULL,
    "scope_id" UUID NOT NULL,
    "utility_type" "IotDeviceType" NOT NULL,
    "pay_model" "UtilityPayModel" NOT NULL DEFAULT 'PREPAID',
    "account_mode" VARCHAR(24) NOT NULL DEFAULT 'DEVICE',
    "base_price" DECIMAL(14,4) NOT NULL,
    "surcharge_price" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "hot_water_price" DECIMAL(14,4),
    "peak_valley_config" JSONB,
    "public_share_config" JSONB,
    "lease_start_clear" BOOLEAN NOT NULL DEFAULT true,
    "lease_end_clear" BOOLEAN NOT NULL DEFAULT true,
    "contract_expire_power_off" BOOLEAN NOT NULL DEFAULT false,
    "bill_overdue_power_off" BOOLEAN NOT NULL DEFAULT false,
    "bill_overdue_days" INTEGER NOT NULL DEFAULT 3,
    "control_electric_on_water_debt" BOOLEAN NOT NULL DEFAULT false,
    "low_power_protection_enabled" BOOLEAN NOT NULL DEFAULT true,
    "protection_start_hour" INTEGER NOT NULL DEFAULT 18,
    "protection_end_hour" INTEGER NOT NULL DEFAULT 9,
    "max_power_watts" INTEGER,
    "cut_threshold" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "low_alert_threshold" DECIMAL(14,4) NOT NULL DEFAULT 10,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "utility_rule_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repair_work_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "order_no" VARCHAR(64) NOT NULL,
    "store_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "kind" "WorkOrderKind" NOT NULL DEFAULT 'REPAIR',
    "source" "WorkOrderSource" NOT NULL DEFAULT 'PC',
    "category_code" VARCHAR(64),
    "description" TEXT NOT NULL,
    "media_urls" JSONB NOT NULL DEFAULT '[]',
    "expected_visit_at" TIMESTAMPTZ(6),
    "direct_enter_repair" BOOLEAN NOT NULL DEFAULT false,
    "pre_audit_status" "AuditGateStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
    "order_status" "WorkOrderStatus" NOT NULL DEFAULT 'SUBMITTED',
    "dispatcher_member_id" UUID,
    "assignee_member_id" UUID,
    "confirm_member_id" UUID,
    "butler_member_id" UUID,
    "responsibility" "WorkOrderResponsibility" NOT NULL DEFAULT 'COMPANY',
    "collect_cost" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "parts_cost" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "intersection_done" BOOLEAN NOT NULL DEFAULT false,
    "credit_post_status" "CreditPostStatus" NOT NULL DEFAULT 'UNPOSTED',
    "finance_bill_id" UUID,
    "ai_return_visit_flag" BOOLEAN NOT NULL DEFAULT false,
    "tenant_comment_rating" INTEGER,
    "tenant_comment_text" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "repair_work_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wechat_complains" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "room_id" UUID,
    "complain_kind" VARCHAR(24) NOT NULL DEFAULT 'COMPLAIN',
    "submitter_name" VARCHAR(80) NOT NULL,
    "content" TEXT NOT NULL,
    "is_handled" BOOLEAN NOT NULL DEFAULT false,
    "handler_member_id" UUID,
    "handled_at" TIMESTAMPTZ(6),
    "is_closed" BOOLEAN NOT NULL DEFAULT false,
    "visit_result_text" VARCHAR(500),
    "result_verifier_id" UUID,
    "closed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wechat_complains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_sublease_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "request_type" VARCHAR(24) NOT NULL,
    "expected_date" DATE NOT NULL,
    "reason" VARCHAR(500),
    "refund_account_name" VARCHAR(120),
    "refund_bank_name" VARCHAR(120),
    "refund_branch_name" VARCHAR(160),
    "refund_account_encrypted" VARCHAR(512),
    "refund_account_masked" VARCHAR(32),
    "butler_member_id" UUID,
    "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkout_sublease_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_payroll_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "salary_month" VARCHAR(7) NOT NULL,
    "base_salary" DECIMAL(14,2) NOT NULL,
    "commission_pay" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "deduct_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "insurance_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "net_pay_amount" DECIMAL(14,2) NOT NULL,
    "payout_splits" JSONB NOT NULL DEFAULT '[]',
    "audit_status" "FlowAuditStageStatus" NOT NULL DEFAULT 'PENDING',
    "review_status" "FlowAuditStageStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_payroll_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "financial_audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "entity_type" VARCHAR(64) NOT NULL,
    "entity_id" UUID NOT NULL,
    "action_code" VARCHAR(64) NOT NULL,
    "actor_member_id" UUID,
    "request_id" VARCHAR(64),
    "before_state" JSONB,
    "after_state" JSONB,
    "delta_amount" DECIMAL(14,2),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_todo_alerts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "alert_type" VARCHAR(64) NOT NULL,
    "severity" VARCHAR(16) NOT NULL DEFAULT 'HIGH',
    "entity_type" VARCHAR(64) NOT NULL,
    "entity_id" UUID NOT NULL,
    "summary_text" VARCHAR(500) NOT NULL,
    "amount_involved" DECIMAL(14,2),
    "target_member_id" UUID NOT NULL,
    "is_acknowledged" BOOLEAN NOT NULL DEFAULT false,
    "acknowledged_by_id" UUID,
    "acknowledged_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_todo_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "domain_outbox_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "aggregate_type" VARCHAR(64) NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "event_type" VARCHAR(120) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" VARCHAR(500),
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "domain_outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_attendance_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "work_date" DATE NOT NULL,
    "clock_in_at" TIMESTAMPTZ(6),
    "clock_out_at" TIMESTAMPTZ(6),
    "clock_in_mode" VARCHAR(24) NOT NULL DEFAULT 'APP_GPS',
    "clock_in_location" VARCHAR(200),
    "clock_out_location" VARCHAR(200),
    "status" VARCHAR(24) NOT NULL DEFAULT 'NORMAL',
    "late_minutes" INTEGER NOT NULL DEFAULT 0,
    "work_hours" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "remark" VARCHAR(300),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_attendance_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wechat_landlord_feedbacks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "housing_id" UUID,
    "store_id" UUID,
    "landlord_name" VARCHAR(80) NOT NULL,
    "landlord_phone_masked" VARCHAR(32) NOT NULL,
    "category" VARCHAR(32) NOT NULL DEFAULT 'OTHER',
    "content" TEXT NOT NULL,
    "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    "reply_text" TEXT,
    "handler_member_id" UUID,
    "handled_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wechat_landlord_feedbacks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wechat_house_listings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "listed_price" DECIMAL(14,2) NOT NULL,
    "publish_status" VARCHAR(24) NOT NULL DEFAULT 'PUBLISHED',
    "channels" JSONB NOT NULL DEFAULT '["WECHAT"]',
    "highlights" VARCHAR(300),
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "inquiry_count" INTEGER NOT NULL DEFAULT 0,
    "promo_logs" JSONB NOT NULL DEFAULT '[]',
    "published_at" TIMESTAMPTZ(6),
    "unlisted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wechat_house_listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "iot_meter_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "room_id" UUID,
    "event_type" VARCHAR(32) NOT NULL,
    "quantity_delta" DECIMAL(14,4),
    "reading_after" DECIMAL(14,4),
    "amount_yuan" DECIMAL(14,2),
    "operator_member_id" UUID,
    "operator_name" VARCHAR(80),
    "remark" VARCHAR(300),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iot_meter_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "room_media_assets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "housing_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "media_category" VARCHAR(16) NOT NULL,
    "space_tag" VARCHAR(32) NOT NULL DEFAULT '卧室',
    "file_token" VARCHAR(64) NOT NULL,
    "file_name" VARCHAR(200) NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "file_size_bytes" INTEGER NOT NULL DEFAULT 0,
    "storage_path" VARCHAR(500) NOT NULL,
    "is_cover" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "uploader_member_id" UUID,
    "uploader_name" VARCHAR(80),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_media_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "room_follow_up_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "follow_type" VARCHAR(32) NOT NULL DEFAULT 'GENERAL',
    "content" TEXT NOT NULL,
    "author_member_id" UUID,
    "author_name" VARCHAR(80) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_follow_up_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "room_memo_reminders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "content" TEXT,
    "remind_at" TIMESTAMPTZ(6) NOT NULL,
    "priority" VARCHAR(16) NOT NULL DEFAULT 'NORMAL',
    "is_completed" BOOLEAN NOT NULL DEFAULT false,
    "completed_at" TIMESTAMPTZ(6),
    "creator_member_id" UUID,
    "creator_name" VARCHAR(80) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_memo_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_announcements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "content" TEXT NOT NULL,
    "is_pinned" BOOLEAN NOT NULL DEFAULT false,
    "publisher_member_id" UUID,
    "publisher_name" VARCHAR(80) NOT NULL,
    "published_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_approval_applications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "application_no" VARCHAR(48) NOT NULL,
    "category" VARCHAR(24) NOT NULL,
    "sub_type" VARCHAR(40) NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "reason" TEXT NOT NULL,
    "applicant_member_id" UUID NOT NULL,
    "applicant_name" VARCHAR(80) NOT NULL,
    "store_id" UUID,
    "store_name" VARCHAR(120),
    "leave_category" VARCHAR(24),
    "start_at" TIMESTAMPTZ(6),
    "end_at" TIMESTAMPTZ(6),
    "duration_hours" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "deduct_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "detail_items" JSONB NOT NULL DEFAULT '[]',
    "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    "approver_member_id" UUID,
    "approver_name" VARCHAR(80),
    "cc_member_ids" JSONB NOT NULL DEFAULT '[]',
    "decision_comment" VARCHAR(300),
    "decided_at" TIMESTAMPTZ(6),
    "step_logs" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_approval_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_job_duties" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "position_id" UUID,
    "position_name" VARCHAR(80) NOT NULL,
    "duty_category" VARCHAR(64) NOT NULL,
    "duty_title" VARCHAR(160) NOT NULL,
    "assessment_standard" TEXT NOT NULL,
    "frequency" VARCHAR(32) NOT NULL DEFAULT 'DAILY',
    "reward_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "penalty_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "reward_count" INTEGER NOT NULL DEFAULT 0,
    "penalty_count" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "exec_logs" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_job_duties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_outing_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "member_name" VARCHAR(80) NOT NULL,
    "store_id" UUID,
    "store_name" VARCHAR(120),
    "outing_type" VARCHAR(48) NOT NULL,
    "destination" VARCHAR(200) NOT NULL,
    "purpose" TEXT NOT NULL,
    "related_room_label" VARCHAR(160),
    "depart_at" TIMESTAMPTZ(6) NOT NULL,
    "expected_return_at" TIMESTAMPTZ(6),
    "actual_return_at" TIMESTAMPTZ(6),
    "duration_minutes" INTEGER NOT NULL DEFAULT 0,
    "status" VARCHAR(24) NOT NULL DEFAULT 'OUT',
    "return_remark" VARCHAR(300),
    "approver_name" VARCHAR(80),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_outing_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_warehouses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "warehouse_code" VARCHAR(48) NOT NULL,
    "warehouse_name" VARCHAR(120) NOT NULL,
    "store_id" UUID,
    "store_name" VARCHAR(120),
    "manager_name" VARCHAR(80),
    "address" VARCHAR(240),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_warehouse_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "item_code" VARCHAR(48) NOT NULL,
    "item_name" VARCHAR(160) NOT NULL,
    "goods_type" VARCHAR(64) NOT NULL,
    "goods_source" VARCHAR(64) NOT NULL,
    "spec_model" VARCHAR(120),
    "unit" VARCHAR(24) NOT NULL DEFAULT '件',
    "unit_price" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "current_qty" INTEGER NOT NULL DEFAULT 0,
    "min_alert_qty" INTEGER NOT NULL DEFAULT 5,
    "remark" VARCHAR(300),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_warehouse_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_warehouse_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "target_warehouse_id" UUID,
    "tx_type" VARCHAR(24) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "before_qty" INTEGER NOT NULL,
    "after_qty" INTEGER NOT NULL,
    "unit_price" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "related_room_label" VARCHAR(160),
    "handler_name" VARCHAR(80) NOT NULL,
    "operator_member_id" UUID,
    "operator_name" VARCHAR(80) NOT NULL,
    "remark" VARCHAR(300),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_warehouse_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wechat_announcements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "category" VARCHAR(48) NOT NULL DEFAULT '系统通知',
    "audience" VARCHAR(24) NOT NULL DEFAULT 'ALL',
    "content" TEXT NOT NULL,
    "is_pinned" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(24) NOT NULL DEFAULT 'PUBLISHED',
    "read_count" INTEGER NOT NULL DEFAULT 0,
    "publisher_member_id" UUID,
    "publisher_name" VARCHAR(80) NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wechat_announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wechat_landlord_joins" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "landlord_name" VARCHAR(80) NOT NULL,
    "phone_encrypted" TEXT NOT NULL,
    "phone_masked" VARCHAR(32) NOT NULL,
    "city_name" VARCHAR(64),
    "area_name" VARCHAR(80),
    "community_name" VARCHAR(160) NOT NULL,
    "door_address" VARCHAR(200),
    "layout_text" VARCHAR(64),
    "area_sqm" DECIMAL(8,2),
    "expected_rent" DECIMAL(14,2),
    "join_method" VARCHAR(64) NOT NULL,
    "status" VARCHAR(24) NOT NULL DEFAULT 'NEW',
    "progress_result" VARCHAR(64),
    "store_id" UUID,
    "assignee_member_id" UUID,
    "assignee_name" VARCHAR(80),
    "converted_reserve_housing_id" UUID,
    "remark" TEXT,
    "follow_logs" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wechat_landlord_joins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wechat_satisfaction_reviews" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "room_id" UUID,
    "room_address" VARCHAR(200) NOT NULL,
    "store_id" UUID,
    "store_name" VARCHAR(120),
    "tenant_name" VARCHAR(80) NOT NULL,
    "tenant_phone_masked" VARCHAR(32) NOT NULL,
    "scene_type" VARCHAR(32) NOT NULL,
    "overall_score" INTEGER NOT NULL,
    "response_score" INTEGER NOT NULL DEFAULT 5,
    "attitude_score" INTEGER NOT NULL DEFAULT 5,
    "professional_score" INTEGER NOT NULL DEFAULT 5,
    "tags" JSONB NOT NULL DEFAULT '[]',
    "comment" TEXT NOT NULL,
    "is_low_score" BOOLEAN NOT NULL DEFAULT false,
    "butler_name" VARCHAR(80),
    "follow_status" VARCHAR(24) NOT NULL DEFAULT 'NONE',
    "follow_note" TEXT,
    "follow_by_name" VARCHAR(80),
    "followed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wechat_satisfaction_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_coupon_campaigns" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "store_id" UUID,
    "campaign_code" VARCHAR(40) NOT NULL,
    "campaign_name" VARCHAR(120) NOT NULL,
    "coupon_type" VARCHAR(24) NOT NULL DEFAULT 'CASH',
    "face_value" DECIMAL(14,2) NOT NULL,
    "min_spend_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total_quota" INTEGER NOT NULL,
    "issued_count" INTEGER NOT NULL DEFAULT 0,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "applicable_scope" VARCHAR(24) NOT NULL DEFAULT 'ALL',
    "valid_from" DATE NOT NULL,
    "valid_to" DATE NOT NULL,
    "status" VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
    "approval_required" BOOLEAN NOT NULL DEFAULT false,
    "remark" VARCHAR(500),
    "created_by_name" VARCHAR(80) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketing_coupon_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_coupon_issues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "store_id" UUID,
    "creator_member_id" UUID,
    "coupon_code" VARCHAR(40) NOT NULL,
    "recipient_name" VARCHAR(80) NOT NULL,
    "recipient_phone_encrypted" VARCHAR(512) NOT NULL,
    "recipient_phone_masked" VARCHAR(32) NOT NULL,
    "room_id" UUID,
    "room_address" VARCHAR(200) NOT NULL,
    "face_value" DECIMAL(14,2) NOT NULL,
    "issue_status" VARCHAR(24) NOT NULL DEFAULT 'UNUSED',
    "issued_by_name" VARCHAR(80) NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "used_at" TIMESTAMPTZ(6),
    "used_bill_code" VARCHAR(64),
    "remark" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketing_coupon_issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_promotion_channels" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "channel_code" VARCHAR(32) NOT NULL,
    "channel_name" VARCHAR(80) NOT NULL,
    "account_name" VARCHAR(120),
    "app_key_masked" VARCHAR(128),
    "auth_status" VARCHAR(24) NOT NULL DEFAULT 'UNBOUND',
    "auto_sync_price" BOOLEAN NOT NULL DEFAULT true,
    "auto_off_shelf_when_rented" BOOLEAN NOT NULL DEFAULT true,
    "sync_summary_json" JSONB,
    "last_synced_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketing_promotion_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_promotion_listings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "store_id" UUID,
    "creator_member_id" UUID,
    "room_id" UUID,
    "channel_code" VARCHAR(40) NOT NULL,
    "channel_name" VARCHAR(80) NOT NULL,
    "external_listing_id" VARCHAR(80),
    "title" VARCHAR(160) NOT NULL,
    "room_address" VARCHAR(200) NOT NULL,
    "business_type" VARCHAR(32) NOT NULL DEFAULT 'JOINT',
    "listed_price" DECIMAL(14,2) NOT NULL,
    "publish_status" VARCHAR(24) NOT NULL DEFAULT 'PENDING_AUDIT',
    "audit_remark" VARCHAR(300),
    "views_count" INTEGER NOT NULL DEFAULT 0,
    "inquiries_count" INTEGER NOT NULL DEFAULT 0,
    "published_at" TIMESTAMPTZ(6),
    "last_synced_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketing_promotion_listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_tenant58_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "store_id" UUID,
    "creator_member_id" UUID,
    "order_no" VARCHAR(48) NOT NULL,
    "channel_name" VARCHAR(64) NOT NULL DEFAULT '58租客',
    "room_id" UUID,
    "room_address" VARCHAR(200) NOT NULL,
    "tenant_name" VARCHAR(80) NOT NULL,
    "tenant_phone_encrypted" VARCHAR(512) NOT NULL,
    "tenant_phone_masked" VARCHAR(32) NOT NULL,
    "monthly_rent" DECIMAL(14,2) NOT NULL,
    "lease_months" INTEGER NOT NULL DEFAULT 12,
    "move_in_date" DATE,
    "order_status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    "contract_no" VARCHAR(64),
    "follow_note" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketing_tenant58_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_capital_supervisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "store_id" UUID,
    "creator_member_id" UUID,
    "supervision_no" VARCHAR(48) NOT NULL,
    "city_name" VARCHAR(64) NOT NULL,
    "regulator_name" VARCHAR(120) NOT NULL,
    "bank_name" VARCHAR(120) NOT NULL,
    "escrow_account_masked" VARCHAR(64) NOT NULL,
    "contract_id" UUID,
    "contract_no" VARCHAR(64),
    "room_address" VARCHAR(200) NOT NULL,
    "tenant_name" VARCHAR(80) NOT NULL,
    "supervised_amount" DECIMAL(14,2) NOT NULL,
    "released_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "pending_amount" DECIMAL(14,2) NOT NULL,
    "report_status" VARCHAR(24) NOT NULL DEFAULT 'PENDING_REPORT',
    "reported_at" TIMESTAMPTZ(6),
    "last_receipt_no" VARCHAR(80),
    "remark" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketing_capital_supervisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_service_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "order_no" VARCHAR(48) NOT NULL,
    "order_category" VARCHAR(24) NOT NULL,
    "sku_code" VARCHAR(64) NOT NULL,
    "sku_name" VARCHAR(120) NOT NULL,
    "quota_type" "QuotaType",
    "quota_delta" INTEGER NOT NULL DEFAULT 0,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_price" DECIMAL(14,2) NOT NULL,
    "total_amount" DECIMAL(14,2) NOT NULL,
    "pay_channel" VARCHAR(24) NOT NULL DEFAULT 'ALIPAY',
    "pay_status" VARCHAR(24) NOT NULL DEFAULT 'UNPAID',
    "pay_serial_no" VARCHAR(80),
    "invoice_status" VARCHAR(24) NOT NULL DEFAULT 'NONE',
    "operator_member_id" UUID,
    "operator_name" VARCHAR(80) NOT NULL,
    "paid_at" TIMESTAMPTZ(6),
    "remark" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_service_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_app_subscriptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "app_code" VARCHAR(64) NOT NULL,
    "app_name" VARCHAR(120) NOT NULL,
    "app_category" VARCHAR(64) NOT NULL,
    "provider_name" VARCHAR(80) NOT NULL,
    "pricing_mode" VARCHAR(64) NOT NULL,
    "sub_status" VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMPTZ(6),
    "config_json" JSONB,
    "activated_by_name" VARCHAR(80) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_app_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patrol_rules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "rule_name" VARCHAR(120) NOT NULL,
    "business_type" VARCHAR(24) NOT NULL DEFAULT 'ALL',
    "store_id" UUID,
    "store_name" VARCHAR(120),
    "cycle_type" VARCHAR(24) NOT NULL DEFAULT 'MONTHLY',
    "rule_mode" VARCHAR(32) NOT NULL DEFAULT 'CUSTOM',
    "checklist_items" JSONB NOT NULL DEFAULT '[]',
    "assignee_name" VARCHAR(80) NOT NULL,
    "butler_member_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patrol_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patrol_tasks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "task_no" VARCHAR(48) NOT NULL,
    "rule_id" UUID,
    "housing_id" UUID,
    "room_id" UUID,
    "room_address" VARCHAR(200) NOT NULL,
    "store_id" UUID,
    "store_name" VARCHAR(120),
    "inspector_name" VARCHAR(80) NOT NULL,
    "butler_member_id" UUID,
    "trigger_mode" VARCHAR(16) NOT NULL DEFAULT 'MANUAL',
    "result_status" VARCHAR(24) NOT NULL DEFAULT 'NOT_STARTED',
    "scheduled_date" DATE NOT NULL,
    "completed_at" TIMESTAMPTZ(6),
    "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    "score" INTEGER NOT NULL DEFAULT 100,
    "check_results" JSONB NOT NULL DEFAULT '[]',
    "issue_summary" VARCHAR(500),
    "converted_work_order_id" UUID,
    "remark" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patrol_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "property_verify_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "verify_no" VARCHAR(48) NOT NULL,
    "room_id" UUID,
    "house_code" VARCHAR(64) NOT NULL,
    "room_address" VARCHAR(200) NOT NULL,
    "city_name" VARCHAR(64) NOT NULL,
    "verify_channel" VARCHAR(120) NOT NULL,
    "cert_no" VARCHAR(80),
    "verify_status" VARCHAR(24) NOT NULL DEFAULT 'UNVERIFIED',
    "verify_code" VARCHAR(80),
    "filing_no" VARCHAR(80),
    "verified_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "fail_reason" VARCHAR(300),
    "operator_name" VARCHAR(80) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "property_verify_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hotel_short_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "order_no" VARCHAR(48) NOT NULL,
    "room_id" UUID,
    "room_type_name" VARCHAR(64),
    "room_address" VARCHAR(200) NOT NULL,
    "store_id" UUID,
    "store_name" VARCHAR(120),
    "channel_source" VARCHAR(32) NOT NULL DEFAULT 'DIRECT',
    "guest_name" VARCHAR(80) NOT NULL,
    "guest_phone_encrypted" VARCHAR(512) NOT NULL,
    "guest_phone_masked" VARCHAR(32) NOT NULL,
    "guest_id_card_masked" VARCHAR(32),
    "check_in_date" DATE NOT NULL,
    "check_out_date" DATE NOT NULL,
    "nights" INTEGER NOT NULL DEFAULT 1,
    "nightly_rate" DECIMAL(14,2) NOT NULL,
    "total_amount" DECIMAL(14,2) NOT NULL,
    "deposit_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "paid_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "order_status" VARCHAR(24) NOT NULL DEFAULT 'RESERVED',
    "door_password_code" VARCHAR(32),
    "finance_bill_id" UUID,
    "remark" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hotel_short_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "butler_assignment_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "target_scope" VARCHAR(16) NOT NULL,
    "business_type" "BusinessType" NOT NULL,
    "housing_id" UUID NOT NULL,
    "room_id" UUID,
    "previous_butler_member_id" UUID,
    "next_butler_member_id" UUID,
    "creator_member_id" UUID NOT NULL,
    "insert_type" INTEGER NOT NULL DEFAULT 1,
    "cover_type" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "butler_assignment_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "supplier_code" VARCHAR(48) NOT NULL,
    "supplier_name" VARCHAR(160) NOT NULL,
    "supplier_type" VARCHAR(32) NOT NULL DEFAULT 'REPAIR',
    "contact_name" VARCHAR(80),
    "contact_phone_encrypted" VARCHAR(512),
    "contact_phone_hash" CHAR(64),
    "contact_phone_masked" VARCHAR(32),
    "address" VARCHAR(255),
    "settlement_bank_name" VARCHAR(120),
    "settlement_account_name" VARCHAR(120),
    "settlement_account_encrypted" VARCHAR(512),
    "settlement_account_masked" VARCHAR(32),
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "remark" VARCHAR(500),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_workers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "worker_name" VARCHAR(80) NOT NULL,
    "phone_encrypted" VARCHAR(512) NOT NULL,
    "phone_hash" CHAR(64) NOT NULL,
    "phone_masked" VARCHAR(32) NOT NULL,
    "skill_tags" JSONB NOT NULL DEFAULT '[]',
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "remark" VARCHAR(300),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_workers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "decorate_reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "report_no" VARCHAR(48) NOT NULL,
    "store_id" UUID,
    "housing_id" UUID,
    "room_id" UUID,
    "business_type" "BusinessType",
    "house_code" VARCHAR(64),
    "room_address" VARCHAR(255) NOT NULL,
    "decorate_status" VARCHAR(32) NOT NULL DEFAULT 'NO_DECORATION_PENDING',
    "audit_status" VARCHAR(32) NOT NULL DEFAULT 'PENDING_SUBMIT',
    "ledger_status" VARCHAR(24) NOT NULL DEFAULT 'PENDING_LEDGER',
    "foreman_name" VARCHAR(80),
    "supplier_id" UUID,
    "start_date" DATE,
    "end_date" DATE,
    "decorate_total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "plan_count" INTEGER NOT NULL DEFAULT 0,
    "plan_items" JSONB NOT NULL DEFAULT '[]',
    "attachment_urls" JSONB NOT NULL DEFAULT '[]',
    "remark" VARCHAR(500),
    "creator_member_id" UUID,
    "auditor_member_id" UUID,
    "reviewer_member_id" UUID,
    "audited_at" TIMESTAMPTZ(6),
    "reviewed_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "decorate_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "property_assets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "asset_code" VARCHAR(48) NOT NULL,
    "store_id" UUID,
    "housing_id" UUID,
    "room_id" UUID,
    "room_address" VARCHAR(255),
    "asset_name" VARCHAR(120) NOT NULL,
    "category_code" VARCHAR(64) NOT NULL,
    "brand_model" VARCHAR(120),
    "source_type" VARCHAR(32) NOT NULL DEFAULT 'NEW_PURCHASE',
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_price" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "asset_status" VARCHAR(32) NOT NULL DEFAULT 'IN_USE',
    "purchase_date" DATE,
    "warranty_until" DATE,
    "remark" VARCHAR(300),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "property_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_work_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "order_no" VARCHAR(48) NOT NULL,
    "store_id" UUID,
    "housing_id" UUID,
    "room_id" UUID,
    "target_room_id" UUID,
    "room_address" VARCHAR(255) NOT NULL,
    "operation_type" VARCHAR(32) NOT NULL,
    "channel_source" VARCHAR(32) NOT NULL,
    "asset_id" UUID,
    "item_name" VARCHAR(120) NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_price" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "order_status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "handler_member_id" UUID,
    "handler_name" VARCHAR(80),
    "executed_at" TIMESTAMPTZ(6),
    "remark" VARCHAR(500),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goods_work_orders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "companies_company_code_key" ON "companies"("company_code");

-- CreateIndex
CREATE INDEX "company_feature_flags_company_id_idx" ON "company_feature_flags"("company_id");

-- CreateIndex
CREATE UNIQUE INDEX "company_feature_flags_company_id_flag_key_key" ON "company_feature_flags"("company_id", "flag_key");

-- CreateIndex
CREATE INDEX "tenant_quota_ledgers_company_id_idx" ON "tenant_quota_ledgers"("company_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_quota_ledgers_company_id_quota_type_key" ON "tenant_quota_ledgers"("company_id", "quota_type");

-- CreateIndex
CREATE INDEX "tenant_quota_transactions_company_id_quota_type_created_at_idx" ON "tenant_quota_transactions"("company_id", "quota_type", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "user_accounts_username_key" ON "user_accounts"("username");

-- CreateIndex
CREATE UNIQUE INDEX "user_accounts_phone_hash_key" ON "user_accounts"("phone_hash");

-- CreateIndex
CREATE INDEX "user_accounts_phone_hash_idx" ON "user_accounts"("phone_hash");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_sessions_token_hash_key" ON "refresh_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_sessions_user_id_expires_at_idx" ON "refresh_sessions"("user_id", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "platform_permission_catalog_auth_code_key" ON "platform_permission_catalog"("auth_code");

-- CreateIndex
CREATE INDEX "platform_permission_catalog_module_code_sort_order_idx" ON "platform_permission_catalog"("module_code", "sort_order");

-- CreateIndex
CREATE INDEX "company_cities_company_id_idx" ON "company_cities"("company_id");

-- CreateIndex
CREATE UNIQUE INDEX "company_cities_company_id_city_code_key" ON "company_cities"("company_id", "city_code");

-- CreateIndex
CREATE INDEX "store_fronts_company_id_city_id_idx" ON "store_fronts"("company_id", "city_id");

-- CreateIndex
CREATE UNIQUE INDEX "store_fronts_company_id_store_code_key" ON "store_fronts"("company_id", "store_code");

-- CreateIndex
CREATE INDEX "store_groups_company_id_store_id_idx" ON "store_groups"("company_id", "store_id");

-- CreateIndex
CREATE INDEX "org_departments_company_id_parent_id_sort_order_idx" ON "org_departments"("company_id", "parent_id", "sort_order");

-- CreateIndex
CREATE INDEX "position_roles_company_id_idx" ON "position_roles"("company_id");

-- CreateIndex
CREATE UNIQUE INDEX "position_roles_company_id_role_code_key" ON "position_roles"("company_id", "role_code");

-- CreateIndex
CREATE INDEX "position_permissions_company_id_position_id_idx" ON "position_permissions"("company_id", "position_id");

-- CreateIndex
CREATE UNIQUE INDEX "position_permissions_position_id_auth_code_key" ON "position_permissions"("position_id", "auth_code");

-- CreateIndex
CREATE UNIQUE INDEX "visible_range_policies_position_id_key" ON "visible_range_policies"("position_id");

-- CreateIndex
CREATE INDEX "visible_range_policies_company_id_idx" ON "visible_range_policies"("company_id");

-- CreateIndex
CREATE INDEX "company_members_company_id_store_id_employment_status_idx" ON "company_members"("company_id", "store_id", "employment_status");

-- CreateIndex
CREATE INDEX "company_members_company_id_department_id_is_disabled_idx" ON "company_members"("company_id", "department_id", "is_disabled");

-- CreateIndex
CREATE INDEX "company_members_company_id_pending_assign_idx" ON "company_members"("company_id", "pending_assign");

-- CreateIndex
CREATE UNIQUE INDEX "company_members_company_id_user_id_key" ON "company_members"("company_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "company_members_company_id_user_number_key" ON "company_members"("company_id", "user_number");

-- CreateIndex
CREATE INDEX "sys_dictionary_categories_company_id_idx" ON "sys_dictionary_categories"("company_id");

-- CreateIndex
CREATE UNIQUE INDEX "sys_dictionary_categories_company_id_category_code_key" ON "sys_dictionary_categories"("company_id", "category_code");

-- CreateIndex
CREATE INDEX "sys_dictionary_items_company_id_category_id_dict_code_idx" ON "sys_dictionary_items"("company_id", "category_id", "dict_code");

-- CreateIndex
CREATE UNIQUE INDEX "sys_dictionary_items_company_id_dict_code_item_key_key" ON "sys_dictionary_items"("company_id", "dict_code", "item_key");

-- CreateIndex
CREATE INDEX "legal_contract_subjects_company_id_is_active_idx" ON "legal_contract_subjects"("company_id", "is_active");

-- CreateIndex
CREATE INDEX "business_rule_configs_company_id_rule_domain_scope_type_idx" ON "business_rule_configs"("company_id", "rule_domain", "scope_type");

-- CreateIndex
CREATE UNIQUE INDEX "business_rule_configs_company_id_scope_type_scope_id_rule_d_key" ON "business_rule_configs"("company_id", "scope_type", "scope_id", "rule_domain", "rule_key");

-- CreateIndex
CREATE INDEX "user_view_preferences_company_id_view_code_scope_member_id_idx" ON "user_view_preferences"("company_id", "view_code", "scope", "member_id");

-- CreateIndex
CREATE INDEX "property_communities_company_id_city_id_area_code_idx" ON "property_communities"("company_id", "city_id", "area_code");

-- CreateIndex
CREATE INDEX "housings_company_id_store_id_business_type_idx" ON "housings"("company_id", "store_id", "business_type");

-- CreateIndex
CREATE INDEX "housings_company_id_house_code_idx" ON "housings"("company_id", "house_code");

-- CreateIndex
CREATE INDEX "housings_company_id_salesman_member_id_idx" ON "housings"("company_id", "salesman_member_id");

-- CreateIndex
CREATE INDEX "housings_company_id_butler_member_id_idx" ON "housings"("company_id", "butler_member_id");

-- CreateIndex
CREATE INDEX "housings_company_id_helper_member_id_idx" ON "housings"("company_id", "helper_member_id");

-- CreateIndex
CREATE INDEX "rooms_company_id_store_id_business_type_lease_state_idx" ON "rooms"("company_id", "store_id", "business_type", "lease_state");

-- CreateIndex
CREATE INDEX "rooms_company_id_housing_id_idx" ON "rooms"("company_id", "housing_id");

-- CreateIndex
CREATE INDEX "rooms_company_id_house_code_idx" ON "rooms"("company_id", "house_code");

-- CreateIndex
CREATE INDEX "rooms_company_id_salesman_member_id_idx" ON "rooms"("company_id", "salesman_member_id");

-- CreateIndex
CREATE INDEX "rooms_company_id_room_butler_member_id_idx" ON "rooms"("company_id", "room_butler_member_id");

-- CreateIndex
CREATE INDEX "rooms_company_id_helper_member_id_idx" ON "rooms"("company_id", "helper_member_id");

-- CreateIndex
CREATE INDEX "room_delivery_assets_company_id_room_id_idx" ON "room_delivery_assets"("company_id", "room_id");

-- CreateIndex
CREATE INDEX "reserve_housings_company_id_store_id_audit_status_plate_typ_idx" ON "reserve_housings"("company_id", "store_id", "audit_status", "plate_type");

-- CreateIndex
CREATE INDEX "reserve_customers_company_id_store_id_client_state_public_o_idx" ON "reserve_customers"("company_id", "store_id", "client_state", "public_or_private");

-- CreateIndex
CREATE INDEX "viewing_appointments_company_id_room_id_looking_time_idx" ON "viewing_appointments"("company_id", "room_id", "looking_time");

-- CreateIndex
CREATE INDEX "contract_templates_company_id_business_type_rent_type_is_ac_idx" ON "contract_templates"("company_id", "business_type", "rent_type", "is_active");

-- CreateIndex
CREATE INDEX "ca_signature_channels_company_id_legal_subject_id_provider__idx" ON "ca_signature_channels"("company_id", "legal_subject_id", "provider_code");

-- CreateIndex
CREATE INDEX "enterprise_contracts_company_id_customer_state_idx" ON "enterprise_contracts"("company_id", "customer_state");

-- CreateIndex
CREATE UNIQUE INDEX "enterprise_contracts_company_id_contract_no_key" ON "enterprise_contracts"("company_id", "contract_no");

-- CreateIndex
CREATE INDEX "contract_treaties_company_id_rent_type_contract_status_idx" ON "contract_treaties"("company_id", "rent_type", "contract_status");

-- CreateIndex
CREATE INDEX "contract_treaties_company_id_room_id_contract_end_idx" ON "contract_treaties"("company_id", "room_id", "contract_end");

-- CreateIndex
CREATE INDEX "contract_treaties_company_id_counterparty_phone_hash_idx" ON "contract_treaties"("company_id", "counterparty_phone_hash");

-- CreateIndex
CREATE UNIQUE INDEX "contract_treaties_company_id_contract_no_key" ON "contract_treaties"("company_id", "contract_no");

-- CreateIndex
CREATE INDEX "contract_treaties_company_id_salesman_member_id_idx" ON "contract_treaties"("company_id", "salesman_member_id");

-- CreateIndex
CREATE INDEX "contract_treaties_company_id_helper_member_id_idx" ON "contract_treaties"("company_id", "helper_member_id");

-- CreateIndex
CREATE INDEX "contract_rent_stages_company_id_contract_id_idx" ON "contract_rent_stages"("company_id", "contract_id");

-- CreateIndex
CREATE UNIQUE INDEX "contract_rent_stages_contract_id_pay_count_key" ON "contract_rent_stages"("contract_id", "pay_count");

-- CreateIndex
CREATE INDEX "tenant_blacklists_company_id_phone_hash_idx" ON "tenant_blacklists"("company_id", "phone_hash");

-- CreateIndex
CREATE INDEX "tenant_blacklists_company_id_id_no_hash_idx" ON "tenant_blacklists"("company_id", "id_no_hash");

-- CreateIndex
CREATE INDEX "fee_subjects_company_id_level_group_code_idx" ON "fee_subjects"("company_id", "level", "group_code");

-- CreateIndex
CREATE UNIQUE INDEX "fee_subjects_company_id_group_code_subject_code_key" ON "fee_subjects"("company_id", "group_code", "subject_code");

-- CreateIndex
CREATE INDEX "payment_merchant_wallets_company_id_legal_subject_id_is_act_idx" ON "payment_merchant_wallets"("company_id", "legal_subject_id", "is_active");

-- CreateIndex
CREATE INDEX "finance_bills_company_id_bill_status_trade_direction_trade__idx" ON "finance_bills"("company_id", "bill_status", "trade_direction", "trade_date");

-- CreateIndex
CREATE INDEX "finance_bills_company_id_contract_id_idx" ON "finance_bills"("company_id", "contract_id");

-- CreateIndex
CREATE INDEX "finance_bills_company_id_room_id_idx" ON "finance_bills"("company_id", "room_id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_bills_company_id_bill_code_key" ON "finance_bills"("company_id", "bill_code");

-- CreateIndex
CREATE INDEX "finance_bills_company_id_helper_member_id_idx" ON "finance_bills"("company_id", "helper_member_id");

-- CreateIndex
CREATE INDEX "finance_bill_items_company_id_bill_id_idx" ON "finance_bill_items"("company_id", "bill_id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_bill_items_company_id_bill_item_code_key" ON "finance_bill_items"("company_id", "bill_item_code");

-- CreateIndex
CREATE INDEX "finance_flow_records_company_id_store_id_transaction_at_idx" ON "finance_flow_records"("company_id", "store_id", "transaction_at");

-- CreateIndex
CREATE INDEX "finance_flow_records_company_id_final_audit_status_ledger_s_idx" ON "finance_flow_records"("company_id", "final_audit_status", "ledger_status");

-- CreateIndex
CREATE UNIQUE INDEX "finance_flow_records_company_id_serial_number_key" ON "finance_flow_records"("company_id", "serial_number");

-- CreateIndex
CREATE INDEX "finance_flow_allocations_company_id_bill_id_idx" ON "finance_flow_allocations"("company_id", "bill_id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_flow_allocations_flow_id_bill_item_id_key" ON "finance_flow_allocations"("flow_id", "bill_item_id");

-- CreateIndex
CREATE INDEX "entrust_payout_orders_company_id_order_status_batch_no_idx" ON "entrust_payout_orders"("company_id", "order_status", "batch_no");

-- CreateIndex
CREATE INDEX "entrust_payout_orders_company_id_finance_flow_id_idx" ON "entrust_payout_orders"("company_id", "finance_flow_id");

-- CreateIndex
CREATE UNIQUE INDEX "entrust_payout_orders_company_id_order_no_key" ON "entrust_payout_orders"("company_id", "order_no");

-- CreateIndex
CREATE INDEX "invoice_records_company_id_invoice_status_created_at_idx" ON "invoice_records"("company_id", "invoice_status", "created_at");

-- CreateIndex
CREATE INDEX "approval_instances_company_id_biz_scene_audit_status_idx" ON "approval_instances"("company_id", "biz_scene", "audit_status");

-- CreateIndex
CREATE INDEX "approval_instances_company_id_biz_entity_type_biz_entity_id_idx" ON "approval_instances"("company_id", "biz_entity_type", "biz_entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_instances_company_id_approval_no_key" ON "approval_instances"("company_id", "approval_no");

-- CreateIndex
CREATE INDEX "approval_step_records_company_id_approval_id_step_no_idx" ON "approval_step_records"("company_id", "approval_id", "step_no");

-- CreateIndex
CREATE UNIQUE INDEX "platform_iot_brands_brand_no_key" ON "platform_iot_brands"("brand_no");

-- CreateIndex
CREATE INDEX "iot_vendor_accounts_company_id_brand_no_idx" ON "iot_vendor_accounts"("company_id", "brand_no");

-- CreateIndex
CREATE INDEX "smart_devices_company_id_device_type_room_id_idx" ON "smart_devices"("company_id", "device_type", "room_id");

-- CreateIndex
CREATE UNIQUE INDEX "smart_devices_company_id_brand_no_device_serial_no_key" ON "smart_devices"("company_id", "brand_no", "device_serial_no");

-- CreateIndex
CREATE INDEX "lock_password_auths_company_id_device_id_status_idx" ON "lock_password_auths"("company_id", "device_id", "status");

-- CreateIndex
CREATE INDEX "utility_rule_configs_company_id_utility_type_scope_type_idx" ON "utility_rule_configs"("company_id", "utility_type", "scope_type");

-- CreateIndex
CREATE UNIQUE INDEX "utility_rule_configs_company_id_scope_type_scope_id_utility_key" ON "utility_rule_configs"("company_id", "scope_type", "scope_id", "utility_type");

-- CreateIndex
CREATE INDEX "repair_work_orders_company_id_store_id_order_status_credit__idx" ON "repair_work_orders"("company_id", "store_id", "order_status", "credit_post_status");

-- CreateIndex
CREATE UNIQUE INDEX "repair_work_orders_company_id_order_no_key" ON "repair_work_orders"("company_id", "order_no");

-- CreateIndex
CREATE INDEX "repair_work_orders_company_id_butler_member_id_idx" ON "repair_work_orders"("company_id", "butler_member_id");

-- CreateIndex
CREATE INDEX "wechat_complains_company_id_complain_kind_is_handled_is_clo_idx" ON "wechat_complains"("company_id", "complain_kind", "is_handled", "is_closed");

-- CreateIndex
CREATE INDEX "checkout_sublease_requests_company_id_contract_id_status_idx" ON "checkout_sublease_requests"("company_id", "contract_id", "status");

-- CreateIndex
CREATE INDEX "hr_payroll_batches_company_id_salary_month_idx" ON "hr_payroll_batches"("company_id", "salary_month");

-- CreateIndex
CREATE UNIQUE INDEX "hr_payroll_batches_company_id_member_id_salary_month_key" ON "hr_payroll_batches"("company_id", "member_id", "salary_month");

-- CreateIndex
CREATE INDEX "financial_audit_logs_company_id_entity_type_entity_id_creat_idx" ON "financial_audit_logs"("company_id", "entity_type", "entity_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_todo_alerts_company_id_target_member_id_is_acknowledg_idx" ON "audit_todo_alerts"("company_id", "target_member_id", "is_acknowledged", "created_at");

-- CreateIndex
CREATE INDEX "domain_outbox_events_status_next_attempt_at_idx" ON "domain_outbox_events"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "domain_outbox_events_company_id_aggregate_type_aggregate_id_idx" ON "domain_outbox_events"("company_id", "aggregate_type", "aggregate_id");

-- CreateIndex
CREATE INDEX "hr_attendance_records_company_id_work_date_store_id_idx" ON "hr_attendance_records"("company_id", "work_date", "store_id");

-- CreateIndex
CREATE UNIQUE INDEX "hr_attendance_records_company_id_member_id_work_date_key" ON "hr_attendance_records"("company_id", "member_id", "work_date");

-- CreateIndex
CREATE INDEX "wechat_landlord_feedbacks_company_id_status_created_at_idx" ON "wechat_landlord_feedbacks"("company_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "wechat_house_listings_room_id_key" ON "wechat_house_listings"("room_id");

-- CreateIndex
CREATE INDEX "wechat_house_listings_company_id_publish_status_store_id_idx" ON "wechat_house_listings"("company_id", "publish_status", "store_id");

-- CreateIndex
CREATE UNIQUE INDEX "wechat_house_listings_company_id_room_id_key" ON "wechat_house_listings"("company_id", "room_id");

-- CreateIndex
CREATE INDEX "iot_meter_records_company_id_device_id_created_at_idx" ON "iot_meter_records"("company_id", "device_id", "created_at");

-- CreateIndex
CREATE INDEX "iot_meter_records_company_id_room_id_created_at_idx" ON "iot_meter_records"("company_id", "room_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "room_media_assets_file_token_key" ON "room_media_assets"("file_token");

-- CreateIndex
CREATE INDEX "room_media_assets_company_id_room_id_media_category_sort_or_idx" ON "room_media_assets"("company_id", "room_id", "media_category", "sort_order");

-- CreateIndex
CREATE INDEX "room_follow_up_records_company_id_room_id_created_at_idx" ON "room_follow_up_records"("company_id", "room_id", "created_at");

-- CreateIndex
CREATE INDEX "room_memo_reminders_company_id_room_id_is_completed_remind__idx" ON "room_memo_reminders"("company_id", "room_id", "is_completed", "remind_at");

-- CreateIndex
CREATE INDEX "system_announcements_company_id_deleted_at_is_pinned_publis_idx" ON "system_announcements"("company_id", "deleted_at", "is_pinned", "published_at");

-- CreateIndex
CREATE UNIQUE INDEX "admin_approval_applications_company_id_application_no_key" ON "admin_approval_applications"("company_id", "application_no");

-- CreateIndex
CREATE INDEX "admin_approval_applications_company_id_category_status_creat_idx" ON "admin_approval_applications"("company_id", "category", "status", "created_at");

-- CreateIndex
CREATE INDEX "hr_job_duties_company_id_position_id_is_active_idx" ON "hr_job_duties"("company_id", "position_id", "is_active");

-- CreateIndex
CREATE INDEX "hr_outing_records_company_id_status_depart_at_idx" ON "hr_outing_records"("company_id", "status", "depart_at");

-- CreateIndex
CREATE UNIQUE INDEX "hr_warehouses_company_id_warehouse_code_key" ON "hr_warehouses"("company_id", "warehouse_code");

-- CreateIndex
CREATE INDEX "hr_warehouses_company_id_is_active_idx" ON "hr_warehouses"("company_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "hr_warehouse_items_company_id_item_code_key" ON "hr_warehouse_items"("company_id", "item_code");

-- CreateIndex
CREATE INDEX "hr_warehouse_items_company_id_warehouse_id_goods_type_idx" ON "hr_warehouse_items"("company_id", "warehouse_id", "goods_type");

-- CreateIndex
CREATE INDEX "hr_warehouse_transactions_company_id_warehouse_id_created_at_idx" ON "hr_warehouse_transactions"("company_id", "warehouse_id", "created_at");

-- CreateIndex
CREATE INDEX "wechat_announcements_company_id_audience_status_is_pinned_idx" ON "wechat_announcements"("company_id", "audience", "status", "is_pinned");

-- CreateIndex
CREATE INDEX "wechat_landlord_joins_company_id_status_created_at_idx" ON "wechat_landlord_joins"("company_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "wechat_satisfaction_reviews_company_id_scene_type_is_low_sc_idx" ON "wechat_satisfaction_reviews"("company_id", "scene_type", "is_low_score", "follow_status");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_coupon_campaigns_company_id_campaign_code_key" ON "marketing_coupon_campaigns"("company_id", "campaign_code");

-- CreateIndex
CREATE INDEX "marketing_coupon_campaigns_company_id_status_valid_to_idx" ON "marketing_coupon_campaigns"("company_id", "status", "valid_to");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_coupon_issues_company_id_coupon_code_key" ON "marketing_coupon_issues"("company_id", "coupon_code");

-- CreateIndex
CREATE INDEX "marketing_coupon_issues_company_id_campaign_id_issue_status_idx" ON "marketing_coupon_issues"("company_id", "campaign_id", "issue_status");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_promotion_channels_company_id_channel_code_key" ON "marketing_promotion_channels"("company_id", "channel_code");

-- CreateIndex
CREATE INDEX "marketing_promotion_channels_company_id_auth_status_idx" ON "marketing_promotion_channels"("company_id", "auth_status");

-- CreateIndex
CREATE INDEX "marketing_promotion_listings_company_id_channel_code_publis_idx" ON "marketing_promotion_listings"("company_id", "channel_code", "publish_status");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_tenant58_orders_company_id_order_no_key" ON "marketing_tenant58_orders"("company_id", "order_no");

-- CreateIndex
CREATE INDEX "marketing_tenant58_orders_company_id_order_status_created_a_idx" ON "marketing_tenant58_orders"("company_id", "order_status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_capital_supervisions_company_id_supervision_no_key" ON "marketing_capital_supervisions"("company_id", "supervision_no");

-- CreateIndex
CREATE INDEX "marketing_capital_supervisions_company_id_report_status_cre_idx" ON "marketing_capital_supervisions"("company_id", "report_status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "business_service_orders_company_id_order_no_key" ON "business_service_orders"("company_id", "order_no");

-- CreateIndex
CREATE INDEX "business_service_orders_company_id_order_category_pay_statu_idx" ON "business_service_orders"("company_id", "order_category", "pay_status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "business_app_subscriptions_company_id_app_code_key" ON "business_app_subscriptions"("company_id", "app_code");

-- CreateIndex
CREATE INDEX "business_app_subscriptions_company_id_sub_status_idx" ON "business_app_subscriptions"("company_id", "sub_status");

-- CreateIndex
CREATE INDEX "patrol_rules_company_id_is_active_business_type_idx" ON "patrol_rules"("company_id", "is_active", "business_type");

-- CreateIndex
CREATE UNIQUE INDEX "patrol_tasks_company_id_task_no_key" ON "patrol_tasks"("company_id", "task_no");

-- CreateIndex
CREATE INDEX "patrol_tasks_company_id_status_scheduled_date_idx" ON "patrol_tasks"("company_id", "status", "scheduled_date");

-- CreateIndex
CREATE UNIQUE INDEX "property_verify_records_company_id_verify_no_key" ON "property_verify_records"("company_id", "verify_no");

-- CreateIndex
CREATE INDEX "property_verify_records_company_id_verify_status_city_name_idx" ON "property_verify_records"("company_id", "verify_status", "city_name");

-- CreateIndex
CREATE UNIQUE INDEX "hotel_short_orders_company_id_order_no_key" ON "hotel_short_orders"("company_id", "order_no");

-- CreateIndex
CREATE INDEX "hotel_short_orders_company_id_order_status_check_in_date_idx" ON "hotel_short_orders"("company_id", "order_status", "check_in_date");

-- CreateIndex
CREATE INDEX "patrol_tasks_company_id_butler_member_id_status_idx" ON "patrol_tasks"("company_id", "butler_member_id", "status");

-- CreateIndex
CREATE INDEX "butler_assignment_records_company_id_housing_id_target_scop_idx" ON "butler_assignment_records"("company_id", "housing_id", "target_scope", "created_at" DESC);

-- CreateIndex
CREATE INDEX "butler_assignment_records_company_id_room_id_created_at_idx" ON "butler_assignment_records"("company_id", "room_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "butler_assignment_records_company_id_next_butler_member_id_idx" ON "butler_assignment_records"("company_id", "next_butler_member_id");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_company_id_supplier_code_key" ON "suppliers"("company_id", "supplier_code");

-- CreateIndex
CREATE INDEX "suppliers_company_id_supplier_type_is_enabled_idx" ON "suppliers"("company_id", "supplier_type", "is_enabled");

-- CreateIndex
CREATE INDEX "supplier_workers_company_id_supplier_id_is_enabled_idx" ON "supplier_workers"("company_id", "supplier_id", "is_enabled");

-- CreateIndex
CREATE UNIQUE INDEX "decorate_reports_company_id_report_no_key" ON "decorate_reports"("company_id", "report_no");

-- CreateIndex
CREATE INDEX "decorate_reports_company_id_decorate_status_audit_status_le_idx" ON "decorate_reports"("company_id", "decorate_status", "audit_status", "ledger_status");

-- CreateIndex
CREATE INDEX "decorate_reports_company_id_housing_id_room_id_idx" ON "decorate_reports"("company_id", "housing_id", "room_id");

-- CreateIndex
CREATE UNIQUE INDEX "property_assets_company_id_asset_code_key" ON "property_assets"("company_id", "asset_code");

-- CreateIndex
CREATE INDEX "property_assets_company_id_room_id_asset_status_idx" ON "property_assets"("company_id", "room_id", "asset_status");

-- CreateIndex
CREATE INDEX "property_assets_company_id_category_code_idx" ON "property_assets"("company_id", "category_code");

-- CreateIndex
CREATE UNIQUE INDEX "goods_work_orders_company_id_order_no_key" ON "goods_work_orders"("company_id", "order_no");

-- CreateIndex
CREATE INDEX "goods_work_orders_company_id_operation_type_order_status_idx" ON "goods_work_orders"("company_id", "operation_type", "order_status");

-- CreateIndex
CREATE INDEX "goods_work_orders_company_id_room_id_idx" ON "goods_work_orders"("company_id", "room_id");

-- AddForeignKey
ALTER TABLE "company_feature_flags" ADD CONSTRAINT "company_feature_flags_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_quota_ledgers" ADD CONSTRAINT "tenant_quota_ledgers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_quota_transactions" ADD CONSTRAINT "tenant_quota_transactions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_quota_transactions" ADD CONSTRAINT "tenant_quota_transactions_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "tenant_quota_ledgers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_quota_transactions" ADD CONSTRAINT "tenant_quota_transactions_operator_member_id_fkey" FOREIGN KEY ("operator_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_permission_catalog" ADD CONSTRAINT "platform_permission_catalog_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "platform_permission_catalog"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_cities" ADD CONSTRAINT "company_cities_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_fronts" ADD CONSTRAINT "store_fronts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_fronts" ADD CONSTRAINT "store_fronts_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "company_cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_groups" ADD CONSTRAINT "store_groups_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_groups" ADD CONSTRAINT "store_groups_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_groups" ADD CONSTRAINT "store_groups_parent_group_id_fkey" FOREIGN KEY ("parent_group_id") REFERENCES "store_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_departments" ADD CONSTRAINT "org_departments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_departments" ADD CONSTRAINT "org_departments_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "org_departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "position_roles" ADD CONSTRAINT "position_roles_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "position_permissions" ADD CONSTRAINT "position_permissions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "position_permissions" ADD CONSTRAINT "position_permissions_position_id_fkey" FOREIGN KEY ("position_id") REFERENCES "position_roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "position_permissions" ADD CONSTRAINT "position_permissions_permission_id_fkey" FOREIGN KEY ("permission_id") REFERENCES "platform_permission_catalog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visible_range_policies" ADD CONSTRAINT "visible_range_policies_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visible_range_policies" ADD CONSTRAINT "visible_range_policies_position_id_fkey" FOREIGN KEY ("position_id") REFERENCES "position_roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_members" ADD CONSTRAINT "company_members_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_members" ADD CONSTRAINT "company_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_members" ADD CONSTRAINT "company_members_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_members" ADD CONSTRAINT "company_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "store_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_members" ADD CONSTRAINT "company_members_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "org_departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_members" ADD CONSTRAINT "company_members_position_id_fkey" FOREIGN KEY ("position_id") REFERENCES "position_roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_members" ADD CONSTRAINT "company_members_referrer_member_id_fkey" FOREIGN KEY ("referrer_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_dictionary_categories" ADD CONSTRAINT "sys_dictionary_categories_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_dictionary_items" ADD CONSTRAINT "sys_dictionary_items_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_dictionary_items" ADD CONSTRAINT "sys_dictionary_items_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "sys_dictionary_categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_dictionary_items" ADD CONSTRAINT "sys_dictionary_items_parent_item_id_fkey" FOREIGN KEY ("parent_item_id") REFERENCES "sys_dictionary_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_contract_subjects" ADD CONSTRAINT "legal_contract_subjects_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_rule_configs" ADD CONSTRAINT "business_rule_configs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_view_preferences" ADD CONSTRAINT "user_view_preferences_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_communities" ADD CONSTRAINT "property_communities_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_communities" ADD CONSTRAINT "property_communities_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "company_cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "housings" ADD CONSTRAINT "housings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "housings" ADD CONSTRAINT "housings_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "housings" ADD CONSTRAINT "housings_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "store_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "housings" ADD CONSTRAINT "housings_community_id_fkey" FOREIGN KEY ("community_id") REFERENCES "property_communities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "housings" ADD CONSTRAINT "housings_salesman_member_id_fkey" FOREIGN KEY ("salesman_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "housings" ADD CONSTRAINT "housings_butler_member_id_fkey" FOREIGN KEY ("butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "store_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_salesman_member_id_fkey" FOREIGN KEY ("salesman_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_butler_member_id_fkey" FOREIGN KEY ("butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_delivery_assets" ADD CONSTRAINT "room_delivery_assets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_delivery_assets" ADD CONSTRAINT "room_delivery_assets_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reserve_housings" ADD CONSTRAINT "reserve_housings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reserve_housings" ADD CONSTRAINT "reserve_housings_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reserve_housings" ADD CONSTRAINT "reserve_housings_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "store_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reserve_customers" ADD CONSTRAINT "reserve_customers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reserve_customers" ADD CONSTRAINT "reserve_customers_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reserve_customers" ADD CONSTRAINT "reserve_customers_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "store_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "viewing_appointments" ADD CONSTRAINT "viewing_appointments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "viewing_appointments" ADD CONSTRAINT "viewing_appointments_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_templates" ADD CONSTRAINT "contract_templates_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_templates" ADD CONSTRAINT "contract_templates_legal_subject_id_fkey" FOREIGN KEY ("legal_subject_id") REFERENCES "legal_contract_subjects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ca_signature_channels" ADD CONSTRAINT "ca_signature_channels_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ca_signature_channels" ADD CONSTRAINT "ca_signature_channels_legal_subject_id_fkey" FOREIGN KEY ("legal_subject_id") REFERENCES "legal_contract_subjects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_contracts" ADD CONSTRAINT "enterprise_contracts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_enterprise_contract_id_fkey" FOREIGN KEY ("enterprise_contract_id") REFERENCES "enterprise_contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "contract_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_legal_subject_id_fkey" FOREIGN KEY ("legal_subject_id") REFERENCES "legal_contract_subjects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_ca_channel_id_fkey" FOREIGN KEY ("ca_channel_id") REFERENCES "ca_signature_channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_salesman_member_id_fkey" FOREIGN KEY ("salesman_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_housekeeper_member_id_fkey" FOREIGN KEY ("housekeeper_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_renewed_from_contract_id_fkey" FOREIGN KEY ("renewed_from_contract_id") REFERENCES "contract_treaties"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_rent_stages" ADD CONSTRAINT "contract_rent_stages_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_rent_stages" ADD CONSTRAINT "contract_rent_stages_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contract_treaties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_blacklists" ADD CONSTRAINT "tenant_blacklists_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_subjects" ADD CONSTRAINT "fee_subjects_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_subjects" ADD CONSTRAINT "fee_subjects_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "fee_subjects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_merchant_wallets" ADD CONSTRAINT "payment_merchant_wallets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_merchant_wallets" ADD CONSTRAINT "payment_merchant_wallets_legal_subject_id_fkey" FOREIGN KEY ("legal_subject_id") REFERENCES "legal_contract_subjects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_bills" ADD CONSTRAINT "finance_bills_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_bills" ADD CONSTRAINT "finance_bills_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_bills" ADD CONSTRAINT "finance_bills_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_bills" ADD CONSTRAINT "finance_bills_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_bills" ADD CONSTRAINT "finance_bills_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contract_treaties"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_bills" ADD CONSTRAINT "finance_bills_salesman_member_id_fkey" FOREIGN KEY ("salesman_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_bills" ADD CONSTRAINT "finance_bills_butler_member_id_fkey" FOREIGN KEY ("butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_bill_items" ADD CONSTRAINT "finance_bill_items_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_bill_items" ADD CONSTRAINT "finance_bill_items_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "finance_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_bill_items" ADD CONSTRAINT "finance_bill_items_fee_subject_id_fkey" FOREIGN KEY ("fee_subject_id") REFERENCES "fee_subjects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_records" ADD CONSTRAINT "finance_flow_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_records" ADD CONSTRAINT "finance_flow_records_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "payment_merchant_wallets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_records" ADD CONSTRAINT "finance_flow_records_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_records" ADD CONSTRAINT "finance_flow_records_auditor_member_id_fkey" FOREIGN KEY ("auditor_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_records" ADD CONSTRAINT "finance_flow_records_reviewer_member_id_fkey" FOREIGN KEY ("reviewer_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_records" ADD CONSTRAINT "finance_flow_records_cashier_member_id_fkey" FOREIGN KEY ("cashier_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_records" ADD CONSTRAINT "finance_flow_records_final_auditor_member_id_fkey" FOREIGN KEY ("final_auditor_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_records" ADD CONSTRAINT "finance_flow_records_reversed_from_flow_id_fkey" FOREIGN KEY ("reversed_from_flow_id") REFERENCES "finance_flow_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_allocations" ADD CONSTRAINT "finance_flow_allocations_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_allocations" ADD CONSTRAINT "finance_flow_allocations_flow_id_fkey" FOREIGN KEY ("flow_id") REFERENCES "finance_flow_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_allocations" ADD CONSTRAINT "finance_flow_allocations_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "finance_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_flow_allocations" ADD CONSTRAINT "finance_flow_allocations_bill_item_id_fkey" FOREIGN KEY ("bill_item_id") REFERENCES "finance_bill_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entrust_payout_orders" ADD CONSTRAINT "entrust_payout_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entrust_payout_orders" ADD CONSTRAINT "entrust_payout_orders_finance_flow_id_fkey" FOREIGN KEY ("finance_flow_id") REFERENCES "finance_flow_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entrust_payout_orders" ADD CONSTRAINT "entrust_payout_orders_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "payment_merchant_wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entrust_payout_orders" ADD CONSTRAINT "entrust_payout_orders_legal_subject_id_fkey" FOREIGN KEY ("legal_subject_id") REFERENCES "legal_contract_subjects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entrust_payout_orders" ADD CONSTRAINT "entrust_payout_orders_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_records" ADD CONSTRAINT "invoice_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_records" ADD CONSTRAINT "invoice_records_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "finance_bills"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_records" ADD CONSTRAINT "invoice_records_legal_subject_id_fkey" FOREIGN KEY ("legal_subject_id") REFERENCES "legal_contract_subjects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_records" ADD CONSTRAINT "invoice_records_applicant_member_id_fkey" FOREIGN KEY ("applicant_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_instances" ADD CONSTRAINT "approval_instances_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_instances" ADD CONSTRAINT "approval_instances_applicant_member_id_fkey" FOREIGN KEY ("applicant_member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_step_records" ADD CONSTRAINT "approval_step_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_step_records" ADD CONSTRAINT "approval_step_records_approval_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "approval_instances"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_step_records" ADD CONSTRAINT "approval_step_records_actor_member_id_fkey" FOREIGN KEY ("actor_member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "iot_vendor_accounts" ADD CONSTRAINT "iot_vendor_accounts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "iot_vendor_accounts" ADD CONSTRAINT "iot_vendor_accounts_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "platform_iot_brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smart_devices" ADD CONSTRAINT "smart_devices_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smart_devices" ADD CONSTRAINT "smart_devices_vendor_account_id_fkey" FOREIGN KEY ("vendor_account_id") REFERENCES "iot_vendor_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smart_devices" ADD CONSTRAINT "smart_devices_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "platform_iot_brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smart_devices" ADD CONSTRAINT "smart_devices_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smart_devices" ADD CONSTRAINT "smart_devices_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smart_devices" ADD CONSTRAINT "smart_devices_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smart_devices" ADD CONSTRAINT "smart_devices_butler_member_id_fkey" FOREIGN KEY ("butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lock_password_auths" ADD CONSTRAINT "lock_password_auths_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lock_password_auths" ADD CONSTRAINT "lock_password_auths_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "smart_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "utility_rule_configs" ADD CONSTRAINT "utility_rule_configs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repair_work_orders" ADD CONSTRAINT "repair_work_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repair_work_orders" ADD CONSTRAINT "repair_work_orders_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repair_work_orders" ADD CONSTRAINT "repair_work_orders_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repair_work_orders" ADD CONSTRAINT "repair_work_orders_dispatcher_member_id_fkey" FOREIGN KEY ("dispatcher_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repair_work_orders" ADD CONSTRAINT "repair_work_orders_assignee_member_id_fkey" FOREIGN KEY ("assignee_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repair_work_orders" ADD CONSTRAINT "repair_work_orders_confirm_member_id_fkey" FOREIGN KEY ("confirm_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_complains" ADD CONSTRAINT "wechat_complains_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_complains" ADD CONSTRAINT "wechat_complains_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_sublease_requests" ADD CONSTRAINT "checkout_sublease_requests_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_sublease_requests" ADD CONSTRAINT "checkout_sublease_requests_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contract_treaties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_sublease_requests" ADD CONSTRAINT "checkout_sublease_requests_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_payroll_batches" ADD CONSTRAINT "hr_payroll_batches_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_payroll_batches" ADD CONSTRAINT "hr_payroll_batches_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_audit_logs" ADD CONSTRAINT "financial_audit_logs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_todo_alerts" ADD CONSTRAINT "audit_todo_alerts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_todo_alerts" ADD CONSTRAINT "audit_todo_alerts_target_member_id_fkey" FOREIGN KEY ("target_member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_todo_alerts" ADD CONSTRAINT "audit_todo_alerts_acknowledged_by_id_fkey" FOREIGN KEY ("acknowledged_by_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "domain_outbox_events" ADD CONSTRAINT "domain_outbox_events_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_attendance_records" ADD CONSTRAINT "hr_attendance_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_attendance_records" ADD CONSTRAINT "hr_attendance_records_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_attendance_records" ADD CONSTRAINT "hr_attendance_records_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_landlord_feedbacks" ADD CONSTRAINT "wechat_landlord_feedbacks_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_landlord_feedbacks" ADD CONSTRAINT "wechat_landlord_feedbacks_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_landlord_feedbacks" ADD CONSTRAINT "wechat_landlord_feedbacks_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_landlord_feedbacks" ADD CONSTRAINT "wechat_landlord_feedbacks_handler_member_id_fkey" FOREIGN KEY ("handler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_house_listings" ADD CONSTRAINT "wechat_house_listings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_house_listings" ADD CONSTRAINT "wechat_house_listings_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_house_listings" ADD CONSTRAINT "wechat_house_listings_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "iot_meter_records" ADD CONSTRAINT "iot_meter_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "iot_meter_records" ADD CONSTRAINT "iot_meter_records_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "smart_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "iot_meter_records" ADD CONSTRAINT "iot_meter_records_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "iot_meter_records" ADD CONSTRAINT "iot_meter_records_operator_member_id_fkey" FOREIGN KEY ("operator_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_media_assets" ADD CONSTRAINT "room_media_assets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_media_assets" ADD CONSTRAINT "room_media_assets_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_media_assets" ADD CONSTRAINT "room_media_assets_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_follow_up_records" ADD CONSTRAINT "room_follow_up_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_follow_up_records" ADD CONSTRAINT "room_follow_up_records_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_memo_reminders" ADD CONSTRAINT "room_memo_reminders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_memo_reminders" ADD CONSTRAINT "room_memo_reminders_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_announcements" ADD CONSTRAINT "system_announcements_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_approval_applications" ADD CONSTRAINT "admin_approval_applications_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_approval_applications" ADD CONSTRAINT "admin_approval_applications_applicant_member_id_fkey" FOREIGN KEY ("applicant_member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_approval_applications" ADD CONSTRAINT "admin_approval_applications_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_job_duties" ADD CONSTRAINT "hr_job_duties_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_job_duties" ADD CONSTRAINT "hr_job_duties_position_id_fkey" FOREIGN KEY ("position_id") REFERENCES "position_roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_outing_records" ADD CONSTRAINT "hr_outing_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_outing_records" ADD CONSTRAINT "hr_outing_records_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_outing_records" ADD CONSTRAINT "hr_outing_records_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_warehouses" ADD CONSTRAINT "hr_warehouses_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_warehouses" ADD CONSTRAINT "hr_warehouses_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_warehouse_items" ADD CONSTRAINT "hr_warehouse_items_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_warehouse_items" ADD CONSTRAINT "hr_warehouse_items_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "hr_warehouses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_warehouse_transactions" ADD CONSTRAINT "hr_warehouse_transactions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_warehouse_transactions" ADD CONSTRAINT "hr_warehouse_transactions_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "hr_warehouses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_warehouse_transactions" ADD CONSTRAINT "hr_warehouse_transactions_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "hr_warehouse_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_warehouse_transactions" ADD CONSTRAINT "hr_warehouse_transactions_target_warehouse_id_fkey" FOREIGN KEY ("target_warehouse_id") REFERENCES "hr_warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_announcements" ADD CONSTRAINT "wechat_announcements_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_landlord_joins" ADD CONSTRAINT "wechat_landlord_joins_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_landlord_joins" ADD CONSTRAINT "wechat_landlord_joins_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_landlord_joins" ADD CONSTRAINT "wechat_landlord_joins_assignee_member_id_fkey" FOREIGN KEY ("assignee_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_satisfaction_reviews" ADD CONSTRAINT "wechat_satisfaction_reviews_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_satisfaction_reviews" ADD CONSTRAINT "wechat_satisfaction_reviews_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wechat_satisfaction_reviews" ADD CONSTRAINT "wechat_satisfaction_reviews_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_coupon_campaigns" ADD CONSTRAINT "marketing_coupon_campaigns_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_coupon_issues" ADD CONSTRAINT "marketing_coupon_issues_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_coupon_issues" ADD CONSTRAINT "marketing_coupon_issues_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "marketing_coupon_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_promotion_channels" ADD CONSTRAINT "marketing_promotion_channels_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_promotion_listings" ADD CONSTRAINT "marketing_promotion_listings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_tenant58_orders" ADD CONSTRAINT "marketing_tenant58_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_capital_supervisions" ADD CONSTRAINT "marketing_capital_supervisions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_service_orders" ADD CONSTRAINT "business_service_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_app_subscriptions" ADD CONSTRAINT "business_app_subscriptions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patrol_rules" ADD CONSTRAINT "patrol_rules_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patrol_tasks" ADD CONSTRAINT "patrol_tasks_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patrol_tasks" ADD CONSTRAINT "patrol_tasks_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "patrol_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_verify_records" ADD CONSTRAINT "property_verify_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hotel_short_orders" ADD CONSTRAINT "hotel_short_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey (M1 additions)
ALTER TABLE "housings" ADD CONSTRAINT "housings_helper_member_id_fkey" FOREIGN KEY ("helper_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "housings" ADD CONSTRAINT "housings_creator_member_id_fkey" FOREIGN KEY ("creator_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_helper_member_id_fkey" FOREIGN KEY ("helper_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_room_butler_member_id_fkey" FOREIGN KEY ("room_butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_creator_member_id_fkey" FOREIGN KEY ("creator_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_helper_member_id_fkey" FOREIGN KEY ("helper_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "contract_treaties" ADD CONSTRAINT "contract_treaties_creator_member_id_fkey" FOREIGN KEY ("creator_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "finance_bills" ADD CONSTRAINT "finance_bills_helper_member_id_fkey" FOREIGN KEY ("helper_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "repair_work_orders" ADD CONSTRAINT "repair_work_orders_butler_member_id_fkey" FOREIGN KEY ("butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "patrol_rules" ADD CONSTRAINT "patrol_rules_butler_member_id_fkey" FOREIGN KEY ("butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "patrol_tasks" ADD CONSTRAINT "patrol_tasks_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "patrol_tasks" ADD CONSTRAINT "patrol_tasks_butler_member_id_fkey" FOREIGN KEY ("butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_previous_butler_member_id_fkey" FOREIGN KEY ("previous_butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_next_butler_member_id_fkey" FOREIGN KEY ("next_butler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "butler_assignment_records" ADD CONSTRAINT "butler_assignment_records_creator_member_id_fkey" FOREIGN KEY ("creator_member_id") REFERENCES "company_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_workers" ADD CONSTRAINT "supplier_workers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_workers" ADD CONSTRAINT "supplier_workers_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_creator_member_id_fkey" FOREIGN KEY ("creator_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_auditor_member_id_fkey" FOREIGN KEY ("auditor_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "decorate_reports" ADD CONSTRAINT "decorate_reports_reviewer_member_id_fkey" FOREIGN KEY ("reviewer_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "property_assets" ADD CONSTRAINT "property_assets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "property_assets" ADD CONSTRAINT "property_assets_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "property_assets" ADD CONSTRAINT "property_assets_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "property_assets" ADD CONSTRAINT "property_assets_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "store_fronts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_housing_id_fkey" FOREIGN KEY ("housing_id") REFERENCES "housings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_target_room_id_fkey" FOREIGN KEY ("target_room_id") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "property_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "goods_work_orders" ADD CONSTRAINT "goods_work_orders_handler_member_id_fkey" FOREIGN KEY ("handler_member_id") REFERENCES "company_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ============================================================================
-- mengine-rental: PostgreSQL 16+ Row-Level Security (RLS), Triggers,
-- Domain CHECK Constraints, and Partial Unique Indexes
-- Apply strictly AFTER 01-schema.sql via migrator role (mengine_migrator).
-- ============================================================================
--
-- ROLE SEPARATION CONTRACT:
--   * mengine_migrator : Owns tables & runs DDL migrations (`01-schema.sql`, `02-*.sql`).
--   * mengine_app      : Runtime connection pool role (NestJS + Workers).
--                        MUST be non-superuser and NOBYPASSRLS so FORCE RLS applies.
--
-- EXPLICITLY GLOBAL (NON-RLS) TABLES (4 tables):
--   1. user_accounts               (cross-company natural-person login identity)
--   2. refresh_sessions            (session & active company_id switcher)
--   3. platform_permission_catalog (shared 10-module + authCode tree)
--   4. platform_iot_brands         (shared 32 hardware vendor registry)
--
-- ALL OTHER 50 TABLES ARE TENANT-ISOLATED WITH ENABLE + FORCE ROW LEVEL SECURITY.
-- ============================================================================

-- 1. Role & Privilege Bootstrap (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mengine_app') THEN
    CREATE ROLE mengine_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO mengine_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mengine_app;
-- Financial audit log is append-only even at runtime privilege level:
REVOKE UPDATE, DELETE, TRUNCATE ON "financial_audit_logs" FROM mengine_app;

-- 2. Transaction-Local Tenant Context Function
-- Using NULLIF(..., '')::uuid ensures unset or reset local config yields NULL (deny all),
-- never throwing a cast exception under PgBouncer transaction pooling.
CREATE OR REPLACE FUNCTION app_current_company_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.current_company_id', true), '')::uuid;
$$;

-- 3. Controlled SECURITY DEFINER Login Helper for Multi-Company Selection
-- Executed immediately after credential verification BEFORE app.current_company_id is set.
CREATE OR REPLACE FUNCTION auth_list_user_companies(p_user_id uuid)
RETURNS TABLE (
  company_id uuid,
  company_code varchar,
  company_name varchar,
  member_id uuid,
  employment_status "EmploymentStatus"
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    c.id AS company_id,
    c.company_code,
    c.company_name,
    m.id AS member_id,
    m.employment_status
  FROM "company_members" m
  JOIN "companies" c ON c.id = m.company_id
  WHERE m.user_id = p_user_id
    AND c.status = 'ACTIVE'
    AND m.employment_status IN ('PROBATION', 'ACTIVE')
    AND m.is_disabled = false
  ORDER BY c.company_name ASC;
$$;

REVOKE ALL ON FUNCTION auth_list_user_companies(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_list_user_companies(uuid) TO mengine_app;

-- 4. Generic updated_at Trigger & Immutable Audit Guard
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'financial_audit_logs is append-only; UPDATE/DELETE is prohibited';
END;
$$;

DROP TRIGGER IF EXISTS trg_financial_audit_logs_immutable ON "financial_audit_logs";
CREATE TRIGGER trg_financial_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON "financial_audit_logs"
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

-- Attach updated_at trigger to all 41 mutable tables
DO $$
DECLARE
  t text;
  mutable_tables text[] := ARRAY[
    'companies', 'company_feature_flags', 'tenant_quota_ledgers', 'user_accounts',
    'company_cities', 'store_fronts', 'store_groups', 'org_departments', 'position_roles',
    'visible_range_policies', 'company_members', 'sys_dictionary_items',
    'legal_contract_subjects', 'business_rule_configs', 'user_view_preferences',
    'property_communities', 'housings', 'rooms', 'room_delivery_assets',
    'reserve_housings', 'reserve_customers', 'viewing_appointments',
    'contract_templates', 'ca_signature_channels', 'enterprise_contracts',
    'contract_treaties', 'tenant_blacklists', 'payment_merchant_wallets',
    'finance_bills', 'finance_bill_items', 'finance_flow_records',
    'entrust_payout_orders', 'invoice_records', 'approval_instances',
    'iot_vendor_accounts', 'smart_devices', 'lock_password_auths',
    'utility_rule_configs', 'repair_work_orders', 'wechat_complains',
    'checkout_sublease_requests', 'hr_payroll_batches',
    'hr_attendance_records', 'wechat_landlord_feedbacks', 'wechat_house_listings',
    'room_media_assets', 'room_memo_reminders', 'system_announcements',
    'admin_approval_applications', 'hr_job_duties', 'hr_outing_records',
    'hr_warehouses', 'hr_warehouse_items', 'wechat_announcements',
    'wechat_landlord_joins', 'wechat_satisfaction_reviews',
    'marketing_coupon_campaigns', 'marketing_coupon_issues',
    'marketing_promotion_channels', 'marketing_promotion_listings',
    'marketing_tenant58_orders', 'marketing_capital_supervisions',
    'business_service_orders', 'business_app_subscriptions',
    'patrol_rules', 'patrol_tasks', 'property_verify_records', 'hotel_short_orders',
    'butler_assignment_records', 'suppliers', 'supplier_workers',
    'decorate_reports', 'property_assets', 'goods_work_orders'
  ];
BEGIN
  FOREACH t IN ARRAY mutable_tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON %I;', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at();',
      t, t
    );
  END LOOP;
END
$$;

-- ============================================================================
-- 5. ENABLE + FORCE ROW LEVEL SECURITY ON ALL 50 TENANT TABLES
-- ============================================================================

-- Tenant root table (`companies` checks `id`)
ALTER TABLE "companies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "companies" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tenant_isolation_companies" ON "companies";
CREATE POLICY "tenant_isolation_companies" ON "companies"
  USING ("id" = app_current_company_id())
  WITH CHECK ("id" = app_current_company_id());

-- All 49 tenant-owned child tables (`company_id = app_current_company_id()`)
DO $$
DECLARE
  t text;
  tenant_tables text[] := ARRAY[
    'company_feature_flags',
    'tenant_quota_ledgers',
    'tenant_quota_transactions',
    'company_cities',
    'store_fronts',
    'store_groups',
    'org_departments',
    'position_roles',
    'position_permissions',
    'visible_range_policies',
    'company_members',
    'sys_dictionary_categories',
    'sys_dictionary_items',
    'legal_contract_subjects',
    'business_rule_configs',
    'user_view_preferences',
    'property_communities',
    'housings',
    'rooms',
    'room_delivery_assets',
    'reserve_housings',
    'reserve_customers',
    'viewing_appointments',
    'contract_templates',
    'ca_signature_channels',
    'enterprise_contracts',
    'contract_treaties',
    'contract_rent_stages',
    'tenant_blacklists',
    'fee_subjects',
    'payment_merchant_wallets',
    'finance_bills',
    'finance_bill_items',
    'finance_flow_records',
    'finance_flow_allocations',
    'entrust_payout_orders',
    'invoice_records',
    'approval_instances',
    'approval_step_records',
    'iot_vendor_accounts',
    'smart_devices',
    'lock_password_auths',
    'utility_rule_configs',
    'repair_work_orders',
    'wechat_complains',
    'checkout_sublease_requests',
    'hr_payroll_batches',
    'financial_audit_logs',
    'audit_todo_alerts',
    'domain_outbox_events',
    'hr_attendance_records',
    'wechat_landlord_feedbacks',
    'wechat_house_listings',
    'iot_meter_records',
    'room_media_assets',
    'room_follow_up_records',
    'room_memo_reminders',
    'system_announcements',
    'admin_approval_applications',
    'hr_job_duties',
    'hr_outing_records',
    'hr_warehouses',
    'hr_warehouse_items',
    'hr_warehouse_transactions',
    'wechat_announcements',
    'wechat_landlord_joins',
    'wechat_satisfaction_reviews',
    'marketing_coupon_campaigns',
    'marketing_coupon_issues',
    'marketing_promotion_channels',
    'marketing_promotion_listings',
    'marketing_tenant58_orders',
    'marketing_capital_supervisions',
    'business_service_orders',
    'business_app_subscriptions',
    'patrol_rules',
    'patrol_tasks',
    'property_verify_records',
    'hotel_short_orders',
    'butler_assignment_records',
    'suppliers',
    'supplier_workers',
    'decorate_reports',
    'property_assets',
    'goods_work_orders'
  ];
BEGIN
  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', 'tenant_isolation_' || t, t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING ("company_id" = app_current_company_id()) WITH CHECK ("company_id" = app_current_company_id());',
      'tenant_isolation_' || t, t
    );
  END LOOP;
END
$$;

-- ============================================================================
-- 6. DOMAIN INTEGRITY CHECK CONSTRAINTS (MONEY, DATES, QUOTAS, PAYOUT EQUATION)
-- ============================================================================

ALTER TABLE "tenant_quota_ledgers"
  ADD CONSTRAINT "chk_quota_ledger_bounds"
  CHECK (
    "total_purchased" >= 0
    AND "used_amount" >= 0
    AND "reserved_amount" >= 0
    AND ("used_amount" + "reserved_amount") <= "total_purchased"
  );

ALTER TABLE "visible_range_policies"
  ADD CONSTRAINT "chk_visible_range_refine_mode"
  CHECK ("view_refine_data_mode" IN (1, 2, 3));

ALTER TABLE "visible_range_policies"
  ADD CONSTRAINT "chk_visible_range_primary_scope_mode"
  CHECK ("primary_scope_mode" IN ('ALL', 'SELF_RELATED'));

ALTER TABLE "rooms"
  ADD CONSTRAINT "chk_room_non_negative_prices"
  CHECK (
    "pricing_amount" >= 0
    AND ("low_price_amount" IS NULL OR "low_price_amount" >= 0)
    AND ("owner_floor_price" IS NULL OR "owner_floor_price" >= 0)
    AND "vacant_days" >= 0
    AND "cumulative_vacant_days" >= 0
    AND "weg_arrears_days" >= 0
  );

ALTER TABLE "contract_treaties"
  ADD CONSTRAINT "chk_contract_treaty_invariants"
  CHECK (
    "contract_end" >= "contract_start"
    AND ("lease_end" IS NULL OR "lease_start" IS NULL OR "lease_end" >= "lease_start")
    AND "rent_price" >= 0
    AND "deposit_money" >= 0
    AND "free_rent_days" >= 0
  );

ALTER TABLE "contract_rent_stages"
  ADD CONSTRAINT "chk_rent_stage_bounds"
  CHECK (
    "end_date" >= "start_date"
    AND "pay_count" >= 1
    AND "free_rent_days" >= 0
    AND "stage_amount" >= 0
  );

ALTER TABLE "enterprise_contracts"
  ADD CONSTRAINT "chk_enterprise_contract_bounds"
  CHECK (
    "contract_end" >= "contract_start"
    AND "bundle_count" >= 1
    AND "rent_price_per_period" >= 0
    AND "deposit_money" >= 0
  );

ALTER TABLE "payment_merchant_wallets"
  ADD CONSTRAINT "chk_wallet_non_negative_balances"
  CHECK (
    "channel_fee_rate" >= 0
    AND "able_balance" >= 0
    AND "freeze_balance" >= 0
    AND "settling_able_balance" >= 0
    AND "settling_freeze_balance" >= 0
  );

ALTER TABLE "finance_bills"
  ADD CONSTRAINT "chk_finance_bill_amounts"
  CHECK (
    "receivable_amount" >= 0
    AND "real_amount" >= 0
    AND "debt_amount" >= 0
    AND "late_fee_amount" >= 0
    AND "service_fee_amount" >= 0
    AND "overdue_days" >= 0
    AND ("bill_period_end" IS NULL OR "bill_period_start" IS NULL OR "bill_period_end" >= "bill_period_start")
  );

ALTER TABLE "finance_bill_items"
  ADD CONSTRAINT "chk_finance_bill_item_deductions"
  CHECK (
    "amount" >= 0
    AND "real_amount" >= 0
    AND "coupon_money" >= 0
    AND "earnest_money" >= 0
    AND "arrears_carry_money" >= 0
    AND "discount_money" >= 0
    AND "rent_free_money" >= 0
    AND "unfinance_money" >= 0
    AND "late_money" >= 0
    AND "reduction_late_money" >= 0
  );

ALTER TABLE "finance_flow_records"
  ADD CONSTRAINT "chk_finance_flow_amounts"
  CHECK (
    "trade_amount" > 0
    AND "late_amount" >= 0
    AND "company_service_fee" >= 0
    AND "tenant_service_fee" >= 0
    AND "payee_service_fee" >= 0
    AND "coupon_applied" >= 0
    AND "earnest_applied" >= 0
  );

ALTER TABLE "finance_flow_allocations"
  ADD CONSTRAINT "chk_flow_allocation_positive"
  CHECK ("allocated_amount" > 0);

-- Exact 4-stage net payout conservation law
ALTER TABLE "entrust_payout_orders"
  ADD CONSTRAINT "chk_entrust_payout_4stage_conservation"
  CHECK (
    "should_amount" >= 0
    AND "platform_fee" >= 0
    AND "channel_fee" >= 0
    AND "final_net_amount" >= 0
    AND "final_net_amount" = ("should_amount" - "platform_fee" - "channel_fee")
  );

ALTER TABLE "invoice_records"
  ADD CONSTRAINT "chk_invoice_positive_amount"
  CHECK ("invoice_amount" > 0);

ALTER TABLE "utility_rule_configs"
  ADD CONSTRAINT "chk_utility_rule_bounds"
  CHECK (
    "base_price" >= 0
    AND "surcharge_price" >= 0
    AND ("hot_water_price" IS NULL OR "hot_water_price" >= 0)
    AND "protection_start_hour" BETWEEN 0 AND 23
    AND "protection_end_hour" BETWEEN 0 AND 23
    AND "bill_overdue_days" >= 0
    AND "cut_threshold" >= 0
    AND "low_alert_threshold" >= 0
    AND ("max_power_watts" IS NULL OR "max_power_watts" > 0)
  );

ALTER TABLE "repair_work_orders"
  ADD CONSTRAINT "chk_work_order_costs"
  CHECK (
    "collect_cost" >= 0
    AND "parts_cost" >= 0
    AND ("tenant_comment_rating" IS NULL OR "tenant_comment_rating" BETWEEN 1 AND 5)
  );

ALTER TABLE "admin_approval_applications"
  ADD CONSTRAINT "chk_admin_app_amounts"
  CHECK (
    "duration_hours" >= 0
    AND "deduct_amount" >= 0
    AND "amount" >= 0
  );

ALTER TABLE "hr_job_duties"
  ADD CONSTRAINT "chk_hr_duty_amounts"
  CHECK (
    "reward_amount" >= 0
    AND "penalty_amount" >= 0
    AND "reward_count" >= 0
    AND "penalty_count" >= 0
  );

ALTER TABLE "hr_warehouse_items"
  ADD CONSTRAINT "chk_warehouse_item_bounds"
  CHECK (
    "unit_price" >= 0
    AND "current_qty" >= 0
    AND "min_alert_qty" >= 0
  );

ALTER TABLE "hr_warehouse_transactions"
  ADD CONSTRAINT "chk_warehouse_tx_bounds"
  CHECK (
    "quantity" > 0
    AND "before_qty" >= 0
    AND "after_qty" >= 0
    AND "unit_price" >= 0
    AND "total_amount" >= 0
  );

ALTER TABLE "wechat_satisfaction_reviews"
  ADD CONSTRAINT "chk_wechat_review_scores"
  CHECK (
    "overall_score" BETWEEN 1 AND 5
    AND "response_score" BETWEEN 1 AND 5
    AND "attitude_score" BETWEEN 1 AND 5
    AND "professional_score" BETWEEN 1 AND 5
  );

ALTER TABLE "marketing_coupon_campaigns"
  ADD CONSTRAINT "chk_marketing_coupon_campaign_bounds"
  CHECK (
    "face_value" > 0
    AND "min_spend_amount" >= 0
    AND "total_quota" >= "issued_count"
    AND "issued_count" >= "used_count"
    AND "used_count" >= 0
    AND "valid_to" >= "valid_from"
  );

ALTER TABLE "marketing_coupon_issues"
  ADD CONSTRAINT "chk_marketing_coupon_issue_face"
  CHECK ("face_value" > 0);

ALTER TABLE "marketing_promotion_listings"
  ADD CONSTRAINT "chk_marketing_promotion_listing_bounds"
  CHECK (
    "listed_price" >= 0
    AND "views_count" >= 0
    AND "inquiries_count" >= 0
  );

ALTER TABLE "marketing_tenant58_orders"
  ADD CONSTRAINT "chk_marketing_tenant58_order_bounds"
  CHECK (
    "monthly_rent" >= 0
    AND "lease_months" > 0
  );

ALTER TABLE "marketing_capital_supervisions"
  ADD CONSTRAINT "chk_marketing_capital_supervision_bounds"
  CHECK (
    "supervised_amount" >= 0
    AND "released_amount" >= 0
    AND "pending_amount" >= 0
    AND "released_amount" <= "supervised_amount"
  );

ALTER TABLE "business_service_orders"
  ADD CONSTRAINT "chk_business_service_order_bounds"
  CHECK (
    "quantity" > 0
    AND "unit_price" >= 0
    AND "total_amount" >= 0
    AND "quota_delta" >= 0
  );

ALTER TABLE "patrol_tasks"
  ADD CONSTRAINT "chk_patrol_task_score_range"
  CHECK ("score" BETWEEN 0 AND 100);

ALTER TABLE "hotel_short_orders"
  ADD CONSTRAINT "chk_hotel_short_order_bounds"
  CHECK (
    "check_out_date" >= "check_in_date"
    AND "nights" > 0
    AND "nightly_rate" >= 0
    AND "total_amount" >= 0
    AND "deposit_amount" >= 0
    AND "paid_amount" >= 0
  );

ALTER TABLE "housings"
  ADD CONSTRAINT "chk_housing_classification_invariants"
  CHECK (
    "trust_type" IN ('LEASED_FROM_LANDLORD', 'SELF_OWNED')
    AND "landlord_nature" IN ('PERSONAL', 'ENTERPRISE')
    AND "landlord_contact_type" IN ('MOBILE', 'LANDLINE')
  );

ALTER TABLE "contract_treaties"
  ADD CONSTRAINT "chk_contract_treaty_m1_terms"
  CHECK (
    "counterparty_nature" IN ('PERSONAL', 'ENTERPRISE')
    AND "advance_type" IN ('ADVANCE', 'POSTPONE', 'FIXED')
    AND "advance_days" >= 0
    AND ("fixed_day" IS NULL OR ("fixed_day" BETWEEN 1 AND 31))
    AND "give_days" >= 0
    AND "free_rent_type" BETWEEN 0 AND 5
    AND "escalation_type" BETWEEN 0 AND 3
    AND ("repair_plan_days" IS NULL OR "repair_plan_days" >= 0)
    AND ("repair_plan_amount" IS NULL OR "repair_plan_amount" >= 0)
  );

ALTER TABLE "butler_assignment_records"
  ADD CONSTRAINT "chk_butler_assign_scope"
  CHECK (
    "target_scope" IN ('HOUSING', 'ROOM')
    AND ("target_scope" = 'HOUSING' OR "room_id" IS NOT NULL)
    AND "insert_type" IN (0, 1, 2, 3)
    AND ("cover_type" IS NULL OR "cover_type" IN (1, 2))
  );

ALTER TABLE "decorate_reports"
  ADD CONSTRAINT "chk_decorate_report_bounds"
  CHECK (
    "decorate_status" IN ('DECORATED', 'NO_DECORATION_PENDING', 'NO_DECORATION_UNNEEDED')
    AND "audit_status" IN ('PENDING_SUBMIT', 'PENDING_AUDIT', 'AUDIT_REJECTED', 'PENDING_RECHECK', 'RECHECK_REJECTED', 'APPROVED')
    AND "ledger_status" IN ('PENDING_LEDGER', 'POSTED')
    AND "decorate_total_amount" >= 0
    AND "plan_count" >= 0
    AND ("end_date" IS NULL OR "start_date" IS NULL OR "end_date" >= "start_date")
  );

ALTER TABLE "property_assets"
  ADD CONSTRAINT "chk_property_asset_bounds"
  CHECK (
    "quantity" > 0
    AND "unit_price" >= 0
    AND "total_value" >= 0
  );

ALTER TABLE "goods_work_orders"
  ADD CONSTRAINT "chk_goods_work_order_bounds"
  CHECK (
    "operation_type" IN ('ADD_ITEM', 'REMOVE_ITEM', 'REPLACE_ITEM')
    AND "quantity" > 0
    AND "unit_price" >= 0
    AND "total_amount" >= 0
  );

-- ============================================================================
-- 7. PARTIAL UNIQUE INDEXES FOR SOFT-DELETE, CONCURRENCY & IDEMPOTENCY
-- ============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS "uq_housings_active_house_code"
  ON "housings" ("company_id", "house_code")
  WHERE "deleted_at" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_rooms_active_number"
  ON "rooms" ("company_id", "housing_id", "room_number")
  WHERE "deleted_at" IS NULL;

-- Guarantees at most 1 active tenant contract per room at any time
CREATE UNIQUE INDEX IF NOT EXISTS "uq_active_tenant_contract_per_room"
  ON "contract_treaties" ("company_id", "room_id")
  WHERE "rent_type" = 'TENANT_RECEIVABLE'
    AND "room_id" IS NOT NULL
    AND "deleted_at" IS NULL
    AND "contract_status" IN ('ACTIVE', 'CHECKING_OUT');

CREATE UNIQUE INDEX IF NOT EXISTS "uq_finance_flow_idempotency"
  ON "finance_flow_records" ("company_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_entrust_payout_idempotency"
  ON "entrust_payout_orders" ("company_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_quota_tx_idempotency"
  ON "tenant_quota_transactions" ("company_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_legal_subject_default"
  ON "legal_contract_subjects" ("company_id")
  WHERE "is_default" = true AND "is_active" = true;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_user_view_default"
  ON "user_view_preferences" (
    "company_id",
    "view_code",
    "scope",
    COALESCE("member_id", '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE "is_default" = true;

-- 3. Per-Tenant Bootstrap Function (run inside tenant onboarding transaction)
-- Expects app.current_company_id = p_company_id if executed under mengine_app.
CREATE OR REPLACE FUNCTION seed_company_defaults(p_company_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_cat_landlord uuid;
  v_cat_tenant   uuid;
  v_cat_lease    uuid;
  v_cat_finance  uuid;
  v_cat_repair   uuid;
  v_cat_wechat   uuid;
  v_cat_other    uuid;
  v_admin_pos_id uuid;
BEGIN
  -- 3.1 Seven Top Dictionary Categories
  INSERT INTO "sys_dictionary_categories" ("company_id", "category_code", "category_name", "sort_order")
  VALUES
    (p_company_id, 'landlord', '房东字典', 10),
    (p_company_id, 'tenant',   '租客字典', 20),
    (p_company_id, 'lease',    '租赁字典', 30),
    (p_company_id, 'finance',  '财务字典', 40),
    (p_company_id, 'repair',   '维修保洁', 50),
    (p_company_id, 'wechat',   '微信字典', 60),
    (p_company_id, 'other',    '其它字典', 70)
  ON CONFLICT ("company_id", "category_code") DO NOTHING;

  SELECT "id" INTO v_cat_landlord FROM "sys_dictionary_categories" WHERE "company_id" = p_company_id AND "category_code" = 'landlord';
  SELECT "id" INTO v_cat_tenant   FROM "sys_dictionary_categories" WHERE "company_id" = p_company_id AND "category_code" = 'tenant';
  SELECT "id" INTO v_cat_lease    FROM "sys_dictionary_categories" WHERE "company_id" = p_company_id AND "category_code" = 'lease';
  SELECT "id" INTO v_cat_finance  FROM "sys_dictionary_categories" WHERE "company_id" = p_company_id AND "category_code" = 'finance';
  SELECT "id" INTO v_cat_repair   FROM "sys_dictionary_categories" WHERE "company_id" = p_company_id AND "category_code" = 'repair';
  SELECT "id" INTO v_cat_wechat   FROM "sys_dictionary_categories" WHERE "company_id" = p_company_id AND "category_code" = 'wechat';
  SELECT "id" INTO v_cat_other    FROM "sys_dictionary_categories" WHERE "company_id" = p_company_id AND "category_code" = 'other';

  -- 3.2 Baseline System Dictionary Items across the 29 Standard dict_codes
  INSERT INTO "sys_dictionary_items" ("company_id", "category_id", "dict_code", "item_key", "item_label", "sort_order", "is_system")
  VALUES
    -- Landlord domain (4 dict_codes: housing_other_withdraw, housing_cover_other_withdraw, housing_other_info, house_type)
    (p_company_id, v_cat_landlord, 'house_type', 'roughcast', '毛坯房', 1, true),
    (p_company_id, v_cat_landlord, 'house_type', 'simple',    '简装房', 2, true),
    (p_company_id, v_cat_landlord, 'house_type', 'remodeled', '改装房', 3, true),
    (p_company_id, v_cat_landlord, 'house_type', 'fine',      '精装房', 4, true),
    (p_company_id, v_cat_landlord, 'housing_other_withdraw', 'property_fee', '物业费扣款', 1, true),
    (p_company_id, v_cat_landlord, 'housing_cover_other_withdraw', 'utility_reimburse', '水电代付费用', 1, true),
    (p_company_id, v_cat_landlord, 'housing_other_info', 'ownership_cert', '产权证备案备注', 1, true),

    -- Tenant domain (5 dict_codes)
    (p_company_id, v_cat_tenant, 'tenants_other_cost', 'service_cost', '服务费', 1, true),
    (p_company_id, v_cat_tenant, 'tenants_other_cost', 'property_cost', '物管费', 2, true),
    (p_company_id, v_cat_tenant, 'tenants_other_deposit', 'key_cost', '钥匙押金', 1, true),
    (p_company_id, v_cat_tenant, 'tenants_other_deposit', 'card_cost', '水电气卡押金', 2, true),
    (p_company_id, v_cat_tenant, 'coupon_name', 'first_month_discount', '首月租金减免券', 1, true),
    (p_company_id, v_cat_tenant, 'tenant_checkout_type', 'normal_expire', '正常到期退房', 1, true),
    (p_company_id, v_cat_tenant, 'tenant_checkout_type', 'early_breach', '违约提前退房', 2, true),
    (p_company_id, v_cat_tenant, 'tenant_checkout_type', 'sublease_transfer', '转租换人退房', 3, true),
    (p_company_id, v_cat_tenant, 'tenants_other_info', 'emergency_contact', '紧急联系人备注', 1, true),

    -- Lease domain (7 dict_codes + reserve dictionaries)
    (p_company_id, v_cat_lease, 'source_of_channel', '58_city', '58同城', 1, true),
    (p_company_id, v_cat_lease, 'source_of_channel', 'xianyu', '闲鱼', 2, true),
    (p_company_id, v_cat_lease, 'source_of_channel', 'referral', '老租客转介绍', 3, true),
    (p_company_id, v_cat_lease, 'source_of_channel', 'miniapp', '小程序/公众号', 4, true),
    (p_company_id, v_cat_lease, 'renovation_progress', 'ready', '装修已完工', 1, true),
    (p_company_id, v_cat_lease, 'broadband_service_provider', 'telecom', '中国电信', 1, true),
    (p_company_id, v_cat_lease, 'follow_up_mode', 'wechat_call', '微信/电话回访', 1, true),
    (p_company_id, v_cat_lease, 'house_tag', 'near_subway', '近地铁', 1, true),
    (p_company_id, v_cat_lease, 'house_tag', 'private_bath', '独卫', 2, true),
    (p_company_id, v_cat_lease, 'demand_type', 'whole_demand', '整租、不限', 1, true),
    (p_company_id, v_cat_lease, 'demand_type', 'join_demand', '合租单间', 2, true),
    (p_company_id, v_cat_lease, 'joint_room_type', 'master_bedroom', '主卧带独卫', 1, true),
    (p_company_id, v_cat_lease, 'reserve_lease_purpose', 'lease_self_occupation', '自住', 1, true),
    (p_company_id, v_cat_lease, 'reserve_lease_purpose', 'lease_work', '办公', 2, true),
    (p_company_id, v_cat_lease, 'reserve_lease_purpose', 'lease_dormitory', '宿舍', 3, true),

    -- Finance domain (6 dict_codes)
    (p_company_id, v_cat_finance, 'income_expend_method', 'wechat_pay', '微信线上支付', 1, true),
    (p_company_id, v_cat_finance, 'income_expend_method', 'alipay', '支付宝', 2, true),
    (p_company_id, v_cat_finance, 'income_expend_method', 'bank_transfer', '银行转账', 3, true),
    (p_company_id, v_cat_finance, 'income_classify', 'operating_income', '主营租赁收入', 1, true),
    (p_company_id, v_cat_finance, 'expend_classify', 'rent_deposit_out', '房租或押金类支出', 1, true),
    (p_company_id, v_cat_finance, 'water_electric_gas', 'electricity_fee', '电费', 1, true),
    (p_company_id, v_cat_finance, 'water_electric_gas', 'water_fee', '冷水费', 2, true),
    (p_company_id, v_cat_finance, 'water_electric_gas', 'hot_water_fee', '热水费', 3, true),
    (p_company_id, v_cat_finance, 'water_electric_gas', 'gas_fee', '燃气费', 4, true),
    (p_company_id, v_cat_finance, 'company_other_income', 'company_misc', '公司其他收支', 1, true),
    (p_company_id, v_cat_finance, 'financial_institution', 'icbc', '中国工商银行', 1, true),

    -- Repair & Cleaning (2 dict_codes)
    (p_company_id, v_cat_repair, 'cleanup_type', 'routine_clean', '保洁退房打扫', 1, true),
    (p_company_id, v_cat_repair, 'repair_type', 'plumbing_elec', '水电维修', 1, true),

    -- WeChat (2 dict_codes)
    (p_company_id, v_cat_wechat, 'landlord_join_state', 'entrust_host', '全权委托托管', 1, true),
    (p_company_id, v_cat_wechat, 'landlord_join_progress_result', 'intent_confirmed', '已约上门勘房', 1, true),

    -- Other Admin (dict_codes)
    (p_company_id, v_cat_other, 'register_return', 'inspection_trip', '外勤看房/巡房', 1, true),
    (p_company_id, v_cat_other, 'storage_goods_type', 'appliance', '家用电器', 1, true),
    (p_company_id, v_cat_other, 'storage_goods_source', 'central_purchase', '集中采购', 1, true),
    (p_company_id, v_cat_other, 'storage_name', 'main_warehouse', '中心总库房', 1, true),
    (p_company_id, v_cat_lease, 'decorate_type', 'hard_decorate', '精装改造', 1, true),
    (p_company_id, v_cat_lease, 'decorate_type', 'soft_furnishing', '软装配齐', 2, true),
    (p_company_id, v_cat_repair, 'supplier_type', 'repair_service', '维修服务商', 1, true),
    (p_company_id, v_cat_repair, 'supplier_type', 'cleaning_service', '保洁服务商', 2, true),
    (p_company_id, v_cat_repair, 'supplier_type', 'decorate_team', '装修工程队', 3, true)
  ON CONFLICT ("company_id", "dict_code", "item_key") DO NOTHING;

  -- 3.3 Standard 7-Group Fee Subject Tree (121, 104, 57, 56, 122, 38, 102)
  INSERT INTO "fee_subjects" ("company_id", "level", "group_code", "subject_code", "subject_name", "trade_direction", "is_system_default", "sort_order")
  VALUES
    (p_company_id, 2, '121', 'rent',             '房租',               'RECEIVABLE', true, 10),
    (p_company_id, 2, '121', 'overdue_rent',     '超期房租',           'RECEIVABLE', true, 11),
    (p_company_id, 2, '121', 'deposit',          '押金',               NULL,         true, 12),
    (p_company_id, 2, '121', 'earnest',          '定金',               NULL,         true, 13),
    (p_company_id, 2, '121', 'coupon_deduct',    '抵扣代金券',         NULL,         true, 14),
    (p_company_id, 2, '121', 'late_fee',         '逾期违约金',         'RECEIVABLE', true, 15),
    (p_company_id, 2, '121', 'repair_charge',    '维修赔偿/收费',      NULL,         true, 16),
    (p_company_id, 2, '121', 'clean_charge',     '保洁费',             NULL,         true, 17),
    (p_company_id, 2, '121', 'platform_tech_fee','信息技术服务费',     'PAYABLE',    true, 18),
    (p_company_id, 2, '121', 'channel_fee',      '收款方/通道服务费',  'PAYABLE',    true, 19),
    (p_company_id, 2, '104', 'electricity_fee',  '电费',               NULL,         true, 20),
    (p_company_id, 2, '104', 'cold_water_fee',   '冷水费',             NULL,         true, 21),
    (p_company_id, 2, '104', 'hot_water_fee',    '热水费',             NULL,         true, 22),
    (p_company_id, 2, '104', 'gas_fee',          '燃气费',             NULL,         true, 23),
    (p_company_id, 2, '57',  'tenant_service',   '租客服务费',         'RECEIVABLE', true, 30),
    (p_company_id, 2, '57',  'tenant_mgmt',      '租客物管费',         'RECEIVABLE', true, 31),
    (p_company_id, 2, '56',  'owner_mgmt_deduct','房东物业费扣款',     'RECEIVABLE', true, 40),
    (p_company_id, 2, '56',  'owner_repair_deduct','房东维修费扣款',   'RECEIVABLE', true, 41),
    (p_company_id, 2, '122', 'other_misc',       '公司其他收支',       NULL,         true, 50),
    (p_company_id, 2, '38',  'salary_bonus',     '薪酬奖金类支出',     'PAYABLE',    true, 60),
    (p_company_id, 2, '102', 'landlord_rent',    '支付房东租金',       'PAYABLE',    true, 70),
    (p_company_id, 2, '102', 'landlord_utility', '支付房东水电物业费', 'PAYABLE',    true, 71)
  ON CONFLICT ("company_id", "group_code", "subject_code") DO NOTHING;

  -- 3.4 Default Company-Wide Business Rules (Inheritance Root Layer)
  INSERT INTO "business_rule_configs" ("company_id", "scope_type", "scope_id", "rule_domain", "business_type", "rule_key", "rule_payload")
  VALUES
    (p_company_id, 'COMPANY', p_company_id, 'RENTAL_DEFAULT', 'CENTRALIZED', 'rental_defaults:CENTRALIZED', '{"tenantsAdvanceDays": 15, "landlordAdvanceDays": 7, "defaultDepositMonths": 1, "alignLandlordExpireDate": false, "burnHouseWarnDays": 30, "houseCodePrefix": "FY-", "tenantAgeLimitEnabled": false}'::jsonb),
    (p_company_id, 'COMPANY', p_company_id, 'RENTAL_DEFAULT', 'WHOLE',       'rental_defaults:WHOLE',       '{"tenantsAdvanceDays": 15, "landlordAdvanceDays": 7, "defaultDepositMonths": 1, "alignLandlordExpireDate": false, "burnHouseWarnDays": 30, "houseCodePrefix": "FY-", "tenantAgeLimitEnabled": false}'::jsonb),
    (p_company_id, 'COMPANY', p_company_id, 'RENTAL_DEFAULT', 'JOINT',       'rental_defaults:JOINT',       '{"tenantsAdvanceDays": 15, "landlordAdvanceDays": 7, "defaultDepositMonths": 1, "alignLandlordExpireDate": true, "burnHouseWarnDays": 21, "houseCodePrefix": "FY-", "tenantAgeLimitEnabled": false}'::jsonb),
    (p_company_id, 'COMPANY', p_company_id, 'AUDIT_GATE',     NULL,          'contract_gates',  '{"tenantsBefore": false, "tenantsAfter": true, "housingBefore": false, "housingAfter": true, "reserveTakeRoomApprove": false}'::jsonb),
    (p_company_id, 'COMPANY', p_company_id, 'FINANCE_POLICY', NULL,          'finance_controls','{"reviewRequired": true, "auditRequired": true, "cashierRequired": true, "finalAuditRequired": true, "forbidModifyReceivable": true, "forbidDirectDeleteFlow": true, "requireReceiptImage": true}'::jsonb)
  ON CONFLICT ("company_id", "scope_type", "scope_id", "rule_domain", "rule_key") DO NOTHING;

  -- 3.5 Default SuperAdmin Position + Full 16-Flag Visibility Policy
  INSERT INTO "position_roles" ("company_id", "role_code", "role_name", "description", "is_super_manager", "data_range", "view_housing_data_mode", "updated_by_name")
  VALUES (p_company_id, 'SUPER_ADMIN', '管理员', '此职位由系统生成，拥有系统全部功能与数据权限', true, 'COMPANY', 1, '系统创建')
  ON CONFLICT ("company_id", "role_code") DO UPDATE SET
    "description" = EXCLUDED."description",
    "updated_by_name" = EXCLUDED."updated_by_name";

  SELECT "id" INTO v_admin_pos_id
  FROM "position_roles"
  WHERE "company_id" = p_company_id AND "role_code" = 'SUPER_ADMIN';

  INSERT INTO "visible_range_policies" (
    "company_id", "position_id", "view_refine_data_mode",
    "can_see_other_deposit_status", "can_see_other_treat_checkout",
    "can_see_other_treat_barter", "can_see_other_treat_sublease", "can_see_room_is_freeze",
    "other_store_not_rented", "other_store_oneself_deposit_status",
    "other_store_oneself_already_rented", "other_store_oneself_already_received",
    "other_store_other_treat_checkout", "other_store_other_treat_barter",
    "other_store_other_treat_sublease", "other_store_room_is_freeze"
  )
  VALUES (
    p_company_id, v_admin_pos_id, 3,
    true, true, true, true, true,
    true, true, true, true, true, true, true, true
  )
  ON CONFLICT ("position_id") DO NOTHING;
END;
$$;

-- Grants previously applied by bootstrap-db.ts after the reference seed.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mengine_app;
GRANT EXECUTE ON FUNCTION seed_company_defaults(uuid) TO mengine_app;

-- On a real `migrate deploy`, Prisma creates _prisma_migrations before this file runs,
-- and the blanket table grant inside 02-rls would let mengine_app rewrite that history.
-- Shadow-database replay does not create _prisma_migrations, so the revoke must be conditional.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON TABLE public._prisma_migrations FROM mengine_app';
  END IF;
END
$$;
