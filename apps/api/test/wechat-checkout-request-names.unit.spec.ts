import { buildDefaultPositionCorePermissions, type CoreBizType } from '@mengine/contracts';
import { maskPersonName } from '@mengine/domain-rules';
import { describe, expect, it } from 'vitest';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { OperationsService } from '../src/modules/operations/operations.service';

const name = '测试-勿用 Alice Chen';
const bankAccountHolder = ` ${name.toUpperCase()} `;
const otherPayee = '测试-勿用 Alice Cheng';
const memberId = '测试-勿用-业务员';
const masked = maskPersonName(name);

async function listNames({
  viewTenantsName = true, jointGrant = false, isSuperManager = false,
  salesmanMemberId = null, businessType = 'JOINT', contractName = name, refundAccountName = bankAccountHolder,
}: {
  viewTenantsName?: boolean; jointGrant?: boolean; isSuperManager?: boolean;
  salesmanMemberId?: string | null; businessType?: CoreBizType | null; contractName?: string; refundAccountName?: string | null;
} = {}) {
  const corePermissions = buildDefaultPositionCorePermissions(true);
  corePermissions.JOINT.tenantFields.tenantName = jointGrant;
  const row = {
    contract: { counterpartyNameSnapshot: contractName },
    room: { businessType, salesmanMemberId, housing: { community: {} } },
    butlerMemberId: memberId, refundAccountName,
    expectedDate: new Date('2030-01-01'), createdAt: new Date('2029-12-01'),
  };
  const tx = {
    checkoutSubleaseRequest: { findMany: () => [row] },
    businessRuleConfig: { findFirst: () => null }, // 默认所有类型的姓名都受保护
    positionRole: { findFirst: () => ({ corePermissions }) },
  };
  const service = new OperationsService({
    withTenant: (_companyId: string, read: (client: typeof tx) => unknown) => read(tx),
  } as unknown as TenantPrismaService);
  const [result] = await service.listCheckoutSubleaseRequests({
    dataRange: 'COMPANY', memberId, positionId: '测试-勿用-岗位', isSuperManager,
    fieldMaskingConfig: { viewTenantsName }, visibleRangePolicy: DEFAULT_VISIBLE_RANGE, authCodes: [],
    companyId: '测试-勿用-公司', storeId: '测试-勿用-门店', cityId: '测试-勿用-城市', groupId: null,
    userId: memberId, displayName: memberId, phoneMasked: '', sessionId: '测试-勿用-会话', requestId: '测试-勿用-请求',
  });
  return { tenantName: result.tenantName, refundAccountName: result.refundAccountName };
}

describe('微信退房／转租申请的合同姓名和退款户名', () => {
  it.each([
    ['Anna Weiß', 'ANNA WEISS'],
    [' Anna Weiß\t', '  ANNA WEISS '],
    ['Anna Weiß', 'Anna Weiss'],
    ['alice Chen', 'ALICE CHEN'],
    ['Alice Chen', 'Alice Chen'],
  ])('折叠同名「%s」／「%s」：无权限时复用合同掩码，有权限时各列保留原文', async (contractName, refundAccountName) => {
    const names = { contractName, refundAccountName };
    const maskedContractName = maskPersonName(contractName);
    expect(await listNames(names)).toEqual({ tenantName: maskedContractName, refundAccountName: maskedContractName });
    expect(await listNames({ ...names, jointGrant: true })).toEqual({ tenantName: contractName, refundAccountName });
  });

  it.each([
    ['测试-勿用 Weiß', '测试-勿用 Wéiss'],
    ['测试-勿用 I', '测试-勿用 ı'],
  ])('折叠后仍异名「%s」／「%s」：无权限时保留户名原文', async (contractName, refundAccountName) => {
    expect(await listNames({ contractName, refundAccountName })).toEqual({
      tenantName: maskPersonName(contractName), refundAccountName,
    });
  });

  it('关闭姓名开关时，同名户名忽略大小写及首尾空白，与合同姓名使用同一掩码', async () => {
    expect(await listNames({ viewTenantsName: false, jointGrant: true })).toEqual({
      tenantName: masked, refundAccountName: masked,
    });
  });

  it('有整租权限但缺合租权限时，仅为申请经办人不能看合租姓名；房间业务员本人例外可见', async () => {
    expect(await listNames()).toEqual({ tenantName: masked, refundAccountName: masked });
    expect(await listNames({ salesmanMemberId: memberId })).toEqual({ tenantName: name, refundAccountName: bankAccountHolder });
  });

  it('合租姓名授权和超管分别保留两列原文', async () => {
    expect(await listNames({ jointGrant: true })).toEqual({ tenantName: name, refundAccountName: bankAccountHolder });
    expect(await listNames({ isSuperManager: true, viewTenantsName: false })).toEqual({
      tenantName: name, refundAccountName: bankAccountHolder,
    });
  });

  it.each([otherPayee, null])('无姓名权时，异名或缺失的户名保持原值（%s）', async (refundAccountName) => {
    expect(await listNames({ refundAccountName })).toEqual({ tenantName: masked, refundAccountName });
  });

  it('没有可用业务类型时，整租授权不放出全名；全部类型都授权时保留原文', async () => {
    expect(await listNames({ businessType: null })).toEqual({ tenantName: masked, refundAccountName: masked });
    expect(await listNames({ businessType: null, jointGrant: true })).toEqual({
      tenantName: name, refundAccountName: bankAccountHolder,
    });
  });
});
