'use client';

import React from 'react';
import { QftRowActionGroup } from './qft-list-page';

export const QFT_ROOM_MORE_DELIVERY_APPROVAL_DISABLED_NOTICE =
  '您未开启交割单审批设置，未租房间不能登记交割单';

export const QFT_ROOM_MORE_VACANT_MENU_WIDTH = 240;
export const QFT_ROOM_MORE_LEASED_MENU_WIDTH = 480;

export type QftRoomMoreFlag = 'isDirty' | 'isConfiguring' | 'isFrozen';

export type QftRoomMoreAction =
  | 'tenant_bill'
  | 'repair'
  | 'clean'
  | 'first_month_coupon'
  | 'cash_coupon'
  | 'batch_salesman'
  | 'quick_bill'
  | 'add_arrears'
  | 'follow_up'
  | 'delete_room'
  | 'remark'
  | 'create_delivery_order'
  | 'renew'
  | 'extend'
  | 'checkout'
  | 'exchange'
  | 'original_exchange'
  | 'sublease';

export type QftRoomMoreItem =
  | { kind: 'action'; action: QftRoomMoreAction; label: string }
  | { kind: 'settings'; label: string }
  | { kind: 'pending'; label: string }
  | { kind: 'unwired'; label: string }
  | { kind: 'flag'; flag: QftRoomMoreFlag; label: string };

export interface QftRoomMoreGroup {
  title: string;
  items: QftRoomMoreItem[];
  showTitle?: boolean;
}

export interface QftRoomMoreRoom {
  leaseState: string;
  businessType?: string;
  isDirty?: boolean;
  isConfiguring?: boolean;
  isFrozen?: boolean;
}

export interface QftRoomMoreOptions {
  canEditSalesman: boolean;
  canDeleteRoom: boolean;
  /** 与房间详情入口一致：没有工单管理权限时不显示登记维修/登记保洁。 */
  canManageWorkOrders?: boolean;
  /** 显式为 false 时隐藏添加跟进和添加备注。 */
  canWriteHousing?: boolean;
  isListRow?: boolean;
}

/**
 * 全房通表单尚未采集的办理项：菜单照常可点进现有占位流程，但必须标「待采集」，
 * 与已采集的「租客换房」区分开。原条件换房只打开待采集占位，不得走旧换房办理。
 */
const PENDING_COLLECTION_ACTIONS: ReadonlySet<QftRoomMoreAction> = new Set([
  'sublease',
  'original_exchange',
  'extend',
]);

const action = (id: QftRoomMoreAction, label: string): QftRoomMoreItem => ({ kind: 'action', action: id, label });
const pending = (label: string): QftRoomMoreItem => ({ kind: 'pending', label });
const unwired = (label: string): QftRoomMoreItem => ({ kind: 'unwired', label });
const flag = (key: QftRoomMoreFlag, label: string): QftRoomMoreItem => ({ kind: 'flag', flag: key, label });

const OPERATIONAL_FLAGS: QftRoomMoreItem[] = [
  flag('isDirty', '设为脏房'),
  flag('isConfiguring', '设为配置'),
  flag('isFrozen', '冻结房间'),
];

const WORK_ORDER_GROUP: QftRoomMoreGroup = {
  title: '维修/保洁',
  items: [action('repair', '登记维修'), action('clean', '登记保洁')],
};

function buildMoreOperations(
  options: QftRoomMoreOptions,
  { withTenant, canDeleteRoom }: { withTenant: boolean; canDeleteRoom: boolean },
): QftRoomMoreGroup {
  const followUp = options.canWriteHousing === false ? [] : [action('follow_up', '添加跟进')];
  const remark = options.canWriteHousing === false ? [] : [action('remark', '添加备注')];
  const deleteRoom = canDeleteRoom ? [action('delete_room', '删除房间')] : [];
  const quickBill = action('quick_bill', '快速做账');
  return {
    title: '更多操作',
    items: withTenant
      ? [
          ...(options.canEditSalesman ? [action('batch_salesman', '批量修改业务员')] : []),
          quickBill,
          action('add_arrears', '添加欠费'),
          ...followUp,
          ...deleteRoom,
          ...remark,
          unwired('发送短信'),
        ]
      : [...followUp, quickBill, ...deleteRoom, ...remark],
  };
}

/**
 * 房态卡、集中管理及合租已定沿用原菜单，待单独核对。
 */
