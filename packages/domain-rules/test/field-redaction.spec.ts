import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  buildDefaultPositionCorePermissions,
  type CoreBizType,
  type CoreField3BizMatrix,
} from '@mengine/contracts';
import { describe, expect, it } from 'vitest';
import {
  FIELD_REDACTION_NOT_APPLICABLE,
  FIELD_REDACTION_RULES,
  REDACTED_MONEY,
  applyFieldRule,
  evaluateCoreFieldEffectiveAccess,
  evaluateFieldPermissions,
  findFieldRedactionRule,
  isMaskedPlaceholder,
  redactAggregate,
  redactMoney,
  redactNullable,
  redactText,
  resolveBillAmountVisible,
  resolveFieldVisible,
  type BillAmountVisibilityInput,
  type FieldRedactionActor,
  type FieldRedactionRule,
  type FieldRedactionSelfMatch,
  type RedactionParty,
} from '../src';
import type { MemberScopeContext } from '../src/data-scope';

/**
 * 角色组合表。期望值按 docs/qft-replica/acceptance/batch3-redaction-and-ci-guards.md 写死。
 * 角色只用字段开关、公司核心配置、职位核心权限和本人绕过构造，不建账号。
 */

const BIZ_TYPES: readonly CoreBizType[] = ['WHOLE', 'JOINT', 'CENTRALIZED'];
const PARTIES = ['TENANT', 'LANDLORD'] as const;
const TABLE_FIELDS = ['rent', 'deposit', 'phone', 'name', 'idCard', 'bankAccount'] as const;
type TableField = (typeof TABLE_FIELDS)[number];
type SelfKind = 'none' | 'creator' | 'salesman' | 'butler';
const SELVES: readonly SelfKind[] = ['none', 'creator', 'salesman', 'butler'];

interface BypassFlags {
  creator: boolean;
  salesman: boolean;
  butler: boolean;
}

interface CoreKeyRef {
  party: RedactionParty;
  coreKey: string;
}

interface GridRow {
  id: string;
  biz: CoreBizType;
  party: RedactionParty;
  field: string;
  self: SelfKind;
  expected: boolean;
}

const NO_BYPASS: BypassFlags = { creator: false, salesman: false, butler: false };
const ALL_BYPASS: BypassFlags = { creator: true, salesman: true, butler: true };

function cloneMatrix(matrix: CoreField3BizMatrix): CoreField3BizMatrix {
  return JSON.parse(JSON.stringify(matrix)) as CoreField3BizMatrix;
}

function allMappedCoreKeys(): CoreKeyRef[] {
  const refs: CoreKeyRef[] = [];
  for (const rule of FIELD_REDACTION_RULES) {
    if (rule.coreKey != null) refs.push({ party: rule.party, coreKey: rule.coreKey });
  }
  return refs;
}

const ALL_FLAGS = [...new Set(FIELD_REDACTION_RULES.map((rule) => rule.flag))];

function flagMap(on: readonly string[] | 'all' | 'none'): Record<string, boolean> {
  const enabled = on === 'all' ? new Set(ALL_FLAGS) : on === 'none' ? new Set<string>() : new Set(on);
  const flags: Record<string, boolean> = {};
  for (const flag of ALL_FLAGS) flags[flag] = enabled.has(flag);
  return flags;
}

function makeActor(opts: {
  isSuperManager?: boolean;
  flags: readonly string[] | 'all' | 'none';
  protectedKeys?: readonly CoreKeyRef[];
  grantedKeys?: readonly CoreKeyRef[];
  companyBypass?: BypassFlags;
  positionBypass?: BypassFlags;
  bizTypes?: readonly CoreBizType[];
}): FieldRedactionActor {
  return {
    isSuperManager: opts.isSuperManager === true,
    fieldFlags: flagMap(opts.flags),
    companyCoreConfig: fillMatrix(opts.protectedKeys ?? [], opts.companyBypass ?? NO_BYPASS, opts.bizTypes),
    positionCorePerms: fillMatrix(opts.grantedKeys ?? [], opts.positionBypass ?? NO_BYPASS, opts.bizTypes),
  };
}

function fillMatrix(
  keys: readonly CoreKeyRef[],
  bypass: BypassFlags,
  bizTypes: readonly CoreBizType[] = BIZ_TYPES,
): CoreField3BizMatrix {
  const matrix = cloneMatrix(buildDefaultPositionCorePermissions(false));
  const selected = new Set(bizTypes);
  for (const biz of BIZ_TYPES) {
    if (!selected.has(biz)) continue;
    const slice = matrix[biz];
    slice.creatorSelfBypass = bypass.creator;
    slice.salesmanSelfBypass = bypass.salesman;
    slice.butlerSelfBypass = bypass.butler;
    for (const ref of keys) {
      const bucket = ref.party === 'LANDLORD' ? slice.landlordFields : slice.tenantFields;
      bucket[ref.coreKey] = true;
    }
  }
  return matrix;
}

