import type { Prisma, Room } from '@mengine/database';
import {
  computeVacantDays,
  evaluateFieldPermissions,
  resolveFieldVisible,
  resolveVacantDaysFilterRange,
  shanghaiDayIndexToDateStr,
  toShanghaiDayIndex,
  VACANT_DAYS_DISPLAY_POLICY,
  VACANT_DAYS_FILTER_STATE,
  vacantDaysRangeToDateBounds,
} from '@mengine/domain-rules';
import type { TenantContext } from '../../common/tenant.context';
import { loadCoreFieldAccessContext } from './property-registration.service';

/** 空置损失沿用租客租金的字段权限、核心权限及本人匹配。 */
export async function loadVacancyLossVisibility(tx: Prisma.TransactionClient, tenant: TenantContext) {
  const core = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
  const actor = {
    ...core,
    isSuperManager: tenant.isSuperManager,
    fieldFlags: evaluateFieldPermissions(tenant),
  };
  return (room: Pick<Room, 'businessType' | 'creatorMemberId' | 'salesmanMemberId' | 'butlerMemberId'>) =>
    resolveFieldVisible(actor, {
      party: 'TENANT',
      field: 'rent',
      businessType: room.businessType,
      selfMatch: {
        isCreator: room.creatorMemberId === tenant.memberId,
        isSalesman: room.salesmanMemberId === tenant.memberId,
        isButler: room.butlerMemberId === tenant.memberId,
      },
    });
}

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
  contractStatus: string;
  checkoutAt: Date | null;
  leaseEnd: Date | null;
  contractEnd: Date;
}): number | null {
  if (c.checkoutAt != null) return toShanghaiDayIndex(c.checkoutAt);
  if (c.contractStatus === 'TERMINATED') return null;
  if (c.leaseEnd != null) return toShanghaiDayIndex(c.leaseEnd);
  return toShanghaiDayIndex(c.contractEnd);
}

/**
 * 批量查询一批房间各自的「最近一次退房 / 合同结束日」（`Asia/Shanghai` 日历日 `YYYY-MM-DD`）。
 *
 * 只查当前 `leaseState === 'VACANT'` 的房间；若入参没有空置房，0 次 SQL 查询。
 * 优先级：`checkoutAt`（退房 / 换房 / 转租实际日期）→ `leaseEnd` → `contractEnd`，
 * 同一房间取最大日期；若有未记录退房时间的终止合同，则回空先后无法证实。
 */
export async function loadRoomVacantSinceMap(
  tx: VacantDaysTxClient,
  rooms: ReadonlyArray<{ id: string; leaseState: string }>,
): Promise<Map<string, string | null>> {
  const vacantRooms = rooms.filter((r) => r.leaseState === VACANT_DAYS_DISPLAY_POLICY.counting);
  const vacantRoomIds = [...new Set(vacantRooms.map((r) => r.id))];
  const result = new Map<string, string | null>();
  if (vacantRoomIds.length === 0) return result;

  const endedContracts = await tx.contractTreaty.findMany({
    where: {
      ...ENDED_TENANT_CONTRACT_WHERE,
      roomId: { in: vacantRoomIds },
    },
    select: {
      roomId: true,
      contractStatus: true,
      checkoutAt: true,
      leaseEnd: true,
      contractEnd: true,
    },
  });

  const maxDayIdxMap = new Map<string, number>();
  for (const c of endedContracts) {
    if (!c.roomId) continue;
    const dayIdx = effectiveEndedContractDayIndex(c);
    if (dayIdx === null) {
      result.set(c.roomId, null);
      continue;
    }
    const prev = maxDayIdxMap.get(c.roomId);
    if (prev === undefined || dayIdx > prev) {
      maxDayIdxMap.set(c.roomId, dayIdx);
    }
  }

  for (const [roomId, dayIdx] of maxDayIdxMap.entries()) {
    if (!result.has(roomId)) result.set(roomId, shanghaiDayIndexToDateStr(dayIdx));
  }
  return result;
}

/**
 * 推导单个房间的实时空置天数。
 *
 * 空置起点推导顺序（不加数据库迁移）：
 * 1. 有已结束租客合同时采用批量查询结果，包括未记录回空时间的 null。
 * 2. 房间登记时间 `room.createdAt`（待与全房通核对，Excel 导入只能确认建房时间）
 * 3. 仍缺失时传 `null`，由 `computeVacantDays` 返回 `null`（前端显示 `-`）
 */
export function deriveRoomVacantDays(
  room: RoomForVacantDaysDerivation,
  latestEndedDateMap: ReadonlyMap<string, string | null>,
  now: Date = new Date(),
): number | null {
  const vacantSince = latestEndedDateMap.has(room.id) ? latestEndedDateMap.get(room.id) : room.createdAt;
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

  // 待与全房通核对：终止合同未写退房时间时，未知起点在所有区间均不命中。
  const excludedContractDates: Prisma.ContractTreatyWhereInput[] = [
    { contractStatus: 'TERMINATED', checkoutAt: null },
  ];
  if (bounds.maxVacantSinceExclusiveUtc !== null && bounds.maxVacantSinceUtcDate !== null) {
    excludedContractDates.push(
      { checkoutAt: { gte: bounds.maxVacantSinceExclusiveUtc } },
      { checkoutAt: null, leaseEnd: { gt: bounds.maxVacantSinceUtcDate } },
      { checkoutAt: null, leaseEnd: null, contractEnd: { gt: bounds.maxVacantSinceUtcDate } },
    );
  }
  const withContractAnd: Prisma.RoomWhereInput[] = [
    { contractTreaties: { none: { ...ENDED_TENANT_CONTRACT_WHERE, OR: excludedContractDates } } },
  ];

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
  } else {
    withContractAnd.push({ contractTreaties: { some: ENDED_TENANT_CONTRACT_WHERE } });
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
      { leaseState: VACANT_DAYS_FILTER_STATE },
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
