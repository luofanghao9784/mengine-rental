export interface FollowUpLogEntry {
  id: string;
  content: string;
  actorName: string;
  createdAt: string;
}

/**
 * 储备房源列表行。金额字段在无权查看时是字符串 `'***'`，不是 null，也不是 0。
 * 新列（区域、商圈、门牌号、户型、面积、钥匙等）全部可空，旧数据读出来是 null。
 */
export interface ReserveHousingRow {
  id: string;
  storeId: string;
  storeName: string;
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  plateType: 'PRIVATE' | 'PUBLIC';
  auditStatus: string;
  propertyAddress: string;
  propertyCommunityId?: string | null;
  areaName?: string | null;
  businessAreaName?: string | null;
  doorNumber?: string | null;
  layoutRooms?: number | null;
  layoutHalls?: number | null;
  layoutBaths?: number | null;
  layoutKitchens?: number | null;
  buildingArea?: string | null;
  innerArea?: string | null;
  buildingNo?: string | null;
  floorNo?: string | null;
  unitNo?: string | null;
  suitableTypes?: string[] | null;
  expectedPayment?: string | null;
  entrustType?: string | null;
  keyNote?: string | null;
  ownerSalutation?: string | null;
  detailInfo?: Record<string, unknown> | null;
  trusteeshipInfo?: Record<string, string | null> | null;
  remark?: string | null;
  housingStatus?: string | null;
  ownerSurname: string | null;
  ownerPhoneMasked: string | null;
  sourceChannelCode: string | null;
  renovationState: string | null;
  expectedPrice: string | null;
  salesmanMemberId?: string | null;
  followerMemberId?: string | null;
  creatorMemberId?: string | null;
  followUpAt: string | null;
  followUpLogs?: FollowUpLogEntry[];
  createdAt?: string;
}

export interface ReserveCustomerRow {
  id: string;
  storeId: string;
  storeName: string;
  groupId?: string | null;
  demandKind?: 'RENT' | 'BUY' | string;
  contactType?: 'PHONE' | 'WECHAT' | 'QQ' | string | null;
  dataSource?: string | null;
  createdByMemberId?: string | null;
  createdByName?: string | null;
  clientSurname: string;
  salutation: string | null;
  phoneMasked: string | null;
  seekRentAddress: string | null;
  businessType: string | null;
  rentScope?: 'WHOLE' | 'JOINT' | 'ANY' | 'CENTRALIZED' | string;
  rentTypeLabel?: string | null;
  demandTypeCode?: string | null;
  layoutRooms?: string | null;
  layoutLabel?: string | null;
  buyHouseType?: string | null;
  buyHouseTypeLabel?: string | null;
  paymentMethod?: string | null;
  decorationDemand?: string | null;
  remark?: string | null;
  purposeCode?: string | null;
  purposeLabel?: string | null;
  sourceChannelCode?: string | null;
  sourceChannelLabel?: string | null;
  minArea?: string | null;
  maxArea?: string | null;
  minMoney: string | null;
  maxMoney: string | null;
  urgencyLevel: string | null;
  clientState: string;
  publicOrPrivate: number;
  salesmanMemberId?: string | null;
  salesmanName?: string | null;
  followerMemberId?: string | null;
  followUpAt: string | null;
  followUpCount?: number;
  followUpLogs?: FollowUpLogEntry[];
  createdAt?: string;
}
