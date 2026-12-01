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
  | { kind: 'pending'; label: string }
  | { kind: 'unwired'; label: string }
  | { kind: 'flag'; flag: QftRoomMoreFlag; label: string };

export interface QftRoomMoreGroup {
  title: string;
  items: QftRoomMoreItem[];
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

/**
 * 空置菜单只采到 3.2.1 第二轮 C 的四个分组；定金入口在列表「定金」列图标，
 * 不在「更多」里。物品增配、装修、代金券、纸质合同也不出现在空置菜单。
 */
export function buildVacantRoomMoreGroups(options: QftRoomMoreOptions = { canEditSalesman: true, canDeleteRoom: true }): QftRoomMoreGroup[] {
  return [
    ...(options.canManageWorkOrders === false
      ? []
      : [
          {
            title: '维修/保洁',
            items: [action('repair', '登记维修'), action('clean', '登记保洁')],
          },
        ]),
    {
      title: '更多操作',
      items: [action('follow_up', '添加跟进'), action('quick_bill', '快速做账'), action('remark', '添加备注')],
    },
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

/**
 * 集中已租菜单按 3.2.1 第二轮 A 的 DOM 顺序输出分组。
 * 未采到表单的项只保留菜单项并标「待采集」；短信、电子合同标「未接入」。
 */
export function buildLeasedRoomMoreGroups(options: QftRoomMoreOptions): QftRoomMoreGroup[] {
  return [
    {
      title: '账单管理',
      items: [action('tenant_bill', '租客账单')],
    },
    ...(options.canManageWorkOrders === false
      ? []
      : [
          {
            title: '维修/保洁',
            items: [action('repair', '登记维修'), action('clean', '登记保洁')],
          },
        ]),
    {
      title: '代金券',
      items: [action('first_month_coupon', '首月代金券'), action('cash_coupon', '现金抵用券')],
    },
    {
      title: '更多操作',
      items: [
        ...(options.canEditSalesman ? [action('batch_salesman', '批量修改业务员')] : []),
        action('quick_bill', '快速做账'),
        action('add_arrears', '添加欠费'),
        action('follow_up', '添加跟进'),
        ...(options.canDeleteRoom ? [action('delete_room', '删除房间')] : []),
        action('remark', '添加备注'),
        unwired('发送短信'),
      ],
    },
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

export function buildQftRoomMoreGroups(
  room: Pick<QftRoomMoreRoom, 'leaseState'>,
  options: QftRoomMoreOptions,
): QftRoomMoreGroup[] {
  return room.leaseState === 'VACANT' ? buildVacantRoomMoreGroups(options) : buildLeasedRoomMoreGroups(options);
}

export function getQftRoomMoreMenuWidth(leaseState: string): number {
  return leaseState === 'VACANT' ? QFT_ROOM_MORE_VACANT_MENU_WIDTH : QFT_ROOM_MORE_LEASED_MENU_WIDTH;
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
      {groups.map((group) => (
        <QftRowActionGroup key={group.title} title={group.title} className="mb-2 break-inside-avoid">
          {group.items.map((item) => {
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
          })}
        </QftRowActionGroup>
      ))}
    </>
  );
}