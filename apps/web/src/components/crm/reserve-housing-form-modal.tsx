'use client';

import React, { useMemo } from 'react';
import { isContactDisplayPlaceholder } from '@mengine/contracts';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { Plus, X } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { CRM_SOURCE_CHANNEL_LABELS } from '@/lib/labels';
import {
  RESERVE_HOUSING_ENTRUST_PENDING,
  RESERVE_HOUSING_ENTRUST_TYPE_OPTIONS,
  RESERVE_HOUSING_EXPECTED_PAYMENT_OPTIONS_PENDING,
  RESERVE_HOUSING_RENOVATION_OPTIONS_PENDING,
  RESERVE_HOUSING_SAVE_AND_NEXT_PENDING,
  RESERVE_HOUSING_SUITABLE_TYPES,
  RESERVE_HOUSING_DETAIL_OPTIONS_PENDING,
  type ReserveHousingSuitableType,
} from './reserve-housing-columns';

export interface ReserveHousingDetailInfoValues {
  layoutComment: string;
  squareness: string;
  lighting: string;
  ventilation: string;
  noise: string;
  communityFacilities: string;
  busStation: string;
  subwayStation: string;
}

export interface ReserveHousingFormState {
  storeId: string;
  sourceChannelCode: string;
  ownerSurname: string;
  propertyAddress: string;
  buildingNo: string;
  floorNo: string;
  unitNo: string;
  layoutRooms: string;
  layoutHalls: string;
  layoutBaths: string;
  layoutKitchens: string;
  doorNumber: string;
  renovationState: string;
  expectedPrice: string;
  salesmanMemberId: string;
  suitableTypes: ReserveHousingSuitableType[];
  ownerPhone: string;
  buildingArea: string;
  innerArea: string;
  expectedPayment: string;
  entrustType: string;
  keyNote: string;
  detailInfo: ReserveHousingDetailInfoValues;
}

export const EMPTY_DETAIL_INFO: ReserveHousingDetailInfoValues = {
  layoutComment: '',
  squareness: '',
  lighting: '',
  ventilation: '',
  noise: '',
  communityFacilities: '',
  busStation: '',
  subwayStation: '',
};

export function createEmptyReserveHousingForm(storeId = '', salesmanMemberId = ''): ReserveHousingFormState {
  return {
    storeId,
    sourceChannelCode: 'walk_in',
    ownerSurname: '',
    propertyAddress: '',
    buildingNo: '',
    floorNo: '',
    unitNo: '',
    layoutRooms: '',
    layoutHalls: '',
    layoutBaths: '',
    layoutKitchens: '',
    doorNumber: '',
    renovationState: '',
    expectedPrice: '',
    salesmanMemberId,
    suitableTypes: [],
    ownerPhone: '',
    buildingArea: '',
    innerArea: '',
    expectedPayment: '',
    entrustType: 'NON_EXCLUSIVE',
    keyNote: '',
    detailInfo: { ...EMPTY_DETAIL_INFO },
  };
}

/** 必填项按 spec:247 的星号来：所属店面、渠道来源、业主姓氏、物业地址、户型、门牌号、装修类型、业主底价、业务员、适合业态。 */
export const RESERVE_HOUSING_REQUIRED_FIELDS = [
  { key: 'storeId', label: '所属店面' },
  { key: 'sourceChannelCode', label: '渠道来源' },
  { key: 'ownerSurname', label: '业主姓氏' },
  { key: 'propertyAddress', label: '物业地址' },
  { key: 'layout', label: '户型' },
  { key: 'doorNumber', label: '门牌号' },
  { key: 'renovationState', label: '装修类型' },
  { key: 'expectedPrice', label: '业主底价' },
  { key: 'salesmanMemberId', label: '业务员' },
  { key: 'suitableTypes', label: '适合业态' },
] as const;

export interface ReserveHousingFormBodyInput {
  form: ReserveHousingFormState;
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  plateType: 'PRIVATE' | 'PUBLIC';
  mode: 'create' | 'edit';
}

