import type { PriceUnit } from '@mengine/contracts';

export type RoomActionContractSlice = {
  id: string;
  contractEnd: string;
  rentPrice: string;
  priceUnit?: PriceUnit | null;
  depositMoney: string;
};

/** 合同到期日加一年（处理闰日 2-29 等无效日历日） */
export function addOneYearToContractEnd(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map((part) => Number(part));
  const next = new Date(Date.UTC(y + 1, m - 1, d, 12, 0, 0));
  if (next.getUTCMonth() !== m - 1) {
    return new Date(Date.UTC(y + 1, m, 0, 12, 0, 0)).toISOString().slice(0, 10);
  }
  return next.toISOString().slice(0, 10);
}

/** 续约弹窗：基于当前合同生成默认表单（到期日 +1 年） */
export function buildRenewFormFromContract(contract: RoomActionContractSlice): {
  newContractEnd: string;
  newRentPrice: string;
  priceUnit: PriceUnit;
  newDepositMoney: string;
  paymentMethodCode: string;
  freeRentDays: number;
} {
  return {
    newContractEnd: addOneYearToContractEnd(contract.contractEnd),
    newRentPrice: contract.rentPrice,
    priceUnit: contract.priceUnit ?? 'PER_MONTH',
    newDepositMoney: contract.depositMoney,
    paymentMethodCode: 'monthly',
    freeRentDays: 0,
  };
}

/** 延期弹窗：基于当前合同生成默认表单 */
export function buildExtendFormFromContract(contract: RoomActionContractSlice): {
  newContractEnd: string;
  extendRentPrice: string;
  remark: string;
} {
  return {
    newContractEnd: addOneYearToContractEnd(contract.contractEnd),
    extendRentPrice: contract.rentPrice,
    remark: '到期延住顺延',
  };
}