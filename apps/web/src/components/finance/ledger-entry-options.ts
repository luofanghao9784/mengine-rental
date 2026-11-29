/**
 * D22 财务页头「记账」弹窗的选项字典。
 * 来源：collect/batch-D.md 第 3 节；「其他类支出…普租支出」的子项按同文件 5.1 订正，
 * 不把采集时残留的「办公用品采购 / 维修用品采购 / 家具电器采购」当成真实子项。
 */

export type LedgerDirection = 'RECEIVABLE' | 'PAYABLE';

export const LEDGER_BUSINESS_TYPE_OPTIONS = [
  { value: 'WHOLE', label: '整租' },
  { value: 'JOINT', label: '合租' },
  { value: 'CENTRALIZED', label: '集中' },
  { value: 'OTHER', label: '其他' },
] as const;

export const LEDGER_COUNTERPARTY_TYPE_OPTIONS = [
  { value: 'TENANT', label: '租客' },
  { value: 'LANDLORD', label: '房东' },
  { value: 'STAFF', label: '员工' },
  { value: 'STORE', label: '店面' },
  { value: 'OTHER', label: '其他' },
] as const;

export type LedgerDetailGroup = {
  label: string;
  items: string[];
};

const COMMON_DETAIL_GROUPS: LedgerDetailGroup[] = [
  { label: '房东其他扣款', items: ['物业费', '水费', '电费', '气费'] },
  { label: '租客其他付费', items: ['物管费', '服务费', '预存费', '中介费', '宽带费'] },
  { label: '支付房东其他费', items: ['物业费', '暖气费', '电费'] },
  { label: '水电缴费项目', items: ['水费', '电费', '气费', '热水费'] },
  {
    label: '其他收支项目',
    items: ['公司其他收支', '分公司款项往来', '公司物品配置', '预支工资', '预支工资还款'],
  },
];

export function ledgerDetailGroups(direction: LedgerDirection): LedgerDetailGroup[] {
  const first: LedgerDetailGroup = {
    label: direction === 'RECEIVABLE' ? '收入种类' : '支出种类',
    items: [],
  };
  return [first, ...COMMON_DETAIL_GROUPS];
}

export type LedgerReasonCategory = {
  label: string;
  items: string[];
};

export const LEDGER_RECEIVABLE_REASON_CATEGORIES: LedgerReasonCategory[] = [
  {
    label: '房租或押金类收入',
    items: [
      '房租费（中途房租费）',
      '租客交房租',
      '首次签约房租',
      '租客交欠款',
      '租客交押金',
      '租客交定金',
      '金融机构支付的房租',
      '换房服务费',
      '转租服务费',
      '续签合同首次交房租',
      '房东交欠款',
      '日租房租金',
      '在线收入服务费',
      '逾期费',
      '免租金',
      '分期到款',
      '租客违约盈利',
      '企业租赁收入',
      '拆分服务费',
    ],
  },
  { label: '欠款类收入', items: ['租客交欠款', '房东交欠款'] },
  {
    label: '能源费用类收入',
    items: [
      '能源预存费',
      '收视费',
      '智能电表充值',
      '水电气费',
      '智能水表充值',
      '宽带费',
      '物管费',
      '水费',
      '电费',
      '气费',
      '服务费',
      '热水费',
    ],
  },
  { label: '装修类退款收入', items: ['退还装修保证金'] },
  { label: '股东类收入', items: ['股东入账', '股东归还借款'] },
  { label: '维修收费类收入', items: ['换锁芯', '收房东维修费', '收租客维修费'] },
  { label: '公司卖日常用品给客户', items: ['处理旧家具电器'] },
  { label: '未知收入', items: ['账上多无名账款'] },
  { label: '其他类收入', items: ['向分公司借款', '分公司还款', '中介费', '员工还款'] },
  { label: '分公司款项来往', items: ['分公司还款', '向分公司借款'] },
  {
    label: '房东退房类收入',
    items: ['房东正常退房退押金及房租', '房东非正常退房退押金及房租'],
  },
  { label: '普租收入', items: ['普租租客佣金', '普租业主佣金', '普租定金'] },
];

