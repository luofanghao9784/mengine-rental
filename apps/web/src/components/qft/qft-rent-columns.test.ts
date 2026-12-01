import { describe, expect, it } from 'vitest';
import {
  QFT_SPEC_VISIBLE_LABELS,
  partitionQftRentColumnsForSettings,
  resolveQftFrozenVisibleColumnKeys,
  resolveQftRentColumns,
  sortQftRentColumnsForSettings,
  type QftRentBusinessType,
} from './qft-rent-columns';

const EXPECTED_OPTION_LABELS = {
  WHOLE: [
    '房源编号', '店面', '区域', '物业地址', '门牌号', '户型', '建筑面积', '收房价格',
    '租客姓名', '联系电话', '特色标签', '出房价格', '押金', '开始时间', '到期时间',
    '租赁期限', '赠送天数', '累计租期', '缴费方式', '合同性质', '智能设备', '业务人员',
    '底价', '定价', '定金', '房源推广', '空置期', '审核', '核验状态',
  ],
  JOINT: [
    '房源编号', '区域', '店面', '物业地址', '门牌号', '房间号', '卫生间', '阳台', '空调',
    '房型', '套内面积', '租客姓名', '联系电话', '特色标签', '性别', '年龄', '出房价格',
    '押金', '开始时间', '结束时间', '赠送天数', '租赁期限', '累计租期', '缴费方式',
    '合同性质', '业务人员', '智能设备', '底价', '定价', '定金', '房源推广', '空置期',
    '审核', '核验状态',
  ],
  CENTRALIZED: [
    '店面', '区域', '物业地址', '门牌号', '建筑面积', '户型', '租客姓名', '特色标签',
    '出房价格', '押金', '开始时间', '到期时间', '赠送天数', '租赁期限', '累计租期',
    '缴费方式', '合同性质', '业务员', '智能设备', '底价', '定价', '定金', '房源推广',
    '朝向', '空置期', '装修状态', '宽带', '审核', '核验状态',
  ],
} as const;

const EXPECTED_OPTION_COUNTS: Record<QftRentBusinessType, number> = {
  WHOLE: 29,
  JOINT: 34,
  CENTRALIZED: 29,
};

describe('qft-rent-columns', () => {
  it.each([
    ['WHOLE', 'WHOLE'],
    ['JOINT', 'JOINT'],
    ['CENTRALIZED', 'CENTRALIZED'],
  ] as const)('默认可见列与规格一致：%s', (biz, key) => {
    const cols = resolveQftRentColumns(biz);
    const visibleLabels = cols.filter((c) => c.visible).map((c) => c.label).sort();
    expect(visibleLabels).toEqual([...QFT_SPEC_VISIBLE_LABELS[key]].sort());
  });

  it.each(['WHOLE', 'JOINT', 'CENTRALIZED'] as const)(
    '列设置默认项完整精确对齐 batch-A（整租 29 / 合租 34 / 集中 29）：%s',
    (biz) => {
      const sorted = sortQftRentColumnsForSettings(resolveQftRentColumns(biz), biz);
      // 完整精确断言：不截前缀、不漏额外列。
      expect(sorted.map((col) => col.label)).toEqual([...EXPECTED_OPTION_LABELS[biz]]);
      expect(sorted).toHaveLength(EXPECTED_OPTION_COUNTS[biz]);
      expect(sorted.every((col) => !col.pendingCollection)).toBe(true);
    },
  );

  it('未采集旧列默认不可见，且不会混进已采列设置顺序', () => {
    for (const biz of ['WHOLE', 'JOINT', 'CENTRALIZED'] as const) {
      const { collected, pending } = partitionQftRentColumnsForSettings(
        resolveQftRentColumns(biz),
        biz,
      );
      expect(collected.map((col) => col.key)).not.toContain('butlerName');
      expect(collected.map((col) => col.key)).not.toContain('wegArrearsDays');
      expect(pending.length).toBeGreaterThan(0);
      expect(pending.every((col) => col.visible === false)).toBe(true);
      expect(pending.every((col) => col.pendingCollection === true)).toBe(true);
    }
  });

  it('图钉按表格实际冻结的可见列计算，而不是列设置弹层顺序', () => {
    const whole = resolveQftRentColumns('WHOLE');
    expect(resolveQftFrozenVisibleColumnKeys(whole, 2)).toEqual(['storeName', 'propertyAddress']);
    // 房源编号默认隐藏，即便排在列设置第一项也不能被标记为已冻结。
    expect(resolveQftFrozenVisibleColumnKeys(whole, 2)).not.toContain('houseCode');
    expect(resolveQftFrozenVisibleColumnKeys(whole, 0)).toEqual([]);
    expect(resolveQftFrozenVisibleColumnKeys(whole, 99)).toHaveLength(
      whole.filter((col) => col.visible).length,
    );
    // 历史旧列可见且排在冻结范围内时，也属于表格实际冻结集合。
    const sparse = whole.map((column) => ({
      ...column,
      visible: column.key === 'storeName' || column.key === 'butlerName',
    }));
    expect(resolveQftFrozenVisibleColumnKeys(sparse, 2)).toEqual(['storeName', 'butlerName']);
    expect(resolveQftFrozenVisibleColumnKeys(sparse, 5)).toEqual(['storeName', 'butlerName']);
  });

  it('集中列表保留委托模式为待采集可选列', () => {
    const cols = resolveQftRentColumns('CENTRALIZED');
    const entrust = cols.find((c) => c.key === 'entrustMode');
    expect(entrust).toBeTruthy();
    expect(entrust?.visible).toBe(false);
    expect(entrust?.pendingCollection).toBe(true);
  });
});