BEGIN;

ALTER TABLE public.user_view_preferences ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

-- 迁移角色在同一事务的表锁内处理所有租户。应用角色仍受原有 RLS 策略限制。
ALTER TABLE public.user_view_preferences NO FORCE ROW LEVEL SECURITY;

-- 历史副本连同原 ID、全部配置、时间戳和保留记录的 ID 一起归档。
-- 归档独立于应用角色有默认读写权限的 public schema，仅供迁移管理员恢复。
CREATE SCHEMA IF NOT EXISTS mengine_archive;
CREATE TABLE mengine_archive.user_view_preferences_20261130 (
  LIKE public.user_view_preferences,
  retained_view_id uuid NOT NULL,
  PRIMARY KEY (id)
);
REVOKE ALL ON mengine_archive.user_view_preferences_20261130 FROM PUBLIC, mengine_app;

WITH ranked AS (
  SELECT id, first_value(id) OVER (
    PARTITION BY company_id, member_id, view_code
    ORDER BY is_default DESC, sort_order, updated_at DESC, id
  ) AS retained_view_id
  FROM public.user_view_preferences
  -- 同一成员的多个自定义工作台视图共用 WORKBENCH_VIEW，各自保留原 ID 和卡片配置。
  WHERE scope = 'PERSONAL' AND member_id IS NOT NULL AND view_code <> 'WORKBENCH_VIEW'
), moved AS (
  DELETE FROM public.user_view_preferences AS v USING ranked
  WHERE v.id = ranked.id AND v.id <> ranked.retained_view_id
  RETURNING v.*, ranked.retained_view_id
)
INSERT INTO mengine_archive.user_view_preferences_20261130 SELECT * FROM moved;

ALTER TABLE public.user_view_preferences FORCE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX uq_user_view_personal_setting
  ON public.user_view_preferences (company_id, member_id, view_code)
  WHERE scope = 'PERSONAL' AND member_id IS NOT NULL AND view_code <> 'WORKBENCH_VIEW';

COMMIT;

/*
仅供已执行旧版迁移的隔离库手工恢复。未执行旧版的库直接部署本文件即可。
由表所有者在同一事务中替换索引并按原 ID 恢复。归档留存，遇到 ID 或约束冲突时回滚核对。

BEGIN;
ALTER TABLE public.user_view_preferences NO FORCE ROW LEVEL SECURITY;
DROP INDEX public.user_view_preferences_company_id_view_code_scope_member_id_key;
CREATE UNIQUE INDEX uq_user_view_personal_setting
  ON public.user_view_preferences (company_id, member_id, view_code)
  WHERE scope = 'PERSONAL' AND member_id IS NOT NULL AND view_code <> 'WORKBENCH_VIEW';
INSERT INTO public.user_view_preferences
  (id, company_id, view_code, scope, member_id, view_name, is_default, row_height,
   filter_config, column_config, sort_order, created_at, updated_at, version)
SELECT id, company_id, view_code, scope, member_id, view_name, is_default, row_height,
       filter_config, column_config, sort_order, created_at, updated_at, version
FROM mengine_archive.user_view_preferences_20261130
WHERE view_code = 'WORKBENCH_VIEW' AND scope = 'PERSONAL' AND member_id IS NOT NULL;
ALTER TABLE public.user_view_preferences FORCE ROW LEVEL SECURITY;
COMMIT;
*/
