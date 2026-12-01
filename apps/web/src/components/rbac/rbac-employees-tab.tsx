'use client';

import React, { useEffect, useState } from 'react';
import { isContactDisplayPlaceholder } from '@mengine/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Download,
  FolderPlus,
  KeyRound,
  MoreHorizontal,
  Plus,
  QrCode,
  Search,
  Trash2,
  Upload,
  UserCheck,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import type {
  RbacDeptTreeNode,
  RbacDeptTreeResponse,
  RbacEmployeeDetail,
  RbacEmployeeItem,
  RbacEmployeeListResponse,
  RbacOrgRefs,
  RbacPositionSummary,
} from './rbac-types';
import { formatCnDateTime } from './rbac-types';
import { BatchImportEmployeesModal, QrInviteModal } from './rbac-global-modals';

export function RbacEmployeesTab({
  orgRefs,
  positions,
  filterPreset,
  onClearPreset,
  onOpenCreatePosition,
  onNotify,
  onUnassignedCountChange,
}: {
  orgRefs: RbacOrgRefs;
  positions: RbacPositionSummary[];
  filterPreset: { positionId?: string; status?: 'ACTIVE' | 'DISABLED' } | null;
  onClearPreset: () => void;
  onOpenCreatePosition: () => void;
  onNotify: (msg: string) => void;
  onUnassignedCountChange: (cnt: number) => void;
}) {
  const { profile } = useAuth();
  const queryClient = useQueryClient();

  const [selectedDeptId, setSelectedDeptId] = useState('');
  const [expandedDeptIds, setExpandedDeptIds] = useState<Set<string>>(new Set());
  const [empStatus, setEmpStatus] = useState<'ACTIVE' | 'DISABLED'>('ACTIVE');
  const [cityId, setCityId] = useState('');
  const [storeId, setStoreId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [positionId, setPositionId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [recentOnly, setRecentOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [page, setPage] = useState(1);

  // Menus & Drawers
  const [deptMenuId, setDeptMenuId] = useState<string | null>(null);
  const [batchMenuOpen, setBatchMenuOpen] = useState(false);
  const [moreRowId, setMoreRowId] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  // Add Employee Drawer
  const [addDrawerOpen, setAddDrawerOpen] = useState(false);
  const [addForm, setAddForm] = useState({
    realName: '',
    idCardNumber: '',
    phone: '',
    departmentId: '',
    infoCardNo: '',
    positionId: '',
    storeId: '',
    groupId: '',
    password: '',
    appLoginEnabled: true,
    autoLockDays: 0,
  });
  const [addSaving, setAddSaving] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Detail/Edit Drawer
  const [editMemberId, setEditMemberId] = useState<string | null>(null);
  const [editDetail, setEditDetail] = useState<RbacEmployeeDetail | null>(null);
  const [editForm, setEditForm] = useState({
    realName: '',
    phone: '',
    idCardNumber: '',
    departmentId: '',
    infoCardNo: '',
    positionId: '',
    storeId: '',
    groupId: '',
    appLoginEnabled: true,
    autoLockDays: 0,
  });
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Dept Modals
  const [deptFormModal, setDeptFormModal] = useState<{
    mode: 'create' | 'rename';
    deptId?: string;
    parentId: string | null;
    deptName: string;
  } | null>(null);
  const [deptManagerModal, setDeptManagerModal] = useState<{ deptId: string; deptName: string; managerMemberId: string } | null>(null);
  const [deptTransferModal, setDeptTransferModal] = useState<{ sourceDeptId: string; sourceDeptName: string; targetDeptId: string } | null>(null);
  const [deptDeleteTarget, setDeptDeleteTarget] = useState<{ id: string; deptName: string } | null>(null);

  // Employee Action Modals
  const [pwdTarget, setPwdTarget] = useState<RbacEmployeeItem | null>(null);
  const [newPwd, setNewPwd] = useState('');
  const [deleteEmpTarget, setDeleteEmpTarget] = useState<RbacEmployeeItem | null>(null);
  const [resignTarget, setResignTarget] = useState<RbacEmployeeItem | null>(null);
  const [successorId, setSuccessorId] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!filterPreset) return;
    if (filterPreset.positionId !== undefined) setPositionId(filterPreset.positionId);
    if (filterPreset.status) setEmpStatus(filterPreset.status);
    setSelectedDeptId('');
    setPage(1);
    onClearPreset();
  }, [filterPreset, onClearPreset]);

  const { data: deptData } = useQuery({
    queryKey: ['rbac-departments', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<RbacDeptTreeResponse>('/api/v1/rbac/departments')).data,
  });

  useEffect(() => {
    if (deptData?.departments) {
      setExpandedDeptIds((prev) => {
        if (prev.size > 0) return prev;
        return new Set(deptData.departments.map((d) => d.id));
      });
    }
  }, [deptData]);

  const { data: empData, isLoading: empLoading } = useQuery({
    queryKey: [
      'rbac-employees',
      profile?.companyId,
      empStatus,
      selectedDeptId,
      cityId,
      storeId,
      groupId,
      positionId,
      keyword,
      recentOnly,
      page,
    ],
    enabled: Boolean(profile),
    queryFn: async () => {
      const qs = new URLSearchParams({
        status: empStatus,
        page: String(page),
        pageSize: '20',
        ...(selectedDeptId ? { departmentId: selectedDeptId } : {}),
        ...(cityId ? { cityId } : {}),
        ...(storeId ? { storeId } : {}),
        ...(groupId ? { groupId } : {}),
        ...(positionId ? { positionId } : {}),
        ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
        ...(recentOnly ? { recentOnly: 'true' } : {}),
      });
      return (await apiRequest<RbacEmployeeListResponse>(`/api/v1/rbac/employees?${qs.toString()}`)).data;
    },
  });

  useEffect(() => {
    if (typeof empData?.unassignedCount === 'number') {
      onUnassignedCountChange(empData.unassignedCount);
    }
  }, [empData?.unassignedCount, onUnassignedCountChange]);

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['rbac-departments'] }),
      queryClient.invalidateQueries({ queryKey: ['rbac-employees'] }),
      queryClient.invalidateQueries({ queryKey: ['rbac-positions'] }),
    ]);
  };

  const openAddDrawer = () => {
    setAddError(null);
    const defaultPos = positions.find((p) => !p.isSuperManager)?.id || positions[0]?.id || '';
    const defaultStore = orgRefs.stores[0]?.id || '';
    setAddForm({
      realName: '',
      idCardNumber: '',
      phone: '',
      departmentId: selectedDeptId || deptData?.flatDepartments[0]?.id || '',
      infoCardNo: '',
      positionId: defaultPos,
      storeId: defaultStore,
      groupId: '',
      password: '',
      appLoginEnabled: true,
      autoLockDays: 0,
    });
    setAddDrawerOpen(true);
  };

  const openEditDrawer = async (memberId: string) => {
    setEditMemberId(memberId);
    setEditError(null);
    const res = await apiRequest<RbacEmployeeDetail>(`/api/v1/rbac/employees/${memberId}`);
    const d = res.data;
    setEditDetail(d);
    setEditForm({
      realName: d.displayName,
      phone: d.phone || '',
      idCardNumber: '',
      departmentId: d.departmentId || '',
      infoCardNo: d.infoCardNo || '',
      positionId: d.positionId,
      storeId: d.storeId,
      groupId: d.groupId || '',
      appLoginEnabled: d.appLoginEnabled,
      autoLockDays: d.autoLockDays,
    });
  };

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    if (isContactDisplayPlaceholder(addForm.phone)) {
      setAddError('请填写完整的联系电话');
      return;
    }
    if (isContactDisplayPlaceholder(addForm.realName) || isContactDisplayPlaceholder(addForm.idCardNumber)) {
      setAddError('请填写完整的员工姓名或证件号');
      return;
    }
    setAddSaving(true);
    try {
      await apiRequest('/api/v1/rbac/employees', {
        method: 'POST',
        body: {
          realName: addForm.realName,
          phone: addForm.phone,
          idCardNumber: addForm.idCardNumber || null,
          departmentId: addForm.departmentId || null,
          infoCardNo: addForm.infoCardNo || null,
          positionId: addForm.positionId,
          storeId: addForm.storeId,
          groupId: addForm.groupId || null,
          ...(addForm.password.trim() ? { password: addForm.password.trim() } : {}),
          appLoginEnabled: addForm.appLoginEnabled,
          autoLockDays: addForm.autoLockDays,
        },
      });
      setAddDrawerOpen(false);
      onNotify(`已成功添加员工「${addForm.realName}」`);
      await refreshAll();
    } catch (err) {
      setAddError(err instanceof Error ? err.message : '添加员工失败');
    } finally {
      setAddSaving(false);
    }
  };

  const handleSaveEmployeeEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editMemberId) return;
    setEditError(null);
    const nameChanged = editForm.realName !== editDetail?.displayName;
    if ((nameChanged && isContactDisplayPlaceholder(editForm.realName)) || isContactDisplayPlaceholder(editForm.idCardNumber)) {
      setEditError('请填写完整的员工姓名或证件号');
      return;
    }
    setEditSaving(true);
    try {
      await apiRequest(`/api/v1/rbac/employees/${editMemberId}`, {
        method: 'PATCH',
        body: {
          ...(nameChanged ? { realName: editForm.realName } : {}),
          ...(editForm.phone && !isContactDisplayPlaceholder(editForm.phone) && editForm.phone !== editDetail?.phone
            ? { phone: editForm.phone }
            : {}),
          ...(editForm.idCardNumber.trim() ? { idCardNumber: editForm.idCardNumber.trim() } : {}),
          departmentId: editForm.departmentId || null,
          infoCardNo: editForm.infoCardNo || null,
          positionId: editForm.positionId,
          storeId: editForm.storeId,
          groupId: editForm.groupId || null,
          appLoginEnabled: editForm.appLoginEnabled,
          autoLockDays: editForm.autoLockDays,
        },
      });
      setEditMemberId(null);
      setEditDetail(null);
      onNotify(`已保存员工「${editForm.realName}」资料`);
      await refreshAll();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setEditSaving(false);
    }
  };

  const handleToggleStatus = async (emp: RbacEmployeeItem) => {
    try {
      await apiRequest(`/api/v1/rbac/employees/${emp.id}/status`, {
        method: 'PATCH',
        body: { isDisabled: !emp.isDisabled },
      });
      onNotify(emp.isDisabled ? `已启用员工「${emp.displayName}」` : `已关闭员工「${emp.displayName}」账号`);
      await refreshAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '状态切换失败');
    }
  };

  const handleBatchClose = async () => {
    if (selectedIds.length === 0) return;
    setBatchMenuOpen(false);
    const res = await apiRequest<{ closedCount: number }>('/api/v1/rbac/employees/batch-close', {
      method: 'POST',
      body: { memberIds: selectedIds },
    });
    setSelectedIds([]);
    onNotify(`已批量关闭 ${res.data.closedCount} 名员工账号`);
    await refreshAll();
  };

  const handleExport = async () => {
    setBatchMenuOpen(false);
    const qs = new URLSearchParams({
      status: empStatus,
      ...(selectedDeptId ? { departmentId: selectedDeptId } : {}),
      ...(storeId ? { storeId } : {}),
      ...(positionId ? { positionId } : {}),
      ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
    });
    await apiDownloadFile(`/api/v1/rbac/employees/export?${qs.toString()}`, '员工授权名单.xlsx');
    onNotify('已导出员工授权 Excel 名单');
  };

  const handleDeptSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptFormModal) return;
    if (deptFormModal.mode === 'create') {
      await apiRequest('/api/v1/rbac/departments', {
        method: 'POST',
        body: { parentId: deptFormModal.parentId, deptName: deptFormModal.deptName },
      });
      onNotify(`已添加部门「${deptFormModal.deptName}」`);
    } else if (deptFormModal.deptId) {
      await apiRequest(`/api/v1/rbac/departments/${deptFormModal.deptId}`, {
        method: 'PATCH',
        body: { deptName: deptFormModal.deptName },
      });
      onNotify(`已重命名部门为「${deptFormModal.deptName}」`);
    }
    setDeptFormModal(null);
    await refreshAll();
  };

  const handleDeptMoveOrder = async (node: RbacDeptTreeNode, siblings: RbacDeptTreeNode[], dir: -1 | 1) => {
    const idx = siblings.findIndex((s) => s.id === node.id);
    const swapIdx = idx + dir;
    if (idx < 0 || swapIdx < 0 || swapIdx >= siblings.length) return;
    const target = siblings[swapIdx]!;
    await Promise.all([
      apiRequest(`/api/v1/rbac/departments/${node.id}`, { method: 'PATCH', body: { sortOrder: target.sortOrder } }),
      apiRequest(`/api/v1/rbac/departments/${target.id}`, { method: 'PATCH', body: { sortOrder: node.sortOrder } }),
    ]);
    await refreshAll();
  };

  const renderDeptNode = (node: RbacDeptTreeNode, siblings: RbacDeptTreeNode[], depth = 0) => {
    const isExpanded = expandedDeptIds.has(node.id);
    const isSelected = selectedDeptId === node.id;
    return (
      <div key={node.id}>
        <div
          className={`group flex items-center justify-between rounded-lg px-2 py-1.5 text-[12px] transition ${
            isSelected ? 'bg-[#eff6ff] font-medium text-[#2563EB]' : 'text-[#334155] hover:bg-[#f8fafc]'
          }`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-1">
            {node.children.length > 0 ? (
              <button
                type="button"
                onClick={() =>
                  setExpandedDeptIds((prev) => {
                    const n = new Set(prev);
                    if (n.has(node.id)) n.delete(node.id);
                    else n.add(node.id);
                    return n;
                  })
                }
                className="text-[#94a3b8] hover:text-[#334155]"
              >
                {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </button>
            ) : (
              <span className="w-3.5" />
            )}
            <button
              type="button"
              onClick={() => {
                setSelectedDeptId(node.id);
                setPage(1);
              }}
              className="flex min-w-0 flex-1 items-center justify-between gap-1 text-left"
            >
              <span className="truncate" title={node.deptName}>
                {node.deptName}
              </span>
              <span className="shrink-0 text-[11px] text-[#94a3b8]">({node.totalActiveRecursive})</span>
            </button>
          </div>

          <div className="relative ml-1 flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
            <button
              type="button"
              title="上移"
              onClick={() => void handleDeptMoveOrder(node, siblings, -1)}
              className="rounded p-0.5 text-[#64748b] hover:bg-white hover:text-[#2563EB]"
            >
              <ArrowUp className="h-3 w-3" />
            </button>
            <button
              type="button"
              title="下移"
              onClick={() => void handleDeptMoveOrder(node, siblings, 1)}
              className="rounded p-0.5 text-[#64748b] hover:bg-white hover:text-[#2563EB]"
            >
              <ArrowDown className="h-3 w-3" />
            </button>
            <button
              type="button"
              title="添加子部门"
              onClick={() => setDeptFormModal({ mode: 'create', parentId: node.id, deptName: '' })}
              className="rounded p-0.5 text-[#64748b] hover:bg-white hover:text-[#2563EB]"
            >
              <Plus className="h-3 w-3" />
            </button>
            <button
              type="button"
              title="更多操作"
              onClick={() => setDeptMenuId((cur) => (cur === node.id ? null : node.id))}
              className="rounded p-0.5 text-[#64748b] hover:bg-white hover:text-[#2563EB]"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>

            {deptMenuId === node.id && (
              <div className="absolute right-0 top-6 z-30 w-36 rounded-lg border border-[#e2e8f0] bg-white py-1 text-[12px] shadow-lg">
                <button
                  type="button"
                  onClick={() => {
                    setDeptMenuId(null);
                    setDeptFormModal({ mode: 'create', parentId: node.id, deptName: '' });
                  }}
                  className="block w-full px-3 py-1.5 text-left text-[#334155] hover:bg-[#f8fafc]"
                >
                  添加子部门
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeptMenuId(null);
                    setDeptFormModal({ mode: 'rename', deptId: node.id, parentId: node.parentId, deptName: node.deptName });
                  }}
                  className="block w-full px-3 py-1.5 text-left text-[#334155] hover:bg-[#f8fafc]"
                >
                  修改部门名称
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeptMenuId(null);
                    setDeptManagerModal({ deptId: node.id, deptName: node.deptName, managerMemberId: node.managerMemberId || '' });
                  }}
                  className="block w-full px-3 py-1.5 text-left text-[#334155] hover:bg-[#f8fafc]"
                >
                  设置负责人
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeptMenuId(null);
                    setDeptTransferModal({ sourceDeptId: node.id, sourceDeptName: node.deptName, targetDeptId: '' });
                  }}
                  className="block w-full px-3 py-1.5 text-left text-[#334155] hover:bg-[#f8fafc]"
                >
                  批量转移员工
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeptMenuId(null);
                    setActionError(null);
                    setDeptDeleteTarget({ id: node.id, deptName: node.deptName });
                  }}
                  className="block w-full px-3 py-1.5 text-left text-red-600 hover:bg-red-50"
                >
                  删除部门
                </button>
              </div>
            )}
          </div>
        </div>
        {isExpanded && node.children.map((c) => renderDeptNode(c, node.children, depth + 1))}
      </div>
    );
  };

  const addPreviewPos = positions.find((p) => p.id === addForm.positionId);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left Department Tree (240px eq = 3 cols on 12-col grid) */}
      <div className="rounded-[12px] border border-[#e2e8f0] bg-white p-3 lg:col-span-3">
        <div className="mb-2 flex items-center justify-between border-b border-[#f1f5f9] pb-2">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#0f172a]">
            <Users className="h-4 w-4 text-[#2563EB]" />
            <span>部门组织</span>
          </div>
          <button
            type="button"
            onClick={() => setDeptFormModal({ mode: 'create', parentId: null, deptName: '' })}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-[#2563EB] hover:bg-[#eff6ff]"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            添加部门
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            setSelectedDeptId('');
            setPage(1);
          }}
          className={`mb-1 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12px] font-semibold transition ${
            selectedDeptId === '' ? 'bg-[#eff6ff] text-[#2563EB]' : 'text-[#0f172a] hover:bg-[#f8fafc]'
          }`}
        >
          <span className="truncate">{deptData?.companyName || '全部门公司总部'}</span>
          <span className="text-[11px] text-[#64748b]">({deptData?.totalActiveCount ?? 0})</span>
        </button>

        <div className="space-y-0.5">{deptData?.departments.map((d) => renderDeptNode(d, deptData.departments))}</div>
      </div>

      {/* Right Employee Area */}
      <div className="space-y-3 rounded-[12px] border border-[#e2e8f0] bg-white p-4 lg:col-span-9">
        {/* Top Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={openAddDrawer} className="mw-btn-primary inline-flex h-[34px] items-center gap-1 px-3.5 text-[12px] font-medium">
              <Plus className="h-3.5 w-3.5" />
              添加员工
            </button>
            <button
              type="button"
              onClick={() => setQrOpen(true)}
              className="mw-btn-secondary inline-flex h-[34px] items-center gap-1.5 px-3 text-[12px]"
            >
              <QrCode className="h-3.5 w-3.5 text-[#2563EB]" />
              二维码邀请
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setBatchMenuOpen((o) => !o)}
                className="mw-btn-secondary inline-flex h-[34px] items-center gap-1 px-3 text-[12px]"
              >
                批量操作
                <ChevronDown className="h-3.5 w-3.5 text-[#64748b]" />
              </button>
              {batchMenuOpen && (
                <div className="absolute left-0 top-9 z-30 w-40 rounded-lg border border-[#e2e8f0] bg-white py-1 text-[12px] shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setBatchMenuOpen(false);
                      setImportOpen(true);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[#334155] hover:bg-[#f8fafc]"
                  >
                    <Upload className="h-3.5 w-3.5 text-[#2563EB]" />
                    批量导入
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExport()}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[#334155] hover:bg-[#f8fafc]"
                  >
                    <Download className="h-3.5 w-3.5 text-[#2563EB]" />
                    批量导出 (.xlsx)
                  </button>
                  <button
                    type="button"
                    disabled={selectedIds.length === 0}
                    onClick={() => void handleBatchClose()}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-red-600 hover:bg-red-50 disabled:opacity-40"
                  >
                    <UserMinus className="h-3.5 w-3.5" />
                    批量关闭员工 ({selectedIds.length})
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => {
                setEmpStatus('ACTIVE');
                setPage(1);
              }}
              className={`rounded-md px-3 py-1 font-medium transition ${
                empStatus === 'ACTIVE' ? 'bg-white text-[#2563EB] shadow-sm' : 'text-[#64748b]'
              }`}
            >
              正常员工
            </button>
            <button
              type="button"
              onClick={() => {
                setEmpStatus('DISABLED');
                setPage(1);
              }}
              className={`rounded-md px-3 py-1 font-medium transition ${
                empStatus === 'DISABLED' ? 'bg-white text-[#2563EB] shadow-sm' : 'text-[#64748b]'
              }`}
            >
              已关闭员工
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-2 rounded-[10px] bg-[#f8fafc] p-2.5">
          <MwSelect size="sm" value={cityId} onChange={(e) => { setCityId(e.target.value); setStoreId(''); setGroupId(''); }} className="w-32 bg-white">
            <option value="">工作城市</option>
            {orgRefs.cities.map((c) => (
              <option key={c.id} value={c.id}>{c.cityName}</option>
            ))}
          </MwSelect>
          <MwSelect size="sm" value={storeId} onChange={(e) => { setStoreId(e.target.value); setGroupId(''); }} className="w-36 bg-white">
            <option value="">工作店面</option>
            {orgRefs.stores.filter((s) => !cityId || s.cityId === cityId).map((s) => (
              <option key={s.id} value={s.id}>{s.storeName}</option>
            ))}
          </MwSelect>
          <MwSelect size="sm" value={groupId} onChange={(e) => setGroupId(e.target.value)} className="w-32 bg-white">
            <option value="">分组</option>
            {orgRefs.groups.filter((g) => !storeId || g.storeId === storeId).map((g) => (
              <option key={g.id} value={g.id}>{g.groupName}</option>
            ))}
          </MwSelect>
          <MwSelect size="sm" value={positionId} onChange={(e) => setPositionId(e.target.value)} className="w-36 bg-white">
            <option value="">职位</option>
            {positions.map((p) => (
              <option key={p.id} value={p.id}>{p.roleName}</option>
            ))}
          </MwSelect>
          <div className="relative flex-1 min-w-[160px]">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#94a3b8]" />
            <input
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                setPage(1);
              }}
              placeholder="搜索姓名 / 手机号 / 工号"
              className="h-[32px] w-full rounded-[8px] border border-[#dce4ec] bg-white pl-7 pr-2.5 text-[12px]"
            />
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-[#475569]">
            <input type="checkbox" checked={recentOnly} onChange={(e) => setRecentOnly(e.target.checked)} />
            近期授权员工
          </label>
        </div>

        {/* Recent Authorized Quick Chips */}
        {empData?.recentAuthorized && empData.recentAuthorized.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#64748b]">
            <span>近期授权：</span>
            {empData.recentAuthorized.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => void openEditDrawer(chip.id)}
                className="rounded-full border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-0.5 text-[#334155] hover:border-[#2563EB] hover:text-[#2563EB]"
              >
                {chip.displayName} ({chip.positionName})
              </button>
            ))}
          </div>
        )}

        {/* 8-Column Employee Table */}
        <div className="overflow-x-auto rounded-[10px] border border-[#e2e8f0]">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="border-b border-[#e2e8f0] bg-[#f8fafc] text-[#475569]">
                <th className="w-9 px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={Boolean(empData?.items.length && selectedIds.length === empData.items.length)}
                    onChange={(e) =>
                      setSelectedIds(e.target.checked ? (empData?.items || []).map((i) => i.id) : [])
                    }
                  />
                </th>
                <th className="px-3 py-2.5 font-medium">员工姓名</th>
                <th className="px-3 py-2.5 font-medium">手机号</th>
                <th className="px-3 py-2.5 font-medium">职位</th>
                <th className="px-3 py-2.5 font-medium">部门</th>
                <th className="px-3 py-2.5 font-medium">工作城市/店面</th>
                <th className="px-3 py-2.5 font-medium">可看房源范围</th>
                <th className="px-3 py-2.5 font-medium">状态</th>
                <th className="px-3 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f1f5f9]">
              {empLoading ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-[#64748b]">加载员工列表...</td>
                </tr>
              ) : !empData?.items.length ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-[#94a3b8]">暂无符合筛选条件的员工</td>
                </tr>
              ) : (
                empData.items.map((emp) => (
                  <tr key={emp.id} className="hover:bg-[#f8fbff]">
                    <td className="px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(emp.id)}
                        onChange={(e) =>
                          setSelectedIds((prev) =>
                            e.target.checked ? [...prev, emp.id] : prev.filter((x) => x !== emp.id),
                          )
                        }
                      />
                    </td>
                    <td className="px-3 py-2.5 font-medium text-[#0f172a]">
                      <div className="flex items-center gap-1.5">
                        <button type="button" onClick={() => void openEditDrawer(emp.id)} className="hover:text-[#2563EB]">
                          {emp.displayName}
                        </button>
                        {emp.isSuperManager && (
                          <span className="rounded bg-[#eff6ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#2563EB]">超管</span>
                        )}
                      </div>
                      <div className="text-[10px] text-[#94a3b8]">{emp.userNumber}</div>
                    </td>
                    <td className="px-3 py-2.5 text-[#334155]">{emp.phoneMasked}</td>
                    <td className="px-3 py-2.5 text-[#334155]">{emp.positionName}</td>
                    <td className="px-3 py-2.5 text-[#475569]">{emp.departmentName || '未分配部门'}</td>
                    <td className="px-3 py-2.5 text-[#475569]">
                      <div>{emp.cityName}/{emp.storeName}</div>
                      {emp.groupName && <div className="text-[10px] text-[#94a3b8]">{emp.groupName}</div>}
                    </td>
                    <td className="max-w-[180px] truncate px-3 py-2.5 text-[#475569]" title={emp.visibleScopeSummary}>
                      {emp.visibleScopeSummary}
                    </td>
                    <td className="px-3 py-2.5">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={!emp.isDisabled}
                        disabled={emp.isSuperManager}
                        onClick={() => void handleToggleStatus(emp)}
                        className={`relative inline-flex h-5 w-9 items-center rounded-full transition disabled:opacity-50 ${
                          emp.isDisabled ? 'bg-[#cbd5e1]' : 'bg-[#2563EB]'
                        }`}
                        title={emp.isDisabled ? '点击启用' : '点击关闭账号'}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
                            emp.isDisabled ? 'translate-x-1' : 'translate-x-4'
                          }`}
                        />
                      </button>
                    </td>
                    <td className="relative px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void openEditDrawer(emp.id)}
                          className="rounded border border-[#dce4ec] px-2 py-0.5 text-[11px] text-[#2563EB] hover:bg-[#eff6ff]"
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => setMoreRowId((cur) => (cur === emp.id ? null : emp.id))}
                          className="rounded border border-[#dce4ec] px-2 py-0.5 text-[11px] text-[#475569] hover:bg-[#f8fafc]"
                        >
                          更多
                        </button>
                      </div>
                      {moreRowId === emp.id && (
                        <div className="absolute right-3 top-9 z-30 w-28 rounded-lg border border-[#e2e8f0] bg-white py-1 text-left text-[12px] shadow-xl">
                          <button
                            type="button"
                            onClick={() => {
                              setMoreRowId(null);
                              setNewPwd('');
                              setActionError(null);
                              setPwdTarget(emp);
                            }}
                            className="flex w-full items-center gap-1.5 px-3 py-1.5 text-[#334155] hover:bg-[#f8fafc]"
                          >
                            <KeyRound className="h-3 w-3" />
                            修改密码
                          </button>
                          {!emp.isSuperManager && emp.id !== profile?.memberId && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setMoreRowId(null);
                                  setSuccessorId('');
                                  setActionError(null);
                                  setResignTarget(emp);
                                }}
                                className="flex w-full items-center gap-1.5 px-3 py-1.5 text-[#334155] hover:bg-[#f8fafc]"
                              >
                                <UserCheck className="h-3 w-3" />
                                离职交接
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setMoreRowId(null);
                                  setActionError(null);
                                  setDeleteEmpTarget(emp);
                                }}
                                className="flex w-full items-center gap-1.5 px-3 py-1.5 text-red-600 hover:bg-red-50"
                              >
                                <Trash2 className="h-3 w-3" />
                                删除员工
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between text-[12px] text-[#64748b]">
          <span>共 {empData?.total ?? 0} 名员工</span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded border border-[#cbd5e1] px-2.5 py-1 disabled:opacity-40"
            >
              上一页
            </button>
            <span>第 {page} 页</span>
            <button
              type="button"
              disabled={page * 20 >= (empData?.total ?? 0)}
              onClick={() => setPage((p) => p + 1)}
              className="rounded border border-[#cbd5e1] px-2.5 py-1 disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        </div>
      </div>

      {/* Add Employee Drawer */}
      {addDrawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[#191b2e]/35">
          <form onSubmit={(e) => void handleCreateEmployee(e)} className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#e2e8f0] px-6 py-4">
              <h3 className="text-[16px] font-semibold text-[#0f172a]">添加员工</h3>
              <button type="button" onClick={() => setAddDrawerOpen(false)} className="rounded p-1 text-[#64748b] hover:bg-[#f1f5f9]">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-3.5 overflow-y-auto px-6 py-5 text-[12px]">
              {addError && <div className="rounded-lg bg-red-50 px-3 py-2 text-red-700">{addError}</div>}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-medium text-[#334155]">* 员工姓名</label>
                  <input
                    required
                    value={addForm.realName}
                    onChange={(e) => setAddForm({ ...addForm, realName: e.target.value })}
                    className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                  />
                </div>
                <div>
                  <label className="font-medium text-[#334155]">身份证号</label>
                  <input
                    placeholder="选填 18 位身份证"
                    value={addForm.idCardNumber}
                    onChange={(e) => setAddForm({ ...addForm, idCardNumber: e.target.value })}
                    className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-medium text-[#334155]">* 手机号（作为登录账号）</label>
                  <input
                    required
                    value={addForm.phone}
                    onChange={(e) => setAddForm({ ...addForm, phone: e.target.value })}
                    className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                  />
                </div>
                <div>
                  <label className="font-medium text-[#334155]">信息卡号</label>
                  <input
                    placeholder="选填门禁/工卡号"
                    value={addForm.infoCardNo}
                    onChange={(e) => setAddForm({ ...addForm, infoCardNo: e.target.value })}
                    className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-medium text-[#334155]">所属部门</label>
                  <MwSelect
                    size="md"
                    value={addForm.departmentId}
                    onChange={(e) => setAddForm({ ...addForm, departmentId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    <option value="">暂不指定部门</option>
                    {deptData?.flatDepartments.map((d) => (
                      <option key={d.id} value={d.id}>{d.deptName}</option>
                    ))}
                  </MwSelect>
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label className="font-medium text-[#334155]">* 职位</label>
                    <button
                      type="button"
                      onClick={onOpenCreatePosition}
                      className="text-[11px] font-medium text-[#2563EB] hover:underline"
                    >
                      + 添加职位
                    </button>
                  </div>
                  <MwSelect
                    size="md"
                    value={addForm.positionId}
                    onChange={(e) => setAddForm({ ...addForm, positionId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    {positions.map((p) => (
                      <option key={p.id} value={p.id}>{p.roleName}</option>
                    ))}
                  </MwSelect>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-medium text-[#334155]">* 工作店面</label>
                  <MwSelect
                    size="md"
                    value={addForm.storeId}
                    onChange={(e) => setAddForm({ ...addForm, storeId: e.target.value, groupId: '' })}
                    className="mt-1 w-full"
                  >
                    {orgRefs.stores.map((s) => (
                      <option key={s.id} value={s.id}>{s.cityName}/{s.storeName}</option>
                    ))}
                  </MwSelect>
                </div>
                <div>
                  <label className="font-medium text-[#334155]">工作分组</label>
                  <MwSelect
                    size="md"
                    value={addForm.groupId}
                    onChange={(e) => setAddForm({ ...addForm, groupId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    <option value="">不限分组</option>
                    {orgRefs.groups.filter((g) => g.storeId === addForm.storeId).map((g) => (
                      <option key={g.id} value={g.id}>{g.groupName}</option>
                    ))}
                  </MwSelect>
                </div>
              </div>

              <div className="rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3">
                <div className="text-[11px] font-semibold text-[#475569]">继承职位可看房源范围预览：</div>
                <div className="mt-1 text-[12px] text-[#0f172a]">
                  {addPreviewPos?.visibleScopeSummary || '请先选择职位'}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="font-medium text-[#334155]">登录密码</label>
                  <input
                    type="password"
                    placeholder="默认 DemoPass123!"
                    value={addForm.password}
                    onChange={(e) => setAddForm({ ...addForm, password: e.target.value })}
                    className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                  />
                </div>
                <div>
                  <label className="font-medium text-[#334155]">APP登录</label>
                  <MwSelect
                    size="md"
                    value={addForm.appLoginEnabled ? 'ON' : 'OFF'}
                    onChange={(e) => setAddForm({ ...addForm, appLoginEnabled: e.target.value === 'ON' })}
                    className="mt-1 w-full"
                  >
                    <option value="ON">开启</option>
                    <option value="OFF">关闭</option>
                  </MwSelect>
                </div>
                <div>
                  <label className="font-medium text-[#334155]">系统锁定</label>
                  <MwSelect
                    size="md"
                    value={String(addForm.autoLockDays)}
                    onChange={(e) => setAddForm({ ...addForm, autoLockDays: Number(e.target.value) })}
                    className="mt-1 w-full"
                  >
                    <option value="0">不限制</option>
                    <option value="3">3天未登录锁定</option>
                    <option value="5">5天未登录锁定</option>
                    <option value="7">7天未登录锁定</option>
                    <option value="15">15天未登录锁定</option>
                    <option value="30">30天未登录锁定</option>
                  </MwSelect>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#e2e8f0] bg-[#f8fafc] px-6 py-3.5">
              <button type="button" onClick={() => setAddDrawerOpen(false)} className="mw-btn-secondary px-4 py-2 text-[13px]">取消</button>
              <button type="submit" disabled={addSaving} className="mw-btn-primary px-5 py-2 text-[13px] font-medium">
                {addSaving ? '保存中...' : '确定添加'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Employee Detail & Edit Drawer */}
      {editMemberId && editDetail && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[#191b2e]/35">
          <form onSubmit={(e) => void handleSaveEmployeeEdit(e)} className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#e2e8f0] px-6 py-4">
              <div>
                <h3 className="text-[16px] font-semibold text-[#0f172a]">员工详情与授权信息 — {editDetail.displayName}</h3>
                <div className="text-[11px] text-[#64748b]">工号 {editDetail.userNumber}</div>
              </div>
              <button type="button" onClick={() => { setEditMemberId(null); setEditDetail(null); }} className="rounded p-1 text-[#64748b] hover:bg-[#f1f5f9]">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5 text-[12px]">
              {editError && <div className="rounded-lg bg-red-50 px-3 py-2 text-red-700">{editError}</div>}

              {/* Section 1: 员工基本信息 */}
              <div className="space-y-3 rounded-[12px] border border-[#e2e8f0] p-4">
                <div className="text-[13px] font-semibold text-[#0f172a]">员工基本信息</div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[#475569]">员工姓名</label>
                    <input
                      required
                      value={editForm.realName}
                      onChange={(e) => setEditForm({ ...editForm, realName: e.target.value })}
                      className="mt-1 h-[34px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                    />
                  </div>
                  <div>
                    <label className="text-[#475569]">手机号</label>
                    <input
                      value={editForm.phone}
                      onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                      className="mt-1 h-[34px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                    />
                  </div>
                  <div>
                    <label className="text-[#475569]">所属部门</label>
                    <MwSelect size="sm" value={editForm.departmentId} onChange={(e) => setEditForm({ ...editForm, departmentId: e.target.value })} className="mt-1 w-full">
                      <option value="">未分配部门</option>
                      {deptData?.flatDepartments.map((d) => (
                        <option key={d.id} value={d.id}>{d.deptName}</option>
                      ))}
                    </MwSelect>
                  </div>
                  <div>
                    <label className="text-[#475569]">职位角色</label>
                    <MwSelect
                      size="sm"
                      disabled={editDetail.isSuperManager}
                      value={editForm.positionId}
                      onChange={(e) => setEditForm({ ...editForm, positionId: e.target.value })}
                      className="mt-1 w-full"
                    >
                      {positions.map((p) => (
                        <option key={p.id} value={p.id}>{p.roleName}</option>
                      ))}
                    </MwSelect>
                  </div>
                  <div>
                    <label className="text-[#475569]">工作店面</label>
                    <MwSelect size="sm" value={editForm.storeId} onChange={(e) => setEditForm({ ...editForm, storeId: e.target.value, groupId: '' })} className="mt-1 w-full">
                      {orgRefs.stores.map((s) => (
                        <option key={s.id} value={s.id}>{s.cityName}/{s.storeName}</option>
                      ))}
                    </MwSelect>
                  </div>
                  <div>
                    <label className="text-[#475569]">信息卡号 / 分组</label>
                    <input
                      value={editForm.infoCardNo}
                      placeholder="信息卡号"
                      onChange={(e) => setEditForm({ ...editForm, infoCardNo: e.target.value })}
                      className="mt-1 h-[34px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                    />
                  </div>
                  <div>
                    <label className="text-[#475569]">APP登录</label>
                    <MwSelect size="sm" value={editForm.appLoginEnabled ? 'ON' : 'OFF'} onChange={(e) => setEditForm({ ...editForm, appLoginEnabled: e.target.value === 'ON' })} className="mt-1 w-full">
                      <option value="ON">开启</option>
                      <option value="OFF">关闭</option>
                    </MwSelect>
                  </div>
                  <div>
                    <label className="text-[#475569]">系统锁定</label>
                    <MwSelect size="sm" value={String(editForm.autoLockDays)} onChange={(e) => setEditForm({ ...editForm, autoLockDays: Number(e.target.value) })} className="mt-1 w-full">
                      <option value="0">不限制</option>
                      <option value="3">3天未登录锁定</option>
                      <option value="5">5天未登录锁定</option>
                      <option value="7">7天未登录锁定</option>
                      <option value="15">15天未登录锁定</option>
                      <option value="30">30天未登录锁定</option>
                    </MwSelect>
                  </div>
                </div>
              </div>

              {/* Section 2: 可看房源（继承自职位） */}
              <div className="space-y-1.5 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-4">
                <div className="text-[13px] font-semibold text-[#0f172a]">可看房源（按所任职位自动继承）</div>
                <div className="text-[#334155]">房源范围：{editDetail.visibleScopeSummary}</div>
                <div className="text-[#64748b]">
                  可看房源模式：{editDetail.viewHousingDataMode === 2 ? '以管家为单位看房源' : editDetail.viewHousingDataMode === 3 ? '以收房业务员为单位看房源' : '以店或组为单位看房源'}
                </div>
              </div>

              {/* Section 3: 登录信息 */}
              <div className="space-y-2 rounded-[12px] border border-[#e2e8f0] bg-[#fafafa] p-4">
                <div className="text-[13px] font-semibold text-[#0f172a]">登录信息</div>
                <div className="grid grid-cols-2 gap-2 text-[#475569]">
                  <div>上次登录 IP：{editDetail.loginInfo.lastLoginIp || '-'}</div>
                  <div>登录错误次数：{editDetail.loginInfo.failedLoginAttempts}</div>
                  <div>PC 上次登录时间：{formatCnDateTime(editDetail.loginInfo.lastPcLoginAt)}</div>
                  <div>APP 上次登录时间：{formatCnDateTime(editDetail.loginInfo.lastAppLoginAt)}</div>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#e2e8f0] bg-[#f8fafc] px-6 py-3.5">
              <button type="button" onClick={() => { setEditMemberId(null); setEditDetail(null); }} className="mw-btn-secondary px-4 py-2 text-[13px]">
                取消
              </button>
              <button type="submit" disabled={editSaving} className="mw-btn-primary px-5 py-2 text-[13px] font-medium">
                {editSaving ? '保存中...' : '保存修改'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Dept Add/Rename Modal */}
      {deptFormModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form onSubmit={(e) => void handleDeptSave(e)} className="w-full max-w-sm space-y-3 rounded-[16px] bg-white p-5 shadow-2xl">
            <h4 className="text-[15px] font-semibold text-[#0f172a]">
              {deptFormModal.mode === 'create' ? '添加部门' : '修改部门名称'}
            </h4>
            <input
              required
              autoFocus
              placeholder="输入部门名称"
              value={deptFormModal.deptName}
              onChange={(e) => setDeptFormModal({ ...deptFormModal, deptName: e.target.value })}
              className="h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[13px]"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setDeptFormModal(null)} className="mw-btn-secondary px-3.5 py-1.5 text-[12px]">取消</button>
              <button type="submit" className="mw-btn-primary px-4 py-1.5 text-[12px]">确定</button>
            </div>
          </form>
        </div>
      )}

      {/* Dept Set Manager Modal */}
      {deptManagerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div className="w-full max-w-sm space-y-3 rounded-[16px] bg-white p-5 shadow-2xl">
            <h4 className="text-[15px] font-semibold text-[#0f172a]">设置部门负责人 — {deptManagerModal.deptName}</h4>
            <MwSelect
              size="md"
              value={deptManagerModal.managerMemberId}
              onChange={(e) => setDeptManagerModal({ ...deptManagerModal, managerMemberId: e.target.value })}
              className="w-full"
            >
              <option value="">暂不指定负责人</option>
              {(empData?.items || []).map((m) => (
                <option key={m.id} value={m.id}>{m.displayName} ({m.positionName})</option>
              ))}
            </MwSelect>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeptManagerModal(null)} className="mw-btn-secondary px-3.5 py-1.5 text-[12px]">取消</button>
              <button
                type="button"
                onClick={async () => {
                  await apiRequest(`/api/v1/rbac/departments/${deptManagerModal.deptId}`, {
                    method: 'PATCH',
                    body: { managerMemberId: deptManagerModal.managerMemberId || null },
                  });
                  setDeptManagerModal(null);
                  onNotify('已更新部门负责人');
                  await refreshAll();
                }}
                className="mw-btn-primary px-4 py-1.5 text-[12px]"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dept Transfer Members Modal */}
      {deptTransferModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div className="w-full max-w-sm space-y-3 rounded-[16px] bg-white p-5 shadow-2xl">
            <h4 className="text-[15px] font-semibold text-[#0f172a]">批量转移员工 — {deptTransferModal.sourceDeptName}</h4>
            <p className="text-[12px] text-[#64748b]">将当前列表勾选员工（共 {selectedIds.length} 人）转移至目标部门：</p>
            <MwSelect
              size="md"
              value={deptTransferModal.targetDeptId}
              onChange={(e) => setDeptTransferModal({ ...deptTransferModal, targetDeptId: e.target.value })}
              className="w-full"
            >
              <option value="">选择目标部门</option>
              {deptData?.flatDepartments
                .filter((d) => d.id !== deptTransferModal.sourceDeptId)
                .map((d) => (
                  <option key={d.id} value={d.id}>{d.deptName}</option>
                ))}
            </MwSelect>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeptTransferModal(null)} className="mw-btn-secondary px-3.5 py-1.5 text-[12px]">取消</button>
              <button
                type="button"
                disabled={!deptTransferModal.targetDeptId || selectedIds.length === 0}
                onClick={async () => {
                  const res = await apiRequest<{ movedCount: number }>(
                    `/api/v1/rbac/departments/${deptTransferModal.sourceDeptId}/transfer-members`,
                    { method: 'POST', body: { memberIds: selectedIds, targetDepartmentId: deptTransferModal.targetDeptId } },
                  );
                  setDeptTransferModal(null);
                  setSelectedIds([]);
                  onNotify(`已成功转移 ${res.data.movedCount} 名员工`);
                  await refreshAll();
                }}
                className="mw-btn-primary px-4 py-1.5 text-[12px] disabled:opacity-50"
              >
                确认转移
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {pwdTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setActionError(null);
              try {
                await apiRequest(`/api/v1/rbac/employees/${pwdTarget.id}/reset-password`, {
                  method: 'POST',
                  body: { newPassword: newPwd },
                });
                setPwdTarget(null);
                onNotify(`已重置「${pwdTarget.displayName}」登录密码`);
              } catch (err) {
                setActionError(err instanceof Error ? err.message : '修改密码失败');
              }
            }}
            className="w-full max-w-sm space-y-3 rounded-[16px] bg-white p-5 shadow-2xl"
          >
            <h4 className="text-[15px] font-semibold text-[#0f172a]">修改密码 — {pwdTarget.displayName}</h4>
            {actionError && <div className="rounded bg-red-50 px-3 py-1.5 text-[12px] text-red-700">{actionError}</div>}
            <input
              type="password"
              required
              minLength={6}
              placeholder="输入新密码（至少 6 位）"
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              className="h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[13px]"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPwdTarget(null)} className="mw-btn-secondary px-3.5 py-1.5 text-[12px]">取消</button>
              <button type="submit" className="mw-btn-primary px-4 py-1.5 text-[12px]">确定修改</button>
            </div>
          </form>
        </div>
      )}

      {/* Resign & Asset Transfer Modal */}
      {resignTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div className="w-full max-w-sm space-y-3 rounded-[16px] bg-white p-5 shadow-2xl">
            <h4 className="text-[15px] font-semibold text-[#0f172a]">离职资产交接 — {resignTarget.displayName}</h4>
            {actionError && <div className="rounded bg-red-50 px-3 py-1.5 text-[12px] text-red-700">{actionError}</div>}
            <MwSelect size="md" value={successorId} onChange={(e) => setSuccessorId(e.target.value)} className="w-full">
              <option value="">请选择交接接收员工</option>
              {(empData?.items || [])
                .filter((m) => m.id !== resignTarget.id && !m.isDisabled)
                .map((m) => (
                  <option key={m.id} value={m.id}>{m.displayName} ({m.storeName})</option>
                ))}
            </MwSelect>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setResignTarget(null)} className="mw-btn-secondary px-3.5 py-1.5 text-[12px]">取消</button>
              <button
                type="button"
                disabled={!successorId}
                onClick={async () => {
                  try {
                    await apiRequest(`/api/v1/org/members/${resignTarget.id}/resign-transfer`, {
                      method: 'POST',
                      body: {
                        successorMemberId: successorId,
                        leaveDate: new Date().toISOString().slice(0, 10),
                        leaveReason: '员工授权中心离职交接',
                      },
                    });
                    setResignTarget(null);
                    onNotify(`已完成「${resignTarget.displayName}」在管房源/合同/工单交接`);
                    await refreshAll();
                  } catch (err) {
                    setActionError(err instanceof Error ? err.message : '交接失败');
                  }
                }}
                className="mw-btn-primary px-4 py-1.5 text-[12px] disabled:opacity-50"
              >
                确认离职并交接
              </button>
            </div>
          </div>
        </div>
      )}

      <MwConfirmDialog
        open={Boolean(deptDeleteTarget)}
        title="删除部门确认"
        description={`确定要删除部门「${deptDeleteTarget?.deptName || ''}」吗？（仅空部门且无子部门时允许删除）`}
        confirmText="确认删除"
        error={actionError}
        onCancel={() => {
          setDeptDeleteTarget(null);
          setActionError(null);
        }}
        onConfirm={async () => {
          if (!deptDeleteTarget) return;
          try {
            await apiRequest(`/api/v1/rbac/departments/${deptDeleteTarget.id}`, { method: 'DELETE' });
            setDeptDeleteTarget(null);
            onNotify(`已删除部门「${deptDeleteTarget.deptName}」`);
            await refreshAll();
          } catch (err) {
            setActionError(err instanceof Error ? err.message : '删除失败');
          }
        }}
      />

      <MwConfirmDialog
        open={Boolean(deleteEmpTarget)}
        title="删除员工确认"
        description={`确定要删除员工「${deleteEmpTarget?.displayName || ''}」吗？账号将停用并移出当前部门列表。`}
        confirmText="确认删除"
        error={actionError}
        onCancel={() => {
          setDeleteEmpTarget(null);
          setActionError(null);
        }}
        onConfirm={async () => {
          if (!deleteEmpTarget) return;
          try {
            await apiRequest(`/api/v1/rbac/employees/${deleteEmpTarget.id}`, { method: 'DELETE' });
            setDeleteEmpTarget(null);
            onNotify(`已删除员工「${deleteEmpTarget.displayName}」`);
            await refreshAll();
          } catch (err) {
            setActionError(err instanceof Error ? err.message : '删除失败');
          }
        }}
      />

      <QrInviteModal
        open={qrOpen}
        orgRefs={orgRefs}
        positions={positions}
        onClose={() => setQrOpen(false)}
        onRegistered={async (msg) => {
          onNotify(msg);
          await refreshAll();
        }}
      />

      <BatchImportEmployeesModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={async (msg) => {
          onNotify(msg);
          await refreshAll();
        }}
      />
    </div>
  );
}
