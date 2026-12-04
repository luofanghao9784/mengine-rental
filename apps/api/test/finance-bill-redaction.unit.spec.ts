import { buildDefaultCompanyCoreFieldConfig, buildDefaultPositionCorePermissions, CORE_BIZ_TYPES } from '@mengine/contracts';
import { maskPersonName, REDACTED_MONEY, type FieldRedactionActor } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import { DomainHttpException } from '../src/common/http-envelope';
import {
  canViewFlowRemarkName,
  flowRemarkEditTemplate,
  importedFlowRemark as importRemark,
  projectFlowRemark,
  redactFinanceBillName,
  type FinanceBillNameShape,
  type FlowRemark,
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

describe('流水备注导入的金额遮蔽', () => {
  const original = '测试-勿用 1.【预存电费】-80.50';
  const checkout = { remark: original, remarkTenantName: null, remarkTemplate: null };
  const displayed = `测试-勿用 ${REDACTED_MONEY}.【预存电费】-${REDACTED_MONEY}`;

  it('无金额权原样导回所见退房备注：不修改原备注', () => {
    expect(importRemark(checkout, false, displayed, false)).toBeNull();
    expect(importRemark(checkout, false, original, false)).toBeNull();
  });

  it('修改含金额占位的备注：无金额权报冲突，有金额权按原文导入', () => {
    const edited = `${displayed} 已核对`;
    expect(() => importRemark(checkout, false, edited, false)).toThrow('备注含脱敏金额');
    expect(importRemark(checkout, false, edited, true)).toEqual({ remark: edited, remarkTemplate: null });
    const plain = '测试-勿用 已核对';
    expect(importRemark(checkout, false, plain, false)).toEqual({ remark: plain, remarkTemplate: null });
  });

  it.each([false, true])('姓名可见性 %s：无金额权原样导回姓名和金额的组合显示值不修改模板', (nameVisible) => {
    const flow = { remark: `收取${name}80.50元`, remarkTenantName: name, remarkTemplate: '收取%n80.50元' };
    const cell = `收取${nameVisible ? name : maskPersonName(name)}${REDACTED_MONEY}元`;
    expect(importRemark(flow, nameVisible, cell, false)).toBeNull();
  });
});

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
  function importedFlowRemark(flow: FlowRemark, nameVisible: boolean, cell: string) {
    return importRemark(flow, nameVisible, cell, true);
  }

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
  const slotError = '无法确定原租客姓名的位置，已跳过；请重新导出并保留原姓名位置和展示值';
  const maskedEditMessage = '备注含脱敏姓名，请在页面上修改或请有权限的同事处理';

  function importError(flow: FlowRemark, nameVisible: boolean, cell: string) {
    try {
      importedFlowRemark(flow, nameVisible, cell);
      return null;
    } catch (error) {
      if (!(error instanceof DomainHttpException)) throw error;
      return error.message;
    }
  }

  const reconciliation = `📌${'账'.repeat(248)}尾款尚未付`;
  const ordinary = { remark: reconciliation, remarkTenantName: null, remarkTemplate: null };
  const tooLong = '流水备注不能超过255字';

  it.each([
    ['无姓名快照', ordinary, false],
    ['有姓名权、无模板', { ...ordinary, remarkTenantName: name }, true],
  ] as const)('%s：在 254 字对账说明前加空格保留全文，再加一字拒绝', (_, flow, nameVisible) => {
    const cell = ` ${reconciliation}`;
    expect(Array.from(cell).length).toBe(255);
    expect(importedFlowRemark(flow, nameVisible, cell)).toEqual({ remark: cell, remarkTemplate: null });
    expect(importError(flow, nameVisible, `${cell}清`)).toBe(tooLong);
  });

  it.each([
    ['全 ASCII', 'a'.repeat(255), 'b'],
    ['全汉字', '账'.repeat(255), '清'],
    ['两个 emoji 及尾空格', `📌📌${'账'.repeat(252)} `, ' '],
  ])('%s：255 字原样保存，256 字拒绝', (_, cell, extra) => {
    expect(importedFlowRemark(ordinary, false, cell)).toEqual({ remark: cell, remarkTemplate: null });
    expect(importError(ordinary, false, cell + extra)).toBe(tooLong);
  });

  it('有模板时按渲染后的备注计数：255 字保留姓名槽，256 字拒绝', () => {
    const flow = { remark: '收取李明', remarkTemplate: '收取%n', remarkTenantName: '李明' };
    const tail = '📌'.repeat(251);
    const cell = flow.remark + tail;
    expect(importedFlowRemark(flow, true, cell)).toEqual({ remark: cell, remarkTemplate: flow.remarkTemplate + tail });
    expect(importError(flow, true, `${cell}清`)).toBe(tooLong);
  });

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
    expect(importError(flow, true, masked)).toBe(maskedEditMessage);
    expect(importedFlowRemark(flow, true, original)).toBeNull();
    // 用户 t435s3530 取舍：即使只追加「已核对」，受限展示中仍含掩码，整行跳过。
    expect(importError(flow, false, `${masked}已核对`)).toBe(maskedEditMessage);
    expect(importedFlowRemark(flow, true, `${original}已核对`)).toEqual({
      remark: `${original}已核对`, remarkTemplate: `${flow.remarkTemplate}已核对`,
    });
    expect(importError(flow, false, `${masked}已核对；${maskPersonName(fullName)}`)).toBe(maskedEditMessage);
    const edited = `${lead}${maskPersonName(fullName)}${suffix.replace('1:', '已核对；1:')}`;
    expect(importError(flow, false, edited)).toBe(maskedEditMessage);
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
    expect(importedFlowRemark(flow, false, display)).toBe(null);
    expect(importError(flow, false, `${display}已核对`)).toBe(maskedEditMessage);
    const revisedDisplay = display.replace('已核对：', '已核对两次：') + '完毕';
    expect(importError(flow, false, revisedDisplay)).toBe(maskedEditMessage);
    expect(projectFlowRemark(flow, true)).toBe(flow.remark);
  });

  it('多处引用的受限展示无论原样导回还是增写字面量都不能选取姓名', () => {
    const flow = { remarkTenantName: name, remark: `收取${name}99.70元 / ${name}`, remarkTemplate: '收取%n99.70元 / %n' };
    const masked = maskPersonName(name);
    const cell = `说明：100%，%n；${masked} 99.70 元 / ${masked}；员工填写：${masked}乙`;
    const displayed = `收取${masked}99.70元 / ${masked}`;
    expect(projectFlowRemark(flow, false)).toBe(displayed);
    expect(importedFlowRemark(flow, false, displayed)).toBe(null);
    expect(importError(flow, true, displayed)).toBe(maskedEditMessage);
    for (const nameVisible of [false, true]) expect(importError(flow, nameVisible, cell)).toBe(maskedEditMessage);
    expect(importedFlowRemark(flow, true, `${flow.remark}已核对`)).toEqual({
      remark: `${flow.remark}已核对`, remarkTemplate: `${flow.remarkTemplate}已核对`,
    });
  });

  it('改写槽前文字或替换姓名时整行拒绝', () => {
    const name = 'Alice Chen';
    const flow = { remarkTenantName: name, remark: `收到 ${name} 金额`, remarkTemplate: '收到 %n 金额' };
    const masked = maskPersonName(name);
    expect(importError(flow, false, `核对：${masked} 金额`)).toBe(maskedEditMessage);
    // 老板 t453s3648 方案：即使姓名唯一、尾文未变，也不能改写槽前文字。
    expect(importError(flow, true, `核对：${name} 金额`)).toBe(slotError);
    expect(importError(flow, false, `结算，${masked}\u3000完成`)).toBe(maskedEditMessage);
    expect(importError(flow, true, `结算，${name}\u3000完成`)).toBe(slotError);
    for (const replacement of ['经办人乙', 'A***', '%n', '']) {
      const cell = `收到 ${replacement} 金额，手填：${masked}`;
      expect(importError(flow, false, cell)).toBe(maskedEditMessage);
      expect(importedFlowRemark(flow, false, `收到 ${masked} 金额`)).toBeNull();
    }
  });

  it('新输入的相同掩码无法归属；不删除原引用，也不从无引用的历史备注重建', () => {
    const flow = { remarkTenantName: name, remark: `收取${name}99.70元`, remarkTemplate: '收取%n99.70元' };
    const masked = maskPersonName(name);
    const inserted = `核对：${masked}乙；${masked}99.70元，到账`;
    expect(importError(flow, false, inserted)).toBe(maskedEditMessage);
    const replacement = '收取经手人乙99.70元';
    expect(importError(flow, false, replacement)).toBe(slotError);
    const replaced = { remark: replacement, remarkTemplate: replacement };
    const literal = `收取${masked}乙99.70元`;
    expect(importError({ ...flow, ...replaced }, false, literal)).toBe(maskedEditMessage);
    const text = '收取经手人乙99.70元；%n';
    expect(importedFlowRemark({ ...flow, ...replaced }, false, text)).toEqual({
      remark: text, remarkTemplate: '收取经手人乙99.70元；%%n',
    });
  });

  const original = {
    remarkTenantName: '张小明', remark: '收取张小明99.70元,服务费', remarkTemplate: '收取%n99.70元,服务费',
  };

  it('李明华是手填文字；代导只在单元格含李明的掩码时跳过', () => {
    const flow = { remarkTenantName: '李明', remark: '收取李明99.70元', remarkTemplate: '收取%n99.70元' };
    expect(importError(flow, true, '收取李*99.70元；复核人：李明华')).toBe(maskedEditMessage);
    expect(importedFlowRemark(flow, true, '收取李明99.70元；复核人：李明华')).toEqual({
      remark: '收取李明99.70元；复核人：李明华', remarkTemplate: '收取%n99.70元；复核人：李明华',
    });
  });

  it('有权限员工录入的重复文字，即使与整段原文相同也不新增或移动姓名引用', () => {
    const cell = `${original.remark}；${original.remark}`;
    expect(importedFlowRemark(original, true, cell)).toEqual({
      remark: cell, remarkTemplate: `${original.remarkTemplate}；${original.remark}`,
    });
  });

  it.each([
    ['李明', '家属李明华代付的'],
    ['李明', ''],
    ['李明', '张李明'],
    ['李明', '王华'],
    ['李明', '李华'],
    ['Alice', 'ALICE'],
  ])('不把 %s 的姓名引用写到替换文字 %j 中', (name, people) => {
    const flow = { remarkTenantName: name, remark: `收取${name}99.70元`, remarkTemplate: '收取%n99.70元' };
    expect(importError(flow, true, `收取${people}99.70元`)).toBe(slotError);
  });

  it.each([
    ['李明', '李明华', '收取%n华99.70元'],
    ['Alice', 'Alice Chen', '收取%n Chen99.70元'],
    ['李明', '李明华代付；租客李明', '收取%n华代付；租客李明99.70元'],
    ['李明', '李明（代）租客李明', '收取%n（代）租客李明99.70元'],
    ['李明', '李明华代付；租客李明；经办人李明', '收取%n华代付；租客李明；经办人李明99.70元'],
    ['李明', '李明；代付人李明华', '收取%n；代付人李明华99.70元'],
    ['李', '李华代付；租客李', '收取%n华代付；租客李99.70元'],
    ['Alice', 'Alice Chen paid for Alice', '收取%n Chen paid for Alice99.70元'],
    ['叠叠', '叠叠叠', '收取%n叠99.70元'],
  ])('老板 t453s3648 方案：姓名原位原样，其后文字自由（%s / %s）', (name, people, remarkTemplate) => {
    const flow = { remarkTenantName: name, remark: `收取${name}99.70元`, remarkTemplate: '收取%n99.70元' };
    const remark = `收取${people}99.70元`;
    // 老板 t453s3648 方案：姓名原位原样，其后文字自由；紧接姓名的文字也按尾文保存。
    expect(importedFlowRemark(flow, true, remark)).toEqual({ remark, remarkTemplate });
  });

  it.each(['李明', '李', 'Alice'])('姓名前后的单一引用及尾部追加的同名文字：%s', (name) => {
    const flow = { remarkTenantName: name, remark: `收取${name}99.70元`, remarkTemplate: '收取%n99.70元' };
    // 老板 t453s3648 方案：姓名前插字必须跳过，即使没有第二个同名候选。
    for (const template of ['收取代付；租客%n99.70元', '收取租客%n（已核对）99.70元']) {
      expect(importError(flow, true, template.replace('%n', name))).toBe(slotError);
    }
    for (const template of ['收取%n（代）99.70元', `收取%n99.70元；经办人${name}`]) {
      const cell = template.replace('%n', name);
      expect(importedFlowRemark(flow, true, cell)).toEqual({ remark: cell, remarkTemplate: template });
    }
  });

  it('多槽逐一验证；最后一个姓名原位保留时尾文可再写同名', () => {
    const flow = { remarkTenantName: '李', remarkTemplate: '%n已确认；收取%n99.70元', remark: '李已确认；收取李99.70元' };
    expect(importedFlowRemark(flow, true, '李已确认；收取李华代付；租客李99.70元')).toEqual({
      remark: '李已确认；收取李华代付；租客李99.70元', remarkTemplate: '%n已确认；收取%n华代付；租客李99.70元',
    });
    // 老板 t453s3648 方案：第二个槽之前的文字也必须与模板一致。
    expect(importError(flow, true, '李已确认；收取租客李99.70元')).toBe(slotError);
    expect(importError(flow, true, '李已确认；支付李99.70元')).toBe(slotError);
  });

  it.each([['李明', '李明华'], ['Alice', 'Alice Chen']])('槽后改写的尾文可以再次提及 %s 和 %s', (name, payer) => {
    const template = '收取，%n，租客%n99.70元,服务费';
    const flow = { remarkTenantName: name, remarkTemplate: template, remark: template.replaceAll('%n', name) };
    const tail = `99.70元，服务费；${name}已核对，复核人：${payer}`;
    const cell = ` 收 取, ${name},\u3000租客${name}${tail}`;
    const edit = importedFlowRemark(flow, true, cell);
    expect(edit).toEqual({ remark: cell, remarkTemplate: ` 收 取, %n,\u3000租客%n${tail}` });
    expect(edit!.remarkTemplate!.replaceAll('%n', name)).toBe(cell);
    expect(importedFlowRemark({ ...flow, ...edit }, true, cell)).toBeNull();
  });

  it('已存尾文有同名文字时，单纯整理逗号和空格仍保留原槽', () => {
    const flow = { remarkTenantName: '李明', remarkTemplate: '收取%n99.70元,复核人：李明华', remark: '收取李明99.70元,复核人：李明华' };
    const cell = '收取 李明 99.70 元，复核人：李明华';
    expect(importedFlowRemark(flow, true, cell)).toEqual({
      remark: cell, remarkTemplate: '收取 %n 99.70 元，复核人：李明华',
    });
  });

  it.each([
    [false, '付款人：李四；复核人：张**'],
    [true, '付款人：李四；复核人：张**'],
    [false, '付款人：张**；复核人：张**'],
    [true, '付款人：张**；复核人：张**'],
    [false, '付款人：张**；经办人：张**；复核人：张**'],
    [true, '付款人：张**；经办人：张**；复核人：张**'],
    [true, '付款人：张小明；复核人：张小明'],
    [true, '付款人：张小明；复核人：张**'],
  ] as const)('改写付款人和复核人，即使紧邻完整费用明细也拒绝（姓名可见：%s，%s）', (nameVisible, people) => {
    const lead = '【应收账单】2099-01-02';
    const fees = '99.70元,1:【房租】100.00元;2:【信息技术服务费（商户）】-0.30元;';
    const flow = { remarkTenantName: '张小明', remark: `${lead}收取张小明${fees}`, remarkTemplate: `${lead}收取%n${fees}` };
    expect(importError(flow, nameVisible, `${lead}${people}\n${fees}`)).toBe(
      people === '付款人：张小明；复核人：张小明' ? slotError : maskedEditMessage,
    );
  });

  it('掩码按子串判断；有权限员工看到的真名恰好等于掩码时仍可编辑', () => {
    const cell = '收取张**99.70元,服务费；复核人：张***';
    for (const nameVisible of [false, true]) {
      expect(importError(original, nameVisible, cell)).toBe(maskedEditMessage);
      expect(importError(original, nameVisible, '备注：张***')).toBe(maskedEditMessage);
    }
    const nameIsMask = { ...original, remarkTenantName: '张**', remark: '收取张**99.70元,服务费' };
    expect(importedFlowRemark(nameIsMask, true, `${nameIsMask.remark}已核对`)).toEqual({
      remark: `${nameIsMask.remark}已核对`, remarkTemplate: `${nameIsMask.remarkTemplate}已核对`,
    });
  });

  it('受限员工只按快照掩码判断，手填姓名是否拼中真名不影响导入', () => {
    for (const reviewer of ['张小明', '张小梅']) {
      const tail = `；复核人：${reviewer}`;
      expect(importError(original, false, `收取张**99.70元,服务费${tail}`)).toBe(maskedEditMessage);
    }
  });

  it.each(amounts)('整理金额为 %j，含掩码改动跳过，有权限员工导回真名报表保留姓名槽', (amountText) => {
    const cell = `收取张**${amountText}服务费`;
    if (amountText === '99.70元,') expect(importedFlowRemark(original, false, cell)).toBe(null);
    else expect(importError(original, false, cell)).toBe(maskedEditMessage);
    expect(importError(original, true, cell)).toBe(maskedEditMessage);
    const visibleCell = `收取张小明${amountText}服务费`;
    const edit = importedFlowRemark(original, true, visibleCell);
    expect(edit).toEqual(amountText === '99.70元,' ? null : {
      remark: visibleCell, remarkTemplate: `收取%n${amountText}服务费`,
    });
    expect(importedFlowRemark({ ...original, ...edit }, true, visibleCell)).toBe(null);
    expect(importedFlowRemark({ ...original, ...edit }, false, cell)).toBe(null);
  });

  it.each([
    ['收取99.70元，付款人：张**', maskedEditMessage], ['收取经办人李四（复核人张**）99.70元', maskedEditMessage],
    ['收取张***99.70元', maskedEditMessage], ['收取张**乙；张**99.70元', maskedEditMessage], ['收取张**乙；张**另列金额', maskedEditMessage],
    ['收取99.70元', slotError], ['收取张*99.70元', slotError],
  ] as const)('移动、替换、增减掩码或边界冲突时不提供写入值：%s', (edited, error) => {
    for (const nameVisible of [false, true]) {
      expect(importError(original, nameVisible, `${edited},服务费`)).toBe(error);
    }
  });

  it('不能用模板文字中的已有掩码补回被删除的姓名槽，也不能只更新一部分槽', () => {
    const flow = { ...original, remarkTemplate: '手填张**；收取%n99.70元', remark: '手填张**；收取张小明99.70元' };
    expect(importError(flow, false, '手填张**99.70元')).toBe(maskedEditMessage);
    const twoSlots = { ...original, remarkTemplate: '收取%n99.70元；付款人%n', remark: '收取张小明99.70元；付款人张小明' };
    expect(importError(twoSlots, false, '收取张** 99.70元；付款人李四（复核人张**）')).toBe(maskedEditMessage);
    expect(importError(twoSlots, false, '收取张** 99.70元；付款人李四')).toBe(maskedEditMessage);
  });

  it('拒绝追加同形掩码；其他姓名和 %n 均作为文字，保留单元格首尾空格', () => {
    const cell = '　收取张**99.70元，服务费；已核对：张** / 张小明 / %n ';
    expect(importError(original, true, cell)).toBe(maskedEditMessage);
    const distinct = '　收取张**99.70元，服务费；已核对：李** / 王小明 / 100% / %n ';
    expect(importError(original, true, distinct)).toBe(maskedEditMessage);
    const visible = distinct.replace('张**', '张小明');
    const edit = importedFlowRemark(original, true, visible);
    expect(edit).toEqual({
      remark: '　收取张小明99.70元，服务费；已核对：李** / 王小明 / 100% / %n ',
      remarkTemplate: '　收取%n99.70元，服务费；已核对：李** / 王小明 / 100%% / %%n ',
    });
    expect(projectFlowRemark({ ...original, ...edit }, false)).toBe(distinct);
    expect(importedFlowRemark({ ...original, ...edit }, true, visible)).toBeNull();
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
