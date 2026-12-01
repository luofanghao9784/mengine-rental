export type QftRentColumnKey = string;

export interface QftRentColumnDef {
  key: QftRentColumnKey;
  label: string;
  visible: boolean;
  /**
   * 未采到列设置原图的旧列（如「房源管家」「水电欠费」）。
   * 保留用于兼容历史存档与表格渲染，但默认不可见，且不进入已采列设置顺序。
   */
  pendingCollection?: boolean;
}

export type QftRentBusinessType = 'WHOLE' | 'JOINT' | 'CENTRALIZED';

/** 整租列表列（规格 §1） */
export const QFT_WHOLE_COLUMNS: QftRentColumnDef[] = [
  { key: 'storeName', label: '店面', visible: true },
  { key: 'propertyAddress', label: '物业地址', visible: true },
  { key: 'doorNumber', label: '门牌号', visible: true },
  { key: 'huxing', label: '户型', visible: true },
  { key: 'totalAreaSqm', label: '建筑面积', visible: true },
  { key: 'activeTenantNameMasked', label: '租客姓名', visible: true },
  { key: 'houseTags', label: '特色标签', visible: true },
  { key: 'leaseTerm', label: '租赁期限', visible: true },
  { key: 'salesmanName', label: '业务人员', visible: true },
  { key: 'earnestAmount', label: '定金', visible: true },
  { key: 'vacantDays', label: '空置期', visible: true },
  { key: 'entrustMode', label: '委托模式', visible: false, pendingCollection: true },
  { key: 'helperName', label: '协助人员', visible: false, pendingCollection: true },
  { key: 'roomButlerName', label: '出房管家', visible: false, pendingCollection: true },
  { key: 'butlerName', label: '房源管家', visible: false, pendingCollection: true },
  { key: 'houseCode', label: '房源编号', visible: false },
  { key: 'areaName', label: '区域', visible: false },
  { key: 'ownerFloorPrice', label: '收房价格', visible: false },
  { key: 'activeTenantPhoneMasked', label: '联系电话', visible: false },
  { key: 'activeLeasePrice', label: '出房价格', visible: false },
  { key: 'activeContractDeposit', label: '押金', visible: false },
  { key: 'activeContractStart', label: '开始时间', visible: false },
  { key: 'activeContractEnd', label: '到期时间', visible: false },
  { key: 'activeGiveDays', label: '赠送天数', visible: false },
  { key: 'totalRentDays', label: '累计租期', visible: false },
  { key: 'activePaymentMethod', label: '缴费方式', visible: false },
  { key: 'activeContractNature', label: '合同性质', visible: false },
  { key: 'smartDevices', label: '智能设备', visible: false },
  { key: 'lowPriceAmount', label: '底价', visible: false },
  { key: 'pricingAmount', label: '定价', visible: false },
  { key: 'listingPromotion', label: '房源推广', visible: false },
  { key: 'wegArrearsDays', label: '水电欠费', visible: false, pendingCollection: true },
  { key: 'auditStatus', label: '审核', visible: false },
  { key: 'verifyStatus', label: '核验状态', visible: false },
];

