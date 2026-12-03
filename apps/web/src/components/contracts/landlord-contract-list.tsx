'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { landlordContractKindLabel } from '@mengine/contracts';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { Download, Plus, Search } from 'lucide-react';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftPagination } from '@/components/qft-pagination';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { ContractRowActions } from './contract-row-actions';
import { ContractUploadDialog } from './contract-upload-dialog';
import { LandlordContractStatusHelpDialog } from './landlord-contract-status-help';
import type { TenantContractRow } from './tenant-contract-list';

/** 房东摘要额外带上纸质扫描件是否已上传，供 F2 未上传行操作判断。 */
export type LandlordContractRow = TenantContractRow & { isUploaded?: boolean };

const TABS = [
  { key: '', label: '全部', countKey: 'allCount' },
  { key: '待签字', label: '待签字', countKey: 'toBeSignCount' },
  { key: '合约中', label: '合约中', countKey: 'activeCount' },
  { key: '已被续约', label: '已被续约', countKey: 'renewedCount' },
  { key: '已退房', label: '已退房', countKey: 'settledCount' },
] as const;

/** spec:550 房东列表列序（生成日期在签约日期前、业务类型在末列）。 */
export const LANDLORD_CONTRACT_COLUMNS = [
  '店面',
  '合同状态',
  '合同种类',
  '合同类型',
  '物业地址',
  '房东姓名',
  '房东电话',
  '合同期限',
  '租金',
  '押金',
  '业务员',
  '生成日期',
  '签约日期',
  '业务类型',
  '操作',
] as const;

interface Counts {
  allCount: number;
  toBeSignCount: number;
  activeCount: number;
  renewedCount: number;
  settledCount: number;
}

/** F2：合同类型 = 电子合同 / 纸质合同（contractType）。 */
function typeLabel(contractType: string | undefined): string {
  if (contractType === 'STANDARD_ELECTRONIC') return '电子合同';
  if (contractType === 'PAPER_ARCHIVE') return '纸质合同';
  return '待采集';
}

function businessLabel(businessType: string): string {
  if (businessType === 'WHOLE') return '整租';
  if (businessType === 'JOINT') return '合租';
  if (businessType === 'CENTRALIZED') return '集中';
  return businessType;
}

function moneyText(value: string | null): string {
  if (value == null || value === '') return '-';
  return value;
}

function termText(start: string, end: string): string {
  if (start === REDACTED_MONEY || end === REDACTED_MONEY) return REDACTED_MONEY;
  return `${start} 至 ${end}`;
}

