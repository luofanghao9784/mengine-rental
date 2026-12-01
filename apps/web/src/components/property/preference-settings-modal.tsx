'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, SlidersHorizontal, X } from 'lucide-react';
import {
  createDefaultOverdueFeeConfig,
  normalizeOverdueFeeConfig,
  validateOverdueFeeConfig,
  type OverdueFeeBasis,
  type OverdueFeeBlock,
  type OverdueFeeConfig,
} from '@mengine/domain-rules/overdue-fee';
import { MwSelect } from '@/components/mw-select';
import { QFT_PREFERENCE_TOPICS } from '@/components/qft/qft-rent-shell-config';
import { useSessionRequest } from '@/lib/use-session-request';

export interface PreferenceTopicConfig {
  houseCodePrefix: string;
  defaultPayMethod: string;
  burnHouseWarnDays: number;
  vacantAlertDays: number;
  earnestHoldDays: number;
  earnestAutoDeduct: boolean;
  preSignAudit: boolean;
  afterSignAudit: boolean;
  billPreGenerateDays: number;
  billGraceDays: number;
  overdueFee: OverdueFeeConfig;
  pricingMode: 'FIXED' | 'TIERED';
  floorPriceGuardEnabled: boolean;
  leaseTermMinMonths: number;
  leaseTermMaxMonths: number;
  checkoutAutoClean: boolean;
  checkoutPostAudit: boolean;
  defaultPenaltyPct: number;
  iotAutoGrantLockPwd: boolean;
  iotArrearsPowerOffDays: number;
  realNameTenantRequired: boolean;
  realNameLandlordRequired: boolean;
  smsAutoRemindRent: boolean;
  wegAutoReadDaily: boolean;
  requiredContractIdCard: boolean;
  deliveryRequiredOnCheckout: boolean;
  coreMaskPhone: boolean;
  defaultFrozenCols: number;
  defaultRowDensity: 'COMPACT' | 'DEFAULT' | 'RELAXED';
}

function createDefaultPreferenceConfig(): PreferenceTopicConfig {
  return {
    houseCodePrefix: 'FY-',
    defaultPayMethod: 'monthly',
    burnHouseWarnDays: 15,
    vacantAlertDays: 7,
    earnestHoldDays: 7,
    earnestAutoDeduct: true,
    preSignAudit: false,
    afterSignAudit: true,
    billPreGenerateDays: 7,
    billGraceDays: 3,
    overdueFee: createDefaultOverdueFeeConfig(),
    pricingMode: 'FIXED',
    floorPriceGuardEnabled: true,
    leaseTermMinMonths: 1,
    leaseTermMaxMonths: 36,
    checkoutAutoClean: true,
    checkoutPostAudit: true,
    defaultPenaltyPct: 100,
    iotAutoGrantLockPwd: true,
    iotArrearsPowerOffDays: 3,
    realNameTenantRequired: true,
    realNameLandlordRequired: true,
    smsAutoRemindRent: true,
    wegAutoReadDaily: true,
    requiredContractIdCard: true,
    deliveryRequiredOnCheckout: true,
    coreMaskPhone: true,
    defaultFrozenCols: 2,
    defaultRowDensity: 'DEFAULT',
  };
}

const QFT_14_TOPICS: Array<{ key: string; title: string }> = [...QFT_PREFERENCE_TOPICS];

const OVERDUE_FEE_EXPLAIN =
  '如果选择了否，那么原有逾期费用按原有规则不变，新产生的逾期费用按新规则计算。如果选择了是，并且改动了原有规则的话，系统会按新规则重新计算逾期费用且减免费用会全部清零（例：原有逾期费用为5000元，修改后的逾期费用为3000元，原有减免费用1000元会被清零）请您谨慎操作！';

const OVERDUE_FEE_TYPE_OPTIONS: Array<{ value: 'RENT' | 'OTHER_FEE' | 'ON_ACCOUNT'; label: string }> = [
  { value: 'RENT', label: '房租' },
  { value: 'OTHER_FEE', label: '其他费' },
  { value: 'ON_ACCOUNT', label: '挂账' },
];

