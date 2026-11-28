'use client';

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AUTH_CODES } from '@mengine/contracts';
import { useAuth } from '@/components/auth-provider';
import { QftPagination } from '@/components/qft-pagination';
import { apiRequest } from '@/lib/api';
import { BUSINESS_TYPE_LABELS, PATROL_CYCLE_LABELS, PATROL_RULE_MODE_LABELS } from '@/lib/labels';
import { PATROL_PLAN_COLUMNS, PATROL_PLAN_MODE_LABELS, type PatrolOverviewData, type PatrolRuleRow } from './patrol-types';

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

export function PatrolPlanTab() {
  const { profile, hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState<PatrolRuleRow | null>(null);
  const [ruleName, setRuleName] = useState('');

  const { data } = useQuery({
    queryKey: ['patrol-overview', profile?.companyId, 'plans'],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<PatrolOverviewData>('/api/v1/patrol/overview')).data,
  });

  const rows = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return (data?.rules ?? []).filter((rule) => {
      if (!q) return true;
      return `${rule.ruleName} ${rule.assigneeName} ${rule.storeName ?? ''}`.toLowerCase().includes(q);
    });
  }, [data?.rules, keyword]);

  const paged = rows.slice((page - 1) * pageSize, page * pageSize);
  const canWrite = hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['patrol-overview'] });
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
    <div>
      <p className="mx-4 mt-3 text-[12px] text-[#8b8fa3]" data-testid="patrol-plan-pending">
        巡房计划的筛选待采集。列头与内容已按现有规则字段一一对应。
      </p>
      <div className="flex items-center gap-2 px-4 py-2">
        <input
          className="mw-input w-60"
          placeholder="搜索计划"
          value={keyword}
          onChange={(event) => {
            setKeyword(event.target.value);
            setPage(1);
          }}
        />
      </div>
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
                <td colSpan={PATROL_PLAN_COLUMNS.length}>暂无巡房计划</td>
              </tr>
            ) : (
              paged.map((rule) => (
                <tr key={rule.id}>
                  <td>{rule.ruleName}</td>
                  <td>{formatPlanDateRange(rule)}</td>
                  <td>{PATROL_CYCLE_LABELS[rule.cycleType] || rule.cycleType}</td>
                  <td>
                    {rule.planMode ? `${PATROL_PLAN_MODE_LABELS[rule.planMode] ?? rule.planMode} · ` : ''}
                    {PATROL_RULE_MODE_LABELS[rule.ruleMode || 'CUSTOM'] || rule.ruleMode || '自定义'} · {rule.businessType === 'ALL' ? '全部业态' : BUSINESS_TYPE_LABELS[rule.businessType] || rule.businessType}
                  </td>
                  <td>{rule.assigneeName}</td>
                  <td>{rule.storeName || '全部门店'}</td>
                  <td>{rule.checklistItems.map((item) => item.itemName).join('、') || '-'}</td>
                  <td>{rule.isActive ? '启用' : '停用'}</td>
                  <td>{rule.createdAt ? rule.createdAt.slice(0, 10) : '-'}</td>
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
