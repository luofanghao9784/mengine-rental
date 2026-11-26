'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  FolderTree,
  Plus,
  RefreshCw,
  Search,
  Shield,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import type {
  RbacDeptTreeNode,
  RbacEmployeeItem,
  RbacEmployeeListResponse,
  RbacOrgRefs,
  RbacPositionSummary,
} from './rbac-types';
import { formatCnDateTime } from './rbac-types';

export function RbacUnassignedTab({
  orgRefs,
  positions,
  onOpenCreatePosition,
  onNotify,
  onRefreshCount,
}: {
  orgRefs: RbacOrgRefs;
  positions: RbacPositionSummary[];
  onOpenCreatePosition: () => void;
  onNotify: (msg: string) => void;
  onRefreshCount?: () => void;
}) {
  const { profile } = useAuth();
  const queryClient = useQueryClient();

  const [keyword, setKeyword] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Modals state
  const [assignModal, setAssignModal] = useState<{
    open: boolean;
    memberIds: string[];
    names: string[];
    departmentId: string;
    positionId: string;
    storeId: string;
    groupId: string;
  } | null>(null);

  const [batchDeptModal, setBatchDeptModal] = useState(false);
  const [batchDeptId, setBatchDeptId] = useState('');

  const [batchPosModal, setBatchPosModal] = useState(false);
  const [batchPosId, setBatchPosId] = useState('');

  const [batchCloseConfirm, setBatchCloseConfirm] = useState(false);
  const [singleCloseTarget, setSingleCloseTarget] = useState<RbacEmployeeItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Departments query to populate department selects
  const { data: deptTreeData } = useQuery({
    queryKey: ['rbac-departments', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (
        await apiRequest<{
          departments: RbacDeptTreeNode[];
          flatDepartments: Array<Omit<RbacDeptTreeNode, 'children'>>;
        }>('/api/v1/rbac/departments')
      ).data,
  });

  const flatDepts = deptTreeData?.flatDepartments ?? [];

  // Query unassigned employees list
  const {
    data: unassignedData,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: ['rbac-employees-unassigned', profile?.companyId, keyword],
    enabled: Boolean(profile),
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set('status', 'UNASSIGNED');
      if (keyword.trim()) params.set('keyword', keyword.trim());
      params.set('limit', '100');
      return (await apiRequest<RbacEmployeeListResponse>(`/api/v1/rbac/employees?${params.toString()}`)).data;
    },
  });

  const items = unassignedData?.items ?? [];
  const total = unassignedData?.total ?? 0;

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds(items.map((i) => i.id));
    } else {
      setSelectedIds([]);
    }
  };

  const handleToggleRow = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const refreshAll = async () => {
    await Promise.all([
      refetch(),
      queryClient.invalidateQueries({ queryKey: ['rbac-employees'] }),
      queryClient.invalidateQueries({ queryKey: ['rbac-departments'] }),
    ]);
    if (onRefreshCount) onRefreshCount();
  };

  // Open single assign modal
  const openSingleAssign = (emp: RbacEmployeeItem) => {
    const defaultPos = positions.find((p) => !p.isSuperManager)?.id || positions[0]?.id || '';
    const defaultStore = emp.storeId || orgRefs.stores[0]?.id || '';
    setAssignModal({
      open: true,
      memberIds: [emp.id],
      names: [emp.displayName],
      departmentId: emp.departmentId || '',
      positionId: emp.positionId || defaultPos,
      storeId: defaultStore,
      groupId: emp.groupId || '',
    });
    setErrorMsg(null);
  };

  // Open batch assign modal
  const openBatchAssign = () => {
    if (selectedIds.length === 0) return;
    const selectedMembers = items.filter((i) => selectedIds.includes(i.id));
    const defaultPos = positions.find((p) => !p.isSuperManager)?.id || positions[0]?.id || '';
    const defaultStore = orgRefs.stores[0]?.id || '';
    setAssignModal({
      open: true,
      memberIds: selectedIds,
      names: selectedMembers.map((m) => m.displayName),
      departmentId: '',
      positionId: defaultPos,
      storeId: defaultStore,
      groupId: '',
    });
    setErrorMsg(null);
  };

  // Submit assign
  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignModal) return;
    if (!assignModal.positionId) {
      setErrorMsg('请选择分配的职位');
      return;
    }
    if (!assignModal.storeId) {
      setErrorMsg('请选择归属店面');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      await apiRequest('/api/v1/rbac/employees/batch-assign', {
        method: 'POST',
        body: {
          memberIds: assignModal.memberIds,
          departmentId: assignModal.departmentId || null,
          positionId: assignModal.positionId,
          storeId: assignModal.storeId,
          groupId: assignModal.groupId || null,
        },
      });
      onNotify(`成功分配 ${assignModal.memberIds.length} 名员工`);
      setAssignModal(null);
      setSelectedIds([]);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '分配失败');
    } finally {
      setSubmitting(false);
    }
  };

  // Batch set department submit
  const handleBatchDeptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await apiRequest('/api/v1/rbac/employees/batch-assign', {
        method: 'POST',
        body: {
          memberIds: selectedIds,
          departmentId: batchDeptId || null,
        },
      });
      onNotify(`成功批量调整 ${selectedIds.length} 名员工的所属部门`);
      setBatchDeptModal(false);
      setSelectedIds([]);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '设置部门失败');
    } finally {
      setSubmitting(false);
    }
  };

  // Batch set position submit
  const handleBatchPosSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0 || !batchPosId) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await apiRequest('/api/v1/rbac/employees/batch-assign', {
        method: 'POST',
        body: {
          memberIds: selectedIds,
          positionId: batchPosId,
        },
      });
      onNotify(`成功批量调整 ${selectedIds.length} 名员工的职位角色`);
      setBatchPosModal(false);
      setSelectedIds([]);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '设置职位失败');
    } finally {
      setSubmitting(false);
    }
  };

  // Close employees (single or batch)
  const handleCloseEmployees = async (ids: string[]) => {
    setSubmitting(true);
    try {
      await apiRequest('/api/v1/rbac/employees/batch-close', {
        method: 'POST',
        body: { memberIds: ids },
      });
      onNotify(`已成功关闭 ${ids.length} 个账号`);
      setSelectedIds([]);
      setBatchCloseConfirm(false);
      setSingleCloseTarget(null);
      await refreshAll();
    } catch (err) {
      onNotify(`关闭账号失败: ${err instanceof Error ? err.message : '未知错误'}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Banner & Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[#dce4ec] bg-white p-4 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-[#fff6f0] text-[#e05638]">
            <Users className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold text-[#191b2e]">待分配员工库</h2>
              <span className="rounded-full bg-[#fff1e8] px-2.5 py-0.5 text-[11px] font-semibold text-[#cf4a26]">
                共 {total} 人
              </span>
            </div>
            <p className="text-[12px] text-[#64748b]">
              新扫码注册或导入未指定部门/职位的员工将停留在该列表中，完成分配后自动转入在职员工名录。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94a3b8]" />
            <input
              type="text"
              placeholder="搜索员工姓名 / 手机号 / 工号"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              className="h-[34px] w-64 rounded-[8px] border border-[#dce4ec] bg-white pl-8 pr-3 text-[12px] text-[#191b2e] placeholder:text-[#94a3b8] focus:border-[#245ce5] focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => void refetch()}
            className="inline-flex h-[34px] items-center gap-1.5 rounded-[8px] border border-[#dce4ec] bg-white px-3 text-[12px] font-medium text-[#4f5368] hover:bg-[#f8fafc]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin text-[#245ce5]' : ''}`} />
            刷新
          </button>
        </div>
      </div>

      {/* Batch Operation Bar (Appears when items are selected) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[#e2e8f0] bg-[#f8fafc] px-4 py-2.5">
        <div className="flex items-center gap-2 text-[12px] text-[#475569]">
          <span className="font-medium text-[#191b2e]">已选择 {selectedIds.length} 名员工</span>
          {selectedIds.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-[#245ce5] hover:underline"
            >
              取消选择
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={selectedIds.length === 0}
            onClick={openBatchAssign}
            className={`inline-flex h-[32px] items-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium transition-colors ${
              selectedIds.length > 0
                ? 'bg-[#245ce5] text-white hover:bg-[#185bb1] shadow-sm'
                : 'bg-[#e2e8f0] text-[#94a3b8] cursor-not-allowed'
            }`}
          >
            <UserCheck className="h-3.5 w-3.5" />
            批量分配 (部门+职位+门店)
          </button>

          <button
            type="button"
            disabled={selectedIds.length === 0}
            onClick={() => {
              setBatchDeptId(flatDepts[0]?.id || '');
              setBatchDeptModal(true);
            }}
            className={`inline-flex h-[32px] items-center gap-1.5 rounded-[8px] border border-[#dce4ec] px-3 text-[12px] font-medium transition-colors ${
              selectedIds.length > 0
                ? 'bg-white text-[#4f5368] hover:bg-[#f1f5f9]'
                : 'bg-[#f1f5f9] text-[#94a3b8] cursor-not-allowed'
            }`}
          >
            <FolderTree className="h-3.5 w-3.5" />
            批量设置部门
          </button>

          <button
            type="button"
            disabled={selectedIds.length === 0}
            onClick={() => {
              setBatchPosId(positions.find((p) => !p.isSuperManager)?.id || positions[0]?.id || '');
              setBatchPosModal(true);
            }}
            className={`inline-flex h-[32px] items-center gap-1.5 rounded-[8px] border border-[#dce4ec] px-3 text-[12px] font-medium transition-colors ${
              selectedIds.length > 0
                ? 'bg-white text-[#4f5368] hover:bg-[#f1f5f9]'
                : 'bg-[#f1f5f9] text-[#94a3b8] cursor-not-allowed'
            }`}
          >
            <Shield className="h-3.5 w-3.5" />
            批量设置职位
          </button>

          <button
            type="button"
            disabled={selectedIds.length === 0}
            onClick={() => setBatchCloseConfirm(true)}
            className={`inline-flex h-[32px] items-center gap-1.5 rounded-[8px] border px-3 text-[12px] font-medium transition-colors ${
              selectedIds.length > 0
                ? 'border-[#fecaca] bg-[#fff5f5] text-[#b91c1c] hover:bg-[#fee2e2]'
                : 'border-[#f1f5f9] bg-[#f8fafc] text-[#cbd5e1] cursor-not-allowed'
            }`}
          >
            <UserX className="h-3.5 w-3.5" />
            批量关闭账号
          </button>
        </div>
      </div>

      {/* Main Table */}
      <div className="overflow-hidden rounded-[12px] border border-[#dce4ec] bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="border-b border-[#e2e8f0] bg-[#f8fafc] text-[#64748b]">
                <th className="w-10 px-4 py-3 text-center">
                  <input
                    type="checkbox"
                    checked={items.length > 0 && selectedIds.length === items.length}
                    onChange={(e) => handleSelectAll(e.target.checked)}
                    className="h-4 w-4 rounded border-[#cbd5e1] text-[#245ce5] focus:ring-[#245ce5]"
                  />
                </th>
                <th className="px-4 py-3 font-semibold text-[#475569]">员工信息</th>
                <th className="px-4 py-3 font-semibold text-[#475569]">手机号</th>
                <th className="px-4 py-3 font-semibold text-[#475569]">身份证号</th>
                <th className="px-4 py-3 font-semibold text-[#475569]">当前职位</th>
                <th className="px-4 py-3 font-semibold text-[#475569]">所属部门</th>
                <th className="px-4 py-3 font-semibold text-[#475569]">工作店面 / 城市</th>
                <th className="px-4 py-3 font-semibold text-[#475569]">注册/创建时间</th>
                <th className="px-4 py-3 text-right font-semibold text-[#475569]">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f1f5f9]">
              {isLoading ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-[#94a3b8]">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <RefreshCw className="h-5 w-5 animate-spin text-[#245ce5]" />
                      <span>正在加载待分配员工...</span>
                    </div>
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center">
                    <div className="flex flex-col items-center justify-center gap-2 text-[#64748b]">
                      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#f1f5f9] text-[#94a3b8]">
                        <UserCheck className="h-6 w-6" />
                      </div>
                      <p className="text-[13px] font-medium text-[#191b2e]">太棒了！当前没有待分配员工</p>
                      <p className="text-[11px] text-[#94a3b8]">
                        所有在册员工均已完成部门与职位分配，或可通过扫码邀请/表格导入新增待分配人员。
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                items.map((emp) => {
                  const isSelected = selectedIds.includes(emp.id);
                  return (
                    <tr
                      key={emp.id}
                      className={`transition-colors hover:bg-[#f8fafc]/80 ${isSelected ? 'bg-[#f0f6ff]/60' : ''}`}
                    >
                      <td className="px-4 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleRow(emp.id)}
                          className="h-4 w-4 rounded border-[#cbd5e1] text-[#245ce5] focus:ring-[#245ce5]"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-[#e8eefd] text-[11px] font-semibold text-[#245ce5]">
                            {emp.displayName.slice(-2)}
                          </div>
                          <div>
                            <div className="flex items-center gap-1.5 font-semibold text-[#191b2e]">
                              <span>{emp.displayName}</span>
                              <span className="rounded bg-[#f1f5f9] px-1.5 py-0.2 text-[10px] font-normal text-[#64748b]">
                                {emp.userNumber}
                              </span>
                            </div>
                            {emp.infoCardNo && (
                              <div className="text-[10px] text-[#94a3b8]">胸牌号：{emp.infoCardNo}</div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[#334155]">{emp.phoneMasked}</td>
                      <td className="px-4 py-3 font-mono text-[#64748b]">{emp.idCardMasked || '-'}</td>
                      <td className="px-4 py-3">
                        {emp.positionName ? (
                          <span className="inline-flex items-center gap-1 rounded bg-[#e8eefd] px-2 py-0.5 text-[11px] font-medium text-[#245ce5]">
                            {emp.positionName}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded bg-[#fff1e8] px-2 py-0.5 text-[11px] font-medium text-[#cf4a26]">
                            待分配职位
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {emp.departmentName ? (
                          <span className="text-[#334155]">{emp.departmentName}</span>
                        ) : (
                          <span className="text-[#94a3b8]">未分配部门</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-[#334155]">{emp.storeName || '-'}</div>
                        <div className="text-[10px] text-[#94a3b8]">{emp.cityName || '-'}</div>
                      </td>
                      <td className="px-4 py-3 text-[11px] text-[#64748b]">
                        {formatCnDateTime(emp.updatedAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openSingleAssign(emp)}
                            className="inline-flex items-center gap-1 rounded-[6px] bg-[#245ce5] px-2.5 py-1 text-[11px] font-medium text-white shadow-sm hover:bg-[#185bb1] transition-colors"
                          >
                            <UserCheck className="h-3 w-3" />
                            立即分配
                          </button>

                          <button
                            type="button"
                            onClick={() => setSingleCloseTarget(emp)}
                            className="inline-flex items-center gap-1 rounded-[6px] border border-[#fecaca] bg-[#fff5f5] px-2 py-1 text-[11px] text-[#b91c1c] hover:bg-[#fee2e2] transition-colors"
                          >
                            <UserX className="h-3 w-3" />
                            关闭
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL 1: Assign Department + Position + Store (Single / Batch) */}
      {assignModal && assignModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-lg rounded-[14px] bg-white p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-[#f1f5f9] pb-3">
              <div>
                <h3 className="text-[15px] font-bold text-[#191b2e]">
                  {assignModal.memberIds.length === 1
                    ? `立即分配员工 — ${assignModal.names[0]}`
                    : `批量分配员工（已选 ${assignModal.memberIds.length} 人）`}
                </h3>
                <p className="mt-0.5 text-[11px] text-[#64748b]">
                  完成配置后，员工将自动正式开通所属组织与职位的数据和功能操作权限。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAssignModal(null)}
                className="rounded-full p-1 text-[#94a3b8] hover:bg-[#f1f5f9] hover:text-[#475569]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {errorMsg && (
              <div className="mt-3 flex items-center gap-2 rounded-[8px] border border-[#fecaca] bg-[#fff5f5] px-3 py-2 text-[12px] text-[#b91c1c]">
                <AlertCircle className="h-4 w-4 flex-shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleAssignSubmit} className="mt-4 space-y-4">
              <div>
                <label className="block text-[12px] font-medium text-[#334155]">
                  归属部门 <span className="font-normal text-[#94a3b8]">(可选择企业下设部门)</span>
                </label>
                <MwSelect
                  size="md"
                  value={assignModal.departmentId}
                  onChange={(e) =>
                    setAssignModal({ ...assignModal, departmentId: e.target.value })
                  }
                  className="mt-1 w-full"
                >
                  <option value="">暂不指定部门（独立归属店面）</option>
                  {flatDepts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.deptName}
                    </option>
                  ))}
                </MwSelect>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-[12px] font-medium text-[#334155]">
                    职位角色 <span className="text-[#e05638]">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setAssignModal(null);
                      onOpenCreatePosition();
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#245ce5] hover:underline"
                  >
                    <Plus className="h-3 w-3" />
                    新建职位角色
                  </button>
                </div>
                <MwSelect
                  size="md"
                  value={assignModal.positionId}
                  onChange={(e) =>
                    setAssignModal({ ...assignModal, positionId: e.target.value })
                  }
                  className="mt-1 w-full"
                >
                  {positions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.roleName} {p.isSuperManager ? '(超级管理员)' : `(${p.dataRange})`}
                    </option>
                  ))}
                </MwSelect>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-medium text-[#334155]">
                    工作店面 <span className="text-[#e05638]">*</span>
                  </label>
                  <MwSelect
                    size="md"
                    value={assignModal.storeId}
                    onChange={(e) =>
                      setAssignModal({
                        ...assignModal,
                        storeId: e.target.value,
                        groupId: '',
                      })
                    }
                    className="mt-1 w-full"
                  >
                    {orgRefs.stores.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.storeName} ({s.cityName})
                      </option>
                    ))}
                  </MwSelect>
                </div>

                <div>
                  <label className="block text-[12px] font-medium text-[#334155]">
                    业务分组 <span className="font-normal text-[#94a3b8]">(可选)</span>
                  </label>
                  <MwSelect
                    size="md"
                    value={assignModal.groupId}
                    onChange={(e) =>
                      setAssignModal({ ...assignModal, groupId: e.target.value })
                    }
                    className="mt-1 w-full"
                  >
                    <option value="">暂不指定业务组</option>
                    {orgRefs.groups
                      .filter((g) => g.storeId === assignModal.storeId)
                      .map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.groupName}
                        </option>
                      ))}
                  </MwSelect>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[#f1f5f9] pt-4">
                <button
                  type="button"
                  onClick={() => setAssignModal(null)}
                  className="h-[34px] rounded-[8px] border border-[#dce4ec] bg-white px-4 text-[12px] font-medium text-[#4f5368] hover:bg-[#f8fafc]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex h-[34px] items-center gap-1.5 rounded-[8px] bg-[#245ce5] px-4 text-[12px] font-medium text-white shadow-sm hover:bg-[#185bb1] disabled:opacity-50"
                >
                  {submitting ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <UserCheck className="h-3.5 w-3.5" />
                  )}
                  确认完成分配
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Batch Set Department */}
      {batchDeptModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md rounded-[14px] bg-white p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-[#f1f5f9] pb-3">
              <div>
                <h3 className="text-[15px] font-bold text-[#191b2e]">
                  批量设置部门（已选 {selectedIds.length} 人）
                </h3>
                <p className="mt-0.5 text-[11px] text-[#64748b]">
                  将所选员工统一归属至目标部门，现有职位与工作店面保持不变。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBatchDeptModal(false)}
                className="rounded-full p-1 text-[#94a3b8] hover:bg-[#f1f5f9] hover:text-[#475569]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {errorMsg && (
              <div className="mt-3 flex items-center gap-2 rounded-[8px] border border-[#fecaca] bg-[#fff5f5] px-3 py-2 text-[12px] text-[#b91c1c]">
                <AlertCircle className="h-4 w-4 flex-shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleBatchDeptSubmit} className="mt-4 space-y-4">
              <div>
                <label className="block text-[12px] font-medium text-[#334155]">
                  选择目标部门
                </label>
                <MwSelect
                  size="md"
                  value={batchDeptId}
                  onChange={(e) => setBatchDeptId(e.target.value)}
                  className="mt-1 w-full"
                >
                  <option value="">清空部门归属（不指定部门）</option>
                  {flatDepts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.deptName}
                    </option>
                  ))}
                </MwSelect>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[#f1f5f9] pt-4">
                <button
                  type="button"
                  onClick={() => setBatchDeptModal(false)}
                  className="h-[34px] rounded-[8px] border border-[#dce4ec] bg-white px-4 text-[12px] font-medium text-[#4f5368] hover:bg-[#f8fafc]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex h-[34px] items-center gap-1.5 rounded-[8px] bg-[#245ce5] px-4 text-[12px] font-medium text-white shadow-sm hover:bg-[#185bb1] disabled:opacity-50"
                >
                  {submitting ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderTree className="h-3.5 w-3.5" />
                  )}
                  确认修改
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: Batch Set Position */}
      {batchPosModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md rounded-[14px] bg-white p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-[#f1f5f9] pb-3">
              <div>
                <h3 className="text-[15px] font-bold text-[#191b2e]">
                  批量设置职位（已选 {selectedIds.length} 人）
                </h3>
                <p className="mt-0.5 text-[11px] text-[#64748b]">
                  为所选员工统一变更职位角色，将继承该职位的全部数据范围与功能权限。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBatchPosModal(false)}
                className="rounded-full p-1 text-[#94a3b8] hover:bg-[#f1f5f9] hover:text-[#475569]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {errorMsg && (
              <div className="mt-3 flex items-center gap-2 rounded-[8px] border border-[#fecaca] bg-[#fff5f5] px-3 py-2 text-[12px] text-[#b91c1c]">
                <AlertCircle className="h-4 w-4 flex-shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleBatchPosSubmit} className="mt-4 space-y-4">
              <div>
                <label className="block text-[12px] font-medium text-[#334155]">
                  选择目标职位角色 <span className="text-[#e05638]">*</span>
                </label>
                <MwSelect
                  size="md"
                  value={batchPosId}
                  onChange={(e) => setBatchPosId(e.target.value)}
                  className="mt-1 w-full"
                >
                  {positions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.roleName} {p.isSuperManager ? '(超级管理员)' : `(${p.dataRange})`}
                    </option>
                  ))}
                </MwSelect>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[#f1f5f9] pt-4">
                <button
                  type="button"
                  onClick={() => setBatchPosModal(false)}
                  className="h-[34px] rounded-[8px] border border-[#dce4ec] bg-white px-4 text-[12px] font-medium text-[#4f5368] hover:bg-[#f8fafc]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting || !batchPosId}
                  className="inline-flex h-[34px] items-center gap-1.5 rounded-[8px] bg-[#245ce5] px-4 text-[12px] font-medium text-white shadow-sm hover:bg-[#185bb1] disabled:opacity-50"
                >
                  {submitting ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Shield className="h-3.5 w-3.5" />
                  )}
                  确认修改
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CONFIRM DIALOG: Batch Close */}
      <MwConfirmDialog
        open={batchCloseConfirm}
        title={`确定关闭选中的 ${selectedIds.length} 名员工账号？`}
        description="账号关闭后该员工将无法登录系统或移动端 APP，关联的在线会话将立即注销。后续可在已关闭列表中重新启用。"
        confirmText="确认关闭"
        tone="danger"
        onCancel={() => setBatchCloseConfirm(false)}
        onConfirm={() => void handleCloseEmployees(selectedIds)}
      />

      {/* CONFIRM DIALOG: Single Close */}
      <MwConfirmDialog
        open={Boolean(singleCloseTarget)}
        title={`确定关闭员工「${singleCloseTarget?.displayName}」账号？`}
        description={`手机号：${singleCloseTarget?.phoneMasked}。关闭后将立即收回登录权限并强制下线。`}
        confirmText="确认关闭"
        tone="danger"
        onCancel={() => setSingleCloseTarget(null)}
        onConfirm={() => {
          if (singleCloseTarget) void handleCloseEmployees([singleCloseTarget.id]);
        }}
      />
    </div>
  );
}
