'use client';

export const ROW_DENSITY_LABELS: Record<'COMPACT' | 'DEFAULT' | 'RELAXED', string> = {
  COMPACT: '紧凑型',
  DEFAULT: '标准型',
  RELAXED: '宽松型',
};

export const ENTRUST_TYPE_LABELS: Record<'LEASED_FROM_LANDLORD' | 'SELF_OWNED', string> = {
  LEASED_FROM_LANDLORD: '租赁他人物业',
  SELF_OWNED: '自持物业',
};

export const COUNTERPARTY_NATURE_LABELS: Record<'PERSONAL' | 'ENTERPRISE', string> = {
  PERSONAL: '个人',
  ENTERPRISE: '企业',
};

export const CONTRACT_MEDIUM_LABELS: Record<'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE' | 'ENTRUST_MANAGED', string> = {
  STANDARD_ELECTRONIC: '电子合同',
  PAPER_ARCHIVE: '纸质合同',
  ENTRUST_MANAGED: '托管电子合同',
};

export const CERT_TYPE_LABELS: Record<string, string> = {
  ID_CARD: '身份证',
  PASSPORT: '护照',
  HK_MACAU_PASS: '港澳通行证',
  TAIWAN_PASS: '台胞证',
  FOREIGN_PERMIT: '外国人永久居留证',
  OTHER: '其他证件',
};

export const PROPERTY_OWNERSHIP_TYPE_LABELS: Array<{ value: string; label: string }> = [
  { value: '不动产权证', label: '不动产权证' },
  { value: '房产证', label: '房产证' },
  { value: '购房合同', label: '购房合同' },
  { value: '其他证明', label: '其他证明' },
];

export const DECORATION_STATE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'FINE', label: '精装' },
  { value: 'SIMPLE', label: '简装' },
  { value: 'ROUGH', label: '毛坯' },
  { value: 'NEW', label: '新装待配置' },
];

export const DECORATION_STATE_LABELS: Record<string, string> = Object.fromEntries(
  DECORATION_STATE_OPTIONS.map((option) => [option.value, option.label]),
);

/** 列表「装修状态」列只展示中文；未知码原样保留，缺失显示「—」。 */
export function resolveDecorationStateLabel(value: string | null | undefined): string {
  if (!value) return '—';
  return DECORATION_STATE_LABELS[value] ?? value;
}

/**
 * 登记房东弹窗「房屋类型」选项（规格 1.1 / 第二轮 C）。
 * 注意：这是房屋类型，不是「装修状态」；装修状态另见 DECORATION_STATE_OPTIONS。
 */
export const HOUSING_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '毛坯房', label: '毛坯房' },
  { value: '简装房', label: '简装房' },
  { value: '改装房', label: '改装房' },
  { value: '精装房', label: '精装房' },
];

export const PRICE_UNIT_LABELS: Record<'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY', string> = {
  PER_MONTH: '元/月',
  PER_SQM_MONTH: '元/㎡/月',
  PER_HALF_MONTH: '元/半月',
  PER_DAY: '元/天',
};

export const PAYMENT_PERIOD_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: '月付' },
  { value: 2, label: '二月付' },
  { value: 3, label: '季付' },
  { value: 4, label: '四月付' },
  { value: 6, label: '半年付' },
  { value: 12, label: '年付' },
  { value: 24, label: '二年付' },
  { value: 36, label: '三年付' },
  { value: 48, label: '四年付' },
  { value: 0, label: '全额支付' },
];

export const PAYMENT_PERIOD_CODE_LABELS: Record<string, string> = {
  '1': '月付',
  '2': '二月付',
  '3': '季付',
  '4': '四月付',
  '6': '半年付',
  '12': '年付',
  '24': '二年付',
  '36': '三年付',
  '48': '四年付',
  '49': '半月付',
  '50': '按天付',
  monthly: '月付',
  quarterly: '季付',
  half_yearly: '半年付',
  semi_annual: '半年付',
  yearly: '年付',
  annual: '年付',
  one_time: '全额支付',
  '0': '全额支付',
  '-1': '不规则缴费',
};

export const PAY_DAY_TYPE_LABELS: Record<'ADVANCE' | 'POSTPONE' | 'FIXED', string> = {
  ADVANCE: '提前',
  FIXED: '固定',
  POSTPONE: '延后',
};

export const RENT_FREE_MODE_LABELS: Record<number, string> = {
  0: '无免租期',
  1: '首次扣除',
  2: '分摊每年',
  3: '不规则扣除',
  4: '合同外甩前置',
  5: '合同外甩后置',
};

