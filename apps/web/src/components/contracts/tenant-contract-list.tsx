'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ContractRowActionDecision } from '@mengine/domain-rules';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { Download, Plus, Search } from 'lucide-react';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftPagination } from '@/components/qft-pagination';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { ContractRowActions } from './contract-row-actions';
import { ContractStatusHelpDialog } from './contract-status-help-dialog';

const TABS = [
  { key: '', label: '全部', countKey: 'allCount' },
  { key: '待签字', label: '待签字', countKey: 'toBeSignCount' },
  { key: '在租中', label: '在租中', countKey: 'activeCount' },
  { key: '已被续约', label: '已被续约', countKey: 'renewedCount' },
  { key: '已退房', label: '已退房', countKey: 'settledCount' },
] as const;

const COLUMNS = [
  '店面',
  '合同状态',
  '合同种类',
  '合同类型',
  '物业地址',
  '租客姓名',
  '租客电话',
  '合同期限',
  '租金',
  '押金',
  '业务员',
  '业务类型',
  '签约日期',
  '生成日期',
  '操作',
] as const;

export interface TenantContractRow {
  id: string;
  contractNo: string;
  version: number;
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  contractStatus: string;
  signStatus: string;
  beforeAuditStatus: string;
  afterAuditStatus: string;
  storeName?: string | null;
  displayStatus: string;
  displayBadge?: string | null;
  contractType?: string;
  contractNature?: string;
  propertyAddressSnapshot: string;
  roomNumberSnapshot: string | null;
  counterpartyNameSnapshot: string;
  counterpartyPhoneMasked: string;
  contractStart: string;
  contractEnd: string;
  rentPrice: string | null;
  depositMoney: string | null;
  salesmanName?: string | null;
  signedAt?: string | null;
  createdAt?: string | null;
  rowActions: ContractRowActionDecision;
}

interface Counts {
  allCount: number;
  toBeSignCount: number;
  activeCount: number;
  renewedCount: number;
  settledCount: number;
}

/** 合同种类的真实选项未采集。待与全房通核对。电子 / 纸质显示在「合同类型」列。 */
function kindLabel(): string {
  return '待采集';
}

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

