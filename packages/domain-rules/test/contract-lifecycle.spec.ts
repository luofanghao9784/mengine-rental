import { describe, expect, it } from 'vitest';
import {
  automaticallySignedContract,
  contractAfterSigning,
  contractAllowedActions,
  contractAuditRestriction,
  contractBeforeSigning,
  deriveContractDisplay,
  NEW_CONTRACT_LIFECYCLE_VERSION,
  shanghaiContractToday,
  summarizeContractStatuses,
} from '../src/contract-lifecycle';

const now = new Date('2026-11-26T16:00:00Z');
const today = new Date('2026-11-27');
const contract = {
  lifecycleVersion: 2,
  contractStatus: 'ACTIVE',
  signStatus: 'SIGNED',
  rentType: 'TENANT_RECEIVABLE' as const,
  contractStart: new Date('2026-10-01'),
  contractEnd: new Date('2027-11-27'),
  isRenewed: false,
};
const unrestricted = { checkout: true, exchange: true, renew: true };
const restricted = { checkout: false, exchange: false, renew: false };

describe('合同生命周期', () => {
  it('按上海零点切换今日', () => {
    expect(shanghaiContractToday(new Date('2026-11-26T15:59:59Z'))).toEqual(new Date('2026-11-26'));
    expect(shanghaiContractToday(now)).toEqual(today);
  });

  it.each([
    ['2026-11-27', '已到期'],
    ['2026-11-28', '将到期'],
    ['2026-12-27', '将到期'],
    ['2026-12-28', '在租中'],
  ])('结束日 %s 投影为%s；今日为已到期，剩余 ≤30 天且不含今日为将到期', (end, displayStatus) => {
    const c = { ...contract, contractEnd: new Date(end) };
    expect(deriveContractDisplay(c, today)).toMatchObject({ tabStatus: '在租中', displayStatus });
    expect(contractAllowedActions(c, now)).toMatchObject({ ...unrestricted, extend: true, sublease: true });
  });

  it('未来开始日只对租客显示将搬入', () => {
    const c = { ...contract, contractStart: new Date('2026-11-28') };
    expect(deriveContractDisplay(c, today)).toMatchObject({ tabStatus: '在租中', displayStatus: '将搬入' });
    expect(contractAllowedActions(c, now)).toMatchObject(unrestricted);
    expect(deriveContractDisplay({ ...c, rentType: 'LANDLORD_PAYABLE' }, today)).toMatchObject({
      tabStatus: '合约中', displayStatus: '合约中',
    });
    expect(deriveContractDisplay({
      ...c, rentType: 'LANDLORD_PAYABLE', contractEnd: new Date('2026-12-27'),
    }, today).displayStatus).toBe('将到期');
  });

  it.each([
    ['DRAFT', 'PENDING_SIGN', '待签字', null],
    ['PENDING_BEFORE_AUDIT', 'PENDING_SIGN', '待签字', '租前审核中'],
    ['TO_BE_SIGNED', 'PENDING_SIGN', '待签字', null],
    ['PENDING_AFTER_AUDIT', 'SIGNED', '在租中', '租后审核中'],
    ['RECTIFYING', 'PENDING_SIGN', '待签字', '整改中'],
    ['RECTIFYING', 'SIGNED', '在租中', '整改中'],
    ['ACTIVE', 'SIGNED', '在租中', null],
    ['CHECKING_OUT', 'SIGNED', '在租中', '退房中'],
    ['SETTLED_CLOSED', 'SIGNED', '已退房', null],
    ['TERMINATED', 'SIGNED', '已退房', '已解约'],
  ])('旧合同 %s（%s）映射到%s，操作门沿用旧规则', (contractStatus, signStatus, tabStatus, displayBadge) => {
    const c = { ...contract, lifecycleVersion: 1, contractStatus, signStatus };
    expect(deriveContractDisplay(c, today)).toEqual({ tabStatus, displayStatus: tabStatus, displayBadge });
    expect(contractAllowedActions(c, now)).toMatchObject(contractStatus === 'ACTIVE' ? unrestricted : restricted);
    const landlord = { ...c, rentType: 'LANDLORD_PAYABLE' as const };
    expect(deriveContractDisplay(landlord, today).tabStatus).toBe(tabStatus === '在租中' ? '合约中' : tabStatus);
    expect(contractAllowedActions(landlord, now).exchange).toBe(false);
  });

  it.each(['DRAFT', 'PENDING_BEFORE_AUDIT', 'TO_BE_SIGNED'])('新合同 %s 可以退房、换房和续约', (contractStatus) => {
    expect(contractAllowedActions({ ...contract, contractStatus, signStatus: 'PENDING_SIGN' }, now))
      .toMatchObject({ ...unrestricted, sublease: false, extend: false });
  });

  it('旧退房中合同到期前留在在租中，到期日投影为已到期', () => {
    const old = { ...contract, lifecycleVersion: 1, contractStatus: 'CHECKING_OUT' };
    expect(deriveContractDisplay({ ...old, contractEnd: new Date('2026-11-28') }, today).displayStatus).toBe('在租中');
    expect(deriveContractDisplay({ ...old, contractEnd: today }, today).displayStatus).toBe('已到期');
  });

  it.each(['TENANT_RECEIVABLE', 'LANDLORD_PAYABLE'] as const)('新合同 %s 在退房审批期间关闭合同操作', (rentType) => {
    const pending = { ...contract, rentType, contractStatus: 'CHECKING_OUT' };
    expect(deriveContractDisplay(pending, today).displayBadge).toBe('退房中');
    expect(contractAllowedActions(pending, now)).toMatchObject({
      ...restricted, sign: false, sublease: false, extend: false,
    });
  });

  it('续约优先于结清，已结清或已被续约的新版合同关闭操作门', () => {
    const closed = { ...contract, contractStatus: 'SETTLED_CLOSED' };
    expect(contractAllowedActions(closed, now)).toMatchObject(restricted);
    const renewed = { ...closed, isRenewed: true };
    expect(deriveContractDisplay(renewed, today)).toMatchObject({
      tabStatus: '已被续约', displayStatus: '已被续约',
    });
    expect(contractAllowedActions(renewed, now)).toMatchObject(restricted);
    expect(contractAllowedActions({ ...contract, isRenewed: true }, now).renew).toBe(false);
  });

  it('回收房源覆盖列显示，互斥计数仍保留该合同原来的主 tab', () => {
    const deleted = { ...contract, contractEnd: today, housingDeletedAt: today };
    expect(deriveContractDisplay(deleted, today)).toMatchObject({
      tabStatus: '在租中', displayStatus: '房源已删除',
    });
    expect(summarizeContractStatuses([
      deleted,
      { ...contract, lifecycleVersion: 1, contractStatus: 'PENDING_AFTER_AUDIT', contractEnd: today },
      { ...contract, lifecycleVersion: 1, contractStatus: 'DRAFT', signStatus: 'PENDING_SIGN' },
      { ...contract, contractStatus: 'SETTLED_CLOSED', isRenewed: true },
      { ...contract, contractStatus: 'SETTLED_CLOSED' },
    ], today)).toMatchObject({
      allCount: 5, toBeSignCount: 1, activeCount: 2, renewedCount: 1, settledCount: 1, expiredCount: 1,
    });
  });

  it.each(['TENANT_RECEIVABLE', 'LANDLORD_PAYABLE'] as const)('新合同 %s 审核缺省关闭，显式开启才进入审核', (rentType) => {
    const prefix = rentType === 'TENANT_RECEIVABLE' ? 'tenants' : 'housing';
    const gates = { [prefix + 'Before']: true, [prefix + 'After']: true };
    expect(NEW_CONTRACT_LIFECYCLE_VERSION).toBe(2);
    expect(contractBeforeSigning(rentType, {})).toEqual({ contractStatus: 'TO_BE_SIGNED', beforeAuditStatus: 'NOT_REQUIRED' });
    expect(contractAfterSigning(rentType, undefined)).toEqual({ contractStatus: 'ACTIVE', afterAuditStatus: 'NOT_REQUIRED' });
    expect(contractBeforeSigning(rentType, gates)).toEqual({ contractStatus: 'PENDING_BEFORE_AUDIT', beforeAuditStatus: 'PENDING' });
    expect(contractAfterSigning(rentType, gates)).toEqual({ contractStatus: 'PENDING_AFTER_AUDIT', afterAuditStatus: 'PENDING' });
    expect(automaticallySignedContract(rentType, gates, now)).toMatchObject({
      contractStatus: 'PENDING_BEFORE_AUDIT', signStatus: 'PENDING_SIGN', signedAt: null,
    });
    expect(automaticallySignedContract(rentType, { [prefix + 'After']: true }, now)).toMatchObject({
      contractStatus: 'PENDING_AFTER_AUDIT', signStatus: 'SIGNED', signedAt: now,
    });
  });

  it('租前审核限制应收应支，租后超过三十天限制房租和转续租', () => {
    expect(contractAuditRestriction({ ...contract, contractStatus: 'PENDING_BEFORE_AUDIT' }, now, false)).toBeTruthy();
    const c = { ...contract, contractStatus: 'PENDING_AFTER_AUDIT', afterAuditStatus: 'PENDING', signedAt: new Date('2026-10-27T16:00:00Z') };
    expect(contractAllowedActions(c, now)).toMatchObject({ ...unrestricted, sublease: true });
    const late = new Date('2026-11-26T16:00:01Z');
    expect(contractAllowedActions(c, late)).toMatchObject({ checkout: true, exchange: true, renew: false, sublease: false });
    expect(contractAuditRestriction(c, late, true)).toBeTruthy();
    expect(contractAuditRestriction(c, late, false)).toBeNull();
    expect(contractAuditRestriction({ ...c, lifecycleVersion: 1 }, late, true)).toBeNull();
  });
});
