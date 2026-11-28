import type { CoreBizType, CoreField3BizMatrix } from '@mengine/contracts';
import { maskBankAccount, maskPersonName, maskPhone } from './crypto';
import { evaluateCoreFieldEffectiveAccess } from './data-scope';
import { toDecimal, toMoneyStr, type DecimalInput } from './money';
import { REDACTED_MONEY } from './redaction-constants';

export { REDACTED_MONEY };

export type RedactionParty = 'TENANT' | 'LANDLORD';

export interface FieldRedactionRule {
  party: RedactionParty;
  /** 同一相对方内唯一的业务字段名。房东的 rent 是收房价格 / 收购价，不是租客租金。 */
  field: string;
  /** evaluateFieldPermissions 返回的 view* 开关名。 */
  flag: string;
  /**
   * 核心字段键。null 表示这个开关没有第二道核心字段门，开关为真即可见。
   * 当前表里没有 null；保留该形态是为了和「核心字段键或空」的约定一致。
   */
  coreKey: string | null;
}

/**
 * 字段开关到核心字段键的对照。覆盖 evaluateFieldPermissions 里已有的全部 view*。
 * 房东 rent = purchasePrice（viewHouseJoePrice），租客 rent = leasePrice（viewLeasePrice）。
 */
export const FIELD_REDACTION_RULES: readonly FieldRedactionRule[] = freezeRules([
  { party: 'TENANT', field: 'rent', flag: 'viewLeasePrice', coreKey: 'leasePrice' },
  { party: 'TENANT', field: 'deposit', flag: 'viewTenantsDepositMoney', coreKey: 'tenantDeposit' },
  { party: 'TENANT', field: 'phone', flag: 'viewTenantsPhone', coreKey: 'tenantPhone' },
  { party: 'TENANT', field: 'name', flag: 'viewTenantsName', coreKey: 'tenantName' },
  { party: 'TENANT', field: 'idCard', flag: 'viewIdCard', coreKey: 'idNumber' },
  { party: 'TENANT', field: 'otherPhone', flag: 'viewTenantsOtherPhone', coreKey: 'otherPhone' },
  { party: 'TENANT', field: 'helperName', flag: 'viewTenantsHelperName', coreKey: 'assistantName' },
  { party: 'TENANT', field: 'salesmanName', flag: 'viewTenantsSalesmanName', coreKey: 'salesmanName' },
  { party: 'TENANT', field: 'idAddress', flag: 'viewIdAddress', coreKey: 'tenantAddress' },
  { party: 'TENANT', field: 'payInfo', flag: 'viewPayInfo', coreKey: 'paymentInfo' },
  { party: 'TENANT', field: 'cohabit', flag: 'viewCohabit', coreKey: 'cohabitants' },
  { party: 'TENANT', field: 'channel', flag: 'viewTenantsChannelDicName', coreKey: 'channelSource' },
  { party: 'TENANT', field: 'contractNature', flag: 'viewTenantsContractNature', coreKey: 'contractNature' },
  { party: 'TENANT', field: 'leaseStart', flag: 'viewLeaseStarttime', coreKey: 'startDate' },
  { party: 'TENANT', field: 'leaseEnd', flag: 'viewLeaseEndtime', coreKey: 'endDate' },
  { party: 'TENANT', field: 'giveDays', flag: 'viewGiveDays', coreKey: 'bonusDays' },
  { party: 'LANDLORD', field: 'rent', flag: 'viewHouseJoePrice', coreKey: 'purchasePrice' },
  { party: 'LANDLORD', field: 'deposit', flag: 'viewHouseDepositMoney', coreKey: 'houseDeposit' },
  { party: 'LANDLORD', field: 'phone', flag: 'viewHousePhone', coreKey: 'landlordPhone' },
  { party: 'LANDLORD', field: 'name', flag: 'viewHouseName', coreKey: 'landlordName' },
  { party: 'LANDLORD', field: 'idCard', flag: 'viewIdCard', coreKey: 'landlordIdCard' },
  { party: 'LANDLORD', field: 'bankAccount', flag: 'viewAccountNumber', coreKey: 'bankCardNo' },
  { party: 'LANDLORD', field: 'bankName', flag: 'viewTransferBank', coreKey: 'bankName' },
  { party: 'LANDLORD', field: 'payeeName', flag: 'viewTransferAccounts', coreKey: 'payeeName' },
]);

