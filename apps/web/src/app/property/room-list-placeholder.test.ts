import { describe, expect, it } from 'vitest';
import { resolveQftPlaceholderDataForIdentity } from './property-rent-list-inner';

describe('房间列表 placeholderData 按身份隔离（9.6 复审 #3）', () => {
  it('同一企业 + 成员 + 业态可复用上一页，跨身份一律不复用', () => {
    const previous = { items: [{ id: 'room-a', amount: '3800.00' }], total: 1 };
    const identityA = 'company-a::member-1::ROOM_JOINT';
    const identityB = 'company-b::member-1::ROOM_JOINT';
    const memberB = 'company-a::member-2::ROOM_JOINT';

    // 分页 / 切换 tab：同身份保留上一页，避免闪空。
    expect(resolveQftPlaceholderDataForIdentity(previous, identityA, identityA)).toBe(previous);
    // 切企、换成员、换业态：B 的请求返回前不得显示 A 的房间和金额。
    expect(resolveQftPlaceholderDataForIdentity(previous, identityA, identityB)).toBeUndefined();
    expect(resolveQftPlaceholderDataForIdentity(previous, identityA, memberB)).toBeUndefined();
    expect(resolveQftPlaceholderDataForIdentity(previous, undefined, identityA)).toBeUndefined();
    expect(resolveQftPlaceholderDataForIdentity(undefined, identityA, identityA)).toBeUndefined();
  });
});