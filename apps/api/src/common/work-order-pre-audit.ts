import type { Prisma } from '@mengine/database';

export function preAuditMatchesOrder(snapshot: Prisma.JsonValue, order: { kind: string; description: string }): boolean {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return false;
  return snapshot.kind === order.kind && snapshot.description === order.description;
}
