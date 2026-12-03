import { buildDefaultCompanyCoreFieldConfig, buildDefaultPositionCorePermissions, CORE_BIZ_TYPES } from '@mengine/contracts';
import { maskPersonName, type FieldRedactionActor } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import {
  canViewFlowRemarkName,
  flowRemarkEditTemplate,
  importedFlowRemark,
  projectFlowRemark,
  quoteFlowRemarkText,
  redactFinanceBillName,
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

  it('系统姓名只由流水快照提供；普通手填备注不因长得像系统首句而改变', () => {
    const restricted = actorWithNamePermissions(false, false);
    expect(canViewFlowRemarkName(restricted, tenant, [bill])).toBe(false);
    expect(canViewFlowRemarkName(actorWithNamePermissions(true, true), tenant, [bill])).toBe(true);
    const remark = `【应收账单】2027-02-24收取${name}49.85元,手填`;
    const manual = { remark, remarkTenantName: null, remarkTemplate: null };
    expect(projectFlowRemark(manual, false)).toBe(remark);
    const edited = `手填：${maskPersonName(name)}`;
    expect(importedFlowRemark(manual, false, edited)).toEqual({ remark: edited, remarkTemplate: null });
  });

  const amounts = ['99.70元,', '99.70元，', '99.70元 ', '99.70元　', '99.70元', ' 99.70元,', '　99.70元,', '99.70 元,', '99.70　元,'];
  it.each(amounts)('编辑金额文字 %j 不改变结构化姓名的位置、可见文字或导回原文', (amountText) => {
    const fullName = `${name}2`;
    const lead = '【应收账单】2027-02-24收取';
    const feeText = '信息技术服务费（商户）';
    const suffix = `${amountText}1:【${feeText}】-0.30元;`;
    const original = lead + fullName + suffix;
    const masked = lead + maskPersonName(fullName) + suffix;
    const flow = { remark: original, remarkTemplate: `${lead}%n${suffix}`, remarkTenantName: fullName };
    expect(projectFlowRemark(flow, false)).toBe(masked);
    expect(projectFlowRemark(flow, true)).toBe(original);
    expect(importedFlowRemark(flow, false, masked)).toBeNull();
    expect(importedFlowRemark(flow, true, masked, flow.remarkTemplate)).toBeNull();
    expect(importedFlowRemark(flow, true, original)).toBeNull();
    expect(importedFlowRemark(flow, false, `${masked}已核对`)).toEqual({
      remark: `${original}已核对`, remarkTemplate: `${flow.remarkTemplate}已核对`,
    });
    expect(importedFlowRemark(flow, false, `${masked}已核对；${maskPersonName(fullName)}`)?.remark)
      .toBe(`${original}已核对；${maskPersonName(fullName)}`);
    const edited = `${lead}${maskPersonName(fullName)}${suffix.replace('1:', '已核对；1:')}`;
    expect(importedFlowRemark(flow, false, edited)?.remark).toBe(original.replace('1:', '已核对；1:'));
  });

  it.each(['original', 'masked'] as const)('服务费和编辑文字可搜索，首句和尾文不泄露大小写不同的姓名（%s）', (storedName) => {
    const fullName = 'Alice (Chen)';
    const leadName = storedName === 'masked' ? maskPersonName(fullName) : fullName;
    const feeText = '信息技术服务费（商户）';
    const tail = `99.70元,1:【${feeText}】-0.30元;已核对：${fullName.toUpperCase()}已确认`;
    const flow = {
      remarkTenantName: fullName, remark: leadName + tail,
      remarkTemplate: (storedName === 'masked' ? leadName : '%n') + tail,
    };
    const display = projectFlowRemark(flow, false)!;
    expect(display).toContain(feeText);
    expect(display).toContain('已核对');
    expect(display).toContain('已确认');
    expect(display.toLowerCase()).not.toContain(fullName.toLowerCase());
    expect(display).not.toContain('已核对：已确认');
    expect(flowRemarkEditTemplate(flow, false)?.toLowerCase()).not.toContain(fullName.toLowerCase());
    expect(importedFlowRemark(flow, false, display)).toBeNull();
    expect(importedFlowRemark(flow, false, `${display}已核对`)?.remark).toBe(`${flow.remark}已核对`);
    expect(importedFlowRemark(flow, false, display, `${flowRemarkEditTemplate(flow, false)}已核对`)?.remark)
      .toBe(`${flow.remark}已核对`);
    expect(projectFlowRemark(flow, true)).toBe(flow.remark);
  });

  it('姓名槽可移动或重复，字面量百分号及员工写的星号不作姓名解释', () => {
    const flow = { remarkTenantName: name, remark: `收取${name}99.70元`, remarkTemplate: '收取%n99.70元' };
    const masked = maskPersonName(name);
    const explicit = `说明：${quoteFlowRemarkText(`100%，%n，${masked}乙`)}；%n / %n`;
    expect(importedFlowRemark(flow, false, projectFlowRemark(flow, false)!, explicit)).toEqual({
      remark: `说明：100%，%n，${masked}乙；${name} / ${name}`, remarkTemplate: explicit,
    });
    const literal = `收取${masked}乙99.70元`;
    expect(importedFlowRemark(flow, false, projectFlowRemark(flow, false)!, literal)?.remark).toBe(literal);
  });

  it('按模板位置编辑普通文字；跨姓名字段的自由文本改写不能将展示掩码写回', () => {
    const name = 'Alice Chen';
    const flow = { remarkTenantName: name, remark: `收到 ${name} 金额`, remarkTemplate: '收到 %n 金额' };
    const masked = maskPersonName(name);
    expect(importedFlowRemark(flow, false, `核对：${masked} 金额`)).toEqual({
      remark: `核对：${name} 金额`, remarkTemplate: '核对：%n 金额',
    });
    expect(() => importedFlowRemark(flow, false, `结算，${masked}\u3000完成`)).toThrow();
    expect(importedFlowRemark(flow, false, `收到 ${masked} 金额`, '结算，%n　完成')).toEqual({
      remark: `结算，${name}\u3000完成`, remarkTemplate: '结算，%n　完成',
    });
  });

  it('无法确定归属的历史系统备注保留原文，受限视图和搜索均无此文字', () => {
    const flow = { remark: '【应收账单】收取另一人99.70元,信息技术服务费（商户）', remarkTemplate: null, remarkTenantName: '' };
    expect(canViewFlowRemarkName(actorWithNamePermissions(true, true), tenant, [])).toBe(false);
    expect(projectFlowRemark(flow, false)).toBeNull();
    expect(importedFlowRemark(flow, false, '')).toBeNull();
    expect(importedFlowRemark.bind(null, flow, false, '覆盖')).toThrow();
    expect(projectFlowRemark(flow, true)).toBe(flow.remark);
  });
});
