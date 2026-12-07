'use client';

import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import type {
  HousingFilingAction,
  HousingFilingPatch,
  HousingFilingPatchResponse,
  HousingFilingResult,
  HousingFilingView,
} from '@mengine/contracts';
import { ApiClientError, apiRequest } from '@/lib/api';

const STATUS_LABEL: Record<string, string> = {
  PENDING_ENTRY: '待录入',
  ENTERED: '已录入',
  FINAL_REVIEW: '终审中',
  FILED: '已备案',
  FINAL_REJECTED: '终审未通过',
};

const ACTION_LABEL: Record<HousingFilingAction, string> = {
  MARK_ENTERED: '登记受理',
  SUBMIT_FINAL_REVIEW: '提交终审',
  MARK_FILED: '登记备案通过',
  REJECT_FINAL_REVIEW: '登记终审未通过',
  TERMINATE_CONTRACT: '终止合同',
  RESUBMIT_MATERIALS: '补材料重报',
};

const RESULT_LABEL: Record<HousingFilingResult, string> = {
  TERMINATE_CONTRACT: '终止合同',
  RESUBMIT_MATERIALS: '补材料重报',
};

const SHANGHAI_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});

const ACTION_NEEDS_ACCEPTED_ON: HousingFilingAction[] = ['MARK_ENTERED', 'RESUBMIT_MATERIALS'];
const ACTION_NEEDS_FINAL_ON: HousingFilingAction[] = ['MARK_FILED', 'REJECT_FINAL_REVIEW'];

const RETRYABLE_MESSAGE = '备案繁忙，本次未保存，请稍后手动重新提交';
const UNKNOWN_MESSAGE = '本次提交结果未知，请核对后再刷新，不要直接重发';
const CONFLICT_MESSAGE = '备案版本已变化，请刷新后确认';

type Failure =
  | { kind: 'retryable'; payload: HousingFilingPatch }
  | { kind: 'conflict' }
  | { kind: 'denied' }
  | { kind: 'unknown' };

/**
 * 租客合同预览里的住建备案面板。只走窄接口 `GET|PATCH /contracts/:id/housing-filing`：
 * 关闭或无权时后端即不返回备案数据；写控件只在有编辑码且后端给出 `canModify` 与合法动作时出现。
 * 不做自动重试：固定 503 只能用户显式用原版本重提，未知结果先刷新核对。
 */
interface PanelProps {
  contractId: string;
  canEdit: boolean;
  authorizationKey: string;
  sessionEpoch: number;
}

export function ContractHousingFilingPanel(props: PanelProps) {
  return <ScopedHousingFilingPanel key={JSON.stringify([props.contractId, props.authorizationKey, props.sessionEpoch, props.canEdit])} {...props} />;
}

