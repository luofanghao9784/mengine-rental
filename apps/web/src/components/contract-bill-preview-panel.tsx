'use client';

import React from 'react';
import { ArrowLeft, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import { MwSelect } from './mw-select';

export interface ContractCohabitantDraft {
  name: string;
  phone: string;
  idNumber: string;
}

export interface ContractMeterReadingsDraft {
  coldWater: string;
  hotWater: string;
  electricity: string;
  gas: string;
}

export interface ContractBillPreviewStage {
  payCount: number;
  startDate: string;
  endDate: string;
  dueDate: string;
  freeRentDays: number;
  willGenerateBill: boolean;
  grossRentAmount: string;
  netRentAmount: string;
  depositAmount: string;
  earnestDeducted: string;
  couponDeducted: string;
  otherFeesAmount: string;
  otherFeeItems: Array<{ subjectName: string; amount: string; remark?: string }>;
  stageTotalAmount: string;
}

export interface ContractBillDepositBill {
  name: '缴纳押金';
  startDate: string;
  endDate: string;
  dueDate: string;
  amount: string;
}

export interface ContractBillPreviewResponse {
  totalStages: number;
  billsToGenerateCount: number;
  depositBill?: ContractBillDepositBill | null;
  totalAmount: string;
  totalRentAmount: string;
  depositAmount: string;
  earnestDeduction: string;
  couponDeduction: string;
  otherFeesTotal: string;
  stages: ContractBillPreviewStage[];
}

interface ContractExtrasFieldsProps {
  showCohabitants: boolean;
  contractType: 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE';
  onContractTypeChange: (next: 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE') => void;
  annualEscalationPct: number;
  onAnnualEscalationChange: (next: number) => void;
  cohabitants: ContractCohabitantDraft[];
  onCohabitantsChange: (next: ContractCohabitantDraft[]) => void;
  meterReadings: ContractMeterReadingsDraft;
  onMeterReadingsChange: (next: ContractMeterReadingsDraft) => void;
  remark: string;
  onRemarkChange: (next: string) => void;
}

/**
 * Shared Step-1 commercial & handover fields (contract medium, annual rent escalation, cohabitants, meter readings).
 */
export function ContractExtrasFields({
  showCohabitants,
  contractType,
  onContractTypeChange,
  annualEscalationPct,
  onAnnualEscalationChange,
  cohabitants,
  onCohabitantsChange,
  meterReadings,
  onMeterReadingsChange,
  remark,
  onRemarkChange,
}: ContractExtrasFieldsProps) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-[12px] font-medium text-[#526077]">合同签署形式</label>
          <MwSelect
            size="md"
            value={contractType}
            onChange={(e) => onContractTypeChange(e.target.value as 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE')}
            className="mt-1 w-full"
          >
            <option value="STANDARD_ELECTRONIC">电子合同 (CA 签章)</option>
            <option value="PAPER_ARCHIVE">纸质合同 (线下归档)</option>
          </MwSelect>
        </div>
        <div>
          <label className="text-[12px] font-medium text-[#526077]">租金年递增 (%)</label>
          <input
            type="number"
            min={0}
            max={50}
            step="0.5"
            value={annualEscalationPct}
            onChange={(e) => onAnnualEscalationChange(Math.max(0, Number(e.target.value || 0)))}
            className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]"
          />
        </div>
      </div>

      {showCohabitants && (
        <div className="rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-3">
          <div className="mb-2 flex items-center justify-between text-[12px] font-medium text-[#4f5368]">
            <span>同住人信息 ({cohabitants.length} 人)</span>
            <button
              type="button"
              onClick={() => onCohabitantsChange([...cohabitants, { name: '', phone: '', idNumber: '' }])}
              className="inline-flex items-center gap-0.5 text-[#245ce5] hover:underline"
            >
              <Plus className="h-3 w-3" /> 添加同住人
            </button>
          </div>
          {cohabitants.map((c, idx) => (
            <div key={idx} className="mb-1.5 grid grid-cols-12 items-center gap-1.5">
              <input
                placeholder="姓名 *"
                value={c.name}
                onChange={(e) => {
                  const next = [...cohabitants];
                  next[idx] = { ...c, name: e.target.value };
                  onCohabitantsChange(next);
                }}
                className="col-span-3 h-[30px] rounded border border-[#dce4ec] bg-white px-2 text-[12px]"
              />
              <input
                placeholder="手机号"
                value={c.phone}
                onChange={(e) => {
                  const next = [...cohabitants];
                  next[idx] = { ...c, phone: e.target.value };
                  onCohabitantsChange(next);
                }}
                className="col-span-4 h-[30px] rounded border border-[#dce4ec] bg-white px-2 text-[12px]"
              />
              <input
                placeholder="身份证号(选填)"
                value={c.idNumber}
                onChange={(e) => {
                  const next = [...cohabitants];
                  next[idx] = { ...c, idNumber: e.target.value };
                  onCohabitantsChange(next);
                }}
                className="col-span-4 h-[30px] rounded border border-[#dce4ec] bg-white px-2 text-[12px]"
              />
              <button
                type="button"
                onClick={() => onCohabitantsChange(cohabitants.filter((_, i) => i !== idx))}
                className="col-span-1 flex justify-center text-[#a43e42]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-3">
        <div className="mb-2 text-[12px] font-medium text-[#4f5368]">交割初始表底数（选填）</div>
        <div className="grid grid-cols-4 gap-2">
          <div>
            <label className="text-[11px] text-[#647189]">冷水表</label>
            <input
              placeholder="吨"
              value={meterReadings.coldWater}
              onChange={(e) => onMeterReadingsChange({ ...meterReadings, coldWater: e.target.value })}
              className="mt-0.5 h-[32px] w-full rounded border border-[#dce4ec] bg-white px-2 font-mono text-[12px]"
            />
          </div>
          <div>
            <label className="text-[11px] text-[#647189]">热水表</label>
            <input
              placeholder="吨"
              value={meterReadings.hotWater}
              onChange={(e) => onMeterReadingsChange({ ...meterReadings, hotWater: e.target.value })}
              className="mt-0.5 h-[32px] w-full rounded border border-[#dce4ec] bg-white px-2 font-mono text-[12px]"
            />
          </div>
          <div>
            <label className="text-[11px] text-[#647189]">电表读数</label>
            <input
              placeholder="度"
              value={meterReadings.electricity}
              onChange={(e) => onMeterReadingsChange({ ...meterReadings, electricity: e.target.value })}
              className="mt-0.5 h-[32px] w-full rounded border border-[#dce4ec] bg-white px-2 font-mono text-[12px]"
            />
          </div>
          <div>
            <label className="text-[11px] text-[#647189]">燃气表</label>
            <input
              placeholder="立方"
              value={meterReadings.gas}
              onChange={(e) => onMeterReadingsChange({ ...meterReadings, gas: e.target.value })}
              className="mt-0.5 h-[32px] w-full rounded border border-[#dce4ec] bg-white px-2 font-mono text-[12px]"
            />
          </div>
        </div>
      </div>

      <div>
        <label className="text-[12px] font-medium text-[#526077]">合同备注 / 补充说明（选填）</label>
        <input
          placeholder="例如：允许养宠、交割水电已核对等"
          value={remark}
          onChange={(e) => onRemarkChange(e.target.value)}
          className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[12.5px]"
        />
      </div>
    </div>
  );
}

interface ContractBillPreviewStepProps {
  preview: ContractBillPreviewResponse;
  submitting: boolean;
  error: string | null;
  onBack: () => void;
  onCancel: () => void;
  onConfirmSubmit: () => void | Promise<void>;
}

/**
 * Shared Step-2 bill schedule verification panel mirroring Quanfangtong's pre-submit "核对账单".
 */
export function ContractBillPreviewStep({
  preview,
  submitting,
  error,
  onBack,
  onCancel,
  onConfirmSubmit,
}: ContractBillPreviewStepProps) {
  return (
    <div className="space-y-3.5">
      <div className="grid grid-cols-2 gap-2.5 rounded-[12px] border border-[#bfd6ff] bg-[#f4f8ff] p-3 text-[12px] sm:grid-cols-4">
        <div>
          <div className="text-[#647189]">生成账单期数</div>
          <div className="font-mono text-[14px] font-semibold text-[#191b2e]">
            {preview.billsToGenerateCount} / {preview.totalStages} 期
          </div>
        </div>
        <div>
          <div className="text-[#647189]">账单应收/付合计</div>
          <div className="font-mono text-[14px] font-semibold text-[#245ce5]">¥{preview.totalAmount}</div>
        </div>
        <div>
          <div className="text-[#647189]">押金 / 杂费</div>
          <div className="font-mono text-[13px] font-medium text-[#191b2e]">
            ¥{preview.depositAmount} / ¥{preview.otherFeesTotal}
          </div>
        </div>
        <div>
          <div className="text-[#647189]">定金 / 券抵扣</div>
          <div className="font-mono text-[13px] font-medium text-[#216c54]">
            -¥{preview.earnestDeduction} / -¥{preview.couponDeduction}
          </div>
        </div>
      </div>

      <div className="max-h-72 overflow-y-auto rounded-[12px] border border-[#dce4ec]">
        <table className="w-full text-left text-[11.5px]">
          <thead className="sticky top-0 border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
            <tr>
              <th className="px-2.5 py-2">期次 / 租期</th>
              <th className="px-2.5 py-2">应收付日</th>
              <th className="px-2.5 py-2">净租金</th>
              <th className="px-2.5 py-2">押金/杂费</th>
              <th className="px-2.5 py-2">抵扣</th>
              <th className="px-2.5 py-2">本期合计</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#f3f6fa]">
            {preview.depositBill ? (
              <tr className="bg-[#fffdf5]">
                <td className="px-2.5 py-2">
                  <div className="font-medium text-[#191b2e]">{preview.depositBill.name}</div>
                  <div className="font-mono text-[10.5px] text-[#647189]">
                    {preview.depositBill.startDate} ~ {preview.depositBill.endDate}
                  </div>
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono">{preview.depositBill.dueDate}</td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono">—</td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono">
                  {preview.depositBill.amount.includes('*') ? preview.depositBill.amount : `押¥${preview.depositBill.amount}`}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono text-[#216c54]">—</td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono font-semibold text-[#191b2e]">
                  {preview.depositBill.amount.includes('*') ? preview.depositBill.amount : `¥${preview.depositBill.amount}`}
                </td>
              </tr>
            ) : null}
            {preview.stages.map((s) => (
              <tr key={s.payCount} className={s.willGenerateBill ? 'bg-white' : 'bg-[#f8fbff]/60 text-[#8b8fa3]'}>
                <td className="px-2.5 py-2">
                  <div className="font-medium text-[#191b2e]">
                    第 {s.payCount} 期 {!s.willGenerateBill && <span className="text-[10px] text-[#8b8fa3]">(仅排期不建账单)</span>}
                  </div>
                  <div className="font-mono text-[10.5px] text-[#647189]">
                    {s.startDate} ~ {s.endDate}
                    {s.freeRentDays > 0 ? ` (免租${s.freeRentDays}天)` : ''}
                  </div>
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono">{s.dueDate}</td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono">¥{s.netRentAmount}</td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono">
                  {Number(s.depositAmount) > 0 ? `押¥${s.depositAmount}` : '—'}
                  {Number(s.otherFeesAmount) > 0 ? ` +杂¥${s.otherFeesAmount}` : ''}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono text-[#216c54]">
                  {Number(s.earnestDeducted) > 0 || Number(s.couponDeducted) > 0
                    ? `-${(Number(s.earnestDeducted) + Number(s.couponDeducted)).toFixed(2)}`
                    : '—'}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 font-mono font-semibold text-[#191b2e]">
                  {s.willGenerateBill ? `¥${s.stageTotalAmount}` : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {error && (
        <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <button
          type="button"
          disabled={submitting}
          onClick={onBack}
          className="mw-btn-secondary inline-flex items-center gap-1 px-3 py-2 text-[13px]"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> 返回修改条款
        </button>
        <div className="flex gap-2">
          <button type="button" disabled={submitting} onClick={onCancel} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
            取消
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void onConfirmSubmit()}
            className="mw-btn-primary inline-flex items-center gap-1 px-4 py-2 text-[13px] font-medium disabled:opacity-50"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {submitting ? '正在生成合同...' : '确认无误并提交签约'}
          </button>
        </div>
      </div>
    </div>
  );
}
