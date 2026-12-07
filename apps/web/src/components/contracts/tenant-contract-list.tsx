'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ContractClassification, PriceUnit } from '@mengine/contracts';
import type { ContractRowActionDecision } from '@mengine/domain-rules';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { Download, Plus, Search } from 'lucide-react';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftPagination } from '@/components/qft-pagination';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { ContractHousingFilingPanel } from './contract-housing-filing-panel';
import { ContractRowActions } from './contract-row-actions';
import { ContractPreviewDialog } from './contract-preview-dialog';
import { ContractStatusHelpDialog } from './contract-status-help-dialog';
import { ContractStoreFilter, type ContractStoreOption } from './contract-store-filter';
import { ContractUploadDialog } from './contract-upload-dialog';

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

export interface TenantContractRow extends Partial<ContractClassification> {
  id: string;
  housingId?: string;
  roomId?: string | null;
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
  priceUnit?: PriceUnit | null;
  depositMoney: string | null;
  salesmanName?: string | null;
  signedAt?: string | null;
  createdAt?: string | null;
  previewUrl?: string | null;
  rowActions: ContractRowActionDecision;
}

interface Counts {
  allCount: number;
  toBeSignCount: number;
  activeCount: number;
  renewedCount: number;
  settledCount: number;
}

const EMPTY_FILTERS = {
  tabStatus: '',
  keyword: '',
  businessType: '',
  contractCategory: '',
  contractType: '',
  contractNature: '',
  dateType: 'START',
  contractKind: '',
  storeIds: [] as string[],
  isUploaded: '',
  isSigned: '',
  startDate: '',
  endDate: '',
  expireSort: '',
};

type Filters = typeof EMPTY_FILTERS;

function listParams(filters: Filters, stores: ContractStoreOption[], page: number, pageSize: number) {
  const params = new URLSearchParams({ rentType: 'TENANT_RECEIVABLE', page: String(page), pageSize: String(pageSize) });
  const { storeIds, ...otherFilters } = filters;
  for (const [key, value] of Object.entries(otherFilters)) {
    if (value) params.set(key, value);
  }
  const selectedIds = new Set(storeIds);
  const selectedStores = stores.filter((store) => selectedIds.has(store.id));
  // 全选等同于不加门店条件，沿用服务端默认数据范围（也保留可见的历史合同）。
  if (selectedStores.length < stores.length) {
    for (const store of selectedStores) params.append('storeIds', store.id);
  }
  return params;
}

/** 合同种类选项已采集：「租赁合同 / 非租赁合同」。空值展示与写入来源仍待采集（见 issue#201）。电子 / 纸质显示在「合同类型」列。 */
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

function propertyAddressText(row: TenantContractRow): string {
  return [row.propertyAddressSnapshot, row.roomNumberSnapshot].filter(Boolean).join(' ');
}

/** F1：物业地址是链接，点击进入集中管理房源页，不进合同详情。 */
function propertyAddressHref(row: TenantContractRow): string | null {
  const target = row.roomId || row.housingId;
  if (!target) return null;
  return `/renting/centralized-house?openQftRoomId=${encodeURIComponent(target)}`;
}

