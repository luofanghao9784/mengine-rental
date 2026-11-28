'use client';

import React from 'react';
import { MwSelect } from '@/components/mw-select';
import { CRM_SOURCE_CHANNEL_LABELS } from '@/lib/labels';
import type { ReserveCustomerRow } from './crm-types';
import type { ReserveCustomerCreateFormValues, ReserveCustomerEditFormValues } from './reserve-customer-requests';

export function createEmptyReserveCustomerForm(): ReserveCustomerCreateFormValues {
  return {
    storeId: '',
    clientSurname: '',
    salutation: '先生',
    phone: '',
    seekRentAddress: '',
    businessType: 'JOINT',
    demandTypeCode: 'join_demand',
    sourceChannelCode: 'mini_program',
    minMoney: '',
    maxMoney: '',
    urgencyLevel: 'HIGH',
    publicOrPrivate: 1,
  };
}

export function reserveCustomerRowToEditForm(row: ReserveCustomerRow): ReserveCustomerEditFormValues {
  return {
    clientSurname: row.clientSurname,
    salutation: row.salutation || '',
    phone: '',
    seekRentAddress: row.seekRentAddress || '',
    businessType: (row.businessType as 'CENTRALIZED' | 'WHOLE' | 'JOINT') || 'JOINT',
    demandTypeCode: row.demandTypeCode || 'join_demand',
    sourceChannelCode: row.sourceChannelCode || 'mini_program',
    minMoney: row.minMoney || '',
    maxMoney: row.maxMoney || '',
    urgencyLevel: row.urgencyLevel || 'MEDIUM',
    publicOrPrivate: row.publicOrPrivate === 2 ? 2 : 1,
  };
}

interface ReserveCustomerCreateModalProps {
  open: boolean;
  modalError: string | null;
  form: ReserveCustomerCreateFormValues;
  onChange: (next: ReserveCustomerCreateFormValues) => void;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

export function ReserveCustomerCreateModal({
  open,
  modalError,
  form,
  onChange,
  onClose,
  onSubmit,
}: ReserveCustomerCreateModalProps) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <form onSubmit={onSubmit} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">录入租客求租客源</h3>
        {modalError && (
          <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
            {modalError}
          </div>
        )}
        <div className="grid grid-cols-3 gap-2">
          <input
            required
            placeholder="客户姓氏 *"
            value={form.clientSurname}
            onChange={(e) => onChange({ ...form, clientSurname: e.target.value })}
            className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]"
          />
          <input
            placeholder="称谓（先生/女士）"
            value={form.salutation}
            onChange={(e) => onChange({ ...form, salutation: e.target.value })}
            className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]"
          />
          <input
            required
            placeholder="手机号 *"
            value={form.phone}
            onChange={(e) => onChange({ ...form, phone: e.target.value })}
            className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]"
          />
        </div>
        <input
          placeholder="意向区域 / 地铁站商圈"
          value={form.seekRentAddress}
          onChange={(e) => onChange({ ...form, seekRentAddress: e.target.value })}
          className="h-[36px] w-full rounded border border-[#dce4ec] px-2.5 text-[12px]"
        />
        <div className="grid grid-cols-2 gap-2">
          <MwSelect
            size="md"
            value={form.demandTypeCode}
            onChange={(e) => onChange({ ...form, demandTypeCode: e.target.value })}
            className="w-full"
          >
            <option value="join_demand">合租求租</option>
            <option value="whole_demand">整租求租</option>
            <option value="buy_demand">买房求购</option>
          </MwSelect>
          <MwSelect
            size="md"
            value={form.businessType}
            onChange={(e) => onChange({ ...form, businessType: e.target.value as typeof form.businessType })}
            className="w-full"
          >
            <option value="JOINT">合租</option>
            <option value="WHOLE">整租</option>
            <option value="CENTRALIZED">集中</option>
          </MwSelect>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <MwSelect
            size="md"
            value={form.sourceChannelCode}
            onChange={(e) => onChange({ ...form, sourceChannelCode: e.target.value })}
            className="w-full"
          >
            {Object.entries(CRM_SOURCE_CHANNEL_LABELS).map(([k, l]) => (
              <option key={k} value={k}>
                来源：{l}
              </option>
            ))}
          </MwSelect>
          <MwSelect
            size="md"
            value={String(form.publicOrPrivate)}
            onChange={(e) => onChange({ ...form, publicOrPrivate: Number(e.target.value) as 1 | 2 })}
            className="w-full"
          >
            <option value="1">私客保护池</option>
            <option value="2">公客共享池</option>
          </MwSelect>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <input
            placeholder="最低预算 (如 2000)"
            value={form.minMoney}
            onChange={(e) => onChange({ ...form, minMoney: e.target.value })}
            className="h-[36px] rounded border border-[#dce4ec] px-2 font-mono text-[12px]"
          />
          <input
            placeholder="最高预算 (如 3000)"
            value={form.maxMoney}
            onChange={(e) => onChange({ ...form, maxMoney: e.target.value })}
            className="h-[36px] rounded border border-[#dce4ec] px-2 font-mono text-[12px]"
          />
          <MwSelect
            size="md"
            value={form.urgencyLevel}
            onChange={(e) => onChange({ ...form, urgencyLevel: e.target.value })}
            className="w-full"
          >
            <option value="HIGH">紧急入住</option>
            <option value="MEDIUM">一般需求</option>
            <option value="LOW">长期观望</option>
          </MwSelect>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
            取消
          </button>
          <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">
            保存客源
          </button>
        </div>
      </form>
    </div>
  );
}

