'use client';

import React from 'react';
import { X } from 'lucide-react';
import {
  formatReserveCustomerPurposeLabel,
  RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS,
  RESERVE_CUSTOMER_PURPOSE_OPTIONS,
  RESERVE_CUSTOMER_SALUTATION_OPTIONS,
  RESERVE_CUSTOMER_SOURCE_OPTIONS,
} from '@mengine/contracts';
import { MwSelect } from '@/components/mw-select';
import {
  RESERVE_CUSTOMER_CONTACT_TYPE_OPTIONS,
  RESERVE_CUSTOMER_FORM_LOWER_PENDING,
  RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS,
  RESERVE_CUSTOMER_URGENCY_OPTIONS,
} from './reserve-customer-columns';
import {
  RESERVE_CUSTOMER_SOURCE_FORM_DEFAULT,
  type ReserveCustomerQftFormValues,
} from './reserve-customer-requests';

const FIELD_CLASS =
  'h-[32px] w-full rounded-[7px] border border-[#dce4ec] bg-white px-2 text-[12.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none';

function FieldLabel({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <span className="mb-0.5 block text-[11.5px] text-[#647189]">
      {required && <span className="text-[#d4380d]">*</span>}
      {children}
    </span>
  );
}

export interface ReserveCustomerFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  form: ReserveCustomerQftFormValues;
  /** 编辑打开时的求租类型 baseline；集中（旧口径）选项仅当 baseline 为 CENTRALIZED 时出现（N15）。 */
  editBaselineRentScope?: ReserveCustomerQftFormValues['rentScope'];
  onFormChange: (next: ReserveCustomerQftFormValues) => void;
  stores: Array<{ id: string; storeName: string }>;
  groups: Array<{ id: string; groupName: string }>;
  members: Array<{ id: string; displayName: string }>;
  saving?: boolean;
  error?: string | null;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

