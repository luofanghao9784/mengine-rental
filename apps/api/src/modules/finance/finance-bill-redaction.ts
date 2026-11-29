import type { CoreBizType } from '@mengine/contracts';
import {
  evaluateFieldPermissions,
  redactMoney,
  resolveBillAmountVisible,
  type FieldRedactionActor,
} from '@mengine/domain-rules';
import { Prisma } from '@mengine/database';
import type { TenantContext } from '../../common/tenant.context';
import { isFirstHostingPayableCycleBill } from '../property/hosting-bill-term';
import { loadCoreFieldAccessContext } from '../property/property-registration.service';

/**
 * 账单金额遮蔽的唯一判定形状。列表、明细视图、账单详情、汇总和导出都只认这一份。
 * 这里只解析「押金信号 / 托管首期 / 业务类型 / 本人匹配」，可见性本身交给 resolveBillAmountVisible。
 */
export type FinanceBillRedactionShape = {
  id: string;
  tradeDirection: string;
  sourceType?: string;
  billTerm?: string | null;
  salesmanMemberId?: string | null;
  butlerMemberId?: string | null;
  housing?: { businessType: string } | null;
  items?: Array<{
    level2Code?: string | null;
    remark?: string | null;
    couponMoney?: { toString(): string } | null;
    earnestMoney?: { toString(): string } | null;
    discountMoney?: { toString(): string } | null;
    feeSubject?: { subjectName?: string | null } | null;
  }>;
};

export function billSelfMatch(
  tenant: TenantContext,
  bill: { salesmanMemberId?: string | null; butlerMemberId?: string | null },
) {
  return {
    isSalesman: Boolean(bill.salesmanMemberId && bill.salesmanMemberId === tenant.memberId),
    isButler: Boolean(bill.butlerMemberId && bill.butlerMemberId === tenant.memberId),
  };
}

export function resolveBillBusinessType(bill: FinanceBillRedactionShape): CoreBizType {
  const raw = bill.housing?.businessType;
  if (raw === 'CENTRALIZED' || raw === 'WHOLE' || raw === 'JOINT') return raw;
  return 'WHOLE';
}

export function hasBillDepositSignal(bill: FinanceBillRedactionShape): boolean {
  if (bill.sourceType === 'DEPOSIT_EARNEST') return true;
  if (isFirstHostingPayableCycleBill(bill)) return true;
  if (typeof bill.billTerm === 'string' && bill.billTerm.startsWith('1/')) return true;
  return (
    Array.isArray(bill.items) &&
    bill.items.some(
      (it) =>
        it.level2Code === 'deposit' ||
        Boolean(it.level2Code && it.level2Code.toLowerCase().includes('deposit')) ||
        Boolean(it.feeSubject?.subjectName && it.feeSubject.subjectName.includes('押')) ||
        Boolean(it.remark && it.remark.includes('押')),
    )
  );
}

/**
 * 「汇总」视图口径在 #31 已审核，这里是它的唯一实现，所有账单金额出口都调用本函数。
 * 定金账单按租客押金口径判断；其余按交易方向、押金信号、托管首期和本人匹配判断。
 */
export function resolveFinanceBillAmountVisible(
  actor: FieldRedactionActor,
  tenant: TenantContext,
  bill: FinanceBillRedactionShape,
): boolean {
  const businessType = resolveBillBusinessType(bill);
  if (bill.sourceType === 'DEPOSIT_EARNEST') {
    return resolveBillAmountVisible(actor, {
      tradeDirection: 'RECEIVABLE',
      hasDepositSignal: true,
      isFirstHostingPayableCycle: false,
      businessType,
      selfMatch: billSelfMatch(tenant, bill),
    });
  }
  return resolveBillAmountVisible(actor, {
    tradeDirection: bill.tradeDirection === 'PAYABLE' ? 'PAYABLE' : 'RECEIVABLE',
    hasDepositSignal: hasBillDepositSignal(bill),
    isFirstHostingPayableCycle: isFirstHostingPayableCycleBill(bill),
    businessType,
    selfMatch: billSelfMatch(tenant, bill),
  });
}

/** 单个金额出口的唯一写法：不可见一律字符串占位，可见且为空时按 0.00 处理。 */
export function redactBillAmount(value: string, amountVisible: boolean): string {
  return redactMoney(value, amountVisible) ?? redactMoney('0', amountVisible)!;
}

/** 账单行上的四个金额字段统一按同一判定遮蔽。 */
export function redactBillAmounts<
  T extends {
    receivableAmount: string;
    realAmount: string;
    debtAmount: string;
    lateFeeAmount: string;
  },
>(bill: T, amountVisible: boolean): T {
  return {
    ...bill,
    receivableAmount: redactBillAmount(bill.receivableAmount, amountVisible),
    realAmount: redactBillAmount(bill.realAmount, amountVisible),
    debtAmount: redactBillAmount(bill.debtAmount, amountVisible),
    lateFeeAmount: redactBillAmount(bill.lateFeeAmount, amountVisible),
  };
}

/** 构造字段遮蔽 actor。以前在 service 里重复了五份，现在统一从这里取。 */
export async function loadFinanceRedactionActor(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
): Promise<FieldRedactionActor> {
  const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
  return {
    isSuperManager: tenant.isSuperManager,
    fieldFlags: evaluateFieldPermissions(tenant),
    companyCoreConfig: coreCtx.companyCoreConfig,
    positionCorePerms: coreCtx.positionCorePerms,
  };
}

