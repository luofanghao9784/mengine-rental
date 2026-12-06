import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const prismaDir = path.resolve(__dirname, '../prisma');
const migrations = path.join(prismaDir, 'migrations');
const baseline = '20261204090000_exchange_deposit_refund_contract';
const candidate = '20261206100345_contract_housing_filings';
const filings = 'contract_housing_filings';
const events = 'contract_housing_filing_events';
const instant = '2026-12-06T00:02:03.123456Z';

it('Prisma 映射新表、复合关系和删除动作', () => {
  const models = Prisma.dmmf.datamodel.models;
  const filing = models.find(({ name }) => name === 'ContractHousingFiling');
  const event = models.find(({ name }) => name === 'ContractHousingFilingEvent');
  expect(filing?.dbName).toBe(filings);
  expect(filing?.fields.find(({ name }) => name === 'contract')).toMatchObject({
    type: 'ContractTreaty', relationFromFields: ['companyId', 'contractId'], relationToFields: ['companyId', 'id'], relationOnDelete: 'Cascade',
  });
  expect(filing?.uniqueFields).toContainEqual(['companyId', 'contractId']);
  expect(event?.dbName).toBe(events);
  expect(event?.fields.find(({ name }) => name === 'filing')).toMatchObject({
    type: 'ContractHousingFiling', relationFromFields: ['companyId', 'contractId'], relationToFields: ['companyId', 'contractId'], relationOnDelete: 'Cascade',
  });
  expect(event?.fields.find(({ name }) => name === 'operator')).toMatchObject({
    type: 'CompanyMember', isRequired: false, relationFromFields: ['operatorCompanyId', 'operatorUserId'],
    relationToFields: ['companyId', 'userId'], relationOnDelete: 'SetNull',
  });
});

