import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  clampFrozenColumnCount,
  formatJointAggregateMoney,
  formatJointRoomListMeta,
  formatJointRoomListSummary,
  QFT_BATCH_MENU_ITEMS,
  QFT_COLUMN_DENSITY_OPTIONS,
  QFT_COLUMNS_TITLE,
  QFT_HELP_MENU_ITEMS,
  QFT_MAX_FROZEN_COLUMNS,
  QFT_PREFERENCE_TOPICS,
  QFT_QR_REGISTER_COPY,
  QFT_ROOM_STATUS_LEGEND,
  QFT_VIEW_MENU_ITEMS,
  QFT_VIEW_MODE_TIPS,
  QFT_WALLET_ACTIONS,
  QFT_WALLET_MENU,
  resolveQftRoomCardAppearance,
  resolveQftRoomPillCount,
} from './qft-rent-shell-config';

describe('9.6 整租/合租/集中外壳已采配置', () => {
  it('默认视图 5 项按原文顺序', () => {
    expect([...QFT_VIEW_MENU_ITEMS]).toEqual([
      '个人视图',
      '默认视图',
      '+新建视图',
      '公司视图',
      '+新建公司视图',
    ]);
  });

  it('批量 4 项按原文顺序', () => {
    expect([...QFT_BATCH_MENU_ITEMS]).toEqual([
      '批量录入租客',
      '批量录入房间价格',
      '批量导入账单',
      '批量录入特色标签',
    ]);
  });

  it('列设置标题与冻结上限为 5，超过 5 个被夹住', () => {
    expect(QFT_COLUMNS_TITLE).toBe('最多冻结5个');
    expect(QFT_MAX_FROZEN_COLUMNS).toBe(5);
    expect(clampFrozenColumnCount(6)).toBe(5);
    expect(clampFrozenColumnCount(99)).toBe(5);
    expect(clampFrozenColumnCount(-1)).toBe(0);
  });

  it('列高只有 小 / 中 / 大，小为默认', () => {
    expect(QFT_COLUMN_DENSITY_OPTIONS.map((option) => option.label)).toEqual(['小', '中', '大']);
    expect(QFT_COLUMN_DENSITY_OPTIONS[0].value).toBe('COMPACT');
  });

  it('三个视图图标悬停提示依次为经典模式 / 简约模式 / 房态图', () => {
    expect(QFT_VIEW_MODE_TIPS).toEqual({
      classic: '经典模式',
      table: '简约模式',
      grid: '房态图',
    });
  });

  it('二维码弹窗标题、提示、链接与按钮逐字对齐，失效时间不写死采集日期', () => {
    expect(QFT_QR_REGISTER_COPY.title).toBe('租客扫码登记');
    expect(QFT_QR_REGISTER_COPY.cardTitle).toBe('租客扫码登记');
    expect(QFT_QR_REGISTER_COPY.tip).toBe('温馨提示：可请租客微信扫码自助填写信息');
    expect(QFT_QR_REGISTER_COPY.detailLink).toBe('点击查看详细功能说明');
    expect(QFT_QR_REGISTER_COPY.saveButton).toBe('保存图片');
    expect(JSON.stringify(QFT_QR_REGISTER_COPY)).not.toMatch(/2026-11-30/);
  });

  it('房态图例角标、说明逐项对齐；支与收说明同为未来应收房租天数', () => {
    expect(
      QFT_ROOM_STATUS_LEGEND.map((item) => [item.badge, item.note]),
    ).toEqual([
      ['欠', '租客欠款逾期天数'],
      ['支', '未来应收房租天数'],
      ['快', '租客快到期天数'],
      ['已', '租客已到期天数'],
      ['收', '未来应收房租天数'],
      ['合/1年', '租赁期限（付款方式）'],
      ['退', '待退'],
      ['转', '待转'],
      ['换', '待换'],
      ['续', '续约'],
      ['轻托管', '轻托管'],
      ['短租', '短租'],
      ['定', '定金'],
      ['冻', '冻结'],
    ]);
    const due = QFT_ROOM_STATUS_LEGEND.find((item) => item.badge === '支');
    const receivable = QFT_ROOM_STATUS_LEGEND.find((item) => item.badge === '收');
    expect(due?.note).toBe(receivable?.note);
  });

  it('偏好设置 14 项且没有自拟「轻托设置」', () => {
    expect(QFT_PREFERENCE_TOPICS.map((topic) => topic.title)).toEqual([
      '编号设置',
      '默认设置',
      '账单设置',
      '定价/定金模式',
      '租赁期限设置',
      '退房设置',
      '智能设备',
      '身份实名认证',
      '短信设置',
      '水电管理设置',
      '必填项设置',
      '交割单设置',
      '核心字段设置',
      '操作记录',
    ]);
    expect(QFT_PREFERENCE_TOPICS.map((topic) => topic.title as string).includes('轻托设置')).toBe(false);
  });

  it('合租底栏按「共N套|合计N间;未租N间,已租N间」原文形态，金额只读且不加 ¥', () => {
    expect(formatJointRoomListMeta(undefined)).toBe('共—套|合计—间;未租—间,已租—间');
    expect(
      formatJointRoomListMeta({ totalRooms: 12, unleasedRooms: 3, leasedRooms: 9, totalSuites: 4 }),
    ).toBe('共4套|合计12间;未租3间,已租9间');
    // 真实零值来自接口时才显示 0，不能把缺失补成 0。
    expect(
      formatJointRoomListMeta({ totalRooms: 0, unleasedRooms: 0, leasedRooms: 0, totalSuites: 0 }),
    ).toBe('共0套|合计0间;未租0间,已租0间');
    // 逐字段缺失显示「—」，不能出现 undefined。
    expect(formatJointRoomListMeta({ totalSuites: 4, totalRooms: 9 })).toBe(
      '共4套|合计9间;未租—间,已租—间',
    );
    expect(formatJointRoomListMeta({ unleasedRooms: 0, leasedRooms: 7 })).toBe(
      '共—套|合计—间;未租0间,已租7间',
    );
    expect(formatJointRoomListMeta({})).toBe('共—套|合计—间;未租—间,已租—间');
    expect(formatJointAggregateMoney('0.00')).toBe('0.00元');
    expect(formatJointAggregateMoney('***')).toBe('***');
    expect(
      formatJointRoomListSummary('0.00', '0.00'),
    ).toBe('【总租客租金:0.00元 | 总租客押金:0.00元】');
  });

  it('补充：部分统计响应缺少 pillCounts 时药丸计数安全兜底，不抛错', () => {
    expect(resolveQftRoomPillCount({ pillCounts: { totalRooms: 0 } }, 'totalRooms')).toBe(0);
    expect(resolveQftRoomPillCount({ pillCounts: { totalRooms: 0 } }, 'vacantRooms')).toBeUndefined();
    const partialStats = { totalSuites: 4, totalRooms: 9 };
    expect(resolveQftRoomPillCount(partialStats, 'totalRooms')).toBeUndefined();
    expect(resolveQftRoomPillCount(undefined, 'totalRooms')).toBeUndefined();
    expect(resolveQftRoomPillCount({ pillCounts: { totalRooms: Number.NaN } }, 'totalRooms')).toBeUndefined();
  });

  it('合租套数取服务端完整筛选统计，不用当前页 rooms 去重', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../app/property/property-rent-list-inner.tsx', import.meta.url)),
      'utf8',
    );
    expect(source).toContain('formatJointRoomListMeta(stats)');
    expect(source).toContain('totalSuites');
    expect(source).not.toContain('new Set((rooms ?? []).map((room) => room.housingId)).size');
    // 新增集中列不能再用一个同名 orientation 分支遮住原有「朝向/楼层」分支。
    expect(source.match(/case 'orientation'/g)).toHaveLength(1);
    expect(source).toContain('resolveDecorationStateLabel(r.decorationStateCode)');
  });

  it('合租底栏统计缺失显示「—」，不补 0.00；脱敏 *** 原样保留', () => {
    expect(formatJointAggregateMoney(undefined)).toBe('—');
    expect(formatJointAggregateMoney(null)).toBe('—');
    expect(formatJointAggregateMoney('')).toBe('—');
    expect(formatJointRoomListSummary(undefined, undefined)).toBe(
      '【总租客租金:— | 总租客押金:—】',
    );
    expect(formatJointRoomListSummary('***', '***')).toBe(
      '【总租客租金:*** | 总租客押金:***】',
    );
    // 真实零值只来自接口：接口给了 0.00 就显示 0.00，不把缺失当零。
    expect(formatJointRoomListSummary('0.00', '0.00')).toBe(
      '【总租客租金:0.00元 | 总租客押金:0.00元】',
    );
    expect(formatJointRoomListSummary(undefined, undefined)).not.toContain('0.00');
  });

  it('冻结空置卡保留粉红空置顶栏并另加「冻」徽标，不改写房态顶栏', () => {
    expect(resolveQftRoomCardAppearance({ leaseState: 'VACANT', isFrozen: true })).toEqual({
      barClassName: 'bg-[#f26363]',
      frozenBadge: true,
    });
    expect(resolveQftRoomCardAppearance({ leaseState: 'VACANT', isFrozen: false })).toEqual({
      barClassName: 'bg-[#f26363]',
      frozenBadge: false,
    });
    expect(resolveQftRoomCardAppearance({ leaseState: 'LEASED', isFrozen: true })).toEqual({
      barClassName: 'bg-[#245ce5]',
      frozenBadge: true,
    });
  });

  it('帮助中心下拉三项与钱包菜单元数据按已采铺齐', () => {
    expect([...QFT_HELP_MENU_ITEMS]).toEqual(['帮助中心', '更新日志', '400投诉电话']);
    expect(QFT_WALLET_MENU.map((item) => item.label)).toEqual([
      '钱包账户',
      '收支明细',
      '财务汇总',
      '交易管理',
      '账户管理',
    ]);
    expect(QFT_WALLET_MENU.find((item) => item.key === 'trade')?.children?.map((child) => child.label)).toEqual([
      '收款历史',
      '充值历史',
      '提现历史',
    ]);
    expect(QFT_WALLET_MENU.find((item) => item.key === 'accountManage')?.children?.map((child) => child.label)).toEqual([
      '商户信息',
      '支付渠道认证',
      '结算管理',
      '代付验证管理',
    ]);
    expect([...QFT_WALLET_ACTIONS]).toEqual(['充值', '收款', '转账(代付)', '提现']);
  });

  it('租赁列表下拉直接使用已采常量；批量点击只提示待采集，不发写请求', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../app/property/property-rent-list-inner.tsx', import.meta.url)),
      'utf8',
    );
    expect(source.match(/QFT_VIEW_MENU_ITEMS\.map/g)).toHaveLength(1);
    expect(source.match(/QFT_BATCH_MENU_ITEMS\.map/g)).toHaveLength(1);
    expect(source).not.toMatch(/默认全部视图/);
    expect(source).not.toMatch(/批量录入房源/);
    expect(source).not.toMatch(/简约模式（列表）/);
    expect(source).not.toMatch(/微店招租码/);
    const batchStart = source.indexOf('data-testid="qft-batch-menu"');
    const batchEnd = source.indexOf('</div>', batchStart);
    expect(batchStart >= 0).toBe(true);
    expect(
      source.slice(batchStart, batchEnd).match(/待采集：\$\{item\}表单与提交接口尚未采集/g),
    ).toHaveLength(1);
    expect(source.slice(batchStart, batchEnd)).not.toMatch(/apiRequest/);
  });
});