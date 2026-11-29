'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ImagePlus, Plus, Trash2 } from 'lucide-react';
import { QftFormDialog, QftFormSection } from '@/components/qft/qft-form-dialog';
import { useWorkStores } from '@/lib/work-stores';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import {
  LEDGER_BUSINESS_TYPE_OPTIONS,
  LEDGER_COUNTERPARTY_TYPE_OPTIONS,
  ledgerDetailGroups,
  ledgerReasonCategories,
  ledgerTradeMethodOptions,
  type LedgerDirection,
} from './ledger-entry-options';

interface FeeSubjectOption {
  id: string;
  groupCode: string;
  subjectCode: string;
  subjectName: string;
}

interface LedgerEntryRow {
  key: string;
  direction: LedgerDirection;
  detail: string;
  reason: string;
  receivableAmount: string;
  realAmount: string;
}

interface LedgerEntryDialogProps {
  open: boolean;
  defaultStoreId?: string;
  defaultBusinessType?: 'WHOLE' | 'JOINT' | 'CENTRALIZED' | 'OTHER';
  onClose: () => void;
  onSuccess?: (message: string) => void;
}

interface LedgerImage {
  url: string;
  name: string;
}

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif']);
const MAX_IMAGE_COUNT = 30;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function todayInput() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function newRow(direction: LedgerDirection = 'RECEIVABLE'): LedgerEntryRow {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    direction,
    detail: '',
    reason: '',
    receivableAmount: '',
    realAmount: '',
  };
}

