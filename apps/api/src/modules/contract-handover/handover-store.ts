import type { ContractTreaty, TenantTxClient } from '@mengine/database';
import { buildHandoverChecklist } from '@mengine/domain-rules';

type HandoverContract = Pick<ContractTreaty,
  'id' | 'companyId' | 'rentType' | 'roomId' | 'storeId' | 'signStatus' | 'contractStatus' |
  'contractNature' | 'renewedFromContractId' | 'deletedAt'
>;

// Bound corrupt or cyclic links without treating the child as an original contract.
const MAX_RENEWAL_LINKS = 50;

export async function findHandoverOwnerInTx(tx: TenantTxClient, companyId: string, contract: HandoverContract) {
  const { roomId } = contract;
  if (contract.companyId !== companyId || contract.rentType !== 'TENANT_RECEIVABLE' || !roomId || contract.deletedAt) return null;

  const visited = new Set([contract.id]);
  let owner = contract;
  while (owner.contractNature === 'RENEWAL') {
    const parentId = owner.renewedFromContractId;
    if (!parentId || visited.has(parentId) || visited.size > MAX_RENEWAL_LINKS) return null;
    visited.add(parentId);
    const parent = await tx.contractTreaty.findFirst({
      where: { id: parentId, companyId, roomId, rentType: 'TENANT_RECEIVABLE', deletedAt: null },
    });
    if (!parent) return null;
    owner = parent;
  }
  return owner;
}

// Callers authorize the requested contract and (for renewals) the owner before returning data.
export async function ensureHandoverDraftInTx(tx: TenantTxClient, companyId: string, contract: HandoverContract) {
  const owner = await findHandoverOwnerInTx(tx, companyId, contract);
  if (!owner || !owner.roomId) return null;

  const where = { companyId, contractId: owner.id };
  const existing = await tx.contractHandover.findFirst({ where });
  if (existing || owner.id !== contract.id) return existing;
  if (owner.signStatus !== 'SIGNED' || (owner.contractStatus !== 'ACTIVE' && owner.contractStatus !== 'PENDING_AFTER_AUDIT')) return null;

  const room = await tx.room.findFirst({
    where: { id: owner.roomId, companyId, deletedAt: null },
    select: { id: true },
  });
  if (!room) return null;

  const assets = await tx.roomDeliveryAsset.findMany({
    where: { companyId, roomId: room.id },
    orderBy: [{ itemCode: 'asc' }, { id: 'asc' }],
    select: { id: true, itemCode: true, itemName: true, quantity: true, unitValue: true },
  });
  const { templateCode, items } = buildHandoverChecklist(assets);
  const inserted = await tx.contractHandover.createMany({
    data: { ...where, roomId: room.id, storeId: owner.storeId, templateCode, status: 'DRAFT' },
    skipDuplicates: true,
  });
  const handover = await tx.contractHandover.findFirstOrThrow({ where });
  if (inserted.count === 1) {
    await tx.contractHandoverItem.createMany({
      data: items.map((item) => ({ ...item, companyId, handoverId: handover.id })),
    });
  }
  return handover;
}
