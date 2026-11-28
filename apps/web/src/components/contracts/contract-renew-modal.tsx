'use client';

import React, { useEffect, useRef, useState } from 'react';
import { MwSelect } from '@/components/mw-select';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';

export interface ContractRenewTarget {
  id: string;
  contractNo: string;
  contractEnd: string;
  rentPrice: string | null;
  depositMoney: string | null;
  version: number;
}

function addOneYear(dateStr: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return '';
  const yr = Number(dateStr.slice(0, 4)) + 1;
  return `${yr}${dateStr.slice(4)}`;
}

function editableMoney(value: string | null | undefined): string {
  if (!value || !/^\d+(\.\d{1,2})?$/.test(value)) return '';
  return value;
}

function initialRenewForm(contract: ContractRenewTarget) {
  return {
    newContractEnd: addOneYear(contract.contractEnd),
    newRentPrice: editableMoney(contract.rentPrice),
    newDepositMoney: editableMoney(contract.depositMoney),
    paymentMethodCode: 'monthly',
    freeRentDays: 0,
  };
}

export function ContractRenewModal({
  contract,
  onClose,
  onCompleted,
  onBeforeSubmit,
}: {
  contract: ContractRenewTarget | null;
  onClose: () => void;
  onCompleted: (notice: string) => void;
  onBeforeSubmit?: () => void;
}) {
  const [renewForm, setRenewForm] = useState(() =>
    contract ? initialRenewForm(contract) : initialRenewForm({
      id: '',
      contractNo: '',
      contractEnd: '2026-01-01',
      rentPrice: '0.00',
      depositMoney: '0.00',
      version: 0,
    }),
  );
  const [modalError, setModalError] = useState<string | null>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    const open = Boolean(contract);
    if (open && !wasOpen.current && contract) {
      setModalError(null);
      setRenewForm(initialRenewForm(contract));
    }
    wasOpen.current = open;
  }, [contract]);

  if (!contract) return null;

  const handleConfirmRenew = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    onBeforeSubmit?.();
    try {
      await apiRequest(`/api/v1/contracts/${contract.id}/renew`, {
        method: 'POST',
        withIdempotency: true,
        body: {
          newContractEnd: renewForm.newContractEnd,
          newRentPrice: normalizeMoneyInput(renewForm.newRentPrice),
          newDepositMoney: normalizeMoneyInput(renewForm.newDepositMoney),
          paymentMethodCode: renewForm.paymentMethodCode,
          freeRentDays: Number(renewForm.freeRentDays || 0),
          version: contract.version,
        },
      });
      onCompleted(`合同 ${contract.contractNo} 已续约生成新期次账单`);
      onClose();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <form onSubmit={(e) => void handleConfirmRenew(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">合同续约 — {contract.contractNo}</h3>
        {modalError && (
          <div className="rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] p-2.5 text-[12px] text-[#a43e42]">{modalError}</div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[12px] font-medium text-[#526077]">新到期日期</label>
            <input type="date" required value={renewForm.newContractEnd} onChange={(e) => setRenewForm({ ...renewForm, newContractEnd: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
          </div>
          <div>
            <label className="text-[12px] font-medium text-[#526077]">新周期付款方式</label>
            <MwSelect
              size="md"
              value={renewForm.paymentMethodCode}
              onChange={(e) => setRenewForm({ ...renewForm, paymentMethodCode: e.target.value })}
              className="mt-1 w-full"
            >
              <option value="monthly">按月付</option>
              <option value="quarterly">按季付</option>
              <option value="half_yearly">半年付</option>
              <option value="yearly">年付</option>
            </MwSelect>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="text-[12px] font-medium text-[#526077]">新月租金</label>
            <input required value={renewForm.newRentPrice} onChange={(e) => setRenewForm({ ...renewForm, newRentPrice: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
          </div>
          <div>
            <label className="text-[12px] font-medium text-[#526077]">新押金 (含差额)</label>
            <input required value={renewForm.newDepositMoney} onChange={(e) => setRenewForm({ ...renewForm, newDepositMoney: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
          </div>
          <div>
            <label className="text-[12px] font-medium text-[#526077]">免租期 (天)</label>
            <input type="number" min={0} value={renewForm.freeRentDays} onChange={(e) => setRenewForm({ ...renewForm, freeRentDays: Number(e.target.value) })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
          <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认续约生成账单</button>
        </div>
      </form>
    </div>
  );
}
