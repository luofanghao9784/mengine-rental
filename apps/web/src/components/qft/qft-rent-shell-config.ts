/**
 * 第 9 批 9.6：整租 / 合租 / 集中三套列表的已采外壳配置。
 *
 * 这里的文案、顺序与上限都来自 `collect/batch-A.md` 的原文，界面只从这里取：
 * - 默认视图 5 项、批量 4 项；
 * - 列设置「最多冻结5个」、列高 小 / 中 / 大；
 * - 三个视图切换图标的悬停提示；
 * - 租客扫码登记弹窗文案；
 * - 房态图例；
 * - 偏好设置 14 项；
 * - 顶栏帮助中心与钱包菜单。
 *
 * 未采集到的表单、接口与金额一律不在这里补默认值，界面统一标「待采集」。
 */

export type QftRentBusinessType = 'WHOLE' | 'JOINT' | 'CENTRALIZED';

/** 默认视图下拉，三套业态共用（batch-A 原文顺序）。 */
export const QFT_VIEW_MENU_ITEMS = [
  '个人视图',
  '默认视图',
  '+新建视图',
  '公司视图',
  '+新建公司视图',
] as const;

/** 批量下拉，三套业态共用（batch-A 原文顺序）。四项表单均未点开。 */
export const QFT_BATCH_MENU_ITEMS = [
  '批量录入租客',
  '批量录入房间价格',
  '批量导入账单',
  '批量录入特色标签',
] as const;

/** 列设置标题与冻结上限（batch-A：「最多冻结5个」）。 */
export const QFT_COLUMNS_TITLE = '最多冻结5个';
export const QFT_MAX_FROZEN_COLUMNS = 5;

/** 列高选项，小为默认（batch-A：「列高」小 / 中 / 大，小为当前）。 */
export const QFT_COLUMN_DENSITY_OPTIONS = [
  { value: 'COMPACT', label: '小' },
  { value: 'DEFAULT', label: '中' },
  { value: 'RELAXED', label: '大' },
] as const;

export function clampFrozenColumnCount(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(QFT_MAX_FROZEN_COLUMNS, Math.trunc(value)));
}

/** 列表右上三个视图切换图标，悬停提示原文依次为：经典模式 / 简约模式 / 房态图。 */
export const QFT_VIEW_MODE_TIPS = {
  classic: '经典模式',
  table: '简约模式',
  grid: '房态图',
} as const;

/** 二维码弹窗 / 卡片文案（batch-A 第 2 节与 #207）。 */
export const QFT_QR_REGISTER_COPY = {
  title: '租客扫码登记',
  cardTitle: '租客扫码登记',
  tip: '温馨提示：可请租客微信扫码自助填写信息',
  detailLink: '点击查看详细功能说明',
  detailLines: [
    '租客扫描二维码录入自己姓名证件银行卡等相关信息',
    '业务员在登记租客时输入租客姓名2个字，自动带出租客录入的所有信息',
  ],
  saveButton: '保存图片',
  expiryLabel: '二维码失效时间',
} as const;

/**
 * 房态图例（batch-A 第 3 节原文）。
 *
 * 「支」的说明文字与「收」相同，均为「未来应收房租天数」。
 * 采集原文如此，疑似站点笔误；本任务按原文保留，不擅自改正。
 */
export interface QftRoomStatusLegendItem {
  key: string;
  badge: string;
  label: string;
  note: string;
  badgeClassName: string;
}