export function TenantContractList({
  stores,
  canCreate,
  canSign,
  canCheckout,
  canRenew,
  canEdit,
  onRegister,
  onSign,
  onCheckout,
  onExchange,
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
  onSign: (row: TenantContractRow) => void;
  onCheckout: (row: TenantContractRow) => void;
  onExchange: (row: TenantContractRow) => void;
  onRenew: (row: TenantContractRow) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [tabStatus, setTabStatus] = useState('');
  const [keywordDraft, setKeywordDraft] = useState('');
  const [keyword, setKeyword] = useState('');
  const [businessType, setBusinessType] = useState('');
  const [contractType, setContractType] = useState('');
  const [contractNature, setContractNature] = useState('');
  const [storeId, setStoreId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [expireSort, setExpireSort] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [helpOpen, setHelpOpen] = useState(false);
  const [placeholder, setPlaceholder] = useState<string | null>(null);
  const [previewRow, setPreviewRow] = useState<TenantContractRow | null>(null);
  const [removeRow, setRemoveRow] = useState<TenantContractRow | null>(null);

  const params = new URLSearchParams({ rentType: 'TENANT_RECEIVABLE', page: String(page), pageSize: String(pageSize) });
  if (tabStatus) params.set('tabStatus', tabStatus);
  if (keyword) params.set('keyword', keyword);
  if (businessType) params.set('businessType', businessType);
  if (contractType) params.set('contractType', contractType);
  if (contractNature) params.set('contractNature', contractNature);
  if (storeId) params.set('storeId', storeId);
  if (startDate) params.set('startDate', startDate);
  if (endDate) params.set('endDate', endDate);
  if (expireSort) params.set('expireSort', expireSort);
  const queryString = params.toString();

  const { data, isLoading } = useQuery({
    queryKey: ['contracts', 'tenant-qft', queryString],
    queryFn: async () => {
      const res = await apiRequest<TenantContractRow[]>(`/api/v1/contracts?${queryString}`);
      return { items: res.data, total: res.meta.pagination?.total ?? res.data.length };
    },
  });
  const { data: counts } = useQuery({
    queryKey: ['contract-counts', 'tenant-qft'],
    queryFn: async () => (await apiRequest<Counts>('/api/v1/contracts/summary-counts?rentType=TENANT_RECEIVABLE')).data,
  });

  const reset = () => {
    setKeywordDraft('');
    setKeyword('');
    setBusinessType('');
    setContractType('');
    setContractNature('');
    setStoreId('');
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
      const filename = await apiDownloadFile(`/api/v1/contracts/export?${exportParams.toString()}`, `租客合同_${today}.xlsx`);
      onNotice(`已导出与全房通对齐的合同 Excel：${filename}`);
    } catch (err) {
      onError((err as Error).message || '导出合同 Excel 失败');
    }
  };

  return (
    <div data-tenant-contract-list className="flex flex-1 flex-col">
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
          placeholder="姓名/电话/物业地址/业务员/门牌号/房间号"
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
            登记租客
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
          <option value="">全部</option>
          <option value="WHOLE">整租</option>
          <option value="JOINT">合租</option>
          <option value="CENTRALIZED">集中</option>
        </FilterSelect>
        <PendingSelect label="合同类别" />
        {/* 已复核：合同类型以 spec:484 与 G-K01 为准，电子合同 / 纸质合同。 */}
        <FilterSelect label="合同类型" value={contractType} onChange={setContractType} onPage={() => setPage(1)}>
          <option value="">全部</option>
          <option value="STANDARD_ELECTRONIC">电子合同</option>
          <option value="PAPER_ARCHIVE">纸质合同</option>
        </FilterSelect>
        {/* 新签 / 续约对应登记表单的合同性质。租赁 / 非租赁未采集。 */}
        <FilterSelect label="合同性质" value={contractNature} onChange={setContractNature} onPage={() => setPage(1)}>
          <option value="">全部</option>
          <option value="NEW_SIGN">新签合同</option>
          <option value="RENEWAL">续约合同</option>
        </FilterSelect>
        <label className="flex items-center gap-1 text-[#647189]">
          合同开始
          <input aria-label="合同开始起" type="date" value={startDate} onChange={(e) => { setStartDate(e.target.value); setPage(1); }} className="h-[28px] rounded-[6px] border border-[#dce4ec] px-2" />
          至
          <input aria-label="合同开始止" type="date" value={endDate} onChange={(e) => { setEndDate(e.target.value); setPage(1); }} className="h-[28px] rounded-[6px] border border-[#dce4ec] px-2" />
        </label>
        <PendingSelect label="合同种类" />
        <FilterSelect label="店" value={storeId} onChange={setStoreId} onPage={() => setPage(1)}>
          <option value="">全部</option>
          {stores.map((store) => (
            <option key={store.id} value={store.id}>{store.storeName}</option>
          ))}
        </FilterSelect>
        <PendingSelect label="是否上传" />
        <PendingSelect label="是否签字" />
        <FilterSelect label="合同到期排序" value={expireSort} onChange={setExpireSort} onPage={() => setPage(1)}>
          <option value="">默认</option>
          <option value="asc">升</option>
          <option value="desc">降</option>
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
              {COLUMNS.map((column) => (
                <th key={column}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={COLUMNS.length} className="px-4 py-10 text-center text-[#8b8fa3]">加载中</td>
              </tr>
            ) : !data || data.items.length === 0 ? (
              <tr>
                <td colSpan={COLUMNS.length} className="px-4 py-10 text-center text-[#8b8fa3]">暂无租客合同</td>
              </tr>
            ) : (
              data.items.map((row) => (
                <tr key={row.id}>
                  <td>{row.storeName || '—'}</td>
                  <td>{row.displayBadge ? `${row.displayStatus} ${row.displayBadge}` : row.displayStatus}</td>
                  <td>{kindLabel()}</td>
                  <td>{typeLabel(row.contractType)}</td>
                  <td>{[row.propertyAddressSnapshot, row.roomNumberSnapshot].filter(Boolean).join(' ')}</td>
                  <td>{row.counterpartyNameSnapshot}</td>
                  <td>{row.counterpartyPhoneMasked}</td>
                  <td>{termText(row.contractStart, row.contractEnd)}</td>
                  <td>{moneyText(row.rentPrice)}</td>
                  <td>{moneyText(row.depositMoney)}</td>
                  <td>{row.salesmanName || '—'}</td>
                  <td>{businessLabel(row.businessType)}</td>
                  <td>{row.displayStatus === '待签字' || !row.signedAt ? '-' : row.signedAt}</td>
                  <td>{row.createdAt || '—'}</td>
                  <td>
                    <ContractRowActions
                      decision={row.rowActions}
                      canSign={canSign}
                      canCheckout={canCheckout}
                      canRenew={canRenew}
                      canEdit={canEdit}
                      onSign={() => onSign(row)}
                      onView={() => setPreviewRow(row)}
                      onUpload={() => onNotice('上传接口未接入')}
                      onCheckout={() => onCheckout(row)}
                      onExchange={() => onExchange(row)}
                      onRenew={() => onRenew(row)}
                      onRemove={() => setRemoveRow(row)}
                    />
                  </td>
                </tr>
              ))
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

      <ContractStatusHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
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
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onPage: () => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex items-center gap-1 text-[#647189]">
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

function PendingSelect({ label }: { label: string }) {
  return (
    <label className="flex items-center gap-1 text-[#647189]">
      {label}
      <MwSelect aria-label={label} size="xs" value="" onChange={() => undefined} className="min-w-[88px]">
        <option value="">待采集</option>
      </MwSelect>
    </label>
  );
}
