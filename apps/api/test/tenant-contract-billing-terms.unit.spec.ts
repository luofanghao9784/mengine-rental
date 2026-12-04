import {
  AUTH_CODES,
  buildDefaultCompanyCoreFieldConfig,
  buildDefaultPositionCorePermissions,
  syncLegacyFieldMaskingFromCore,
  type CoreBizType,
  type CoreField3BizMatrix,
} from '@mengine/contracts';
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

const staff: TenantContext = {
  ...tenant,
  authCodes: [AUTH_CODES.CONTRACT_TREATY_VIEW, AUTH_CODES.CONTRACT_TREATY_CREATE, AUTH_CODES.WHOLE_TENANT_UPDATE],
  isSuperManager: false,
  dataRange: 'STORE',
  fieldMaskingConfig: {
    viewLeasePrice: true,
    viewTenantsDepositMoney: true,
    viewLeaseStarttime: true,
    viewLeaseEndtime: true,
    viewPayInfo: true,
  },
};

function contractFixture({
  businessType = 'WHOLE',
  creatorMemberId = 'other-member',
  priceUnit = 'PER_HALF_MONTH',
  renewal = false,
  paymentMethodCode = '-1',
  escalationType = 3,
  companyCoreConfig = buildDefaultCompanyCoreFieldConfig(),
  corePermissions = buildDefaultPositionCorePermissions(false),
  lease,
}: {
  businessType?: CoreBizType;
  creatorMemberId?: string;
  priceUnit?: string;
  renewal?: boolean;
  paymentMethodCode?: string;
  escalationType?: number;
  companyCoreConfig?: CoreField3BizMatrix;
  corePermissions?: CoreField3BizMatrix;
  lease?: { start: string; end: string; term: { limitYear: number; limitMonth: number; limitDay: number } };
} = {}) {
  Object.assign(companyCoreConfig.WHOLE.tenantFields, {
    paymentMethod: true,
    escalationClause: true,
    rentDetail: true,
    paymentInfo: true,
  });
  const giveDays = renewal ? 0 : 7;
  const freeRentDays = renewal ? 9 : 7;
  const stage = {
    payCount: 1,
    startDate: new Date('2026-12-01'),
    endDate: new Date('2027-03-31'),
    dueDate: new Date('2026-12-08'),
    stageAmount: '8000.00',
    freeRentDays,
  };
  const increase = { startDate: '2027-04-01', endDate: '2027-11-30', amount: '120.00' };
  const otherDeposit = { costName: '测试-勿用 门禁卡押金', costMethod: 1, costMoney: '123.00' };
  const otherFee = { costName: '物管费', costMethod: 6, costMoney: '86.00' };
  const legacyFeeId = '11111111-0002-4000-8000-000000000001';
  let contract = {
    id: 'contract',
    roomId: 'room',
    storeId: tenant.storeId,
    rentType: 'TENANT_RECEIVABLE',
    businessType,
    creatorMemberId,
    contractType: 'PAPER_ARCHIVE',
    contractNature: renewal ? 'RENEWAL' : 'NEW_SIGN',
    contractStatus: 'ACTIVE',
    signStatus: 'SIGNED',
    housing: { deletedAt: null },
    counterpartyNameSnapshot: '测试-勿用 半月计价租客',
    contractStart: new Date(lease?.start ?? '2026-12-01'),
    contractEnd: new Date(lease?.end ?? '2027-11-30'),
    rentPrice: '1000.00',
    priceUnit,
    depositMoney: '1500.00',
    paymentMethodCode,
    escalationType,
    escalationConfig: escalationType === 3 ? { irregularIncreaseList: [increase] } : null,
    contractExtrasJson: {
      ...lease?.term,
      ...(renewal ? { giveDays, freeRentDays } : {}),
      ...(escalationType === 0 ? { annualEscalationPct: 5 } : {}),
      ...(escalationType === 1 || escalationType === 2 ? { escalationValues: [0, 7.5] } : {}),
    },
    advanceType: 'FIXED',
    advanceDays: 0,
    fixedDay: 8,
    giveDays,
    freeRentDays,
    otherDeposits: [otherDeposit],
    otherExpensesSnapshot: [otherFee, { feeSubjectId: legacyFeeId, amount: '95.00' }],
    rentStages: [stage],
    financeBills: [],
    version: 1,
  };
  const update = vi.fn(async ({ data }: { data: Partial<Pick<typeof contract,
    'rentPrice' | 'priceUnit' | 'contractStart' | 'contractEnd' | 'contractExtrasJson'>> }) => {
    contract = { ...contract, ...data, version: contract.version + 1 };
    return contract;
  });
  const tx = {
    contractTreaty: {
      findFirst: vi.fn(async ({ where }: { where: { rentType?: string } }) =>
        where.rentType === 'LANDLORD_PAYABLE' ? null : contract),
      findMany: vi.fn(async () => [contract]),
      count: vi.fn(async () => 1),
      update,
    },
    room: { findFirst: vi.fn(async () => ({ id: contract.roomId })) },
    businessRuleConfig: { findFirst: vi.fn(async () => ({ rulePayload: companyCoreConfig })) },
    positionRole: { findFirst: vi.fn(async () => ({ corePermissions })) },
    financialAuditLog: { create: vi.fn() },
    feeSubject: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => [{ id: legacyFeeId, subjectName: '测试-勿用 首期服务费' }]),
    },
  };
  const prisma = { withTenant: (_companyId: string, run: (db: typeof tx) => unknown) => run(tx) };
  const service = new ContractService(prisma as unknown as TenantPrismaService);
  return { service, update, id: contract.id, increase, otherDeposit, otherFee, findFeeSubjects: tx.feeSubject.findMany };
}

