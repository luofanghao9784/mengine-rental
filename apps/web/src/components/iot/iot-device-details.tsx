'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import { IOT_METER_EVENT_LABELS, IOT_NOTIFY_ROLE_LABELS } from '@/lib/labels';
import {
  SelectFilter,
  TextFilter,
  iotRoomLabel,
  useIotPermissions,
  useIotRooms,
  useRefreshIotList,
  type IotDeviceRow,
  type NotifyRole,
} from './iot-shared';

export function NotifyRoles({
  value, onChange,
}: {
  value: NotifyRole[];
  onChange: (value: NotifyRole[]) => void;
}) {
  const roles: NotifyRole[] = ['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN'];
  return (
    <fieldset className="flex flex-wrap gap-3">
      <legend className="mb-1 font-medium">异常通知角色</legend>
      {roles.map((role) => (
        <label key={role} className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={value.includes(role)}
            onChange={(event) => onChange(event.target.checked ? [...value, role] : value.filter((item) => item !== role))}
          />
          {IOT_NOTIFY_ROLE_LABELS[role]}
        </label>
      ))}
    </fieldset>
  );
}

export function IotUnbindDialog({
  row, onClose, onUnbound,
}: {
  row: IotDeviceRow;
  onClose: () => void;
  onUnbound: () => void;
}) {
  const refresh = useRefreshIotList();
  const unbind = useMutation({
    mutationFn: () => apiRequest(`/api/v1/iot/devices/${row.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      onUnbound();
      await refresh();
    },
  });
  return (
    <MwConfirmDialog
      open
      title="确认解绑智能设备"
      description={`确认删除设备 ${row.deviceSerialNo} 的本地绑定记录？`}
      confirmText="确认解绑"
      loading={unbind.isPending}
      error={unbind.error?.message}
      onConfirm={unbind.mutate}
      onCancel={onClose}
    />
  );
}

type DetailTab = 'overview' | 'settings' | 'notify' | 'passwords' | 'records' | 'recharge';

export function IotDetailDialog({
  row, initialTab = 'overview', onClose,
}: {
  row: IotDeviceRow;
  initialTab?: DetailTab;
  onClose: () => void;
}) {
  const { canManage } = useIotPermissions();
  const [active, setActive] = useState<DetailTab>(initialTab);
  const isLock = row.deviceType === 'SMART_LOCK';
  const isMeter = row.deviceType.endsWith('_METER');
  const tabs: { key: DetailTab; label: string }[] = [{ key: 'overview', label: '设备信息' }];
  if (canManage) {
    tabs.push({ key: 'settings', label: '参数设置' }, { key: 'notify', label: '通知接收人预览' });
    if (isLock) tabs.push({ key: 'passwords', label: '门锁密码' });
    if (isMeter) tabs.push({ key: 'recharge', label: '充值' }, { key: 'records', label: '充值与抄表记录' });
  }
  const selected = tabs.find((tab) => tab.key === active)?.key ?? 'overview';

  return (
    <QftDetailModal
      open
      title="设备详情"
      subtitle={row.deviceSerialNo}
      maxWidthClass="max-w-2xl"
      tabs={tabs}
      activeTab={selected}
      onTabChange={(key) => setActive(tabs.find((tab) => tab.key === key)?.key ?? 'overview')}
      onClose={onClose}
    >
      {selected === 'overview' && (
        <dl className="space-y-2 text-[13px] text-[#3b4459]">
          <div>设备编号：{row.deviceSerialNo}</div>
          <div>绑定房源：{row.roomLabel || '—'}</div>
          <div>设备品牌：{row.brandName}</div>
          <div>管家：{row.butlerName || '—'}</div>
          {isMeter && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="mw-btn mw-btn-outline" disabled>
                {row.deviceType === 'ELECTRICITY_METER' ? '通断电' : '通断水'} · 未接入
              </button>
            </div>
          )}
        </dl>
      )}
      {selected === 'settings' && <DeviceSettings row={row} onSaved={onClose} />}
      {selected === 'notify' && <NotifyTargets id={row.id} />}
      {selected === 'passwords' && <LockPasswords id={row.id} />}
      {selected === 'records' && <MeterRecords id={row.id} />}
      {selected === 'recharge' && <RechargeForm row={row} />}
    </QftDetailModal>
  );
}

function DeviceSettings({ row, onSaved }: { row: IotDeviceRow; onSaved: () => void }) {
  const { canSeeHousing } = useIotPermissions();
  const rooms = useIotRooms(canSeeHousing);
  const refresh = useRefreshIotList();
  const [roomId, setRoomId] = useState(row.roomId ?? '');
  const [name, setName] = useState(row.deviceName ?? '');
  const [payModel, setPayModel] = useState(row.payModel ?? '');
  const [unitPrice, setUnitPrice] = useState(row.unitPrice ?? '');
  const [unpaid, setUnpaid] = useState(row.unpaidQuantity ?? '');
  const [autoAuthorize, setAutoAuthorize] = useState(row.autoAuthorizeFlag);
  const [roles, setRoles] = useState<NotifyRole[]>(row.abnormalNotifyRoles ?? ['BUTLER']);
  const isMeter = row.deviceType.endsWith('_METER');
  const roomOptions = (rooms.data ?? []).map((room) => ({ value: room.id, label: iotRoomLabel(room) }));
  if (row.roomId && !roomOptions.some(({ value }) => value === row.roomId)) {
    roomOptions.unshift({ value: row.roomId, label: row.roomLabel || '当前绑定房间' });
  }

  const save = useMutation({
    mutationFn: () => apiRequest(`/api/v1/iot/devices/${row.id}`, {
      method: 'PATCH',
      body: {
        ...(canSeeHousing && roomId !== (row.roomId ?? '') ? { roomId: roomId || null } : {}),
        deviceName: name.trim() || undefined,
        abnormalNotifyRoles: roles,
        ...(isMeter
          ? { payModel: payModel || null, unitPrice: unitPrice.trim() || null, unpaidQuantity: unpaid.trim() || null }
          : { autoAuthorizeFlag: autoAuthorize }),
      },
    }),
    onSuccess: async () => {
      await refresh();
      onSaved();
    },
  });

  return (
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      {canSeeHousing && (
        <SelectFilter
          label="绑定房间"
          value={roomId}
          onChange={setRoomId}
          options={[{ value: '', label: '未绑定房间' }, ...roomOptions]}
        />
      )}
      <TextFilter label="设备名称" value={name} onChange={setName} placeholder="设备名称" />
      {isMeter ? (
        <>
          <SelectFilter
            label="付费模式"
            value={payModel}
            onChange={setPayModel}
            options={[
              { value: '', label: '请选择' },
              { value: 'PREPAID', label: '预付费' },
              { value: 'POSTPAID', label: '后付费' },
            ]}
          />
          <TextFilter label="单价" value={unitPrice} onChange={setUnitPrice} placeholder="单价" />
          <TextFilter label="待结算用量" value={unpaid} onChange={setUnpaid} placeholder="待结算用量" />
        </>
      ) : (
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={autoAuthorize} onChange={(event) => setAutoAuthorize(event.target.checked)} />
          租期内自动授权配置
        </label>
      )}
      <NotifyRoles value={roles} onChange={setRoles} />
      {save.error && <p role="alert">{save.error.message}</p>}
      <button type="submit" className="mw-btn mw-btn-primary" disabled={save.isPending}>保存参数</button>
    </form>
  );
}

function NotifyTargets({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ['iot-notify-targets', id],
    queryFn: async () => (await apiRequest<{
      abnormalNotifyRoles: NotifyRole[];
      recipients: { role: NotifyRole; memberId: string; displayName: string; phoneMasked: string | null }[];
    }>(`/api/v1/iot/devices/${id}/notify-targets`)).data,
  });
  if (query.isPending) return <p>正在加载...</p>;
  if (query.error) return <p role="alert">{query.error.message}</p>;
  return (
    <div className="space-y-2 text-[13px]">
      <p>已配置角色：{query.data.abnormalNotifyRoles.map((role) => IOT_NOTIFY_ROLE_LABELS[role]).join('、')}</p>
      {query.data.recipients.length ? (
        <ul className="space-y-1">
          {query.data.recipients.map((recipient) => (
            <li key={`${recipient.role}-${recipient.memberId}`}>
              {IOT_NOTIFY_ROLE_LABELS[recipient.role]} · {recipient.displayName} · {recipient.phoneMasked || '—'}
            </li>
          ))}
        </ul>
      ) : <p>当前配置下暂无通知接收人</p>}
    </div>
  );
}

function LockPasswords({ id }: { id: string }) {
  const client = useQueryClient();
  const key = ['iot-passwords', id];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => (await apiRequest<{
      id: string; holderName: string; passwordType: number; validEndAt: string; status: string;
    }[]>(`/api/v1/iot/devices/${id}/passwords`)).data,
  });
  const freeze = useMutation({
    mutationFn: (passwordId: string) => apiRequest(`/api/v1/iot/passwords/${passwordId}/toggle-freeze`, { method: 'POST' }),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });
  return (
    <div className="space-y-3 text-[13px]">
      <div className="flex flex-wrap gap-2">
        <button type="button" className="mw-btn mw-btn-outline" disabled>密码下发 · 未接入</button>
        <button type="button" className="mw-btn mw-btn-outline" disabled>真实设备冻结 · 未接入</button>
      </div>
      {query.isPending && <p>正在加载...</p>}
      {query.error && <p role="alert">{query.error.message}</p>}
      {freeze.error && <p role="alert">{freeze.error.message}</p>}
      {query.data?.length === 0 && <p>暂无门锁密码记录</p>}
      {query.data?.map((password) => (
        <div key={password.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
          <div>
            <div>{password.holderName}</div>
            <div>{password.passwordType === 1 ? '租客密码' : password.passwordType === 2 ? '管家长期密码' : '临时访客'} · 有效期至 {password.validEndAt.slice(0, 10)}</div>
            <div>本地状态：{password.status === 'FROZEN' ? '已冻结' : password.status === 'ACTIVE' ? '生效中' : password.status}</div>
          </div>
          <button
            type="button"
            className="mw-btn mw-btn-outline"
            disabled={freeze.isPending}
            onClick={() => freeze.mutate(password.id)}
          >
            {password.status === 'FROZEN' ? '解冻本地密码' : '冻结本地密码'}
          </button>
        </div>
      ))}
    </div>
  );
}

interface MeterRecord {
  id: string;
  eventType: string;
  quantityDelta: string | null;
  readingAfter: string | null;
  amountYuan: string | null;
  operatorName: string | null;
  remark: string | null;
  createdAt: string;
}

function MeterRecords({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ['iot-meter-records', id],
    queryFn: async () => (await apiRequest<MeterRecord[]>(`/api/v1/iot/devices/${id}/records`)).data,
  });
  return (
    <div className="space-y-3 text-[13px]">
      <button type="button" className="mw-btn mw-btn-outline" disabled>远程抄表 · 未接入</button>
      {query.isPending && <p>正在加载...</p>}
      {query.error && <p role="alert">{query.error.message}</p>}
      {query.data?.length === 0 && <p>暂无水电表计操作日志</p>}
      {query.data?.map((record) => (
        <div key={record.id} className="space-y-1 rounded-lg border p-3">
          <div className="font-semibold">{IOT_METER_EVENT_LABELS[record.eventType] ?? record.eventType}{record.amountYuan ? ` · ¥${record.amountYuan}` : ''}</div>
          <div>变动量：{record.quantityDelta ?? '—'} · 读数／余量：{record.readingAfter ?? '—'}</div>
          <div>{record.operatorName || '系统'} · {record.createdAt.slice(0, 19).replace('T', ' ')}</div>
          {record.remark && <div>{record.remark}</div>}
        </div>
      ))}
    </div>
  );
}

function RechargeForm({ row }: { row: IotDeviceRow }) {
  const client = useQueryClient();
  const refresh = useRefreshIotList();
  const [amount, setAmount] = useState('');
  const [quantity, setQuantity] = useState('');
  const [generateBill, setGenerateBill] = useState(true);
  const [remark, setRemark] = useState('');
  const recharge = useMutation({
    mutationFn: async () => (await apiRequest<{ generatedBill: { billCode: string } | null }>(
      `/api/v1/iot/devices/${row.id}/records`,
      {
        method: 'POST',
        body: {
          eventType: 'RECHARGE',
          amountYuan: amount.trim() ? normalizeMoneyInput(amount) : undefined,
          quantityDelta: quantity.trim() || undefined,
          generateBill,
          remark: remark.trim() || undefined,
        },
      },
    )).data,
    onSuccess: async () => {
      setAmount('');
      setQuantity('');
      setRemark('');
      await Promise.all([
        refresh(),
        client.invalidateQueries({ queryKey: ['iot-meter-records', row.id] }),
      ]);
    },
  });
  return (
    <form className="space-y-3 text-[13px]" onSubmit={(event) => { event.preventDefault(); recharge.mutate(); }}>
      <TextFilter label="充值金额（元）" value={amount} onChange={setAmount} placeholder="充值金额" />
      <TextFilter label="购买用量" value={quantity} onChange={setQuantity} placeholder="电量或水量" />
      <TextFilter label="备注" value={remark} onChange={setRemark} placeholder="备注" />
      <label className="flex items-center gap-1">
        <input type="checkbox" checked={generateBill} onChange={(event) => setGenerateBill(event.target.checked)} />
        同步向该房间租客生成「智能表充值」应收账单
      </label>
      {recharge.error && <p role="alert">{recharge.error.message}</p>}
      {recharge.isSuccess && (
        <p role="status">已完成充值与余量更新{recharge.data.generatedBill ? `，已生成账单 ${recharge.data.generatedBill.billCode}` : ''}</p>
      )}
      <button type="submit" className="mw-btn mw-btn-primary" disabled={recharge.isPending || (!amount.trim() && !quantity.trim())}>
        确认充值
      </button>
    </form>
  );
}
