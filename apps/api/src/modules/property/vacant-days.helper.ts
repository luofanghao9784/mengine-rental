import type { Prisma } from '@mengine/database';
import {
  computeVacantDays,
  resolveVacantDaysFilterRange,
  shanghaiDayIndexToDateStr,
  toShanghaiDayIndex,
  vacantDaysRangeToDateBounds,
} from '@mengine/domain-rules';

type VacantDaysTxClient = Pick<Prisma.TransactionClient, 'contractTreaty' | 'room'>;

/**
 * 推导「空置起点」时计入的历史已结束租客合同条件（单点定义，读取推导与 SQL 筛选共用）。
 *
 * 排除 `isRenewed = true` 的旧续约合同：续约本身未产生空置，
 * 真正的退房 / 换房 / 转租 / 解约记在后续结束的那份合同上。
 */
export const ENDED_TENANT_CONTRACT_WHERE: Prisma.ContractTreatyWhereInput = {
  rentType: 'TENANT_RECEIVABLE',
  deletedAt: null,
  isRenewed: false,
  contractStatus: { in: ['SETTLED_CLOSED', 'TERMINATED'] },
};

export interface VacantDaysFilterParams {
  vacantDaysRange?: string | null;
  minVacantDays?: string | number | null;
  maxVacantDays?: string | number | null;
}

export interface RoomForVacantDaysDerivation {
  id: string;
  leaseState: string;
  createdAt?: Date | string | null;
}

function effectiveEndedContractDayIndex(c: {
  checkoutAt: Date | null;
  leaseEnd: Date | null;
  contractEnd: Date;
}): number | null {
  if (c.checkoutAt != null) return toShanghaiDayIndex(c.checkoutAt);
  if (c.leaseEnd != null) return toShanghaiDayIndex(c.leaseEnd);
  return toShanghaiDayIndex(c.contractEnd);
}

/**
 * 批量查询一批房间各自的「最近一次退房 / 合同结束日」（`Asia/Shanghai` 日历日 `YYYY-MM-DD`）。
 *
 * 只查当前 `leaseState === 'VACANT'` 的房间；若入参没有空置房，0 次 SQL 查询。
 * 优先级：`checkoutAt`（退房 / 换房 / 转租实际日期）→ `leaseEnd` → `contractEnd`，
 * 同一房间有多份已结束租客合同时取最大日期。
 */
export async function loadRoomVacantSinceMap(
  tx: VacantDaysTxClient,
  rooms: ReadonlyArray<{ id: string; leaseState: string }>,
): Promise<Map<string, string>> {
  const vacantRoomIds = Array.from(new Set(rooms.filter((r) => r.leaseState === 'VACANT').map((r) => r.id)));
  const result = new Map<string, string>();
  if (vacantRoomIds.length === 0) return result;

  const endedContracts = await tx.contractTreaty.findMany({
    where: {
      ...ENDED_TENANT_CONTRACT_WHERE,
      roomId: { in: vacantRoomIds },
    },
    select: {
      roomId: true,
      checkoutAt: true,
      leaseEnd: true,
      contractEnd: true,
    },
  });

  const maxDayIdxMap = new Map<string, number>();
  for (const c of endedContracts) {
    if (!c.roomId) continue;
    const dayIdx = effectiveEndedContractDayIndex(c);
    if (dayIdx === null) continue;
    const prev = maxDayIdxMap.get(c.roomId);
    if (prev === undefined || dayIdx > prev) {
      maxDayIdxMap.set(c.roomId, dayIdx);
    }
  }

  for (const [roomId, dayIdx] of maxDayIdxMap.entries()) {
    result.set(roomId, shanghaiDayIndexToDateStr(dayIdx));
  }
  return result;
}

/**
 * 推导单个房间的实时空置天数。
 *
 * 空置起点推导顺序（不加数据库迁移）：
 * 1. 最近一份已结束租客合同的 `COALESCE(checkoutAt, leaseEnd, contractEnd)`
 * 2. 房间登记时间 `room.createdAt`（或可选传入的所属房源登记时间 `fallbackCreatedAt`）
 * 3. 仍缺失时传 `null`，由 `computeVacantDays` 返回 `null`（前端显示 `-`）
 */
export function deriveRoomVacantDays(
  room: RoomForVacantDaysDerivation,
  latestEndedDateMap: ReadonlyMap<string, string>,
  now: Date = new Date(),
  fallbackCreatedAt?: Date | string | null,
): number | null {
  if (room.leaseState !== 'VACANT') {
    return computeVacantDays({ leaseState: room.leaseState, vacantSince: null, now });
  }
  const vacantSince = latestEndedDateMap.get(room.id) ?? room.createdAt ?? fallbackCreatedAt ?? null;
  return computeVacantDays({
    leaseState: room.leaseState,
    vacantSince,
    frozenRanges: [],
    now,
  });
}

