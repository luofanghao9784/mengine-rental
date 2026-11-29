/**
 * 全房通「逾期费设置」配置模型。
 *
 * 只负责设置界面所需的字段、默认值与保存校验；不包含任何逾期费自动计算逻辑。
 * 采集原文见 /workspace/notes/mengine-qft-replica/collect/batch-D.md「逾期费设置」
 * 与同文件 batch-E 补采。
 */

export const OVERDUE_FEE_VALIDATION_MESSAGE = '请勾选产生逾期费的费用类型(房租/其他费/挂账)';

export type OverdueFeeTypeKey = 'RENT' | 'OTHER_FEE' | 'ON_ACCOUNT';
export type OverdueFeeMode = 'UNIFIED' | 'SEPARATE';
export type OverdueFeeStartFrom = '' | 'VALIDITY_START' | 'RECEIVABLE_TIME';
export type OverdueFeeBasis = '' | 'OUTSTANDING' | 'RECEIVABLE' | 'MONTHLY_RENT';
export type OverdueFeeRecalcExisting = 'NO' | 'YES';
export type OverdueFeeAccountPeriod = 'CORRESPONDING' | 'LATEST_UNPAID';
export type OverdueFeeDepositScope = 'EXCLUDE_DEPOSIT' | 'INCLUDE_DEPOSIT';
export type OverdueFeeReceivedPeriod = 'ACCOUNT_PERIOD' | 'SUB_BILL';

export interface OverdueFeeRates {
  outstanding: string;
  receivable: string;
  monthlyRent: string;
}

export interface OverdueFeeBlock {
  startFrom: OverdueFeeStartFrom;
  days: string;
  basis: OverdueFeeBasis;
  rates: OverdueFeeRates;
}

export interface OverdueFeeSeparateBlocks {
  rent: OverdueFeeBlock;
  otherFee: OverdueFeeBlock;
  onAccount: OverdueFeeBlock;
}

export interface OverdueFeeConfig {
  enabled: boolean;
  receivedPart: boolean;
  receivedPartPeriod: OverdueFeeReceivedPeriod;
  mode: OverdueFeeMode;
  feeTypes: OverdueFeeTypeKey[];
  unified: OverdueFeeBlock;
  separate: OverdueFeeSeparateBlocks;
  recalcExisting: OverdueFeeRecalcExisting;
  accountPeriod: OverdueFeeAccountPeriod;
  depositScope: OverdueFeeDepositScope;
}

export const OVERDUE_FEE_TYPE_KEYS: readonly OverdueFeeTypeKey[] = ['RENT', 'OTHER_FEE', 'ON_ACCOUNT'];

function emptyBlock(): OverdueFeeBlock {
  return {
    startFrom: '',
    days: '',
    basis: '',
    rates: { outstanding: '', receivable: '', monthlyRent: '' },
  };
}

export function createDefaultOverdueFeeConfig(): OverdueFeeConfig {
  return {
    enabled: false,
    receivedPart: true,
    receivedPartPeriod: 'ACCOUNT_PERIOD',
    mode: 'UNIFIED',
    feeTypes: [],
    unified: emptyBlock(),
    separate: {
      rent: emptyBlock(),
      otherFee: emptyBlock(),
      onAccount: emptyBlock(),
    },
    recalcExisting: 'YES',
    accountPeriod: 'LATEST_UNPAID',
    depositScope: 'EXCLUDE_DEPOSIT',
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function normalizeBlock(value: unknown, allowMonthlyRent: boolean): OverdueFeeBlock {
  const raw = asRecord(value);
  const rates = asRecord(raw.rates);
  return {
    startFrom: asEnum<OverdueFeeStartFrom>(raw.startFrom, ['', 'VALIDITY_START', 'RECEIVABLE_TIME'], ''),
    days: asText(raw.days),
    basis: asEnum<OverdueFeeBasis>(
      raw.basis,
      allowMonthlyRent ? ['', 'OUTSTANDING', 'RECEIVABLE', 'MONTHLY_RENT'] : ['', 'OUTSTANDING', 'RECEIVABLE'],
      '',
    ),
    rates: {
      outstanding: asText(rates.outstanding),
      receivable: asText(rates.receivable),
      monthlyRent: allowMonthlyRent ? asText(rates.monthlyRent) : '',
    },
  };
}

/** 把历史/局部 payload 合并成完整配置，未提供的字段使用原页面默认值。 */
export function normalizeOverdueFeeConfig(value: unknown): OverdueFeeConfig {
  const defaults = createDefaultOverdueFeeConfig();
  if (value === undefined || value === null || typeof value !== 'object' || Array.isArray(value)) {
    return defaults;
  }
  const raw = value as Record<string, unknown>;
  const separate = asRecord(raw.separate);
  const feeTypes = Array.isArray(raw.feeTypes)
    ? Array.from(
        new Set(
          raw.feeTypes.filter(
            (item): item is OverdueFeeTypeKey =>
              typeof item === 'string' && (OVERDUE_FEE_TYPE_KEYS as readonly string[]).includes(item),
          ),
        ),
      )
    : defaults.feeTypes;

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
    receivedPart: typeof raw.receivedPart === 'boolean' ? raw.receivedPart : defaults.receivedPart,
    receivedPartPeriod: asEnum<OverdueFeeReceivedPeriod>(
      raw.receivedPartPeriod,
      ['ACCOUNT_PERIOD', 'SUB_BILL'],
      defaults.receivedPartPeriod,
    ),
    mode: asEnum<OverdueFeeMode>(raw.mode, ['UNIFIED', 'SEPARATE'], defaults.mode),
    feeTypes,
    unified: normalizeBlock(raw.unified, true),
    separate: {
      rent: normalizeBlock(separate.rent, true),
      otherFee: normalizeBlock(separate.otherFee, false),
      onAccount: normalizeBlock(separate.onAccount, false),
    },
    recalcExisting: asEnum<OverdueFeeRecalcExisting>(raw.recalcExisting, ['NO', 'YES'], defaults.recalcExisting),
    accountPeriod: asEnum<OverdueFeeAccountPeriod>(
      raw.accountPeriod,
      ['CORRESPONDING', 'LATEST_UNPAID'],
      defaults.accountPeriod,
    ),
    depositScope: asEnum<OverdueFeeDepositScope>(
      raw.depositScope,
      ['EXCLUDE_DEPOSIT', 'INCLUDE_DEPOSIT'],
      defaults.depositScope,
    ),
  };
}

/**
 * 采集里唯一出现过的保存校验：开启逾期费但统一设置下没有勾选任何费用类型。
 * 返回 null 表示通过；返回字符串为需要原样展示的「系统提示」文案。
 *
 * 单独设置没有采集到校验文案，不做推测性拦截；自动计算与按项目设置也不在本函数范围内。
 */
export function validateOverdueFeeConfig(value: unknown): string | null {
  const config = normalizeOverdueFeeConfig(value);
  if (!config.enabled) return null;
  if (config.mode === 'UNIFIED' && config.feeTypes.length === 0) {
    return OVERDUE_FEE_VALIDATION_MESSAGE;
  }
  return null;
}