export function buildVacantRoomMoreGroups(options: QftRoomMoreOptions = { canEditSalesman: true, canDeleteRoom: true }): QftRoomMoreGroup[] {
  return [
    ...(options.canManageWorkOrders === false ? [] : [WORK_ORDER_GROUP]),
    buildMoreOperations(options, { withTenant: false, canDeleteRoom: false }),
    {
      title: '交割单',
      items: [action('create_delivery_order', '创建交割单')],
    },
    {
      title: '运营状态',
      items: OPERATIONAL_FLAGS,
    },
  ];
}

export function buildLeasedRoomMoreGroups(options: QftRoomMoreOptions): QftRoomMoreGroup[] {
  return [
    {
      title: '账单管理',
      items: [action('tenant_bill', '租客账单')],
    },
    ...(options.canManageWorkOrders === false ? [] : [WORK_ORDER_GROUP]),
    {
      title: '代金券',
      items: [action('first_month_coupon', '首月代金券'), action('cash_coupon', '现金抵用券')],
    },
    buildMoreOperations(options, { withTenant: true, canDeleteRoom: options.canDeleteRoom }),
    {
      title: '合同',
      items: [unwired('电子合同'), pending('纸质合同'), action('create_delivery_order', '创建交割单')],
    },
    {
      title: '退/续/延/换/原/转',
      items: [
        action('renew', '续约'),
        action('extend', '延期'),
        action('checkout', '退房'),
        action('exchange', '换房'),
        action('original_exchange', '原条件换房'),
        action('sublease', '转租'),
      ],
    },
    {
      title: '物品增减',
      items: [pending('物品搬出'), pending('物品增配'), pending('批量增配')],
    },
    {
      title: '装修管理',
      items: [pending('添加进展'), pending('装修结束')],
    },
    {
      title: '运营状态',
      items: OPERATIONAL_FLAGS,
    },
  ];
}

type RoomMoreMenuState = Pick<QftRoomMoreRoom, 'leaseState' | 'businessType' | 'isFrozen'>;

function usesCollectedListMenu(room: RoomMoreMenuState, options: Pick<QftRoomMoreOptions, 'isListRow'>): boolean {
  // P1 未采到集中管理或合租已定。
  return options.isListRow === true && (
    room.businessType === 'WHOLE' || (room.businessType === 'JOINT' && room.leaseState !== 'RESERVED')
  );
}

function buildCollectedListGroups(room: RoomMoreMenuState, options: QftRoomMoreOptions): QftRoomMoreGroup[] {
  const canDeleteRoom = room.businessType === 'JOINT' && options.canDeleteRoom;
  const expired = room.leaseState === 'EXPIRED';
  const sections: QftRoomMoreGroup[] = room.leaseState === 'VACANT' || room.leaseState === 'RESERVED'
    ? [
        buildMoreOperations(options, { withTenant: false, canDeleteRoom }),
        { title: '交割单', items: [action('create_delivery_order', '创建交割单')] },
      ]
    : [
        { title: '账单管理', items: [action('tenant_bill', '租客账单')] },
        ...(options.canManageWorkOrders === false ? [] : [WORK_ORDER_GROUP]),
        { title: '代金券', items: [action('first_month_coupon', '首月代金券'), action('cash_coupon', '现金抵用券')] },
        buildMoreOperations(options, { withTenant: true, canDeleteRoom }),
        { title: '合同/交割单', items: [unwired('电子合同'), pending('纸质合同')] },
        {
          title: '租约办理',
          items: [
            ...(expired ? [action('checkout', '退房')] : []),
            action('exchange', '换房'),
            action('original_exchange', '原条件换房'),
            action('sublease', '转租'),
            ...(expired ? [action('renew', '续约')] : []),
            action('extend', '延期'),
          ],
        },
      ];
  return [
    { title: '列表功能设置', items: [{ kind: 'settings', label: '列表功能设置' }], showTitle: false },
    ...sections.map((group) => ({ ...group, showTitle: false })),
    {
      title: '运营状态',
      items: room.isFrozen
        ? [OPERATIONAL_FLAGS[0], OPERATIONAL_FLAGS[1], flag('isFrozen', '解冻房间')]
        : OPERATIONAL_FLAGS,
      showTitle: false,
    },
  ];
}

