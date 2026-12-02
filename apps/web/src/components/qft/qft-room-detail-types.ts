export interface QftRoomDetailModalData {
  modalTitle: string;
  roomId: string;
  storeId: string;
  businessType: string;
  leaseState: string;
  tenantIntent: {
    treatCheckOut: boolean;
    treatSublease: boolean;
    treatBarter: boolean;
    treatRenew: boolean;
  };
  roomInfo: {
    tenantContract: { id: string; contractStatus: string } | null;
    basic: Record<string, string>;
    tenant: Record<string, string>;
    billReminder: { nextRentCollectionDate: string };
    lease: Record<string, string> | null;
    remark: string;
    internalRemark: string;
  };
  tenantBills: Array<{
    id: string;
    tradeDirection?: string;
    paymentIndex: string;
    receivableDate: string;
    validityPeriod: string;
    rentReceivable: string;
    otherReceivable: string;
    overdueFee: string;
    receivableAmount: string;
    payableAmount?: string;
    collectionStatus: string;
    receivedAmount: string;
    paidAmount?: string;
    collectionTrail: string;
  }>;
  billToolbarSummary: {
    totalReceivable: string;
    deposit: string;
    rent: string;
    other: string;
    unreceived: string;
    received: string;
  } | null;
  followUps: Array<{
    id: string;
    followedAt: string;
    followerName: string;
    followTarget: string;
    followMatter: string;
    remark: string;
    followResult: string;
    audio: string;
    image: string;
  }>;
  memos: Array<{
    id: string;
    registeredAt: string;
    memoTarget: string;
    memoContent: string;
    registrarName: string;
    status: string;
    isCompleted: boolean;
  }>;
  depositBills: Array<{
    id: string;
    billCode: string;
    tradeDirection: string;
    counterpartyName: string;
    tradeDate: string;
    receivableAmount: string;
    realAmount: string;
    debtAmount: string;
    billStatus: string;
    sourceType: string;
    itemSummary?: string;
    billTerm?: string | null;
  }>;
  contracts: Array<{
    id: string;
    contractNo: string;
    contractType: string;
    rentType: string;
    contractNature: string;
    signStatus: string;
    contractStatus: string;
    counterpartyName: string;
    counterpartyPhoneMasked: string | null;
    contractStart: string;
    contractEnd: string;
    rentPrice: string;
    depositMoney: string;
  }>;
  rightRail: {
    photoCount: number;
    videoCount: number;
    docCount: number;
    earnestLabel: string;
    pricingAmount: string;
    checkoutLabel: string;
    lockLabel: string;
    coldWaterLabel: string;
    hotWaterLabel: string;
    landlordLabel: string;
    media: {
      photos: Array<{ id: string; url?: string }>;
      videos: Array<{ id: string; url?: string }>;
      docs: Array<{ id: string; url?: string }>;
    };
    landlordInfo: { communityName: string; doorNumber: string; houseCode: string };
    smartDevices: Array<{ deviceType: string; deviceName?: string }>;
  };
  tabCounts: Partial<Record<string, number>>;
  placeholderTabs: string[];
}