function money(value: string) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('无法读取图片'));
    };
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function LedgerImageUploader({
  value,
  onChange,
  disabled,
}: {
  value: LedgerImage[];
  onChange: (next: LedgerImage[]) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const addFiles = async (files: File[]) => {
    setError(null);
    if (disabled || files.length === 0) return;
    if (value.length + files.length > MAX_IMAGE_COUNT) {
      setError(`最多上传${MAX_IMAGE_COUNT}张`);
      return;
    }
    const next = [...value];
    try {
      for (const file of files) {
        if (!IMAGE_MIMES.has(file.type)) {
          throw new Error(`图片「${file.name}」仅支持 png、jpg、GIF 格式`);
        }
        if (file.size === 0 || file.size > MAX_IMAGE_BYTES) {
          throw new Error(`图片「${file.name}」不能为空且不可超过 5M`);
        }
        next.push({ url: await readFileAsDataUrl(file), name: file.name });
      }
      onChange(next);
    } catch (err) {
      setError((err as Error).message || '上传失败');
    }
  };

  return (
    <div
      className="space-y-2"
      onPaste={(event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length > 0) {
          event.preventDefault();
          void addFiles(files);
        }
      }}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/gif"
        data-max-count={MAX_IMAGE_COUNT}
        data-max-bytes={MAX_IMAGE_BYTES}
        className="hidden"
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = '';
          void addFiles(files);
        }}
      />
      <div className="flex flex-wrap items-start gap-2">
        <button
          type="button"
          disabled={disabled || value.length >= MAX_IMAGE_COUNT}
          onClick={() => inputRef.current?.click()}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) event.preventDefault();
          }}
          onDrop={(event) => {
            event.preventDefault();
            void addFiles(Array.from(event.dataTransfer.files));
          }}
          className="flex h-[104px] w-[126px] flex-col items-center justify-center rounded-[10px] border border-dashed border-[#c8d4e6] bg-[#f8fafd] px-2 text-center text-[11.5px] disabled:opacity-50"
        >
          <ImagePlus className="mb-1 h-4 w-4 text-[#245ce5]" />
          <span className="font-medium text-[#191b2e]">点击上传</span>
          <span className="text-[#647189]">拖拽 / 复制上传</span>
        </button>
        <div className="w-[190px] rounded-[10px] border border-[#dce4ec] bg-[#fafcff] p-2 text-[11px] text-[#526077]">
          <div className="font-semibold text-[#191b2e]">扫码微信上传</div>
          <div className="mt-1 text-[10.5px] text-[#647189]">使用手机扫一扫 即可上传图片（待接入）</div>
        </div>
      </div>
      <p className="text-[11px] text-[#8b8fa3]">
        最多上传30张，支持png、jpg、GIF格式，每张不超过5M
      </p>
      {error && <p className="text-[11px] text-[#a43e42]">{error}</p>}
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {value.map((item, index) => (
            <li key={`${item.name}-${index}`} className="relative rounded-[8px] border border-[#e5ebf3] bg-white p-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={item.url} alt={item.name} className="h-12 w-16 rounded object-cover" />
              <button
                type="button"
                aria-label={`移除 ${item.name}`}
                onClick={() => onChange(value.filter((_, idx) => idx !== index))}
                className="absolute -right-1 -top-1 rounded-full bg-[#a43e42] p-0.5 text-white"
              >
                <Trash2 className="h-2.5 w-2.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function LedgerEntryDialog({
  open,
  defaultStoreId,
  defaultBusinessType = 'WHOLE',
  onClose,
  onSuccess,
}: LedgerEntryDialogProps) {
  const { data: stores } = useWorkStores();
  const { data: feeSubjects } = useQuery({
    queryKey: ['fee-subjects', 'ledger-entry'],
    enabled: open,
    queryFn: async () => (await apiRequest<FeeSubjectOption[]>('/api/v1/finance/fee-subjects')).data,
  });

  const [businessType, setBusinessType] = useState(defaultBusinessType);
  const [counterpartyType, setCounterpartyType] = useState<'TENANT' | 'LANDLORD' | 'STAFF' | 'STORE' | 'OTHER'>('OTHER');
  const [propertyAddress, setPropertyAddress] = useState('');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [storeId, setStoreId] = useState(defaultStoreId || '');
  const [phone, setPhone] = useState('');
  const [payCount, setPayCount] = useState('');
  const [billPeriodStart, setBillPeriodStart] = useState('');
  const [billPeriodEnd, setBillPeriodEnd] = useState('');
  const [bankCardNo, setBankCardNo] = useState('');
  const [bankName, setBankName] = useState('');
  const [settled, setSettled] = useState(true);
  const [tradeDate, setTradeDate] = useState(todayInput);
  const [entryDate, setEntryDate] = useState(todayInput);
  const [paymentMethodCode, setPaymentMethodCode] = useState('online_collect');
  const [images, setImages] = useState<LedgerImage[]>([]);
  const [remark, setRemark] = useState('');
  const [rows, setRows] = useState<LedgerEntryRow[]>([newRow()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const defaultFeeSubjectId = feeSubjects?.[0]?.id ?? '';

  useEffect(() => {
    if (defaultStoreId) setStoreId(defaultStoreId);
  }, [defaultStoreId]);

  useEffect(() => {
    setPaymentMethodCode(settled ? 'online_collect' : '');
  }, [settled]);

  const totals = useMemo(() => {
    let receivable = 0;
    let real = 0;
    for (const row of rows) {
      const amount = money(row.receivableAmount);
      receivable += amount;
      if (settled) real += Math.min(money(row.realAmount), amount);
    }
    const remaining = settled ? Math.max(receivable - real, 0) : receivable;
    return {
      receivable: receivable.toFixed(2),
      real: real.toFixed(2),
      remaining: remaining.toFixed(2),
    };
  }, [rows, settled]);

  const feePreview = useMemo(() => {
    if (!settled || paymentMethodCode !== 'online_collect') return null;
    const cents = Math.round(money(totals.real) * 100);
    const feeCents = Math.round((cents * 3) / 1000);
    return {
      fee: (feeCents / 100).toFixed(2),
      net: ((cents - feeCents) / 100).toFixed(2),
    };
  }, [settled, paymentMethodCode, totals.real]);

  const dirty = Boolean(
    businessType !== defaultBusinessType ||
      counterpartyType !== 'OTHER' ||
      propertyAddress ||
      counterpartyName ||
      phone ||
      payCount ||
      billPeriodStart ||
      billPeriodEnd ||
      bankCardNo ||
      bankName ||
      settled !== true ||
      images.length ||
      remark ||
      rows.some((row) => row.detail || row.reason || row.receivableAmount || row.realAmount),
  );

  const updateRow = (key: string, patch: Partial<LedgerEntryRow>) => {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const changeDirection = (row: LedgerEntryRow, direction: LedgerDirection) => {
    // D22：收/支切换时清空明细与种类/原因，首项在收入种类/支出种类间切换。
    updateRow(row.key, { direction, detail: '', reason: '' });
  };

  const validate = (generateFlow: boolean): string | null => {
    if (!propertyAddress.trim()) return '请输入物业地址';
    if (!counterpartyName.trim()) return '请输入交易人';
    if (!storeId) return '请选择入账店面';
    if (rows.length === 0) return '请至少添加一条明细';
    for (const row of rows) {
      if (!row.detail) return '请选择明细';
      if (!row.receivableAmount || Number(row.receivableAmount) <= 0) return '请输入应收付金额';
      if (settled && row.realAmount && Number(row.realAmount) > Number(row.receivableAmount)) {
        return '实收付金额不能大于应收付金额';
      }
    }
    if (settled && generateFlow && !paymentMethodCode) return '请选择交易方式';
    if (settled && generateFlow && Number(totals.real) <= 0) return '保存（生成流水）需要填写实收付金额';
    return null;
  };

  const submit = async (generateFlow: boolean) => {
    const message = validate(generateFlow);
    if (message) {
      setError(message);
      return;
    }
    if (!defaultFeeSubjectId) {
      setError('费用科目未加载，请稍后重试');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ totalReceivable: string; totalReal: string; remaining: string }>(
        '/api/v1/finance/ledger-entries',
        {
          method: 'POST',
          withIdempotency: true,
          body: {
            businessType,
            counterpartyType,
            propertyAddress: propertyAddress.trim(),
            counterpartyName: counterpartyName.trim(),
            storeId: storeId || undefined,
            phone: phone.trim() || undefined,
            billPeriodStart: billPeriodStart || undefined,
            billPeriodEnd: billPeriodEnd || undefined,
            bankCardNo: bankCardNo.trim() || undefined,
            bankName: bankName.trim() || undefined,
            settled,
            tradeDate,
            entryDate: settled ? entryDate || undefined : undefined,
            paymentMethodCode: settled ? paymentMethodCode || undefined : undefined,
            imageUrls: images.map((item) => item.url),
            remark: remark.trim() || null,
            rows: rows.map((row) => ({
              direction: row.direction,
              feeSubjectId: defaultFeeSubjectId,
              detailItem: row.detail,
              reason: row.reason,
              receivableAmount: normalizeMoneyInput(row.receivableAmount),
              realAmount: normalizeMoneyInput(settled ? row.realAmount || '0' : '0'),
            })),
            generateFlow: settled && generateFlow,
          },
        },
      );
      onSuccess?.(
        `记账已保存：应收付合计 ¥${res.data.totalReceivable}，实收付 ¥${res.data.totalReal}，剩余待收付 ¥${res.data.remaining}`,
      );
      onClose();
    } catch (err) {
      setError((err as Error).message || '保存记账失败');
    } finally {
      setBusy(false);
    }
  };

  const counterpartyOptions = stores ?? [];
  const showPhone = counterpartyType === 'OTHER';
  const showBillPeriod = counterpartyType === 'STAFF' || counterpartyType === 'OTHER';
  const showPayCount = counterpartyType === 'TENANT' || counterpartyType === 'LANDLORD';
  const tradeMethodOptions = ledgerTradeMethodOptions(
    rows.some((row) => row.direction === 'PAYABLE') ? 'PAYABLE' : 'RECEIVABLE',
  );

  return (
    <QftFormDialog
      open={open}
      title="记账"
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
      {error && <p className="text-[12px] text-[#a43e42]">{error}</p>}

      <QftFormSection title="业务信息">
        <div className="space-y-3 text-[12px]">
          <div>
            <span className="mb-1 block text-[#647189]">业务类型</span>
            <div className="flex flex-wrap gap-1.5">
              {LEDGER_BUSINESS_TYPE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={businessType === option.value}
                  onClick={() => setBusinessType(option.value)}
                  className={`rounded-[6px] border px-2.5 py-1 ${
                    businessType === option.value
                      ? 'border-[#245ce5] bg-[#eef4ff] font-medium text-[#245ce5]'
                      : 'border-[#dce4ec] bg-white text-[#526077]'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="mb-1 block text-[#647189]">交易人类型</span>
            <div className="flex flex-wrap gap-1.5">
              {LEDGER_COUNTERPARTY_TYPE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={counterpartyType === option.value}
                  onClick={() => setCounterpartyType(option.value)}
                  className={`rounded-[6px] border px-2.5 py-1 ${
                    counterpartyType === option.value
                      ? 'border-[#245ce5] bg-[#eef4ff] font-medium text-[#245ce5]'
                      : 'border-[#dce4ec] bg-white text-[#526077]'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-[#647189]">物业地址</span>
              <input
                value={propertyAddress}
                onChange={(event) => setPropertyAddress(event.target.value)}
                placeholder="物业地址/门牌号/房间号"
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[#647189]">交易人</span>
              {counterpartyType === 'STORE' ? (
                <select
                  value={counterpartyName}
                  onChange={(event) => setCounterpartyName(event.target.value)}
                  className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                >
                  <option value="">请选择</option>
                  {counterpartyOptions.map((store) => (
                    <option key={store.id} value={store.storeName}>
                      {store.storeName}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  value={counterpartyName}
                  onChange={(event) => setCounterpartyName(event.target.value)}
                  placeholder="请输入交易人"
                  className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                />
              )}
            </label>
            <label className="block">
              <span className="mb-1 block text-[#647189]">入账店面</span>
              <select
                value={storeId}
                onChange={(event) => setStoreId(event.target.value)}
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              >
                <option value="">请选择入账店面</option>
                <optgroup label="贵阳市">
                  {counterpartyOptions.map((store) => (
                    <option key={store.id} value={store.id}>
                      {store.storeName}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
            {showPayCount && (
              <label className="block">
                <span className="mb-1 block text-[#647189]">缴费次数</span>
                <input
                  value={payCount}
                  onChange={(event) => setPayCount(event.target.value)}
                  className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                />
              </label>
            )}
            {showPhone && (
              <label className="block">
                <span className="mb-1 block text-[#647189]">电话</span>
                <input
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  placeholder="请输入电话"
                  className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono"
                />
              </label>
            )}
            {showBillPeriod && (
              <>
                <label className="block">
                  <span className="mb-1 block text-[#647189]">账单周期（开始日期）</span>
                  <input
                    type="date"
                    value={billPeriodStart}
                    onChange={(event) => setBillPeriodStart(event.target.value)}
                    className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[#647189]">账单周期（结束日期）</span>
                  <input
                    type="date"
                    value={billPeriodEnd}
                    onChange={(event) => setBillPeriodEnd(event.target.value)}
                    className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                  />
                </label>
              </>
            )}
            <label className="block">
              <span className="mb-1 block text-[#647189]">银行卡号</span>
              <input
                value={bankCardNo}
                onChange={(event) => setBankCardNo(event.target.value)}
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[#647189]">开户行</span>
              <input
                value={bankName}
                onChange={(event) => setBankName(event.target.value)}
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[#647189]">是否收付</span>
              <select
                value={settled ? 'SETTLED' : 'UNSETTLED'}
                onChange={(event) => setSettled(event.target.value === 'SETTLED')}
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              >
                <option value="SETTLED">已收付</option>
                <option value="UNSETTLED">未收付</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[#647189]">应收付日期</span>
              <input
                type="date"
                value={tradeDate}
                onChange={(event) => setTradeDate(event.target.value)}
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              />
            </label>
          </div>
        </div>
      </QftFormSection>

      <QftFormSection title="明细">
        <div className="overflow-x-auto">
          <table className="mw-qft-table min-w-[760px]">
            <thead className="bg-[#f7f9fc] text-[#526077]">
              <tr>
                {(settled
                  ? ['收支类型', '明细', '种类/原因', '应收付金额', '实收付金额', '操作']
                  : ['收支类型', '明细', '应收付金额', '操作']
                ).map((header) => (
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
                    <select
                      aria-label="收支类型"
                      value={row.direction}
                      onChange={(event) => changeDirection(row, event.target.value as LedgerDirection)}
                      className="h-8 w-full rounded border border-[#dce4ec] px-1.5 text-[12px]"
                    >
                      <option value="RECEIVABLE">收</option>
                      <option value="PAYABLE">支</option>
                    </select>
                  </td>
                  <td className="px-2 py-1.5">
                    <select
                      aria-label="明细"
                      value={row.detail}
                      onChange={(event) => updateRow(row.key, { detail: event.target.value })}
                      className="h-8 w-full rounded border border-[#dce4ec] px-1.5 text-[12px]"
                    >
                      <option value="">
                        {row.direction === 'RECEIVABLE' ? '收入种类' : '支出种类'}
                      </option>
                      {ledgerDetailGroups(row.direction).map((group) => (
                        <optgroup key={group.label} label={group.label}>
                          {group.items.map((item) => (
                            <option key={item} value={item}>
                              {item}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </td>
                  {settled && (
                    <td className="px-2 py-1.5">
                      <select
                        aria-label="种类/原因"
                        value={row.reason}
                        onChange={(event) => updateRow(row.key, { reason: event.target.value })}
                        className="h-8 w-full rounded border border-[#dce4ec] px-1.5 text-[12px]"
                      >
                        <option value="">请选择种类/原因</option>
                        {ledgerReasonCategories(row.direction).map((category) => (
                          <optgroup key={category.label} label={category.label}>
                            {category.items.map((item) => (
                              <option key={item} value={`${category.label}/${item}`}>
                                {item}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </td>
                  )}
                  <td className="px-2 py-1.5">
                    <input
                      aria-label="应收付金额"
                      value={row.receivableAmount}
                      onChange={(event) => updateRow(row.key, { receivableAmount: event.target.value })}
                      inputMode="decimal"
                      className="h-8 w-full rounded border border-[#dce4ec] px-1.5 text-right font-mono text-[12px]"
                    />
                  </td>
                  {settled && (
                    <td className="px-2 py-1.5">
                      <input
                        aria-label="实收付金额"
                        value={row.realAmount}
                        onChange={(event) => updateRow(row.key, { realAmount: event.target.value })}
                        inputMode="decimal"
                        className="h-8 w-full rounded border border-[#dce4ec] px-1.5 text-right font-mono text-[12px]"
                      />
                    </td>
                  )}
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label="添加明细"
                        onClick={() => setRows((prev) => [...prev, newRow(row.direction)])}
                        className="rounded p-1 text-[#245ce5] hover:bg-[#eef4ff]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="删除明细"
                        disabled={rows.length <= 1}
                        onClick={() => setRows((prev) => prev.filter((item) => item.key !== row.key))}
                        className="rounded p-1 text-[#a43e42] hover:bg-[#fff6f5] disabled:opacity-30"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-2 grid grid-cols-1 gap-2 text-[12px] sm:grid-cols-3">
          <p>
            <span className="text-[#647189]">应收付合计：</span>
            <span className="font-mono font-semibold">¥{totals.receivable}</span>
          </p>
          {settled && (
            <p>
              <span className="text-[#647189]">实收付合计：</span>
              <span className="font-mono font-semibold">¥{totals.real}</span>
            </p>
          )}
          {settled && (
            <p data-readonly="true">
              <span className="text-[#647189]">剩余待收付金额：</span>
              <span className="font-mono font-semibold text-[#245ce5]">¥{totals.remaining}</span>
            </p>
          )}
        </div>
        {feePreview && (
          <p className="mt-2 text-[12px] text-[#9a5b10]">
            线上收款按 3‰ 预扣「信息技术服务费（商户）」 ¥{feePreview.fee}，流水实收付金额 ¥{feePreview.net}
          </p>
        )}
      </QftFormSection>

      {settled && (
        <QftFormSection title="收付信息">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block text-[12px]">
              <span className="mb-1 block text-[#647189]">入账日期</span>
              <input
                type="date"
                value={entryDate}
                onChange={(event) => setEntryDate(event.target.value)}
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              />
            </label>
            <label className="block text-[12px]">
              <span className="mb-1 block text-[#647189]">交易方式</span>
              <select
                aria-label="交易方式"
                value={paymentMethodCode}
                onChange={(event) => setPaymentMethodCode(event.target.value)}
                className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              >
                <option value="">请选择交易方式</option>
                {tradeMethodOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="mt-3">
            <p className="mb-1 text-[12px] font-medium text-[#526077]">图片</p>
            <LedgerImageUploader value={images} onChange={setImages} disabled={busy} />
          </div>
        </QftFormSection>
      )}

      <label className="block text-[12px]">
        <span className="mb-1 block text-[#647189]">备注</span>
        <textarea
          value={remark}
          maxLength={5000}
          onChange={(event) => setRemark(event.target.value)}
          placeholder="请输入5000以内文字"
          className="min-h-[96px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 py-2 text-[13px]"
        />
        <span className="mt-1 block text-right text-[11px] text-[#8b8fa3]">{remark.length}/5000</span>
      </label>
    </QftFormDialog>
  );
}
