'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MwSelect } from '@/components/mw-select';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';

/** batch-E 9.4 补采：空置维修时间段 8 项。 */
export const VACANT_REPAIR_TIME_SLOTS = [
  '白天都可以',
  '上午都可以',
  '下午都可以',
  '8点-10点',
  '10点-12点',
  '12点-15点',
  '15点-16点',
  '18点-20点',
] as const;

/** batch-E 9.4 补采：空置维修期望时间右侧三个快捷按钮。 */
export const VACANT_REPAIR_QUICK_SLOTS = ['白天都可以', '上午都可以', '下午都可以'] as const;

/** batch-E 9.4 补采：报修物品两级级联，非必填。 */
export const REPAIR_ITEM_GROUPS = [
  { label: '电器类', items: ['冰箱', '电磁炉', '抽油烟机', '暖气', '热水器'] },
  { label: '家具类', items: ['衣柜', '沙发', '床', '茶几'] },
] as const;

/** batch-E 9.4 补采：登记保洁类型。 */
export const CLEANING_FORM_TYPE_OPTIONS = ['空房保洁', '定时保洁', '收费保洁'] as const;

/** batch-E 9.4 补采：责任归属三个单选。 */
export const RESPONSIBILITY_OPTIONS = [
  { value: 'TENANT', label: '租客付' },
  { value: 'COMPANY', label: '公司付' },
  { value: 'LANDLORD', label: '业主付' },
] as const;

export const VACANT_REPAIR_TIP =
  '功能说明：在此发布维修信息，您指定的维修工会收到短信息，即使维修工在外面作业也能及时知道接下来的工作任务。';
export const CLEANING_REGISTER_TIP =
  '在此发布保洁信息，您指定的保洁人员会收到短信息，即使保洁人员在外操作业也能及时知道接下来的工作任务。';

type MemberOption = { id: string; displayName: string };

export interface WorkOrderFormDialogProps {
  roomId: string;
  storeId: string;
  roomLabel?: string;
  onClose: () => void;
  onCreated?: (orderNo: string) => void;
}

function nowStamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(
    now.getMinutes(),
  )}:${pad(now.getSeconds())}`;
}

function RequiredStar() {
  return <span className="mr-0.5 text-[#a43e42]">*</span>;
}

function useFormMembers(enabled: boolean, storeId: string) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['work-order-form-members', storeId],
    enabled,
    queryFn: async () => {
      const query = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
      return (await apiRequest<MemberOption[]>(`/api/v1/work-orders/form-members${query}`)).data;
    },
  });
  // 房间详情单测的 useQuery 会返回房间弹窗对象；这里必须防御，不能把未就绪当成无员工。
  const members = Array.isArray(data) ? (data as MemberOption[]) : [];
  return {
    members,
    loading: Boolean(isLoading),
    failed: Boolean(error),
  };
}

function DialogShell({
  title,
  testId,
  children,
  footer,
}: {
  title: string;
  testId: string;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  useEffect(() => {
    // 嵌套登记弹窗打开时，Escape 不得继续冒泡关闭父级房间详情，
    // 否则子表单卸载后会跳过成功回调与详情刷新。
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <form
        data-testid={testId}
        onSubmit={(event) => event.preventDefault()}
        className="max-h-[88vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
      >
        <h3 className="text-[16px] font-semibold text-[#191b2e]">{title}</h3>
        {children}
        {footer}
      </form>
    </div>
  );
}

export function VacantRepairDialog({ roomId, storeId, roomLabel, onClose, onCreated }: WorkOrderFormDialogProps) {
  const { profile } = useAuth();
  const queryClient = useQueryClient();
  const { members, loading: membersLoading, failed: membersFailed } = useFormMembers(true, storeId);
  const [registeredAt] = useState(nowStamp);
  const [expectedDate, setExpectedDate] = useState('');
  const [timeSlot, setTimeSlot] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [itemGroup, setItemGroup] = useState('');
  const [itemName, setItemName] = useState('');
  const [responsibility, setResponsibility] = useState('');
  const [butlerId, setButlerId] = useState('');
  const [description, setDescription] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const mountedRef = useRef(true);
  const itemOptions = REPAIR_ITEM_GROUPS.find((group) => group.label === itemGroup)?.items ?? [];

  useEffect(() => {
    // React 严格模式会先卸载再挂载；再次挂载时必须恢复，否则提交成功回调被当成已卸载。
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = async () => {
    setError(null);
    setNotice(null);
    if (!expectedDate) {
      setError('请选择期望时间');
      return;
    }
    if (!assigneeId) {
      setError('请选择维修人');
      return;
    }
    if (!responsibility) {
      setError('请选择责任归属');
      return;
    }
    if (!description.trim()) {
      setError('请填写报修事件');
      return;
    }
    if (!storeId) {
      setError('缺少门店信息，无法提交');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ orderNo: string }>('/api/v1/work-orders', {
        method: 'POST',
        body: {
          storeId,
          roomId,
          kind: 'REPAIR',
          source: 'PC',
          categoryCode: '空置维修',
          repairItemLabel: itemGroup && itemName ? `${itemGroup}/${itemName}` : null,
          timeSlot: timeSlot || null,
          description: description.trim(),
          expectedVisitAt: `${expectedDate}T00:00:00.000Z`,
          directEnterRepair: false,
          responsibility,
          assigneeMemberId: assigneeId,
          butlerMemberId: butlerId || null,
          collectCost: '0.00',
          partsCost: '0.00',
        },
      });
      await queryClient.invalidateQueries({ queryKey: ['work-orders'] });
      await queryClient.invalidateQueries({ queryKey: ['work-orders-summary'] });
      if (!mountedRef.current) return;
      onCreated?.(res.data?.orderNo ?? '');
      onClose();
    } catch (err) {
      if (mountedRef.current) setError((err as Error).message);
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <DialogShell
      title="空置维修"
      testId="vacant-repair-dialog"
      footer={
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="mw-btn mw-btn-outline disabled:cursor-not-allowed disabled:opacity-60"
          >
            关闭
          </button>
          <button type="button" disabled={submitting} onClick={() => void submit()} className="mw-btn mw-btn-primary">
            {submitting ? '提交中...' : '确认'}
          </button>
        </div>
      }
    >
      <p className="sr-only">{roomLabel}</p>
      {error && (
        <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{error}</div>
      )}
      {notice && (
        <div className="rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-3 py-2 text-[12px] text-[#216c54]">{notice}</div>
      )}

      <label className="block space-y-1" data-wo-field="报修时间">
        <span className="text-[#526077]">报修时间</span>
        <input readOnly value={registeredAt} className="mw-input w-full bg-[#f7f9fc]" aria-label="报修时间" />
      </label>
      <label className="block space-y-1" data-wo-field="登记人">
        <span className="text-[#526077]">登记人</span>
        <input readOnly value={profile?.displayName ?? '—'} className="mw-input w-full bg-[#f7f9fc]" aria-label="登记人" />
      </label>

      <div className="space-y-1.5" data-wo-field="期望时间" data-required="true">
        <span className="text-[#526077]">
          <RequiredStar />
          期望时间
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="期望日期"
            value={expectedDate}
            onChange={(event) => {
              const next = event.target.value;
              setExpectedDate(next);
              if (!next) setTimeSlot('');
            }}
            className="mw-input"
          />
          <MwSelect
            size="sm"
            aria-label="时间段"
            disabled={!expectedDate}
            value={timeSlot}
            onChange={(event) => setTimeSlot(event.target.value)}
            className="min-w-[128px]"
          >
            <option value="">请选择</option>
            {VACANT_REPAIR_TIME_SLOTS.map((slot) => (
              <option key={slot} value={slot}>
                {slot}
              </option>
            ))}
          </MwSelect>
          {VACANT_REPAIR_QUICK_SLOTS.map((slot) => (
            <button
              key={slot}
              type="button"
              disabled={!expectedDate}
              onClick={() => setTimeSlot(slot)}
              className="mw-btn mw-btn-outline px-2 py-1 text-[11.5px] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {slot}
            </button>
          ))}
        </div>
      </div>

      <label className="block space-y-1" data-wo-field="维修人" data-required="true">
        <span className="text-[#526077]">
          <RequiredStar />
          维修人
        </span>
        <MwSelect
          size="md"
          aria-label="维修人"
          value={assigneeId}
          onChange={(event) => setAssigneeId(event.target.value)}
          disabled={membersLoading || membersFailed}
          className="w-full"
        >
          <option value="">请选择</option>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.displayName}
            </option>
          ))}
        </MwSelect>
        {membersFailed && <span className="text-[11.5px] text-[#a43e42]">人员加载失败，请稍后重试</span>}
        {!membersLoading && !membersFailed && members.length === 0 && (
          <span className="text-[11.5px] text-[#8b8fa3]">暂无可选人员</span>
        )}
      </label>

      <div className="space-y-1" data-wo-field="报修物品">
        <span className="text-[#526077]">报修物品</span>
        <div className="grid grid-cols-2 gap-2">
          <MwSelect
            size="sm"
            aria-label="报修物品分类"
            value={itemGroup}
            onChange={(event) => {
              setItemGroup(event.target.value);
              setItemName('');
            }}
            className="w-full"
          >
            <option value="">请选择</option>
            {REPAIR_ITEM_GROUPS.map((group) => (
              <option key={group.label} value={group.label}>
                {group.label}
              </option>
            ))}
          </MwSelect>
          <MwSelect
            size="sm"
            aria-label="报修物品"
            disabled={!itemGroup}
            value={itemName}
            onChange={(event) => setItemName(event.target.value)}
            className="w-full"
          >
            <option value="">请选择</option>
            {itemOptions.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </MwSelect>
        </div>
      </div>

      <div className="space-y-1.5" data-wo-field="责任归属" data-required="true">
        <span className="text-[#526077]">
          <RequiredStar />
          责任归属
        </span>
        <div role="radiogroup" aria-label="责任归属" className="flex flex-wrap gap-3">
          {RESPONSIBILITY_OPTIONS.map((option) => (
            <label key={option.value} className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                name="vacant-repair-responsibility"
                value={option.value}
                checked={responsibility === option.value}
                onChange={() => setResponsibility(option.value)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </div>

      <label className="block space-y-1" data-wo-field="工单管家">
        <span className="text-[#526077]">工单管家</span>
        <MwSelect size="md" aria-label="工单管家" value={butlerId} onChange={(event) => setButlerId(event.target.value)} className="w-full">
          <option value="">请选择</option>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.displayName}
            </option>
          ))}
        </MwSelect>
      </label>

      <label className="block space-y-1" data-wo-field="报修事件" data-required="true">
        <span className="text-[#526077]">
          <RequiredStar />
          报修事件
        </span>
        <textarea
          rows={3}
          maxLength={300}
          aria-label="报修事件"
          placeholder="报修事件限制300字以内"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          className="w-full rounded border border-[#dce4ec] p-2.5 text-[13px]"
        />
      </label>

      <div className="space-y-1.5" data-wo-field="维修图片">
        <span className="text-[#526077]">维修图片</span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled
            title="上传协议待采集"
            className="mw-btn mw-btn-outline disabled:cursor-not-allowed disabled:opacity-60"
          >
            点击上传
          </button>
          <span className="text-[11.5px] text-[#8b8fa3]">拍照/至相上传</span>
          <span className="text-[11.5px] text-[#9a5b10]">上传协议待采集，暂不可选择图片</span>
          <button type="button" disabled title="待采集" className="mw-btn mw-btn-outline disabled:cursor-not-allowed disabled:opacity-60">
            扫码微信上传
          </button>
        </div>
      </div>

      <p className="rounded-[10px] bg-[#f7f9fc] px-3 py-2 text-[12px] leading-5 text-[#526077]" data-wo-form-tip="vacant-repair">
        {VACANT_REPAIR_TIP}
      </p>
    </DialogShell>
  );
}

export function CleaningRegisterDialog({ roomId, storeId, roomLabel, onClose, onCreated }: WorkOrderFormDialogProps) {
  const { profile } = useAuth();
  const queryClient = useQueryClient();
  const { members, loading: membersLoading, failed: membersFailed } = useFormMembers(true, storeId);
  const [registeredAt] = useState(nowStamp);
  const [expectedDate, setExpectedDate] = useState('');
  const [timeSlot, setTimeSlot] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [cleaningType, setCleaningType] = useState('');
  const [responsibility, setResponsibility] = useState('TENANT');
  const [butlerId, setButlerId] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    // React 严格模式会先卸载再挂载；再次挂载时必须恢复，否则提交成功回调被当成已卸载。
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = async () => {
    setError(null);
    if (!expectedDate) {
      setError('请选择期望时间');
      return;
    }
    if (!assigneeId) {
      setError('请选择保洁人员');
      return;
    }
    if (!cleaningType) {
      setError('请选择保洁类型');
      return;
    }
    if (!responsibility) {
      setError('请选择责任归属');
      return;
    }
    if (!description.trim()) {
      setError('请填写保洁详情');
      return;
    }
    if (!storeId) {
      setError('缺少门店信息，无法提交');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ orderNo: string }>('/api/v1/work-orders', {
        method: 'POST',
        body: {
          storeId,
          roomId,
          kind: 'CLEANING',
          source: 'PC',
          categoryCode: cleaningType,
          description: description.trim(),
          expectedVisitAt: `${expectedDate}T00:00:00.000Z`,
          timeSlot: null,
          directEnterRepair: false,
          responsibility,
          assigneeMemberId: assigneeId,
          butlerMemberId: butlerId || null,
          collectCost: '0.00',
          partsCost: '0.00',
        },
      });
      await queryClient.invalidateQueries({ queryKey: ['work-orders'] });
      await queryClient.invalidateQueries({ queryKey: ['work-orders-summary'] });
      if (!mountedRef.current) return;
      onCreated?.(res.data?.orderNo ?? '');
      onClose();
    } catch (err) {
      if (mountedRef.current) setError((err as Error).message);
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <DialogShell
      title="登记保洁"
      testId="cleaning-register-dialog"
      footer={
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="mw-btn mw-btn-outline disabled:cursor-not-allowed disabled:opacity-60"
          >
            关闭
          </button>
          <button type="button" disabled={submitting} onClick={() => void submit()} className="mw-btn mw-btn-primary">
            {submitting ? '提交中...' : '确认'}
          </button>
        </div>
      }
    >
      <p className="sr-only">{roomLabel}</p>
      {error && (
        <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{error}</div>
      )}

      <label className="block space-y-1" data-wo-field="登记时间">
        <span className="text-[#526077]">登记时间</span>
        <input readOnly value={registeredAt} className="mw-input w-full bg-[#f7f9fc]" aria-label="登记时间" />
      </label>
      <label className="block space-y-1" data-wo-field="登记人">
        <span className="text-[#526077]">登记人</span>
        <input readOnly value={profile?.displayName ?? '—'} className="mw-input w-full bg-[#f7f9fc]" aria-label="登记人" />
      </label>

      <div className="space-y-1.5" data-wo-field="期望时间" data-required="true">
        <span className="text-[#526077]">
          <RequiredStar />
          期望时间
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="期望日期"
            value={expectedDate}
            onChange={(event) => {
              const next = event.target.value;
              setExpectedDate(next);
              if (!next) setTimeSlot('');
            }}
            className="mw-input"
          />
          <MwSelect
            size="sm"
            aria-label="时间段"
            disabled={!expectedDate}
            value={timeSlot}
            onChange={(event) => setTimeSlot(event.target.value)}
            className="min-w-[128px]"
          >
            {expectedDate ? (
              <option value="">无数据</option>
            ) : (
              <option value="">请先选择日期</option>
            )}
          </MwSelect>
        </div>
      </div>

      <label className="block space-y-1" data-wo-field="保洁人员" data-required="true">
        <span className="text-[#526077]">
          <RequiredStar />
          保洁人员
        </span>
        <MwSelect
          size="md"
          aria-label="保洁人员"
          value={assigneeId}
          onChange={(event) => setAssigneeId(event.target.value)}
          disabled={membersLoading || membersFailed}
          className="w-full"
        >
          <option value="">请选择</option>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.displayName}
            </option>
          ))}
        </MwSelect>
        {membersFailed && <span className="text-[11.5px] text-[#a43e42]">人员加载失败，请稍后重试</span>}
        {!membersLoading && !membersFailed && members.length === 0 && (
          <span className="text-[11.5px] text-[#8b8fa3]">暂无可选人员</span>
        )}
      </label>

      <label className="block space-y-1" data-wo-field="保洁类型" data-required="true">
        <span className="text-[#526077]">
          <RequiredStar />
          保洁类型
        </span>
        <MwSelect size="md" aria-label="保洁类型" value={cleaningType} onChange={(event) => setCleaningType(event.target.value)} className="w-full">
          <option value="">请选择</option>
          {CLEANING_FORM_TYPE_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </MwSelect>
      </label>

      <div className="space-y-1.5" data-wo-field="责任归属" data-required="true">
        <span className="text-[#526077]">
          <RequiredStar />
          责任归属
        </span>
        <div role="radiogroup" aria-label="责任归属" className="flex flex-wrap gap-3">
          {RESPONSIBILITY_OPTIONS.map((option) => (
            <label key={option.value} className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                name="cleaning-register-responsibility"
                value={option.value}
                checked={responsibility === option.value}
                onChange={() => setResponsibility(option.value)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </div>

      <label className="block space-y-1" data-wo-field="工单管家">
        <span className="text-[#526077]">工单管家</span>
        <MwSelect size="md" aria-label="工单管家" value={butlerId} onChange={(event) => setButlerId(event.target.value)} className="w-full">
          <option value="">请选择</option>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.displayName}
            </option>
          ))}
        </MwSelect>
      </label>

      <label className="block space-y-1" data-wo-field="保洁详情" data-required="true">
        <span className="text-[#526077]">
          <RequiredStar />
          保洁详情
        </span>
        <textarea
          rows={3}
          maxLength={300}
          aria-label="保洁详情"
          placeholder="限制300以内"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          className="w-full rounded border border-[#dce4ec] p-2.5 text-[13px]"
        />
      </label>

      <div className="space-y-1.5" data-wo-field="保洁图片">
        <span className="text-[#526077]">保洁图片</span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled
            title="上传协议待采集"
            className="mw-btn mw-btn-outline disabled:cursor-not-allowed disabled:opacity-60"
          >
            点击上传
          </button>
          <span className="text-[11.5px] text-[#8b8fa3]">拍照/至相上传</span>
          <span className="text-[11.5px] text-[#9a5b10]">上传协议待采集，暂不可选择图片</span>
          <button type="button" disabled title="待采集" className="mw-btn mw-btn-outline disabled:cursor-not-allowed disabled:opacity-60">
            扫码微信上传
          </button>
        </div>
      </div>

      <p className="rounded-[10px] bg-[#f7f9fc] px-3 py-2 text-[12px] leading-5 text-[#526077]" data-wo-form-tip="cleaning-register">
        {CLEANING_REGISTER_TIP}
      </p>
    </DialogShell>
  );
}
