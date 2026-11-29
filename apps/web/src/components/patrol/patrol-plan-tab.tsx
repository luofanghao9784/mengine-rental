'use client';

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AUTH_CODES } from '@mengine/contracts';
import { useAuth } from '@/components/auth-provider';
import { QftPagination } from '@/components/qft-pagination';
import { apiRequest } from '@/lib/api';
import { PATROL_RULE_MODE_LABELS } from '@/lib/labels';
import { PatrolCreatePlanModal } from './patrol-create-plan-modal';
import { PatrolItemsDialog } from './patrol-items-dialog';
import {
  PATROL_PLAN_BUSINESS_TYPE_OPTIONS,
  PATROL_PLAN_COLUMNS,
  PATROL_PLAN_PATROL_TYPE_OPTIONS,
  PATROL_PLAN_TYPE_LABELS,
  PATROL_PLAN_TYPE_OPTIONS,
  PATROL_REMIND_LABELS,
  type PatrolOverviewData,
  type PatrolRuleRow,
} from './patrol-types';

const BUSINESS_TYPE_VALUES: Record<(typeof PATROL_PLAN_BUSINESS_TYPE_OPTIONS)[number], 'CENTRALIZED' | 'JOINT' | 'WHOLE'> = {
  集中: 'CENTRALIZED',
  整租: 'WHOLE',
  合租: 'JOINT',
};

/** 计划起止日期。旧规则没有这一段，显示 `-`，不拿周期顶替日期列。 */
export function formatPlanDateRange(rule: Pick<PatrolRuleRow, 'planStartDate' | 'planEndDate'>): string {
  if (rule.planStartDate && rule.planEndDate) {
    return rule.planStartDate === rule.planEndDate
      ? rule.planStartDate
      : `${rule.planStartDate} 至 ${rule.planEndDate}`;
  }
  if (rule.planStartDate) return `${rule.planStartDate} 起`;
  if (rule.planEndDate) return `至 ${rule.planEndDate}`;
  return '-';
}

/** 计划 tab 的巡房类型列，按全房通采集原文。 */
export function patrolRuleTypeLabel(rule: Pick<PatrolRuleRow, 'planMode' | 'ruleMode'>): string {
  if (rule.planMode === 'BY_BUTLER') return '管家全部房源';
  const mode = rule.ruleMode || 'CUSTOM';
  return PATROL_RULE_MODE_LABELS[mode] || mode;
}

function remindLabel(value?: string | null): string {
  if (!value) return '-';
  return PATROL_REMIND_LABELS[value] || value;
}

function formatCreatedAt(value?: string): string {
  if (!value) return '-';
  return value.replace('T', ' ').slice(0, 16);
}

