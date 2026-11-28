import { describe, expect, it } from 'vitest';
import {
  appendRoomListPaging,
  buildRoomListFilterParams,
  buildRoomListFilterSignature,
  buildRoomListQuery,
  buildRoomStatsQuery,
  formatRoomListAggregateMoney,
  formatRoomListTotalMeta,
  QFT_ROOM_LIST_DEFAULT_PAGE_SIZE,
  QFT_ROOM_LIST_PAGE_SIZE_OPTIONS,
  QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE,
  roomListPagingParams,
  statsQueryCarriesLeaseState,
  usesServerRoomPagination,
  type RoomListFilterInput,
} from './room-list-query';

const EMPTY_FILTER: RoomListFilterInput = {
  businessType: 'CENTRALIZED',
  leaseState: '',
  opFilter: 'ALL',
  storeFilter: '',
  keyword: '',
  houseCodeInput: '',
  searchField: 'doorNumber',
  searchValue: '',
  staffRole: 'salesman',
  staffMemberId: '',
  decorationState: '',
  minPrice: '',
  maxPrice: '',
  minFloorPrice: '',
  maxFloorPrice: '',
  orientation: '',
  minFloor: '',
  maxFloor: '',
  minArea: '',
  maxArea: '',
  roomTypeName: '',
  houseTag: '',
  minVacantDays: '',
  salesmanMemberId: '',
  butlerMemberId: '',
  hasPrivateBath: false,
  hasBalcony: false,
  hasAirConditioner: false,
  hasSmartLock: false,
  hasSmartMeter: false,
  onlyDirty: false,
  onlyFrozen: false,
  onlyConfiguring: false,
  onlyExpired: false,
  burnHouseOnly: false,
  onlyWegArrears: false,
};

const TABLE_STATE = { viewMode: 'table' as const, subView: 'rooms' as const };

describe('房源列表分页参数构造', () => {
  it('默认每页 30 条（内部约定，待与全房通核对），列表视图走服务端分页', () => {
    expect(QFT_ROOM_LIST_DEFAULT_PAGE_SIZE).toBe(30);
    expect(QFT_ROOM_LIST_PAGE_SIZE_OPTIONS).toContain(QFT_ROOM_LIST_DEFAULT_PAGE_SIZE);
    expect(QFT_ROOM_LIST_PAGE_SIZE_OPTIONS.some((size) => size > 100)).toBe(false);
    expect(usesServerRoomPagination(TABLE_STATE)).toBe(true);
    const params = roomListPagingParams(TABLE_STATE, 1, QFT_ROOM_LIST_DEFAULT_PAGE_SIZE);
    expect(params).toEqual({ page: 1, pageSize: 30 });
  });

  it('房态图与经典分屏不是表格，显式请求快照条数而不是默认 30', () => {
    expect(usesServerRoomPagination({ viewMode: 'grid', subView: 'rooms' })).toBe(false);
    expect(usesServerRoomPagination({ viewMode: 'classic', subView: 'rooms' })).toBe(false);
    expect(usesServerRoomPagination({ viewMode: 'table', subView: 'landlords' })).toBe(false);
    expect(roomListPagingParams({ viewMode: 'grid', subView: 'rooms' }, 3, 30)).toEqual({
      page: 1,
      pageSize: QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE,
    });
    expect(QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE).toBeGreaterThan(QFT_ROOM_LIST_DEFAULT_PAGE_SIZE);
  });

  it('page 与 pageSize 非法值不会产生负数或 NaN 请求', () => {
    expect(roomListPagingParams(TABLE_STATE, 0, 0)).toEqual({ page: 1, pageSize: 1 });
    expect(roomListPagingParams(TABLE_STATE, -5, -5)).toEqual({ page: 1, pageSize: 1 });
    expect(roomListPagingParams(TABLE_STATE, 2.7, 30.4)).toEqual({ page: 2, pageSize: 30 });
  });

  it('列表请求同时带筛选与分页参数', () => {
    const query = buildRoomListQuery(
      { ...EMPTY_FILTER, keyword: ' 测试-勿用 小区A ', leaseState: 'UNLEASED' },
      TABLE_STATE,
      3,
      30,
    );
    const params = new URLSearchParams(query);
    expect(params.get('businessType')).toBe('CENTRALIZED');
    expect(params.get('keyword')).toBe('测试-勿用 小区A');
    expect(params.get('leaseState')).toBe('UNLEASED');
    expect(params.get('page')).toBe('3');
    expect(params.get('pageSize')).toBe('30');
  });

  it('统计请求带同一组筛选但不带分页，避免底栏合计随页码漂移', () => {
    const filter = {
      ...EMPTY_FILTER,
      keyword: '测试-勿用 小区A',
      onlyDirty: true,
      minPrice: '1500',
      staffMemberId: '测试-勿用-员工',
    };
    const statsQuery = new URLSearchParams(buildRoomStatsQuery(filter));
    const listQuery = new URLSearchParams(buildRoomListQuery(filter, TABLE_STATE, 2, 30));

    expect(statsQuery.has('page')).toBe(false);
    expect(statsQuery.has('pageSize')).toBe(false);
    for (const key of ['businessType', 'keyword', 'onlyDirty', 'minPrice', 'staffMemberId', 'staffRole']) {
      expect(statsQuery.get(key), key).toBe(listQuery.get(key));
    }
    expect(listQuery.get('page')).toBe('2');
  });

  it('空关键词与未选筛选项不会出现在 query 里（不会把空串当作筛选条件发出去）', () => {
    const params = buildRoomListFilterParams({ ...EMPTY_FILTER, keyword: '   ', houseCodeInput: '' });
    expect(params.has('keyword')).toBe(false);
    expect(params.has('minPrice')).toBe(false);
    expect(params.has('onlyDirty')).toBe(false);
    expect(params.has('salesmanMemberId')).toBe(false);
    expect(params.has('subState')).toBe(false);
    expect(params.toString()).toBe('businessType=CENTRALIZED');
  });

  it('筛选签名只由筛选决定，翻页不改变签名（用于「筛选变了才回第 1 页」）', () => {
    const signature = buildRoomListFilterSignature({ ...EMPTY_FILTER, keyword: '测试-勿用 小区A' });
    expect(signature).toBe(buildRoomListFilterSignature({ ...EMPTY_FILTER, keyword: '测试-勿用 小区A' }));
    expect(signature).not.toBe(buildRoomListFilterSignature({ ...EMPTY_FILTER, keyword: '测试-勿用 小区B' }));

    const page1 = appendRoomListPaging(signature, TABLE_STATE, 1, 30);
    const page4 = appendRoomListPaging(signature, TABLE_STATE, 4, 30);
    expect(page1).toContain('page=1');
    expect(page4).toContain('page=4');
    expect(page1.replace('page=1', '')).toBe(page4.replace('page=4', ''));
  });

  it('房源标签（houseTag）会进列表与统计的 query，不会被前端静默丢掉', () => {
    // 回归点：houseTag 曾被后端忽略，列表与统计都返回全部 150 间。
    // 这条锁住「前端确实把标签发出去」，后端由 API 用例 B1 锁住「确实按标签过滤」。
    const filter = { ...EMPTY_FILTER, houseTag: '测试-勿用标签' };
    expect(new URLSearchParams(buildRoomListFilterParams(filter)).get('houseTag')).toBe('测试-勿用标签');
    expect(new URLSearchParams(buildRoomStatsQuery(filter)).get('houseTag')).toBe('测试-勿用标签');
    // 空标签不应变成空串筛选
    expect(buildRoomListFilterParams({ ...EMPTY_FILTER, houseTag: '   ' }).has('houseTag')).toBe(false);
  });

  it('关键词里的中文与 & 会被编码，直接拼 URL 不会截断', () => {
    const query = buildRoomListQuery({ ...EMPTY_FILTER, keyword: '测试-勿用 小区A&B' }, TABLE_STATE, 1, 30);
    expect(query).not.toContain(' 小区A&B');
    expect(new URLSearchParams(query).get('keyword')).toBe('测试-勿用 小区A&B');
  });
});

