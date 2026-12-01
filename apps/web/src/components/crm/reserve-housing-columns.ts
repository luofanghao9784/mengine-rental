/** 储备房源列表列（batch-E 9.1，spec:240）。顺序即全房通截图里的列序，不要重排。 */
export interface ReserveHousingColumnDef {
  key: string;
  label: string;
}

export const RESERVE_HOUSING_COLUMNS: ReserveHousingColumnDef[] = [
  { key: 'storeName', label: '店面' },
  { key: 'areaName', label: '区域' },
  { key: 'propertyAddress', label: '物业地址' },
  { key: 'businessAreaName', label: '商圈' },
  { key: 'doorNumber', label: '门牌号' },
  { key: 'layout', label: '户型' },
  { key: 'buildingArea', label: '建筑面积' },
  { key: 'renovationState', label: '装修情况' },
  { key: 'ownerSurname', label: '业主姓氏' },
  { key: 'expectedPrice', label: '业主报价（元）' },
  { key: 'sourceChannelCode', label: '来源渠道' },
  { key: 'salesmanMemberId', label: '业务员' },
  { key: 'createdAt', label: '录入日期' },
  { key: 'creatorMemberId', label: '录入人员' },
  { key: 'keyNote', label: '钥匙' },
  { key: 'followerMemberId', label: '跟进人' },
  { key: 'auditStatus', label: '房源状态' },
  { key: 'blank', label: '' },
  { key: 'actions', label: '其他操作' },
];

export const RESERVE_HOUSING_COLUMN_LABELS = RESERVE_HOUSING_COLUMNS.map((c) => c.label);

/**
 * 列表自定义可勾选列（batch-E 9.1）。顺序按采集原文，其中「盘源」不是默认列表列，
 * 只在勾选后追加在「房源状态」前；其余默认展示。
 */
export const RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS = [
  { key: 'renovationState', label: '装修情况' },
  { key: 'ownerSurname', label: '业主姓氏' },
  { key: 'sourceChannelCode', label: '来源渠道' },
  { key: 'salesmanMemberId', label: '业务员' },
  { key: 'createdAt', label: '录入日期' },
  { key: 'plateType', label: '盘源' },
  { key: 'creatorMemberId', label: '录入人' },
  { key: 'followerMemberId', label: '跟进人' },
  { key: 'keyNote', label: '钥匙' },
  { key: 'businessAreaName', label: '商圈' },
] as const;

export type ReserveHousingListCustomizeKey = (typeof RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS)[number]['key'];

/** 默认勾选：原始列表已有的 9 列；「盘源」采集时不在默认列表，默认不勾选。 */
export const RESERVE_HOUSING_LIST_CUSTOMIZE_DEFAULT_KEYS: ReserveHousingListCustomizeKey[] =
  RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS.filter((c) => c.key !== 'plateType').map((c) => c.key);

export const RESERVE_HOUSING_LIST_CUSTOMIZE_PROMPT =
  '请勾选需要显示列 本处的列表自定义设置后只针对自己有效，不会影响到其他人';

/** 房源状态下拉：batch-E 筛选原文。列表 0 条，行内取值未采到，不臆造映射。 */
export const RESERVE_HOUSING_STATUS_FILTER_OPTIONS = [
  '未租',
  '已租',
  '已售',
  '暂不租',
  '已拿房成交',
  '已租客签约',
  '已交定',
] as const;

/** 兼容旧导出名；不再表示「待采集」。 */
export const RESERVE_HOUSING_STATUS_OPTIONS_PENDING = RESERVE_HOUSING_STATUS_FILTER_OPTIONS;

/** 装修情况筛选 / 装修类型下拉：batch-E 原文四项。 */
export const RESERVE_HOUSING_RENOVATION_OPTIONS = ['毛坯房', '简装房', '改装房', '精装房'] as const;
export const RESERVE_HOUSING_RENOVATION_OPTIONS_PENDING = RESERVE_HOUSING_RENOVATION_OPTIONS;