describe('租客合同计费条款详情与保存', () => {
  const selected = { limitYear: 0, limitMonth: 3, limitDay: 0 };
  const original = { limitYear: 0, limitMonth: 2, limitDay: 30 };
  const derived = { limitYear: 0, limitMonth: 2, limitDay: 29 };
  const lease = { start: '2026-11-28', end: '2027-02-26', term: original };
  const newDates = { leaseStarttime: '2026-11-30', leaseEndtime: '2027-02-27' };
  it.each([
    { label: '改期并明确选三个月', body: { ...newDates, selectedLeaseTerm: selected }, expected: selected },
    { label: '只传日期', body: newDates, expected: derived },
    { label: '散传期限和整包 extras', body: { ...newDates, ...selected, contractExtrasJson: selected }, expected: derived },
    { label: '所选期限不符', body: { ...newDates, selectedLeaseTerm: original }, expected: derived },
    { label: '实际未改日期', body: { leaseStarttime: lease.start, leaseEndtime: lease.end, selectedLeaseTerm: selected },
      expected: original },
    { label: '11-29 两种期限均匹配，保存明确选择的三个月', body: { ...newDates, leaseStarttime: '2026-11-29', selectedLeaseTerm: selected },
      expected: selected },
    { label: '所选期限不符，回落到仍匹配的库中期限',
      body: { ...newDates, leaseStarttime: '2026-11-29', selectedLeaseTerm: derived },
      expected: original },
    { label: 'R2-3 一天合同改成一个月',
      initial: { start: '2027-01-15', end: '2027-01-15', term: { limitYear: 0, limitMonth: 0, limitDay: 1 } },
      body: { leaseStarttime: '2027-01-15', leaseEndtime: '2027-02-14', selectedLeaseTerm: { limitYear: 0, limitMonth: 1, limitDay: 0 } },
      expected: { limitYear: 0, limitMonth: 1, limitDay: 0 } },
  ])('月末合同：$label', async ({ body, expected, initial }) => {
    const { service, id } = contractFixture({ lease: initial ?? lease });
    const expectedDetail = { version: 2, contractStart: body.leaseStarttime, contractEnd: body.leaseEndtime, contractExtrasJson: expected };
    await expect(service.updateTenantContract(tenant, id, { version: 1, mode: 'UPDATE', ...body })).resolves.toMatchObject(expectedDetail);
    await expect(service.getContractDetail(tenant, id)).resolves.toMatchObject(expectedDetail);
  });

  it.each([
    { label: '11-29 保存选择后重开，再改起日', initial: lease,
      first: { leaseStarttime: '2026-11-29', leaseEndtime: newDates.leaseEndtime, selectedLeaseTerm: selected } },
    { label: '三个月合同只改起日再恢复', initial: { start: newDates.leaseStarttime, end: newDates.leaseEndtime, term: selected },
      first: { leaseStarttime: '2026-11-29' } },
  ])('$label', async ({ initial, first }) => {
    const { service, id } = contractFixture({ lease: initial });
    const dates = { contractStart: '2026-11-29', contractEnd: newDates.leaseEndtime, contractExtrasJson: selected };
    await expect(service.updateTenantContract(tenant, id, { mode: 'UPDATE', version: 1, ...first }))
      .resolves.toMatchObject({ ...dates, version: 2 });
    await expect(service.getContractDetail(tenant, id)).resolves.toMatchObject({ ...dates, version: 2 });
    const restored = { ...dates, contractStart: newDates.leaseStarttime, version: 3 };
    await expect(service.updateTenantContract(tenant, id, { mode: 'UPDATE', version: 2, leaseStarttime: restored.contractStart }))
      .resolves.toMatchObject(restored);
    await expect(service.getContractDetail(tenant, id)).resolves.toMatchObject(restored);
  });

  it('日期未变，即便另一组期限也吻合仍不能单写期限', async () => {
    const { service, id } = contractFixture({ lease: { ...lease, start: '2026-11-29', end: newDates.leaseEndtime } });
    await expect(service.updateTenantContract(tenant, id, { mode: 'UPDATE', version: 1,
      leaseStarttime: '2026-11-29', leaseEndtime: newDates.leaseEndtime, selectedLeaseTerm: selected }))
      .resolves.toMatchObject({ contractExtrasJson: original });
  });

  it('只提交一端日期时，不能借所选期限改写三格', async () => {
    const { service, id } = contractFixture({ lease: { start: newDates.leaseStarttime, end: '2027-02-28', term: original } });
    await expect(service.updateTenantContract(tenant, id, { leaseEndtime: newDates.leaseEndtime, selectedLeaseTerm: selected }))
      .resolves.toMatchObject({ contractEnd: newDates.leaseEndtime, contractExtrasJson: derived });
  });

  it('续约试算：半月单价按月付收两份；每平方米单价缺少面积时不能把单价当整间租金', async () => {
    const { service } = contractFixture();
    const input = {
      previewPurpose: 'RENEWAL', rentPrice: '1000.00', depositMoney: '0.00', paymentMethodCode: 'monthly',
      contractStart: '2027-01-01', contractEnd: '2027-01-31',
    };
    const preview = await service.previewContractBills(tenant, { ...input, priceUnit: 'PER_HALF_MONTH' });
    expect(preview.totalRentAmount).toBe('2000.00');
    const quarterly = await service.previewContractBills(tenant, {
      ...input, priceUnit: 'PER_HALF_MONTH', contractEnd: '2027-03-31', paymentMethodCode: 'quarterly',
    });
    expect(quarterly.stages.map((stage) => stage.stageTotalAmount)).toEqual(['6000.00']);
    const result = service.previewContractBills(tenant, { ...input, priceUnit: 'PER_SQM_MONTH' });
    expect(await result.catch((error) => error.status)).toBe(400);
    expect(await service.previewContractBills(tenant, input).catch((error) => error.status)).toBe(400);
  });

  it('合同页续约与换房的列表行按原租金可见权限提供价格单位', async () => {
    const { service } = contractFixture();
    const filters = { rentType: 'TENANT_RECEIVABLE' as const };
    const visible = await service.listContracts(tenant, filters);
    expect([visible.items[0].rentPrice, visible.items[0].priceUnit]).toEqual(['1000.00', 'PER_HALF_MONTH']);
    const hidden = await service.listContracts({ ...tenant, isSuperManager: false }, filters);
    expect(hidden.items[0].priceUnit).toBe(null);
  });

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
      irregularPaymentStages: [{
        payCount: 1, startDate: '2026-12-01', endDate: '2027-03-31', dueDate: '2026-12-08', stageAmount: '8000.00',
      }],
      paymentTiming: { advanceType: 'FIXED', advanceDays: 0, fixedDay: 8 },
      advanceType: 'FIXED',
      fixedDay: 8,
      giveDays: 7,
      otherDeposits: [otherDeposit],
      otherFees: [otherFee, { costName: '测试-勿用 首期服务费', costMethod: 1, costMoney: '95.00' }],
    });
  });

  it('按现有价格、押金及日期可见范围投影详情，金额和日期不会从新增字段泄露', async () => {
    const { service, id } = contractFixture({ corePermissions: buildDefaultPositionCorePermissions(true) });
    const actor = { ...tenant, isSuperManager: false, fieldMaskingConfig: { viewPayInfo: true } };
    await expect(service.getContractDetail(actor, id)).resolves.toMatchObject({
      rentPrice: null,
      depositMoney: null,
      irregularIncreaseList: [{ startDate: '***', endDate: '***', amount: '***' }],
      rentStages: [{ startDate: '***', endDate: '***', dueDate: '***', stageAmount: '***' }],
      irregularPaymentStages: [{ startDate: '***', endDate: '***', dueDate: '***', stageAmount: '***' }],
      otherDeposits: [{ costMoney: '***' }],
      otherFees: [{ costMoney: '***' }, { costMoney: '***' }],
    });
  });

  it('整租出房价格受保护时，详情与修改返回均隐藏实际日租单位', async () => {
    const companyCoreConfig = buildDefaultCompanyCoreFieldConfig();
    companyCoreConfig.WHOLE.tenantFields.leasePrice = true;
    const { service, id, update } = contractFixture({ companyCoreConfig, priceUnit: 'PER_DAY' });
    const maskedPrice = { _fieldPermissions: { viewLeasePrice: true }, rentPrice: null, priceUnit: null };

    await expect(service.getContractDetail(staff, id)).resolves.toMatchObject(maskedPrice);
    await expect(service.updateTenantContract(staff, id, {
      mode: 'UPDATE', version: 1, leasePrice: '1000.00', priceUnit: 'PER_MONTH',
    })).rejects.toMatchObject({ status: 403 });
    expect(update).not.toHaveBeenCalled();
    await expect(service.updateTenantContract(staff, id, { mode: 'UPDATE', version: 1 }))
      .resolves.toMatchObject({ ...maskedPrice, version: 2 });
    await expect(service.getContractDetail(tenant, id)).resolves.toMatchObject({ rentPrice: '1000.00', priceUnit: 'PER_DAY' });
  });

  it.each([
    { reason: '只有跨业务汇总查看权', creatorMemberId: 'other-member', days: { giveDays: '***', freeRentDays: '***' } },
    { reason: '享有录入人本人豁免', creatorMemberId: staff.memberId, days: { giveDays: 0, freeRentDays: 9 } },
  ])('续约赠送天数在详情与完善返回中按整租权限投影：$reason', async ({ creatorMemberId, days }) => {
    const companyCoreConfig = buildDefaultCompanyCoreFieldConfig();
    companyCoreConfig.WHOLE.tenantFields.bonusDays = true;
    const corePermissions = buildDefaultPositionCorePermissions(false);
    corePermissions.WHOLE.creatorSelfBypass = true;
    corePermissions.WHOLE.tenantFields.paymentMethod = true;
    corePermissions.WHOLE.tenantFields.rentDetail = true;
    const fieldMaskingConfig = syncLegacyFieldMaskingFromCore(corePermissions, companyCoreConfig);
    const actor = { ...staff, fieldMaskingConfig };
    const { service, id } = contractFixture({
      companyCoreConfig, corePermissions, creatorMemberId, renewal: true, priceUnit: 'PER_MONTH',
    });
    const expected = {
      _fieldPermissions: { viewGiveDays: true },
      ...days,
      contractExtrasJson: days,
      rentStages: [{ freeRentDays: days.freeRentDays }],
      irregularPaymentStages: [{ freeRentDays: days.freeRentDays }],
    };

    await expect(service.getContractDetail(actor, id)).resolves.toMatchObject(expected);
    await expect(service.updateTenantContract(actor, id, { mode: 'PERFECT', version: 1 }))
      .resolves.toMatchObject({ ...expected, version: 2 });
  });

  it.each([
    { paymentMethodCode: '3', escalationType: 1 },
    { paymentMethodCode: '3', escalationType: 2 },
    { paymentMethodCode: '3', escalationType: 0 },
    { paymentMethodCode: '-1', escalationType: 3 },
  ])('租金、押金和日期可见时仍裁剪未授权的计费条款：%j', async (terms) => {
    const { service, id, otherDeposit, findFeeSubjects } = contractFixture(terms);
    const detail = await service.getContractDetail(staff, id);
    expect(detail).toMatchObject({
      rentPrice: '1000.00',
      depositMoney: '1500.00',
      contractStart: '2026-12-01',
      contractEnd: '2027-11-30',
      otherDeposits: [otherDeposit],
      paymentMethodCode: null,
      paymentTiming: null,
      irregularPaymentStages: null,
      escalationType: null,
      legacyAnnualEscalationPct: null,
      escalationValues: [],
      irregularIncreaseList: [],
      otherFees: [],
    });
    expect(detail.contractExtrasJson).not.toHaveProperty('escalationValues');
    expect(findFeeSubjects).not.toHaveBeenCalled();
  });

  it.each(['paymentMethod', 'escalationClause', 'rentDetail', 'paymentInfo'] as const)(
    '单独限制 %s 时，其余计费字段继续按各自的权限显示',
    async (restrictedField) => {
      const corePermissions = buildDefaultPositionCorePermissions(true);
      corePermissions.WHOLE.tenantFields[restrictedField] = false;
      const { service, id, increase, otherFee } = contractFixture({ corePermissions });
      const detail = await service.getContractDetail(staff, id);
      expect(detail).toMatchObject({
        paymentMethodCode: restrictedField === 'paymentMethod' ? null : '-1',
        paymentTiming: restrictedField === 'paymentMethod' ? null : { fixedDay: 8 },
        irregularPaymentStages: restrictedField === 'paymentMethod' || restrictedField === 'rentDetail'
          ? null
          : detail.rentStages,
        escalationType: restrictedField === 'escalationClause' ? null : 3,
        irregularIncreaseList: restrictedField === 'escalationClause' ? [] : [increase],
        otherFees: restrictedField === 'paymentInfo'
          ? []
          : [otherFee, { costName: '测试-勿用 首期服务费', costMethod: 1, costMoney: '95.00' }],
      });
    },
  );

  it('职位已授权付费信息，仍须满足共用 viewPayInfo 开关', async () => {
    const { service, id, findFeeSubjects } = contractFixture({
      corePermissions: buildDefaultPositionCorePermissions(true),
    });
    const actor = { ...staff, fieldMaskingConfig: { ...staff.fieldMaskingConfig, viewPayInfo: false } };
    await expect(service.getContractDetail(actor, id)).resolves.toMatchObject({ rentPrice: '1000.00', otherFees: [] });
    expect(findFeeSubjects).not.toHaveBeenCalled();
  });

  it.each([
    { reason: '其他业务类型未保护', businessType: 'JOINT', creatorMemberId: 'other-member', creatorSelfBypass: false },
    { reason: '录入人本人豁免', businessType: 'WHOLE', creatorMemberId: staff.memberId, creatorSelfBypass: true },
  ] as const)('$reason时回显与有权员工一致', async ({ businessType, creatorMemberId, creatorSelfBypass }) => {
    const corePermissions = buildDefaultPositionCorePermissions(false);
    corePermissions.WHOLE.creatorSelfBypass = creatorSelfBypass;
    const { service, id, increase, otherFee } = contractFixture({ businessType, creatorMemberId, corePermissions });
    const detail = await service.getContractDetail(staff, id);
    expect(detail).toMatchObject({
      paymentMethodCode: '-1',
      paymentTiming: { fixedDay: 8 },
      irregularPaymentStages: [{ startDate: '2026-12-01', dueDate: '2026-12-08', stageAmount: '8000.00' }],
      escalationType: 3,
      irregularIncreaseList: [increase],
      otherFees: [otherFee, { costName: '测试-勿用 首期服务费', costMethod: 1, costMoney: '95.00' }],
    });
  });

  it.each([
    { escalationType: 0, escalationValues: [], legacyAnnualEscalationPct: 5 },
    { escalationType: 1, escalationValues: [0, 7.5], legacyAnnualEscalationPct: null },
    { escalationType: 2, escalationValues: [0, 7.5], legacyAnnualEscalationPct: null },
  ])('有权时回显旧合同递增约定：%j', async (expected) => {
    const { service, id } = contractFixture({
      escalationType: expected.escalationType,
      corePermissions: buildDefaultPositionCorePermissions(true),
    });
    await expect(service.getContractDetail(staff, id)).resolves.toMatchObject(expected);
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