/** 录入求租 / 编辑储备客源弹窗（验收表第 7、8 行）。下半截未采集，不编造字段。 */
export function ReserveCustomerFormModal({
  open,
  mode,
  form,
  editBaselineRentScope,
  onFormChange,
  stores,
  groups,
  members,
  saving = false,
  error,
  onSubmit,
  onClose,
}: ReserveCustomerFormModalProps) {
  if (!open) return null;
  const create = mode === 'create';
  const patch = (partial: Partial<ReserveCustomerQftFormValues>) => onFormChange({ ...form, ...partial });
  const title = create ? '录入求租' : '编辑储备客源';

  const rentScopeOptions = create
    ? RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS
    : [
        ...RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS,
        ...(editBaselineRentScope === 'CENTRALIZED'
          ? [{ value: 'CENTRALIZED' as const, label: '集中（旧口径）' }]
          : []),
      ];

  const layoutSelectOptions: Array<{ value: string; label: string }> = [];
  if (!create) layoutSelectOptions.push({ value: '', label: '请选择' });
  if (!create && form.layoutRooms && !RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS.includes(form.layoutRooms as never)) {
    layoutSelectOptions.push({ value: form.layoutRooms, label: form.layoutRooms });
  }
  layoutSelectOptions.push(...RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS.map((o) => ({ value: o, label: o })));

  const purposeSelectOptions: Array<{ value: string; label: string }> = RESERVE_CUSTOMER_PURPOSE_OPTIONS.map((o) => ({
    value: o,
    label: o,
  }));
  if (!create && form.purposeCode && !RESERVE_CUSTOMER_PURPOSE_OPTIONS.includes(form.purposeCode as never)) {
    purposeSelectOptions.unshift({
      value: form.purposeCode,
      label: formatReserveCustomerPurposeLabel(form.purposeCode) || '请选择',
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[#191b2e]/35 p-4">
      <form
        onSubmit={onSubmit}
        aria-label={title}
        className="my-6 w-full max-w-3xl space-y-3 rounded-[16px] bg-white p-5 text-[12.5px] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
          <h3 className="text-[15.5px] font-semibold text-[#191b2e]">{title}</h3>
          <button
            type="button"
            aria-label="关闭录入求租"
            onClick={onClose}
            className="rounded p-1 text-[#8b8fa3] hover:bg-[#f3f6fa]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
            {error}
          </div>
        )}

        <fieldset className="space-y-2 rounded-[10px] border border-[#e5eaf2] bg-[#fafbfd] p-3">
          <legend className="px-1.5 text-[12px] font-semibold text-[#191b2e]">基本信息</legend>

          {create && (
            <div className="grid grid-cols-3 gap-2">
              <div>
                <FieldLabel required>店面</FieldLabel>
                <div className="flex gap-1">
                  <MwSelect
                    aria-label="录入求租店面"
                    size="sm"
                    required
                    value={form.storeId}
                    onChange={(e) => patch({ storeId: e.target.value, groupId: '' })}
                    className="w-full"
                  >
                    <option value="">请选择店面</option>
                    {stores.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.storeName}
                      </option>
                    ))}
                  </MwSelect>
                  <MwSelect
                    aria-label="录入求租分组"
                    size="sm"
                    value={form.groupId}
                    onChange={(e) => patch({ groupId: e.target.value })}
                    className="w-full"
                  >
                    <option value="">请选择分组</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.groupName}
                      </option>
                    ))}
                  </MwSelect>
                </div>
              </div>
              <label>
                <FieldLabel required>业务员</FieldLabel>
                <MwSelect
                  aria-label="业务员"
                  size="sm"
                  required
                  value={form.salesmanMemberId}
                  onChange={(e) => patch({ salesmanMemberId: e.target.value })}
                  className="w-full"
                >
                  <option value="">请选择业务员</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label>
                <FieldLabel>客户来源</FieldLabel>
                <MwSelect
                  aria-label="客户来源"
                  size="sm"
                  value={form.sourceChannelCode}
                  onChange={(e) => patch({ sourceChannelCode: e.target.value })}
                  className="w-full"
                >
                  <option value={RESERVE_CUSTOMER_SOURCE_FORM_DEFAULT}>{RESERVE_CUSTOMER_SOURCE_FORM_DEFAULT}</option>
                  {RESERVE_CUSTOMER_SOURCE_OPTIONS.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </MwSelect>
              </label>
            </div>
          )}

          <div className="grid grid-cols-3 gap-2">
            <div>
              <FieldLabel required>客户姓氏</FieldLabel>
              <div className="flex gap-1">
                <input
                  aria-label="客户姓氏"
                  required
                  value={form.clientSurname}
                  onChange={(e) => patch({ clientSurname: e.target.value })}
                  className={FIELD_CLASS}
                />
                <MwSelect
                  aria-label="称呼"
                  size="sm"
                  value={form.salutation}
                  onChange={(e) => patch({ salutation: e.target.value })}
                  className="w-[88px] shrink-0"
                >
                  <option value="">称呼</option>
                  {RESERVE_CUSTOMER_SALUTATION_OPTIONS.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </MwSelect>
              </div>
            </div>
            <div className="col-span-2">
              <FieldLabel required={create}>电话号码</FieldLabel>
              <div className="flex gap-1">
                <MwSelect
                  aria-label="联系方式类型"
                  size="sm"
                  value={form.contactType}
                  onChange={(e) => patch({ contactType: e.target.value as ReserveCustomerQftFormValues['contactType'] })}
                  className="w-[88px] shrink-0"
                >
                  {RESERVE_CUSTOMER_CONTACT_TYPE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </MwSelect>
                <input
                  aria-label="电话号码"
                  required={create}
                  value={form.phone}
                  onChange={(e) => patch({ phone: e.target.value })}
                  placeholder={create ? undefined : '留空表示不修改'}
                  className={`${FIELD_CLASS} font-mono`}
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <FieldLabel>需求面积（m²）</FieldLabel>
              <div className="flex items-center gap-1">
                <input
                  aria-label="需求面积下限"
                  inputMode="decimal"
                  value={form.minArea}
                  onChange={(e) => patch({ minArea: e.target.value })}
                  className={`${FIELD_CLASS} font-mono`}
                />
                <span className="text-[#8b8fa3]">-</span>
                <input
                  aria-label="需求面积上限"
                  inputMode="decimal"
                  value={form.maxArea}
                  onChange={(e) => patch({ maxArea: e.target.value })}
                  className={`${FIELD_CLASS} font-mono`}
                />
              </div>
            </div>
            <label>
              <FieldLabel required>求租类型</FieldLabel>
              <MwSelect
                aria-label="求租类型"
                size="sm"
                required
                value={form.rentScope}
                onChange={(e) => patch({ rentScope: e.target.value as ReserveCustomerQftFormValues['rentScope'] })}
                className="w-full"
              >
                {rentScopeOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </MwSelect>
            </label>
            <label>
              <FieldLabel required>需求户型</FieldLabel>
              <MwSelect
                aria-label="需求户型"
                size="sm"
                required
                value={form.layoutRooms}
                onChange={(e) => patch({ layoutRooms: e.target.value })}
                className="w-full"
              >
                {layoutSelectOptions.map((o) => (
                  <option key={o.value || '__empty'} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </MwSelect>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <label>
              <FieldLabel>租赁用途</FieldLabel>
              <MwSelect
                aria-label="租赁用途"
                size="sm"
                value={form.purposeCode}
                onChange={(e) => patch({ purposeCode: e.target.value })}
                className="w-full"
              >
                {!create && !form.purposeCode ? <option value="">请选择</option> : null}
                {create ? <option value="">请选择</option> : null}
                {purposeSelectOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </MwSelect>
            </label>
            <div>
              <FieldLabel required>价格（元）</FieldLabel>
              <div className="flex items-center gap-1">
                <input
                  aria-label="价格下限"
                  required={create}
                  inputMode="decimal"
                  value={form.minMoney}
                  onChange={(e) => patch({ minMoney: e.target.value })}
                  className={`${FIELD_CLASS} font-mono`}
                />
                <span className="text-[#8b8fa3]">-</span>
                <input
                  aria-label="价格上限"
                  required={create}
                  inputMode="decimal"
                  value={form.maxMoney}
                  onChange={(e) => patch({ maxMoney: e.target.value })}
                  className={`${FIELD_CLASS} font-mono`}
                />
              </div>
            </div>
            <label>
              <FieldLabel>着急程度</FieldLabel>
              <MwSelect
                aria-label="着急程度"
                size="sm"
                value={form.urgencyLevel}
                onChange={(e) => patch({ urgencyLevel: e.target.value as ReserveCustomerQftFormValues['urgencyLevel'] })}
                className="w-full"
              >
                {RESERVE_CUSTOMER_URGENCY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </MwSelect>
            </label>
          </div>

          <label className="block">
            <FieldLabel required={create}>求租位置</FieldLabel>
            <input
              aria-label="求租位置"
              required={create}
              value={form.seekRentAddress}
              onChange={(e) => patch({ seekRentAddress: e.target.value })}
              className={FIELD_CLASS}
            />
          </label>
        </fieldset>

        <p className="text-[10.5px] text-[#8b8fa3]">{RESERVE_CUSTOMER_FORM_LOWER_PENDING}</p>

        <div className="flex justify-end gap-2 border-t border-[#edf1f7] pt-3">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
            关闭
          </button>
          <button type="submit" disabled={saving} className="mw-btn-primary px-4 py-2 text-[12px]">
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
}
