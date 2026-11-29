import { toDecimal, toMoneyStr, type DecimalInput } from './money';

/**
 * 全房通线上收款「信息技术服务费（商户）」：按收款总额 × 费率，四舍五入到分。
 * 费率来自 PaymentMerchantWallet.channelFeeRate（种子为 0.0030，即 3‰）。
 * 金额使用 Decimal，避免浮点乘除后再舍入产生 1 分误差。
 */
export function computeTechnologyServiceFee(grossAmount: DecimalInput, rate: DecimalInput): string {
  const gross = toDecimal(grossAmount);
  const rateDecimal = toDecimal(rate);
  if (gross.lte(0) || rateDecimal.lte(0)) return '0.00';
  return toMoneyStr(gross.mul(rateDecimal));
}

/** 线上收款扣费后的实际入账金额（流水「实收付金额」）。 */
export function computeNetAfterTechnologyServiceFee(grossAmount: DecimalInput, rate: DecimalInput): string {
  const gross = toDecimal(grossAmount);
  const fee = toDecimal(computeTechnologyServiceFee(gross, rate));
  return toMoneyStr(gross.minus(fee));
}

/** 账单明细与流水备注最后一项的固定名称。 */
export const TECHNOLOGY_SERVICE_FEE_NAME = '信息技术服务费（商户）';
