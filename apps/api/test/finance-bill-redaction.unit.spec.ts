import { buildDefaultCompanyCoreFieldConfig, buildDefaultPositionCorePermissions, CORE_BIZ_TYPES } from '@mengine/contracts';
import { maskPersonName, type FieldRedactionActor } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import {
  matchesRestrictedOnlineCollectionRemark,
  redactFinanceBillName,
  redactOnlineCollectionRemark,
  restoreImportedOnlineCollectionRemark,
  type FinanceBillNameShape,
} from '../src/modules/finance/finance-bill-redaction';

vi.mock('../src/modules/property/property-registration.service', () => ({
  loadCoreFieldAccessContext: vi.fn(),
}));

const tenant = { memberId: 'test-member' };
const bill = {
  counterpartyType: 'TENANT',
  counterpartyName: '测试-勿用 租客甲',
  ledgerBusinessType: null,
  housing: { businessType: 'WHOLE' },
  room: {
    businessType: 'JOINT',
    creatorMemberId: null,
    salesmanMemberId: 'test-other-member',
    butlerMemberId: null,
  },
} satisfies FinanceBillNameShape;
const name = bill.counterpartyName;

function actorWithNamePermissions(fieldFlag: boolean, coreGrant: boolean): FieldRedactionActor {
  const companyCoreConfig = buildDefaultCompanyCoreFieldConfig();
  const positionCorePerms = buildDefaultPositionCorePermissions(false);
  companyCoreConfig.JOINT.tenantFields.tenantName = true;
  positionCorePerms.JOINT.tenantFields.tenantName = coreGrant;
  return {
    isSuperManager: false,
    fieldFlags: { viewTenantsName: fieldFlag },
    companyCoreConfig,
    positionCorePerms,
  };
}