export interface ReserveHousingFormBodyOptions {
  /**
   * 编辑模式下的「没改」标记。为真时请求体不带 `expectedPrice`，
   * 服务端就不会用表单空值覆盖库里的真实底价。
   * 只有回显值来自脱敏占位（`'***'`）时才会是 true；有权看价的人清空输入框不算「没改」。
   */
  expectedPriceUnchanged?: boolean;
  originalOwnerSurname?: string;
}

/** 储备房源页复用金额遮蔽占位，与列表接口口径一致。 */
export { REDACTED_MONEY };

/**
 * 录入 / 编辑弹窗的请求体。空串折成 null，金额与面积原样交给服务端校验。
 *
 * 编辑模式只带表单真有输入框的字段：
 * - `areaName` / `businessAreaName` 表单没有输入框，任何模式都不带，避免编辑一次清掉这两列；
 * - `expectedPriceUnchanged` 为真时不带 `expectedPrice`（B1：无权看价的人改别的字段不该清底价）；
 * - 电话留空表示不改，不带 `ownerPhone`。
 */
export function buildReserveHousingFormBody(
  { form, businessType, plateType, mode }: ReserveHousingFormBodyInput,
  options: ReserveHousingFormBodyOptions = {},
): Record<string, unknown> {
  const trimmedDetail = Object.fromEntries(
    Object.entries(form.detailInfo).filter(([, value]) => value.trim() !== ''),
  );

  const qftFields: Record<string, unknown> = {
    doorNumber: form.doorNumber.trim() || null,
    layoutRooms: form.layoutRooms === '' ? null : Number(form.layoutRooms),
    layoutHalls: form.layoutHalls === '' ? null : Number(form.layoutHalls),
    layoutBaths: form.layoutBaths === '' ? null : Number(form.layoutBaths),
    layoutKitchens: form.layoutKitchens === '' ? null : Number(form.layoutKitchens),
    buildingArea: form.buildingArea.trim() || null,
    innerArea: form.innerArea.trim() || null,
    buildingNo: form.buildingNo.trim() || null,
    floorNo: form.floorNo.trim() || null,
    unitNo: form.unitNo.trim() || null,
    suitableTypes: form.suitableTypes.length > 0 ? form.suitableTypes : null,
    expectedPayment: form.expectedPayment.trim() || null,
    entrustType: form.entrustType || null,
    keyNote: form.keyNote.trim() || null,
    detailInfo: Object.keys(trimmedDetail).length > 0 ? trimmedDetail : null,
  };

  const skipPrice = mode === 'edit' && options.expectedPriceUnchanged === true;

  const shared: Record<string, unknown> = {
    businessType,
    plateType,
    propertyAddress: form.propertyAddress.trim(),
    ownerSurname: form.ownerSurname.trim() || null,
    sourceChannelCode: form.sourceChannelCode || null,
    renovationState: form.renovationState.trim() || null,
    ...(skipPrice ? {} : { expectedPrice: form.expectedPrice.trim() || null }),
    ...qftFields,
  };

  const submittedSurname = mode === 'create' ? shared.ownerSurname : form.ownerSurname;
  if ((mode === 'create' || submittedSurname !== options.originalOwnerSurname) && isContactDisplayPlaceholder(submittedSurname)) {
    throw new Error('请填写完整的业主姓氏');
  }
  if (isContactDisplayPlaceholder(form.ownerPhone)) throw new Error('请填写完整的业主电话');
  if (mode === 'edit') {
    return {
      ...shared,
      ...(form.ownerPhone.trim() ? { ownerPhone: form.ownerPhone.trim() } : {}),
    };
  }
  return {
    ...shared,
    ...(form.storeId ? { storeId: form.storeId } : {}),
    ownerPhone: form.ownerPhone.trim() || null,
  };
}

