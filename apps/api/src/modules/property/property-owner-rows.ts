import { randomUUID } from 'node:crypto';
import { encryptPii, maskPhone } from '@mengine/domain-rules';

type OwnerRow = Record<string, unknown>;

export function maskIdCard(val: string): string {
  const trimmed = val.trim();
  if (trimmed.length >= 8) {
    return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
  }
  return '****';
}

function asOwnerRow(raw: unknown): OwnerRow {
  return raw && typeof raw === 'object' ? { ...(raw as OwnerRow) } : {};
}

function ownerRowKey(row: OwnerRow): string {
  return typeof row.rowKey === 'string' ? row.rowKey.trim() : '';
}

/**
 * 旧数据没有 rowKey 时，用读取顺序生成一个可回写的稳定标识。
 * 该标识随行进入前端；编辑时增删/调序都跟着行走，不再按数组下标认人。
 */
export function legacyOwnerRowKey(index: number): string {
  return `legacy-owner-${index}`;
}

function encryptOwnerRow(raw: unknown): OwnerRow {
  const row = asOwnerRow(raw);
  if (!ownerRowKey(row)) {
    row.rowKey = randomUUID();
  }

  if ('ownerIdCard' in row) {
    const rawIdCard = row.ownerIdCard;
    if (typeof rawIdCard === 'string' && rawIdCard.trim() && !rawIdCard.includes('*')) {
      const plainIdCard = rawIdCard.trim();
      row.ownerIdCardEncrypted = encryptPii(plainIdCard);
      row.ownerIdCardMasked = maskIdCard(plainIdCard);
    } else if (rawIdCard === null || (typeof rawIdCard === 'string' && !rawIdCard.trim())) {
      delete row.ownerIdCardEncrypted;
      delete row.ownerIdCardMasked;
    }
    delete row.ownerIdCard;
  }

  if ('ownerPhone' in row) {
    const rawPhone = row.ownerPhone;
    if (typeof rawPhone === 'string' && rawPhone.trim() && !rawPhone.includes('*')) {
      const plainPhone = rawPhone.trim();
      row.ownerPhoneEncrypted = encryptPii(plainPhone);
      row.ownerPhoneMasked = maskPhone(plainPhone);
    } else if (rawPhone === null || (typeof rawPhone === 'string' && !rawPhone.trim())) {
      delete row.ownerPhoneEncrypted;
      delete row.ownerPhoneMasked;
    }
    delete row.ownerPhone;
  }

  return row;
}

/** 创建路径：逐组加密 PII，去掉明文，并确保每组都带稳定 rowKey。 */
export function encryptAdditionalOwnerRows(rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows;
  return rows.map((row) => encryptOwnerRow(row));
}

/**
 * 编辑路径：只按 rowKey 合并旧行，绝不按数组下标合并。
 * 旧数据缺 rowKey 时，上一行按当前存储顺序补 legacyOwnerRowKey；
 * 前端读取后会把该标识带回，因此删除/调序仍能对回原来的人。
 */
export function mergeAdditionalOwnerRows(prevRows: unknown, incomingRows: unknown): unknown {
  if (!Array.isArray(incomingRows)) return incomingRows;

  const prevByKey = new Map<string, OwnerRow>();
  if (Array.isArray(prevRows)) {
    prevRows.forEach((raw, index) => {
      const row = asOwnerRow(raw);
      const key = ownerRowKey(row) || legacyOwnerRowKey(index);
      if (!prevByKey.has(key)) prevByKey.set(key, row);
    });
  }

  return incomingRows.map((raw) => {
    const incoming = asOwnerRow(raw);
    const key = ownerRowKey(incoming);
    const prev = key ? prevByKey.get(key) : undefined;
    return encryptOwnerRow(prev ? { ...prev, ...incoming } : incoming);
  });
}

/** 读取路径：只补稳定标识，不把密文或新的 PII 字段带出去。 */
export function ensureOwnerRowKeys(rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows;
  return rows.map((raw, index) => {
    const row = asOwnerRow(raw);
    if (!ownerRowKey(row)) row.rowKey = legacyOwnerRowKey(index);
    return row;
  });
}