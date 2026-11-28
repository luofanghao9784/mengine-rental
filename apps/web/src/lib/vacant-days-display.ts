/**
 * 客户端安全的空置期展示与「空置时间」筛选选项工具。
 *
 * 注意：这里不能 import `@mengine/domain-rules`（该包 index 带入 `node:crypto`，
 * 客户端组件引入会导致 Next.js 构建报错）；常量数值与
 * `packages/domain-rules/src/vacant-days.ts` 的一致性由 `vacant-days-display.test.ts` 锁定。
 */

/** 房态图卡片超长空置展示上限（验收表 R-27 / qft-spec.md:127）。 */
export const QFT_VACANT_DAYS_CARD_CAP = 99;

/**
 * 更多筛选「空置时间」选项（raw2:24）：
 * 0-7天、8-15天、16-20天、21-30天、31-50天、50天以上、自定义(起止)。
 */
export const QFT_VACANT_DAYS_RANGE_OPTIONS = [
  { value: '0_7', label: '0-7天' },
  { value: '8_15', label: '8-15天' },
  { value: '16_20', label: '16-20天' },
  { value: '21_30', label: '21-30天' },
  { value: '31_50', label: '31-50天' },
  { value: '50_plus', label: '50天以上' },
  { value: 'custom', label: '自定义' },
] as const;

export const QFT_VACANT_DAYS_RANGE_LABELS: Record<string, string> = {
  '0_7': '0-7天',
  '8_15': '8-15天',
  '16_20': '16-20天',
  '21_30': '21-30天',
  '31_50': '31-50天',
  '50_plus': '50天以上',
  custom: '自定义',
};

/**
 * 列表表格「空置期」列展示文本（验收表 R-27）：
 * - 已租显示 `0`；已定 / 已到期待与全房通核对，显示占位
 * - 空置但无法推导空置起点（`null`）：显示 `-`
 * - 空置有值：显示精确数字（如 `120`，不截断）
 */
export function formatVacantDaysTableCell(
  leaseState: string,
  vacantDays: number | null | undefined,
): string {
  if (leaseState === 'LEASED') return '0';
  if (leaseState !== 'VACANT') return '-';
  if (vacantDays == null || !Number.isFinite(vacantDays)) return '-';
  return String(vacantDays);
}

/**
 * 房态图卡片空置期展示文本（验收表 R-27 / qft-spec.md:127）：
 * - 非空置房：返回空串
 * - 空置起点缺失：返回 `空 - 天`
 * - 超过 99 天：返回 `空 99+ 天`
 * - 0–99 天：返回 `空 N 天`
 */
export function formatVacantDaysCardBadge(
  leaseState: string,
  vacantDays: number | null | undefined,
): string {
  if (leaseState !== 'VACANT') return '';
  if (vacantDays == null || !Number.isFinite(vacantDays)) return '空 - 天';
  if (vacantDays > QFT_VACANT_DAYS_CARD_CAP) return `空 ${QFT_VACANT_DAYS_CARD_CAP}+ 天`;
  return `空 ${vacantDays} 天`;
}