function selfOf(kind: SelfKind): FieldRedactionSelfMatch {
  return {
    isCreator: kind === 'creator',
    isSalesman: kind === 'salesman',
    isButler: kind === 'butler',
  };
}

function grid(
  prefix: string,
  expected: boolean,
  selves: readonly SelfKind[] = SELVES,
  fields: readonly string[] = TABLE_FIELDS,
): GridRow[] {
  const rows: GridRow[] = [];
  for (const biz of BIZ_TYPES) {
    for (const party of PARTIES) {
      for (const field of fields) {
        for (const self of selves) {
          rows.push({
            id: `${prefix} ${biz} ${party} ${field} 本人=${self}`,
            biz,
            party,
            field,
            self,
            expected,
          });
        }
      }
    }
  }
  return rows;
}

function knownTableFields(party: RedactionParty): TableField[] {
  return TABLE_FIELDS.filter((field) => findFieldRedactionRule(party, field) != null);
}

/** 清单 2 的期望写死：金额、姓名、电话可见；证件和银行账号不可见。租客没有银行账号规则，同样不可见。 */
function r2Expected(field: string): boolean {
  if (field === 'rent' || field === 'deposit' || field === 'phone' || field === 'name') return true;
  if (field === 'idCard' || field === 'bankAccount') return false;
  return false;
}

function r2Rows(): GridRow[] {
  const rows: GridRow[] = [];
  for (const biz of BIZ_TYPES) {
    for (const party of PARTIES) {
      for (const field of TABLE_FIELDS) {
        for (const self of SELVES) {
          rows.push({
            id: `清单2 R2公司财务可见租金押金与收购价，遮蔽证件号和房东银行账号 ${biz} ${party} ${field} 本人=${self}`,
            biz,
            party,
            field,
            self,
            expected: r2Expected(field),
          });
        }
      }
    }
  }
  return rows;
}

function visibleSelfRows(prefix: string, self: SelfKind): GridRow[] {
  const rows: GridRow[] = [];
  for (const biz of BIZ_TYPES) {
    for (const party of PARTIES) {
      for (const field of knownTableFields(party)) {
        rows.push({
          id: `${prefix} ${biz} ${party} ${field} 本人=${self}`,
          biz,
          party,
          field,
          self,
          expected: true,
        });
      }
    }
  }
  return rows;
}

function see(actor: FieldRedactionActor, row: GridRow): boolean {
  return resolveFieldVisible(actor, {
    party: row.party,
    businessType: row.biz,
    field: row.field,
    selfMatch: selfOf(row.self),
  });
}

const protectedKeys = allMappedCoreKeys();

const r1Actor = makeActor({
  isSuperManager: true,
  flags: 'none',
  protectedKeys,
  companyBypass: NO_BYPASS,
  positionBypass: NO_BYPASS,
});

const r6Actor = makeActor({
  flags: 'none',
  protectedKeys,
  companyBypass: ALL_BYPASS,
  positionBypass: ALL_BYPASS,
});

const r4FlagsOff = makeActor({
  flags: 'none',
  protectedKeys,
  companyBypass: ALL_BYPASS,
  positionBypass: ALL_BYPASS,
});

const r3Actor = makeActor({
  flags: 'all',
  protectedKeys,
  grantedKeys: [],
  companyBypass: NO_BYPASS,
  positionBypass: NO_BYPASS,
});

const r2Actor = makeActor({
  flags: [
    'viewLeasePrice',
    'viewTenantsDepositMoney',
    'viewHouseJoePrice',
    'viewHouseDepositMoney',
    'viewTenantsName',
    'viewTenantsPhone',
    'viewHouseName',
    'viewHousePhone',
  ],
});

const salesmanBypass: BypassFlags = { creator: false, salesman: true, butler: false };
const butlerBypass: BypassFlags = { creator: false, salesman: false, butler: true };

const r4BothBypass = makeActor({
  flags: 'all',
  protectedKeys,
  companyBypass: salesmanBypass,
  positionBypass: salesmanBypass,
});

const r4CompanyOnly = makeActor({
  flags: 'all',
  protectedKeys,
  companyBypass: salesmanBypass,
  positionBypass: NO_BYPASS,
});

const r4PositionOnly = makeActor({
  flags: 'all',
  protectedKeys,
  companyBypass: NO_BYPASS,
  positionBypass: salesmanBypass,
});

const r5BothBypass = makeActor({
  flags: 'all',
  protectedKeys,
  companyBypass: butlerBypass,
  positionBypass: butlerBypass,
});