export const ESCALATION_TYPE_LABELS: Record<number, string> = {
  0: '无递增',
  1: '按比例递增',
  2: '按金额递增',
  3: '不规则递增',
};

export const LANDLORD_REPAIR_PLAN_LABELS: Record<number, string> = {
  1: '房东自行承担维修',
  2: '合同结束延长时间',
  3: '首次房租扣现金',
  4: '公司全部承担',
  5: '房东每年支付',
};

/**
 * 维修方案金额框联动（规格 1.1 第二轮 C）。
 * editable=false 时金额框禁用且不提交金额；unit 为界面单位。
 */
export const LANDLORD_REPAIR_PLAN_AMOUNT_CONFIG: Record<
  number,
  { editable: boolean; unit: string; field: 'amount' | 'days' }
> = {
  1: { editable: false, unit: '元', field: 'amount' },
  2: { editable: true, unit: '天', field: 'days' },
  3: { editable: true, unit: '元', field: 'amount' },
  4: { editable: false, unit: '元', field: 'amount' },
  5: { editable: true, unit: '元/年', field: 'amount' },
};

export const COST_METHOD_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: '随首期账单一次性收取' },
  { value: 2, label: '随首期账单一次性退还' },
  { value: 3, label: '每期随租金周期收取' },
  { value: 4, label: '每1个月收取一次' },
  { value: 5, label: '每2个月收取一次' },
  { value: 6, label: '每3个月收取一次' },
  { value: 9, label: '每6个月收取一次' },
  { value: 15, label: '每12个月收取一次' },
];

export const LANDLORD_OTHER_FEE_METHOD_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: '一次性支付给房东（追加）' },
  { value: 2, label: '一次性从房东扣除' },
  { value: 3, label: '每期追加支付' },
  { value: 4, label: '每期从账单扣除' },
];

export const BANK_LIST_OPTIONS: string[] = [
  '中国工商银行',
  '中国建设银行',
  '中国农业银行',
  '中国银行',
  '招商银行',
  '交通银行',
  '中国邮政储蓄银行',
  '中信银行',
  '浦发银行',
  '兴业银行',
  '民生银行',
  '平安银行',
  '光大银行',
  '华夏银行',
];

export const STAFF_ROLE_FILTER_LABELS: Record<string, string> = {
  salesman: '业务员',
  butler: '管家',
  roomButler: '出房管家',
  takeoverSalesman: '收房业务员',
  helper: '协助人员',
};

export const SALESMAN_CHANGE_SCOPE_LABELS: Record<'LANDLORD' | 'ROOM' | 'BOTH', string> = {
  LANDLORD: '收房侧（房东房源）',
  ROOM: '出房侧（房间租客）',
  BOTH: '收房 + 出房全部',
};

export const BUTLER_COVER_LABELS: Record<1 | 2, string> = {
  1: '覆盖同物业已有管家，全部改为该管家',
  2: '只改未设管家的，其他不变',
};

export const BUTLER_INSERT_TYPE_LABELS: Record<number, string> = {
  0: '清空',
  1: '保存到本条',
  2: '保存到本小区',
  3: '替换原管家所有房源',
};

export const TRANSFER_TARGET_TYPE_LABELS: Record<1 | 2, string> = {
  1: '转移本店房源',
  2: '转移本组房源',
};

export const USE_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '居住', label: '居住' },
  { value: '办公', label: '办公' },
  { value: '商住', label: '商住' },
  { value: '宿舍', label: '员工宿舍' },
];

export const EXTENDED_AUDIT_ACTION_LABELS: Record<string, string> = {
  ROOM_PRICE_UPDATED: '单间调价',
  ROOM_BATCH_PRICING: '批量调价',
  ROOM_FLAGS_UPDATED: '房态打标/洁净/锁房变更',
  ROOM_INFO_UPDATED: '房间基础信息修改',
  ROOM_MEDIA_UPLOADED: '上传房源媒体',
  ROOM_MEDIA_DELETED: '删除房源媒体',
  ROOM_STAFF_UPDATED: '调整房间归属员工',
  HOUSING_STAFF_UPDATED: '调整房源归属员工',
  ROOM_BUTLER_ASSIGNED: '分配出房管家',
  ROOM_BUTLER_CLEARED: '清空出房管家',
  HOUSING_BUTLER_ASSIGNED: '分配房源管家',
  HOUSING_BUTLER_CLEARED: '清空房源管家',
  BATCH_TRANSFER_SALESMAN: '批量转移业务员',
  HOUSING_TRANSFER_STORE: '门店/分组房源转移',
  HOUSING_LANDLORD_REGISTERED: '登记房东/项目',
  HOUSING_LANDLORD_UPDATED: '修改/完善房东信息',
  HOUSING_LANDLORD_PERFECTED: '完善房东信息',
  HOUSING_UPDATED: '修改房源信息',
  CONTRACT_TENANT_REGISTERED: '登记租客签约',
  CONTRACT_TENANT_UPDATED: '修改/完善租客合同',
  CONTRACT_TENANT_PERFECTED: '完善租客信息',
  CONTRACT_UPDATED: '修改合同条款',
  CONTRACT_CREATED: '新建签约合同',
};

