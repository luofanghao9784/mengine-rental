const SAMPLE_G024_V1 = [
  ['bed', '床'], ['mattress', '床垫'], ['wardrobe', '衣柜'], ['desk', '书桌'],
  ['chair', '椅子'], ['dining_table', '餐桌'], ['dining_chair', '餐椅'], ['sofa', '沙发'],
  ['coffee_table', '茶几'], ['air_conditioner', '空调'], ['water_heater', '热水器'],
  ['washing_machine', '洗衣机'], ['refrigerator', '冰箱'], ['range_hood', '油烟机'],
  ['gas_stove', '燃气灶'], ['toilet', '马桶'], ['shower', '花洒'], ['clothes_rack', '晾衣架'],
  ['curtains', '窗帘'], ['light', '灯具'], ['door_lock', '门锁'], ['electricity_meter', '电表'],
] as const;

type SourceAsset<Value> = {
  id: string;
  itemCode: string;
  itemName: string;
  quantity: number;
  unitValue: Value | null;
};

export function buildHandoverChecklist<Value>(assets: readonly SourceAsset<Value>[]) {
  if (assets.length) {
    return {
      templateCode: 'ROOM_ASSETS_V1' as const,
      items: assets.map((asset, sortOrder) => ({
        sourceKind: 'ROOM_ASSET' as const,
        sourceAssetId: asset.id,
        sourceKey: `asset:${asset.id}`,
        itemCode: asset.itemCode,
        itemName: asset.itemName,
        expectedQuantity: asset.quantity,
        unitValue: asset.unitValue,
        sortOrder,
      })),
    };
  }
  return {
    templateCode: 'SAMPLE_G024_V1' as const,
    items: SAMPLE_G024_V1.map(([itemCode, itemName], sortOrder) => ({
      sourceKind: 'SAMPLE' as const,
      sourceAssetId: null,
      sourceKey: `sample:SAMPLE_G024_V1:${itemCode}`,
      itemCode,
      itemName,
      expectedQuantity: 1,
      unitValue: null,
      sortOrder,
    })),
  };
}

export const HANDOVER_ITEM_CONDITIONS = ['PENDING', 'GOOD', 'DAMAGED', 'MISSING', 'NOT_APPLICABLE'] as const;

type HandoverCompletion = {
  handoverAt: Date | null;
  tenantConfirmName: string | null;
  items: ReadonlyArray<{
    condition: typeof HANDOVER_ITEM_CONDITIONS[number];
    confirmedQuantity: number | null;
    remark: string | null;
  }>;
  meterDeviceIds: readonly string[];
  meterReadingDeviceIds: readonly string[];
  lockDeviceIds: readonly string[];
  lockAuthorizations: ReadonlyArray<{
    deviceId: string;
    active: boolean;
    validStartAt: Date;
    validEndAt: Date;
  }>;
};

type MissingRequirement = 'ITEMS' | 'METERS' | 'LOCKS' | 'HANDOVER_TIME' | 'TENANT_CONFIRMATION';

export function handoverLockState({ lockDeviceIds, lockAuthorizations, handoverAt }: Pick<
  HandoverCompletion, 'lockDeviceIds' | 'lockAuthorizations' | 'handoverAt'
>) {
  if (!lockDeviceIds.length) return 'NOT_APPLICABLE';
  if (!handoverAt) return 'PENDING';
  const authorized = new Set(lockAuthorizations
    .filter(({ active, validStartAt, validEndAt }) => active && validStartAt <= handoverAt && validEndAt >= handoverAt)
    .map(({ deviceId }) => deviceId));
  return lockDeviceIds.every((deviceId) => authorized.has(deviceId)) ? 'GRANTED' : 'PENDING';
}

export function missingHandoverRequirements(input: HandoverCompletion): MissingRequirement[] {
  const { items, meterDeviceIds, meterReadingDeviceIds, handoverAt, tenantConfirmName } = input;
  const missing: MissingRequirement[] = [];
  if (!items.length || items.some(({ condition, confirmedQuantity, remark }) =>
    condition === 'PENDING' || confirmedQuantity === null ||
    ((condition === 'DAMAGED' || condition === 'MISSING') && !remark?.trim()),
  )) missing.push('ITEMS');
  const recordedMeters = new Set(meterReadingDeviceIds);
  if (meterDeviceIds.some((deviceId) => !recordedMeters.has(deviceId))) missing.push('METERS');
  if (handoverAt && handoverLockState(input) === 'PENDING') missing.push('LOCKS');
  if (!handoverAt) missing.push('HANDOVER_TIME');
  if (!tenantConfirmName?.trim()) missing.push('TENANT_CONFIRMATION');
  return missing;
}
