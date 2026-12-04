'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PriceUnit } from '@mengine/contracts';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { QftFormDialog } from '@/components/qft/qft-form-dialog';
import { ContractBillPreviewStep, type ContractBillPreviewResponse } from '@/components/contract-bill-preview-panel';
import { MwSelect } from '@/components/mw-select';
import { calculateEndDateByTerm, PRICE_UNIT_LABELS } from '@/components/property/property-labels';
import { apiRequest } from '@/lib/api';
import { isMoneyRedacted, normalizeMoneyInput } from '@/lib/format';
import { RenewalHintDialog, type RenewalHintData } from './renewal-hint-dialog';

export interface ContractRenewTarget {
  id: string;
  contractNo: string;
  contractStart: string;
  contractEnd: string;
  rentPrice: string | null;
  priceUnit?: PriceUnit | null;
  depositMoney: string | null;
  version: number;
  housingId?: string;
  roomId?: string | null;
  businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  contractType?: string;
  propertyAddressSnapshot?: string;
  roomNumberSnapshot?: string | null;
  counterpartyNameSnapshot?: string;
  salesmanName?: string | null;
  advanceDays?: number;
  advanceType?: 'ADVANCE' | 'POSTPONE' | 'FIXED' | null;
  fixedDay?: number | null;
}

export const EARLY_RENEW_CONFIRM_PREFIX =
  '当前时间距离原签合同到期时间超过 2 个月,是否继续续约? 续约后的合同开始时间将是 ';

function addCalendarMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const total = m - 1 + months;
  const ny = y + Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(d, last);
  return new Date(Date.UTC(ny, nm - 1, nd)).toISOString().slice(0, 10);
}

export function nextRenewStartDate(contractEnd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(contractEnd)) return '';
  const t = new Date(`${contractEnd}T00:00:00Z`).getTime() + 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** 由续约起始日倒推原合同到期日（原到期日 = 起始日前一天）。 */
export function previousRenewContractEnd(renewalStartDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(renewalStartDate)) return '';
  const t = new Date(`${renewalStartDate}T00:00:00Z`).getTime() - 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** 内部约定：今天 + 2 个日历月仍早于原到期日则弹出先确认框（全房通边界待采集）。 */
export function shouldShowEarlyRenewConfirm(contractEnd: string, todayIso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(contractEnd) || !/^\d{4}-\d{2}-\d{2}$/.test(todayIso)) return false;
  return addCalendarMonths(todayIso, 2) < contractEnd;
}

function editableMoney(value: string | null | undefined): string {
  if (!value || value === REDACTED_MONEY || value.includes('*')) return '';
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return '';
  return value;
}