/**
 * evaluateFieldPermissions 的 view* 里，明确不进字段规则表的名单。
 * 当前为空：每个开关都已登记。以后新增开关若与字段脱敏无关，把名字加到这里，穷举测试才放行。
 */
export const FIELD_REDACTION_NOT_APPLICABLE: readonly string[] = Object.freeze([]);

export interface FieldRedactionSelfMatch {
  isCreator?: boolean;
  isSalesman?: boolean;
  isButler?: boolean;
}

export interface FieldRedactionActor {
  isSuperManager: boolean;
  fieldFlags: Readonly<Record<string, boolean>>;
  companyCoreConfig: CoreField3BizMatrix;
  positionCorePerms: CoreField3BizMatrix;
}

export interface FieldRedactionTarget {
  party: RedactionParty;
  businessType: CoreBizType;
  field: string;
  selfMatch?: FieldRedactionSelfMatch;
}

export type RedactTextKind = 'name' | 'phone' | 'bankAccount' | 'idCard';

export interface BillAmountVisibilityInput {
  tradeDirection: 'RECEIVABLE' | 'PAYABLE';
  /** 调用方算好的「这张应收账单带押金」。本函数不解析 sourceType、账期或明细。 */
  hasDepositSignal: boolean;
  /** 调用方算好的「这张应付账单是托管首期」。为真时要同时有收购价和房东押金权限。 */
  isFirstHostingPayableCycle: boolean;
  businessType: CoreBizType;
  selfMatch?: FieldRedactionSelfMatch;
}

const PURE_STARS = /^\*+$/;
const BANK_MASK = /^\*{4} \*{4} \*{4} .{4}$/;
/** maskPhone：原文不少于 11 位时，产出 3 位 + 四星 + 末 4 位。 */
const PHONE_LONG_MASK = /^.{3}\*{4}.{4}$/;
/** maskPhone：原文 4 到 10 位时，产出 2 位 + 四星 + 末 2 位。 */
const PHONE_SHORT_MASK = /^.{2}\*{4}.{2}$/;
/** 与合同 / 登记服务里的证件掩码同形：不少于 8 位时为前 4 + 四星 + 末 4。 */
const ID_CARD_MASK = /^.{4}\*{4}.{4}$/;
/** maskPersonName：多于 1 个字时为首字加若干星。单字姓名的产出是单独一颗星，已由纯星规则覆盖。 */
const NAME_MASK = /^[^*\s]\*+$/;

/**
 * 更新接口用来拒绝把掩码写回去。
 * 空串视为「没填」，不是掩码，返回 false。非字符串同样返回 false。
 */
export function isMaskedPlaceholder(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  return (
    PURE_STARS.test(value) ||
    BANK_MASK.test(value) ||
    PHONE_LONG_MASK.test(value) ||
    PHONE_SHORT_MASK.test(value) ||
    ID_CARD_MASK.test(value) ||
    NAME_MASK.test(value)
  );
}

export function findFieldRedactionRule(
  party: RedactionParty,
  field: string,
): FieldRedactionRule | null {
  for (const rule of FIELD_REDACTION_RULES) {
    if (rule.party === party && rule.field === field) return rule;
  }
  return null;
}

/**
 * 可见当且仅当：超管，或（view* 为真且核心字段有效访问）。
 * 没有登记的字段对非超管一律不可见。
 * 核心字段那一道直接调用 evaluateCoreFieldEffectiveAccess，不在这里重写绕过规则。
 */
export function resolveFieldVisible(actor: FieldRedactionActor, target: FieldRedactionTarget): boolean {
  if (actor.isSuperManager) return true;
  const rule = findFieldRedactionRule(target.party, target.field);
  if (!rule) return false;
  return applyFieldRule(actor, target, rule);
}

/** 按一条规则判断。coreKey 为 null 时，开关为真即可见。 */
export function applyFieldRule(
  actor: FieldRedactionActor,
  target: FieldRedactionTarget,
  rule: FieldRedactionRule,
): boolean {
  if (actor.isSuperManager) return true;
  if (actor.fieldFlags[rule.flag] !== true) return false;
  if (rule.coreKey == null) return true;
  return evaluateCoreFieldEffectiveAccess({
    companyCoreConfig: actor.companyCoreConfig,
    positionCorePerms: actor.positionCorePerms,
    businessType: target.businessType,
    party: target.party,
    fieldKey: rule.coreKey,
    isSuperManager: false,
    selfMatch: target.selfMatch,
  });
}

