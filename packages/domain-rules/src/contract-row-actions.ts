import { contractAllowedActions, NEW_CONTRACT_LIFECYCLE_VERSION } from './contract-lifecycle';

export interface ContractRowActionInput {
  lifecycleVersion: number;
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
  contractStatus: string;
  /** deriveContractDisplay 的显示态。旧数据忽略它，仍按库内状态走原操作门。 */
  displayStatus: string;
  signStatus?: string;
  isRenewed?: boolean;
  isFrozen?: boolean;
  signedAt?: Date | null;
  beforeAuditStatus?: string;
  afterAuditStatus?: string;
  now?: Date;
}

export interface ContractRowActionDecision {
  sign: boolean;
  view: boolean;
  checkout: boolean;
  exchange: boolean;
  renew: boolean;
  upload: boolean;
  remove: boolean;
  /**
   * 将搬入 / 将到期 / 已到期 / 已被续约 / 房源已删除的行操作未采集。
   * 待与全房通核对。为真时界面要标出「待采集」。
   */
  pendingCollection: boolean;
}

const CLOSED: ContractRowActionDecision = {
  sign: false,
  view: false,
  checkout: false,
  exchange: false,
  renew: false,
  upload: false,
  remove: false,
  pendingCollection: false,
};

/**
 * 列表行操作门。权限码不在这里判断。
 * lifecycleVersion = 1 保持原页面规则：待签字只有签字和查看，不开放退房 / 换房 / 续约。
 * lifecycleVersion = 2 的退房 / 换房 / 续约必须同时通过显示态和 contractAllowedActions，避免点了必然 409。
 */
export function resolveContractRowActions(input: ContractRowActionInput): ContractRowActionDecision {
  const tenant = input.rentType === 'TENANT_RECEIVABLE';
  if (input.lifecycleVersion !== NEW_CONTRACT_LIFECYCLE_VERSION) {
    const active = input.contractStatus === 'ACTIVE';
    return {
      sign: input.contractStatus === 'TO_BE_SIGNED',
      view: true,
      checkout: active || input.contractStatus === 'PENDING_AFTER_AUDIT',
      exchange: active && tenant,
      renew: active,
      upload: false,
      remove: false,
      pendingCollection: false,
    };
  }

  const allowed = contractAllowedActions(
    {
      lifecycleVersion: input.lifecycleVersion,
      contractStatus: input.contractStatus,
      signStatus: input.signStatus ?? 'PENDING_SIGN',
      rentType: input.rentType,
      isRenewed: input.isRenewed ?? false,
      isFrozen: input.isFrozen ?? false,
      signedAt: input.signedAt ?? null,
      beforeAuditStatus: input.beforeAuditStatus ?? 'NOT_REQUIRED',
      afterAuditStatus: input.afterAuditStatus ?? 'NOT_REQUIRED',
    },
    input.now ?? new Date(),
  );
  const shown = displayAllows(input.displayStatus, tenant);
  const base: ContractRowActionDecision = {
    ...CLOSED,
    sign: input.displayStatus === '待签字' && input.contractStatus === 'TO_BE_SIGNED',
    view: input.displayStatus !== '待签字' && input.displayStatus !== '已退房',
    checkout: shown.checkout && allowed.checkout,
    exchange: shown.exchange && allowed.exchange,
    renew: shown.renew && allowed.renew,
    upload: input.displayStatus === '已退房',
    remove: input.displayStatus === '已退房',
    pendingCollection: shown.pendingCollection || input.displayStatus === '已被续约' || input.displayStatus === '房源已删除',
  };
  if (input.displayStatus !== '待签字' && input.displayStatus !== '在租中' && input.displayStatus !== '合约中' && input.displayStatus !== '将搬入' && input.displayStatus !== '将到期' && input.displayStatus !== '已到期' && input.displayStatus !== '已被续约' && input.displayStatus !== '房源已删除' && input.displayStatus !== '已退房') {
    return { ...base, view: true, pendingCollection: true, checkout: false, exchange: false, renew: false, upload: false, remove: false, sign: false };
  }
  return base;
}

/** 显示态是否打算露出退换续。接口门在调用处再取交集。将搬入 / 将到期 / 已到期的操作未采集，先与在租中相同。 */
function displayAllows(displayStatus: string, tenant: boolean): { checkout: boolean; exchange: boolean; renew: boolean; pendingCollection: boolean } {
  const open = { checkout: true, exchange: tenant, renew: true, pendingCollection: false };
  switch (displayStatus) {
    case '待签字':
    case '在租中':
    case '合约中':
      return open;
    case '将搬入':
    case '将到期':
    case '已到期':
      return { ...open, pendingCollection: true };
    default:
      return { checkout: false, exchange: false, renew: false, pendingCollection: false };
  }
}
