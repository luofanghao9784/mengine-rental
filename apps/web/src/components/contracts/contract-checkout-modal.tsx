'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import {
  SettlementLinesEditor,
  formatSettlementTotalLabel,
  type SettlementLineRow,
} from '@/components/contracts/settlement-lines-editor';

const SPLIT_NOTICE_KEY = 'qft-tenant-checkout-split-notice-dismissed';

export interface ContractCheckoutTarget {
  id: string;
  contractNo: string;
  counterpartyNameSnapshot: string;
  version: number;
}

type CheckoutTab = 'checkout' | 'tenant' | 'photos' | 'econtract';

interface CheckoutPreview {
  contractId: string;
  depositHeld: string;
  proratedRentAmount: string;
  unpaidBillsTotal: string;
  extraDeductTotal?: string;
  extraRefundTotal?: string;
  netRefundOrCollect: string;
  lifecycleVersion?: number;
  contractEnd?: string;
  propertyAddress?: string;
  canConfirmCheckout?: boolean;
  splitFeeNotice?: string;
  settlement?: {
    refundLines: SettlementLineRow[];
    deductLines: SettlementLineRow[];
    refundTotal: string;
    deductTotal: string;
    settlementDisplayTotal: string;
    moneyVisible: boolean;
  };
  unpaidBills?: Array<{
    id: string;
    billCode: string;
    billTerm: string;
    tradeDirection: string;
    debtAmount: string;
    tradeDate: string;
  }>;
  latestWechatCheckout?: {
    id: string;
    requestType: string;
    expectedDate: string;
    reason: string | null;
    refundAccountName: string | null;
    refundBankName: string | null;
    refundBranchName: string | null;
    refundAccountMasked: string | null;
  } | null;
  checkoutAuditRequired?: boolean;
}

