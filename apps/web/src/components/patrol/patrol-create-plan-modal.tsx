'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api';
import { PATROL_ROOM_ITEM_PRESET, type PatrolOverviewData, type PatrolPlanRoom } from './patrol-types';

type PlanMode = 'BY_HOUSING' | 'BY_BUTLER';

const EMPTY_COUNTS = { CENTRALIZED: 0, JOINT: 0, WHOLE: 0, total: 0 };

const PATROL_TYPE_OPTIONS = ['自定义选择房源', '巡空置房源', '巡装修中房源', '巡已租房源'] as const;
const BUTLER_PATROL_TYPE_OPTIONS = ['全部房源', '巡空置房源', '巡已租房源', '巡装修中房源'] as const;
const DATE_MODE_OPTIONS = ['自定义选择日期', '每周固定', '每月固定'] as const;

function countLabel(counts: { CENTRALIZED: number; JOINT: number; WHOLE: number }) {
  return `集中 ${counts.CENTRALIZED} 套、合租 ${counts.JOINT} 套、整租 ${counts.WHOLE} 套`;
}

export function PatrolCreatePlanModal({
  open,
  onClose,
  onCreated,
  rooms,
  planRoomsTruncated = false,
  butlers,
  stores,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (message: string) => void;
  rooms: PatrolPlanRoom[];
  planRoomsTruncated?: boolean;
  butlers: Array<{ id: string; displayName: string; storeName: string }>;
  stores: Array<{ id: string; storeName: string }>;
}) {
  const [mode, setMode] = useState<PlanMode>('BY_HOUSING');
  /** 计划名称不是全房通采集到的必填项，留空时由服务端生成「按房源巡房 / 按管家巡房」默认名。 */
  const [ruleName, setRuleName] = useState('');
  const [businessType, setBusinessType] = useState<'CENTRALIZED' | 'JOINT' | 'WHOLE'>('CENTRALIZED');
  const [patrolTypeLabel, setPatrolTypeLabel] = useState<(typeof PATROL_TYPE_OPTIONS)[number]>('自定义选择房源');
  const [includeFrozen, setIncludeFrozen] = useState(false);
  const [storeId, setStoreId] = useState('');
  const [communityName, setCommunityName] = useState('');
  const [floorNumber, setFloorNumber] = useState('');
  const [doorNumber, setDoorNumber] = useState('');
  const [roomIds, setRoomIds] = useState<string[]>([]);
  const [roomItemChecked, setRoomItemChecked] = useState(true);
  const [publicItemChecked, setPublicItemChecked] = useState(false);
  const [dateMode, setDateMode] = useState<(typeof DATE_MODE_OPTIONS)[number]>('自定义选择日期');
  const [dateStart, setDateStart] = useState('');
  const [dateEnd, setDateEnd] = useState('');
  const [skipHolidays, setSkipHolidays] = useState(false);
  const [planTimeStart, setPlanTimeStart] = useState('09:00');
  const [planTimeEnd, setPlanTimeEnd] = useState('18:00');
  const [inspectorSource, setInspectorSource] = useState<'CUSTOM' | 'HOUSING_BUTLER'>('CUSTOM');
  const [inspectorMemberId, setInspectorMemberId] = useState('');
  const [butlerMemberId, setButlerMemberId] = useState('');
  const [butlerPatrolType, setButlerPatrolType] = useState<(typeof BUTLER_PATROL_TYPE_OPTIONS)[number]>('全部房源');
  const [overdueRemind, setOverdueRemind] = useState<'NONE' | 'STORE_MANAGER'>('NONE');
  const [abnormalRemind, setAbnormalRemind] = useState<'NONE' | 'STORE_MANAGER'>('NONE');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const communities = useMemo(
    () => [...new Set(rooms.map((room) => room.communityName).filter((name): name is string => Boolean(name)))],
    [rooms],
  );

  const visibleRooms = useMemo(() => {
    return rooms.filter((room) => {
      if (room.businessType !== businessType) return false;
      if (storeId && room.storeId !== storeId) return false;
      if (communityName && room.communityName !== communityName) return false;
      if (!includeFrozen && room.isFrozen) return false;
      if (floorNumber && String(room.floorNumber ?? '') !== floorNumber) return false;
      if (doorNumber && room.doorNumber !== doorNumber) return false;
      return true;
    });
  }, [rooms, businessType, storeId, communityName, includeFrozen, floorNumber, doorNumber]);

  const countQuery = useQuery({
    queryKey: ['patrol-butler-counts', butlerMemberId, includeFrozen, storeId],
    enabled: open && mode === 'BY_BUTLER' && Boolean(butlerMemberId),
    queryFn: async () => {
      const params = new URLSearchParams({ butlerCountId: butlerMemberId, countIncludeFrozen: includeFrozen ? 'true' : 'false' });
      if (storeId) params.set('countStoreId', storeId);
      return (await apiRequest<PatrolOverviewData>(`/api/v1/patrol/overview?${params.toString()}`)).data.butlerRoomCounts ?? EMPTY_COUNTS;
    },
  });

  if (!open) return null;

  const toggleRoom = (roomId: string) => {
    setRoomIds((current) => (current.includes(roomId) ? current.filter((id) => id !== roomId) : [...current, roomId]));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!dateStart || !dateEnd) {
      setError('请填写计划巡房日期');
      return;
    }
    if (mode === 'BY_HOUSING' && roomIds.length === 0) {
      setError('请选择房源');
      return;
    }
    if (mode === 'BY_HOUSING' && inspectorSource === 'CUSTOM' && !inspectorMemberId) {
      setError('请选择巡房人');
      return;
    }
    if (mode === 'BY_BUTLER' && !butlerMemberId) {
      setError('请选择巡房管家');
      return;
    }
    const itemConfig = {
      roomItemPreset: PATROL_ROOM_ITEM_PRESET,
      publicAreaItemPreset: null,
      checklistItems: roomItemChecked ? [{ itemName: PATROL_ROOM_ITEM_PRESET, required: true }] : [],
    };
    const body =
      mode === 'BY_HOUSING'
        ? {
            ...(ruleName.trim() ? { ruleName: ruleName.trim() } : {}),
            planMode: 'BY_HOUSING' as const,
            businessType,
            patrolType: 'CUSTOM' as const,
            roomIds,
            floorNumber: floorNumber ? Number(floorNumber) : null,
            doorNumber: doorNumber || null,
            includeFrozen,
            storeId: storeId || null,
            inspectorSource,
            inspectorMemberId: inspectorSource === 'CUSTOM' ? inspectorMemberId : undefined,
            itemConfig,
            dateStart,
            dateEnd,
            skipHolidays,
            planTimeStart,
            planTimeEnd,
            overdueRemind,
            abnormalRemind,
          }
        : {
            ...(ruleName.trim() ? { ruleName: ruleName.trim() } : {}),
            planMode: 'BY_BUTLER' as const,
            patrolType: 'ALL' as const,
            includeFrozen,
            storeId: storeId || null,
            butlerMemberId,
            itemConfig,
            dateStart,
            dateEnd,
            skipHolidays,
            planTimeStart,
            planTimeEnd,
            overdueRemind,
            abnormalRemind,
          };
    setSubmitting(true);
    try {
      const res = await apiRequest<{ createdCount: number; remindersDisconnected: boolean }>('/api/v1/patrol/plans', {
        method: 'POST',
        body,
      });
      onCreated(`已创建巡房计划，生成 ${res.data.createdCount} 条任务。提醒未接入`);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const counts = countQuery.data ?? EMPTY_COUNTS;

  return (
    <dialog open className="mw-qft-dialog" data-testid="patrol-create-plan-dialog">
      <form className="flex max-h-[86vh] w-[720px] max-w-[96vw] flex-col gap-3 overflow-auto p-5" onSubmit={(event) => void submit(event)}>
        <h2 className="text-[15px] font-semibold text-[#191b2e]">创建计划</h2>
        <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
          计划名称
          <input
            className="mw-input"
            data-testid="patrol-plan-name"
            aria-label="计划名称"
            placeholder="留空则用按房源巡房 / 按管家巡房加日期"
            value={ruleName}
            onChange={(event) => setRuleName(event.target.value)}
          />
          <span className="text-[#8b8fa3]">全房通采集未含此字段，留空由服务端生成默认名。</span>
        </label>
        <div className="flex gap-2">
          <button type="button" data-testid="patrol-plan-mode-housing" className={mode === 'BY_HOUSING' ? 'mw-btn mw-btn-primary' : 'mw-btn mw-btn-outline'} onClick={() => setMode('BY_HOUSING')}>
            按房源创建计划
          </button>
          <button type="button" data-testid="patrol-plan-mode-butler" className={mode === 'BY_BUTLER' ? 'mw-btn mw-btn-primary' : 'mw-btn mw-btn-outline'} onClick={() => setMode('BY_BUTLER')}>
            按管家创建计划
          </button>
        </div>

        {mode === 'BY_HOUSING' ? (
          <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
            *业务类型
            <select className="mw-input" aria-label="业务类型" value={businessType} onChange={(event) => setBusinessType(event.target.value as typeof businessType)}>
              <option value="CENTRALIZED">集中</option>
              <option value="WHOLE">整租</option>
              <option value="JOINT">合租</option>
            </select>
          </label>
        ) : (
          <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
            *巡房管家
            <select className="mw-input" data-testid="patrol-butler" aria-label="巡房管家" value={butlerMemberId} onChange={(event) => setButlerMemberId(event.target.value)}>
              <option value="">请选择</option>
              {butlers.map((butler) => (
                <option key={butler.id} value={butler.id}>
                  {butler.displayName} · {butler.storeName}
                </option>
              ))}
            </select>
          </label>
        )}

        {mode === 'BY_HOUSING' ? (
          <div className="text-[12px] text-[#526077]">
            <label className="flex flex-col gap-1">
              *巡房类型
              <select
                className="mw-input"
                aria-label="巡房类型"
                value={patrolTypeLabel}
                onChange={(event) => setPatrolTypeLabel(event.target.value as (typeof PATROL_TYPE_OPTIONS)[number])}
              >
                {PATROL_TYPE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            <div className="mt-1">已选择 {roomIds.length} 套房源</div>
            {patrolTypeLabel !== '自定义选择房源' ? (
              <p className="mt-1 text-[#8b8fa3]">巡空置 / 已租 / 装修中房源范围待采集，确认时仍按自定义选择房源生成。</p>
            ) : null}
          </div>
        ) : (
          <div className="text-[12px] text-[#526077]">
            <label className="flex flex-col gap-1">
              *巡房类型
              <select
                className="mw-input"
                aria-label="巡房类型"
                value={butlerPatrolType}
                onChange={(event) => setButlerPatrolType(event.target.value as (typeof BUTLER_PATROL_TYPE_OPTIONS)[number])}
              >
                {BUTLER_PATROL_TYPE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            <div className="mt-1">已选择 {butlerMemberId ? countLabel(counts) : '集中 0 套、合租 0 套、整租 0 套'}</div>
            {butlerPatrolType !== '全部房源' ? (
              <p className="mt-1 text-[#8b8fa3]">该巡房类型范围待采集，确认时仍按全部房源生成。</p>
            ) : null}
          </div>
        )}

        <fieldset className="text-[12px] text-[#526077]">
          <legend>*包含冻结房源</legend>
          <label className="mr-3">
            <input type="radio" name="includeFrozen" checked={includeFrozen} onChange={() => setIncludeFrozen(true)} /> 是
          </label>
          <label>
            <input type="radio" name="includeFrozen" checked={!includeFrozen} onChange={() => setIncludeFrozen(false)} /> 否
          </label>
        </fieldset>

        <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
          店面
          <select className="mw-input" aria-label="店面" value={storeId} onChange={(event) => setStoreId(event.target.value)}>
            <option value="">请选择店面</option>
            {stores.map((store) => (
              <option key={store.id} value={store.id}>
                {store.storeName}
              </option>
            ))}
          </select>
        </label>

        {mode === 'BY_HOUSING' && (
          <>
            <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
              选择房源 · 物业
              <select className="mw-input" aria-label="物业" value={communityName} onChange={(event) => setCommunityName(event.target.value)}>
                <option value="">请选择</option>
                {communities.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
                楼层
                <input className="mw-input" aria-label="楼层" value={floorNumber} onChange={(event) => setFloorNumber(event.target.value)} />
              </label>
              <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
                门牌号
                <input className="mw-input" aria-label="门牌号" value={doorNumber} onChange={(event) => setDoorNumber(event.target.value)} />
              </label>
            </div>
            <div className="text-[12px] text-[#526077]">
              选择房源
              {planRoomsTruncated ? (
                <p className="mt-1 text-[#a43e42]" data-testid="patrol-plan-rooms-truncated">
                  当前范围房源超过 500 套，列表只显示前 500 套。请用楼层、门牌号或店面缩小范围，或改用按管家创建计划。
                </p>
              ) : null}
              <ul className="mt-1 max-h-36 overflow-auto rounded border border-[#e6ebf2] p-2">
                {visibleRooms.length === 0 ? <li>暂无数据</li> : null}
                {visibleRooms.map((room) => (
                  <li key={room.id}>
                    <label>
                      <input type="checkbox" data-testid="patrol-room-option" data-room-id={room.id} checked={roomIds.includes(room.id)} onChange={() => toggleRoom(room.id)} /> {room.label}
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}

        <div className="text-[12px] text-[#526077]">
          <div>*事项配置</div>
          <label className="mt-1 flex items-center gap-2">
            <input
              type="checkbox"
              aria-label="房间巡房事项"
              checked={roomItemChecked}
              onChange={(event) => setRoomItemChecked(event.target.checked)}
            />
            房间巡房事项
          </label>
          <select className="mw-input mt-1" aria-label="房间巡房事项名称" disabled={!roomItemChecked} defaultValue={PATROL_ROOM_ITEM_PRESET}>
            <option value={PATROL_ROOM_ITEM_PRESET}>{PATROL_ROOM_ITEM_PRESET}</option>
          </select>
          <label className="mt-2 flex items-center gap-2">
            <input
              type="checkbox"
              aria-label="集中公区巡房事项"
              checked={publicItemChecked}
              onChange={(event) => setPublicItemChecked(event.target.checked)}
            />
            集中公区巡房事项
          </label>
          <select className="mw-input mt-1" aria-label="集中公区巡房事项名称" disabled={!publicItemChecked} defaultValue="">
            <option value="">请选择</option>
          </select>
          {publicItemChecked ? <p className="mt-1 text-[#8b8fa3]">集中公区巡房事项选项待采集。</p> : null}
        </div>

        <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
          *计划巡房日期
          <select
            className="mw-input"
            aria-label="计划巡房日期方式"
            value={dateMode}
            onChange={(event) => setDateMode(event.target.value as (typeof DATE_MODE_OPTIONS)[number])}
          >
            {DATE_MODE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
            开始日期
            <input className="mw-input" data-testid="patrol-date-start" type="date" aria-label="计划巡房开始日期" value={dateStart} onChange={(event) => setDateStart(event.target.value)} required />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
            至
            <input className="mw-input" data-testid="patrol-date-end" type="date" aria-label="计划巡房结束日期" value={dateEnd} onChange={(event) => setDateEnd(event.target.value)} required />
          </label>
        </div>
        {dateMode !== '自定义选择日期' ? (
          <p className="text-[12px] text-[#8b8fa3]">每周固定 / 每月固定待采集，确认时仍按上面自定义日期生成。</p>
        ) : null}
        <label className="text-[12px] text-[#526077]">
          <input type="checkbox" checked={skipHolidays} onChange={(event) => setSkipHolidays(event.target.checked)} /> 过滤节假日
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
            *计划巡房时间
            <input className="mw-input" type="time" aria-label="计划巡房开始时间" value={planTimeStart} onChange={(event) => setPlanTimeStart(event.target.value)} required />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
            至
            <input className="mw-input" type="time" aria-label="计划巡房结束时间" value={planTimeEnd} onChange={(event) => setPlanTimeEnd(event.target.value)} required />
          </label>
        </div>

        {mode === 'BY_HOUSING' ? (
          <div className="text-[12px] text-[#526077]">
            <label className="flex flex-col gap-1">
              *巡房人
              <select
                className="mw-input"
                aria-label="巡房人来源"
                value={inspectorSource}
                onChange={(event) => setInspectorSource(event.target.value as 'CUSTOM' | 'HOUSING_BUTLER')}
              >
                <option value="CUSTOM">自定义巡房人</option>
                <option value="HOUSING_BUTLER">读取【房源管家】作为巡房人</option>
              </select>
            </label>
            {inspectorSource === 'CUSTOM' ? (
              <select className="mw-input mt-1" data-testid="patrol-inspector" aria-label="巡房人" value={inspectorMemberId} onChange={(event) => setInspectorMemberId(event.target.value)}>
                <option value="">请选择</option>
                {butlers.map((butler) => (
                  <option key={butler.id} value={butler.id}>
                    {butler.displayName}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        ) : null}

        <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
          任务逾期提醒
          <select className="mw-input" aria-label="任务逾期提醒" value={overdueRemind} onChange={(event) => setOverdueRemind(event.target.value as typeof overdueRemind)}>
            <option value="STORE_MANAGER">店长</option>
            <option value="CUSTOM" disabled>选择提醒人（待采集）</option>
            <option value="NONE">不提醒</option>
          </select>
          <span>未接入</span>
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-[#526077]">
          结果异常提醒
          <select className="mw-input" aria-label="结果异常提醒" value={abnormalRemind} onChange={(event) => setAbnormalRemind(event.target.value as typeof abnormalRemind)}>
            <option value="STORE_MANAGER">店长</option>
            <option value="CUSTOM" disabled>选择提醒人（待采集）</option>
            <option value="NONE">不提醒</option>
          </select>
          <span>未接入</span>
        </label>

        {error ? <p className="text-[12px] text-[#a43e42]">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className="mw-btn mw-btn-outline" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="mw-btn mw-btn-primary" data-testid="patrol-plan-confirm" disabled={submitting}>
            确认
          </button>
        </div>
      </form>
    </dialog>
  );
}