/** 合租列表列（规格 §2） */
export const QFT_JOINT_COLUMNS: QftRentColumnDef[] = [
  { key: 'storeName', label: '店面', visible: true },
  { key: 'doorNumber', label: '门牌号', visible: true },
  { key: 'roomNumber', label: '房间号', visible: true },
  { key: 'hasPrivateBath', label: '卫生间', visible: true },
  { key: 'hasBalcony', label: '阳台', visible: true },
  { key: 'roomTypeName', label: '房型', visible: true },
  { key: 'insideAreaSqm', label: '套内面积', visible: true },
  { key: 'activeTenantNameMasked', label: '租客姓名', visible: true },
  { key: 'houseTags', label: '特色标签', visible: true },
  { key: 'leaseTerm', label: '租赁期限', visible: true },
  { key: 'salesmanName', label: '业务人员', visible: true },
  { key: 'earnestAmount', label: '定金', visible: true },
  { key: 'vacantDays', label: '空置期', visible: true },
  { key: 'entrustMode', label: '委托模式', visible: false, pendingCollection: true },
  { key: 'publicImages', label: '公区图片', visible: false, pendingCollection: true },
  { key: 'helperName', label: '协助人员', visible: false, pendingCollection: true },
  { key: 'roomButlerName', label: '出房管家', visible: false, pendingCollection: true },
  { key: 'butlerName', label: '房源管家', visible: false, pendingCollection: true },
  { key: 'houseCode', label: '房源编号', visible: false },
  { key: 'areaName', label: '区域', visible: false },
  { key: 'propertyAddress', label: '物业地址', visible: false },
  { key: 'hasAirConditioner', label: '空调', visible: false },
  { key: 'activeTenantPhoneMasked', label: '联系电话', visible: false },
  { key: 'gender', label: '性别', visible: false },
  { key: 'age', label: '年龄', visible: false },
  { key: 'activeLeasePrice', label: '出房价格', visible: false },
  { key: 'activeContractDeposit', label: '押金', visible: false },
  { key: 'activeContractStart', label: '开始时间', visible: false },
  { key: 'activeContractEnd', label: '结束时间', visible: false },
  { key: 'activeGiveDays', label: '赠送天数', visible: false },
  { key: 'totalRentDays', label: '累计租期', visible: false },
  { key: 'activePaymentMethod', label: '缴费方式', visible: false },
  { key: 'activeContractNature', label: '合同性质', visible: false },
  { key: 'smartDevices', label: '智能设备', visible: false },
  { key: 'lowPriceAmount', label: '底价', visible: false },
  { key: 'pricingAmount', label: '定价', visible: false },
  { key: 'listingPromotion', label: '房源推广', visible: false },
  { key: 'ownerFloorPrice', label: '收房底价', visible: false, pendingCollection: true },
  { key: 'wegArrearsDays', label: '水电欠费', visible: false, pendingCollection: true },
  { key: 'auditStatus', label: '审核', visible: false },
  { key: 'verifyStatus', label: '核验状态', visible: false },
  { key: 'flags', label: '房态标记', visible: false, pendingCollection: true },
];

/**
 * 集中列表列（规格 §3.1，CE-03）。
 *
 * 必须显式写出顺序：全房通原图默认列序是
 * 店面 → 物业地址 → 门牌号 → 户型 → 租客姓名 → 特色标签 → 租赁期限 → 定金 → 空置期 → 业务人员 → 操作。
 * 「操作」列由表格单独渲染，不在这里；这里的前 10 项与默认可见列一一对应。
 * 以前用合租列过滤得到，实际顺序是「店面、门牌号、租客姓名……」且物业地址 / 户型沉到后面。
 *
 * 后半段保留全部可选列（含旧版本存档里可能出现的 key），仅默认不可见；
 * `mergeSavedColumnConfig` 仍按 key 合并用户已保存的可见性，不会重置或报错。
 */
export const QFT_CENTRALIZED_COLUMNS: QftRentColumnDef[] = [
  // —— 默认可见（顺序即全房通默认列序）——
  { key: 'storeName', label: '店面', visible: true },
  { key: 'propertyAddress', label: '物业地址', visible: true },
  { key: 'doorNumber', label: '门牌号', visible: true },
  { key: 'huxing', label: '户型', visible: true },
  { key: 'activeTenantNameMasked', label: '租客姓名', visible: true },
  { key: 'houseTags', label: '特色标签', visible: true },
  { key: 'leaseTerm', label: '租赁期限', visible: true },
  { key: 'earnestAmount', label: '定金', visible: true },
  { key: 'vacantDays', label: '空置期', visible: true },
  { key: 'salesmanName', label: '业务人员', visible: true },
  // —— 可选列（默认隐藏）——
  { key: 'entrustMode', label: '委托模式', visible: false, pendingCollection: true },
  { key: 'roomNumber', label: '房间号', visible: false, pendingCollection: true },
  { key: 'roomTypeName', label: '房型', visible: false, pendingCollection: true },
  { key: 'hasPrivateBath', label: '卫生间', visible: false, pendingCollection: true },
  { key: 'hasBalcony', label: '阳台', visible: false, pendingCollection: true },
  { key: 'hasAirConditioner', label: '空调', visible: false, pendingCollection: true },
  { key: 'insideAreaSqm', label: '套内面积', visible: false, pendingCollection: true },
  { key: 'totalAreaSqm', label: '建筑面积', visible: false },
  { key: 'publicImages', label: '公区图片', visible: false, pendingCollection: true },
  { key: 'helperName', label: '协助人员', visible: false, pendingCollection: true },
  { key: 'roomButlerName', label: '出房管家', visible: false, pendingCollection: true },
  { key: 'butlerName', label: '房源管家', visible: false, pendingCollection: true },
  { key: 'houseCode', label: '房源编号', visible: false, pendingCollection: true },
  { key: 'areaName', label: '区域', visible: false },
  { key: 'activeTenantPhoneMasked', label: '联系电话', visible: false, pendingCollection: true },
  { key: 'activeLeasePrice', label: '出房价格', visible: false },
  { key: 'activeContractDeposit', label: '押金', visible: false },
  { key: 'activeContractStart', label: '开始时间', visible: false },
  { key: 'activeContractEnd', label: '到期时间', visible: false },
  { key: 'activeGiveDays', label: '赠送天数', visible: false },
  { key: 'totalRentDays', label: '累计租期', visible: false },
  { key: 'activePaymentMethod', label: '缴费方式', visible: false },
  { key: 'activeContractNature', label: '合同性质', visible: false },
  { key: 'smartDevices', label: '智能设备', visible: false },
  { key: 'lowPriceAmount', label: '底价', visible: false },
  { key: 'pricingAmount', label: '定价', visible: false },
  { key: 'listingPromotion', label: '房源推广', visible: false },
  { key: 'orientation', label: '朝向', visible: false },
  { key: 'decorationState', label: '装修状态', visible: false },
  { key: 'broadband', label: '宽带', visible: false },
  { key: 'ownerFloorPrice', label: '收房底价', visible: false, pendingCollection: true },
  { key: 'wegArrearsDays', label: '水电欠费', visible: false, pendingCollection: true },
  { key: 'auditStatus', label: '审核', visible: false },
  { key: 'verifyStatus', label: '核验状态', visible: false },
  { key: 'flags', label: '房态标记', visible: false, pendingCollection: true },
];

