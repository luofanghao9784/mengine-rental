'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AUTH_CODES } from '@mengine/contracts';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';
import { BUSINESS_TYPE_LABELS, QUOTA_LABELS } from '@/lib/labels';
import {
  ContractTemplateTable,
  TEMPLATE_MEDIUM_TABS,
  shouldRequestTemplateList,
  type ContractTemplateRow,
  type TemplateMediumId,
} from './contract-template-table';
import { StampSettingDialog } from './stamp-setting-dialog';
import { sanitizeContractTemplateHtml } from './sanitize-template-html';

const MAIN_TABS = [
  { id: 'templates', label: '模板设置' },
  { id: 'subjects', label: '公司主体/表单设置' },
  { id: 'usage', label: '电子合同使用记录' },
] as const;

type MainTabId = (typeof MAIN_TABS)[number]['id'];

interface TemplateApiRow extends ContractTemplateRow {
  contractKind: 'STANDARD' | 'NON_STANDARD';
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
  contractType: 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE' | 'ENTRUST_MANAGED' | 'SUBLEASE_AGREEMENT' | 'ENTERPRISE_BULK';
  stampConfig?: { personMemberIds?: string[] };
}

interface LegalSubjectRow {
  id: string;
  subjectName: string;
  legalPersonName: string | null;
}

interface QuotaRow {
  id: string;
  quotaType: string;
  totalPurchased: number;
  usedAmount: number;
}

const EMPTY_FORM: {
  templateName: string;
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
  contractType: TemplateApiRow['contractType'];
} = {
  templateName: '',
  businessType: 'WHOLE',
  rentType: 'TENANT_RECEIVABLE',
  contractType: 'STANDARD_ELECTRONIC',
};

