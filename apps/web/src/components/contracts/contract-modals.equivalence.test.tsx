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
import { ContractBillPreviewStep } from '@/components/contract-bill-preview-panel';
import { legacyPendingConfirmNotice } from '@/lib/legacy-pending-confirm';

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
const legacyCheckoutSuffix = `/checkout?previewBillLineKeys=${'a'.repeat(64)}`;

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
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: vi.fn() });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: vi.fn() });
    calls.length = 0;
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      calls.push({
        path,
        method: init?.method ?? 'GET',
        body: init?.body ?? null,
        withIdempotency: init?.withIdempotency === true,
      });
      const checkoutPreview = /^\/api\/v1\/contracts\/([^/]+)\/checkout-preview\?/.exec(path);
      if (checkoutPreview) {
        return {
          data: {
            contractId: checkoutPreview[1],
            depositHeld: '1500.00',
            proratedRentAmount: '0.00',
            unpaidBillsTotal: '0.00',
            netRefundOrCollect: '1500.00',
            previewBillLineKeys: 'a'.repeat(64),
            unpaidBills: [],
            latestWechatCheckout: null,
            checkoutAuditRequired: false,
          },
        };
      }
      if (path.startsWith('/api/v1/rooms')) return { data: ROOMS };
      if (path.includes('contract-templates')) return { data: [] };
      if (path.endsWith(legacyCheckoutSuffix)) return { data: { contractStatus: 'SETTLED_CLOSED' } };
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
    vi.useRealTimers();
  });

  it('续约预览列表第一行显示「缴纳押金」；脱敏时金额显示 ***', async () => {
    await act(async () => {
      root.render(
        <Harness>
          <ContractBillPreviewStep
            preview={{
              totalStages: 1,
              billsToGenerateCount: 1,
              totalAmount: '***',
              totalRentAmount: '1500.00',
              depositAmount: '***',
              depositBill: {
                name: '缴纳押金',
                startDate: '2026-11-27',
                endDate: '2027-11-26',
                dueDate: '2026-11-27',
                amount: '***',
              },
              earnestDeduction: '0.00',
              couponDeduction: '0.00',
              otherFeesTotal: '0.00',
              stages: [
                {
                  payCount: 1,
                  startDate: '2026-11-27',
                  endDate: '2027-11-26',
                  dueDate: '2026-11-27',
                  freeRentDays: 0,
                  willGenerateBill: true,
                  grossRentAmount: '1500.00',
                  netRentAmount: '1500.00',
                  depositAmount: '0.00',
                  earnestDeducted: '0.00',
                  couponDeducted: '0.00',
                  otherFeesAmount: '0.00',
                  otherFeeItems: [],
                  stageTotalAmount: '1500.00',
                },
              ],
            }}
            submitting={false}
            error={null}
            onBack={() => undefined}
            onCancel={() => undefined}
            onConfirmSubmit={() => undefined}
          />
        </Harness>,
      );
    });
    await settle();
    const rows = host.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('缴纳押金');
    expect(rows[0]?.textContent).toContain('***');
    expect(rows[0]?.textContent).not.toContain('3000.00');
  });

  it.each([
    { newDeposit: '1500.00', difference: '0.00', advanceDays: 15, method: 'quarterly', priceUnit: 'PER_MONTH' },
    { newDeposit: '1700.00', difference: '200.00', advanceDays: 0, method: 'quarterly', priceUnit: 'PER_MONTH' },
    { newDeposit: '1200.00', difference: '0.00', advanceDays: 30, method: 'monthly', priceUnit: 'PER_MONTH' },
    { newDeposit: '1500.00', difference: '0.00', advanceDays: 15, method: 'monthly', priceUnit: 'PER_HALF_MONTH' },
  ] as const)('续约核对账单与提交路径、请求体和幂等标记：押金 $newDeposit、提前 $advanceDays 天、$priceUnit', async ({ newDeposit, difference, advanceDays, method, priceUnit }) => {
    const rentPrice = priceUnit === 'PER_HALF_MONTH' ? '1000.00' : CONTRACT.rentPrice;
    const previewRent = priceUnit === 'PER_HALF_MONTH' ? '2000.00' : '1500.00';
    apiRequest.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      calls.push({
        path: String(path),
        method: opts?.method ?? 'GET',
        body: opts?.body,
        withIdempotency: Boolean(opts && 'withIdempotency' in opts && opts.withIdempotency),
      });
      if (String(path).includes('preview-bills')) {
        return {
          data: {
            totalStages: 1,
            billsToGenerateCount: 1,
            totalAmount: Number(difference) > 0 ? '1700.00' : previewRent,
            totalRentAmount: previewRent,
            depositAmount: difference,
            depositBill:
              Number(difference) > 0
                ? {
                    name: '缴纳押金',
                    startDate: '2026-11-27',
                    endDate: '2027-11-26',
                    dueDate: '2026-11-27',
                    amount: difference,
                  }
                : null,
            earnestDeduction: '0.00',
            couponDeduction: '0.00',
            otherFeesTotal: '0.00',
            stages: [
              {
                payCount: 1,
                startDate: '2026-11-27',
                endDate: '2027-11-26',
                dueDate: '2026-11-27',
                freeRentDays: 0,
                willGenerateBill: true,
                grossRentAmount: previewRent,
                netRentAmount: previewRent,
                depositAmount: '0.00',
                earnestDeducted: '0.00',
                couponDeducted: '0.00',
                otherFeesAmount: '0.00',
                otherFeeItems: [],
                stageTotalAmount: previewRent,
              },
            ],
          },
        };
      }
      if (String(path).includes('renewal-hint')) {
        return {
          data: {
            creditRatingLabel: '-',
            creditReportConnected: false,
            moveInDate: '2026-11-27',
            totalRentPayments: 2,
            overdueCount: 1,
            maxOverdueDays: 3,
          },
        };
      }
      return { data: {} };
    });

    const notices: string[] = [];
    await act(async () => {
      root.render(
        <Harness>
          <ContractRenewModal
            contract={{ ...CONTRACT, priceUnit, rentPrice, contractStart: '2025-11-27', housingId: 'h-a', roomId: 'room-a', businessType: 'WHOLE' }}
            onClose={() => undefined}
            onCompleted={(notice) => notices.push(notice)}
            todayIso="2025-01-01"
          />
        </Harness>,
      );
    });
    await settle();
    await clickText(host, '继续');
    expect(inputByLabel(host, priceUnit === 'PER_HALF_MONTH' ? '出房价格（元/半月）*' : '出房价格（元/月）*').value).toBe(rentPrice);
    expect(inputByLabel(host, '提前付租').value).toBe('15');
    await setInputValue(inputByLabel(host, '提前付租'), String(advanceDays));
    await setInputValue(inputByLabel(host, '房屋押金（元）*'), newDeposit);
    const depositField = inputByLabel(host, '房屋押金（元）*');
    expect(depositField.parentElement?.querySelector('p')?.textContent).toBe(`租客应补押金：${difference}元`);
    if (method === 'monthly') {
      await clickText(host, '季付');
      await clickText(document, '月付');
    }
    await clickText(host, '核对账单');
    expect(postCalls('/preview-bills')).toEqual([{
      method: 'POST',
      path: '/api/v1/contracts/preview-bills',
      withIdempotency: false,
      body: {
        rentType: 'TENANT_RECEIVABLE', previewPurpose: 'RENEWAL', businessType: 'WHOLE', housingId: 'h-a', roomId: 'room-a',
        contractStart: '2026-11-27', contractEnd: '2027-11-26',
        leaseStarttime: '2026-11-27', leaseEndtime: '2027-11-26',
        rentPrice, leasePrice: rentPrice, priceUnit, depositMoney: difference,
        paymentMethodCode: method, paymentMethod: method === 'quarterly' ? 3 : 1,
        beforePostpone: 'ADVANCE', advanceDay: advanceDays, fixedDay: null,
        freeRentDays: 0, applyEarnestDeduction: false,
      },
    }]);
    await settle();
    if (Number(difference) > 0) {
      const previewRows = host.querySelectorAll('tbody tr');
      expect(previewRows[0]?.textContent).toContain('缴纳押金');
      expect(previewRows[0]?.textContent).toContain(difference);
    }
    await clickText(document, '确认无误并提交签约');
    await settle();
    const hint = Array.from(host.querySelectorAll('h4')).find((title) => title.textContent === '续租提示')?.parentElement;
    expect(Array.from(hint?.querySelectorAll('span') ?? [], (span) => span.textContent)).toEqual(['信用评级', '-']);
    expect(buttonByText(host, '查看信用报告（未接入）').disabled).toBe(true);
    expect(Array.from(hint?.querySelectorAll('p') ?? [], (paragraph) => paragraph.textContent)).toEqual([
      '该客户从 2026-11-27 入住至今',
      '累计交租2次【其中逾期1次，最长逾期时间3天】',
      '租客：测试-勿用 张三',
    ]);
    await clickText(document, '继续续约');
    await settle();

    expect(postCalls('/renew')).toEqual([
      {
        path: '/api/v1/contracts/c-1/renew',
        method: 'POST',
        withIdempotency: true,
        body: {
          newContractEnd: '2027-11-26',
          newRentPrice: rentPrice,
          priceUnit,
          newDepositMoney: newDeposit,
          paymentMethodCode: method,
          freeRentDays: 0,
          version: 3,
          contractType: 'STANDARD_ELECTRONIC',
          advanceDays,
        },
      },
    ]);
    const body = postCalls('/renew')[0].body;
    for (const pending of ['salesmanMemberId', 'escalationType', 'otherDeposits', 'otherFees', 'otherInfo', 'remark']) {
      expect(Object.hasOwn(body as object, pending)).toBe(false);
    }
    expect(notices).toEqual(['合同 HT-测试-勿用-001 已续约生成新期次账单']);
  });

  it('续约起始日只读，快捷年限和年月日输入联动结束日期', async () => {
    await act(async () => {
      root.render(
        <Harness>
          <ContractRenewModal contract={{ ...CONTRACT, contractStart: '2025-11-27' }}
            onClose={() => undefined} onCompleted={() => undefined} todayIso="2026-11-01" />
        </Harness>,
      );
    });
    const start = inputByLabel(host, '合同时间 · 起始日');
    const end = inputByLabel(host, '结束日期 *');
    expect(start.value).toBe('2026-11-27');
    expect(start.readOnly).toBe(true);
    for (const [button, expected] of [['2年', '2028-11-26'], ['3年', '2029-11-26'], ['1年', '2027-11-26']]) {
      await clickText(host, button);
      expect(end.value).toBe(expected);
    }
    for (const [label, value, expected] of [
      ['年', '0', '2026-11-27'], ['月', '2', '2027-01-26'], ['天', '5', '2027-01-31'],
    ]) {
      const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      if (!input) throw new Error(`找不到期限输入框：${label}`);
      await setInputValue(input, value);
      expect(end.value).toBe(expected);
    }
  });

  it.each([
    { priceUnit: 'PER_MONTH', label: '新月租', rentPrice: '1500.00' },
    { priceUnit: 'PER_HALF_MONTH', label: '新租金（元/半月）', rentPrice: '1000.00' },
  ] as const)('换房按 $priceUnit 回填、提交，且不带幂等标记', async ({ priceUnit, label, rentPrice }) => {
    await act(async () => {
      root.render(
        <Harness>
          <ContractExchangeModal
            contract={{ ...CONTRACT, priceUnit, rentPrice }}
            companyId="company-a"
            onClose={() => undefined}
            onCompleted={() => undefined}
          />
        </Harness>,
      );
    });
    await settle();
    expect(inputByLabel(host, label).value).toBe(rentPrice);
    expect(recordedCalls().some((call) => call.path === '/api/v1/rooms?leaseState=VACANT&pageSize=50' && call.method === 'GET')).toBe(true);

    const combo = host.querySelector('[role="combobox"][aria-label="选择新房间"]');
    if (!(combo instanceof HTMLButtonElement)) throw new Error('找不到新房间下拉');
    await act(async () => {
      combo.click();
    });
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes('202'));
    if (!(option instanceof HTMLButtonElement)) throw new Error('找不到第二间空置房');
    await act(async () => {
      option.click();
    });
    await setInputValue(inputByLabel(host, '退房时间*'), '2026-12-01');
    await clickText(host, '保存');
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
          newRentPrice: rentPrice,
          priceUnit,
          newDepositMoney: '1500.00',
          paymentMethodCode: 'monthly',
          serviceFee: '0.00',
          version: 3,
        },
      },
    ]);
  });

  it('旧原条件平移不再提交换房，只提示待采集且不冒充全房通原条件换房表单', async () => {
    await act(async () => {
      root.render(
        <Harness>
          <ContractExchangeModal
            contract={CONTRACT}
            companyId="company-a"
            showLegacyOriginalTerms
            onClose={() => undefined}
            onCompleted={() => undefined}
          />
        </Harness>,
      );
    });
    await settle();
    const combo = host.querySelector('[role="combobox"][aria-label="选择新房间"]');
    if (!(combo instanceof HTMLButtonElement)) throw new Error('找不到新房间下拉');
    await act(async () => {
      combo.click();
    });
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes('202'));
    if (!(option instanceof HTMLButtonElement)) throw new Error('找不到第二间空置房');
    await act(async () => {
      option.click();
    });
    await setInputValue(inputByLabel(host, '退房时间*'), '2026-12-01');
    expect(host.querySelector('[data-testid="exchange-legacy-original-terms"]')?.textContent).toContain('未与全房通核对');
    await clickText(host, '原条件迁移房间并重设门锁（待采集，暂不提交）');
    await settle();
    expect(postCalls('/exchange')).toEqual([]);
    expect(host.querySelector('[data-testid="exchange-legacy-original-terms-blocked"]')?.textContent).toBe(
      legacyPendingConfirmNotice('原条件换房'),
    );
  });

  it('旧版退房提交回传基线，请求体和幂等标记与搬家前一致', async () => {
    await act(async () => {
      root.render(
        <Harness>
          <ContractCheckoutModal contract={CONTRACT} onClose={() => undefined} onCompleted={() => undefined} />
        </Harness>,
      );
    });
    await settle();
    await setInputValue(inputByLabel(host, '实际退房日'), '2026-11-27');
    // Issue #49：日期进入试算请求前有 400ms 防抖，这里多等一个防抖窗口再断言请求。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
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

    expect(postCalls(legacyCheckoutSuffix)).toEqual([
      {
        path: `/api/v1/contracts/c-1${legacyCheckoutSuffix}`,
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

  it('关闭再打开退房弹窗时，日期、银行账户、步骤和退租原因恢复默认', async () => {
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
    const defaultCheckoutDate = inputByLabel(host, '实际退房日').value;
    vi.useFakeTimers();
    await setInputValue(inputByLabel(host, '实际退房日'), '2026-11-27');
    expect(buttonByText(host, '下一步：填写退款银行卡').disabled).toBe(true);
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
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    vi.useRealTimers();
    expect(buttonByText(host, '下一步：填写退款银行卡').disabled).toBe(false);
    await clickText(host, '下一步：填写退款银行卡');
    await setInputValue(inputByLabel(host, '收款人户名'), '测试-勿用 手填户名');
    await setInputValue(inputByLabel(host, '开户银行'), '测试-勿用 手填银行');
    await setInputValue(inputByLabel(host, '退款银行卡号'), '6222000000000000');
    await clickText(host, '上一步');
    expect(inputByLabel(host, '实际退房日').value).toBe('2026-11-27');
    await clickText(host, '下一步：填写退款银行卡');
    expect(inputByLabel(host, '退款银行卡号').value).toBe('6222000000000000');
    await clickText(host, '上一步');
    await clickText(host, '取消');
    expect(host.querySelector('h3')).toBeNull();
    await clickText(host, '再次打开退房');
    await settle();
    expect(inputByLabel(host, '实际退房日').value).toBe(defaultCheckoutDate);
    expect(host.querySelector('h3')?.textContent?.trim()).toBe('步骤 1/2：退房清算试算 — HT-测试-勿用-001');
    expect(host.querySelector('[role="combobox"]')?.textContent?.trim()).toBe('正常到期退房');
    await clickText(host, '下一步：填写退款银行卡');
    expect(inputByLabel(host, '收款人户名').value).toBe('');
    expect(inputByLabel(host, '开户银行').value).toBe('中国工商银行');
    expect(inputByLabel(host, '退款银行卡号').value).toBe('');
  });

  it('#266 合同弹窗切换合同后，第一笔试算与提交均使用新合同的默认退房日', async () => {
    const defaultDate = '2032-01-01';
    const editedDate = '2032-01-15';
    const contractB = {
      ...CONTRACT,
      id: '测试-勿用-contract-b',
      contractNo: '测试-勿用-合同B',
      counterpartyNameSnapshot: '测试-勿用 B房租客',
      version: 4,
    };
    const onClose = vi.fn();
    const onCompleted = vi.fn();
    const renderCheckout = async (contract: typeof CONTRACT) => {
      await act(async () => {
        root.render(
          <Harness>
            <ContractCheckoutModal contract={contract} onClose={onClose} onCompleted={onCompleted} />
          </Harness>,
        );
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    };
    vi.useFakeTimers();
    vi.setSystemTime(new Date(`${defaultDate}T12:00:00Z`));
    await renderCheckout(CONTRACT);
    await setInputValue(inputByLabel(host, '实际退房日'), editedDate);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(recordedCalls().at(-1)).toMatchObject({
      path: `/api/v1/contracts/${CONTRACT.id}/checkout-preview?actualCheckoutDate=${editedDate}`,
      method: 'GET',
    });

    await renderCheckout(contractB);
    expect(inputByLabel(host, '实际退房日').value).toBe(defaultDate);
    const previewPath = `/api/v1/contracts/${contractB.id}/checkout-preview?`;
    expect(recordedCalls().filter((call) => call.path.startsWith(previewPath))).toEqual([
      { path: `${previewPath}actualCheckoutDate=${defaultDate}`, method: 'GET', body: null, withIdempotency: false },
    ]);
    await clickText(host, '下一步：填写退款银行卡');
    await clickText(host, '确认退房平账并释放房源');
    expect(postCalls(legacyCheckoutSuffix)).toEqual([
      {
        path: `/api/v1/contracts/${contractB.id}${legacyCheckoutSuffix}`,
        method: 'POST',
        withIdempotency: true,
        body: expect.objectContaining({ actualCheckoutDate: defaultDate, version: contractB.version }),
      },
    ]);
  });

  it('遮蔽金额不会变成续约或换房的默认值，换房不提交星号或 0.00', async () => {
    const hidden = { ...CONTRACT, contractStart: '2025-11-27', rentPrice: '***', depositMoney: '***', contractEnd: '***' };
    await act(async () => {
      root.render(
        <Harness>
          <ContractRenewModal contract={hidden} onClose={() => undefined} onCompleted={() => undefined} />
        </Harness>,
      );
    });
    expect(inputByLabel(host, '出房价格（元/月）*').value).toBe('***');
    expect(inputByLabel(host, '房屋押金（元）*').value).toBe('***');
    expect(inputByLabel(host, '出房价格（元/月）*').disabled).toBe(true);
    expect(inputByLabel(host, '房屋押金（元）*').disabled).toBe(true);
    expect(inputByLabel(host, '结束日期 *').value).toBe('');
    expect(buttonByText(host, '核对账单').disabled).toBe(true);

    await act(async () => {
      root.render(
        <Harness>
          <ContractExchangeModal contract={hidden} companyId="company-a" showLegacyOriginalTerms onClose={() => undefined} onCompleted={() => undefined} />
        </Harness>,
      );
    });
    await settle();
    expect(inputByLabel(host, '新月租').value).toBe('');
    expect(inputByLabel(host, '新押金').value).toBe('');
    const combo = host.querySelector('[role="combobox"][aria-label="选择新房间"]');
    if (!(combo instanceof HTMLButtonElement)) throw new Error('找不到新房间下拉');
    await act(async () => {
      combo.click();
    });
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes('202'));
    if (!(option instanceof HTMLButtonElement)) throw new Error('找不到第二间空置房');
    await act(async () => {
      option.click();
    });
    await setInputValue(inputByLabel(host, '退房时间*'), '2026-12-01');
    await clickText(host, '保存');
    await settle();
    expect(postCalls('/exchange')).toEqual([]);
    const blocked = Array.from(host.querySelectorAll('div')).find((el) => el.textContent?.trim() === '金额不可见，请填写新租金和新押金');
    expect(blocked?.textContent?.trim()).toBe('金额不可见，请填写新租金和新押金');

    // 旧原条件入口也不再提交，并明确提示待采集。
    await clickText(host, '原条件迁移房间并重设门锁（待采集，暂不提交）');
    await settle();
    expect(postCalls('/exchange')).toEqual([]);
    expect(host.querySelector('[data-testid="exchange-legacy-original-terms-blocked"]')?.textContent).toBe(
      legacyPendingConfirmNotice('原条件换房'),
    );

    await setInputValue(inputByLabel(host, '新月租'), '1600.00');
    await setInputValue(inputByLabel(host, '新押金'), '1600.00');
    await clickText(host, '保存');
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
          priceUnit: 'PER_MONTH',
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
              refundTotal: '2289.96',
              deductTotal: penalty === '600.00' ? '600.00' : '0.00',
              refundLines: [{
                key: 'deposit', feeName: '押金', side: 'REFUND', amount: '2289.96', periodLabel: null, comment: '',
              }],
              deductLines: penalty === '600.00' ? [{
                key: 'penalty', feeName: '违约金', side: 'DEDUCT', amount: '600.00', periodLabel: null, comment: '',
              }] : [],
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
    expect(foldButtons[0]?.textContent).toStrictEqual('收 应退还租客：¥2289.96');
    expect(foldButtons[1]?.textContent).toStrictEqual('收 应扣除租客：¥0.00');
    const breachBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === '违约退房');
    if (!breachBtn) throw new Error('找不到违约退房');
    await act(async () => {
      breachBtn.click();
    });
    await settle();
    const penaltyInput = inputByLabel(host, '违约盈利（元）');
    await setInputValue(penaltyInput, '600');
    // Issue #49：违约金进入试算请求前有 400ms 防抖，这里多等一个防抖窗口再断言请求。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    await settle();
    expect(host.textContent).toContain('-1689.96');
    const foldButtonsAfterPenalty = Array.from(host.querySelectorAll('button')).filter(
      (b) =>
        b.textContent?.startsWith('收 应退还租客：¥') || b.textContent?.startsWith('收 应扣除租客：¥'),
    );
    expect(foldButtonsAfterPenalty[0]?.textContent).toStrictEqual('收 应退还租客：¥2289.96');
    expect(foldButtonsAfterPenalty[1]?.textContent).toStrictEqual('收 应扣除租客：¥600.00');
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
