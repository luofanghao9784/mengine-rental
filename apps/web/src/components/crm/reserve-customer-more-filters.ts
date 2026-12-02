import {
  formatReserveCustomerShanghaiDate,
  parseReserveCustomerBand,
  reserveCustomerPriceBandKind,
  RESERVE_CUSTOMER_FOLLOW_UP_DAYS,
} from '@mengine/contracts';
import type { ReserveCustomerRow } from './crm-types';

export { parseReserveCustomerBand };

/**
 * 储备客源「更多筛选」状态。字段与 batch-E 9.2 已采项一一对应；
 * 未采到选项的求租需求户型不进入此对象，界面保持待采集且不改查询。
 */
export interface ReserveCustomerMoreFilters {
  decorationDemand: string;
  rentScope: string;
  layoutRooms: string;
  areaBand: string;
  priceBand: string;
  urgencyLevel: string;
  contactType: string;
  phone: string;
  salesmanMemberId: string;
  createdFrom: string;
  createdTo: string;
  sourceChannelCode: string;
  followUpCycle: string;
}

export const EMPTY_RESERVE_CUSTOMER_MORE_FILTERS: ReserveCustomerMoreFilters = {
  decorationDemand: '',
  rentScope: '',
  layoutRooms: '',
  areaBand: '',
  priceBand: '',
  urgencyLevel: '',
  contactType: '',
  phone: '',
  salesmanMemberId: '',
  createdFrom: '',
  createdTo: '',
  sourceChannelCode: '',
  followUpCycle: '',
};

function numeric(value: string | null | undefined, fallback: number): number {
  if (value == null || value.trim() === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 区间匹配：客户需求区间与筛选档位有交集即命中。
 * 面积 / 价格只读原值，不在这里做任何金额换算。
 */
function rangeHitsBand(
  min: string | null | undefined,
  max: string | null | undefined,
  band: ReturnType<typeof parseReserveCustomerBand>,
): boolean {
  if (!band) return true;
  if ((min == null || min === '') && (max == null || max === '')) return false;
  const rowMin = numeric(min, 0);
  const rowMax = numeric(max, Number.POSITIVE_INFINITY);
  return rowMin <= band.max && rowMax >= band.min;
}

function followUpDays(row: ReserveCustomerRow, now: number): number | null {
  if (!row.followUpAt) return null;
  const time = Date.parse(row.followUpAt);
  if (!Number.isFinite(time)) return null;
  return Math.max(0, Math.floor((now - time) / 86_400_000));
}

function followUpCycleHits(row: ReserveCustomerRow, cycle: string, now: number): boolean {
  if (!cycle) return true;
  const count = row.followUpCount ?? row.followUpLogs?.length ?? 0;
  // 「未跟进」只认零记录；天数档只统计已有跟进记录的时间，档位互斥。
  if (cycle === '未跟进') return count === 0;
  const days = followUpDays(row, now);
  if (count === 0 || days === null) return false;
  const [min, max] = RESERVE_CUSTOMER_FOLLOW_UP_DAYS.get(cycle) ?? [0, Infinity];
  return days >= min && days <= max;
}

/**
 * 未勾选时的批量改业务员沿用旧候选范围：对基础查询前 100 行再应用更多筛选。
 */
export function applyReserveCustomerMoreFilters(
  rows: ReserveCustomerRow[],
  filters: ReserveCustomerMoreFilters,
  now: number = Date.now(),
): ReserveCustomerRow[] {
  const areaBand = parseReserveCustomerBand(filters.areaBand);
  const priceBand = parseReserveCustomerBand(filters.priceBand);
  const priceBandKind = reserveCustomerPriceBandKind(filters.priceBand);
  return rows.filter((row) => {
    if (filters.decorationDemand && (row.decorationDemand ?? '') !== filters.decorationDemand) return false;
    if (filters.rentScope) {
      const scope = row.rentScope ?? (row.businessType === 'WHOLE' ? 'WHOLE' : row.businessType === 'JOINT' ? 'JOINT' : 'ANY');
      if (scope !== filters.rentScope) return false;
    }
    if (filters.layoutRooms && (row.layoutRooms ?? row.layoutLabel ?? '') !== filters.layoutRooms) return false;
    if (!rangeHitsBand(row.minArea, row.maxArea, areaBand)) return false;
    // 混合列表的价格档位带单位：求购万元档只打求购行，求租元档只打求租行，不跨单位比较原始数值。
    if (priceBandKind) {
      const rowKind = row.demandKind === 'BUY' ? 'BUY' : 'RENT';
      if (rowKind !== priceBandKind) return false;
    }
    if (!rangeHitsBand(row.minMoney, row.maxMoney, priceBand)) return false;
    if (filters.urgencyLevel && (row.urgencyLevel ?? '') !== filters.urgencyLevel) return false;
    if (filters.contactType) {
      const rowContact = row.contactType ?? '';
      // 旧行 contactType 可空；超管按完整号码精确命中后，选电话/微信/QQ 不应再被前端滤空。
      const phoneExactHit = Boolean(filters.phone) && row.contactType == null;
      if (rowContact !== filters.contactType && !phoneExactHit) return false;
    }
    if (filters.salesmanMemberId && (row.salesmanMemberId ?? '') !== filters.salesmanMemberId) return false;
    if (filters.sourceChannelCode) {
      const hit =
        (row.sourceChannelCode ?? '') === filters.sourceChannelCode ||
        (row.sourceChannelLabel ?? '') === filters.sourceChannelCode;
      if (!hit) return false;
    }
    const createdDay = formatReserveCustomerShanghaiDate(row.createdAt);
    if (filters.createdFrom && (!createdDay || createdDay < filters.createdFrom)) return false;
    if (filters.createdTo && (!createdDay || createdDay > filters.createdTo)) return false;
    if (!followUpCycleHits(row, filters.followUpCycle, now)) return false;
    return true;
  });
}

export function countActiveMoreFilters(filters: ReserveCustomerMoreFilters): number {
  return Object.values(filters).filter((v) => Boolean(v)).length;
}
