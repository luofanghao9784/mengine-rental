'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PriceUnit } from '@mengine/contracts';
import { MwSelect } from '@/components/mw-select';
import { PendingCollectionConfirmButton } from '@/components/property/pending-collection-confirm-button';
import { PRICE_UNIT_LABELS } from '@/components/property/property-labels';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';

export interface ContractExchangeTarget {
  id: string;
  contractNo: string;
  contractEnd?: string | null;
  roomId?: string | null;
  rentPrice: string | null;
  priceUnit?: PriceUnit | null;
  depositMoney: string | null;
  version: number;
  counterpartyNameSnapshot?: string | null;
}

export interface VacantRoom {
  id: string;
  housingId: string;
  businessType: string;
  houseCode: string;
  roomNumber: string;
  pricingAmount: string;
}

type EnergyKey = 'water' | 'electricity' | 'gas';

interface EnergyReading {
  lastReading: string;
  currentReading: string;
  unitPrice: string;
  overdueFee: string;
}

interface ExchangeForm {
  contractId: string;
  version: number;
  targetRoomId: string;
  /** 全房通采集字段「原房间信息 · 退房时间*」。 */
  exchangeDate: string;
  reason: string;
  remark: string;
  /** 现有 /exchange 接口仍需要的字段；全房通换房弹窗未采集到。 */
  newRentPrice: string;
  priceUnit: PriceUnit;
  newDepositMoney: string;
  serviceFee: string;
  energy: Record<EnergyKey, EnergyReading>;
  propertyFeePaidUntil: string;
  propertyFeeOwed: string;
  propertyFeeUnitPrice: string;
}

function editableMoney(value: string | null | undefined): string {
  if (!value || !/^\d+(\.\d{1,2})?$/.test(value)) return '';
  return value;
}

function emptyEnergyReading(): EnergyReading {
  return { lastReading: '', currentReading: '', unitPrice: '', overdueFee: '' };
}

function exchangeContractTerms(contract: ContractExchangeTarget) {
  return {
    contractId: contract.id,
    version: contract.version,
    newRentPrice: editableMoney(contract.rentPrice),
    priceUnit: contract.priceUnit ?? 'PER_MONTH',
    newDepositMoney: editableMoney(contract.depositMoney),
  };
}

function initialExchangeForm(contract: ContractExchangeTarget): ExchangeForm {
  return {
    ...exchangeContractTerms(contract),
    targetRoomId: '',
    exchangeDate: new Date().toISOString().slice(0, 10),
    reason: '',
    remark: '',
    serviceFee: '0.00',
    energy: {
      water: emptyEnergyReading(),
      electricity: emptyEnergyReading(),
      gas: emptyEnergyReading(),
    },
    propertyFeePaidUntil: '',
    propertyFeeOwed: '',
    propertyFeeUnitPrice: '',
  };
}

const ENERGY_ROWS: Array<{ key: EnergyKey; label: string }> = [
  { key: 'water', label: '水费' },
  { key: 'electricity', label: '电费' },
  { key: 'gas', label: '气费' },
];

const FIELD_CLASS =
  'mt-1 h-[34px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]';
const READ_ONLY_CLASS =
  'mt-1 h-[34px] w-full rounded-[8px] border border-[#dce4ec] bg-[#f8fafc] px-2 text-[12px] text-[#526077]';
const SECTION_CLASS = 'rounded-[12px] border border-[#e6ebf2] bg-white p-3';
const SECTION_TITLE_CLASS = 'text-[13px] font-semibold text-[#191b2e]';
const PENDING_CLASS =
  'rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-2.5 py-1.5 text-[12px] text-[#9a5b10]';

