import { describe, expect, it } from 'vitest';
import { PATROL_VIEW_PERMISSION, canShowLeaseModule, patrolMenuSubItems } from './patrol-nav';

function permissionsOf(codes: string[]) {
  return (authCode: string) => codes.includes(authCode);
}

describe('巡房菜单与巡房接口用同一个权限码', () => {
  it('有巡房查看权限时出现「巡房管理」，指向 /patrol', () => {
    const items = patrolMenuSubItems(permissionsOf([PATROL_VIEW_PERMISSION]));
    expect(items.map((item) => item.label)).toEqual(['巡房管理']);
    expect(items[0].href).toBe('/patrol');
    expect(items[0].match('/patrol')).toBe(true);
    expect(items[0].match('/patrol?tab=plans')).toBe(true);
  });

  it('只有房源查看权限时菜单不出现巡房，避免菜单可见但接口 403', () => {
    const items = patrolMenuSubItems(permissionsOf(['lease:housing:view']));
    expect(items).toEqual([]);
  });

  it('菜单权限码与接口装饰器使用的是同一个字符串', () => {
    expect(PATROL_VIEW_PERMISSION).toBe('lease:patrol:view');
  });

  it('只有巡房查看权限的职位也能看到租赁一级入口', () => {
    expect(canShowLeaseModule(permissionsOf([PATROL_VIEW_PERMISSION]))).toBe(true);
    expect(canShowLeaseModule(permissionsOf(['lease:housing:view']))).toBe(true);
    expect(canShowLeaseModule(permissionsOf(['finance:flow:view']))).toBe(false);
  });
});
