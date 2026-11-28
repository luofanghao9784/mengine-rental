// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { ContractCheckoutModal } from '@/components/contracts/contract-checkout-modal';
import { ContractExchangeModal } from '@/components/contracts/contract-exchange-modal';
import { ContractListShell } from '@/components/contracts/contract-list-shell';
import { ContractRenewModal } from '@/components/contracts/contract-renew-modal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
}));

interface RecordedCall {
  path: string;
  method: string;
  body: unknown;
  withIdempotency: boolean;
}

const calls: RecordedCall[] = [];

const CONTRACT = {
  id: 'c-1',
  contractNo: 'HT-测试-勿用-001',
  contractEnd: '2026-11-26',
  rentPrice: '1500.00',
  depositMoney: '1500.00',
  version: 3,
  counterpartyNameSnapshot: '测试-勿用 张三',
};

const ROOMS = [
  {
    id: 'room-a',
    housingId: 'h-a',
    businessType: 'WHOLE',
    houseCode: '测试-勿用-A',
    roomNumber: '101',
    pricingAmount: '1200.00',
  },
  {
    id: 'room-b',
    housingId: 'h-b',
    businessType: 'WHOLE',
    houseCode: '测试-勿用-B',
    roomNumber: '202',
    pricingAmount: '1600.00',
  },
];

function recordedCalls(): RecordedCall[] {
  return calls.map((call) => ({ ...call }));
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.replace(/\s+/g, '') === name.replace(/\s+/g, ''));
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

async function clickText(scope: ParentNode, name: string) {
  await act(async () => {
    buttonByText(scope, name).click();
  });
}

function inputByLabel(scope: ParentNode, label: string): HTMLInputElement {
  const labels = Array.from(scope.querySelectorAll('label'));
  const found = labels.find((el) => el.textContent?.trim() === label);
  const input = found?.parentElement?.querySelector('input');
  if (!(input instanceof HTMLInputElement)) throw new Error(`找不到输入框：${label}`);
  return input;
}

async function setInputValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function postCalls(pathSuffix: string): RecordedCall[] {
  return recordedCalls().filter((call) => call.method === 'POST' && call.path.endsWith(pathSuffix));
}

