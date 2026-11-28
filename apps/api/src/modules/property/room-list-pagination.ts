/**
 * 全房通租赁列表（整租 / 合租 / 集中）的分页与底栏聚合口径。
 *
 * 默认每页 30 条是内部约定：全房通截图约 27–30 条/页（验收表 R-42），
 * 待与全房通核对。上限 100 与其它列表接口（房源、合同）保持一致，防止
 * 前端传一个超大 pageSize 把整库房间拉进内存。
 */
export const QFT_ROOM_LIST_DEFAULT_PAGE_SIZE = 30;
export const QFT_ROOM_LIST_MAX_PAGE_SIZE = 100;

/**
 * 底栏汇总是否随筛选变化。
 *
 * 全房通「汇总是否随筛选变化」待采集（验收表 W-R11）。先按「随筛选变化」实现：
 * 统计接口与列表共用同一个 where 构造函数，筛选一变两边一起变。
 * 核对后若全房通是「只随业态与店面变化」，把本常量改成 false 即可，
 * 无需改 SQL 或前端。
 */
export const QFT_ROOM_STATS_FOLLOW_FILTERS = true;

/**
 * 药丸计数**不随**自身那一维变化。
 *
 * 「全部 / 可租 / 已定 / 冻结 / 未租 / 已租 / 已到期」都是同一组统计数字，
 * 如果把 `leaseState` / `subState` 也带给药丸统计，点「可租」之后「全部」会变成
 * 可租数、「已定」「已租」会变成 0 —— 药丸被自己的筛选压扁了。
 * 因此药丸统计固定去掉这两维，其余筛选（关键词、更多筛选、店面、业态）照常生效；
 * 底栏「合计 / 金额」仍按 W-R11 口径随全部筛选变化。
 */
export function roomPillStatsFilters<T extends { leaseState?: string; subState?: string }>(filters: T): T {
  return { ...filters, leaseState: undefined, subState: undefined };
}

/**
 * 底栏聚合只依赖工作范围 + 业态 + 店面时的筛选（`QFT_ROOM_STATS_FOLLOW_FILTERS=false` 时使用）。
 */
export function roomStatsScopeOnlyFilters<
  T extends { businessType?: string; storeId?: string },
>(filters: T): Pick<T, 'businessType' | 'storeId'> {
  return { businessType: filters.businessType, storeId: filters.storeId };
}

/**
 * 租客姓名 / 电话搜索对非超管角色的候选房间上限。
 *
 * 非超管必须逐行判断「这个房间的租客字段对他可见吗」，所以要先把候选房间读出来。
 * 上限是为了避免一个极宽的搜索（例如姓名里的单个字）把整库房间读进内存。
 * 命中超过上限时只检查前 N 条——这类模糊姓名搜索本来就只用于找人，
 * 1000 条已远大于一页 30 条的可翻页范围。
 */
export const QFT_ROOM_LIST_TENANT_SEARCH_CANDIDATE_LIMIT = 1000;

/** 列表 page 参数：非法、小数、负数一律落到第 1 页。 */
export function normalizeRoomListPage(raw: string | undefined): number {
  const parsed = Number(raw ?? 1);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.floor(parsed);
}

/** 列表 pageSize 参数：夹到 [1, 100]，默认 30。 */
export function normalizeRoomListPageSize(raw: string | undefined): number {
  if (raw === undefined || raw === '') return QFT_ROOM_LIST_DEFAULT_PAGE_SIZE;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return QFT_ROOM_LIST_DEFAULT_PAGE_SIZE;
  return Math.min(QFT_ROOM_LIST_MAX_PAGE_SIZE, Math.floor(parsed));
}
