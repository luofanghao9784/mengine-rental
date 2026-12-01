import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const migrationPath = path.resolve(
  __dirname, '../prisma/migrations/20261202090000_work_order_credit_post_approval_backfill/migration.sql',
);
const migration = readFileSync(migrationPath, 'utf8');

describe('历史挂账申请回填', () => {
  it('只按申请快照唯一匹配回填，不按提交时间猜测，歧义或快照缺失保持未绑定', async () => {
    const migratorUrl = process.env.MIGRATOR_DATABASE_URL;
    if (!migratorUrl) throw new Error('MIGRATOR_DATABASE_URL is required');
    const db = new Client({ connectionString: migratorUrl });
    const companyId = randomUUID();
    const storeId = randomUUID();
    const communityId = randomUUID();
    const housingId = randomUUID();
    const roomId = randomUUID();
    const orderIds = {
      amountMatch: randomUUID(),
      oldestMatch: randomUUID(),
      ambiguous: randomUUID(),
      missingSnapshot: randomUUID(),
      alreadyBound: randomUUID(),
      responsibilityMismatch: randomUUID(),
      addressMismatch: randomUUID(),
      notPending: randomUUID(),
    };
    const approvalIds = {
      oldAmount: randomUUID(),
      currentAmount: randomUUID(),
      oldest: randomUUID(),
      ambiguousA: randomUUID(),
      ambiguousB: randomUUID(),
      missingOld: randomUUID(),
      missingNoAmount: randomUUID(),
      existingBound: randomUUID(),
      alreadyBoundPending: randomUUID(),
      wrongResponsibility: randomUUID(),
      wrongAddress: randomUUID(),
      notPendingMatch: randomUUID(),
    };
    const address = '测试-勿用 回填小区 1 101';

    await db.connect();
    try {
      await db.query(`CREATE TEMP TABLE repair_work_orders (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        store_id uuid NOT NULL,
        room_id uuid NOT NULL,
        order_no text NOT NULL,
        responsibility text NOT NULL,
        collect_cost numeric(14, 2) NOT NULL DEFAULT 0,
        parts_cost numeric(14, 2) NOT NULL DEFAULT 0,
        credit_post_status text NOT NULL DEFAULT 'PENDING_POST',
        credit_post_approval_id uuid,
        finance_bill_id uuid,
        deleted_at timestamptz
      )`);
      await db.query(`CREATE TEMP TABLE approval_instances (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        biz_scene text NOT NULL,
        biz_entity_type text NOT NULL,
        biz_entity_id uuid NOT NULL,
        audit_status text NOT NULL,
        store_id uuid,
        payload_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
        submitted_at timestamptz NOT NULL DEFAULT now()
      )`);
      await db.query(`CREATE TEMP TABLE rooms (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        housing_id uuid NOT NULL,
        room_number text NOT NULL
      )`);
      await db.query(`CREATE TEMP TABLE housings (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        community_id uuid NOT NULL,
        door_number text NOT NULL
      )`);
      await db.query(`CREATE TEMP TABLE property_communities (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        community_name text NOT NULL
      )`);

      await db.query(
        `INSERT INTO pg_temp.property_communities (id, company_id, community_name) VALUES ($1, $2, $3)`,
        [communityId, companyId, '测试-勿用 回填小区'],
      );
      await db.query(
        `INSERT INTO pg_temp.housings (id, company_id, community_id, door_number) VALUES ($1, $2, $3, $4)`,
        [housingId, companyId, communityId, '1'],
      );
      await db.query(
        `INSERT INTO pg_temp.rooms (id, company_id, housing_id, room_number) VALUES ($1, $2, $3, $4)`,
        [roomId, companyId, housingId, '101'],
      );

      async function addOrder(input: {
        id: string;
        orderNo: string;
        collectCost?: string;
        partsCost?: string;
        responsibility?: string;
        creditPostStatus?: string;
        creditPostApprovalId?: string | null;
      }) {
        await db.query(
          `INSERT INTO pg_temp.repair_work_orders
            (id, company_id, store_id, room_id, order_no, responsibility, collect_cost, parts_cost,
             credit_post_status, credit_post_approval_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            input.id,
            companyId,
            storeId,
            roomId,
            input.orderNo,
            input.responsibility ?? 'TENANT',
            input.collectCost ?? '60.00',
            input.partsCost ?? '0.00',
            input.creditPostStatus ?? 'PENDING_POST',
            input.creditPostApprovalId ?? null,
          ],
        );
      }

      async function addApproval(input: {
        id: string;
        workOrderId: string;
        snapshot: Record<string, unknown>;
        auditStatus?: string;
        submittedAt?: Date;
      }) {
        await db.query(
          `INSERT INTO pg_temp.approval_instances
            (id, company_id, biz_scene, biz_entity_type, biz_entity_id, audit_status, store_id,
             payload_snapshot, submitted_at)
           VALUES ($1, $2, 'REPAIR_CREDIT_POST', 'RepairWorkOrder', $3, $4, $5, $6::jsonb, $7)`,
          [
            input.id,
            companyId,
            input.workOrderId,
            input.auditStatus ?? 'PENDING',
            storeId,
            JSON.stringify(input.snapshot),
            input.submittedAt ?? new Date(),
          ],
        );
      }

      function snapshot(input: {
        orderNo: string;
        billAmount?: string;
        responsibility?: string;
        direction?: string;
        address?: string;
        approvalId?: string;
        includeAmount?: boolean;
      }) {
        const value: Record<string, unknown> = {
          orderNo: input.orderNo,
          address: input.address ?? address,
          direction: input.direction ?? (
            (input.responsibility ?? 'TENANT') === 'TENANT' ? 'RECEIVABLE' : 'PAYABLE'
          ),
          responsibility: input.responsibility ?? 'TENANT',
          roomId,
          storeId,
          collectCost: input.billAmount ?? '60.00',
          partsCost: '0.00',
          ...(input.approvalId ? { creditPostApprovalId: input.approvalId } : {}),
        };
        if (input.includeAmount !== false) value.billAmount = input.billAmount ?? '60.00';
        return value;
      }

      await addOrder({ id: orderIds.amountMatch, orderNo: 'O-AMOUNT-MATCH', collectCost: '60.00' });
      await addApproval({
        id: approvalIds.oldAmount,
        workOrderId: orderIds.amountMatch,
        snapshot: snapshot({ orderNo: 'O-AMOUNT-MATCH', billAmount: '100.00', approvalId: approvalIds.oldAmount }),
        submittedAt: new Date(Date.now() - 120_000),
      });
      await addApproval({
        id: approvalIds.currentAmount,
        workOrderId: orderIds.amountMatch,
        snapshot: snapshot({ orderNo: 'O-AMOUNT-MATCH', billAmount: '60.00', approvalId: approvalIds.currentAmount }),
        submittedAt: new Date(),
      });

      await addOrder({ id: orderIds.oldestMatch, orderNo: 'O-OLDEST-MATCH', collectCost: '100.00' });
      await addApproval({
        id: approvalIds.oldest,
        workOrderId: orderIds.oldestMatch,
        snapshot: snapshot({ orderNo: 'O-OLDEST-MATCH', billAmount: '100.00', approvalId: approvalIds.oldest }),
      });

      await addOrder({ id: orderIds.ambiguous, orderNo: 'O-AMBIGUOUS', collectCost: '60.00' });
      for (const approvalId of [approvalIds.ambiguousA, approvalIds.ambiguousB]) {
        await addApproval({
          id: approvalId,
          workOrderId: orderIds.ambiguous,
          snapshot: snapshot({ orderNo: 'O-AMBIGUOUS', billAmount: '60.00', approvalId }),
        });
      }

      await addOrder({ id: orderIds.missingSnapshot, orderNo: 'O-MISSING-SNAPSHOT', collectCost: '60.00' });
      await addApproval({
        id: approvalIds.missingOld,
        workOrderId: orderIds.missingSnapshot,
        snapshot: snapshot({ orderNo: 'O-MISSING-SNAPSHOT', billAmount: '100.00', approvalId: approvalIds.missingOld }),
      });
      await addApproval({
        id: approvalIds.missingNoAmount,
        workOrderId: orderIds.missingSnapshot,
        snapshot: snapshot({ orderNo: 'O-MISSING-SNAPSHOT', includeAmount: false, approvalId: approvalIds.missingNoAmount }),
      });

      await addOrder({
        id: orderIds.alreadyBound,
        orderNo: 'O-ALREADY-BOUND',
        collectCost: '60.00',
        creditPostApprovalId: approvalIds.existingBound,
      });
      await addApproval({
        id: approvalIds.alreadyBoundPending,
        workOrderId: orderIds.alreadyBound,
        snapshot: snapshot({ orderNo: 'O-ALREADY-BOUND', billAmount: '60.00', approvalId: approvalIds.alreadyBoundPending }),
      });

      await addOrder({
        id: orderIds.responsibilityMismatch,
        orderNo: 'O-RESPONSIBILITY',
        collectCost: '60.00',
        responsibility: 'TENANT',
      });
      await addApproval({
        id: approvalIds.wrongResponsibility,
        workOrderId: orderIds.responsibilityMismatch,
        snapshot: snapshot({
          orderNo: 'O-RESPONSIBILITY',
          billAmount: '60.00',
          responsibility: 'COMPANY',
          approvalId: approvalIds.wrongResponsibility,
        }),
      });

      await addOrder({ id: orderIds.addressMismatch, orderNo: 'O-ADDRESS', collectCost: '60.00' });
      await addApproval({
        id: approvalIds.wrongAddress,
        workOrderId: orderIds.addressMismatch,
        snapshot: snapshot({
          orderNo: 'O-ADDRESS',
          billAmount: '60.00',
          address: '测试-勿用 其它小区 1 101',
          approvalId: approvalIds.wrongAddress,
        }),
      });

      await addOrder({
        id: orderIds.notPending,
        orderNo: 'O-NOT-PENDING',
        collectCost: '60.00',
        creditPostStatus: 'WAIVED',
      });
      await addApproval({
        id: approvalIds.notPendingMatch,
        workOrderId: orderIds.notPending,
        snapshot: snapshot({ orderNo: 'O-NOT-PENDING', billAmount: '60.00', approvalId: approvalIds.notPendingMatch }),
      });

      await db.query(
        migration
          .replaceAll('public.repair_work_orders', 'pg_temp.repair_work_orders')
          .replaceAll('public.approval_instances', 'pg_temp.approval_instances')
          .replaceAll('public.rooms', 'pg_temp.rooms')
          .replaceAll('public.housings', 'pg_temp.housings')
          .replaceAll('public.property_communities', 'pg_temp.property_communities'),
      );

      const bound = await db.query<{ id: string; credit_post_approval_id: string | null }>(
        `SELECT id, credit_post_approval_id FROM pg_temp.repair_work_orders`,
      );
      const boundById = new Map(bound.rows.map((row) => [row.id, row.credit_post_approval_id]));
      expect(boundById.get(orderIds.amountMatch)).toBe(approvalIds.currentAmount);
      expect(boundById.get(orderIds.oldestMatch)).toBe(approvalIds.oldest);
      expect(boundById.get(orderIds.ambiguous)).toBeNull();
      expect(boundById.get(orderIds.missingSnapshot)).toBeNull();
      expect(boundById.get(orderIds.alreadyBound)).toBe(approvalIds.existingBound);
      expect(boundById.get(orderIds.responsibilityMismatch)).toBeNull();
      expect(boundById.get(orderIds.addressMismatch)).toBeNull();
      expect(boundById.get(orderIds.notPending)).toBeNull();
    } finally {
      await db.end();
    }
  });

  it('迁移只做回填 UPDATE，不重复新增挂账身份列，也不混入定金迁移', () => {
    expect(migration).not.toMatch(/ADD\s+COLUMN/i);
    expect(migration).not.toMatch(/earnest|deposit|refund/i);
    expect(migration).toContain('UPDATE public.repair_work_orders');
  });
});