export const CONTRACT_NATURE_SHORT_LABELS: Record<string, string> = {
  NEW_SIGN: '新签',
  RENEWAL: '续签',
  SUBLEASE: '转租',
  ROOM_EXCHANGE: '换房',
};

export const WECHAT_SUBLEASE_STATUS_LABELS: Record<string, string> = {
  PENDING: '待处理',
  IN_PROGRESS: '办理中',
  APPROVED: '已通过',
  REJECTED: '已驳回',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

export const CONTRACT_PARTY_NATURE_LABELS: Record<string, string> = {
  PERSONAL: '个人',
  ENTERPRISE: '企业',
};

export interface OrgTreeNode {
  nodeType: 'CITY' | 'STORE' | 'GROUP' | 'MEMBER';
  id: string;
  label: string;
  children?: OrgTreeNode[];
}

export interface FlatStoreItem {
  id: string;
  storeName: string;
  cityId: string;
  cityName: string;
}

export interface FlatGroupItem {
  id: string;
  groupName: string;
  storeId: string;
  storeName: string;
}

export interface FlatMemberItem {
  id: string;
  displayName: string;
  rawLabel: string;
  roleName: string;
  storeId: string;
  storeName: string;
  groupId: string | null;
  groupName: string | null;
}

export function flattenOrgTree(tree: OrgTreeNode[] | undefined): {
  stores: FlatStoreItem[];
  groups: FlatGroupItem[];
  members: FlatMemberItem[];
} {
  const stores: FlatStoreItem[] = [];
  const groups: FlatGroupItem[] = [];
  const members: FlatMemberItem[] = [];
  const seenMember = new Set<string>();

  for (const city of tree ?? []) {
    if (city.nodeType !== 'CITY') continue;
    for (const store of city.children ?? []) {
      if (store.nodeType !== 'STORE') continue;
      stores.push({
        id: store.id,
        storeName: store.label,
        cityId: city.id,
        cityName: city.label,
      });
      for (const child of store.children ?? []) {
        if (child.nodeType === 'GROUP') {
          groups.push({
            id: child.id,
            groupName: child.label,
            storeId: store.id,
            storeName: store.label,
          });
          for (const gm of child.children ?? []) {
            if (gm.nodeType === 'MEMBER' && !seenMember.has(gm.id)) {
              seenMember.add(gm.id);
              const m = parseMemberLabel(gm.label);
              members.push({
                id: gm.id,
                displayName: m.name,
                rawLabel: gm.label,
                roleName: m.role,
                storeId: store.id,
                storeName: store.label,
                groupId: child.id,
                groupName: child.label,
              });
            }
          }
        } else if (child.nodeType === 'MEMBER' && !seenMember.has(child.id)) {
          seenMember.add(child.id);
          const m = parseMemberLabel(child.label);
          members.push({
            id: child.id,
            displayName: m.name,
            rawLabel: child.label,
            roleName: m.role,
            storeId: store.id,
            storeName: store.label,
            groupId: null,
            groupName: null,
          });
        }
      }
    }
  }

  return { stores, groups, members };
}

function parseMemberLabel(label: string): { name: string; role: string } {
  const match = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(label);
  if (match) {
    return { name: match[1].trim(), role: match[2].trim() };
  }
  return { name: label.trim(), role: '' };
}

export interface DictionaryTreeCategory {
  categoryCode: string;
  categoryName: string;
  items: Array<{
    id: string;
    dictCode: string;
    itemKey: string;
    itemLabel: string;
    sortOrder: number;
    isActive: boolean;
  }>;
}

export function extractDictOptions(
  tree: DictionaryTreeCategory[] | undefined,
  dictCode: string,
): Array<{ id: string; itemKey: string; itemLabel: string }> {
  const out: Array<{ id: string; itemKey: string; itemLabel: string }> = [];
  for (const cat of tree ?? []) {
    for (const item of cat.items ?? []) {
      if (item.dictCode === dictCode && item.isActive) {
        out.push({ id: item.id, itemKey: item.itemKey, itemLabel: item.itemLabel });
      }
    }
  }
  return out;
}

const ID_CARD_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2] as const;
const ID_CARD_CHECKSUMS = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'] as const;

