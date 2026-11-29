export interface PatrolChecklistItem {
  itemName: string;
  required?: boolean;
}

export interface PatrolRuleRow {
  id: string;
  ruleName: string;
  businessType: string;
  storeId: string | null;
  storeName: string | null;
  cycleType: string;
  ruleMode?: string | null;
  butlerMemberId?: string | null;
  butlerName?: string | null;
  checklistItems: PatrolChecklistItem[];
  assigneeName: string;
  isActive: boolean;
  planMode?: string | null;
  includeFrozen?: boolean;
  skipHolidays?: boolean;
  planStartDate?: string | null;
  planEndDate?: string | null;
  planTimeStart?: string | null;
  planTimeEnd?: string | null;
  overdueRemind?: string | null;
  abnormalRemind?: string | null;
  createdAt?: string;
}

export interface PatrolTaskRow {
  id: string;
  taskNo: string;
  ruleId: string | null;
  housingId?: string | null;
  roomId: string | null;
  roomAddress: string;
  houseCode?: string | null;
  propertyAddress?: string | null;
  doorNumber?: string | null;
  planName?: string | null;
  storeId?: string | null;
  storeName: string | null;
  inspectorName: string;
  butlerMemberId?: string | null;
  butlerName?: string | null;
  triggerMode?: string | null;
  resultStatus?: string | null;
  scheduledDate: string;
  completedAt: string | null;
  status: 'PENDING' | 'ISSUE_FOUND' | 'COMPLETED' | 'CANCELLED';
  score: number;
  issueSummary: string | null;
  convertedWorkOrderId: string | null;
  repairStatus?: string;
  cleaningStatus?: string;
  remark: string | null;
}

export interface PatrolPlanRoom {
  id: string;
  housingId: string;
  storeId: string;
  storeName: string;
  businessType: string;
  houseCode: string;
  doorNumber: string;
  floorNumber: number | null;
  roomNumber: string;
  isFrozen: boolean;
  communityName: string;
  label: string;
}

export interface PatrolButlerOption {
  id: string;
  displayName: string;
  storeId: string;
  storeName: string;
}

export interface PatrolRoomCounts {
  CENTRALIZED: number;
  JOINT: number;
  WHOLE: number;
  total: number;
}

export interface PatrolOverviewData {
  summary: {
    activeRulesCount: number;
    totalTasks: number;
    pendingCount: number;
    issueFoundCount: number;
    completedCount: number;
    convertedRepairCount: number;
    waitForTotal?: number;
    doneTotal?: number;
    cancelTotal?: number;
  };
  rules: PatrolRuleRow[];
  tasks: PatrolTaskRow[];
  candidateRooms: Array<{ id: string; housingId?: string; storeId: string; label: string; businessType: string }>;
  planRooms?: PatrolPlanRoom[];
  /** 候选房源超过一次下发上限时为 true，界面提示缩小范围，不静默截断。 */
  planRoomsTruncated?: boolean;
  candidateButlers?: PatrolButlerOption[];
  butlerRoomCounts?: PatrolRoomCounts | null;
  stores: Array<{ id: string; storeName: string }>;
}

export const PATROL_TASK_COLUMNS = [
  '巡房状态',
  '房源编号',
  '店面',
  '物业地址',
  '门牌号',
  '巡房计划',
  '巡房人',
  '实际巡房时间',
  '巡房结果',
  '维修状态',
  '保洁状态',
  '操作',
] as const;

export const PATROL_PLAN_COLUMNS = [
  '计划类型',
  '巡房类型',
  '房源数量',
  '计划巡房日期',
  '巡房事项',
  '计划巡房人',
  '任务逾期提醒',
  '结果异常提醒',
  '创建人',
  '创建时间',
  '操作',
] as const;

/** 全房通计划页的巡房类型筛选原文。 */
export const PATROL_PLAN_PATROL_TYPE_OPTIONS = [
  '自定义选择房源',
  '巡空置房源',
  '巡已租房源',
  '巡装修中房源',
  '管家全部房源',
] as const;

/** 全房通计划页的计划类型筛选原文。 */
export const PATROL_PLAN_TYPE_OPTIONS = ['房源计划', '管家计划'] as const;

/** 全房通计划页的业务类型筛选原文。 */
export const PATROL_PLAN_BUSINESS_TYPE_OPTIONS = ['整租', '合租', '集中'] as const;

/** 采集到的房间巡房事项下拉只有「日常巡房」。 */
export const PATROL_ROOM_ITEM_PRESET = '日常巡房';

/** 巡房事项分类下拉原文。 */
export const PATROL_ITEM_CATEGORIES = ['维修类', '保洁类', '物品增配', '宿管类', '其他'] as const;

export type PatrolItemCategory = (typeof PATROL_ITEM_CATEGORIES)[number];

export interface PatrolDefaultCheckItem {
  itemName: string;
  category: PatrolItemCategory;
}

/** 巡房事项弹窗默认 10 条检查内容，按全房通采集顺序与分类锁定。 */
export const PATROL_DEFAULT_CHECK_ITEMS: PatrolDefaultCheckItem[] = [
  { itemName: '墙壁是否有渗水现象', category: '维修类' },
  { itemName: '地板是否起翘破损', category: '维修类' },
  { itemName: '家具是否正常', category: '维修类' },
  { itemName: '房间是否所有灯都亮', category: '维修类' },
  { itemName: '空调是否正常', category: '维修类' },
  { itemName: '浴霸是否正常', category: '维修类' },
  { itemName: '淋浴设备是否正常', category: '维修类' },
  { itemName: '厨房龙头是否摇晃', category: '维修类' },
  { itemName: '冰箱是否制冷', category: '维修类' },
  { itemName: '卫生间和厨房下水是否堵塞', category: '保洁类' },
];

/** 计划模式。空表示升级前的旧规则，没有创建模式。 */
export const PATROL_PLAN_MODE_LABELS: Record<string, string> = {
  BY_HOUSING: '按房源创建',
  BY_BUTLER: '按管家创建',
};

/** 计划 tab 的计划类型列。 */
export const PATROL_PLAN_TYPE_LABELS: Record<string, string> = {
  BY_HOUSING: '房源计划',
  BY_BUTLER: '管家计划',
};

/** 计划 tab 的提醒列。 */
export const PATROL_REMIND_LABELS: Record<string, string> = {
  STORE_MANAGER: '店长',
  NONE: '不提醒',
};
