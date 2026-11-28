import { describe, expect, it } from 'vitest';
import { contractAllowedActions, deriveContractDisplay, shanghaiContractToday } from '../src/contract-lifecycle';
import { resolveContractRowActions } from '../src/contract-row-actions';

const tenant = 'TENANT_RECEIVABLE' as const;
const landlord = 'LANDLORD_PAYABLE' as const;

function gate(
  lifecycleVersion: number,
  displayStatus: string,
  contractStatus: string,
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE' = tenant,
) {
  return resolveContractRowActions({ lifecycleVersion, displayStatus, contractStatus, rentType });
}

describe('租客合同行操作门', () => {
  it('旧数据待签字不开放退房、换房、续约', () => {
    const row = gate(1, '待签字', 'TO_BE_SIGNED');
    expect(row.sign).toBe(true);
    expect(row.view).toBe(true);
    expect(row.checkout).toBe(false);
    expect(row.exchange).toBe(false);
    expect(row.renew).toBe(false);
    expect(row.upload).toBe(false);
    expect(row.remove).toBe(false);
    expect(row.pendingCollection).toBe(false);
  });

  it('新数据待签字可以退房、换房、续约，主操作是签字而不是查看', () => {
    const row = gate(2, '待签字', 'TO_BE_SIGNED');
    expect(row.sign).toBe(true);
    expect(row.view).toBe(false);
    expect(row.checkout).toBe(true);
    expect(row.exchange).toBe(true);
    expect(row.renew).toBe(true);
    expect(row.upload).toBe(false);
    expect(row.remove).toBe(false);
  });

  it('新数据待签字的房东合同不出现换房', () => {
    const row = gate(2, '待签字', 'TO_BE_SIGNED', landlord);
    expect(row.exchange).toBe(false);
    expect(row.checkout).toBe(true);
    expect(row.renew).toBe(true);
  });

  it('显示态是待签字但库内不是待签字时，不给出必然失败的签字', () => {
    expect(gate(2, '待签字', 'DRAFT').sign).toBe(false);
    expect(gate(2, '待签字', 'DRAFT').checkout).toBe(true);
  });

  it('旧数据忽略显示态，履约中才退换续，已退房也不出现上传和删除', () => {
    const active = gate(1, '将搬入', 'ACTIVE');
    expect(active.checkout).toBe(true);
    expect(active.exchange).toBe(true);
    expect(active.renew).toBe(true);
    expect(active.view).toBe(true);
    expect(active.pendingCollection).toBe(false);

    const pending = gate(1, '在租中', 'PENDING_AFTER_AUDIT');
    expect(pending.checkout).toBe(true);
    expect(pending.exchange).toBe(false);
    expect(pending.renew).toBe(false);

    const settled = gate(1, '已退房', 'SETTLED_CLOSED');
    expect(settled.upload).toBe(false);
    expect(settled.remove).toBe(false);
    expect(settled.view).toBe(true);
    expect(settled.checkout).toBe(false);
  });

  it('新数据在租中和合约中是查看加退换续', () => {
    for (const displayStatus of ['在租中', '合约中']) {
      const row = gate(2, displayStatus, 'ACTIVE');
      expect(row.view).toBe(true);
      expect(row.sign).toBe(false);
      expect(row.checkout).toBe(true);
      expect(row.exchange).toBe(true);
      expect(row.renew).toBe(true);
      expect(row.pendingCollection).toBe(false);
    }
    expect(gate(2, '在租中', 'ACTIVE', landlord).exchange).toBe(false);
  });

  it('将搬入、将到期、已到期暂与在租中相同，并标待采集', () => {
    for (const displayStatus of ['将搬入', '将到期', '已到期']) {
      const row = gate(2, displayStatus, 'ACTIVE');
      expect(row.view).toBe(true);
      expect(row.checkout).toBe(true);
      expect(row.exchange).toBe(true);
      expect(row.renew).toBe(true);
      expect(row.pendingCollection).toBe(true);
    }
  });

  it('已被续约和房源已删除只留查看，并标待采集', () => {
    for (const displayStatus of ['已被续约', '房源已删除']) {
      const row = gate(2, displayStatus, 'ACTIVE');
      expect(row).toEqual({
        sign: false,
        view: true,
        checkout: false,
        exchange: false,
        renew: false,
        upload: false,
        remove: false,
        pendingCollection: true,
      });
    }
  });

  it('新数据已退房的主操作是上传，更多含删除', () => {
    const row = gate(2, '已退房', 'SETTLED_CLOSED');
    expect(row.upload).toBe(true);
    expect(row.remove).toBe(true);
    expect(row.view).toBe(false);
    expect(row.sign).toBe(false);
    expect(row.checkout).toBe(false);
    expect(row.pendingCollection).toBe(false);
  });

  it('退房中不给出退房和换房，租后审核超时不给出续约', () => {
    const now = new Date('2026-11-28T04:00:00Z');
    const checkingOut = resolveContractRowActions({
      lifecycleVersion: 2,
      rentType: tenant,
      contractStatus: 'CHECKING_OUT',
      displayStatus: '在租中',
      signStatus: 'SIGNED',
      now,
    });
    expect(checkingOut.checkout).toBe(false);
    expect(checkingOut.exchange).toBe(false);
    expect(checkingOut.renew).toBe(false);
    expect(checkingOut.view).toBe(true);

    const overdue = resolveContractRowActions({
      lifecycleVersion: 2,
      rentType: tenant,
      contractStatus: 'PENDING_AFTER_AUDIT',
      displayStatus: '在租中',
      signStatus: 'SIGNED',
      afterAuditStatus: 'PENDING',
      signedAt: new Date(now.getTime() - 31 * 86_400_000),
      now,
    });
    expect(overdue.checkout).toBe(true);
    expect(overdue.exchange).toBe(true);
    expect(overdue.renew).toBe(false);
  });

  it('旧数据每个状态都按原操作门，只有在租中可退换续', () => {
    const expected: Record<string, { sign: boolean; view: boolean; checkout: boolean; exchange: boolean; renew: boolean }> = {
      DRAFT: { sign: false, view: true, checkout: false, exchange: false, renew: false },
      PENDING_BEFORE_AUDIT: { sign: false, view: true, checkout: false, exchange: false, renew: false },
      TO_BE_SIGNED: { sign: true, view: true, checkout: false, exchange: false, renew: false },
      ACTIVE: { sign: false, view: true, checkout: true, exchange: true, renew: true },
      PENDING_AFTER_AUDIT: { sign: false, view: true, checkout: true, exchange: false, renew: false },
      CHECKING_OUT: { sign: false, view: true, checkout: false, exchange: false, renew: false },
      RECTIFYING: { sign: false, view: true, checkout: false, exchange: false, renew: false },
      SETTLED_CLOSED: { sign: false, view: true, checkout: false, exchange: false, renew: false },
      TERMINATED: { sign: false, view: true, checkout: false, exchange: false, renew: false },
    };
    for (const [contractStatus, want] of Object.entries(expected)) {
      for (const rentType of [tenant, landlord]) {
        const row = resolveContractRowActions({
          lifecycleVersion: 1,
          rentType,
          contractStatus,
          displayStatus: '在租中',
          signStatus: contractStatus === 'TO_BE_SIGNED' ? 'PENDING_SIGN' : 'SIGNED',
        });
        const label = `${contractStatus}/${rentType}`;
        expect(row.sign, label).toBe(want.sign);
        expect(row.view, label).toBe(want.view);
        expect(row.checkout, label).toBe(want.checkout);
        expect(row.exchange, label).toBe(want.exchange && rentType === tenant);
        expect(row.renew, label).toBe(want.renew);
        expect(row.upload, label).toBe(false);
        expect(row.remove, label).toBe(false);
        expect(row.pendingCollection, label).toBe(false);
      }
    }
  });

  it('新数据的退换续与接口操作门一致', () => {
    const now = new Date('2026-11-28T04:00:00Z');
    const today = shanghaiContractToday(now);
    const statuses = ['DRAFT', 'PENDING_BEFORE_AUDIT', 'TO_BE_SIGNED', 'ACTIVE', 'PENDING_AFTER_AUDIT', 'CHECKING_OUT', 'RECTIFYING', 'SETTLED_CLOSED', 'TERMINATED'];
    const signStatuses = ['PENDING_SIGN', 'SIGNED'];
    const audits = ['NOT_REQUIRED', 'PENDING', 'REJECTED'];
    const signedAts = [null, new Date(now.getTime() - 86_400_000), new Date(now.getTime() - 31 * 86_400_000)];
    const ranges = [
      { contractStart: new Date('2026-12-01T00:00:00Z'), contractEnd: new Date('2027-12-01T00:00:00Z') },
      { contractStart: new Date('2026-11-01T00:00:00Z'), contractEnd: new Date('2027-11-01T00:00:00Z') },
      { contractStart: new Date('2026-11-01T00:00:00Z'), contractEnd: new Date('2026-12-10T00:00:00Z') },
      { contractStart: new Date('2026-01-01T00:00:00Z'), contractEnd: new Date('2026-11-01T00:00:00Z') },
    ];
    const displayAllows = (displayStatus: string, isTenant: boolean) => {
      if (['待签字', '在租中', '合约中', '将搬入', '将到期', '已到期'].includes(displayStatus)) {
        return { checkout: true, exchange: isTenant, renew: true };
      }
      return { checkout: false, exchange: false, renew: false };
    };
    for (const contractStatus of statuses) {
      for (const signStatus of signStatuses) {
        for (const isRenewed of [false, true]) {
          for (const housingDeleted of [false, true]) {
            for (const beforeAuditStatus of audits) {
              for (const afterAuditStatus of audits) {
                for (const signedAt of signedAts) {
                  for (const range of ranges) {
                    for (const rentType of [tenant, landlord]) {
                      const state = {
                        lifecycleVersion: 2,
                        contractStatus,
                        signStatus,
                        rentType,
                        isRenewed,
                        isFrozen: false,
                        signedAt,
                        beforeAuditStatus,
                        afterAuditStatus,
                      };
                      const display = deriveContractDisplay({
                        ...state,
                        ...range,
                        housingDeletedAt: housingDeleted ? today : null,
                      }, today);
                      const allowed = contractAllowedActions(state, now);
                      const row = resolveContractRowActions({ ...state, displayStatus: display.displayStatus, now });
                      const shown = displayAllows(display.displayStatus, rentType === tenant);
                      const label = `${contractStatus}/${display.displayStatus}/${rentType}`;
                      expect(row.checkout, label).toBe(shown.checkout && allowed.checkout);
                      expect(row.exchange, label).toBe(shown.exchange && allowed.exchange);
                      expect(row.renew, label).toBe(shown.renew && allowed.renew);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  });
});