export function buildQftRoomMoreGroups(
  room: RoomMoreMenuState,
  options: QftRoomMoreOptions,
): QftRoomMoreGroup[] {
  if (usesCollectedListMenu(room, options)) return buildCollectedListGroups(room, options);
  return room.leaseState === 'VACANT' ? buildVacantRoomMoreGroups(options) : buildLeasedRoomMoreGroups(options);
}

export function getQftRoomMoreMenuWidth(room: RoomMoreMenuState, options: Pick<QftRoomMoreOptions, 'isListRow'>): number {
  const compact = room.leaseState === 'VACANT' || (room.leaseState === 'RESERVED' && usesCollectedListMenu(room, options));
  return compact ? QFT_ROOM_MORE_VACANT_MENU_WIDTH : QFT_ROOM_MORE_LEASED_MENU_WIDTH;
}

/** 菜单正文的 CSS 上限 `max-h-[70vh]`；标题与内边距另算。 */
export const QFT_ROOM_MORE_MENU_BODY_MAX_RATIO = 0.7;
/** 标题行（含下边距、边框）与容器 p-2 的合计预留高度。 */
export const QFT_ROOM_MORE_MENU_CHROME_HEIGHT = 46;
const QFT_ROOM_MORE_GROUP_TITLE_HEIGHT = 24;
const QFT_ROOM_MORE_ITEM_HEIGHT = 30;
const QFT_ROOM_MORE_GROUP_GAP = 8;
const QFT_ROOM_MORE_SECTION_DIVIDER_HEIGHT = 5;

/**
 * 菜单在视口里可能达到的真实高度：按分组项数估算正文高度，
 * 再以 `70vh` 封顶，最后加上标题与内边距。
 * 短菜单按实际项数算，长菜单按 CSS 上限算，不能再写死 320px。
 */
export function resolveQftRoomMoreMenuHeight(
  groups: ReadonlyArray<QftRoomMoreGroup>,
  viewportHeight: number,
): number {
  const contentHeight = groups.reduce(
    (total, group) =>
      total +
      (group.showTitle === false ? QFT_ROOM_MORE_SECTION_DIVIDER_HEIGHT : QFT_ROOM_MORE_GROUP_TITLE_HEIGHT) +
      group.items.length * QFT_ROOM_MORE_ITEM_HEIGHT +
      QFT_ROOM_MORE_GROUP_GAP,
    0,
  );
  const bodyMax = Math.ceil(viewportHeight * QFT_ROOM_MORE_MENU_BODY_MAX_RATIO);
  return Math.min(contentHeight, bodyMax) + QFT_ROOM_MORE_MENU_CHROME_HEIGHT;
}

/**
 * 「更多 / ⋯」菜单定位。
 *
 * 已租菜单实际宽 480px，不能按空置菜单的 240px 去算右边界；
 * 统一按菜单真实宽度夹在视口内，避免靠右卡片把菜单顶出屏幕。
 */
export function resolveQftRoomMoreMenuPosition(
  anchor: { right: number; bottom: number },
  options: {
    menuWidth: number;
    menuHeight?: number;
    viewportWidth: number;
    viewportHeight: number;
    gutter?: number;
  },
): { x: number; y: number } {
  const gutter = options.gutter ?? 12;
  const menuHeight = options.menuHeight ?? 420;
  const maxX = Math.max(gutter, options.viewportWidth - options.menuWidth - gutter);
  const maxY = Math.max(gutter, options.viewportHeight - menuHeight - gutter);
  return {
    x: Math.min(Math.max(gutter, anchor.right - options.menuWidth), maxX),
    y: Math.min(Math.max(gutter, anchor.bottom + 4), maxY),
  };
}

/**
 * 所有房态卡入口（平铺卡「⋯」、合租/集中卡「操作」、简约列表「更多」）共用的定位：
 * 宽度按房态取，高度按该房态实际分组项数 + `70vh` 封顶估算，不能再传固定 320/420。
 */
export function resolveQftRoomMoreMenuLayout(
  room: RoomMoreMenuState,
  options: QftRoomMoreOptions,
  anchor: { right: number; bottom: number },
  viewport: { width: number; height: number },
): { x: number; y: number } {
  return resolveQftRoomMoreMenuPosition(anchor, {
    menuWidth: getQftRoomMoreMenuWidth(room, options),
    menuHeight: resolveQftRoomMoreMenuHeight(
      buildQftRoomMoreGroups(room, options),
      viewport.height,
    ),
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
  });
}

