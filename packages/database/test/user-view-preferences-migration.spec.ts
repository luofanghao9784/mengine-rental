import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const migrationPath = path.resolve(
  __dirname, '../prisma/migrations/20261130140000_user_view_version_and_idempotency/migration.sql',
);
const migration = readFileSync(migrationPath, 'utf8');

describe('个人视图升级', () => {
  it('保留同一成员的工作台视图并允许继续新增，同时维持房源列设置幂等', async () => {
    const migratorUrl = process.env.MIGRATOR_DATABASE_URL;
    if (!migratorUrl) throw new Error('MIGRATOR_DATABASE_URL is required');
    const db = new Client({ connectionString: migratorUrl });
    const companyId = randomUUID();
    const memberId = randomUUID();
    const archive = `view_migration_${randomUUID().replaceAll('-', '')}`;
    const viewColumns = 'id, view_name, filter_config, column_config';

    async function insertView(code: string, name: string, card: string, isDefault = false) {
      const result = await db.query(`
        INSERT INTO pg_temp.user_view_preferences
          (company_id, member_id, scope, view_code, view_name, filter_config, column_config, is_default)
        VALUES ($1, $2, 'PERSONAL', $3, $4, $5, $6, $7)
        RETURNING ${viewColumns}
      `, [companyId, memberId, code, name, { cardOrder: [card] }, JSON.stringify([card]), isDefault]);
      return result.rows[0];
    }

    function listWorkbenchViews() {
      return db.query(`SELECT ${viewColumns} FROM pg_temp.user_view_preferences
        WHERE company_id = $1 AND member_id = $2 AND scope = 'PERSONAL' AND view_code = 'WORKBENCH_VIEW'
        ORDER BY view_name`, [companyId, memberId]);
    }

    await db.connect();
    try {
      // 用临时业务表重现升级前的列和默认值，仅重定向迁移的业务表与归档命名空间。
      await db.query(`CREATE TEMP TABLE user_view_preferences
        (LIKE public.user_view_preferences INCLUDING DEFAULTS, PRIMARY KEY (id))`);
      await db.query('ALTER TABLE pg_temp.user_view_preferences DROP COLUMN IF EXISTS version');
      const first = await insertView('WORKBENCH_VIEW', 'A 巡检', 'my_todos');
      const second = await insertView('WORKBENCH_VIEW', 'B 财务', 'month_recv_pay');
      const oldSetting = await insertView('ROOM_JOINT', '旧列设置', 'storeName');
      const defaultSetting = await insertView('ROOM_JOINT', '默认列设置', 'roomCode', true);

      await db.query(migration
        .replaceAll('public.user_view_preferences', 'pg_temp.user_view_preferences')
        .replaceAll('mengine_archive', archive));

      expect((await listWorkbenchViews()).rows).toEqual([first, second]);
      const archived = await db.query(`SELECT id, retained_view_id FROM ${archive}.user_view_preferences_20261130`);
      expect(archived.rows).toEqual([{ id: oldSetting.id, retained_view_id: defaultSetting.id }]);
      const third = await insertView('WORKBENCH_VIEW', 'C 待收款', 'kpi_due_recv');
      expect((await listWorkbenchViews()).rows).toEqual([first, second, third]);
      await expect(insertView('ROOM_JOINT', '重复列设置', 'roomCode')).rejects.toMatchObject({ code: '23505' });
    } finally {
      try {
        await db.query(`ROLLBACK; DROP SCHEMA IF EXISTS ${archive} CASCADE`);
      } finally {
        await db.end();
      }
    }
  });
});
