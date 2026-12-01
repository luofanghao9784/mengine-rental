import type { TenantTxClient } from '@mengine/database';

// 锁定始终存在的房间行，空清单的首次写入也与替换、审批互斥。
export async function lockRoomDeliveryAssets(tx: TenantTxClient, companyId: string, roomId: string) {
  await tx.$executeRaw`
    SELECT id FROM rooms WHERE id = ${roomId}::uuid AND company_id = ${companyId}::uuid FOR UPDATE
  `;
}
