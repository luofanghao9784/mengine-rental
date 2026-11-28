'use client';

import React from 'react';
import { BUSINESS_TYPE_LABELS } from '@/lib/labels';

export const CONTRACT_TEMPLATE_COLUMN_HEADERS = [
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

export const TEMPLATE_MEDIUM_TABS = [
  { id: 'ELECTRONIC', label: '电子合同模板' },
  { id: 'PAPER', label: '纸质合同模板' },
  { id: 'DEPOSIT', label: '电子定金模板' },
] as const;

export type TemplateMediumId = (typeof TEMPLATE_MEDIUM_TABS)[number]['id'];

export function shouldRequestTemplateList(medium: TemplateMediumId): boolean {
  return medium !== 'DEPOSIT';
}

/** 待与全房通核对：托管类型文案未采集，先显示原值。 */
export function formatTrustType(trustType: number | null): string {
  if (trustType === null) return '—';
  return String(trustType);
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
  trustType: number | null;
  templateContentHtml: string;
  stampPersonOnly: boolean;
  isActive: boolean;
}

export function ContractTemplateTable({
  rows,
  canManage,
  onPreview,
  onEdit,
  onStamp,
  onMore,
}: {
  rows: ContractTemplateRow[];
  canManage: boolean;
  onPreview: (row: ContractTemplateRow) => void;
  onEdit: (row: ContractTemplateRow) => void;
  onStamp: (row: ContractTemplateRow) => void;
  onMore: (row: ContractTemplateRow) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="mw-qft-table w-full text-left text-[12px]">
        <thead>
          <tr>
            {CONTRACT_TEMPLATE_COLUMN_HEADERS.map((header) => (
              <th key={header} className="px-3 py-2 font-medium text-[#526077]">{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={CONTRACT_TEMPLATE_COLUMN_HEADERS.length} className="px-3 py-6 text-center text-[#8b8fa3]">
                暂无合同模板
              </td>
            </tr>
          ) : rows.map((row) => (
            <tr key={row.id} className="border-t border-[#e5eaf2]">
              <td className="px-3 py-2">{row.categoryLabel}</td>
              <td className="px-3 py-2">
                {row.templateName}
                {row.isActive ? null : <span className="ml-1 text-[11px] text-[#8b8fa3]">（已停用）</span>}
              </td>
              <td className="px-3 py-2">{row.applicableStoreLabel}</td>
              <td className="px-3 py-2">{row.houseTypeCode || '—'}</td>
              <td className="px-3 py-2">{row.contractKindLabel}</td>
              <td className="px-3 py-2">{row.legalSubjectName || '—'}</td>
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