export const QFT_ROOM_STATUS_LEGEND: QftRoomStatusLegendItem[] = [
  { key: 'arrears', badge: '欠', label: '租客欠款逾期天数', note: '租客欠款逾期天数', badgeClassName: 'bg-[#ec4899] text-white' },
  { key: 'due', badge: '支', label: '未来应收房租天数', note: '未来应收房租天数', badgeClassName: 'bg-[#3b82f6] text-white' },
  { key: 'expiring', badge: '快', label: '租客快到期天数', note: '租客快到期天数', badgeClassName: 'bg-[#be123c] text-white' },
  { key: 'expired', badge: '已', label: '租客已到期天数', note: '租客已到期天数', badgeClassName: 'bg-[#0d9488] text-white' },
  { key: 'receivable', badge: '收', label: '未来应收房租天数', note: '未来应收房租天数', badgeClassName: 'bg-[#ec4899] text-white' },
  { key: 'leaseTerm', badge: '合/1年', label: '租赁期限（付款方式）', note: '租赁期限（付款方式）', badgeClassName: 'border border-[#3b82f6] bg-white text-[#245ce5]' },
  { key: 'treatCheckout', badge: '退', label: '待退', note: '待退', badgeClassName: 'bg-[#38bdf8] text-white' },
  { key: 'treatBarter', badge: '转', label: '待转', note: '待转', badgeClassName: 'bg-[#38bdf8] text-white' },
  { key: 'treatSublease', badge: '换', label: '待换', note: '待换', badgeClassName: 'bg-[#38bdf8] text-white' },
  { key: 'renew', badge: '续', label: '续约', note: '续约', badgeClassName: 'bg-[#38bdf8] text-white' },
  { key: 'lightTrust', badge: '轻托管', label: '轻托管', note: '轻托管', badgeClassName: 'border border-[#94a3b8] bg-white text-[#647189]' },
  { key: 'shortLease', badge: '短租', label: '短租', note: '短租', badgeClassName: 'bg-[#38bdf8] text-white' },
  { key: 'deposit', badge: '定', label: '定金', note: '定金', badgeClassName: 'bg-[#f9a8d4] text-white' },
  { key: 'frozen', badge: '冻', label: '冻结', note: '冻结', badgeClassName: 'bg-[#64748b] text-white' },
];

/** 偏好设置左侧 14 项（batch-A 原文顺序，无自拟「轻托设置」）。 */
export const QFT_PREFERENCE_TOPICS = [
  { key: 'code_rule', title: '编号设置' },
  { key: 'default_rule', title: '默认设置' },
  { key: 'bill_rule', title: '账单设置' },
  { key: 'price_deposit', title: '定价/定金模式' },
  { key: 'lease_term', title: '租赁期限设置' },
  { key: 'checkout_rule', title: '退房设置' },
  { key: 'smart_iot', title: '智能设备' },
  { key: 'realname_verify', title: '身份实名认证' },
  { key: 'sms_rule', title: '短信设置' },
  { key: 'weg_rule', title: '水电管理设置' },
  { key: 'required_fields', title: '必填项设置' },
  { key: 'delivery_rule', title: '交割单设置' },
  { key: 'core_fields', title: '核心字段设置' },
  { key: 'audit_logs', title: '操作记录' },
] as const;

/** 帮助中心下拉三项（batch-A 顶栏原文顺序）。 */
export const QFT_HELP_MENU_ITEMS = ['帮助中心', '更新日志', '400投诉电话'] as const;

/** 已采飞书「租赁管理」目录页；只打开目录，不编未读专题正文。 */
export const QFT_HELP_DIRECTORY_URL = 'https://quanfangtong.feishu.cn/wiki/RGEVwfT37i5jK3kauqmcNcBQnGg';
export const QFT_HELP_CHANGELOG_URL = 'https://quanfangtong.feishu.cn/wiki/T6powFrASin36HkvSlPcFN1dn0g';

/** 钱包页左菜单（batch-A「我的钱包」已采结构）。 */
export interface QftWalletMenuItem {
  key: string;
  label: string;
  children?: ReadonlyArray<{ key: string; label: string }>;
}

export const QFT_WALLET_MENU: QftWalletMenuItem[] = [
  { key: 'account', label: '钱包账户' },
  { key: 'flows', label: '收支明细' },
  { key: 'summary', label: '财务汇总' },
  {
    key: 'trade',
    label: '交易管理',
    children: [
      { key: 'receipts', label: '收款历史' },
      { key: 'recharges', label: '充值历史' },
      { key: 'withdrawals', label: '提现历史' },
    ],
  },
  {
    key: 'accountManage',
    label: '账户管理',
    children: [
      { key: 'merchant', label: '商户信息' },
      { key: 'channel', label: '支付渠道认证' },
      { key: 'settlement', label: '结算管理' },
      { key: 'payoutVerify', label: '代付验证管理' },
    ],
  },
];