export function ContractSettingsPanel() {
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const canManage = hasPermission(AUTH_CODES.SYSTEM_RULES_MANAGE);
  const [mainTab, setMainTab] = useState<MainTabId>('templates');
  const [medium, setMedium] = useState<TemplateMediumId>('ELECTRONIC');
  const [createKind, setCreateKind] = useState<'STANDARD' | 'NON_STANDARD' | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editing, setEditing] = useState<TemplateApiRow | null>(null);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [stampTarget, setStampTarget] = useState<TemplateApiRow | null>(null);
  const [moreTarget, setMoreTarget] = useState<TemplateApiRow | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const listEnabled = mainTab === 'templates' && shouldRequestTemplateList(medium);
  const { data: templates = [] } = useQuery({
    queryKey: ['contract-templates', medium, showInactive],
    enabled: listEnabled,
    queryFn: async () => (
      await apiRequest<TemplateApiRow[]>(
        `/api/v1/contract-templates?templateMedium=${medium}${showInactive ? '&includeInactive=true' : ''}`,
      )
    ).data,
  });

  const { data: subjects = [] } = useQuery({
    queryKey: ['legal-subjects'],
    enabled: mainTab === 'subjects',
    queryFn: async () => (await apiRequest<LegalSubjectRow[]>('/api/v1/legal-subjects')).data,
  });

  const { data: quotas = [] } = useQuery({
    queryKey: ['tenant-quotas'],
    enabled: mainTab === 'usage',
    queryFn: async () => (await apiRequest<QuotaRow[]>('/api/v1/tenant/quotas')).data,
  });

  const refreshTemplates = async () => {
    await queryClient.invalidateQueries({ queryKey: ['contract-templates'] });
  };

  /** 停用或启用后就地改这一行，列表不用重取，刚停用的模板仍能立刻再启用。 */
  const applyTemplateActive = (templateId: string, isActive: boolean) => {
    queryClient.setQueryData<TemplateApiRow[]>(['contract-templates', medium, showInactive], (rows) =>
      rows?.map((row) => (row.id === templateId ? { ...row, isActive } : row)),
    );
  };

  const openCreate = (kind: 'STANDARD' | 'NON_STANDARD') => {
    setCreateKind(kind);
    setEditing(null);
    setForm({
      ...EMPTY_FORM,
      contractType: medium === 'PAPER' ? 'PAPER_ARCHIVE' : 'STANDARD_ELECTRONIC',
    });
    setError(null);
  };

  const submitTemplate = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      if (editing) {
        await apiRequest(`/api/v1/contract-templates/${editing.id}`, {
          method: 'PATCH',
          body: {
            templateName: form.templateName,
            businessType: form.businessType,
            rentType: form.rentType,
            contractType: form.contractType,
          },
        });
      } else if (createKind) {
        await apiRequest('/api/v1/contract-templates', {
          method: 'POST',
          body: {
            templateName: form.templateName,
            businessType: form.businessType,
            rentType: form.rentType,
            contractType: form.contractType,
            contractKind: createKind,
          },
        });
      }
      setCreateKind(null);
      setEditing(null);
      await refreshTemplates();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const electronicQuota = quotas.find((item) => item.quotaType === 'ELECTRONIC_CONTRACT');

  return (
    <div className="space-y-3">
      <div className="flex gap-6 border-b border-[#e5eaf2]">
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

      {notice && <p className="rounded-[10px] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{notice}</p>}

      {mainTab === 'templates' && (
        <div className="space-y-3">
          <div className="flex gap-3">
            {TEMPLATE_MEDIUM_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`rounded-[8px] px-3 py-1.5 text-[12px] ${medium === tab.id ? 'bg-[#e4eeff] font-medium text-[#245ce5]' : 'text-[#526077]'}`}
                onClick={() => setMedium(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div className="flex gap-2">
              {(['合同类别', '业务类型', '合同种类'] as const).map((label) => (
                <label key={label} className="text-[12px] text-[#526077]">
                  {label}
                  <select aria-label={label} defaultValue="" className="ml-1 h-[32px] rounded-[8px] border border-[#dce4ec] px-2 text-[12px]">
                    <option value="">待采集</option>
                  </select>
                </label>
              ))}
            </div>
            {canManage && shouldRequestTemplateList(medium) && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-pressed={showInactive}
                  onClick={() => setShowInactive((prev) => !prev)}
                  className={`rounded-[8px] px-2.5 py-1 text-[12px] ${showInactive ? 'bg-[#e4eeff] text-[#245ce5]' : 'text-[#526077]'}`}
                >
                  显示已停用
                </button>
                <button type="button" className="mw-btn-primary px-3 py-1.5 text-[12px]" onClick={() => openCreate('STANDARD')}>+ 新增标准合同</button>
                <button type="button" className="mw-btn-primary px-3 py-1.5 text-[12px]" onClick={() => openCreate('NON_STANDARD')}>+ 新增非标准合同</button>
              </div>
            )}
          </div>
          {medium === 'DEPOSIT' ? (
            <p className="rounded-[10px] border border-dashed border-[#dce4ec] px-4 py-8 text-center text-[13px] text-[#647189]">
              电子定金模板待采集
            </p>
          ) : (
            <ContractTemplateTable
              rows={templates}
              canManage={canManage}
              onPreview={(row) => setPreviewHtml(sanitizeContractTemplateHtml(row.templateContentHtml || ''))}
              onEdit={(row) => {
                const full = templates.find((item) => item.id === row.id);
                if (!full) return;
                setEditing(full);
                setCreateKind(null);
                setForm({
                  templateName: full.templateName,
                  businessType: full.businessType,
                  rentType: full.rentType,
                  contractType: full.contractType,
                });
              }}
              onStamp={(row) => {
                const full = templates.find((item) => item.id === row.id);
                if (full) setStampTarget(full);
              }}
              onMore={(row) => {
                const full = templates.find((item) => item.id === row.id);
                if (full) setMoreTarget(full);
              }}
            />
          )}
        </div>
      )}

      {mainTab === 'subjects' && (
        <div className="space-y-2">
          <p className="text-[12px] text-[#647189]">公司主体 / 表单设置待采集</p>
          {subjects.length === 0 ? (
            <p className="text-[13px] text-[#8b8fa3]">暂无公司主体</p>
          ) : (
            <ul className="space-y-1 text-[13px] text-[#191b2e]">
              {subjects.map((subject) => (
                <li key={subject.id}>{subject.subjectName}{subject.legalPersonName ? ` · ${subject.legalPersonName}` : ''}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {mainTab === 'usage' && (
        <div className="space-y-2">
          <p className="text-[12px] text-[#647189]">电子合同使用记录待采集</p>
          {electronicQuota ? (
            <p className="text-[13px] text-[#191b2e]">
              {QUOTA_LABELS.ELECTRONIC_CONTRACT}：已用 {electronicQuota.usedAmount} / 总量 {electronicQuota.totalPurchased}
            </p>
          ) : (
            <p className="text-[13px] text-[#8b8fa3]">暂无电子合同使用记录</p>
          )}
        </div>
      )}

      {(createKind || editing) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form onSubmit={(event) => void submitTemplate(event)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">{editing ? '修改合同模板' : createKind === 'NON_STANDARD' ? '新增非标准合同' : '新增标准合同'}</h3>
            <p className="rounded-[8px] bg-[#f8fbff] px-3 py-2 text-[12px] text-[#526077]">新增表单字段待采集</p>
            {error && <p className="text-[12px] text-[#a43e42]">{error}</p>}
            <label className="block text-[12px] text-[#526077]">
              模板名称
              <input required value={form.templateName} onChange={(event) => setForm({ ...form, templateName: event.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
            </label>
            <div className="grid grid-cols-3 gap-2">
              <label className="text-[12px] text-[#526077]">
                业态
                <select aria-label="业态" value={form.businessType} onChange={(event) => setForm({ ...form, businessType: event.target.value as typeof form.businessType })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 text-[12px]">
                  <option value="CENTRALIZED">集中式</option>
                  <option value="WHOLE">整租</option>
                  <option value="JOINT">合租</option>
                </select>
              </label>
              <label className="text-[12px] text-[#526077]">
                合同方向
                <select aria-label="合同方向" value={form.rentType} onChange={(event) => setForm({ ...form, rentType: event.target.value as typeof form.rentType })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 text-[12px]">
                  <option value="TENANT_RECEIVABLE">租客合同</option>
                  <option value="LANDLORD_PAYABLE">房东合同</option>
                </select>
              </label>
              <label className="text-[12px] text-[#526077]">
                契约类型
                <select aria-label="契约类型" value={form.contractType} onChange={(event) => setForm({ ...form, contractType: event.target.value as typeof form.contractType })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 text-[12px]">
                  <option value="STANDARD_ELECTRONIC">电子签署</option>
                  <option value="PAPER_ARCHIVE">纸质归档</option>
                  <option value="ENTRUST_MANAGED">房东托管</option>
                </select>
              </label>
            </div>
            <p className="sr-only">{BUSINESS_TYPE_LABELS[form.businessType]}</p>
            <div className="flex justify-end gap-2">
              <button type="button" className="mw-btn-secondary px-3.5 py-2 text-[12px]" onClick={() => { setCreateKind(null); setEditing(null); }}>关闭</button>
              <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">保存模板</button>
            </div>
          </form>
        </div>
      )}

      {previewHtml !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div className="w-full max-w-lg space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">预览</h3>
            <div data-testid="template-preview" dangerouslySetInnerHTML={{ __html: previewHtml }} />
            <div className="flex justify-end">
              <button type="button" className="mw-btn-secondary px-3.5 py-2 text-[12px]" onClick={() => setPreviewHtml(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      <StampSettingDialog
        open={Boolean(stampTarget)}
        templateName={stampTarget?.templateName || ''}
        stampPersonOnly={stampTarget?.stampPersonOnly || false}
        personMemberIds={stampTarget?.stampConfig?.personMemberIds || []}
        error={error}
        onClose={() => setStampTarget(null)}
        onSave={(input) => {
          if (!stampTarget) return;
          void apiRequest(`/api/v1/contract-templates/${stampTarget.id}/stamp`, { method: 'PUT', body: input })
            .then(async () => {
              setStampTarget(null);
              await refreshTemplates();
            })
            .catch((err: Error) => setError(err.message));
        }}
      />

      {moreTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div className="w-full max-w-xs space-y-2 rounded-[16px] bg-white p-4 shadow-2xl">
            {error ? <p className="text-[12px] text-[#a43e42]">{error}</p> : null}
            <button
              type="button"
              className="mw-btn-secondary w-full px-3 py-2 text-[12px]"
              onClick={() => {
                const nextActive = !moreTarget.isActive;
                const targetId = moreTarget.id;
                void apiRequest(`/api/v1/contract-templates/${targetId}`, { method: 'PATCH', body: { isActive: nextActive } })
                  .then(() => {
                    setMoreTarget(null);
                    applyTemplateActive(targetId, nextActive);
                  })
                  .catch((err: Error) => setError(err.message));
              }}
            >
              {moreTarget.isActive ? '停用' : '启用'}
            </button>
            <button
              type="button"
              className="mw-btn-secondary w-full px-3 py-2 text-[12px]"
              onClick={() => {
                setNotice('电子签未接入');
                setMoreTarget(null);
              }}
            >
              电子签（未接入）
            </button>
            <button type="button" className="w-full px-3 py-2 text-[12px] text-[#526077]" onClick={() => setMoreTarget(null)}>关闭</button>
          </div>
        </div>
      )}
    </div>
  );
}