export const LEDGER_PAYABLE_REASON_CATEGORIES: LedgerReasonCategory[] = [
  {
    label: '房租或押金类支出',
    items: [
      '托管定金',
      '交给房东租金',
      '退租客押金或房租',
      '交给房东押金',
      '房租费（中途房东收款）',
      '续约房屋租金',
      '首次签约交房租',
      '还房东欠款',
      '退租客定金',
      '分期金融机构扣利息',
      '退款给金融机构',
      '抵扣定金',
      '抵扣代金券',
      '在线支付服务费',
      '还租客欠款',
      '退租客房租',
      '退租客押金',
    ],
  },
  { label: '欠款类支出', items: ['还房东欠款', '还租客欠款'] },
  {
    label: '能源费用类支出',
    items: ['托管房间的水费', '托管房间的气费', '托管房间的电费', '宽带费', '托管房间的物管费', '收视费', '热水费'],
  },
  {
    label: '装修类支出',
    items: [
      '装修保证金',
      '各种材料费',
      '出渣费',
      '人工工资',
      '其他杂费',
      '搬运费',
      '还款给供应商',
      '装修款',
      '隔墙费',
      '刷墙费',
      '窗帘费',
    ],
  },
  {
    label: '维修类支出',
    items: [
      '应租客承担的维修费',
      '应业主承担的维修费',
      '公司和房东共同承担的维修费',
      '公司和租客共同承担的维修费',
      '保洁费',
      '应该公司承担的维修费',
    ],
  },
  {
    label: '薪酬奖金类支出',
    items: ['员工借支', '各种奖金', '各种提成', '本公司员工工资', '支付给中介或物管中介费'],
  },
  { label: '物品增配', items: ['公司承担配置费用', '业主承担配置费用'] },
  { label: '采购类支出', items: ['办公用品采购', '维修用品采购', '家具电器采购'] },
  // 5.1 订正：其他类支出在计划表单中为空、无子项；记账弹窗采集到的三项采购是残留。
  { label: '其他类支出', items: [] },
  { label: '分公司款项往来', items: ['还款给分公司', '借款给分公司'] },
  { label: '股东类支出', items: ['股东分红', '股东借款'] },
  {
    label: '房东退房类支出',
    items: ['房东正常退房补给房东房租', '房东非正常退房补给房东房租'],
  },
  { label: '代付支出服务费', items: ['代付支出服务费'] },
  { label: '普租支出', items: ['普租抵扣定金'] },
];

export function ledgerReasonCategories(direction: LedgerDirection): LedgerReasonCategory[] {
  return direction === 'RECEIVABLE'
    ? LEDGER_RECEIVABLE_REASON_CATEGORIES
    : LEDGER_PAYABLE_REASON_CATEGORIES;
}

/** 交易方式：支模式按采集原文；收模式完整下拉待采集，本 PR 仅补线上收款触发 D20 口径。 */
export const LEDGER_PAYABLE_TRADE_METHOD_OPTIONS = [
  { value: 'bank_transfer', label: '银行渠道收付' },
  { value: 'cash', label: '现金' },
  { value: 'wechat_pay', label: '微信' },
  { value: 'alipay', label: '支付宝' },
  { value: 'online_payment', label: '线上付款' },
  { value: 'other', label: '其他' },
  { value: 'qr_code', label: '二维码' },
  { value: 'file_payout', label: '文件代付' },
];

export function ledgerTradeMethodOptions(direction: LedgerDirection) {
  if (direction === 'PAYABLE') return LEDGER_PAYABLE_TRADE_METHOD_OPTIONS;
  return [
    { value: 'online_collect', label: '线上收款' },
    ...LEDGER_PAYABLE_TRADE_METHOD_OPTIONS.filter((option) => option.value !== 'online_payment'),
  ];
}
