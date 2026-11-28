import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildRoomListFilterParams,
  buildRoomStatsQuery,
  QFT_ROOM_LIST_DEFAULT_PAGE_SIZE,
  QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE,
} from './room-list-query';

const WEB_SRC = path.resolve(__dirname, '..');

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const absolute = path.join(dir, entry);
    if (statSync(absolute).isDirectory()) {
      files.push(...walk(absolute));
      continue;
    }
    if (absolute.endsWith('.tsx') || absolute.endsWith('.ts')) files.push(absolute);
    if (files.length > 5000) throw new Error('前端源码扫描超出预期规模，请检查目录');
  }
  return files;
}

/**
 * blast-radius 守卫：列表改服务端分页之所以安全，依赖下面这几个事实。
 * 任何一个被破坏，本文件先红，而不是等用户在页面上发现「翻到第 2 页数据变少」
 * 或「换房弹窗里只剩当前页」。
 *
 * 事实 A：默认每页 30 条，快照条数更大且不超过接口上限 100。
 * 事实 B：统计与列表共用同一份筛选参数，只有列表多 page / pageSize。
 * 事实 C：每个 `/api/v1/rooms` 调用方都显式写了 pageSize。
 *   接口默认值从 20 改成 30 后，任何「靠默认值拿全量」的调用方都会悄悄少拿 70 条；
 *   这条扫描让新增的裸调用直接红。
 */
describe('blast-radius 守卫：列表分页安全所依赖的事实', () => {
  it('事实 A：默认每页 30 条，快照条数更大且不超过接口上限 100', () => {
    expect(QFT_ROOM_LIST_DEFAULT_PAGE_SIZE).toBe(30);
    expect(QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE).toBeGreaterThan(QFT_ROOM_LIST_DEFAULT_PAGE_SIZE);
    expect(QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE).toBeLessThanOrEqual(100);
  });

  it('事实 B：统计与列表的筛选参数完全一致，只有列表多 page/pageSize', () => {
    const filter = {
      businessType: 'CENTRALIZED',
      leaseState: 'LEASED',
      opFilter: 'ALL',
      storeFilter: '11111111-0002-4000-8000-000000000001',
      keyword: '测试-勿用 小区A',
      houseCodeInput: '',
      searchField: 'doorNumber',
      searchValue: '',
      staffRole: 'salesman',
      staffMemberId: '',
      decorationState: '',
      minPrice: '1500',
      maxPrice: '9999',
      minFloorPrice: '',
      maxFloorPrice: '',
      orientation: '',
      minFloor: '',
      maxFloor: '',
      minArea: '',
      maxArea: '',
      roomTypeName: '测试-勿用房型',
      houseTag: '',
      minVacantDays: '',
      salesmanMemberId: '',
      butlerMemberId: '',
      hasPrivateBath: false,
      hasBalcony: false,
      hasAirConditioner: false,
      hasSmartLock: false,
      hasSmartMeter: false,
      onlyDirty: true,
      onlyFrozen: false,
      onlyConfiguring: false,
      onlyExpired: false,
      burnHouseOnly: false,
      onlyWegArrears: false,
    };
    const listKeys = Array.from(buildRoomListFilterParams(filter).keys()).sort();
    const statsKeys = Array.from(new URLSearchParams(buildRoomStatsQuery(filter)).keys()).sort();
    expect(statsKeys).toEqual(listKeys);
    expect(statsKeys).not.toContain('page');
    expect(statsKeys).not.toContain('pageSize');
  });

  it('事实 C：每个 GET /api/v1/rooms 列表调用都显式传 pageSize，不靠接口默认值', () => {
    const offenders: string[] = [];
    let scannedCallSites = 0;
    for (const file of walk(WEB_SRC)) {
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue;
      const source = readFileSync(file, 'utf8');
      if (!source.includes('/api/v1/rooms')) continue;
      const lines = source.split('\n');
      for (const [index, line] of lines.entries()) {
        if (!line.includes('/api/v1/rooms')) continue;
        // 排除单房间路径、导出路径与创建房间（POST）——它们不是列表分页调用
        if (line.includes('/api/v1/rooms/export')) continue;
        if (/\/api\/v1\/rooms\/(\$\{|\w)/.test(line)) continue;
        const window = lines.slice(index, index + 8).join('\n');
        if (/method:\s*'POST'/.test(window)) continue;
        scannedCallSites += 1;
        const passesPageSize =
          line.includes('pageSize') ||
          window.includes('pageSize') ||
          line.includes('roomListQueryString') ||
          line.includes('vacantRoomsParams') ||
          line.includes('centralizedHousingParams');
        if (!passesPageSize) offenders.push(`${path.relative(WEB_SRC, file)}: ${line.trim()}`);
      }
    }
    expect(scannedCallSites).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});
