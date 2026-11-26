'use client';

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Download,
  Edit3,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  UserCheck,
  Wrench,
  XCircle,
} from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import {
  BUSINESS_TYPE_LABELS,
  PATROL_CYCLE_LABELS,
  PATROL_RESULT_STATUS_LABELS,
  PATROL_RULE_MODE_LABELS,
  PATROL_TASK_STATUS_BADGES,
  PATROL_TRIGGER_MODE_LABELS,
} from '@/lib/labels';

interface PatrolRuleRow {
  id: string;
  ruleName: string;
  businessType: string;
  storeId: string | null;
  storeName: string | null;
  cycleType: string;
  ruleMode?: string | null;
  butlerMemberId?: string | null;
  butlerName?: string | null;
  checklistItems: Array<{ itemName: string; required?: boolean }>;
  assigneeName: string;
  isActive: boolean;
  createdAt?: string;
}

interface PatrolTaskRow {
  id: string;
  taskNo: string;
  ruleId: string | null;
  housingId?: string | null;
  roomId: string | null;
  roomAddress: string;
  storeId?: string | null;
  storeName: string | null;
  inspectorName: string;
  butlerMemberId?: string | null;
  butlerName?: string | null;
  triggerMode?: string | null;
  resultStatus?: string | null;
  isOvertime?: boolean;
  scheduledDate: string;
  completedAt: string | null;
  status: 'PENDING' | 'ISSUE_FOUND' | 'COMPLETED' | 'CANCELLED';
  score: number;
  checkResults?: Array<{ itemName: string; passed: boolean; note?: string }>;
  issueSummary: string | null;
  convertedWorkOrderId: string | null;
  remark: string | null;
}

interface PatrolOverviewData {
  summary: {
    activeRulesCount: number;
    totalTasks: number;
    pendingCount: number;
    issueFoundCount: number;
    completedCount: number;
    convertedRepairCount: number;
    waitForTotal?: number;
    waitForOverTimeTotal?: number;
    waitForNormalTotal?: number;
    doneTotal?: number;
    doneOverTimeTotal?: number;
    doneNormalTotal?: number;
    cancelTotal?: number;
    cancelManualTotal?: number;
    cancelAutomaticTotal?: number;
  };
  rules: PatrolRuleRow[];
  tasks: PatrolTaskRow[];
  candidateRooms: Array<{ id: string; housingId?: string; storeId: string; label: string; businessType: string }>;
  stores: Array<{ id: string; storeName: string }>;
}

interface MemberOption {
  id: string;
  displayName: string;
  positionName?: string;
}