describe('底栏汇总展示', () => {
  it('金额可见时带货币单位，不可见时原样显示星号占位', () => {
    expect(formatRoomListAggregateMoney('150000.00')).toBe('¥150000.00元');
    expect(formatRoomListAggregateMoney('***')).toBe('***');
    expect(formatRoomListAggregateMoney('***')).not.toContain('¥');
    expect(formatRoomListAggregateMoney(null)).toBe('—');
  });

  it('合计文案全部取自服务端聚合，未租用服务端合并口径', () => {
    expect(formatRoomListTotalMeta({ totalRooms: 150, unleasedRooms: 50, leasedRooms: 100 })).toBe(
      '合计 150 间：未租 50 间、已租 100 间',
    );
    expect(formatRoomListTotalMeta({ totalRooms: 1114, unleasedRooms: 214, leasedRooms: 900 })).toBe(
      '合计 1114 间：未租 214 间、已租 900 间',
    );
    expect(formatRoomListTotalMeta(undefined)).toBe('合计 0 间：未租 0 间、已租 0 间');
  });

  it('药丸计数由后端去掉 leaseState / subState 后统计，前端不再自行拆分', () => {
    // 统计请求会把状态维度一起发出去（后端负责拆成「底栏」与「药丸」两套计数）；
    // 这条断言锁住「前端能识别状态维度仍在 query 里」，避免有人把它当成
    // 药丸口径而在前端再筛一遍。
    const withStatus = buildRoomStatsQuery({ ...EMPTY_FILTER, leaseState: 'VACANT', opFilter: 'FROZEN' });
    expect(statsQueryCarriesLeaseState(withStatus)).toBe(true);
    const withoutStatus = buildRoomStatsQuery({ ...EMPTY_FILTER, leaseState: '', opFilter: 'ALL' });
    expect(statsQueryCarriesLeaseState(withoutStatus)).toBe(false);
  });
});
