export type ScopeTier = 'COMPANY' | 'STORE' | 'COMMUNITY' | 'ROOM';

export interface ScopedRuleEntry {
  scopeType: ScopeTier;
  scopeId: string;
  ruleKey: string;
  businessType: string | null;
  rulePayload: Record<string, unknown>;
}

export interface ResolvedRuleResult {
  ruleKey: string;
  effectiveValue: Record<string, unknown>;
  sourceScope: ScopeTier;
  keySources: Record<string, ScopeTier>;
}

const TIER_PRECEDENCE: Record<ScopeTier, number> = {
  COMPANY: 1,
  STORE: 2,
  COMMUNITY: 3,
  ROOM: 4,
};

/**
 * Resolves 4-tier rule inheritance (ROOM > COMMUNITY > STORE > COMPANY)
 * using leaf-key merge while preserving provenance (`sourceScope`) for UI inspection.
 */
export function resolveEffectiveRules(
  entries: ScopedRuleEntry[],
  context: {
    companyId: string;
    ruleDomain?: string;
    storeId?: string | null;
    communityId?: string | null;
    roomId?: string | null;
    businessType?: string | null;
  },
): ResolvedRuleResult[] {
  const relevant = entries.filter((entry) => {
    if (context.businessType && entry.businessType && entry.businessType !== context.businessType) {
      return false;
    }
    if (entry.scopeType === 'COMPANY') return entry.scopeId === context.companyId;
    if (entry.scopeType === 'STORE') return Boolean(context.storeId && entry.scopeId === context.storeId);
    if (entry.scopeType === 'COMMUNITY') return Boolean(context.communityId && entry.scopeId === context.communityId);
    if (entry.scopeType === 'ROOM') return Boolean(context.roomId && entry.scopeId === context.roomId);
    return false;
  });

  const byKey = new Map<string, ScopedRuleEntry[]>();
  for (const e of relevant) {
    const arr = byKey.get(e.ruleKey) ?? [];
    arr.push(e);
    byKey.set(e.ruleKey, arr);
  }

  const results: ResolvedRuleResult[] = [];
  for (const [ruleKey, list] of byKey.entries()) {
    const precedence = context.ruleDomain === 'AUDIT_GATE' && ruleKey === 'contract_gates'
      ? { COMPANY: 1, COMMUNITY: 2, STORE: 3, ROOM: 4 }
      : TIER_PRECEDENCE;
    const sorted = [...list].sort((a, b) => precedence[a.scopeType] - precedence[b.scopeType]);
    const effectiveValue: Record<string, unknown> = {};
    const keySources: Record<string, ScopeTier> = {};

    for (const item of sorted) {
      for (const [k, v] of Object.entries(item.rulePayload)) {
        effectiveValue[k] = v;
        keySources[k] = item.scopeType;
      }
    }

    results.push({
      ruleKey,
      effectiveValue,
      sourceScope: sorted[sorted.length - 1].scopeType,
      keySources,
    });
  }

  return results.sort((a, b) => a.ruleKey.localeCompare(b.ruleKey));
}
