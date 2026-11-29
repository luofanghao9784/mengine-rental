'use client';

import React from 'react';
import { BUSINESS_TYPE_LABELS } from '@/lib/labels';

export const ELECTRONIC_TEMPLATE_COLUMNS = [
  '合同类别',
  '模板名称',
  '适用店面',
  '房屋类型',
  '合同种类',
  '合同主体',
  '业务类型',
  '托管类型',
  '操作',
] as const;

export const PAPER_TEMPLATE_COLUMNS = [
  '合同类别',
  '模板名称',
  '适用店面',
  '房屋类型',
  '业务类型',
  '托管类型',
  '操作',
] as const;

/** 兼容旧引用：电子合同模板列头。 */
export const CONTRACT_TEMPLATE_COLUMN_HEADERS = ELECTRONIC_TEMPLATE_COLUMNS;

export const CONTRACT_TEMPLATE_WARM_TIP =
  '温馨提醒：传统纸质合同浪费纸张，运营成本高昂，电子合同可为你节约费用成本，降低75%运营费，且电子合同能提高档案管理效率，减少传统公司合同文档扫描的过程，可直接下载存储，建议你使用电子合同。';

export const TEMPLATE_MEDIUM_TABS = [
  { id: 'ELECTRONIC', label: '电子合同模板' },
  { id: 'PAPER', label: '纸质合同模板' },
  { id: 'DEPOSIT', label: '电子定金模板' },
] as const;

export type TemplateMediumId = (typeof TEMPLATE_MEDIUM_TABS)[number]['id'];

export function shouldRequestTemplateList(medium: TemplateMediumId): boolean {
  return medium !== 'DEPOSIT';
}

export function templateColumnHeaders(medium: TemplateMediumId): readonly string[] {
  return medium === 'PAPER' ? PAPER_TEMPLATE_COLUMNS : ELECTRONIC_TEMPLATE_COLUMNS;
}

/**
 * F3 只采集到托管类型「包租」，现有模板 trustType 是数字，未见明确枚举映射。
 * 有值时不猜文案，统一标待核；空值显示占位横线。
 */
export function formatTrustType(trustType: number | null): string {
  if (trustType === null) return '—';
  return '待核';
}

/** F3 合同类别列按签约对象显示租客 / 房东。 */
export function formatContractCategory(rentType: string | null | undefined): string {
  if (rentType === 'TENANT_RECEIVABLE') return '租客';
  if (rentType === 'LANDLORD_PAYABLE') return '房东';
  return '待核';
}

/** F3 合同种类列是「租赁合同 / 非租赁合同」，现有 contractKind 是标准 / 非标准，语义不同，不混用。 */
export function formatContractKind(): string {
  return '待核';
}

export interface ContractTemplateRow {
  id: string;
  templateName: string;
  categoryLabel: string;
  applicableStoreLabel: string;
  houseTypeCode: string | null;
  contractKindLabel: string;
  legalSubjectName: string | null;
  businessType: string;
  rentType?: string | null;
  trustType: number | null;
  templateContentHtml: string;
  stampPersonOnly: boolean;
  isActive: boolean;
}

export function ContractTemplateTable({
  rows,
  canManage,
  variant = 'ELECTRONIC',
  onPreview,
  onEdit,
  onStamp,
  onMore,
}: {
  rows: ContractTemplateRow[];
  canManage: boolean;
  variant?: 'ELECTRONIC' | 'PAPER';
  onPreview: (row: ContractTemplateRow) => void;
  onEdit: (row: ContractTemplateRow) => void;
  onStamp: (row: ContractTemplateRow) => void;
  onMore: (row: ContractTemplateRow) => void;
}) {
  const headers = variant === 'PAPER' ? PAPER_TEMPLATE_COLUMNS : ELECTRONIC_TEMPLATE_COLUMNS;
  const isElectronic = variant === 'ELECTRONIC';
  return (
    <div className="overflow-x-auto" data-testid="contract-template-table">
      <table className="mw-qft-table w-full text-left text-[12px]">
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header} className="px-3 py-2 font-medium text-[#526077]">{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={headers.length} className="px-3 py-6 text-center text-[#8b8fa3]">
                暂无数据
              </td>
            </tr>
          ) : rows.map((row) => (
            <tr key={row.id} className="border-t border-[#e5eaf2]">
              <td className="px-3 py-2">{formatContractCategory(row.rentType)}</td>
              <td className="px-3 py-2">{row.templateName}</td>
              <td className="px-3 py-2">{row.applicableStoreLabel}</td>
              <td className="px-3 py-2">{row.houseTypeCode || '—'}</td>
              {isElectronic && <td className="px-3 py-2">{formatContractKind()}</td>}
              {isElectronic && <td className="px-3 py-2">{row.legalSubjectName || '—'}</td>}
              <td className="px-3 py-2">{BUSINESS_TYPE_LABELS[row.businessType] || row.businessType}</td>
              <td className="px-3 py-2">{formatTrustType(row.trustType)}</td>
              <td className="px-3 py-2">
                <div className="flex flex-wrap gap-1">
                  <button type="button" className="mw-qft-btn-more" onClick={() => onPreview(row)}>预览</button>
                  {canManage && (
                    <>
                      <button type="button" className="mw-qft-btn-more" onClick={() => onEdit(row)}>修改</button>
                      <button type="button" className="mw-qft-btn-more" onClick={() => onStamp(row)}>盖章设置</button>
                      <button type="button" className="mw-qft-btn-more" onClick={() => onMore(row)}>更多</button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