/**
 * 列设置弹层的可选列顺序（batch-A 原文逐项）。
 *
 * 与默认可见列分开：默认列序仍按列表实测（整租店面在前、合租房间号在前），
 * 列设置弹层则按采集到的「最多冻结5个」弹层原文顺序展示全部可选列。
 */
export const QFT_WHOLE_COLUMN_OPTION_KEYS = [
  'houseCode',
  'storeName',
  'areaName',
  'propertyAddress',
  'doorNumber',
  'huxing',
  'totalAreaSqm',
  'ownerFloorPrice',
  'activeTenantNameMasked',
  'activeTenantPhoneMasked',
  'houseTags',
  'activeLeasePrice',
  'activeContractDeposit',
  'activeContractStart',
  'activeContractEnd',
  'leaseTerm',
  'activeGiveDays',
  'totalRentDays',
  'activePaymentMethod',
  'activeContractNature',
  'smartDevices',
  'salesmanName',
  'lowPriceAmount',
  'pricingAmount',
  'earnestAmount',
  'listingPromotion',
  'vacantDays',
  'auditStatus',
  'verifyStatus',
] as const;

export const QFT_JOINT_COLUMN_OPTION_KEYS = [
  'houseCode',
  'areaName',
  'storeName',
  'propertyAddress',
  'doorNumber',
  'roomNumber',
  'hasPrivateBath',
  'hasBalcony',
  'hasAirConditioner',
  'roomTypeName',
  'insideAreaSqm',
  'activeTenantNameMasked',
  'activeTenantPhoneMasked',
  'houseTags',
  'gender',
  'age',
  'activeLeasePrice',
  'activeContractDeposit',
  'activeContractStart',
  'activeContractEnd',
  'activeGiveDays',
  'leaseTerm',
  'totalRentDays',
  'activePaymentMethod',
  'activeContractNature',
  'salesmanName',
  'smartDevices',
  'lowPriceAmount',
  'pricingAmount',
  'earnestAmount',
  'listingPromotion',
  'vacantDays',
  'auditStatus',
  'verifyStatus',
] as const;

export const QFT_CENTRALIZED_COLUMN_OPTION_KEYS = [
  'storeName',
  'areaName',
  'propertyAddress',
  'doorNumber',
  'totalAreaSqm',
  'huxing',
  'activeTenantNameMasked',
  'houseTags',
  'activeLeasePrice',
  'activeContractDeposit',
  'activeContractStart',
  'activeContractEnd',
  'activeGiveDays',
  'leaseTerm',
  'totalRentDays',
  'activePaymentMethod',
  'activeContractNature',
  'salesmanName',
  'smartDevices',
  'lowPriceAmount',
  'pricingAmount',
  'earnestAmount',
  'listingPromotion',
  'orientation',
  'vacantDays',
  'decorationState',
  'broadband',
  'auditStatus',
  'verifyStatus',
] as const;

export function resolveQftRentColumnOptionKeys(businessType: QftRentBusinessType): readonly string[] {
  if (businessType === 'WHOLE') return QFT_WHOLE_COLUMN_OPTION_KEYS;
  if (businessType === 'CENTRALIZED') return QFT_CENTRALIZED_COLUMN_OPTION_KEYS;
  return QFT_JOINT_COLUMN_OPTION_KEYS;
}

