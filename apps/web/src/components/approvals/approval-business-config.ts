/**
 * F4 / F5-1 / F5-3 业务审批已采配置。
 *
 * 所有文案、筛选与列名均以 batch-F.md 的 F4、F5-1、F5-3 原文为准。
 * 采集时「整租合租类」「集中类」使用同一组 10 种审批类型；未采到两类差异，
 * 因此这里只维护一套配置，不在 UI 上编造业态差异。
 */

export type ApprovalColumnKind = 'text' | 'amount' | 'date' | 'status' | 'detail' | 'action';

export interface BusinessApprovalColumn {
  /** 列名，直接使用 F4 原文。 */
  label: string;
  kind?: ApprovalColumnKind;
  /** 从 payloadSnapshot 中按顺序取值的候选键；无接口字段时显示「—」。 */
  snapshotKeys?: string[];
}

export type BusinessApprovalExtraFilter =
  | 'checkoutNature'
  | 'deliveryTarget'
  | 'couponName'
  | 'landlordCheckoutNature'
  | 'businessType';

export type BusinessApprovalMoreFilter = 'approvalTime' | 'submitTime';

export interface BusinessApprovalType {
  /** 后端已有 bizScene，不新增接口、不臆造迁移。 */
  sceneCode: string;
  label: string;
  columns: BusinessApprovalColumn[];
  extraFilters: BusinessApprovalExtraFilter[];
  moreFilters: BusinessApprovalMoreFilter[];
  /** F4 / F5-1 已采的未开启提示；同原文能共用则共用。 */
  notOpenedBody?: string;
}

export const APPROVAL_GENERAL_STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'PENDING', label: '未审批' },
  { value: 'APPROVED', label: '通过' },
  { value: 'REJECTED', label: '不通过' },
] as const;

/** F4 代金券审批状态用词与通用状态不同：未通过排在通过前。 */
export const APPROVAL_COUPON_STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'PENDING', label: '未审批' },
  { value: 'REJECTED', label: '未通过' },
  { value: 'APPROVED', label: '通过' },
] as const;

export const CHECKOUT_NATURE_OPTIONS = ['全部', '正常退房', '没有签成', '违约退房'] as const;
export const LANDLORD_CHECKOUT_NATURE_OPTIONS = [
  '全部',
  '正常退房',
  '没有签成',
  '房东违约退房',
  '公司违约退房',
] as const;
export const BUSINESS_TYPE_OPTIONS = ['全部', '合租', '整租'] as const;
export const DELIVERY_TARGET_OPTIONS = ['全部', '租客', '房东'] as const;
export const COUPON_NAME_OPTIONS = [
  '全部',
  '转盘抽奖',
  '续约奖励',
  '首月半价',
  '首月代金券',
  '转介绍奖励',
] as const;

export const TENANT_BEFORE_NOT_OPENED =
  '你还没有开启租客租前审核功能，租前审核功能可对新录入的租客信息进行自动审核，建议开启。开启方式：点击本界面右上角的“审批设置”即可。';
export const AFTER_AUDIT_NOT_OPENED =
  '你还没有开启租后审核功能，一般公司财务或行政部门对客户签约有很多手续需要检查，比如客户身份证有没有复印，房产证有没有复印，房间装修完后拍的照片符合不符合标准、房屋交割单是否符合规范等。本功能适合公司对合同手续要求比较严谨的公司。开启方式：点击本界面右上角的“审批设置”即可。';
export const DELIVERY_NOT_OPENED =
  '你没有开启交割单审批功能！开启方式：点击本界面右上角的“审批设置-交割单审批设置”，勾选“启用交割单审批”。';
/**
 * F5-1 只记录「房东退房」「定金登记」有同类未开启弹窗，未逐字采到正文。
 * 这里共用已采句式，不编造理由，具体原文列待采集。
 */
export const GENERIC_NOT_OPENED =
  '该审批当前未开启。开启方式：点击本界面右上角的“审批设置”即可。';

const PROPERTY_COLUMN: BusinessApprovalColumn = {
  label: '物业地址 门牌号 房间号',
  snapshotKeys: ['propertyAddress', 'roomAddress', 'address', 'communityName', 'doorNumber', 'roomNumber'],
};
const BUSINESS_TYPE_COLUMN: BusinessApprovalColumn = {
  label: '业务类型',
  snapshotKeys: ['businessType'],
};
const STORE_COLUMN: BusinessApprovalColumn = { label: '店面', snapshotKeys: ['storeName'] };
const SUBMIT_TIME_COLUMN: BusinessApprovalColumn = {
  label: '提交时间',
  kind: 'date',
  snapshotKeys: ['submittedAt', 'createdAt'],
};
const STATUS_COLUMN: BusinessApprovalColumn = { label: '审批状态', kind: 'status' };

