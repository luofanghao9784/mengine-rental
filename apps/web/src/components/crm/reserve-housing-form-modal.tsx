'use client';

import React from 'react';
import { isContactDisplayPlaceholder } from '@mengine/contracts';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { Plus, X } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { formatReserveHousingSalesmanLabel, type CrmMemberOption } from './crm-member-options';
import {
  RESERVE_HOUSING_DETAIL_OPTIONS,
  RESERVE_HOUSING_ENTRUST_PENDING,
  RESERVE_HOUSING_ENTRUST_TYPE_OPTIONS,
  RESERVE_HOUSING_EXPECTED_PAYMENT_OPTIONS,
  RESERVE_HOUSING_OTHER_COUNT_OPTIONS,
  RESERVE_HOUSING_RENOVATION_OPTIONS,
  RESERVE_HOUSING_ROOM_COUNT_OPTIONS,
  RESERVE_HOUSING_SALUTATION_OPTIONS,
  RESERVE_HOUSING_SAVE_AND_NEXT_PENDING,
  RESERVE_HOUSING_SOURCE_OPTIONS,
  RESERVE_HOUSING_SUITABLE_TYPES,
  RESERVE_HOUSING_TRUSTEESHIP_MARKET_OPTIONS,
  RESERVE_HOUSING_TRUSTEESHIP_TENANT_OPTIONS,
  RESERVE_HOUSING_TRUSTEESHIP_YEAR_SHORTCUTS,
  type ReserveHousingSuitableType,
} from './reserve-housing-columns';

export interface ReserveHousingDetailInfoValues {
  layoutComment: string;
  lighting: string;
  noise: string;
  communityFacilities: string;
  busStation: string;
  subwayStation: string;
}

/** 托管信息（batch-E 9.1）：全部按原样字符串存，前端不重算金额、年限与天数。 */
export interface ReserveHousingTrusteeshipInfoValues {
  renovationCost: string;
  furnitureCost: string;
  marketSituation: string;
  tenantGroup: string;
  estimatedProfit: string;
  trusteeshipYears: string;
  totalRentFreeDays: string;
  deposit: string;
  evaluationPrice: string;
}

export interface ReserveHousingFormState {
  storeId: string;
  sourceChannelCode: string;
  ownerSurname: string;
  ownerSalutation: string;
  propertyAddress: string;
  propertyCommunityId?: string;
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
  /** 编辑回显时的原业务员；存在时只有用户改了业务员才在请求体里发送该键。 */
  salesmanMemberIdOriginal?: string;
  suitableTypes: ReserveHousingSuitableType[];
  ownerPhone: string;
  buildingArea: string;
  innerArea: string;
  expectedPayment: string;
  entrustType: string;
  keyNote: string;
  detailInfo: ReserveHousingDetailInfoValues;
  trusteeshipInfo: ReserveHousingTrusteeshipInfoValues;
  remark: string;
  /**
   * 编辑回显时保存的原始值。存在时请求体只带真正改过的键，
   * 未改的 detailInfo / trusteeshipInfo 不整包提交，避免覆盖别人刚改的数据。
   */
  detailInfoOriginal?: ReserveHousingDetailInfoValues;
  trusteeshipInfoOriginal?: ReserveHousingTrusteeshipInfoValues;
  /**
   * 编辑打开时按同一套请求体规则生成的完整快照。保存时只提交与快照不同的键，
   * 避免只改备注却把打开草稿时的过期报价、业务员等字段整包写回。
   */
  originalPayload?: Record<string, unknown>;
}

export const EMPTY_DETAIL_INFO: ReserveHousingDetailInfoValues = {
  layoutComment: '',
  lighting: '',
  noise: '',
  communityFacilities: '',
  busStation: '',
  subwayStation: '',
};

export const EMPTY_TRUSTEESHIP_INFO: ReserveHousingTrusteeshipInfoValues = {
  renovationCost: '',
  furnitureCost: '',
  marketSituation: '',
  tenantGroup: '',
  estimatedProfit: '',
  trusteeshipYears: '',
  totalRentFreeDays: '',
  deposit: '',
  evaluationPrice: '',
};