export interface ReserveHousingFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  form: ReserveHousingFormState;
  onFormChange: (next: ReserveHousingFormState) => void;
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  onBusinessTypeChange: (next: 'CENTRALIZED' | 'WHOLE' | 'JOINT') => void;
  plateType: 'PRIVATE' | 'PUBLIC';
  onPlateTypeChange: (next: 'PRIVATE' | 'PUBLIC') => void;
  stores: Array<{ id: string; storeName: string }>;
  members: Array<{ id: string; displayName: string }>;
  saving?: boolean;
  error?: string | null;
  /** 「保存并结束」；编辑模式下是保存修改。 */
  onSubmit: (e: React.FormEvent) => void;
  /** 「保存并下一步」：保存后清空表单继续录入下一套。 */
  onSubmitAndNext: () => void;
  onClose: () => void;
  /** 编辑模式下底价被遮蔽：禁用输入、不参与必填校验，提交不带 expectedPrice（B1）。 */
  expectedPriceHidden?: boolean;
}

const FIELD_CLASS =
  'h-[32px] w-full rounded-[7px] border border-[#dce4ec] bg-white px-2 text-[12.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none';

function RequiredMark() {
  return <span className="text-[#d4380d]">*</span>;
}

function FieldLabel({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <span className="mb-0.5 block text-[11.5px] text-[#647189]">
      {required && <RequiredMark />}
      {children}
    </span>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="rounded-[10px] border border-[#e5eaf2] bg-[#fafbfd] p-3">
      <legend className="px-1.5 text-[12px] font-semibold text-[#191b2e]">{title}</legend>
      <div className="space-y-2">{children}</div>
    </fieldset>
  );
}

