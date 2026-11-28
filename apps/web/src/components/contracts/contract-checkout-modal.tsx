'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Trash2 } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';

export interface ContractCheckoutTarget {
  id: string;
  contractNo: string;
  counterpartyNameSnapshot: string;
  version: number;
}

interface CheckoutAdjustmentInput {
  label: string;
  direction: 'DEDUCT' | 'REFUND';
  amount: string;
}

interface CheckoutPreview {
  contractId: string;
  depositHeld: string;
  proratedRentAmount: string;
  unpaidBillsTotal: string;
  extraDeductTotal?: string;
  extraRefundTotal?: string;
  netRefundOrCollect: string;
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
  const [checkoutStep, setCheckoutStep] = useState<1 | 2>(1);
  const [checkoutBank, setCheckoutBank] = useState({ accountName: '', bankName: '中国工商银行', accountNo: '' });
  const [checkoutAdjustments, setCheckoutAdjustments] = useState<CheckoutAdjustmentInput[]>([]);
  const [modalError, setModalError] = useState<string | null>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    const open = Boolean(contract);
    if (open && !wasOpen.current) {
      setModalError(null);
      setCheckoutStep(1);
      setCheckoutAdjustments([]);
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

  if (!contract) return null;

  const adjDeductTotal = checkoutAdjustments
    .filter((a) => a.direction === 'DEDUCT' && Number(a.amount) > 0)
    .reduce((acc, a) => acc + Number(a.amount), 0);
  const adjRefundTotal = checkoutAdjustments
    .filter((a) => a.direction === 'REFUND' && Number(a.amount) > 0)
    .reduce((acc, a) => acc + Number(a.amount), 0);
  const computedCheckoutNet = preview
    ? (Number(preview.netRefundOrCollect) - adjDeductTotal + adjRefundTotal).toFixed(2)
    : '0.00';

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
          refundAccountName: checkoutBank.accountName || contract.counterpartyNameSnapshot,
          refundBankName: checkoutBank.bankName || null,
          refundAccountNo: checkoutBank.accountNo || null,
          adjustments: checkoutAdjustments
            .filter((a) => a.label.trim() && Number(a.amount) > 0)
            .map((a) => ({
              label: a.label.trim(),
              direction: a.direction,
              amount: normalizeMoneyInput(a.amount),
            })),
          version: contract.version,
        },
      });
      onCompleted(
        res.data.contractStatus === 'CHECKING_OUT'
          ? `合同 ${contract.contractNo} 已提交退房审批单，请在「审批中心」通过后自动平账释放房源`
          : `合同 ${contract.contractNo} 已完成退房平账并自动冻结旧门锁密码、置房源为待保洁`,
      );
      setCheckoutStep(1);
      setCheckoutAdjustments([]);
      onClose();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div className="max-h-[92vh] w-full max-w-lg space-y-3.5 overflow-y-auto rounded-[20px] bg-white p-6 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">
          {checkoutStep === 1 ? '步骤 1/2：退房清算试算' : '步骤 2/2：核对退款银行账户'} — {contract.contractNo}
        </h3>
        {modalError && <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>}
        {checkoutStep === 1 ? (
          <>
            {preview?.latestWechatCheckout && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#bfd6ff] bg-[#e4eeff] p-3 text-[12px] text-[#185bb1]">
                <div>
                  <div className="font-semibold">已关联租客小程序退房申请</div>
                  <div>期望退房日：{preview.latestWechatCheckout.expectedDate} · 收款户名：{preview.latestWechatCheckout.refundAccountName || '待核对'}</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCheckoutDate(preview.latestWechatCheckout!.expectedDate);
                    setCheckoutBank({
                      accountName: preview.latestWechatCheckout!.refundAccountName || contract.counterpartyNameSnapshot,
                      bankName: preview.latestWechatCheckout!.refundBankName || '中国工商银行',
                      accountNo: preview.latestWechatCheckout!.refundAccountMasked || '',
                    });
                  }}
                  className="rounded bg-white px-2.5 py-1 font-medium text-[#245ce5] shadow-xs"
                >
                  带入申请日期与账户
                </button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[12px] font-medium text-[#526077]">实际退房日</label>
                <input type="date" value={checkoutDate} onChange={(e) => setCheckoutDate(e.target.value)} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">退租原因</label>
                <MwSelect
                  size="md"
                  value={checkoutTypeCode}
                  onChange={(e) => setCheckoutTypeCode(e.target.value)}
                  className="mt-1 w-full"
                >
                  <option value="normal_expire">正常到期退房</option>
                  <option value="early_tenant">租客提前退房</option>
                  <option value="breach">违约清退</option>
                  <option value="agreement">双方协商解约</option>
                </MwSelect>
              </div>
            </div>
            {preview && (
              <div className="space-y-1.5 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-4 text-[13px]">
                <div className="flex justify-between">
                  <span className="text-[#647189]">已持押金：</span>
                  <span className="font-mono font-medium">¥{preview.depositHeld}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#647189]">当期折算租金：</span>
                  <span className="font-mono font-medium">-¥{preview.proratedRentAmount}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#647189]">已到期未结欠费账单 ({preview.unpaidBills?.length ?? 0} 笔)：</span>
                  <span className="font-mono font-medium">-¥{preview.unpaidBillsTotal}</span>
                </div>
                {adjDeductTotal > 0 && (
                  <div className="flex justify-between text-[#a43e42]">
                    <span>手工扣款调整：</span>
                    <span className="font-mono">-¥{adjDeductTotal.toFixed(2)}</span>
                  </div>
                )}
                {adjRefundTotal > 0 && (
                  <div className="flex justify-between text-[#216c54]">
                    <span>手工退费补贴：</span>
                    <span className="font-mono">+¥{adjRefundTotal.toFixed(2)}</span>
                  </div>
                )}
                <div className="flex justify-between border-t border-[#dce4ec] pt-2 font-semibold">
                  <span>最终净退/应收：</span>
                  <span className="font-mono text-[#245ce5]">¥{computedCheckoutNet}</span>
                </div>
              </div>
            )}
            <div className="rounded-[12px] border border-[#dce4ec] p-3">
              <div className="mb-2 flex items-center justify-between text-[12px] font-medium text-[#4f5368]">
                <span>退房清算加减项（卫生/水电/违约金）</span>
                <button
                  type="button"
                  onClick={() =>
                    setCheckoutAdjustments([...checkoutAdjustments, { label: '保洁损坏扣款', direction: 'DEDUCT', amount: '100.00' }])
                  }
                  className="text-[#245ce5] hover:underline"
                >
                  + 添加调整项
                </button>
              </div>
              {checkoutAdjustments.map((adj, idx) => (
                <div key={idx} className="mb-1.5 flex items-center gap-1.5">
                  <input
                    value={adj.label}
                    onChange={(e) => {
                      const next = [...checkoutAdjustments];
                      next[idx] = { ...adj, label: e.target.value };
                      setCheckoutAdjustments(next);
                    }}
                    className="h-[32px] flex-1 rounded border border-[#dce4ec] px-2 text-[12px]"
                  />
                  <MwSelect
                    size="xs"
                    value={adj.direction}
                    onChange={(e) => {
                      const next = [...checkoutAdjustments];
                      next[idx] = { ...adj, direction: e.target.value as 'DEDUCT' | 'REFUND' };
                      setCheckoutAdjustments(next);
                    }}
                    className="w-[94px]"
                  >
                    <option value="DEDUCT">扣款 (-)</option>
                    <option value="REFUND">退费 (+)</option>
                  </MwSelect>
                  <input
                    value={adj.amount}
                    onChange={(e) => {
                      const next = [...checkoutAdjustments];
                      next[idx] = { ...adj, amount: e.target.value };
                      setCheckoutAdjustments(next);
                    }}
                    className="h-[32px] w-24 rounded border border-[#dce4ec] px-2 font-mono text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => setCheckoutAdjustments(checkoutAdjustments.filter((_, i) => i !== idx))}
                    className="text-[#a43e42]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
            {preview?.checkoutAuditRequired && (
              <div className="rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2 text-[11px] text-[#9a5b10]">
                ⚠️ 当前租户已启用退房审批门控：提交后合同进入「退房清算中」，需在审批中心通过后自动结清。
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
                  placeholder="6222..."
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
                {preview?.checkoutAuditRequired ? '提交退房审批' : '确认退房平账并释放房源'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
