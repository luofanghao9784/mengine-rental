'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { MwSelect } from '@/components/mw-select';
import {
  PAYABLE_PLAN_KIND_CODES,
  PLAN_INTERVAL_MONTH_OPTIONS,
  PLAN_PAYABLE_REMARK_MAX,
  PLAN_RECEIVABLE_REMARK_MAX,
  PLAN_RELATED_PARTY_TYPES,
  RECEIVABLE_PLAN_KIND_CODES,
  evenPerPeriodAmountPreview,
} from '@/lib/income-plan-ui-constants';

type PlanDirection = 'RECEIVABLE' | 'PAYABLE';

export interface IncomePlanFormValues {
  storeId: string;
  planDirection: PlanDirection;
  kindCode: string;
  reasonText: string;
  relatedPartyType: (typeof PLAN_RELATED_PARTY_TYPES)[number];
  relatedPartyName: string;
  totalAmount: string;
  periodCount: number;
  intervalMonths: number;
  payMode: 'EVEN' | 'IRREGULAR';
  firstDueDate: string;
  remark: string;
}

interface Props {
  open: boolean;
  defaultStoreId: string;
  stores: { id: string; storeName: string }[];
  registrarName: string;
  onClose: () => void;
  onSubmit: (values: IncomePlanFormValues) => Promise<void>;
}

