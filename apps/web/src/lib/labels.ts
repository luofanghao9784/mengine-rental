export interface BadgeStyle {
  label: string;
  className: string;
}

const BADGE_BASE = 'inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium';

export const BUSINESS_TYPE_LABELS: Record<string, string> = {
  CENTRALIZED: '集中',
  WHOLE: '整租',
  JOINT: '合租',
};

export const ROOM_LEASE_BADGES: Record<string, BadgeStyle> = {
  VACANT: { label: '可租', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  RESERVED: { label: '已定', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  LEASED: { label: '已租', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  EXPIRED: { label: '已到期', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
};

export const CONTRACT_STATUS_BADGES: Record<string, BadgeStyle> = {
  DRAFT: { label: '草稿', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
  PENDING_BEFORE_AUDIT: { label: '待签前审', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  TO_BE_SIGNED: { label: '待签署', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  PENDING_AFTER_AUDIT: { label: '待签后复核', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  RECTIFYING: { label: '异常整改冻结', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
  ACTIVE: { label: '履约中', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  CHECKING_OUT: { label: '退房清算中', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  SETTLED_CLOSED: { label: '已结清归档', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
  TERMINATED: { label: '已作废终止', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
};

export const AUDIT_GATE_LABELS: Record<string, string> = {
  NOT_REQUIRED: '免审',
  PENDING: '待审',
  APPROVED: '通过',
  REJECTED: '驳回',
};

export const BILL_STATUS_BADGES: Record<string, BadgeStyle> = {
  PENDING: { label: '待平账', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  OVERDUE: { label: '已逾期', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
  PARTIAL: { label: '部分结清', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  SETTLED: { label: '已结清', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  CANCELLED: { label: '已作废', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
  BAD_DEBT: { label: '坏账挂起', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
};

export const READ_SYNC_LABELS: Record<string, string> = {
  SYNCED: '正常',
  PENDING_SYNC: '待更新',
  FAILED: '待处理',
};

export const FLOW_STAGE_BADGES: Record<string, BadgeStyle> = {
  PENDING: { label: '待审', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
  APPROVED: { label: '已通过', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  REJECTED: { label: '已驳回', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
  SKIPPED: { label: '已跳过', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#8b8fa3]` },
};

export function qftFlowAuditCellLabel(
  stage: 'audit' | 'review' | 'cashier',
  status: string,
  tradeDirection: 'RECEIVABLE' | 'PAYABLE',
): string {
  if (status === 'REJECTED') return '已驳回';
  if (status === 'APPROVED') {
    if (stage === 'audit') return '已审核';
    if (stage === 'review') return '已复核';
    return tradeDirection === 'RECEIVABLE' ? '已收入' : '已支出';
  }
  if (status === 'SKIPPED') return '—';
  if (stage === 'audit') return '未审核';
  if (stage === 'review') return '未复核';
  return tradeDirection === 'RECEIVABLE' ? '未收入' : '未支出';
}

export const PAYOUT_STATUS_BADGES: Record<string, BadgeStyle> = {
  QUEUED: { label: '排队出款中', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  PROCESSING: { label: '通道划拨中', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  SUCCESS: { label: '代付成功', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  BANK_RETURNED_FAILED: { label: '银行退票失败', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
  CANCELLED: { label: '已取消', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
};

export const APPROVAL_SCENE_LABELS: Record<string, string> = {
  TENANT_BEFORE_SIGN: '租客租前审核',
  TENANT_AFTER_SIGN: '租客租后审核',
  LANDLORD_BEFORE_SIGN: '房东租前审核',
  LANDLORD_AFTER_SIGN: '房东租后审核',
  TENANT_CHECKOUT: '租客退房审批',
  LANDLORD_CHECKOUT: '房东退房审批',
  DELIVERY_ORDER: '交割单审批',
  COUPON_GRANT: '代金券审批',
  EARNEST_REFUND: '定金退款审批',
  EARNEST_REGISTER: '定金登记审批',
  RESERVE_HOUSING: '储备房源审批',
  REPAIR_PRE_AUDIT: '报修前置审核',
  REPAIR_CREDIT_POST: '维修入账审核',
};

export const APPROVAL_STATUS_BADGES: Record<string, BadgeStyle> = {
  PENDING: { label: '待审批', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  IN_REVIEW: { label: '会签转交中', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  APPROVED: { label: '已通过', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  REJECTED: { label: '已驳回', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
  CANCELLED: { label: '已撤销', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
};

export const QUOTA_LABELS: Record<string, string> = {
  ROOM_COUNT: '可用房源间数',
  SMS_COUNT: '短信发送额度',
  ELECTRONIC_CONTRACT: '电子合同签署份数',
  THIRD_PARTY_CONTRACT: '第三方合同份数',
  IMAGE_COUNT: '房源图床张数',
  FACE_RECOGNITION: '人脸识别核验次数',
  REALNAME_CERT: '实名认证次数',
  ROOM_VIDEO: '房源视频额度',
  PERSON_REPORT: '流动性申报查验',
  INVOICE_SUBJECT: '开票主体授权数',
};

export const DATA_RANGE_LABELS: Record<string, string> = {
  SELF: '仅本人负责',
  GROUP: '所在门店分组',
  STORE: '所属门店',
  CITY: '同城跨门店',
  COMPANY: '全企业范围',
};

export const RULE_DOMAIN_LABELS: Record<string, string> = {
  RENTAL_DEFAULT: '租赁默认业务参数',
  REALNAME_VERIFY: '实名与人脸核验策略',
  CRM_PROTECT: '公私客与盘源保护',
  FINANCE_POLICY: '财务审复与红冲风控',
  AUDIT_GATE: '签前/签后双门审核',
  APPROVAL_WORKFLOW: '审批节点开启配置',
  LIST_VIEW: '列表默认规则',
  WECHAT_CONFIG: '微信公众号与小程序设置',
  HR_ATTENDANCE: '人事考勤规则',
};

export const SCOPE_TIER_LABELS: Record<string, string> = {
  COMPANY: '企业基准层',
  STORE: '门店覆写层',
  COMMUNITY: '小区覆写层',
  ROOM: '单间覆写层',
};

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  wechat_pay: '微信线上支付',
  alipay: '支付宝',
  bank_transfer: '银行对公/对私转账',
  cash: '现金收讫',
};

/** 交易方式下拉选项，由 PAYMENT_METHOD_LABELS 派生，保证各处下拉顺序与文案一致。 */
export const PAYMENT_METHOD_OPTIONS = Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => ({
  value,
  label,
}));

export const SNAPSHOT_KEY_LABELS: Record<string, string> = {
  contractNo: '合同编号',
  address: '物业地址',
  counterpartyName: '签约对象',
  rentPrice: '月租金 (元)',
  depositMoney: '押金 (元)',
};

export const FIELD_PERMISSION_LABELS: Array<{ key: string; label: string }> = [
  { key: 'viewHouseJoePrice', label: '查看收房价格' },
  { key: 'viewTenantsPhone', label: '查看租客手机号' },
  { key: 'viewTenantsName', label: '查看租客姓名' },
  { key: 'viewIdCard', label: '查看证件号码' },
  { key: 'viewLeasePrice', label: '查看出房价格' },
  { key: 'viewTenantsDepositMoney', label: '查看租客押金' },
  { key: 'viewHouseDepositMoney', label: '查看房东押金' },
];

export const INVOICE_STATUS_LABELS: Record<string, string> = {
  APPLIED: '待开票',
  ISSUING: '开票中',
  ISSUED: '已开票',
  RED_OFFSET: '已红冲',
  FAILED: '开票失败',
  CANCELLED: '已取消',
};

export const AUDIT_ALERT_TYPE_LABELS: Record<string, string> = {
  FLOW_REVERSED: '流水红冲',
  BILL_AMOUNT_MODIFIED: '账单改价',
  BILL_DELETED: '账单作废',
};

export const ONLINE_STATE_LABELS: Record<string, string> = {
  ONLINE: '在线',
  OFFLINE: '离线',
};

// ============================================================================
// QFT Extended Parity Badges & Semantic Labels (IoT, WorkOrder, CRM, WeChat, HR)
// ============================================================================

export const IOT_DEVICE_TYPE_LABELS: Record<string, string> = {
  SMART_LOCK: '门锁',
  ELECTRICITY_METER: '电表',
  COLD_WATER_METER: '冷水表',
  HOT_WATER_METER: '热水表',
  GATEWAY_COLLECTOR: '采集器',
  GAS_METER: '燃气表',
};

export const WORK_ORDER_KIND_LABELS: Record<string, string> = {
  REPAIR: '维修',
  CLEANING: '保洁',
  PATROL: '巡房',
};

export const WORK_ORDER_SOURCE_LABELS: Record<string, string> = {
  PC: 'PC',
  APP: 'APP',
  WECHAT_TENANT: '微信',
  SYSTEM_AUTO: '自动',
};

export const WORK_ORDER_STATUS_BADGES: Record<string, BadgeStyle> = {
  PRE_AUDIT_PENDING: { label: '待客服审核', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  SUBMITTED: { label: '待派单', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  DISPATCHED: { label: '已派工待接单', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  IN_PROGRESS: { label: '上门维修中', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  COMPLETED_WAIT_CONFIRM: { label: '待交差验收', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  POSTED_TO_FINANCE: { label: '已财务入账', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  CLOSED_ARCHIVED: { label: '已回访归档', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
  CANCELLED: { label: '已取消', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
};

export const WORK_ORDER_RESPONSIBILITY_LABELS: Record<string, string> = {
  COMPANY: '公司承担',
  TENANT: '租客承担(转应收)',
  LANDLORD: '房东承担(扣款)',
  THIRD_PARTY: '第三方质保/物业',
};

export const CREDIT_POST_LABELS: Record<string, BadgeStyle> = {
  UNPOSTED: { label: '未入账', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
  PENDING_POST: { label: '待财务入账', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  POSTED: { label: '已生成账单', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  WAIVED: { label: '免记账', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#8b8fa3]` },
};

export const RESERVE_PLATE_BADGES: Record<string, BadgeStyle> = {
  PRIVATE: { label: '私盘', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  PUBLIC: { label: '公盘', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
};

export const CLIENT_STATE_BADGES: Record<string, BadgeStyle> = {
  FOLLOWING: { label: '有效', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  BOOKED: { label: '已定', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  SIGNED: { label: '我租', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  LOST: { label: '无效', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
};

export const URGENCY_LABELS: Record<string, string> = {
  HIGH: '着急',
  MEDIUM: '一般',
  LOW: '不着急',
};

export const WECHAT_CHECKOUT_STATUS_BADGES: Record<string, BadgeStyle> = {
  PENDING: { label: '待审核', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  IN_PROGRESS: { label: '办理交接中', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  APPROVED: { label: '已打标待办', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  REJECTED: { label: '已驳回', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
};

export const WECHAT_VIEWING_RESULT_LABELS: Record<string, string> = {
  INTENDED: '有意向',
  RESERVED: '已下定签约',
  NO_INTEREST: '暂不合适',
};

export const CHECKOUT_TYPE_LABELS: Record<string, string> = {
  normal_expire: '正常到期退房',
  early_breach: '提前违约退房',
  negotiated: '协商解除退房',
  sublease: '转租换签退房',
  tenant_apply: '微信自助退房',
};

export const ATTENDANCE_STATUS_BADGES: Record<string, BadgeStyle> = {
  NORMAL: { label: '正常', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  LATE: { label: '迟到', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  EARLY_LEAVE: { label: '早退', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  ABSENT: { label: '缺卡', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
  LEAVE: { label: '请假', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
  FIELD_WORK: { label: '外勤打卡', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
};

export const ATTENDANCE_CLOCK_MODE_LABELS: Record<string, string> = {
  APP_GPS: '管家 App 定位',
  QR_SCAN: '门店扫码',
  FACE: '人脸识别',
  MANUAL_FIX: '人工补卡修正',
};

export const LANDLORD_FEEDBACK_STATUS_BADGES: Record<string, BadgeStyle> = {
  PENDING: { label: '待回复', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  REPLIED: { label: '已回复', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  CLOSED: { label: '已完结', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
};

export const LANDLORD_FEEDBACK_CATEGORY_LABELS: Record<string, string> = {
  SETTLEMENT: '租金结算咨询',
  MAINTENANCE: '房源检修报修',
  CONTRACT: '托管合同事宜',
  SERVICE: '管家服务评价',
  OTHER: '其他反馈',
};

export const LISTING_CHANNEL_LABELS: Record<string, string> = {
  WECHAT: '微信找房小程序',
  XIANYU: '闲鱼租房',
  WUBA_58: '58 同城/安居客',
};

export const LISTING_STATUS_BADGES: Record<string, BadgeStyle> = {
  PUBLISHED: { label: '上架推广中', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  UNLISTED: { label: '已下架', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
};

export const IOT_METER_EVENT_LABELS: Record<string, string> = {
  READING_SYNC: '抄表同步',
  RECHARGE: '购电充值',
  POWER_OFF: '远程断闸',
  POWER_ON: '远程合闸',
  PRICE_CHANGE: '单价校准',
  ABNORMAL_DETECTED: '异常告警',
  ABNORMAL_RESOLVED: '异常消警',
  MANUAL_SETTLE: '手工抄表结算',
};

export const ROOM_AUDIT_ACTION_LABELS: Record<string, string> = {
  ROOM_PRICE_UPDATED: '单间调价',
  ROOM_BATCH_PRICING: '批量调价',
  ROOM_FLAGS_UPDATED: '房态打标/洁净/锁房变更',
  ROOM_INFO_UPDATED: '房间基础信息修改',
  ROOM_MEDIA_UPLOADED: '上传房源媒体',
  ROOM_MEDIA_DELETED: '删除房源媒体',
};

export const ROOM_FOLLOW_TYPE_LABELS: Record<string, string> = {
  LANDLORD_RENEW: '房东续租',
  TENANT_RENEW: '租客续租',
  LANDLORD_CHECKOUT: '房东退房',
  TENANT_CHECKOUT: '租客退房',
  REPAIR_NEGOTIATION: '维修协商',
  BUTLER_PATROL: '管家巡房',
  GENERAL: '日常跟进',
  TENANT_COMM: '租客沟通',
  VIEWING: '带看回访',
  PRICE_ADJUST: '调价/推广',
  MAINTENANCE: '维修排查',
};

export const ROOM_MEMO_PRIORITY_LABELS: Record<string, string> = {
  LOW: '低',
  NORMAL: '普通',
  HIGH: '紧急/高优',
};

export const ROOM_MEDIA_SPACE_TAGS: Array<{ value: string; label: string }> = [
  { value: '卧室', label: '卧室' },
  { value: '客厅', label: '客厅' },
  { value: '厨房', label: '厨房' },
  { value: '卫生间', label: '卫生间' },
  { value: '阳台', label: '阳台' },
  { value: '公共区', label: '公共区' },
  { value: '门头', label: '门头' },
  { value: '其他', label: '其他' },
];

export const RENT_TYPE_LABELS: Record<string, string> = {
  TENANT_RECEIVABLE: '租客合同 (出房)',
  LANDLORD_PAYABLE: '房东合同 (收房)',
};

// ============================================================================
// M5 Parity Dictionaries (F9-F11: CRM, Patrol, ShiftPlan, IoT, Verify, Hotel, Decorate, Supplier, Asset, GoodsOrder)
// ============================================================================

export const CRM_SOURCE_CHANNEL_LABELS: Record<string, string> = {
  mini_program: '微信小程序',
  miniapp: '微信小程序',
  '58': '58同城',
  intermediary: '中介合作',
  friend_referral: '老客转介绍',
  online: '线上推广',
  walk_in: '上门咨询',
  other: '其他渠道',
};

export const CRM_DEMAND_TYPE_LABELS: Record<string, string> = {
  join_demand: '合租求租',
  whole_demand: '整租求租',
  buy_demand: '买房求购',
};

export const PATROL_CYCLE_LABELS: Record<string, string> = {
  WEEKLY: '每周计划',
  BIWEEKLY: '每两周计划',
  MONTHLY: '月度计划',
  QUARTERLY: '季度计划',
};

export const PATROL_RULE_MODE_LABELS: Record<string, string> = {
  ALL: '全部房源',
  CUSTOM: '自定义选择房源',
  VACANT: '巡空置房源',
  LEASED: '巡已租房源',
  DECORATING: '巡装修中房源',
  BUTLER_ALL: '管家全部房源',
};

export const PATROL_TRIGGER_MODE_LABELS: Record<string, string> = {
  MANUAL: '手动',
  RULE: '自动',
};

export const PATROL_TASK_STATUS_BADGES: Record<string, BadgeStyle> = {
  PENDING: { label: '待巡房', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  ISSUE_FOUND: { label: '异常', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff1f0] text-[#a43e42]` },
  COMPLETED: { label: '已巡房', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  CANCELLED: { label: '已取消', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#647189]` },
};

export const PATROL_RESULT_STATUS_LABELS: Record<string, string> = {
  NOT_STARTED: '未开始',
  NORMAL: '正常',
  ABNORMAL: '异常',
  CANCELLED_MANUAL: '人工取消',
  CANCELLED_AUTO: '自动取消',
};

export const SHIFT_TYPE_LABELS: Record<string, string> = {
  MORNING: '早班',
  AFTERNOON: '午班',
  NIGHT: '晚班',
  FULL_DAY: '全天班',
};

export const IOT_NOTIFY_ROLE_LABELS: Record<string, string> = {
  BUTLER: '管家',
  IN_SALESMAN: '收房业务员',
  OUT_SALESMAN: '出房业务员',
};

export const IOT_AUTH_STATUS_LABELS: Record<string, BadgeStyle> = {
  ACTIVE: { label: '授权生效中', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  EXPIRED: { label: '已过期', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  DISABLED: { label: '已停用', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#647189]` },
};

export const IOT_COMMAND_LABELS: Record<string, string> = {
  UNLOCK: '远程开锁',
  POWER_ON: '远程合闸',
  POWER_OFF: '远程拉闸',
  RECHARGE: '快捷充值',
  CLEAR_ABNORMAL: '消警恢复',
};

export const IOT_PAY_MODEL_LABELS: Record<string, string> = {
  PREPAID: '预付费',
  POSTPAID: '后付费',
};

export const IOT_ENFORCE_TRIGGER_LABELS: Record<string, string> = {
  WATER_DEBT_LINKED_POWER_OFF: '以电控水欠费拉闸',
  BILL_OVERDUE_POWER_OFF: '账单逾期断电',
  CONTRACT_EXPIRED_POWER_OFF: '合同到期断电',
};

export const PROPERTY_VERIFY_STATUS_BADGES: Record<string, BadgeStyle> = {
  UNVERIFIED: { label: '未核验', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  VERIFYING: { label: '核验中', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  VERIFIED: { label: '核验成功', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  FAILED: { label: '核验失败', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
  FILED: { label: '已备案', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
};

export const PROPERTY_VERIFY_CODE_LABELS: Record<string, string> = {
  '0': '未核验',
  '1': '核验中',
  '2': '核验成功',
  '3': '核验失败',
};

export const HOTEL_CHANNEL_LABELS: Record<string, string> = {
  DIRECT: '门店直客',
  MEITUAN: '东呈',
  CTRIP: '艺龙',
  WECHAT: '微信',
  FLIGGY: '其他',
};

export const HOTEL_ORDER_STATUS_BADGES: Record<string, BadgeStyle> = {
  RESERVED: { label: '预定完成', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  CHECKED_IN: { label: '入住中', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  CHECKED_OUT: { label: '已离店', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  CANCELLED: { label: '预定取消', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#647189]` },
};

export const HOTEL_CHECKOUT_TYPE_LABELS: Record<string, string> = {
  EXPIRED_CHECKOUT: '到期退房',
  EARLY_CHECKOUT: '提前退房',
  ORDER_CANCEL: '订单取消',
};

export const DECORATE_STATUS_LABELS: Record<string, string> = {
  DECORATED: '已装修',
  NO_DECORATION_PENDING: '无装修-待处理',
  NO_DECORATION_UNNEEDED: '无装修-无需装修',
};

export const DECORATE_AUDIT_BADGES: Record<string, BadgeStyle> = {
  PENDING_SUBMIT: { label: '待发起审核', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#526077]` },
  PENDING_AUDIT: { label: '待审核', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  AUDIT_REJECTED: { label: '审核驳回', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
  PENDING_RECHECK: { label: '待复核', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  RECHECK_REJECTED: { label: '复核驳回', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
  APPROVED: { label: '已通过', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
};

export const DECORATE_LEDGER_BADGES: Record<string, BadgeStyle> = {
  PENDING_LEDGER: { label: '待入账', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  POSTED: { label: '已入账', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
};

export const SUPPLIER_TYPE_LABELS: Record<string, string> = {
  REPAIR: '工程维修',
  CLEANING: '保洁服务',
  DECORATION: '装修施工',
  OTHER: '综合服务',
};

export const ASSET_CATEGORY_LABELS: Record<string, string> = {
  APPLIANCE: '家用电器',
  FURNITURE: '家具家私',
  SOFT_DECOR: '软装配饰',
  SMART_DEVICE: '智能设备',
  SANITARY: '卫浴五金',
  OTHER: '其他资产',
};

export const ASSET_SOURCE_LABELS: Record<string, string> = {
  NEW_PURCHASE: '全新购买',
  COMPANY_WAREHOUSE: '公司库房',
  MOVE_FROM_OTHER_ROOM: '其他房间搬入',
  EXISTING: '房东原有配置',
  OTHER: '其他来源',
};

export const ASSET_STATUS_BADGES: Record<string, BadgeStyle> = {
  IN_USE: { label: '使用中', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  IDLE: { label: '闲置待调配', className: `${BADGE_BASE} border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]` },
  DAMAGED: { label: '故障损坏', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  SCRAPPED: { label: '已报废', className: `${BADGE_BASE} border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]` },
};

export const GOODS_OPERATION_LABELS: Record<string, string> = {
  ADD_ITEM: '物品增配',
  REMOVE_ITEM: '物品搬出',
  REPLACE_ITEM: '物品置换',
};

export const GOODS_CHANNEL_SOURCE_LABELS: Record<string, string> = {
  NEW_PURCHASE: '全新购买',
  COMPANY_WAREHOUSE: '公司库房',
  MOVE_FROM_OTHER_ROOM: '其他房间搬入',
  RETURN_TO_WAREHOUSE: '退回库房',
  SCRAP_DISPOSAL: '报废清理',
};

export const GOODS_ORDER_STATUS_BADGES: Record<string, BadgeStyle> = {
  PENDING: { label: '待处理', className: `${BADGE_BASE} border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]` },
  COMPLETED: { label: '已完成', className: `${BADGE_BASE} border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]` },
  CANCELLED: { label: '已取消', className: `${BADGE_BASE} border-[#dce4ec] bg-[#f3f6fa] text-[#647189]` },
};
