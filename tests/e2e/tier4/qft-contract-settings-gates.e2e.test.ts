import { describe, expect, it } from 'vitest';
import { ApiClient, assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { DEMO_IDS } from '../lib/env.js';
import { createTempHousingAndRoom, ResourceTracker, uniqueTag } from '../lib/fixtures.js';

const SIGN_BLOCKED = 'Contract must be TO_BE_SIGNED to sign (current: PENDING_BEFORE_AUDIT)';

function stable(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortValue((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

async function contractGatePayload(client: ApiClient): Promise<Record<string, unknown>> {
  const rules = assertApiSuccess(
    await client.get<Array<{ ruleKey: string; effectiveValue: Record<string, unknown> }>>('/api/v1/rules/effective', {
      query: { ruleDomain: 'AUDIT_GATE' },
    }),
    200,
  );
  const row = rules.find((item) => item.ruleKey === 'contract_gates');
  expect(row?.ruleKey).toBe('contract_gates');
  return { ...(row?.effectiveValue ?? {}) };
}

describe('合同设置：租客租前审核开关', () => {
  it('开启租客租前审核后不能生成合同，关闭后恢复', async () => {
    const { client } = await clientFor('adminAlpha');
    const tracker = new ResourceTracker(client);
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const original = await contractGatePayload(client);
    tracker.trackRuleSnapshot(
      {
        scopeType: 'COMPANY',
        scopeId: DEMO_IDS.companyAlpha,
        ruleDomain: 'AUDIT_GATE',
        ruleKey: 'contract_gates',
        rulePayload: original,
      },
      client,
    );
    const phoneBase = String(Date.now()).slice(-4);
    let restoreProblem = '';

    try {
      assertApiSuccess(
        await client.patch('/api/v1/contract-gates', { tenantsBefore: true }),
        200,
      );
      const blockedPlace = await createTempHousingAndRoom(client, tracker, {
        storeId: DEMO_IDS.storePudong,
        houseCode: uniqueTag('测试勿用FY'),
        doorNumber: uniqueTag('测试勿用'),
      });
      const blocked = assertApiSuccess(
        await client.post<Record<string, unknown>>('/api/v1/contracts', {
          rentType: 'TENANT_RECEIVABLE',
          businessType: 'WHOLE',
          housingId: blockedPlace.housing.id,
          roomId: blockedPlace.primaryRoom.id,
          counterpartyName: '测试-勿用 张三',
          counterpartyPhone: `1380008${phoneBase}`,
          contractStart: '2026-12-01',
          contractEnd: '2027-05-31',
          rentPrice: '3000.00',
          depositMoney: '3000.00',
          paymentMethodCode: 'monthly',
        }),
        201,
      );
      tracker.trackContract(String(blocked.id), client);
      expect(blocked.contractStatus).toBe('PENDING_BEFORE_AUDIT');
      expect(blocked.beforeAuditStatus).toBe('PENDING');
      const blockedSign = await client.post(`/api/v1/contracts/${String(blocked.id)}/sign`, {
        signMode: 'PAPER_UPLOAD',
        paperFileUrls: [],
      });
      expect(blockedSign.status).toBe(409);
      expect(blockedSign.error?.message).toBe(SIGN_BLOCKED);

      assertApiSuccess(
        await client.patch('/api/v1/contract-gates', { tenantsBefore: false }),
        200,
      );
      const restoredPlace = await createTempHousingAndRoom(client, tracker, {
        storeId: DEMO_IDS.storePudong,
        houseCode: uniqueTag('测试勿用FY'),
        doorNumber: uniqueTag('测试勿用'),
      });
      const restored = assertApiSuccess(
        await client.post<Record<string, unknown>>('/api/v1/contracts', {
          rentType: 'TENANT_RECEIVABLE',
          businessType: 'WHOLE',
          housingId: restoredPlace.housing.id,
          roomId: restoredPlace.primaryRoom.id,
          counterpartyName: '测试-勿用 张三',
          counterpartyPhone: `1380009${phoneBase}`,
          contractStart: '2026-12-01',
          contractEnd: '2027-05-31',
          rentPrice: '3000.00',
          depositMoney: '3000.00',
          paymentMethodCode: 'monthly',
        }),
        201,
      );
      tracker.trackContract(String(restored.id), client);
      expect(restored.contractStatus).toBe('TO_BE_SIGNED');
      expect(restored.beforeAuditStatus).toBe('NOT_REQUIRED');
      const signed = await client.post(`/api/v1/contracts/${String(restored.id)}/sign`, {
        signMode: 'PAPER_UPLOAD',
        paperFileUrls: [],
      });
      expect(signed.status).toBe(200);
    } finally {
      try {
        const putBack = await client.put(`/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
          rulePayload: original,
        });
        if (!putBack.ok) {
          restoreProblem = `审批开关恢复失败 HTTP ${putBack.status}: ${putBack.rawText}`;
        } else {
          const after = await contractGatePayload(client);
          if (stable(after) !== stable(original)) {
            restoreProblem = '审批开关没有恢复到打开前的内容';
          }
        }
      } catch (err) {
        restoreProblem = err instanceof Error ? err.message : '审批开关恢复失败';
        expect(restoreProblem).toBe('');
      }
      await tracker.cleanupAll();
    }
    expect(restoreProblem).toBe('');
  });
});
