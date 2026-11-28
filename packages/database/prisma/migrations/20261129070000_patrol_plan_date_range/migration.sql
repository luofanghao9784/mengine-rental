-- 巡房计划补计划起止日期，供「计划巡房日期」列显示真实区间；同时给只勾了房源查看权限的已有职位补巡房查看权限。
-- patrol_rules 与 position_permissions 在基线迁移里已经 ENABLE + FORCE ROW LEVEL SECURITY，这里不改策略。

ALTER TABLE "patrol_rules"
  ADD COLUMN "plan_start_date" DATE,
  ADD COLUMN "plan_end_date" DATE;

-- 巡房页的查看与导出改由 lease:patrol:view 控制。权限目录本来由 seed 写入，
-- 这里补一次幂等插入，保证后面的补发语句在只跑过迁移的库里也成立。
INSERT INTO "platform_permission_catalog" ("module_code", "auth_code", "name", "oper_type", "route_path", "sort_order")
VALUES ('lease', 'lease:patrol:view', '查看巡房记录与计划', 'MENU', NULL, 41)
ON CONFLICT ("auth_code") DO NOTHING;

-- 升级前只持有 lease:housing:view 的职位补一条巡房查看权限，升级后仍能进入巡房页。
INSERT INTO "position_permissions" ("company_id", "position_id", "permission_id", "auth_code")
SELECT src."company_id", src."position_id", catalog."id", 'lease:patrol:view'
FROM "position_permissions" AS src
JOIN "platform_permission_catalog" AS catalog ON catalog."auth_code" = 'lease:patrol:view'
WHERE src."auth_code" = 'lease:housing:view'
  AND NOT EXISTS (
    SELECT 1
    FROM "position_permissions" AS dst
    WHERE dst."position_id" = src."position_id"
      AND dst."auth_code" = 'lease:patrol:view'
  )
ON CONFLICT ("position_id", "auth_code") DO NOTHING;