/** 录入房源弹窗（spec:247-253）。只做已采集到的字段，未采集部分标「待采集」。 */
export function ReserveHousingFormModal({
  open,
  mode,
  form,
  onFormChange,
  businessType,
  onBusinessTypeChange,
  plateType,
  onPlateTypeChange,
  stores,
  members,
  saving = false,
  error,
  onSubmit,
  onSubmitAndNext,
  onClose,
  expectedPriceHidden = false,
}: ReserveHousingFormModalProps) {
  const detailOptions = useMemo(() => [...RESERVE_HOUSING_DETAIL_OPTIONS_PENDING], []);

  if (!open) return null;

  const priceFieldLocked = mode === 'edit' && expectedPriceHidden;

  const patch = (partial: Partial<ReserveHousingFormState>) => onFormChange({ ...form, ...partial });
  const patchDetail = (key: keyof ReserveHousingDetailInfoValues, value: string) =>
    onFormChange({ ...form, detailInfo: { ...form.detailInfo, [key]: value } });
  const toggleSuitable = (value: ReserveHousingSuitableType) => {
    const next = form.suitableTypes.includes(value)
      ? form.suitableTypes.filter((t) => t !== value)
      : [...form.suitableTypes, value];
    patch({ suitableTypes: next });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[#191b2e]/35 p-4">
      <form
        onSubmit={onSubmit}
        aria-label={mode === 'create' ? '录入房源' : '编辑储备房源'}
        className="my-6 w-full max-w-4xl space-y-3 rounded-[16px] bg-white p-5 text-[12.5px] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
          <h3 className="text-[15.5px] font-semibold text-[#191b2e]">{mode === 'create' ? '录入房源' : '编辑储备房源'}</h3>
          <button type="button" aria-label="关闭录入房源" onClick={onClose} className="rounded p-1 text-[#8b8fa3] hover:bg-[#f3f6fa]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{error}</div>
        )}

        <Section title="基本信息">
          <div className="grid grid-cols-4 gap-2">
            <label>
              <FieldLabel required>所属店面</FieldLabel>
              <MwSelect
                aria-label="录入房源所属店面"
                size="sm"
                required
                value={form.storeId}
                onChange={(e) => patch({ storeId: e.target.value })}
                className="w-full"
              >
                <option value="">请选择店面</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.storeName}
                  </option>
                ))}
              </MwSelect>
            </label>
            <label>
              <FieldLabel>业务类型</FieldLabel>
              <MwSelect
                aria-label="录入房源业务类型"
                size="sm"
                value={businessType}
                onChange={(e) => onBusinessTypeChange(e.target.value as typeof businessType)}
                className="w-full"
              >
                <option value="WHOLE">整租</option>
                <option value="JOINT">合租</option>
                <option value="CENTRALIZED">集中</option>
              </MwSelect>
            </label>
            <label>
              <FieldLabel>盘源</FieldLabel>
              <MwSelect
                aria-label="录入房源盘源"
                size="sm"
                value={plateType}
                onChange={(e) => onPlateTypeChange(e.target.value as typeof plateType)}
                className="w-full"
              >
                <option value="PRIVATE">私盘保护</option>
                <option value="PUBLIC">公盘共享</option>
              </MwSelect>
            </label>
            <label>
              <FieldLabel required>渠道来源</FieldLabel>
              <MwSelect
                aria-label="录入房源渠道来源"
                size="sm"
                required
                value={form.sourceChannelCode}
                onChange={(e) => patch({ sourceChannelCode: e.target.value })}
                className="w-full"
              >
                {Object.entries(CRM_SOURCE_CHANNEL_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </MwSelect>
            </label>
          </div>
          <p className="text-[10.5px] text-[#8b8fa3]">渠道来源下拉完整选项待采集，当前沿用系统已有来源。</p>

          <div className="grid grid-cols-4 gap-2">
            <label className="col-span-2">
              <FieldLabel required>业主姓氏</FieldLabel>
              <input
                aria-label="业主姓氏"
                required
                value={form.ownerSurname}
                onChange={(e) => patch({ ownerSurname: e.target.value })}
                className={FIELD_CLASS}
              />
            </label>
            <label className="col-span-2">
              <FieldLabel>联系电话</FieldLabel>
              <input
                aria-label="业主联系电话"
                value={form.ownerPhone}
                onChange={(e) => patch({ ownerPhone: e.target.value })}
                placeholder={mode === 'edit' ? '留空表示不改' : ''}
                className={FIELD_CLASS}
              />
            </label>
          </div>

          <label className="block">
            <FieldLabel required>物业地址</FieldLabel>
            <div className="flex gap-2">
              <input
                aria-label="物业地址"
                required
                value={form.propertyAddress}
                onChange={(e) => patch({ propertyAddress: e.target.value })}
                className={FIELD_CLASS}
              />
              <button
                type="button"
                disabled
                title="添加物业入口待采集"
                className="mw-btn-secondary inline-flex h-[32px] shrink-0 items-center gap-1 px-2.5 text-[11.5px] opacity-60"
              >
                <Plus className="h-3 w-3" />
                添加物业
              </button>
            </div>
          </label>

          <div className="grid grid-cols-4 gap-2">
            <label>
              <FieldLabel>座幢</FieldLabel>
              <input aria-label="座幢" value={form.buildingNo} onChange={(e) => patch({ buildingNo: e.target.value })} className={FIELD_CLASS} />
            </label>
            <label>
              <FieldLabel>楼</FieldLabel>
              <input aria-label="楼" value={form.floorNo} onChange={(e) => patch({ floorNo: e.target.value })} className={FIELD_CLASS} />
            </label>
            <label>
              <FieldLabel>单元</FieldLabel>
              <input aria-label="单元" value={form.unitNo} onChange={(e) => patch({ unitNo: e.target.value })} className={FIELD_CLASS} />
            </label>
            <label>
              <FieldLabel required>门牌号</FieldLabel>
              <input
                aria-label="门牌号"
                required
                value={form.doorNumber}
                onChange={(e) => patch({ doorNumber: e.target.value })}
                className={FIELD_CLASS}
              />
            </label>
          </div>
          <p className="text-[10.5px] text-[#8b8fa3]">楼层按自由文本填写，全房通没有固定楼层档位。</p>

          <div className="grid grid-cols-4 gap-2">
            <label>
              <FieldLabel required>户型（室）</FieldLabel>
              <input
                aria-label="户型室"
                required
                inputMode="numeric"
                value={form.layoutRooms}
                onChange={(e) => patch({ layoutRooms: e.target.value.replace(/[^\d]/g, '') })}
                className={FIELD_CLASS}
              />
            </label>
            <label>
              <FieldLabel>厅</FieldLabel>
              <input
                aria-label="户型厅"
                inputMode="numeric"
                value={form.layoutHalls}
                onChange={(e) => patch({ layoutHalls: e.target.value.replace(/[^\d]/g, '') })}
                className={FIELD_CLASS}
              />
            </label>
            <label>
              <FieldLabel>卫</FieldLabel>
              <input
                aria-label="户型卫"
                inputMode="numeric"
                value={form.layoutBaths}
                onChange={(e) => patch({ layoutBaths: e.target.value.replace(/[^\d]/g, '') })}
                className={FIELD_CLASS}
              />
            </label>
            <label>
              <FieldLabel>厨</FieldLabel>
              <input
                aria-label="户型厨"
                inputMode="numeric"
                value={form.layoutKitchens}
                onChange={(e) => patch({ layoutKitchens: e.target.value.replace(/[^\d]/g, '') })}
                className={FIELD_CLASS}
              />
            </label>
          </div>

          <div className="grid grid-cols-4 gap-2">
            <label>
              <FieldLabel required>装修类型</FieldLabel>
              <MwSelect
                aria-label="装修类型"
                size="sm"
                required
                value={form.renovationState}
                onChange={(e) => patch({ renovationState: e.target.value })}
                className="w-full"
              >
                <option value="">请选择</option>
                {RESERVE_HOUSING_RENOVATION_OPTIONS_PENDING.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </MwSelect>
            </label>
            <label>
              <FieldLabel required={!priceFieldLocked}>业主底价（元/月）</FieldLabel>
              <input
                aria-label="业主底价"
                required={!priceFieldLocked}
                disabled={priceFieldLocked}
                readOnly={priceFieldLocked}
                inputMode="decimal"
                value={form.expectedPrice}
                onChange={(e) => patch({ expectedPrice: e.target.value })}
                placeholder={priceFieldLocked ? '无权查看，保持原底价' : undefined}
                className={`${FIELD_CLASS} font-mono${priceFieldLocked ? ' cursor-not-allowed bg-[#f3f6fa] text-[#8b8fa3]' : ''}`}
              />
            </label>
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
              <FieldLabel>期望付款</FieldLabel>
              <input
                aria-label="期望付款"
                value={form.expectedPayment}
                onChange={(e) => patch({ expectedPayment: e.target.value })}
                placeholder="选项待采集"
                className={FIELD_CLASS}
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label>
              <FieldLabel>面积（建面 m²）</FieldLabel>
              <input
                aria-label="建筑面积"
                inputMode="decimal"
                value={form.buildingArea}
                onChange={(e) => patch({ buildingArea: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </label>
            <label>
              <FieldLabel>面积（套内 m²）</FieldLabel>
              <input
                aria-label="套内面积"
                inputMode="decimal"
                value={form.innerArea}
                onChange={(e) => patch({ innerArea: e.target.value })}
                className={`${FIELD_CLASS} font-mono`}
              />
            </label>
          </div>
          {RESERVE_HOUSING_EXPECTED_PAYMENT_OPTIONS_PENDING.length === 0 && (
            <p className="text-[10.5px] text-[#8b8fa3]">期望付款下拉选项待采集，先用文本填写。</p>
          )}

          <div>
            <FieldLabel required>适合业态</FieldLabel>
            <div className="flex flex-wrap items-center gap-3">
              {RESERVE_HOUSING_SUITABLE_TYPES.map((o) => (
                <label key={o.value} className="inline-flex items-center gap-1.5 text-[12px] text-[#4f5368]">
                  <input
                    type="checkbox"
                    aria-label={`适合业态 ${o.label}`}
                    checked={form.suitableTypes.includes(o.value)}
                    onChange={() => toggleSuitable(o.value)}
                  />
                  {o.label}
                </label>
              ))}
            </div>
          </div>
        </Section>

        <Section title="详细信息">
          <div className="grid grid-cols-3 gap-2">
            <label>
              <FieldLabel>户型评价</FieldLabel>
              <input
                aria-label="户型评价"
                value={form.detailInfo.layoutComment}
                onChange={(e) => patchDetail('layoutComment', e.target.value)}
                className={FIELD_CLASS}
              />
            </label>
            <label>
              <FieldLabel>方正</FieldLabel>
              <input aria-label="方正" value={form.detailInfo.squareness} onChange={(e) => patchDetail('squareness', e.target.value)} className={FIELD_CLASS} />
            </label>
            <label>
              <FieldLabel>采光情况</FieldLabel>
              <input aria-label="采光情况" value={form.detailInfo.lighting} onChange={(e) => patchDetail('lighting', e.target.value)} className={FIELD_CLASS} />
            </label>
            <label>
              <FieldLabel>通风</FieldLabel>
              <input aria-label="通风" value={form.detailInfo.ventilation} onChange={(e) => patchDetail('ventilation', e.target.value)} className={FIELD_CLASS} />
            </label>
            <label>
              <FieldLabel>噪音情况</FieldLabel>
              <input aria-label="噪音情况" value={form.detailInfo.noise} onChange={(e) => patchDetail('noise', e.target.value)} className={FIELD_CLASS} />
            </label>
            <label>
              <FieldLabel>小区配套</FieldLabel>
              <input
                aria-label="小区配套"
                value={form.detailInfo.communityFacilities}
                onChange={(e) => patchDetail('communityFacilities', e.target.value)}
                className={FIELD_CLASS}
              />
            </label>
            <label>
              <FieldLabel>公交站点</FieldLabel>
              <input aria-label="公交站点" value={form.detailInfo.busStation} onChange={(e) => patchDetail('busStation', e.target.value)} className={FIELD_CLASS} />
            </label>
            <label>
              <FieldLabel>地铁站点</FieldLabel>
              <input
                aria-label="地铁站点"
                value={form.detailInfo.subwayStation}
                onChange={(e) => patchDetail('subwayStation', e.target.value)}
                className={FIELD_CLASS}
              />
            </label>
          </div>
          {detailOptions.length === 0 && (
            <p className="text-[10.5px] text-[#8b8fa3]">详细信息各项的选项待采集，当前按文本填写。</p>
          )}
        </Section>

        <Section title="委托信息">
          <div className="grid grid-cols-4 gap-2">
            <label>
              <FieldLabel>委托类型</FieldLabel>
              <MwSelect
                aria-label="委托类型"
                size="sm"
                value={form.entrustType}
                onChange={(e) => patch({ entrustType: e.target.value })}
                className="w-full"
              >
                {RESERVE_HOUSING_ENTRUST_TYPE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </MwSelect>
            </label>
            <label className="col-span-3">
              <FieldLabel>钥匙</FieldLabel>
              <input
                aria-label="钥匙备注"
                value={form.keyNote}
                onChange={(e) => patch({ keyNote: e.target.value })}
                placeholder="含义与取值待采集，先记原文"
                className={FIELD_CLASS}
              />
            </label>
          </div>
          <p className="text-[10.5px] text-[#8b8fa3]" data-testid="entrust-pending">
            {RESERVE_HOUSING_ENTRUST_PENDING}
          </p>
        </Section>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#edf1f7] pt-3">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
            取消
          </button>
          {mode === 'create' && (
            <button
              type="button"
              onClick={onSubmitAndNext}
              className="mw-btn-secondary px-3.5 py-2 text-[12px]"
            >
              保存并下一步
            </button>
          )}
          <button type="submit" disabled={saving} className="mw-btn-primary px-4 py-2 text-[12px]">
            {saving ? '保存中...' : mode === 'create' ? '保存并结束' : '保存修改'}
          </button>
        </div>
        {mode === 'create' && (
          <p className="text-right text-[10.5px] text-[#8b8fa3]" data-testid="save-and-next-pending">
            保存并下一步：{RESERVE_HOUSING_SAVE_AND_NEXT_PENDING}
          </p>
        )}
      </form>
    </div>
  );
}
