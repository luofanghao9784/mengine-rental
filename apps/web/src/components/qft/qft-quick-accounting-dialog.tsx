'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { QftFormDialog, QftFormSection } from './qft-form-dialog';
import { QftAttachmentUploader, type QftAttachmentValue } from './qft-attachment-uploader';
import {
  QUICK_ACCOUNTING_BUSINESS_TYPE_OPTIONS,
  QUICK_ACCOUNTING_COUNTERPARTY_TYPE_OPTIONS,
  QUICK_ACCOUNTING_TRADE_METHOD_OPTIONS,
  normalizeQuickAccountingMoney,
  quickAccountingTotals,
  toDateInput,
  type QuickAccountingRowDraft,
} from './qft-room-action-forms';
import { useWorkStores } from '@/lib/work-stores';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';

interface FeeSubjectOption {
  id: string;
  groupCode: string;
  subjectCode: string;
  subjectName: string;
}

interface QftQuickAccountingDialogProps {
  open: boolean;
  roomId: string;
  houseCode: string;
  roomLabel: string;
  propertyAddress: string;
  defaultStoreId: string;
  defaultBusinessType: 'WHOLE' | 'JOINT' | 'CENTRALIZED';
  defaultCounterpartyName?: string | null;
  defaultPhone?: string | null;
  onClose: () => void;
  onSuccess?: (message: string) => void;
}

function newRow(feeSubjectId = ''): QuickAccountingRowDraft {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    direction: 'RECEIVABLE',
    feeSubjectId,
    reason: '',
    receivableAmount: '',
    realAmount: '',
  };
}

function RequiredLabel({ children, required = false }: { children: React.ReactNode; required?: boolean }) {
  return (
    <span className="mb-1 block text-[#647189]">
      {required && <span className="text-[#e11d48]">*</span>}
      {children}
    </span>
  );
}

