'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MwSelect } from '@/components/mw-select';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';
import { SHIFT_TYPE_LABELS } from '@/lib/labels';
import type { WorkOrderStoreOption } from './repair-tab';

export const WORK_ORDER_SETTINGS_TABS = [
  { id: 'SCHEDULE', label: '维修保洁排班' },
  { id: 'SMS', label: '短信设置' },
  { id: 'BASE', label: '基础设置' },
] as const;

export type WorkOrderSettingsTabId = (typeof WORK_ORDER_SETTINGS_TABS)[number]['id'];

/** 全房通 9.4 设置页 · 短信设置：8 个模板与默认正文原文。 */
export const WORK_ORDER_SMS_TEMPLATES = [
  {
    key: 'vacant-repair',
    name: '空置维修',
    content: '你有新的空置维修任务，维修编号：#number#，地址：#address#，事件：#event#，发布人：#name#。',
  },
  {
    key: 'tenant-repair',
    name: '租客报修',
    content:
      '尊敬的#name#客户，您的报修事件已开始办理，请与我公司的维修师傅电话#phone#联系具体上门时间，谢谢。',
  },
  {
    key: 'repair-staff',
    name: '维修人员',
    content:
      '你有新的维修任务，维修编号：#number#，地址：#address#， 事件：#event#，客户电话：#phone#，发布人：#name#。',
  },
  {
    key: 'vacant-cleaning',
    name: '空房保洁',
    content:
      '保洁编号：#number#，保洁地址：#address#，保洁类型：#cleanupType#，付费人：#charge#，保洁详细：#event#，发布人：#name#。',
  },
  {
    key: 'scheduled-cleaning',
    name: '定时保洁',
    content:
      '保洁编号：#number#，保洁地址：#address#，保洁类型：#cleanupType#，付费人：#charge#，保洁详细：#event#，发布人：#name#。',
  },
  {
    key: 'paid-cleaning',
    name: '收费保洁',
    content:
      '保洁编号：#number#，保洁地址：#address#，保洁类型：#cleanupType#，付费人：#charge#，租客电话：#tenantPhone#[#tenantName#]，保洁详细：#event#，发布人：#name#。',
  },
  {
    key: 'public-repair',
    name: '公区维修',
    content: '你有新的公区维修任务，维修编号：#number#，地址：#address#，事件：#event#，发布人：#name#。',
  },
  {
    key: 'custom-cleaning',
    name: '自定义保洁',
    content:
      '保洁编号：#number#，保洁地址：#address#，保洁类型：#cleanupType#，付费人：#charge#，租客电话：#tenantPhone#[#tenantName#]，保洁详细：#event#，发布人：#name#。',
  },
] as const;

export const WORK_ORDER_SMS_TRIGGER_MODE = '设置后手动发送';
export const WORK_ORDER_SMS_SCENES = '查看';
export const WORK_ORDER_SMS_ACTIONS = ['预览', '修改', '还原', '模拟发送'] as const;
export const WORK_ORDER_SMS_TIP =
  '上面的短信模板意味着本版块中有需要发送短信的地方，但是发送短信会按条收费（具体可到左侧“商务中心”购买），当然，您可以决定“关闭”或“开启”本功能，具体是哪些地方需要发送，请点击“应用场景”查看。当你修改了模板后，可能最后不满意了，可以点击“还原”恢复为我们为您默认的初始模板。由于短信受到通信管理部门严格监管，有些敏感词语是无法发送的，所以，在模板设置好之后，最好点击“模拟发送”看是否能收到信息，如收到，则代表模板没有问题。';

export const WORK_ORDER_BASE_SETTING_TEXTS = {
  section: '审核设置',
  item: '员工登记审核',
  switch: '维修、保洁登记后需审核',
  sampleLink: '查看示例图',
  effect: '开启后，员工通过 PC、APP 登记的维修、保洁工单，审核通过后才能领取处理。',
  scope: '保存后仅对新工单生效，已有待审、驳回单仍需审核。',
} as const;

const WEEK_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

interface ShiftPlanRow {
  id: string;
  storeId: string | null;
  shiftDate: string | null;
  shiftType: 'MORNING' | 'AFTERNOON' | 'NIGHT' | 'FULL_DAY';
  startTime: string;
  endTime: string;
  workOrderKinds: string[];
  isActive: boolean;
}

interface ShiftPlanListData {
  items: ShiftPlanRow[];
}

interface EffectiveRule {
  ruleKey: string;
  effectiveValue: Record<string, unknown>;
}

