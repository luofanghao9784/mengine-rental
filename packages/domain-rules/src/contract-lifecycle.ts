export const NEW_CONTRACT_LIFECYCLE_VERSION = 2;

export const contractTabStorageStatuses = {
  待签字: ['DRAFT', 'PENDING_BEFORE_AUDIT', 'TO_BE_SIGNED'],
  在租中: ['ACTIVE', 'PENDING_AFTER_AUDIT', 'CHECKING_OUT'],
  已退房: ['SETTLED_CLOSED', 'TERMINATED'],
} as const;

const badges: Record<string, string> = {
  PENDING_BEFORE_AUDIT: '租前审核中',
  PENDING_AFTER_AUDIT: '租后审核中',
  RECTIFYING: '整改中',
  CHECKING_OUT: '退房中',
  TERMINATED: '已解约',
};

type RentType = 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';

interface ContractState {
  lifecycleVersion: number;
  contractStatus: string;
  signStatus: string;
  rentType: RentType;
  isRenewed: boolean;
  isFrozen?: boolean;
  signedAt?: Date | null;
  beforeAuditStatus?: string;
  afterAuditStatus?: string;
}

interface ContractDisplayInput extends ContractState {
  contractStart: Date;
  contractEnd: Date;
  housingDeletedAt?: Date | null;
}

// Prisma 的 Date 列以 UTC 零点表示日历日。把上海的今日转换到同一坐标。
const shanghaiCalendar = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric',
});

export function shanghaiContractToday(now: Date): Date {
  const parts = shanghaiCalendar.formatToParts(now);
  const part = (type: string) => Number(parts.find((value) => value.type === type)?.value);
  return new Date(Date.UTC(part('year'), part('month') - 1, part('day')));
}

const DAY_MS = 86_400_000;

export function contractTabStatus(c: ContractState) {
  if (c.isRenewed) return '已被续约';
  if (contractTabStorageStatuses.已退房.some((status) => status === c.contractStatus)) return '已退房';
  if (
    contractTabStorageStatuses.在租中.some((status) => status === c.contractStatus) ||
    (c.contractStatus === 'RECTIFYING' && c.signStatus === 'SIGNED')
  ) {
    return c.rentType === 'LANDLORD_PAYABLE' ? '合约中' : '在租中';
  }
  return '待签字';
}

export function contractAuditRestriction(c: ContractState, now: Date, includesRent: boolean) {
  if (c.lifecycleVersion !== NEW_CONTRACT_LIFECYCLE_VERSION) return null;
  if (c.contractStatus === 'PENDING_BEFORE_AUDIT' ||
    (['DRAFT', 'CHECKING_OUT'].includes(c.contractStatus) && ['PENDING', 'REJECTED'].includes(c.beforeAuditStatus ?? ''))) {
    return '租前审核通过后才可操作应收应支';
  }
  if (includesRent && isAfterAuditOverdue(c, now)) return '租后审核超时，请先完成审核';
  return null;
}

function isAfterAuditOverdue(c: ContractState, now: Date) {
  return c.lifecycleVersion === NEW_CONTRACT_LIFECYCLE_VERSION &&
    ['PENDING_AFTER_AUDIT', 'RECTIFYING', 'CHECKING_OUT'].includes(c.contractStatus) &&
    (c.afterAuditStatus === 'PENDING' || c.afterAuditStatus === 'REJECTED') &&
    c.signedAt != null && now.getTime() - c.signedAt.getTime() > 30 * DAY_MS;
}

export function contractAllowedActions(c: ContractState, now: Date) {
  const tab = contractTabStatus(c);
  const current = c.lifecycleVersion === NEW_CONTRACT_LIFECYCLE_VERSION;
  const inLease = current
    ? c.contractStatus !== 'CHECKING_OUT' && (tab === '在租中' || tab === '合约中')
    : c.contractStatus === 'ACTIVE';
  const canChange = inLease || (current && tab === '待签字');
  const tenant = c.rentType === 'TENANT_RECEIVABLE';
  const overdue = isAfterAuditOverdue(c, now);
  return {
    sign: c.contractStatus === 'TO_BE_SIGNED',
    checkout: canChange,
    exchange: canChange && tenant,
    renew: canChange && !c.isRenewed && !overdue,
    extend: inLease && !c.isFrozen,
    sublease: inLease && tenant && !c.isFrozen && !overdue,
  };
}

