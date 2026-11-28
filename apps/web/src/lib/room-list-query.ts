// 注意：这里不能 import `@mengine/domain-rules`。那个包的 index 会 `export * from './crypto'`，
// 而 `crypto.ts` 依赖 `node:crypto`，一旦被客户端组件间接引入，Next.js 会报
// `UnhandledSchemeError: Reading from "node:crypto" is not handled by plugins`。
// 因此占位判断改成结构判定（不是合法金额数字即为占位），不引入服务端依赖、也不复制星号字面量。

/**
 * 整租 / 合租 / 集中列表的分页参数构造。
 *
 * 默认每页 30 条是内部约定（全房通截图约 27–30 条/页，验收表 R-42），
 * 待与全房通核对；服务端上限 100，前端不会超过它。
 */
export const QFT_ROOM_LIST_DEFAULT_PAGE_SIZE = 30;

/**
 * 每页条数下拉的可选项。30 是全房通量级（约 27–30 条/页，内部约定、待核对），
 * 100 是接口上限；中间仍留 50 方便运营一次看更多。
 */
export const QFT_ROOM_LIST_PAGE_SIZE_OPTIONS = [30, 50, 100] as const;

/**
 * 房态图、经典分屏与各种「选房间」弹窗仍然需要一次性拿到足量房间（按项目分组、
 * 下拉选房），它们不是可翻页的表格，因此显式请求一个较大的 pageSize。
 * 这个值必须显式传，不能依赖接口默认值——默认值已经改成 30。
 */
export const QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE = 100;

/** 筛选变化到真正发请求之间的防抖时长（毫秒）。 */
export const QFT_ROOM_LIST_DEBOUNCE_MS = 300;

export type RoomListViewMode = 'table' | 'grid' | 'classic';
export type RoomListSubView = 'rooms' | 'landlords';

export interface RoomListQueryState {
  viewMode: RoomListViewMode;
  subView: RoomListSubView;
}

/** 只有「房间信息」tab 的列表视图走服务端分页；其余视图是一次性快照。 */
export function usesServerRoomPagination(state: RoomListQueryState): boolean {
  return state.subView === 'rooms' && state.viewMode === 'table';
}

export function roomListPagingParams(
  state: RoomListQueryState,
  page: number,
  pageSize: number,
): { page: number; pageSize: number } {
  if (!usesServerRoomPagination(state)) {
    return { page: 1, pageSize: QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE };
  }
  return { page: Math.max(1, Math.floor(page)), pageSize: Math.max(1, Math.floor(pageSize)) };
}

/**
 * 列表与底栏聚合共用的筛选快照。两边都由这个对象生成参数，
 * 保证「合计 N 间」和列表条数始终是同一个筛选口径。
 */
export interface RoomListFilterInput {
  businessType: string;
  leaseState: string;
  opFilter: string;
  storeFilter: string;
  keyword: string;
  houseCodeInput: string;
  searchField: string;
  searchValue: string;
  staffRole: string;
  staffMemberId: string;
  decorationState: string;
  minPrice: string;
  maxPrice: string;
  minFloorPrice: string;
  maxFloorPrice: string;
  orientation: string;
  minFloor: string;
  maxFloor: string;
  minArea: string;
  maxArea: string;
  roomTypeName: string;
  houseTag: string;
  minVacantDays: string;
  maxVacantDays?: string;
  vacantDaysRange?: string;
  salesmanMemberId: string;
  butlerMemberId: string;
  hasPrivateBath: boolean;
  hasBalcony: boolean;
  hasAirConditioner: boolean;
  hasSmartLock: boolean;
  hasSmartMeter: boolean;
  onlyDirty: boolean;
  onlyFrozen: boolean;
  onlyConfiguring: boolean;
  onlyExpired: boolean;
  burnHouseOnly: boolean;
  onlyWegArrears: boolean;
}

/**
 * 筛选 → query 参数（不含 page / pageSize）。
 * 列表接口与统计接口都用它，两处筛选条件不会各自漂移。
 */
