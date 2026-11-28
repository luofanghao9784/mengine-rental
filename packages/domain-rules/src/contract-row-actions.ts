import { NEW_CONTRACT_LIFECYCLE_VERSION } from './contract-lifecycle';

export interface ContractRowActionInput {
  lifecycleVersion: number;
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
  contractStatus: string;
  /** deriveContractDisplay 的显示态。旧数据忽略它，仍按库内状态走原操作门。 */
  displayStatus: string;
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
 * lifecycleVersion = 2 才按显示态开放待签字的退换续。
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

  const inLease = {
    ...CLOSED,
    view: true,
    checkout: true,
    exchange: tenant,
    renew: true,
  };
  switch (input.displayStatus) {
    case '待签字':
      return {
        ...CLOSED,
        sign: input.contractStatus === 'TO_BE_SIGNED',
        checkout: true,
        exchange: tenant,
        renew: true,
      };
    case '在租中':
    case '合约中':
      return inLease;
    case '将搬入':
    case '将到期':
    case '已到期':
      return { ...inLease, pendingCollection: true };
    case '已被续约':
    case '房源已删除':
      return { ...CLOSED, view: true, pendingCollection: true };
    case '已退房':
      return { ...CLOSED, upload: true, remove: true };
    default:
      return { ...CLOSED, view: true, pendingCollection: true };
  }
}
