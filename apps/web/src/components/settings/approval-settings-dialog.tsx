'use client';

import React, { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';

export const APPROVAL_BUSINESS_CLASSES = [
  { id: 'WHOLE_JOINT', label: '整租合租类' },
  { id: 'CENTRALIZED', label: '集中类（待采集）' },
] as const;

export type ApprovalBusinessClass = (typeof APPROVAL_BUSINESS_CLASSES)[number]['id'];

export function ApprovalBusinessClassTabs({
  value,
  onChange,
}: {
  value: ApprovalBusinessClass;
  onChange: (value: ApprovalBusinessClass) => void;
}) {
  return (
    <div className="flex items-center gap-4">
      {APPROVAL_BUSINESS_CLASSES.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={value === item.id}
          onClick={() => onChange(item.id)}
          className={`py-2 text-[13px] ${value === item.id ? 'font-semibold text-[#245ce5]' : 'text-[#526077]'}`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export const APPROVAL_GATE_BEFORE_AFTER_KEYS = [
  'housingBefore',
  'tenantsBefore',
  'housingAfter',
  'tenantsAfter',
] as const;

export const APPROVAL_GATE_CHECKOUT_KEYS = ['tenantCheckout', 'landlordCheckout'] as const;

export const APPROVAL_SETTINGS_MAIN_TABS = [
  { id: 'OPENING', label: '开房审批设置', wired: true },
  { id: 'SCAN', label: '审批扫描设置', wired: false },
  { id: 'ORDER', label: '审批排序', wired: false },
] as const;

export const APPROVAL_SETTINGS_SUB_TABS = [
  { id: 'BEFORE_AFTER', label: '租前租后审核', wired: true },
  { id: 'CHECKOUT', label: '退房审核设置', wired: true },
  { id: 'COUPON', label: '代金券审批设置', wired: false },
  { id: 'DELIVERY', label: '交割单审批设置', wired: false },
  { id: 'EARNEST', label: '定金审批设置', wired: false },
  { id: 'LOG', label: '操作日志', wired: false },
] as const;

export const BEFORE_AUDIT_HINT = '开启后,在未审核通过情况下,该房源或租客的「生成合同」和「应收或应支房租」将无法操作。';
export const AFTER_AUDIT_HINT = '超 30 天未审核禁止收支房租、转续租';

const GATE_SWITCHES = {
  BEFORE_AFTER: [
    { key: 'housingBefore', label: '启用房东租前审核' },
    { key: 'tenantsBefore', label: '启用租客租前审核' },
    { key: 'housingAfter', label: '启用房东租后审核' },
    { key: 'tenantsAfter', label: '启用租客租后审核' },
  ],
  CHECKOUT: [
    { key: 'tenantCheckout', label: '租客退房审批' },
    { key: 'landlordCheckout', label: '房东退房审批' },
  ],
} as const;

export type ContractGateValues = {
  tenantsBefore: boolean;
  housingBefore: boolean;
  tenantsAfter: boolean;
  housingAfter: boolean;
  tenantCheckout: boolean;
  landlordCheckout: boolean;
};

const EMPTY_GATES: ContractGateValues = {
  tenantsBefore: false,
  housingBefore: false,
  tenantsAfter: false,
  housingAfter: false,
  tenantCheckout: false,
  landlordCheckout: false,
};

type MainTabId = (typeof APPROVAL_SETTINGS_MAIN_TABS)[number]['id'];
type SubTabId = (typeof APPROVAL_SETTINGS_SUB_TABS)[number]['id'];

export function approvalGateSaveBody(subTab: SubTabId, values: ContractGateValues): Partial<ContractGateValues> | null {
  if (subTab === 'BEFORE_AFTER') {
    return {
      housingBefore: values.housingBefore,
      tenantsBefore: values.tenantsBefore,
      housingAfter: values.housingAfter,
      tenantsAfter: values.tenantsAfter,
    };
  }
  if (subTab === 'CHECKOUT') {
    return {
      tenantCheckout: values.tenantCheckout,
      landlordCheckout: values.landlordCheckout,
    };
  }
  return null;
}

export function ApprovalSettingsDialog({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (summary: string) => void;
}) {
  const [mainTab, setMainTab] = useState<MainTabId>('OPENING');
  const [subTab, setSubTab] = useState<SubTabId>('BEFORE_AFTER');
  const [values, setValues] = useState<ContractGateValues>(EMPTY_GATES);
  const [error, setError] = useState<string | null>(null);
  const [gatesReady, setGatesReady] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setMainTab('OPENING');
    setSubTab('BEFORE_AFTER');
    setError(null);
    setGatesReady(false);
    void apiRequest<ContractGateValues>('/api/v1/contract-gates')
      .then((res) => {
        if (cancelled) return;
        setValues({ ...EMPTY_GATES, ...res.data });
        setGatesReady(true);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setGatesReady(false);
        setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  const mainWired = APPROVAL_SETTINGS_MAIN_TABS.find((item) => item.id === mainTab)?.wired === true;
  const subWired = APPROVAL_SETTINGS_SUB_TABS.find((item) => item.id === subTab)?.wired === true;
  const switches = subTab === 'CHECKOUT' ? GATE_SWITCHES.CHECKOUT : subTab === 'BEFORE_AFTER' ? GATE_SWITCHES.BEFORE_AFTER : [];

  const canSave = gatesReady && mainWired && subWired;

  const save = async () => {
    if (!canSave) return;
    const body = approvalGateSaveBody(subTab, values);
    if (!body) return;
    setError(null);
    try {
      await apiRequest('/api/v1/contract-gates', { method: 'PATCH', body });
      onSaved(subTab === 'CHECKOUT' ? '已保存退房审核设置' : '已保存租前租后审核开关');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div className="w-full max-w-2xl space-y-4 rounded-[20px] bg-white p-6 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">审批设置</h3>
        <div className="flex gap-4 border-b border-[#e5eaf2]">
          {APPROVAL_SETTINGS_MAIN_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`pb-2 text-[13px] ${mainTab === item.id ? 'font-semibold text-[#245ce5]' : 'text-[#526077]'}`}
              onClick={() => setMainTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        {mainWired ? (
          <>
            <div className="flex flex-wrap gap-2">
              {APPROVAL_SETTINGS_SUB_TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`rounded-[8px] px-2.5 py-1 text-[12px] ${subTab === item.id ? 'bg-[#e4eeff] text-[#245ce5]' : 'text-[#526077]'}`}
                  onClick={() => setSubTab(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {subWired ? (
              <div className="space-y-3">
                {subTab === 'BEFORE_AFTER' && (
                  <>
                    <p className="text-[12px] leading-5 text-[#526077]">{BEFORE_AUDIT_HINT}</p>
                    <p className="text-[12px] text-[#647189]">各店店长审核（待接入）</p>
                    <p className="text-[12px] text-[#647189]">在权限中授权指定人员审核（待接入）</p>
                    <label className="flex items-center gap-2 text-[12px] text-[#647189]">
                      <input type="checkbox" disabled aria-label="开启发送待办" />
                      开启发送待办
                      <span>待接入</span>
                    </label>
                    <p className="text-[12px] text-[#647189]">{AFTER_AUDIT_HINT}</p>
                  </>
                )}
                <div className="grid grid-cols-2 gap-2">
                  {switches.map((item) => (
                    <label key={item.key} className="flex items-center justify-between rounded-[10px] border border-[#dce4ec] px-3 py-2 text-[12px]">
                      <span>{item.label}</span>
                      <input
                        type="checkbox"
                        aria-label={item.label}
                        checked={values[item.key]}
                        onChange={(event) => setValues({ ...values, [item.key]: event.target.checked })}
                      />
                    </label>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-[13px] text-[#647189]">待接入</p>
            )}
          </>
        ) : (
          <p className="text-[13px] text-[#647189]">待接入</p>
        )}
        {error && <p className="text-[12px] text-[#a43e42]">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="mw-btn-secondary px-3.5 py-2 text-[12px]" onClick={onClose}>关闭</button>
          <button type="button" className="mw-btn-primary px-4 py-2 text-[12px]" disabled={!canSave} onClick={() => void save()}>保存</button>
        </div>
      </div>
    </div>
  );
}
