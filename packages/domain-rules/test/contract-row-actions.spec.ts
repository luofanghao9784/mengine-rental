import { describe, expect, it } from 'vitest';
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
});