function mondayOfWeek(now: Date): Date {
  const day = now.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff);
}

function dateKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function ScheduleSettings({ stores }: { stores: WorkOrderStoreOption[] }) {
  const [kind, setKind] = useState<'REPAIR' | 'CLEANING'>('REPAIR');
  const [storeId, setStoreId] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const { data } = useQuery({
    queryKey: ['work-order-settings-shift-plans'],
    queryFn: async () => (await apiRequest<ShiftPlanListData>('/api/v1/work-orders/shift-plans')).data,
  });
  const plans = Array.isArray(data?.items) ? data.items : [];
  const week = useMemo(() => {
    const monday = mondayOfWeek(new Date());
    return WEEK_LABELS.map((label, index) => {
      const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index);
      return { label, date: dateKey(date) };
    });
  }, []);
  const shownStores = storeId ? stores.filter((store) => store.id === storeId) : stores;

  const cellText = (store: WorkOrderStoreOption, date: string) => {
    const hits = plans.filter(
      (plan) =>
        (plan.storeId === store.id || plan.storeId == null) &&
        plan.shiftDate === date &&
        (plan.workOrderKinds ?? []).includes(kind),
    );
    // 全公司通用排班（storeId = null）也要落到每个店面；有效班次优先，停用班次不得盖住有效班次。
    const hit =
      hits.find((plan) => plan.isActive && plan.storeId === store.id) ??
      hits.find((plan) => plan.isActive) ??
      hits.find((plan) => plan.storeId === store.id) ??
      hits[0];
    if (!hit) return '暂未设置';
    return `${SHIFT_TYPE_LABELS[hit.shiftType] ?? hit.shiftType} ${hit.startTime}-${hit.endTime}`;
  };

  return (
    <div className="space-y-3" data-testid="work-order-schedule-settings">
      <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
        {(['REPAIR', 'CLEANING'] as const).map((value) => (
          <label key={value} className="inline-flex cursor-pointer items-center gap-1.5">
            <input type="radio" name="work-order-schedule-kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
            <span>{value === 'REPAIR' ? '维修排班' : '保洁排班'}</span>
          </label>
        ))}
        <div className="flex items-center gap-1">
          <span className="text-[#647189]">店面:</span>
          <MwSelect size="xs" aria-label="排班店面" value={storeId} onChange={(event) => setStoreId(event.target.value)} className="min-w-[140px]">
            <option value="">全部店面</option>
            {stores.map((store) => (
              <option key={store.id} value={store.id}>
                {store.storeName}
              </option>
            ))}
          </MwSelect>
        </div>
        <button
          type="button"
          title="待采集"
          className="mw-btn mw-btn-outline"
          onClick={() => setNotice('班次设置待采集')}
        >
          班次设置
        </button>
        {notice && <span className="text-[11.5px] text-[#8b8fa3]" role="status">{notice}</span>}
      </div>
      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
        <table className="mw-qft-table min-w-[880px]">
          <thead>
            <tr>
              <th>店面</th>
              {week.map((day) => (
                <th key={day.label}>{day.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shownStores.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-[#8b8fa3]">
                  暂未设置
                </td>
              </tr>
            ) : (
              shownStores.map((store) => (
                <tr key={store.id}>
                  <td>{store.storeName}</td>
                  {week.map((day) => (
                    <td key={day.label} className="whitespace-nowrap text-[#526077]">
                      {cellText(store, day.date)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SmsSettings() {
  const [contents, setContents] = useState<Record<string, string>>(() =>
    Object.fromEntries(WORK_ORDER_SMS_TEMPLATES.map((template) => [template.key, template.content])),
  );
  const [statuses, setStatuses] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(WORK_ORDER_SMS_TEMPLATES.map((template) => [template.key, true])),
  );
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const activeTemplate = WORK_ORDER_SMS_TEMPLATES.find((template) => template.key === previewKey) ?? null;

  return (
    <div className="space-y-3" data-testid="work-order-sms-settings">
      {notice && (
        <div className="rounded-[10px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2 text-[12px] text-[#9a5b10]" role="status">
          {notice}
        </div>
      )}
      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
        <table className="mw-qft-table min-w-[1040px]">
          <thead>
            <tr>
              <th>模板名称</th>
              <th>模板内容</th>
              <th>触发模式</th>
              <th>应用场景</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {WORK_ORDER_SMS_TEMPLATES.map((template) => (
              <tr key={template.key}>
                <td className="whitespace-nowrap font-medium text-[#191b2e]">{template.name}</td>
                <td className="max-w-[360px] text-[#526077]">{contents[template.key]}</td>
                <td className="whitespace-nowrap">{WORK_ORDER_SMS_TRIGGER_MODE}</td>
                <td className="whitespace-nowrap">
                  <span className="text-[#245ce5]">{WORK_ORDER_SMS_SCENES}</span>
                </td>
                <td className="whitespace-nowrap">
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      aria-label={`${template.name}状态`}
                      checked={statuses[template.key]}
                      onChange={(event) =>
                        setStatuses({ ...statuses, [template.key]: event.target.checked })
                      }
                    />
                    <span>{statuses[template.key] ? '开启' : '关闭'}</span>
                  </label>
                </td>
                <td className="whitespace-nowrap">
                  <div className="flex items-center gap-1">
                    <button type="button" className="mw-qft-btn-view" onClick={() => setPreviewKey(template.key)}>
                      预览
                    </button>
                    <button
                      type="button"
                      className="mw-qft-btn-view"
                      onClick={() => {
                        setEditingKey(template.key);
                        setDraft(contents[template.key]);
                      }}
                    >
                      修改
                    </button>
                    <button
                      type="button"
                      className="mw-qft-btn-view"
                      onClick={() => {
                        setContents({ ...contents, [template.key]: template.content });
                        setNotice(`已还原「${template.name}」为默认模板`);
                      }}
                    >
                      还原
                    </button>
                    <button
                      type="button"
                      className="mw-qft-btn-view"
                      onClick={() => setNotice('模拟发送未接入，未发出任何短信')}
                    >
                      模拟发送
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-right text-[12px] text-[#8b8fa3]" data-testid="work-order-sms-pagination">
        第 1 页/共 {WORK_ORDER_SMS_TEMPLATES.length} 条
      </p>
      {activeTemplate && (
        <div className="space-y-2 rounded-[14px] border border-[#dce4ec] bg-[#f8fbff] p-4 text-[12.5px]" data-testid="work-order-sms-preview">
          <div className="flex items-center justify-between">
            <strong className="text-[#191b2e]">模板预览 · {activeTemplate.name}</strong>
            <button type="button" className="mw-btn mw-btn-outline px-2.5 py-1 text-[11.5px]" onClick={() => setPreviewKey(null)}>
              关闭预览
            </button>
          </div>
          <p className="text-[#526077]">{contents[activeTemplate.key]}</p>
        </div>
      )}
      {editingKey && (
        <div className="space-y-2 rounded-[14px] border border-[#dce4ec] bg-white p-4 text-[12.5px]" data-testid="work-order-sms-editor">
          <strong className="text-[#191b2e]">
            修改模板 · {WORK_ORDER_SMS_TEMPLATES.find((template) => template.key === editingKey)?.name}
          </strong>
          <textarea
            rows={4}
            aria-label="模板内容"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className="w-full rounded border border-[#dce4ec] p-2.5 text-[13px]"
          />
          <div className="flex justify-end gap-2">
            <button type="button" className="mw-btn mw-btn-outline" onClick={() => setEditingKey(null)}>
              取消
            </button>
            <button
              type="button"
              className="mw-btn mw-btn-primary"
              onClick={() => {
                setContents({ ...contents, [editingKey]: draft });
                setEditingKey(null);
                setNotice('模板已保存到本地，可点「还原」恢复默认');
              }}
            >
              保存
            </button>
          </div>
        </div>
      )}
      <p className="rounded-[10px] bg-[#f7f9fc] px-3 py-2 text-[12px] leading-5 text-[#526077]" data-wo-sms-tip="true">
        {WORK_ORDER_SMS_TIP}
      </p>
    </div>
  );
}

function BaseSettings() {
  const { profile } = useAuth();
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data, isLoading, error: queryError } = useQuery({
    queryKey: ['work-order-audit-rule', profile?.companyId],
    enabled: Boolean(profile?.companyId),
    queryFn: async () =>
      (await apiRequest<EffectiveRule[]>('/api/v1/rules/effective?ruleDomain=AUDIT_GATE')).data,
  });
  const dataReady = Array.isArray(data);
  const notReady = Boolean(isLoading) || !dataReady;
  const rule = dataReady ? data.find((item) => item.ruleKey === 'contract_gates') : undefined;

  useEffect(() => {
    if (!dataReady) return;
    const payload = rule?.effectiveValue ?? {};
    setEnabled(payload.repairPreAudit === true);
  }, [dataReady, rule]);

  const save = async () => {
    setNotice(null);
    setError(null);
    if (!profile?.companyId) {
      setError('缺少公司信息，无法保存');
      return;
    }
    if (notReady || queryError) {
      setError('审核规则未就绪或无权读取，暂不可保存');
      return;
    }
    try {
      // 只提交本页负责的 repairPreAudit，由服务端按键合并，避免整包覆盖 contract_gates。
      await apiRequest(`/api/v1/rules/COMPANY/${profile.companyId}`, {
        method: 'PUT',
        body: {
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
          rulePayload: { repairPreAudit: enabled },
          mergeRulePayload: true,
        },
      });
      // 保存后让规则查询缓存失效，切走再回来读到的是新值而不是旧快照。
      await queryClient.invalidateQueries({ queryKey: ['work-order-audit-rule'] });
      setNotice('已保存，仅对新工单生效');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-3 text-[12.5px]" data-testid="work-order-base-settings">
      <section className="space-y-2 rounded-[14px] border border-[#e5ebf3] bg-white p-4">
        <h3 className="text-[13px] font-semibold text-[#191b2e]">{WORK_ORDER_BASE_SETTING_TEXTS.section}</h3>
        <div className="text-[#526077]">{WORK_ORDER_BASE_SETTING_TEXTS.item}</div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              aria-label={WORK_ORDER_BASE_SETTING_TEXTS.switch}
              checked={enabled}
              disabled={notReady || Boolean(queryError)}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            <span className="text-[#191b2e]">{WORK_ORDER_BASE_SETTING_TEXTS.switch}</span>
          </label>
          <button type="button" disabled title="待采集" className="text-[#245ce5] underline disabled:cursor-not-allowed disabled:text-[#8b8fa3] disabled:no-underline">
            {WORK_ORDER_BASE_SETTING_TEXTS.sampleLink}
          </button>
          <span className="text-[11.5px] text-[#8b8fa3]">（示例图待采集）</span>
        </div>
        <p className="text-[#526077]">{WORK_ORDER_BASE_SETTING_TEXTS.effect}</p>
        <p className="text-[#526077]">{WORK_ORDER_BASE_SETTING_TEXTS.scope}</p>
        {isLoading && (
          <p className="text-[#8b8fa3]" role="status">
            规则读取中（未就绪），暂不可保存
          </p>
        )}
        {!isLoading && !queryError && !dataReady && (
          <p className="text-[#8b8fa3]" role="status">
            规则未就绪，暂不可保存
          </p>
        )}
        {queryError && (
          <p className="text-[#a43e42]" role="alert">
            无权读取或读取失败，暂不可保存
          </p>
        )}
        {!isLoading && !queryError && dataReady && (
          <p className="text-[#526077]" data-testid="work-order-audit-rule-state">
            当前规则：{rule ? (enabled ? '开启' : '关闭') : '关闭（未配置）'}
          </p>
        )}
        {notice && <p className="text-[#216c54]" role="status">{notice}</p>}
        {error && <p className="text-[#a43e42]" role="alert">{error}</p>}
        <div>
          <button
            type="button"
            className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-60"
            disabled={notReady || Boolean(queryError)}
            onClick={() => void save()}
          >
            保存
          </button>
        </div>
      </section>
    </div>
  );
}

export function WorkOrderSettings({
  stores,
  onBack,
}: {
  stores: WorkOrderStoreOption[];
  onBack: () => void;
}) {
  const [tab, setTab] = useState<WorkOrderSettingsTabId>('SCHEDULE');
  return (
    <div data-testid="work-order-settings">
      <div className="mw-saas-sheet-filters text-[12.5px] text-[#526077]" data-testid="work-order-settings-breadcrumb">
        <button type="button" className="text-[#245ce5] hover:underline" onClick={onBack}>
          维修保洁
        </button>
        <span className="mx-1">·</span>
        <span>设置</span>
      </div>
      <div className="flex items-center gap-6 px-4 pt-2" role="tablist" aria-label="维修保洁设置">
        {WORK_ORDER_SETTINGS_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            data-settings-tab={item.id}
            onClick={() => setTab(item.id)}
            className={`relative whitespace-nowrap py-1.5 text-[13.5px] transition ${
              tab === item.id
                ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:-bottom-[10px] after:h-[2px] after:bg-[#245ce5]'
                : 'text-[#526077] hover:text-[#191b2e]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="p-4">
        {tab === 'SCHEDULE' && <ScheduleSettings stores={stores} />}
        {tab === 'SMS' && <SmsSettings />}
        {tab === 'BASE' && <BaseSettings />}
      </div>
    </div>
  );
}
