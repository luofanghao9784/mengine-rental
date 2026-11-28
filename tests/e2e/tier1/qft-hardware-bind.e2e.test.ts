import { afterEach, describe, expect, it } from 'vitest';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { DEMO_IDS, EXT_IDS } from '../lib/env.js';
import { ResourceTracker, createTempHousingAndRoom, uniqueTag } from '../lib/fixtures.js';

describe('第3批智能硬件绑定', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('绑定假门锁到假房间后统一列表出现该序列号', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const door = `测试-勿用-${uniqueTag('D').slice(0, 18)}`;
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, {
      doorNumber: door,
      houseCode: uniqueTag('FY'),
    });
    const serial = uniqueTag('LOCK');
    const created = assertApiSuccess(
      await client.post<Record<string, string>>('/api/v1/iot/devices', {
        vendorAccountId: EXT_IDS.vendorScienerAlpha,
        storeId: DEMO_IDS.storePudong,
        housingId: housing.id,
        roomId: primaryRoom.id,
        deviceType: 'SMART_LOCK',
        deviceSerialNo: serial,
        deviceName: '测试-勿用 门锁',
        autoAuthorizeFlag: true,
      }),
      [200, 201],
    );
    tracker.trackIotDevice(created.id, client);

    const listed = assertApiSuccess(
      await client.get<{
        items: Array<{ id: string; deviceSerialNo: string; roomLabel: string }>;
        summary: { total: number };
        pagination: { total: number };
      }>('/api/v1/iot/unified/LOCK', { query: { keyword: serial } }),
      200,
    );
    expect(listed.items.map((item) => item.id)).toEqual([created.id]);
    expect(listed.items[0]?.deviceSerialNo).toBe(serial);
    expect(listed.items[0]?.roomLabel).toContain(door);
    expect(listed.pagination.total).toBe(1);
    expect(listed.summary.total).toBe(1);
  });
});