export function TenantContractList({
  stores,
  canCreate,
  canSign,
  canCheckout,
  canRenew,
  canEdit,
  canView = false,
  housingFilingContext,
  onRegister,
  onSign,
  onCheckout,
  onExchange,
  onRenew,
  onNotice,
  onError,
}: {
  stores: ContractStoreOption[];
  canCreate: boolean;
  canSign: boolean;
  canCheckout: boolean;
  canRenew: boolean;
  canEdit: boolean;
  /** 查看码：必须显式传入 true 才挂备案面板，避免无权或未知调用方触发窄读接口。 */
  canView?: boolean;
  housingFilingContext?: { sessionEpoch: number; authorizationKey: string };
  onRegister: () => void;
  onSign: (row: TenantContractRow) => void;
  onCheckout: (row: TenantContractRow) => void;
  onExchange: (row: TenantContractRow) => void;
  onRenew: (row: TenantContractRow) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(EMPTY_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState(EMPTY_FILTERS);
  const [resetPending, setResetPending] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [helpOpen, setHelpOpen] = useState(false);
  const [placeholder, setPlaceholder] = useState<string | null>(null);
  const [previewRow, setPreviewRow] = useState<TenantContractRow | null>(null);
  const [uploadRow, setUploadRow] = useState<TenantContractRow | null>(null);
  const [removeRow, setRemoveRow] = useState<TenantContractRow | null>(null);

  const params = listParams(appliedFilters, stores, page, pageSize);
  const queryString = params.toString();

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['contracts', 'tenant-qft', queryString],
    queryFn: async () => {
      const res = await apiRequest<TenantContractRow[]>(`/api/v1/contracts?${queryString}`);
      return { items: res.data, total: res.meta.pagination?.total ?? res.data.length, requestId: res.meta.requestId };
    },
  });
  const { data: counts } = useQuery({
    queryKey: ['contract-counts', 'tenant-qft'],
    queryFn: async () => (await apiRequest<Counts>('/api/v1/contracts/summary-counts?rentType=TENANT_RECEIVABLE')).data,
  });

  const changeFilter = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    // 重置后的条件等到搜索再生效；其它时候沿用原有的即时筛选。
    if (resetPending || key === 'keyword') return;
    setAppliedFilters((previous) => ({ ...previous, [key]: value }));
    setPage(1);
  };

  const search = () => {
    const filters = { ...draft, keyword: draft.keyword.trim() };
    const nextQuery = listParams(filters, stores, 1, pageSize).toString();
    if (nextQuery === queryString) {
      void refetch();
    } else {
      // 显式搜索也要刷新已经在缓存中的结果。
      void queryClient.invalidateQueries({ queryKey: ['contracts', 'tenant-qft', nextQuery], exact: true, refetchType: 'none' });
    }
    setAppliedFilters(filters);
    setResetPending(false);
    setPage(1);
  };

  const reset = () => {
    setDraft(EMPTY_FILTERS);
    setResetPending(true);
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
          value={draft.keyword}
          onChange={(e) => changeFilter('keyword', e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') search();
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
        <FilterSelect label="业务类型" value={draft.businessType} onChange={(value) => changeFilter('businessType', value)}>
          <option value="">请选择</option>
          <option value="WHOLE">整租</option>
          <option value="JOINT">合租</option>
          <option value="CENTRALIZED">集中</option>
        </FilterSelect>
        {/* F1 原文：合同类别为双方合同 / 三方合同；筛选接通留给 issue#202。 */}
        <FilterSelect label="合同类别" value={draft.contractCategory} onChange={(value) => changeFilter('contractCategory', value)} pending>
          <option value="">请选择</option>
          <option value="TWO_PARTY">双方合同</option>
          <option value="THREE_PARTY">三方合同</option>
        </FilterSelect>
        {/* 已复核：合同类型以 spec:484 与 G-K01 为准，电子合同 / 纸质合同。 */}
        <FilterSelect label="合同类型" value={draft.contractType} onChange={(value) => changeFilter('contractType', value)}>
          <option value="">请选择</option>
          <option value="STANDARD_ELECTRONIC">电子合同</option>
          <option value="PAPER_ARCHIVE">纸质合同</option>
        </FilterSelect>
        {/* F1 原文：新签 / 续签 / 转租 / 换房。接口枚举续签仍为 RENEWAL，只改展示，不动已有续约数据。 */}
        <FilterSelect label="合同性质" value={draft.contractNature} onChange={(value) => changeFilter('contractNature', value)}>
          <option value="">请选择</option>
          <option value="NEW_SIGN">新签</option>
          <option value="RENEWAL">续签</option>
          <option value="SUBLEASE">转租</option>
          <option value="ROOM_EXCHANGE">换房</option>
        </FilterSelect>
        <FilterSelect label="日期类型" value={draft.dateType} onChange={(value) => changeFilter('dateType', value)}>
          <option value="START">合同开始</option>
          <option value="END">合同结束</option>
        </FilterSelect>
        <label className="flex items-center gap-1 text-[#647189]">
          <input aria-label="开始日期" type="date" value={draft.startDate} onChange={(e) => changeFilter('startDate', e.target.value)} className="h-[28px] rounded-[6px] border border-[#dce4ec] px-2" />
          至
          <input aria-label="结束日期" type="date" value={draft.endDate} onChange={(e) => changeFilter('endDate', e.target.value)} className="h-[28px] rounded-[6px] border border-[#dce4ec] px-2" />
        </label>
        {/* F1 原文：合同种类为租赁合同 / 非租赁合同；筛选接通留给 issue#202。 */}
        <FilterSelect label="合同种类" value={draft.contractKind} onChange={(value) => changeFilter('contractKind', value)} pending>
          <option value="">请选择</option>
          <option value="LEASE">租赁合同</option>
          <option value="NON_LEASE">非租赁合同</option>
        </FilterSelect>
        <ContractStoreFilter stores={stores} value={draft.storeIds} onChange={(ids) => changeFilter('storeIds', ids)} />
        <FilterSelect label="是否上传" value={draft.isUploaded} onChange={(value) => changeFilter('isUploaded', value)}>
          <option value="">请选择</option>
          <option value="true">已上传</option>
          <option value="false">未上传</option>
        </FilterSelect>
        <FilterSelect label="是否签字" value={draft.isSigned} onChange={(value) => changeFilter('isSigned', value)}>
          <option value="">请选择</option>
          <option value="true">已签字</option>
          <option value="false">未签字</option>
        </FilterSelect>
        <FilterSelect label="合同到期排序" value={draft.expireSort} onChange={(value) => changeFilter('expireSort', value)}>
          <option value="">请选择</option>
          <option value="asc">从近到远</option>
          <option value="desc">从远到近</option>
        </FilterSelect>
        <button
          type="button"
          onClick={search}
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
            onClick={() => changeFilter('tabStatus', tab.key)}
            className={`rounded-full border px-2.5 py-0.5 ${
              draft.tabStatus === tab.key ? 'border-[#245ce5] bg-[#e4eeff] font-semibold text-[#185bb1]' : 'border-[#dce4ec] bg-white text-[#526077]'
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
          <tbody data-contract-list-request-id={data?.requestId}>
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
                  <td>
                    {propertyAddressHref(row) ? (
                      <a href={propertyAddressHref(row) ?? undefined} className="text-[#245ce5] hover:underline">
                        {propertyAddressText(row)}
                      </a>
                    ) : propertyAddressText(row)}
                  </td>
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
                      onUpload={() => setUploadRow(row)}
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
        <ContractPreviewDialog
          open
          fileUrl={previewRow.previewUrl}
          contractNo={previewRow.contractNo}
          onClose={() => setPreviewRow(null)}
          extraSlot={
            canView && housingFilingContext ? (
              <ContractHousingFilingPanel contractId={previewRow.id} canEdit={canEdit} {...housingFilingContext} />
            ) : null
          }
        />
      )}
      <ContractUploadDialog
        open={Boolean(uploadRow)}
        contractNo={uploadRow?.contractNo}
        onClose={() => setUploadRow(null)}
        onNotice={onNotice}
      />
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
  pending = false,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  pending?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label
      className="flex items-center gap-1 text-[#647189]"
      data-filter-pending={pending ? 'true' : undefined}
      title={pending ? '选项已按 F1 铺出，筛选能力待采集' : undefined}
    >
      {label}
      <MwSelect
        aria-label={label}
        size="xs"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-[88px]"
      >
        {children}
      </MwSelect>
    </label>
  );
}