describe('住建备案结构迁移（真实 PostgreSQL）', () => {
  const dbName = `test_465_${randomUUID().replaceAll('-', '')}`;
  let workingDir: string;
  let admin: Client;
  let db: Client;
  let dbUrl: URL;
  let created = false;
  let a: Awaited<ReturnType<typeof seedCompany>>;
  let b: Awaited<ReturnType<typeof seedCompany>>;
  let oldSnapshot: Awaited<ReturnType<typeof oldRows>>;

  function deploy() {
    execFileSync(path.join(prismaDir, '../node_modules/.bin/prisma'), ['migrate', 'deploy', '--schema', path.join(workingDir, 'schema.prisma')], {
      env: { ...process.env, DATABASE_URL: dbUrl.href, MIGRATOR_DATABASE_URL: dbUrl.href },
    });
  }

  async function seedCompany(tag: string) {
    async function id(sql: string, values: string[]) {
      return (await db.query<{ id: string }>(sql, values)).rows[0].id;
    }
    const companyId = await id(`INSERT INTO companies (company_code, company_name, use_start_at, use_end_at)
      VALUES ($1, $1, '2026-01-01', '2028-01-01') RETURNING id`, [tag]);
    const cityId = await id(`INSERT INTO company_cities (company_id, city_code, city_name)
      VALUES ($1, $2, $2) RETURNING id`, [companyId, tag]);
    const storeId = await id(`INSERT INTO store_fronts (company_id, city_id, store_code, store_name)
      VALUES ($1, $2, $3, $3) RETURNING id`, [companyId, cityId, tag]);
    const communityId = await id(`INSERT INTO property_communities (company_id, city_id, community_name, address)
      VALUES ($1, $2, $3, $3) RETURNING id`, [companyId, cityId, tag]);
    const housingId = await id(`INSERT INTO housings (company_id, store_id, community_id, business_type, house_code, door_number)
      VALUES ($1, $2, $3, 'WHOLE', $4, $4) RETURNING id`, [companyId, storeId, communityId, tag]);
    const contractId = await id(`INSERT INTO contract_treaties (company_id, store_id, housing_id,
      contract_no, rent_type, business_type, contract_type, property_address_snapshot, house_code_snapshot,
      counterparty_name_snapshot, counterparty_phone_encrypted, counterparty_phone_hash, counterparty_phone_masked,
      contract_start, contract_end, rent_price)
      VALUES ($1, $2, $3, $4::text, 'TENANT_RECEIVABLE', 'WHOLE', 'PAPER_ARCHIVE',
        $4::text, $4::text, $4::text, $4::text, $4::text, $4::text, '2026-01-01', '2027-01-01', 0) RETURNING id`,
    [companyId, storeId, housingId, tag]);
    const userId = await id(`INSERT INTO user_accounts (username, phone_encrypted, phone_hash, phone_masked, password_hash, real_name)
      VALUES ($1::text, $1::text, $1::text, $1::text, $1::text, $1::text) RETURNING id`, [tag]);
    const positionId = await id(`INSERT INTO position_roles (company_id, role_code, role_name)
      VALUES ($1, $2, $2) RETURNING id`, [companyId, tag]);
    const memberId = await id(`INSERT INTO company_members (company_id, user_id, store_id, position_id, user_number, display_name)
      VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`, [companyId, userId, storeId, positionId, tag]);
    return { companyId, contractId, userId, memberId };
  }

  async function oldRows() {
    return {
      contracts: (await db.query('SELECT to_jsonb(t)::text AS row FROM contract_treaties t ORDER BY t.id')).rows,
      members: (await db.query('SELECT to_jsonb(t)::text AS row FROM company_members t ORDER BY t.id')).rows,
    };
  }

  beforeAll(async () => {
    const url = process.env.MIGRATOR_DATABASE_URL;
    if (!url) throw new Error('需要指向隔离 PostgreSQL 的 MIGRATOR_DATABASE_URL');
    admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
    created = true;
    dbUrl = new URL(url);
    dbUrl.pathname = `/${dbName}`;
    db = new Client({ connectionString: dbUrl.href });
    await db.connect();
    workingDir = mkdtempSync(path.join(tmpdir(), 'migration-465-'));
    const target = path.join(workingDir, 'migrations');
    cpSync(path.join(prismaDir, 'schema.prisma'), path.join(workingDir, 'schema.prisma'));
    const prior = readdirSync(migrations, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name <= baseline).map(({ name }) => name).sort();
    expect(prior.at(-1)).toBe(baseline);
    for (const name of [...prior, 'migration_lock.toml']) {
      cpSync(path.join(migrations, name), path.join(target, name), { recursive: true });
    }
    deploy();
    a = await seedCompany('测试-勿用-甲');
    b = await seedCompany('测试-勿用-乙');
    oldSnapshot = await oldRows();
    expect(oldSnapshot.contracts).toHaveLength(2);
    expect(oldSnapshot.members).toHaveLength(2);
    for (const table of [filings, events]) {
      await expect(db.query(`SELECT id FROM ${table}`)).rejects.toMatchObject({ code: '42P01' });
    }
    if (existsSync(path.join(migrations, candidate))) {
      cpSync(path.join(migrations, candidate), path.join(target, candidate), { recursive: true });
    }
    deploy();
  });

  afterAll(async () => {
    try {
      await db?.end();
      if (created) await admin.query(`DROP DATABASE "${dbName}"`);
    } finally {
      if (workingDir) rmSync(workingDir, { recursive: true, force: true });
      await admin?.end();
    }
  });

  async function inTransaction(verify: () => Promise<void>) {
    await db.query('BEGIN');
    try {
      await verify();
    } finally {
      await db.query('ROLLBACK');
    }
  }

  async function rejected(sql: string, params: Array<string | null>, error: Record<string, unknown>) {
    await db.query('SAVEPOINT negative_case');
    try {
      await expect(db.query(sql, params)).rejects.toMatchObject(error);
    } finally {
      await db.query('ROLLBACK TO SAVEPOINT negative_case');
      await db.query('RELEASE SAVEPOINT negative_case');
    }
  }

  async function asCompany(companyId?: string) {
    await db.query('SET LOCAL ROLE mengine_app');
    if (companyId) await db.query("SELECT set_config('app.current_company_id', $1, true)", [companyId]);
  }

  const insertFiling = `INSERT INTO ${filings} (company_id, contract_id) VALUES ($1, $2) RETURNING id, status, version`;
  const insertEvent = `INSERT INTO ${events} (company_id, contract_id, from_status, to_status)
    VALUES ($1, $2, 'PENDING_ENTRY', 'ENTERED') RETURNING id`;

  it('基线缺表，按版本升级后两表为空且可写，既有合同和成员未变', async () => {
    for (const table of [filings, events]) expect((await db.query(`SELECT id FROM ${table}`)).rows).toEqual([]);
    expect(await oldRows()).toEqual(oldSnapshot);
    await inTransaction(async () => {
      expect((await db.query(insertFiling, [a.companyId, a.contractId])).rowCount).toBe(1);
      expect((await db.query(insertEvent, [a.companyId, a.contractId])).rowCount).toBe(1);
    });
  });

  it('默认待录入、版本 1；一约一条、备案时间、终审字段与正版本由数据库约束', async () => {
    const update = (set: string) => `UPDATE ${filings} SET ${set} WHERE company_id = $1 AND contract_id = $2 RETURNING status`;
    const key = [a.companyId, a.contractId];
    const check = { code: '23514' };
    await inTransaction(async () => {
      expect((await db.query(insertFiling, key)).rows).toEqual([{ id: expect.any(String), status: 'PENDING_ENTRY', version: 1 }]);
      await rejected(insertFiling, key, { code: '23505', constraint: 'contract_housing_filings_company_id_contract_id_key' });
      expect((await db.query(insertFiling, [b.companyId, b.contractId])).rowCount).toBe(1);
      await rejected(update("status = 'FILED'"), key, { ...check, constraint: 'housing_filings_filed_at_check' });
      await rejected(update("final_review_result = 'TERMINATE_CONTRACT'"), key, { ...check, constraint: 'housing_filings_final_review_check' });
      await rejected(update("final_review_reason = '测试-勿用-原因'"), key, { ...check, constraint: 'housing_filings_final_review_check' });
      await rejected(update('version = 0'), key, { ...check, constraint: 'housing_filings_version_check' });
      for (const status of ['ENTERED', 'FINAL_REVIEW', 'FINAL_REJECTED']) {
        expect((await db.query(update('status = $3'), [...key, status])).rows).toEqual([{ status }]);
      }
      for (const result of ['TERMINATE_CONTRACT', 'RESUBMIT_MATERIALS']) {
        expect((await db.query(update("final_review_result = $3, final_review_reason = '测试-勿用-原因'"), [...key, result])).rowCount).toBe(1);
      }
      expect((await db.query(update("status = 'FILED', filed_at = $3, final_review_result = NULL, final_review_reason = NULL"), [...key, instant])).rows)
        .toEqual([{ status: 'FILED' }]);
    });
  });

  it('本企 RLS 下单独命中合同与流水的复合 FK；物理删合同只级联本企两行', async () => {
    await inTransaction(async () => {
      await db.query(insertFiling, [b.companyId, b.contractId]);
      await db.query(insertEvent, [b.companyId, b.contractId]);
      await asCompany(a.companyId);
      await rejected(insertFiling, [a.companyId, b.contractId], { code: '23503', constraint: 'housing_filings_contract_fkey' });
      await rejected(insertEvent, [a.companyId, b.contractId], { code: '23503', constraint: 'housing_filing_events_filing_fkey' });
      await rejected(insertEvent, [a.companyId, a.contractId], { code: '23503', constraint: 'housing_filing_events_filing_fkey' });
      await db.query(insertFiling, [a.companyId, a.contractId]);
      await db.query(insertEvent, [a.companyId, a.contractId]);
      await db.query('RESET ROLE');
      expect((await db.query('DELETE FROM contract_treaties WHERE id = $1', [a.contractId])).rowCount).toBe(1);
      for (const table of [filings, events]) {
        expect((await db.query(`SELECT company_id, contract_id FROM ${table}`)).rows)
          .toEqual([{ company_id: b.companyId, contract_id: b.contractId }]);
      }
    });
  });

  it('拒绝两种半空和异企操作人；删成员后原企业读回同一流水，仅操作人置空', async () => {
    const statement = `INSERT INTO ${events} (company_id, contract_id, operator_company_id, operator_user_id,
      from_status, to_status, final_review_result, note, occurred_at)
      VALUES ($1, $2, $3, $4, 'FINAL_REVIEW', 'FINAL_REJECTED', 'RESUBMIT_MATERIALS', '测试-勿用-流水', $5) RETURNING id`;
    const key = [a.companyId, a.contractId];
    const check = { code: '23514', constraint: 'housing_filing_events_operator_check' };
    await inTransaction(async () => {
      await asCompany(a.companyId);
      await db.query(insertFiling, key);
      for (const pair of [[a.companyId, null], [null, a.userId], [b.companyId, b.userId]]) {
        await rejected(statement, [...key, ...pair, instant], check);
      }
      await rejected(statement, [...key, a.companyId, b.userId, instant], { code: '23503', constraint: 'housing_filing_events_operator_fkey' });
      const { id } = (await db.query<{ id: string }>(statement, [...key, a.companyId, a.userId, instant])).rows[0];
      const read = `SELECT id, company_id, contract_id, from_status, to_status, final_review_result, note,
        to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
        operator_company_id, operator_user_id FROM ${events} WHERE id = $1`;
      const unchanged = {
        id, company_id: a.companyId, contract_id: a.contractId, from_status: 'FINAL_REVIEW', to_status: 'FINAL_REJECTED',
        final_review_result: 'RESUBMIT_MATERIALS', note: '测试-勿用-流水', occurred_at: instant,
      };
      expect((await db.query(read, [id])).rows).toEqual([{ ...unchanged, operator_company_id: a.companyId, operator_user_id: a.userId }]);
      await db.query('RESET ROLE');
      expect((await db.query('DELETE FROM company_members WHERE id = $1', [a.memberId])).rowCount).toBe(1);
      await asCompany(a.companyId);
      expect((await db.query(read, [id])).rows).toEqual([{ ...unchanged, operator_company_id: null, operator_user_id: null }]);
    });
  });

  it('两表强制 RLS 和最小 ACL：双企本企 CRUD、异企与空上下文拒绝', async () => {
    const acl = await db.query(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, r.rolname,
        array_agg(g.privilege_type ORDER BY g.privilege_type) AS privileges, bool_or(g.is_grantable) AS grantable
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(c.relacl) g LEFT JOIN pg_roles r ON r.oid = g.grantee
      WHERE n.nspname = 'public' AND c.relname = ANY($1) AND g.grantee <> c.relowner
      GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity, r.rolname ORDER BY c.relname`, [[filings, events]]);
    expect(acl.rows).toEqual([events, filings].map((relname) => ({
      relname, relrowsecurity: true, relforcerowsecurity: true, rolname: 'mengine_app', grantable: false,
      privileges: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
    })));
    const rlsError = { code: '42501', message: expect.stringContaining('row-level security policy') };
    await inTransaction(async () => {
      await asCompany();
      expect((await db.query('SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user')).rows)
        .toEqual([{ rolname: 'mengine_app', rolsuper: false, rolbypassrls: false }]);
      for (const own of [a, b]) {
        await asCompany(own.companyId);
        expect((await db.query(insertFiling, [own.companyId, own.contractId])).rowCount).toBe(1);
        expect((await db.query(insertEvent, [own.companyId, own.contractId])).rowCount).toBe(1);
      }
      for (const [own, other] of [[a, b], [b, a]]) {
        await asCompany(own.companyId);
        for (const [table, insert] of [[events, insertEvent], [filings, insertFiling]]) {
          expect((await db.query(`SELECT company_id, contract_id FROM ${table}`)).rows)
            .toEqual([{ company_id: own.companyId, contract_id: own.contractId }]);
          expect((await db.query(`UPDATE ${table} SET company_id = company_id WHERE company_id = $1`, [own.companyId])).rowCount).toBe(1);
          expect((await db.query(`UPDATE ${table} SET company_id = company_id WHERE company_id = $1`, [other.companyId])).rowCount).toBe(0);
          expect((await db.query(`DELETE FROM ${table} WHERE company_id = $1`, [other.companyId])).rowCount).toBe(0);
          await rejected(insert, [other.companyId, other.contractId], rlsError);
          await rejected(`UPDATE ${table} SET company_id = $1 WHERE company_id = $2`, [other.companyId, own.companyId], rlsError);
        }
      }
      await db.query('RESET app.current_company_id');
      for (const [table, insert] of [[events, insertEvent], [filings, insertFiling]]) {
        expect((await db.query(`SELECT id FROM ${table}`)).rows).toEqual([]);
        await rejected(insert, [a.companyId, a.contractId], rlsError);
      }
      for (const own of [a, b]) {
        await asCompany(own.companyId);
        for (const table of [events, filings]) {
          expect((await db.query(`SELECT company_id FROM ${table}`)).rows).toEqual([{ company_id: own.companyId }]);
          expect((await db.query(`DELETE FROM ${table} WHERE company_id = $1`, [own.companyId])).rowCount).toBe(1);
        }
      }
    });
  });

  it('迁移器二次部署只登记一次；直接重放保留行与对象、拒绝结构及 ACL 漂移', async () => {
    const key = [a.companyId, a.contractId];
    await db.query(`INSERT INTO ${filings} (company_id, contract_id, version, status, filed_at)
      VALUES ($1, $2, 7, 'FILED', $3)`, [...key, instant]);
    await db.query(`INSERT INTO ${events} (company_id, contract_id, from_status, to_status, note, occurred_at)
      VALUES ($1, $2, 'FINAL_REVIEW', 'FILED', '测试-勿用-重放', $3)`, [...key, instant]);
    const snapshot = async () => ({
      old: await oldRows(),
      versionColumn: (await db.query(`SELECT column_default, is_generated, generation_expression
        FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${filings}' AND column_name = 'version'`)).rows,
      filings: (await db.query(`SELECT tableoid::text, to_jsonb(t)::text AS row FROM ${filings} t`)).rows,
      events: (await db.query(`SELECT tableoid::text, to_jsonb(t)::text AS row FROM ${events} t`)).rows,
      acl: (await db.query(`SELECT relname, relacl::text FROM pg_class
        WHERE oid IN ('${filings}'::regclass, '${events}'::regclass) ORDER BY relname`)).rows,
      objects: (await db.query(`SELECT oid, conname::text AS name FROM pg_constraint
          WHERE conrelid IN ('${filings}'::regclass, '${events}'::regclass)
        UNION ALL SELECT oid, polname::text FROM pg_policy WHERE polrelid IN ('${filings}'::regclass, '${events}'::regclass)
        UNION ALL SELECT indexrelid, indexrelid::regclass::text FROM pg_index
          WHERE indrelid IN ('${filings}'::regclass, '${events}'::regclass) ORDER BY name`)).rows,
      history: (await db.query('SELECT id, checksum, finished_at, rolled_back_at FROM _prisma_migrations WHERE migration_name = $1', [candidate])).rows,
    });
    const before = await snapshot();
    expect(before.history).toEqual([{ id: expect.any(String), checksum: expect.any(String), finished_at: expect.any(Date), rolled_back_at: null }]);
    deploy();
    expect(await snapshot()).toEqual(before);
    const sql = readFileSync(path.join(migrations, candidate, 'migration.sql'), 'utf8');
    await db.query(sql);
    expect(await snapshot()).toEqual(before);
    await inTransaction(async () => {
      await asCompany(a.companyId);
      expect((await db.query(`UPDATE ${filings} SET version = 2
        WHERE company_id = $1 AND contract_id = $2 RETURNING version`, key)).rows).toEqual([{ version: 2 }]);
    });

    async function refusesDrift(change: string, observe: string, repair: string, message: string) {
      await db.query(change);
      try {
        const drift = (await db.query(observe)).rows;
        expect(drift).toHaveLength(1);
        try {
          await expect(db.query(sql)).rejects.toMatchObject({ message: expect.stringContaining(message) });
        } finally {
          await db.query('ROLLBACK');
        }
        expect((await db.query(observe)).rows).toEqual(drift);
      } finally {
        await db.query(repair);
      }
      expect(await snapshot()).toEqual(before);
    }
    await refusesDrift(`ALTER TABLE ${filings} ALTER COLUMN version SET DEFAULT 2`,
      `SELECT column_default FROM information_schema.columns WHERE table_name = '${filings}' AND column_name = 'version'`,
      `ALTER TABLE ${filings} ALTER COLUMN version SET DEFAULT 1`, 'structure drift');
    await refusesDrift(`GRANT TRUNCATE ON ${events} TO PUBLIC`,
      `SELECT relacl::text FROM pg_class WHERE oid = '${events}'::regclass`,
      `REVOKE TRUNCATE ON ${events} FROM PUBLIC`, 'ACL drift');
    await refusesDrift(`ALTER TABLE ${events} RENAME TO hidden_filing_events`,
      `SELECT to_regclass('${events}')::text AS missing, 'hidden_filing_events'::regclass::oid AS renamed`,
      `ALTER TABLE hidden_filing_events RENAME TO ${events}`, 'structure drift');

    // PostgreSQL 16 needs a replacement column for this fixture. Keep both tables and their rows.
    await db.query(`ALTER TABLE ${filings} DROP COLUMN version;
      ALTER TABLE ${filings} ADD COLUMN version integer GENERATED ALWAYS AS (1) STORED NOT NULL,
        ADD CONSTRAINT housing_filings_version_check CHECK (version > 0)`);
    const generated = await snapshot();
    expect(generated.versionColumn).toEqual([{ column_default: null, is_generated: 'ALWAYS', generation_expression: '1' }]);
    try {
      await expect(db.query(sql)).rejects.toMatchObject({
        code: 'P0001', message: `housing filing structure drift: columns on ${filings}`,
      });
    } finally {
      await db.query('ROLLBACK');
    }
    expect(await snapshot()).toEqual(generated);
  });
});
