-- 工单记录当前待批入账申请实例 ID，避免旧实例仅凭自身快照出账。
-- 旧行保持 NULL，由审批端按「唯一可处理实例」兼容；无法唯一识别时整笔回滚。
ALTER TABLE "repair_work_orders" ADD COLUMN "credit_post_approval_id" UUID;