function depositIncrease(original: string, updated: string): string | null {
  const oldMoney = normalizeMoneyInput(original);
  const newMoney = normalizeMoneyInput(updated);
  if (![oldMoney, newMoney].every((value) => /^\d+\.\d{2}$/.test(value))) return null;
  const cents = BigInt(newMoney.replace('.', '')) - BigInt(oldMoney.replace('.', ''));
  if (cents <= 0) return '0.00';
  const digits = cents.toString().padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

const PAYMENT_OPTIONS = [
  { code: 'monthly', label: '月付' },
  { code: 'quarterly', label: '季付' },
  { code: 'half_yearly', label: '半年付' },
  { code: 'yearly', label: '年付' },
];

type Step = 'form' | 'preview' | 'hint';

export function ContractRenewModal({
  contract,
  onClose,
  onCompleted,
  onBeforeSubmit,
  todayIso,
}: {
  contract: ContractRenewTarget | null;
  onClose: () => void;
  onCompleted: (notice: string) => void;
  onBeforeSubmit?: () => void;
  /** 测试注入“今天”，生产环境省略则用本机日期。 */
  todayIso?: string;
}) {
  const today = todayIso ?? new Date().toISOString().slice(0, 10);
  const moneyHidden = contract ? isMoneyRedacted(contract.rentPrice) || isMoneyRedacted(contract.depositMoney) : false;

  const [earlyConfirmOpen, setEarlyConfirmOpen] = useState(false);
  const [earlyConfirmDismissed, setEarlyConfirmDismissed] = useState(false);
  const [step, setStep] = useState<Step>('form');
  const [modalError, setModalError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [billPreview, setBillPreview] = useState<ContractBillPreviewResponse | null>(null);
  const [renewalHint, setRenewalHint] = useState<RenewalHintData | null>(null);

  const contractEnd = contract?.contractEnd ?? '';
  const hintQuery = useQuery({
    queryKey: ['contract-renewal-hint', contract?.id],
    queryFn: async () =>
      (await apiRequest<RenewalHintData>(`/api/v1/contracts/${contract!.id}/renewal-hint`)).data,
    enabled: Boolean(contract),
  });
  const hintData = hintQuery.data ?? null;
  const hintStart = hintData?.renewalStartDate ?? '';
  // 合同列表/详情会给无租约时间权限的人打码；起始日优先用可见的 contractEnd 推算，否则回退到
  // renewal-hint 按权限下发的续约起始日。
  const nextStart = useMemo(() => {
    const fromContractEnd = contractEnd ? nextRenewStartDate(contractEnd) : '';
    return fromContractEnd || hintStart;
  }, [contractEnd, hintStart]);
  const startDateNotice = !nextStart
    ? hintQuery.isPending
      ? '正在获取续约起始日…'
      : '无法获取原合同到期日，不能办理续约'
    : null;

  const [form, setForm] = useState({
    newContractEnd: '',
    termYears: 1,
    termMonths: 0,
    termDays: 0,
    newRentPrice: '',
    newDepositMoney: '',
    paymentMethodCode: 'quarterly',
    advanceDays: 15,
    freeRentDays: 0,
    contractType: 'STANDARD_ELECTRONIC' as 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE',
    templateId: '',
    internalRemark: '',
    displayRemark: '',
  });

  const wasOpen = useRef(false);
  const prevNextStart = useRef('');

  const templatesQuery = useQuery({
    queryKey: ['contract-templates', 'renew'],
    queryFn: async () =>
      (await apiRequest<Array<{ id: string; templateName: string }>>('/api/v1/contract-templates?rentType=TENANT_RECEIVABLE&pageSize=50')).data,
    enabled: Boolean(contract),
  });

  useEffect(() => {
    const open = Boolean(contract);
    if (open && !wasOpen.current && contract) {
      setModalError(null);
      setStep('form');
      setBillPreview(null);
      setRenewalHint(null);
      setEarlyConfirmDismissed(false);
      const end = calculateEndDateByTerm(nextStart, 1, 0, 0);
      setForm({
        newContractEnd: end,
        termYears: 1,
        termMonths: 0,
        termDays: 0,
        newRentPrice: editableMoney(contract.rentPrice),
        newDepositMoney: editableMoney(contract.depositMoney),
        paymentMethodCode: 'quarterly',
        advanceDays: contract.advanceDays ?? 15,
        freeRentDays: 0,
        contractType:
          contract.contractType === 'PAPER_ARCHIVE' ? 'PAPER_ARCHIVE' : 'STANDARD_ELECTRONIC',
        templateId: '',
        internalRemark: '',
        displayRemark: '',
      });
    }
    wasOpen.current = open;
  }, [contract, nextStart, today]);

  // hint 晚到时起始日由空变为有值：按当前租期（默认 1 年）重算结束日；之后快捷年限和年月日仍走 syncEndFromTerm。
  useEffect(() => {
    const becameAvailable = prevNextStart.current === '' && nextStart !== '';
    prevNextStart.current = nextStart;
    if (!contract || !becameAvailable) return;
    setForm((prev) => ({
      ...prev,
      newContractEnd: calculateEndDateByTerm(nextStart, prev.termYears, prev.termMonths, prev.termDays),
    }));
  }, [contract, nextStart]);

  // 早续约确认框：contractEnd 被打码时用 renewalStartDate 前一天作为原到期日；显示仍用 nextStart。
  const originalEndForEarly = contract
    ? isMoneyRedacted(contract.contractEnd)
      ? hintData?.renewalStartDate
        ? previousRenewContractEnd(hintData.renewalStartDate)
        : ''
      : contract.contractEnd
    : '';
  useEffect(() => {
    if (!contract || earlyConfirmOpen || earlyConfirmDismissed) return;
    if (!originalEndForEarly || !shouldShowEarlyRenewConfirm(originalEndForEarly, today)) return;
    setEarlyConfirmOpen(true);
  }, [contract, originalEndForEarly, today, earlyConfirmOpen, earlyConfirmDismissed]);

  if (!contract) return null;

  const priceUnit = contract.priceUnit ?? 'PER_MONTH';
  const topUpDeposit = depositIncrease(contract.depositMoney ?? '', form.newDepositMoney);
  const topUpLabel = moneyHidden ? REDACTED_MONEY : topUpDeposit ?? '—';

  const syncEndFromTerm = (years: number, months: number, days: number) => {
    const end = calculateEndDateByTerm(nextStart, years, months, days);
    setForm((prev) => ({ ...prev, newContractEnd: end, termYears: years, termMonths: months, termDays: days }));
  };

  // 与 renewContract 共用合同分期试算。应收日为期首，提前天数单独保存在合同上。
  const buildPreviewBody = (depositDifference: string) => {
    const paymentMethodNumber =
      form.paymentMethodCode === 'quarterly'
        ? 3
        : form.paymentMethodCode === 'half_yearly' || form.paymentMethodCode === 'semi_annual'
          ? 6
          : form.paymentMethodCode === 'yearly' || form.paymentMethodCode === 'annual'
            ? 12
            : form.paymentMethodCode === 'one_time'
              ? 0
              : 1;
    // 同时带全房通字段，让续约预览走新账单引擎（押金单列、首期应收日=新起租日）。
    return {
      rentType: 'TENANT_RECEIVABLE',
      previewPurpose: 'RENEWAL',
      businessType: contract.businessType ?? 'WHOLE',
      housingId: contract.housingId,
      roomId: contract.roomId,
      contractStart: nextStart,
      contractEnd: form.newContractEnd,
      leaseStarttime: nextStart,
      leaseEndtime: form.newContractEnd,
      rentPrice: normalizeMoneyInput(form.newRentPrice),
      leasePrice: normalizeMoneyInput(form.newRentPrice),
      priceUnit,
      depositMoney: depositDifference,
      paymentMethodCode: form.paymentMethodCode,
      paymentMethod: paymentMethodNumber,
      beforePostpone: contract.advanceType ?? 'ADVANCE',
      advanceDay: form.advanceDays,
      fixedDay: contract.fixedDay ?? null,
      freeRentDays: form.freeRentDays,
      applyEarnestDeduction: false,
    };
  };

  const buildRenewBody = () => ({
    newContractEnd: form.newContractEnd,
    newRentPrice: normalizeMoneyInput(form.newRentPrice),
    priceUnit,
    newDepositMoney: normalizeMoneyInput(form.newDepositMoney),
    paymentMethodCode: form.paymentMethodCode,
    freeRentDays: Number(form.freeRentDays || 0),
    version: contract.version,
    contractType: form.contractType,
    ...(form.templateId ? { templateId: form.templateId } : {}),
    ...(form.internalRemark.trim() ? { internalRemark: form.internalRemark.trim() } : {}),
    advanceDays: form.advanceDays,
  });

  const handlePreviewBills = async () => {
    if (!nextStart) {
      setModalError('无法获取原合同到期日，不能办理续约');
      return;
    }
    if (moneyHidden) {
      setModalError('当前账号不可见租金押金，不能办理续约');
      return;
    }
    if (topUpDeposit === null) {
      setModalError('请输入有效的房屋押金（最多两位小数）');
      return;
    }
    setModalError(null);
    setLoading(true);
    try {
      const preview = await apiRequest<ContractBillPreviewResponse>('/api/v1/contracts/preview-bills', {
        method: 'POST',
        body: buildPreviewBody(topUpDeposit),
      });
      setBillPreview(preview.data);
      setStep('preview');
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleOpenHint = async () => {
    setLoading(true);
    try {
      const hint = await apiRequest<RenewalHintData>(`/api/v1/contracts/${contract.id}/renewal-hint`);
      setRenewalHint(hint.data);
      setStep('hint');
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitRenew = async () => {
    onBeforeSubmit?.();
    setLoading(true);
    setModalError(null);
    try {
      await apiRequest(`/api/v1/contracts/${contract.id}/renew`, {
        method: 'POST',
        withIdempotency: true,
        body: buildRenewBody(),
      });
      onCompleted(`合同 ${contract.contractNo} 已续约生成新期次账单`);
      onClose();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const headerMeta = [contract.propertyAddressSnapshot, contract.roomNumberSnapshot].filter(Boolean).join(' · ');

  const overlays = (
    <>
      {earlyConfirmOpen && !earlyConfirmDismissed && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[#191b2e]/45 p-4">
          <div className="max-w-md rounded-[14px] bg-white p-5 shadow-xl">
            <p className="text-[13px] leading-relaxed text-[#3d4a5c]">
              {EARLY_RENEW_CONFIRM_PREFIX}
              {nextStart} 开始!
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="mw-btn-secondary px-3 py-2 text-[13px]"
                onClick={() => {
                  setEarlyConfirmOpen(false);
                  onClose();
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="mw-btn-primary px-3 py-2 text-[13px]"
                onClick={() => {
                  setEarlyConfirmDismissed(true);
                  setEarlyConfirmOpen(false);
                }}
              >
                继续
              </button>
            </div>
          </div>
        </div>
      )}
      {step === 'hint' && renewalHint && (
        <RenewalHintDialog
          hint={renewalHint}
          tenantName={contract.counterpartyNameSnapshot ?? '租客'}
          onClose={() => setStep('preview')}
          onContinue={() => void handleSubmitRenew()}
        />
      )}
    </>
  );

  if (step === 'preview' && billPreview) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
        <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-[20px] bg-white p-5 shadow-2xl">
          <ContractBillPreviewStep
            preview={billPreview}
            submitting={loading}
            error={modalError}
            onBack={() => setStep('form')}
            onCancel={onClose}
            onConfirmSubmit={() => void handleOpenHint()}
          />
        </div>
      </div>
    );
  }

  return (
    <QftFormDialog
      open
      title="租客续约"
      headerMeta={headerMeta || contract.contractNo}
      dirty={false}
      busy={loading}
      onClose={onClose}
      overlays={overlays}
      actions={(requestClose) => (
        <>
          <button type="button" className="mw-btn-secondary px-4 py-2 text-[13px]" onClick={requestClose}>
            关闭
          </button>
          <button
            type="button"
            className="mw-btn-primary px-4 py-2 text-[13px] font-medium disabled:opacity-50"
            disabled={moneyHidden || loading || !nextStart}
            onClick={() => void handlePreviewBills()}
          >
            核对账单
          </button>
        </>
      )}
    >
      {modalError && (
        <div className="mb-3 rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] p-2.5 text-[12px] text-[#a43e42]">{modalError}</div>
      )}
      <section className="mb-4">
        <h4 className="mb-2 text-[13px] font-semibold text-[#191b2e]">租客信息</h4>
        <div className="grid grid-cols-2 gap-2 text-[12px] text-[#526077]">
          <span>租客姓名：{contract.counterpartyNameSnapshot ?? '—'}</span>
          <span>业务员：{contract.salesmanName ?? '当前用户'}</span>
        </div>
      </section>

      <section className="space-y-3">
        <h4 className="text-[13px] font-semibold text-[#191b2e]">租赁信息</h4>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[12px] font-medium text-[#526077]">合同时间 · 起始日</label>
            <input readOnly value={nextStart} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#e8edf2] bg-[#f6f8fa] px-2.5 text-[13px]" />
          </div>
          <div>
            <label className="text-[12px] font-medium text-[#526077]">结束日期 *</label>
            <input
              type="date"
              required
              value={form.newContractEnd}
              onChange={(e) => setForm({ ...form, newContractEnd: e.target.value })}
              className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
            />
          </div>
        </div>
        {startDateNotice && <p className="text-[11px] text-[#a43e42]">{startDateNotice}</p>}

        <div>
          <span className="text-[12px] font-medium text-[#526077]">合同类型 *</span>
          <div className="mt-1 flex gap-2">
            {(['STANDARD_ELECTRONIC', 'PAPER_ARCHIVE'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setForm({ ...form, contractType: t })}
                className={`rounded-[8px] border px-3 py-1.5 text-[12px] ${form.contractType === t ? 'border-[#2d6cdf] bg-[#eef4ff] text-[#2d6cdf]' : 'border-[#dce4ec]'}`}
              >
                {t === 'STANDARD_ELECTRONIC' ? '电子合同' : '纸质合同'}
              </button>
            ))}
            <span className="self-center text-[11px] text-[#9aa7b8]">电子签（未接入）</span>
          </div>
        </div>

        <div>
          <label className="text-[12px] font-medium text-[#526077]">选择模板</label>
          <MwSelect
            size="md"
            value={form.templateId}
            onChange={(e) => setForm({ ...form, templateId: e.target.value })}
            className="mt-1 w-full"
          >
            <option value="">示例租客合同模板（待采集可选项）</option>
            {(Array.isArray(templatesQuery.data) ? templatesQuery.data : []).map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {tpl.templateName}
              </option>
            ))}
          </MwSelect>
        </div>

        <div>
          <span className="text-[12px] font-medium text-[#526077]">租赁期限 *</span>
          <div className="mt-1 grid grid-cols-3 gap-2">
            <input
              type="number"
              min={0}
              value={form.termYears}
              onChange={(e) => syncEndFromTerm(Number(e.target.value), form.termMonths, form.termDays)}
              className="h-[36px] rounded-[8px] border border-[#dce4ec] px-2 text-[13px]"
              aria-label="年"
            />
            <input
              type="number"
              min={0}
              value={form.termMonths}
              onChange={(e) => syncEndFromTerm(form.termYears, Number(e.target.value), form.termDays)}
              className="h-[36px] rounded-[8px] border border-[#dce4ec] px-2 text-[13px]"
              aria-label="月"
            />
            <input
              type="number"
              min={0}
              value={form.termDays}
              onChange={(e) => syncEndFromTerm(form.termYears, form.termMonths, Number(e.target.value))}
              className="h-[36px] rounded-[8px] border border-[#dce4ec] px-2 text-[13px]"
              aria-label="天"
            />
          </div>
          <div className="mt-2 flex gap-2">
            {[1, 2, 3].map((y) => (
              <button key={y} type="button" className="rounded-[8px] border border-[#dce4ec] px-2.5 py-1 text-[12px]" onClick={() => syncEndFromTerm(y, 0, 0)}>
                {y}年
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[12px] font-medium text-[#526077]">出房价格（{PRICE_UNIT_LABELS[priceUnit]}）*</label>
            <input
              required
              disabled={moneyHidden}
              value={moneyHidden ? REDACTED_MONEY : form.newRentPrice}
              onChange={(e) => setForm({ ...form, newRentPrice: e.target.value })}
              className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px] disabled:bg-[#f6f8fa]"
            />
          </div>
          <div>
            <label className="text-[12px] font-medium text-[#526077]">房屋押金（元）*</label>
            <input
              required
              disabled={moneyHidden}
              value={moneyHidden ? REDACTED_MONEY : form.newDepositMoney}
              onChange={(e) => setForm({ ...form, newDepositMoney: e.target.value })}
              className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px] disabled:bg-[#f6f8fa]"
            />
            <p className="mt-1 text-[11px] text-[#7a8799]">租客应补押金：{topUpLabel}元</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[12px] font-medium text-[#526077]">提前付租</label>
            <AdvancePayRow advanceDays={form.advanceDays} onChange={(advanceDays) => setForm({ ...form, advanceDays })} />
          </div>
          <div>
            <label className="text-[12px] font-medium text-[#526077]">缴费方式 *</label>
            <MwSelect
              size="md"
              value={form.paymentMethodCode}
              onChange={(e) => setForm({ ...form, paymentMethodCode: e.target.value })}
              className="mt-1 w-full"
            >
              {PAYMENT_OPTIONS.map((o) => (
                <option key={o.code} value={o.code}>
                  {o.label}
                </option>
              ))}
            </MwSelect>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[12px] font-medium text-[#526077]">业务员 *</label>
            <input readOnly value={contract.salesmanName ?? '当前用户（待接入选择）'} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#e8edf2] bg-[#f6f8fa] px-2 text-[12px]" />
          </div>
          <div>
            <label className="text-[12px] font-medium text-[#526077]">
              推迟天数（待复核，提交映射赠送天数 freeRentDays）
            </label>
            <div className="mt-1 flex items-center gap-2">
              <input
                type="number"
                min={0}
                value={form.freeRentDays}
                onChange={(e) => setForm({ ...form, freeRentDays: Number(e.target.value) })}
                className="h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 text-[13px]"
              />
              <span className="text-[12px] text-[#526077]">天</span>
            </div>
          </div>
        </div>

        <div>
          <label className="text-[12px] font-medium text-[#526077]">合同性质</label>
          <input readOnly value="续约合同" className="mt-1 h-[36px] w-full rounded-[8px] border border-[#e8edf2] bg-[#f6f8fa] px-2 text-[13px]" />
        </div>

        <div>
          <label className="text-[12px] font-medium text-[#526077]">递增约定</label>
          <MwSelect size="md" disabled value="0" className="mt-1 w-full">
            <option value="0">无递增（选项待采集）</option>
          </MwSelect>
          <p className="mt-1 text-[11px] text-[#9aa7b8]">待接入：无对应列，不提交</p>
        </div>

        <PendingSection title="租客其他押金" />
        <PendingSection title="续约前的其他零星" />
        <PendingSection title="租客其他付费信息" />
        <PendingSection title="租客其他信息" />

        <div>
          <label className="text-[12px] font-medium text-[#526077]">备注信息</label>
          <textarea
            value={form.displayRemark}
            readOnly
            placeholder="对当前租约的补充，可添加到合同中展示（待接入，不提交）"
            className="mt-1 min-h-[64px] w-full rounded-[8px] border border-[#e8edf2] bg-[#f6f8fa] px-2 py-1.5 text-[12px]"
          />
        </div>
        <div>
          <label className="text-[12px] font-medium text-[#526077]">内部备注</label>
          <textarea
            value={form.internalRemark}
            onChange={(e) => setForm({ ...form, internalRemark: e.target.value })}
            placeholder="一般不对外展示，用于内部查看"
            maxLength={1500}
            className="mt-1 min-h-[64px] w-full rounded-[8px] border border-[#dce4ec] px-2 py-1.5 text-[12px]"
          />
        </div>
      </section>
    </QftFormDialog>
  );
}

function AdvancePayRow({ advanceDays, onChange }: { advanceDays: number; onChange: (n: number) => void }) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <span className="text-[12px] text-[#526077]">提前</span>
      <input
        type="number"
        min={0}
        value={advanceDays}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-[36px] w-16 rounded-[8px] border border-[#dce4ec] px-2 text-[13px]"
      />
      <span className="text-[12px] text-[#526077]">天付租</span>
      {[15, 30].map((d) => (
        <button key={d} type="button" className="rounded-[8px] border border-[#dce4ec] px-2 py-1 text-[11px]" onClick={() => onChange(d)}>
          {d}天
        </button>
      ))}
    </div>
  );
}

function PendingSection({ title }: { title: string }) {
  return (
    <div className="rounded-[10px] border border-dashed border-[#dce4ec] px-3 py-2">
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-medium text-[#526077]">{title}</span>
        <button type="button" disabled className="text-[11px] text-[#2d6cdf] opacity-60">
          添加（待接入）
        </button>
      </div>
      <p className="mt-1 text-[11px] text-[#9aa7b8]">待接入：不写入请求体</p>
    </div>
  );
}
