/**
 * 巡房管理的二级菜单项。
 * 菜单与接口用同一个权限码 lease:patrol:view：没有它就不显示「巡房管理」，而不是显示后点进去 403。
 * 老职位升级时由迁移补发该权限码。
 */
export const PATROL_VIEW_PERMISSION = 'lease:patrol:view';

export interface PatrolMenuSubItem {
  label: string;
  href: string;
  match: (pathname: string) => boolean;
}

export function patrolMenuSubItems(hasPermission: (authCode: string) => boolean): PatrolMenuSubItem[] {
  if (!hasPermission(PATROL_VIEW_PERMISSION)) return [];
  return [
    {
      label: '巡房管理',
      href: '/patrol',
      match: (pathname) => pathname.startsWith('/patrol'),
    },
  ];
}

const HOUSING_VIEW_PERMISSION = 'lease:housing:view';

/**
 * 租赁管理一级入口。除了原有房源查看权限，只有巡房查看权限的职位也能进，
 * 这样「有接口权限却没有菜单入口」不会发生。
 */
export function canShowLeaseModule(hasPermission: (authCode: string) => boolean): boolean {
  return hasPermission(HOUSING_VIEW_PERMISSION) || hasPermission(PATROL_VIEW_PERMISSION);
}
