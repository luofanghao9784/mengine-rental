# 储备房源补列迁移回滚

这次迁移只给 `reserve_housings` 加可空列，没有改已有列、索引、约束和 RLS 策略。回滚只需删列。

1. 先回退应用到此迁移发布前的版本，确认所有应用实例都不再读写这些列。
2. 备份要删的列（旧行这些列都是 `NULL`，新录入的储备房源会丢数据；如需保留先导出）：

   ```sql
   CREATE TABLE reserve_housings_qft_fields_backup AS
   SELECT id, area_name, business_area_name, door_number,
          layout_rooms, layout_halls, layout_baths, layout_kitchens,
          building_area, inner_area, building_no, floor_no, unit_no,
          suitable_types, expected_payment, entrust_type, key_note,
          detail_info, creator_member_id
   FROM reserve_housings;
   ```

3. 删列：

   ```sql
   ALTER TABLE "reserve_housings"
     DROP COLUMN IF EXISTS "area_name",
     DROP COLUMN IF EXISTS "business_area_name",
     DROP COLUMN IF EXISTS "door_number",
     DROP COLUMN IF EXISTS "layout_rooms",
     DROP COLUMN IF EXISTS "layout_halls",
     DROP COLUMN IF EXISTS "layout_baths",
     DROP COLUMN IF EXISTS "layout_kitchens",
     DROP COLUMN IF EXISTS "building_area",
     DROP COLUMN IF EXISTS "inner_area",
     DROP COLUMN IF EXISTS "building_no",
     DROP COLUMN IF EXISTS "floor_no",
     DROP COLUMN IF EXISTS "unit_no",
     DROP COLUMN IF EXISTS "suitable_types",
     DROP COLUMN IF EXISTS "expected_payment",
     DROP COLUMN IF EXISTS "entrust_type",
     DROP COLUMN IF EXISTS "key_note",
     DROP COLUMN IF EXISTS "detail_info",
     DROP COLUMN IF EXISTS "creator_member_id";
   ```

4. 从 `_prisma_migrations` 里删掉这次迁移的记录，避免 `prisma migrate deploy` 认为它已经执行：

   ```sql
   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261129030000_reserve_housing_qft_fields';
   ```

5. 确认备份表可以丢弃后再删除：

   ```sql
   DROP TABLE IF EXISTS reserve_housings_qft_fields_backup;
   ```