export function QftQuickAccountingDialog({
  open,
  roomId,
  houseCode,
  roomLabel,
  propertyAddress,
  defaultStoreId,
  defaultBusinessType,
  defaultCounterpartyName,
  defaultPhone,
  onClose,
  onSuccess,
}: QftQuickAccountingDialogProps) {
  const { data: feeSubjects } = useQuery({
    queryKey: ['fee-subjects'],
    enabled: open,
    queryFn: async () => (await apiRequest<FeeSubjectOption[]>('/api/v1/finance/fee-subjects')).data,
  });
  const { data: stores } = useWorkStores();

  const [businessType, setBusinessType] = useState(defaultBusinessType);
  const [counterpartyType, setCounterpartyType] = useState('TENANT');
  const [counterpartyName, setCounterpartyName] = useState(defaultCounterpartyName || '');
  const [storeId, setStoreId] = useState(defaultStoreId);
  const [phone, setPhone] = useState(defaultPhone || '');
  const [billPeriod, setBillPeriod] = useState('');
  const [settled, setSettled] = useState(true);
  const [tradeDate, setTradeDate] = useState(() => toDateInput(new Date()));
  const [entryDate, setEntryDate] = useState(() => toDateInput(new Date()));
  const [paymentMethodCode, setPaymentMethodCode] = useState('cash');
  const [images, setImages] = useState<QftAttachmentValue[]>([]);
  const [remark, setRemark] = useState('');
  const [rows, setRows] = useState<QuickAccountingRowDraft[]>(() => [newRow()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const defaultFeeSubjectId = feeSubjects?.[0]?.id ?? '';
  useEffect(() => {
    if (!defaultFeeSubjectId) return;
    setRows((prev) => prev.map((row) => (row.feeSubjectId ? row : { ...row, feeSubjectId: defaultFeeSubjectId })));
  }, [defaultFeeSubjectId]);

  const totals = useMemo(() => quickAccountingTotals(rows, settled), [rows, settled]);
  const dirty = Boolean(
    businessType !== defaultBusinessType ||
      counterpartyType !== 'TENANT' ||
      counterpartyName !== (defaultCounterpartyName || '') ||
      storeId !== defaultStoreId ||
      phone !== (defaultPhone || '') ||
      billPeriod ||
      settled !== true ||
      remark ||
      images.length ||
      rows.some((row) => row.receivableAmount || row.realAmount || row.reason),
  );

  const updateRow = (key: string, patch: Partial<QuickAccountingRowDraft>) => {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const validate = (generateFlow: boolean): string | null => {
    if (!counterpartyName.trim()) return '请输入交易人';
    if (!storeId) return '请选择入账店面';
    for (const row of rows) {
      if (!row.feeSubjectId) return '请选择明细';
      if (!row.receivableAmount || Number(row.receivableAmount) <= 0) return '请输入应收付金额';
      if (settled && row.realAmount && Number(row.realAmount) > Number(row.receivableAmount)) {
        return '实收付金额不能大于应收付金额';
      }
    }
    if (settled && generateFlow && Number(totals.totalReal) <= 0) {
      return '保存（生成流水）需要填写实收付金额';
    }
    return null;
  };

  const submit = async (generateFlow: boolean) => {
    const message = validate(generateFlow);
    if (message) {
      setError(message);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = {
        businessType,
        counterpartyType,
        propertyAddress,
        counterpartyName: counterpartyName.trim(),
        storeId,
        phone: phone.trim() || undefined,
        billPeriod: billPeriod.trim() || undefined,
        settled,
        tradeDate,
        entryDate: settled ? entryDate : undefined,
        paymentMethodCode: settled ? paymentMethodCode : undefined,
        imageUrls: images.map((item) => item.url),
        remark: remark.trim() || null,
        rows: rows.map((row) => ({
          direction: row.direction,
          feeSubjectId: row.feeSubjectId,
          reason: row.reason.trim() || undefined,
          receivableAmount: normalizeMoneyInput(row.receivableAmount),
          realAmount: normalizeQuickAccountingMoney(settled ? row.realAmount || '0' : '0'),
        })),
        generateFlow,
      };
      const res = await apiRequest<{ totalReceivable: string; totalReal: string; remaining: string }>(
        `/api/v1/rooms/${roomId}/quick-accounting`,
        { method: 'POST', body },
      );
      onSuccess?.(
        `快速记账已保存：应收付合计 ¥${res.data.totalReceivable}，实收付 ¥${res.data.totalReal}，剩余待收付 ¥${res.data.remaining}`,
      );
      onClose();
    } catch (err) {
      setError((err as Error).message || '保存快速记账失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <QftFormDialog
      open={open}
      title="快速记账"
      headerMeta={<span className="text-[11.5px] text-[#8b8fa3]">{houseCode} · {roomLabel}</span>}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      actions={(requestClose) => (
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={requestClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
            取消
          </button>
          {settled ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void submit(false)}
                className="mw-btn-secondary px-3.5 py-2 text-[13px] font-medium disabled:opacity-50"
              >
                保存（不生成流水）
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void submit(true)}
                className="mw-btn-primary px-4 py-2 text-[13px] font-medium disabled:opacity-50"
              >
                保存（生成流水）
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void submit(false)}
              className="mw-btn-primary px-4 py-2 text-[13px] font-medium disabled:opacity-50"
            >
              保存
            </button>
          )}
        </div>
      )}
    >
      <QftFormSection title="业务信息">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="text-[12px]">
            <RequiredLabel>业务类型</RequiredLabel>
            <select value={businessType} onChange={(event) => setBusinessType(event.target.value as typeof businessType)} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]">
              {QUICK_ACCOUNTING_BUSINESS_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[12px]">
            <RequiredLabel>交易人类型</RequiredLabel>
            <select value={counterpartyType} onChange={(event) => setCounterpartyType(event.target.value)} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]">
              {QUICK_ACCOUNTING_COUNTERPARTY_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[12px]" data-readonly="true">
            <RequiredLabel>物业地址</RequiredLabel>
            <input readOnly disabled value={propertyAddress} className="h-9 w-full rounded-[8px] border border-[#e5ebf3] bg-[#f7f9fc] px-2.5 text-[13px] text-[#526077]" />
          </label>
          <label className="text-[12px]">
            <RequiredLabel>交易人</RequiredLabel>
            <input value={counterpartyName} onChange={(event) => setCounterpartyName(event.target.value)} placeholder="请输入交易人" className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
          </label>
          <label className="text-[12px]">
            <RequiredLabel>入账店面</RequiredLabel>
            <select value={storeId} onChange={(event) => setStoreId(event.target.value)} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]">
              <option value="">请选择入账店面</option>
              {(stores ?? []).map((store) => (
                <option key={store.id} value={store.id}>
                  {store.storeName}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[12px]">
            <RequiredLabel>电话</RequiredLabel>
            <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="请输入电话" className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono" />
          </label>
          <label className="text-[12px]">
            <RequiredLabel>账单周期</RequiredLabel>
            <input value={billPeriod} onChange={(event) => setBillPeriod(event.target.value)} placeholder="请输入账单周期" className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
          </label>
          <label className="text-[12px]">
            <RequiredLabel>是否收付</RequiredLabel>
            <select value={settled ? 'SETTLED' : 'UNSETTLED'} onChange={(event) => setSettled(event.target.value === 'SETTLED')} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]">
              <option value="SETTLED">已收付</option>
              <option value="UNSETTLED">未收付</option>
            </select>
          </label>
          <label className="text-[12px]">
            <RequiredLabel>应收付日期</RequiredLabel>
            <input type="date" value={tradeDate} onChange={(event) => setTradeDate(event.target.value)} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
          </label>
        </div>
      </QftFormSection>

      <QftFormSection title="明细">
        <div className="overflow-x-auto">
          <table className="mw-qft-table min-w-[760px]">
            <thead className="bg-[#f7f9fc] text-[#526077]">
              <tr>
                {['收支类型', '明细', '种类/原因', '应收付金额', '实收付金额', '操作'].map((header) => (
                  <th key={header} className="px-2 py-2 text-left text-[11.5px] font-medium">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <td className="px-2 py-1.5">
                    <select value={row.direction} onChange={(event) => updateRow(row.key, { direction: event.target.value as QuickAccountingRowDraft['direction'] })} className="h-8 w-full rounded border border-[#dce4ec] px-1.5 text-[12px]">
                      <option value="RECEIVABLE">收</option>
                      <option value="PAYABLE">支</option>
                    </select>
                  </td>
                  <td className="px-2 py-1.5">
                    <select value={row.feeSubjectId} onChange={(event) => updateRow(row.key, { feeSubjectId: event.target.value })} className="h-8 w-full rounded border border-[#dce4ec] px-1.5 text-[12px]">
                      <option value="">请选择明细</option>
                      {(feeSubjects ?? []).map((subject) => (
                        <option key={subject.id} value={subject.id}>
                          [{subject.groupCode}] {subject.subjectName}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-1.5">
                    <input value={row.reason} onChange={(event) => updateRow(row.key, { reason: event.target.value })} placeholder="种类/原因" className="h-8 w-full rounded border border-[#dce4ec] px-1.5 text-[12px]" />
                  </td>
                  <td className="px-2 py-1.5">
                    <input value={row.receivableAmount} onChange={(event) => updateRow(row.key, { receivableAmount: event.target.value })} inputMode="decimal" className="h-8 w-full rounded border border-[#dce4ec] px-1.5 text-right font-mono text-[12px]" />
                  </td>
                  <td className="px-2 py-1.5">
                    {settled ? (
                      <input value={row.realAmount} onChange={(event) => updateRow(row.key, { realAmount: event.target.value })} inputMode="decimal" className="h-8 w-full rounded border border-[#dce4ec] px-1.5 text-right font-mono text-[12px]" />
                    ) : (
                      <span className="block text-center text-[12px] text-[#8b8fa3]">—</span>
                    )}
                  </td>
                  <td className="px-2 py-1.5">
                    <button
                      type="button"
                      aria-label="删除明细"
                      disabled={rows.length <= 1}
                      onClick={() => setRows((prev) => prev.filter((item) => item.key !== row.key))}
                      className="rounded p-1 text-[#a43e42] hover:bg-[#fff6f5] disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          type="button"
          onClick={() => setRows((prev) => [...prev, newRow(defaultFeeSubjectId)])}
          className="mt-2 inline-flex items-center gap-1 rounded border border-[#bfd6ff] bg-[#eef4ff] px-2.5 py-1 text-[12px] text-[#245ce5]"
        >
          <Plus className="h-3 w-3" />
          添加明细
        </button>
        <div className="mt-2 grid grid-cols-1 gap-2 text-[12px] sm:grid-cols-3">
          <p>
            <span className="text-[#647189]">应收付合计：</span>
            <span className="font-mono font-semibold">¥{totals.totalReceivable}</span>
          </p>
          <p>
            <span className="text-[#647189]">实收付合计：</span>
            <span className="font-mono font-semibold">¥{totals.totalReal}</span>
          </p>
          <p data-readonly="true">
            <span className="text-[#647189]">剩余待收付金额：</span>
            <span className="font-mono font-semibold text-[#245ce5]">¥{totals.remaining}</span>
          </p>
        </div>
      </QftFormSection>

      <QftFormSection title="收付信息">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {settled && (
            <label className="text-[12px]">
              <RequiredLabel>入账日期</RequiredLabel>
              <input type="date" value={entryDate} onChange={(event) => setEntryDate(event.target.value)} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
            </label>
          )}
          {settled && (
            <label className="text-[12px]">
              <RequiredLabel>交易方式</RequiredLabel>
              <select value={paymentMethodCode} onChange={(event) => setPaymentMethodCode(event.target.value)} className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]">
                {QUICK_ACCOUNTING_TRADE_METHOD_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="mt-3">
          <p className="mb-1 text-[12px] font-medium text-[#526077]">图片</p>
          <QftAttachmentUploader
            roomId={roomId}
            spaceTag="快速记账"
            value={images}
            onChange={setImages}
            maxCount={30}
            maxBytes={5 * 1024 * 1024}
            showLimits
            enableQr
          />
        </div>
        <label className="mt-3 block text-[12px]">
          <RequiredLabel>备注</RequiredLabel>
          <textarea
            value={remark}
            maxLength={5000}
            onChange={(event) => setRemark(event.target.value)}
            placeholder="请输入备注"
            className="min-h-[96px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 py-2 text-[13px]"
          />
          <span className="mt-1 block text-right text-[11px] text-[#8b8fa3]">{remark.length}/5000</span>
        </label>
      </QftFormSection>
      {error && <p className="text-[12px] text-[#a43e42]">{error}</p>}
    </QftFormDialog>
  );
}