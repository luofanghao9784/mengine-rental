'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MwSelect } from '@/components/mw-select';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';

export interface ContractExchangeTarget {
  id: string;
  contractNo: string;
  rentPrice: string | null;
  depositMoney: string | null;
  version: number;
}

interface VacantRoom {
  id: string;
  housingId: string;
  businessType: string;
  houseCode: string;
  roomNumber: string;
  pricingAmount: string;
}

function editableMoney(value: string | null | undefined): string {
  if (!value || !/^\d+(\.\d{1,2})?$/.test(value)) return '';
  return value;
}

function initialExchangeForm(contract: ContractExchangeTarget) {
  return {
    targetRoomId: '',
    exchangeDate: new Date().toISOString().slice(0, 10),
    mode: 'RE_SIGN' as 'RE_SIGN' | 'ORIGINAL_TERMS',
    newRentPrice: editableMoney(contract.rentPrice),
    newDepositMoney: editableMoney(contract.depositMoney),
    paymentMethodCode: 'monthly',
    serviceFee: '0.00',
  };
}

export function ContractExchangeModal({
  contract,
  companyId,
  onClose,
  onCompleted,
  onBeforeSubmit,
}: {
  contract: ContractExchangeTarget | null;
  companyId: string | null;
  onClose: () => void;
  onCompleted: (notice: string) => void;
  onBeforeSubmit?: () => void;
}) {
  const [exchangeForm, setExchangeForm] = useState(() =>
    initialExchangeForm(
      contract ?? { id: '', contractNo: '', rentPrice: '0.00', depositMoney: '0.00', version: 0 },
    ),
  );
  const [modalError, setModalError] = useState<string | null>(null);
  const wasOpen = useRef(false);

  const { data: vacantRooms } = useQuery({
    queryKey: ['vacant-rooms-for-contract', companyId],
    enabled: Boolean(companyId && contract),
    queryFn: async () =>
      (
        await apiRequest<VacantRoom[]>('/api/v1/rooms?leaseState=VACANT&pageSize=50')
      ).data,
  });

  useEffect(() => {
    const open = Boolean(contract);
    if (open && !wasOpen.current && contract) {
      setModalError(null);
      setExchangeForm({
        ...initialExchangeForm(contract),
        targetRoomId: vacantRooms?.[0]?.id || '',
      });
    }
    wasOpen.current = open;
  }, [contract, vacantRooms]);

  if (!contract) return null;

  const handleConfirmExchange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exchangeForm.targetRoomId) return;
    const rentRaw = exchangeForm.mode === 'ORIGINAL_TERMS' ? editableMoney(contract.rentPrice) : exchangeForm.newRentPrice;
    const depositRaw = exchangeForm.mode === 'ORIGINAL_TERMS' ? editableMoney(contract.depositMoney) : exchangeForm.newDepositMoney;
    if (!rentRaw || !depositRaw) {
      setModalError('金额不可见，请填写新租金和新押金');
      return;
    }
    setModalError(null);
    onBeforeSubmit?.();
    try {
      await apiRequest(`/api/v1/contracts/${contract.id}/exchange`, {
        method: 'POST',
        body: {
          targetRoomId: exchangeForm.targetRoomId,
          exchangeDate: exchangeForm.exchangeDate,
          mode: exchangeForm.mode,
          newRentPrice: normalizeMoneyInput(rentRaw),
          newDepositMoney: normalizeMoneyInput(depositRaw),
          paymentMethodCode: exchangeForm.paymentMethodCode,
          serviceFee: normalizeMoneyInput(exchangeForm.serviceFee || '0.00'),
          version: contract.version,
        },
      });
      onCompleted(
        exchangeForm.mode === 'ORIGINAL_TERMS'
          ? `合同 ${contract.contractNo} 已按原条件完成换房并迁移门锁权限`
          : `合同 ${contract.contractNo} 已完成重签换房清算`,
      );
      onClose();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <form onSubmit={(e) => void handleConfirmExchange(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">契约换房 — {contract.contractNo}</h3>
        {modalError && <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>}
        <div>
          <label className="text-[12px] font-medium text-[#526077]">换房模式</label>
          <div className="mt-1 grid grid-cols-2 gap-2 text-[12px]">
            <button
              type="button"
              onClick={() => setExchangeForm({ ...exchangeForm, mode: 'RE_SIGN' })}
              className={`rounded-[8px] border py-2 font-medium ${
                exchangeForm.mode === 'RE_SIGN' ? 'border-[#245ce5] bg-[#e4eeff] text-[#185bb1]' : 'border-[#dce4ec] text-[#526077]'
              }`}
            >
              重签新租金合同
            </button>
            <button
              type="button"
              onClick={() => setExchangeForm({ ...exchangeForm, mode: 'ORIGINAL_TERMS' })}
              className={`rounded-[8px] border py-2 font-medium ${
                exchangeForm.mode === 'ORIGINAL_TERMS' ? 'border-[#245ce5] bg-[#e4eeff] text-[#185bb1]' : 'border-[#dce4ec] text-[#526077]'
              }`}
            >
              按原合同条件平移换房
            </button>
          </div>
        </div>
        <div>
          <label className="text-[12px] font-medium text-[#526077]">选定空置新房间</label>
          <MwSelect
            required
            size="md"
            value={exchangeForm.targetRoomId || vacantRooms?.[0]?.id || ''}
            onChange={(e) => setExchangeForm({ ...exchangeForm, targetRoomId: e.target.value })}
            className="mt-1 w-full"
          >
            {vacantRooms?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.houseCode} · {r.roomNumber} (¥{r.pricingAmount})
              </option>
            ))}
          </MwSelect>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="text-[12px] font-medium text-[#526077]">换房生效日期</label>
            <input type="date" required value={exchangeForm.exchangeDate} onChange={(e) => setExchangeForm({ ...exchangeForm, exchangeDate: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 text-[12px]" />
          </div>
          <div>
            <label className="text-[12px] font-medium text-[#526077]">换房手续费 (元)</label>
            <input value={exchangeForm.serviceFee} onChange={(e) => setExchangeForm({ ...exchangeForm, serviceFee: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
          </div>
        </div>
        {exchangeForm.mode === 'RE_SIGN' && (
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-[12px] font-medium text-[#526077]">新月租</label>
              <input required value={exchangeForm.newRentPrice} onChange={(e) => setExchangeForm({ ...exchangeForm, newRentPrice: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
            </div>
            <div>
              <label className="text-[12px] font-medium text-[#526077]">新押金</label>
              <input required value={exchangeForm.newDepositMoney} onChange={(e) => setExchangeForm({ ...exchangeForm, newDepositMoney: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
          <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
            {exchangeForm.mode === 'ORIGINAL_TERMS' ? '原条件迁移房间并重设门锁' : '确认换房并重签'}
          </button>
        </div>
      </form>
    </div>
  );
}