function Harness({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('合同弹窗搬家后的请求等价', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    calls.length = 0;
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      calls.push({
        path,
        method: init?.method ?? 'GET',
        body: init?.body ?? null,
        withIdempotency: init?.withIdempotency === true,
      });
      if (path.includes('checkout-preview')) {
        return {
          data: {
            contractId: CONTRACT.id,
            depositHeld: '1500.00',
            proratedRentAmount: '0.00',
            unpaidBillsTotal: '0.00',
            netRefundOrCollect: '1500.00',
            unpaidBills: [],
            latestWechatCheckout: null,
            checkoutAuditRequired: false,
          },
        };
      }
      if (path.startsWith('/api/v1/rooms')) return { data: ROOMS };
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    document.body.innerHTML = '';
  });

  it('续约提交的路径、请求体和幂等标记与搬家前一致', async () => {
    const notices: string[] = [];
    await act(async () => {
      root.render(
        <Harness>
          <ContractRenewModal
            contract={CONTRACT}
            onClose={() => undefined}
            onCompleted={(notice) => notices.push(notice)}
          />
        </Harness>,
      );
    });
    await settle();
    await clickText(host, '确认续约生成账单');
    await settle();

    expect(postCalls('/renew')).toEqual([
      {
        path: '/api/v1/contracts/c-1/renew',
        method: 'POST',
        withIdempotency: true,
        body: {
          newContractEnd: '2027-11-26',
          newRentPrice: '1500.00',
          newDepositMoney: '1500.00',
          paymentMethodCode: 'monthly',
          freeRentDays: 0,
          version: 3,
        },
      },
    ]);
    expect(notices).toEqual(['合同 HT-测试-勿用-001 已续约生成新期次账单']);
  });

  it('换房提交的路径和请求体与搬家前一致，且不带幂等标记', async () => {
    await act(async () => {
      root.render(
        <Harness>
          <ContractExchangeModal
            contract={CONTRACT}
            companyId="company-a"
            onClose={() => undefined}
            onCompleted={() => undefined}
          />
        </Harness>,
      );
    });
    await settle();
    expect(recordedCalls().some((call) => call.path === '/api/v1/rooms?leaseState=VACANT&pageSize=50' && call.method === 'GET')).toBe(true);

    const combo = host.querySelector('[role="combobox"]');
    if (!(combo instanceof HTMLButtonElement)) throw new Error('找不到空置房间下拉');
    await act(async () => {
      combo.click();
    });
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes('202'));
    if (!(option instanceof HTMLButtonElement)) throw new Error('找不到第二间空置房');
    await act(async () => {
      option.click();
    });
    await setInputValue(inputByLabel(host, '换房生效日期'), '2026-12-01');
    await clickText(host, '确认换房并重签');
    await settle();

    expect(postCalls('/exchange')).toEqual([
      {
        path: '/api/v1/contracts/c-1/exchange',
        method: 'POST',
        withIdempotency: false,
        body: {
          targetRoomId: 'room-b',
          exchangeDate: '2026-12-01',
          mode: 'RE_SIGN',
          newRentPrice: '1500.00',
          newDepositMoney: '1500.00',
          paymentMethodCode: 'monthly',
          serviceFee: '0.00',
          version: 3,
        },
      },
    ]);
  });

  it('退房提交的路径、请求体和幂等标记与搬家前一致', async () => {
    await act(async () => {
      root.render(
        <Harness>
          <ContractCheckoutModal contract={CONTRACT} onClose={() => undefined} onCompleted={() => undefined} />
        </Harness>,
      );
    });
    await settle();
    await setInputValue(inputByLabel(host, '实际退房日'), '2026-11-27');
    await settle();
    expect(
      recordedCalls().some(
        (call) => call.path === '/api/v1/contracts/c-1/checkout-preview?actualCheckoutDate=2026-11-27' && call.method === 'GET',
      ),
    ).toBe(true);
    await clickText(host, '下一步：填写退款银行卡');
    await setInputValue(inputByLabel(host, '收款人户名'), '测试-勿用 张三');
    await setInputValue(inputByLabel(host, '开户银行'), '中国工商银行');
    await setInputValue(inputByLabel(host, '退款银行卡号'), '6222000000000000');
    await clickText(host, '确认退房平账并释放房源');
    await settle();

    expect(postCalls('/checkout')).toEqual([
      {
        path: '/api/v1/contracts/c-1/checkout',
        method: 'POST',
        withIdempotency: true,
        body: {
          actualCheckoutDate: '2026-11-27',
          checkoutTypeCode: 'normal_expire',
          refundAccountName: '测试-勿用 张三',
          refundBankName: '中国工商银行',
          refundAccountNo: '6222000000000000',
          adjustments: [],
          version: 3,
        },
      },
    ]);
  });

  it('关闭再打开退房弹窗时，日期和银行账户保留，步骤和退租原因回到第一步', async () => {
    function CheckoutHarness() {
      const [open, setOpen] = useState(true);
      return (
        <Harness>
          <button type="button" onClick={() => setOpen(true)}>
            再次打开退房
          </button>
          <ContractCheckoutModal contract={open ? CONTRACT : null} onClose={() => setOpen(false)} onCompleted={() => undefined} />
        </Harness>
      );
    }
    await act(async () => {
      root.render(<CheckoutHarness />);
    });
    await settle();
    await setInputValue(inputByLabel(host, '实际退房日'), '2026-11-27');
    const reason = host.querySelectorAll('[role="combobox"]')[0];
    if (!(reason instanceof HTMLButtonElement)) throw new Error('找不到退租原因');
    await act(async () => {
      reason.click();
    });
    const breach = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes('违约清退'));
    if (!(breach instanceof HTMLButtonElement)) throw new Error('找不到违约清退');
    await act(async () => {
      breach.click();
    });
    await clickText(host, '下一步：填写退款银行卡');
    await setInputValue(inputByLabel(host, '退款银行卡号'), '6222000000000000');
    await clickText(host, '上一步');
    await clickText(host, '取消');
    expect(host.querySelector('h3')).toBeNull();
    await clickText(host, '再次打开退房');
    await settle();
    expect(inputByLabel(host, '实际退房日').value).toBe('2026-11-27');
    expect(host.querySelector('h3')?.textContent?.trim()).toBe('步骤 1/2：退房清算试算 — HT-测试-勿用-001');
    expect(host.querySelector('[role="combobox"]')?.textContent?.trim()).toBe('正常到期退房');
    await clickText(host, '下一步：填写退款银行卡');
    expect(inputByLabel(host, '退款银行卡号').value).toBe('6222000000000000');
  });

  it('遮蔽金额不会变成续约或换房的默认值，原条件换房不提交星号或 0.00', async () => {
    const hidden = { ...CONTRACT, rentPrice: '***', depositMoney: '***', contractEnd: '***' };
    await act(async () => {
      root.render(
        <Harness>
          <ContractRenewModal contract={hidden} onClose={() => undefined} onCompleted={() => undefined} />
        </Harness>,
      );
    });
    expect(inputByLabel(host, '新月租金').value).toBe('');
    expect(inputByLabel(host, '新押金 (含差额)').value).toBe('');
    expect(inputByLabel(host, '新到期日期').value).toBe('');

    await act(async () => {
      root.render(
        <Harness>
          <ContractExchangeModal contract={hidden} companyId="company-a" onClose={() => undefined} onCompleted={() => undefined} />
        </Harness>,
      );
    });
    await settle();
    expect(inputByLabel(host, '新月租').value).toBe('');
    expect(inputByLabel(host, '新押金').value).toBe('');
    const combo = host.querySelector('[role="combobox"]');
    if (!(combo instanceof HTMLButtonElement)) throw new Error('找不到空置房间下拉');
    await act(async () => {
      combo.click();
    });
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes('202'));
    if (!(option instanceof HTMLButtonElement)) throw new Error('找不到第二间空置房');
    await act(async () => {
      option.click();
    });
    await setInputValue(inputByLabel(host, '换房生效日期'), '2026-12-01');
    await clickText(host, '按原合同条件平移换房');
    await clickText(host, '原条件迁移房间并重设门锁');
    await settle();
    expect(postCalls('/exchange')).toEqual([]);
    const blocked = Array.from(host.querySelectorAll('div')).find((el) => el.textContent?.trim() === '金额不可见，请填写新租金和新押金');
    expect(blocked?.textContent?.trim()).toBe('金额不可见，请填写新租金和新押金');

    await clickText(host, '重签新租金合同');
    await setInputValue(inputByLabel(host, '新月租'), '1600.00');
    await setInputValue(inputByLabel(host, '新押金'), '1600.00');
    await clickText(host, '确认换房并重签');
    await settle();
    expect(postCalls('/exchange')).toEqual([
      {
        path: '/api/v1/contracts/c-1/exchange',
        method: 'POST',
        withIdempotency: false,
        body: {
          targetRoomId: 'room-b',
          exchangeDate: '2026-12-01',
          mode: 'RE_SIGN',
          newRentPrice: '1600.00',
          newDepositMoney: '1600.00',
          paymentMethodCode: 'monthly',
          serviceFee: '0.00',
          version: 3,
        },
      },
    ]);
  });

  it('v2 无确认权限时「确定」禁用', async () => {
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      calls.push({
        path,
        method: init?.method ?? 'GET',
        body: init?.body ?? null,
        withIdempotency: init?.withIdempotency === true,
      });
      if (path.includes('checkout-preview')) {
        return {
          data: {
            contractId: CONTRACT.id,
            lifecycleVersion: 2,
            depositHeld: '600.00',
            proratedRentAmount: '1483.70',
            unpaidBillsTotal: '0.00',
            netRefundOrCollect: '2289.96',
            canConfirmCheckout: false,
            checkoutAuditRequired: false,
            settlement: {
              moneyVisible: false,
              settlementDisplayTotal: REDACTED_MONEY,
              refundTotal: REDACTED_MONEY,
              deductTotal: REDACTED_MONEY,
              refundLines: [],
              deductLines: [],
            },
          },
        };
      }
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });
    await act(async () => {
      root.render(
        <Harness>
          <ContractCheckoutModal contract={CONTRACT} onClose={() => undefined} onCompleted={() => undefined} />
        </Harness>,
      );
    });
    await settle();
    const confirm = buttonByText(host, '确定');
    expect(confirm.disabled).toBe(true);
  });

  it('v2 修改违约金后重新请求预览并展示新合计', async () => {
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      calls.push({
        path,
        method: init?.method ?? 'GET',
        body: init?.body ?? null,
        withIdempotency: init?.withIdempotency === true,
      });
      if (path.includes('checkout-preview')) {
        const penalty = path.includes('penaltyAmount=') ? new URL(path, 'http://local').searchParams.get('penaltyAmount') : null;
        const total = penalty === '600.00' ? '-1689.96' : '-2289.96';
        return {
          data: {
            contractId: CONTRACT.id,
            lifecycleVersion: 2,
            depositHeld: '600.00',
            proratedRentAmount: '1483.70',
            unpaidBillsTotal: '0.00',
            netRefundOrCollect: penalty === '600.00' ? '1689.96' : '2289.96',
            canConfirmCheckout: true,
            checkoutAuditRequired: false,
            settlement: {
              moneyVisible: true,
              settlementDisplayTotal: total,
              refundTotal: '600.00',
              deductTotal: penalty === '600.00' ? '2289.96' : '1689.96',
              refundLines: [],
              deductLines: [],
            },
          },
        };
      }
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });
    await act(async () => {
      root.render(
        <Harness>
          <ContractCheckoutModal contract={CONTRACT} onClose={() => undefined} onCompleted={() => undefined} />
        </Harness>,
      );
    });
    await settle();
    expect(host.textContent).toContain('-2289.96');
    const foldButtons = Array.from(host.querySelectorAll('button')).filter(
      (b) =>
        b.textContent?.startsWith('收 应退还租客：¥') || b.textContent?.startsWith('收 应扣除租客：¥'),
    );
    expect(foldButtons[0]?.textContent).toStrictEqual('收 应退还租客：¥600.00');
    expect(foldButtons[1]?.textContent).toStrictEqual('收 应扣除租客：¥1689.96');
    const breachBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === '违约退房');
    if (!breachBtn) throw new Error('找不到违约退房');
    await act(async () => {
      breachBtn.click();
    });
    await settle();
    const penaltyInput = inputByLabel(host, '违约盈利（元）');
    await setInputValue(penaltyInput, '600');
    await settle();
    expect(host.textContent).toContain('-1689.96');
    const foldButtonsAfterPenalty = Array.from(host.querySelectorAll('button')).filter(
      (b) =>
        b.textContent?.startsWith('收 应退还租客：¥') || b.textContent?.startsWith('收 应扣除租客：¥'),
    );
    expect(foldButtonsAfterPenalty[0]?.textContent).toStrictEqual('收 应退还租客：¥600.00');
    expect(foldButtonsAfterPenalty[1]?.textContent).toStrictEqual('收 应扣除租客：¥2289.96');
    const previewCalls = recordedCalls().filter((c) => c.path.includes('checkout-preview'));
    const today = new Date().toISOString().slice(0, 10);
    const withPenalty = previewCalls.filter((c) => c.path.includes('penaltyAmount=600.00'));
    expect(withPenalty).toHaveLength(1);
    expect(withPenalty[0]!.path).toStrictEqual(
      `/api/v1/contracts/c-1/checkout-preview?actualCheckoutDate=${today}&checkoutNature=BREACH&penaltyAmount=600.00`,
    );
  });

  it('列表壳按收付方向标记，房东本批不包进壳', () => {
    const shell = document.createElement('div');
    document.body.appendChild(shell);
    const shellRoot = createRoot(shell);
    act(() => {
      shellRoot.render(
        <ContractListShell rentType="TENANT_RECEIVABLE">
          <span>租客表</span>
        </ContractListShell>,
      );
    });
    expect(shell.querySelector('[data-contract-list-shell="TENANT_RECEIVABLE"]')?.textContent).toBe('租客表');
    act(() => {
      shellRoot.unmount();
    });
    shell.remove();
  });
});
