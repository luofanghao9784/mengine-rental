/** datetime-local 输入框只显示到分钟；编辑回填时截取接口 ISO 字符串的前 16 位。 */
export function expectedVisitAtInputValue(value: string | null | undefined): string {
  return value ? value.slice(0, 16) : '';
}

/**
 * 编辑保存时回传期望时间：
 * - 未改日期时原样返回接口原值，避免 UTC 零点按本地时区往返后挪一天；
 * - 用户改了日期才把新的本地输入转成 ISO。
 */
export function expectedVisitAtSubmitValue(
  inputValue: string,
  originalValue: string | null | undefined,
): string | null {
  if (!inputValue) return null;
  if (originalValue && expectedVisitAtInputValue(originalValue) === inputValue) return originalValue;
  return new Date(inputValue).toISOString();
}