export function ContractCheckoutModal({
  contract,
  onClose,
  onCompleted,
  onBeforeSubmit,
}: {
  contract: ContractCheckoutTarget | null;
  onClose: () => void;
  onCompleted: (notice: string) => void;
  onBeforeSubmit?: () => void;
}) {
  const [checkoutDate, setCheckoutDate] = useState(new Date().toISOString().slice(0, 10));
  const [checkoutTypeCode, setCheckoutTypeCode] = useState('normal_expire');
  const [checkoutNature, setCheckoutNature] = useState<'NORMAL' | 'BREACH' | 'NO_DEAL'>('NORMAL');
  const [penaltyAmount, setPenaltyAmount] = useState('');
  const [prepaidQty, setPrepaidQty] = useState('');
  const [prepaidUnitPrice, setPrepaidUnitPrice] = useState('0.60');
  const [checkoutStep, setCheckoutStep] = useState<1 | 2>(1);
  const [activeTab, setActiveTab] = useState<CheckoutTab>('checkout');
  const [checkoutBank, setCheckoutBank] = useState({ accountName: '', bankName: '中国工商银行', accountNo: '' });
  const [refundCollapsed, setRefundCollapsed] = useState(false);
  const [deductCollapsed, setDeductCollapsed] = useState(false);
  const [refundLines, setRefundLines] = useState<SettlementLineRow[]>([]);
  const [deductLines, setDeductLines] = useState<SettlementLineRow[]>([]);
  const [showSplitNotice, setShowSplitNotice] = useState(true);
  const [modalError, setModalError] = useState<string | null>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    setShowSplitNotice(typeof window !== 'undefined' && localStorage.getItem(SPLIT_NOTICE_KEY) !== '1');
  }, []);

  useEffect(() => {
    const open = Boolean(contract);
    if (open && !wasOpen.current) {
      setModalError(null);
      setCheckoutStep(1);
      setActiveTab('checkout');
      setCheckoutNature('NORMAL');
      setPenaltyAmount('');
      setCheckoutTypeCode('normal_expire');
    }
    wasOpen.current = open;
  }, [contract]);

  const { data: preview } = useQuery({
    queryKey: ['checkout-preview', contract?.id, checkoutDate],
    enabled: Boolean(contract),
    queryFn: async () =>
      (
        await apiRequest<CheckoutPreview>(
          `/api/v1/contracts/${contract!.id}/checkout-preview?actualCheckoutDate=${checkoutDate}`,
        )
      ).data,
  });

  const isV2Tenant = preview?.lifecycleVersion === 2;

  const { data: v2Preview } = useQuery({
    queryKey: [
      'checkout-preview-v2',
      contract?.id,
      checkoutDate,
      checkoutNature,
      penaltyAmount,
      prepaidQty,
      prepaidUnitPrice,
    ],
    enabled: Boolean(contract) && isV2Tenant,
    queryFn: async () => {
      const params = new URLSearchParams({ actualCheckoutDate: checkoutDate, checkoutNature });
      if (penaltyAmount) params.set('penaltyAmount', normalizeMoneyInput(penaltyAmount));
      if (prepaidQty) {
        params.set('prepaidElectricityQuantity', normalizeMoneyInput(prepaidQty));
        params.set('prepaidElectricityUnitPrice', normalizeMoneyInput(prepaidUnitPrice || '0.60'));
      }
      return (
        await apiRequest<CheckoutPreview>(
          `/api/v1/contracts/${contract!.id}/checkout-preview?${params.toString()}`,
        )
      ).data;
    },
  });

  const activePreview = isV2Tenant ? v2Preview ?? preview : preview;

  useEffect(() => {
    if (activePreview?.settlement) {
      setRefundLines(activePreview.settlement.refundLines);
      setDeductLines(activePreview.settlement.deductLines);
    }
  }, [activePreview?.settlement]);

  const moneyVisible = activePreview?.settlement?.moneyVisible !== false;

  const settlementDisplay = activePreview?.settlement?.settlementDisplayTotal ?? '0.00';
  const totalLabel = useMemo(() => formatSettlementTotalLabel(settlementDisplay), [settlementDisplay]);

  if (!contract) return null;

  const handleConfirmCheckout = async () => {
    setModalError(null);
    onBeforeSubmit?.();
    try {
      const res = await apiRequest<{ contractStatus: string }>(`/api/v1/contracts/${contract.id}/checkout`, {
        method: 'POST',
        withIdempotency: true,
        body: {
          actualCheckoutDate: checkoutDate,
          checkoutTypeCode,
          ...(isV2Tenant
            ? {
                checkoutNature,
                ...(penaltyAmount ? { penaltyAmount: normalizeMoneyInput(penaltyAmount) } : {}),
                ...(prepaidQty
                  ? {
                      prepaidElectricity: {
                        quantity: normalizeMoneyInput(prepaidQty),
                        unitPrice: normalizeMoneyInput(prepaidUnitPrice),
                      },
                    }
                  : {}),
                settlementRefundLines: refundLines,
                settlementDeductLines: deductLines,
              }
            : { adjustments: [] }),
          refundAccountName: checkoutBank.accountName || contract.counterpartyNameSnapshot,
          refundBankName: checkoutBank.bankName || null,
          refundAccountNo: checkoutBank.accountNo || null,
          version: contract.version,
        },
      });
      onCompleted(
        res.data.contractStatus === 'CHECKING_OUT'
          ? `合同 ${contract.contractNo} 已提交退房审批单，请在「审批中心」通过后自动平账释放房源`
          : `合同 ${contract.contractNo} 已完成退房平账并自动冻结旧门锁密码、置房源为待保洁`,
      );
      setCheckoutStep(1);
      onClose();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const dismissSplitNotice = () => {
    localStorage.setItem(SPLIT_NOTICE_KEY, '1');
    setShowSplitNotice(false);
  };

  const renderLegacy = () => (
    <>
      {checkoutStep === 1 ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[12px] font-medium text-[#526077]">实际退房日</label>
              <input
                type="date"
                value={checkoutDate}
                onChange={(e) => setCheckoutDate(e.target.value)}
                className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              />
            </div>
            <div>
              <label className="text-[12px] font-medium text-[#526077]">退租原因</label>
              <MwSelect size="md" value={checkoutTypeCode} onChange={(e) => setCheckoutTypeCode(e.target.value)} className="mt-1 w-full">
                <option value="normal_expire">正常到期退房</option>
                <option value="early_tenant">租客提前退房</option>
                <option value="breach">违约清退</option>
                <option value="agreement">双方协商解约</option>
              </MwSelect>
            </div>
          </div>
          {activePreview && (
            <div className="space-y-1.5 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-4 text-[13px]">
              <div className="flex justify-between">
                <span className="text-[#647189]">已持押金：</span>
                <span className="font-mono font-medium">¥{activePreview.depositHeld}</span>
              </div>
              <div className="flex justify-between font-semibold">
                <span>最终净退/应收：</span>
                <span className="font-mono text-[#245ce5]">¥{activePreview.netRefundOrCollect}</span>
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
              取消
            </button>
            <button type="button" onClick={() => setCheckoutStep(2)} className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
              下一步：填写退款银行卡
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="space-y-2.5">
            <div>
              <label className="text-[12px] font-medium text-[#526077]">收款人户名</label>
              <input
                placeholder={contract.counterpartyNameSnapshot}
                value={checkoutBank.accountName}
                onChange={(e) => setCheckoutBank({ ...checkoutBank, accountName: e.target.value })}
                className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              />
            </div>
            <div>
              <label className="text-[12px] font-medium text-[#526077]">开户银行</label>
              <input
                value={checkoutBank.bankName}
                onChange={(e) => setCheckoutBank({ ...checkoutBank, bankName: e.target.value })}
                className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              />
            </div>
            <div>
              <label className="text-[12px] font-medium text-[#526077]">退款银行卡号</label>
              <input
                value={checkoutBank.accountNo}
                onChange={(e) => setCheckoutBank({ ...checkoutBank, accountNo: e.target.value })}
                className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCheckoutStep(1)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
              上一步
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmCheckout()}
              className="inline-flex items-center gap-1 rounded-[8px] bg-[#a43e42] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#8d3337]"
            >
              <Check className="h-4 w-4" />
              {activePreview?.checkoutAuditRequired ? '提交退房审批' : '确认退房平账并释放房源'}
            </button>
          </div>
        </>
      )}
    </>
  );

  function motionButtons() {
    const disabled = isV2Tenant && activePreview?.canConfirmCheckout === false;
    return (
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
          关闭
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => void handleConfirmCheckout()}
          className="inline-flex items-center gap-1 rounded-[8px] bg-[#a43e42] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#8d3337] disabled:opacity-50"
        >
          <Check className="h-4 w-4" />
          {activePreview?.checkoutAuditRequired ? '提交退房审批' : '确定'}
        </button>
      </div>
    );
  }

  const renderV2 = () => (
  <>
    <div className="flex flex-wrap gap-2 border-b border-[#dce4ec] pb-2 text-[12px]">
        {(
          [
            ['checkout', '退房信息'],
            ['tenant', '租客信息'],
            ['photos', '退房照片'],
            ['econtract', '电子合同及交割单'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key)}
            className={`rounded px-2 py-1 ${activeTab === key ? 'bg-[#e4eeff] text-[#185bb1]' : 'text-[#647189]'}`}
          >
            {label}
          </button>
        ))}
        <button type="button" disabled className="ml-auto text-[#9aa7b8]">
          回旧版退房流程（未接入）
        </button>
      </div>
      {activeTab === 'checkout' && (
        <div className="space-y-3">
          {activePreview?.propertyAddress && (
            <div className="text-[13px] text-[#191b2e]">房间地址：{activePreview.propertyAddress}</div>
          )}
          {showSplitNotice && activePreview?.splitFeeNotice && (
            <div className="flex items-center justify-between rounded-[8px] border border-[#bfd6ff] bg-[#e4eeff] px-3 py-2 text-[12px] text-[#185bb1]">
              <span>{activePreview.splitFeeNotice}</span>
              <button type="button" onClick={dismissSplitNotice} className="font-medium">
                知道了
              </button>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            {motionlessField({ label: '合同结束时间（必填）', value: activePreview?.contractEnd || '—', readOnly: true })}
            <div>
              <label className="text-[12px] font-medium text-[#526077]">实际退房时间（必填）</label>
              <input
                type="date"
                value={checkoutDate}
                onChange={(e) => setCheckoutDate(e.target.value)}
                className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
              />
            </div>
          </div>
          {motionlessField({
            label: '退房性质',
            required: true,
            children: (
            <div className="mt-1 flex gap-2 text-[12px]">
              {(
                [
                  ['NORMAL', '正常退房'],
                  ['BREACH', '违约退房'],
                  ['NO_DEAL', '没有签成'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setCheckoutNature(val)}
                  className={`rounded border px-2 py-1 ${checkoutNature === val ? 'border-[#245ce5] text-[#185bb1]' : 'border-[#dce4ec]'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            ),
          })}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[12px] font-medium text-[#526077]">退房类型</label>
              <MwSelect size="md" value={checkoutTypeCode} onChange={(e) => setCheckoutTypeCode(e.target.value)} className="mt-1 w-full">
                <option value="normal_expire">正常到期退房</option>
                <option value="early_tenant">租客提前退房</option>
                <option value="breach">违约清退</option>
              </MwSelect>
            </div>
            {checkoutNature === 'BREACH' && (
              <div>
                <label className="text-[12px] font-medium text-[#526077]">违约盈利（元）</label>
                <input
                  value={penaltyAmount}
                  disabled={!moneyVisible}
                  onChange={(e) => setPenaltyAmount(e.target.value)}
                  className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]"
                />
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[12px] font-medium text-[#526077]">预存电量剩余（度）</label>
              <input
                value={prepaidQty}
                disabled={!moneyVisible}
                onChange={(e) => setPrepaidQty(e.target.value)}
                className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]"
              />
            </div>
            <div>
              <label className="text-[12px] font-medium text-[#526077]">电价（元/度）</label>
              <input
                value={prepaidUnitPrice}
                disabled={!moneyVisible}
                onChange={(e) => setPrepaidUnitPrice(e.target.value)}
                className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]"
              />
            </div>
          </div>
          {motionlessRow({ label: '退房结算合计 ⓘ', value: `${totalLabel.text}${totalLabel.suffix}` })}
          <SettlementLinesEditor
            side="REFUND"
            title={`收 应退还租客：¥${activePreview?.settlement?.refundTotal ?? '0.00'}`}
            lines={refundLines}
            total={activePreview?.settlement?.refundTotal ?? '0.00'}
            moneyVisible={moneyVisible}
            collapsed={refundCollapsed}
            onToggleCollapsed={() => setRefundCollapsed((v) => !v)}
            onChangeLine={(key, patch) => setRefundLines((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)))}
            onRemoveLine={(key) => setRefundLines((rows) => rows.filter((r) => r.key !== key))}
            onAddLine={() =>
              setRefundLines((rows) => [
                ...rows,
                { key: `custom-refund-${Date.now()}`, feeName: '其他退还', side: 'REFUND', amount: '0.00', periodLabel: null, comment: '' },
              ])
            }
          />
          <SettlementLinesEditor
            side="DEDUCT"
            title={`收 应扣除租客：¥${activePreview?.settlement?.deductTotal ?? '0.00'}`}
            lines={deductLines}
            total={activePreview?.settlement?.deductTotal ?? '0.00'}
            moneyVisible={moneyVisible}
            collapsed={deductCollapsed}
            onToggleCollapsed={() => setDeductCollapsed((v) => !v)}
            onChangeLine={(key, patch) => setDeductLines((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)))}
            onRemoveLine={(key) => setDeductLines((rows) => rows.filter((r) => r.key !== key))}
            onAddLine={() =>
              setDeductLines((rows) => [
                ...rows,
                { key: `custom-deduct-${Date.now()}`, feeName: '其他扣款', side: 'DEDUCT', amount: '0.00', periodLabel: null, comment: '' },
              ])
            }
          />
          <div className="rounded-[8px] border border-dashed border-[#dce4ec] p-3 text-[11px] text-[#647189]">
            应扣能源费 / 交割信息 / 退房原因与评价：表单已展示；持久化列待接入，提交时不写入。
          </div>
          {motionButtons()}
        </div>
      )}
      {activeTab === 'tenant' && motionlessP('租客信息（只读，按权限掩码由接口提供；详情待接线）')}
      {activeTab === 'photos' && motionlessP('退房照片上传组件占位')}
      {activeTab === 'econtract' && motionlessP('电子合同及交割单（未接入）')}
    </>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div className="max-h-[92vh] w-full max-w-3xl space-y-3.5 overflow-y-auto rounded-[20px] bg-white p-6 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">
          {isV2Tenant
            ? `租客退房 — ${contract.contractNo}`
            : `步骤 ${checkoutStep}/2：${checkoutStep === 1 ? '退房清算试算' : '核对退款银行账户'} — ${contract.contractNo}`}
        </h3>
        {modalError && (
          <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>
        )}
        {isV2Tenant ? renderV2() : renderLegacy()}
      </div>
    </div>
  );
}

function motionlessField({
  label,
  value,
  readOnly,
  children,
  required,
}: {
  label: string;
  value?: string;
  readOnly?: boolean;
  children?: React.ReactNode;
  required?: boolean;
}) {
  return (
    <div>
      <label className="text-[12px] font-medium text-[#526077]">
        {label}
        {required ? ' *' : ''}
      </label>
      {children ?? (
        <input
          readOnly={readOnly}
          value={value}
          className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] bg-[#f8fbff] px-2.5 text-[13px]"
        />
      )}
    </div>
  );
}

function motionlessRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] px-3 py-2 text-[13px] font-semibold">
      {label}：{value}
    </div>
  );
}

function motionlessP(text: string) {
  return <p className="text-[13px] text-[#647189]">{text}</p>;
}