const OVERDUE_BASIS_OPTIONS: Array<{ value: Exclude<OverdueFeeBasis, ''>; label: string; rateKey: keyof OverdueFeeBlock['rates']; monthlyRentOnly: boolean }> = [
  { value: 'OUTSTANDING', label: '按账单待收金额', rateKey: 'outstanding', monthlyRentOnly: false },
  { value: 'RECEIVABLE', label: '按账单应收金额', rateKey: 'receivable', monthlyRentOnly: false },
  { value: 'MONTHLY_RENT', label: '按当月租金', rateKey: 'monthlyRent', monthlyRentOnly: true },
];

function OverdueFeeBlockEditor({
  block,
  allowMonthlyRent,
  namePrefix,
  heading,
  testId,
  onChange,
}: {
  block: OverdueFeeBlock;
  allowMonthlyRent: boolean;
  namePrefix: string;
  heading?: string;
  testId: string;
  onChange: (next: OverdueFeeBlock) => void;
}) {
  const options = OVERDUE_BASIS_OPTIONS.filter((option) => allowMonthlyRent || !option.monthlyRentOnly);
  return (
    <div className="space-y-2" data-testid={testId}>
      {heading && <div className="text-[12px] font-semibold text-[#191b2e]">{heading}</div>}
      <div className="flex flex-wrap items-center gap-2">
        <span>超过</span>
        <MwSelect
          size="sm"
          aria-label={`${heading ?? '逾期费'}起算时间`}
          value={block.startFrom}
          onChange={(e) => onChange({ ...block, startFrom: e.target.value as OverdueFeeBlock['startFrom'] })}
          className="w-40"
        >
          <option value="VALIDITY_START">有效期开始时间</option>
          <option value="RECEIVABLE_TIME">应收时间</option>
        </MwSelect>
        <input
          type="number"
          min={0}
          step="1"
          aria-label={`${heading ?? '逾期费'}起算天数`}
          data-testid={`${testId}-days`}
          value={block.days}
          onChange={(e) => onChange({ ...block, days: e.target.value })}
          className="h-[34px] w-20 rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
        />
        <span>天开始计算逾期费</span>
      </div>
      <div className="space-y-1">
        {options.map((option) => (
          <label key={option.value} className="flex flex-wrap items-center gap-2">
            <input
              type="radio"
              name={`${namePrefix}-basis`}
              value={option.value}
              checked={block.basis === option.value}
              onChange={() => onChange({ ...block, basis: option.value })}
              data-testid={`${testId}-basis-${option.value}`}
            />
            <span>{option.label}</span>
            <input
              type="number"
              min={0}
              step="0.01"
              aria-label={`${heading ?? '逾期费'}${option.label}费率`}
              value={block.rates[option.rateKey]}
              onChange={(e) =>
                onChange({ ...block, rates: { ...block.rates, [option.rateKey]: e.target.value } })
              }
              className="h-[30px] w-20 rounded-[6px] border border-[#dce4ec] px-2 font-mono"
            />
            <span>%/天计算</span>
          </label>
        ))}
      </div>
    </div>
  );
}