export function parseChineseIdCard(
  idCard: string,
  referenceDateIso?: string,
): {
  valid: boolean;
  birthDate: string | null;
  age: number | null;
  gender: '男' | '女' | null;
} {
  const clean = idCard.trim().toUpperCase();
  const refIso = referenceDateIso ? referenceDateIso.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const ref = new Date(`${refIso}T00:00:00Z`);
  if (Number.isNaN(ref.getTime())) {
    return { valid: false, birthDate: null, age: null, gender: null };
  }

  let yyyy: number;
  let mm: number;
  let dd: number;
  let seqDigit: number;

  if (/^\d{17}[\dX]$/.test(clean)) {
    yyyy = Number(clean.slice(6, 10));
    mm = Number(clean.slice(10, 12));
    dd = Number(clean.slice(12, 14));
    let sum = 0;
    for (let i = 0; i < 17; i += 1) {
      sum += Number(clean[i]) * ID_CARD_WEIGHTS[i];
    }
    if (clean[17] !== ID_CARD_CHECKSUMS[sum % 11]) {
      return { valid: false, birthDate: null, age: null, gender: null };
    }
    seqDigit = Number(clean[16]);
  } else if (/^\d{15}$/.test(clean)) {
    yyyy = Number(`19${clean.slice(6, 8)}`);
    mm = Number(clean.slice(8, 10));
    dd = Number(clean.slice(10, 12));
    seqDigit = Number(clean[14]);
  } else {
    return { valid: false, birthDate: null, age: null, gender: null };
  }

  const birth = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (
    birth.getUTCFullYear() !== yyyy ||
    birth.getUTCMonth() + 1 !== mm ||
    birth.getUTCDate() !== dd
  ) {
    return { valid: false, birthDate: null, age: null, gender: null };
  }

  const birthDate = `${String(yyyy).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  if (birthDate > refIso) {
    return { valid: false, birthDate, age: null, gender: null };
  }

  let age = ref.getUTCFullYear() - yyyy;
  const mDiff = ref.getUTCMonth() + 1 - mm;
  if (mDiff < 0 || (mDiff === 0 && ref.getUTCDate() < dd)) {
    age -= 1;
  }
  const gender = seqDigit % 2 === 1 ? '男' : '女';
  return { valid: true, birthDate, age, gender };
}

export function calculateEndDateByTerm(
  startDateIso: string,
  years: number,
  months: number,
  days: number,
): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDateIso)) return startDateIso;
  const [y, m, d] = startDateIso.split('-').map(Number);
  const totalMonths = years * 12 + months;
  if (totalMonths === 0 && days === 0) return startDateIso;
  const targetYear = y + Math.floor((m - 1 + totalMonths) / 12);
  const targetMonth = ((m - 1 + totalMonths) % 12) + 1;
  const lastDayOfTarget = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const base = new Date(Date.UTC(targetYear, targetMonth - 1, Math.min(d, lastDayOfTarget)));
  // Inclusive contract end: always subtract 1 day when totalMonths > 0 || days > 0
  const shifted = new Date(base.getTime() + (days - 1) * 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

export function deriveTermFromDates(
  startIso: string,
  endIso: string,
): { years: number; months: number; days: number } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) {
    return { years: 1, months: 0, days: 0 };
  }
  const s = new Date(`${startIso}T00:00:00Z`);
  const e = new Date(`${endIso}T00:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) {
    return { years: 0, months: 0, days: 0 };
  }
  const eNext = new Date(e.getTime() + 86_400_000);
  let totalMonths =
    (eNext.getUTCFullYear() - s.getUTCFullYear()) * 12 + (eNext.getUTCMonth() - s.getUTCMonth());
  let days = eNext.getUTCDate() - s.getUTCDate();
  if (days < 0) {
    totalMonths -= 1;
    const prevMonthLast = new Date(Date.UTC(eNext.getUTCFullYear(), eNext.getUTCMonth(), 0)).getUTCDate();
    days += prevMonthLast;
  }
  const years = Math.max(0, Math.floor(totalMonths / 12));
  const months = Math.max(0, totalMonths % 12);
  return { years, months, days: Math.max(0, days) };
}
