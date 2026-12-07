'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AUTH_CODES, type HousingFilingSetting } from '@mengine/contracts';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';
import { QUOTA_LABELS } from '@/lib/labels';
import { QftPagination } from '@/components/qft-pagination';
import {
  CONTRACT_TEMPLATE_WARM_TIP,
  ContractTemplateTable,
  TEMPLATE_MEDIUM_TABS,
  shouldRequestTemplateList,
  type ContractTemplateRow,
  type TemplateMediumId,
} from './contract-template-table';
import { ContractTemplatePreviewDialog } from './contract-template-preview-dialog';
import {
  DEPOSIT_TEMPLATE_BODY_HEAD,
  DEPOSIT_TEMPLATE_BODY_TAIL,
  DEPOSIT_TEMPLATE_FUNCTION_NOTE,
  DEPOSIT_TEMPLATE_VARIABLES,
  DepositTemplateTable,
  type DepositTemplateRow,
} from './deposit-template-table';
import { ContractStampSettingsDialog } from './stamp-setting-dialog';

const MAIN_TABS = [
  { id: 'templates', label: '模板设置' },
  { id: 'subjects', label: '公司主体/表单设置' },
  { id: 'usage', label: '电子合同使用记录' },
] as const;

const SUBJECT_TABS = [
  { id: 'company', label: '公司主体设置' },
  { id: 'form', label: '表单主体关联' },
] as const;

const FORM_SUBJECT_COLUMNS = [
  '店面',
  '电子合同',
  '电子交割单',
  '定金收条',
  '退房单/结算单',
  '电子票据',
  '费用清单',
] as const;

const USAGE_COLUMNS = [
  '店面',
  '生成日期',
  '操作人',
  '业务类型',
  '合同类型',
  '合同提供方',
  '房源编号',
  '物业地址 门牌号 房间号',
  '客户姓名',
  '合同性质',
  '合同开始',
  '合同到期',
  '合同状态',
  '操作',
] as const;

type MainTabId = (typeof MAIN_TABS)[number]['id'];
type SubjectTabId = (typeof SUBJECT_TABS)[number]['id'];

interface TemplateApiRow extends ContractTemplateRow {
  contractKind: 'STANDARD' | 'NON_STANDARD';
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
  contractType: 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE' | 'ENTRUST_MANAGED' | 'SUBLEASE_AGREEMENT' | 'ENTERPRISE_BULK';
}

interface LegalSubjectRow {
  id: string;
  subjectName: string;
  legalPersonName: string | null;
  creditCodeEncrypted?: string | null;
}

interface WorkStoreRow {
  id: string;
  storeName: string;
}

interface CaChannelRow {
  id: string;
  legalSubjectId: string;
  legalSubject?: { subjectName: string } | null;
  applicableStoreIds?: string[] | null;
  isActive?: boolean;
}

interface QuotaRow {
  id: string;
  quotaType: string;
  totalPurchased: number;
  usedAmount: number;
}

interface PlaceholderDialog {
  title: string;
  body: string;
}

interface TemplateFilters {
  rentType: string;
  businessType: string;
  contractKind: string;
  templateName: string;
}

