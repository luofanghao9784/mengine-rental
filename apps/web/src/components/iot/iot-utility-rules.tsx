'use client';

import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { z } from 'zod';
import type { UpsertUtilityRuleRequestSchema } from '@mengine/contracts';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { apiRequest } from '@/lib/api';
import { IOT_DEVICE_TYPE_LABELS } from '@/lib/labels';
import { NotifyRoles } from './iot-device-details';
import type { NotifyRole } from './iot-shared';

type UtilityRule = z.output<typeof UpsertUtilityRuleRequestSchema> & {
  id: string;
  abnormalNotifyRoles: NotifyRole[];
};

const scopeLabels = { COMPANY: '公司', STORE: '门店', COMMUNITY: '小区', ROOM: '房间' };

export function IotUtilityRules({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const key = ['iot-utility-rules'];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => (await apiRequest<UtilityRule[]>('/api/v1/iot/utility-rules')).data,
  });
  const save = useMutation({
    mutationFn: (body: UtilityRule) => apiRequest('/api/v1/iot/utility-rules', { method: 'PUT', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });

  return (
    <QftDetailModal open title="水电规则" maxWidthClass="max-w-2xl" onClose={onClose}>
      <div className="space-y-3 text-[13px]">
        <button type="button" className="mw-btn mw-btn-outline" disabled>欠费断电检查 · 未接入真实设备</button>
        {query.isPending && <p>正在加载...</p>}
        {query.error && <p role="alert">{query.error.message}</p>}
        {save.error && <p role="alert">{save.error.message}</p>}
        {save.isSuccess && <p role="status">已保存水电规则</p>}
        {query.data?.length === 0 && <p>暂无水电规则</p>}
        {query.data?.map((rule) => (
          <fieldset key={rule.id} disabled={save.isPending} className="space-y-2 rounded-lg border p-3">
            <legend className="font-semibold">
              {IOT_DEVICE_TYPE_LABELS[rule.utilityType] ?? rule.utilityType} · {scopeLabels[rule.scopeType]}
            </legend>
            <p>基础 ¥{rule.basePrice} + 附加 ¥{rule.surchargePrice}{rule.hotWaterPrice ? ` · 热水 ¥${rule.hotWaterPrice}` : ''}</p>
            <div className="flex flex-wrap gap-3">
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={rule.billOverduePowerOff}
                  onChange={(event) => save.mutate({ ...rule, billOverduePowerOff: event.target.checked })}
                />
                账单逾期 {rule.billOverdueDays} 天自动断电
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={rule.lowPowerProtectionEnabled}
                  onChange={(event) => save.mutate({ ...rule, lowPowerProtectionEnabled: event.target.checked })}
                />
                夜间保电（{rule.protectionStartHour}:00 – {rule.protectionEndHour}:00）
              </label>
              {rule.utilityType === 'COLD_WATER_METER' && (
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={rule.controlElectricOnWaterDebt}
                    onChange={(event) => save.mutate({ ...rule, controlElectricOnWaterDebt: event.target.checked })}
                  />
                  欠水费联动电表断电
                </label>
              )}
            </div>
            <NotifyRoles value={rule.abnormalNotifyRoles} onChange={(roles) => save.mutate({ ...rule, abnormalNotifyRoles: roles })} />
          </fieldset>
        ))}
      </div>
    </QftDetailModal>
  );
}
