import { AUTH_CODES } from '@mengine/contracts';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import type { TenantContext } from '../src/common/tenant.context';
import { ContractService } from '../src/modules/contract/contract.service';

const tenant: TenantContext = {
  companyId: 'company',
  userId: 'user',
  memberId: 'member',
  storeId: 'store',
  groupId: null,
  positionId: 'position',
  cityId: 'city',
  sessionId: 'session',
  requestId: 'request',
  displayName: '测试-勿用 操作员',
  phoneMasked: '000****0000',
  visibleRangePolicy: DEFAULT_VISIBLE_RANGE,
  fieldMaskingConfig: {},
  authCodes: [AUTH_CODES.WHOLE_TENANT_UPDATE],
  isSuperManager: true,
  dataRange: 'COMPANY',
};

function contractFixture() {
  const stage = {
    payCount: 1,
    startDate: new Date('2026-12-01'),
    endDate: new Date('2027-03-31'),
    dueDate: new Date('2026-12-08'),
    stageAmount: '8000.00',
    freeRentDays: 7,
  };
  const increase = { startDate: '2027-04-01', endDate: '2027-11-30', amount: '120.00' };
  const otherDeposit = { costName: '测试-勿用 门禁卡押金', costMethod: 1, costMoney: '123.00' };
  const otherFee = { costName: '物管费', costMethod: 6, costMoney: '86.00' };
  const legacyFeeId = '11111111-0002-4000-8000-000000000001';
  let contract = {
    id: 'contract',
    rentType: 'TENANT_RECEIVABLE',
    businessType: 'WHOLE',
    contractType: 'PAPER_ARCHIVE',
    contractStatus: 'ACTIVE',
    signStatus: 'SIGNED',
    housing: { deletedAt: null },
    counterpartyNameSnapshot: '测试-勿用 半月计价租客',
    contractStart: new Date('2026-12-01'),
    contractEnd: new Date('2027-11-30'),
    rentPrice: '1000.00',
    priceUnit: 'PER_HALF_MONTH',
    depositMoney: '1500.00',
    paymentMethodCode: '-1',
    escalationType: 3,
    escalationConfig: { irregularIncreaseList: [increase] },
    advanceType: 'FIXED',
    advanceDays: 0,
    fixedDay: 8,
    giveDays: 7,
    freeRentDays: 7,
    otherDeposits: [otherDeposit],
    otherExpensesSnapshot: [otherFee, { feeSubjectId: legacyFeeId, amount: '95.00' }],
    rentStages: [stage],
    financeBills: [],
    version: 1,
  };
  const update = vi.fn(async ({ data }: { data: { rentPrice?: string; priceUnit?: string } }) => {
    const { rentPrice = contract.rentPrice, priceUnit = contract.priceUnit } = data;
    contract = { ...contract, rentPrice, priceUnit, version: contract.version + 1 };
    return contract;
  });
  const tx = {
    contractTreaty: { findFirst: vi.fn(async () => contract), update },
    businessRuleConfig: { findFirst: vi.fn(async () => null) },
    positionRole: { findFirst: vi.fn(async () => null) },
    financialAuditLog: { create: vi.fn() },
    feeSubject: {
      findMany: vi.fn(async () => [{ id: legacyFeeId, subjectName: '测试-勿用 首期服务费' }]),
    },
  };
  const prisma = { withTenant: (_companyId: string, run: (db: typeof tx) => unknown) => run(tx) };
  const service = new ContractService(prisma as unknown as TenantPrismaService);
  return { service, update, id: contract.id, increase, otherDeposit, otherFee };
}

describe('租客合同计费条款详情与保存', () => {
  it('详情从实际合同读取价格单位、缴费方式、递增、不规则分期和其他费用', async () => {
    const { service, id, increase, otherDeposit, otherFee } = contractFixture();
    await expect(service.getContractDetail(tenant, id)).resolves.toMatchObject({
      rentPrice: '1000.00',
      priceUnit: 'PER_HALF_MONTH',
      paymentMethodCode: '-1',
      escalationType: 3,
      irregularIncreaseList: [increase],
      rentStages: [{
        payCount: 1, startDate: '2026-12-01', endDate: '2027-03-31', dueDate: '2026-12-08', stageAmount: '8000.00',
      }],
      advanceType: 'FIXED',
      fixedDay: 8,
      giveDays: 7,
      otherDeposits: [otherDeposit],
      otherFees: [otherFee, { costName: '测试-勿用 首期服务费', costMethod: 1, costMoney: '95.00' }],
    });
  });

  it('按现有价格、押金及日期可见范围投影详情，金额和日期不会从新增字段泄露', async () => {
    const { service, id } = contractFixture();
    await expect(service.getContractDetail({ ...tenant, isSuperManager: false }, id)).resolves.toMatchObject({
      rentPrice: null,
      depositMoney: null,
      irregularIncreaseList: [{ startDate: '***', endDate: '***', amount: '***' }],
      rentStages: [{ startDate: '***', endDate: '***', dueDate: '***', stageAmount: '***' }],
      otherDeposits: [{ costMoney: '***' }],
      otherFees: [{ costMoney: '***' }, { costMoney: '***' }],
    });
  });

  it('同一次更新写入金额和单位，保留既有账期', async () => {
    const { service, update, id } = contractFixture();
    const { rentStages } = await service.getContractDetail(tenant, id);
    const result = await service.updateTenantContract(tenant, id, {
      mode: 'UPDATE', version: 1, leasePrice: '75.00', priceUnit: 'PER_DAY',
    });
    expect(update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      data: expect.objectContaining({ rentPrice: '75.00', priceUnit: 'PER_DAY' }),
    }));
    expect(result).toMatchObject({ rentPrice: '75.00', priceUnit: 'PER_DAY', paymentMethodCode: '-1', rentStages });
  });

  it('已有仅提交租金的调用保留合同原单位', async () => {
    const { service, id } = contractFixture();
    await expect(service.updateTenantContract(tenant, id, { version: 1, leasePrice: '1250.00' }))
      .resolves.toMatchObject({ rentPrice: '1250.00', priceUnit: 'PER_HALF_MONTH' });
  });

  it.each([
    { priceUnit: 'PER_DAY' },
    { leasePrice: '1000.00', priceUnit: 'UNKNOWN' },
    { mode: 'PERFECT', leasePrice: '1000.00', priceUnit: 'PER_DAY' },
  ])('拒绝无效价格单位或完善模式更改单位：%j', async (body) => {
    const { service, id, update } = contractFixture();
    await expect(service.updateTenantContract(tenant, id, body)).rejects.toMatchObject({ status: 400 });
    expect(update).not.toHaveBeenCalled();
  });
});