/**
 * 将「空置时间」筛选条件编译为 Prisma `RoomWhereInput`，完全下推到 PostgreSQL 执行
 * （不把全部房间拉进内存），并与 `deriveRoomVacantDays` / `computeVacantDays` 保持严格同口径。
 *
 * 数学等价性（对每间 `VACANT` 房的已结束合同集合 S）：
 * - 有历史已结束合同时：`MAX(S) <= U` ⇔ `NOT EXISTS x∈S (x > U)`；
 *   `MAX(S) >= L` ⇔ `EXISTS x∈S (x >= L)`。
 * - 无历史已结束合同时：回退 `rooms.created_at` 在对应上海日历日 UTC 区间内。
 */
export function buildVacantDaysPrismaWhere(
  filters: VacantDaysFilterParams,
  now: Date = new Date(),
): Prisma.RoomWhereInput | null {
  const range = resolveVacantDaysFilterRange(filters);
  if (!range) return null;

  const bounds = vacantDaysRangeToDateBounds(range, now);
  if (bounds.impossible) {
    return { id: { in: [] } };
  }

  // min=0 且无上限：仅限制为当前空置房
  if (bounds.maxVacantSinceExclusiveUtc === null && bounds.minVacantSinceInclusiveUtc === null) {
    return { leaseState: 'VACANT' };
  }

  const withContractAnd: Prisma.RoomWhereInput[] = [
    { contractTreaties: { some: ENDED_TENANT_CONTRACT_WHERE } },
  ];

  if (bounds.maxVacantSinceExclusiveUtc !== null && bounds.maxVacantSinceUtcDate !== null) {
    withContractAnd.push({
      contractTreaties: {
        none: {
          ...ENDED_TENANT_CONTRACT_WHERE,
          OR: [
            { checkoutAt: { gte: bounds.maxVacantSinceExclusiveUtc } },
            { checkoutAt: null, leaseEnd: { gt: bounds.maxVacantSinceUtcDate } },
            { checkoutAt: null, leaseEnd: null, contractEnd: { gt: bounds.maxVacantSinceUtcDate } },
          ],
        },
      },
    });
  }

  if (bounds.minVacantSinceInclusiveUtc !== null && bounds.minVacantSinceUtcDate !== null) {
    withContractAnd.push({
      contractTreaties: {
        some: {
          ...ENDED_TENANT_CONTRACT_WHERE,
          OR: [
            { checkoutAt: { gte: bounds.minVacantSinceInclusiveUtc } },
            { checkoutAt: null, leaseEnd: { gte: bounds.minVacantSinceUtcDate } },
            { checkoutAt: null, leaseEnd: null, contractEnd: { gte: bounds.minVacantSinceUtcDate } },
          ],
        },
      },
    });
  }

  const createdAtFilter: Prisma.DateTimeFilter = {
    ...(bounds.maxVacantSinceExclusiveUtc !== null ? { lt: bounds.maxVacantSinceExclusiveUtc } : {}),
    ...(bounds.minVacantSinceInclusiveUtc !== null ? { gte: bounds.minVacantSinceInclusiveUtc } : {}),
  };

  const withoutContractBranch: Prisma.RoomWhereInput = {
    AND: [
      { contractTreaties: { none: ENDED_TENANT_CONTRACT_WHERE } },
      { createdAt: createdAtFilter },
    ],
  };

  return {
    AND: [
      { leaseState: 'VACANT' },
      {
        OR: [{ AND: withContractAnd }, withoutContractBranch],
      },
    ],
  };
}

/**
 * 数据库层统计空置天数分桶（0–7 / 8–15 / 16–30 / 30 天以上），
 * 直接复用 `buildVacantDaysPrismaWhere`，不拉房间行进内存。
 */
export async function countVacancyBucketsInSql(
  tx: VacantDaysTxClient,
  baseWhere: Prisma.RoomWhereInput,
  now: Date = new Date(),
): Promise<{ d0_7: number; d8_15: number; d16_30: number; d30plus: number }> {
  const w0_7 = buildVacantDaysPrismaWhere({ minVacantDays: 0, maxVacantDays: 7 }, now)!;
  const w8_15 = buildVacantDaysPrismaWhere({ minVacantDays: 8, maxVacantDays: 15 }, now)!;
  const w16_30 = buildVacantDaysPrismaWhere({ minVacantDays: 16, maxVacantDays: 30 }, now)!;
  const w30plus = buildVacantDaysPrismaWhere({ minVacantDays: 31 }, now)!;

  const [d0_7, d8_15, d16_30, d30plus] = await Promise.all([
    tx.room.count({ where: { AND: [baseWhere, w0_7] } }),
    tx.room.count({ where: { AND: [baseWhere, w8_15] } }),
    tx.room.count({ where: { AND: [baseWhere, w16_30] } }),
    tx.room.count({ where: { AND: [baseWhere, w30plus] } }),
  ]);

  return { d0_7, d8_15, d16_30, d30plus };
}