/** 来源渠道：batch-E 原文 11 项。 */
export const RESERVE_HOUSING_SOURCE_OPTIONS = [
  '58同城',
  '闲鱼',
  '网上联系',
  '中介介绍',
  '物业或保安介绍',
  '朋友或熟人介绍',
  '自己主动上门',
  '其他租客转介绍',
  '看到我们广告',
  '公众号',
  '小程序',
] as const;

/** 称谓：batch-E 原文 8 项。 */
export const RESERVE_HOUSING_SALUTATION_OPTIONS = [
  '先生【年轻男性】',
  '小姐【年轻女性】',
  '大哥【30-50岁】',
  '女士【30-50岁】',
  '叔叔【50-70岁】',
  '阿姨【50-70岁】',
  '爷爷【70岁以上】',
  '奶奶【70岁以上】',
] as const;

/** 期望付款：batch-E 原文 7 项。 */
export const RESERVE_HOUSING_EXPECTED_PAYMENT_OPTIONS = [
  '月付',
  '二月付',
  '季度付',
  '半年付',
  '年付',
  '二年付',
  '全额支付',
] as const;
export const RESERVE_HOUSING_EXPECTED_PAYMENT_OPTIONS_PENDING = RESERVE_HOUSING_EXPECTED_PAYMENT_OPTIONS;

/** 基本信息：户型间数可选范围。 */
export const RESERVE_HOUSING_ROOM_COUNT_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
export const RESERVE_HOUSING_OTHER_COUNT_OPTIONS = [0, 1, 2, 3, 4, 5] as const;

/** 托管信息：市场情况与租赁人群原文。 */
export const RESERVE_HOUSING_TRUSTEESHIP_MARKET_OPTIONS = [
  '商业核心',
  '学校周边',
  '医院周边',
  '旅游周边',
  '较偏区域',
] as const;
export const RESERVE_HOUSING_TRUSTEESHIP_TENANT_OPTIONS = [
  '不限',
  '上班族',
  '学生族',
  '住家',
  '娱乐行业',
] as const;
export const RESERVE_HOUSING_TRUSTEESHIP_YEAR_SHORTCUTS = ['3年', '5年'] as const;

/** 详细信息各项下拉：batch-E 原文逐字，含「临闹事」「步行20分种以上」。 */
export const RESERVE_HOUSING_DETAIL_OPTIONS = {
  layoutComment: ['方正', '客厅异形', '卧室异形'],
  lighting: ['通透', '整体采光不好', '客厅采光不好', '卧室采光不好', '主卧采光不好', '次卧采光不好'],
  noise: ['安静', '噪音大', '临正街', '临闹事'],
  communityFacilities: ['好', '一般', '无小区环境'],
  busStation: ['步行5分钟内', '步行10分钟内', '步行15分钟内', '步行20分钟内', '步行20分种以上'],
  subwayStation: ['步行5分钟内', '步行10分钟内', '步行15分钟内', '步行20分钟内', '步行20分种以上'],
} as const;

export type ReserveHousingDetailKey = keyof typeof RESERVE_HOUSING_DETAIL_OPTIONS;

/** 兼容旧导出名；不再表示「待采集」。 */
export const RESERVE_HOUSING_DETAIL_OPTIONS_PENDING = RESERVE_HOUSING_DETAIL_OPTIONS;

export const RESERVE_HOUSING_ENTRUST_TYPE_OPTIONS = [
  { value: 'EXCLUSIVE', label: '独家' },
  { value: 'NON_EXCLUSIVE', label: '非独家' },
] as const;

/** 委托信息下半截字段仍未采集；托管信息已按 batch-E 单独补全。 */
export const RESERVE_HOUSING_ENTRUST_PENDING = '其余委托信息待采集';

/** 「保存并下一步」的下一步是什么待采集；内部约定为保存后清空表单继续录入下一套。 */
export const RESERVE_HOUSING_SAVE_AND_NEXT_PENDING = '保存后清空表单，继续录入下一套';

