'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { QftFormDialog, QftFormSection } from './qft-form-dialog';
import {
  DEPOSIT_DATE_QUICK_OPTIONS,
  DEPOSIT_LEASE_TERM_OPTIONS,
  DEPOSIT_PAYMENT_METHOD_OPTIONS,
  DEPOSIT_PAYMENT_MODE_OPTIONS,
  formatDateTimeText,
  resolveAgreedDeposit,
  resolveContractEnd,
  resolveDepositDateQuick,
  toDateInput,
  type DepositLeaseTermCode,
  type DepositPaymentMethodCode,
  type DepositPaymentMode,
} from './qft-room-action-forms';
import { flattenOrgTree, type OrgTreeNode } from '@/components/property/property-labels';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';

interface QftAddDepositDialogProps {
  open: boolean;
  roomId: string;
  roomLabel: string;
  propertyAddress: string;
  defaultSalesmanMemberId?: string | null;
  initialPaymentMode?: DepositPaymentMode;
  onClose: () => void;
  onSuccess?: (message: string) => void;
}

function RequiredLabel({ children, required = false }: { children: React.ReactNode; required?: boolean }) {
  return (
    <span className="mb-1 block text-[#647189]">
      {required && <span className="text-[#e11d48]">*</span>}
      {children}
    </span>
  );
}