export function PreferenceSettingsModal({
  open,
  companyId,
  identityKey,
  onClose,
  onApplied,
}: {
  open: boolean;
  companyId?: string;
  /** 企业 + 成员身份键；用于隔离偏好查询缓存，换身份不串上一人的配置。 */
  identityKey?: string;
  onClose: () => void;
  onApplied?: (cfg: PreferenceTopicConfig) => void;
}) {
  const apiRequest = useSessionRequest();
  const queryClient = useQueryClient();
  const [activeTopic, setActiveTopic] = useState(QFT_14_TOPICS[0].key);
  const [form, setForm] = useState<PreferenceTopicConfig>(() => createDefaultPreferenceConfig());
  const [savedForm, setSavedForm] = useState<PreferenceTopicConfig>(() => createDefaultPreferenceConfig());
  const [hydratedScopeKey, setHydratedScopeKey] = useState<string | null>(null);
  const lastHydratedRef = useRef<{ scopeKey: string; payloadSignature: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [validationPrompt, setValidationPrompt] = useState<string | null>(null);

  const prefScopeKey = open && companyId ? `${identityKey ?? companyId}` : null;
  const {
    data: effRules,
    isPending,
    isLoading,
    isFetching,
    isError,
    error: queryError,
    refetch,
  } = useQuery({
    queryKey: ['qft-pref-rules', identityKey ?? companyId],
    enabled: Boolean(prefScopeKey),
    queryFn: async () =>
      (
        await apiRequest<Array<{ ruleKey: string; effectiveValue: Record<string, unknown> }>>(
          '/api/v1/rules/effective?ruleDomain=RENTAL_DEFAULT',
        )
      ).data,
  });

  const queryFailed = Boolean(prefScopeKey && isError);
  const queryReady = Boolean(
    prefScopeKey && !queryFailed && !isPending && !isLoading && !isFetching && Array.isArray(effRules),
  );
  const canEditAndSave = Boolean(queryReady && hydratedScopeKey === prefScopeKey);
  const foundPrefRule = Array.isArray(effRules)
    ? effRules.find((r) => r.ruleKey === 'qft_lease_preferences')
    : undefined;
  const prefPayloadSignature = queryReady
    ? JSON.stringify(foundPrefRule?.effectiveValue ?? null)
    : null;

  useEffect(() => {
    if (!open || !prefScopeKey) {
      lastHydratedRef.current = null;
      const defaults = createDefaultPreferenceConfig();
      setForm(defaults);
      setSavedForm(defaults);
      setHydratedScopeKey(null);
      setValidationPrompt(null);
      setErrorMsg(null);
      setNotice(null);
      return;
    }
    if (!queryReady || prefPayloadSignature === null) {
      if (lastHydratedRef.current?.scopeKey !== prefScopeKey) {
        lastHydratedRef.current = null;
        const defaults = createDefaultPreferenceConfig();
        setForm(defaults);
        setSavedForm(defaults);
        setHydratedScopeKey(null);
      }
      return;
    }
    if (
      lastHydratedRef.current?.scopeKey === prefScopeKey &&
      lastHydratedRef.current.payloadSignature === prefPayloadSignature
    ) {
      if (hydratedScopeKey !== prefScopeKey) {
        setHydratedScopeKey(prefScopeKey);
      }
      return;
    }
    const parsed = JSON.parse(prefPayloadSignature) as Partial<PreferenceTopicConfig> | null;
    const defaults = createDefaultPreferenceConfig();
    const next: PreferenceTopicConfig = parsed
      ? {
          ...defaults,
          ...parsed,
          overdueFee: normalizeOverdueFeeConfig(parsed.overdueFee),
        }
      : defaults;
    lastHydratedRef.current = { scopeKey: prefScopeKey, payloadSignature: prefPayloadSignature };
    setForm(next);
    setSavedForm(next);
    setHydratedScopeKey(prefScopeKey);
  }, [hydratedScopeKey, open, prefPayloadSignature, prefScopeKey, queryReady]);

  if (!open) return null;

  const handleClose = () => {
    setForm(savedForm);
    setValidationPrompt(null);
    onClose();
  };

  const handleSave = async () => {
    if (!companyId || !canEditAndSave) return;
    const next: PreferenceTopicConfig = {
      ...form,
      overdueFee: normalizeOverdueFeeConfig(form.overdueFee),
    };
    const validationMessage = validateOverdueFeeConfig(next.overdueFee);
    if (validationMessage) {
      // 采集到的「系统提示」原文；校验失败不写库，开关不会在刷新后保持开启。
      setValidationPrompt(validationMessage);
      setNotice(null);
      setErrorMsg(null);
      return;
    }
    setValidationPrompt(null);
    setSaving(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/rules/COMPANY/${companyId}`, {
        method: 'PUT',
        body: {
          ruleDomain: 'RENTAL_DEFAULT',
          ruleKey: 'qft_lease_preferences',
          rulePayload: next,
        },
      });
      setForm(next);
      setSavedForm(next);
      await queryClient.invalidateQueries({ queryKey: ['qft-pref-rules'] });
      onApplied?.(next);
      setNotice('已保存偏好设置（RENTAL_DEFAULT / qft_lease_preferences）');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const updateOverdueFee = (patch: Partial<OverdueFeeConfig>) => {
    setForm((prev) => ({ ...prev, overdueFee: { ...prev.overdueFee, ...patch } }));
  };

  const updateSeparateBlock = (key: 'rent' | 'otherFee' | 'onAccount', next: OverdueFeeBlock) => {
    setForm((prev) => ({
      ...prev,
      overdueFee: {
        ...prev.overdueFee,
        separate: { ...prev.overdueFee.separate, [key]: next },
      },
    }));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div className="flex h-[82vh] max-h-[680px] w-full max-w-4xl flex-col overflow-hidden rounded-[14px] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#e2e8f0] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-[#245ce5]" />
            <h3 className="text-[15px] font-semibold text-[#191b2e]">偏好设置（14 项业态核心配置）</h3>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg p-1 text-[#647189] hover:bg-[#f2f5fb]"
            aria-label="关闭偏好设置"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* Left 14-Topic Menu */}
          <div className="w-48 shrink-0 overflow-y-auto border-r border-[#e2e8f0] bg-[#f8fafc] py-2">
            {QFT_14_TOPICS.map((t) => {
              const active = activeTopic === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setActiveTopic(t.key)}
                  className={`flex w-full items-center border-l-2 px-4 py-2.5 text-left text-[12.5px] transition ${
                    active
                      ? 'border-[#245ce5] bg-white font-semibold text-[#245ce5]'
                      : 'border-transparent text-[#4f5368] hover:bg-white/70 hover:text-[#191b2e]'
                  }`}
                >
                  {t.title}
                </button>
              );
            })}
          </div>

          {/* Right Config Panel */}
          <div className="flex-1 overflow-y-auto p-5 text-[12.5px]">
            {queryFailed && (
              <div
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]"
                data-testid="preference-load-error"
              >
                <span>
                  企业偏好配置读取失败（{(queryError as Error | undefined)?.message || '请检查网络或权限'}），已禁用编辑与保存以避免覆盖已有配置
                </span>
                <button
                  type="button"
                  onClick={() => void refetch()}
                  className="rounded-[6px] border border-[#f3c9cb] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#a43e42] hover:bg-[#fff0ef]"
                >
                  重新加载
                </button>
              </div>
            )}
            {!queryFailed && !canEditAndSave && (
              <div
                className="mb-3 rounded-[8px] border border-[#cfe0ff] bg-[#f4f8ff] px-3 py-2 text-[12px] text-[#185bb1]"
                data-testid="preference-loading-notice"
              >
                正在读取当前企业偏好配置，读取完成前暂不可编辑或保存...
              </div>
            )}
            {errorMsg && (
              <div className="mb-3 rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                {errorMsg}
              </div>
            )}
            {notice && (
              <div className="mb-3 flex items-center gap-1.5 rounded-[8px] border border-[#bfe5d2] bg-[#edf8f2] px-3 py-2 text-[12px] text-[#216c54]">
                <Check className="h-4 w-4" />
                <span>{notice}</span>
              </div>
            )}

            <fieldset disabled={!canEditAndSave || saving} className="m-0 min-w-0 border-0 p-0 disabled:opacity-65">

            {activeTopic === 'code_rule' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">编号设置</h4>
                <label className="block space-y-1">
                  <span className="text-[#526077]">新增房源自动前缀</span>
                  <input
                    type="text"
                    value={form.houseCodePrefix}
                    onChange={(e) => setForm({ ...form, houseCodePrefix: e.target.value })}
                    className="h-[34px] w-48 rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                  />
                </label>
              </div>
            )}

            {activeTopic === 'default_rule' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">默认设置</h4>
                <label className="block space-y-1">
                  <span className="text-[#526077]">新签租客默认付款方式</span>
                  <MwSelect
                    size="sm"
                    value={form.defaultPayMethod}
                    onChange={(e) => setForm({ ...form, defaultPayMethod: e.target.value })}
                    className="w-52"
                  >
                    <option value="monthly">押一付一</option>
                    <option value="quarterly">押一付三</option>
                    <option value="half_yearly">押一付六</option>
                    <option value="yearly">年付</option>
                  </MwSelect>
                </label>
                <div className="grid grid-cols-2 gap-4">
                  <label className="block space-y-1">
                    <span className="text-[#526077]">常规空置提示天数</span>
                    <input
                      type="number"
                      min={1}
                      value={form.vacantAlertDays}
                      onChange={(e) => setForm({ ...form, vacantAlertDays: Number(e.target.value || 7) })}
                      className="h-[34px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[#526077]">烧房超期红警天数</span>
                    <input
                      type="number"
                      min={1}
                      value={form.burnHouseWarnDays}
                      onChange={(e) => setForm({ ...form, burnHouseWarnDays: Number(e.target.value || 15) })}
                      className="h-[34px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <label className="space-y-1">
                    <span className="text-[#526077]">默认左侧冻结列数 (0~5)</span>
                    <MwSelect
                      size="sm"
                      value={String(form.defaultFrozenCols)}
                      onChange={(e) => setForm({ ...form, defaultFrozenCols: Number(e.target.value) })}
                      className="w-full"
                    >
                      {[0, 1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={String(n)}>
                          冻结 {n} 列
                        </option>
                      ))}
                    </MwSelect>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[#526077]">默认表格行高</span>
                    <MwSelect
                      size="sm"
                      value={form.defaultRowDensity}
                      onChange={(e) =>
                        setForm({ ...form, defaultRowDensity: e.target.value as PreferenceTopicConfig['defaultRowDensity'] })
                      }
                      className="w-full"
                    >
                      <option value="COMPACT">小（紧凑）</option>
                      <option value="DEFAULT">中（标准）</option>
                      <option value="RELAXED">大（宽松）</option>
                    </MwSelect>
                  </label>
                </div>
              </div>
            )}

            {activeTopic === 'bill_rule' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">账单设置</h4>
                <div className="grid grid-cols-2 gap-4">
                  <label className="space-y-1">
                    <span className="text-[#526077]">房租账单提前推送天数</span>
                    <input
                      type="number"
                      min={0}
                      value={form.billPreGenerateDays}
                      onChange={(e) => setForm({ ...form, billPreGenerateDays: Number(e.target.value || 7) })}
                      className="h-[34px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[#526077]">滞纳金宽限天数</span>
                    <input
                      type="number"
                      min={0}
                      value={form.billGraceDays}
                      onChange={(e) => setForm({ ...form, billGraceDays: Number(e.target.value || 3) })}
                      className="h-[34px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </label>
                </div>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.preSignAudit}
                    onChange={(e) => setForm({ ...form, preSignAudit: e.target.checked })}
                  />
                  <span>启用签约前置审核（签前审批）</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.afterSignAudit}
                    onChange={(e) => setForm({ ...form, afterSignAudit: e.target.checked })}
                  />
                  <span>启用签约后置复核（签后审核）</span>
                </label>

                <div className="mt-4 border-t border-[#eef2f7] pt-3" data-testid="overdue-fee-settings">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h5 className="font-semibold text-[#191b2e]">逾期费设置</h5>
                      <span className="text-[11.5px] font-medium text-[#d93025]">设置后第二天生效</span>
                    </div>
                    <label className="flex items-center gap-2">
                      <span>启用应收账单逾期费</span>
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label="启用应收账单逾期费"
                        data-testid="overdue-enabled"
                        checked={form.overdueFee.enabled}
                        onChange={(e) => updateOverdueFee({ enabled: e.target.checked })}
                        className="h-4 w-4 rounded border-[#c9d3df]"
                      />
                    </label>
                  </div>

                  {form.overdueFee.enabled && (
                    <div
                      className="mt-3 space-y-3 rounded-[8px] border border-[#e6ebf2] bg-[#fbfcfe] p-3 text-[12px]"
                      data-testid="overdue-fee-fields"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            aria-label="已收部分"
                            data-testid="overdue-received-part"
                            checked={form.overdueFee.receivedPart}
                            onChange={(e) => updateOverdueFee({ receivedPart: e.target.checked })}
                          />
                          <span>已收部分</span>
                        </label>
                        <MwSelect
                          size="sm"
                          aria-label="已收部分账期口径"
                          value={form.overdueFee.receivedPartPeriod}
                          onChange={(e) =>
                            updateOverdueFee({
                              receivedPartPeriod: e.target.value as OverdueFeeConfig['receivedPartPeriod'],
                            })
                          }
                          className="w-28"
                        >
                          <option value="ACCOUNT_PERIOD">账期</option>
                          <option value="SUB_BILL">子帐单</option>
                        </MwSelect>
                        <span>不再产生逾期费</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-4">
                        <label className="flex items-center gap-1.5">
                          <input
                            type="radio"
                            name="overdue-mode"
                            value="UNIFIED"
                            aria-label="统一设置"
                            data-testid="overdue-mode-unified"
                            checked={form.overdueFee.mode === 'UNIFIED'}
                            onChange={() => updateOverdueFee({ mode: 'UNIFIED' })}
                          />
                          <span>统一设置</span>
                        </label>
                        <label className="flex items-center gap-1.5">
                          <input
                            type="radio"
                            name="overdue-mode"
                            value="SEPARATE"
                            aria-label="按账单类型单独设置"
                            data-testid="overdue-mode-separate"
                            checked={form.overdueFee.mode === 'SEPARATE'}
                            onChange={() => updateOverdueFee({ mode: 'SEPARATE' })}
                          />
                          <span>按账单类型单独设置</span>
                        </label>
                      </div>

                      {form.overdueFee.mode === 'UNIFIED' ? (
                        <div className="space-y-2" data-testid="overdue-unified">
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="text-[#526077]">费用类型</span>
                            {OVERDUE_FEE_TYPE_OPTIONS.map((type) => (
                              <label key={type.value} className="flex items-center gap-1.5">
                                <input
                                  type="checkbox"
                                  aria-label={type.label}
                                  data-testid={`overdue-type-${type.value}`}
                                  checked={form.overdueFee.feeTypes.includes(type.value)}
                                  onChange={(e) =>
                                    updateOverdueFee({
                                      feeTypes: e.target.checked
                                        ? [...form.overdueFee.feeTypes, type.value]
                                        : form.overdueFee.feeTypes.filter((item) => item !== type.value),
                                    })
                                  }
                                />
                                <span>{type.label}</span>
                              </label>
                            ))}
                          </div>
                          <OverdueFeeBlockEditor
                            block={form.overdueFee.unified}
                            allowMonthlyRent
                            namePrefix="overdue-unified"
                            testId="overdue-unified-block"
                            onChange={(next) => updateOverdueFee({ unified: next })}
                          />
                        </div>
                      ) : (
                        <div className="space-y-3" data-testid="overdue-separate">
                          <OverdueFeeBlockEditor
                            block={form.overdueFee.separate.rent}
                            allowMonthlyRent
                            heading="房租"
                            namePrefix="overdue-rent"
                            testId="overdue-separate-rent"
                            onChange={(next) => updateSeparateBlock('rent', next)}
                          />
                          <OverdueFeeBlockEditor
                            block={form.overdueFee.separate.otherFee}
                            allowMonthlyRent={false}
                            heading="其他费"
                            namePrefix="overdue-other-fee"
                            testId="overdue-separate-other-fee"
                            onChange={(next) => updateSeparateBlock('otherFee', next)}
                          />
                          <OverdueFeeBlockEditor
                            block={form.overdueFee.separate.onAccount}
                            allowMonthlyRent={false}
                            heading="挂账"
                            namePrefix="overdue-on-account"
                            testId="overdue-separate-on-account"
                            onChange={(next) => updateSeparateBlock('onAccount', next)}
                          />
                        </div>
                      )}

                      <div
                        className="flex flex-wrap items-center gap-2 border-t border-dashed border-[#e6ebf2] pt-2"
                        data-testid="overdue-pending-mapping"
                      >
                        <MwSelect
                          size="sm"
                          aria-label="对应账期"
                          value={form.overdueFee.accountPeriod}
                          onChange={(e) =>
                            updateOverdueFee({
                              accountPeriod: e.target.value as OverdueFeeConfig['accountPeriod'],
                            })
                          }
                          className="w-36"
                        >
                          <option value="CORRESPONDING">对应账期</option>
                          <option value="LATEST_UNPAID">最近未收账期</option>
                        </MwSelect>
                        <MwSelect
                          size="sm"
                          aria-label="押金口径"
                          value={form.overdueFee.depositScope}
                          onChange={(e) =>
                            updateOverdueFee({
                              depositScope: e.target.value as OverdueFeeConfig['depositScope'],
                            })
                          }
                          className="w-28"
                        >
                          <option value="EXCLUDE_DEPOSIT">不含押金</option>
                          <option value="INCLUDE_DEPOSIT">包含押金</option>
                        </MwSelect>
                        <span className="text-[11px] text-[#8b8fa3]">这两个下拉与费用块的对应关系：待采集</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <span>原有未收账单逾期费是否按新规则计算</span>
                        <label className="flex items-center gap-1.5">
                          <input
                            type="radio"
                            name="overdue-recalc-existing"
                            value="NO"
                            aria-label="原有未收账单逾期费按新规则计算：否"
                            checked={form.overdueFee.recalcExisting === 'NO'}
                            onChange={() => updateOverdueFee({ recalcExisting: 'NO' })}
                          />
                          <span>否</span>
                        </label>
                        <label className="flex items-center gap-1.5">
                          <input
                            type="radio"
                            name="overdue-recalc-existing"
                            value="YES"
                            aria-label="原有未收账单逾期费按新规则计算：是"
                            data-testid="overdue-recalc-yes"
                            checked={form.overdueFee.recalcExisting === 'YES'}
                            onChange={() => updateOverdueFee({ recalcExisting: 'YES' })}
                          />
                          <span>是</span>
                        </label>
                      </div>

                      <div className="text-[11.5px] leading-5 text-[#647189]" data-testid="overdue-fee-explain">
                        <span className="font-medium text-[#526077]">功能说明：</span>
                        {OVERDUE_FEE_EXPLAIN}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTopic === 'price_deposit' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">定价 / 定金模式</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.floorPriceGuardEnabled}
                    onChange={(e) => setForm({ ...form, floorPriceGuardEnabled: e.target.checked })}
                  />
                  <span>启用出房月租低于收房底价风险预警拦截</span>
                </label>
                <label className="block space-y-1">
                  <span className="text-[#526077]">下定房源最长锁房天数</span>
                  <input
                    type="number"
                    min={1}
                    value={form.earnestHoldDays}
                    onChange={(e) => setForm({ ...form, earnestHoldDays: Number(e.target.value || 7) })}
                    className="h-[34px] w-40 rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                  />
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.earnestAutoDeduct}
                    onChange={(e) => setForm({ ...form, earnestAutoDeduct: e.target.checked })}
                  />
                  <span>定金转签约时自动冲抵首期账单</span>
                </label>
              </div>
            )}

            {activeTopic === 'lease_term' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">租赁期限设置</h4>
                <div className="grid grid-cols-2 gap-4">
                  <label className="space-y-1">
                    <span className="text-[#526077]">允许最短签租月数</span>
                    <input
                      type="number"
                      min={1}
                      value={form.leaseTermMinMonths}
                      onChange={(e) => setForm({ ...form, leaseTermMinMonths: Number(e.target.value || 1) })}
                      className="h-[34px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[#526077]">允许最长签租月数</span>
                    <input
                      type="number"
                      min={1}
                      value={form.leaseTermMaxMonths}
                      onChange={(e) => setForm({ ...form, leaseTermMaxMonths: Number(e.target.value || 36) })}
                      className="h-[34px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </label>
                </div>
              </div>
            )}

            {activeTopic === 'checkout_rule' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">退房设置</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.checkoutAutoClean}
                    onChange={(e) => setForm({ ...form, checkoutAutoClean: e.target.checked })}
                  />
                  <span>退房完成交割后自动标脏并触发退租保洁工单</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.checkoutPostAudit}
                    onChange={(e) => setForm({ ...form, checkoutPostAudit: e.target.checked })}
                  />
                  <span>退款类退租单须经财务退房后审确认打款</span>
                </label>
                <label className="block space-y-1">
                  <span className="text-[#526077]">提前退租默认违约扣押比例 (%)</span>
                  <input
                    type="number"
                    min={0}
                    max={200}
                    value={form.defaultPenaltyPct}
                    onChange={(e) => setForm({ ...form, defaultPenaltyPct: Number(e.target.value || 100) })}
                    className="h-[34px] w-40 rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                  />
                </label>
              </div>
            )}

            {activeTopic === 'smart_iot' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">智能设备</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.iotAutoGrantLockPwd}
                    onChange={(e) => setForm({ ...form, iotAutoGrantLockPwd: e.target.checked })}
                  />
                  <span>新签合同激活时自动下发门锁开锁密码</span>
                </label>
                <label className="block space-y-1">
                  <span className="text-[#526077]">水电欠费宽限断电阈值 (天)</span>
                  <input
                    type="number"
                    min={0}
                    value={form.iotArrearsPowerOffDays}
                    onChange={(e) => setForm({ ...form, iotArrearsPowerOffDays: Number(e.target.value || 3) })}
                    className="h-[34px] w-40 rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                  />
                </label>
              </div>
            )}

            {activeTopic === 'realname_verify' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">身份实名认证</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.realNameTenantRequired}
                    onChange={(e) => setForm({ ...form, realNameTenantRequired: e.target.checked })}
                  />
                  <span>租客签约必过实名身份核验</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.realNameLandlordRequired}
                    onChange={(e) => setForm({ ...form, realNameLandlordRequired: e.target.checked })}
                  />
                  <span>房东托管合同必过产权实名认证</span>
                </label>
              </div>
            )}

            {activeTopic === 'sms_rule' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">短信设置</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.smsAutoRemindRent}
                    onChange={(e) => setForm({ ...form, smsAutoRemindRent: e.target.checked })}
                  />
                  <span>开启应收账单到期前自动短信催缴</span>
                </label>
              </div>
            )}

            {activeTopic === 'weg_rule' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">水电管理设置</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.wegAutoReadDaily}
                    onChange={(e) => setForm({ ...form, wegAutoReadDaily: e.target.checked })}
                  />
                  <span>每日定时同步智能电表 / 冷热水表读数并计算公摊分摊</span>
                </label>
              </div>
            )}

            {activeTopic === 'required_fields' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">必填项设置</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.requiredContractIdCard}
                    onChange={(e) => setForm({ ...form, requiredContractIdCard: e.target.checked })}
                  />
                  <span>签约/入住登记必填租客证件号码</span>
                </label>
              </div>
            )}

            {activeTopic === 'delivery_rule' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">交割单设置</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.deliveryRequiredOnCheckout}
                    onChange={(e) => setForm({ ...form, deliveryRequiredOnCheckout: e.target.checked })}
                  />
                  <span>办理退房/换房前须先核对物品交割清单与水电底数</span>
                </label>
              </div>
            )}

            {activeTopic === 'core_fields' && (
              <div className="space-y-4">
                <h4 className="font-semibold text-[#191b2e]">核心字段设置</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.coreMaskPhone}
                    onChange={(e) => setForm({ ...form, coreMaskPhone: e.target.checked })}
                  />
                  <span>默认遵循岗位核心字段脱敏策略（隐藏未授权手机/底价/证件）</span>
                </label>
              </div>
            )}

            {activeTopic === 'audit_logs' && (
              <div className="space-y-3 text-[#647189]">
                <h4 className="font-semibold text-[#191b2e]">操作记录</h4>
                <p>所有对企业偏好设置的修改均自动写入 `FinancialAuditLog` 与企业规则版本快照，可在「系统设置 → 员工授权 → 操作日志」中追溯。</p>
              </div>
            )}
            </fieldset>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[#e2e8f0] bg-[#f8fafc] px-5 py-3">
          <button type="button" onClick={handleClose} className="mw-btn-secondary px-4 py-1.5 text-[12px]">
            关闭
          </button>
          <button
            type="button"
            disabled={saving || !canEditAndSave}
            onClick={() => void handleSave()}
            className="mw-btn-primary px-5 py-1.5 text-[12px] font-medium disabled:opacity-50"
          >
            {saving ? '保存中...' : '保存'}
          </button>
        </div>

        {validationPrompt && (
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center bg-[#191b2e]/35 p-4"
            data-testid="overdue-validation-prompt"
          >
            <div className="w-full max-w-sm rounded-[10px] bg-white p-5 shadow-2xl">
              <h4 className="mb-3 text-[14px] font-semibold text-[#191b2e]">系统提示</h4>
              <p className="mb-4 text-[12.5px] leading-5 text-[#4f5368]">{validationPrompt}</p>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setValidationPrompt(null)}
                  className="mw-btn-primary px-5 py-1.5 text-[12px] font-medium"
                >
                  确定
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
