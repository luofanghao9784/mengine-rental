// 验证用：Test integrity 首次生效检查，勿合并。
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';

/**
 * Normalizes a numeric money input string (e.g. "1888" or "1888.5") into a fixed 2-decimal string
 * ("1888.00" / "1888.50"). Returns the trimmed raw string unchanged if invalid so backend validation
 * still rejects malformed text cleanly.
 */
export function normalizeMoneyInput(raw: string, fallback = '0.00'): string {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (!/^-?\d+(\.\d{1,2})?$/.test(trimmed)) return trimmed;
  const neg = trimmed.startsWith('-');
  const unsigned = neg ? trimmed.slice(1) : trimmed;
  const [intPart, fracPart = ''] = unsigned.split('.');
  const cleanInt = String(BigInt(intPart));
  const cleanFrac = fracPart.padEnd(2, '0');
  if (cleanInt === '0' && cleanFrac === '00') return '0.00';
  return `${neg ? '-' : ''}${cleanInt}.${cleanFrac}`;
}

/** 服务端金额是否已遮蔽。空值不是掩码，按未填写处理。 */
export function isMoneyRedacted(value: string | null | undefined): boolean {
  return value === REDACTED_MONEY || Boolean(value?.includes('*'));
}

/**
 * 工单金额单元格。服务端已按权限决定是否返回掩码，前端只照原样显示：
 * 数字加货币符号，非数字（例如 `***` 掩码）不补符号，也不解析成数字。
 */
export function formatMoneyCell(amount: string | null | undefined): string {
  if (amount == null || amount === '') return '—';
  return /^\d+(\.\d+)?$/.test(amount) ? `¥${amount}` : amount;
}
