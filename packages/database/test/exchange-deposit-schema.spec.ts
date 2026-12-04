import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const migrations = path.resolve(__dirname, '../prisma/migrations');
const baseline = '20261203110000_contract_category_kind';
const candidate = '20261204090000_exchange_deposit_refund_contract';
const refundFk = 'finance_bill_items_company_id_current_refund_contract_id_fkey';

it('Prisma 将当前可退合同映射为同企业的可空关联', () => {
  const models = Prisma.dmmf.datamodel.models;
  const fields = models.find(({ name }) => name === 'FinanceBillItem')?.fields;
  expect(fields?.find(({ name }) => name === 'currentRefundContractId')).toMatchObject({
    dbName: 'current_refund_contract_id', nativeType: ['Uuid', []], isRequired: false, hasDefaultValue: false,
  });
  expect(fields?.find(({ name }) => name === 'currentRefundContract')).toMatchObject({
    type: 'ContractTreaty', relationFromFields: ['companyId', 'currentRefundContractId'],
    relationToFields: ['companyId', 'id'], relationOnDelete: 'Restrict',
  });
  expect(models.find(({ name }) => name === 'ContractTreaty')?.uniqueFields).toContainEqual(['companyId', 'id']);
});

// 所有业务表均来自版本化迁移。管理连接只负责创建、删除本次随机命名的空库。
describe('换房押金明细的退款权结构迁移', () => {
  const dbName = `test_321_${randomUUID().replaceAll('-', '')}`;
  const versions = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name <= candidate)
    .map((entry) => entry.name).sort();
  let admin: Client;
  let db: Client;
  let created = false;

  function migrationSql(name: string) {
    return readFileSync(path.join(migrations, name, 'migration.sql'), 'utf8');
  }

  beforeAll(async () => {
    const url = process.env.MIGRATOR_DATABASE_URL;
    if (!url) throw new Error('一次性库演练需要 MIGRATOR_DATABASE_URL');
    admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
    created = true;
    const testUrl = new URL(url);
    testUrl.pathname = `/${dbName}`;
    db = new Client({ connectionString: testUrl.href });
    await db.connect();
    const previous = versions.filter((name) => name <= baseline);
    expect(previous.at(-1)).toBe(baseline);
    for (const name of previous) await db.query(migrationSql(name));
  });

  afterAll(async () => {
    try {
      await db?.end();
      if (created) await admin.query(`DROP DATABASE "${dbName}"`);
    } finally {
      await admin?.end();
    }
  });

  async function seedCompany(tag: string) {
    const id = async (sql: string, args: string[]) => (await db.query<{ id: string }>(sql, args)).rows[0].id;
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
    return { companyId, storeId, housingId };
  }

  async function seedContract({ companyId, storeId, housingId }: Awaited<ReturnType<typeof seedCompany>>, tag: string) {
    const contract = await db.query<{ id: string }>(`INSERT INTO contract_treaties (company_id, store_id, housing_id,
      contract_no, rent_type, business_type, contract_type, property_address_snapshot, house_code_snapshot,
      counterparty_name_snapshot, counterparty_phone_encrypted, counterparty_phone_hash, counterparty_phone_masked,
      contract_start, contract_end, rent_price)
      VALUES ($1, $2, $3, $4::text, 'TENANT_RECEIVABLE', 'WHOLE', 'PAPER_ARCHIVE',
        $4::text, $4::text, $4::text, $4::text, $4::text, $4::text, '2026-01-01', '2027-01-01', 0) RETURNING id`,
    [companyId, storeId, housingId, tag]);
    return contract.rows[0].id;
  }

  it('带旧明细升级、兼容旧写法；允许两来源同归一约，拒绝跨企业和单删受让约', async () => {
    const company = await seedCompany('测试-勿用-甲');
    const other = await seedCompany('测试-勿用-乙');
    const recipient = await seedContract(company, '测试-勿用-受让');
    const foreign = await seedContract(other, '测试-勿用-外企');
    const subject = await db.query<{ id: string }>(`INSERT INTO fee_subjects (company_id, group_code, subject_code, subject_name)
      VALUES ($1, '测试-勿用-押金', '测试-勿用-主押金', '测试-勿用-主押金') RETURNING id`, [company.companyId]);

    async function seedSource(tag: string) {
      const contractId = await seedContract(company, tag);
      const bill = await db.query<{ id: string }>(`INSERT INTO finance_bills (company_id, store_id, contract_id, bill_code,
        source_type, trade_direction, counterparty_type, counterparty_name, trade_date, receivable_amount)
        VALUES ($1, $2, $3, $4, 'CONTRACT_CYCLE', 'RECEIVABLE', 'TENANT', $4, '2026-01-01', 100) RETURNING id`,
      [company.companyId, company.storeId, contractId, tag]);
      const billId = bill.rows[0].id;
      // 只用升级前的列；同一条 INSERT 在升级前后都要成功。
      const item = await db.query<{ id: string }>(`INSERT INTO finance_bill_items (company_id, bill_id, fee_subject_id,
        bill_item_code, level1_code, level2_code, trade_direction, item_trade_date, amount)
        VALUES ($1, $2, $3, $4, '测试-勿用-押金', '测试-勿用-主押金', 'RECEIVABLE', '2026-01-01', 100) RETURNING id`,
      [company.companyId, billId, subject.rows[0].id, tag]);
      return { id: item.rows[0].id, bill_id: billId, contract_id: contractId };
    }

    const readSources = `SELECT i.id, i.bill_id, b.contract_id, i.current_refund_contract_id
      FROM finance_bill_items i JOIN finance_bills b ON b.id = i.bill_id ORDER BY i.bill_item_code`;
    const first = await seedSource('测试-勿用-A');
    await expect(db.query(readSources)).rejects.toMatchObject({ code: '42703' }); // 旧库确实缺列
    // 按版本目录升级；在旧分支上没有新迁移时，下一次读来源将真正在缺列处失败。
    for (const name of versions.filter((version) => version > baseline)) await db.query(migrationSql(name));
    const second = await seedSource('测试-勿用-B');
    const sources = [first, second];
    expect((await db.query(readSources)).rows).toEqual(sources.map((row) => ({ ...row, current_refund_contract_id: null })));
    expect((await db.query(`SELECT data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'finance_bill_items' AND column_name = 'current_refund_contract_id'`)).rows)
      .toEqual([{ data_type: 'uuid', is_nullable: 'YES', column_default: null }]);
    expect((await db.query(`SELECT pg_get_indexdef(indexrelid, 1, true) AS first, pg_get_indexdef(indexrelid, 2, true) AS second
      FROM pg_index WHERE indexrelid = to_regclass('public.finance_bill_items_company_id_current_refund_contract_id_idx')
      AND indrelid = 'public.finance_bill_items'::regclass AND indisvalid AND NOT indisunique`)).rows)
      .toEqual([{ first: 'company_id', second: 'current_refund_contract_id' }]);

    const ids = sources.map(({ id }) => id);
    const assign = `UPDATE finance_bill_items SET current_refund_contract_id = $1 WHERE id = ANY($2::uuid[])`;
    expect((await db.query(assign, [recipient, ids])).rowCount).toBe(2);
    await db.query(migrationSql(candidate)); // 已有归属时重放也不改写原单和明细
    await expect(db.query(assign, [foreign, [first.id]])).rejects.toMatchObject({ code: '23503', constraint: refundFk });
    const deleteRecipient = `DELETE FROM contract_treaties WHERE id = $1`;
    await expect(db.query(deleteRecipient, [recipient])).rejects.toMatchObject({ code: '23503', constraint: refundFk });
    expect((await db.query(readSources)).rows).toEqual(sources.map((row) => ({ ...row, current_refund_contract_id: recipient })));
    expect((await db.query('DELETE FROM finance_bill_items WHERE id = ANY($1::uuid[])', [ids])).rowCount).toBe(2);
    expect((await db.query(deleteRecipient, [recipient])).rowCount).toBe(1);
  });
});
