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
  '计划名称',
  '计划巡房日期',
  '计划周期',
  '巡房类型',
  '计划巡房人',
  '店面',
  '巡房事项',
  '状态',
  '创建时间',
  '操作',
] as const;

/** 待与全房通核对：房间巡房事项下拉只采集到「日常巡房」。 */
export const PATROL_ROOM_ITEM_PRESET = '日常巡房';

/** 计划模式。空表示升级前的旧规则，没有创建模式。 */
export const PATROL_PLAN_MODE_LABELS: Record<string, string> = {
  BY_HOUSING: '按房源创建',
  BY_BUTLER: '按管家创建',
};
