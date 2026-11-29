-- 空置维修 / 登记保洁表单补两个可空列：报修物品与期望时间段。
-- 旧行保持 NULL；报修物品、时间段不在表单出现时不写，也不回填默认值。
ALTER TABLE "repair_work_orders" ADD COLUMN "repair_item_label" VARCHAR(80);
ALTER TABLE "repair_work_orders" ADD COLUMN "time_slot" VARCHAR(32);
