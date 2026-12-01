/**
 * 工单期望时间沿用创建表单的「上海墙上时间按 UTC 字面量存储」口径：
 * `2026-12-03 00:00` 存成 `2026-12-03T00:00:00.000Z`，列表与编辑都截取同一段字面量，
 * 不再把本地时间转成真实 UTC（那会变成前一天的 16:00）。
 */
export function expectedVisitAtInputValue(value: string | null | undefined): string {
  return value ? value.slice(0, 16) : '';
}

export function formatExpectedVisitAt(value: string | null | undefined): string {
  return value ? value.slice(0, 16).replace('T', ' ') : '—';
}

/**
 * 编辑保存时回传期望时间：
 * - 未改日期时原样返回接口原值，避免任何时区往返；
 * - 用户改了日期才把 datetime-local 的字面值按 UTC 墙上时间补成 ISO。
 */
export function expectedVisitAtSubmitValue(
  inputValue: string,
  originalValue: string | null | undefined,
): string | null {
  if (!inputValue) return null;
  if (originalValue && expectedVisitAtInputValue(originalValue) === inputValue) return originalValue;
  const withSeconds = inputValue.length === 16 ? `${inputValue}:00` : inputValue;
  return `${withSeconds}.000Z`;
}