/**
 * 列设置弹层的列名。
 *
 * 集中列表头采集为「业务人员」，列设置弹层采集为「业务员」；
 * 两处原文不同，默认列序保持表头口径，列设置只覆盖显示名。
 */
export function resolveQftColumnSettingsLabel(key: string, businessType: QftRentBusinessType): string {
  if (businessType === 'CENTRALIZED' && key === 'salesmanName') return '业务员';
  return resolveQftRentColumns(businessType).find((column) => column.key === key)?.label ?? key;
}

/**
 * 列设置弹层只展示已采原图列（整租 29 / 合租 34 / 集中 29），
 * 旧存档遗留但原图没有的列单独归入 pending，由弹层标「待采集」。
 */
export function partitionQftRentColumnsForSettings(
  columns: QftRentColumnDef[],
  businessType: QftRentBusinessType,
): { collected: QftRentColumnDef[]; pending: QftRentColumnDef[] } {
  const order = resolveQftRentColumnOptionKeys(businessType);
  const rank = new Map(order.map((key, index) => [key, index]));
  const collected: QftRentColumnDef[] = [];
  const pending: QftRentColumnDef[] = [];
  for (const column of columns) {
    if (column.pendingCollection || !rank.has(column.key)) pending.push(column);
    else collected.push(column);
  }
  collected.sort((left, right) => (rank.get(left.key) ?? 0) - (rank.get(right.key) ?? 0));
  return {
    collected: collected.map((column) => ({
      ...column,
      label: resolveQftColumnSettingsLabel(column.key, businessType),
    })),
    pending: pending.map((column) => ({ ...column })),
  };
}

/** 按 batch-A 列设置顺序排序；只返回已采原图列，旧存档列不再追加进已采顺序。 */
export function sortQftRentColumnsForSettings(
  columns: QftRentColumnDef[],
  businessType: QftRentBusinessType,
): QftRentColumnDef[] {
  return partitionQftRentColumnsForSettings(columns, businessType).collected;
}

/**
 * 表格实际冻结的可见列（按表头可见顺序取前 N 列）。
 * 列设置弹层必须用同一组 key 打图钉，不能按弹层自己的展示顺序标记。
 */
export function resolveQftFrozenVisibleColumnKeys(
  columns: QftRentColumnDef[],
  frozenColCount: number,
): string[] {
  if (!Number.isFinite(frozenColCount) || frozenColCount <= 0) return [];
  return columns
    .filter((column) => column.visible)
    .slice(0, Math.trunc(frozenColCount))
    .map((column) => column.key);
}

export function resolveQftRentColumns(businessType: QftRentBusinessType): QftRentColumnDef[] {
  if (businessType === 'WHOLE') return QFT_WHOLE_COLUMNS;
  if (businessType === 'CENTRALIZED') return QFT_CENTRALIZED_COLUMNS;
  return QFT_JOINT_COLUMNS;
}

/** 合并服务端保存的列配置，保留历史中存在但新规格未声明的可选列 */
export function mergeSavedColumnConfig(
  baseColumns: QftRentColumnDef[],
  saved: QftRentColumnDef[] | undefined,
): QftRentColumnDef[] {
  if (!saved?.length) return baseColumns;
  const baseKeySet = new Set(baseColumns.map((c) => c.key));
  const savedMap = new Map(saved.map((c) => [c.key, c]));
  const merged = baseColumns.map((c) => ({
    ...c,
    visible: savedMap.has(c.key) ? Boolean(savedMap.get(c.key)!.visible) : c.visible,
    label: savedMap.get(c.key)?.label ?? c.label,
  }));
  for (const col of saved) {
    if (!baseKeySet.has(col.key)) {
      merged.push({ key: col.key, label: col.label, visible: col.visible, pendingCollection: true });
    }
  }
  return merged;
}

/** 规格要求的默认可见列标签（用于单测与文档对照） */
export const QFT_SPEC_VISIBLE_LABELS: Record<'WHOLE' | 'JOINT' | 'CENTRALIZED', string[]> = {
  WHOLE: ['店面', '物业地址', '门牌号', '户型', '建筑面积', '租客姓名', '特色标签', '租赁期限', '业务人员', '定金', '空置期'],
  JOINT: ['店面', '门牌号', '房间号', '卫生间', '阳台', '房型', '套内面积', '租客姓名', '特色标签', '租赁期限', '业务人员', '定金', '空置期'],
  CENTRALIZED: ['店面', '物业地址', '门牌号', '户型', '租客姓名', '特色标签', '租赁期限', '定金', '空置期', '业务人员'],
};