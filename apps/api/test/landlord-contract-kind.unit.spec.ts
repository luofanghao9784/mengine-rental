import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { ContractService } from '../src/modules/contract/contract.service';

const actor: TenantContext = {
  userId: 'user', companyId: 'company', memberId: 'member', storeId: 'store', groupId: null,
  positionId: 'position', cityId: 'city', sessionId: 'session', requestId: 'request',
  displayName: '测试-勿用 操作员', phoneMasked: '', isSuperManager: true, dataRange: 'COMPANY',
  fieldMaskingConfig: {}, authCodes: [], visibleRangePolicy: DEFAULT_VISIBLE_RANGE,
};
const filters = { rentType: 'LANDLORD_PAYABLE' as const };
const examples = [
  ['测试-勿用 甲', 'TWO_PARTY', 'LEASE', '租赁合同'],
  ['测试-勿用 乙', 'THREE_PARTY', 'NON_LEASE', '非租赁合同'],
  ['测试-勿用 丙', null, null, '待采集'],
] as const;
const rows = examples.map(([id, contractCategory, contractKind]) => ({
  id, contractCategory, contractKind, contractNo: id, counterpartyNameSnapshot: id,
  rentType: filters.rentType, businessType: 'WHOLE', contractStatus: 'ACTIVE',
  contractType: 'PAPER_ARCHIVE', contractNature: 'NEW_SIGN', signStatus: 'SIGNED',
  store: { storeName: '测试-勿用 门店' }, housing: { deletedAt: null },
  createdAt: new Date('2026-01-01'), contractStart: new Date('2026-01-01'), contractEnd: new Date('2027-01-01'),
  rentPrice: '1000.00', depositMoney: '1000.00',
}));
const tx = {
  businessRuleConfig: { findFirst: () => null }, positionRole: { findFirst: () => null },
  contractTreaty: { findMany: () => rows, count: () => rows.length },
};
const service = new ContractService({
  withTenant: (_company: string, run: (db: typeof tx) => unknown) => run(tx),
} as unknown as TenantPrismaService);

describe('房东合同种类', () => {
  it('列表响应保留每份合同的两个枚举码或 null', async () => {
    const { items } = await service.listContracts(actor, filters);
    expect(items.map(({ id, contractCategory, contractKind }) => [id, contractCategory, contractKind]))
      .toEqual(examples.map(([id, category, kind]) => [id, category, kind]));
  });

  it('生成的 XLSX 在原 15 列中逐行显示真实种类，空值沿用本系统占位', async () => {
    const { buffer } = await service.exportContractsExcel(actor, filters);
    const workbook = XLSX.read(buffer);
    const [headers, ...body] = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
    expect(headers).toHaveLength(15);
    expect(body.map((row) => [row[headers.indexOf('房东姓名')], row[headers.indexOf('合同种类')]]))
      .toEqual(examples.map(([name, , , label]) => [name, label]));
  });
});
