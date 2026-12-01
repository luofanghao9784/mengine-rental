import { afterEach, describe, expect, it } from 'vitest';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { DEMO_IDS } from '../lib/env.js';
import { ResourceTracker, createTempHousingAndRoom, uniqueTag } from '../lib/fixtures.js';

describe('维修保洁底栏手算', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('造维修单 A、B 后，底栏收租客费 350.50、配件花费 80.00', async () => {
    const { client } = await clientFor('adminAlpha');
    const tag = `测试-勿用 ${uniqueTag('WO')}`;
    const doorNumber = `测试-勿用${uniqueTag('D').replace(/[^a-z0-9]/gi, '').slice(-8)}`;
    const { primaryRoom } = await createTempHousingAndRoom(client, tracker, {
      doorNumber,
      houseCode: `TY${uniqueTag('H').replace(/[^a-z0-9]/gi, '').slice(-10)}`,
    });
    const orderA = assertApiSuccess(
      await client.post<Record<string, string>>('/api/v1/work-orders', {
        storeId: DEMO_IDS.storePudong,
        roomId: primaryRoom.id,
        kind: 'REPAIR',
        source: 'PC',
        description: `${tag} 维修A`,
        responsibility: 'TENANT',
        collectCost: '200.00',
        partsCost: '80.00',
      }),
      [200, 201],
    );
    tracker.trackWorkOrder(orderA.id, client);
    const orderB = assertApiSuccess(
      await client.post<Record<string, string>>('/api/v1/work-orders', {
        storeId: DEMO_IDS.storePudong,
        roomId: primaryRoom.id,
        kind: 'REPAIR',
        source: 'PC',
        description: `${tag} 维修B`,
        responsibility: 'TENANT',
        collectCost: '150.50',
        partsCost: '0.00',
      }),
      [200, 201],
    );
    tracker.trackWorkOrder(orderB.id, client);
    const summary = assertApiSuccess(
      await client.get<Record<string, string>>(
        `/api/v1/work-orders/summary?kind=REPAIR&keyword=${encodeURIComponent(tag)}`,
      ),
      200,
    );
    expect(summary.collectCost).toBe('350.50');
    expect(summary.partsCost).toBe('80.00');
    expect(summary.collectTotal).toBe('350.50');
    expect(summary.partsTotal).toBe('80.00');
  });
});
