import { AUTH_CODES, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { REDACTED_MONEY, redactSettlementCommentNumbers } from '@mengine/domain-rules';
import { describe, expect, it } from 'vitest';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import type { TenantContext } from '../src/common/tenant.context';
import { FinanceService } from '../src/modules/finance/finance.service';

const prefix = '测试-勿用-';
const electricity = `${prefix}预存电费：预存电费，共5.00元=电量剩余10度*0.50元/度`;
const settlement = `${prefix}1.【预存电费】-5.00`;

function flow(direction: 'RECEIVABLE' | 'PAYABLE', hasItems: boolean) {
  const id = `${prefix}${direction}-${hasItems ? '分摊' : '无分摊'}`;
  const bill = { id, tradeDirection: direction, counterpartyType: 'OTHER', counterpartyName: `${prefix}往来方` };
  return {
    id, serialNumber: id, tradeDirection: direction, tradeAmount: '80.50',
    companyServiceFee: '0', tenantServiceFee: '0', payeeServiceFee: '0',
    transactionAt: new Date('2026-11-01T10:00:00Z'),
    remark: hasItems ? null : settlement, remarkTemplate: null, remarkTenantName: null,
    allocations: hasItems ? [
      {
        bill, allocatedAmount: '85.50',
        billItem: { level2Code: `${prefix}房租`, tradeDirection: direction, remark: null },
      },
      {
        bill, allocatedAmount: '5.00',
        billItem: {
          level2Code: `${prefix}电费`, tradeDirection: direction === 'RECEIVABLE' ? 'PAYABLE' : 'RECEIVABLE',
          remark: electricity,
        },
      },
    ] : [],
  };
}

function listUnposted(visibleDirection: 'RECEIVABLE' | 'PAYABLE', flows: ReturnType<typeof flow>[]) {
  const tenant: TenantContext = {
    userId: `${prefix}用户`, memberId: `${prefix}员工`, companyId: `${prefix}企业`, storeId: `${prefix}门店`,
    positionId: `${prefix}岗位`, displayName: `${prefix}财务`, cityId: `${prefix}城市`, groupId: null,
    phoneMasked: '', requestId: `${prefix}请求`, sessionId: `${prefix}会话`,
    dataRange: 'STORE', isSuperManager: false, visibleRangePolicy: DEFAULT_VISIBLE_RANGE,
    authCodes: [AUTH_CODES.FINANCE_BILL_VIEW, AUTH_CODES.FINANCE_FLOW_VIEW],
    fieldMaskingConfig: { viewLeasePrice: visibleDirection === 'RECEIVABLE', viewHouseJoePrice: visibleDirection === 'PAYABLE' },
  };
  const tx = {
    businessRuleConfig: { findFirst: async () => null },
    positionRole: { findFirst: async () => ({ corePermissions: buildDefaultPositionCorePermissions(true) }) },
    financeFlowRecord: { findMany: async () => flows, count: async () => flows.length },
  };
  const service = new FinanceService({
    withTenant: (_: string, read: (client: typeof tx) => unknown) => read(tx),
  } as unknown as TenantPrismaService);
  return service.listFlows(tenant, { cashierStatus: 'PENDING', natureCode: 'NORMAL' });
}

describe('未出纳流水列表的分摊与无分摊回退', () => {
  const fullWidth = `${prefix}实收８０．５０元`;
  const hidden = `${prefix}实收${REDACTED_MONEY}元`;

  it('未出纳项备注：全角金额只对有本方向金额权者原样可见', async () => {
    const record = flow('RECEIVABLE', true);
    record.allocations[1].billItem.remark = fullWidth;
    const visibleList = await listUnposted('RECEIVABLE', [record]);
    const hiddenList = await listUnposted('PAYABLE', [record]);
    expect(visibleList.items[0].itemDetails[1].remark).toBe(fullWidth);
    expect(hiddenList.items[0].itemDetails[1].remark).not.toContain('８０．５０');
    expect(hiddenList.items[0].itemDetails[1].remark).toBe(hidden);
  });

  it('未出纳无分摊回退流水备注：全角金额只对有本方向金额权者原样可见', async () => {
    const record = { ...flow('RECEIVABLE', false), remark: fullWidth };
    const visibleList = await listUnposted('RECEIVABLE', [record]);
    const hiddenList = await listUnposted('PAYABLE', [record]);
    expect(hiddenList.items[0].itemDetails).toEqual([]);
    expect(visibleList.items[0].remark).toBe(fullWidth);
    expect(hiddenList.items[0].remark).not.toContain('８０．５０');
    expect(hiddenList.items[0].remark).toBe(hidden);
  });

  it.each(['RECEIVABLE', 'PAYABLE'] as const)('只可见 %s 金额：按流水方向保护金额和两路备注', async (visibleDirection) => {
    const flows = [flow('RECEIVABLE', true), flow('PAYABLE', true), flow('RECEIVABLE', false), flow('PAYABLE', false)];
    const { items, total } = await listUnposted(visibleDirection, flows);
    expect(total).toBe(4);
    expect(items.map(({ serialNumber, tradeAmount, remark, itemDetails }) => ({
      serialNumber, tradeAmount, remark,
      details: itemDetails.map((item) => [item.subjectName, item.allocatedAmount, item.remark]),
    }))).toEqual(flows.map((f) => {
      const visible = f.tradeDirection === visibleDirection;
      return {
        serialNumber: f.serialNumber, tradeAmount: visible ? '80.50' : REDACTED_MONEY,
        remark: f.remark && (visible ? settlement : redactSettlementCommentNumbers(settlement)),
        details: f.allocations.length ? [
          [`${prefix}房租`, visible ? '85.50' : REDACTED_MONEY, null],
          [`${prefix}电费`, visible ? '-5.00' : REDACTED_MONEY, visible ? electricity : redactSettlementCommentNumbers(electricity)],
        ] : [],
      };
    }));
  });
});
