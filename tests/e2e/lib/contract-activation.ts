import { ApiClient, assertApiSuccess } from './api-client.js';

export interface SignedContractState {
  id: string;
  version: number;
  contractStatus: string;
  rentType?: string;
  [key: string]: unknown;
}

/**
 * Company defaults from `seed_company_defaults()` turn on after-sign audit:
 * `AUDIT_GATE.contract_gates.tenantsAfter = true` and `housingAfter = true`.
 *
 * That is the rule `ContractService.signContract` implements, matching the
 * state machine in docs/architecture/system-design.md §6.2:
 *   TO_BE_SIGNED --sign, gate on--> PENDING_AFTER_AUDIT
 *   PENDING_AFTER_AUDIT --approval APPROVE--> ACTIVE (在租中)
 *   TO_BE_SIGNED --sign, gate off--> ACTIVE
 *
 * Renew, extend, checkout, and sublease require ACTIVE. Signing alone sets
 * the room to LEASED, but the contract stays 审核中 until the after-sign
 * approval. Tests that assert a leased / 在租中 outcome drive that approval
 * instead of turning the gate off.
 */
export async function signThroughAfterAudit(
  client: ApiClient,
  contractId: string,
  signBody: {
    signMode: 'ELECTRONIC_CA' | 'PAPER_UPLOAD';
    caChannelId?: string | null;
    paperFileUrls?: string[];
  },
  approver: ApiClient = client,
): Promise<{ signed: SignedContractState; active: SignedContractState }> {
  const signed = assertApiSuccess(
    await client.post<SignedContractState>(`/api/v1/contracts/${contractId}/sign`, {
      paperFileUrls: [],
      ...signBody,
    }),
    [200, 201],
  );

  if (signed.contractStatus === 'ACTIVE') {
    return { signed, active: signed };
  }
  if (signed.contractStatus !== 'PENDING_AFTER_AUDIT') {
    throw new Error(
      `Sign left contract ${contractId} in ${signed.contractStatus}; expected ACTIVE when the after-sign gate is off, or PENDING_AFTER_AUDIT when it is on`,
    );
  }

  const scene = signed.rentType === 'LANDLORD_PAYABLE' ? 'LANDLORD_AFTER_SIGN' : 'TENANT_AFTER_SIGN';
  await approvePendingApproval(approver, contractId, scene);

  const active = assertApiSuccess(await client.get<SignedContractState>(`/api/v1/contracts/${contractId}`), 200);
  if (active.contractStatus !== 'ACTIVE') {
    throw new Error(
      `After-sign approval did not move contract ${contractId} to ACTIVE (status ${active.contractStatus})`,
    );
  }
  return { signed, active };
}

async function approvePendingApproval(client: ApiClient, bizEntityId: string, bizScene: string): Promise<void> {
  const list = assertApiSuccess(
    await client.get<Array<{ id: string; bizEntityId: string; version: number }>>('/api/v1/approvals', {
      query: { auditStatus: 'PENDING', bizScene, pageSize: 100 },
    }),
    200,
  );
  const match = (Array.isArray(list) ? list : []).find((row) => row.bizEntityId === bizEntityId);
  if (!match) {
    throw new Error(`No pending ${bizScene} approval for contract ${bizEntityId}`);
  }
  assertApiSuccess(
    await client.post(`/api/v1/approvals/${match.id}/decision`, {
      decision: 'APPROVE',
      comment: 'E2E 签后复核通过，合同进入在租中',
      version: match.version,
    }),
    200,
  );
}