export default function PatrolPage() {
  const { profile, hasPermission } = useAuth();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<'tasks' | 'rules'>('tasks');
  const [statusFilter, setStatusFilter] = useState('');
  const [storeFilter, setStoreFilter] = useState('');
  const [butlerFilter, setButlerFilter] = useState('');
  const [ruleModeFilter, setRuleModeFilter] = useState('');
  const [triggerModeFilter, setTriggerModeFilter] = useState('');
  const [resultFilter, setResultFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [cycleFilter, setCycleFilter] = useState('');
  const [bizFilter, setBizFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<PatrolRuleRow | null>(null);
  const [ruleForm, setRuleForm] = useState({
    ruleName: '',
    businessType: 'ALL' as 'ALL' | 'JOINT' | 'WHOLE' | 'CENTRALIZED',
    storeId: '',
    cycleType: 'MONTHLY' as 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY' | 'QUARTERLY',
    ruleMode: 'CUSTOM' as 'CUSTOM' | 'VACANT' | 'LEASED' | 'DECORATING' | 'BUTLER_ALL',
    butlerMemberId: '',
    assigneeName: '示范巡检管家',
    checklistText: '智能门锁电量\n水电燃气阀门安全\n卫生洁净度',
    isActive: true,
  });

  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [taskForm, setTaskForm] = useState({
    roomId: '',
    roomAddress: '',
    butlerMemberId: '',
    inspectorName: '示范巡检管家',
    scheduledDate: new Date().toISOString().slice(0, 10),
    remark: '',
  });

  const [completeTarget, setCompleteTarget] = useState<PatrolTaskRow | null>(null);
  const [completeForm, setCompleteForm] = useState({
    status: 'COMPLETED' as 'COMPLETED' | 'ISSUE_FOUND',
    score: 96,
    issueSummary: '',
    remark: '',
  });

  const [changeUserTarget, setChangeUserTarget] = useState<PatrolTaskRow | null>(null);
  const [changeUserForm, setChangeUserForm] = useState({
    butlerMemberId: '',
    inspectorName: '',
    remark: '',
  });

  const [cancelTarget, setCancelTarget] = useState<PatrolTaskRow | null>(null);
  const [cancelForm, setCancelForm] = useState({
    cancelType: 'MANUAL' as 'MANUAL' | 'AUTO',
    remark: '',
  });

  const [detailTask, setDetailTask] = useState<PatrolTaskRow | null>(null);
  const [taskMoreMenu, setTaskMoreMenu] = useState<{ task: PatrolTaskRow; x: number; y: number } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<
    { kind: 'task'; row: PatrolTaskRow } | { kind: 'rule'; row: PatrolRuleRow } | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  const params = new URLSearchParams();
  if (statusFilter) params.set('status', statusFilter);
  if (storeFilter) params.set('storeId', storeFilter);
  if (butlerFilter) params.set('butlerMemberId', butlerFilter);
  if (ruleModeFilter) params.set('ruleMode', ruleModeFilter);
  if (triggerModeFilter) params.set('triggerMode', triggerModeFilter);
  if (resultFilter) params.set('resultStatus', resultFilter);
  if (startDate) params.set('startDate', startDate);
  if (endDate) params.set('endDate', endDate);
  if (keyword.trim()) params.set('keyword', keyword.trim());

  const { data } = useQuery({
    queryKey: [
      'patrol-overview',
      profile?.companyId,
      statusFilter,
      storeFilter,
      butlerFilter,
      ruleModeFilter,
      triggerModeFilter,
      resultFilter,
      startDate,
      endDate,
      keyword,
    ],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<PatrolOverviewData>(`/api/v1/patrol/overview?${params.toString()}`)).data,
  });

  const { data: members } = useQuery({
    queryKey: ['patrol-members', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (await apiRequest<MemberOption[]>('/api/v1/org/members?pageSize=100')).data,
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['patrol-overview'] });
    await queryClient.invalidateQueries({ queryKey: ['work-orders'] });
  };

  const ruleMap = useMemo(() => {
    const m = new Map<string, PatrolRuleRow>();
    for (const r of data?.rules ?? []) m.set(r.id, r);
    return m;
  }, [data?.rules]);

  const filteredTasks = useMemo(() => data?.tasks ?? [], [data?.tasks]);

  const filteredRules = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return (data?.rules ?? []).filter((r) => {
      if (cycleFilter && r.cycleType !== cycleFilter) return false;
      if (bizFilter && r.businessType !== bizFilter) return false;
      if (ruleModeFilter && (r.ruleMode || 'CUSTOM') !== ruleModeFilter) return false;
      if (butlerFilter && r.butlerMemberId !== butlerFilter) return false;
      if (q && !`${r.ruleName} ${r.assigneeName} ${r.butlerName || ''} ${r.storeName || ''}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [data?.rules, cycleFilter, bizFilter, ruleModeFilter, butlerFilter, keyword]);

  const pagedTasks = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredTasks.slice(start, start + pageSize);
  }, [filteredTasks, page, pageSize]);

  const pagedRules = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredRules.slice(start, start + pageSize);
  }, [filteredRules, page, pageSize]);

  const canWrite = hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);
  const canChangeUser = hasPermission(AUTH_CODES.PATROL_HOUSE_CHANGE_USER);

  const openCreateRule = () => {
    setEditingRule(null);
    setModalError(null);
    setRuleForm({
      ruleName: '',
      businessType: 'ALL',
      storeId: '',
      cycleType: 'MONTHLY',
      ruleMode: 'CUSTOM',
      butlerMemberId: '',
      assigneeName: members?.[0]?.displayName || '示范巡检管家',
      checklistText: '智能门锁电量\n水电燃气阀门安全\n卫生洁净度',
      isActive: true,
    });
    setRuleModalOpen(true);
  };

  const openEditRule = (r: PatrolRuleRow) => {
    setEditingRule(r);
    setModalError(null);
    setRuleForm({
      ruleName: r.ruleName,
      businessType: (r.businessType as typeof ruleForm.businessType) || 'ALL',
      storeId: r.storeId || '',
      cycleType: (r.cycleType as typeof ruleForm.cycleType) || 'MONTHLY',
      ruleMode: ((r.ruleMode as typeof ruleForm.ruleMode) || 'CUSTOM'),
      butlerMemberId: r.butlerMemberId || '',
      assigneeName: r.assigneeName,
      checklistText: r.checklistItems.map((c) => c.itemName).join('\n'),
      isActive: r.isActive,
    });
    setRuleModalOpen(true);
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    try {
      const checklistItems = ruleForm.checklistText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((itemName) => ({ itemName, required: true }));
      const pickedMember = members?.find((m) => m.id === ruleForm.butlerMemberId);
      const payload = {
        ruleName: ruleForm.ruleName.trim(),
        businessType: ruleForm.businessType,
        storeId: ruleForm.storeId || null,
        cycleType: ruleForm.cycleType,
        ruleMode: ruleForm.ruleMode,
        butlerMemberId: ruleForm.butlerMemberId || null,
        assigneeName: pickedMember?.displayName || ruleForm.assigneeName.trim() || '示范巡检管家',
        checklistItems,
        isActive: ruleForm.isActive,
      };
      if (editingRule) {
        await apiRequest(`/api/v1/patrol/rules/${editingRule.id}`, {
          method: 'PATCH',
          body: payload,
        });
        setNotice(`已修改巡房计划【${payload.ruleName}】`);
      } else {
        await apiRequest('/api/v1/patrol/rules', {
          method: 'POST',
          body: payload,
        });
        setNotice(`已新增巡房计划【${payload.ruleName}】`);
      }
      setRuleModalOpen(false);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleGenerateFromRule = async (rule: PatrolRuleRow) => {
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ createdCount: number }>(`/api/v1/patrol/rules/${rule.id}/generate`, {
        method: 'POST',
        body: { scheduledDate: new Date().toISOString().slice(0, 10), limit: 5 },
      });
      setNotice(`已依据巡房计划【${rule.ruleName}】派发 ${res.data.createdCount} 条巡房任务`);
      setTab('tasks');
      await refresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    try {
      const chosenRoom = data?.candidateRooms.find((r) => r.id === taskForm.roomId) ?? data?.candidateRooms[0];
      const pickedMember = members?.find((m) => m.id === taskForm.butlerMemberId);
      await apiRequest('/api/v1/patrol/tasks', {
        method: 'POST',
        body: {
          roomId: chosenRoom?.id ?? null,
          housingId: chosenRoom?.housingId ?? null,
          roomAddress: taskForm.roomAddress.trim() || chosenRoom?.label || '示范房间',
          storeId: chosenRoom?.storeId ?? null,
          butlerMemberId: taskForm.butlerMemberId || null,
          triggerMode: 'MANUAL',
          inspectorName: pickedMember?.displayName || taskForm.inspectorName.trim() || '示范巡检管家',
          scheduledDate: taskForm.scheduledDate,
          remark: taskForm.remark || null,
        },
      });
      setNewTaskOpen(false);
      setTaskForm({ ...taskForm, roomAddress: '', remark: '' });
      setNotice('已创建手动巡房任务');
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleCompleteTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completeTarget) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/patrol/tasks/${completeTarget.id}/complete`, {
        method: 'POST',
        body: {
          status: completeForm.status,
          score: Number(completeForm.score),
          checkResults: [
            {
              itemName: '综合巡检评估',
              passed: completeForm.status === 'COMPLETED',
              note: completeForm.issueSummary || '巡检完成',
            },
          ],
          issueSummary: completeForm.issueSummary || null,
          remark: completeForm.remark || null,
        },
      });
      setCompleteTarget(null);
      setNotice(`已完成巡房任务 ${completeTarget.taskNo} 打分与结果登记`);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleChangeUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!changeUserTarget) return;
    setModalError(null);
    const targetMemberId = changeUserForm.butlerMemberId || members?.[0]?.id;
    if (!targetMemberId) {
      setModalError('请选择改派的巡房管家');
      return;
    }
    try {
      const picked = members?.find((m) => m.id === targetMemberId);
      await apiRequest(`/api/v1/patrol/tasks/${changeUserTarget.id}/change-user`, {
        method: 'POST',
        body: {
          butlerMemberId: targetMemberId,
          inspectorName: changeUserForm.inspectorName.trim() || picked?.displayName || undefined,
          remark: changeUserForm.remark.trim() || null,
        },
      });
      setNotice(`已改派巡房任务 ${changeUserTarget.taskNo} 负责人为「${picked?.displayName || '新管家'}」`);
      setChangeUserTarget(null);
      setDetailTask(null);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleCancelTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/patrol/tasks/${cancelTarget.id}/cancel`, {
        method: 'POST',
        body: {
          cancelType: cancelForm.cancelType,
          remark: cancelForm.remark.trim() || null,
        },
      });
      setNotice(`已取消巡房任务 ${cancelTarget.taskNo}`);
      setCancelTarget(null);
      setDetailTask(null);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConvertRepair = async (t: PatrolTaskRow) => {
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ orderNo: string }>(`/api/v1/patrol/tasks/${t.id}/convert-repair`, {
        method: 'POST',
        body: {},
      });
      setNotice(`已一键转出工程维修工单 ${res.data.orderNo}，可在【维修保洁】页面处理`);
      await refresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setModalError(null);
    setDeleting(true);
    try {
      if (deleteTarget.kind === 'task') {
        await apiRequest(`/api/v1/patrol/tasks/${deleteTarget.row.id}`, { method: 'DELETE' });
        setNotice(`已删除巡房任务 ${deleteTarget.row.taskNo}`);
        setDetailTask(null);
      } else {
        await apiRequest(`/api/v1/patrol/rules/${deleteTarget.row.id}`, { method: 'DELETE' });
        setNotice(`已删除巡房计划【${deleteTarget.row.ruleName}】`);
      }
      setDeleteTarget(null);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  const resetFilters = () => {
    setStatusFilter('');
    setStoreFilter('');
    setButlerFilter('');
    setRuleModeFilter('');
    setTriggerModeFilter('');
    setResultFilter('');
    setStartDate('');
    setEndDate('');
    setCycleFilter('');
    setBizFilter('');
    setKeyword('');
    setPage(1);
  };

  const sum = data?.summary;

  return (
    <AppShell>
      <div className="mw-saas-sheet" onClick={() => setTaskMoreMenu(null)}>
        <h1 className="sr-only">巡房管理</h1>

        {/* Header Tabs + Action Toolbar (QFT 1:1 巡房任务 | 巡房计划) */}
        <div className="mw-saas-sheet-toolbar">
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => {
                setTab('tasks');
                setPage(1);
              }}
              className={`relative py-1.5 text-[13.5px] font-medium transition ${
                tab === 'tasks'
                  ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:-bottom-[10px] after:h-[2px] after:bg-[#245ce5]'
                  : 'text-[#526077] hover:text-[#191b2e]'
              }`}
            >
              巡房任务
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('rules');
                setPage(1);
              }}
              className={`relative py-1.5 text-[13.5px] font-medium transition ${
                tab === 'rules'
                  ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:-bottom-[10px] after:h-[2px] after:bg-[#245ce5]'
                  : 'text-[#526077] hover:text-[#191b2e]'
              }`}
            >
              巡房计划
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  setPage(1);
                }}
                placeholder={tab === 'tasks' ? '综合查询：房源编号 / 物业地址 / 巡房人' : '搜索创建人 / 巡房事项'}
                className="mw-input w-60 pl-8"
              />
            </div>
            {canWrite && (
              <button type="button" onClick={openCreateRule} className="mw-btn mw-btn-primary">
                <Plus className="h-3.5 w-3.5" />
                创建计划
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                void apiDownloadFile(`/api/v1/patrol/tasks/export?${params.toString()}`, '巡房任务.xlsx').catch(
                  (err) => setErrorMsg((err as Error).message),
                );
              }}
              className="mw-btn mw-btn-outline"
            >
              <Download className="h-3.5 w-3.5 text-[#245ce5]" />
              导出
            </button>
          </div>
        </div>

        {/* 9-Metric Periodic Stats + Filters */}
        {tab === 'tasks' ? (
          <div className="mw-saas-sheet-filters flex-col items-stretch">
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] tabular-nums">
              {[
                { k: '', l: `全部 ${sum?.totalTasks ?? 0}` },
                {
                  k: 'PENDING',
                  l: `待巡房 ${sum?.waitForTotal ?? sum?.pendingCount ?? 0}（时效内 ${sum?.waitForNormalTotal ?? 0} / 超时 ${sum?.waitForOverTimeTotal ?? 0}）`,
                },
                {
                  k: 'COMPLETED',
                  l: `已巡房 ${sum?.doneTotal ?? sum?.completedCount ?? 0}（时效内 ${sum?.doneNormalTotal ?? 0} / 超时 ${sum?.doneOverTimeTotal ?? 0}）`,
                },
                { k: 'ISSUE_FOUND', l: `异常 ${sum?.issueFoundCount ?? 0}` },
                {
                  k: 'CANCELLED',
                  l: `已取消 ${sum?.cancelTotal ?? 0}（手动 ${sum?.cancelManualTotal ?? 0} / 自动 ${sum?.cancelAutomaticTotal ?? 0}）`,
                },
              ].map((s) => (
                <button
                  key={s.k || 'ALL'}
                  type="button"
                  onClick={() => {
                    setStatusFilter(s.k);
                    setPage(1);
                  }}
                  className={`rounded-full border px-3 py-0.5 transition ${
                    statusFilter === s.k
                      ? 'border-[#245ce5]/45 bg-[#e4eeff] font-semibold text-[#185bb1]'
                      : 'border-[#dce4ec] bg-white text-[#526077]'
                  }`}
                >
                  {s.l}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <MwSelect
                aria-label="店面"
                size="xs"
                value={storeFilter}
                onChange={(e) => {
                  setStoreFilter(e.target.value);
                  setPage(1);
                }}
                className="w-32"
              >
                <option value="">全部店面</option>
                {(data?.stores ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.storeName}
                  </option>
                ))}
              </MwSelect>

              <MwSelect
                aria-label="巡房人"
                size="xs"
                value={butlerFilter}
                onChange={(e) => {
                  setButlerFilter(e.target.value);
                  setPage(1);
                }}
                className="w-32"
              >
                <option value="">全部巡房人</option>
                {(members ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </MwSelect>

              <MwSelect
                aria-label="巡房类型"
                size="xs"
                value={ruleModeFilter}
                onChange={(e) => {
                  setRuleModeFilter(e.target.value);
                  setPage(1);
                }}
                className="w-36"
              >
                <option value="">全部巡房类型</option>
                {Object.entries(PATROL_RULE_MODE_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </MwSelect>

              <MwSelect
                aria-label="取消方式"
                size="xs"
                value={triggerModeFilter}
                onChange={(e) => {
                  setTriggerModeFilter(e.target.value);
                  setPage(1);
                }}
                className="w-24"
              >
                <option value="">全部方式</option>
                <option value="MANUAL">手动</option>
                <option value="RULE">自动</option>
              </MwSelect>

              <MwSelect
                aria-label="巡房结果"
                size="xs"
                value={resultFilter}
                onChange={(e) => {
                  setResultFilter(e.target.value);
                  setPage(1);
                }}
                className="w-28"
              >
                <option value="">全部结果</option>
                {Object.entries(PATROL_RESULT_STATUS_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </MwSelect>

              <input
                type="date"
                aria-label="开始日期"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  setPage(1);
                }}
                className="mw-input w-32 font-mono"
              />
              <span className="text-[#8b8fa3]">至</span>
              <input
                type="date"
                aria-label="结束日期"
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  setPage(1);
                }}
                className="mw-input w-32 font-mono"
              />

              <button type="button" onClick={resetFilters} className="mw-btn mw-btn-outline">
                <RotateCcw className="h-3 w-3" /> 重置
              </button>
            </div>
          </div>
        ) : (
          <div className="mw-saas-sheet-filters justify-start">
            <MwSelect
              aria-label="计划周期"
              size="xs"
              value={cycleFilter}
              onChange={(e) => {
                setCycleFilter(e.target.value);
                setPage(1);
              }}
              className="w-32"
            >
              <option value="">全部周期</option>
              <option value="WEEKLY">每周计划</option>
              <option value="BIWEEKLY">每两周计划</option>
              <option value="MONTHLY">月度计划</option>
              <option value="QUARTERLY">季度计划</option>
            </MwSelect>

            <MwSelect
              aria-label="业务类型"
              size="xs"
              value={bizFilter}
              onChange={(e) => {
                setBizFilter(e.target.value);
                setPage(1);
              }}
              className="w-32"
            >
              <option value="">全部业务类型</option>
              <option value="JOINT">合租</option>
              <option value="WHOLE">整租</option>
              <option value="CENTRALIZED">集中</option>
            </MwSelect>

            <MwSelect
              aria-label="巡房类型"
              size="xs"
              value={ruleModeFilter}
              onChange={(e) => {
                setRuleModeFilter(e.target.value);
                setPage(1);
              }}
              className="w-36"
            >
              <option value="">全部巡房类型</option>
              {Object.entries(PATROL_RULE_MODE_LABELS).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </MwSelect>

            <MwSelect
              aria-label="计划巡房人"
              size="xs"
              value={butlerFilter}
              onChange={(e) => {
                setButlerFilter(e.target.value);
                setPage(1);
              }}
              className="w-32"
            >
              <option value="">全部巡房人</option>
              {(members ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                </option>
              ))}
            </MwSelect>

            <button type="button" onClick={resetFilters} className="mw-btn mw-btn-outline">
              <RotateCcw className="h-3 w-3" /> 重置
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="mx-4 mt-2.5 rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">
            {errorMsg}
          </div>
        )}
        {notice && (
          <div className="mx-4 mt-2.5 rounded-[8px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
            {notice}
          </div>
        )}

        {tab === 'tasks' ? (
          <>
            <div className="mw-saas-sheet-body">
              <table className="mw-qft-table">
                <thead>
                  <tr>
                    <th>巡房状态</th>
                    <th>房源编号</th>
                    <th>店面</th>
                    <th>物业地址</th>
                    <th>巡房计划</th>
                    <th>巡房人</th>
                    <th>计划 / 实际巡房时间</th>
                    <th>巡房结果</th>
                    <th>维修状态</th>
                    <th className="mw-qft-sticky-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedTasks.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-4 py-12 text-center text-[#8b8fa3]">
                        暂无巡房任务数据
                      </td>
                    </tr>
                  ) : (
                    pagedTasks.map((t) => {
                      const badge = PATROL_TASK_STATUS_BADGES[t.status] || PATROL_TASK_STATUS_BADGES.PENDING;
                      const rule = t.ruleId ? ruleMap.get(t.ruleId) : undefined;
                      const resultLabel = t.resultStatus
                        ? PATROL_RESULT_STATUS_LABELS[t.resultStatus] || t.resultStatus
                        : '待巡检';
                      const triggerLabel = t.triggerMode
                        ? PATROL_TRIGGER_MODE_LABELS[t.triggerMode] || t.triggerMode
                        : '手动派单';
                      return (
                        <tr key={t.id}>
                          <td className="whitespace-nowrap">
                            <span className={badge.className}>{badge.label}</span>
                            {t.isOvertime && (
                              <span className="ml-1 rounded bg-[#fff1f0] px-1.5 py-0.5 text-[10px] font-medium text-[#a43e42]">
                                逾期
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap font-mono font-semibold text-[#245ce5]">
                            <button type="button" onClick={() => setDetailTask(t)} className="hover:underline">
                              {t.taskNo}
                            </button>
                          </td>
                          <td className="whitespace-nowrap text-[#4f5368]">{t.storeName || '全部门店'}</td>
                          <td className="max-w-[200px] truncate font-medium text-[#191b2e]" title={t.roomAddress}>
                            {t.roomAddress}
                          </td>
                          <td className="whitespace-nowrap text-[#526077]">
                            <div>{rule?.ruleName || '临时单次巡检'}</div>
                            <div className="text-[11px] text-[#8b8fa3]">{triggerLabel}</div>
                          </td>
                          <td className="whitespace-nowrap text-[#4f5368]">
                            <div className="font-medium text-[#191b2e]">{t.inspectorName}</div>
                            {t.butlerName && <div className="text-[11px] text-[#8b8fa3]">管家：{t.butlerName}</div>}
                          </td>
                          <td className="whitespace-nowrap font-mono text-[#647189] tabular-nums">
                            <div>计划：{t.scheduledDate}</div>
                            {t.completedAt && (
                              <div className="text-[11px] text-[#216c54]">实巡：{t.completedAt.slice(0, 10)}</div>
                            )}
                          </td>
                          <td className="max-w-[200px] truncate text-[#4f5368]" title={t.issueSummary || t.remark || ''}>
                            <span className="font-mono font-semibold text-[#191b2e] tabular-nums">{t.score}分</span> ·{' '}
                            <span>{resultLabel}</span>
                            {t.issueSummary ? ` · ${t.issueSummary}` : ''}
                          </td>
                          <td className="whitespace-nowrap">
                            {t.convertedWorkOrderId ? (
                              <span className="inline-flex items-center gap-1 rounded bg-[#edf8f2] px-1.5 py-0.5 text-[11px] text-[#216c54]">
                                <CheckCircle2 className="h-3 w-3" /> 已转维修
                              </span>
                            ) : t.status === 'ISSUE_FOUND' ? (
                              <span className="text-[11px] text-[#a43e42]">待转报修</span>
                            ) : (
                              <span className="text-[#8b8fa3]">无需维修</span>
                            )}
                          </td>
                          <td className="mw-qft-sticky-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button type="button" onClick={() => setDetailTask(t)} className="mw-qft-btn-view">
                                查看
                              </button>
                              {t.status === 'PENDING' && canWrite && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setModalError(null);
                                    setCompleteForm({ status: 'COMPLETED', score: 96, issueSummary: '', remark: '' });
                                    setCompleteTarget(t);
                                  }}
                                  className="mw-qft-btn-more"
                                >
                                  巡检打分
                                </button>
                              )}
                              {t.status === 'ISSUE_FOUND' &&
                                !t.convertedWorkOrderId &&
                                hasPermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE) && (
                                  <button
                                    type="button"
                                    onClick={() => void handleConvertRepair(t)}
                                    className="mw-qft-btn-more"
                                  >
                                    <Wrench className="h-3 w-3" /> 转报修
                                  </button>
                                )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  setTaskMoreMenu({
                                    task: t,
                                    x: Math.min(rect.right - 132, window.innerWidth - 144),
                                    y: Math.min(rect.bottom + 6, window.innerHeight - 150),
                                  });
                                }}
                                className="mw-qft-btn-more"
                              >
                                更多
                                <ChevronDown className="h-3 w-3" />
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
            <QftPagination
              page={page}
              pageSize={pageSize}
              total={filteredTasks.length}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
              leftSummary={
                <span className="tabular-nums">
                  共 {filteredTasks.length} 条任务（已转维修 {sum?.convertedRepairCount ?? 0} 条）
                </span>
              }
            />
          </>
        ) : (
          <>
            <div className="mw-saas-sheet-body">
              <table className="mw-qft-table">
                <thead>
                  <tr>
                    <th>计划类型</th>
                    <th>计划巡房日期</th>
                    <th>巡房类型</th>
                    <th>计划巡房人</th>
                    <th>店面</th>
                    <th>巡房事项</th>
                    <th>状态</th>
                    <th>创建时间</th>
                    <th className="mw-qft-sticky-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedRules.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-12 text-center text-[#8b8fa3]">
                        暂无巡房计划
                      </td>
                    </tr>
                  ) : (
                    pagedRules.map((r) => (
                      <tr key={r.id}>
                        <td className="font-medium text-[#191b2e]">{r.ruleName}</td>
                        <td className="whitespace-nowrap text-[#4f5368]">
                          {PATROL_CYCLE_LABELS[r.cycleType] || r.cycleType}
                        </td>
                        <td className="whitespace-nowrap text-[#4f5368]">
                          {PATROL_RULE_MODE_LABELS[r.ruleMode || 'CUSTOM'] || r.ruleMode || '自定义'} ·{' '}
                          {r.businessType === 'ALL' ? '全部业态' : BUSINESS_TYPE_LABELS[r.businessType] || r.businessType}
                        </td>
                        <td className="whitespace-nowrap">
                          <div className="text-[#191b2e]">{r.assigneeName}</div>
                          {r.butlerName && <div className="text-[11px] text-[#8b8fa3]">管家：{r.butlerName}</div>}
                        </td>
                        <td className="whitespace-nowrap text-[#647189]">{r.storeName || '全部门店'}</td>
                        <td className="max-w-[220px] truncate text-[#526077]">
                          {r.checklistItems.map((c) => c.itemName).join('、') || '常规巡检'}
                        </td>
                        <td className="whitespace-nowrap">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${
                              r.isActive
                                ? 'border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]'
                                : 'border-[#dce4ec] bg-[#f3f6fa] text-[#647189]'
                            }`}
                          >
                            {r.isActive ? '启用中' : '已停用'}
                          </span>
                        </td>
                        <td className="whitespace-nowrap font-mono text-[#647189] tabular-nums">
                          {r.createdAt ? r.createdAt.slice(0, 10) : '—'}
                        </td>
                        <td className="mw-qft-sticky-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {canWrite && (
                              <button
                                type="button"
                                onClick={() => void handleGenerateFromRule(r)}
                                className="mw-qft-btn-more"
                              >
                                <ClipboardCheck className="h-3 w-3" /> 派发任务
                              </button>
                            )}
                            {canWrite && (
                              <button type="button" onClick={() => openEditRule(r)} className="mw-qft-btn-view">
                                <Edit3 className="h-3 w-3" /> 编辑
                              </button>
                            )}
                            {canWrite && (
                              <button
                                type="button"
                                onClick={() => {
                                  setModalError(null);
                                  setDeleteTarget({ kind: 'rule', row: r });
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
            <QftPagination
              page={page}
              pageSize={pageSize}
              total={filteredRules.length}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
            />
          </>
        )}

        {/* Row More Actions Popover */}
        {taskMoreMenu && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ left: taskMoreMenu.x, top: taskMoreMenu.y }}
            className="mw-popover fixed z-50 w-36 p-1.5 text-[12px]"
          >
            {taskMoreMenu.task.status === 'PENDING' && canChangeUser && (
              <button
                type="button"
                onClick={() => {
                  const t = taskMoreMenu.task;
                  setTaskMoreMenu(null);
                  setModalError(null);
                  setChangeUserForm({
                    butlerMemberId: t.butlerMemberId || members?.[0]?.id || '',
                    inspectorName: t.inspectorName,
                    remark: '',
                  });
                  setChangeUserTarget(t);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
              >
                <UserCheck className="h-3.5 w-3.5 text-[#245ce5]" />
                指派巡房人
              </button>
            )}
            {taskMoreMenu.task.status === 'PENDING' && canWrite && (
              <button
                type="button"
                onClick={() => {
                  const t = taskMoreMenu.task;
                  setTaskMoreMenu(null);
                  setModalError(null);
                  setCancelForm({ cancelType: 'MANUAL', remark: '' });
                  setCancelTarget(t);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#9a5b10] hover:bg-[#fef7ec]"
              >
                <XCircle className="h-3.5 w-3.5" />
                取消任务
              </button>
            )}
            {canWrite && (
              <button
                type="button"
                onClick={() => {
                  const t = taskMoreMenu.task;
                  setTaskMoreMenu(null);
                  setModalError(null);
                  setDeleteTarget({ kind: 'task', row: t });
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除
              </button>
            )}
          </div>
        )}

        {/* Create / Edit Rule Modal */}
        {ruleModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleSaveRule(e)}
              className="w-full max-w-lg space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
            >
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">
                {editingRule ? `编辑巡房计划 · ${editingRule.ruleName}` : '创建巡房计划'}
              </h3>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <input
                required
                placeholder="计划名称（如 张江合租月度安全巡房）"
                value={ruleForm.ruleName}
                onChange={(e) => setRuleForm({ ...ruleForm, ruleName: e.target.value })}
                className="mw-input w-full"
              />
              <div className="grid grid-cols-2 gap-2">
                <MwSelect
                  size="sm"
                  value={ruleForm.ruleMode}
                  onChange={(e) => setRuleForm({ ...ruleForm, ruleMode: e.target.value as typeof ruleForm.ruleMode })}
                  className="w-full"
                >
                  <option value="CUSTOM">自定义房源</option>
                  <option value="VACANT">空置房源</option>
                  <option value="LEASED">已租房源</option>
                  <option value="DECORATING">装修中房源</option>
                  <option value="BUTLER_ALL">管家全部房源</option>
                </MwSelect>
                <MwSelect
                  size="sm"
                  value={ruleForm.cycleType}
                  onChange={(e) => setRuleForm({ ...ruleForm, cycleType: e.target.value as typeof ruleForm.cycleType })}
                  className="w-full"
                >
                  <option value="WEEKLY">每周巡检</option>
                  <option value="BIWEEKLY">双周巡检</option>
                  <option value="MONTHLY">月度巡检</option>
                  <option value="QUARTERLY">季度巡检</option>
                </MwSelect>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <MwSelect
                  size="sm"
                  value={ruleForm.businessType}
                  onChange={(e) =>
                    setRuleForm({ ...ruleForm, businessType: e.target.value as typeof ruleForm.businessType })
                  }
                  className="w-full"
                >
                  <option value="ALL">全部业态</option>
                  <option value="JOINT">合租</option>
                  <option value="WHOLE">整租</option>
                  <option value="CENTRALIZED">集中</option>
                </MwSelect>
                <MwSelect
                  size="sm"
                  value={ruleForm.storeId}
                  onChange={(e) => setRuleForm({ ...ruleForm, storeId: e.target.value })}
                  className="w-full"
                >
                  <option value="">全部门店</option>
                  {(data?.stores ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.storeName}
                    </option>
                  ))}
                </MwSelect>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <MwSelect
                  size="sm"
                  value={ruleForm.butlerMemberId}
                  onChange={(e) => {
                    const m = members?.find((item) => item.id === e.target.value);
                    setRuleForm({
                      ...ruleForm,
                      butlerMemberId: e.target.value,
                      assigneeName: m ? m.displayName : ruleForm.assigneeName,
                    });
                  }}
                  className="w-full"
                >
                  <option value="">关联负责管家（可选）</option>
                  {(members ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName} {m.positionName ? `(${m.positionName})` : ''}
                    </option>
                  ))}
                </MwSelect>
                <input
                  required
                  placeholder="计划巡房人"
                  value={ruleForm.assigneeName}
                  onChange={(e) => setRuleForm({ ...ruleForm, assigneeName: e.target.value })}
                  className="mw-input w-full"
                />
              </div>
              <textarea
                rows={3}
                placeholder="巡房检查事项，每行一项"
                value={ruleForm.checklistText}
                onChange={(e) => setRuleForm({ ...ruleForm, checklistText: e.target.value })}
                className="w-full rounded-[8px] border border-[#dce4ec] p-2.5 focus:border-[#245ce5] focus:outline-none"
              />
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setRuleModalOpen(false)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  保存计划
                </button>
              </div>
            </form>
          </div>
        )}

        {/* New Task Modal */}
        {newTaskOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleCreateTask(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
            >
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">新建临时巡房任务</h3>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <MwSelect
                size="sm"
                value={taskForm.roomId || data?.candidateRooms[0]?.id || ''}
                onChange={(e) => setTaskForm({ ...taskForm, roomId: e.target.value })}
                className="w-full"
              >
                {(data?.candidateRooms ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </MwSelect>
              <div className="grid grid-cols-2 gap-2">
                <MwSelect
                  size="sm"
                  value={taskForm.butlerMemberId}
                  onChange={(e) => {
                    const m = members?.find((item) => item.id === e.target.value);
                    setTaskForm({
                      ...taskForm,
                      butlerMemberId: e.target.value,
                      inspectorName: m ? m.displayName : taskForm.inspectorName,
                    });
                  }}
                  className="w-full"
                >
                  <option value="">自动继承房间管家</option>
                  {(members ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </MwSelect>
                <input
                  required
                  placeholder="巡房人"
                  value={taskForm.inspectorName}
                  onChange={(e) => setTaskForm({ ...taskForm, inspectorName: e.target.value })}
                  className="mw-input w-full"
                />
              </div>
              <input
                type="date"
                required
                value={taskForm.scheduledDate}
                onChange={(e) => setTaskForm({ ...taskForm, scheduledDate: e.target.value })}
                className="mw-input w-full font-mono"
              />
              <input
                placeholder="巡检重点备注（选填）"
                value={taskForm.remark}
                onChange={(e) => setTaskForm({ ...taskForm, remark: e.target.value })}
                className="mw-input w-full"
              />
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setNewTaskOpen(false)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  提交派单
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Complete Task Modal */}
        {completeTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleCompleteTask(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
            >
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-[#245ce5]" />
                <h3 className="text-[15.5px] font-semibold text-[#191b2e]">录入巡检结果 — {completeTarget.taskNo}</h3>
              </div>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <MwSelect
                  size="sm"
                  value={completeForm.status}
                  onChange={(e) =>
                    setCompleteForm({ ...completeForm, status: e.target.value as typeof completeForm.status })
                  }
                  className="w-full"
                >
                  <option value="COMPLETED">巡检合格</option>
                  <option value="ISSUE_FOUND">发现隐患(需转修)</option>
                </MwSelect>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={completeForm.score}
                  onChange={(e) => setCompleteForm({ ...completeForm, score: Number(e.target.value) })}
                  placeholder="评分 0-100"
                  className="mw-input w-full font-mono"
                />
              </div>
              <textarea
                rows={3}
                placeholder="隐患描述 / 现场检查说明"
                value={completeForm.issueSummary}
                onChange={(e) => setCompleteForm({ ...completeForm, issueSummary: e.target.value })}
                className="w-full rounded-[8px] border border-[#dce4ec] p-2.5 focus:border-[#245ce5] focus:outline-none"
              />
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setCompleteTarget(null)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  提交结果
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Change User Modal */}
        {changeUserTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleChangeUser(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
            >
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">改派巡房人 — {changeUserTarget.taskNo}</h3>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <MwSelect
                size="sm"
                value={changeUserForm.butlerMemberId}
                onChange={(e) => {
                  const m = members?.find((item) => item.id === e.target.value);
                  setChangeUserForm({
                    ...changeUserForm,
                    butlerMemberId: e.target.value,
                    inspectorName: m ? m.displayName : changeUserForm.inspectorName,
                  });
                }}
                className="w-full"
              >
                <option value="">请选择改派巡房管家 *</option>
                {(members ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} {m.positionName ? `(${m.positionName})` : ''}
                  </option>
                ))}
              </MwSelect>
              <input
                placeholder="巡房人显示姓名（留空取所选管家姓名）"
                value={changeUserForm.inspectorName}
                onChange={(e) => setChangeUserForm({ ...changeUserForm, inspectorName: e.target.value })}
                className="mw-input w-full"
              />
              <input
                placeholder="改派原因说明（选填）"
                value={changeUserForm.remark}
                onChange={(e) => setChangeUserForm({ ...changeUserForm, remark: e.target.value })}
                className="mw-input w-full"
              />
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setChangeUserTarget(null)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  确认改派
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Cancel Task Modal */}
        {cancelTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleCancelTask(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
            >
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">取消巡房任务 — {cancelTarget.taskNo}</h3>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <MwSelect
                size="sm"
                value={cancelForm.cancelType}
                onChange={(e) => setCancelForm({ ...cancelForm, cancelType: e.target.value as 'MANUAL' | 'AUTO' })}
                className="w-full"
              >
                <option value="MANUAL">人工取消（计划调整）</option>
                <option value="AUTO">自动取消（租约或房态变动）</option>
              </MwSelect>
              <textarea
                rows={2}
                placeholder="取消原因备注（选填）"
                value={cancelForm.remark}
                onChange={(e) => setCancelForm({ ...cancelForm, remark: e.target.value })}
                className="w-full rounded-[8px] border border-[#dce4ec] p-2.5 focus:border-[#245ce5] focus:outline-none"
              />
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setCancelTarget(null)} className="mw-btn mw-btn-outline">
                  返回
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  确认取消任务
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Task Detail Modal */}
        <QftDetailModal
          open={Boolean(detailTask)}
          title={`巡房任务详情 · ${detailTask?.taskNo || ''}`}
          subtitle={`${detailTask?.roomAddress || ''}${detailTask?.storeName ? ` · ${detailTask.storeName}` : ''}`}
          badges={
            detailTask
              ? [
                  {
                    label: (PATROL_TASK_STATUS_BADGES[detailTask.status] || PATROL_TASK_STATUS_BADGES.PENDING).label,
                    className: (PATROL_TASK_STATUS_BADGES[detailTask.status] || PATROL_TASK_STATUS_BADGES.PENDING)
                      .className,
                  },
                  {
                    label:
                      PATROL_TRIGGER_MODE_LABELS[detailTask.triggerMode || 'MANUAL'] ||
                      detailTask.triggerMode ||
                      '手动派单',
                    className:
                      'rounded-full border border-[#bfd6ff] bg-[#e4eeff] px-2.5 py-0.5 text-[11px] font-medium text-[#185bb1]',
                  },
                ]
              : []
          }
          headerActions={
            detailTask && (
              <>
                {detailTask.status === 'PENDING' && canChangeUser && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setChangeUserForm({
                        butlerMemberId: detailTask.butlerMemberId || members?.[0]?.id || '',
                        inspectorName: detailTask.inspectorName,
                        remark: '',
                      });
                      setChangeUserTarget(detailTask);
                    }}
                    className="mw-btn mw-btn-outline"
                  >
                    改派巡房人
                  </button>
                )}
                {detailTask.status === 'PENDING' && canWrite && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setCancelForm({ cancelType: 'MANUAL', remark: '' });
                      setCancelTarget(detailTask);
                    }}
                    className="mw-btn mw-btn-outline"
                  >
                    取消巡房
                  </button>
                )}
                {detailTask.status === 'PENDING' && canWrite && (
                  <button
                    type="button"
                    onClick={() => {
                      const t = detailTask;
                      setDetailTask(null);
                      setCompleteForm({ status: 'COMPLETED', score: 96, issueSummary: '', remark: '' });
                      setCompleteTarget(t);
                    }}
                    className="mw-btn mw-btn-primary"
                  >
                    巡检打分
                  </button>
                )}
              </>
            )
          }
          onClose={() => setDetailTask(null)}
        >
          {detailTask && (
            <div className="space-y-4 text-[12.5px]">
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4">
                <div>
                  <span className="text-[#647189]">任务编号：</span>
                  <strong className="font-mono text-[#191b2e]">{detailTask.taskNo}</strong>
                </div>
                <div>
                  <span className="text-[#647189]">巡房结果：</span>
                  <span className="text-[#191b2e]">
                    {PATROL_RESULT_STATUS_LABELS[detailTask.resultStatus || 'NOT_STARTED'] || detailTask.resultStatus}
                  </span>
                </div>
                <div>
                  <span className="text-[#647189]">巡房管家：</span>
                  <span className="text-[#191b2e]">{detailTask.butlerName || '未绑定'}</span>
                </div>
                <div>
                  <span className="text-[#647189]">执行巡房人：</span>
                  <span className="text-[#191b2e]">{detailTask.inspectorName}</span>
                </div>
                <div>
                  <span className="text-[#647189]">计划巡房日期：</span>
                  <span className="font-mono text-[#191b2e]">{detailTask.scheduledDate}</span>
                </div>
                <div>
                  <span className="text-[#647189]">实际完成时间：</span>
                  <span className="font-mono text-[#191b2e]">
                    {detailTask.completedAt ? detailTask.completedAt.slice(0, 16).replace('T', ' ') : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-[#647189]">巡检得分：</span>
                  <strong className="font-mono text-[#185bb1] tabular-nums">{detailTask.score} 分</strong>
                </div>
                <div>
                  <span className="text-[#647189]">转维修工单：</span>
                  <span className="font-mono text-[#216c54]">
                    {detailTask.convertedWorkOrderId ? `已关联 (${detailTask.convertedWorkOrderId})` : '未转单'}
                  </span>
                </div>
                <div className="col-span-2">
                  <span className="text-[#647189]">隐患汇总 / 备注：</span>
                  <div className="mt-1 rounded border border-[#e2e8f0] bg-white p-2.5 text-[#334155]">
                    {[detailTask.issueSummary, detailTask.remark].filter(Boolean).join(' · ') || '—'}
                  </div>
                </div>
              </div>

              {detailTask.checkResults && detailTask.checkResults.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-[#e2e8f0]">
                  <table className="mw-qft-table">
                    <thead>
                      <tr>
                        <th>检查事项</th>
                        <th>结果</th>
                        <th>现场备注</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detailTask.checkResults.map((c, idx) => (
                        <tr key={idx}>
                          <td className="font-medium text-[#191b2e]">{c.itemName}</td>
                          <td>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                c.passed ? 'bg-[#edf8f2] text-[#216c54]' : 'bg-[#fff6f5] text-[#a43e42]'
                              }`}
                            >
                              {c.passed ? '合格' : '异常'}
                            </span>
                          </td>
                          <td className="text-[#526077]">{c.note || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </QftDetailModal>

        <MwConfirmDialog
          open={Boolean(deleteTarget)}
          title={deleteTarget?.kind === 'task' ? '确认删除巡房任务' : '确认删除巡房计划'}
          description={
            deleteTarget?.kind === 'task'
              ? `确认删除巡房任务「${deleteTarget.row.taskNo}」吗？`
              : `确认删除巡房计划「${deleteTarget?.row.ruleName || ''}」吗？`
          }
          confirmText="确认删除"
          loading={deleting}
          error={modalError}
          onConfirm={handleConfirmDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      </div>
    </AppShell>
  );
}
