import { describe, expect, it } from 'vitest';
import { buildHandoverChecklist, missingHandoverRequirements } from '../src/contract-handover';

const handoverAt = new Date('2026-12-07T04:00:00Z');
const baseCompletion = {
  handoverAt,
  tenantConfirmName: '测试-勿用租客',
  items: [{ condition: 'GOOD', confirmedQuantity: 0, remark: null }],
  meterDeviceIds: ['meter-a', 'meter-b'],
  meterReadingDeviceIds: ['meter-b', 'meter-a'],
  lockDeviceIds: ['lock-a'],
  lockAuthorizations: [{ deviceId: 'lock-a', active: true, validStartAt: handoverAt, validEndAt: handoverAt }],
} satisfies Parameters<typeof missingHandoverRequirements>[0];

describe('入住交接清单', () => {
  it('按资产源行快照，同码不同源行各自保留数量和估值', () => {
    const assets = [
      { id: 'asset-a', itemCode: 'chair', itemName: '测试-勿用椅子一', quantity: 2, unitValue: '30.00' },
      { id: 'asset-b', itemCode: 'chair', itemName: '测试-勿用椅子二', quantity: 1, unitValue: '49.00' },
    ];
    const first = buildHandoverChecklist(assets);
    expect(first.templateCode).toBe('ROOM_ASSETS_V1');
    expect(first.items).toEqual([
      { sourceKind: 'ROOM_ASSET', sourceAssetId: 'asset-a', sourceKey: 'asset:asset-a', itemCode: 'chair', itemName: '测试-勿用椅子一', expectedQuantity: 2, unitValue: '30.00', sortOrder: 0 },
      { sourceKind: 'ROOM_ASSET', sourceAssetId: 'asset-b', sourceKey: 'asset:asset-b', itemCode: 'chair', itemName: '测试-勿用椅子二', expectedQuantity: 1, unitValue: '49.00', sortOrder: 1 },
    ]);
    expect(buildHandoverChecklist(assets)).toEqual(first);
    assets[0].quantity = 9;
    expect(first.items[0].expectedQuantity).toBe(2);
  });

  it('房间无资产时使用独立且无估值的样稿项', () => {
    const first = buildHandoverChecklist([]);
    expect(first.templateCode).toBe('SAMPLE_G024_V1');
    expect(first.items).toHaveLength(22);
    expect(new Set(first.items.map((item) => item.sourceKey)).size).toBe(22);
    expect(first.items.every((item) => item.sourceKey.startsWith('sample:SAMPLE_G024_V1:') && item.unitValue === null && item.sourceAssetId === null)).toBe(true);
    expect(first.items[0]).toMatchObject({ itemName: '床', expectedQuantity: 1, sourceKey: 'sample:SAMPLE_G024_V1:bed' });
    expect(buildHandoverChecklist([])).toEqual(first);
  });
});

describe('入住交接完成条件', () => {
  it('待确认、未实点、损坏或遗失无有效备注分别阻止完成', () => {
    expect(missingHandoverRequirements({ ...baseCompletion, items: [] })).toEqual(['ITEMS']);
    expect(missingHandoverRequirements({ ...baseCompletion, items: [{ condition: 'PENDING', confirmedQuantity: 1, remark: null }] })).toEqual(['ITEMS']);
    expect(missingHandoverRequirements({ ...baseCompletion, items: [{ condition: 'GOOD', confirmedQuantity: null, remark: null }] })).toEqual(['ITEMS']);
    expect(missingHandoverRequirements({ ...baseCompletion, items: [{ condition: 'DAMAGED', confirmedQuantity: 1, remark: ' ' }] })).toEqual(['ITEMS']);
    expect(missingHandoverRequirements({ ...baseCompletion, items: [{ condition: 'MISSING', confirmedQuantity: 0, remark: null }] })).toEqual(['ITEMS']);
    expect(missingHandoverRequirements({ ...baseCompletion, items: [{ condition: 'MISSING', confirmedQuantity: 0, remark: '测试-勿用缺少椅子' }] })).toEqual([]);
  });

  it('其他电表或门锁的资料不能代替当前房间缺少的资料', () => {
    expect(missingHandoverRequirements({ ...baseCompletion, meterReadingDeviceIds: ['meter-a', 'other'] })).toEqual(['METERS']);
    expect(missingHandoverRequirements({ ...baseCompletion, lockAuthorizations: [{ ...baseCompletion.lockAuthorizations[0], deviceId: 'other' }] })).toEqual(['LOCKS']);
    expect(missingHandoverRequirements({ ...baseCompletion, lockAuthorizations: [{ ...baseCompletion.lockAuthorizations[0], active: false }] })).toEqual(['LOCKS']);
    expect(missingHandoverRequirements({ ...baseCompletion, lockAuthorizations: [{ ...baseCompletion.lockAuthorizations[0], validEndAt: new Date(+handoverAt - 1) }] })).toEqual(['LOCKS']);
    expect(missingHandoverRequirements({ ...baseCompletion, lockAuthorizations: [{ ...baseCompletion.lockAuthorizations[0], validStartAt: new Date(+handoverAt + 1) }] })).toEqual(['LOCKS']);
  });

  it('实际交接时点的闭区间可用，无设备不阻止完成', () => {
    expect(missingHandoverRequirements(baseCompletion)).toEqual([]);
    expect(missingHandoverRequirements({ ...baseCompletion, meterDeviceIds: [], meterReadingDeviceIds: [], lockDeviceIds: [], lockAuthorizations: [] })).toEqual([]);
    expect(missingHandoverRequirements({ ...baseCompletion, handoverAt: null, tenantConfirmName: null })).toEqual(['HANDOVER_TIME', 'TENANT_CONFIRMATION']);
  });
});
