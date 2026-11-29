import { describe, expect, it } from 'vitest';
import { decryptPii } from '@mengine/domain-rules';
import {
  encryptAdditionalOwnerRows,
  legacyOwnerRowKey,
  mergeAdditionalOwnerRows,
} from '../src/modules/property/property-owner-rows';

type Row = Record<string, unknown>;

function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new Error('expected rows');
  return value as Row[];
}

describe('其他产权人按稳定 rowKey 合并', () => {
  const ownerA = {
    rowKey: 'owner-a',
    ownerName: '产权人甲',
    ownerIdCard: '310101199001011234',
    ownerPhone: '13800000001',
  };
  const ownerB = {
    rowKey: 'owner-b',
    ownerName: '产权人乙',
    ownerIdCard: '310101199002022345',
    ownerPhone: '13800000002',
  };

  it('创建路径加密并去掉明文，同时保留 rowKey', () => {
    const created = rows(encryptAdditionalOwnerRows([ownerA, ownerB]));
    expect(created[0]).toMatchObject({ rowKey: 'owner-a', ownerName: '产权人甲' });
    expect('ownerIdCard' in created[0]).toBe(false);
    expect('ownerPhone' in created[0]).toBe(false);
    expect(decryptPii(created[0].ownerIdCardEncrypted as string)).toBe(ownerA.ownerIdCard);
    expect(decryptPii(created[0].ownerPhoneEncrypted as string)).toBe(ownerA.ownerPhone);
    expect(decryptPii(created[1].ownerIdCardEncrypted as string)).toBe(ownerB.ownerIdCard);
  });

  it('调序后密文仍属于原来的人，不会按数组下标串行', () => {
    const created = rows(encryptAdditionalOwnerRows([ownerA, ownerB]));
    const reordered = rows(
      mergeAdditionalOwnerRows(created, [
        { rowKey: 'owner-b', ownerName: '产权人乙' },
        { rowKey: 'owner-a', ownerName: '产权人甲' },
      ]),
    );

    expect(reordered.map((row) => row.rowKey)).toEqual(['owner-b', 'owner-a']);
    expect(decryptPii(reordered[0].ownerIdCardEncrypted as string)).toBe(ownerB.ownerIdCard);
    expect(decryptPii(reordered[0].ownerPhoneEncrypted as string)).toBe(ownerB.ownerPhone);
    expect(decryptPii(reordered[1].ownerIdCardEncrypted as string)).toBe(ownerA.ownerIdCard);
    expect(decryptPii(reordered[1].ownerPhoneEncrypted as string)).toBe(ownerA.ownerPhone);
  });

  it('删除中间行后不会把上一行密文带到下一行', () => {
    const created = rows(encryptAdditionalOwnerRows([ownerA, ownerB]));
    const afterDelete = rows(
      mergeAdditionalOwnerRows(created, [{ rowKey: 'owner-b', ownerName: '产权人乙' }]),
    );

    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0].rowKey).toBe('owner-b');
    expect(decryptPii(afterDelete[0].ownerIdCardEncrypted as string)).toBe(ownerB.ownerIdCard);
    expect(decryptPii(afterDelete[0].ownerPhoneEncrypted as string)).toBe(ownerB.ownerPhone);
    expect(JSON.stringify(afterDelete).includes(ownerA.ownerIdCard)).toBe(false);
  });

  it('旧数据没有 rowKey 时用读取顺序标识回填，调序仍能对回原行', () => {
    const created = rows(encryptAdditionalOwnerRows([ownerA, ownerB]));
    const legacyStored = created.map(({ rowKey: _rowKey, ...rest }) => rest);
    const reordered = rows(
      mergeAdditionalOwnerRows(legacyStored, [
        { rowKey: legacyOwnerRowKey(1), ownerName: '产权人乙' },
        { rowKey: legacyOwnerRowKey(0), ownerName: '产权人甲' },
      ]),
    );

    expect(reordered.map((row) => row.rowKey)).toEqual([legacyOwnerRowKey(1), legacyOwnerRowKey(0)]);
    expect(decryptPii(reordered[0].ownerIdCardEncrypted as string)).toBe(ownerB.ownerIdCard);
    expect(decryptPii(reordered[1].ownerIdCardEncrypted as string)).toBe(ownerA.ownerIdCard);
  });

  it('新行没有 rowKey 时生成稳定标识，且不会继承任何旧行密文', () => {
    const created = rows(encryptAdditionalOwnerRows([ownerA]));
    const merged = rows(
      mergeAdditionalOwnerRows(created, [{ ownerName: '产权人丙', ownerPhone: '13800000003' }]),
    );

    expect(merged).toHaveLength(1);
    expect(typeof merged[0].rowKey).toBe('string');
    expect(merged[0].rowKey).not.toBe('owner-a');
    expect(decryptPii(merged[0].ownerPhoneEncrypted as string)).toBe('13800000003');
    expect(merged[0].ownerIdCardEncrypted).toBeUndefined();
  });
});