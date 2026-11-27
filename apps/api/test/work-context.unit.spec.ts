import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CreateEntrustPayoutRequestSchema } from '@mengine/contracts';
import type { VisibleRangePolicyDto, WorkContextDto } from '@mengine/contracts';
import { isStoreIdInTenantScope, resolveAllowedStoreIds } from '../src/common/data-scope.helper';
import type { TenantContext } from '../src/common/tenant.context';
import {
  buildWorkContextOptions,
  defaultWorkStoreId,
  resolveWorkSelection,
  workStoresInContext,
  workStoreWhere,
} from '../src/common/work-context';

const stores = [
  { id: '测试一店', storeName: '测试一店', cityId: '演示市', cityName: '演示市', groups: [] },
  { id: '测试二店', storeName: '测试二店', cityId: '演示市', cityName: '演示市', groups: [] },
  { id: '测试三店', storeName: '测试三店', cityId: '样例市', cityName: '样例市', groups: [{ id: '测试组' }] },
  { id: '测试四店', storeName: '测试四店', cityId: '样例市', cityName: '样例市', groups: [] },
];
const blank = { workScopeMode: null, currentWorkCityId: null, currentWorkStoreId: null };
const policy: VisibleRangePolicyDto = {
  viewRefineDataMode: 1,
  primaryScopeMode: 'ALL',
  canSeeCityIds: [],
  canSeeStoreIds: [],
  canSeeStoreGroupIds: [],
  canSeeOtherDepositStatus: false,
  canSeeOtherTreatCheckOut: false,
  canSeeOtherTreatBarter: false,
  canSeeOtherTreatSublease: false,
  canSeeRoomIsFreeze: false,
  otherStoreCityIds: [],
  otherStoreIds: ['测试四店'],
  otherStoreGroupIds: [],
  otherStoreNotRented: true,
  otherStoreOneselfDepositStatus: false,
  otherStoreOneselfAlreadyRented: false,
  otherStoreOneselfAlreadyRecv: false,
  otherStoreOtherTreatCheckOut: false,
  otherStoreOtherTreatBarter: false,
  otherStoreOtherTreatSublease: false,
  otherStoreRoomIsFreeze: false,
};
const member: TenantContext = {
  memberId: '测试成员', userId: '测试用户', companyId: '测试公司', positionId: '测试职位',
  cityId: '演示市', storeId: '测试一店', groupId: null, sessionId: '测试会话',
  displayName: '测试员工', phoneMasked: '000****0000', requestId: '测试请求',
  visibleRangePolicy: policy, fieldMaskingConfig: {}, authCodes: [], isSuperManager: false, dataRange: 'STORE',
};

