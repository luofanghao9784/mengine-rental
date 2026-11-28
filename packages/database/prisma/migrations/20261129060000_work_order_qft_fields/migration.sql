-- 维修 / 保洁工单补两列可空时间。旧行保持 NULL，不改已有列，也不新开表。
-- 审核入账、是否允许直接进门、派单人分别复用 credit_post_status、direct_enter_repair、dispatcher_member_id。
ALTER TABLE "repair_work_orders" ADD COLUMN "visit_rating_at" TIMESTAMPTZ(6);
ALTER TABLE "repair_work_orders" ADD COLUMN "dispatch_at" TIMESTAMPTZ(6);