export function buildRoomListFilterParams(input: RoomListFilterInput): URLSearchParams {
  const params = new URLSearchParams();
  if (input.businessType) params.set('businessType', input.businessType);
  if (input.leaseState) params.set('leaseState', input.leaseState);
  if (input.opFilter && input.opFilter !== 'ALL') params.set('subState', input.opFilter);
  if (input.storeFilter) params.set('storeId', input.storeFilter);

  const mergedKeyword = [input.keyword.trim(), input.houseCodeInput.trim()].filter(Boolean).join(' ');
  if (mergedKeyword) params.set('keyword', mergedKeyword);

  const searchValue = input.searchValue.trim();
  if (searchValue) {
    params.set('searchField', input.searchField);
    params.set('searchValue', searchValue);
  }
  if (input.staffMemberId) {
    params.set('staffRole', input.staffRole);
    params.set('staffMemberId', input.staffMemberId);
  }
  if (input.decorationState) params.set('decorationState', input.decorationState);

  const textPairs: Array<[keyof RoomListFilterInput, string]> = [
    ['minPrice', 'minPrice'],
    ['maxPrice', 'maxPrice'],
    ['minFloorPrice', 'minFloorPrice'],
    ['maxFloorPrice', 'maxFloorPrice'],
    ['orientation', 'orientation'],
    ['minFloor', 'minFloor'],
    ['maxFloor', 'maxFloor'],
    ['minArea', 'minArea'],
    ['maxArea', 'maxArea'],
    ['roomTypeName', 'roomTypeName'],
    ['houseTag', 'houseTag'],
  ];
  for (const [field, param] of textPairs) {
    const value = String(input[field] ?? '').trim();
    if (value) params.set(param, value);
  }
  const vacantRange = String(input.vacantDaysRange ?? '').trim();
  if (vacantRange && vacantRange !== 'custom') {
    params.set('vacantDaysRange', vacantRange);
  } else {
    const minVacant = String(input.minVacantDays ?? '').trim();
    const maxVacant = String(input.maxVacantDays ?? '').trim();
    if (minVacant) params.set('minVacantDays', minVacant);
    if (maxVacant) params.set('maxVacantDays', maxVacant);
  }
  if (input.salesmanMemberId) params.set('salesmanMemberId', input.salesmanMemberId);
  if (input.butlerMemberId) params.set('butlerMemberId', input.butlerMemberId);

  const flagPairs: Array<[keyof RoomListFilterInput, string]> = [
    ['hasPrivateBath', 'hasPrivateBath'],
    ['hasBalcony', 'hasBalcony'],
    ['hasAirConditioner', 'hasAirConditioner'],
    ['hasSmartLock', 'hasSmartLock'],
    ['hasSmartMeter', 'hasSmartMeter'],
    ['onlyDirty', 'onlyDirty'],
    ['onlyFrozen', 'onlyFrozen'],
    ['onlyConfiguring', 'onlyConfiguring'],
    ['onlyExpired', 'onlyExpired'],
    ['burnHouseOnly', 'burnHouseOnly'],
    ['onlyWegArrears', 'onlyWegArrears'],
  ];
  for (const [field, param] of flagPairs) {
    if (input[field] === true) params.set(param, 'true');
  }
  return params;
}

/** 列表请求的完整 query 串：筛选参数 + 分页参数。 */
export function buildRoomListQuery(
  input: RoomListFilterInput,
  state: RoomListQueryState,
  page: number,
  pageSize: number,
): string {
  return appendRoomListPaging(buildRoomListFilterParams(input).toString(), state, page, pageSize);
}

/**
 * 在筛选串上追加分页参数。
 * 组件把筛选串先过防抖再调用本函数：翻页立即生效，输入关键词只发最后一次请求。
 */
export function appendRoomListPaging(
  filterQuery: string,
  state: RoomListQueryState,
  page: number,
  pageSize: number,
): string {
  const paging = roomListPagingParams(state, page, pageSize);
  const suffix = `page=${paging.page}&pageSize=${paging.pageSize}`;
  return filterQuery ? `${filterQuery}&${suffix}` : suffix;
}

/** 底栏聚合的 query 串：与列表同一组筛选参数，只去掉分页。 */
export function buildRoomStatsQuery(input: RoomListFilterInput): string {
  return buildRoomListFilterParams(input).toString();
}

/**
 * 药丸计数不应该带上 `leaseState` / `subState`。
 *
 * 药丸（全部 / 可租 / 已定 / 冻结 / 未租 / 已租 / 已到期）都读同一组计数；如果把
 * 状态维度也带给它，点「可租」之后「全部」会变成可租数、「已定」「已租」会变成 0。
 * 后端已经固定按去掉这两维再统计（`roomPillStatsFilters`），前端在这里给出
 * 「当前请求是否把状态维度也发给了统计」，供单测锁定这条约定。
 */
export function statsQueryCarriesLeaseState(query: string): boolean {
  const params = new URLSearchParams(query);
  return params.has('leaseState') || params.has('subState');
}

/**
 * 筛选签名：只随筛选条件变化，不随页码、视图切换变化。
 * 列表页用它判断「筛选变了要回第 1 页」。
 */
export function buildRoomListFilterSignature(input: RoomListFilterInput): string {
  return buildRoomListFilterParams(input).toString();
}

/**
 * 金额展示。服务端在金额不可见时返回脱敏占位字符串（不是合法金额数字），
 * 这里原样显示、不拼货币符号；因此不能用 `Number(...)` 去解析。
 */
export function formatRoomListAggregateMoney(value: string | null | undefined): string {
  if (value == null || value === '') return '—';
  // 合法金额只可能是数字（可带小数点与负号），其余一律当作脱敏占位原样展示
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  return `¥${value}元`;
}

/** 「合计 N 间：未租 X 间、已租 Y 间」文案，数字全部来自服务端聚合。 */
export function formatRoomListTotalMeta(
  stats: { totalRooms: number; unleasedRooms: number; leasedRooms: number } | undefined,
): string {
  if (!stats) return '合计 0 间：未租 0 间、已租 0 间';
  return `合计 ${stats.totalRooms} 间：未租 ${stats.unleasedRooms} 间、已租 ${stats.leasedRooms} 间`;
}