export function ContractExchangeModal({
  contract,
  companyId,
  vacantRooms: providedVacantRooms,
  submitDisabled = false,
  showLegacyOriginalTerms = false,
  onClose,
  onCompleted,
  onBeforeSubmit,
}: {
  contract: ContractExchangeTarget | null;
  companyId: string | null;
  /** 列表页已有空置房快照时传入，避免重复请求；不传则弹窗自行查询。 */
  vacantRooms?: VacantRoom[];
  submitDisabled?: boolean;
  /** 保留旧的「按原合同条件平移」内部实现入口；全房通原条件换房表单仍待采集。 */
  showLegacyOriginalTerms?: boolean;
  onClose: () => void;
  onCompleted: (notice: string) => void;
  onBeforeSubmit?: () => void;
}) {
  const [exchangeForm, setExchangeForm] = useState<ExchangeForm>(() =>
    initialExchangeForm(
      contract ?? { id: '', contractNo: '', contractEnd: '', rentPrice: '0.00', depositMoney: '0.00', version: 0 },
    ),
  );
  const [modalError, setModalError] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [legacyNotice, setLegacyNotice] = useState(false);
  const [originalTermsBlocked, setOriginalTermsBlocked] = useState<string | null>(null);
  const wasOpen = useRef(false);

  const { data: fetchedVacantRooms } = useQuery({
    queryKey: ['vacant-rooms-for-contract', companyId],
    enabled: Boolean(companyId && contract && !providedVacantRooms),
    queryFn: async () =>
      (
        await apiRequest<VacantRoom[]>('/api/v1/rooms?leaseState=VACANT&pageSize=50')
      ).data,
  });
  const vacantRooms = providedVacantRooms ?? fetchedVacantRooms;

  useEffect(() => {
    const open = Boolean(contract);
    if (open && !wasOpen.current && contract) {
      setModalError(null);
      setHelpOpen(false);
      setLegacyNotice(false);
      setOriginalTermsBlocked(null);
      setExchangeForm({
        ...initialExchangeForm(contract),
        targetRoomId: vacantRooms?.[0]?.id || '',
      });
    } else if (contract) {
      // 新版本只重新带入合同条件，保留已选目标房间、退房时间等办理字段。
      setExchangeForm((prev) =>
        prev.contractId === contract.id && prev.version === contract.version
          ? prev
          : { ...prev, ...exchangeContractTerms(contract) },
      );
    }
    wasOpen.current = open;
  }, [contract, vacantRooms]);

  useEffect(() => {
    if (!contract || !vacantRooms?.length) return;
    setExchangeForm((prev) =>
      prev.targetRoomId
        ? prev
        : { ...prev, targetRoomId: vacantRooms[0].id },
    );
  }, [contract, vacantRooms]);

  if (!contract) return null;
  const { priceUnit } = exchangeForm;
  const canSubmit = !submitDisabled && exchangeForm.contractId === contract.id && exchangeForm.version === contract.version;

  const setEnergy = (key: EnergyKey, field: keyof EnergyReading, value: string) => {
    setExchangeForm((prev) => ({
      ...prev,
      energy: {
        ...prev.energy,
        [key]: { ...prev.energy[key], [field]: value },
      },
    }));
  };

  const handleConfirmExchange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    if (!exchangeForm.targetRoomId) {
      setModalError('请选择新房间');
      return;
    }
    const rentRaw = exchangeForm.newRentPrice;
    const depositRaw = exchangeForm.newDepositMoney;
    if (!rentRaw || !depositRaw) {
      setModalError('金额不可见，请填写新租金和新押金');
      return;
    }
    setModalError(null);
    onBeforeSubmit?.();
    try {
      await apiRequest(`/api/v1/contracts/${exchangeForm.contractId}/exchange`, {
        method: 'POST',
        body: {
          targetRoomId: exchangeForm.targetRoomId,
          exchangeDate: exchangeForm.exchangeDate,
          mode: 'RE_SIGN',
          newRentPrice: normalizeMoneyInput(rentRaw),
          priceUnit,
          newDepositMoney: normalizeMoneyInput(depositRaw),
          paymentMethodCode: 'monthly',
          serviceFee: normalizeMoneyInput(exchangeForm.serviceFee || '0.00'),
          version: exchangeForm.version,
        },
      });
      onCompleted(`合同 ${contract.contractNo} 已完成换房重签`);
      onClose();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <form
        onSubmit={(e) => void handleConfirmExchange(e)}
        noValidate
        data-testid="tenant-room-exchange-modal"
        className="max-h-[90vh] w-full max-w-3xl space-y-3.5 overflow-y-auto rounded-[20px] bg-white p-6 shadow-2xl"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="text-[16px] font-semibold text-[#191b2e]">租客换房 — {contract.contractNo}</h3>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setHelpOpen((value) => !value)}
              className="rounded-[7px] border border-[#dce4ec] px-2.5 py-1 text-[12px] text-[#526077] hover:bg-[#f3f6fa]"
            >
              使用说明
            </button>
            <button
              type="button"
              onClick={() => setLegacyNotice((value) => !value)}
              className="rounded-[7px] border border-[#dce4ec] px-2.5 py-1 text-[12px] text-[#526077] hover:bg-[#f3f6fa]"
            >
              回旧版租客换房
            </button>
          </div>
        </div>

        {helpOpen && (
          <p data-testid="exchange-help-notice" className={PENDING_CLASS}>
            全房通「租客换房」使用说明未采集，待采集。
          </p>
        )}
        {legacyNotice && (
          <p data-testid="exchange-legacy-notice" className={PENDING_CLASS}>
            「回旧版租客换房」的旧版行为未采集（待采集），本页不切换。
          </p>
        )}
        {modalError && (
          <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
            {modalError}
          </div>
        )}

        <section className={SECTION_CLASS}>
          <h4 className={SECTION_TITLE_CLASS}>选择新房间*</h4>
          <MwSelect
            required
            size="md"
            aria-label="选择新房间"
            value={exchangeForm.targetRoomId}
            onChange={(e) => setExchangeForm({ ...exchangeForm, targetRoomId: e.target.value })}
            className="mt-2 w-full"
          >
            {(vacantRooms ?? [])
              .filter((r) => r.id !== contract.roomId)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.houseCode} · {r.roomNumber} (¥{r.pricingAmount})
                </option>
              ))}
          </MwSelect>
        </section>

        <section className={SECTION_CLASS}>
          <h4 className={SECTION_TITLE_CLASS}>原房间信息</h4>
          <div className="mt-2 grid grid-cols-1 gap-2.5 md:grid-cols-3">
            <div>
              <label className="text-[12px] font-medium text-[#526077]">合同结束时间*</label>
              <input
                readOnly
                value={contract.contractEnd || ''}
                className={READ_ONLY_CLASS}
              />
            </div>
            <div>
              <label className="text-[12px] font-medium text-[#526077]">退房时间*</label>
              <input
                type="date"
                required
                value={exchangeForm.exchangeDate}
                onChange={(e) => setExchangeForm({ ...exchangeForm, exchangeDate: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
            <div>
              <label className="text-[12px] font-medium text-[#526077]">退房性质*</label>
              <MwSelect
                required
                disabled
                size="md"
                aria-label="退房性质"
                value="pending"
                options={[{ value: 'pending', label: '待采集', disabled: true }]}
                className="mt-1 w-full"
              />
              <p className="mt-1 text-[11px] text-[#8b8fa3]">
                换房退房性质的完整选项未采集，暂不可选。
              </p>
            </div>
          </div>
        </section>

        <section className={SECTION_CLASS} data-testid="exchange-settlement">
          <div className="flex items-center justify-between gap-2">
            <h4 className={SECTION_TITLE_CLASS}>退房结算合计</h4>
            <span className="text-[13px] font-semibold text-[#9a5b10]">待核（计算口径未采集）</span>
          </div>
          <p className="mt-1 text-[11px] text-[#8b8fa3]">
            本页不按帮助中心或现有退房算法反推换房结算金额。
          </p>
        </section>

        <section className={SECTION_CLASS}>
          <h4 className={SECTION_TITLE_CLASS}>应退还 / 应扣除</h4>
          <div className="mt-2 grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <div className="rounded-[8px] border border-[#e6ebf2] p-2.5">
              <div className="text-[12px] font-medium text-[#526077]">应退还租客</div>
              <div className="mt-1.5 text-[12px] text-[#9a5b10]">待核（费用行与计算口径未采集）</div>
            </div>
            <div className="rounded-[8px] border border-[#e6ebf2] p-2.5">
              <div className="text-[12px] font-medium text-[#526077]">应扣除租客</div>
              <div className="mt-1.5 text-[12px] text-[#9a5b10]">待核（费用行与计算口径未采集）</div>
            </div>
          </div>
        </section>

        <section className={SECTION_CLASS} data-testid="exchange-energy-fees">
          <h4 className={SECTION_TITLE_CLASS}>应扣能源费</h4>
          <p className="mt-1 text-[11px] text-[#8b8fa3]">
            仅按第一轮采集到的列名留位；合计与提交映射待核，本页不计算。
          </p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[620px] border-collapse text-[12px]">
              <thead>
                <tr className="bg-[#f8fbff] text-[#647189]">
                  <th className="border border-[#e6ebf2] px-2 py-1.5 text-left font-medium">费用</th>
                  <th className="border border-[#e6ebf2] px-2 py-1.5 text-left font-medium">上次底数</th>
                  <th className="border border-[#e6ebf2] px-2 py-1.5 text-left font-medium">本次底数</th>
                  <th className="border border-[#e6ebf2] px-2 py-1.5 text-left font-medium">单价</th>
                  <th className="border border-[#e6ebf2] px-2 py-1.5 text-left font-medium">逾期费</th>
                  <th className="border border-[#e6ebf2] px-2 py-1.5 text-left font-medium">合计</th>
                </tr>
              </thead>
              <tbody>
                {ENERGY_ROWS.map((row) => (
                  <tr key={row.key}>
                    <td className="border border-[#e6ebf2] px-2 py-1.5 text-[#526077]">{row.label}</td>
                    {(['lastReading', 'currentReading', 'unitPrice', 'overdueFee'] as const).map((field) => (
                      <td key={field} className="border border-[#e6ebf2] px-1 py-1">
                        <input
                          aria-label={`${row.label}${field === 'lastReading' ? '上次底数' : field === 'currentReading' ? '本次底数' : field === 'unitPrice' ? '单价' : '逾期费'}`}
                          value={exchangeForm.energy[row.key][field]}
                          onChange={(e) => setEnergy(row.key, field, e.target.value)}
                          className="h-[28px] w-full rounded-[6px] border border-[#dce4ec] px-1.5 font-mono text-[12px]"
                        />
                      </td>
                    ))}
                    <td className="border border-[#e6ebf2] px-2 py-1.5 text-[#9a5b10]">待核</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-3 rounded-[8px] border border-[#e6ebf2] p-2.5">
            <div className="text-[12px] font-medium text-[#526077]">物业费</div>
            <div className="mt-1.5 grid grid-cols-2 gap-2.5 md:grid-cols-4">
              <div>
                <label className="text-[11px] text-[#647189]">交至</label>
                <input
                  type="date"
                  value={exchangeForm.propertyFeePaidUntil}
                  onChange={(e) => setExchangeForm({ ...exchangeForm, propertyFeePaidUntil: e.target.value })}
                  className={FIELD_CLASS}
                />
              </div>
              <div>
                <label className="text-[11px] text-[#647189]">合计欠费(月/天)</label>
                <input
                  value={exchangeForm.propertyFeeOwed}
                  onChange={(e) => setExchangeForm({ ...exchangeForm, propertyFeeOwed: e.target.value })}
                  className={FIELD_CLASS}
                />
              </div>
              <div>
                <label className="text-[11px] text-[#647189]">单价</label>
                <input
                  value={exchangeForm.propertyFeeUnitPrice}
                  onChange={(e) => setExchangeForm({ ...exchangeForm, propertyFeeUnitPrice: e.target.value })}
                  className={FIELD_CLASS}
                />
              </div>
              <div>
                <label className="text-[11px] text-[#647189]">合计</label>
                <div className="mt-1 flex h-[34px] items-center rounded-[8px] border border-[#e6ebf2] bg-[#f8fafc] px-2 text-[12px] text-[#9a5b10]">
                  待核
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className={SECTION_CLASS}>
          <h4 className={SECTION_TITLE_CLASS}>交割信息</h4>
          <p className="mt-1 text-[12px] text-[#9a5b10]">明细字段待采集。</p>
        </section>

        <section className={SECTION_CLASS}>
          <label className="text-[12px] font-medium text-[#526077]">换房原因</label>
          <textarea
            maxLength={500}
            rows={3}
            value={exchangeForm.reason}
            onChange={(e) => setExchangeForm({ ...exchangeForm, reason: e.target.value })}
            className="mt-1 w-full rounded-[8px] border border-[#dce4ec] px-2 py-1.5 text-[12px]"
          />
          <div className="mt-1 text-right text-[11px] text-[#8b8fa3]">{exchangeForm.reason.length}/500</div>
        </section>

        <section className={SECTION_CLASS}>
          <h4 className={SECTION_TITLE_CLASS}>退款账户</h4>
          <p className="mt-1 text-[12px] text-[#9a5b10]">明细字段待采集。</p>
        </section>

        <section className={SECTION_CLASS}>
          <label className="text-[12px] font-medium text-[#526077]">备注</label>
          <textarea
            rows={2}
            value={exchangeForm.remark}
            onChange={(e) => setExchangeForm({ ...exchangeForm, remark: e.target.value })}
            className="mt-1 w-full rounded-[8px] border border-[#dce4ec] px-2 py-1.5 text-[12px]"
          />
        </section>

        <section className={SECTION_CLASS} data-testid="exchange-existing-fields">
          <h4 className={SECTION_TITLE_CLASS}>现有换房实现字段（待核）</h4>
          <p className="mt-1 text-[11px] text-[#8b8fa3]">
            全房通「租客换房」未采集到新租金、新押金与手续服务费；以下保留现有 /exchange 接口所需字段，未与全房通核对。
          </p>
          <div className="mt-2 grid grid-cols-1 gap-2.5 md:grid-cols-3">
            <div>
              <label className="text-[12px] font-medium text-[#526077]">
                {priceUnit === 'PER_MONTH' ? '新月租' : `新租金（${PRICE_UNIT_LABELS[priceUnit]}）`}
              </label>
              <input
                required
                value={exchangeForm.newRentPrice}
                onChange={(e) => setExchangeForm({ ...exchangeForm, newRentPrice: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
            <div>
              <label className="text-[12px] font-medium text-[#526077]">新押金</label>
              <input
                required
                value={exchangeForm.newDepositMoney}
                onChange={(e) => setExchangeForm({ ...exchangeForm, newDepositMoney: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
            <div>
              <label className="text-[12px] font-medium text-[#526077]">换房服务费 (元)</label>
              <input
                value={exchangeForm.serviceFee}
                onChange={(e) => setExchangeForm({ ...exchangeForm, serviceFee: e.target.value })}
                className={FIELD_CLASS}
              />
            </div>
          </div>
        </section>

        {showLegacyOriginalTerms && (
          <details className={SECTION_CLASS} data-testid="exchange-legacy-original-terms">
            <summary className="cursor-pointer text-[12px] font-medium text-[#526077]">
              旧内部实现：原条件平移（未与全房通核对）
            </summary>
            <p className="mt-1 text-[11px] text-[#8b8fa3]">
              全房通已将原条件换房拆为独立入口，其表单待采集；这里不再提交旧版按原合同条件平移的现有实现。
            </p>
            <PendingCollectionConfirmButton
              flow="原条件换房"
              onBlocked={setOriginalTermsBlocked}
              className="mt-2 rounded-[8px] border border-[#dce4ec] px-2.5 py-1.5 text-[12px] text-[#526077] hover:bg-[#f3f6fa]"
            >
              原条件迁移房间并重设门锁（待采集，暂不提交）
            </PendingCollectionConfirmButton>
            {originalTermsBlocked && (
              <p data-testid="exchange-legacy-original-terms-blocked" className={PENDING_CLASS}>
                {originalTermsBlocked}
              </p>
            )}
          </details>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
            关闭
          </button>
          <button type="submit" disabled={!canSubmit} className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
            保存
          </button>
        </div>
      </form>
    </div>
  );
}
