import { randomUUID } from 'node:crypto';
import { createRuntimePrismaClient, runInTenantTx } from '../../../packages/database/src/client.js';
import { DEMO_IDS } from '../lib/env.js';
import { afterEach, describe, expect, it } from 'vitest';
import { assertApiSuccess, type ApiClient } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { uniqueTag } from '../lib/fixtures.js';

/**
 * 第 3 批 PR15 租客续约 E2E：用「测试-勿用」假合同走一遍续约，
 * 核对金额与手算一致（原合同月租 500.00 / 押金 600.00；新月租 520.00、押金不变、季付 1 年）。
 */
describe('全房通租客续约 E2E', () => {
  const fixtures: Array<{ housingId: string; client: ApiClient }> = [];

  afterEach(async () => {
    const prisma = createRuntimePrismaClient();
    try {
      for (const { housingId, client } of fixtures.splice(0)) {
        await runInTenantTx(prisma, DEMO_IDS.companyAlpha, async (tx) => {
          await tx.room.updateMany({ where: { housingId }, data: { activeContractId: null, leaseState: 'VACANT' } });
          await tx.financeFlowRecord.deleteMany({ where: { allocations: { some: { bill: { housingId } } } } });
          await tx.contractRentStage.deleteMany({ where: { contract: { housingId } } });
          await tx.financeBill.deleteMany({ where: { housingId } });
          await tx.contractTreaty.deleteMany({ where: { housingId } });
        });
        assertApiSuccess(await client.post(`/api/v1/housings/${housingId}/soft-delete`, {}), 200);
        expect((await client.delete(`/api/v1/recycle-bin/housings/${housingId}`)).status).toBe(204);
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  async function createRenewableContract(tag: string) {
    const { client } = await clientFor('adminAlpha');
    const houseCode = `测试-勿用-${uniqueTag(tag)}`;
    const housing = assertApiSuccess(
      await client.post<{ id: string; rooms: Array<{ id: string }> }>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE',
        houseCode, doorNumber: houseCode, roomCount: 1, defaultPricingAmount: '500.00',
      }),
      201,
    );
    fixtures.push({ housingId: housing.id, client });
    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/contracts/register-tenant', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: housing.id,
        roomId: housing.rooms[0].id,
        name: `测试-勿用 续约${uniqueTag(`nm-${tag}`).slice(-6)}`,
        phone: '13800000000',
        tenantNature: 'PERSONAL',
        identityType: 'PASSPORT',
        leaseStarttime: '2026-11-27',
        leaseEndtime: '2027-11-26',
        limitYear: 1,
        limitMonth: 0,
        limitDay: 0,
        leasePrice: '500.00',
        depositMoney: '600.00',
        beforePostpone: 'ADVANCE',
        advanceDay: 0,
        giveDays: 0,
        addType: 0,
        priceUnit: 'PER_MONTH',
        applyEarnestDeduction: false,
        alignLandlord: false,
        paymentMethod: 3,
        internalRemark: '测试-勿用 续约 E2E',
      }),
      201,
    );
    assertApiSuccess(await client.post(`/api/v1/contracts/${created.id}/sign`, {
      signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.invalid/测试-勿用-renew.pdf'],
    }), 200);
    const detail = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${created.id}`),
      200,
    );
    expect(detail.signStatus).toBe('SIGNED');
    return { client, contract: created, version: detail.version as number, houseCode };
  }

  async function renew(
    client: ApiClient,
    contractId: string,
    version: number,
  ) {
    const renewed = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/contracts/${contractId}/renew`, {
        newContractEnd: '2028-11-26',
        newRentPrice: '520.00',
        newDepositMoney: '600.00',
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version,
      }),
      201,
    );
    return renewed;
  }

  it('测试-勿用假合同续约后按月租 520.00 生成 4 期各 1560.00，押金不变', async () => {
    const { client, contract, version, houseCode } = await createRenewableContract('RN');
    const renewed = await renew(client, String(contract.id), version);

    expect(renewed.contractNature).toBe('RENEWAL');
    expect(renewed.contractStart).toBe('2027-11-27');
    expect(renewed.contractEnd).toBe('2028-11-26');
    expect(renewed.rentPrice).toBe('520.00');
    expect(renewed.depositMoney).toBe('600.00');

    const detail = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${renewed.id}`),
      200,
    );
    // 手算：月租 520.00，季付 1 年 = 4 期 × 3 个月 × 520.00 = 1560.00/期，合计 6240.00。
    const stageAmounts = (detail.rentStages as Array<{ stageAmount: string }>).map((s) => s.stageAmount);
    expect(stageAmounts).toEqual(['1560.00', '1560.00', '1560.00', '1560.00']);
    expect(stageAmounts.reduce((sum, cur) => sum + Number(cur), 0).toFixed(2)).toBe('6240.00');

    const list = assertApiSuccess(await client.get<Array<{
      id: string; version: number; contractId: string; tradeDate: string; receivableAmount: string;
    }>>('/api/v1/finance/bills', { query: { keyword: houseCode, sourceType: 'CONTRACT_CYCLE' } }), 200);
    const bills = list.filter((bill) => bill.contractId === renewed.id).sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
    expect(bills.map((bill) => [bill.tradeDate, bill.receivableAmount])).toEqual([
      ['2027-11-27', '1560.00'], ['2028-02-27', '1560.00'], ['2028-05-27', '1560.00'], ['2028-08-27', '1560.00'],
    ]);
    const first = bills[0];
    assertApiSuccess(await client.post(`/api/v1/finance/bills/${first.id}/settle`, {
      paymentMethodCode: 'CASH', tradeAmount: '1560.00', version: first.version, transactionAt: '2027-11-27T00:00:00Z',
    }, { headers: { 'Idempotency-Key': randomUUID() } }), 200);
    const paid = assertApiSuccess(await client.get(`/api/v1/finance/bills/${first.id}`), 200);
    expect(paid).toMatchObject({ id: first.id, billStatus: 'SETTLED', debtAmount: '0.00' });

    const parent = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${contract.id}`),
      200,
    );
    expect(parent.isRenewed).toBe(true);
    expect(parent.contractStatus).toBe('SETTLED_CLOSED');
    const again = await client.post(`/api/v1/contracts/${contract.id}/renew`, {
      newContractEnd: '2029-11-26', newRentPrice: '520.00', version: parent.version,
    });
    expect(again.status).toBe(409);
  });

  it('续租提示沿续约链返回精确统计（新合同尚无结清租金账单）', async () => {
    const { client, contract, version } = await createRenewableContract('RH');
    const renewed = await renew(client, String(contract.id), version);

    const hint = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${renewed.id}/renewal-hint`),
      200,
    );
    // 假合同只登记未收款核销，链上已结清租金账单为 0，所以三项统计精确为 0；
    // 入住日取链上最早合同（原合同）的起始日 2026-11-27；信用评级待采集，固定占位「-」。
    // 续约起始日来自 renewal-hint 的 renewalStartDate：超管在运营范围内且新合同可续约，
    // 取新合同到期日 2028-11-26（见上一用例）的次日，即 2028-11-27。
    expect(hint).toEqual({
      creditRatingLabel: '-',
      creditReportConnected: false,
      moveInDate: '2026-11-27',
      totalRentPayments: 0,
      overdueCount: 0,
      maxOverdueDays: 0,
      renewalStartDate: '2028-11-27',
    });
  });
});