function ScopedHousingFilingPanel({ contractId, canEdit, sessionEpoch }: PanelProps) {
  const instance = useId();
  const queryClient = useQueryClient();
  const queryKey = ['contract-housing-filing', contractId, instance] as const;
  const endpoint = `/api/v1/contracts/${contractId}/housing-filing`;
  const [action, setAction] = useState<HousingFilingAction | ''>('');
  const [draftVersion, setDraftVersion] = useState<number | null>(null);
  const [acceptedOn, setAcceptedOn] = useState('');
  const [finalReviewedOn, setFinalReviewedOn] = useState('');
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<Failure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const active = useRef(false);
  const submitting = useRef(false);

  // 回到同一份合同也不复用上一个授权上下文的草稿、查询或回调。
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const view = useInfiniteQuery<HousingFilingView, Error, InfiniteData<HousingFilingView, string | null>, typeof queryKey, string | null>({
    queryKey,
    initialPageParam: null,
    getNextPageParam: (page) => page.hasMore ? page.nextCursor : null,
    queryFn: async ({ pageParam }) => {
      const path = pageParam ? `${endpoint}?${new URLSearchParams({ cursor: pageParam })}` : endpoint;
      return (await apiRequest<HousingFilingView>(path, { sessionEpoch })).data;
    },
    enabled: Boolean(contractId),
    gcTime: 0,
    retry: false,
  });

  // 任一页（包括「加载较早流水」的后续页）返回关停，就是服务器最新的授权结论：
  // 它必须取代首页给出的旧授权视图，不能因为首页曾经 enabled=true 就继续沿用。
  const authorizationRevoked = (view.data?.pages ?? []).some((page) => page.enabled !== true);

  const clearDraft = () => {
    setAction('');
    setDraftVersion(null);
    setAcceptedOn('');
    setFinalReviewedOn('');
    setReason('');
  };

  const refresh = async () => {
    if (!active.current || view.isFetching) return;
    const result = await view.refetch();
    if (!active.current || !result.isSuccess) return;
    clearDraft();
    setFailure(null);
    setNotice(null);
  };

  // 关停到达即丢草稿与手动重提资格：后续开关重新打开时也不得复用旧版本载荷。
  useEffect(() => {
    if (!authorizationRevoked) return;
    setAction('');
    setDraftVersion(null);
    setAcceptedOn('');
    setFinalReviewedOn('');
    setReason('');
    setFailure(null);
    setNotice(null);
  }, [authorizationRevoked]);

  const submit = useMutation({
    retry: false,
    mutationFn: async (payload: HousingFilingPatch) =>
      (await apiRequest<HousingFilingPatchResponse>(endpoint, { method: 'PATCH', body: payload, sessionEpoch })).data,
    onSuccess: async () => {
      if (!active.current) return;
      clearDraft();
      setFailure(null);
      setNotice(null);
      await queryClient.invalidateQueries({ queryKey, exact: true });
    },
    onError: async (error, payload) => {
      if (!active.current) return;
      clearDraft();
      setNotice(null);
      if (error instanceof ApiClientError && error.status === 503 && error.code === 'HOUSING_FILING_RETRYABLE') {
        setFailure({ kind: 'retryable', payload });
      } else if (error instanceof ApiClientError && [401, 403, 404].includes(error.status)) {
        setFailure({ kind: 'denied' });
        await queryClient.cancelQueries({ queryKey, exact: true });
        if (active.current) queryClient.setQueryData(queryKey, { pages: [], pageParams: [] });
      } else if (error instanceof ApiClientError && error.status === 409 && error.code === 'VERSION_CONFLICT') {
        setFailure({ kind: 'conflict' });
      } else {
        setFailure({ kind: 'unknown' });
      }
    },
    onSettled: () => { submitting.current = false; },
  });

  const firstPage = view.data?.pages[0];
  const events = authorizationRevoked ? [] : view.data?.pages.flatMap((page) => page.events) ?? [];
  const filing = firstPage?.filing ?? null;
  const allowed = firstPage?.allowedActions ?? [];
  const writable = canEdit && !authorizationRevoked && !view.isError && firstPage?.enabled === true &&
    Boolean(firstPage.canModify) && allowed.length > 0;
  const retryPayload = failure?.kind === 'retryable' && writable && filing?.version === failure.payload.expectedVersion &&
    allowed.includes(failure.payload.action) ? failure.payload : null;
  const send = (payload: HousingFilingPatch) => {
    if (!active.current || authorizationRevoked || !writable || view.isFetching || submit.isPending || submitting.current ||
      filing?.version !== payload.expectedVersion || !allowed.includes(payload.action)) return;
    submitting.current = true;
    submit.mutate(payload);
  };

  const buildPayload = (): HousingFilingPatch | null => {
    if (!filing || !action || draftVersion !== filing.version || !allowed.includes(action)) return null;
    const expectedVersion = filing.version;
    if (ACTION_NEEDS_ACCEPTED_ON.includes(action)) {
      if (!acceptedOn) return null;
      return action === 'MARK_ENTERED'
        ? { action, expectedVersion, acceptedOn }
        : { action: 'RESUBMIT_MATERIALS', expectedVersion, acceptedOn };
    }
    if (ACTION_NEEDS_FINAL_ON.includes(action)) {
      if (!finalReviewedOn) return null;
      return action === 'MARK_FILED'
        ? { action, expectedVersion, finalReviewedOn }
        : { action: 'REJECT_FINAL_REVIEW', expectedVersion, finalReviewedOn, ...(reason.trim() ? { reason: reason.trim() } : {}) };
    }
    if (action === 'SUBMIT_FINAL_REVIEW') return { action, expectedVersion };
    return { action: 'TERMINATE_CONTRACT', expectedVersion };
  };

  const onSubmit = () => {
    if (failure) return;
    const payload = buildPayload();
    if (!payload) {
      setNotice('请先选择操作并填写必填的备案时间');
      return;
    }
    setNotice(null);
    send(payload);
  };

  if (view.isLoading) {
    return <p className="px-3 py-2 text-[12px] text-[#8b8fa3]">备案加载中</p>;
  }
  if (view.isError || failure?.kind === 'denied') {
    return (
      <div role="alert" className="space-y-1 px-3 py-2 text-[12px] text-[#b42318]">
        <p>备案信息不可访问，请确认权限后刷新</p>
        <button type="button" onClick={() => void refresh()} disabled={view.isFetching} className="mw-btn-secondary px-2 py-1 text-[11.5px]">
          刷新
        </button>
      </div>
    );
  }
  if (authorizationRevoked || !firstPage?.enabled) return null;

  return (
    <section aria-label="住建备案" data-testid="housing-filing-panel" className="space-y-2 border-t border-[#e5eaf2] px-3 py-2">
      <header className="flex items-center justify-between">
        <h4 className="text-[12.5px] font-semibold text-[#191b2e]">住建备案</h4>
        <span className="text-[11.5px] text-[#647189]">
          {filing ? `${STATUS_LABEL[filing.status] ?? filing.status} · 版本 ${filing.version}` : '未建立备案'}
        </span>
      </header>

      {filing ? (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11.5px] text-[#526077]">
          <div>
            <dt className="text-[#8b8fa3]">受理日</dt>
            <dd>{filing.acceptedOn ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-[#8b8fa3]">终审日</dt>
            <dd>{filing.finalReviewedOn ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-[#8b8fa3]">终审结果</dt>
            <dd>{filing.finalReviewResult ? RESULT_LABEL[filing.finalReviewResult] : '—'}</dd>
          </div>
          <div>
            <dt className="text-[#8b8fa3]">拒绝原因</dt>
            <dd>{filing.finalReviewReason ?? '—'}</dd>
          </div>
        </dl>
      ) : (
        <p className="text-[11.5px] text-[#8b8fa3]">当前合同尚未建立备案记录，仅在签约成功后由系统建档。</p>
      )}

      {writable && filing && !failure ? (
        <div className="space-y-1.5">
          <label className="flex items-center gap-2 text-[11.5px] text-[#526077]">
            操作
            <select
              aria-label="备案操作"
              value={draftVersion === filing.version ? action : ''}
              onChange={(event) => {
                const next = allowed.find((item) => item === event.target.value);
                clearDraft();
                setAction(next ?? '');
                setDraftVersion(next ? filing.version : null);
                setNotice(null);
              }}
              className="rounded-[6px] border border-[#dfe5ef] px-1.5 py-1 text-[11.5px]"
            >
              <option value="">请选择</option>
              {allowed.map((item) => (
                <option key={item} value={item}>
                  {ACTION_LABEL[item]}
                </option>
              ))}
            </select>
          </label>
          {draftVersion === filing.version && action && ACTION_NEEDS_ACCEPTED_ON.includes(action) && (
            <label className="flex items-center gap-2 text-[11.5px] text-[#526077]">
              受理日
              <input
                aria-label="受理日"
                type="date"
                value={acceptedOn}
                onChange={(event) => setAcceptedOn(event.target.value)}
                className="rounded-[6px] border border-[#dfe5ef] px-1.5 py-1 text-[11.5px]"
              />
            </label>
          )}
          {draftVersion === filing.version && action && ACTION_NEEDS_FINAL_ON.includes(action) && (
            <label className="flex items-center gap-2 text-[11.5px] text-[#526077]">
              终审日
              <input
                aria-label="终审日"
                type="date"
                value={finalReviewedOn}
                onChange={(event) => setFinalReviewedOn(event.target.value)}
                className="rounded-[6px] border border-[#dfe5ef] px-1.5 py-1 text-[11.5px]"
              />
            </label>
          )}
          {draftVersion === filing.version && action === 'REJECT_FINAL_REVIEW' && (
            <label className="flex items-center gap-2 text-[11.5px] text-[#526077]">
              拒绝原因
              <input
                aria-label="拒绝原因"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={500}
                className="min-w-0 flex-1 rounded-[6px] border border-[#dfe5ef] px-1.5 py-1 text-[11.5px]"
              />
            </label>
          )}
          <button
            type="button"
            onClick={onSubmit}
            disabled={submit.isPending || view.isFetching}
            className="mw-btn-primary px-2.5 py-1 text-[11.5px] disabled:opacity-60"
          >
            {submit.isPending ? '提交中' : '提交'}
          </button>
        </div>
      ) : null}

      {retryPayload && (
        <div role="alert" className="space-y-1 text-[11.5px] text-[#b54708]">
          <p>{RETRYABLE_MESSAGE}</p>
          <button
            type="button"
            onClick={() => send(retryPayload)}
            disabled={submit.isPending || view.isFetching}
            className="mw-btn-secondary px-2 py-1 text-[11.5px]"
          >
            手动重新提交
          </button>
        </div>
      )}
      {(failure?.kind === 'conflict' || (failure?.kind === 'retryable' && !retryPayload)) && (
        <div role="alert" className="space-y-1 text-[11.5px] text-[#b54708]">
          <p>{CONFLICT_MESSAGE}</p>
          <button type="button" onClick={() => void refresh()} disabled={view.isFetching} className="mw-btn-secondary px-2 py-1 text-[11.5px]">
            刷新
          </button>
        </div>
      )}
      {failure?.kind === 'unknown' && (
        <div role="alert" className="space-y-1 text-[11.5px] text-[#b54708]">
          <p>{UNKNOWN_MESSAGE}</p>
          <button type="button" onClick={() => void refresh()} disabled={view.isFetching} className="mw-btn-secondary px-2 py-1 text-[11.5px]">
            核对后刷新
          </button>
        </div>
      )}
      {notice && <p className="text-[11.5px] text-[#8b8fa3]">{notice}</p>}

      {events.length > 0 && (
        <ol aria-label="备案流水" className="space-y-1 border-t border-dashed border-[#e5eaf2] pt-1.5 text-[11.5px] text-[#526077]">
          {events.map((event) => (
            <li key={event.id} className="flex flex-wrap gap-x-2">
              <time dateTime={event.occurredAt} className="text-[#8b8fa3]">{SHANGHAI_DAY.format(new Date(event.occurredAt))}</time>
              <span>
                {STATUS_LABEL[event.fromStatus] ?? event.fromStatus} → {STATUS_LABEL[event.toStatus] ?? event.toStatus}
              </span>
              <span className="text-[#8b8fa3]">受理 {event.acceptedOn}</span>
              {event.finalReviewedOn && <span className="text-[#8b8fa3]">终审 {event.finalReviewedOn}</span>}
              {event.finalReviewResult && <span>结果：{RESULT_LABEL[event.finalReviewResult]}</span>}
              {event.note && <span>原因 {event.note}</span>}
              <span className="text-[#8b8fa3]">
                {event.operatorRemoved ? '操作人已移除' : event.operatorDisplayName ?? '—'}
              </span>
            </li>
          ))}
        </ol>
      )}
      {view.hasNextPage && (
        <button type="button" disabled={view.isFetching || submit.isPending}
          className="mw-btn-secondary px-2 py-1 text-[11.5px]"
          onClick={() => void view.fetchNextPage({ cancelRefetch: false })}>
          {view.isFetchingNextPage ? '加载中' : '加载较早流水'}
        </button>
      )}
    </section>
  );
}