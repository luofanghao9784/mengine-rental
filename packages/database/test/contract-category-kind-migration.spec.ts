import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { maskPhone } from '@mengine/domain-rules';
import { afterAll, beforeAll, expect, it } from 'vitest';

const prismaDir = path.resolve(__dirname, '../prisma');
const migrations = path.join(prismaDir, 'migrations');
// git ls-tree --name-only 2304946:packages/database/prisma/migrations
// 固定基线，避免后续 PR 引入时间戳较早的迁移而改变演练起点。
const baselineMigrations = [
  '20251126000000_baseline',
  '20251126000100_index_names_and_default_privileges',
  '20261127000000_session_work_context',
  '20261127000100_contract_lifecycle',
  '20261127000200_qft_ledger_unposted',
  '20261127140000_housing_project_registration_draft',
  '20261129010000_income_expenditure_plan',
  '20261129030000_reserve_housing_qft_fields',
  '20261129040000_reserve_customer_qft_fields',
  '20261129050000_patrol_plan_qft_fields',
  '20261129060000_work_order_qft_fields',
  '20261129070000_patrol_plan_date_range',
  '20261129080000_contract_template_qft_fields',
  '20261129090000_finance_collection_records',
  '20261129100000_room_deposit_records_and_followup_attachments',
  '20261129110000_work_order_repair_item_time_slot',
  '20261130090000_reserve_customer_buy_fields',
  '20261130090000_reserve_housing_detail_trusteeship_fields',
  '20261130120000_work_order_credit_post_approval_id',
  '20261130130000_reserve_customer_phone_dedupe',
  '20261130140000_user_view_version_and_idempotency',
  '20261201010000_reserve_housing_property_community',
  '20261201030000_company_member_login_timestamp',
  '20261202090000_work_order_credit_post_approval_backfill',
  '20261203090000_finance_bill_ledger_business_type',
  '20261203100000_tenant_registration_fee_defaults',
  'migration_lock.toml',
];
const candidate = '20261203110000_contract_category_kind';
const sqlFile = path.join(migrations, candidate, 'migration.sql');
const dbName = `test_201_${randomUUID().replaceAll('-', '')}`;
const temp = mkdtempSync(path.join(tmpdir(), 'migration-201-'));
const admin = new Client({ connectionString: process.env.MIGRATOR_DATABASE_URL });
let db: Client;
let url: URL;
let created = false;
const ids = Array.from({ length: 4 }, () => randomUUID());
const companyIds = [randomUUID(), randomUUID()];
const keys = ids.map((id, i) => ({ companyId: companyIds[Math.floor(i / 2)], id }));
const classificationColumns = `SELECT column_name, is_nullable, column_default FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'contract_treaties'
    AND column_name IN ('contract_category', 'contract_kind') ORDER BY column_name`;
const triggerState = `SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.contract_treaties'::regclass
  AND tgname = 'trg_contract_treaties_updated_at' AND NOT tgisinternal`;