describe('租客账单的姓名遮蔽', () => {
  it('房间业务类型对应的核心权限与姓名开关均通过时可见，超管仍可见', () => {
    expect(redactFinanceBillName(actorWithNamePermissions(false, true), tenant, bill)).toBe(maskPersonName(name));
    expect(redactFinanceBillName(actorWithNamePermissions(true, false), tenant, bill)).toBe(maskPersonName(name));
    expect(redactFinanceBillName(actorWithNamePermissions(true, true), tenant, bill)).toBe(name);
    expect(redactFinanceBillName({
      ...actorWithNamePermissions(false, false), isSuperManager: true,
    }, tenant, bill)).toBe(name);
  });

  it('本人的例外按房间人员匹配，即使账单是本人录入也不获得房间姓名权限', () => {
    const actor = actorWithNamePermissions(true, false);
    actor.companyCoreConfig.JOINT.salesmanSelfBypass = true;
    actor.positionCorePerms.JOINT.salesmanSelfBypass = true;
    const enteredBySelf = { ...bill, salesmanMemberId: tenant.memberId };
    expect(redactFinanceBillName(actor, tenant, enteredBySelf)).toBe(maskPersonName(name));
    const roomOfSelf = { ...bill, room: { ...bill.room, salesmanMemberId: tenant.memberId } };
    expect(redactFinanceBillName(actor, tenant, roomOfSelf)).toBe(name);
  });

  it.each([
    { contractId: null },
    { roomId: null, room: null },
    { sourceType: 'CONTRACT_CYCLE', tradeDirection: 'RECEIVABLE' },
    { tradeDirection: 'PAYABLE' },
  ])('租客账单不因来源、方向或缺少关联而跳过遮蔽（%j）', (billVariant) => {
    expect(redactFinanceBillName(actorWithNamePermissions(false, false), tenant, { ...bill, ...billVariant })).toBe(maskPersonName(name));
  });

  it.each([
    { counterpartyType: 'LANDLORD' },
    { counterpartyType: 'OTHER' },
  ])('不修改范围以外的账单姓名（%j）', (outsideScope) => {
    expect(redactFinanceBillName(actorWithNamePermissions(false, false), tenant, { ...bill, ...outsideScope })).toBe(name);
  });

  it.each([['JOINT', 'JOINT'], ['WHOLE', 'WHOLE'], [null, 'JOINT'], [null, 'WHOLE']] as const)(
    '无房间按房源（%s）或记账类型（%s）判定，不使用录单人例外',
    (housingType, businessType) => {
      const actor = actorWithNamePermissions(true, false);
      actor.companyCoreConfig[businessType].tenantFields.tenantName = true;
      actor.companyCoreConfig[businessType].salesmanSelfBypass = true;
      actor.positionCorePerms[businessType].salesmanSelfBypass = true;
      const withoutRoom = {
        ...bill, room: null, housing: housingType ? { businessType: housingType } : null,
        ledgerBusinessType: housingType ? null : businessType,
        salesmanMemberId: tenant.memberId,
      };
      expect(redactFinanceBillName(actor, tenant, withoutRoom)).toBe(maskPersonName(name));
      actor.positionCorePerms[businessType].tenantFields.tenantName = true;
      expect(redactFinanceBillName(actor, tenant, withoutRoom)).toBe(name);
    },
  );

  it('有整租权限的员工不因未知类型而看到全名；三类权限均通过时仍显示全名', () => {
    const actor = actorWithNamePermissions(true, false);
    for (const { key } of CORE_BIZ_TYPES) actor.companyCoreConfig[key].tenantFields.tenantName = true;
    actor.positionCorePerms.WHOLE.tenantFields.tenantName = true;
    const withoutRoomOrHousing = { ...bill, room: null, housing: null };
    expect(redactFinanceBillName(actor, tenant, { ...withoutRoomOrHousing, ledgerBusinessType: 'WHOLE' })).toBe(name);
    expect(redactFinanceBillName(actor, tenant, { ...withoutRoomOrHousing, ledgerBusinessType: 'JOINT' })).toBe(maskPersonName(name));
    expect(redactFinanceBillName(actor, tenant, withoutRoomOrHousing)).toBe(maskPersonName(name));
    for (const { key } of CORE_BIZ_TYPES) actor.positionCorePerms[key].tenantFields.tenantName = true;
    expect(redactFinanceBillName(actor, tenant, withoutRoomOrHousing)).toBe(name);
  });

  it('只遮蔽系统生成的线上收款首句中的租客姓名', () => {
    const restricted = actorWithNamePermissions(false, false);
    const remark = `【应收账单】2027-02-24收取${name}49.85元,1:【测试-勿用 其他费用】50.00元;`;
    expect(redactOnlineCollectionRemark(remark, restricted, tenant, [bill])).toBe(
      `【应收账单】2027-02-24收取${maskPersonName(name)}49.85元,1:【测试-勿用 其他费用】50.00元;`,
    );
    expect(redactOnlineCollectionRemark(remark, actorWithNamePermissions(true, true), tenant, [bill])).toBe(remark);
    const manualRemark = `测试-勿用 手填备注：${name}`;
    expect(redactOnlineCollectionRemark(manualRemark, restricted, tenant, [bill])).toBe(manualRemark);
  });

  it('只把与原系统备注对应的未编辑掩码视为无需写回的展示值', () => {
    const remark = `【应收账单】2027-02-24收取${name}99.70元,1:【信息技术服务费（商户）】-0.30元;`;
    const exportedRemark = remark.replace(name, maskPersonName(name));
    expect(restoreImportedOnlineCollectionRemark(exportedRemark, remark, [bill])).toBeNull();
    expect(restoreImportedOnlineCollectionRemark(`${exportedRemark}已核对`, remark, [bill])).toBe(`${remark}已核对`);
    expect(restoreImportedOnlineCollectionRemark(remark, remark, [bill])).toBe(remark);
    const manualRemark = `手填：${maskPersonName(name)}`;
    expect(restoreImportedOnlineCollectionRemark(manualRemark, `手填：${name}`, [bill])).toBe(manualRemark);
    expect(restoreImportedOnlineCollectionRemark(exportedRemark, remark, [{ ...bill, counterpartyType: 'OTHER' }])).toBe(exportedRemark);
  });

  it('导入时只还原未编辑的姓名占位，保留修改的备注文本', () => {
    const lead = '【应收账单】2027-02-24收取';
    const maskedName = maskPersonName(name);
    const remark = `${lead}${name}99.70元,已核对`;
    const editedRemark = `${lead}${maskedName}99.70元,二次核对；${maskedName}`;
    expect(restoreImportedOnlineCollectionRemark(editedRemark, remark, [bill])).toBe(
      `${lead}${name}99.70元,二次核对；${maskedName}`,
    );
    expect(restoreImportedOnlineCollectionRemark(`${lead}${maskedName}99.70元,已核对`, remark, [bill])).toBeNull();
    const editedName = `${lead}${maskedName}乙99.70元,已核对`;
    expect(restoreImportedOnlineCollectionRemark(editedName, remark, [bill])).toBe(editedName);
  });

  it.each([',', '，', ' ', '\u3000', ''])('金额后分隔符为 %j 时，导出、导回及历史掩码搜索识别同一姓名位置', (separator) => {
    const restricted = actorWithNamePermissions(false, false);
    const fullName = `${name}2`;
    const bills = [{ ...bill, counterpartyName: fullName }];
    const lead = '【应收账单】2027-02-24收取';
    const feeText = '信息技术服务费（商户）';
    const suffix = `99.70元${separator}1:【${feeText}】-0.30元;`;
    const original = lead + fullName + suffix;
    const masked = lead + maskPersonName(fullName) + suffix;

    expect(redactOnlineCollectionRemark(original, restricted, tenant, bills)).toBe(masked);
    expect(restoreImportedOnlineCollectionRemark(masked, original, bills)).toBeNull();
    expect(restoreImportedOnlineCollectionRemark(`${masked}已核对`, original, bills)).toBe(`${original}已核对`);
    for (const stored of [original, masked]) {
      const remark = `${stored}已核对：${fullName}`;
      expect(matchesRestrictedOnlineCollectionRemark(remark, feeText, restricted, tenant, bills)).toBe(true);
      expect(matchesRestrictedOnlineCollectionRemark(remark, fullName.toLowerCase(), restricted, tenant, bills)).toBe(false);
    }
  });

  it.each(['original', 'masked'] as const)('搜索可见服务费和编辑文字，排除首句及尾文隐藏姓名（%s）', (storedName) => {
    const searchBill = { ...bill, counterpartyName: 'Alice (Chen)' };
    const fullName = searchBill.counterpartyName;
    const leadName = storedName === 'masked' ? maskPersonName(fullName) : fullName;
    const feeText = '信息技术服务费（商户）';
    const remark = `【应收账单】2027-02-24收取${leadName}99.70元,1:【${feeText}】-0.30元;已核对：${fullName.toUpperCase()}已确认`;
    const restricted = actorWithNamePermissions(false, false);
    const matches = (keyword: string) =>
      matchesRestrictedOnlineCollectionRemark(remark, keyword.toLowerCase(), restricted, tenant, [searchBill]);
    expect(matches(feeText)).toBe(true);
    expect(matches('已核对')).toBe(true);
    expect(matches('已确认')).toBe(true);
    expect(matches(fullName)).toBe(false);
    expect(matches(`${fullName}已确认`)).toBe(false);
    expect(matches('已核对：已确认')).toBe(false);
  });

  it('系统备注无法核对关联姓名位置时不补充匹配', () => {
    const remark = '【应收账单】2027-02-24收取另一人99.70元,1:【信息技术服务费（商户）】-0.30元;';
    const restricted = actorWithNamePermissions(false, false);
    expect(matchesRestrictedOnlineCollectionRemark(remark, '信息技术服务费（商户）', restricted, tenant, [bill])).toBe(false);
    expect(matchesRestrictedOnlineCollectionRemark(remark, '信息技术服务费（商户）', restricted, tenant, [])).toBe(false);
  });
});