export function deriveContractDisplay(c: ContractDisplayInput, today: Date) {
  const tabStatus = contractTabStatus(c);
  let displayStatus: string = tabStatus;
  if (c.housingDeletedAt) {
    displayStatus = '房源已删除';
  } else if (tabStatus === '在租中' || tabStatus === '合约中') {
    // F1 原文：已到期含今日（contractEnd <= today）；
    // 将到期 = 剩余时间 ≤ 30 天且不含今日。今日已在上一分支判成已到期。
    if (c.contractEnd <= today) {
      displayStatus = '已到期';
    } else if (tabStatus === '在租中' && c.contractStatus !== 'CHECKING_OUT' && c.contractStart > today) {
      displayStatus = '将搬入';
    } else if (
      (c.lifecycleVersion === NEW_CONTRACT_LIFECYCLE_VERSION || c.contractStatus !== 'CHECKING_OUT') &&
      c.contractEnd.getTime() - today.getTime() <= 30 * DAY_MS
    ) {
      displayStatus = '将到期';
    }
  }
  return { tabStatus, displayStatus, displayBadge: badges[c.contractStatus] ?? null };
}

export function summarizeContractStatuses(contracts: ContractDisplayInput[], today: Date) {
  const counts = {
    allCount: contracts.length, toBeSignCount: 0, activeCount: 0, renewedCount: 0, settledCount: 0,
    willExpireCount: 0, expiredCount: 0, signedCount: 0, checkingOutCount: 0,
  };
  for (const c of contracts) {
    const { tabStatus, displayStatus } = deriveContractDisplay(c, today);
    if (tabStatus === '待签字') counts.toBeSignCount++;
    if (tabStatus === '在租中' || tabStatus === '合约中') counts.activeCount++;
    if (tabStatus === '已被续约') counts.renewedCount++;
    if (tabStatus === '已退房') counts.settledCount++;
    if (displayStatus === '将到期') counts.willExpireCount++;
    if (displayStatus === '已到期') counts.expiredCount++;
    // 兼容旧合同页的辅助计数。
    if (c.signStatus === 'SIGNED') counts.signedCount++;
    if (c.contractStatus === 'CHECKING_OUT') counts.checkingOutCount++;
  }
  return counts;
}

function requiresContractAudit(rentType: RentType, payload: unknown, phase: 'Before' | 'After') {
  const gates = (payload ?? {}) as Record<string, unknown>;
  const prefix = rentType === 'TENANT_RECEIVABLE' ? 'tenants' : 'housing';
  return gates[prefix + phase] === true;
}

export function contractBeforeSigning(rentType: RentType, payload: unknown) {
  const required = requiresContractAudit(rentType, payload, 'Before');
  return {
    contractStatus: required ? 'PENDING_BEFORE_AUDIT' as const : 'TO_BE_SIGNED' as const,
    beforeAuditStatus: required ? 'PENDING' as const : 'NOT_REQUIRED' as const,
  };
}

export function contractAfterSigning(rentType: RentType, payload: unknown) {
  const required = requiresContractAudit(rentType, payload, 'After');
  return {
    contractStatus: required ? 'PENDING_AFTER_AUDIT' as const : 'ACTIVE' as const,
    afterAuditStatus: required ? 'PENDING' as const : 'NOT_REQUIRED' as const,
  };
}

// 原有代签入口在无需租前审核时直接签字，仍须遵循租后审核开关。
export function automaticallySignedContract(rentType: RentType, payload: unknown, now: Date) {
  const before = contractBeforeSigning(rentType, payload);
  if (before.beforeAuditStatus === 'PENDING') {
    return { ...before, signStatus: 'PENDING_SIGN' as const, signedAt: null, afterAuditStatus: 'NOT_REQUIRED' as const };
  }
  return { ...before, ...contractAfterSigning(rentType, payload), signStatus: 'SIGNED' as const, signedAt: now };
}