interface ReserveCustomerEditModalProps {
  target: ReserveCustomerRow | null;
  modalError: string | null;
  form: ReserveCustomerEditFormValues;
  onChange: (next: ReserveCustomerEditFormValues) => void;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

export function ReserveCustomerEditModal({
  target,
  modalError,
  form,
  onChange,
  onClose,
  onSubmit,
}: ReserveCustomerEditModalProps) {
  if (!target) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <form onSubmit={onSubmit} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">修改储备客源</h3>
        {modalError && (
          <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
            {modalError}
          </div>
        )}
        <div className="grid grid-cols-3 gap-2">
          <input
            required
            placeholder="姓氏"
            value={form.clientSurname}
            onChange={(e) => onChange({ ...form, clientSurname: e.target.value })}
            className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]"
          />
          <input
            placeholder="称谓"
            value={form.salutation}
            onChange={(e) => onChange({ ...form, salutation: e.target.value })}
            className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]"
          />
          <input
            placeholder="新手机号(留空不变)"
            value={form.phone}
            onChange={(e) => onChange({ ...form, phone: e.target.value })}
            className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]"
          />
        </div>
        <input
          placeholder="意向区域地址"
          value={form.seekRentAddress}
          onChange={(e) => onChange({ ...form, seekRentAddress: e.target.value })}
          className="h-[36px] w-full rounded border border-[#dce4ec] px-2.5 text-[12px]"
        />
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <MwSelect
              size="md"
              disabled={Boolean(target)}
              value={form.demandTypeCode}
              onChange={(e) => onChange({ ...form, demandTypeCode: e.target.value })}
              className="w-full cursor-not-allowed bg-[#f4f6fb] text-[#8b8fa3]"
            >
              <option value="join_demand">合租求租</option>
              <option value="whole_demand">整租求租</option>
              <option value="buy_demand">买房求购</option>
            </MwSelect>
            <span className="block text-[10.5px] text-[#8b8fa3]">需求类型创建后暂不支持变更</span>
          </div>
          <MwSelect
            size="md"
            value={form.businessType}
            onChange={(e) => onChange({ ...form, businessType: e.target.value as typeof form.businessType })}
            className="w-full"
          >
            <option value="JOINT">合租</option>
            <option value="WHOLE">整租</option>
            <option value="CENTRALIZED">集中</option>
          </MwSelect>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <MwSelect
              size="md"
              disabled={Boolean(target)}
              value={form.sourceChannelCode}
              onChange={(e) => onChange({ ...form, sourceChannelCode: e.target.value })}
              className="w-full cursor-not-allowed bg-[#f4f6fb] text-[#8b8fa3]"
            >
              {Object.entries(CRM_SOURCE_CHANNEL_LABELS).map(([k, l]) => (
                <option key={k} value={k}>
                  来源：{l}
                </option>
              ))}
            </MwSelect>
            <span className="block text-[10.5px] text-[#8b8fa3]">来源渠道创建后暂不支持变更</span>
          </div>
          <MwSelect
            size="md"
            value={String(form.publicOrPrivate)}
            onChange={(e) => onChange({ ...form, publicOrPrivate: Number(e.target.value) as 1 | 2 })}
            className="w-full"
          >
            <option value="1">私客保护池</option>
            <option value="2">公客共享池</option>
          </MwSelect>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <input
            placeholder="最低预算"
            value={form.minMoney}
            onChange={(e) => onChange({ ...form, minMoney: e.target.value })}
            className="h-[36px] rounded border border-[#dce4ec] px-2 font-mono text-[12px]"
          />
          <input
            placeholder="最高预算"
            value={form.maxMoney}
            onChange={(e) => onChange({ ...form, maxMoney: e.target.value })}
            className="h-[36px] rounded border border-[#dce4ec] px-2 font-mono text-[12px]"
          />
          <MwSelect
            size="md"
            value={form.urgencyLevel}
            onChange={(e) => onChange({ ...form, urgencyLevel: e.target.value })}
            className="w-full"
          >
            <option value="HIGH">紧急入住</option>
            <option value="MEDIUM">一般需求</option>
            <option value="LOW">长期观望</option>
          </MwSelect>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
            取消
          </button>
          <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">
            保存修改
          </button>
        </div>
      </form>
    </div>
  );
}