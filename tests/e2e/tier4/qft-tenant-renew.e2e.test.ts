import { afterEach, describe, expect, it } from 'vitest';
import { assertApiSuccess, type ApiClient } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { ResourceTracker, createTempHousingAndRoom, uniqueTag } from '../lib/fixtures.js';

/**
 * 第 3 批 PR15 租客续约 E2E：用「测试-勿用」假合同走一遍续约，
 * 核对金额与手算一致（原合同月租 500.00 / 押金 600.00；新月租 520.00、押金不变、季付 1 年）。
 */
describe('全房通租客续约 E2E', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  async function createRenewableContract(tag: string) {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, {
      houseCode: `测试-勿用-${uniqueTag(`fy-${tag}`).slice(-8)}`,
      doorNumber: `测试-勿用-${uniqueTag(`dr-${tag}`).slice(-6)}`,
      defaultPricingAmount: '500.00',
    });
    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/contracts/register-tenant', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: housing.id,
        roomId: primaryRoom.id,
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
    tracker.trackContract(String(created.id), client);
    const detail = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${created.id}`),
      200,
    );
    return { client, contract: created, version: detail.version as number };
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
      [200, 201],
    );
    tracker.trackContract(String(renewed.id), client);
    return renewed;
  }

  it('测试-勿用假合同续约后按月租 520.00 生成 4 期各 1560.00，押金不变', async () => {
    const { client, contract, version } = await createRenewableContract('RN');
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

    const parent = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${contract.id}`),
      200,
    );
    expect(parent.isRenewed).toBe(true);
    expect(parent.contractStatus).toBe('SETTLED_CLOSED');
  }, 120_000);

  it('续租提示沿续约链返回精确统计（新合同尚无结清租金账单）', async () => {
    const { client, contract, version } = await createRenewableContract('RH');
    const renewed = await renew(client, String(contract.id), version);

    const hint = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${renewed.id}/renewal-hint`),
      200,
    );
    // 假合同只登记未收款核销，链上已结清租金账单为 0，所以三项统计精确为 0；
    // 入住日取链上最早合同（原合同）的起始日 2026-11-27；信用评级待采集，固定占位「-」。
    expect(hint).toEqual({
      creditRatingLabel: '-',
      creditReportConnected: false,
      moveInDate: '2026-11-27',
      totalRentPayments: 0,
      overdueCount: 0,
      maxOverdueDays: 0,
    });
  }, 120_000);
});
