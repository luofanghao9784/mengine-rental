import { buildDefaultCompanyCoreFieldConfig, buildDefaultPositionCorePermissions, CORE_BIZ_TYPES } from '@mengine/contracts';
import { maskPersonName, type FieldRedactionActor } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import {
  canViewFlowRemarkName,
  flowRemarkEditTemplate,
  importedFlowRemark,
  projectFlowRemark,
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
  const slotError = /^无法确定原租客姓名的位置，已跳过；请重新导出并保留原姓名位置和展示值$/;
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
    expect(importedFlowRemark(flow, true, masked)).toBeNull();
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
    const maskedName = 'A***********';
    const feeItem = `1:【${feeText}】-0.30元`;
    const templateLead = storedName === 'masked' ? maskedName : '%n';
    const [amount, fee, review, confirmation] = display.split(/[,;：]/);
    expect(amount).toBe(`${maskedName}99.70元`);
    expect(fee).toBe(feeItem);
    expect(review).toBe('已核对');
    expect(confirmation).toBe(`${maskedName}已确认`);
    expect(display).toBe(`${maskedName}99.70元,${feeItem};已核对：${maskedName}已确认`);
    expect(flowRemarkEditTemplate(flow, false)).toBe(`${templateLead}99.70元,${feeItem};已核对：%n已确认`);
    expect(importedFlowRemark(flow, false, display)).toBeNull();
    expect(importedFlowRemark(flow, false, `${display}已核对`)?.remark).toBe(`${flow.remark}已核对`);
    const revisedDisplay = display.replace('已核对：', '已核对两次：') + '完毕';
    const edit = importedFlowRemark(flow, false, revisedDisplay);
    expect(edit).toEqual({
      remark: flow.remark.replace('已核对：', '已核对两次：') + '完毕',
      remarkTemplate: flow.remarkTemplate.replace('已核对：', '已核对两次：') + '完毕',
    });
    expect(importedFlowRemark({ ...flow, ...edit }, false, revisedDisplay)).toBeNull();
    expect(projectFlowRemark(flow, true)).toBe(flow.remark);
  });

  it('保留已有的两处姓名引用，新增的 %n、百分号及相同掩码都是普通文字', () => {
    const flow = { remarkTenantName: name, remark: `收取${name}99.70元 / ${name}`, remarkTemplate: '收取%n99.70元 / %n' };
    const masked = maskPersonName(name);
    const cell = `说明：100%，%n；${masked} 99.70 元 / ${masked}；员工填写：${masked}乙`;
    const edit = importedFlowRemark(flow, false, cell);
    expect(edit).toEqual({
      remark: `说明：100%，%n；${name} 99.70 元 / ${name}；员工填写：${masked}乙`,
      remarkTemplate: `说明：100%%，%%n；%n 99.70 元 / %n；员工填写：${masked}乙`,
    });
    expect(projectFlowRemark({ ...flow, ...edit }, false)).toBe(cell);
    expect(importedFlowRemark({ ...flow, ...edit }, false, cell)).toBeNull();
  });

  it('文字段可编辑；缺少原槽边界或替换姓名时整行拒绝', () => {
    const name = 'Alice Chen';
    const flow = { remarkTenantName: name, remark: `收到 ${name} 金额`, remarkTemplate: '收到 %n 金额' };
    const masked = maskPersonName(name);
    expect(importedFlowRemark(flow, false, `核对：${masked} 金额`)).toEqual({
      remark: `核对：${name} 金额`, remarkTemplate: '核对：%n 金额',
    });
    expect(importedFlowRemark(flow, false, `结算，${masked}\u3000完成`)).toEqual({
      remark: `结算，${name}\u3000完成`, remarkTemplate: '结算，%n　完成',
    });
    for (const replacement of ['经办人乙', 'A***', '%n', '']) {
      const cell = `收到 ${replacement} 金额，手填：${masked}`;
      expect(() => importedFlowRemark(flow, false, cell)).toThrow(slotError);
      expect(importedFlowRemark(flow, false, `收到 ${masked} 金额`)).toBeNull();
    }
  });

  it('新输入的相同掩码是字面量；不删除原引用，也不从无引用的历史备注重建', () => {
    const flow = { remarkTenantName: name, remark: `收取${name}99.70元`, remarkTemplate: '收取%n99.70元' };
    const masked = maskPersonName(name);
    const inserted = `核对：${masked}乙；${masked}99.70元，到账`;
    expect(importedFlowRemark(flow, false, inserted)).toEqual({
      remark: `核对：${masked}乙；${name}99.70元，到账`,
      remarkTemplate: `核对：${masked}乙；%n99.70元，到账`,
    });
    const replacement = '收取经手人乙99.70元';
    expect(() => importedFlowRemark(flow, false, replacement)).toThrow(slotError);
    const replaced = { remark: replacement, remarkTemplate: replacement };
    const literal = `收取${masked}乙99.70元`;
    expect(importedFlowRemark({ ...flow, ...replaced }, false, literal)).toEqual({ remark: literal, remarkTemplate: literal });
  });

  const original = {
    remarkTenantName: '张小明', remark: '收取张小明99.70元,服务费', remarkTemplate: '收取%n99.70元,服务费',
  };
  it.each(amounts)('受限导出后整理金额为 %j，本人或有权限同事导回都保留姓名槽', (amountText) => {
    const cell = `收取张**${amountText}服务费`;
    for (const nameVisible of [false, true]) {
      const edit = importedFlowRemark(original, nameVisible, cell);
      expect(edit).toEqual(amountText === '99.70元,' ? null : {
        remark: `收取张小明${amountText}服务费`, remarkTemplate: `收取%n${amountText}服务费`,
      });
      expect(importedFlowRemark({ ...original, ...edit }, nameVisible, cell)).toBeNull();
    }
  });

  it.each(['收取99.70元，付款人：张**', '收取经办人李四（复核人张**）99.70元',
    '收取张***99.70元', '收取张**乙；张**99.70元', '收取张**乙；张**另列金额', '收取99.70元', '收取张*99.70元',
  ])('移动、替换、增减掩码或边界冲突时不提供写入值：%s', (edited) => {
    for (const nameVisible of [false, true]) {
      expect(() => importedFlowRemark(original, nameVisible, `${edited},服务费`)).toThrow(slotError);
    }
  });

  it('不能用模板文字中的已有掩码补回被删除的姓名槽，也不能只更新一部分槽', () => {
    const flow = { ...original, remarkTemplate: '手填张**；收取%n99.70元', remark: '手填张**；收取张小明99.70元' };
    expect(() => importedFlowRemark(flow, false, '手填张**99.70元')).toThrow(slotError);
    const twoSlots = { ...original, remarkTemplate: '收取%n99.70元；付款人%n', remark: '收取张小明99.70元；付款人张小明' };
    expect(() => importedFlowRemark(twoSlots, false, '收取张** 99.70元；付款人李四（复核人张**）')).toThrow(slotError);
  });

  it('受限报表追加的掩码、真名与 %n 均作为文字；保留单元格首尾空格', () => {
    const cell = '　收取张**99.70元，服务费；已核对：张** / 张小明 / %n ';
    expect(importedFlowRemark(original, true, cell)).toEqual({
      remark: '　收取张小明99.70元，服务费；已核对：张** / 张小明 / %n ',
      remarkTemplate: '　收取%n99.70元，服务费；已核对：张** / 张小明 / %%n ',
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