export const RESERVE_HOUSING_CHART_FORM_PENDING = '图表形态待采集，当前用表格 + 数字';

/** 「钥匙」列的含义与取值待采集；当前显示备注原文。 */
export const RESERVE_HOUSING_KEY_MEANING_PENDING = '钥匙含义与取值待采集，当前显示备注原文';

/** 业主报价列表表头原文。 */
export const RESERVE_HOUSING_PRICE_COLUMN_LABEL = '业主报价（元）';

export const RESERVE_HOUSING_EMPTY_TEXT = '暂无数据';

/** 偏好设置左侧四块（batch-E 9.1）。 */
export const RESERVE_HOUSING_PREFERENCE_SECTIONS = [
  { key: 'audit', label: '审核设置' },
  { key: 'protect', label: '私盘保护' },
  { key: 'share', label: '分享隐私' },
  { key: 'other', label: '其他设置' },
] as const;

export const RESERVE_HOUSING_AUDIT_EXPLAIN =
  '有的公司对员工拿房要求严格，每成交一套房屋都需要上级进行审核，审核通过后签署合同，这样能有效避免员工随意乱拿房源。开启这里的拿房审核后，员工可以在电脑端或手机端的储备房源里对房源发起拿房审核，发起后， 上级就能在"审批中心"中进行审核流程。审核通过后，再在该套储备房源中转为正式房源，需要注意的是，当开启拿房审核功能后，所有房源登记必须从储备房源入口录入，整租合租等板块的录入房源将会被禁止。';

export const RESERVE_HOUSING_PRIVATE_PROTECT_EXPLAIN =
  '开启按时间私盘保护保护之后，非本人且无“查看私盘电话或核心信息”权限则不能查看私盘的房东电话信息，如有员工离职，则处于他名下的私盘房源会自动变化为公盘。';

export const RESERVE_HOUSING_SHARE_PRIVACY_TITLE =
  '分享隐私设置【门牌号】支持单独取消或勾选，【座栋/单元】取消时，【门牌号】将跟随取消';

export const RESERVE_HOUSING_SHARE_PRIVACY_EXPLAIN =
  '勾选后通过APP操作分享房源的分享本条分享到微信、朋友圈等，可以隐藏房源信息的门牌号和房间号，避免房源信息泄露。';

export const RESERVE_HOUSING_USER_GUIDE_TITLE = '功能说明';
export const RESERVE_HOUSING_USER_GUIDE_INTRO =
  '储备房源即意向房源，是员工寻找的一些符合公司拿房标准，但是因某些条件未与房东达成一致，处于协商阶段的这类房源。这类房源登记系统之后有助于以后的持续跟进，即使员工离职，其他的人也可以继续跟进， 直至成交。储备房源主要有以下核心功能：';
export const RESERVE_HOUSING_USER_GUIDE_CORE = [
  '1.可设置私盘保护：为尊重和保障业务员的劳动成果，把储备房源设置为一定期限的保护后，该储备房源只有登记的业务员可以随时查看房东的关键信息，非登记人员不可查看该房源的关键信息。 点此设置',
  '2.可开启拿房审核：业务员“只重视数量，不重视质量”的拿房方式会给公司带来巨大的损失，开启拿房审核之后，审批人会对所有的拿房审核进行评估，符合要求的房源才能进行签约。 点此设置',
  '3.拿房签约功能：拿房审核通过之后，直接在储备房源里就能很方便的转到整租管理或者合租管理中去，省去了重新进入整租管理和合租管理登记房东的繁琐操作。',
  '4.跟进提醒：记录和房东沟通的情况，方便随时查看。对于一些关键跟进信息可设置提醒时间，避免错过时间造成房源流失。',
] as const;

