// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '@/lib/api';
import { RegisterTenantModal, type RegisterTenantModalProps } from './register-tenant-modal';

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn() }));

const contractId = 'contract-test';
const contractDetail = {
  id: contractId,
  roomId: 'room-test',
  businessType: 'JOINT',
  contractType: 'PAPER_ARCHIVE',
  contractNature: 'NEW_SIGN',
  counterpartyNameSnapshot: '测试-勿用 租客',
  contractStart: '2026-12-01',
  contractEnd: '2027-11-30',
  rentPrice: '1200.00',
  depositMoney: '1000.00',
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

describe('修改／完善租客弹窗', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;
  const onClose = vi.fn(() => root.render(null));
  const onSuccess = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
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
  });

  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    container.remove();
    vi.unstubAllGlobals();
  });

  function renderModal(mode: 'edit' | 'perfect', overrides: Record<string, unknown> = {}) {
    queryClient.setQueryData(['tenant-edit-contract-detail', contractId], { ...contractDetail, ...overrides });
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

  function input(placeholder: string) {
    return element<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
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

  it('完善租客锁定约定字段和添加按钮，已有协助人员仍可更换', () => {
    renderModal('perfect', { helperMemberId: 'member-1', contractStart: '', contractEnd: '', rentPrice: '', depositMoney: '' });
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
    expect(leaseControls).toHaveLength(22);
    for (const control of leaseControls) expect(control.matches(':disabled')).toBe(true);

    for (const placeholder of ['请输入其他电话', '请输入银行账号']) {
      expect(input(placeholder).disabled).toBe(false);
      expect(input(placeholder).readOnly).toBe(false);
    }
    expect(select('客源渠道').disabled).toBe(false);
    expect(select('退费开户行').disabled).toBe(false);
    const helper = select('出房协助人员');
    expect(helper.disabled).toBe(false);
    expect(helper.textContent).toContain('测试-勿用 协助甲');
    act(() => helper.click());
    const replacement = [...element('[role="listbox"]').querySelectorAll<HTMLButtonElement>('button[role="option"]')]
      .find((option) => option.textContent?.includes('测试-勿用 协助乙'));
    if (!replacement) throw new Error('未找到可替换的测试协助人员');
    act(() => replacement.click());
    expect(helper.textContent).toContain('测试-勿用 协助乙');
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
