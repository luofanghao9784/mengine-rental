import { describe, expect, it } from 'vitest';
import {
  addOneYearToContractEnd,
  buildExtendFormFromContract,
  buildRenewFormFromContract,
} from './room-contract-renew-form';

const sampleContract = {
  id: 'c-1',
  contractEnd: '2026-06-30',
  rentPrice: '2800.00',
  depositMoney: '5600.00',
};

describe('room-contract-renew-form', () => {
  it('续约预填租金、押金等于当前合同', () => {
    const form = buildRenewFormFromContract(sampleContract);
    expect(form.newRentPrice).toBe('2800.00');
    expect(form.priceUnit).toBe('PER_MONTH');
    expect(form.newDepositMoney).toBe('5600.00');
    expect(form.newContractEnd).toBe('2027-06-30');
  });

  it('房源页续约沿用半月单价及其单位', () => {
    const form = buildRenewFormFromContract({ ...sampleContract, rentPrice: '1000.00', priceUnit: 'PER_HALF_MONTH' });
    expect([form.newRentPrice, form.priceUnit]).toEqual(['1000.00', 'PER_HALF_MONTH']);
  });

  it('延期预填租金等于当前合同', () => {
    const form = buildExtendFormFromContract(sampleContract);
    expect(form.extendRentPrice).toBe('2800.00');
    expect(form.newContractEnd).toBe('2027-06-30');
  });

  it('闰年 2-29 加一年得到有效日期', () => {
    expect(addOneYearToContractEnd('2028-02-29')).toBe('2029-02-28');
  });
});