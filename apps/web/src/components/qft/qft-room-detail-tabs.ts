/** 全房通房间详情弹窗 tab 定义（规格 3.6 + 跟进记录） */

export type QftRoomDetailTabKey =
  | 'info'
  | 'tenant_bills'
  | 'other_plans'
  | 'finance_flows'
  | 'arrears'
  | 'checkout_exchange'
  | 'sublease'
  | 'renewal'
  | 'follow_ups'
  | 'item_changes'
  | 'decoration_record'
  | 'deposits'
  | 'memos'
  | 'repairs'
  | 'cleanings'
  | 'coupons'
  | 'audit_logs'
  | 'contracts'
  | 'viewings'
  | 'meters'
  | 'settings';

export const QFT_ROOM_DETAIL_ROW1: Array<{ key: QftRoomDetailTabKey; label: string }> = [
  { key: 'info', label: '房间信息' },
  { key: 'tenant_bills', label: '租客账单' },
  { key: 'other_plans', label: '其他收支计划' },
  { key: 'finance_flows', label: '财务记录' },
  { key: 'arrears', label: '欠款记录' },
  { key: 'checkout_exchange', label: '退/换房记录' },
  { key: 'sublease', label: '转租记录' },
  { key: 'renewal', label: '续约记录' },
  { key: 'follow_ups', label: '跟进记录' },
  { key: 'item_changes', label: '物品增减' },
  { key: 'decoration_record', label: '装修记录' },
  { key: 'deposits', label: '定金记录' },
  { key: 'memos', label: '备忘提醒' },
];

export const QFT_ROOM_DETAIL_ROW2: Array<{ key: QftRoomDetailTabKey; label: string }> = [
  { key: 'repairs', label: '维修记录' },
  { key: 'cleanings', label: '保洁记录' },
  { key: 'coupons', label: '代金券' },
  { key: 'audit_logs', label: '修改记录' },
  { key: 'contracts', label: '电子合同' },
  { key: 'viewings', label: '带看记录' },
  { key: 'meters', label: '水电记录' },
  { key: 'settings', label: '功能设置' },
];

/** 本 PR 已对齐正文的面 */
export const QFT_ROOM_DETAIL_IMPLEMENTED: QftRoomDetailTabKey[] = [
  'info',
  'tenant_bills',
  'other_plans',
  'finance_flows',
  'arrears',
  'checkout_exchange',
  'sublease',
  'renewal',
  'follow_ups',
  'memos',
  'deposits',
  'contracts',
  'meters',
];
