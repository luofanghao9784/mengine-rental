import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildRoomListFilterParams,
  buildRoomStatsQuery,
  type RoomListFilterInput,
} from './room-list-query';
import {
  formatVacantDaysCardBadge,
  formatVacantDaysTableCell,
  QFT_VACANT_DAYS_CARD_CAP,
  QFT_VACANT_DAYS_RANGE_OPTIONS,
} from './vacant-days-display';

const REPO_ROOT = path.resolve(__dirname, '../../../..');

function walkTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const absolute = path.join(dir, entry);
    if (statSync(absolute).isDirectory()) {
      files.push(...walkTsFiles(absolute));
      continue;
    }
    if (absolute.endsWith('.ts') && !absolute.endsWith('.spec.ts') && !absolute.endsWith('.test.ts')) {
      files.push(absolute);
    }
  }
  return files;
}

const BASE_FILTER: RoomListFilterInput = {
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

describe('空置期前端展示口径（验收表 R-27）', () => {
  it('表格列：空置显示精确数字（含 120），已租显示 0，已定和已到期显示 -，空置起点缺失显示 -', () => {
    expect(formatVacantDaysTableCell('VACANT', 8)).toBe('8');
    expect(formatVacantDaysTableCell('VACANT', 0)).toBe('0');
    expect(formatVacantDaysTableCell('VACANT', 120)).toBe('120');
    expect(formatVacantDaysTableCell('VACANT', null)).toBe('-');
    expect(formatVacantDaysTableCell('LEASED', 0)).toBe('0');
    expect(formatVacantDaysTableCell('LEASED', 30)).toBe('0');
    expect(formatVacantDaysTableCell('RESERVED', 5)).toBe('-');
    expect(formatVacantDaysTableCell('EXPIRED', 10)).toBe('-');
  });

  it('房态图卡片：超过 99 天显示「空 99+ 天」，99 天以内精确显示，缺失显示「空 - 天」', () => {
    expect(QFT_VACANT_DAYS_CARD_CAP).toBe(99);
    expect(formatVacantDaysCardBadge('VACANT', 0)).toBe('空 0 天');
    expect(formatVacantDaysCardBadge('VACANT', 8)).toBe('空 8 天');
    expect(formatVacantDaysCardBadge('VACANT', 99)).toBe('空 99 天');
    expect(formatVacantDaysCardBadge('VACANT', 100)).toBe('空 99+ 天');
    expect(formatVacantDaysCardBadge('VACANT', 120)).toBe('空 99+ 天');
    expect(formatVacantDaysCardBadge('VACANT', null)).toBe('空 - 天');
    expect(formatVacantDaysCardBadge('LEASED', 0)).toBe('');
  });
});

describe('空置时间筛选 query 构造（列表与统计同源）', () => {
  it('raw2 全部 6 个预设区间发 vacantDaysRange，且列表与统计参数完全一致', () => {
    const presets = ['0_7', '8_15', '16_20', '21_30', '31_50', '50_plus'];
    for (const preset of presets) {
      const filter: RoomListFilterInput = {
        ...BASE_FILTER,
        vacantDaysRange: preset,
        minVacantDays: '99', // 选择预设时不得混发旧的自定义上下限
        maxVacantDays: '200',
      };
      const listParams = buildRoomListFilterParams(filter);
      const statsParams = new URLSearchParams(buildRoomStatsQuery(filter));

      expect(listParams.get('vacantDaysRange')).toBe(preset);
      expect(listParams.has('minVacantDays')).toBe(false);
      expect(listParams.has('maxVacantDays')).toBe(false);
      expect(statsParams.toString()).toBe(listParams.toString());
    }
  });

  it('自定义起止区间支持 0 天起算并透传 minVacantDays / maxVacantDays', () => {
    const filter: RoomListFilterInput = {
      ...BASE_FILTER,
      vacantDaysRange: 'custom',
      minVacantDays: '0',
      maxVacantDays: '7',
    };
    const listParams = buildRoomListFilterParams(filter);
    const statsParams = new URLSearchParams(buildRoomStatsQuery(filter));
    expect(listParams.has('vacantDaysRange')).toBe(false);
    expect(listParams.get('minVacantDays')).toBe('0');
    expect(listParams.get('maxVacantDays')).toBe('7');
    expect(statsParams.toString()).toBe(listParams.toString());
  });
});

/**
 * blast-radius 守卫：PR26 空置期读取时推导之所以安全，依赖下面四个事实。
 * 任一被破坏时本文件直接变红。
 */
describe('blast-radius 守卫：空置期读取时推导与 SQL 筛选安全所依赖的事实', () => {
  it('事实 A：apps/api/src 无任何读路径直接查或筛落库静态列 rooms.vacant_days', () => {
    const apiSrc = path.join(REPO_ROOT, 'apps/api/src');
    const files = walkTsFiles(apiSrc);
    const staticSelectOffenders: string[] = [];
    const staticWhereOffenders: string[] = [];
    const unprojectedCalls: string[] = [];

    for (const file of files) {
      const rel = path.relative(REPO_ROOT, file);
      const src = readFileSync(file, 'utf8');
      // 1) 禁止 select: { ... vacantDays: true }
      if (/select\s*:\s*\{[^}]*\bvacantDays\s*:\s*true\b/.test(src)) {
        staticSelectOffenders.push(rel);
      }
      // 2) 禁止 Prisma where 直接过滤静态列 { vacantDays: { gte/lte/gt/lt/... } }
      if (/\{\s*vacantDays\s*:\s*\{/.test(src)) {
        staticWhereOffenders.push(rel);
      }
      // 3) 每一处 projectRoomWithFieldMasking( 调用都必须显式覆盖 vacantDays: deriveRoomVacantDays(
      let idx = 0;
      while ((idx = src.indexOf('projectRoomWithFieldMasking(', idx)) !== -1) {
        const snippet = src.slice(idx, idx + 320);
        if (!snippet.includes('deriveRoomVacantDays(')) {
          unprojectedCalls.push(`${rel}@${idx}`);
        }
        idx += 1;
      }
    }

    expect(staticSelectOffenders).toEqual([]);
    expect(staticWhereOffenders).toEqual([]);
    expect(unprojectedCalls).toEqual([]);
  });

  it('事实 B：客户端工具不引入 @mengine/domain-rules，且卡片上限与预设键与领域规则一致', () => {
    const clientFile = readFileSync(path.join(__dirname, 'vacant-days-display.ts'), 'utf8');
    expect(clientFile).not.toMatch(/\b(?:from|import)\s+['"]@mengine\/domain-rules['"]/);

    const domainFile = readFileSync(
      path.join(REPO_ROOT, 'packages/domain-rules/src/vacant-days.ts'),
      'utf8',
    );
    expect(domainFile).toContain(`VACANT_DAYS_CARD_CAP = ${QFT_VACANT_DAYS_CARD_CAP}`);
    const clientPresetKeys = QFT_VACANT_DAYS_RANGE_OPTIONS.filter((o) => o.value !== 'custom').map(
      (o) => o.value,
    );
    expect(clientPresetKeys).toEqual(['0_7', '8_15', '16_20', '21_30', '31_50', '50_plus']);
    for (const key of clientPresetKeys) {
      expect(domainFile).toContain(`'${key}':`);
    }
  });

  it('事实 C：列表 / 统计 / 导出三个路由全部接收 vacantDaysRange 与 maxVacantDays 参数', () => {
    const controller = readFileSync(
      path.join(REPO_ROOT, 'apps/api/src/modules/property/property.controller.ts'),
      'utf8',
    );
    const rangeMatches = controller.match(/@Query\('vacantDaysRange'\)/g) ?? [];
    const maxMatches = controller.match(/@Query\('maxVacantDays'\)/g) ?? [];
    const minMatches = controller.match(/@Query\('minVacantDays'\)/g) ?? [];
    expect(rangeMatches).toHaveLength(3);
    expect(maxMatches).toHaveLength(3);
    expect(minMatches).toHaveLength(3);
  });
});