function runPrisma(args: string[], schema = 'schema.prisma') {
  execFileSync(path.join(prismaDir, '../node_modules/.bin/prisma'), [...args, '--schema', path.join(temp, schema)], {
    env: { ...process.env, DATABASE_URL: url.href, MIGRATOR_DATABASE_URL: url.href, PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true' },
    stdio: 'pipe',
  });
}

// CI 可以是浅检出。由真实基线库反向生成旧客户端，保留旧字段映射、@updatedAt，
// 不依赖拉取 Git 历史，也不覆盖新版客户端。
function generateLegacyClient() {
  const schema = readFileSync(path.join(temp, 'schema.prisma'), 'utf8');
  writeFileSync(path.join(temp, 'legacy.prisma'), schema.replace('generator client {', 'generator client {\n  output = "./legacy-client"'));
  symlinkSync(path.join(prismaDir, '../node_modules'), path.join(temp, 'node_modules'), 'dir');
  runPrisma(['db', 'pull'], 'legacy.prisma');
  runPrisma(['generate'], 'legacy.prisma');
}

async function seedCompany(companyId: string, index: number) {
  const tag = `测试-勿用-${index}`;
  await db.query(`INSERT INTO companies(id, company_code, company_name, use_start_at, use_end_at)
    VALUES ($1, $2, $2, '2026-01-01', '2028-01-01')`, [companyId, tag]);
  const city = await db.query(`INSERT INTO company_cities(company_id, city_code, city_name)
    VALUES ($1, $2, $2) RETURNING id`, [companyId, tag]);
  const store = await db.query(`INSERT INTO store_fronts(company_id, city_id, store_code, store_name)
    VALUES ($1, $2, $3, $3) RETURNING id`, [companyId, city.rows[0].id, tag]);
  const community = await db.query(`INSERT INTO property_communities(company_id, city_id, community_name, address)
    VALUES ($1, $2, $3, $3) RETURNING id`, [companyId, city.rows[0].id, tag]);
  const housing = await db.query(`INSERT INTO housings(company_id, store_id, community_id, business_type, house_code, door_number)
    VALUES ($1, $2, $3, 'WHOLE', $4, $4) RETURNING id`, [companyId, store.rows[0].id, community.rows[0].id, tag]);
  for (const [i, rentType] of ['TENANT_RECEIVABLE', 'LANDLORD_PAYABLE'].entries()) {
    await db.query(`INSERT INTO contract_treaties(id, company_id, contract_no, rent_type, business_type, contract_type,
      store_id, housing_id, property_address_snapshot, house_code_snapshot, counterparty_name_snapshot,
      counterparty_phone_encrypted, counterparty_phone_hash, counterparty_phone_masked,
      contract_start, contract_end, rent_price, deleted_at, updated_at)
      VALUES ($1,$2,$3::text,$4,'WHOLE','PAPER_ARCHIVE',$5,$6,$3::text,$3::text,$3::text,$3::text,$3::text,$8,
        '2026-01-01','2027-01-01',1234.56,$7,'2026-01-02T00:00:00.123456Z')`,
    [ids[index * 2 + i], companyId, `${tag}-${i}`, rentType, store.rows[0].id, housing.rows[0].id,
      index === 1 && i === 1 ? '2026-02-01' : null, maskPhone('13800000201')]);
  }
}

// 以旧版投影在 PostgreSQL 内比较，保留 numeric 与 timestamptz(6) 的原精度。
async function compareOldRows(snapshot: 'before_upgrade' | 'before_restore') {
  const result = await db.query(`SELECT count(old.id)::int AS before, count(c.id)::int AS after, count(*) FILTER
    (WHERE to_jsonb(old) IS DISTINCT FROM (to_jsonb(c) - 'contract_category' - 'contract_kind'))::int AS changed
    FROM ${snapshot} old FULL JOIN public.contract_treaties c USING (company_id, id)`);
  expect(result.rows).toEqual([{ before: ids.length, after: ids.length, changed: 0 }]);
  return result.rows[0];
}
function rollbackStep(heading: string) {
  const doc = readFileSync(path.join(migrations, candidate, 'ROLLBACK.md'), 'utf8');
  const sql = doc.split(`### ${heading}\n`)[1]?.split('```sql\n')[1]?.split('\n```')[0];
  if (!sql) throw new Error(`缺少回滚步骤：${heading}`);
  return sql;
}

beforeAll(async () => {
  if (!process.env.MIGRATOR_DATABASE_URL) throw new Error('一次性库演练需要 MIGRATOR_DATABASE_URL');
  url = new URL(process.env.MIGRATOR_DATABASE_URL);
  // 管理连接只建/删随机命名的库。所有迁移、测试 SQL 都使用新库。
  await admin.connect();
  await admin.query(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
  created = true;
  url.pathname = `/${dbName}`;
  db = new Client({ connectionString: url.href });
  await db.connect();
  expect((await db.query(`SELECT current_database() AS db, rolsuper OR rolbypassrls AS bypass
    FROM pg_roles WHERE rolname = current_user`)).rows).toEqual([{ db: dbName, bypass: true }]);
  cpSync(path.join(prismaDir, 'schema.prisma'), path.join(temp, 'schema.prisma'));
  for (const name of baselineMigrations) {
    cpSync(path.join(migrations, name), path.join(temp, 'migrations', name), { recursive: true });
  }
  runPrisma(['migrate', 'deploy']);
  generateLegacyClient();
  for (const [index, company] of companyIds.entries()) await seedCompany(company, index);
  expect((await db.query(classificationColumns)).rows).toEqual([]);
  const visible = await db.query('SELECT company_id AS "companyId", id FROM contract_treaties ORDER BY id');
  expect(visible.rows).toEqual([...keys].sort((a, b) => a.id.localeCompare(b.id)));
  await db.query('CREATE TEMP TABLE before_upgrade AS SELECT * FROM public.contract_treaties');
  cpSync(path.join(migrations, candidate), path.join(temp, 'migrations', candidate), { recursive: true });
  runPrisma(['migrate', 'deploy']);
});
afterAll(async () => {
  try {
    await db?.end();
    if (created) await admin.query(`DROP DATABASE "${dbName}"`);
  } finally {
    await admin.end();
    rmSync(temp, { recursive: true, force: true });
  }
});

it('实际迁移保留跨公司、含软删除的全部旧列；回滚后允许旧版写入，同库重放并恢复分类', async () => {
  const migrated = await compareOldRows('before_upgrade');
  expect((await db.query(classificationColumns)).rows).toEqual(['contract_category', 'contract_kind'].map((column_name) => ({
    column_name, is_nullable: 'YES', column_default: null,
  })));
  const labels = await db.query(`SELECT a.attname AS column_name, e.enumlabel AS label
    FROM pg_attribute a JOIN pg_enum e ON e.enumtypid = a.atttypid
    WHERE a.attrelid = 'public.contract_treaties'::regclass AND a.attname IN ('contract_category', 'contract_kind')
    ORDER BY a.attname, e.enumsortorder`);
  expect(labels.rows).toEqual([
    { column_name: 'contract_category', label: 'TWO_PARTY' }, { column_name: 'contract_category', label: 'THREE_PARTY' },
    { column_name: 'contract_kind', label: 'LEASE' }, { column_name: 'contract_kind', label: 'NON_LEASE' },
  ]);
  const distribution = (await db.query(`SELECT
    count(*) FILTER (WHERE contract_category IS NULL)::int AS null_category,
    count(*) FILTER (WHERE contract_category = 'TWO_PARTY')::int AS two_party,
    count(*) FILTER (WHERE contract_category = 'THREE_PARTY')::int AS three_party,
    count(*) FILTER (WHERE contract_kind IS NULL)::int AS null_kind,
    count(*) FILTER (WHERE contract_kind = 'LEASE')::int AS lease,
    count(*) FILTER (WHERE contract_kind = 'NON_LEASE')::int AS non_lease FROM contract_treaties`)).rows[0];
  expect(distribution).toEqual({ null_category: 4, two_party: 0, three_party: 0, null_kind: 4, lease: 0, non_lease: 0 });
  console.info('首次迁移', { ...migrated, ...distribution });
  await expect(db.query(`UPDATE contract_treaties SET contract_category = 'UNKNOWN'`)).rejects.toMatchObject({ code: '22P02' });
  await expect(db.query(`UPDATE contract_treaties SET contract_kind = 'STANDARD'`)).rejects.toMatchObject({ code: '22P02' });
  const pairs = [['TWO_PARTY', null], [null, 'LEASE'], [null, null], ['THREE_PARTY', 'NON_LEASE']];
  for (const [i, pair] of pairs.entries()) {
    await db.query('UPDATE contract_treaties SET contract_category=$2, contract_kind=$3 WHERE id=$1', [ids[i], ...pair]);
  }
  const sql = readFileSync(sqlFile, 'utf8');
  await db.query(sql);
  const expected = keys.map((key, i) => ({
    ...key, contractCategory: pairs[i][0], contractKind: pairs[i][1],
  })).sort((a, b) => a.id.localeCompare(b.id));
  const readPairs = `SELECT id, company_id AS "companyId", contract_category AS "contractCategory",
    contract_kind AS "contractKind" FROM contract_treaties ORDER BY id`;
  expect((await db.query(readPairs)).rows).toEqual(expected);

  await db.query(rollbackStep('备份并物理删列'));
  expect((await db.query(classificationColumns)).rows).toEqual([]);
  expect((await db.query(`SELECT to_regtype('public."ContractTreatyCategory"') AS category,
    to_regtype('public."ContractTreatyKind"') AS kind`)).rows).toEqual([{ category: null, kind: null }]);
  const remark = '测试-勿用 旧版合法修改';
  const legacyModule = createRequire(__filename)(path.join(temp, 'legacy-client')) as typeof import('@prisma/client');
  const legacy = new legacyModule.PrismaClient({ datasourceUrl: url.href });
  try {
    expect((await legacy.contractTreaty.findMany()).map(({ id }) => id).sort()).toEqual([...ids].sort());
    expect((await legacy.contractTreaty.update({ where: { id: ids[0] }, data: { internalRemark: remark } })).internalRemark).toBe(remark);
  } finally {
    await legacy.$disconnect();
  }
  await db.query('CREATE TEMP TABLE before_restore AS SELECT * FROM public.contract_treaties');
  expect((await db.query('SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name=$1 AND finished_at IS NOT NULL', [candidate])).rows)
    .toEqual([{ n: 1 }]);
  // 确保恢复的是原状态，避免无条件 ENABLE 恰好在默认状态通过。
  await db.query('ALTER TABLE contract_treaties ENABLE ALWAYS TRIGGER trg_contract_treaties_updated_at');
  const beforeTrigger = (await db.query(triggerState)).rows;
  expect(beforeTrigger).toEqual([{ tgenabled: 'A' }]);
  await db.query(sql);
  await db.query(rollbackStep('同库恢复分类'));
  const restored = await compareOldRows('before_restore');
  expect((await db.query(readPairs)).rows).toEqual(expected);
  expect((await db.query(triggerState)).rows).toEqual(beforeTrigger);
  const prisma = new PrismaClient({ datasourceUrl: url.href });
  try {
    expect(await prisma.contractTreaty.findMany({ select: { id: true, companyId: true, contractCategory: true, contractKind: true }, orderBy: { id: 'asc' } })).toEqual(expected);
  } finally {
    await prisma.$disconnect();
  }
  console.info('同库恢复', { ...restored, classificationDifferences: 0, triggerRestored: true });
});

it('重放遇到冲突的默认值、非空约束、列类型或枚举定义时整笔中止', async () => {
  const sql = readFileSync(sqlFile, 'utf8');
  // 用单独连接制造未提交的漂移；migration.sql 自带 BEGIN，失败后回滚也撤销该漂移。
  for (const drift of [
    `ALTER TABLE contract_treaties ALTER contract_kind SET DEFAULT 'LEASE'`,
    `UPDATE contract_treaties SET contract_kind='LEASE'; ALTER TABLE contract_treaties ALTER contract_kind SET NOT NULL`,
    `ALTER TABLE contract_treaties ALTER contract_kind TYPE text USING contract_kind::text`,
    `ALTER TYPE "ContractTreatyCategory" RENAME VALUE 'THREE_PARTY' TO 'UNKNOWN'`,
  ]) {
    const connection = new Client({ connectionString: url.href });
    await connection.connect();
    try {
      await connection.query('BEGIN');
      await connection.query(drift);
      await expect(connection.query(sql)).rejects.toMatchObject({ code: 'P0001' });
    } finally {
      await connection.query('ROLLBACK');
      await connection.end();
    }
  }
});