export function IncomePlanFormDialog({
  open,
  defaultStoreId,
  stores,
  registrarName,
  onClose,
  onSubmit,
}: Props) {
  const today = new Date().toISOString().slice(0, 10);
  const [direction, setDirection] = useState<PlanDirection>('RECEIVABLE');
  const [storeId, setStoreId] = useState(defaultStoreId);
  const [kindCode, setKindCode] = useState('');
  const [reasonText, setReasonText] = useState('');
  const [totalAmount, setTotalAmount] = useState('');
  const [periodCount, setPeriodCount] = useState(1);
  const [intervalMonths, setIntervalMonths] = useState(1);
  const [payMode, setPayMode] = useState<'EVEN' | 'IRREGULAR'>('EVEN');
  const [firstDueDate, setFirstDueDate] = useState('');
  const [relatedPartyType, setRelatedPartyType] =
    useState<(typeof PLAN_RELATED_PARTY_TYPES)[number]>('其他');
  const [relatedPartyName, setRelatedPartyName] = useState('');
  const [remark, setRemark] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [irregularHint, setIrregularHint] = useState(false);

  useEffect(() => {
    if (open) {
      setStoreId(defaultStoreId);
      setDirection('RECEIVABLE');
      setKindCode('');
      setReasonText('');
      setTotalAmount('');
      setPeriodCount(1);
      setIntervalMonths(1);
      setPayMode('EVEN');
      setFirstDueDate('');
      setRelatedPartyName('');
      setRemark('');
      setErr(null);
      setIrregularHint(false);
    }
  }, [open, defaultStoreId]);

  const kindOptions = direction === 'RECEIVABLE' ? RECEIVABLE_PLAN_KIND_CODES : PAYABLE_PLAN_KIND_CODES;
  const perPeriod = useMemo(
    () => (payMode === 'EVEN' && totalAmount && periodCount > 0 ? evenPerPeriodAmountPreview(totalAmount, periodCount) : '0.00'),
    [payMode, totalAmount, periodCount],
  );
  const remarkMax = direction === 'RECEIVABLE' ? PLAN_RECEIVABLE_REMARK_MAX : PLAN_PAYABLE_REMARK_MAX;

  const handleSubmit = async () => {
    setErr(null);
    if (payMode === 'IRREGULAR') {
      setIrregularHint(true);
      return;
    }
    if (!storeId || !kindCode || !reasonText || !totalAmount || !firstDueDate || !relatedPartyName) {
      setErr('请填写所有必填项');
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit({
        storeId,
        planDirection: direction,
        kindCode,
        reasonText,
        relatedPartyType,
        relatedPartyName,
        totalAmount,
        periodCount,
        intervalMonths,
        payMode,
        firstDueDate,
        remark,
      });
      onClose();
    } catch (e) {
      setErr((e as Error).message || '生成计划失败');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/40 p-4">
      <div className="mw-qft-modal flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden bg-white shadow-xl">
        <div className="border-b border-[#e5eaf2] px-5 py-3">
          <div className="flex gap-4 text-[13px]">
            {(['RECEIVABLE', 'PAYABLE'] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => {
                  setDirection(d);
                  setKindCode('');
                }}
                className={direction === d ? 'font-semibold text-[#245ce5]' : 'text-[#526077]'}
              >
                {d === 'RECEIVABLE' ? '应收计划' : '应支计划'}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-[#8b8fa3]">
            录入人员：{registrarName || '—'}　日期：{today}（只读）
          </p>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[12px]">
          <label className="block">
            <span className="text-[#a43e42]">*</span>店面
            <MwSelect
              value={storeId}
              onChange={(e) => setStoreId(e.target.value)}
              options={stores.map((s) => ({ value: s.id, label: s.storeName }))}
              placeholder={direction === 'RECEIVABLE' ? '请选择' : undefined}
            />
          </label>
          <label className="block">
            <span className="text-[#a43e42]">*</span>
            {direction === 'RECEIVABLE' ? '应收种类' : '应支种类'}
            <MwSelect
              aria-label={direction === 'RECEIVABLE' ? '应收种类' : '应支种类'}
              value={kindCode}
              onChange={(e) => setKindCode(e.target.value)}
              options={kindOptions.map((k) => ({ value: k, label: k }))}
              placeholder="请选择"
            />
          </label>
          <label className="block">
            <span className="text-[#a43e42]">*</span>款项原因
            <input
              className="mw-input mt-1 w-full"
              value={reasonText}
              onChange={(e) => setReasonText(e.target.value)}
              placeholder="待采集联动选项，当前可手填"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-[#a43e42]">*</span>计划总金额
              <input name="totalAmount" className="mw-input mt-1 w-full" value={totalAmount} onChange={(e) => setTotalAmount(e.target.value)} />
            </label>
            <label className="block">
              <span className="text-[#a43e42]">*</span>
              {direction === 'RECEIVABLE' ? '收款期数' : '付款期数'}
              <input
                type="number"
                min={1}
                className="mw-input mt-1 w-full"
                value={periodCount}
                onChange={(e) => setPeriodCount(Number(e.target.value))}
              />
            </label>
          </div>
          <label className="block">
            每期金额（只读）
            <input className="mw-input mt-1 w-full bg-[#f4f6fb]" readOnly value={perPeriod} />
          </label>
          <label className="block">
            <span className="text-[#a43e42]">*</span>缴费方式
            <MwSelect
              value={payMode}
              onChange={(e) => {
                const v = e.target.value as 'EVEN' | 'IRREGULAR';
                setPayMode(v);
                setIrregularHint(v === 'IRREGULAR');
              }}
              options={[
                { value: 'EVEN', label: '按期数平均缴费' },
                { value: 'IRREGULAR', label: '按期数不规则缴费' },
              ]}
            />
            {irregularHint && (
              <p className="mt-1 text-[#a43e42]">待采集，暂未开放</p>
            )}
          </label>
          <label className="block">
            <span className="text-[#a43e42]">*</span>
            {direction === 'RECEIVABLE' ? '收款间隔' : '付款间隔'}
            <MwSelect
              value={String(intervalMonths)}
              onChange={(e) => setIntervalMonths(Number(e.target.value))}
              options={PLAN_INTERVAL_MONTH_OPTIONS.map((o) => ({ value: String(o.months), label: o.label }))}
            />
          </label>
          <label className="block">
            <span className="text-[#a43e42]">*</span>
            {direction === 'RECEIVABLE' ? '首次收款时间' : '首次付款时间'}
            <input
              type="date"
              className="mw-input mt-1 w-full"
              value={firstDueDate}
              onChange={(e) => setFirstDueDate(e.target.value)}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-[#a43e42]">*</span>款项关联人
              <MwSelect
                value={relatedPartyType}
                onChange={(e) =>
                  setRelatedPartyType(e.target.value as (typeof PLAN_RELATED_PARTY_TYPES)[number])
                }
                options={PLAN_RELATED_PARTY_TYPES.map((t) => ({ value: t, label: t }))}
              />
            </label>
            <label className="block">
              <span className="text-[#a43e42]">*</span>具体关联人或单位
              <input
                className="mw-input mt-1 w-full"
                name="relatedPartyName"
                value={relatedPartyName}
                onChange={(e) => setRelatedPartyName(e.target.value)}
              />
            </label>
          </div>
          <label className="block">
            备注（≤{remarkMax} 字，待与全房通核对）
            <textarea
              className="mw-input mt-1 min-h-[72px] w-full"
              maxLength={remarkMax}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
            />
          </label>
          {err && <p className="text-[#a43e42]">{err}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-[#e5eaf2] px-5 py-3">
          <button type="button" className="mw-btn-primary h-8 px-4 text-[12px]" disabled={submitting} onClick={() => void handleSubmit()}>
            生成计划
          </button>
          <button type="button" className="mw-btn-secondary h-8 px-4 text-[12px]" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}