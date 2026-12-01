import { isContactDisplayPlaceholder } from './masked-placeholder';
import {
  formatReserveCustomerLayoutLabel,
  isLegacyDemandTypeCode,
  RESERVE_CUSTOMER_SOURCE_ALL_LABEL,
} from './reserve-customer-display';
import { asReserveCustomerBuyLayoutRooms } from './schemas-reserve-customer';
/** 储备客源录入/编辑弹窗字段快照；编辑保存时与打开时的 baseline 做 diff。 */
export interface ReserveCustomerQftFormSnapshot {
  demandKind: 'RENT' | 'BUY';
  /** 录入人展示名：创建取当前员工，编辑取该行 createdByName。 */
  createdByName: string;
  storeId: string;
  groupId: string;
  salesmanMemberId: string;
  sourceChannelCode: string;
  clientSurname: string;
  salutation: string;
  contactType: 'PHONE' | 'WECHAT' | 'QQ';
  phone: string;
  minArea: string;
  maxArea: string;
  rentScope: 'WHOLE' | 'JOINT' | 'ANY' | 'CENTRALIZED';
  layoutRooms: string;
  buyHouseType: string;
  purposeCode: string;
  paymentMethod: string;
  decorationDemand: string;
  remark: string;
  minMoney: string;
  maxMoney: string;
  seekRentAddress: string;
  urgencyLevel: 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface ReserveCustomerEditRowInput {
  demandKind?: string | null;
  createdByName?: string | null;
  storeId: string;
  groupId?: string | null;
  salesmanMemberId?: string | null;
  sourceChannelCode?: string | null;
  clientSurname: string;
  salutation?: string | null;
  contactType?: string | null;
  businessType?: string | null;
  rentScope?: string | null;
  demandTypeCode?: string | null;
  layoutRooms?: string | null;
  buyHouseType?: string | null;
  purposeCode?: string | null;
  paymentMethod?: string | null;
  decorationDemand?: string | null;
  remark?: string | null;
  minArea?: string | null;
  maxArea?: string | null;
  minMoney?: string | null;
  maxMoney?: string | null;
  seekRentAddress?: string | null;
  urgencyLevel?: string | null;
}

function areaOrNull(value: string): string | null {
  const v = value.trim();
  return v ? v : null;
}

function sourceForStorage(code: string): string | null {
  if (!code || code === RESERVE_CUSTOMER_SOURCE_ALL_LABEL) return null;
  return code;
}

function rentScopeFromRow(row: ReserveCustomerEditRowInput): ReserveCustomerQftFormSnapshot['rentScope'] {
  if (row.businessType === 'CENTRALIZED') return 'CENTRALIZED';
  const rs = row.rentScope;
  if (rs === 'WHOLE' || rs === 'JOINT' || rs === 'ANY') return rs;
  if (row.businessType === 'WHOLE') return 'WHOLE';
  if (row.businessType === 'JOINT') return 'JOINT';
  return 'ANY';
}

/** 编辑弹窗打开时的 baseline（与表单控件值一致，用途/来源存库内原始码，不含展示文案）。 */
export function reserveCustomerRowToEditFormSnapshot(row: ReserveCustomerEditRowInput): ReserveCustomerQftFormSnapshot {
  const demandKind: 'RENT' | 'BUY' = row.demandKind === 'BUY' ? 'BUY' : 'RENT';
  const sourceChannelCode = row.sourceChannelCode
    ? row.sourceChannelCode
    : RESERVE_CUSTOMER_SOURCE_ALL_LABEL;
  const layoutRooms =
    demandKind === 'BUY'
      ? (asReserveCustomerBuyLayoutRooms(row.layoutRooms) ??
        asReserveCustomerBuyLayoutRooms(row.demandTypeCode) ??
        row.layoutRooms ??
        '')
      : isLegacyDemandTypeCode(row.demandTypeCode)
        ? formatReserveCustomerLayoutLabel(row.demandTypeCode, row.layoutRooms)
        : (row.layoutRooms ?? '');

  return {
    demandKind,
    createdByName: row.createdByName ?? '',
    storeId: row.storeId,
    groupId: row.groupId ?? '',
    salesmanMemberId: row.salesmanMemberId ?? '',
    sourceChannelCode,
    clientSurname: row.clientSurname,
    salutation: row.salutation ?? '',
    contactType: (row.contactType as ReserveCustomerQftFormSnapshot['contactType']) || 'PHONE',
    phone: '',
    minArea: row.minArea ?? '',
    maxArea: row.maxArea ?? '',
    rentScope: rentScopeFromRow(row),
    layoutRooms,
    buyHouseType: row.buyHouseType ?? '',
    purposeCode: row.purposeCode ?? '',
    paymentMethod: row.paymentMethod ?? '',
    decorationDemand: row.decorationDemand ?? '',
    remark: row.remark ?? '',
    minMoney: row.minMoney ?? '',
    maxMoney: row.maxMoney ?? '',
    seekRentAddress: row.seekRentAddress ?? '',
    urgencyLevel: (row.urgencyLevel as ReserveCustomerQftFormSnapshot['urgencyLevel']) || 'MEDIUM',
  };
}

/** 与 web `normalizeMoneyInput` 同口径：合法则补全两位小数，非法原样返回供后端 400。 */
export function normalizeMoneyInputForPatch(raw: string, fallback = '0.00'): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(trimmed)) return trimmed;
  const neg = trimmed.startsWith('-');
  const unsigned = neg ? trimmed.slice(1) : trimmed;
  const [intPart, fracPart = ''] = unsigned.split('.');
  const cleanInt = String(BigInt(intPart));
  const cleanFrac = fracPart.padEnd(2, '0');
  if (cleanInt === '0' && cleanFrac === '00') return fallback;
  return `${neg ? '-' : ''}${cleanInt}.${cleanFrac}`;
}