export function QftAddDepositDialog({
  open,
  roomId,
  roomLabel,
  propertyAddress,
  defaultSalesmanMemberId,
  initialPaymentMode = 'OFFLINE',
  onClose,
  onSuccess,
}: QftAddDepositDialogProps) {
  const { profile } = useAuth();
  const [now] = useState(() => new Date());
  const [depositAmount, setDepositAmount] = useState('');
  const [validUntil, setValidUntil] = useState(() => toDateInput(resolveDepositDateQuick('TOMORROW')));
  const [paymentMode, setPaymentMode] = useState<DepositPaymentMode>(initialPaymentMode);
  const [customerName, setCustomerName] = useState('');
  const [idType, setIdType] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [contractStart, setContractStart] = useState(() => toDateInput(new Date()));
  const [customerPhone, setCustomerPhone] = useState('');
  const [leaseTermCode, setLeaseTermCode] = useState<DepositLeaseTermCode>('ONE_YEAR');
  const [agreedRent, setAgreedRent] = useState('');
  const [paymentMethodCode, setPaymentMethodCode] = useState<DepositPaymentMethodCode>('quarterly');
  const [agreedDeposit, setAgreedDeposit] = useState('');
  const [salesmanMemberId, setSalesmanMemberId] = useState(defaultSalesmanMemberId || '');
  const [giftDays, setGiftDays] = useState('0');
  const [helperMemberId, setHelperMemberId] = useState('');
  const [contractEnd, setContractEnd] = useState(() => resolveContractEnd(toDateInput(new Date()), 'ONE_YEAR'));
  const [remark, setRemark] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: orgTree } = useQuery({
    queryKey: ['org-tree', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<OrgTreeNode[]>('/api/v1/org/tree')).data,
  });
  const members = useMemo(() => flattenOrgTree(orgTree ?? []).members, [orgTree]);
  const memberOptions = useMemo(
    () => members.map((member) => ({ value: member.id, label: `${member.displayName}${member.storeName ? `（${member.storeName}）` : ''}` })),
    [members],
  );

  useEffect(() => {
    if (!salesmanMemberId && profile?.memberId) setSalesmanMemberId(profile.memberId);
  }, [profile?.memberId, salesmanMemberId]);

  useEffect(() => {
    setContractEnd(resolveContractEnd(contractStart, leaseTermCode));
  }, [contractStart, leaseTermCode]);

  const dirty = Boolean(
    depositAmount ||
      customerName ||
      idType ||
      idNumber ||
      customerPhone ||
      agreedRent ||
      agreedDeposit ||
      remark ||
      helperMemberId ||
      giftDays !== '0',
  );

  const validate = (): string | null => {
    if (!depositAmount) return '请输入定金金额';
    if (!customerName.trim()) return '请输入客户姓名';
    if (!idType.trim()) return '请输入证件类型';
    if (!idNumber.trim()) return '请输入证件号';
    if (!customerPhone.trim()) return '请输入联系电话';
    if (!agreedRent) return '请输入约定房租';
    if (!agreedDeposit) return '请输入约定押金';
    if (!salesmanMemberId) return '请选择业务员';
    if (!contractEnd) return '请输入合同结束';
    return null;
  };

  const submit = async () => {
    const message = validate();
    if (message) {
      setError(message);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/v1/rooms/${roomId}/deposit-records`, {
        method: 'POST',
        body: {
          depositAmount: normalizeMoneyInput(depositAmount),
          depositAt: now.toISOString(),
          validUntil,
          paymentMode,
          customerName: customerName.trim(),
          idType: idType.trim(),
          idNumber: idNumber.trim(),
          contractStart,
          customerPhone: customerPhone.trim(),
          leaseTermCode,
          agreedRent: normalizeMoneyInput(agreedRent),
          paymentMethodCode,
          agreedDeposit: normalizeMoneyInput(agreedDeposit),
          salesmanMemberId,
          giftDays: Number(giftDays) || 0,
          helperMemberId: helperMemberId || null,
          contractEnd,
          remark: remark.trim() || null,
        },
      });
      onSuccess?.(
        paymentMode === 'ONLINE'
          ? '已保存定金记录；线上收款通道未接入，未发起真实收款'
          : '已保存定金记录',
      );
      onClose();
    } catch (err) {
      setError((err as Error).message || '保存定金失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <QftFormDialog
      open={open}
      title="添加定金"
      headerMeta={<span className="text-[11.5px] text-[#8b8fa3]">{roomLabel}</span>}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      actions={(requestClose) => (
        <div className="flex justify-end gap-2">
          <button type="button" onClick={requestClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
            关闭
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void submit()}
            className="mw-btn-primary px-4 py-2 text-[13px] font-medium disabled:opacity-50"
          >
            保存
          </button>
        </div>
      )}
    >
      <QftFormSection title="定金信息">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div data-required="true">
            <label className="text-[12px]">
              <RequiredLabel required>定金金额</RequiredLabel>
              <input
                required
                value={depositAmount}
                onChange={(event) => setDepositAmount(event.target.value)}
                placeholder="请输入定金金额"
                inputMode="decimal"
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono"
              />
            </label>
            <div className="mt-1 flex gap-1">
              {['500', '1000'].map((amount) => (
                <button
                  key={amount}
                  type="button"
                  onClick={() => setDepositAmount(amount)}
                  className="rounded border border-[#dce4ec] bg-[#f7f9fc] px-2 py-0.5 text-[11px] text-[#245ce5]"
                >
                  {amount}
                </button>
              ))}
            </div>
          </div>
          <label className="text-[12px]" data-required="true" data-readonly="true">
            <RequiredLabel required>交定时间</RequiredLabel>
            <input readOnly disabled value={formatDateTimeText(now)} className="h-9 w-full rounded-[8px] border border-[#e5ebf3] bg-[#f7f9fc] px-2.5 text-[13px] text-[#526077]" />
          </label>
          <div data-required="true">
            <label className="text-[12px]">
              <RequiredLabel required>定金有效期</RequiredLabel>
              <input
                required
                type="date"
                value={validUntil}
                onChange={(event) => setValidUntil(event.target.value)}
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              />
            </label>
            <div className="mt-1 flex flex-wrap gap-1">
              {DEPOSIT_DATE_QUICK_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  onClick={() => setValidUntil(toDateInput(resolveDepositDateQuick(option.key)))}
                  className="rounded border border-[#dce4ec] bg-[#f7f9fc] px-2 py-0.5 text-[11px] text-[#245ce5]"
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <label className="text-[12px]">
            <RequiredLabel>收款模式</RequiredLabel>
            <select
              value={paymentMode}
              onChange={(event) => setPaymentMode(event.target.value as DepositPaymentMode)}
              className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
            >
              {DEPOSIT_PAYMENT_MODE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {paymentMode === 'ONLINE' && (
          <p className="mt-2 rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2 text-[11.5px] text-[#9a5b10]">
            线上收款通道未接入：本次仅记录收款模式，不发起真实收款。
          </p>
        )}
      </QftFormSection>

      <QftFormSection title="客户信息">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="text-[12px]" data-required="true">
            <RequiredLabel required>客户姓名</RequiredLabel>
            <input required value={customerName} onChange={(event) => setCustomerName(event.target.value)} placeholder="请输入客户姓名" className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
          </label>
          <label className="text-[12px]" data-required="true">
            <RequiredLabel required>证件类型</RequiredLabel>
            <input required value={idType} onChange={(event) => setIdType(event.target.value)} placeholder="请输入证件类型（选项待采集）" className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
          </label>
          <label className="text-[12px]" data-required="true">
            <RequiredLabel required>证件号</RequiredLabel>
            <input required value={idNumber} onChange={(event) => setIdNumber(event.target.value)} placeholder="请输入证件号" className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono" />
          </label>
          <div data-required="true">
            <label className="text-[12px]">
              <RequiredLabel required>合同起算</RequiredLabel>
              <input required type="date" value={contractStart} onChange={(event) => setContractStart(event.target.value)} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
            </label>
            <div className="mt-1 flex flex-wrap gap-1">
              {DEPOSIT_DATE_QUICK_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  onClick={() => setContractStart(toDateInput(resolveDepositDateQuick(option.key)))}
                  className="rounded border border-[#dce4ec] bg-[#f7f9fc] px-2 py-0.5 text-[11px] text-[#245ce5]"
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <label className="text-[12px]" data-required="true">
            <RequiredLabel required>联系电话</RequiredLabel>
            <input required value={customerPhone} onChange={(event) => setCustomerPhone(event.target.value)} placeholder="请输入联系电话" className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono" />
          </label>
          <div data-required="true">
            <label className="text-[12px]">
              <RequiredLabel required>租赁期限</RequiredLabel>
              <select
                value={leaseTermCode}
                onChange={(event) => setLeaseTermCode(event.target.value as DepositLeaseTermCode)}
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              >
                {DEPOSIT_LEASE_TERM_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="mt-1 flex flex-wrap gap-1">
              {DEPOSIT_LEASE_TERM_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setLeaseTermCode(option.value)}
                  className="rounded border border-[#dce4ec] bg-[#f7f9fc] px-2 py-0.5 text-[11px] text-[#245ce5]"
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <label className="text-[12px]" data-required="true">
            <RequiredLabel required>约定房租</RequiredLabel>
            <input required value={agreedRent} onChange={(event) => setAgreedRent(event.target.value)} placeholder="请输入约定房租" inputMode="decimal" className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono" />
          </label>
          <div data-required="true">
            <label className="text-[12px]">
              <RequiredLabel required>缴费方式</RequiredLabel>
              <select
                value={paymentMethodCode}
                onChange={(event) => setPaymentMethodCode(event.target.value as DepositPaymentMethodCode)}
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              >
                {DEPOSIT_PAYMENT_METHOD_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="mt-1 flex flex-wrap gap-1">
              {DEPOSIT_PAYMENT_METHOD_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setPaymentMethodCode(option.value)}
                  className="rounded border border-[#dce4ec] bg-[#f7f9fc] px-2 py-0.5 text-[11px] text-[#245ce5]"
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <div data-required="true">
            <label className="text-[12px]">
              <RequiredLabel required>约定押金</RequiredLabel>
              <input
                required
                value={agreedDeposit}
                onChange={(event) => setAgreedDeposit(event.target.value)}
                placeholder="请输入约定押金"
                inputMode="decimal"
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono"
              />
            </label>
            <div className="mt-1 flex flex-wrap gap-1">
              <button type="button" onClick={() => setAgreedDeposit(resolveAgreedDeposit(agreedRent, 1))} className="rounded border border-[#dce4ec] bg-[#f7f9fc] px-2 py-0.5 text-[11px] text-[#245ce5]">
                押一
              </button>
              <button type="button" onClick={() => setAgreedDeposit(resolveAgreedDeposit(agreedRent, 2))} className="rounded border border-[#dce4ec] bg-[#f7f9fc] px-2 py-0.5 text-[11px] text-[#245ce5]">
                押二
              </button>
            </div>
          </div>
          <label className="text-[12px]" data-required="true">
            <RequiredLabel required>业务员</RequiredLabel>
            <select required value={salesmanMemberId} onChange={(event) => setSalesmanMemberId(event.target.value)} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]">
              <option value="">请选择业务员</option>
              {memberOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[12px]">
            <RequiredLabel>赠送天数</RequiredLabel>
            <input value={giftDays} onChange={(event) => setGiftDays(event.target.value)} inputMode="numeric" className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono" />
          </label>
          <label className="text-[12px]">
            <RequiredLabel>协助人员</RequiredLabel>
            <select value={helperMemberId} onChange={(event) => setHelperMemberId(event.target.value)} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]">
              <option value="">请选择协助人员</option>
              {memberOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[12px]" data-required="true">
            <RequiredLabel required>合同结束</RequiredLabel>
            <input required type="date" value={contractEnd} onChange={(event) => setContractEnd(event.target.value)} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
          </label>
        </div>
      </QftFormSection>

      <QftFormSection title="其他付费信息">
        <p className="text-[12px] text-[#8b8fa3]">暂无信息</p>
      </QftFormSection>

      <QftFormSection title="备注信息">
        <textarea
          value={remark}
          onChange={(event) => setRemark(event.target.value)}
          placeholder="请输入备注信息"
          className="min-h-[80px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 py-2 text-[13px]"
        />
      </QftFormSection>
      <p className="text-[11px] text-[#8b8fa3]">物业地址：{propertyAddress}</p>
      {error && <p className="text-[12px] text-[#a43e42]">{error}</p>}
    </QftFormDialog>
  );
}