import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { QftAddDepositDialog } from './qft-add-deposit-dialog';
import { QftAddFollowUpDialog } from './qft-add-follow-up-dialog';
import { QftAddMemoDialog } from './qft-add-memo-dialog';
import { QftQuickAccountingDialog } from './qft-quick-accounting-dialog';

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: {
      companyId: 'company-1',
      memberId: 'member-1',
      displayName: '测试-勿用登记员',
      authCodes: [],
    },
  }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => ({
    data:
      queryKey[0] === 'fee-subjects'
        ? [{ id: 'fee-1', groupCode: '101', subjectCode: 'rent', subjectName: '房租' }]
        : queryKey[0] === 'work-stores'
          ? [{ id: 'store-1', storeName: '测试-勿用门店', cityId: 'c', cityName: '上海' }]
          : [],
  }),
}));

describe('6.4 四个添加类弹窗', () => {
  it('添加跟进：标题、说明、必填、只读、六项跟进事项、400 字与附件入口', () => {
    const html = renderToStaticMarkup(
      <QftAddFollowUpDialog
        open
        roomId="room-1"
        roomLabel="测试-勿用 1栋0101"
        followerName="测试-勿用登记员"
        onClose={() => {}}
      />,
    );
    expect(html).toContain('添加跟进');
    expect(html).toContain('【跟进可作为备忘，保留证据使用，关键时刻有巨大作用】');
    expect(html).toContain('跟进时间');
    expect(html).toContain('跟进人');
    expect(html).toContain('跟进对象');
    expect(html).toContain('value="房间"');
    for (const label of ['房东续租', '租客续租', '房东退房', '租客退房', '维修协商', '管家巡房']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('maxLength="400"');
    expect(html).toContain('点击上传录音');
    expect(html).toContain('点击上传');
    expect(html).toContain('拖拽 / 复制上传');
    expect(html).toContain('扫码微信上传');
    expect(html).toContain('关闭');
    expect(html).toContain('保存');
    expect(html).toContain('data-required="true"');
    expect(html).toContain('data-readonly="true"');
  });

  it('添加定金：分节、快捷项、押金占位、线上收款未接入、关闭/保存', () => {
    const html = renderToStaticMarkup(
      <QftAddDepositDialog
        open
        roomId="room-1"
        roomLabel="测试-勿用 1栋0101"
        propertyAddress="测试-勿用小区 1栋 0101"
        initialPaymentMode="ONLINE"
        onClose={() => {}}
      />,
    );
    for (const section of ['定金信息', '客户信息', '其他付费信息', '备注信息']) {
      expect(html).toContain(section);
    }
    expect(html).toContain('暂无信息');
    for (const label of ['500', '1000', '明天', '后天', '大后天', '下周一', '一年', '半年', '三个月', '一月', '季付', '月付', '半年付', '年付', '押一', '押二']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('placeholder="请输入约定押金"');
    expect(html).toContain('线上收款通道未接入');
    expect(html).toContain('关闭');
    expect(html).toContain('保存');
    expect(html).toContain('data-required="true"');
    expect(html).toContain('data-readonly="true"');
  });

  it('添加备忘：登记时间/登记员只读、400 字、房源点击提醒说明、关闭/保存', () => {
    const html = renderToStaticMarkup(
      <QftAddMemoDialog
        open
        roomId="room-1"
        roomLabel="测试-勿用 1栋0101"
        registrarName="测试-勿用登记员"
        onClose={() => {}}
      />,
    );
    expect(html).toContain('添加备忘');
    expect(html).toContain('登记时间');
    expect(html).toContain('登记员');
    expect(html).toContain('maxLength="400"');
    expect(html).toContain('设置后只要鼠标点击本条房源即会自动弹出该信息以提醒员工');
    expect(html).toContain('关闭');
    expect(html).toContain('保存');
    expect(html).toContain('data-readonly="true"');
  });

  it('快速记账：标题、字段、明细表、两个保存按钮、5000 字与 30 张 5M 限制', () => {
    const html = renderToStaticMarkup(
      <QftQuickAccountingDialog
        open
        roomId="room-1"
        houseCode="测试-勿用-001"
        roomLabel="1栋0101"
        propertyAddress="测试-勿用小区 1栋 0101"
        defaultStoreId="store-1"
        defaultBusinessType="WHOLE"
        onClose={() => {}}
      />,
    );
    expect(html).toContain('快速记账');
    for (const label of [
      '业务类型',
      '交易人类型',
      '物业地址',
      '交易人',
      '入账店面',
      '电话',
      '账单周期',
      '是否收付',
      '应收付日期',
      '收支类型',
      '明细',
      '种类/原因',
      '应收付金额',
      '实收付金额',
      '入账日期',
      '剩余待收付金额',
      '交易方式',
      '备注',
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('取消');
    expect(html).toContain('保存（不生成流水）');
    expect(html).toContain('保存（生成流水）');
    expect(html).toContain('最多上传30张，支持png、jpg、GIF格式，每张不超过5M');
    expect(html).toContain('maxLength="5000"');
    expect(html).toContain('测试-勿用小区 1栋 0101');
  });
});