/** 使用记录生成日期默认当月，按运行当天计算，不写死采集月份。 */
export function currentMonthRange(now = new Date()): { start: string; end: string } {
  const pad = (value: number) => String(value).padStart(2, '0');
  const format = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return { start: format(start), end: format(end) };
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  pending = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<{ value: string; label: string }>;
  pending?: boolean;
}) {
  return (
    <label
      className="flex items-center gap-1 text-[12px] text-[#647189]"
      data-filter-pending={pending ? 'true' : undefined}
      title={pending ? '选项已按 F3 铺出，筛选能力待采集' : undefined}
    >
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-[30px] rounded-[8px] border border-[#dce4ec] px-2 text-[12px]"
      >
        <option value="">请选择</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  );
}

function FormSubjectCell({ subjectName }: { subjectName: string | null }) {
  if (!subjectName) {
    return <span className="text-[#8b8fa3]">未设置主体</span>;
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span>{subjectName}</span>
      <span className="rounded-[4px] border border-[#bfd6ff] bg-[#e4eeff] px-1 text-[10.5px] text-[#185bb1]">印章</span>
    </span>
  );
}

const HOUSING_FILING_SETTING = '/api/v1/tenant/settings/housing-filing';

function HousingFilingSettingControl({ companyId, sessionEpoch }: { companyId: string; sessionEpoch: number }) {
  const client = useQueryClient();
  const queryKey = ['housing-filing-setting', companyId, sessionEpoch] as const;
  const setting = useQuery({
    queryKey,
    queryFn: async () => (await apiRequest<HousingFilingSetting>(HOUSING_FILING_SETTING, { sessionEpoch })).data,
    retry: false,
  });
  const save = useMutation({
    mutationFn: async (enabled: boolean) => (await apiRequest<HousingFilingSetting>(HOUSING_FILING_SETTING, {
      method: 'PUT', body: { enabled }, sessionEpoch,
    })).data,
    onSuccess: (value) => { client.setQueryData(queryKey, value); },
    retry: false,
  });
  const enabled = setting.data?.enabled;
  return (
    <section aria-label="住建备案设置" className="space-y-2 border-b border-[#e5eaf2] pb-3">
      <h2 className="text-[13.5px] font-semibold">住建备案</h2>
      <p className="text-[12px] text-[#526077]">开关作用于本企业。启用只对之后符合条件的签约自动建档，不补历史；停用不删除已有备案。</p>
      {setting.isLoading && <p role="status">读取住建备案设置中</p>}
      {setting.isError && <p role="alert">无法读取住建备案设置</p>}
      {enabled !== undefined && !setting.isError && (
        <div className="flex items-center gap-3">
          <span role="status">{enabled ? '已启用' : '已停用'}</span>
          <button type="button" className="mw-btn-secondary" disabled={save.isPending || setting.isFetching || save.isError}
            onClick={() => save.mutate(!enabled)}>{enabled ? '停用住建备案' : '启用住建备案'}</button>
        </div>
      )}
      {save.isError && (
        <div role="alert">
          <p>未能确认设置结果，请刷新核对</p>
          <button type="button" className="mw-btn-secondary" disabled={setting.isFetching} onClick={async () => {
            if ((await setting.refetch()).isSuccess) save.reset();
          }}>核对开关状态</button>
        </div>
      )}
    </section>
  );
}

export function ContractSettingsPanel() {
  const { hasPermission, profile, sessionEpoch, switchingCompany } = useAuth();
  const canManage = hasPermission(AUTH_CODES.SYSTEM_RULES_MANAGE);

  const [mainTab, setMainTab] = useState<MainTabId>('templates');
  const [medium, setMedium] = useState<TemplateMediumId>('ELECTRONIC');
  const [subjectTab, setSubjectTab] = useState<SubjectTabId>('company');
  const [showFeatureTip, setShowFeatureTip] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [placeholder, setPlaceholder] = useState<PlaceholderDialog | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [stampTarget, setStampTarget] = useState<TemplateApiRow | null>(null);
  const [templatePage, setTemplatePage] = useState(1);
  const [templatePageSize, setTemplatePageSize] = useState(50);
  const [filters, setFilters] = useState<TemplateFilters>({
    rentType: '',
    businessType: '',
    contractKind: '',
    templateName: '',
  });
  const [usageExpanded, setUsageExpanded] = useState(false);
  const usageDefaultRange = useState(() => currentMonthRange())[0];
  const [usageStart, setUsageStart] = useState(usageDefaultRange.start);
  const [usageEnd, setUsageEnd] = useState(usageDefaultRange.end);
  const [usageStore, setUsageStore] = useState('');
  const [usageBusinessType, setUsageBusinessType] = useState('');
  const [usageContractType, setUsageContractType] = useState('');
  const [usageNature, setUsageNature] = useState('');
  const [usageStatus, setUsageStatus] = useState('');
  const [usageOperator, setUsageOperator] = useState('');
  const [formSubjectFilter, setFormSubjectFilter] = useState('');
  const [formStoreFilter, setFormStoreFilter] = useState('');
  const [formSetFilter, setFormSetFilter] = useState('');

  const listEnabled = mainTab === 'templates' && shouldRequestTemplateList(medium);
  const templateParams = new URLSearchParams({ templateMedium: medium });
  if (filters.rentType) templateParams.set('rentType', filters.rentType);
  if (filters.businessType && filters.businessType !== 'GENERAL') {
    templateParams.set('businessType', filters.businessType);
  }
  const templateQueryString = templateParams.toString();

  const { data: templates = [] } = useQuery({
    queryKey: ['contract-templates', medium, templateQueryString],
    enabled: listEnabled,
    queryFn: async () => (await apiRequest<TemplateApiRow[]>(`/api/v1/contract-templates?${templateQueryString}`)).data,
  });

  const { data: subjects = [] } = useQuery({
    queryKey: ['legal-subjects'],
    enabled: mainTab === 'subjects',
    queryFn: async () => (await apiRequest<LegalSubjectRow[]>('/api/v1/legal-subjects')).data,
  });

  const { data: workStores = [] } = useQuery({
    queryKey: ['contract-settings-work-stores'],
    enabled: mainTab === 'subjects' || mainTab === 'usage',
    queryFn: async () => (await apiRequest<WorkStoreRow[]>('/api/v1/auth/work-context/stores')).data,
  });

  const { data: channels = [] } = useQuery({
    queryKey: ['contract-channels', 'form-subjects'],
    enabled: mainTab === 'subjects' && subjectTab === 'form',
    queryFn: async () => (await apiRequest<CaChannelRow[]>('/api/v1/contract-channels')).data,
  });

  const { data: quotas = [] } = useQuery({
    queryKey: ['tenant-quotas'],
    enabled: mainTab === 'usage',
    queryFn: async () => (await apiRequest<QuotaRow[]>('/api/v1/tenant/quotas')).data,
  });

  const electronicQuota = quotas.find((item) => item.quotaType === 'ELECTRONIC_CONTRACT');
  const electronicRows = medium === 'ELECTRONIC' ? templates : [];
  const paperRows = medium === 'PAPER' ? templates : [];
  const activeRows = medium === 'PAPER' ? paperRows : electronicRows;
  const pagedTemplates = activeRows.slice((templatePage - 1) * templatePageSize, templatePage * templatePageSize);
  const depositRows: DepositTemplateRow[] = [];

  const updateFilter = (key: keyof TemplateFilters, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setTemplatePage(1);
  };

  const changeMedium = (next: TemplateMediumId) => {
    setMedium(next);
    setTemplatePage(1);
  };

  const openPlaceholder = (title: string, body: string) => {
    setPlaceholder({ title, body });
  };

  const channelSubjectForStore = (storeId: string): string | null => {
    const channel = channels.find((item) => {
      if (item.isActive === false) return false;
      const ids = Array.isArray(item.applicableStoreIds) ? item.applicableStoreIds : [];
      return ids.length === 0 || ids.includes(storeId);
    });
    return channel?.legalSubject?.subjectName ?? null;
  };

  return (
    <div className="space-y-3">
      {profile?.isSuperManager && !switchingCompany && (
        <HousingFilingSettingControl key={`${profile.companyId}:${sessionEpoch}`} companyId={profile.companyId} sessionEpoch={sessionEpoch} />
      )}
      <div className="flex items-center justify-between gap-3 border-b border-[#e5eaf2]">
        <div className="flex gap-6">
          {MAIN_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`py-2 text-[13.5px] ${mainTab === tab.id ? 'font-semibold text-[#245ce5]' : 'text-[#526077]'}`}
              onClick={() => setMainTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="mw-btn-secondary px-2.5 py-1 text-[12px]"
          onClick={() => openPlaceholder('设置', '设置表单待采集')}
        >
          设置
        </button>
      </div>

      {showFeatureTip && (
        <div
          data-testid="contract-new-feature-tip"
          className="flex items-start justify-between gap-3 rounded-[10px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2"
        >
          <p data-testid="contract-new-feature-text" className="text-[12px] leading-5 text-[#9a5b10]">
            新增功能 合同模版已支持独立设置签约主体功能
          </p>
          <button
            type="button"
            aria-label="关闭新增功能提示"
            className="text-[16px] leading-none text-[#9a5b10]"
            onClick={() => setShowFeatureTip(false)}
          >
            ×
          </button>
        </div>
      )}

      {notice && <p data-testid="contract-notice" className="rounded-[10px] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{notice}</p>}

      {mainTab === 'templates' && (
        <div className="space-y-3">
          <div className="flex gap-3">
            {TEMPLATE_MEDIUM_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`rounded-[8px] px-3 py-1.5 text-[12px] ${medium === tab.id ? 'bg-[#e4eeff] font-medium text-[#245ce5]' : 'text-[#526077]'}`}
                onClick={() => changeMedium(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {medium === 'ELECTRONIC' && (
            <div className="space-y-2">
              <p data-testid="electronic-quota-notice" className="rounded-[8px] bg-[#f8fbff] px-3 py-2 text-[12px] text-[#526077]">
                三方电子合同数量剩余0份{' '}
                <button
                  type="button"
                  className="font-medium text-[#245ce5]"
                  onClick={() => setNotice('充值未接入')}
                >
                  立即充值&gt;
                </button>
              </p>
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <FilterSelect
                    label="合同类别"
                    value={filters.rentType}
                    onChange={(value) => updateFilter('rentType', value)}
                    options={[
                      { value: 'TENANT_RECEIVABLE', label: '租客' },
                      { value: 'LANDLORD_PAYABLE', label: '房东' },
                    ]}
                  />
                  <FilterSelect
                    label="业务类型"
                    value={filters.businessType}
                    onChange={(value) => updateFilter('businessType', value)}
                    options={[
                      { value: 'CENTRALIZED', label: '集中' },
                      { value: 'WHOLE', label: '整租' },
                      { value: 'JOINT', label: '合租' },
                      { value: 'GENERAL', label: '通用' },
                    ]}
                    pending={filters.businessType === 'GENERAL'}
                  />
                  <FilterSelect
                    label="合同种类"
                    value={filters.contractKind}
                    onChange={(value) => updateFilter('contractKind', value)}
                    options={[
                      { value: 'LEASE', label: '租赁合同' },
                      { value: 'NON_LEASE', label: '非租赁合同' },
                    ]}
                    pending
                  />
                  <input
                    aria-label="模板名称"
                    placeholder="模板名称"
                    title="模板名称搜索能力待采集"
                    value={filters.templateName}
                    onChange={(event) => updateFilter('templateName', event.target.value)}
                    className="h-[30px] w-44 rounded-[8px] border border-[#dce4ec] px-2 text-[12px]"
                  />
                </div>
                {canManage && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="mw-btn-primary px-3 py-1.5 text-[12px]"
                      onClick={() => openPlaceholder('新增标准合同', '新增表单字段待采集')}
                    >
                      新增标准合同
                    </button>
                    <button
                      type="button"
                      className="mw-btn-primary px-3 py-1.5 text-[12px]"
                      onClick={() => openPlaceholder('新增非标准合同', '新增表单字段待采集')}
                    >
                      新增非标准合同
                    </button>
                  </div>
                )}
              </div>
              <ContractTemplateTable
                rows={pagedTemplates}
                canManage={canManage}
                onPreview={() => setPreviewOpen(true)}
                onEdit={() => openPlaceholder('修改', '修改合同模板表单待采集')}
                onStamp={(row) => setStampTarget(row as TemplateApiRow)}
                onMore={() => openPlaceholder('更多', '更多操作待采集')}
              />
            </div>
          )}

          {medium === 'PAPER' && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <FilterSelect
                    label="合同类别"
                    value={filters.rentType}
                    onChange={(value) => updateFilter('rentType', value)}
                    options={[
                      { value: 'TENANT_RECEIVABLE', label: '租客' },
                      { value: 'LANDLORD_PAYABLE', label: '房东' },
                    ]}
                  />
                  <FilterSelect
                    label="业务类型"
                    value={filters.businessType}
                    onChange={(value) => updateFilter('businessType', value)}
                    options={[
                      { value: 'CENTRALIZED', label: '集中' },
                      { value: 'WHOLE', label: '整租' },
                      { value: 'JOINT', label: '合租' },
                      { value: 'GENERAL', label: '通用' },
                    ]}
                    pending={filters.businessType === 'GENERAL'}
                  />
                </div>
                <div className="flex items-center gap-2">
                  {canManage && (
                    <button
                      type="button"
                      className="mw-btn-primary px-3 py-1.5 text-[12px]"
                      onClick={() => openPlaceholder('新增标准合同', '新增表单字段待采集')}
                    >
                      新增标准合同
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-[12px] font-medium text-[#245ce5]"
                    onClick={() => openPlaceholder('查看示例图', '查看示例图待采集')}
                  >
                    查看示例图
                  </button>
                </div>
              </div>
              <ContractTemplateTable
                rows={pagedTemplates}
                canManage={canManage}
                variant="PAPER"
                onPreview={() => openPlaceholder('预览', '纸质合同模板预览待采集')}
                onEdit={() => openPlaceholder('修改', '修改合同模板表单待采集')}
                onStamp={() => openPlaceholder('盖章设置', '纸质合同模板盖章设置待采集')}
                onMore={() => openPlaceholder('更多', '更多操作待采集')}
              />
            </div>
          )}

          {medium === 'DEPOSIT' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <FilterSelect
                    label="业务类型"
                    value={filters.businessType}
                    onChange={(value) => updateFilter('businessType', value)}
                    options={[
                      { value: 'CENTRALIZED', label: '集中' },
                      { value: 'WHOLE', label: '整租' },
                      { value: 'JOINT', label: '合租' },
                      { value: 'GENERAL', label: '通用' },
                    ]}
                    pending
                  />
                  <FilterSelect
                    label="收条类型"
                    value={filters.contractKind}
                    onChange={(value) => updateFilter('contractKind', value)}
                    options={[{ value: 'DEPOSIT_RECEIPT', label: '定金收条' }]}
                    pending
                  />
                </div>
                <div className="flex items-center gap-2">
                  {canManage && (
                    <button
                      type="button"
                      className="mw-btn-primary px-3 py-1.5 text-[12px]"
                      onClick={() => openPlaceholder('新增模板', '新增模板表单待采集')}
                    >
                      新增模板
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-[12px] font-medium text-[#245ce5]"
                    onClick={() => openPlaceholder('查看示例图', '查看示例图待采集')}
                  >
                    查看示例图
                  </button>
                </div>
              </div>
              <DepositTemplateTable
                rows={depositRows}
                canManage={canManage}
                onPreview={() => openPlaceholder('预览', '定金模板预览待采集')}
                onEdit={() => openPlaceholder('修改模板', '修改模板待采集')}
                onDelete={() => openPlaceholder('删除', '删除模板未接入')}
              />
              <div data-testid="deposit-template-guide" className="space-y-2 rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3 text-[12px] text-[#526077]">
                <h4 className="text-[13px] font-semibold text-[#191b2e]">模板内容</h4>
                <p data-testid="deposit-body-head">{DEPOSIT_TEMPLATE_BODY_HEAD}</p>
                <p data-testid="deposit-body-tail">{DEPOSIT_TEMPLATE_BODY_TAIL}</p>
                <div data-testid="deposit-template-variables" className="flex flex-wrap gap-1.5">
                  {DEPOSIT_TEMPLATE_VARIABLES.map((variable) => (
                    <span key={variable} className="rounded-[4px] border border-[#dce4ec] bg-white px-1.5 py-0.5 text-[11px] text-[#3b4459]">
                      {variable}
                    </span>
                  ))}
                </div>
                <h4 className="text-[13px] font-semibold text-[#191b2e]">功能说明</h4>
                <p data-testid="deposit-function-note">{DEPOSIT_TEMPLATE_FUNCTION_NOTE}</p>
                <p className="text-[11.5px] text-[#8b8fa3]">定金模板接口待采集，以上按 F3 原文展示结构与示例，不写库。</p>
              </div>
            </div>
          )}

          {(medium === 'ELECTRONIC' || medium === 'PAPER') && (
            <p data-testid="contract-warm-tip" className="text-[11.5px] leading-5 text-[#8b8fa3]">
              {CONTRACT_TEMPLATE_WARM_TIP}
            </p>
          )}

          <QftPagination
            page={templatePage}
            pageSize={templatePageSize}
            total={activeRows.length}
            onPageChange={setTemplatePage}
            onPageSizeChange={(next) => {
              setTemplatePageSize(next);
              setTemplatePage(1);
            }}
          />
        </div>
      )}

      {mainTab === 'subjects' && (
        <div className="space-y-3">
          <div className="flex gap-3">
            {SUBJECT_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`rounded-[8px] px-3 py-1.5 text-[12px] ${subjectTab === tab.id ? 'bg-[#e4eeff] font-medium text-[#245ce5]' : 'text-[#526077]'}`}
                onClick={() => setSubjectTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {subjectTab === 'company' && (
            <div className="space-y-2">
              <div className="flex justify-end">
                {canManage && (
                  <button
                    type="button"
                    className="mw-btn-primary px-3 py-1.5 text-[12px]"
                    onClick={() => openPlaceholder('添加新的认证主体', '认证主体向导待采集')}
                  >
                    添加新的认证主体
                  </button>
                )}
              </div>
              {subjects.length === 0 ? (
                <p className="text-[13px] text-[#8b8fa3]">暂无公司主体</p>
              ) : (
                <div className="grid gap-2 md:grid-cols-2">
                  {subjects.map((subject) => (
                    <div key={subject.id} data-testid="company-subject-card" className="space-y-1 rounded-[12px] border border-[#dce4ec] bg-white p-3 text-[12px] text-[#526077]">
                      <div className="flex items-center gap-2">
                        <span data-testid="company-subject-auth" className="rounded-[4px] border border-[#bfe5d2] bg-[#edf8f2] px-1.5 py-0.5 text-[11px] text-[#216c54]">已授权</span>
                        <span data-testid="company-subject-verified" className="rounded-[4px] border border-[#bfd6ff] bg-[#e4eeff] px-1.5 py-0.5 text-[11px] text-[#185bb1]">企业认证</span>
                      </div>
                      <p data-testid="company-subject-name" className="text-[14px] font-semibold text-[#191b2e]">{subject.subjectName}</p>
                      <p data-testid="company-subject-expiry">授权到期日：待核</p>
                      <p data-testid="company-subject-legal-person">企业法人：{subject.legalPersonName || '待核'}</p>
                      <p data-testid="company-subject-credit-code">统一社会信用代码：{subject.creditCodeEncrypted ? '已加密' : '待核'}</p>
                      <p data-testid="company-subject-ca-note" className="text-[11.5px] text-[#8b8fa3]">{'由"e签宝"提供法律认证'}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {subjectTab === 'form' && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <FilterSelect
                    label="主体:"
                    value={formSubjectFilter}
                    onChange={setFormSubjectFilter}
                    options={subjects.map((subject) => ({ value: subject.id, label: subject.subjectName }))}
                    pending
                  />
                  <FilterSelect
                    label="店面:"
                    value={formStoreFilter}
                    onChange={setFormStoreFilter}
                    options={workStores.map((store) => ({ value: store.id, label: store.storeName }))}
                  />
                  <FilterSelect
                    label="是否设置主体:"
                    value={formSetFilter}
                    onChange={setFormSetFilter}
                    options={[
                      { value: 'true', label: '已设置主体' },
                      { value: 'false', label: '未设置主体' },
                    ]}
                    pending
                  />
                </div>
                <div className="flex items-center gap-2">
                  {canManage && (
                    <button
                      type="button"
                      className="mw-btn-primary px-3 py-1.5 text-[12px]"
                      onClick={() => openPlaceholder('批量操作', '批量操作待采集')}
                    >
                      批量操作
                    </button>
                  )}
                  <button
                    type="button"
                    className="mw-btn-secondary px-3 py-1.5 text-[12px]"
                    onClick={() => openPlaceholder('预览', '表单主体关联预览待采集')}
                  >
                    预览
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="mw-qft-table w-full text-left text-[12px]">
                  <thead>
                    <tr>
                      {FORM_SUBJECT_COLUMNS.map((column) => (
                        <th key={column} className="px-3 py-2 font-medium text-[#526077]">{column}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {workStores.length === 0 ? (
                      <tr>
                        <td colSpan={FORM_SUBJECT_COLUMNS.length} className="px-3 py-6 text-center text-[#8b8fa3]">暂无数据</td>
                      </tr>
                    ) : workStores.map((store) => (
                      <tr key={store.id} className="border-t border-[#e5eaf2]">
                        <td className="px-3 py-2">{store.storeName}</td>
                        <td className="px-3 py-2"><FormSubjectCell subjectName={channelSubjectForStore(store.id)} /></td>
                        {FORM_SUBJECT_COLUMNS.slice(2).map((column) => (
                          <td key={column} className="px-3 py-2"><FormSubjectCell subjectName={null} /></td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <QftPagination
                page={1}
                pageSize={50}
                total={workStores.length}
                onPageChange={() => undefined}
                onPageSizeChange={() => undefined}
              />
            </div>
          )}
        </div>
      )}

      {mainTab === 'usage' && (
        <div className="space-y-2">
          {electronicQuota && (
            <p data-testid="usage-quota-line" className="text-[12px] text-[#526077]">
              {QUOTA_LABELS.ELECTRONIC_CONTRACT}：已用 {electronicQuota.usedAmount} / 总量 {electronicQuota.totalPurchased}
            </p>
          )}
          <div className="flex flex-wrap items-end gap-2 text-[12px]">
            <FilterSelect
              label="店面"
              value={usageStore}
              onChange={setUsageStore}
              options={workStores.map((store) => ({ value: store.id, label: store.storeName }))}
              pending
            />
            <label className="flex items-center gap-1 text-[#647189]">
              生成日期
              <input aria-label="生成日期开始" type="date" value={usageStart} onChange={(event) => setUsageStart(event.target.value)} className="h-[30px] rounded-[8px] border border-[#dce4ec] px-2 text-[12px]" />
              至
              <input aria-label="生成日期结束" type="date" value={usageEnd} onChange={(event) => setUsageEnd(event.target.value)} className="h-[30px] rounded-[8px] border border-[#dce4ec] px-2 text-[12px]" />
            </label>
            <FilterSelect
              label="业务类型"
              value={usageBusinessType}
              onChange={setUsageBusinessType}
              options={[
                { value: 'CENTRALIZED', label: '集中' },
                { value: 'WHOLE', label: '整租' },
                { value: 'JOINT', label: '合租' },
                { value: 'GENERAL', label: '通用' },
              ]}
              pending
            />
            <FilterSelect
              label="合同类型"
              value={usageContractType}
              onChange={setUsageContractType}
              options={[
                { value: 'TENANT', label: '租客' },
                { value: 'LANDLORD', label: '房东' },
              ]}
              pending
            />
            <button
              type="button"
              className="mw-btn-primary h-[30px] px-3 text-[12px]"
              onClick={() => setNotice('电子合同使用记录接口待采集')}
            >
              搜索
            </button>
            <button
              type="button"
              aria-expanded={usageExpanded}
              className="mw-btn-secondary h-[30px] px-3 text-[12px]"
              onClick={() => setUsageExpanded((current) => !current)}
            >
              展开/收起
            </button>
          </div>
          {usageExpanded && (
            <div data-testid="usage-expanded-filters" className="flex flex-wrap items-end gap-2 text-[12px]">
              <FilterSelect
                label="合同性质"
                value={usageNature}
                onChange={setUsageNature}
                options={[
                  { value: 'NEW_SIGN', label: '新签合同' },
                  { value: 'RENEWAL', label: '续签合同' },
                ]}
                pending
              />
              <FilterSelect
                label="合同状态"
                value={usageStatus}
                onChange={setUsageStatus}
                options={[
                  { value: 'NORMAL', label: '正常' },
                  { value: 'DELETED', label: '删除' },
                ]}
                pending
              />
              <label className="flex items-center gap-1 text-[#647189]">
                操作人
                <input
                  aria-label="操作人"
                  placeholder="请输入"
                  value={usageOperator}
                  onChange={(event) => setUsageOperator(event.target.value)}
                  className="h-[30px] w-40 rounded-[8px] border border-[#dce4ec] px-2 text-[12px]"
                />
              </label>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="mw-qft-table w-full text-left text-[12px]">
              <thead>
                <tr>
                  {USAGE_COLUMNS.map((column) => (
                    <th key={column} className="px-3 py-2 font-medium text-[#526077]">{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={USAGE_COLUMNS.length} className="px-3 py-6 text-center text-[#8b8fa3]">暂无数据</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p data-testid="usage-pending-note" className="text-[11.5px] text-[#8b8fa3]">
            电子合同使用记录接口待采集，电子签未接入；当前只铺筛选与原文字段，不展示生产数据。
          </p>
          <QftPagination
            page={1}
            pageSize={50}
            total={0}
            onPageChange={() => undefined}
            onPageSizeChange={() => undefined}
          />
        </div>
      )}

      {placeholder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div role="dialog" aria-label={placeholder.title} className="w-full max-w-sm space-y-3 rounded-[16px] bg-white p-5 shadow-2xl">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">{placeholder.title}</h3>
            <p data-testid="placeholder-body" className="text-[13px] text-[#526077]">{placeholder.body}</p>
            <div className="flex justify-end">
              <button type="button" className="mw-btn-secondary px-3 py-1.5 text-[12px]" onClick={() => setPlaceholder(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      <ContractTemplatePreviewDialog open={previewOpen} onClose={() => setPreviewOpen(false)} />

      <ContractStampSettingsDialog
        open={Boolean(stampTarget)}
        templateName={stampTarget?.templateName || ''}
        onClose={() => setStampTarget(null)}
        onNotice={setNotice}
      />
    </div>
  );
}
