import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LOCK_LOW_BATTERY_THRESHOLD_PENDING,
  LOW_SURPLUS_QUANTITY_MAX_PENDING_REVIEW,
  countsAsRoomMapLock,
  legacyDeviceListClauses,
  qftDeviceListClauses,
  stripStatusPillFilters,
} from '../src/modules/iot/iot.service';

describe('智能硬件统一列表筛选口径', () => {
  it('缺省新筛选时条件与改前逐条相同', () => {
    const legacy = {
      deviceType: 'SMART_LOCK',
      brandNo: '10004',
      relayState: 1,
      abnormalOnly: true,
      keyword: '  测试-勿用  ',
    };
    expect(qftDeviceListClauses(legacy)).toEqual(legacyDeviceListClauses(legacy));
    expect(qftDeviceListClauses({})).toEqual([]);
    expect(qftDeviceListClauses({
      butlerKeyword: '   ',
      lowBattery: false,
      lowSurplus: false,
      linkState: 'LINKED',
      businessType: 'NOPE',
      building: '  ',
      unitName: ' ',
      propertyKeyword: '',
    })).toEqual([]);
  });

  it('联网状态只在传入 0 或 1 时追加，关联状态不进入门锁条件', () => {
    expect(qftDeviceListClauses({ brandNo: '10004', onlineState: 0, linkState: 'LINKED' })).toEqual([
      ...legacyDeviceListClauses({ brandNo: '10004' }),
      { onlineState: 0 },
    ]);
    expect(qftDeviceListClauses({ onlineState: 2 })).toEqual([]);
  });

  it('低电量沿用预付费且剩余量不超过既有阈值', () => {
    expect(LOW_SURPLUS_QUANTITY_MAX_PENDING_REVIEW).toBe(20);
    expect(LOCK_LOW_BATTERY_THRESHOLD_PENDING).toBeNull();
    expect(qftDeviceListClauses({ lowSurplus: true, lowBattery: true })).toEqual([
      { lowBatteryFlag: true },
      {
        payModel: 'PREPAID',
        surplusQuantity: { lte: LOW_SURPLUS_QUANTITY_MAX_PENDING_REVIEW },
      },
    ]);
  });

  it('汇总去掉状态药丸，保留其它筛选', () => {
    expect(stripStatusPillFilters({
      brandNo: '10004',
      keyword: '甲',
      onlineState: 0,
      relayState: 1,
      lowBattery: true,
      lowSurplus: true,
      linkState: 'UNLINKED',
    })).toEqual({
      brandNo: '10004',
      keyword: '甲',
      onlineState: undefined,
      relayState: undefined,
      lowBattery: undefined,
      lowSurplus: undefined,
      linkState: undefined,
    });
  });

  it('采集器不算房态图和工作台的门锁', () => {
    expect(countsAsRoomMapLock('SMART_LOCK')).toBe(true);
    expect(countsAsRoomMapLock('GATEWAY_COLLECTOR')).toBe(false);
    expect(countsAsRoomMapLock('ELECTRICITY_METER')).toBe(false);
    expect(countsAsRoomMapLock('COLD_WATER_METER')).toBe(false);
    expect(countsAsRoomMapLock('HOT_WATER_METER')).toBe(false);

    const workbench = readFileSync(resolve(__dirname, '../src/modules/operations/workbench.service.ts'), 'utf8');
    const property = readFileSync(resolve(__dirname, '../src/modules/property/property.service.ts'), 'utf8');
    expect(workbench.includes("const lockDevices = devices.filter((d) => d.deviceType === 'SMART_LOCK');")).toBe(true);
    expect(workbench.includes("const elecDevices = devices.filter((d) => d.deviceType === 'ELECTRICITY_METER');")).toBe(true);
    expect(workbench.includes("const coldWaterDevices = devices.filter((d) => d.deviceType === 'COLD_WATER_METER');")).toBe(true);
    expect(workbench.includes("const hotWaterDevices = devices.filter((d) => d.deviceType === 'HOT_WATER_METER');")).toBe(true);
    expect(property.includes("hasSmartLock: r.smartDevices.some((d) => d.deviceType === 'SMART_LOCK')")).toBe(true);
    expect(property.includes("hasLock: devices.some((d) => d.deviceType === 'SMART_LOCK')")).toBe(true);
    const lockLine = workbench.split('\n').find((line) => line.includes('const lockDevices'));
    expect(lockLine?.includes('GATEWAY_COLLECTOR')).toBe(false);
  });
});
