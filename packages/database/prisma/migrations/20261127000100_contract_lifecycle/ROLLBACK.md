# 合同生命周期迁移回滚

1. 先回退应用到此迁移发布前的版本，确认所有应用实例均已完成回退。
2. 执行下列 SQL，恢复 `seed_company_defaults` 对新公司的租后审核默认值。此操作只替换引导函数定义。

   ```sql
   BEGIN;

   DO $$
   DECLARE
     definition text := pg_get_functiondef('public.seed_company_defaults(uuid)'::regprocedure);
     updated_definition text;
   BEGIN
     updated_definition := replace(
       replace(definition, '"tenantsAfter": false', '"tenantsAfter": true'),
       '"housingAfter": false', '"housingAfter": true'
     );
     IF strpos(definition, '"tenantsAfter": false') = 0
       OR strpos(definition, '"housingAfter": false') = 0 THEN
       RAISE EXCEPTION '未找到公司引导函数的租后审核默认值';
     END IF;
     EXECUTE updated_definition;
   END;
   $$;

   COMMIT;
   ```

3. 最后按需删除 `lifecycle_version` 列。删列会丢失 v2 合同标记，请先备份标记并确认应用已停止使用该列。

   ```sql
   ALTER TABLE "contract_treaties" DROP COLUMN "lifecycle_version";
   ```