export function createEmptyReserveHousingForm(storeId = '', salesmanMemberId = ''): ReserveHousingFormState {
  return {
    storeId,
    sourceChannelCode: '',
    ownerSurname: '',
    ownerSalutation: '',
    propertyAddress: '',
    buildingNo: '',
    floorNo: '',
    unitNo: '',
    // batch-E：室默认 1（1–9），厅 / 卫 / 厨默认 0（0–5）。
    layoutRooms: '1',
    layoutHalls: '0',
    layoutBaths: '0',
    layoutKitchens: '0',
    doorNumber: '',
    renovationState: '',
    expectedPrice: '',
    salesmanMemberId,
    suitableTypes: [],
    ownerPhone: '',
    buildingArea: '',
    innerArea: '',
    expectedPayment: '',
    // 新建默认「非独家」；编辑历史空值仍由编辑回显保留为空。
    entrustType: 'NON_EXCLUSIVE',
    keyNote: '',
    detailInfo: { ...EMPTY_DETAIL_INFO },
    trusteeshipInfo: { ...EMPTY_TRUSTEESHIP_INFO },
    remark: '',
  };
}

/** 必填项按 batch-E 星号：所属店面、渠道来源、业主姓氏、物业地址、户型、门牌号、装修类型、业主报价、业务员、适合业态、联系电话。 */
export const RESERVE_HOUSING_REQUIRED_FIELDS = [
  { key: 'storeId', label: '所属店面' },
  { key: 'sourceChannelCode', label: '渠道来源' },
  { key: 'ownerSurname', label: '业主姓氏' },
  { key: 'propertyAddress', label: '物业地址' },
  { key: 'layout', label: '户型' },
  { key: 'doorNumber', label: '门牌号' },
  { key: 'renovationState', label: '装修类型' },
  { key: 'expectedPrice', label: '业主报价' },
  { key: 'salesmanMemberId', label: '业务员' },
  { key: 'suitableTypes', label: '适合业态' },
  { key: 'ownerPhone', label: '联系电话' },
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
   * 服务端就不会用表单空值覆盖库里的真实报价。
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
 * - `expectedPriceUnchanged` 为真时不带 `expectedPrice`（B1：无权看价的人改别的字段不该清报价）；
 * - 编辑打开时带了 `originalPayload` 的，保存时只提交与之不同的字段，避免过期草稿整包回写；
 * - 电话留空表示不改，不带 `ownerPhone`；
 * - `keyNote` 保留旧值，不因本次表单没有输入框而被清空。
 */
function trimText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function buildReserveHousingFormBody(
  { form, businessType, plateType, mode }: ReserveHousingFormBodyInput,
  options: ReserveHousingFormBodyOptions = {},
): Record<string, unknown> {
  const trimmedDetail = Object.fromEntries(
    Object.entries(form.detailInfo).filter(([, value]) => trimText(value) !== ''),
  );
  const trimmedTrusteeship = Object.fromEntries(
    Object.entries(form.trusteeshipInfo).filter(([, value]) => trimText(value) !== ''),
  );

  const detailInfoValue =
    mode === 'edit' && form.detailInfoOriginal
      ? diffInfoValues(form.detailInfo, form.detailInfoOriginal)
      : Object.keys(trimmedDetail).length > 0
        ? trimmedDetail
        : null;
  const trusteeshipInfoValue =
    mode === 'edit' && form.trusteeshipInfoOriginal
      ? diffInfoValues(form.trusteeshipInfo, form.trusteeshipInfoOriginal)
      : Object.keys(trimmedTrusteeship).length > 0
        ? trimmedTrusteeship
        : null;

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
    ownerSalutation: form.ownerSalutation.trim() || null,
    remark: form.remark.trim() || null,
  };
  // 编辑模式只有改过键时才带对象；整条路径都不整包回写未改的存量键。
  if (detailInfoValue !== undefined) qftFields.detailInfo = detailInfoValue;
  if (trusteeshipInfoValue !== undefined) qftFields.trusteeshipInfo = trusteeshipInfoValue;

  const skipPrice = mode === 'edit' && options.expectedPriceUnchanged === true;
  const salesmanChanged =
    mode !== 'edit' ||
    form.salesmanMemberIdOriginal === undefined ||
    form.salesmanMemberId !== form.salesmanMemberIdOriginal;

  const shared: Record<string, unknown> = {
    businessType,
    plateType,
    // 编辑时只有用户明确改过业务员才发送，避免把别人刚改派的新业务员写回旧值。
    ...(salesmanChanged ? { salesmanMemberId: form.salesmanMemberId || null } : {}),
    propertyAddress: form.propertyAddress.trim(),
    ...(form.propertyCommunityId ? { propertyCommunityId: form.propertyCommunityId } : {}),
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
    const editBody: Record<string, unknown> = {
      ...shared,
      ...(form.ownerPhone.trim() ? { ownerPhone: form.ownerPhone.trim() } : {}),
    };
    // 与打开草稿时的快照逐键比较，只保留实际改动过的字段；
    // 这样只改备注时不会把过期报价、业务员等整包写回。
    if (form.originalPayload) {
      for (const key of Object.keys(editBody)) {
        if (JSON.stringify(editBody[key]) === JSON.stringify(form.originalPayload[key])) {
          delete editBody[key];
        }
      }
    }
    return editBody;
  }
  return {
    ...shared,
    ...(form.storeId ? { storeId: form.storeId } : {}),
    ownerPhone: form.ownerPhone.trim() || null,
  };
}