export function PatrolPlanTab() {
  const { profile, hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState('');
  const [planType, setPlanType] = useState('');
  const [patrolType, setPatrolType] = useState('');
  const [businessType, setBusinessType] = useState('');
  const [createdStart, setCreatedStart] = useState('');
  const [createdEnd, setCreatedEnd] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [itemsOpen, setItemsOpen] = useState(false);
  const [editing, setEditing] = useState<PatrolRuleRow | null>(null);
  const [ruleName, setRuleName] = useState('');

  const { data } = useQuery({
    queryKey: ['patrol-overview', profile?.companyId, 'plans'],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<PatrolOverviewData>('/api/v1/patrol/overview')).data,
  });

  const roomCountByRule = useMemo(() => {
    const rooms = new Map<string, Set<string>>();
    for (const task of data?.tasks ?? []) {
      if (!task.ruleId) continue;
      const key = task.roomId ?? task.id;
      const set = rooms.get(task.ruleId) ?? new Set<string>();
      set.add(key);
      rooms.set(task.ruleId, set);
    }
    return new Map([...rooms.entries()].map(([ruleId, set]) => [ruleId, set.size]));
  }, [data?.tasks]);

  const rows = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return (data?.rules ?? []).filter((rule) => {
      if (planType && rule.planMode !== planType) return false;
      if (patrolType && patrolRuleTypeLabel(rule) !== patrolType) return false;
      if (businessType && rule.businessType !== businessType) return false;
      if (createdStart && (!rule.createdAt || rule.createdAt.slice(0, 10) < createdStart)) return false;
      if (createdEnd && (!rule.createdAt || rule.createdAt.slice(0, 10) > createdEnd)) return false;
      if (!q) return true;
      return `${rule.ruleName} ${rule.assigneeName} ${rule.butlerName ?? ''} ${rule.storeName ?? ''}`.toLowerCase().includes(q);
    });
  }, [data?.rules, keyword, planType, patrolType, businessType, createdStart, createdEnd]);

  const paged = rows.slice((page - 1) * pageSize, page * pageSize);
  const canOperatePlan = hasPermission('lease:patrol:operate');
  const canWrite = hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['patrol-overview'] });
  };

  const reset = () => {
    setKeyword('');
    setPlanType('');
    setPatrolType('');
    setBusinessType('');
    setCreatedStart('');
    setCreatedEnd('');
    setMoreOpen(false);
    setPage(1);
  };

  const generate = async (rule: PatrolRuleRow) => {
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ createdCount: number }>(`/api/v1/patrol/rules/${rule.id}/generate`, {
        method: 'POST',
        body: { scheduledDate: new Date().toISOString().slice(0, 10), limit: 5 },
      });
      setNotice(`已依据巡房计划【${rule.ruleName}】派发 ${res.data.createdCount} 条巡房任务`);
      await refresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const saveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    try {
      await apiRequest(`/api/v1/patrol/rules/${editing.id}`, {
        method: 'PATCH',
        body: {
          ruleName: ruleName.trim(),
          businessType: editing.businessType,
          storeId: editing.storeId,
          cycleType: editing.cycleType,
          ruleMode: editing.ruleMode || 'CUSTOM',
          butlerMemberId: editing.butlerMemberId,
          checklistItems: editing.checklistItems,
          assigneeName: editing.assigneeName,
          isActive: editing.isActive,
        },
      });
      setEditing(null);
      setNotice(`已修改巡房计划【${ruleName.trim()}】`);
      await refresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const remove = async (rule: PatrolRuleRow) => {
    try {
      await apiRequest(`/api/v1/patrol/rules/${rule.id}`, { method: 'DELETE' });
      setNotice(`已删除巡房计划【${rule.ruleName}】`);
      await refresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  return (
    <div data-testid="patrol-plan-panel">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <button type="button" className="mw-btn mw-btn-outline" data-testid="patrol-plan-default-view" onClick={reset}>
          默认视图
        </button>
        {canOperatePlan ? (
          <button type="button" className="mw-btn mw-btn-primary" data-testid="patrol-plan-create" onClick={() => setCreateOpen(true)}>
            创建计划
          </button>
        ) : null}
        <button type="button" className="mw-btn mw-btn-outline" data-testid="patrol-plan-items" onClick={() => setItemsOpen(true)}>
          巡房事项
        </button>
        {canOperatePlan ? (
          <button
            type="button"
            className="mw-btn mw-btn-outline"
            data-testid="patrol-plan-delete"
            onClick={() => setNotice('删除计划批量操作待采集，未执行删除')}
          >
            删除计划
          </button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 px-4 py-2">
        <select className="mw-input" aria-label="巡房类型" value={patrolType} onChange={(event) => { setPatrolType(event.target.value); setPage(1); }}>
          <option value="">巡房类型</option>
          {PATROL_PLAN_PATROL_TYPE_OPTIONS.map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>
        <select className="mw-input" aria-label="计划类型" value={planType} onChange={(event) => { setPlanType(event.target.value); setPage(1); }}>
          <option value="">计划类型</option>
          {PATROL_PLAN_TYPE_OPTIONS.map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>
        <select className="mw-input" aria-label="业务类型" value={businessType} onChange={(event) => { setBusinessType(event.target.value); setPage(1); }}>
          <option value="">业务类型</option>
          {PATROL_PLAN_BUSINESS_TYPE_OPTIONS.map((option) => (
            <option key={option} value={BUSINESS_TYPE_VALUES[option]}>{option}</option>
          ))}
        </select>
        <input
          className="mw-input w-60"
          aria-label="搜索"
          placeholder="搜索创建人/巡房"
          value={keyword}
          onChange={(event) => {
            setKeyword(event.target.value);
            setPage(1);
          }}
        />
        <button type="button" className="mw-btn mw-btn-outline" onClick={() => setPage(1)}>搜索</button>
        <button type="button" className="mw-btn mw-btn-outline" onClick={() => setMoreOpen((open) => !open)}>更多筛选</button>
        <button type="button" className="mw-btn mw-btn-outline" onClick={reset}>重置</button>
      </div>

      {moreOpen ? (
        <div className="mx-4 mb-2 flex flex-col gap-2 border border-[#e6ebf2] bg-white p-3" data-testid="patrol-plan-more-filters">
          <div className="text-[13px] font-semibold text-[#191b2e]">筛选</div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
              巡房类型
              <select className="mw-input" aria-label="更多筛选巡房类型" value={patrolType} onChange={(event) => { setPatrolType(event.target.value); setPage(1); }}>
                <option value="">请选择</option>
                {PATROL_PLAN_PATROL_TYPE_OPTIONS.map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
              计划类型
              <select className="mw-input" aria-label="更多筛选计划类型" value={planType} onChange={(event) => { setPlanType(event.target.value); setPage(1); }}>
                <option value="">请选择</option>
                {PATROL_PLAN_TYPE_OPTIONS.map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
              业务类型
              <select className="mw-input" aria-label="更多筛选业务类型" value={businessType} onChange={(event) => { setBusinessType(event.target.value); setPage(1); }}>
                <option value="">请选择</option>
                {PATROL_PLAN_BUSINESS_TYPE_OPTIONS.map((option) => (
                  <option key={option} value={BUSINESS_TYPE_VALUES[option]}>{option}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
              计划创建时间
              <span className="flex items-center gap-1">
                <input className="mw-input" type="date" aria-label="计划创建时间起" value={createdStart} onChange={(event) => { setCreatedStart(event.target.value); setPage(1); }} />
                至
                <input className="mw-input" type="date" aria-label="计划创建时间止" value={createdEnd} onChange={(event) => { setCreatedEnd(event.target.value); setPage(1); }} />
              </span>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="mw-btn mw-btn-outline" onClick={() => { setMoreOpen(false); setPage(1); }}>全选条件冻结到列表</button>
            <button type="button" className="mw-btn mw-btn-outline" onClick={reset}>清空</button>
            <button type="button" className="mw-btn mw-btn-outline" onClick={() => setMoreOpen(false)}>取消</button>
            <button type="button" className="mw-btn mw-btn-primary" onClick={() => { setMoreOpen(false); setPage(1); }}>搜索</button>
          </div>
        </div>
      ) : null}

      {notice ? <p className="mx-4 text-[12px] text-[#216c54]">{notice}</p> : null}
      {errorMsg ? <p className="mx-4 text-[12px] text-[#a43e42]">{errorMsg}</p> : null}
      <div className="mw-saas-sheet-body">
        <table className="mw-qft-table">
          <thead>
            <tr>
              {PATROL_PLAN_COLUMNS.map((column) => (
                <th key={column}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {paged.length === 0 ? (
              <tr>
                <td colSpan={PATROL_PLAN_COLUMNS.length}>暂无数据</td>
              </tr>
            ) : (
              paged.map((rule) => (
                <tr key={rule.id}>
                  <td>{rule.planMode ? PATROL_PLAN_TYPE_LABELS[rule.planMode] ?? rule.planMode : '-'}</td>
                  <td>{patrolRuleTypeLabel(rule)}</td>
                  <td>{roomCountByRule.get(rule.id) ?? 0}</td>
                  <td>{formatPlanDateRange(rule)}</td>
                  <td>{rule.checklistItems.map((item) => item.itemName).join('、') || '-'}</td>
                  <td>{rule.assigneeName}</td>
                  <td>{remindLabel(rule.overdueRemind)}</td>
                  <td>{remindLabel(rule.abnormalRemind)}</td>
                  <td>待采集</td>
                  <td>{formatCreatedAt(rule.createdAt)}</td>
                  <td>
                    {canWrite ? (
                      <>
                        <button type="button" className="mw-qft-btn-more" onClick={() => void generate(rule)}>
                          派发任务
                        </button>
                        <button
                          type="button"
                          className="mw-qft-btn-more"
                          onClick={() => {
                            setEditing(rule);
                            setRuleName(rule.ruleName);
                          }}
                        >
                          编辑
                        </button>
                        <button type="button" className="mw-qft-btn-more" onClick={() => void remove(rule)}>
                          删除
                        </button>
                      </>
                    ) : (
                      '-'
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <QftPagination page={page} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={setPageSize} />
      <PatrolCreatePlanModal
        open={createOpen}
        rooms={data?.planRooms ?? []}
        planRoomsTruncated={data?.planRoomsTruncated === true}
        butlers={data?.candidateButlers ?? []}
        stores={data?.stores ?? []}
        onClose={() => setCreateOpen(false)}
        onCreated={(message) => {
          setNotice(message);
          void refresh();
        }}
      />
      <PatrolItemsDialog open={itemsOpen} onClose={() => setItemsOpen(false)} />
      {editing ? (
        <dialog open className="mw-qft-dialog">
          <form className="flex w-[420px] flex-col gap-3 p-5" onSubmit={(event) => void saveEdit(event)}>
            <h2 className="text-[15px] font-semibold">编辑巡房计划</h2>
            <input className="mw-input" aria-label="计划名称" value={ruleName} onChange={(event) => setRuleName(event.target.value)} />
            <div className="flex justify-end gap-2">
              <button type="button" className="mw-btn mw-btn-outline" onClick={() => setEditing(null)}>
                取消
              </button>
              <button type="submit" className="mw-btn mw-btn-primary">
                确认
              </button>
            </div>
          </form>
        </dialog>
      ) : null}
    </div>
  );
}