/** 操作日志列头（batch-E 9.1）。 */
export const RESERVE_HOUSING_OPERATION_LOG_COLUMNS = [
  '店面',
  '物业地址',
  '门牌号',
  '操作时间',
  '操作终端',
  '操作功能',
  '操作人',
  '备注',
] as const;

/** 右侧四面板标题（batch-E 9.1）。 */
export const RESERVE_HOUSING_PANEL_TITLES = {
  increment: '房源增量分析（全部房源）',
  currentMember: '当前员工录入分析',
  monthlyRanking: '本月录入房源排名分析',
  followUps: '跟进信息',
} as const;

export interface ReserveHousingLayoutInput {
  layoutRooms?: number | null;
  layoutHalls?: number | null;
  layoutBaths?: number | null;
  layoutKitchens?: number | null;
}

/** 户型列：N室N厅N卫N厨；四项全空时返回 null，列表显示「—」。 */
export function formatReserveHousingLayout(input: ReserveHousingLayoutInput): string | null {
  const parts: string[] = [];
  if (input.layoutRooms != null) parts.push(`${input.layoutRooms}室`);
  if (input.layoutHalls != null) parts.push(`${input.layoutHalls}厅`);
  if (input.layoutBaths != null) parts.push(`${input.layoutBaths}卫`);
  if (input.layoutKitchens != null) parts.push(`${input.layoutKitchens}厨`);
  return parts.length > 0 ? parts.join('') : null;
}

/** 适合业态列的展示文案：库里存原文值，遇到未知值原样显示。 */
export function formatReserveHousingSuitableTypes(types: readonly string[] | null | undefined): string[] {
  if (!types || types.length === 0) return [];
  return types.map((t) => RESERVE_HOUSING_SUITABLE_TYPES.find((o) => o.value === t)?.label ?? t);
}

export function reserveHousingSuitableTypeForBusinessType(businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT'): string {
  return businessType === 'WHOLE' ? '整租' : businessType === 'JOINT' ? '合租' : '集中';
}

/** 适合业态按原文三选一：整租 / 合租 / 普租。 */
export const RESERVE_HOUSING_SUITABLE_TYPES = [
  { value: 'WHOLE', label: '整租' },
  { value: 'JOINT', label: '合租' },
  { value: 'GENERAL', label: '普租' },
] as const;

export type ReserveHousingSuitableType = (typeof RESERVE_HOUSING_SUITABLE_TYPES)[number]['value'];

const RENOVATION_LEGACY_LABELS: Record<string, string> = {
  毛坯: '毛坯房',
  简装: '简装房',
  改装: '改装房',
  精装: '精装房',
};

/** 装修情况展示：新值原样，旧系统「毛坯 / 简装 / 精装」折成 batch-E 四项文案。 */
export function formatReserveHousingRenovationState(value: string | null | undefined): string | null {
  if (!value) return null;
  if ((RESERVE_HOUSING_RENOVATION_OPTIONS as readonly string[]).includes(value)) return value;
  return RENOVATION_LEGACY_LABELS[value] ?? value;
}

const SOURCE_LEGACY_LABELS: Record<string, string> = {
  '58': '58同城',
  mini_program: '小程序',
  miniapp: '小程序',
  official_account: '公众号',
  intermediary: '中介介绍',
  friend_referral: '朋友或熟人介绍',
  online: '网上联系',
  walk_in: '自己主动上门',
  other: '其他渠道',
};

/** 来源渠道展示：新值原样；旧系统英文码映射到采集原文，未知码原样保留。 */
export function formatReserveHousingSourceChannel(value: string | null | undefined): string | null {
  if (!value) return null;
  if ((RESERVE_HOUSING_SOURCE_OPTIONS as readonly string[]).includes(value)) return value;
  return SOURCE_LEGACY_LABELS[value] ?? value;
}

/** 详细信息显示：值已经是采集原文，直接原样展示，未知值也原样保留。 */
export function formatReserveHousingDetailValue(value: string | null | undefined): string {
  return value ?? '';
}