export function LandlordContractList({
  stores,
  canCreate,
  canSign,
  canCheckout,
  canRenew,
  canEdit,
  onRegister,
  onSign,
  onCheckout,
  onRenew,
  onNotice,
  onError,
}: {
  stores: Array<{ id: string; storeName: string }>;
  canCreate: boolean;
  canSign: boolean;
  canCheckout: boolean;
  canRenew: boolean;
  canEdit: boolean;
  onRegister: () => void;
  onSign: (row: LandlordContractRow) => void;
  onCheckout: (row: LandlordContractRow) => void;
  onRenew: (row: LandlordContractRow) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [tabStatus, setTabStatus] = useState('');
  const [keywordDraft, setKeywordDraft] = useState('');
  const [keyword, setKeyword] = useState('');
  const [businessType, setBusinessType] = useState('');
  const [contractType, setContractType] = useState('');
  const [contractKind, setContractKind] = useState('');
  const [contractNature, setContractNature] = useState('');
  const [dateType, setDateType] = useState('START');
  const [storeId, setStoreId] = useState('');
  const [isUploaded, setIsUploaded] = useState('');
  const [isSigned, setIsSigned] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [expireSort, setExpireSort] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [helpOpen, setHelpOpen] = useState(false);
  const [placeholder, setPlaceholder] = useState<string | null>(null);
  const [previewRow, setPreviewRow] = useState<LandlordContractRow | null>(null);
  const [uploadRow, setUploadRow] = useState<LandlordContractRow | null>(null);
  const [removeRow, setRemoveRow] = useState<LandlordContractRow | null>(null);

  const params = new URLSearchParams({ rentType: 'LANDLORD_PAYABLE', page: String(page), pageSize: String(pageSize) });
  if (tabStatus) params.set('tabStatus', tabStatus);
  if (keyword) params.set('keyword', keyword);
  if (businessType) params.set('businessType', businessType);
  if (contractType) params.set('contractType', contractType);
  if (contractNature) params.set('contractNature', contractNature);
  params.set('dateType', dateType);
  if (contractKind) params.set('contractKind', contractKind);
  if (storeId && storeId !== 'ALL') params.set('storeId', storeId);
  if (isUploaded) params.set('isUploaded', isUploaded);
  if (isSigned) params.set('isSigned', isSigned);
  if (startDate) params.set('startDate', startDate);
  if (endDate) params.set('endDate', endDate);
  if (expireSort) params.set('expireSort', expireSort);
  const queryString = params.toString();

  const { data, isLoading } = useQuery({
    queryKey: ['contracts', 'landlord-qft', queryString],
    queryFn: async () => {
      const res = await apiRequest<LandlordContractRow[]>(`/api/v1/contracts?${queryString}`);
      return { items: res.data, total: res.meta.pagination?.total ?? res.data.length };
    },
  });
  const { data: counts } = useQuery({
    queryKey: ['contract-counts', 'landlord-qft'],
    queryFn: async () => (await apiRequest<Counts>('/api/v1/contracts/summary-counts?rentType=LANDLORD_PAYABLE')).data,
  });

  const reset = () => {
    setKeywordDraft('');
    setKeyword('');
    setBusinessType('');
    setContractType('');
    setContractKind('');
    setContractNature('');
    setDateType('START');
    setStoreId('');
    setIsUploaded('');
    setIsSigned('');
    setStartDate('');
    setEndDate('');
    setExpireSort('');
    setTabStatus('');
    setPage(1);
  };

  const exportExcel = async () => {
    const exportParams = new URLSearchParams(params);
    exportParams.delete('page');
    exportParams.delete('pageSize');
    try {
      const today = new Date().toISOString().slice(0, 10);
      const filename = await apiDownloadFile(`/api/v1/contracts/export?${exportParams.toString()}`, `房东合同_${today}.xlsx`);
      onNotice(`已导出与全房通对齐的合同 Excel：${filename}`);
    } catch (err) {
      onError((err as Error).message || '导出合同 Excel 失败');
    }
  };

  return (
    <div data-landlord-contract-list className="flex flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#e5eaf2] px-4 py-2">
        <input
          value={keywordDraft}
          onChange={(e) => setKeywordDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              setKeyword(keywordDraft.trim());
              setPage(1);
            }
          }}
          placeholder="姓名/电话/物业地址/业务员/门牌号"
          aria-label="综合查询"
          className="h-[32px] w-72 rounded-[8px] border border-[#dce4ec] px-2.5 text-[12px]"
        />
        <button type="button" onClick={() => setPlaceholder('默认视图')} className="mw-btn-secondary h-[32px] px-2.5 text-[12px]">
          默认视图
        </button>
        <button type="button" onClick={() => setHelpOpen(true)} className="mw-btn-secondary h-[32px] px-2.5 text-[12px]">
          状态说明
        </button>
        <a href="/settings/contract" className="mw-btn-secondary inline-flex h-[32px] items-center px-2.5 text-[12px]">
          合同设置
        </a>
        {canCreate && (
          <button type="button" onClick={onRegister} className="mw-btn-primary inline-flex h-[32px] items-center gap-1 px-3 text-[12px]">
            <Plus className="h-3.5 w-3.5" />
            登记房东
          </button>
        )}
        <button type="button" onClick={() => void exportExcel()} className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]">
          <Download className="h-3.5 w-3.5" />
          导出
        </button>
        <button type="button" onClick={() => setPlaceholder('列设置')} className="mw-btn-secondary h-[32px] px-2.5 text-[12px]">
          列设置
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
        <FilterSelect label="业务类型" value={businessType} onChange={setBusinessType} onPage={() => setPage(1)}>
          <option value="">请选择</option>
          <option value="WHOLE">整租</option>
          <option value="JOINT">合租</option>
          <option value="CENTRALIZED">集中</option>
        </FilterSelect>
        {/* F2：合同类型 = 电子合同 / 纸质合同（contractType）。房东没有「合同类别」。 */}
        <FilterSelect label="合同类型" value={contractType} onChange={setContractType} onPage={() => setPage(1)}>
          <option value="">请选择</option>
          <option value="STANDARD_ELECTRONIC">电子合同</option>
          <option value="PAPER_ARCHIVE">纸质合同</option>
        </FilterSelect>
        {/* F2：合同性质 = 新签 / 续签（contractNature），房东没有转租 / 换房。 */}
        <FilterSelect label="合同性质" value={contractNature} onChange={setContractNature} onPage={() => setPage(1)}>
          <option value="">请选择</option>
          <option value="NEW_SIGN">新签</option>
          <option value="RENEWAL">续签</option>
        </FilterSelect>
        <FilterSelect label="日期类型" value={dateType} onChange={setDateType} onPage={() => setPage(1)}>
          <option value="START">合同开始</option>
          <option value="END">合同结束</option>
        </FilterSelect>
        <label className="flex items-center gap-1 text-[#647189]">
          <input aria-label="开始日期" type="date" value={startDate} onChange={(e) => { setStartDate(e.target.value); setPage(1); }} className="h-[28px] rounded-[6px] border border-[#dce4ec] px-2" />
          至
          <input aria-label="结束日期" type="date" value={endDate} onChange={(e) => { setEndDate(e.target.value); setPage(1); }} className="h-[28px] rounded-[6px] border border-[#dce4ec] px-2" />
        </label>
        {/* F2：合同种类 = 租赁合同 / 非租赁合同；筛选接通留给 issue#202。 */}
        <FilterSelect label="合同种类" value={contractKind} onChange={setContractKind} onPage={() => setPage(1)} pending>
          <option value="">请选择</option>
          <option value="LEASE">租赁合同</option>
          <option value="NON_LEASE">非租赁合同</option>
        </FilterSelect>
        <FilterSelect label="店面" value={storeId} onChange={setStoreId} onPage={() => setPage(1)}>
          <option value="">请选择</option>
          <option value="ALL">全选</option>
          {stores.map((store) => (
            <option key={store.id} value={store.id}>{store.storeName}</option>
          ))}
        </FilterSelect>
        <FilterSelect label="是否上传" value={isUploaded} onChange={setIsUploaded} onPage={() => setPage(1)}>
          <option value="">请选择</option>
          <option value="true">已上传</option>
          <option value="false">未上传</option>
        </FilterSelect>
        <FilterSelect label="是否签字" value={isSigned} onChange={setIsSigned} onPage={() => setPage(1)}>
          <option value="">请选择</option>
          <option value="true">已签字</option>
          <option value="false">未签字</option>
        </FilterSelect>
        <FilterSelect label="合同到期排序" value={expireSort} onChange={setExpireSort} onPage={() => setPage(1)}>
          <option value="">请选择</option>
          <option value="asc">从近到远</option>
          <option value="desc">从远到近</option>
        </FilterSelect>
        <button
          type="button"
          onClick={() => {
            setKeyword(keywordDraft.trim());
            setPage(1);
          }}
          className="mw-btn-primary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
        >
          <Search className="h-3 w-3" />
          搜索
        </button>
        <button type="button" onClick={reset} className="mw-btn-secondary h-[28px] px-2.5 text-[12px]">
          重置
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5 px-4 py-2 text-[12px]">
        {TABS.map((tab) => (
          <button
            key={tab.label}
            type="button"
            onClick={() => {
              setTabStatus(tab.key);
              setPage(1);
            }}
            className={`rounded-full border px-2.5 py-0.5 ${
              tabStatus === tab.key ? 'border-[#245ce5] bg-[#e4eeff] font-semibold text-[#185bb1]' : 'border-[#dce4ec] bg-white text-[#526077]'
            }`}
          >
            {tab.label} ({counts?.[tab.countKey] ?? 0})
          </button>
        ))}
      </div>

      <div className="mw-saas-sheet-body max-h-[calc(100vh-360px)] overflow-auto">
        <table className="mw-qft-table">
          <thead>
            <tr>
              {LANDLORD_CONTRACT_COLUMNS.map((column) => (
                <th key={column}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={LANDLORD_CONTRACT_COLUMNS.length} className="px-4 py-10 text-center text-[#8b8fa3]">加载中</td>
              </tr>
            ) : !data || data.items.length === 0 ? (
              <tr>
                <td colSpan={LANDLORD_CONTRACT_COLUMNS.length} className="px-4 py-10 text-center text-[#8b8fa3]">暂无房东合同</td>
              </tr>
            ) : (
              data.items.map((row) => {
                const unuploadedPaper = row.contractType === 'PAPER_ARCHIVE' && row.isUploaded === false;
                const decision = unuploadedPaper
                  ? { ...row.rowActions, view: false, upload: true }
                  : row.rowActions;
                return (
                  <tr key={row.id}>
                    <td>{row.storeName || '—'}</td>
                    <td>{row.displayBadge ? `${row.displayStatus} ${row.displayBadge}` : row.displayStatus}</td>
                    <td>{landlordContractKindLabel(row.contractKind)}</td>
                    <td>{typeLabel(row.contractType)}</td>
                    <td>{row.propertyAddressSnapshot}</td>
                    <td>{row.counterpartyNameSnapshot}</td>
                    <td>{row.counterpartyPhoneMasked}</td>
                    <td>{termText(row.contractStart, row.contractEnd)}</td>
                    <td>{moneyText(row.rentPrice)}</td>
                    <td>{moneyText(row.depositMoney)}</td>
                    <td>{row.salesmanName || '—'}</td>
                    <td>{row.createdAt || '—'}</td>
                    <td>{row.displayStatus === '待签字' || !row.signedAt ? '-' : row.signedAt}</td>
                    <td>{businessLabel(row.businessType)}</td>
                    <td>
                      <ContractRowActions
                        decision={decision}
                        canSign={canSign}
                        canCheckout={canCheckout}
                        canRenew={canRenew}
                        canEdit={canEdit}
                        variant="landlord"
                        uploadLabel="上传"
                        onSign={() => onSign(row)}
                        onView={() => setPreviewRow(row)}
                        onUpload={() => setUploadRow(row)}
                        onCheckout={() => onCheckout(row)}
                        onExchange={() => undefined}
                        onRenew={() => onRenew(row)}
                        onRemove={() => setRemoveRow(row)}
                        onMore={() => onNotice('更多操作待采集')}
                      />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <QftPagination
        page={page}
        pageSize={pageSize}
        total={data?.total ?? 0}
        onPageChange={setPage}
        onPageSizeChange={(next) => {
          setPageSize(next);
          setPage(1);
        }}
      />

      <LandlordContractStatusHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <ContractUploadDialog
        open={Boolean(uploadRow)}
        contractNo={uploadRow?.contractNo}
        onClose={() => setUploadRow(null)}
        onNotice={onNotice}
      />
      {placeholder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div role="dialog" aria-label={placeholder} className="w-full max-w-sm space-y-3 rounded-[16px] bg-white p-5">
            <h3 className="text-[16px] font-semibold">{placeholder}</h3>
            <p className="text-[13px] text-[#526077]">待采集</p>
            <div className="flex justify-end">
              <button type="button" onClick={() => setPlaceholder(null)} className="mw-btn-secondary px-3 py-1.5 text-[12px]">关闭</button>
            </div>
          </div>
        </div>
      )}
      {previewRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div role="dialog" aria-label="合同预览" className="w-full max-w-sm space-y-3 rounded-[16px] bg-white p-5">
            <h3 className="text-[16px] font-semibold">合同预览</h3>
            <p className="text-[13px] text-[#526077]">待采集</p>
            <div className="flex justify-end">
              <button type="button" onClick={() => setPreviewRow(null)} className="mw-btn-secondary px-3 py-1.5 text-[12px]">关闭</button>
            </div>
          </div>
        </div>
      )}
      <MwConfirmDialog
        open={Boolean(removeRow)}
        title="确认删除合同"
        description={removeRow ? `确定删除合同「${removeRow.contractNo}」吗？删除接口未接入，确认后不会发出写请求。` : ''}
        confirmText="确认删除"
        tone="danger"
        onConfirm={() => {
          setRemoveRow(null);
          onNotice('删除接口未接入');
          void queryClient.invalidateQueries({ queryKey: ['contracts'] });
        }}
        onCancel={() => setRemoveRow(null)}
      />
    </div>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  onPage,
  pending = false,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onPage: () => void;
  pending?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label
      className="flex items-center gap-1 text-[#647189]"
      data-filter-pending={pending ? 'true' : undefined}
      title={pending ? '选项已按 F2 铺出，筛选能力待采集' : undefined}
    >
      {label}
      <MwSelect
        aria-label={label}
        size="xs"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          onPage();
        }}
        className="min-w-[88px]"
      >
        {children}
      </MwSelect>
    </label>
  );
}
