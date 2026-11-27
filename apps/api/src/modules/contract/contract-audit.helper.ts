import { randomUUID } from 'node:crypto';
import type { ContractTreaty, Prisma } from '@mengine/database';
import { toMoneyStr } from '@mengine/domain-rules';
import type { TenantContext } from '../../common/tenant.context';

export async function loadContractAuditGates(tx: Prisma.TransactionClient, companyId: string) {
  const config = await tx.businessRuleConfig.findUnique({
    where: {
      companyId_scopeType_scopeId_ruleDomain_ruleKey: {
        companyId,
        scopeType: 'COMPANY',
        scopeId: companyId,
        ruleDomain: 'AUDIT_GATE',
        ruleKey: 'contract_gates',
      },
    },
    select: { rulePayload: true },
  });
  return config?.rulePayload;
}

export async function enqueueContractSignAudit(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
  contract: ContractTreaty,
  extraSnapshot: Prisma.InputJsonObject = {},
) {
  const isTenant = contract.rentType === 'TENANT_RECEIVABLE';
  const scene = contract.contractStatus === 'PENDING_BEFORE_AUDIT'
    ? (isTenant ? 'TENANT_BEFORE_SIGN' : 'LANDLORD_BEFORE_SIGN')
    : contract.contractStatus === 'PENDING_AFTER_AUDIT'
      ? (isTenant ? 'TENANT_AFTER_SIGN' : 'LANDLORD_AFTER_SIGN')
      : null;
  if (!scene) return;

  await tx.approvalInstance.create({
    data: {
      companyId: tenant.companyId,
      approvalNo: `SP-${Date.now().toString().slice(-8)}-${randomUUID().slice(0, 4).toUpperCase()}`,
      bizScene: scene,
      bizEntityType: 'ContractTreaty',
      bizEntityId: contract.id,
      requiredAuthCode: 'approval:business:decide',
      storeId: contract.storeId,
      applicantMemberId: tenant.memberId,
      auditStatus: 'PENDING',
      payloadSnapshot: {
        contractNo: contract.contractNo,
        counterpartyName: contract.counterpartyNameSnapshot,
        rentPrice: toMoneyStr(contract.rentPrice),
        depositMoney: toMoneyStr(contract.depositMoney),
        ...extraSnapshot,
      },
    },
  });
}
