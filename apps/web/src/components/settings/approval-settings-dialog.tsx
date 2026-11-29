'use client';

import React, { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { APPROVAL_BUSINESS_TYPES } from '@/components/approvals/approval-business-config';

export const APPROVAL_BUSINESS_CLASSES = [
  { id: 'WHOLE_JOINT', label: '整租合租类' },
  { id: 'CENTRALIZED', label: '集中类' },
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
  { id: 'OPENING', label: '开启审批设置', wired: true },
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

/** F5-3 审批扫描设置 9 个子页签；仅默认「租客退房审核」读到内容。 */
export const APPROVAL_SCAN_TABS = [
  '租客退房审核',
  '租客新签合同审核',
  '房东新签合同审核',
  '租客续签合同审核',
  '租客转租合同审核',
  '房东续签合同审核',
  '房东租后审核',
  '租客租后审核',
  '租客登记定金审核',
] as const;

export const APPROVAL_ORDER_LABELS = APPROVAL_BUSINESS_TYPES.map((item) => item.label);

export const APPROVER_OPTIONS = ['各店店长审核', '在权限中授权指定人员审核'] as const;

export const BEFORE_AUDIT_HINT =
  '开启后，在未审核通过情况下，该房源或租客的“生成合同”功能和“应收或应支房租”将无法操作。';
export const AFTER_AUDIT_HINT =
  '开启后，在超过30天都还未审核通过的情况下，系统会自动禁止该房间收/支房租、转续租办理操作，提醒审核人审核。';
export const CHECKOUT_AUDIT_HINT =
  '启用退房审批后，员工点击退房后该房屋仍然为出租状态，审批人查看结算没有问题后点击审核通过，该房才会变为退房状态。';
export const SCAN_AUDIT_HINT =
  '设置好参考值后，系统会自动将被审核的关键数据与此处设置的值进行比对，展示扫描结果，用作审核依据。';

const GATE_SWITCHES = {
  BEFORE_AFTER: [
    { key: 'housingBefore', label: '启用房东租前审核', group: 'BEFORE' },
    { key: 'tenantsBefore', label: '启用租客租前审核', group: 'BEFORE' },
    { key: 'housingAfter', label: '启用房东租后审核', group: 'AFTER' },
    { key: 'tenantsAfter', label: '启用租客租后审核', group: 'AFTER' },
  ],
  CHECKOUT: [
    { key: 'tenantCheckout', label: '是否启用退房审批', group: 'TENANT_CHECKOUT' },
    { key: 'landlordCheckout', label: '是否启用退房审批', group: 'LANDLORD_CHECKOUT' },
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

function ApproverOptions({
  name,
  tenantCheckout = false,
  selected = '',
  disabled = true,
}: {
  name: string;
  tenantCheckout?: boolean;
  selected?: string;
  disabled?: boolean;
}) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[#526077]">
      <span className="text-[#647189]">审批人：</span>
      {APPROVER_OPTIONS.map((option) => (
        <label key={option} className="inline-flex items-center gap-1.5">
          <input type="radio" name={name} value={option} defaultChecked={selected === option} disabled={disabled} aria-label={`${name}-${option}`} />
          {option}
        </label>
      ))}
      {tenantCheckout && (
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" disabled aria-label={`${name}-开启发送待办`} />
          开启发送待办
        </label>
      )}
      <span className="text-[11px] text-[#8b8fa3]">审批人与待办设置待采集，保存不提交这些字段</span>
    </div>
  );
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
  const [scanTab, setScanTab] = useState<(typeof APPROVAL_SCAN_TABS)[number]>('租客退房审核');
  const [values, setValues] = useState<ContractGateValues>(EMPTY_GATES);
  const [error, setError] = useState<string | null>(null);
  const [gatesReady, setGatesReady] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setMainTab('OPENING');
    setSubTab('BEFORE_AFTER');
    setScanTab('租客退房审核');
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
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col space-y-4 overflow-y-auto rounded-[20px] bg-white p-6 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">审批设置</h3>
        <div className="flex gap-4 border-b border-[#e5eaf2]">
          {APPROVAL_SETTINGS_MAIN_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid="approval-settings-main-tab"
              className={`pb-2 text-[13px] ${mainTab === item.id ? 'font-semibold text-[#245ce5]' : 'text-[#526077]'}`}
              onClick={() => setMainTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {mainTab === 'OPENING' && (
          <>
            <div className="flex flex-wrap gap-2">
              {APPROVAL_SETTINGS_SUB_TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid="approval-settings-sub-tab"
                  className={`rounded-[8px] px-2.5 py-1 text-[12px] ${subTab === item.id ? 'bg-[#e4eeff] text-[#245ce5]' : 'text-[#526077]'}`}
                  onClick={() => setSubTab(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {subTab === 'BEFORE_AFTER' && (
              <div className="space-y-3">
                <p className="text-[12px] leading-5 text-[#526077]">{BEFORE_AUDIT_HINT}</p>
                <div className="space-y-2">
                  {switches.filter((item) => item.group === 'BEFORE').map((item) => (
                    <div key={item.key} className="rounded-[10px] border border-[#dce4ec] px-3 py-2 text-[12px]">
                      <label className="flex items-center justify-between">
                        <span>{item.label}</span>
                        <input
                          type="checkbox"
                          aria-label={item.label}
                          checked={values[item.key]}
                          onChange={(event) => setValues({ ...values, [item.key]: event.target.checked })}
                        />
                      </label>
                      <ApproverOptions name={`${item.key}-审批人`} tenantCheckout />
                    </div>
                  ))}
                </div>
                <p className="text-[12px] leading-5 text-[#526077]">{AFTER_AUDIT_HINT}</p>
                <div className="space-y-2">
                  {switches.filter((item) => item.group === 'AFTER').map((item) => (
                    <div key={item.key} className="rounded-[10px] border border-[#dce4ec] px-3 py-2 text-[12px]">
                      <label className="flex items-center justify-between">
                        <span>{item.label}</span>
                        <input
                          type="checkbox"
                          aria-label={item.label}
                          checked={values[item.key]}
                          onChange={(event) => setValues({ ...values, [item.key]: event.target.checked })}
                        />
                      </label>
                      <ApproverOptions name={`${item.key}-审批人`} />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {subTab === 'CHECKOUT' && (
              <div className="space-y-3">
                <p className="text-[12px] leading-5 text-[#526077]">{CHECKOUT_AUDIT_HINT}</p>
                <div className="rounded-[10px] border border-[#dce4ec] p-3">
                  <div className="text-[12px] font-medium text-[#191b2e]">租客退房设置</div>
                  <label className="mt-2 flex items-center justify-between text-[12px] text-[#526077]">
                    <span>是否启用退房审批</span>
                    <input
                      type="checkbox"
                      aria-label="租客退房-是否启用退房审批"
                      checked={values.tenantCheckout}
                      onChange={(event) => setValues({ ...values, tenantCheckout: event.target.checked })}
                    />
                  </label>
                  <ApproverOptions
                    name="tenantCheckout-审批人"
                    tenantCheckout
                    selected="在权限中授权指定人员审核"
                  />
                  <label className="mt-2 flex items-center gap-2 text-[12px] text-[#526077]">
                    <input type="checkbox" disabled aria-label="开启退房审批通过后才可发起退房单签字" />
                    开启退房审批通过后才可发起退房单签字
                    <span className="text-[11px] text-[#8b8fa3]">待采集</span>
                  </label>
                </div>
                <div className="rounded-[10px] border border-[#dce4ec] p-3">
                  <div className="text-[12px] font-medium text-[#191b2e]">房东退房设置</div>
                  <label className="mt-2 flex items-center justify-between text-[12px] text-[#526077]">
                    <span>是否启用退房审批</span>
                    <input
                      type="checkbox"
                      aria-label="房东退房-是否启用退房审批"
                      checked={values.landlordCheckout}
                      onChange={(event) => setValues({ ...values, landlordCheckout: event.target.checked })}
                    />
                  </label>
                  <ApproverOptions name="landlordCheckout-审批人" tenantCheckout />
                </div>
              </div>
            )}

            {subTab === 'COUPON' && (
              <div className="space-y-2 rounded-[10px] border border-[#dce4ec] p-3 text-[12px]">
                <div className="font-medium text-[#191b2e]">代金券审批方式</div>
                <ApproverOptions name="coupon-审批人" tenantCheckout />
                <p className="text-[11px] text-[#8b8fa3]">代金券审批方式待采集，保存不提交，也不会假装保存成功。</p>
              </div>
            )}

            {subTab === 'DELIVERY' && (
              <div className="space-y-2 rounded-[10px] border border-[#dce4ec] p-3 text-[12px]">
                <label className="flex items-center justify-between font-medium text-[#191b2e]">
                  <span>是否启用交割单审批</span>
                  <input type="checkbox" aria-label="是否启用交割单审批" checked readOnly disabled />
                </label>
                <ApproverOptions name="delivery-审批人" />
                <p className="text-[11px] text-[#8b8fa3]">
                  采集记录：此处已勾选；但业务审批页提示「你没有开启交割单审批功能」。原样记录差异，待采集核对，不修改生产默认值。
                </p>
              </div>
            )}

            {subTab === 'EARNEST' && (
              <div className="space-y-3">
                <div className="rounded-[10px] border border-[#dce4ec] p-3 text-[12px]">
                  <label className="flex items-center justify-between">
                    <span>启用定金登记审批</span>
                    <input type="checkbox" aria-label="启用定金登记审批" checked={false} readOnly disabled />
                  </label>
                  <ApproverOptions name="earnestRegister-审批人" tenantCheckout />
                </div>
                <div className="rounded-[10px] border border-[#dce4ec] p-3 text-[12px]">
                  <label className="flex items-center justify-between">
                    <span>启用定金退款审批</span>
                    <input type="checkbox" aria-label="启用定金退款审批" checked={false} readOnly disabled />
                  </label>
                  <ApproverOptions name="earnestRefund-审批人" tenantCheckout />
                </div>
                <p className="text-[11px] text-[#8b8fa3]">定金审批开关待采集，保存不提交。</p>
              </div>
            )}

            {subTab === 'LOG' && (
              <div className="space-y-3 text-[12px]">
                <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[#e5eaf2] bg-[#f8fbff] px-3 py-2">
                  <span className="text-[#647189]">操作对象：</span>
                  <select aria-label="操作对象筛选" className="h-[30px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px]">
                    <option value="">全部</option>
                    <option value="BEFORE_AFTER">租前租后审核</option>
                    <option value="CHECKOUT">退房审核设置</option>
                    <option value="COUPON">代金券审核设置</option>
                    <option value="DELIVERY">交割单审核设置</option>
                    <option value="EARNEST">定金审批设置</option>
                  </select>
                  <span className="text-[#647189]">统计时间：</span>
                  <input aria-label="操作日志统计时间开始" type="date" className="h-[30px] rounded-[6px] border border-[#dce4ec] px-2 text-[12px]" />
                  <span className="text-[#8b8fa3]">至</span>
                  <input aria-label="操作日志统计时间结束" type="date" className="h-[30px] rounded-[6px] border border-[#dce4ec] px-2 text-[12px]" />
                </div>
                <div data-testid="operation-log-empty" className="rounded-[10px] border border-dashed border-[#dce4ec] p-6 text-center text-[#8b8fa3]">
                  暂无操作日志记录
                </div>
              </div>
            )}

            {!subWired && (
              <p className="text-[12px] text-[#8b8fa3]">该设置为待采集，保存按钮不会提交请求。</p>
            )}
          </>
        )}

        {mainTab === 'SCAN' && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {APPROVAL_SCAN_TABS.map((item) => (
                <button
                  key={item}
                  type="button"
                  data-testid="approval-scan-tab"
                  className={`rounded-[8px] px-2.5 py-1 text-[12px] ${scanTab === item ? 'bg-[#e4eeff] text-[#245ce5]' : 'text-[#526077]'}`}
                  onClick={() => setScanTab(item)}
                >
                  {item}
                </button>
              ))}
            </div>
            {scanTab === '租客退房审核' ? (
              <div className="space-y-3 text-[12px] text-[#526077]">
                <p className="leading-5">{SCAN_AUDIT_HINT}</p>
                <section className="space-y-1.5 rounded-[10px] border border-[#dce4ec] p-3">
                  <h4 className="font-medium text-[#191b2e]">正常退房扫描项</h4>
                  {[
                    { label: '退还租客租金大于', suffix: '元视为异常' },
                    { label: '退还租客预存费大于', suffix: '元' },
                    { label: '清洁费低于', suffix: '元' },
                    { label: '上传水电底数照片少于', suffix: '张' },
                    { label: '上传退房照片少于', suffix: '张' },
                  ].map((item) => (
                    <label key={item.label} className="flex items-center gap-1.5">
                      <span>{item.label}</span>
                      <input aria-label={item.label} type="number" defaultValue={0} className="h-[26px] w-16 rounded border border-[#dce4ec] px-1.5 text-right" />
                      <span>{item.suffix}</span>
                    </label>
                  ))}
                  {[
                    '未结算水电气费【水电气费全为0】视为异常',
                    '未结算物业费【物业费为0】视为异常',
                    '有超期房租未计算或少算视为异常',
                    '没有填写水电气止数视为异常',
                  ].map((label) => (
                    <label key={label} className="flex items-center gap-1.5">
                      <input aria-label={label} type="checkbox" />
                      <span>{label}</span>
                    </label>
                  ))}
                </section>
                <section className="space-y-1.5 rounded-[10px] border border-[#dce4ec] p-3">
                  <h4 className="font-medium text-[#191b2e]">违约退房扫描项</h4>
                  {['退还租客押金大于', '退还租客租金大于', '退还租客预存水电费大于'].map((label) => (
                    <label key={label} className="flex items-center gap-1.5">
                      <span>{label}</span>
                      <input aria-label={label} type="number" defaultValue={0} className="h-[26px] w-16 rounded border border-[#dce4ec] px-1.5 text-right" />
                      <span>元视为异常</span>
                    </label>
                  ))}
                </section>
                <section className="space-y-1.5 rounded-[10px] border border-[#dce4ec] p-3">
                  <h4 className="font-medium text-[#191b2e]">没签成退房扫描项</h4>
                  <p>有应退金额视为异常</p>
                </section>
              </div>
            ) : (
              <div data-testid="scan-placeholder" className="rounded-[10px] border border-dashed border-[#dce4ec] p-6 text-center text-[#8b8fa3]">
                该子页签待采集
              </div>
            )}
            <p className="text-[12px] text-[#8b8fa3]">审批扫描阈值待采集，保存按钮不会提交请求。</p>
          </div>
        )}

        {mainTab === 'ORDER' && (
          <div className="space-y-2">
            <p className="text-[12px] text-[#526077]">审批排序与 F4 左侧 10 项一致；拖动保存未采集，本任务不假装持久化。</p>
            <ol className="space-y-1.5">
              {APPROVAL_ORDER_LABELS.map((label, index) => (
                <li
                  key={label}
                  data-testid="approval-order-item"
                  draggable
                  className="flex items-center gap-3 rounded-[8px] border border-[#dce4ec] bg-[#f8fbff] px-3 py-1.5 text-[12px] text-[#526077]"
                >
                  <span className="w-5 font-mono text-[#8b8fa3]">{index + 1}</span>
                  <span className="drag-handle cursor-grab text-[#8b8fa3]">⋮⋮</span>
                  <span className="text-[#191b2e]">{label}</span>
                </li>
              ))}
            </ol>
          </div>
        )}

        {error && <p data-testid="approval-settings-error" className="text-[12px] text-[#a43e42]">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            className="mw-btn-primary px-4 py-2 text-[12px]"
            disabled={!canSave}
            onClick={() => void save()}
          >
            保存
          </button>
          <button type="button" className="mw-btn-secondary px-3.5 py-2 text-[12px]" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