function moneyForPatch(value: string): string | null {
  return normalizeMoneyInputForPatch(value);
}

/**
 * 编辑 PATCH：仅包含相对 baseline 有变化的字段。
 * 电话仅在有新输入时带上 phone 键。
 */
export function buildReserveCustomerEditPatch(
  form: ReserveCustomerQftFormSnapshot,
  baseline: ReserveCustomerQftFormSnapshot,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};

  if (form.clientSurname !== baseline.clientSurname) {
    if (isContactDisplayPlaceholder(form.clientSurname)) throw new Error('请填写完整的客户姓氏');
    body.clientSurname = form.clientSurname;
  }
  const salutation = form.salutation.trim() || null;
  const baseSalutation = baseline.salutation.trim() || null;
  if (salutation !== baseSalutation) body.salutation = salutation;

  if (form.contactType !== baseline.contactType) body.contactType = form.contactType;

  if (form.seekRentAddress.trim() !== baseline.seekRentAddress.trim()) {
    body.seekRentAddress = form.seekRentAddress.trim() || null;
  }

  const minArea = areaOrNull(form.minArea);
  const baseMinArea = areaOrNull(baseline.minArea);
  if (minArea !== baseMinArea) body.minArea = minArea;

  const maxArea = areaOrNull(form.maxArea);
  const baseMaxArea = areaOrNull(baseline.maxArea);
  if (maxArea !== baseMaxArea) body.maxArea = maxArea;

  const minMoney = moneyForPatch(form.minMoney);
  const baseMinMoney = moneyForPatch(baseline.minMoney);
  if (minMoney !== baseMinMoney) body.minMoney = minMoney;

  const maxMoney = moneyForPatch(form.maxMoney);
  const baseMaxMoney = moneyForPatch(baseline.maxMoney);
  if (maxMoney !== baseMaxMoney) body.maxMoney = maxMoney;

  if (form.urgencyLevel !== baseline.urgencyLevel) body.urgencyLevel = form.urgencyLevel;

  if (form.purposeCode !== baseline.purposeCode) {
    body.purposeCode = form.purposeCode.trim() ? form.purposeCode.trim() : null;
  }

  const src = sourceForStorage(form.sourceChannelCode);
  const baseSrc = sourceForStorage(baseline.sourceChannelCode);
  if (src !== baseSrc) body.sourceChannelCode = src;

  if (form.demandKind !== 'BUY' && form.rentScope !== baseline.rentScope) {
    body.rentScope = form.rentScope;
  }

  if (form.layoutRooms !== baseline.layoutRooms) {
    body.layoutRooms = form.layoutRooms.trim() ? form.layoutRooms.trim() : null;
  }

  if (form.buyHouseType !== baseline.buyHouseType) {
    body.buyHouseType = form.buyHouseType.trim() ? form.buyHouseType.trim() : null;
  }

  if (form.paymentMethod !== baseline.paymentMethod) {
    body.paymentMethod = form.paymentMethod.trim() ? form.paymentMethod.trim() : null;
  }

  if (form.decorationDemand !== baseline.decorationDemand) {
    body.decorationDemand = form.decorationDemand.trim() ? form.decorationDemand.trim() : null;
  }

  if (form.remark !== baseline.remark) {
    body.remark = form.remark.trim() ? form.remark.trim() : null;
  }

  if (isContactDisplayPlaceholder(form.phone)) throw new Error('请填写完整的联系电话');
  if (form.phone) body.phone = form.phone;

  return body;
}
