import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ContractStatusSchema, ERROR_CODES, uuidSchema } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { addMoney, maskPersonName, maskPhone, NEW_CONTRACT_LIFECYCLE_VERSION, REDACTED_MONEY, toDecimal, toMoneyStr, type CheckoutAdjustmentItem } from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';
import {
  buildFinanceBillScopeWhere,
  isStoreIdInTenantScope,
  isUnrestrictedScope,
  lockRoomForUpdate,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import { lockWorkOrderForFinance, workOrderBillAmount, workOrderBillDirection, writeWorkOrderBill } from '../../common/work-order-finance.helper';
import { preAuditMatchesOrder } from '../../common/work-order-pre-audit';
import { workOrderMoneyVisible } from '../operations/operations.service';
import type { TenantContext } from '../../common/tenant.context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { lockBillBalance, updateBillBalance } from '../finance/bill-balance';
import { getCouponRentBalance } from '../finance/bill-item-balance';
import {
  loadFinanceBillAlertTitles,
  loadFinanceRedactionActor,
  resolveTenantNameVisible,
  roomTenantNameSelect,
} from '../finance/finance-bill-redaction';
import { assertContractAllowsFinance, contractAuditSelect } from '../finance/finance.service';
import { lockRoomDeliveryAssets } from '../property/room-delivery-assets';
import {
  applyEarnestRefundAccountingInTx,
  assertEarnestRefundWithinRefundableInTx,
  findActiveEarnestReceivableBillsInTx,
  getEarnestUsedAmountInTx,
  resolveCurrentEarnestReceivableInTx,
} from '../property/earnest-deposit.helper';
import { finalizeCheckoutInTx, type FinalizeCheckoutParams } from '../contract/checkout-finalizer';

export interface SmsTemplateItem {
  templateCode: string;
  modelName: string;
  moduleName: string;
  triggerMode: 'AUTO_EVENT' | 'MANUAL_BATCH' | 'SCHEDULED';
  content: string;
  isEnabled: boolean;
}

export interface WechatPortalConfigDto {
  officialAccountName: string;
  miniProgramAppId: string;
  tenantPortalEnabled: boolean;
  landlordPortalEnabled: boolean;
  onlinePayOrder: 'RENT_FIRST_THEN_UTILITY' | 'UTILITY_FIRST_THEN_RENT' | 'ANY_ORDER';
  realNameLoginRequired: boolean;
  allowSelfCheckout: boolean;
  allowSelfRepair: boolean;
  allowLandlordFeedback: boolean;
  autoPublishToWechat: boolean;
  paymentBannerNotice: string;
}

const DEFAULT_WECHAT_CONFIG: WechatPortalConfigDto = {
  officialAccountName: '明擎智慧公寓官微',
  miniProgramAppId: '',
  tenantPortalEnabled: true,
  landlordPortalEnabled: true,
  onlinePayOrder: 'RENT_FIRST_THEN_UTILITY',
  realNameLoginRequired: true,
  allowSelfCheckout: true,
  allowSelfRepair: true,
  allowLandlordFeedback: true,
  autoPublishToWechat: true,
  paymentBannerNotice: '',
};

const DEFAULT_SMS_TEMPLATES: SmsTemplateItem[] = [
  {
    templateCode: 'SMS_SIGN_INVITE',
    modelName: '在线签约电子签邀请通知',
    moduleName: '在线签约',
    triggerMode: 'AUTO_EVENT',
    content: '【{{companyName}}】尊敬的{{tenantName}}，您承租的{{address}}租客电子合同已生成，请在48小时内登录小程序完成实名签章。',
    isEnabled: true,
  },
  {
    templateCode: 'SMS_BILL_REMIND',
    modelName: '账单到期/逾期通用催收',
    moduleName: '财务催收',
    triggerMode: 'MANUAL_BATCH',
    content: '【{{companyName}}】尊敬的{{tenantName}}，您的{{billTerm}}账单（金额¥{{amount}}）已出账/临期，请及时通过官方微信端缴费平账。',
    isEnabled: true,
  },
  {
    templateCode: 'SMS_ELEC_LOW_WARN',
    modelName: '智能电表低电量/以电控水告警',
    moduleName: '智能电表',
    triggerMode: 'AUTO_EVENT',
    content: '【{{companyName}}】提示：{{address}}当前电表/水表余量不足或触发欠水费联动保护，请及时充值以免自动拉闸停电。',
    isEnabled: true,
  },
  {
    templateCode: 'SMS_WATER_LOW_WARN',
    modelName: '智能水表低水量及断水提醒',
    moduleName: '智能水表',
    triggerMode: 'AUTO_EVENT',
    content: '【{{companyName}}】{{address}}智能水表余量低于安全阈值，请尽快续费防止欠费联动断电。',
    isEnabled: true,
  },
  {
    templateCode: 'SMS_CHECKOUT_SIGN',
    modelName: '租客退房清算在线签字确认',
    moduleName: '租客退房',
    triggerMode: 'AUTO_EVENT',
    content: '【{{companyName}}】您申请的{{address}}退房清算单已核定（净额¥{{amount}}），请确认收款银行卡信息并完成退房签字。',
    isEnabled: true,
  },
  {
    templateCode: 'SMS_VIEWING_CONFIRM',
    modelName: '微信预约看房密码下发通知',
    moduleName: '预约看房',
    triggerMode: 'AUTO_EVENT',
    content: '【{{companyName}}】您预约的{{address}}看房已安排，临时看房密码{{passcode}}（2小时内有效），请按时到访。',
    isEnabled: true,
  },
];

@Injectable()
export class GovernanceService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private async loadVisibleCheckoutContractIds(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    approvals: readonly { bizScene: string; bizEntityType: string; bizEntityId: string }[],
  ): Promise<Set<string>> {
    const contractIds = approvals
      .filter((a) => a.bizScene === 'TENANT_CHECKOUT' && a.bizEntityType === 'ContractTreaty')
      .map((a) => a.bizEntityId);
    if (tenant.isSuperManager || contractIds.length === 0) return new Set();

    const [actor, contracts] = await Promise.all([
      loadFinanceRedactionActor(tx, tenant),
      tx.contractTreaty.findMany({
        where: { id: { in: contractIds }, rentType: 'TENANT_RECEIVABLE' },
        select: { id: true, businessType: true, room: { select: roomTenantNameSelect } },
      }),
    ]);
    return new Set(contracts
      .filter((contract) => resolveTenantNameVisible(actor, tenant, contract.room, contract.businessType))
      .map((contract) => contract.id));
  }

  /**
   * 退房试算基线仅供服务端校验。列表与详情按工单金额权限投影工单审批快照，
   * 避免只有审批查看权、没有财务账单查看权的员工读到精确费用。
   */
  private projectApprovalPayloadSnapshot(
    tenant: TenantContext,
    bizScene: string,
    payloadSnapshot: Prisma.JsonValue | null,
    checkoutNameVisible: boolean,
  ): Prisma.JsonValue | null {
    if (payloadSnapshot === null || typeof payloadSnapshot !== 'object' || Array.isArray(payloadSnapshot)) {
      return payloadSnapshot;
    }
    if (bizScene === 'TENANT_CHECKOUT') {
      // 审批列表和详情只展示业务快照，内部试算基线和结转指纹不属于业务字段。
      const snapshot = { ...payloadSnapshot };
      delete snapshot.legacyTenantBillLineKeys;
      delete snapshot.debtTransferHash;
      delete snapshot.tenantV2RefundBaseline;
      const name = snapshot.counterpartyName;
      if (!checkoutNameVisible && typeof name === 'string' && name.trim()) {
        snapshot.counterpartyName = maskPersonName(name);
        // 同名户名也可能来自银行的大写写法，避免从快照的另一列读回。
        if (typeof snapshot.refundAccountName === 'string' &&
            snapshot.refundAccountName.trim().toLowerCase() === name.trim().toLowerCase()) {
          snapshot.refundAccountName = snapshot.counterpartyName;
        }
      }
      return snapshot;
    }
    if (bizScene !== 'REPAIR_CREDIT_POST' || workOrderMoneyVisible(tenant)) {
      return payloadSnapshot;
    }
    const snapshot = { ...(payloadSnapshot as Record<string, unknown>) };
    if ('collectCost' in snapshot) snapshot.collectCost = REDACTED_MONEY;
    if ('partsCost' in snapshot) snapshot.partsCost = REDACTED_MONEY;
    if ('billAmount' in snapshot) snapshot.billAmount = REDACTED_MONEY;
    return snapshot as Prisma.JsonObject;
  }

  private buildApprovalScopeWhere(tenant: TenantContext): Prisma.ApprovalInstanceWhereInput {
    const allowedStores = resolveAllowedStoreIds(tenant);
    if (allowedStores === null) return {};
    const storeFilter: Prisma.ApprovalInstanceWhereInput =
      allowedStores.length === 1 ? { storeId: allowedStores[0] } : { storeId: { in: allowedStores } };
    if (isUnrestrictedScope(tenant)) return storeFilter;
    if (tenant.dataRange === 'SELF' || tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      return { ...storeFilter, applicantMemberId: tenant.memberId };
    }
    return storeFilter;
  }

  private async assertApprovalInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    approval: {
      storeId: string | null;
      applicantMemberId: string;
      bizEntityType: string;
      bizEntityId: string;
    },
  ): Promise<void> {
    if (!isStoreIdInTenantScope(tenant, approval.storeId)) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Approval instance not found');
    }
    if (isUnrestrictedScope(tenant)) return;
    if (tenant.dataRange === 'SELF' || tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      if (approval.applicantMemberId === tenant.memberId) return;
      let isRelated = false;
      if (approval.bizEntityType === 'ContractTreaty') {
        const c = await tx.contractTreaty.findFirst({
          where: {
            id: approval.bizEntityId,
            OR: [
              { salesmanMemberId: tenant.memberId },
              { helperMemberId: tenant.memberId },
              { housekeeperMemberId: tenant.memberId },
              { creatorMemberId: tenant.memberId },
            ],
          },
          select: { id: true },
        });
        isRelated = Boolean(c);
      } else if (approval.bizEntityType === 'Room') {
        const roomOr: Prisma.RoomWhereInput[] = [
          { salesmanMemberId: tenant.memberId },
          { helperMemberId: tenant.memberId },
          { butlerMemberId: tenant.memberId },
          { creatorMemberId: tenant.memberId },
          ...(tenant.dataRange === 'SELF' ? [] : [{ roomButlerMemberId: tenant.memberId }]),
        ];
        const r = await tx.room.findFirst({
          where: {
            id: approval.bizEntityId,
            OR: roomOr,
          },
          select: { id: true },
        });
        isRelated = Boolean(r);
      } else if (approval.bizEntityType === 'ReserveHousing') {
        const rh = await tx.reserveHousing.findFirst({
          where: {
            id: approval.bizEntityId,
            OR: [{ salesmanMemberId: tenant.memberId }, { followerMemberId: tenant.memberId }],
          },
          select: { id: true },
        });
        isRelated = Boolean(rh);
      } else if (approval.bizEntityType === 'RepairWorkOrder') {
        const wo = await tx.repairWorkOrder.findFirst({
          where: {
            id: approval.bizEntityId,
            OR: [
              { butlerMemberId: tenant.memberId },
              { assigneeMemberId: tenant.memberId },
              { dispatcherMemberId: tenant.memberId },
            ],
          },
          select: { id: true },
        });
        isRelated = Boolean(wo);
      }
      if (!isRelated) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Approval instance not found');
      }
    }
  }

  async listApprovals(
    tenant: TenantContext,
    filters: { bizScene?: string; auditStatus?: string },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildApprovalScopeWhere(tenant);
      const where: Prisma.ApprovalInstanceWhereInput = {
        ...scopeWhere,
        ...(filters.bizScene ? { bizScene: filters.bizScene as Prisma.EnumApprovalBizSceneFilter } : {}),
        ...(filters.auditStatus ? { auditStatus: filters.auditStatus as Prisma.EnumApprovalStatusFilter } : {}),
      };
      const [items, total] = await Promise.all([
        tx.approvalInstance.findMany({
          where,
          orderBy: { submittedAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.approvalInstance.count({ where }),
      ]);
      const visibleCheckoutContractIds = await this.loadVisibleCheckoutContractIds(tx, tenant, items);

      return {
        items: items.map((a) => ({
          id: a.id,
          approvalNo: a.approvalNo,
          bizScene: a.bizScene,
          bizEntityType: a.bizEntityType,
          bizEntityId: a.bizEntityId,
          requiredAuthCode: a.requiredAuthCode,
          auditStatus: a.auditStatus,
          currentStepNo: a.currentStepNo,
          payloadSnapshot: this.projectApprovalPayloadSnapshot(
            tenant, a.bizScene, a.payloadSnapshot, tenant.isSuperManager || visibleCheckoutContractIds.has(a.bizEntityId),
          ),
          submittedAt: a.submittedAt.toISOString(),
          version: a.version,
        })),
        total,
      };
    });
  }

  async getApprovalSceneCounts(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildApprovalScopeWhere(tenant);
      const grouped = await tx.approvalInstance.groupBy({
        by: ['bizScene'],
        where: { ...scopeWhere, auditStatus: { in: ['PENDING', 'IN_REVIEW'] } },
        _count: { _all: true },
      });
      const counts: Record<string, number> = {};
      for (const row of grouped) {
        counts[row.bizScene] = row._count._all;
      }
      return counts;
    });
  }

  async getApprovalDetail(tenant: TenantContext, approvalId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const a = await tx.approvalInstance.findUnique({
        where: { id: approvalId },
        include: { steps: { orderBy: { stepNo: 'asc' }, include: { actor: { select: { displayName: true } } } } },
      });
      if (!a) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Approval instance not found');
      }
      await this.assertApprovalInScope(tx, tenant, a);
      const visibleCheckoutContractIds = await this.loadVisibleCheckoutContractIds(tx, tenant, [a]);
      return {
        id: a.id,
        approvalNo: a.approvalNo,
        bizScene: a.bizScene,
        bizEntityType: a.bizEntityType,
        bizEntityId: a.bizEntityId,
        requiredAuthCode: a.requiredAuthCode,
        auditStatus: a.auditStatus,
        currentStepNo: a.currentStepNo,
        payloadSnapshot: this.projectApprovalPayloadSnapshot(
          tenant, a.bizScene, a.payloadSnapshot, tenant.isSuperManager || visibleCheckoutContractIds.has(a.bizEntityId),
        ),
        submittedAt: a.submittedAt.toISOString(),
        decidedAt: a.decidedAt?.toISOString() ?? null,
        version: a.version,
        steps: a.steps.map((s) => ({
          id: s.id,
          stepNo: s.stepNo,
          actorName: s.actor.displayName,
          decision: s.decision,
          comment: s.comment,
          decidedAt: s.decidedAt.toISOString(),
        })),
      };
    });
  }

  async decideApproval(
    tenant: TenantContext,
    approvalId: string,
    input: { decision: 'APPROVE' | 'REJECT' | 'RETURN_FOR_REVISION' | 'TRANSFER'; comment?: string | null; version: number },
  ) {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const a = await tx.approvalInstance.findUnique({ where: { id: approvalId } });
      if (!a) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Approval instance not found');
      }
      await this.assertApprovalInScope(tx, tenant, a);
      const financeOrder = a.bizEntityType === 'RepairWorkOrder' && a.bizScene === 'REPAIR_CREDIT_POST'
        ? await lockWorkOrderForFinance(tx, a.bizEntityId, {})
        : null;
      if (a.bizEntityType === 'RepairWorkOrder' && a.bizScene === 'REPAIR_PRE_AUDIT') {
        await tx.$queryRaw`SELECT id FROM repair_work_orders WHERE id = ${a.bizEntityId}::uuid FOR UPDATE`;
      }
      if (financeOrder) await this.assertApprovalInScope(tx, tenant, a);
      if (a.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Approval version mismatch');
      }
      if (a.auditStatus !== 'PENDING' && a.auditStatus !== 'IN_REVIEW') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          `Approval already in finalized status ${a.auditStatus}`,
        );
      }

      const nextStatus =
        input.decision === 'APPROVE' ? 'APPROVED' : input.decision === 'REJECT' || input.decision === 'RETURN_FOR_REVISION' ? 'REJECTED' : 'IN_REVIEW';

      // 删除工单也会取消其审批。两个入口均先锁工单，再写审批。
      if (a.bizEntityType === 'RepairWorkOrder') {
        await tx.$executeRaw`SELECT id FROM repair_work_orders WHERE id = ${a.bizEntityId}::uuid FOR NO KEY UPDATE`;
      }
      const updated = await tx.approvalInstance.updateMany({
        where: { id: a.id, version: input.version, auditStatus: { in: ['PENDING', 'IN_REVIEW'] } },
        data: {
          auditStatus: nextStatus,
          currentStepNo: { increment: 1 },
          ...(nextStatus === 'APPROVED' || nextStatus === 'REJECTED' ? { decidedAt: new Date() } : {}),
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Approval version mismatch');
      }

      await tx.approvalStepRecord.create({
        data: {
          companyId: tenant.companyId,
          approvalId: a.id,
          stepNo: a.currentStepNo,
          actorMemberId: tenant.memberId,
          decision: input.decision,
          comment: input.comment ?? null,
        },
      });

      // Propagate outcome cleanly across all 13 QFT approval scenes
      const snap = (a.payloadSnapshot || {}) as Record<string, unknown>;
      if (a.bizEntityType === 'ContractTreaty') {
        const isSignAudit = ['TENANT_BEFORE_SIGN', 'LANDLORD_BEFORE_SIGN', 'TENANT_AFTER_SIGN', 'LANDLORD_AFTER_SIGN']
          .includes(a.bizScene);
        if (isSignAudit && nextStatus !== 'IN_REVIEW' && await tx.contractTreaty.count({
          where: { id: a.bizEntityId, lifecycleVersion: NEW_CONTRACT_LIFECYCLE_VERSION, contractStatus: 'CHECKING_OUT' },
        })) {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '请先完成退房审批');
        }
        if (a.bizScene === 'TENANT_BEFORE_SIGN' || a.bizScene === 'LANDLORD_BEFORE_SIGN') {
          await tx.contractTreaty.updateMany({
            where: {
              id: a.bizEntityId,
              OR: [
                { lifecycleVersion: { not: NEW_CONTRACT_LIFECYCLE_VERSION } },
                ...(nextStatus === 'IN_REVIEW' ? [] : [{
                  contractStatus: 'PENDING_BEFORE_AUDIT' as const, deletedAt: null,
                }]),
              ],
            },
            data:
              nextStatus === 'APPROVED'
                ? { beforeAuditStatus: 'APPROVED', contractStatus: 'TO_BE_SIGNED', version: { increment: 1 } }
                : { beforeAuditStatus: 'REJECTED', contractStatus: 'DRAFT', version: { increment: 1 } },
          });
        } else if (a.bizScene === 'TENANT_AFTER_SIGN' || a.bizScene === 'LANDLORD_AFTER_SIGN') {
          await tx.contractTreaty.updateMany({
            where: {
              id: a.bizEntityId,
              OR: [
                { lifecycleVersion: { not: NEW_CONTRACT_LIFECYCLE_VERSION } },
                ...(nextStatus === 'IN_REVIEW' ? [] : [{
                  contractStatus: 'PENDING_AFTER_AUDIT' as const, deletedAt: null,
                }]),
              ],
            },
            data:
              nextStatus === 'APPROVED'
                ? { afterAuditStatus: 'APPROVED', contractStatus: 'ACTIVE', isFrozen: false, version: { increment: 1 } }
                : { afterAuditStatus: 'REJECTED', contractStatus: 'RECTIFYING', isFrozen: true, version: { increment: 1 } },
          });
        } else if (a.bizScene === 'TENANT_CHECKOUT' || a.bizScene === 'LANDLORD_CHECKOUT') {
          const c = await tx.contractTreaty.findFirst({ where: { id: a.bizEntityId, deletedAt: null } });
          const isCurrentCheckout = c && (
            c.lifecycleVersion !== NEW_CONTRACT_LIFECYCLE_VERSION || c.contractStatus === 'CHECKING_OUT'
          );
          if (isCurrentCheckout && nextStatus === 'APPROVED') {
            const frozen = snap.tenantV2Settlement as FinalizeCheckoutParams['frozenTenantV2Settlement'] | undefined;
            const preview = snap.preview as { unpaidBillsTotal?: unknown } | undefined;
            const legacyTenant = c.rentType === 'TENANT_RECEIVABLE' && c.lifecycleVersion !== NEW_CONTRACT_LIFECYCLE_VERSION;
            await finalizeCheckoutInTx(tx, tenant.companyId, tenant.memberId, tenant.requestId, {
              contractId: a.bizEntityId,
              actualCheckoutDate: String(snap.actualCheckoutDate || new Date().toISOString().slice(0, 10)),
              checkoutTypeCode: String(snap.checkoutTypeCode || 'normal_expire'),
              adjustments: Array.isArray(snap.adjustments) ? (snap.adjustments as CheckoutAdjustmentItem[]) : [],
              refundAccountName: snap.refundAccountName ? String(snap.refundAccountName) : null,
              refundBankName: snap.refundBankName ? String(snap.refundBankName) : null,
              refundAccountEncrypted: snap.refundAccountEncrypted ? String(snap.refundAccountEncrypted) : null,
              refundAccountMasked: snap.refundAccountMasked ? String(snap.refundAccountMasked) : null,
              checkoutNature:
                snap.checkoutNature === 'NORMAL' || snap.checkoutNature === 'BREACH' || snap.checkoutNature === 'NO_DEAL'
                  ? snap.checkoutNature
                  : undefined,
              penaltyAmount: snap.penaltyAmount != null ? String(snap.penaltyAmount) : undefined,
              prepaidElectricity:
                snap.prepaidElectricity && typeof snap.prepaidElectricity === 'object'
                  ? (snap.prepaidElectricity as { quantity: string; unitPrice: string })
                  : undefined,
              energyDeductTotal: snap.energyDeductTotal != null ? String(snap.energyDeductTotal) : undefined,
              settlementRefundLines: Array.isArray(snap.settlementRefundLines)
                ? (snap.settlementRefundLines as FinalizeCheckoutParams['settlementRefundLines'])
                : undefined,
              settlementDeductLines: Array.isArray(snap.settlementDeductLines)
                ? (snap.settlementDeductLines as FinalizeCheckoutParams['settlementDeductLines'])
                : undefined,
              checkoutRemark: snap.checkoutRemark != null ? String(snap.checkoutRemark) : undefined,
              frozenTenantV2Settlement: frozen,
              frozenTenantV2RefundBaseline: typeof snap.tenantV2RefundBaseline === 'string' ? snap.tenantV2RefundBaseline : undefined,
              frozenDebtTransferHash: typeof snap.debtTransferHash === 'string' ? snap.debtTransferHash : undefined,
              frozenUnpaidBillsTotal: typeof preview?.unpaidBillsTotal === 'string' ? preview.unpaidBillsTotal : undefined,
              ...(legacyTenant ? {
                frozenLegacyTenantBillLineKeys: typeof snap.legacyTenantBillLineKeys === 'string' ? snap.legacyTenantBillLineKeys : null,
              } : {}),
            });
          } else if (isCurrentCheckout && nextStatus === 'REJECTED') {
            const previousStatus = ContractStatusSchema.safeParse(snap.previousContractStatus);
            const restoredStatus = previousStatus.success ? previousStatus.data : 'ACTIVE';
            await tx.contractTreaty.updateMany({
              where: { id: c.id, version: c.version },
              data: { contractStatus: restoredStatus, version: { increment: 1 } },
            });
            if (c.roomId) {
              await tx.room.updateMany({
                where: { id: c.roomId, OR: [{ activeContractId: c.id }, { activeContractId: null }] },
                data: { treatCheckOut: false, version: { increment: 1 } },
              });
            }
          }
        }
      } else if (a.bizEntityType === 'ReserveHousing' && a.bizScene === 'RESERVE_HOUSING') {
        if (nextStatus === 'APPROVED' || nextStatus === 'REJECTED') {
          await tx.reserveHousing.updateMany({
            where: { id: a.bizEntityId },
            data: { auditStatus: nextStatus === 'APPROVED' ? 'APPROVED' : 'REJECTED' },
          });
        }
      } else if (a.bizEntityType === 'Room' && a.bizScene === 'EARNEST_REGISTER' && nextStatus === 'REJECTED') {
        await lockRoomForUpdate(tx, a.bizEntityId);
        const boundBillId = snap.earnestBillId ? String(snap.earnestBillId) : '';
        let canReleaseRoom = false;
        if (boundBillId) {
          const boundBill = await tx.financeBill.findFirst({
            where: {
              id: boundBillId,
              roomId: a.bizEntityId,
              deletedAt: null,
              sourceType: 'DEPOSIT_EARNEST',
              tradeDirection: 'RECEIVABLE',
            },
            select: { id: true, billStatus: true },
          });
          if (boundBill && boundBill.billStatus !== 'CANCELLED') {
            // 驳回登记只能撤销尚未被抵扣的定金；已抵扣给首期租金的部分不得随驳回再退掉，
            // 因此继续保留这笔应收和房间占用，等合同侧处理后再走正式退款。
            const usedAmount = await getEarnestUsedAmountInTx(tx, a.bizEntityId, boundBill.id);
            if (usedAmount.greaterThan(0)) {
              canReleaseRoom = false;
            } else {
              const activeBills = await findActiveEarnestReceivableBillsInTx(tx, a.bizEntityId);
              canReleaseRoom = activeBills.length === 1 && activeBills[0].id === boundBill.id;
              await tx.financeBill.update({
                where: { id: boundBill.id },
                data: { billStatus: 'CANCELLED', isInvalid: true, version: { increment: 1 } },
              });
            }
          }
        } else {
          // 旧审批没有绑定账单身份：只有房间确实没有有效定金时才释放，避免误放后来重订的房间。
          const activeBills = await findActiveEarnestReceivableBillsInTx(tx, a.bizEntityId);
          canReleaseRoom = activeBills.length === 0;
        }
        if (canReleaseRoom) {
          await tx.room.updateMany({
            where: { id: a.bizEntityId, leaseState: 'RESERVED', activeContractId: null },
            data: { leaseState: 'VACANT', version: { increment: 1 } },
          });
        }
      } else if (a.bizScene === 'EARNEST_REFUND' && nextStatus === 'APPROVED') {
        await lockRoomForUpdate(tx, a.bizEntityId);
        const room = await tx.room.findFirst({
          where: { id: a.bizEntityId, deletedAt: null },
          include: { housing: { include: { community: true } } },
        });
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
        }
        const boundEarnestBillId = snap.earnestBillId ? String(snap.earnestBillId) : '';
        if (!boundEarnestBillId) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            '退款申请缺少所绑定的定金应收，请重新发起退定金',
          );
        }
        if (room.leaseState !== 'RESERVED') {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '房间已不处于已定状态，退定金申请已失效，请重新发起',
          );
        }
        // 审批时必须作废申请所绑定的那一笔；若房间已重新预订，当前定金已换成另一笔，审批失效。
        const currentEarnest = await resolveCurrentEarnestReceivableInTx(tx, room.id);
        if (!currentEarnest || currentEarnest.id !== boundEarnestBillId) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            '申请绑定的定金已不是房间当前定金（房间可能已重新预订），本次退定金审批已失效',
          );
        }
        const refundAmt = String(snap.refundAmount || '0.00');
        // 审批通过前重新按真实数据核对可退额：提交后若定金已被签约抵扣，旧申请的金额不能照样付。
        const refundable = await assertEarnestRefundWithinRefundableInTx(tx, room.id, currentEarnest, refundAmt);
        const subj =
          (await tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'earnest' } })) ??
          (await tx.feeSubject.findFirst({ where: { groupCode: '121' } }));
        if (subj && toDecimal(refundAmt).greaterThan(0)) {
          const addrSnapshot = String(snap.address || `${room.housing.community.communityName} ${room.housing.doorNumber} ${room.roomNumber}`);
          const bill = await tx.financeBill.create({
            data: {
              companyId: tenant.companyId,
              billCode: `ZD-TD-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`,
              storeId: room.storeId,
              housingId: room.housingId,
              roomId: room.id,
              sourceType: 'DEPOSIT_EARNEST',
              tradeDirection: 'PAYABLE',
              counterpartyType: 'TENANT',
              counterpartyName: String(snap.refundAccountName || '定金退还租客'),
              propertyAddressSnapshot: addrSnapshot,
              houseCodeSnapshot: room.houseCode,
              billTerm: '退还定金结算单',
              tradeDate: new Date(),
              receivableAmount: refundAmt,
              realAmount: '0.00',
              debtAmount: refundAmt,
              billStatus: 'PENDING',
              salesmanMemberId: tenant.memberId,
            },
          });
          await tx.financeBillItem.create({
            data: {
              companyId: tenant.companyId,
              billId: bill.id,
              billItemCode: `ZDMX-TD-${randomUUID().slice(0, 6).toUpperCase()}`,
              feeSubjectId: subj.id,
              level1Code: subj.groupCode,
              level2Code: subj.subjectCode,
              tradeDirection: 'PAYABLE',
              itemTradeDate: new Date(),
              amount: refundAmt,
              costBearingParty: 'COMPANY',
              remark: `审批通过退定金：${String(snap.reason || '')}`,
            },
          });
        }
        await applyEarnestRefundAccountingInTx(tx, room.id, currentEarnest, refundable, refundAmt);
      } else if (a.bizScene === 'DELIVERY_ORDER' && nextStatus === 'APPROVED') {
        const assetIds = snap.assetIds;
        if (!Array.isArray(assetIds) || !assetIds.length || !assetIds.every((id): id is string => typeof id === 'string')) {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, '缺少提交时的交割清单，请重新提交审批');
        }
        await lockRoomDeliveryAssets(tx, tenant.companyId, a.bizEntityId);
        const verified = await tx.roomDeliveryAsset.updateMany({
          where: { roomId: a.bizEntityId, id: { in: assetIds } },
          data: { isVerified: true },
        });
        if (verified.count !== assetIds.length) {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, '交割清单已被替换，请核对当前清单');
        }
      } else if (a.bizScene === 'COUPON_GRANT' && nextStatus === 'APPROVED') {
        const billId = snap.billId ? String(snap.billId) : null;
        const snapRoomId = snap.roomId ? String(snap.roomId) : null;
        if (billId) {
          await lockBillBalance(tx, billId);
          const bill = await tx.financeBill.findFirst({
            where: { id: billId, AND: [buildFinanceBillScopeWhere(tenant)] },
            include: {
              items: {
                orderBy: { createdAt: 'asc' },
                include: { feeSubject: { select: { subjectCode: true } } },
              },
            },
          });
          if (!bill) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '目标账单已不在当前门店范围或已删除，无法抵扣代金券',
            );
          }
          if (!bill.roomId || (snapRoomId && bill.roomId !== snapRoomId)) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '目标账单已不再属于发券房间，无法抵扣代金券',
            );
          }
          if (bill.billStatus === 'SETTLED' || bill.billStatus === 'CANCELLED') {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '目标账单已结清或作废，无法抵扣代金券',
            );
          }
          if (bill.tradeDirection !== 'RECEIVABLE' || bill.billTerm === '押金') {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '目标账单不是可抵扣的租金应收账单',
            );
          }
          await lockRoomForUpdate(tx, bill.roomId);
          const room = await tx.room.findFirst({
            where: { id: bill.roomId, deletedAt: null },
            select: { activeContractId: true },
          });
          if (!bill.contractId || room?.activeContractId !== bill.contractId ||
              (snap.contractId && snap.contractId !== bill.contractId)) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '目标账单已不属于房间当前租客合同，无法抵扣代金券',
            );
          }
          const contract = await tx.contractTreaty.findUnique({
            where: { id: bill.contractId },
            select: contractAuditSelect,
          });
          if (contract?.contractStatus === 'CHECKING_OUT') {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '该合同有待审批的退房，退房处理完成前不能抵扣代金券',
            );
          }
          assertContractAllowsFinance(
            contract,
            bill.items.map((item) => item.feeSubject.subjectCode),
          );
          const debtDec = toDecimal(bill.debtAmount);
          const couponDec = toDecimal(String(snap.amount || '0.00'));
          const rentBalance = getCouponRentBalance(bill);
          const billLimit = couponDec.lt(debtDec) ? couponDec : debtDec;
          const applied = rentBalance.debt.lt(billLimit) ? rentBalance.debt : billLimit;
          if (applied.lte(0)) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '目标账单没有可抵扣的剩余租金待收额，无法抵扣代金券',
            );
          }
          const nextRecv = toDecimal(bill.receivableAmount).minus(applied);
          const nextDebt = debtDec.minus(applied);
          // 明细以抵扣后净额记账时，同步下调原额；以抵扣前原额记账时，只累计券额。
          let remainingReduction = applied;
          for (const { item, debt } of rentBalance.items) {
            if (remainingReduction.lte(0)) break;
            if (debt.lte(0)) continue;
            const reduction = remainingReduction.lt(debt) ? remainingReduction : debt;
            await tx.financeBillItem.update({
              where: { id: item.id },
              data: {
                couponMoney: addMoney(item.couponMoney, reduction),
                ...(rentBalance.amountsAlreadyNet ? { amount: toMoneyStr(toDecimal(item.amount).minus(reduction)) } : {}),
              },
            });
            remainingReduction = remainingReduction.minus(reduction);
          }
          await updateBillBalance(tx, bill, {
            receivableAmount: toMoneyStr(nextRecv.isNegative() ? 0 : nextRecv),
            debtAmount: toMoneyStr(nextDebt.isNegative() ? 0 : nextDebt),
            billStatus: nextDebt.lte(0) ? 'SETTLED' : bill.billStatus,
          });
        }
      } else if (a.bizScene === 'REPAIR_PRE_AUDIT' && a.bizEntityType === 'RepairWorkOrder') {
        // 前审快照保存登记时的类型和描述；审批前按当前工单复核，防止按旧内容放行已改写的工单。
        const currentOrder = await tx.repairWorkOrder.findFirst({
          where: { id: a.bizEntityId, deletedAt: null },
          select: { kind: true, description: true },
        });
        if (!currentOrder) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Work order not found');
        }
        if (nextStatus === 'APPROVED' || nextStatus === 'REJECTED') {
          if (!preAuditMatchesOrder(a.payloadSnapshot, currentOrder)) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '工单类型或描述已修改，原前审决定已失效，请重新发起前审',
            );
          }
        }
        // 只回写仍处于待前审、且没有账单的工单；已入账的工单不得被审批倒退状态。
        if ((nextStatus === 'APPROVED' || nextStatus === 'REJECTED') && !a.storeId) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '审批实例缺少门店，前置审核决定已回滚',
          );
        }
        const pendingWritebackWhere: Prisma.RepairWorkOrderWhereInput = {
          id: a.bizEntityId,
          // 房源转店会把工单迁到新店，但审批实例留在原店；门店不一致时不得回写。
          ...(a.storeId ? { storeId: a.storeId } : {}),
          orderStatus: 'PRE_AUDIT_PENDING',
          preAuditStatus: 'PENDING',
          creditPostStatus: { not: 'POSTED' },
          financeBillId: null,
        };
        const writeback = await tx.repairWorkOrder.updateMany({
          where: pendingWritebackWhere,
          data:
            nextStatus === 'APPROVED'
              ? { preAuditStatus: 'APPROVED', orderStatus: 'SUBMITTED', version: { increment: 1 } }
              : nextStatus === 'REJECTED'
                ? {
                    preAuditStatus: 'REJECTED',
                    orderStatus: 'CANCELLED',
                    creditPostApprovalId: null,
                    version: { increment: 1 },
                  }
                : {},
        });
        if ((nextStatus === 'APPROVED' || nextStatus === 'REJECTED') && writeback.count === 0) {
          // 工单已取消/已入账/已流转/已转店时不能让审批结果与工单状态相反，整个决定回滚。
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '工单当前状态或门店已变化，前置审核决定已回滚',
          );
        }
        if (nextStatus === 'REJECTED') {
          // 驳回前审会把工单终结为 CANCELLED，必须同时收结残留入账实例，
          // 并把 PENDING_POST 清为 WAIVED；否则队列里会留下永远无法决定的实例。
          await tx.repairWorkOrder.updateMany({
            where: { id: a.bizEntityId, creditPostStatus: 'PENDING_POST' },
            data: { creditPostStatus: 'WAIVED', creditPostApprovalId: null },
          });
          await tx.approvalInstance.updateMany({
            where: {
              bizScene: 'REPAIR_CREDIT_POST',
              bizEntityType: 'RepairWorkOrder',
              bizEntityId: a.bizEntityId,
              auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
            },
            data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
          });
        }
      } else if (a.bizScene === 'REPAIR_CREDIT_POST' && a.bizEntityType === 'RepairWorkOrder') {
        const order = financeOrder;
        if (!order) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Work order not found');
        }
        // 审批实例与工单必须同店：兼容升级前已错位的数据，错位时整笔回滚，
        // 避免旧店审批人决定已换到新店的工单。
        if (!a.storeId || order.storeId !== a.storeId) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '工单门店与审批实例门店不一致，本次审批已回滚',
          );
        }

        const currentAddress = `${order.room.housing.community.communityName} ${order.room.housing.doorNumber} ${order.room.roomNumber}`;
        const currentBillAmount = workOrderBillAmount(order);
        const currentDirection = workOrderBillDirection(order.responsibility);
        // 申请后若责任方、费用、房间/门店或地址变化，快照金额与当前责任方会混进同一张账单；
        // 这里要求重新申请，整个决定回滚。
        const snapshotResponsibility = snap.responsibility ? String(snap.responsibility) : null;
        const snapshotBillAmount = snap.billAmount ? toMoneyStr(String(snap.billAmount)) : null;
        const snapshotCollectCost = snap.collectCost ? toMoneyStr(String(snap.collectCost)) : null;
        const snapshotPartsCost = snap.partsCost ? toMoneyStr(String(snap.partsCost)) : null;
        const snapshotDirection = snap.direction ? String(snap.direction) : null;
        const snapshotRoomId = snap.roomId ? String(snap.roomId) : null;
        const snapshotStoreId = snap.storeId ? String(snap.storeId) : null;
        const snapshotAddress = snap.address ? String(snap.address) : null;
        const snapshotOrderNo = snap.orderNo ? String(snap.orderNo) : null;
        const snapshotApprovalId = snap.creditPostApprovalId ? String(snap.creditPostApprovalId) : null;
        // 历史回填只会绑定核心快照齐全且与当前工单唯一匹配的实例。审批端同样不能把
        // 缺金额 / 责任方 / 方向 / 地址的旧快照按「唯一待批」放行，否则等于退回按时间猜测。
        if (!snapshotResponsibility || !snapshotDirection || !snapshotBillAmount || !snapshotAddress) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '入账申请快照缺少金额、责任方或地址，无法核对挂账身份，本次审批已回滚',
          );
        }
        // 快照里记录的申请实例必须就是本次审批实例；复制旧快照不能再冒用当前申请身份。
        if (snapshotApprovalId !== null && snapshotApprovalId !== a.id) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '入账申请身份与本次审批实例不一致，本次审批已回滚',
          );
        }
        if (
          snapshotResponsibility !== order.responsibility ||
          snapshotDirection !== currentDirection ||
          snapshotBillAmount !== currentBillAmount ||
          (snapshotCollectCost && snapshotCollectCost !== toMoneyStr(order.collectCost)) ||
          (snapshotPartsCost && snapshotPartsCost !== toMoneyStr(order.partsCost)) ||
          (snapshotRoomId && snapshotRoomId !== order.roomId) ||
          (snapshotStoreId && snapshotStoreId !== order.storeId) ||
          (snapshotOrderNo && snapshotOrderNo !== order.orderNo) ||
          snapshotAddress !== currentAddress
        ) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '入账申请后责任方、金额或房间已变化，请重新申请，本次审批已回滚',
          );
        }

        // “本次待批”必须由工单记录；旧数据没有记录时，只有存在唯一可处理实例才放行。
        const boundApprovalId = order.creditPostApprovalId ? String(order.creditPostApprovalId) : null;
        if (boundApprovalId) {
          if (boundApprovalId !== a.id) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '该入账审批实例已不是当前待批实例，审批已回滚',
            );
          }
        } else {
          const otherPending = await tx.approvalInstance.count({
            where: {
              bizScene: 'REPAIR_CREDIT_POST',
              bizEntityType: 'RepairWorkOrder',
              bizEntityId: a.bizEntityId,
              auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
              id: { not: a.id },
            },
          });
          if (otherPending > 0) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '无法唯一识别本次入账申请，本次审批已回滚',
            );
          }
        }

        // 当前工单必须仍处于本次待批、无账单、未取消、未待前审；否则整体回滚。
        const currentPendingWhere: Prisma.RepairWorkOrderWhereInput = {
          id: order.id,
          version: order.version,
          storeId: a.storeId,
          creditPostStatus: 'PENDING_POST',
          financeBillId: null,
          orderStatus: { notIn: ['CANCELLED', 'PRE_AUDIT_PENDING', 'POSTED_TO_FINANCE', 'CLOSED_ARCHIVED'] },
          preAuditStatus: { not: 'PENDING' },
          ...(boundApprovalId ? { creditPostApprovalId: a.id } : {}),
        };
        const canWriteback =
          order.creditPostStatus === 'PENDING_POST' &&
          order.financeBillId === null &&
          !['CANCELLED', 'PRE_AUDIT_PENDING', 'POSTED_TO_FINANCE', 'CLOSED_ARCHIVED'].includes(order.orderStatus) &&
          order.preAuditStatus !== 'PENDING';
        if (nextStatus === 'APPROVED') {
          if (!canWriteback) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '工单已取消、待前审、已有账单或已入账，本次入账审批已回滚',
            );
          }
          const subjectId = uuidSchema.safeParse(snap.feeSubjectId);
          const subj = subjectId.success
            ? await tx.feeSubject.findFirst({ where: { id: subjectId.data, isActive: true } })
            : null;
          if (!subj || typeof snap.tradeDate !== 'string' || !toDecimal(currentBillAmount).greaterThan(0)) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '入账申请缺少有效科目、账期或金额，请驳回后重新申请',
            );
          }
          const bill = await writeWorkOrderBill(tx, order, subj, snap.tradeDate, `工单审结入账 ${order.orderNo}`, tenant.memberId);
          const posted = await tx.repairWorkOrder.updateMany({
            where: currentPendingWhere,
            data: {
              creditPostStatus: 'POSTED',
              creditPostApprovalId: null,
              orderStatus: 'POSTED_TO_FINANCE',
              financeBillId: bill.id,
              confirmMemberId: tenant.memberId,
              version: { increment: 1 },
            },
          });
          if (posted.count === 0) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '工单状态已变化，本次入账审批已回滚',
            );
          }
        } else if (nextStatus === 'REJECTED') {
          const waived = await tx.repairWorkOrder.updateMany({
            where: currentPendingWhere,
            data: { creditPostStatus: 'WAIVED', creditPostApprovalId: null, version: { increment: 1 } },
          });
          if (waived.count === 0) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.STATE_TRANSITION_INVALID,
              '工单已取消、待前审或已入账，驳回结果已回滚，未改写入账状态',
            );
          }
        }
      }

      await appendOutboxEvent(tx, tenant.companyId, 'ApprovalInstance', a.id, 'approval.decided', {
        bizScene: a.bizScene,
        bizEntityId: a.bizEntityId,
        decision: input.decision,
      });
    });

    return this.getApprovalDetail(tenant, approvalId);
  }

  async getDictionaryTree(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const categories = await tx.sysDictionaryCategory.findMany({
        orderBy: { sortOrder: 'asc' },
        include: {
          items: { orderBy: [{ dictCode: 'asc' }, { sortOrder: 'asc' }] },
        },
      });
      return categories.map((cat) => ({
        categoryCode: cat.categoryCode,
        categoryName: cat.categoryName,
        items: cat.items.map((it) => ({
          id: it.id,
          dictCode: it.dictCode,
          itemKey: it.itemKey,
          itemLabel: it.itemLabel,
          sortOrder: it.sortOrder,
          isActive: it.isActive,
          isSystem: it.isSystem,
        })),
      }));
    });
  }

  async createDictionaryItem(
    companyId: string,
    dictCode: string,
    input: { itemKey: string; itemLabel: string; sortOrder: number },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const sibling = await tx.sysDictionaryItem.findFirst({ where: { dictCode } });
      const fallbackCat = sibling
        ? null
        : await tx.sysDictionaryCategory.findFirst({ where: { categoryCode: 'other' } });
      const categoryId = sibling?.categoryId ?? fallbackCat?.id;
      if (!categoryId) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `No dictionary category found for ${dictCode}`);
      }

      const created = await tx.sysDictionaryItem.create({
        data: {
          companyId,
          categoryId,
          dictCode,
          itemKey: input.itemKey,
          itemLabel: input.itemLabel,
          sortOrder: input.sortOrder,
          isSystem: false,
          isActive: true,
        },
      });
      return {
        id: created.id,
        dictCode: created.dictCode,
        itemKey: created.itemKey,
        itemLabel: created.itemLabel,
        sortOrder: created.sortOrder,
        isActive: created.isActive,
      };
    });
  }

  async updateDictionaryItem(
    companyId: string,
    dictCode: string,
    itemId: string,
    input: { itemLabel?: string; sortOrder?: number; isActive?: boolean },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const existing = await tx.sysDictionaryItem.findFirst({ where: { id: itemId, dictCode } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Dictionary item not found');
      }
      const updated = await tx.sysDictionaryItem.update({
        where: { id: itemId },
        data: {
          ...(input.itemLabel !== undefined ? { itemLabel: input.itemLabel } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
      return {
        id: updated.id,
        dictCode: updated.dictCode,
        itemKey: updated.itemKey,
        itemLabel: updated.itemLabel,
        sortOrder: updated.sortOrder,
        isActive: updated.isActive,
      };
    });
  }

  async listAuditAlerts(tenant: TenantContext, isAcknowledged?: boolean) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where: Prisma.AuditTodoAlertWhereInput = {
        ...(tenant.isSuperManager ? {} : { targetMemberId: tenant.memberId }),
        ...(isAcknowledged !== undefined ? { isAcknowledged } : {}),
      };
      const items = await tx.auditTodoAlert.findMany({
        where,
        orderBy: [{ isAcknowledged: 'asc' }, { createdAt: 'desc' }],
      });
      const titles = await loadFinanceBillAlertTitles(tx, tenant, items);
      return items.map((al) => ({
        id: al.id,
        alertType: al.alertType,
        severity: al.severity,
        entityType: al.entityType,
        entityId: al.entityId,
        summaryText: titles.get(al.id) ?? al.summaryText,
        amountInvolved: al.amountInvolved ? toMoneyStr(al.amountInvolved) : null,
        isAcknowledged: al.isAcknowledged,
        createdAt: al.createdAt.toISOString(),
      }));
    });
  }

  async acknowledgeAuditAlert(tenant: TenantContext, alertId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.auditTodoAlert.findUnique({ where: { id: alertId } });
      if (!existing || (existing.targetMemberId !== tenant.memberId && !isUnrestrictedScope(tenant))) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Audit alert not found');
      }
      const updated = await tx.auditTodoAlert.update({
        where: { id: alertId },
        data: {
          isAcknowledged: true,
          acknowledgedById: tenant.memberId,
          acknowledgedAt: new Date(),
        },
      });
      const titles = await loadFinanceBillAlertTitles(tx, tenant, [updated]);
      return {
        id: updated.id,
        alertType: updated.alertType,
        severity: updated.severity,
        entityType: updated.entityType,
        entityId: updated.entityId,
        summaryText: titles.get(updated.id) ?? updated.summaryText,
        amountInvolved: updated.amountInvolved ? toMoneyStr(updated.amountInvolved) : null,
        isAcknowledged: updated.isAcknowledged,
        createdAt: updated.createdAt.toISOString(),
      };
    });
  }

  async listSmsTemplates(companyId: string): Promise<SmsTemplateItem[]> {
    return this.prisma.withTenant(companyId, async (tx) => {
      const cfg = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId,
            scopeType: 'COMPANY',
            scopeId: companyId,
            ruleDomain: 'APPROVAL_WORKFLOW',
            ruleKey: 'sms_templates',
          },
        },
      });
      const stored = (cfg?.rulePayload as { templates?: SmsTemplateItem[] } | null)?.templates;
      return stored && stored.length > 0 ? stored : DEFAULT_SMS_TEMPLATES;
    });
  }

  async upsertSmsTemplate(
    tenant: TenantContext,
    templateCode: string,
    input: {
      modelName: string;
      moduleName: string;
      triggerMode: 'AUTO_EVENT' | 'MANUAL_BATCH' | 'SCHEDULED';
      content: string;
      isEnabled: boolean;
    },
  ) {
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可修改全公司短信模板配置',
      );
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const cfg = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'APPROVAL_WORKFLOW',
            ruleKey: 'sms_templates',
          },
        },
      });
      const current = ((cfg?.rulePayload as { templates?: SmsTemplateItem[] } | null)?.templates || DEFAULT_SMS_TEMPLATES).slice();
      const idx = current.findIndex((t) => t.templateCode === templateCode);
      const nextItem: SmsTemplateItem = { templateCode, ...input };
      if (idx >= 0) current[idx] = nextItem;
      else current.push(nextItem);

      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'APPROVAL_WORKFLOW',
            ruleKey: 'sms_templates',
          },
        },
        create: {
          companyId: tenant.companyId,
          scopeType: 'COMPANY',
          scopeId: tenant.companyId,
          ruleDomain: 'APPROVAL_WORKFLOW',
          ruleKey: 'sms_templates',
          rulePayload: { templates: current } as unknown as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
        update: {
          rulePayload: { templates: current } as unknown as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
      });
      return nextItem;
    });
  }

  async simulateSmsSend(
    tenant: TenantContext,
    input: { templateCode: string; recipientPhone: string; variables: Record<string, string> },
  ) {
    const templates = await this.listSmsTemplates(tenant.companyId);
    const tpl = templates.find((t) => t.templateCode === input.templateCode);
    if (!tpl) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, `SMS template ${input.templateCode} not found`);
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const comp = await tx.company.findUnique({ where: { id: tenant.companyId }, select: { companyName: true } });
      let rendered = tpl.content;
      for (const [k, v] of Object.entries({ companyName: comp?.companyName ?? '明擎示例公寓', ...input.variables })) {
        rendered = rendered.replaceAll(`{{${k}}}`, v);
      }

      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'SMS_COUNT' } },
      });
      if (ledger && ledger.usedAmount + ledger.reservedAmount + 1 <= ledger.totalPurchased) {
        await tx.tenantQuotaLedger.update({
          where: { id: ledger.id },
          data: { usedAmount: { increment: 1 }, version: { increment: 1 } },
        });
      }
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'SmsTemplate',
        entityId: tenant.companyId,
        actionCode: 'SMS_SIMULATED_SEND',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          templateCode: tpl.templateCode,
          recipientMasked: maskPhone(input.recipientPhone),
          renderedPreview: rendered,
        },
      });
      return {
        sent: true,
        templateCode: tpl.templateCode,
        recipientMasked: maskPhone(input.recipientPhone),
        renderedContent: rendered,
        sentAt: new Date().toISOString(),
      };
    });
  }

  async getWechatConfig(companyId: string): Promise<WechatPortalConfigDto> {
    return this.prisma.withTenant(companyId, async (tx) => {
      const cfg = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId,
            scopeType: 'COMPANY',
            scopeId: companyId,
            ruleDomain: 'WECHAT_CONFIG',
            ruleKey: 'wechat_portal_settings',
          },
        },
      });
      return {
        ...DEFAULT_WECHAT_CONFIG,
        ...((cfg?.rulePayload as Partial<WechatPortalConfigDto> | null) ?? {}),
      };
    });
  }

  async upsertWechatConfig(tenant: TenantContext, input: WechatPortalConfigDto): Promise<WechatPortalConfigDto> {
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可修改全公司官微配置',
      );
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'WECHAT_CONFIG',
            ruleKey: 'wechat_portal_settings',
          },
        },
        create: {
          companyId: tenant.companyId,
          scopeType: 'COMPANY',
          scopeId: tenant.companyId,
          ruleDomain: 'WECHAT_CONFIG',
          ruleKey: 'wechat_portal_settings',
          rulePayload: input as unknown as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
        update: {
          rulePayload: input as unknown as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'BusinessRuleConfig',
        entityId: tenant.companyId,
        actionCode: 'WECHAT_CONFIG_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: input as unknown as Prisma.InputJsonValue,
      });

      return input;
    });
  }
}
