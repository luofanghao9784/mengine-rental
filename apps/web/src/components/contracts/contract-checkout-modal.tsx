'use client';

import React, { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { nonNegativeMoneySchema } from '@mengine/contracts';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { MwSelect } from '@/components/mw-select';
import { apiRequest } from '@/lib/api';
import { contractCheckoutPath, formatCheckoutPreviewTotal, isCheckoutPreviewConflict, type CheckoutPreview } from '@/lib/contract-checkout';
import { normalizeMoneyInput } from '@/lib/format';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import {
  SettlementLinesEditor,
  formatSettlementTotalLabel,
  type SettlementLineRow,
} from '@/components/contracts/settlement-lines-editor';

const SPLIT_NOTICE_KEY = 'qft-tenant-checkout-split-notice-dismissed';

/** 结算输入防抖窗口：连续按键只发最后一次试算请求。 */
const SETTLEMENT_INPUT_DEBOUNCE_MS = 400;
const DEFAULT_PREPAID_UNIT_PRICE = '0.60';
const PENALTY_LINE_KEY = 'penalty';
const CUSTOM_LINE_KEY_PREFIX = 'custom-';

export interface ContractCheckoutTarget {
  id: string;
  contractNo: string;
  counterpartyNameSnapshot: string;
  version: number;
  /** 合同列表/详情接口自带；有值时直接固定退房弹窗形态，避免试算期间在 v2 与旧版之间闪动。 */
  lifecycleVersion?: number;
  /** 退房弹窗也用于房东合同；房东合同同样有 lifecycleVersion，但只有租客合同才走 v2 向导。缺省按租客合同处理。 */
  rentType?: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
}

type CheckoutTab = 'checkout' | 'tenant' | 'photos' | 'econtract';

interface ContractCheckoutModalProps {
  contract: ContractCheckoutTarget | null;
  onClose: () => void;
  onCompleted: (notice: string) => void;
  onBeforeSubmit?: () => void;
}

export function ContractCheckoutModal({ contract, ...props }: ContractCheckoutModalProps) {
  // 关闭或切换合同都重新初始化表单（含防抖值），第一笔试算就不会使用上次的输入。
  return contract ? <ContractCheckoutForm key={contract.id} contract={contract} {...props} /> : null;
}

function ContractCheckoutForm({
  contract,
  onClose,
  onCompleted,
  onBeforeSubmit,
}: Omit<ContractCheckoutModalProps, 'contract'> & { contract: ContractCheckoutTarget }) {
  const [checkoutDate, setCheckoutDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [checkoutTypeCode, setCheckoutTypeCode] = useState('normal_expire');
  const [checkoutNature, setCheckoutNature] = useState<'NORMAL' | 'BREACH' | 'NO_DEAL'>('NORMAL');
  const [penaltyAmount, setPenaltyAmount] = useState('');
  const [debouncedPenaltyAmount, setDebouncedPenaltyAmount] = useState('');
  const [prepaidQty, setPrepaidQty] = useState('');
  const [prepaidUnitPrice, setPrepaidUnitPrice] = useState(DEFAULT_PREPAID_UNIT_PRICE);
  const [checkoutStep, setCheckoutStep] = useState<1 | 2>(1);
  const [legacyConfirmation, setLegacyConfirmation] = useState<{
    preview: CheckoutPreview;
    date: string;
    version: number;
  } | null>(null);
  const [activeTab, setActiveTab] = useState<CheckoutTab>('checkout');
  const [checkoutBank, setCheckoutBank] = useState({ accountName: '', bankName: '中国工商银行', accountNo: '' });
  const [refundCollapsed, setRefundCollapsed] = useState(false);
  const [deductCollapsed, setDeductCollapsed] = useState(false);
  const customLineId = useRef(0);
  const [showSplitNotice, setShowSplitNotice] = useState(true);
  const [modalError, setModalError] = useState<string | null>(null);
  // 生命周期版本锁存：同一合同内首次确定后不再随试算请求变化，避免 v2 / 旧版向导来回闪。
  const [latchedLifecycleVersion, setLatchedLifecycleVersion] = useState<number>();

  useEffect(() => {
    setShowSplitNotice(typeof window !== 'undefined' && localStorage.getItem(SPLIT_NOTICE_KEY) !== '1');
  }, []);

  // 输入框绑定即时 state（用户立即看到自己输入的值），只有请求参数用防抖后的值。
  const debouncedCheckoutDate = useDebouncedValue(checkoutDate, SETTLEMENT_INPUT_DEBOUNCE_MS);
  const debouncedPrepaidQty = useDebouncedValue(prepaidQty, SETTLEMENT_INPUT_DEBOUNCE_MS);
  const debouncedPrepaidUnitPrice = useDebouncedValue(prepaidUnitPrice, SETTLEMENT_INPUT_DEBOUNCE_MS);
  const isBreach = checkoutNature === 'BREACH';
  const previewPenaltyAmount = isBreach ? debouncedPenaltyAmount : '';
  const previewPrepaidUnitPrice = debouncedPrepaidQty ? debouncedPrepaidUnitPrice || DEFAULT_PREPAID_UNIT_PRICE : '';
  const effectivePrepaidUnitPrice = prepaidQty ? prepaidUnitPrice || DEFAULT_PREPAID_UNIT_PRICE : '';

  useEffect(() => {
    if (!isBreach) return;
    const timer = setTimeout(() => setDebouncedPenaltyAmount(penaltyAmount), SETTLEMENT_INPUT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [isBreach, penaltyAmount]);

  const contractLifecycleVersion =
    contract.rentType === 'LANDLORD_PAYABLE' ? undefined : contract.lifecycleVersion;
  // 已确定的版本：合同自带优先，其次用首次试算锁存下来的值。
  const knownLifecycleVersion = contractLifecycleVersion ?? latchedLifecycleVersion;

  const previewQuery = useQuery({
    queryKey: ['checkout-preview', contract.id, debouncedCheckoutDate],
    // 已知是 v2 时不再额外发「只带日期」的试探请求，直接等 v2 完整参数的那次试算。
    enabled: knownLifecycleVersion !== 2,
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (
        await apiRequest<CheckoutPreview>(
          `/api/v1/contracts/${contract.id}/checkout-preview?actualCheckoutDate=${debouncedCheckoutDate}`,
        )
      ).data,
  });

  const preview = previewQuery.data?.contractId === contract.id ? previewQuery.data : undefined;
  const previewSettled = !previewQuery.isPending;
  const effectiveLifecycleVersion =
    knownLifecycleVersion ?? (previewSettled ? preview?.lifecycleVersion : undefined);
  const isV2Tenant = effectiveLifecycleVersion === 2;
  // 版本未知：首次试算还没回来且合同本身没带版本。此时显示加载态，不先渲染旧版向导。
  const lifecycleVersionUnknown = knownLifecycleVersion == null && !previewSettled;

  // 首次拿到 preview.lifecycleVersion 后锁存；同一合同内不再变化。
  useEffect(() => {
    if (contract.rentType === 'LANDLORD_PAYABLE' || contract.lifecycleVersion != null) return;
    const version = preview?.lifecycleVersion;
    if (version == null) return;
    setLatchedLifecycleVersion((prev) => prev ?? version);
  }, [contract, preview?.lifecycleVersion]);

  const { data: v2PreviewData, isFetching: v2PreviewFetching, isPlaceholderData: v2PreviewPlaceholder, refetch: refetchV2 } = useQuery({
    queryKey: [
      'checkout-preview-v2',
      contract.id,
      debouncedCheckoutDate,
      checkoutNature,
      previewPenaltyAmount,
      debouncedPrepaidQty,
      previewPrepaidUnitPrice,
    ],
    enabled: isV2Tenant,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const params = new URLSearchParams({
        actualCheckoutDate: debouncedCheckoutDate,
        checkoutNature,
      });
      if (previewPenaltyAmount) params.set('penaltyAmount', normalizeMoneyInput(previewPenaltyAmount));
      if (debouncedPrepaidQty) {
        params.set('prepaidElectricityQuantity', normalizeMoneyInput(debouncedPrepaidQty));
        params.set('prepaidElectricityUnitPrice', normalizeMoneyInput(previewPrepaidUnitPrice));
      }
      return (
        await apiRequest<CheckoutPreview>(
          `/api/v1/contracts/${contract.id}/checkout-preview?${params.toString()}`,
        )
      ).data;
    },
  });
  const v2Preview = v2PreviewData?.contractId === contract.id ? v2PreviewData : undefined;

  const activePreview = isV2Tenant ? v2Preview ?? preview : preview;
  const isLegacyTenant = !isV2Tenant && contract.rentType !== 'LANDLORD_PAYABLE';
  const reviewableLegacyPreview = previewQuery.isSuccess && !previewQuery.isFetching &&
    !previewQuery.isPlaceholderData && debouncedCheckoutDate === checkoutDate && preview?.previewBillLineKeys !== undefined
    ? preview : undefined;

  // 试算跟上最后一次输入后，才使用当前结果回显默认行或提交。
  const settlementInputsPending =
    debouncedCheckoutDate !== checkoutDate ||
    (isBreach && previewPenaltyAmount !== penaltyAmount) ||
    debouncedPrepaidQty !== prepaidQty ||
    previewPrepaidUnitPrice !== effectivePrepaidUnitPrice ||
    v2PreviewFetching;
  const settlementReady = Boolean(v2Preview?.settlement) && !v2PreviewPlaceholder && !settlementInputsPending;
  const settlement = activePreview?.settlement;
  // 即使仍在展示上一次试算，也不要回显当前试算参数已经移除的违约金行。
  const defaultDeductLines = previewPenaltyAmount
    ? settlement?.deductLines
    : settlement?.deductLines.filter((line) => line.key !== PENALTY_LINE_KEY);
  const draftBaseline = useRef<string | undefined>(undefined);
  function bindDraft() {
    const baseline = activePreview?.previewBillLineKeys;
    if (baseline?.startsWith('ex1-')) draftBaseline.current ??= baseline;
  }
  const { lines: refundLines, edit: editRefund, clear: clearRefund } = useSettlementLines(bindDraft, settlementReady, settlement?.refundLines);
  const { lines: deductLines, edit: editDeduct, clear: clearDeduct } = useSettlementLines(
    bindDraft,
    settlementReady,
    defaultDeductLines,
    isBreach ? undefined : PENALTY_LINE_KEY,
  );
  const moneyVisible = settlement?.moneyVisible !== false;
  const refundCents = moneyVisible ? sumSettlementCents(refundLines) : null;
  const deductCents = moneyVisible ? sumSettlementCents(deductLines) : null;
  const totalCents = refundCents === null || deductCents === null ? null : deductCents - refundCents;
  const totalLabel = formatSettlementTotalLabel(moneyVisible ? formatSettlementCents(totalCents) : REDACTED_MONEY);

  function changeCheckoutNature(nature: typeof checkoutNature) {
    setCheckoutNature(nature);
    if (nature !== 'BREACH') {
      setPenaltyAmount('');
      setDebouncedPenaltyAmount('');
    }
  }

  function addSettlementLine(side: SettlementLineRow['side'], feeName: string) {
    const key = `${CUSTOM_LINE_KEY_PREFIX}${side.toLowerCase()}-${++customLineId.current}`;
    const edit = side === 'REFUND' ? editRefund : editDeduct;
    edit(key, { key, feeName, side, amount: '0.00', periodLabel: null, comment: '' });
  }

  const reviewLegacyCheckout = () => {
    if (isLegacyTenant) {
      if (!reviewableLegacyPreview) return;
      // 核对账户期间即使后台刷新，也继续提交经办人刚刚核对过的试算。
      setLegacyConfirmation({ preview: reviewableLegacyPreview, date: checkoutDate, version: contract.version });
    }
    setCheckoutStep(2);
  };

  const handleConfirmCheckout = async () => {
    if (isLegacyTenant && legacyConfirmation?.preview.contractId !== contract.id) return;
    setModalError(null);
    onBeforeSubmit?.();
    try {
      const confirmation = isLegacyTenant ? legacyConfirmation : null;
      const billLineKeys = isV2Tenant ? draftBaseline.current ?? activePreview?.previewBillLineKeys : confirmation?.preview.previewBillLineKeys;
      const path = contractCheckoutPath(contract.id, billLineKeys);
      const res = await apiRequest<{ contractStatus: string }>(path, {
        method: 'POST',
        withIdempotency: true,
        body: {
          actualCheckoutDate: confirmation?.date ?? checkoutDate,
          checkoutTypeCode,
          ...(isV2Tenant
            ? {
                checkoutNature,
                ...(isBreach && penaltyAmount ? { penaltyAmount: normalizeMoneyInput(penaltyAmount) } : {}),
                ...(prepaidQty
                  ? {
                      prepaidElectricity: {
                        quantity: normalizeMoneyInput(prepaidQty),
                        unitPrice: normalizeMoneyInput(effectivePrepaidUnitPrice),
                      },
                    }
                  : {}),
                settlementRefundLines: refundLines,
                settlementDeductLines: deductLines,
              }
            : {
                adjustments: [],
                refundAccountName: checkoutBank.accountName || contract.counterpartyNameSnapshot,
                refundBankName: checkoutBank.bankName || null,
                refundAccountNo: checkoutBank.accountNo || null,
              }),
          version: confirmation?.version ?? contract.version,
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
      if (isV2Tenant && activePreview?.previewBillLineKeys?.startsWith('ex1-') && isCheckoutPreviewConflict(err)) {
        draftBaseline.current = undefined;
        clearRefund();
        clearDeduct();
        void refetchV2();
      }
      if (isLegacyTenant && isCheckoutPreviewConflict(err)) {
        setLegacyConfirmation(null);
        setCheckoutStep(1);
        void previewQuery.refetch();
      }
    }
  };

  const dismissSplitNotice = () => {
    localStorage.setItem(SPLIT_NOTICE_KEY, '1');
    setShowSplitNotice(false);
  };

  const legacyPreview = isLegacyTenant ? reviewableLegacyPreview : activePreview;
  const legacyTotalLabel = isLegacyTenant && legacyPreview?.settlementDirection
    ? formatCheckoutPreviewTotal(legacyPreview) : undefined;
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
          {legacyPreview && (
            <div className="space-y-1.5 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-4 text-[13px]">
              <div className="flex justify-between">
                <span className="text-[#647189]">已持押金：</span>
                <span className="font-mono font-medium">¥{legacyPreview.depositHeld}</span>
              </div>
              <div className="flex justify-between font-semibold">
                <span>最终净退/应收：</span>
                <span className="font-mono text-[#245ce5]">{legacyTotalLabel ?? `¥${legacyPreview.netRefundOrCollect}`}</span>
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
              取消
            </button>
            <button
              type="button"
              disabled={isLegacyTenant && !reviewableLegacyPreview}
              onClick={reviewLegacyCheckout}
              className="mw-btn-primary px-4 py-2 text-[13px] font-medium disabled:opacity-50"
            >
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
              {(isLegacyTenant ? legacyConfirmation?.preview : activePreview)?.checkoutAuditRequired
                ? '提交退房审批' : '确认退房平账并释放房源'}
            </button>
          </div>
        </>
      )}
    </>
  );

  function motionButtons() {
    const disabled = !settlementReady || activePreview?.canConfirmCheckout === false || totalCents === null;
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
                  onClick={() => changeCheckoutNature(val)}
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
            {isBreach && (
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
            title="收 应退还租客"
            lines={refundLines}
            total={formatSettlementCents(refundCents)}
            moneyVisible={moneyVisible}
            collapsed={refundCollapsed}
            onToggleCollapsed={() => setRefundCollapsed((v) => !v)}
            onChangeLine={(line, patch) => editRefund(line.key, { ...line, ...patch })}
            onRemoveLine={(key) => editRefund(key, null)}
            onAddLine={() => addSettlementLine('REFUND', '其他退还')}
          />
          <SettlementLinesEditor
            side="DEDUCT"
            title="收 应扣除租客"
            lines={deductLines}
            total={formatSettlementCents(deductCents)}
            moneyVisible={moneyVisible}
            collapsed={deductCollapsed}
            onToggleCollapsed={() => setDeductCollapsed((v) => !v)}
            onChangeLine={(line, patch) => editDeduct(line.key, { ...line, ...patch })}
            onRemoveLine={(key) => editDeduct(key, null)}
            onAddLine={() => addSettlementLine('DEDUCT', '其他扣款')}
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

  const checkoutError = modalError ?? (isLegacyTenant && checkoutStep === 1 ? previewQuery.error?.message : undefined);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div className="max-h-[92vh] w-full max-w-3xl space-y-3.5 overflow-y-auto rounded-[20px] bg-white p-6 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">
          {isV2Tenant
            ? `租客退房 — ${contract.contractNo}`
            : lifecycleVersionUnknown
              ? `退房清算试算 — ${contract.contractNo}`
              : `步骤 ${checkoutStep}/2：${checkoutStep === 1 ? '退房清算试算' : '核对退款银行账户'} — ${contract.contractNo}`}
        </h3>
        {checkoutError && (
          <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{checkoutError}</div>
        )}
        {isV2Tenant ? (
          renderV2()
        ) : lifecycleVersionUnknown ? (
          <p className="text-[13px] text-[#647189]">正在加载退房试算…</p>
        ) : (
          renderLegacy()
        )}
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

function useSettlementLines(
  bindDraft: () => void,
  settlementReady: boolean,
  serverLines: SettlementLineRow[] = [],
  resetLineKey?: string,
) {
  const [edits, setEdits] = useState(() => new Map<string, SettlementLineRow | null>());

  function edit(key: string, line: SettlementLineRow | null) {
    bindDraft();
    setEdits((current) => new Map(current).set(key, line));
  }

  const serverKeys = new Set(serverLines.map((line) => line.key));
  const lines = serverLines.flatMap((line) => {
    const edited = edits.get(line.key);
    return edited === null ? [] : [edited ?? line];
  });

  const discardedKeys = new Set<string>();
  // 退出违约时立即清除违约金草稿，含删除标记。
  if (resetLineKey !== undefined && edits.has(resetLineKey)) discardedKeys.add(resetLineKey);
  // 只有新增行可以独立于试算。有效试算缺少系统行时丢弃手改金额，删除标记仍按 key 保留。
  for (const [key, line] of edits) {
    if (line === null || serverKeys.has(key)) continue;
    if (key.startsWith(CUSTOM_LINE_KEY_PREFIX)) {
      lines.push(line);
    } else if (settlementReady) {
      discardedKeys.add(key);
    }
  }

  // 提交空数组时服务端会使用默认行。只在该侧确实需要回显时，清除回显行的删除标记。
  const restoreDefaults = settlementReady && lines.length === 0 && serverLines.length > 0;
  if (restoreDefaults) {
    for (const line of serverLines) discardedKeys.add(line.key);
  }
  if (discardedKeys.size > 0) {
    const next = new Map(edits);
    for (const key of discardedKeys) next.delete(key);
    setEdits(next);
  }
  return { lines: restoreDefaults ? serverLines : lines, edit, clear: () => setEdits(new Map()) };
}

function sumSettlementCents(lines: SettlementLineRow[]): bigint | null {
  let cents = 0n;
  for (const line of lines) {
    const amount = nonNegativeMoneySchema.safeParse(line.amount);
    if (!amount.success) return null;
    cents += BigInt(amount.data.replace('.', ''));
  }
  return cents;
}

function formatSettlementCents(cents: bigint | null): string {
  if (cents === null) return '—';
  const negative = cents < 0n;
  const digits = (negative ? -cents : cents).toString().padStart(3, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
