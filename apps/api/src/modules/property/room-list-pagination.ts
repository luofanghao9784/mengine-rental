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