/**
 * 账单 / 计划金额是否可见。
 * 应收：先看租客租金；hasDepositSignal 为真时还要看租客押金。两条都要过。
 * 应付：先看房东收购价；isFirstHostingPayableCycle 为真时还要看房东押金。
 * 定金账单（DEPOSIT_EARNEST）的 sourceType 特判不在这里做，调用方应把它折成押金信号或直接问租客押金字段。
 */
export function resolveBillAmountVisible(
  actor: FieldRedactionActor,
  bill: BillAmountVisibilityInput,
): boolean {
  if (actor.isSuperManager) return true;
  if (bill.tradeDirection === 'RECEIVABLE') {
    const rentVisible = resolveFieldVisible(actor, {
      party: 'TENANT',
      businessType: bill.businessType,
      field: 'rent',
      selfMatch: bill.selfMatch,
    });
    if (!rentVisible) return false;
    if (!bill.hasDepositSignal) return true;
    return resolveFieldVisible(actor, {
      party: 'TENANT',
      businessType: bill.businessType,
      field: 'deposit',
      selfMatch: bill.selfMatch,
    });
  }
  if (bill.tradeDirection === 'PAYABLE') {
    const priceVisible = resolveFieldVisible(actor, {
      party: 'LANDLORD',
      businessType: bill.businessType,
      field: 'rent',
      selfMatch: bill.selfMatch,
    });
    if (!priceVisible) return false;
    if (!bill.isFirstHostingPayableCycle) return true;
    return resolveFieldVisible(actor, {
      party: 'LANDLORD',
      businessType: bill.businessType,
      field: 'deposit',
      selfMatch: bill.selfMatch,
    });
  }
  return false;
}

/** 不可见时一律返回 REDACTED_MONEY，包括值为空。可见且值为空时返回 null。 */
export function redactMoney(value: DecimalInput | null | undefined, visible: boolean): string | null {
  if (!visible) return REDACTED_MONEY;
  if (value == null || value === '') return null;
  return toMoneyStr(value);
}

/**
 * 不可见时走现有掩码函数。证件号与合同服务、登记服务里的私有 maskIdCard 同形
 * （不少于 8 位取前 4 与末 4，否则四星）。那两个函数是文件私有的，本 PR 不改那些文件。
 * 值为空时不编造掩码，返回 null。
 */
export function redactText(
  value: string | null | undefined,
  visible: boolean,
  kind: RedactTextKind,
): string | null {
  if (visible) return value == null ? null : value;
  if (value == null || value.trim() === '') return null;
  switch (kind) {
    case 'name':
      return maskPersonName(value);
    case 'phone':
      return maskPhone(value);
    case 'bankAccount':
      return maskBankAccount(value);
    case 'idCard':
      return maskIdCard(value);
    default: {
      const neverKind: never = kind;
      return neverKind;
    }
  }
}

/** 不可见时返回 REDACTED_MONEY。可见且值为空时返回 null。 */
export function redactNullable<T>(
  value: T | null | undefined,
  visible: boolean,
): T | null | typeof REDACTED_MONEY {
  if (!visible) return REDACTED_MONEY;
  if (value == null) return null;
  return value;
}

/**
 * 汇总的唯一入口。只要有一项不是明确可见，整笔返回 REDACTED_MONEY，不能先把可见行加出来。
 * 全部可见时用 decimal.js 求和，再按 money.ts 的 toMoneyStr 保留两位。
 */
export function redactAggregate(
  items: ReadonlyArray<{ amount: DecimalInput; visible: boolean }>,
): string {
  for (const item of items) {
    if (item.visible !== true) return REDACTED_MONEY;
  }
  let sum = toDecimal(0);
  for (const item of items) {
    sum = sum.plus(toDecimal(item.amount));
  }
  return toMoneyStr(sum);
}

function maskIdCard(val: string): string {
  const trimmed = val.trim();
  if (trimmed.length >= 8) {
    return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
  }
  return '****';
}

function freezeRules(rules: FieldRedactionRule[]): readonly FieldRedactionRule[] {
  for (const rule of rules) Object.freeze(rule);
  return Object.freeze(rules);
}
