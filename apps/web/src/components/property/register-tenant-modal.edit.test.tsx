// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '@/lib/api';
import { RegisterTenantModal, type RegisterTenantModalProps } from './register-tenant-modal';

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn() }));

const contractId = 'contract-test';
const contractPath = `/api/v1/contracts/${contractId}`;
const contractDetailQueryKey = ['tenant-edit-contract-detail', contractId];
const contractDetail = {
  id: contractId,
  roomId: 'room-test',
  businessType: 'JOINT',
  contractType: 'PAPER_ARCHIVE',
  contractNature: 'NEW_SIGN',
  counterpartyNameSnapshot: '测试-勿用 租客',
  contractStart: '2026-12-01',
  contractEnd: '2027-11-30',
  rentPrice: '1000.00',
  priceUnit: 'PER_HALF_MONTH',
  depositMoney: '1000.00',
  paymentMethodCode: '3',
  advanceType: 'FIXED',
  advanceDays: 0,
  fixedDay: 8,
  paymentTiming: { advanceType: 'FIXED', advanceDays: 0, fixedDay: 8 },
  giveDays: 7,
  escalationType: 0,
  otherDeposits: [{ costName: '测试-勿用 门禁卡押金', costMethod: 1, costMoney: '123.00' }],
  otherFees: [{ costName: '物管费', costMethod: 3, costMoney: '86.00' }],
  version: 1,
};
const orgTree = [{
  nodeType: 'CITY',
  id: 'city-test',
  label: '测试-勿用 城市',
  children: [{
    nodeType: 'STORE',
    id: 'store-test',
    label: '测试-勿用 门店',
    children: [
      { nodeType: 'MEMBER', id: 'member-1', label: '测试-勿用 协助甲' },
      { nodeType: 'MEMBER', id: 'member-2', label: '测试-勿用 协助乙' },
    ],
  }],
}];
const closeMessage = '租客信息还未保存，请确认是否关闭？';
const helperUpdateError = '完善模式(PERFECT)下协助人(helperMemberId)已锁定，不可修改';
const rentStages = [{
  payCount: 1, startDate: '2026-12-01', endDate: '2027-03-31', dueDate: '2026-12-08', stageAmount: '8000.00',
}];

function ok<T>(data: T) {
  return {
    success: true as const,
    data,
    meta: { requestId: 'test', timestamp: '2026-12-02T00:00:00.000Z' },
  };
}

function setNativeValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('修改／完善租客弹窗', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;
  const onClose = vi.fn(() => root.render(null));
  const onSuccess = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiRequest).mockReset();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value: vi.fn() },
      close: { configurable: true, value: vi.fn() },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    queryClient.setQueryData(['org-tree'], orgTree);
    queryClient.setQueryData(['dictionaries-tree'], []);
    queryClient.setQueryData(['contract-templates-tenant'], []);
    queryClient.setQueryData(contractDetailQueryKey, contractDetail);
  });

  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    container.remove();
    vi.unstubAllGlobals();
  });

  function renderModal(mode: 'edit' | 'perfect', overrides?: Record<string, unknown>) {
    if (overrides) queryClient.setQueryData(contractDetailQueryKey, { ...contractDetail, ...overrides });
    const props: RegisterTenantModalProps = { open: true, mode, contractId, onClose, onSuccess };
    act(() => root.render(
      <QueryClientProvider client={queryClient}>
        <RegisterTenantModal {...props} />
      </QueryClientProvider>,
    ));
  }

  function element<T extends Element>(selector: string, scope: ParentNode = container): T {
    const found = scope.querySelector<T>(selector);
    if (!found) throw new Error(`未找到控件：${selector}`);
    return found;
  }

  function button(label: string, scope: ParentNode = container) {
    const found = [...scope.querySelectorAll('button')].find((el) => el.textContent?.trim() === label);
    if (!found) throw new Error(`未找到按钮：${label}`);
    return found;
  }

  function select(label: string) {
    const group = [...container.querySelectorAll('label')].find((el) => el.textContent?.trim() === label)?.parentElement;
    if (!group) throw new Error(`未找到下拉：${label}`);
    return element<HTMLButtonElement>('button[role="combobox"]', group);
  }

  function selectSecondHelper(helper: HTMLButtonElement) {
    act(() => helper.click());
    const option = [...element('[role="listbox"]').querySelectorAll<HTMLButtonElement>('button[role="option"]')]
      .find((option) => option.textContent?.includes('测试-勿用 协助乙'));
    if (!option) throw new Error('未找到测试协助人员');
    act(() => option.click());
  }

  function input(placeholder: string) {
    return element<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
  }

  function fieldGroup(label: string) {
    const group = [...container.querySelectorAll('label')]
      .find((el) => el.textContent?.trim().endsWith(label))?.parentElement;
    if (!group) throw new Error(`未找到字段：${label}`);
    return group;
  }

  function rentInput() {
    return element<HTMLInputElement>('input', fieldGroup('出房价格'));
  }

  const threeMonths = {
    ...contractDetail,
    contractStart: '2026-11-30', contractEnd: '2027-02-27',
    contractExtrasJson: { limitYear: 0, limitMonth: 3, limitDay: 0 },
  };
  const start = () => element<HTMLInputElement>('input', fieldGroup('起租日期'));
  const end = () => element<HTMLInputElement>('input', fieldGroup('到期日期'));
  function termFields() {
    const group = button('3月').parentElement!.parentElement!.parentElement!;
    return [...group.querySelectorAll<HTMLInputElement>('input[type="number"]')];
  }
  function expectTerm(months: number, days: number, years = 0) {
    expect(termFields().map((el) => el.value)).toEqual([String(years), String(months), String(days)]);
  }
  function expectEndAndTerm(date: string, years: number, months: number, days: number) {
    expect(end().value).toBe(date);
    expectTerm(months, days, years);
  }
  async function save(body: Record<string, unknown>) {
    await act(async () => button('保存').click());
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith(`${contractPath}/tenant`, expect.objectContaining({
      method: 'PUT', body: { version: contractDetail.version, ...body },
    }));
  }

  it.each(['edit', 'perfect'] as const)('%s 保留月末三个月，保存后重开仍使用详情期限', async (mode) => {
    const change = mode === 'perfect' ? { internalRemark: '测试-勿用 月末完善' } : {};
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...threeMonths, ...change, version: 2 }));
    renderModal(mode, threeMonths);
    expectTerm(3, 0);
    expect(termFields().map((el) => el.disabled)).toEqual(Array(3).fill(mode === 'perfect'));
    if (change.internalRemark) {
      setNativeValue(element<HTMLTextAreaElement>('textarea', fieldGroup('用于内部查看）')), change.internalRemark);
    }
    await save({ mode: mode === 'edit' ? 'UPDATE' : 'PERFECT', ...change });
    expect(onClose).toHaveBeenCalledOnce();
    renderModal(mode);
    expectTerm(3, 0);
  });

  it.each(['直接改起日', '止日往返', '经起日联动恢复', '经房东对齐恢复'])('%s 后只提交新起日', async (path) => {
    if (path === '经房东对齐恢复') {
      queryClient.setQueryData(['room-sign-precheck', threeMonths.roomId], { landlordEndTime: threeMonths.contractEnd });
    }
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...threeMonths, contractStart: '2026-11-29', version: 2 }));
    renderModal('edit', threeMonths);
    if (path === '止日往返') {
      setNativeValue(end(), '2027-02-28');
      expectTerm(3, 1);
      setNativeValue(end(), threeMonths.contractEnd);
      expectTerm(3, 0);
    } else if (path === '经起日联动恢复') {
      setNativeValue(start(), '2026-11-29');
      expect(end().value).toBe(threeMonths.contractEnd);
      expectTerm(3, 0);
      setNativeValue(end(), '2027-02-26');
      expectTerm(2, 29);
      setNativeValue(start(), threeMonths.contractStart);
      expect(end().value).toBe(threeMonths.contractEnd);
      expectTerm(3, 0);
    } else if (path === '经房东对齐恢复') {
      setNativeValue(end(), '2027-02-26');
      expectTerm(2, 28);
      const checkbox = element<HTMLInputElement>('input[type="checkbox"]', fieldGroup('对齐房东到期日 (2027-02-27)'));
      act(() => checkbox.click());
      expect(checkbox.checked).toBe(true);
      expect(end().value).toBe(threeMonths.contractEnd);
      expectTerm(3, 0);
    }
    setNativeValue(start(), '2026-11-29');
    expect(end().value).toBe(threeMonths.contractEnd);
    expectTerm(3, 0);
    await save({ mode: 'UPDATE', leaseStarttime: '2026-11-29' });
  });

  it('原三个月不匹配新日期时，普通改起日保留用于正算的一个月', async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...threeMonths, contractEnd: '2026-12-29', version: 2 }));
    renderModal('edit', threeMonths);
    expectTerm(3, 0);
    setNativeValue(end(), '2026-12-29');
    expectTerm(1, 0);
    setNativeValue(start(), '2027-01-31');
    expect(end().value).toBe('2027-02-27');
    expectTerm(1, 0);
    setNativeValue(start(), threeMonths.contractStart);
    expect(end().value).toBe('2026-12-29');
    expectTerm(1, 0);
    await save({ mode: 'UPDATE', leaseEndtime: '2026-12-29' });
  });

  it('延期后的旧期限不作为快照', () => {
    renderModal('edit', { ...threeMonths, contractEnd: '2027-02-28' });
    expectTerm(3, 1);
    setNativeValue(end(), '2027-02-27');
    expectTerm(2, 29);
  });

  it('选 6月 后手改止日，普通改起日保留一个月；手填吻合时仍恢复 6月', async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ id: contractId, version: 2 }));
    renderModal('edit', threeMonths);
    act(() => button('6月').click());
    expectEndAndTerm('2027-05-29', 0, 6, 0);
    setNativeValue(end(), '2026-12-29');
    expectEndAndTerm('2026-12-29', 0, 1, 0);
    setNativeValue(start(), '2027-01-31');
    expectEndAndTerm('2027-02-27', 0, 1, 0);
    setNativeValue(end(), '2027-07-30');
    expectEndAndTerm('2027-07-30', 0, 6, 0);
    await save({ mode: 'UPDATE', leaseStarttime: '2027-01-31', leaseEndtime: '2027-07-30',
      selectedLeaseTerm: { limitYear: 0, limitMonth: 6, limitDay: 0 } });
  });

  it.each([
    ['R2-1', '2027-01-28', '2027-04-27', '3月', 3, '2027-04-27', '2027-02-27', '2027-01-29'],
    ['R2-2', '2026-11-30', '2027-02-27', '6月', 6, '2027-05-29', '2026-12-29', '2027-01-31'],
  ] as const)('%s 点预设再手填止日，起日往返后只提交手填止日', async (_label, from, to, preset, months, presetEnd, manualEnd, nextStart) => {
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ id: contractId, version: 2 }));
    renderModal('edit', { ...threeMonths, contractStart: from, contractEnd: to });
    expectEndAndTerm(to, 0, 3, 0);
    act(() => button(preset).click());
    expectEndAndTerm(presetEnd, 0, months, 0);
    setNativeValue(end(), manualEnd);
    expectEndAndTerm(manualEnd, 0, 1, 0);
    setNativeValue(start(), nextStart);
    expectEndAndTerm('2027-02-27', 0, 1, 0);
    setNativeValue(start(), from);
    expectEndAndTerm(manualEnd, 0, 1, 0);
    await save({ mode: 'UPDATE', leaseEndtime: manualEnd });
  });

  it('R2-3 一天合同先清天再填月，保存重开一个月', async () => {
    const oneMonth = { limitYear: 0, limitMonth: 1, limitDay: 0 };
    const contractStart = '2027-01-15';
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...contractDetail, contractStart, contractEnd: '2027-02-14',
      contractExtrasJson: oneMonth, version: 2 }));
    renderModal('edit', { contractStart, contractEnd: contractStart, contractExtrasJson: { limitYear: 0, limitMonth: 0, limitDay: 1 } });
    expectEndAndTerm(contractStart, 0, 0, 1);
    setNativeValue(termFields()[2], '0');
    expectEndAndTerm(contractStart, 0, 0, 0);
    setNativeValue(termFields()[1], '1');
    expectEndAndTerm('2027-02-14', 0, 1, 0);
    await save({ mode: 'UPDATE', leaseStarttime: contractStart, leaseEndtime: '2027-02-14', selectedLeaseTerm: oneMonth });
    renderModal('edit');
    expectEndAndTerm('2027-02-14', 0, 1, 0);
  });

  it.each(['原样保存', '再改起日'] as const)('R2-4 两端往返恢复已存期限：%s', async (action) => {
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ id: contractId, version: 2 }));
    renderModal('edit', { ...threeMonths, contractStart: '2026-11-29', contractExtrasJson: { limitYear: 0, limitMonth: 2, limitDay: 30 } });
    expectEndAndTerm('2027-02-27', 0, 2, 30);
    setNativeValue(start(), '2026-11-28');
    expectEndAndTerm('2027-02-26', 0, 2, 30);
    setNativeValue(end(), '2027-02-27');
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    setNativeValue(start(), '2026-11-29');
    expectEndAndTerm('2027-02-27', 0, 2, 30);
    if (action === '原样保存') {
      await save({ mode: 'UPDATE' });
    } else {
      setNativeValue(start(), '2026-11-30');
      expectEndAndTerm('2027-02-28', 0, 2, 30);
      await save({ mode: 'UPDATE', leaseStarttime: '2026-11-30', leaseEndtime: '2027-02-28' });
    }
  });

  it('#360 只手填止日再改起日，提交界面保留的一个月', async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ id: contractId, version: 2 }));
    renderModal('edit', { ...threeMonths, contractStart: '2027-01-28', contractEnd: '2027-04-27' });
    setNativeValue(end(), '2027-02-27');
    setNativeValue(start(), '2027-01-29');
    expectEndAndTerm('2027-02-27', 0, 1, 0);
    await save({ mode: 'UPDATE', leaseStarttime: '2027-01-29', leaseEndtime: '2027-02-27',
      selectedLeaseTerm: { limitYear: 0, limitMonth: 1, limitDay: 0 } });
  });

  it.each([
    ['2027-01-28', {}],
    ['2027-01-29', { selectedLeaseTerm: { limitYear: 0, limitMonth: 1, limitDay: 0 } }],
  ] as const)('SKU-222 取消同止日对齐后改起日到 %s，PUT 不改短合同', async (date, selection) => {
    queryClient.setQueryData(['room-sign-precheck', contractDetail.roomId], { landlordEndTime: '2027-02-27' });
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ id: contractId, version: 2 }));
    renderModal('edit', {
      contractStart: '2027-01-27', contractEnd: '2027-02-25',
      contractExtrasJson: { limitYear: 0, limitMonth: 0, limitDay: 30 },
    });
    setNativeValue(start(), '2027-01-28');
    setNativeValue(end(), '2027-02-27');
    setNativeValue(start(), '2027-01-31');
    expectEndAndTerm('2027-02-27', 0, 1, 0);
    const align = element<HTMLInputElement>('input[type="checkbox"]', fieldGroup('对齐房东到期日 (2027-02-27)'));
    act(() => align.click());
    expect(align.checked).toBe(true);
    expectEndAndTerm('2027-02-27', 0, 1, 0);
    act(() => align.click());
    expect(align.checked).toBe(false);
    expectEndAndTerm('2027-02-27', 0, 1, 0);
    setNativeValue(start(), date);
    expectEndAndTerm('2027-02-27', 0, 1, 0);
    await save({ mode: 'UPDATE', leaseStarttime: date, leaseEndtime: '2027-02-27', ...selection });
  });

  it('先改起日，再手改止日往返，恢复原起日后 PUT 只有模式和版本', async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...threeMonths, version: 2 }));
    renderModal('edit', threeMonths);
    setNativeValue(start(), '2026-11-29');
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    setNativeValue(end(), '2027-02-28');
    expectEndAndTerm('2027-02-28', 0, 3, 1);
    setNativeValue(end(), '2027-02-27');
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    setNativeValue(start(), threeMonths.contractStart);
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    await save({ mode: 'UPDATE' });
  });

  it('先改起日，手填止日再对齐；取消对齐后 11-28 的三个月仍到 02-27', async () => {
    queryClient.setQueryData(['room-sign-precheck', threeMonths.roomId], { landlordEndTime: threeMonths.contractEnd });
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...threeMonths, contractStart: '2026-11-28', version: 2 }));
    renderModal('edit', threeMonths);
    setNativeValue(start(), '2026-11-29');
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    setNativeValue(end(), '2027-02-26');
    expectEndAndTerm('2027-02-26', 0, 2, 29);
    const align = element<HTMLInputElement>('input[type="checkbox"]', fieldGroup('对齐房东到期日 (2027-02-27)'));
    act(() => align.click());
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    act(() => align.click());
    expect(align.checked).toBe(false);
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    setNativeValue(start(), '2026-11-28');
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    await save({ mode: 'UPDATE', leaseStarttime: '2026-11-28' });
  });

  it('点 3月 后停在 11-29 保存，重开按三个月调到 11-30', async () => {
    const saved = { ...threeMonths, contractStart: '2026-11-29', version: 2 };
    vi.mocked(apiRequest).mockResolvedValueOnce(ok(saved)).mockResolvedValueOnce(ok({ ...threeMonths, version: 3 }));
    renderModal('edit', { contractStart: '2026-11-28', contractEnd: '2027-02-26',
      contractExtrasJson: { limitYear: 0, limitMonth: 2, limitDay: 30 } });
    expectEndAndTerm('2027-02-26', 0, 2, 30);
    act(() => button('3月').click());
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    setNativeValue(start(), '2026-11-29');
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    await save({ mode: 'UPDATE', leaseStarttime: '2026-11-29', leaseEndtime: '2027-02-27',
      selectedLeaseTerm: threeMonths.contractExtrasJson });
    vi.mocked(apiRequest).mockClear();
    renderModal('edit');
    expect(start().value).toBe('2026-11-29');
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    setNativeValue(start(), '2026-11-30');
    expectEndAndTerm('2027-02-27', 0, 3, 0);
    await save({ mode: 'UPDATE', version: 2, leaseStarttime: '2026-11-30' });
  });

  it.each([
    ['3月', 0, 3, 0, '2027-02-27', '2027-02-27'],
    ['6月', 0, 6, 0, '2027-05-27', '2027-05-28'],
    ['1年', 1, 0, 0, '2027-11-27', '2027-11-28'],
    ['2年', 2, 0, 0, '2028-11-27', '2028-11-28'],
    ['输入年', 1, 1, 0, '2027-12-27', '2027-12-28'],
    ['输入月', 0, 3, 0, '2027-02-27', '2027-02-27'],
    ['输入天', 0, 1, 31, '2027-01-27', '2027-01-28'],
  ] as const)('%s：改起日后手填和对齐分别恢复选择，再改回起日', async (choice, years, months, days, firstEnd, nextEnd) => {
    queryClient.setQueryData(['room-sign-precheck', threeMonths.roomId], { landlordEndTime: nextEnd });
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ id: contractId, version: 2 }));
    renderModal('edit', { contractStart: '2026-11-28', contractEnd: '2026-12-27',
      contractExtrasJson: { limitYear: 0, limitMonth: 1, limitDay: 0 } });
    expectEndAndTerm('2026-12-27', 0, 1, 0);
    if (choice === '输入年') setNativeValue(termFields()[0], String(years));
    else if (choice === '输入月') setNativeValue(termFields()[1], String(months));
    else if (choice === '输入天') setNativeValue(termFields()[2], String(days));
    else act(() => button(choice).click());
    expectEndAndTerm(firstEnd, years, months, days);
    setNativeValue(start(), '2026-11-29');
    expectEndAndTerm(nextEnd, years, months, days);
    setNativeValue(end(), '2026-12-28');
    expectEndAndTerm('2026-12-28', 0, 1, 0);
    setNativeValue(end(), nextEnd);
    expectEndAndTerm(nextEnd, years, months, days);
    setNativeValue(end(), '2026-12-05');
    expectEndAndTerm('2026-12-05', 0, 0, 7);
    const align = element<HTMLInputElement>('input[type="checkbox"]', fieldGroup(`对齐房东到期日 (${nextEnd})`));
    act(() => align.click());
    expectEndAndTerm(nextEnd, years, months, days);
    act(() => align.click());
    expectEndAndTerm(nextEnd, years, months, days);
    setNativeValue(start(), '2026-11-28');
    expectEndAndTerm(firstEnd, years, months, days);
    await save({ mode: 'UPDATE', leaseStarttime: '2026-11-28', leaseEndtime: firstEnd,
      selectedLeaseTerm: { limitYear: years, limitMonth: months, limitDay: days } });
  });

  it.each(['3月', '输入月和天', '手填止日'])('%s 后连续改起日，保存三个月的止日 02-27', async (choice) => {
    const registered = {
      contractStart: '2026-11-28', contractEnd: '2027-02-26',
      contractExtrasJson: { limitYear: 0, limitMonth: 2, limitDay: 30 },
    };
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ id: contractId, version: 2 }));
    renderModal('edit', registered);
    expect(start().value).toBe(registered.contractStart);
    expect(end().value).toBe(registered.contractEnd);
    expectTerm(2, 30);
    if (choice === '3月') {
      act(() => button('3月').click());
    } else if (choice === '输入月和天') {
      setNativeValue(termFields()[1], '3');
      setNativeValue(termFields()[2], '0');
    } else {
      setNativeValue(end(), '2027-02-27');
    }
    expect(end().value).toBe('2027-02-27');
    expectTerm(3, 0);
    for (const nextStart of ['2026-11-29', '2026-11-30']) {
      setNativeValue(start(), nextStart);
      expect(end().value).toBe('2027-02-27');
      expectTerm(3, 0);
    }
    await save({ mode: 'UPDATE', leaseStarttime: '2026-11-30', leaseEndtime: '2027-02-27',
      selectedLeaseTerm: threeMonths.contractExtrasJson });
  });

  it.each([
    { choice: '6月', from: '2026-08-28', to: '2027-02-26', oldYears: 0, oldMonths: 5, oldDays: 30,
      years: 0, months: 6, selectedEnd: '2027-02-27', collision: '2026-08-29', commonEnd: '2027-02-27', last: '2026-08-30', lastEnd: '2027-02-27' },
    { choice: '1年', from: '2026-03-30', to: '2027-03-28', oldYears: 0, oldMonths: 11, oldDays: 29,
      years: 1, months: 0, selectedEnd: '2027-03-29', collision: '2026-03-29', commonEnd: '2027-03-28', last: '2026-03-31', lastEnd: '2027-03-30' },
    { choice: '2年', from: '2025-03-30', to: '2027-03-28', oldYears: 1, oldMonths: 11, oldDays: 29,
      years: 2, months: 0, selectedEnd: '2027-03-29', collision: '2025-03-29', commonEnd: '2027-03-28', last: '2025-03-31', lastEnd: '2027-03-30' },
    { choice: '输入年', from: '2026-03-30', to: '2027-03-28', oldYears: 0, oldMonths: 11, oldDays: 29,
      years: 1, months: 0, selectedEnd: '2027-03-29', collision: '2026-03-29', commonEnd: '2027-03-28', last: '2026-03-31', lastEnd: '2027-03-30' },
  ])('$choice 后遇到同止日的旧期限，下一次改起日仍按新三格计算', async (c) => {
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ id: contractId, version: 2 }));
    renderModal('edit', {
      contractStart: c.from, contractEnd: c.to,
      contractExtrasJson: { limitYear: c.oldYears, limitMonth: c.oldMonths, limitDay: c.oldDays },
    });
    expectTerm(c.oldMonths, c.oldDays, c.oldYears);
    if (c.choice === '输入年') {
      setNativeValue(termFields()[1], '0');
      setNativeValue(termFields()[2], '0');
      setNativeValue(termFields()[0], '1');
    } else {
      act(() => button(c.choice).click());
    }
    expect(end().value).toBe(c.selectedEnd);
    expectTerm(c.months, 0, c.years);
    setNativeValue(start(), c.collision);
    expect(end().value).toBe(c.commonEnd);
    expectTerm(c.months, 0, c.years);
    setNativeValue(start(), c.last);
    expect(end().value).toBe(c.lastEnd);
    expectTerm(c.months, 0, c.years);
    await save({ mode: 'UPDATE', leaseStarttime: c.last, leaseEndtime: c.lastEnd,
      selectedLeaseTerm: { limitYear: c.years, limitMonth: c.months, limitDay: 0 } });
  });

  it.each(['手填止日', '房东对齐'])('改选期限后%s回到原日期，恢复刚选的三个月', async (path) => {
    queryClient.setQueryData(['room-sign-precheck', threeMonths.roomId], { landlordEndTime: threeMonths.contractEnd });
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ id: contractId, version: 2 }));
    renderModal('edit', { ...threeMonths, contractExtrasJson: { limitYear: 0, limitMonth: 2, limitDay: 29 } });
    expectTerm(2, 29);
    act(() => button('3月').click());
    expectTerm(3, 0);
    setNativeValue(end(), '2027-02-26');
    expectTerm(2, 28);
    if (path === '手填止日') {
      setNativeValue(end(), threeMonths.contractEnd);
    } else {
      const align = element<HTMLInputElement>('input[type="checkbox"]', fieldGroup('对齐房东到期日 (2027-02-27)'));
      act(() => align.click());
    }
    expect(end().value).toBe(threeMonths.contractEnd);
    expectTerm(3, 0);
    setNativeValue(start(), '2026-11-29');
    expect(end().value).toBe(threeMonths.contractEnd);
    expectTerm(3, 0);
    await save({ mode: 'UPDATE', leaseStarttime: '2026-11-29', leaseEndtime: threeMonths.contractEnd,
      selectedLeaseTerm: threeMonths.contractExtrasJson });
  });

  it('只选同止日期限不提交；另手填其他止日时只提交新止日', async () => {
    vi.mocked(apiRequest).mockResolvedValue(ok({ id: contractId, version: 2 }));
    const original = { ...threeMonths, contractExtrasJson: { limitYear: 0, limitMonth: 2, limitDay: 29 } };
    renderModal('edit', original);
    act(() => button('3月').click());
    expectTerm(3, 0);
    expect(end().value).toBe(threeMonths.contractEnd);
    await save({ mode: 'UPDATE' });

    vi.mocked(apiRequest).mockClear();
    renderModal('edit', original);
    act(() => button('3月').click());
    setNativeValue(end(), '2026-12-29');
    expectTerm(1, 0);
    await save({ mode: 'UPDATE', leaseEndtime: '2026-12-29' });
  });

  it('缺失期限时按夹到月末的整月锚点反推', () => {
    renderModal('edit', { contractStart: '2027-01-31', contractEnd: '2027-03-01' });
    expectTerm(1, 2);
  });

  it.each([
    ['缺失', { contractEnd: '' }, ''],
    ['无效日', { contractEnd: '2027-02-30' }, ''],
    ['无权', { _fieldPermissions: { viewLeaseEndtime: false } }, '无权查看'],
    ['掩码', { contractEnd: '***' }, '无权查看'],
  ] as const)('原止日%s，只提交可用的起日', async (_label, detail, display) => {
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...threeMonths, ...detail, contractStart: '2026-11-29', version: 2 }));
    renderModal('edit', { ...threeMonths, ...detail });
    setNativeValue(start(), '2026-11-29');
    expect(end().value).toBe(display);
    expect(end().disabled).toBe(true);
    expectTerm(0, 0);
    expect(termFields().every((el) => el.disabled)).toBe(true);
    await save({ mode: 'UPDATE', leaseStarttime: '2026-11-29' });
  });

  it('原起日受限，手改可见止日不联动', async () => {
    const detail = { ...threeMonths, _coreRestrictedFields: { startDate: true } };
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...detail, contractEnd: '2027-02-28', version: 2 }));
    renderModal('edit', detail);
    setNativeValue(end(), '2027-02-28');
    expect(start().value).toBe('无权查看');
    expectTerm(0, 0);
    await save({ mode: 'UPDATE', leaseEndtime: '2027-02-28' });
  });

  function billingSelect(currentLabel: string) {
    const control = [...container.querySelectorAll<HTMLButtonElement>('button[role="combobox"]')]
      .find((el) => el.textContent?.trim() === currentLabel);
    if (!control) throw new Error(`未找到计费条件：${currentLabel}`);
    return control;
  }

  function expectNoBillPreview() {
    expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).not.toContain('/api/v1/contracts/preview-bills');
    expect(container.querySelector('[role="dialog"][aria-label="生成账单"]')).toBeNull();
  }

  function confirmCard() {
    const heading = element<HTMLHeadingElement>('h3');
    expect(heading.textContent).toBe('系统提示');
    const card = heading.parentElement;
    if (!card) throw new Error('未找到关闭提示');
    expect(element('p', card).textContent).toBe(closeMessage);
    expect(card.textContent).not.toContain('关闭后，本次填写的租客登记信息将丢失。');
    return card;
  }

  it('修改租客未改值点取消仍提示；弹层取消或 × 返回表单，确认才关闭', () => {
    renderModal('edit');
    expect(element('h2').textContent).toBe('修改租客');
    const cancel = button('取消');
    const close = element<HTMLButtonElement>('button[aria-label="关闭表单"]');
    cancel.focus();
    act(() => cancel.click());
    const prompt = confirmCard();
    expect([...prompt.querySelectorAll('button:not([aria-label])')].map((el) => el.textContent)).toEqual(['取消', '确认']);
    act(() => button('取消', prompt).click());
    expect(container.textContent).not.toContain(closeMessage);
    expect(document.activeElement).toBe(cancel);

    act(() => close.click());
    act(() => element<HTMLButtonElement>('button[aria-label="关闭确认提示"]', confirmCard()).click());
    expect(container.textContent).not.toContain(closeMessage);
    expect(onClose).not.toHaveBeenCalled();

    act(() => close.click());
    act(() => button('确认', confirmCard()).click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(container.querySelector('dialog')).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('完善租客未改值点表单右上 × 直接关闭', () => {
    renderModal('perfect');
    expect(element('h2').textContent).toBe('完善租客');
    act(() => element<HTMLButtonElement>('button[aria-label="关闭表单"]').click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(container.querySelector('dialog')).toBeNull();
    expect(container.textContent).not.toContain(closeMessage);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it.each(['edit', 'perfect'] as const)('%s 对齐常规占位、备注长度和副标题', (mode) => {
    renderModal(mode);
    for (const placeholder of [
      '请输入姓名', '请输入证件号', '请输入11位手机号', '请输入其他电话',
      '租客证件上的地址', '请输入收款姓名', '请输入银行账号',
    ]) expect(input(placeholder).placeholder).toBe(placeholder);

    for (const label of ['出房业务员', '出房协助人员', '客源渠道']) {
      expect(select(label).textContent).toBe('请选择');
    }
    expect(select('退费开户行').textContent).toBe('请输入银行名称');
    const remarks = [...container.querySelectorAll<HTMLTextAreaElement>('textarea[placeholder="限制1000字以内"]')];
    expect(remarks).toHaveLength(2);
    for (const remark of remarks) {
      expect(remark.maxLength).toBe(1000);
      expect(remark.disabled).toBe(false);
      expect(remark.readOnly).toBe(false);
    }
    expect(remarks[0].parentElement?.textContent).toContain('对当前租约的补充，可添加到合同中展示');
    expect(remarks[1].parentElement?.textContent).toContain('对当前租约的备注信息，一般不对外展示，用于内部查看');
  });

  it('完善租客锁定约定字段和添加按钮', () => {
    renderModal('perfect', { contractStart: '', contractEnd: '', rentPrice: '', depositMoney: '' });
    for (const label of [
      '个人承租', '企业承租', '+ 添加其他押金', '添加租客其他付费项目', '添加租客其他信息项目',
    ]) expect(button(label).disabled, label).toBe(true);
    for (const label of ['合同类型', '证件类型', '出房业务员']) expect(select(label).disabled, label).toBe(true);
    for (const placeholder of ['请输入姓名', '请输入证件号', '请输入11位手机号', '租客证件上的地址', '请输入收款姓名']) {
      expect(input(placeholder).disabled, placeholder).toBe(true);
    }

    const leaseSection = [...container.querySelectorAll('section')]
      .find((section) => section.querySelector('h4')?.textContent === '租期、租金与缴费约定');
    const leaseControls = [...(leaseSection?.querySelectorAll('input, button') ?? [])];
    expect(leaseControls).toHaveLength(21);
    for (const control of leaseControls) expect(control.matches(':disabled')).toBe(true);

    for (const placeholder of ['请输入其他电话', '请输入银行账号']) {
      expect(input(placeholder).disabled).toBe(false);
      expect(input(placeholder).readOnly).toBe(false);
    }
    expect(select('客源渠道').disabled).toBe(false);
    expect(select('退费开户行').disabled).toBe(false);
  });

  it.each(['edit', 'perfect'] as const)('%s 回填半月单价、季付和已有费用，直接保存且不写回未改动的条款', async (mode) => {
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...contractDetail, version: 2 }));
    renderModal(mode);

    expect(rentInput().value).toBe('1000.00');
    expect(rentInput().disabled).toBe(mode === 'perfect');
    expect(billingSelect('元/半月').disabled).toBe(mode === 'perfect');
    expect(billingSelect('季付').disabled).toBe(true);
    expect(element<HTMLInputElement>('input[value="8"]').value).toBe('8');
    expect(element<HTMLInputElement>('input[value="7"]').value).toBe('7');
    expect(element<HTMLInputElement>('input[value="测试-勿用 门禁卡押金"]').disabled).toBe(true);
    expect(element<HTMLInputElement>('input[value="123.00"]').value).toBe('123.00');
    expect(billingSelect('每期随租金周期收取').disabled).toBe(true);
    expect(element<HTMLInputElement>('input[value="86.00"]').value).toBe('86.00');
    expect([...element('footer').querySelectorAll('button')].map((el) => el.textContent?.trim()))
      .toEqual(['取消', '保存']);

    await act(async () => button('保存').click());
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith(`${contractPath}/tenant`, expect.objectContaining({
      method: 'PUT',
      body: { mode: mode === 'edit' ? 'UPDATE' : 'PERFECT', version: 1 },
    }));
    expectNoBillPreview();
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    { changed: '仅金额', newPrice: '1250', newUnit: null, savedPrice: '1250.00', savedUnit: 'PER_HALF_MONTH' },
    { changed: '仅单位', newPrice: null, newUnit: '元/天', savedPrice: '1000.00', savedUnit: 'PER_DAY' },
  ])('修改租客改$changed时，金额和单位一起保存', async ({ newPrice, newUnit, savedPrice, savedUnit }) => {
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...contractDetail, rentPrice: savedPrice, priceUnit: savedUnit, version: 2 }));
    renderModal('edit');
    if (newPrice) setNativeValue(rentInput(), newPrice);
    if (newUnit) {
      act(() => billingSelect('元/半月').click());
      const option = [...document.querySelectorAll<HTMLButtonElement>('button[role="option"]')]
        .find((el) => el.textContent?.trim() === newUnit);
      if (!option) throw new Error(`未找到价格单位：${newUnit}`);
      act(() => option.click());
    }

    await act(async () => button('保存').click());
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith(`${contractPath}/tenant`, expect.objectContaining({
      method: 'PUT',
      body: { mode: 'UPDATE', version: 1, leasePrice: savedPrice, priceUnit: savedUnit },
    }));
    expectNoBillPreview();
    renderModal('edit');
    expect(rentInput().value).toBe(savedPrice);
    expect(billingSelect(newUnit ?? '元/半月').disabled).toBe(false);
  });

  it.each(['edit', 'perfect'] as const)('%s 回显不规则分期账期和不规则递增，不提交这些只读条款', async (mode) => {
    const detail = {
      ...contractDetail,
      paymentMethodCode: '-1',
      escalationType: 3,
      rentStages,
      irregularPaymentStages: rentStages,
      irregularIncreaseList: [{ startDate: '2027-04-01', endDate: '2027-11-30', amount: '100.00' }],
    };
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...detail, version: 2 }));
    renderModal(mode, detail);
    expect(billingSelect('不规则缴费').disabled).toBe(true);
    expect(billingSelect('不规则递增').disabled).toBe(true);
    expect([...container.querySelectorAll<HTMLInputElement>('fieldset input')].map((field) => field.value))
      .toEqual(['2026-12-01', '2027-03-31', '2026-12-08', '8000.00', '2027-04-01', '2027-11-30', '100.00']);
    expect([...container.querySelectorAll('fieldset input')].every((field) => field.matches(':disabled'))).toBe(true);

    await act(async () => button('保存').click());
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith(`${contractPath}/tenant`, expect.objectContaining({
      method: 'PUT',
      body: { mode: mode === 'edit' ? 'UPDATE' : 'PERFECT', version: 1 },
    }));
    expectNoBillPreview();
  });

  it.each(['edit', 'perfect'] as const)('%s 租金和押金可见时不回显受保护的计费条款', (mode) => {
    renderModal(mode, {
      depositMoney: '1500.00',
      paymentMethodCode: null,
      paymentTiming: null,
      rentStages,
      irregularPaymentStages: null,
      escalationType: null,
      annualEscalationPct: 5,
      legacyAnnualEscalationPct: null,
      escalationValues: [],
      irregularIncreaseList: [],
      otherFees: [],
      _fieldPermissions: { viewLeasePrice: true, viewTenantsDepositMoney: true, viewPayInfo: true },
    });

    expect(rentInput().value).toBe('1000.00');
    expect(element<HTMLInputElement>('input[value="1500.00"]').value).toBe('1500.00');
    expect(element<HTMLInputElement>('input[value="123.00"]').value).toBe('123.00');
    expect(select('租金递增约定').textContent).toBe('—');
    expect(select('收租日规则').textContent).toBe('—');
    for (const label of ['季付', '不规则缴费', '按比例递增', '按金额递增', '不规则递增', '每年递增', '物管费', '每期随租金周期收取']) {
      expect(container.textContent).not.toContain(label);
    }
    for (const value of ['8', '8000.00', '2027-03-31', '2026-12-08', '86.00']) {
      expect(container.querySelector(`input[value="${value}"]`)).toBeNull();
    }
  });

  it.each(['edit', 'perfect'] as const)('%s 可看不规则缴费方式时也不会回退到无权查看的旧账期', (mode) => {
    renderModal(mode, { paymentMethodCode: '-1', rentStages, irregularPaymentStages: null });
    expect(billingSelect('不规则缴费').disabled).toBe(true);
    expect(container.textContent).not.toContain('自定义不规则分期收款计划');
    expect(container.querySelector('input[value="8000.00"]')).toBeNull();
  });

  it.each(['edit', 'perfect'] as const)('%s 从裁剪后的字段读取有权查看的旧式年递增', (mode) => {
    renderModal(mode, { legacyAnnualEscalationPct: 5 });
    expect(billingSelect('每年递增 5%').disabled).toBe(true);
  });

  it('合同缺少价格单位和付款方式时不回退到登记默认值', async () => {
    const detail = { ...contractDetail, priceUnit: null, paymentMethodCode: null, giveDays: 0, freeRentDays: 9 };
    renderModal('edit', detail);
    expect(rentInput().value).toBe('1000.00');
    expect(rentInput().disabled).toBe(true);
    expect(element<HTMLInputElement>('input[value="9"]').value).toBe('9');
    const selections = [...container.querySelectorAll('button[role="combobox"]')].map((el) => el.textContent);
    expect(selections).not.toContain('元/月');
    expect(selections).not.toContain('月付');

    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...detail, version: 2 }));
    await act(async () => button('保存').click());
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith(`${contractPath}/tenant`, expect.objectContaining({
      method: 'PUT', body: { mode: 'UPDATE', version: 1 },
    }));
    expectNoBillPreview();
  });

  it.each(['edit', 'perfect'] as const)('%s 出房价格不可见时不回显日租单位或登记默认单位', (mode) => {
    renderModal(mode, { priceUnit: 'PER_DAY' });
    expect(billingSelect('元/天').disabled).toBe(mode === 'perfect');

    for (const priceUnit of ['PER_DAY', null]) {
      renderModal(mode, { rentPrice: null, priceUnit, _fieldPermissions: { viewLeasePrice: true } });

      const unit = element<HTMLButtonElement>('button[role="combobox"]', fieldGroup('出房价格'));
      expect(rentInput().value).toBe('无权查看');
      expect(unit.disabled).toBe(true);
      expect(unit.textContent?.trim()).toBe('—');
    }
  });

  it.each(['edit', 'perfect'] as const)('%s 续约免租天数遵循详情裁剪，即使跨业务汇总可见', (mode) => {
    const renewal = {
      businessType: 'WHOLE',
      contractNature: 'RENEWAL',
      _fieldPermissions: { viewGiveDays: true },
    };
    renderModal(mode, { ...renewal, giveDays: 0, freeRentDays: 9 });
    expect(element<HTMLInputElement>('input', fieldGroup('赠送免租天数 (天)')).value).toBe('9');

    renderModal(mode, { ...renewal, giveDays: '***', freeRentDays: '***' });
    const days = element<HTMLInputElement>('input', fieldGroup('赠送免租天数 (天)'));
    expect(days.value).toBe('无权查看');
    expect(days.disabled).toBe(true);
  });

  it('完善租客可更换已有协助人员，以 PERFECT 提交并在表单显示拒绝原因', async () => {
    vi.mocked(apiRequest).mockRejectedValueOnce(new Error(helperUpdateError));
    renderModal('perfect', { helperMemberId: 'member-1' });

    const helper = select('出房协助人员');
    expect(helper.disabled).toBe(false);
    expect(helper.textContent).toContain('测试-勿用 协助甲');
    selectSecondHelper(helper);
    expect(helper.textContent).toContain('测试-勿用 协助乙');

    await act(async () => button('保存').click());
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith(`${contractPath}/tenant`, expect.objectContaining({
      method: 'PUT',
      body: { mode: 'PERFECT', version: 1, helperMemberId: 'member-2' },
    }));
    expectNoBillPreview();
    expect(element('dialog').textContent).toContain(helperUpdateError);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('完善租客清空已有协助人员时以 PERFECT 提交 null，并在表单显示拒绝原因', async () => {
    vi.mocked(apiRequest).mockRejectedValueOnce(new Error(helperUpdateError));
    renderModal('perfect', { rentPrice: null, helperMemberId: 'member-1' });

    const helper = select('出房协助人员');
    const clear = element<HTMLButtonElement>('button[aria-label="清空选择"]', helper.parentElement ?? container);
    act(() => clear.click());
    expect(helper.textContent).toBe('请选择');

    expect(rentInput().value).toBe('无权查看');
    await act(async () => button('保存').click());
    expect(apiRequest).toHaveBeenCalledOnce();
    expect(apiRequest).toHaveBeenCalledWith(`${contractPath}/tenant`, expect.objectContaining({
      method: 'PUT',
      body: { mode: 'PERFECT', version: 1, helperMemberId: null },
    }));
    expectNoBillPreview();
    expect(element('dialog').textContent).toContain(helperUpdateError);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    { reason: '没有查看权限', detail: { _fieldPermissions: { viewTenantsHelperName: false } } },
    { reason: '姓名已脱敏', detail: { helperName: '***' } },
  ])('完善租客协助人员受限时不可改：$reason', ({ detail }) => {
    renderModal('perfect', { helperMemberId: 'member-1', ...detail });

    const helper = select('出房协助人员');
    expect(helper.disabled).toBe(true);
    expect(helper.textContent).toBe('无权查看明文');
    expect(helper.parentElement?.querySelector('button[aria-label="清空选择"]')).toBeNull();
  });

  it('完善租客可补填原本为空的协助人员，保存后重开显示新值且仍可编辑', async () => {
    const helperMemberId = 'member-2';
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...contractDetail, rentPrice: null, helperMemberId, version: 2 }));
    renderModal('perfect', { rentPrice: null, helperMemberId: null });

    const helper = select('出房协助人员');
    expect(helper.disabled).toBe(false);
    expect(helper.textContent).toBe('请选择');
    selectSecondHelper(helper);
    expect(helper.textContent).toContain('测试-勿用 协助乙');
    expect(helper.disabled).toBe(false);

    await act(async () => button('保存').click());
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith(`${contractPath}/tenant`, expect.objectContaining({
      method: 'PUT',
      body: { mode: 'PERFECT', version: 1, helperMemberId },
    }));
    expectNoBillPreview();
    expect(onSuccess).toHaveBeenCalledExactlyOnceWith('已完善租客合同资料');
    expect(onClose).toHaveBeenCalledOnce();

    renderModal('perfect');
    expect(select('出房协助人员').textContent).toContain('测试-勿用 协助乙');
    expect(select('出房协助人员').disabled).toBe(false);
  });

  it('完善企业租客锁定企业名称，保存其他企业资料时不发送名称', async () => {
    const companyName = '测试-勿用 企业';
    const changedCompanyName = '测试-勿用 修改后企业';
    const legalPersonName = '测试-勿用 法定代表人';
    vi.mocked(apiRequest).mockResolvedValueOnce(ok({ ...contractDetail, version: 2 }));
    renderModal('perfect', {
      tenantNature: 'ENTERPRISE',
      counterpartyNameSnapshot: companyName,
      enterpriseInfo: { companyName },
      rentPrice: null,
    });

    const companyGroup = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.trim().endsWith('企业名称'))?.parentElement;
    if (!companyGroup) throw new Error('未找到企业名称');
    const companyField = element<HTMLInputElement>('input', companyGroup);
    expect(companyField.value).toBe(companyName);
    expect(companyField.disabled).toBe(true);
    // 模拟企业名被程序改值，验证保存请求仍会排除它。
    setNativeValue(companyField, changedCompanyName);
    const legalPersonGroup = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.trim() === '法定代表人')?.parentElement;
    if (!legalPersonGroup) throw new Error('未找到法定代表人');
    setNativeValue(element<HTMLInputElement>('input', legalPersonGroup), legalPersonName);
    expect(companyField.value).toBe(changedCompanyName);

    await act(async () => button('保存').click());
    expect(apiRequest).toHaveBeenCalledOnce();
    expect(apiRequest).toHaveBeenCalledWith(`${contractPath}/tenant`, expect.objectContaining({
      method: 'PUT',
      body: {
        mode: 'PERFECT',
        version: 1,
        enterpriseInfo: { legalPersonName, legalPersonIdType: 'ID_CARD', operatorIdType: 'ID_CARD' },
      },
    }));
    expectNoBillPreview();
    expect(onSuccess).toHaveBeenCalledExactlyOnceWith('已完善租客合同资料');
  });

  it.each([
    { mode: 'edit', nature: 'NEW_SIGN', label: '新签合同' },
    { mode: 'perfect', nature: undefined, label: '新签合同' },
    { mode: 'edit', nature: 'RENEWAL', label: '续签合同' },
    { mode: 'edit', nature: 'SUBLEASE', label: '转租合同' },
    { mode: 'perfect', nature: 'ROOM_EXCHANGE', label: '换房合同' },
    { mode: 'perfect', nature: '***', label: '***' },
  ] as const)('$mode 合同性质 $nature 只读展示 $label', ({ mode, nature, label }) => {
    renderModal(mode, { contractNature: nature });
    const natureLabel = [...container.querySelectorAll('label')].find((el) => el.textContent?.trim() === '合同性质');
    if (!natureLabel) throw new Error('未找到合同性质');
    const field = element<HTMLInputElement>('input', natureLabel);
    expect(field.value).toBe(label);
    expect(field.disabled).toBe(true);
    expect(field.readOnly).toBe(true);
  });

  it('修改租客保留权限提示、掩码和留空保留提示', () => {
    renderModal('edit', {
      counterpartyNameSnapshot: '测***',
      counterpartyPhoneMasked: '000****0000',
      otherPhoneMasked: '00****00',
      refundBank: { accountNumberMasked: '**** **** **** 0000' },
      _fieldPermissions: { viewTenantsName: false, viewIdCard: false, viewTransferBank: false },
    });
    expect(input('无权查看明文').readOnly).toBe(true);
    expect(input('无权查看或修改证件号').readOnly).toBe(true);
    expect(input('原值 000****0000（留空保持不变）').value).toBe('');
    expect(input('原值：00****00，留空保持不变').value).toBe('');
    expect(input('原值 **** **** **** 0000（留空保持不变）').value).toBe('');
    expect(select('退费开户行').textContent).toBe('保持原开户行（未设置）');
    expect(select('退费开户行').disabled).toBe(true);
  });
});