export type QftRoomDepositColumnTarget = 'view_records' | 'add_deposit';

/**
 * 列表「定金」列图标：已有锁房定金时查看记录，否则进入登记（添加）定金。
 * 空置「更多」不再提供登记定金入口。
 */
export function resolveQftRoomDepositColumnTarget(hasEarnest: boolean): QftRoomDepositColumnTarget {
  return hasEarnest ? 'view_records' : 'add_deposit';
}

const ACTION_TONE: Partial<Record<QftRoomMoreAction, string>> = {
  tenant_bill: 'font-medium text-[#245ce5] hover:bg-[#e4eeff]/60',
  checkout: 'text-[#a43e42] hover:bg-[#fff6f5]',
  sublease: 'text-[#9a5b10] hover:bg-[#fef7ec]',
  first_month_coupon: 'text-[#9a5b10] hover:bg-[#fef7ec]',
  cash_coupon: 'text-[#9a5b10] hover:bg-[#fef7ec]',
};

function itemTone(item: Extract<QftRoomMoreItem, { kind: 'action' }>): string {
  return ACTION_TONE[item.action] ?? 'text-[#3b4459] hover:bg-[#f3f6fa]';
}

export function QftRoomMoreMenuGroups({
  room, groups, onAction, onToggleFlag, onNotice, deliveryApprovalEnabled,
}: {
  room: QftRoomMoreRoom;
  groups: QftRoomMoreGroup[];
  onAction: (action: QftRoomMoreAction) => void;
  onToggleFlag: (flag: QftRoomMoreFlag) => void;
  onNotice: (message: string) => void;
  deliveryApprovalEnabled: boolean;
}) {
  const handleAction = (id: QftRoomMoreAction) => {
    if (id === 'create_delivery_order' && room.leaseState === 'VACANT' && !deliveryApprovalEnabled) {
      onNotice(QFT_ROOM_MORE_DELIVERY_APPROVAL_DISABLED_NOTICE);
      return;
    }
    onAction(id);
  };

  return (
    <>
      {groups.map((group) => {
        const items = group.items.map((item) => {
          if (item.kind === 'settings') {
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => onNotice(`${item.label}待核`)}
                className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
              >
                {item.label}
              </button>
            );
          }
          if (item.kind === 'flag') {
            return (
              <label
                key={item.label}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#526077] hover:bg-[#f3f6fa]"
              >
                <input
                  type="checkbox"
                  checked={Boolean(room[item.flag])}
                  onChange={() => onToggleFlag(item.flag)}
                  className="h-3.5 w-3.5 accent-[#245ce5]"
                />
                <span>{item.label}</span>
              </label>
            );
          }
          if (item.kind === 'pending' || item.kind === 'unwired') {
            const badge = item.kind === 'pending' ? '待采集' : '未接入';
            return (
              <button
                key={item.label}
                type="button"
                disabled
                aria-disabled="true"
                title={badge}
                className="flex w-full cursor-not-allowed items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#8b8fa3]"
              >
                <span>{item.label}</span>
                <span className="rounded bg-[#f1f5f9] px-1 py-0.5 text-[10px] text-[#8b8fa3]">{badge}</span>
              </button>
            );
          }
          return (
            <button
              key={item.label}
              type="button"
              onClick={() => handleAction(item.action)}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left ${itemTone(item)}`}
            >
              <span className="flex items-center gap-1.5">
                {item.label}{' '}
                {PENDING_COLLECTION_ACTIONS.has(item.action) && (
                  <span
                    data-pending-collection
                    className="rounded border border-[#f3d9a8] bg-[#fef7ec] px-1 py-0 text-[10px] font-normal text-[#9a5b10]"
                  >
                    待采集
                  </span>
                )}
              </span>
            </button>
          );
        });
        if (group.showTitle === false) {
          return (
            <div
              key={group.title}
              className="mb-2 break-inside-avoid border-b border-[var(--mw-border)] pb-1 first:[column-span:all] last:mb-0 last:border-b-0 last:pb-0"
            >
              {items}
            </div>
          );
        }
        return (
          <QftRowActionGroup key={group.title} title={group.title} className="mb-2 break-inside-avoid">
            {items}
          </QftRowActionGroup>
        );
      })}
    </>
  );
}
