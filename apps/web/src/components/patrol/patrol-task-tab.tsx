'use client';

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AUTH_CODES } from '@mengine/contracts';
import { useAuth } from '@/components/auth-provider';
import { QftPagination } from '@/components/qft-pagination';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { PATROL_RESULT_STATUS_LABELS, PATROL_TASK_STATUS_BADGES } from '@/lib/labels';
import { PatrolCreatePlanModal } from './patrol-create-plan-modal';
import { PatrolItemsDialog } from './patrol-items-dialog';
import { PATROL_TASK_COLUMNS, type PatrolOverviewData, type PatrolTaskRow } from './patrol-types';

type Pill = 'ALL' | 'PENDING' | 'DONE' | 'CANCELLED';

/** 全房通巡房结果下拉原文：未开始、正常、异常。 */
const PATROL_RESULT_FILTER_VALUES = ['NOT_STARTED', 'NORMAL', 'ABNORMAL'] as const;

function formatActualTime(value: string | null): string {
  if (!value) return '-';
  return value.replace('T', ' ').slice(0, 16);
}

export function PatrolTaskTab() {
  const { profile, hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const [pill, setPill] = useState<Pill>('ALL');
  const [storeId, setStoreId] = useState('');
  const [resultStatus, setResultStatus] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [keyword, setKeyword] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [batchOn, setBatchOn] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [batchButlerId, setBatchButlerId] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [createOpen, setCreateOpen] = useState(false);
  const [itemsOpen, setItemsOpen] = useState(false);
  const [completeTarget, setCompleteTarget] = useState<PatrolTaskRow | null>(null);
  const [completeForm, setCompleteForm] = useState({
    status: 'COMPLETED' as 'COMPLETED' | 'ISSUE_FOUND',
    score: 96,
    issueSummary: '',
    remark: '',
  });
  const [changeTarget, setChangeTarget] = useState<PatrolTaskRow | null>(null);
  const [changeButlerId, setChangeButlerId] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const params = new URLSearchParams();
  if (pill !== 'ALL') params.set('statusGroup', pill);
  if (storeId) params.set('storeId', storeId);
  if (resultStatus) params.set('resultStatus', resultStatus);
  if (startDate) params.set('startDate', startDate);
  if (endDate) params.set('endDate', endDate);
  if (keyword.trim()) params.set('keyword', keyword.trim());

  const { data } = useQuery({
    queryKey: ['patrol-overview', profile?.companyId, 'tasks', pill, storeId, resultStatus, startDate, endDate, keyword],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<PatrolOverviewData>(`/api/v1/patrol/overview?${params.toString()}`)).data,
  });

  const tasks = useMemo(() => data?.tasks ?? [], [data?.tasks]);
  const paged = useMemo(() => tasks.slice((page - 1) * pageSize, page * pageSize), [tasks, page, pageSize]);
  const summary = data?.summary;
  const canOperatePlan = hasPermission('lease:patrol:operate');
  const canWrite = hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);
  const canChangeUser = hasPermission(AUTH_CODES.PATROL_HOUSE_CHANGE_USER);
  const canRepair = hasPermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['patrol-overview'] });
  };

  const reset = () => {
    setPill('ALL');
    setStoreId('');
    setResultStatus('');
    setStartDate('');
    setEndDate('');
    setKeyword('');
    setMoreOpen(false);
    setBatchOn(false);
    setSelected([]);
    setPage(1);
  };

  const run = async (action: () => Promise<void>) => {
    setErrorMsg(null);
    try {
      await action();
      await refresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const openComplete = (task: PatrolTaskRow) => {
    setCompleteForm({ status: 'COMPLETED', score: 96, issueSummary: '', remark: '' });
    setCompleteTarget(task);
  };

  const complete = async (task: PatrolTaskRow) => {
    await apiRequest(`/api/v1/patrol/tasks/${task.id}/complete`, {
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
    setNotice(`已完成巡房任务 ${task.taskNo} 打分与结果登记`);
    setCompleteTarget(null);
  };

  const changeUser = async (task: PatrolTaskRow, butlerMemberId: string) => {
    const picked = (data?.candidateButlers ?? []).find((item) => item.id === butlerMemberId);
    await apiRequest(`/api/v1/patrol/tasks/${task.id}/change-user`, {
      method: 'POST',
      body: { butlerMemberId, inspectorName: picked?.displayName },
    });
    setNotice(`已换人 ${task.taskNo}`);
    setChangeTarget(null);
  };

  const cancel = async (task: PatrolTaskRow) => {
    await apiRequest(`/api/v1/patrol/tasks/${task.id}/cancel`, {
      method: 'POST',
      body: { cancelType: 'MANUAL' },
    });
    setNotice(`已取消巡房任务 ${task.taskNo}`);
  };

  const convert = async (task: PatrolTaskRow) => {
    const res = await apiRequest<{ orderNo: string }>(`/api/v1/patrol/tasks/${task.id}/convert-repair`, { method: 'POST', body: {} });
    setNotice(`已转报修 ${res.data.orderNo}。转报修未改工单模块`);
  };

  const pills: Array<{ id: Pill; label: string; count: number; testId: string }> = [
    { id: 'ALL', label: '全部', count: summary?.totalTasks ?? 0, testId: 'patrol-pill-all' },
    { id: 'PENDING', label: '待巡房', count: summary?.pendingCount ?? 0, testId: 'patrol-pill-pending' },
    { id: 'DONE', label: '已巡房', count: summary?.doneTotal ?? 0, testId: 'patrol-pill-done' },
    { id: 'CANCELLED', label: '已取消', count: summary?.cancelTotal ?? 0, testId: 'patrol-pill-cancelled' },
  ];

  return (
    <div data-testid="patrol-task-panel" data-ready={data ? 'true' : 'false'}>
      <div className="flex flex-wrap gap-2 px-4 pt-3">
        {pills.map((item) => (
          <button key={item.id} type="button" data-testid={item.testId} data-count={item.count} className={pill === item.id ? 'mw-btn mw-btn-primary' : 'mw-btn mw-btn-outline'} onClick={() => { setPill(item.id); setPage(1); }}>
            {item.label} {item.count}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 py-2">
        <select className="mw-input" aria-label="店面" value={storeId} onChange={(event) => { setStoreId(event.target.value); setPage(1); }}>
          <option value="">店面</option>
          {(data?.stores ?? []).map((store) => (
            <option key={store.id} value={store.id}>{store.storeName}</option>
          ))}
        </select>
        <select className="mw-input" data-testid="patrol-result-status" aria-label="巡房结果" value={resultStatus} onChange={(event) => { setResultStatus(event.target.value); setPage(1); }}>
          <option value="">巡房结果</option>
          {PATROL_RESULT_FILTER_VALUES.map((key) => (
            <option key={key} value={key}>{PATROL_RESULT_STATUS_LABELS[key]}</option>
          ))}
        </select>
        <label className="text-[12px] text-[#526077]">
          计划巡房
          <input className="mw-input ml-1" type="date" aria-label="计划巡房开始" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
        </label>
        <input className="mw-input" type="date" aria-label="计划巡房结束" value={endDate} onChange={(event) => setEndDate(event.target.value)} />
        <input className="mw-input w-48" aria-label="搜索" placeholder="搜索" value={keyword} onChange={(event) => { setKeyword(event.target.value); setPage(1); }} />
        <button type="button" className="mw-btn mw-btn-outline" onClick={() => setMoreOpen((open) => !open)}>更多筛选</button>
        <button type="button" className="mw-btn mw-btn-outline" onClick={reset}>重置</button>
      </div>
      {moreOpen ? <p className="px-4 text-[12px] text-[#8b8fa3]" data-testid="patrol-more-filters">更多筛选内容待采集</p> : null}
      <div className="flex flex-wrap gap-2 px-4 pb-2">
        <button type="button" className="mw-btn mw-btn-outline" data-testid="patrol-tool-default-view" onClick={reset}>默认视图</button>
        <button type="button" className="mw-btn mw-btn-outline" data-testid="patrol-tool-batch" onClick={() => setBatchOn((on) => !on)}>批量</button>
        {canOperatePlan ? (
          <button type="button" className="mw-btn mw-btn-primary" data-testid="patrol-create-plan" onClick={() => setCreateOpen(true)}>创建计划</button>
        ) : null}
        <button type="button" className="mw-btn mw-btn-outline" data-testid="patrol-tool-items" onClick={() => setItemsOpen(true)}>巡房事项</button>
        <button
          type="button"
          className="mw-btn mw-btn-outline"
          data-testid="patrol-tool-export"
          onClick={() => {
            void apiDownloadFile(`/api/v1/patrol/tasks/export?${params.toString()}`, '巡房任务.xlsx').catch((err) => setErrorMsg((err as Error).message));
          }}
        >
          导出
        </button>
      </div>
      {batchOn ? (
        <div className="flex gap-2 px-4 pb-2">
          {canWrite ? (
            <button
              type="button"
              className="mw-btn mw-btn-outline"
              onClick={() => void run(async () => {
                for (const id of selected) await apiRequest(`/api/v1/patrol/tasks/${id}/cancel`, { method: 'POST', body: { cancelType: 'MANUAL' } });
                setSelected([]);
                setNotice('已批量取消');
              })}
            >
              批量取消
            </button>
          ) : null}
          {canChangeUser ? (
            <>
              <select className="mw-input" aria-label="批量换人" value={batchButlerId} onChange={(event) => setBatchButlerId(event.target.value)}>
                <option value="">选择巡房人</option>
                {(data?.candidateButlers ?? []).map((butler) => (
                  <option key={butler.id} value={butler.id}>{butler.displayName}</option>
                ))}
              </select>
              <button
                type="button"
                className="mw-btn mw-btn-outline"
                onClick={() => void run(async () => {
                  if (!batchButlerId) return;
                  for (const id of selected) {
                    const picked = (data?.candidateButlers ?? []).find((item) => item.id === batchButlerId);
                    await apiRequest(`/api/v1/patrol/tasks/${id}/change-user`, { method: 'POST', body: { butlerMemberId: batchButlerId, inspectorName: picked?.displayName } });
                  }
                  setSelected([]);
                  setNotice('已批量换人');
                })}
              >
                批量换人
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {notice ? <p className="px-4 text-[12px] text-[#216c54]">{notice}</p> : null}
      {errorMsg ? <p className="px-4 text-[12px] text-[#a43e42]">{errorMsg}</p> : null}
      <div className="mw-saas-sheet-body">
        <table className="mw-qft-table">
          <thead>
            <tr>
              {PATROL_TASK_COLUMNS.map((column) => (
                <th key={column}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {paged.length === 0 ? (
              <tr>
                <td colSpan={PATROL_TASK_COLUMNS.length}>暂无数据</td>
              </tr>
            ) : (
              paged.map((task) => {
                const badge = PATROL_TASK_STATUS_BADGES[task.status] || PATROL_TASK_STATUS_BADGES.PENDING;
                return (
                  <tr key={task.id}>
                    <td>
                      {batchOn ? (
                        <input
                          type="checkbox"
                          aria-label={`选择${task.taskNo}`}
                          checked={selected.includes(task.id)}
                          onChange={() => setSelected((current) => (current.includes(task.id) ? current.filter((id) => id !== task.id) : [...current, task.id]))}
                        />
                      ) : null}
                      <span className={badge.className}>{badge.label}</span>
                    </td>
                    <td>{task.houseCode || '-'}</td>
                    <td>{task.storeName || '-'}</td>
                    <td>{task.propertyAddress || '-'}</td>
                    <td>{task.doorNumber || '-'}</td>
                    <td>{task.planName || '-'}</td>
                    <td>{task.inspectorName}</td>
                    <td>{formatActualTime(task.completedAt)}</td>
                    <td>{task.resultStatus ? PATROL_RESULT_STATUS_LABELS[task.resultStatus] || task.resultStatus : '-'}</td>
                    <td>{task.repairStatus || '-'}</td>
                    <td>{task.cleaningStatus || '-'}</td>
                    <td>
                      {task.status === 'PENDING' && canWrite ? (
                        <button type="button" data-testid="patrol-complete" onClick={() => openComplete(task)}>完成</button>
                      ) : null}
                      {task.status === 'PENDING' && canChangeUser ? (
                        <button type="button" onClick={() => { setChangeTarget(task); setChangeButlerId(''); }}>换人</button>
                      ) : null}
                      {task.status === 'PENDING' && canWrite ? (
                        <button type="button" onClick={() => void run(() => cancel(task))}>取消</button>
                      ) : null}
                      {canRepair && task.status === 'ISSUE_FOUND' && !task.convertedWorkOrderId ? (
                        <button type="button" data-testid="patrol-convert-repair" onClick={() => void run(() => convert(task))}>转报修</button>
                      ) : null}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <QftPagination page={page} pageSize={pageSize} total={tasks.length} onPageChange={setPage} onPageSizeChange={setPageSize} />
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
      {completeTarget ? (
        <dialog open className="mw-qft-dialog" data-testid="patrol-complete-dialog">
          <form
            className="flex w-[420px] max-w-[96vw] flex-col gap-3 p-5"
            onSubmit={(event) => {
              event.preventDefault();
              void run(() => complete(completeTarget));
            }}
          >
            <h2 className="text-[15px] font-semibold">录入巡检结果 — {completeTarget.taskNo}</h2>
            <div className="grid grid-cols-2 gap-2">
              <select
                className="mw-input"
                aria-label="巡检结果"
                value={completeForm.status}
                onChange={(event) => setCompleteForm({ ...completeForm, status: event.target.value as 'COMPLETED' | 'ISSUE_FOUND' })}
              >
                <option value="COMPLETED">巡检合格</option>
                <option value="ISSUE_FOUND">发现隐患(需转修)</option>
              </select>
              <input
                className="mw-input"
                type="number"
                min={0}
                max={100}
                aria-label="评分"
                value={completeForm.score}
                onChange={(event) => setCompleteForm({ ...completeForm, score: Number(event.target.value) })}
              />
            </div>
            <textarea
              className="mw-input"
              rows={3}
              aria-label="隐患汇总"
              placeholder="隐患描述 / 现场检查说明"
              value={completeForm.issueSummary}
              onChange={(event) => setCompleteForm({ ...completeForm, issueSummary: event.target.value })}
            />
            <input
              className="mw-input"
              aria-label="备注"
              value={completeForm.remark}
              onChange={(event) => setCompleteForm({ ...completeForm, remark: event.target.value })}
            />
            <div className="flex justify-end gap-2">
              <button type="button" className="mw-btn mw-btn-outline" onClick={() => setCompleteTarget(null)}>取消</button>
              <button type="submit" className="mw-btn mw-btn-primary" data-testid="patrol-complete-confirm">提交结果</button>
            </div>
          </form>
        </dialog>
      ) : null}
      {changeTarget ? (
        <dialog open className="mw-qft-dialog">
          <form
            className="flex w-[360px] flex-col gap-3 p-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!changeButlerId) return;
              void run(() => changeUser(changeTarget, changeButlerId));
            }}
          >
            <h2 className="text-[15px] font-semibold">换人</h2>
            <select className="mw-input" aria-label="换人巡房人" value={changeButlerId} onChange={(event) => setChangeButlerId(event.target.value)}>
              <option value="">请选择</option>
              {(data?.candidateButlers ?? []).map((butler) => (
                <option key={butler.id} value={butler.id}>{butler.displayName}</option>
              ))}
            </select>
            <div className="flex justify-end gap-2">
              <button type="button" className="mw-btn mw-btn-outline" onClick={() => setChangeTarget(null)}>取消</button>
              <button type="submit" className="mw-btn mw-btn-primary">确认</button>
            </div>
          </form>
        </dialog>
      ) : null}
    </div>
  );
}