describe('工作范围', () => {
  it.each(['SELF', 'GROUP', 'STORE'] as const)('%s 默认只能选主店，跨店房态矩阵不能授权切换', (dataRange) => {
    const { options } = buildWorkContextOptions({ ...member, dataRange }, stores, blank);
    expect(options.stores.map((store) => store.id)).toEqual(['测试一店']);
    expect(resolveWorkSelection(options, { mode: 'STORE', storeId: '测试二店' })).toBeUndefined();
    expect(resolveWorkSelection(options, { mode: 'STORE', storeId: '测试四店' })).toBeUndefined();
    expect(resolveWorkSelection(options, { mode: 'CITY', cityId: '演示市' })).toBeUndefined();
    expect(resolveWorkSelection(options, { mode: 'COMPANY' })).toBeUndefined();
  });

  it('分组白名单门店可作为城市筛选条件，门店级操作仍需门店授权', () => {
    const saved: WorkContextDto = { workScopeMode: 'CITY', currentWorkCityId: '样例市', currentWorkStoreId: null };
    const { options, primaryVisibleStoreIds } = buildWorkContextOptions({
      ...member,
      dataRange: 'CITY',
      visibleRangePolicy: { ...policy, canSeeStoreGroupIds: ['测试组'] },
    }, stores, saved);
    const tenant = { ...member, primaryVisibleStoreIds, workContextOptions: options };
    expect(primaryVisibleStoreIds).toEqual(['测试一店', '测试二店']);
    expect(workStoresInContext(options).map((store) => store.id)).toEqual(['测试三店']);
    expect(workStoreWhere(tenant)).toEqual({ storeId: '测试三店' });
    expect(workStoreWhere(tenant, '测试三店')).toEqual({ storeId: '测试三店' });
    expect(() => workStoreWhere(tenant, '测试四店')).toThrow('筛选门店超出当前工作范围');
    expect(() => workStoreWhere(tenant, '测试一店')).toThrow('筛选门店超出当前工作范围');
    expect(() => defaultWorkStoreId(tenant)).toThrow('当前工作范围没有可用门店');
    expect(tenant.storeId).toBe('测试一店');
    expect(resolveAllowedStoreIds(tenant)).toEqual([]);
    expect(isStoreIdInTenantScope(tenant, '测试三店')).toBe(false);
    expect(isStoreIdInTenantScope(tenant, '测试一店')).toBe(false);
    expect(isStoreIdInTenantScope(tenant, '测试四店')).toBe(false);
  });

  it('城市与门店白名单扩大可选门店，已撤销的会话选择回退到主店', () => {
    const saved: WorkContextDto = { workScopeMode: 'STORE', currentWorkCityId: '样例市', currentWorkStoreId: '测试三店' };
    const { options } = buildWorkContextOptions(member, stores, saved);
    expect(options.context).toEqual({ workScopeMode: 'STORE', currentWorkCityId: '演示市', currentWorkStoreId: '测试一店' });
    const { options: allowed } = buildWorkContextOptions({
      ...member,
      visibleRangePolicy: { ...policy, canSeeCityIds: ['样例市'], canSeeStoreIds: ['测试二店'] },
    }, stores, saved);
    expect(allowed.stores).toHaveLength(4);
    expect(allowed.context).toEqual(saved);
  });

  it.each([
    { dataRange: 'COMPANY', isSuperManager: false },
    { dataRange: 'SELF', isSuperManager: true },
  ] as const)('公司权限可以选择全公司与任意有权限的城市', (range) => {
    const { options } = buildWorkContextOptions({ ...member, ...range }, stores, {
      ...blank, workScopeMode: 'COMPANY',
    });
    const tenant = { ...member, workContextOptions: options };
    expect(workStoreWhere(tenant)).toEqual({});
    expect(workStoreWhere(tenant, '测试二店')).toEqual({ storeId: '测试二店' });
    expect(resolveWorkSelection(options, { mode: 'CITY', cityId: '样例市' })?.workScopeMode).toBe('CITY');
  });
});

describe('门店切换回归', () => {
  it('代付请求允许省略门店，显式门店仍须为 UUID', () => {
    const input = {
      financeFlowId: '00000000-0000-4000-8000-000000000001',
      walletId: '00000000-0000-4000-8000-000000000002',
      publicTag: 'PRIVATE_PERSON', shouldAmount: '10.00', platformFee: '0.00', channelFee: '0.00',
      payeeName: '测试收款人', bankAccountNo: '00000000', bankName: '测试银行',
    };
    expect(CreateEntrustPayoutRequestSchema.parse(input).storeId).toBeUndefined();
    expect(CreateEntrustPayoutRequestSchema.safeParse({ ...input, storeId: input.walletId }).success).toBe(true);
    expect(CreateEntrustPayoutRequestSchema.safeParse({ ...input, storeId: '测试门店' }).success).toBe(false);
  });

  it('工作上下文迁移在同一事务中创建枚举和会话列', () => {
    const migration = readFileSync(resolve(
      __dirname, '../../../packages/database/prisma/migrations/20261127000000_session_work_context/migration.sql',
    ), 'utf8').trim();
    expect(migration).toMatch(/^BEGIN;\s+CREATE TYPE "WorkScopeMode"[^;]*;\s+ALTER TABLE "refresh_sessions"[^;]*;\s+COMMIT;$/);
  });
});