/** 钱包概览四个资金按钮；均未接入，只做界面。 */
export const QFT_WALLET_ACTIONS = ['充值', '收款', '转账(代付)', '提现'] as const;

/** 列表顶部房态药丸读取的统计键。 */
export type QftRoomStatusPillKey =
  | 'totalRooms'
  | 'vacantRooms'
  | 'reservedRooms'
  | 'frozenRooms'
  | 'unleasedRooms'
  | 'leasedRooms'
  | 'expiredRooms';

export interface QftRoomPillCountStatsLike {
  pillCounts?: Partial<Record<QftRoomStatusPillKey, number | null | undefined>>;
  /** 部分统计响应只返回底栏字段时，药丸计数整块缺失。 */
  totalRooms?: number;
  totalSuites?: number;
}

/**
 * 部分统计响应可能只有 totalSuites / totalRooms，没有 pillCounts。
 * 页面状态栏必须容忍缺失：缺失项返回 undefined，让药丸只显示文字，
 * 不能因为 `stats.pillCounts` 为空就抛 TypeError 导致整页白屏。
 */
export function resolveQftRoomPillCount(
  stats: QftRoomPillCountStatsLike | null | undefined,
  key: QftRoomStatusPillKey,
): number | undefined {
  const value = stats?.pillCounts?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 合租底栏「共 N 套|合计 N 间;未租 N 间,已租 N 间」原文形态。 */
export interface QftJointRoomListStats {
  /** 各字段都可缺失：逐字段缺失显示「—」，只有接口真实返回 0 才显示 0。 */
  totalRooms?: number;
  unleasedRooms?: number;
  leasedRooms?: number;
  /** 完整筛选结果中 housingId 的去重数，由服务端统计返回；不能用当前页估算。 */
  totalSuites?: number;
}

function formatJointStatValue(value: number | null | undefined): number | '—' {
  return typeof value === 'number' && Number.isFinite(value) ? value : '—';
}

export function formatJointRoomListMeta(
  stats: QftJointRoomListStats | undefined,
): string {
  // 统计未返回时四项都显示「—」，与金额的缺失口径一致；
  // 只有接口真实返回 0 时才显示 0，不能把缺失补成「共0套、合计0间」。
  if (!stats) return '共—套|合计—间;未租—间,已租—间';
  const suites = formatJointStatValue(stats.totalSuites);
  const rooms = formatJointStatValue(stats.totalRooms);
  const unleased = formatJointStatValue(stats.unleasedRooms);
  const leased = formatJointStatValue(stats.leasedRooms);
  return `共${suites}套|合计${rooms}间;未租${unleased}间,已租${leased}间`;
}

/** 合租底栏金额只读展示：0.00元，不加「¥」，脱敏值原样保留。 */
export function formatJointAggregateMoney(value: string | null | undefined): string {
  if (value == null || value === '') return '—';
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  return `${value}元`;
}

/** 合租左下角汇总原文形态。 */
export function formatJointRoomListSummary(rent: string | null | undefined, deposit: string | null | undefined): string {
  return `【总租客租金:${formatJointAggregateMoney(rent)} | 总租客押金:${formatJointAggregateMoney(deposit)}】`;
}

/**
 * 房态图卡片外观。
 *
 * 冻结不能改写房态顶栏：采集原文里冻结的空置卡仍是粉红空置顶栏，
 * 另外叠加灰色「冻」徽标；否则会把「可租」和灰顶栏同时挂在卡上，前后矛盾。
 */
export function resolveQftRoomCardAppearance(room: {
  leaseState: string;
  isFrozen?: boolean;
}): { barClassName: string; frozenBadge: boolean } {
  const barClassName =
    room.leaseState === 'VACANT'
      ? 'bg-[#f26363]'
      : room.leaseState === 'RESERVED'
        ? 'bg-[#e6a23c]'
        : room.leaseState === 'EXPIRED'
          ? 'bg-[#c53030]'
          : 'bg-[#245ce5]';
  return { barClassName, frozenBadge: Boolean(room.isFrozen) };
}