/**
 * 编辑回显后的差异体：只返回改过的键；清空写成 null，由服务端按键合并。
 * 没有任何改动时返回 undefined，调用方据此完全省略该对象字段。
 */
function diffInfoValues<T extends { [K in keyof T]: string }>(
  current: T,
  original: T,
): Partial<Record<keyof T, string | null>> | undefined {
  const changed: Partial<Record<keyof T, string | null>> = {};
  for (const key of Object.keys(current) as Array<keyof T>) {
    const next = trimText(current[key]);
    const prev = trimText(original[key]);
    if (next === prev) continue;
    changed[key] = next === '' ? null : next;
  }
  return Object.keys(changed).length > 0 ? changed : undefined;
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
  stores: Array<{ id: string; storeName: string; cityId?: string }>;
  members: CrmMemberOption[];
  /** 物业地址候选来自本系统小区数据；不写死采集账号小区名。 */
  propertyOptions?: Array<{ id: string; cityId?: string; communityName: string; address?: string }>;
  saving?: boolean;
  error?: string | null;
  /** 「保存并结束」；编辑模式下是保存修改。 */
  onSubmit: (e: React.FormEvent) => void;
  /** 「保存并下一步」：保存后清空表单继续录入下一套。 */
  onSubmitAndNext: () => void;
  onClose: () => void;
  /** 编辑模式下报价被遮蔽：禁用输入、不参与必填校验，提交不带 expectedPrice（B1）。 */
  expectedPriceHidden?: boolean;
  /** 编辑模式下托管押金被遮蔽：禁用输入，提交时保持原值。 */
  trusteeshipDepositHidden?: boolean;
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

function SelectField({
  label,
  ariaLabel,
  value,
  options,
  placeholder = '请选择',
  required,
  onChange,
}: {
  label: React.ReactNode;
  ariaLabel: string;
  value: string;
  options: readonly string[];
  placeholder?: string;
  required?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      <FieldLabel required={required}>{label}</FieldLabel>
      <MwSelect
        aria-label={ariaLabel}
        size="sm"
        required={required}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full"
      >
        <option value="">{placeholder}</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </MwSelect>
    </label>
  );
}

/** 录入房源弹窗（batch-E 9.1）。只做已采集到的字段，未采集部分标「待采集」。 */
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
  propertyOptions = [],
  saving = false,
  error,
  onSubmit,
  onSubmitAndNext,
  onClose,
  expectedPriceHidden = false,
  trusteeshipDepositHidden = false,
}: ReserveHousingFormModalProps) {
  const submitIntentRef = React.useRef<'finish' | 'next'>('finish');
  if (!open) return null;

  const priceFieldLocked = mode === 'edit' && expectedPriceHidden;
  const depositFieldLocked = mode === 'edit' && trusteeshipDepositHidden;
  const phoneRequired = mode === 'create';
  // 新建时业务员必选；编辑旧行可能本来就没有业务员，只改备注应能保存且保持未分配。
  const salesmanRequired = mode === 'create';
  // 编辑时有权改价的人可以主动清空报价，因此报价只在新建时受 HTML required 约束。
  const priceRequired = mode === 'create';

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // 「保存并下一步」与「保存并结束」都走原生表单提交，共用同一套必填校验。
    if (submitIntentRef.current === 'next') onSubmitAndNext();
    else onSubmit(e);
  };

  const patch = (partial: Partial<ReserveHousingFormState>) => onFormChange({ ...form, ...partial });
  const patchDetail = (key: keyof ReserveHousingDetailInfoValues, value: string) =>
    onFormChange({ ...form, detailInfo: { ...form.detailInfo, [key]: value } });
  const patchTrusteeship = (key: keyof ReserveHousingTrusteeshipInfoValues, value: string) =>
    onFormChange({ ...form, trusteeshipInfo: { ...form.trusteeshipInfo, [key]: value } });
  const setSuitable = (value: ReserveHousingSuitableType) => patch({ suitableTypes: [value] });

  const storeCityId = stores.find((store) => store.id === form.storeId)?.cityId;
  const propertySelectOptions = storeCityId
    ? propertyOptions.filter((option) => option.cityId === storeCityId)
    : [];
  const propertyValue = form.propertyCommunityId || form.propertyAddress;
  const showSavedProperty = propertyValue && !propertySelectOptions.some((option) => option.id === propertyValue);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[#191b2e]/35 p-4">
      <form
        onSubmit={handleFormSubmit}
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
                required={mode === 'create'}
                disabled={mode === 'edit'}
                value={form.storeId}
                onChange={(e) => patch({ storeId: e.target.value, propertyAddress: '', propertyCommunityId: undefined })}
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
            <SelectField
              label="渠道来源"
              ariaLabel="录入房源渠道来源"
              required
              value={form.sourceChannelCode}
              options={RESERVE_HOUSING_SOURCE_OPTIONS}
              placeholder="请选择"
              onChange={(value) => patch({ sourceChannelCode: value })}
            />
          </div>

          <div className="grid grid-cols-4 gap-2">
            <label>
              <FieldLabel required>业主姓氏</FieldLabel>
              <input
                aria-label="业主姓氏"
                required
                value={form.ownerSurname}
                onChange={(e) => patch({ ownerSurname: e.target.value })}
                className={FIELD_CLASS}
              />
            </label>
            <SelectField
              label="称谓"
              ariaLabel="业主称谓"
              value={form.ownerSalutation}
              options={RESERVE_HOUSING_SALUTATION_OPTIONS}
              onChange={(value) => patch({ ownerSalutation: value })}
            />
            <label className="col-span-2">
              <FieldLabel required={phoneRequired}>联系电话</FieldLabel>
              <input
                aria-label="业主联系电话"
                required={phoneRequired}
                value={form.ownerPhone}
                onChange={(e) => patch({ ownerPhone: e.target.value })}
                placeholder={mode === 'edit' ? '留空表示不改' : '请输入'}
                className={FIELD_CLASS}
              />
            </label>
          </div>

          <label className="block">
            <FieldLabel required>物业地址</FieldLabel>
            <div className="flex gap-2">
              <MwSelect
                aria-label="物业地址"
                size="sm"
                required
                value={propertyValue}
                placeholder="请选择物业地址"
                onChange={(e) => {
                  const property = propertySelectOptions.find((option) => option.id === e.target.value);
                  patch({ propertyCommunityId: property?.id, propertyAddress: property?.communityName ?? '' });
                }}
                className="w-full"
              >
                <option value="">请选择物业地址</option>
                {showSavedProperty && <option value={propertyValue}>{form.propertyAddress}</option>}
                {propertySelectOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {propertySelectOptions.some((other) => other.id !== option.id && other.communityName === option.communityName)
                      ? `${option.communityName}（${option.address}）`
                      : option.communityName}
                  </option>
                ))}
              </MwSelect>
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
                placeholder="无规则模式"
                value={form.doorNumber}
                onChange={(e) => patch({ doorNumber: e.target.value })}
                className={FIELD_CLASS}
              />
            </label>
          </div>

          <div className="grid grid-cols-4 gap-2">
            <label>
              <FieldLabel required>户型（室）</FieldLabel>
              <MwSelect
                aria-label="户型室"
                size="sm"
                required
                value={form.layoutRooms}
                onChange={(e) => patch({ layoutRooms: e.target.value })}
                className="w-full"
              >
                {RESERVE_HOUSING_ROOM_COUNT_OPTIONS.map((n) => (
                  <option key={n} value={String(n)}>
                    {n}
                  </option>
                ))}
              </MwSelect>
            </label>
            {(
              [
                ['厅', 'layoutHalls', '户型厅'],
                ['卫', 'layoutBaths', '户型卫'],
                ['厨', 'layoutKitchens', '户型厨'],
              ] as const
            ).map(([label, key, aria]) => (
              <label key={key}>
                <FieldLabel>{label}</FieldLabel>
                <MwSelect
                  aria-label={aria}
                  size="sm"
                  value={form[key]}
                  onChange={(e) => patch({ [key]: e.target.value })}
                  className="w-full"
                >
                  {RESERVE_HOUSING_OTHER_COUNT_OPTIONS.map((n) => (
                    <option key={n} value={String(n)}>
                      {n}
                    </option>
                  ))}
                </MwSelect>
              </label>
            ))}
          </div>

          <div className="grid grid-cols-4 gap-2">
            <SelectField
              label="装修类型"
              ariaLabel="装修类型"
              required
              value={form.renovationState}
              options={RESERVE_HOUSING_RENOVATION_OPTIONS}
              onChange={(value) => patch({ renovationState: value })}
            />
            <label>
              <FieldLabel required={priceRequired && !priceFieldLocked}>业主报价（元/月）</FieldLabel>
              <input
                aria-label="业主报价"
                required={priceRequired && !priceFieldLocked}
                disabled={priceFieldLocked}
                readOnly={priceFieldLocked}
                inputMode="decimal"
                value={form.expectedPrice}
                onChange={(e) => patch({ expectedPrice: e.target.value })}
                placeholder={priceFieldLocked ? '无权查看，保持原报价' : undefined}
                className={`${FIELD_CLASS} font-mono${priceFieldLocked ? ' cursor-not-allowed bg-[#f3f6fa] text-[#8b8fa3]' : ''}`}
              />
            </label>
            <label>
              <FieldLabel required={salesmanRequired}>业务员</FieldLabel>
              <MwSelect
                aria-label="业务员"
                size="sm"
                required={salesmanRequired}
                value={form.salesmanMemberId}
                onChange={(e) => patch({ salesmanMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">请选择业务员</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {formatReserveHousingSalesmanLabel(m)}
                  </option>
                ))}
              </MwSelect>
            </label>
            <SelectField
              label="期望付款"
              ariaLabel="期望付款"
              value={form.expectedPayment}
              options={RESERVE_HOUSING_EXPECTED_PAYMENT_OPTIONS}
              onChange={(value) => patch({ expectedPayment: value })}
            />
          </div>

          <div className="grid grid-cols-4 gap-2">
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

          <div>
            <FieldLabel required={mode === 'create'}>适合业态</FieldLabel>
            <div className="flex flex-wrap items-center gap-3" role="radiogroup" aria-label="适合业态">
              {RESERVE_HOUSING_SUITABLE_TYPES.map((o) => (
                <label key={o.value} className="inline-flex items-center gap-1.5 text-[12px] text-[#4f5368]">
                  <input
                    type="radio"
                    name="reserve-housing-suitable-type"
                    aria-label={`适合业态 ${o.label}`}
                    required={mode === 'create' && form.suitableTypes.length === 0}
                    checked={form.suitableTypes.includes(o.value)}
                    onChange={() => setSuitable(o.value)}
                  />
                  {o.label}
                </label>
              ))}
            </div>
          </div>
        </Section>

        <Section title="详细信息">
          <div className="grid grid-cols-3 gap-2">
            <SelectField
              label="户型评价"
              ariaLabel="户型评价"
              value={form.detailInfo.layoutComment}
              options={RESERVE_HOUSING_DETAIL_OPTIONS.layoutComment}
              onChange={(value) => patchDetail('layoutComment', value)}
            />
            <SelectField
              label="采光情况"
              ariaLabel="采光情况"
              value={form.detailInfo.lighting}
              options={RESERVE_HOUSING_DETAIL_OPTIONS.lighting}
              onChange={(value) => patchDetail('lighting', value)}
            />
            <SelectField
              label="噪音情况"
              ariaLabel="噪音情况"
              value={form.detailInfo.noise}
              options={RESERVE_HOUSING_DETAIL_OPTIONS.noise}
              onChange={(value) => patchDetail('noise', value)}
            />
            <SelectField
              label="小区配套"
              ariaLabel="小区配套"
              value={form.detailInfo.communityFacilities}
              options={RESERVE_HOUSING_DETAIL_OPTIONS.communityFacilities}
              onChange={(value) => patchDetail('communityFacilities', value)}
            />
            <SelectField
              label="公交站点"
              ariaLabel="公交站点"
              value={form.detailInfo.busStation}
              options={RESERVE_HOUSING_DETAIL_OPTIONS.busStation}
              onChange={(value) => patchDetail('busStation', value)}
            />
            <SelectField
              label="地铁站点"
              ariaLabel="地铁站点"
              value={form.detailInfo.subwayStation}
              options={RESERVE_HOUSING_DETAIL_OPTIONS.subwayStation}
              onChange={(value) => patchDetail('subwayStation', value)}
            />
          </div>
        </Section>

        <Section title="委托信息">
          <div>
            <FieldLabel>委托类型</FieldLabel>
            <div className="flex flex-wrap items-center gap-3" role="radiogroup" aria-label="委托类型">
              {RESERVE_HOUSING_ENTRUST_TYPE_OPTIONS.map((o) => (
                <label key={o.value} className="inline-flex items-center gap-1.5 text-[12px] text-[#4f5368]">
                  <input
                    type="radio"
                    name="reserve-housing-entrust-type"
                    aria-label={`委托类型 ${o.label}`}
                    checked={form.entrustType === o.value}
                    onChange={() => patch({ entrustType: o.value })}
                  />
                  {o.label}
                </label>
              ))}
            </div>
          </div>
          <p className="text-[10.5px] text-[#8b8fa3]" data-testid="entrust-pending">
            {RESERVE_HOUSING_ENTRUST_PENDING}
          </p>
        </Section>

        <Section title="托管信息">
          <div className="grid grid-cols-4 gap-2">
            <label>
              <FieldLabel>装修改造（元）</FieldLabel>
              <input
                aria-label="装修改造"
                inputMode="decimal"
                value={form.trusteeshipInfo.renovationCost}
                onChange={(e) => patchTrusteeship('renovationCost', e.target.value)}
                className={`${FIELD_CLASS} font-mono`}
              />
            </label>
            <label>
              <FieldLabel>家具添置（元）</FieldLabel>
              <input
                aria-label="家具添置"
                inputMode="decimal"
                value={form.trusteeshipInfo.furnitureCost}
                onChange={(e) => patchTrusteeship('furnitureCost', e.target.value)}
                className={`${FIELD_CLASS} font-mono`}
              />
            </label>
            <SelectField
              label="市场情况"
              ariaLabel="市场情况"
              value={form.trusteeshipInfo.marketSituation}
              options={RESERVE_HOUSING_TRUSTEESHIP_MARKET_OPTIONS}
              onChange={(value) => patchTrusteeship('marketSituation', value)}
            />
            <SelectField
              label="租赁人群"
              ariaLabel="租赁人群"
              value={form.trusteeshipInfo.tenantGroup}
              options={RESERVE_HOUSING_TRUSTEESHIP_TENANT_OPTIONS}
              onChange={(value) => patchTrusteeship('tenantGroup', value)}
            />
            <label>
              <FieldLabel>预估利润（元/年）</FieldLabel>
              <input
                aria-label="预估利润"
                inputMode="decimal"
                value={form.trusteeshipInfo.estimatedProfit}
                onChange={(e) => patchTrusteeship('estimatedProfit', e.target.value)}
                className={`${FIELD_CLASS} font-mono`}
              />
            </label>
            <label>
              <FieldLabel>托管年限（年）</FieldLabel>
              <div className="flex items-center gap-1">
                <input
                  aria-label="托管年限"
                  inputMode="numeric"
                  value={form.trusteeshipInfo.trusteeshipYears}
                  onChange={(e) => patchTrusteeship('trusteeshipYears', e.target.value)}
                  className={`${FIELD_CLASS} font-mono`}
                />
                {RESERVE_HOUSING_TRUSTEESHIP_YEAR_SHORTCUTS.map((shortcut) => (
                  <button
                    key={shortcut}
                    type="button"
                    onClick={() => patchTrusteeship('trusteeshipYears', shortcut.replace('年', ''))}
                    className="mw-btn-secondary shrink-0 px-1.5 py-1 text-[11px]"
                  >
                    {shortcut}
                  </button>
                ))}
              </div>
            </label>
            <label>
              <FieldLabel>总免租期（天）</FieldLabel>
              <input
                aria-label="总免租期"
                inputMode="numeric"
                value={form.trusteeshipInfo.totalRentFreeDays}
                onChange={(e) => patchTrusteeship('totalRentFreeDays', e.target.value)}
                className={`${FIELD_CLASS} font-mono`}
              />
            </label>
            <label>
              <FieldLabel>押金（元）</FieldLabel>
              <input
                aria-label="押金"
                inputMode="decimal"
                disabled={depositFieldLocked}
                readOnly={depositFieldLocked}
                placeholder={depositFieldLocked ? '无权查看，保持原押金' : undefined}
                value={form.trusteeshipInfo.deposit}
                onChange={(e) => patchTrusteeship('deposit', e.target.value)}
                className={`${FIELD_CLASS} font-mono${depositFieldLocked ? ' cursor-not-allowed bg-[#f3f6fa] text-[#8b8fa3]' : ''}`}
              />
            </label>
            <label className="col-span-2">
              <FieldLabel>评估价格（元/月）</FieldLabel>
              <input
                aria-label="评估价格"
                inputMode="decimal"
                placeholder="限制1500以内"
                value={form.trusteeshipInfo.evaluationPrice}
                onChange={(e) => patchTrusteeship('evaluationPrice', e.target.value)}
                className={`${FIELD_CLASS} font-mono`}
              />
            </label>
          </div>
        </Section>

        <Section title="备注信息">
          <label className="block">
            <FieldLabel>备注</FieldLabel>
            <textarea
              aria-label="备注"
              rows={3}
              value={form.remark}
              onChange={(e) => patch({ remark: e.target.value })}
              className="w-full rounded-[7px] border border-[#dce4ec] bg-white p-2 text-[12.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none"
            />
          </label>
        </Section>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#edf1f7] pt-3">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
            取消
          </button>
          {mode === 'create' && (
            <button
              type="submit"
              onClick={() => {
                submitIntentRef.current = 'next';
              }}
              className="mw-btn-secondary px-3.5 py-2 text-[12px]"
            >
              保存并下一步
            </button>
          )}
          <button
            type="submit"
            onClick={() => {
              submitIntentRef.current = 'finish';
            }}
            disabled={saving}
            className="mw-btn-primary px-4 py-2 text-[12px]"
          >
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