const r5CompanyOnly = makeActor({
  flags: 'all',
  protectedKeys,
  companyBypass: butlerBypass,
  positionBypass: NO_BYPASS,
});

const r5PositionOnly = makeActor({
  flags: 'all',
  protectedKeys,
  companyBypass: NO_BYPASS,
  positionBypass: butlerBypass,
});

const tenantPriceOnly = makeActor({ flags: ['viewLeasePrice'] });
const landlordPriceOnly = makeActor({ flags: ['viewHouseJoePrice'] });
const rentNotDeposit = makeActor({ flags: ['viewLeasePrice', 'viewHouseJoePrice'] });
const bothMoney = makeActor({
  flags: ['viewLeasePrice', 'viewTenantsDepositMoney', 'viewHouseJoePrice', 'viewHouseDepositMoney'],
});
const depositNotRent = makeActor({ flags: ['viewTenantsDepositMoney', 'viewHouseDepositMoney'] });

describe('共用脱敏函数', () => {
  it.each(grid('清单1 R1超管在业务类型、相对方、字段、本人关系的组合下全可见', true))(
    '$id',
    (row) => {
      expect(see(r1Actor, row)).toBe(row.expected);
    },
  );

  it('清单1 R1 开关全开时仍然可见', () => {
    const actor = makeActor({ isSuperManager: true, flags: 'all', protectedKeys });
    expect(
      resolveFieldVisible(actor, {
        party: 'LANDLORD',
        businessType: 'CENTRALIZED',
        field: 'bankAccount',
        selfMatch: selfOf('butler'),
      }),
    ).toBe(true);
  });

  it.each(r2Rows())('$id', (row) => {
    expect(see(r2Actor, row)).toBe(row.expected);
  });

  it.each(grid('清单3 R3店长开关开但字段受保护且职位未授予、非本人时遮蔽', false, ['none']))(
    '$id',
    (row) => {
      expect(see(r3Actor, row)).toBe(false);
    },
  );

  it('清单3 补充：本人但两侧绕过都关时仍然遮蔽', () => {
    expect(
      resolveFieldVisible(r3Actor, {
        party: 'TENANT',
        businessType: 'JOINT',
        field: 'phone',
        selfMatch: selfOf('salesman'),
      }),
    ).toBe(false);
  });

  it.each(grid('清单4 R4业务员金额开关关闭时，本人数据的金额仍遮蔽', false))('$id', (row) => {
    expect(see(r4FlagsOff, row)).toBe(false);
  });

  it.each(visibleSelfRows('清单5 R4业务员受保护字段在两侧业务员绕过都打开且本人是业务员时可见', 'salesman'))(
    '$id',
    (row) => {
      expect(see(r4BothBypass, row)).toBe(true);
    },
  );

  it.each(
    grid('清单5c R4两侧绕过都开但不是本人业务员时遮蔽', false, ['none', 'creator', 'butler']),
  )('$id', (row) => {
    expect(see(r4BothBypass, row)).toBe(false);
  });

  it.each(grid('清单5b R4只打开公司绕过时遮蔽', false))('$id', (row) => {
    expect(see(r4CompanyOnly, row)).toBe(false);
  });

  it.each(grid('清单5b R4只打开职位绕过时遮蔽', false))('$id', (row) => {
    expect(see(r4PositionOnly, row)).toBe(false);
  });

  it.each(visibleSelfRows('清单6 R5管家受保护字段在两侧管家绕过都打开且本人是管家时可见', 'butler'))(
    '$id',
    (row) => {
      expect(see(r5BothBypass, row)).toBe(true);
    },
  );

  it.each(grid('清单6b R5非本人管辖或只开一侧绕过时遮蔽', false, ['none', 'creator', 'salesman']))(
    '$id',
    (row) => {
      expect(see(r5BothBypass, row)).toBe(false);
    },
  );

  it.each(grid('清单6b R5只打开公司管家绕过时遮蔽', false))('$id', (row) => {
    expect(see(r5CompanyOnly, row)).toBe(false);
  });

  it.each(grid('清单6b R5只打开职位管家绕过时遮蔽', false))('$id', (row) => {
    expect(see(r5PositionOnly, row)).toBe(false);
  });

  it.each(grid('清单7 R6金额开关全关时字段全遮蔽', false))('$id', (row) => {
    expect(see(r6Actor, row)).toBe(false);
  });

  it('清单7b R6有不可见行时 redactAggregate 返回星号占位', () => {
    expect(
      redactAggregate([
        { amount: '10.00', visible: false },
        { amount: '20.00', visible: false },
      ]),
    ).toBe(REDACTED_MONEY);
    expect(REDACTED_MONEY).toBe('***');
  });

  it('清单8 仅租客侧价格可见', () => {
    for (const biz of BIZ_TYPES) {
      expect(
        resolveFieldVisible(tenantPriceOnly, {
          party: 'TENANT',
          businessType: biz,
          field: 'rent',
          selfMatch: selfOf('none'),
        }),
      ).toBe(true);
      expect(
        resolveFieldVisible(tenantPriceOnly, {
          party: 'LANDLORD',
          businessType: biz,
          field: 'rent',
          selfMatch: selfOf('none'),
        }),
      ).toBe(false);
    }
  });

  it('清单8b 仅房东侧价格可见', () => {
    for (const biz of BIZ_TYPES) {
      expect(
        resolveFieldVisible(landlordPriceOnly, {
          party: 'LANDLORD',
          businessType: biz,
          field: 'rent',
          selfMatch: selfOf('none'),
        }),
      ).toBe(true);
      expect(
        resolveFieldVisible(landlordPriceOnly, {
          party: 'TENANT',
          businessType: biz,
          field: 'rent',
          selfMatch: selfOf('none'),
        }),
      ).toBe(false);
    }
  });

  it('清单9 redactAggregate 全部可见时返回精确和', () => {
    expect(
      redactAggregate([
        { amount: 0.1, visible: true },
        { amount: 0.2, visible: true },
      ]),
    ).toBe('0.30');
    expect(
      redactAggregate([
        { amount: '1000.10', visible: true },
        { amount: '2000.20', visible: true },
        { amount: '0.01', visible: true },
      ]),
    ).toBe('3000.31');
    expect(redactAggregate([])).toBe('0.00');
  });

  it('清单9b redactAggregate 任一行不可见时整笔为星号占位而不是部分和', () => {
    expect(
      redactAggregate([
        { amount: '100.00', visible: true },
        { amount: '50.00', visible: false },
      ]),
    ).toBe('***');
  });

  it('清单10 纯函数入参不含模块权限、门店和公司，多余字段不改变可见性', () => {
    const base = makeActor({ flags: ['viewLeasePrice'] });
    const withExtra = {
      ...base,
      authCodes: ['FINANCE_BILL_VIEW'],
      storeId: '其他门店',
      companyId: '其他公司',
    };
    const target = {
      party: 'TENANT' as const,
      businessType: 'WHOLE' as const,
      field: 'rent',
      selfMatch: selfOf('none'),
    };
    expect(resolveFieldVisible(base, target)).toBe(true);
    expect(resolveFieldVisible(withExtra, target)).toBe(true);
    expect(resolveFieldVisible(withExtra, { ...target, field: 'deposit' })).toBe(false);
    const described = Object.keys(base).sort();
    expect(described).toEqual(
      ['companyCoreConfig', 'fieldFlags', 'isSuperManager', 'positionCorePerms'].sort(),
    );
  });

  it('开关开且公司未把字段标为受保护、职位未授予、非本人时可见', () => {
    const actor = makeActor({ flags: 'all' });
    for (const biz of BIZ_TYPES) {
      for (const party of PARTIES) {
        for (const field of knownTableFields(party)) {
          expect(
            resolveFieldVisible(actor, {
              party,
              businessType: biz,
              field,
              selfMatch: selfOf('none'),
            }),
          ).toBe(true);
        }
      }
    }
  });

  it('开关开、字段受保护且职位已授予、非本人时可见', () => {
    const actor = makeActor({
      flags: 'all',
      protectedKeys,
      grantedKeys: protectedKeys,
    });
    for (const biz of BIZ_TYPES) {
      expect(
        resolveFieldVisible(actor, {
          party: 'LANDLORD',
          businessType: biz,
          field: 'deposit',
          selfMatch: selfOf('none'),
        }),
      ).toBe(true);
      expect(
        resolveFieldVisible(actor, {
          party: 'TENANT',
          businessType: biz,
          field: 'rent',
          selfMatch: selfOf('none'),
        }),
      ).toBe(true);
    }
  });

  it('只把整租标为受保护时，合租和集中不受这条保护影响', () => {
    const actor = makeActor({
      flags: 'all',
      protectedKeys,
      bizTypes: ['WHOLE'],
    });
    expect(
      resolveFieldVisible(actor, {
        party: 'TENANT',
        businessType: 'WHOLE',
        field: 'rent',
        selfMatch: selfOf('none'),
      }),
    ).toBe(false);
    expect(
      resolveFieldVisible(actor, {
        party: 'TENANT',
        businessType: 'JOINT',
        field: 'rent',
        selfMatch: selfOf('none'),
      }),
    ).toBe(true);
    expect(
      resolveFieldVisible(actor, {
        party: 'TENANT',
        businessType: 'CENTRALIZED',
        field: 'phone',
        selfMatch: selfOf('none'),
      }),
    ).toBe(true);
  });

  it('未登记字段对非超管不可见', () => {
    const actor = makeActor({ flags: 'all' });
    expect(
      resolveFieldVisible(actor, {
        party: 'TENANT',
        businessType: 'WHOLE',
        field: 'bankAccount',
        selfMatch: selfOf('salesman'),
      }),
    ).toBe(false);
    expect(
      resolveFieldVisible(actor, {
        party: 'TENANT',
        businessType: 'WHOLE',
        field: '不存在的字段',
      }),
    ).toBe(false);
  });

  it('coreKey 为空的规则在开关打开时可见，开关关闭时不可见', () => {
    const rule: FieldRedactionRule = {
      party: 'TENANT',
      field: 'custom',
      flag: 'viewLeasePrice',
      coreKey: null,
    };
    const target = { party: 'TENANT' as const, businessType: 'WHOLE' as const, field: 'custom' };
    expect(applyFieldRule(makeActor({ flags: ['viewLeasePrice'] }), target, rule)).toBe(true);
    expect(applyFieldRule(makeActor({ flags: 'none' }), target, rule)).toBe(false);
    expect(applyFieldRule(makeActor({ isSuperManager: true, flags: 'none' }), target, rule)).toBe(true);
  });

  describe('账单金额的两条押金叠加', () => {
    const cases: Array<{ id: string; actor: FieldRedactionActor; bill: BillAmountVisibilityInput; expected: boolean }> =
      [];
    for (const biz of BIZ_TYPES) {
      cases.push(
        {
          id: `应收无押金信号且租金可见 ${biz}`,
          actor: rentNotDeposit,
          bill: {
            tradeDirection: 'RECEIVABLE',
            hasDepositSignal: false,
            isFirstHostingPayableCycle: false,
            businessType: biz,
          },
          expected: true,
        },
        {
          id: `应收带押金信号、租金可见但租客押金不可见 ${biz}`,
          actor: rentNotDeposit,
          bill: {
            tradeDirection: 'RECEIVABLE',
            hasDepositSignal: true,
            isFirstHostingPayableCycle: false,
            businessType: biz,
          },
          expected: false,
        },
        {
          id: `应收带押金信号、租金和租客押金都可见 ${biz}`,
          actor: bothMoney,
          bill: {
            tradeDirection: 'RECEIVABLE',
            hasDepositSignal: true,
            isFirstHostingPayableCycle: false,
            businessType: biz,
          },
          expected: true,
        },
        {
          id: `应收带押金信号但租金不可见 ${biz}`,
          actor: depositNotRent,
          bill: {
            tradeDirection: 'RECEIVABLE',
            hasDepositSignal: true,
            isFirstHostingPayableCycle: false,
            businessType: biz,
          },
          expected: false,
        },
        {
          id: `非首期应付、收购价可见但房东押金不可见 ${biz}`,
          actor: rentNotDeposit,
          bill: {
            tradeDirection: 'PAYABLE',
            hasDepositSignal: false,
            isFirstHostingPayableCycle: false,
            businessType: biz,
          },
          expected: true,
        },
        {
          id: `首期房东应付、收购价可见但房东押金不可见 ${biz}`,
          actor: rentNotDeposit,
          bill: {
            tradeDirection: 'PAYABLE',
            hasDepositSignal: true,
            isFirstHostingPayableCycle: true,
            businessType: biz,
          },
          expected: false,
        },
        {
          id: `首期房东应付、收购价和房东押金都可见 ${biz}`,
          actor: bothMoney,
          bill: {
            tradeDirection: 'PAYABLE',
            hasDepositSignal: false,
            isFirstHostingPayableCycle: true,
            businessType: biz,
          },
          expected: true,
        },
        {
          id: `首期房东应付但收购价不可见 ${biz}`,
          actor: depositNotRent,
          bill: {
            tradeDirection: 'PAYABLE',
            hasDepositSignal: false,
            isFirstHostingPayableCycle: true,
            businessType: biz,
          },
          expected: false,
        },
        {
          id: `超管在开关全关时仍可见应收和应付 ${biz}`,
          actor: makeActor({ isSuperManager: true, flags: 'none', protectedKeys }),
          bill: {
            tradeDirection: 'RECEIVABLE',
            hasDepositSignal: true,
            isFirstHostingPayableCycle: true,
            businessType: biz,
          },
          expected: true,
        },
      );
    }

    it.each(cases)('$id', ({ actor, bill, expected }) => {
      expect(resolveBillAmountVisible(actor, bill)).toBe(expected);
    });

    it('超管的首期应付同样可见', () => {
      expect(
        resolveBillAmountVisible(makeActor({ isSuperManager: true, flags: 'none', protectedKeys }), {
          tradeDirection: 'PAYABLE',
          hasDepositSignal: true,
          isFirstHostingPayableCycle: true,
          businessType: 'WHOLE',
        }),
      ).toBe(true);
    });
  });

  describe('掩码占位与原值输出', () => {
    it.each([
      ['***', true],
      ['*', true],
      ['****', true],
      ['张*', true],
      ['138****0000', true],
      ['**** **** **** 1234', true],
      ['1101****1234', true],
      ['0.00', false],
      ['张三', false],
      ['', false],
      ['13800000000', false],
      ['测试-勿用张三', false],
      [null, false],
      [undefined, false],
    ] as const)('isMaskedPlaceholder($0) 期望 $1', (value, expected) => {
      expect(isMaskedPlaceholder(value)).toBe(expected);
    });

    it('文本、金额和可空值按可见性返回原值或掩码', () => {
      expect(redactText('测试-勿用张三', true, 'name')).toBe('测试-勿用张三');
      expect(redactText('测试-勿用张三', false, 'name')).toBe('测******');
      expect(redactText('13800000000', false, 'phone')).toBe('138****0000');
      expect(redactText('622200000000001234', false, 'bankAccount')).toBe('**** **** **** 1234');
      expect(redactText('110101199001011234', false, 'idCard')).toBe('1101****1234');
      expect(redactText('1234567', false, 'idCard')).toBe('****');
      expect(redactText(null, false, 'phone')).toBe(null);
      expect(redactText('', false, 'name')).toBe(null);
      expect(redactText('13800000000', true, 'phone')).toBe('13800000000');
      expect(redactMoney('12.5', true)).toBe('12.50');
      expect(redactMoney('12.5', false)).toBe('***');
      expect(redactMoney(null, false)).toBe('***');
      expect(redactMoney(null, true)).toBe(null);
      expect(redactNullable('原值', false)).toBe('***');
      expect(redactNullable('原值', true)).toBe('原值');
      expect(redactNullable(null, true)).toBe(null);
      expect(redactNullable(null, false)).toBe('***');
    });
  });

  it('穷举 evaluateFieldPermissions 的每个 view 开关', () => {
    const produced = Object.keys(
      evaluateFieldPermissions({
        isSuperManager: false,
        fieldMaskingConfig: {},
      } as MemberScopeContext),
    );
    const ruleFlags = new Set(FIELD_REDACTION_RULES.map((rule) => rule.flag));
    expect(produced.length).toBe(23);
    for (const flag of produced) {
      expect(flag.startsWith('view'), flag).toBe(true);
      const covered = ruleFlags.has(flag) || FIELD_REDACTION_NOT_APPLICABLE.includes(flag);
      expect(covered, flag).toBe(true);
    }
    for (const flag of ruleFlags) {
      expect(produced).toContain(flag);
    }
    for (const flag of FIELD_REDACTION_NOT_APPLICABLE) {
      expect(produced).toContain(flag);
    }
    const ids = FIELD_REDACTION_RULES.map((rule) => `${rule.party}:${rule.field}`);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('其他已登记字段随开关和核心配置走', () => {
    const extras = FIELD_REDACTION_RULES.filter(
      (rule) => !TABLE_FIELDS.includes(rule.field as TableField),
    );
    expect(extras.length).toBe(13);
    for (const rule of extras) {
      for (const biz of BIZ_TYPES) {
        const hidden = makeActor({ flags: 'none' });
        const shown = makeActor({ flags: [rule.flag] });
        const target = { party: rule.party, businessType: biz, field: rule.field, selfMatch: selfOf('none') };
        expect(resolveFieldVisible(hidden, target)).toBe(false);
        expect(resolveFieldVisible(shown, target)).toBe(true);
      }
    }
  });

  it('纯函数不修改入参', () => {
    const actor = deepFreeze(
      makeActor({
        flags: ['viewLeasePrice'],
        protectedKeys: [{ party: 'TENANT', coreKey: 'leasePrice' }],
        companyBypass: salesmanBypass,
        positionBypass: salesmanBypass,
      }),
    );
    const target = deepFreeze({
      party: 'TENANT' as const,
      businessType: 'WHOLE' as const,
      field: 'rent',
      selfMatch: selfOf('salesman'),
    });
    const bill = deepFreeze({
      tradeDirection: 'RECEIVABLE' as const,
      hasDepositSignal: true,
      isFirstHostingPayableCycle: false,
      businessType: 'WHOLE' as const,
      selfMatch: selfOf('salesman'),
    });
    const items = deepFreeze([
      { amount: '0.10', visible: true },
      { amount: '0.20', visible: true },
    ]);
    const before = JSON.stringify({ actor, target, bill, items });
    expect(resolveFieldVisible(actor, target)).toBe(true);
    expect(resolveBillAmountVisible(actor, bill)).toBe(false);
    expect(redactAggregate(items)).toBe('0.30');
    expect(redactMoney('1.00', true)).toBe('1.00');
    expect(redactText('测试-勿用张三', false, 'name')).toBe('测******');
    expect(isMaskedPlaceholder('***')).toBe(true);
    expect(JSON.stringify({ actor, target, bill, items })).toBe(before);
  });
});

describe('与 property.service 现有判断一致', () => {
  const servicePath = resolve(
    repoRoot(),
    'apps/api/src/modules/property/property.service.ts',
  );
  const source = readFileSync(servicePath, 'utf8');

  it('源码仍保留租客租金、房东押金、电话三处旧判断', () => {
    expect(source.includes("(isLandlord ? fp.viewHouseJoePrice : fp.viewLeasePrice)")).toBe(true);
    expect(source.includes("isLandlord ? 'purchasePrice' : 'leasePrice'")).toBe(true);
    expect(source.includes("(isLandlord ? fp.viewHouseDepositMoney : fp.viewTenantsDepositMoney)")).toBe(true);
    expect(source.includes("isLandlord ? 'houseDeposit' : 'tenantDeposit'")).toBe(true);
    expect(source.includes("(isLandlord ? fp.viewHousePhone : fp.viewTenantsPhone)")).toBe(true);
    expect(source.includes("isLandlord ? 'landlordPhone' : 'tenantPhone'")).toBe(true);
  });

  const points = [
    {
      id: '租客合同租金',
      party: 'TENANT' as const,
      field: 'rent',
      flag: 'viewLeasePrice',
      coreKey: 'leasePrice',
    },
    {
      id: '房东合同押金',
      party: 'LANDLORD' as const,
      field: 'deposit',
      flag: 'viewHouseDepositMoney',
      coreKey: 'houseDeposit',
    },
    {
      id: '租客电话',
      party: 'TENANT' as const,
      field: 'phone',
      flag: 'viewTenantsPhone',
      coreKey: 'tenantPhone',
    },
    {
      id: '房东电话',
      party: 'LANDLORD' as const,
      field: 'phone',
      flag: 'viewHousePhone',
      coreKey: 'landlordPhone',
    },
  ];

  interface ParityRow {
    id: string;
    pointId: string;
    party: RedactionParty;
    field: string;
    flag: string;
    coreKey: string;
    biz: CoreBizType;
    isSuperManager: boolean;
    flagOn: boolean;
    protectBiz: readonly CoreBizType[];
    grant: boolean;
    self: SelfKind;
    companyBypass: boolean;
    positionBypass: boolean;
    expected: boolean;
  }

  const parityRows: ParityRow[] = [];
  for (const point of points) {
    for (const biz of BIZ_TYPES) {
      const common = {
        pointId: point.id,
        party: point.party,
        field: point.field,
        flag: point.flag,
        coreKey: point.coreKey,
        biz,
      };
      parityRows.push(
        {
          ...common,
          id: `${point.id} 超管 ${biz}`,
          isSuperManager: true,
          flagOn: false,
          protectBiz: BIZ_TYPES,
          grant: false,
          self: 'none',
          companyBypass: false,
          positionBypass: false,
          expected: true,
        },
        {
          ...common,
          id: `${point.id} 开关关 ${biz}`,
          isSuperManager: false,
          flagOn: false,
          protectBiz: [],
          grant: false,
          self: 'none',
          companyBypass: false,
          positionBypass: false,
          expected: false,
        },
        {
          ...common,
          id: `${point.id} 开关开且未受保护 ${biz}`,
          isSuperManager: false,
          flagOn: true,
          protectBiz: [],
          grant: false,
          self: 'none',
          companyBypass: false,
          positionBypass: false,
          expected: true,
        },
        {
          ...common,
          id: `${point.id} 受保护且未授予非本人 ${biz}`,
          isSuperManager: false,
          flagOn: true,
          protectBiz: BIZ_TYPES,
          grant: false,
          self: 'none',
          companyBypass: false,
          positionBypass: false,
          expected: false,
        },
        {
          ...common,
          id: `${point.id} 受保护且职位已授予 ${biz}`,
          isSuperManager: false,
          flagOn: true,
          protectBiz: BIZ_TYPES,
          grant: true,
          self: 'none',
          companyBypass: false,
          positionBypass: false,
          expected: true,
        },
        {
          ...common,
          id: `${point.id} 两侧业务员绕过且本人是业务员 ${biz}`,
          isSuperManager: false,
          flagOn: true,
          protectBiz: BIZ_TYPES,
          grant: false,
          self: 'salesman',
          companyBypass: true,
          positionBypass: true,
          expected: true,
        },
        {
          ...common,
          id: `${point.id} 只开公司绕过 ${biz}`,
          isSuperManager: false,
          flagOn: true,
          protectBiz: BIZ_TYPES,
          grant: false,
          self: 'salesman',
          companyBypass: true,
          positionBypass: false,
          expected: false,
        },
        {
          ...common,
          id: `${point.id} 只开职位绕过 ${biz}`,
          isSuperManager: false,
          flagOn: true,
          protectBiz: BIZ_TYPES,
          grant: false,
          self: 'salesman',
          companyBypass: false,
          positionBypass: true,
          expected: false,
        },
      );
    }
    parityRows.push(
      {
        pointId: point.id,
        party: point.party,
        field: point.field,
        flag: point.flag,
        coreKey: point.coreKey,
        biz: 'WHOLE',
        id: `${point.id} 仅整租受保护`,
        isSuperManager: false,
        flagOn: true,
        protectBiz: ['WHOLE'],
        grant: false,
        self: 'none',
        companyBypass: false,
        positionBypass: false,
        expected: false,
      },
      {
        pointId: point.id,
        party: point.party,
        field: point.field,
        flag: point.flag,
        coreKey: point.coreKey,
        biz: 'JOINT',
        id: `${point.id} 合租未受保护`,
        isSuperManager: false,
        flagOn: true,
        protectBiz: ['WHOLE'],
        grant: false,
        self: 'none',
        companyBypass: false,
        positionBypass: false,
        expected: true,
      },
      {
        pointId: point.id,
        party: point.party,
        field: point.field,
        flag: point.flag,
        coreKey: point.coreKey,
        biz: 'CENTRALIZED',
        id: `${point.id} 集中未受保护`,
        isSuperManager: false,
        flagOn: true,
        protectBiz: ['WHOLE'],
        grant: false,
        self: 'none',
        companyBypass: false,
        positionBypass: false,
        expected: true,
      },
    );
  }

  it.each(parityRows)('$id', (row) => {
    const company = cloneMatrix(buildDefaultPositionCorePermissions(false));
    const position = cloneMatrix(buildDefaultPositionCorePermissions(false));
    for (const biz of row.protectBiz) {
      const bucket = row.party === 'LANDLORD' ? company[biz].landlordFields : company[biz].tenantFields;
      bucket[row.coreKey] = true;
      company[biz].salesmanSelfBypass = row.companyBypass;
      position[biz].salesmanSelfBypass = row.positionBypass;
    }
    if (row.grant) {
      const bucket = row.party === 'LANDLORD' ? position[row.biz].landlordFields : position[row.biz].tenantFields;
      bucket[row.coreKey] = true;
    }
    const selfMatch = selfOf(row.self);
    const fieldMaskingConfig = row.flagOn ? { [row.flag]: true } : {};
    const legacy = legacyVisible({
      isSuperManager: row.isSuperManager,
      fieldMaskingConfig,
      company,
      position,
      businessType: row.biz,
      party: row.party,
      flag: row.flag,
      coreKey: row.coreKey,
      selfMatch,
    });
    const fp = evaluateFieldPermissions({
      isSuperManager: row.isSuperManager,
      fieldMaskingConfig,
    } as MemberScopeContext);
    const next = resolveFieldVisible(
      {
        isSuperManager: row.isSuperManager,
        fieldFlags: fp,
        companyCoreConfig: company,
        positionCorePerms: position,
      },
      { party: row.party, businessType: row.biz, field: row.field, selfMatch },
    );
    expect(legacy).toBe(row.expected);
    expect(next).toBe(row.expected);
  });
});

function legacyVisible(input: {
  isSuperManager: boolean;
  fieldMaskingConfig: Record<string, boolean>;
  company: CoreField3BizMatrix;
  position: CoreField3BizMatrix;
  businessType: CoreBizType;
  party: RedactionParty;
  flag: string;
  coreKey: string;
  selfMatch: FieldRedactionSelfMatch;
}): boolean {
  const fp = evaluateFieldPermissions({
    isSuperManager: input.isSuperManager,
    fieldMaskingConfig: input.fieldMaskingConfig,
  } as MemberScopeContext);
  const flagOn = fp[input.flag] === true;
  const core = evaluateCoreFieldEffectiveAccess({
    companyCoreConfig: input.company,
    positionCorePerms: input.position,
    businessType: input.businessType,
    party: input.party,
    fieldKey: input.coreKey,
    isSuperManager: input.isSuperManager,
    selfMatch: input.selfMatch,
  });
  return flagOn && core;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

function repoRoot(): string {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('找不到仓库根目录');
    dir = parent;
  }
}
