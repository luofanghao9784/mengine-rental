import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { QFT_ROOM_DETAIL_ROW1, QFT_ROOM_DETAIL_ROW2 } from './qft-room-detail-tabs';
import { QftRoomDetailModal } from './qft-room-detail-modal';

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ hasPermission: () => true }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({
    data: {
      modalTitle: '示例小区A-1栋0101',
      roomId: '00000000-0000-4000-8000-000000000001',
      businessType: 'WHOLE',
      leaseState: 'LEASED',
      tenantIntent: {
        treatCheckOut: true,
        treatSublease: false,
        treatBarter: false,
        treatRenew: false,
      },
      roomInfo: {
        tenantContract: { id: 'ctr-1', contractStatus: 'EFFECTIVE' },
        basic: {
          propertyAddress: '示例市示例路1号',
          doorNumber: '0101',
          huxing: '2室1厅',
          buildingArea: '60 m²',
          roomType: '主卧',
          storeName: '示例门店A',
          contractEnd: '2026-12-31',
          butlerName: '示例管家',
        },
        tenant: {
          tenantNature: 'PERSONAL',
          tenantName: '张三',
          idCard: '—',
          phone: '138****0000',
          otherPhone: '—',
          channelSource: '—',
          salesmanName: '李四',
          helperName: '—',
          tenantAddress: '—',
          creatorName: '—',
          createdAt: '2026-01-01',
          payeeName: '—',
          bankAccount: '—',
          bankName: '—',
        },
        billReminder: { nextRentCollectionDate: '2026-12-01' },
        lease: {
          startDate: '2026-01-01',
          leaseTerm: '—',
          paymentMethod: '月付',
          endDate: '2026-12-31',
          rentPrice: '3000.00',
          depositMoney: '3000.00',
          prepayDays: '—',
          contractNature: 'NEW_SIGN',
          postponeDays: '0',
          incrementTerms: '—',
        },
        remark: '—',
        internalRemark: '—',
      },
      tenantBills: [
        {
          id: 'bill-1',
          paymentIndex: '第1期',
          receivableDate: '2026-01-01',
          validityPeriod: '2026-01-01 ~ 2026-01-31',
          rentReceivable: '3000.00',
          otherReceivable: '0.00',
          overdueFee: '0.00',
          receivableAmount: '3000.00',
          collectionStatus: '未收',
          receivedAmount: '0.00',
          collectionTrail: '—',
        },
        {
          id: 'bill-refund',
          tradeDirection: 'PAYABLE',
          paymentIndex: '退定金',
          receivableDate: '2026-02-01',
          validityPeriod: '—',
          rentReceivable: '0.00',
          otherReceivable: '0.00',
          overdueFee: '0.00',
          receivableAmount: '0.00',
          payableAmount: '500.00',
          collectionStatus: '已付款',
          receivedAmount: '0.00',
          paidAmount: '500.00',
          collectionTrail: '—',
        },
      ],
      billToolbarSummary: {
        totalReceivable: '3000.00',
        deposit: '0.00',
        rent: '3000.00',
        other: '0.00',
        unreceived: '3000.00',
        received: '0.00',
      },
      followUps: [],
      memos: [],
      depositBills: [
        {
          id: 'dep-1',
          billCode: 'DEP-001',
          counterpartyName: '意向客王某',
          tradeDate: '2026-02-01',
          receivableAmount: '1000.00',
          realAmount: '1000.00',
          debtAmount: '0.00',
          billStatus: 'SETTLED',
          sourceType: 'DEPOSIT_EARNEST',
          itemSummary: '定金',
        },
      ],
      contracts: [
        {
          id: 'ctr-1',
          contractNo: 'TN-2026-001',
          rentType: 'TENANT_RECEIVABLE',
          contractNature: 'NEW_SIGN',
          signStatus: 'SIGNED',
          contractStatus: 'EFFECTIVE',
          counterpartyName: '张三',
          counterpartyPhoneMasked: '138****0000',
          contractStart: '2026-01-01',
          contractEnd: '2026-12-31',
          rentPrice: '3000.00',
          depositMoney: '3000.00',
        },
      ],
      rightRail: {
        photoCount: 0,
        videoCount: 0,
        docCount: 0,
        earnestLabel: '未设置',
        pricingAmount: '3200.00',
        checkoutLabel: '待退',
        lockLabel: '未安装',
        coldWaterLabel: '未安装',
        hotWaterLabel: '未安装',
        landlordLabel: '未设置',
        media: { photos: [], videos: [], docs: [] },
        landlordInfo: { communityName: '示例小区A', doorNumber: '0101', houseCode: 'DEMO-01' },
        smartDevices: [],
      },
      tabCounts: { tenant_bills: 1 },
      placeholderTabs: ['finance_flows'],
    },
    isLoading: false,
    error: null,
  }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

describe('全房通房间详情弹窗', () => {
  it('第一排 tab 精确为 11 个且不含「物品增减」「装修记录」，第二排 8 个顺序不变', () => {
    expect(QFT_ROOM_DETAIL_ROW1.map((t) => t.label)).toEqual([
      '房间信息',
      '租客账单',
      '其他收支计划',
      '财务记录',
      '欠款记录',
      '退/换房记录',
      '转租记录',
      '续约记录',
      '跟进记录',
      '定金记录',
      '备忘提醒',
    ]);
    expect(QFT_ROOM_DETAIL_ROW1.map((t) => t.label)).not.toContain('原退记录');
    expect(QFT_ROOM_DETAIL_ROW1.map((t) => t.label)).not.toContain('物品增减');
    expect(QFT_ROOM_DETAIL_ROW1.map((t) => t.label)).not.toContain('装修记录');
    expect(QFT_ROOM_DETAIL_ROW2.map((t) => t.label)).toEqual([
      '维修记录',
      '保洁记录',
      '代金券',
      '修改记录',
      '电子合同',
      '带看记录',
      '水电记录',
      '功能设置',
    ]);
  });

  it('渲染两排 tab 标签与租客账单列名', () => {
    const html = renderToStaticMarkup(
      <QftRoomDetailModal roomId="00000000-0000-4000-8000-000000000001" onClose={vi.fn()} />,
    );
  for (const label of [...QFT_ROOM_DETAIL_ROW1, ...QFT_ROOM_DETAIL_ROW2].map((t) => t.label)) {
      expect(html).toContain(label);
    }
    expect(html).toContain('租客账单');
    expect(html).toContain('跟进记录');
    expect(html).toContain('备忘提醒');
    expect(html).toContain('示例小区A-1栋0101');
    expect(html).toContain('媒体 / 设备');
    expect(html).not.toContain('物品增减');
    expect(html).not.toContain('装修记录');
  });

  it('房间详情默认可见页签精确为 18 项业务 + 功能设置', () => {
    const labels = [...QFT_ROOM_DETAIL_ROW1, ...QFT_ROOM_DETAIL_ROW2].map((t) => t.label);
    expect(labels).toEqual([
      '房间信息',
      '租客账单',
      '其他收支计划',
      '财务记录',
      '欠款记录',
      '退/换房记录',
      '转租记录',
      '续约记录',
      '跟进记录',
      '定金记录',
      '备忘提醒',
      '维修记录',
      '保洁记录',
      '代金券',
      '修改记录',
      '电子合同',
      '带看记录',
      '水电记录',
      '功能设置',
    ]);
  });

  it('租客账单应付行展示应付/实退而非应收/实收', () => {
    const html = renderToStaticMarkup(
      <QftRoomDetailModal
        roomId="00000000-0000-4000-8000-000000000001"
        initialTab="tenant_bills"
        onClose={vi.fn()}
      />,
    );
    expect(html).toContain('应付');
    expect(html).toContain('500.00');
    expect(html).toContain('实退');
    expect(html).not.toMatch(/应付[\s\S]*500\.00[\s\S]*实收[\s\S]*500\.00/);
  });

  it('定金记录页签按 batch-B 展示交定时间、客户姓名与定金金额', () => {
    const html = renderToStaticMarkup(
      <QftRoomDetailModal roomId="00000000-0000-4000-8000-000000000001" initialTab="deposits" onClose={vi.fn()} />,
    );
    expect(html).toContain('定金记录');
    expect(html).toContain('交定时间');
    expect(html).toContain('客户姓名');
    expect(html).toContain('意向客王某');
    expect(html).toContain('¥1000.00');
    expect(html).toContain('添加定金');
    expect(html).not.toContain('账单编号');
  });

  it('跟进记录与备忘提醒页签提供与房间菜单相同的添加入口', () => {
    const followHtml = renderToStaticMarkup(
      <QftRoomDetailModal roomId="00000000-0000-4000-8000-000000000001" initialTab="follow_ups" onClose={vi.fn()} />,
    );
    expect(followHtml).toContain('添加跟进');
    const memoHtml = renderToStaticMarkup(
      <QftRoomDetailModal roomId="00000000-0000-4000-8000-000000000001" initialTab="memos" onClose={vi.fn()} />,
    );
    expect(memoHtml).toContain('添加备忘');
  });

  it('电子合同页签按 batch-B 展示列头、说明与创建交割单入口', () => {
    const html = renderToStaticMarkup(
      <QftRoomDetailModal roomId="00000000-0000-4000-8000-000000000001" initialTab="contracts" onClose={vi.fn()} />,
    );
    expect(html).toContain('电子合同档案');
    expect(html).toContain('合同种类');
    expect(html).toContain('发送状态');
    expect(html).toContain('张三');
    expect(html).toContain('电子合同');
    expect(html).toContain('创建交割单');
    expect(html).toContain(
      '功能说明： 本界面只显示当前租客的第一次签约的电子合同、续租电子合同以及电子交割单。前租客的电子合同需要在“退/换房记录”中查看。',
    );
  });
});
