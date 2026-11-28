import { AUTH_CODES } from '@mengine/contracts';
import type { TenantContext } from '../../common/tenant.context';
import { sanitizeContractTemplateHtml } from './template-html';

/**
 * 审批设置弹窗真正写回 contract_gates 的键。
 * 其余子 tab 没有后端开关，不得出现在合并补丁里。
 */
export const CONTRACT_GATE_DIALOG_KEYS = [
  'tenantsBefore',
  'housingBefore',
  'tenantsAfter',
  'housingAfter',
  'tenantCheckout',
  'landlordCheckout',
] as const;

export type ContractGateDialogKey = (typeof CONTRACT_GATE_DIALOG_KEYS)[number];

/**
 * 待与全房通核对：模板子 tab 与现有 contractType 的对应。
 * 电子定金模板没有枚举，固定空列表。
 */
export const QFT_TEMPLATE_MEDIUM_CONTRACT_TYPES = {
  ELECTRONIC: ['STANDARD_ELECTRONIC', 'ENTRUST_MANAGED', 'SUBLEASE_AGREEMENT', 'ENTERPRISE_BULK'],
  PAPER: ['PAPER_ARCHIVE'],
  DEPOSIT: [],
} as const;

export type TemplateMedium = keyof typeof QFT_TEMPLATE_MEDIUM_CONTRACT_TYPES;

export const STAMP_CHANNEL_NOT_CONNECTED = 'NOT_CONNECTED';

export function contractTypesForMedium(medium: TemplateMedium): readonly string[] {
  return QFT_TEMPLATE_MEDIUM_CONTRACT_TYPES[medium];
}

export function parseJsonIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

/** 空数组表示全部店面。allowed 为 null 表示当前工作范围是全公司。 */
export function templateVisibleToStores(applicableStoreIds: unknown, allowed: string[] | null): boolean {
  const ids = parseJsonIdList(applicableStoreIds);
  if (ids.length === 0) return true;
  if (allowed === null) return true;
  return ids.some((id) => allowed.includes(id));
}

export function applicableStoreLabel(ids: string[], storeNameById: ReadonlyMap<string, string>): string {
  if (ids.length === 0) return '全部';
  return ids.map((id) => storeNameById.get(id) ?? '—').join('、');
}

/** 待与全房通核对：合同类别列只按已有 contractType 归到电子 / 纸质。 */
export function qftTemplateCategoryLabel(contractType: string): string {
  if (contractType === 'PAPER_ARCHIVE') return '纸质合同';
  return '电子合同';
}

export function qftContractKindLabel(contractKind: string): string {
  return contractKind === 'NON_STANDARD' ? '非标准' : '标准';
}

export function readStampPersonIds(stampConfig: unknown): string[] {
  if (!stampConfig || typeof stampConfig !== 'object' || Array.isArray(stampConfig)) return [];
  return parseJsonIdList((stampConfig as { personMemberIds?: unknown }).personMemberIds);
}

export function viewerIsStampPerson(stampPersonOnly: boolean, personIds: string[], memberId: string): boolean {
  if (!stampPersonOnly) return true;
  return personIds.includes(memberId);
}

/**
 * 与旧弹窗写入的 rulePayload 一样，是扁平对象。
 * 只覆盖补丁里出现的键，其它键原样保留。
 */
export function mergeContractGatePayload(
  current: Record<string, unknown>,
  patch: Partial<Record<ContractGateDialogKey, boolean>>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current };
  for (const key of CONTRACT_GATE_DIALOG_KEYS) {
    if (patch[key] !== undefined) next[key] = patch[key];
  }
  return next;
}

export function gateDialogBooleans(payload: Record<string, unknown>): Record<ContractGateDialogKey, boolean> {
  return {
    tenantsBefore: payload.tenantsBefore === true,
    housingBefore: payload.housingBefore === true,
    tenantsAfter: payload.tenantsAfter === true,
    housingAfter: payload.housingAfter === true,
    tenantCheckout: payload.tenantCheckout === true,
    landlordCheckout: payload.landlordCheckout === true,
  };
}

export function canManageContractSettings(tenant: TenantContext): boolean {
  return tenant.isSuperManager || tenant.authCodes.includes(AUTH_CODES.SYSTEM_RULES_MANAGE);
}

export interface TemplateProjectionInput {
  id: string;
  templateName: string;
  businessType: string;
  rentType: string;
  contractType: string;
  contractKind: string;
  houseTypeCode: string | null;
  trustType: number | null;
  subjectCount: number;
  legalSubjectId: string | null;
  legalSubjectName: string | null;
  applicableStoreIds: unknown;
  stampPersonOnly: boolean;
  stampConfig: unknown;
  templateContentHtml: string | null;
  isActive: boolean;
}

export function projectContractTemplate(
  row: TemplateProjectionInput,
  tenant: TenantContext,
  storeNameById: ReadonlyMap<string, string>,
) {
  const storeIds = parseJsonIdList(row.applicableStoreIds);
  const personIds = readStampPersonIds(row.stampConfig);
  const manage = canManageContractSettings(tenant);
  const projected = {
    id: row.id,
    templateName: row.templateName,
    businessType: row.businessType,
    rentType: row.rentType,
    contractType: row.contractType,
    contractKind: row.contractKind,
    categoryLabel: qftTemplateCategoryLabel(row.contractType),
    contractKindLabel: qftContractKindLabel(row.contractKind),
    houseTypeCode: row.houseTypeCode,
    trustType: row.trustType,
    subjectCount: row.subjectCount,
    legalSubjectId: row.legalSubjectId,
    legalSubjectName: row.legalSubjectName,
    applicableStoreIds: storeIds,
    applicableStoreLabel: applicableStoreLabel(storeIds, storeNameById),
    stampPersonOnly: row.stampPersonOnly,
    viewerIsStampPerson: viewerIsStampPerson(row.stampPersonOnly, personIds, tenant.memberId),
    channelStatus: STAMP_CHANNEL_NOT_CONNECTED,
    isActive: row.isActive,
    templateContentHtml: sanitizeContractTemplateHtml(row.templateContentHtml ?? ''),
  };
  if (!manage) return projected;
  return {
    ...projected,
    stampConfig: {
      personMemberIds: personIds,
      channelStatus: STAMP_CHANNEL_NOT_CONNECTED,
    },
  };
}
