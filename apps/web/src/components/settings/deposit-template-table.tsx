'use client';

import React from 'react';

export const DEPOSIT_TEMPLATE_COLUMNS = [
  '定金收条名称',
  '业务类型',
  '收条类型',
  '模板内容',
  '适用店面',
  '操作',
] as const;

/** F3 电子定金模板正文里的变量，按采集原文逐字保留。 */
export const DEPOSIT_TEMPLATE_VARIABLES = [
  '#租客姓名#',
  '#房源地址#',
  '#定金金额#',
  '#定金大写#',
  '#租金#',
  '#租金单位#',
  '#租金大写#',
  '#押金#',
  '#押金大写#',
  '#缴费方式#',
  '#其他付费#',
  '#租赁期限#',
  '#合同起算#',
  '#定金有效期#',
] as const;

export const DEPOSIT_TEMPLATE_BODY_HEAD =
  '今收到#租客姓名#交来租赁#房源地址#， 定金#定金金额#元（大写：#定金大写#），约定该房屋租金为…';

export const DEPOSIT_TEMPLATE_BODY_TAIL =
  '若#租客姓名#因自身原因放弃承担或逾期未来签订正式租赁合同,定金不退';

/** F3 采集到的功能说明原文。 */
export const DEPOSIT_TEMPLATE_FUNCTION_NOTE =
  '员工在需要收取租客定金的时候先在手机端录入定金信息，然后让租客在手机上签字并发送电子定金收条给租客，目的既是给租客一个凭据，也是与租客确认了定金约定的内容，避免租客耍赖。开通在线支付功能的客户还可以实现线上扫码交定金功能，有效避免员工线下收款。详情可咨询客服电话：400-640-1818。';

export interface DepositTemplateRow {
  id: string;
  receiptName: string;
  businessType: string;
  receiptType: string;
  contentText: string;
  applicableStoreLabel: string;
}

export function DepositTemplateTable({
  rows,
  canManage,
  onPreview,
  onEdit,
  onDelete,
}: {
  rows: DepositTemplateRow[];
  canManage: boolean;
  onPreview: (row: DepositTemplateRow) => void;
  onEdit: (row: DepositTemplateRow) => void;
  onDelete: (row: DepositTemplateRow) => void;
}) {
  return (
    <div className="overflow-x-auto" data-testid="deposit-template-table">
      <table className="mw-qft-table w-full text-left text-[12px]">
        <thead>
          <tr>
            {DEPOSIT_TEMPLATE_COLUMNS.map((header) => (
              <th key={header} className="px-3 py-2 font-medium text-[#526077]">{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={DEPOSIT_TEMPLATE_COLUMNS.length} className="px-3 py-6 text-center text-[#8b8fa3]">
                暂无数据
              </td>
            </tr>
          ) : rows.map((row) => (
            <tr key={row.id} className="border-t border-[#e5eaf2]">
              <td className="px-3 py-2">{row.receiptName}</td>
              <td className="px-3 py-2">{row.businessType}</td>
              <td className="px-3 py-2">{row.receiptType}</td>
              <td className="px-3 py-2">{row.contentText}</td>
              <td className="px-3 py-2">{row.applicableStoreLabel}</td>
              <td className="px-3 py-2">
                <div className="flex flex-wrap gap-1">
                  <button type="button" className="mw-qft-btn-more" onClick={() => onPreview(row)}>预览</button>
                  {canManage && (
                    <>
                      <button type="button" className="mw-qft-btn-more" onClick={() => onEdit(row)}>修改模板</button>
                      <button type="button" className="mw-qft-btn-more" onClick={() => onDelete(row)}>删除</button>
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
