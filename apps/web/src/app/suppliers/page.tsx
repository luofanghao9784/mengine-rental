'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  Edit3,
  Plus,
  Power,
  RotateCcw,
  Search,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { AUTH_CODES, EMPTY_CONTACT_DISPLAY, isContactDisplayPlaceholder } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiRequest } from '@/lib/api';

interface SupplierWorkerRow {
  id: string;
  supplierId: string;
  workerName: string;
  phoneMasked: string | null;
  skillTags: string[];
  isEnabled: boolean;
  remark: string | null;
  createdAt: string;
  updatedAt: string;
}

interface SupplierRow {
  id: string;
  supplierCode: string;
  supplierName: string;
  supplierType: 'REPAIR' | 'CLEANING' | 'DECORATION' | 'OTHER';
  contactName: string;
  contactPhoneMasked: string | null;
  address: string | null;
  settlementBankName: string | null;
  settlementAccountName: string | null;
  settlementAccountMasked: string | null;
  isEnabled: boolean;
  remark: string | null;
  workersCount: number;
  createdAt: string;
  updatedAt: string;
  workers?: SupplierWorkerRow[];
}

export default function SuppliersPage() {
  const { profile, hasPermission } = useAuth();
  const queryClient = useQueryClient();

  const [enabledFilter, setEnabledFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<SupplierRow | null>(null);
  const [savingSupplier, setSavingSupplier] = useState(false);
  const [supplierForm, setSupplierForm] = useState({
    supplierCode: '',
    supplierName: '',
    supplierType: 'REPAIR' as 'REPAIR' | 'CLEANING' | 'DECORATION' | 'OTHER',
    contactName: '',
    contactPhone: '',
    address: '',
    settlementBankName: '',
    settlementAccountName: '',
    settlementAccount: '',
    isEnabled: true,
    remark: '',
  });

  const [detailSupplierId, setDetailSupplierId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'info' | 'workers'>('info');

  const [workerFormOpen, setWorkerFormOpen] = useState(false);
  const [editingWorker, setEditingWorker] = useState<SupplierWorkerRow | null>(null);
  const [savingWorker, setSavingWorker] = useState(false);
  const [workerForm, setWorkerForm] = useState({
    workerName: '',
    workerPhone: '',
    skillTagsText: '',
    isEnabled: true,
    remark: '',
  });

  const [deleteSupplierTarget, setDeleteSupplierTarget] = useState<SupplierRow | null>(null);
  const [toggleSupplierTarget, setToggleSupplierTarget] = useState<SupplierRow | null>(null);
  const [deleteWorkerTarget, setDeleteWorkerTarget] = useState<SupplierWorkerRow | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);

  const canAdd = hasPermission(AUTH_CODES.SUPPLIER_ADD) || hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);
  const canEdit = hasPermission(AUTH_CODES.SUPPLIER_EDIT) || hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);
  const canEnable = hasPermission(AUTH_CODES.SUPPLIER_ENABLE) || hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);

  const queryParams = new URLSearchParams({
    page: String(Math.max(1, page)),
    pageSize: String(Math.min(100, Math.max(1, pageSize))),
  });
  if (enabledFilter) queryParams.set('isEnabled', enabledFilter);
  if (keyword.trim()) queryParams.set('keyword', keyword.trim());

  const { data: listRes, isLoading } = useQuery({
    queryKey: ['suppliers-list', profile?.companyId, enabledFilter, keyword, page, pageSize],
    enabled: Boolean(profile),
    queryFn: async () => apiRequest<SupplierRow[]>(`/api/v1/suppliers?${queryParams.toString()}`),
  });

  const { data: detailData } = useQuery({
    queryKey: ['supplier-detail', profile?.companyId, detailSupplierId],
    enabled: Boolean(profile && detailSupplierId),
    queryFn: async () => (await apiRequest<SupplierRow>(`/api/v1/suppliers/${detailSupplierId}`)).data,
  });

  const suppliers = listRes?.data ?? [];
  const total = listRes?.meta?.pagination?.total ?? suppliers.length;

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['suppliers-list'] }),
      queryClient.invalidateQueries({ queryKey: ['supplier-detail'] }),
    ]);
  };

  const openCreateSupplier = () => {
    setEditingSupplier(null);
    setModalError(null);
    setSupplierForm({
      supplierCode: '',
      supplierName: '',
      supplierType: 'REPAIR',
      contactName: '',
      contactPhone: '',
      address: '',
      settlementBankName: '',
      settlementAccountName: '',
      settlementAccount: '',
      isEnabled: true,
      remark: '',
    });
    setSupplierModalOpen(true);
  };

  const openEditSupplier = (s: SupplierRow) => {
    setEditingSupplier(s);
    setModalError(null);
    setSupplierForm({
      supplierCode: s.supplierCode,
      supplierName: s.supplierName,
      supplierType: s.supplierType,
      contactName: s.contactName,
      contactPhone: '',
      address: s.address || '',
      settlementBankName: s.settlementBankName || '',
      settlementAccountName: s.settlementAccountName || '',
      settlementAccount: '',
      isEnabled: s.isEnabled,
      remark: s.remark || '',
    });
    setSupplierModalOpen(true);
  };

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    if (!supplierForm.supplierName.trim() || !supplierForm.contactName.trim()) {
      setModalError('请填写供应商名称和联系人');
      return;
    }
    const contactNameChanged = supplierForm.contactName !== editingSupplier?.contactName;
    const bankNameChanged = supplierForm.settlementBankName !== (editingSupplier?.settlementBankName ?? '');
    const accountNameChanged = supplierForm.settlementAccountName !== (editingSupplier?.settlementAccountName ?? '');
    if (contactNameChanged && isContactDisplayPlaceholder(supplierForm.contactName)) {
      setModalError('请填写完整的联系人姓名');
      return;
    }
    if (
      (bankNameChanged && isContactDisplayPlaceholder(supplierForm.settlementBankName)) ||
      (accountNameChanged && isContactDisplayPlaceholder(supplierForm.settlementAccountName))
    ) {
      setModalError('请填写完整的收款户名和开户行');
      return;
    }
    if (isContactDisplayPlaceholder(supplierForm.contactPhone)) {
      setModalError('请填写完整的负责人电话');
      return;
    }
    if (isContactDisplayPlaceholder(supplierForm.settlementAccount)) {
      setModalError('请填写完整的收款账号');
      return;
    }
    if (!editingSupplier && supplierForm.contactPhone.trim().length < 6) {
      setModalError('请输入有效的联系电话（至少6位）');
      return;
    }
    setSavingSupplier(true);
    try {
      if (editingSupplier) {
        await apiRequest(`/api/v1/suppliers/${editingSupplier.id}`, {
          method: 'PATCH',
          body: {
            supplierName: supplierForm.supplierName.trim(),
            supplierType: supplierForm.supplierType,
            ...(contactNameChanged ? { contactName: supplierForm.contactName } : {}),
            ...(supplierForm.contactPhone ? { contactPhone: supplierForm.contactPhone } : {}),
            address: supplierForm.address.trim() || null,
            ...(bankNameChanged ? { settlementBankName: supplierForm.settlementBankName.trim() || null } : {}),
            ...(accountNameChanged ? { settlementAccountName: supplierForm.settlementAccountName.trim() || null } : {}),
            ...(supplierForm.settlementAccount.trim()
              ? { settlementAccount: supplierForm.settlementAccount.trim() }
              : {}),
            isEnabled: supplierForm.isEnabled,
            remark: supplierForm.remark.trim() || null,
          },
        });
        setNotice(`已更新供应商「${supplierForm.supplierName.trim()}」信息`);
      } else {
        await apiRequest('/api/v1/suppliers', {
          method: 'POST',
          body: {
            ...(supplierForm.supplierCode.trim() ? { supplierCode: supplierForm.supplierCode.trim() } : {}),
            supplierName: supplierForm.supplierName.trim(),
            supplierType: supplierForm.supplierType,
            contactName: supplierForm.contactName.trim(),
            contactPhone: supplierForm.contactPhone.trim(),
            address: supplierForm.address.trim() || null,
            settlementBankName: supplierForm.settlementBankName.trim() || null,
            settlementAccountName: supplierForm.settlementAccountName.trim() || null,
            settlementAccount: supplierForm.settlementAccount.trim() || null,
            isEnabled: supplierForm.isEnabled,
            remark: supplierForm.remark.trim() || null,
          },
        });
        setNotice(`已新增供应商「${supplierForm.supplierName.trim()}」`);
      }
      setSupplierModalOpen(false);
      await refreshAll();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setSavingSupplier(false);
    }
  };

  const handleConfirmToggleSupplier = async () => {
    if (!toggleSupplierTarget) return;
    setModalError(null);
    setConfirmLoading(true);
    try {
      const nextEnabled = !toggleSupplierTarget.isEnabled;
      await apiRequest(`/api/v1/suppliers/${toggleSupplierTarget.id}`, {
        method: 'PUT',
        body: { isEnabled: nextEnabled },
      });
      setNotice(`供应商「${toggleSupplierTarget.supplierName}」已${nextEnabled ? '启用' : '停用'}`);
      setToggleSupplierTarget(null);
      await refreshAll();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setConfirmLoading(false);
    }
  };

  const handleConfirmDeleteSupplier = async () => {
    if (!deleteSupplierTarget) return;
    setModalError(null);
    setConfirmLoading(true);
    try {
      await apiRequest(`/api/v1/suppliers/${deleteSupplierTarget.id}`, { method: 'DELETE' });
      setNotice(`已删除供应商「${deleteSupplierTarget.supplierName}」及其下属工人`);
      if (detailSupplierId === deleteSupplierTarget.id) setDetailSupplierId(null);
      setDeleteSupplierTarget(null);
      await refreshAll();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setConfirmLoading(false);
    }
  };

  const openAddWorker = () => {
    setEditingWorker(null);
    setModalError(null);
    setWorkerForm({
      workerName: '',
      workerPhone: '',
      skillTagsText: '',
      isEnabled: true,
      remark: '',
    });
    setWorkerFormOpen(true);
  };

  const openEditWorker = (w: SupplierWorkerRow) => {
    setEditingWorker(w);
    setModalError(null);
    setWorkerForm({
      workerName: w.workerName,
      workerPhone: '',
      skillTagsText: (w.skillTags ?? []).join(', '),
      isEnabled: w.isEnabled,
      remark: w.remark || '',
    });
    setWorkerFormOpen(true);
  };

  const handleSaveWorker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailSupplierId) return;
    setModalError(null);
    if (!workerForm.workerName.trim()) {
      setModalError('请填写工人姓名');
      return;
    }
    const workerNameChanged = workerForm.workerName !== editingWorker?.workerName;
    if (workerNameChanged && isContactDisplayPlaceholder(workerForm.workerName)) {
      setModalError('请填写完整的工人姓名');
      return;
    }
    if (isContactDisplayPlaceholder(workerForm.workerPhone)) {
      setModalError('请填写完整的工人电话');
      return;
    }
    if (!editingWorker && workerForm.workerPhone.trim().length < 6) {
      setModalError('请填写有效的工人手机号（至少6位）');
      return;
    }
    setSavingWorker(true);
    try {
      const skillTags = workerForm.skillTagsText
        .split(/[,，、\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);

      if (editingWorker) {
        await apiRequest(`/api/v1/suppliers/${detailSupplierId}/workers/${editingWorker.id}`, {
          method: 'PATCH',
          body: {
            ...(workerNameChanged ? { workerName: workerForm.workerName } : {}),
            ...(workerForm.workerPhone ? { workerPhone: workerForm.workerPhone } : {}),
            skillTags,
            isEnabled: workerForm.isEnabled,
            remark: workerForm.remark.trim() || null,
          },
        });
        setNotice(`已更新工人「${workerForm.workerName.trim()}」档案`);
      } else {
        await apiRequest(`/api/v1/suppliers/${detailSupplierId}/workers`, {
          method: 'POST',
          body: {
            supplierId: detailSupplierId,
            workerName: workerForm.workerName.trim(),
            workerPhone: workerForm.workerPhone.trim(),
            skillTags,
            isEnabled: workerForm.isEnabled,
            remark: workerForm.remark.trim() || null,
          },
        });
        setNotice(`已为供应商添加工人「${workerForm.workerName.trim()}」`);
      }
      setWorkerFormOpen(false);
      await refreshAll();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setSavingWorker(false);
    }
  };

  const handleToggleWorkerEnabled = async (w: SupplierWorkerRow) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/api/v1/suppliers/${w.supplierId}/workers/${w.id}`, {
        method: 'PATCH',
        body: { isEnabled: !w.isEnabled },
      });
      setNotice(`已${!w.isEnabled ? '启用' : '停用'}工人「${w.workerName}」`);
      await refreshAll();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleConfirmDeleteWorker = async () => {
    if (!deleteWorkerTarget) return;
    setModalError(null);
    setConfirmLoading(true);
    try {
      await apiRequest(
        `/api/v1/suppliers/${deleteWorkerTarget.supplierId}/workers/${deleteWorkerTarget.id}`,
        { method: 'DELETE' },
      );
      setNotice(`已删除工人「${deleteWorkerTarget.workerName}」`);
      setDeleteWorkerTarget(null);
      await refreshAll();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setConfirmLoading(false);
    }
  };

  return (
    <AppShell>
      <div className="mw-saas-sheet">
        <h1 className="sr-only">供应商</h1>

        {/* Toolbar */}
        <div className="mw-saas-sheet-toolbar">
          <div className="flex items-center gap-5">
            <span className="relative inline-flex items-center gap-1.5 whitespace-nowrap py-1.5 text-[13.5px] font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:-bottom-[10px] after:h-[2px] after:bg-[#245ce5]">
              <Building2 className="h-3.5 w-3.5" />
              供应商
            </span>
            <span className="text-[12px] text-[#526077] tabular-nums">
              共 <strong className="text-[#191b2e]">{total}</strong> 家供应商
            </span>
          </div>

          <div className="flex items-center gap-2">
            {canAdd && (
              <button type="button" onClick={openCreateSupplier} className="mw-btn mw-btn-primary">
                <Plus className="h-3.5 w-3.5" />
                添加供应商
              </button>
            )}
          </div>
        </div>

        {/* Filters (QFT 58984: 供应商名称/负责人姓名/负责人电话 + 状态) */}
        <div className="mw-saas-sheet-filters justify-start">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                setPage(1);
              }}
              placeholder="请输入供应商名称 / 负责人姓名 / 负责人电话"
              className="mw-input w-72 pl-8"
            />
          </div>

          <MwSelect
            aria-label="状态"
            size="xs"
            value={enabledFilter}
            onChange={(e) => {
              setEnabledFilter(e.target.value);
              setPage(1);
            }}
            className="w-28"
          >
            <option value="">状态</option>
            <option value="true">启用</option>
            <option value="false">禁用</option>
          </MwSelect>

          <button
            type="button"
            onClick={() => {
              setEnabledFilter('');
              setKeyword('');
              setPage(1);
            }}
            className="mw-btn mw-btn-outline"
          >
            <RotateCcw className="h-3 w-3" />
            重置
          </button>
        </div>

        {errorMsg && (
          <div className="mx-4 mt-2.5 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">
            {errorMsg}
          </div>
        )}
        {notice && (
          <div className="mx-4 mt-2.5 rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
            {notice}
          </div>
        )}

        {/* Table (QFT 58984 exact 8 columns) */}
        <div className="mw-saas-sheet-body">
          <table className="mw-qft-table">
            <thead>
              <tr>
                <th>供应商名称</th>
                <th>负责人姓名</th>
                <th>负责人电话</th>
                <th>工人数</th>
                <th>添加时间</th>
                <th>状态</th>
                <th>备注</th>
                <th className="mw-qft-sticky-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center text-[#8b8fa3]">
                    正在加载...
                  </td>
                </tr>
              ) : suppliers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center text-[#8b8fa3]">
                    暂无数据
                  </td>
                </tr>
              ) : (
                suppliers.map((s) => (
                  <tr key={s.id}>
                    <td className="max-w-[220px] truncate font-medium text-[#245ce5]" title={s.supplierName}>
                      <button
                        type="button"
                        onClick={() => {
                          setDetailTab('workers');
                          setDetailSupplierId(s.id);
                        }}
                        className="hover:underline"
                      >
                        {s.supplierName}
                      </button>
                    </td>
                    <td className="whitespace-nowrap text-[#191b2e]">{s.contactName}</td>
                    <td className="whitespace-nowrap font-mono text-[#647189] tabular-nums">
                      {s.contactPhoneMasked || EMPTY_CONTACT_DISPLAY}
                    </td>
                    <td className="whitespace-nowrap tabular-nums">
                      <button
                        type="button"
                        onClick={() => {
                          setDetailTab('workers');
                          setDetailSupplierId(s.id);
                        }}
                        className="inline-flex items-center gap-1 rounded-full bg-[#e4eeff] px-2.5 py-0.5 text-[11px] font-medium text-[#185bb1] hover:bg-[#d4e4ff]"
                      >
                        <Users className="h-3 w-3" />
                        {s.workersCount}
                      </button>
                    </td>
                    <td className="whitespace-nowrap font-mono text-[#647189] tabular-nums">
                      {s.createdAt.slice(0, 10)}
                    </td>
                    <td className="whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                          s.isEnabled
                            ? 'border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]'
                            : 'border-[#dce4ec] bg-[#f3f6fa] text-[#647189]'
                        }`}
                      >
                        {s.isEnabled ? '启用' : '禁用'}
                      </span>
                    </td>
                    <td className="max-w-[220px] truncate text-[#526077]" title={s.remark || ''}>
                      {s.remark || '—'}
                    </td>
                    <td className="mw-qft-sticky-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setDetailTab('workers');
                            setDetailSupplierId(s.id);
                          }}
                          className="mw-qft-btn-view"
                        >
                          查看
                        </button>
                        {canEdit && (
                          <button type="button" onClick={() => openEditSupplier(s)} className="mw-qft-btn-view">
                            <Edit3 className="h-3 w-3" />
                            编辑
                          </button>
                        )}
                        {canEnable && (
                          <button
                            type="button"
                            onClick={() => {
                              setModalError(null);
                              setToggleSupplierTarget(s);
                            }}
                            className="mw-qft-btn-more"
                          >
                            <Power className="h-3 w-3" />
                            {s.isEnabled ? '禁用' : '启用'}
                          </button>
                        )}
                        {canEnable && (
                          <button
                            type="button"
                            onClick={() => {
                              setModalError(null);
                              setDeleteSupplierTarget(s);
                            }}
                            aria-label={`删除 ${s.supplierName}`}
                            className="inline-flex h-[26px] items-center rounded-[5px] border border-[#f3c9cb] bg-[#fff6f5] px-2 text-[#a43e42] hover:bg-[#fee2e2]"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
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
          total={total}
          onPageChange={setPage}
          onPageSizeChange={(n) => {
            setPageSize(n);
            setPage(1);
          }}
        />

        {/* Supplier Form Modal */}
        {supplierModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleSaveSupplier(e)}
              className="w-full max-w-lg space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2.5">
                <h3 className="text-[15.5px] font-semibold text-[#191b2e]">
                  {editingSupplier ? '修改供应商' : '添加供应商'}
                </h3>
                <button
                  type="button"
                  onClick={() => setSupplierModalOpen(false)}
                  className="rounded p-1 text-[#8b8fa3]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}

              <label className="block space-y-1">
                <span className="text-[11.5px] text-[#526077]">供应商名称 *</span>
                <input
                  required
                  placeholder="请输入供应商名称"
                  value={supplierForm.supplierName}
                  onChange={(e) => setSupplierForm({ ...supplierForm, supplierName: e.target.value })}
                  className="mw-input w-full"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">负责人姓名 *</span>
                  <input
                    required
                    placeholder="请输入负责人姓名"
                    value={supplierForm.contactName}
                    onChange={(e) => setSupplierForm({ ...supplierForm, contactName: e.target.value })}
                    className="mw-input w-full"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">
                    负责人电话 {editingSupplier ? '(留空不变)' : '*'}
                  </span>
                  <input
                    required={!editingSupplier}
                    placeholder="请输入手机号码"
                    value={supplierForm.contactPhone}
                    onChange={(e) => setSupplierForm({ ...supplierForm, contactPhone: e.target.value })}
                    className="mw-input w-full font-mono"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">收付款账号类型</span>
                  <MwSelect
                    size="sm"
                    value={supplierForm.settlementBankName}
                    onChange={(e) => setSupplierForm({ ...supplierForm, settlementBankName: e.target.value })}
                    className="w-full"
                  >
                    <option value="">请选择</option>
                    <option value="银行卡">银行卡</option>
                    <option value="微信">微信</option>
                    <option value="支付宝">支付宝</option>
                  </MwSelect>
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">收款账号</span>
                  <input
                    placeholder="请输入收款账号"
                    value={supplierForm.settlementAccount}
                    onChange={(e) => setSupplierForm({ ...supplierForm, settlementAccount: e.target.value })}
                    className="mw-input w-full font-mono"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11.5px] text-[#526077]">备注</span>
                <textarea
                  rows={2}
                  maxLength={300}
                  value={supplierForm.remark}
                  onChange={(e) => setSupplierForm({ ...supplierForm, remark: e.target.value })}
                  placeholder="限制300字以内"
                  className="w-full rounded-[8px] border border-[#dce4ec] p-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSupplierModalOpen(false)}
                  className="mw-btn mw-btn-outline"
                >
                  关闭
                </button>
                <button type="submit" disabled={savingSupplier} className="mw-btn mw-btn-primary">
                  {savingSupplier ? '提交中...' : '确认'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Supplier Detail & Workers Modal */}
        <QftDetailModal
          open={Boolean(detailSupplierId)}
          title={`供应商 · ${detailData?.supplierName || ''}`}
          subtitle={detailData ? `负责人：${detailData.contactName} · ${detailData.contactPhoneMasked || EMPTY_CONTACT_DISPLAY}` : ''}
          badges={
            detailData
              ? [
                  {
                    label: detailData.isEnabled ? '启用' : '禁用',
                    className: detailData.isEnabled
                      ? 'rounded-full border border-[#bfe5d2] bg-[#edf8f2] px-2.5 py-0.5 text-[11px] font-medium text-[#216c54]'
                      : 'rounded-full border border-[#dce4ec] bg-[#f3f6fa] px-2.5 py-0.5 text-[11px] font-medium text-[#647189]',
                  },
                ]
              : []
          }
          tabs={[
            { key: 'workers', label: '工人列表', count: detailData?.workers?.length ?? 0 },
            { key: 'info', label: '基本信息' },
          ]}
          activeTab={detailTab}
          onTabChange={(k) => setDetailTab(k as typeof detailTab)}
          headerActions={
            detailData && (
              <>
                {canAdd && detailTab === 'workers' && (
                  <button type="button" onClick={openAddWorker} className="mw-btn mw-btn-primary">
                    <UserPlus className="h-3.5 w-3.5" />
                    添加工人
                  </button>
                )}
                {canEnable && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setToggleSupplierTarget(detailData);
                    }}
                    className="mw-btn mw-btn-outline"
                  >
                    {detailData.isEnabled ? '禁用' : '启用'}
                  </button>
                )}
              </>
            )
          }
          onClose={() => setDetailSupplierId(null)}
        >
          {detailData && detailTab === 'info' && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
              <div>
                <span className="text-[#647189]">供应商名称：</span>
                <strong className="text-[#191b2e]">{detailData.supplierName}</strong>
              </div>
              <div>
                <span className="text-[#647189]">状态：</span>
                <span className="text-[#191b2e]">{detailData.isEnabled ? '启用' : '禁用'}</span>
              </div>
              <div>
                <span className="text-[#647189]">负责人姓名：</span>
                <span className="text-[#191b2e]">{detailData.contactName}</span>
              </div>
              <div>
                <span className="text-[#647189]">负责人电话：</span>
                <span className="font-mono text-[#191b2e]">{detailData.contactPhoneMasked || EMPTY_CONTACT_DISPLAY}</span>
              </div>
              <div>
                <span className="text-[#647189]">收付款账号类型：</span>
                <span className="text-[#191b2e]">{detailData.settlementBankName || '—'}</span>
              </div>
              <div>
                <span className="text-[#647189]">收款账号：</span>
                <span className="font-mono text-[#191b2e]">{detailData.settlementAccountMasked || EMPTY_CONTACT_DISPLAY}</span>
              </div>
              <div className="col-span-2">
                <span className="text-[#647189]">备注：</span>
                <div className="mt-1 rounded border border-[#e2e8f0] bg-white p-2.5 text-[#334155]">
                  {detailData.remark || '—'}
                </div>
              </div>
            </div>
          )}

          {detailData && detailTab === 'workers' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-[12px] text-[#526077]">
                  工人数：<strong className="text-[#191b2e]">{detailData.workers?.length ?? 0}</strong>
                </div>
                {canAdd && (
                  <button type="button" onClick={openAddWorker} className="mw-btn mw-btn-primary">
                    <UserPlus className="h-3.5 w-3.5" />
                    添加工人
                  </button>
                )}
              </div>

              <div className="overflow-x-auto rounded-lg border border-[#e2e8f0]">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>工人姓名</th>
                      <th>手机号</th>
                      <th>状态</th>
                      <th>备注</th>
                      <th className="mw-qft-sticky-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(!detailData.workers || detailData.workers.length === 0) ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-[#8b8fa3]">
                          暂无数据
                        </td>
                      </tr>
                    ) : (
                      detailData.workers.map((w) => (
                        <tr key={w.id}>
                          <td className="font-medium text-[#191b2e]">{w.workerName}</td>
                          <td className="font-mono text-[#647189] tabular-nums">{w.phoneMasked || EMPTY_CONTACT_DISPLAY}</td>
                          <td>
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${
                                w.isEnabled
                                  ? 'border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]'
                                  : 'border-[#dce4ec] bg-[#f3f6fa] text-[#647189]'
                              }`}
                            >
                              {w.isEnabled ? '启用' : '禁用'}
                            </span>
                          </td>
                          <td className="text-[#526077]">{w.remark || '—'}</td>
                          <td className="mw-qft-sticky-right">
                            <div className="inline-flex items-center gap-1.5">
                              {canEdit && (
                                <button type="button" onClick={() => openEditWorker(w)} className="mw-qft-btn-view">
                                  编辑
                                </button>
                              )}
                              {canEdit && (
                                <button
                                  type="button"
                                  onClick={() => void handleToggleWorkerEnabled(w)}
                                  className="mw-qft-btn-more"
                                >
                                  {w.isEnabled ? '禁用' : '启用'}
                                </button>
                              )}
                              {canEnable && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setModalError(null);
                                    setDeleteWorkerTarget(w);
                                  }}
                                  className="inline-flex h-[26px] items-center rounded-[5px] border border-[#f3c9cb] bg-[#fff6f5] px-2 text-[#a43e42] hover:bg-[#fee2e2]"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </QftDetailModal>

        {/* Worker Add / Edit Modal */}
        {workerFormOpen && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#191b2e]/40 p-4">
            <form
              onSubmit={(e) => void handleSaveWorker(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
                <h3 className="text-[15px] font-semibold text-[#191b2e]">
                  {editingWorker ? '编辑工人' : '添加工人'}
                </h3>
                <button type="button" onClick={() => setWorkerFormOpen(false)} className="rounded p-1 text-[#8b8fa3]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">工人姓名 *</span>
                  <input
                    required
                    placeholder="如：李师傅"
                    value={workerForm.workerName}
                    onChange={(e) => setWorkerForm({ ...workerForm, workerName: e.target.value })}
                    className="mw-input w-full"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">
                    手机号 {editingWorker ? '(留空不变)' : '*'}
                  </span>
                  <input
                    required={!editingWorker}
                    placeholder="工人联系电话"
                    value={workerForm.workerPhone}
                    onChange={(e) => setWorkerForm({ ...workerForm, workerPhone: e.target.value })}
                    className="mw-input w-full font-mono"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[11.5px] text-[#526077]">技能标签（逗号分隔，如：水电, 空调, 门锁）</span>
                <input
                  placeholder="水电维修, 空调加氟, 门锁安装"
                  value={workerForm.skillTagsText}
                  onChange={(e) => setWorkerForm({ ...workerForm, skillTagsText: e.target.value })}
                  className="mw-input w-full"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11.5px] text-[#526077]">备注</span>
                <input
                  placeholder="可服务片区或资质说明"
                  value={workerForm.remark}
                  onChange={(e) => setWorkerForm({ ...workerForm, remark: e.target.value })}
                  className="mw-input w-full"
                />
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setWorkerFormOpen(false)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" disabled={savingWorker} className="mw-btn mw-btn-primary">
                  {savingWorker ? '保存中...' : '保存工人'}
                </button>
              </div>
            </form>
          </div>
        )}

        <MwConfirmDialog
          open={Boolean(toggleSupplierTarget)}
          title={toggleSupplierTarget?.isEnabled ? '确认停用供应商' : '确认启用供应商'}
          description={`确认${toggleSupplierTarget?.isEnabled ? '停用' : '启用'}供应商「${toggleSupplierTarget?.supplierName || ''}」吗？`}
          confirmText={toggleSupplierTarget?.isEnabled ? '确认停用' : '确认启用'}
          tone={toggleSupplierTarget?.isEnabled ? 'danger' : 'primary'}
          loading={confirmLoading}
          error={modalError}
          onConfirm={handleConfirmToggleSupplier}
          onCancel={() => setToggleSupplierTarget(null)}
        />

        <MwConfirmDialog
          open={Boolean(deleteSupplierTarget)}
          title="确认删除供应商"
          description={`确认删除供应商「${deleteSupplierTarget?.supplierName || ''}」吗？该供应商下的全部工人记录也将同步移除。`}
          confirmText="确认删除"
          loading={confirmLoading}
          error={modalError}
          onConfirm={handleConfirmDeleteSupplier}
          onCancel={() => setDeleteSupplierTarget(null)}
        />

        <MwConfirmDialog
          open={Boolean(deleteWorkerTarget)}
          title="确认删除工人"
          description={`确认移除下属工人「${deleteWorkerTarget?.workerName || ''}」吗？`}
          confirmText="确认删除"
          loading={confirmLoading}
          error={modalError}
          onConfirm={handleConfirmDeleteWorker}
          onCancel={() => setDeleteWorkerTarget(null)}
        />
      </div>
    </AppShell>
  );
}