export const APPROVAL_BUSINESS_TYPES: BusinessApprovalType[] = [
  {
    sceneCode: 'TENANT_BEFORE_SIGN',
    label: '租客租前审核',
    extraFilters: [],
    moreFilters: ['approvalTime'],
    notOpenedBody: TENANT_BEFORE_NOT_OPENED,
    columns: [
      STORE_COLUMN,
      PROPERTY_COLUMN,
      BUSINESS_TYPE_COLUMN,
      { label: '租客姓名', snapshotKeys: ['tenantName', 'counterpartyName', 'customerName'] },
      { label: '出房价格', kind: 'amount', snapshotKeys: ['rentPrice', 'outPrice', 'expectedPrice'] },
      { label: '押金', kind: 'amount', snapshotKeys: ['deposit', 'depositAmount'] },
      { label: '租赁期限', snapshotKeys: ['leaseTerm', 'leasePeriod'] },
      { label: '开始时间', kind: 'date', snapshotKeys: ['startDate', 'leaseStart', 'startAt'] },
      { label: '到期时间', kind: 'date', snapshotKeys: ['endDate', 'leaseEnd', 'expireAt'] },
      { label: '合同性质', snapshotKeys: ['contractNature', 'contractType'] },
      { label: '缴费方式', snapshotKeys: ['paymentMethod', 'payMethod'] },
      { label: '业务员', snapshotKeys: ['salesmanName', 'salesName'] },
      SUBMIT_TIME_COLUMN,
      { label: '租客详情', kind: 'detail' },
      { label: '租前审批', kind: 'status' },
    ],
  },
  {
    sceneCode: 'LANDLORD_BEFORE_SIGN',
    label: '房东租前审核',
    extraFilters: [],
    moreFilters: [],
    notOpenedBody: GENERIC_NOT_OPENED,
    columns: [
      STORE_COLUMN,
      PROPERTY_COLUMN,
      BUSINESS_TYPE_COLUMN,
      { label: '房东姓名', snapshotKeys: ['landlordName', 'counterpartyName', 'ownerName'] },
      { label: '收房价格', kind: 'amount', snapshotKeys: ['rentPrice', 'takePrice', 'expectedPrice'] },
      { label: '押金', kind: 'amount', snapshotKeys: ['deposit', 'depositAmount'] },
      { label: '累计免租期', snapshotKeys: ['rentFreePeriod', 'freeRentPeriod', 'accumulatedFreeRent'] },
      { label: '租赁期限', snapshotKeys: ['leaseTerm', 'leasePeriod'] },
      { label: '托管开始', kind: 'date', snapshotKeys: ['trustStart', 'manageStart', 'startDate'] },
      { label: '托管到期', kind: 'date', snapshotKeys: ['trustEnd', 'manageEnd', 'endDate'] },
      { label: '缴费方式', snapshotKeys: ['paymentMethod', 'payMethod'] },
      { label: '业务员', snapshotKeys: ['salesmanName', 'salesName'] },
      SUBMIT_TIME_COLUMN,
      { label: '房东详情', kind: 'detail' },
      { label: '租前审批', kind: 'status' },
    ],
  },
  {
    sceneCode: 'TENANT_CHECKOUT',
    label: '租客退房审批',
    extraFilters: ['checkoutNature'],
    moreFilters: ['approvalTime', 'submitTime'],
    columns: [
      STORE_COLUMN,
      PROPERTY_COLUMN,
      BUSINESS_TYPE_COLUMN,
      { label: '退房性质', snapshotKeys: ['checkoutNature', 'checkoutTypeCode'] },
      { label: '退房时间', kind: 'date', snapshotKeys: ['checkoutAt', 'actualCheckoutDate', 'checkoutTime'] },
      { label: '租客姓名', snapshotKeys: ['tenantName', 'counterpartyName', 'customerName'] },
      { label: '出房价格', kind: 'amount', snapshotKeys: ['rentPrice', 'outPrice', 'expectedPrice'] },
      { label: '应退金额', kind: 'amount', snapshotKeys: ['refundAmount', 'shouldRefund', 'netRefundOrCollect'] },
      { label: '实退金额', kind: 'amount', snapshotKeys: ['actualRefund', 'actualRefundAmount'] },
      { label: '提交人', snapshotKeys: ['submitterName', 'submittedBy'] },
      SUBMIT_TIME_COLUMN,
      { label: '退房详情', kind: 'detail' },
      STATUS_COLUMN,
    ],
  },
  {
    sceneCode: 'DELIVERY_ORDER',
    label: '交割单审批',
    extraFilters: ['deliveryTarget'],
    moreFilters: [],
    notOpenedBody: DELIVERY_NOT_OPENED,
    columns: [
      STORE_COLUMN,
      PROPERTY_COLUMN,
      BUSINESS_TYPE_COLUMN,
      { label: '对象', snapshotKeys: ['targetType', 'deliveryTarget'] },
      { label: '客户名称', snapshotKeys: ['customerName', 'counterpartyName'] },
      { label: '客户电话', snapshotKeys: ['customerPhoneMasked', 'customerPhone'] },
      { label: '生成日期', kind: 'date', snapshotKeys: ['generatedAt', 'createdAt'] },
      { label: '生成人', snapshotKeys: ['generatedBy', 'creatorName'] },
      { label: '签名', snapshotKeys: ['signatureStatus', 'signed'] },
      { label: '邮件', snapshotKeys: ['mailStatus', 'emailStatus'] },
      { label: '交割单详情', kind: 'detail' },
      STATUS_COLUMN,
    ],
  },
  {
    sceneCode: 'COUPON_GRANT',
    label: '代金券审批',
    extraFilters: ['couponName'],
    moreFilters: [],
    columns: [
      STORE_COLUMN,
      PROPERTY_COLUMN,
      BUSINESS_TYPE_COLUMN,
      { label: '租客姓名', snapshotKeys: ['tenantName', 'counterpartyName', 'customerName'] },
      { label: '代金券名称', snapshotKeys: ['couponName'] },
      { label: '生效日期', kind: 'date', snapshotKeys: ['effectiveDate', 'effectiveAt'] },
      { label: '面值', kind: 'amount', snapshotKeys: ['faceValue', 'amount'] },
      { label: '发放人', snapshotKeys: ['issuerName', 'issuedBy'] },
      { label: '发放时间', kind: 'date', snapshotKeys: ['issuedAt', 'grantedAt'] },
      { label: '备注', snapshotKeys: ['remark', 'note'] },
      { label: '状态', snapshotKeys: ['state', 'couponStatus'] },
      STATUS_COLUMN,
    ],
  },
  {
    sceneCode: 'TENANT_AFTER_SIGN',
    label: '租客租后审核',
    extraFilters: [],
    moreFilters: [],
    notOpenedBody: AFTER_AUDIT_NOT_OPENED,
    columns: [
      STORE_COLUMN,
      PROPERTY_COLUMN,
      BUSINESS_TYPE_COLUMN,
      { label: '租客姓名', snapshotKeys: ['tenantName', 'counterpartyName', 'customerName'] },
      { label: '出房价格', kind: 'amount', snapshotKeys: ['rentPrice', 'outPrice', 'expectedPrice'] },
      { label: '押金', kind: 'amount', snapshotKeys: ['deposit', 'depositAmount'] },
      { label: '租赁期限', snapshotKeys: ['leaseTerm', 'leasePeriod'] },
      { label: '开始时间', kind: 'date', snapshotKeys: ['startDate', 'leaseStart', 'startAt'] },
      { label: '到期时间', kind: 'date', snapshotKeys: ['endDate', 'leaseEnd', 'expireAt'] },
      { label: '合同性质', snapshotKeys: ['contractNature', 'contractType'] },
      { label: '缴费方式', snapshotKeys: ['paymentMethod', 'payMethod'] },
      { label: '业务员', snapshotKeys: ['salesmanName', 'salesName'] },
      { label: '租客详情', kind: 'detail' },
      { label: '租后审批', kind: 'status' },
    ],
  },
  {
    sceneCode: 'LANDLORD_AFTER_SIGN',
    label: '房东租后审核',
    extraFilters: [],
    moreFilters: [],
    // F5-1 记录房东租后与租后审核为同类提示，共用已采原文。
    notOpenedBody: AFTER_AUDIT_NOT_OPENED,
    columns: [
      { label: '房源编号', snapshotKeys: ['houseCode', 'roomCode', 'propertyCode'] },
      STORE_COLUMN,
      PROPERTY_COLUMN,
      BUSINESS_TYPE_COLUMN,
      { label: '房东姓名', snapshotKeys: ['landlordName', 'counterpartyName', 'ownerName'] },
      { label: '收房价格', kind: 'amount', snapshotKeys: ['rentPrice', 'takePrice', 'expectedPrice'] },
      { label: '押金', kind: 'amount', snapshotKeys: ['deposit', 'depositAmount'] },
      { label: '累计免租期', snapshotKeys: ['rentFreePeriod', 'freeRentPeriod', 'accumulatedFreeRent'] },
      { label: '租赁期限', snapshotKeys: ['leaseTerm', 'leasePeriod'] },
      { label: '托管开始', kind: 'date', snapshotKeys: ['trustStart', 'manageStart', 'startDate'] },
      { label: '托管到期', kind: 'date', snapshotKeys: ['trustEnd', 'manageEnd', 'endDate'] },
      { label: '缴费方式', snapshotKeys: ['paymentMethod', 'payMethod'] },
      { label: '业务员', snapshotKeys: ['salesmanName', 'salesName'] },
      { label: '房东详情', kind: 'detail' },
      { label: '租后审批', kind: 'status' },
    ],
  },
  {
    sceneCode: 'LANDLORD_CHECKOUT',
    label: '房东退房审批',
    extraFilters: ['landlordCheckoutNature', 'businessType'],
    moreFilters: [],
    notOpenedBody: GENERIC_NOT_OPENED,
    columns: [
      STORE_COLUMN,
      PROPERTY_COLUMN,
      BUSINESS_TYPE_COLUMN,
      { label: '退房性质', snapshotKeys: ['checkoutNature', 'checkoutTypeCode'] },
      { label: '房东姓名', snapshotKeys: ['landlordName', 'counterpartyName', 'ownerName'] },
      { label: '应退金额', kind: 'amount', snapshotKeys: ['refundAmount', 'shouldRefund'] },
      { label: '房东应退还', kind: 'amount', snapshotKeys: ['landlordRefundAmount', 'landlordShouldRefund'] },
      { label: '被房东扣除', kind: 'amount', snapshotKeys: ['landlordDeductAmount', 'deductedByLandlord'] },
      { label: '实际应退', kind: 'amount', snapshotKeys: ['actualRefund', 'actualRefundAmount'] },
      { label: '物品增配处理', snapshotKeys: ['itemSupplementHandle', 'itemAddedHandling'] },
      { label: '发起时间', kind: 'date', snapshotKeys: ['initiatedAt', 'submittedAt', 'createdAt'] },
      STATUS_COLUMN,
      { label: '基本操作', kind: 'action' },
    ],
  },
  {
    sceneCode: 'EARNEST_REFUND',
    label: '定金退款审批',
    extraFilters: ['businessType'],
    moreFilters: [],
    columns: [
      STORE_COLUMN,
      PROPERTY_COLUMN,
      BUSINESS_TYPE_COLUMN,
      { label: '客户姓名', snapshotKeys: ['customerName', 'counterpartyName'] },
      { label: '定金金额', kind: 'amount', snapshotKeys: ['earnestAmount', 'depositAmount'] },
      { label: '约定租金', kind: 'amount', snapshotKeys: ['agreedRent', 'rentPrice'] },
      { label: '交定时间', kind: 'date', snapshotKeys: ['earnestPaidAt', 'paidAt'] },
      { label: '定金有效期', kind: 'date', snapshotKeys: ['earnestValidUntil', 'validUntil'] },
      { label: '申请人', snapshotKeys: ['applicantName', 'createdBy'] },
      { label: '实际退款金额', kind: 'amount', snapshotKeys: ['actualRefund', 'actualRefundAmount'] },
      { label: '定金退款原因', snapshotKeys: ['refundReason', 'reason'] },
      { label: '定金详情', kind: 'detail' },
      STATUS_COLUMN,
    ],
  },
  {
    sceneCode: 'EARNEST_REGISTER',
    label: '定金登记审批',
    extraFilters: ['businessType'],
    moreFilters: [],
    notOpenedBody: GENERIC_NOT_OPENED,
    columns: [
      STORE_COLUMN,
      PROPERTY_COLUMN,
      BUSINESS_TYPE_COLUMN,
      { label: '客户姓名', snapshotKeys: ['customerName', 'counterpartyName'] },
      { label: '定金金额', kind: 'amount', snapshotKeys: ['earnestAmount', 'depositAmount'] },
      { label: '约定租金', kind: 'amount', snapshotKeys: ['agreedRent', 'rentPrice'] },
      { label: '约定押金', kind: 'amount', snapshotKeys: ['agreedDeposit', 'depositAmount'] },
      { label: '定金有效期', kind: 'date', snapshotKeys: ['earnestValidUntil', 'validUntil'] },
      { label: '业务员', snapshotKeys: ['salesmanName', 'salesName'] },
      SUBMIT_TIME_COLUMN,
      { label: '定金详情', kind: 'detail' },
      STATUS_COLUMN,
    ],
  },
];

export const RESERVE_APPROVAL_NOT_OPENED =
  '你尚未启用储备审批功能！功能说明：开启后，员工录入储备房源后可发起审批，审批通过后该房源将转到整租或合租房源列表里面去。点此跳转到拿房签约审批开启界面。';
