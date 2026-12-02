import { HttpStatus } from '@nestjs/common';
import {
  asReserveCustomerBuyLayoutRooms,
  asReserveCustomerLayoutRooms,
  ERROR_CODES,
  formatReserveCustomerShanghaiDate,
  parseReserveCustomerBand,
  reserveCustomerPriceBandKind,
  RESERVE_CUSTOMER_FOLLOW_UP_DAYS,
  RESERVE_CUSTOMER_LEGACY_SOURCE_LABELS,
} from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DomainHttpException } from '../../common/http-envelope';

export interface ReserveCustomerMoreFilterQuery {
  decorationDemand?: string;
  rentScope?: string;
  layoutRooms?: string;
  areaBand?: string;
  priceBand?: string;
  contactType?: string;
  sourceChannelCode?: string;
  createdFrom?: string;
  createdTo?: string;
  followUpCycle?: string;
}

type Where = Prisma.ReserveCustomerWhereInput;
const DAY_MS = 86_400_000;

function shanghaiDayStart(value: string): Date {
  const start = new Date(`${value}T00:00:00+08:00`);
  if (formatReserveCustomerShanghaiDate(start) !== value) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '登记日期格式不正确');
  }
  return start;
}

function rangeCondition(label: string, min: 'minArea' | 'minMoney', max: 'maxArea' | 'maxMoney'): Where | undefined {
  const band = parseReserveCustomerBand(label);
  if (!band) return undefined;
  return {
    // 两端都空不命中；仅一端空时，下限视作 0、上限视作无穷，保持原客户端口径。
    AND: [
      { OR: [{ [min]: { not: null } }, { [max]: { not: null } }] },
      ...(Number.isFinite(band.max) ? [{ OR: [{ [min]: null }, { [min]: { lte: band.max } }] }] : []),
      { OR: [{ [max]: null }, { [max]: { gte: band.min } }] },
    ],
  };
}

function followUpCondition(cycle: string, now: number): Where {
  const [min, max] = RESERVE_CUSTOMER_FOLLOW_UP_DAYS.get(cycle) ?? [0, Infinity];
  return {
    followUpLogs: { array_contains: [], not: [] },
    followUpAt: {
      not: null,
      // 已过整天数向下取整，未来时间归入 0 天。
      ...(min > 0 ? { lte: new Date(now - min * DAY_MS) } : {}),
      ...(Number.isFinite(max) ? { gt: new Date(now - (max + 1) * DAY_MS) } : {}),
    },
  };
}

export async function reserveCustomerNotFollowedCondition(tx: Prisma.TransactionClient, companyId: string): Promise<Where> {
  // Prisma 对 array_contains 取反时仍排除非数组。只补查旧的非数组记录；正常空数组直接筛。
  const legacy = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM reserve_customers
    WHERE company_id = ${companyId}::uuid AND deleted_at IS NULL
      AND jsonb_typeof(follow_up_logs) IS DISTINCT FROM 'array'
  `;
  return { OR: [{ followUpLogs: { equals: [] } }, { id: { in: legacy.map(({ id }) => id) } }] };
}

export function reserveCustomerMoreFilterConditions(filters: ReserveCustomerMoreFilterQuery & { phone?: string }): Where[] {
  const conditions: Where[] = [];
  const { decorationDemand, rentScope, layoutRooms, contactType, sourceChannelCode, createdFrom, createdTo, followUpCycle } = filters;
  if (decorationDemand) conditions.push({ decorationDemand });
  if (rentScope === 'WHOLE' || rentScope === 'JOINT' || rentScope === 'CENTRALIZED') {
    conditions.push({ businessType: rentScope });
  } else if (rentScope) {
    conditions.push(rentScope === 'ANY' ? { businessType: null } : { id: { in: [] } });
  }
  if (layoutRooms) {
    conditions.push({
      demandTypeCode: layoutRooms,
      OR: [
        ...(asReserveCustomerBuyLayoutRooms(layoutRooms) ? [{ demandKind: 'BUY' }] : []),
        ...(asReserveCustomerLayoutRooms(layoutRooms) ? [{ demandKind: { not: 'BUY' } }] : []),
      ],
    });
  }
  const area = rangeCondition(filters.areaBand ?? '', 'minArea', 'maxArea');
  const price = rangeCondition(filters.priceBand ?? '', 'minMoney', 'maxMoney');
  const priceKind = reserveCustomerPriceBandKind(filters.priceBand ?? '');
  if (area) conditions.push(area);
  if (price) conditions.push(price);
  if (priceKind) conditions.push({ demandKind: priceKind === 'BUY' ? 'BUY' : { not: 'BUY' } });
  if (contactType) {
    // 号码由原有的超管专用哈希条件命中，匹配后允许类型缺失的旧行。
    conditions.push(filters.phone ? { OR: [{ contactType }, { contactType: null }] } : { contactType });
  }
  if (sourceChannelCode) {
    const aliases = Object.keys(RESERVE_CUSTOMER_LEGACY_SOURCE_LABELS)
      .filter((code) => RESERVE_CUSTOMER_LEGACY_SOURCE_LABELS[code] === sourceChannelCode);
    conditions.push({ sourceChannelCode: { in: [sourceChannelCode, ...aliases] } });
  }
  if (createdFrom || createdTo) {
    conditions.push({
      createdAt: {
        ...(createdFrom ? { gte: shanghaiDayStart(createdFrom) } : {}),
        ...(createdTo ? { lt: new Date(shanghaiDayStart(createdTo).getTime() + DAY_MS) } : {}),
      },
    });
  }
  if (followUpCycle && followUpCycle !== '未跟进') conditions.push(followUpCondition(followUpCycle, Date.now()));
  return conditions;
}
