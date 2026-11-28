'use client';

import React from 'react';
import { QftFilterDrawer } from '@/components/qft/qft-filter-drawer';
import { getFrozenConditions } from '@/components/qft/qft-list-interactions';
import { MwSelect } from '@/components/mw-select';
import { STAFF_ROLE_FILTER_LABELS } from '@/components/property/property-labels';
import { SearchableMemberSelect } from '@/components/property/searchable-member-select';
import { QFT_VACANT_DAYS_RANGE_LABELS, QFT_VACANT_DAYS_RANGE_OPTIONS } from '@/lib/vacant-days-display';

export interface ExtendedRoomFilters {
  businessType: string;
  leaseState: string;
  subState: string;
  storeId: string;
  keyword: string;
  searchField: string;
  searchValue: string;
  staffRole: string;
  staffMemberId: string;
  decorationState: string;
  minPrice: string;
  maxPrice: string;
  minFloorPrice: string;
  maxFloorPrice: string;
  orientation: string;
  minFloor: string;
  maxFloor: string;
  minArea: string;
  maxArea: string;
  roomTypeName: string;
  houseTag: string;
  vacantDaysRange: string;
  minVacantDays: string;
  maxVacantDays: string;
  salesmanMemberId: string;
  butlerMemberId: string;
  hasPrivateBath: boolean;
  hasBalcony: boolean;
  hasAirConditioner: boolean;
  hasSmartLock: boolean;
  hasSmartMeter: boolean;
  onlyDirty: boolean;
  onlyFrozen: boolean;
  onlyConfiguring: boolean;
  onlyExpired: boolean;
  burnHouseOnly: boolean;
  onlyWegArrears: boolean;
}

export const INITIAL_EXTENDED_FILTERS: ExtendedRoomFilters = {
  businessType: '',
  leaseState: '',
  subState: 'ALL',
  storeId: '',
  keyword: '',
  searchField: 'doorNumber',
  searchValue: '',
  staffRole: 'salesman',
  staffMemberId: '',
  decorationState: '',
  minPrice: '',
  maxPrice: '',
  minFloorPrice: '',
  maxFloorPrice: '',
  orientation: '',
  minFloor: '',
  maxFloor: '',
  minArea: '',
  maxArea: '',
  roomTypeName: '',
  houseTag: '',
  vacantDaysRange: '',
  minVacantDays: '',
  maxVacantDays: '',
  salesmanMemberId: '',
  butlerMemberId: '',
  hasPrivateBath: false,
  hasBalcony: false,
  hasAirConditioner: false,
  hasSmartLock: false,
  hasSmartMeter: false,
  onlyDirty: false,
  onlyFrozen: false,
  onlyConfiguring: false,
  onlyExpired: false,
  burnHouseOnly: false,
  onlyWegArrears: false,
};

const operationOptions: Record<string, string> = {
  FROZEN: '冻结房间',
  DIRTY: '脏房',
  CONFIGURING: '配置中',
  TREAT_CHECKOUT: '待退房',
  TREAT_BARTER: '待换房',
  TREAT_SUBLEASE: '待转租',
};

const decorationOptions: Record<string, string> = { FINE: '精装', SIMPLE: '简装', ROUGH: '毛坯', NEW: '新装待配置' };

const flagFields = {
  hasPrivateBath: '独卫',
  hasBalcony: '阳台',
  hasAirConditioner: '空调',
  hasSmartLock: '智能门锁',
  hasSmartMeter: '智能水电表',
  onlyDirty: '仅脏房',
  onlyFrozen: '仅冻结',
  onlyConfiguring: '仅配置中',
  onlyExpired: '仅已到期',
  burnHouseOnly: '烧房预警',
  onlyWegArrears: '水电欠费',
};

const textFields = {
  keyword: '物业地址 / 关键词',
  roomTypeName: '房型',
  houseTag: '特色标签',
  minPrice: '最低定价',
  maxPrice: '最高定价',
  minFloorPrice: '最低收房底价',
  maxFloorPrice: '最高收房底价',
  minArea: '最小套内面积',
  maxArea: '最大套内面积',
  minFloor: '最低楼层',
  maxFloor: '最高楼层',
  orientation: '朝向',
  minVacantDays: '最少空置天数',
  maxVacantDays: '最多空置天数',
};

type RoomFilterStores = ReadonlyArray<{ id: string; storeName: string }>;
type RoomFilterMembers = ReadonlyArray<{ id: string; displayName: string }>;

export function getFrozenRoomConditions(
  filters: ExtendedRoomFilters, frozen: boolean, stores: RoomFilterStores, members: RoomFilterMembers,
) {
  const memberName = (id: string) => members.find((member) => member.id === id)?.displayName ?? '';
  return getFrozenConditions(filters, frozen, [
    { key: 'storeId', label: '店面', display: (value) => stores.find((store) => store.id === value.storeId)?.storeName ?? '' },
    { key: 'subState', label: '运营状态', display: (value) => operationOptions[value.subState] ?? '' },
    { key: 'decorationState', label: '装修状态', display: (value) => decorationOptions[value.decorationState] ?? '' },
    {
      key: 'vacantDaysRange',
      label: '空置时间',
      display: (value) => (value.vacantDaysRange && value.vacantDaysRange !== 'custom' ? (QFT_VACANT_DAYS_RANGE_LABELS[value.vacantDaysRange] ?? '') : ''),
    },
    { key: 'staffMemberId', label: '归属人', display: (value) => memberName(value.staffMemberId) },
    { key: 'salesmanMemberId', label: '出房业务员', display: (value) => memberName(value.salesmanMemberId) },
    { key: 'butlerMemberId', label: '房源管家', display: (value) => memberName(value.butlerMemberId) },
    ...(Object.keys(textFields) as Array<keyof typeof textFields>).map((key) => ({
      key,
      label: textFields[key],
      display: (value: ExtendedRoomFilters) => value[key],
    })),
    ...(Object.keys(flagFields) as Array<keyof typeof flagFields>).map((key) => ({
      key,
      label: flagFields[key],
      display: (value: ExtendedRoomFilters) => value[key] ? '是' : '',
    })),
  ]);
}

export function MoreFiltersDrawer({
  open, filters, stores, members, frozen, onApply, onClose,
}: {
  open: boolean;
  filters: ExtendedRoomFilters;
  stores: RoomFilterStores;
  members: RoomFilterMembers;
  frozen: boolean;
  onApply: (next: ExtendedRoomFilters, frozen: boolean, cleared: boolean) => void;
  onClose: () => void;
}) {
  return (
    <QftFilterDrawer
      open={open}
      value={filters}
      emptyValue={INITIAL_EXTENDED_FILTERS}
      frozen={frozen}
      onApply={onApply}
      onClose={onClose}
    >
      {(draft, onChange) => {
        const setField = <K extends keyof ExtendedRoomFilters>(key: K, value: ExtendedRoomFilters[K]) => {
          onChange({ ...draft, [key]: value });
        };

        return <>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-[#526077]">店面</span>
              <MwSelect
                size="sm"
                value={draft.storeId}
                onChange={(e) => setField('storeId', e.target.value)}
                className="w-full"
              >
                <option value="">全部店面</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.storeName}
                  </option>
                ))}
              </MwSelect>
            </label>
            <label className="space-y-1">
              <span className="text-[#526077]">运营状态</span>
              <MwSelect
                size="sm"
                value={draft.subState}
                onChange={(e) => setField('subState', e.target.value)}
                className="w-full"
              >
                <option value="ALL">全部</option>
                {Object.entries(operationOptions).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </MwSelect>
            </label>
            <label className="space-y-1">
              <span className="text-[#526077]">物业地址 / 关键词</span>
              <input
                type="text"
                placeholder="输入小区/楼盘/门牌号"
                value={draft.keyword}
                onChange={(e) => setField('keyword', e.target.value)}
                className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#526077]">装修状态</span>
              <MwSelect
                size="sm"
                value={draft.decorationState}
                onChange={(e) => setField('decorationState', e.target.value)}
                className="w-full"
              >
                <option value="">不限装修</option>
                {Object.entries(decorationOptions).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </MwSelect>
            </label>
            <label className="space-y-1">
              <span className="text-[#526077]">房型</span>
              <input
                type="text"
                placeholder="如 主卧 / 一室一厅"
                value={draft.roomTypeName}
                onChange={(e) => setField('roomTypeName', e.target.value)}
                className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#526077]">特色标签</span>
              <input
                type="text"
                placeholder="如 近地铁 / 独卫"
                value={draft.houseTag}
                onChange={(e) => setField('houseTag', e.target.value)}
                className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3 border-t border-[#edf1f7] pt-3">
            <div className="space-y-1">
              <span className="text-[#526077]">定金/出房定价 (元)</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  placeholder="最低"
                  value={draft.minPrice}
                  onChange={(e) => setField('minPrice', e.target.value)}
                  className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                />
                <span className="text-[#8b8fa3]">~</span>
                <input
                  type="number"
                  placeholder="最高"
                  value={draft.maxPrice}
                  onChange={(e) => setField('maxPrice', e.target.value)}
                  className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                />
              </div>
            </div>
            <div className="space-y-1">
              <span className="text-[#526077]">收房底价 (元)</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  placeholder="最低"
                  value={draft.minFloorPrice}
                  onChange={(e) => setField('minFloorPrice', e.target.value)}
                  className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                />
                <span className="text-[#8b8fa3]">~</span>
                <input
                  type="number"
                  placeholder="最高"
                  value={draft.maxFloorPrice}
                  onChange={(e) => setField('maxFloorPrice', e.target.value)}
                  className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                />
              </div>
            </div>
            <div className="space-y-1">
              <span className="text-[#526077]">套内面积 (㎡)</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  placeholder="最小"
                  value={draft.minArea}
                  onChange={(e) => setField('minArea', e.target.value)}
                  className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                />
                <span className="text-[#8b8fa3]">~</span>
                <input
                  type="number"
                  placeholder="最大"
                  value={draft.maxArea}
                  onChange={(e) => setField('maxArea', e.target.value)}
                  className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                />
              </div>
            </div>
            <div className="space-y-1">
              <span className="text-[#526077]">楼层区间</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  placeholder="最低层"
                  value={draft.minFloor}
                  onChange={(e) => setField('minFloor', e.target.value)}
                  className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                />
                <span className="text-[#8b8fa3]">~</span>
                <input
                  type="number"
                  placeholder="最高层"
                  value={draft.maxFloor}
                  onChange={(e) => setField('maxFloor', e.target.value)}
                  className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 border-t border-[#edf1f7] pt-3">
            <label className="space-y-1">
              <span className="text-[#526077]">朝向</span>
              <MwSelect
                size="sm"
                value={draft.orientation}
                onChange={(e) => setField('orientation', e.target.value)}
                className="w-full"
              >
                <option value="">不限</option>
                <option value="朝南">朝南</option>
                <option value="南北通透">南北通透</option>
                <option value="朝东">朝东</option>
                <option value="朝西">朝西</option>
                <option value="朝北">朝北</option>
              </MwSelect>
            </label>
            <div className="space-y-1">
              <span className="text-[#526077]">空置时间</span>
              <MwSelect
                size="sm"
                aria-label="空置时间"
                value={draft.vacantDaysRange}
                onChange={(e) => {
                  const nextRange = e.target.value;
                  onChange({
                    ...draft,
                    vacantDaysRange: nextRange,
                    ...(nextRange !== 'custom' ? { minVacantDays: '', maxVacantDays: '' } : {}),
                  });
                }}
                className="w-full"
              >
                <option value="">不限</option>
                {QFT_VACANT_DAYS_RANGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </MwSelect>
              {draft.vacantDaysRange === 'custom' && (
                <div className="flex items-center gap-1.5 pt-1">
                  <input
                    type="number"
                    min={0}
                    aria-label="最少空置天数"
                    placeholder="起(天)"
                    value={draft.minVacantDays}
                    onChange={(e) => setField('minVacantDays', e.target.value)}
                    className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                  />
                  <span className="text-[#8b8fa3]">~</span>
                  <input
                    type="number"
                    min={0}
                    aria-label="最多空置天数"
                    placeholder="止(天)"
                    value={draft.maxVacantDays}
                    onChange={(e) => setField('maxVacantDays', e.target.value)}
                    className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                  />
                </div>
              )}
            </div>
            <div className="space-y-1">
              <span className="text-[#526077]">按角色筛选归属人</span>
              <div className="flex gap-1.5">
                <MwSelect
                  size="sm"
                  aria-label="筛选归属角色"
                  value={draft.staffRole}
                  onChange={(e) => setField('staffRole', e.target.value)}
                  className="w-32 shrink-0"
                >
                  {Object.entries(STAFF_ROLE_FILTER_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </MwSelect>
                <SearchableMemberSelect
                  aria-label="选择归属人"
                  size="sm"
                  value={draft.staffMemberId}
                  onChange={(val) => setField('staffMemberId', val)}
                  options={members.map((m) => ({ value: m.id, label: m.displayName }))}
                  placeholder="全部人员"
                />
              </div>
            </div>
            <label className="space-y-1">
              <span className="text-[#526077]">出房业务员</span>
              <SearchableMemberSelect
                aria-label="出房业务员"
                size="sm"
                value={draft.salesmanMemberId}
                onChange={(val) => setField('salesmanMemberId', val)}
                options={members.map((m) => ({ value: m.id, label: m.displayName }))}
                placeholder="请选择员工"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#526077]">房源管家</span>
              <SearchableMemberSelect
                aria-label="房源管家"
                size="sm"
                value={draft.butlerMemberId}
                onChange={(val) => setField('butlerMemberId', val)}
                options={members.map((m) => ({ value: m.id, label: m.displayName }))}
                placeholder="请选择管家"
              />
            </label>
          </div>

          <div className="space-y-2 border-t border-[#edf1f7] pt-3">
            <div className="text-[#526077]">配套设施与风控标记</div>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(flagFields) as Array<keyof typeof flagFields>).map((key) => (
                <label
                  key={key}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-[6px] border px-2.5 py-1.5 ${
                    draft[key] ? 'border-[#245ce5] bg-[#eef4ff] text-[#185bb1]' : 'border-[#dce4ec] text-[#4f5368]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={draft[key]}
                    onChange={(e) => setField(key, e.target.checked)}
                  />
                  <span>{flagFields[key]}</span>
                </label>
              ))}
            </div>
          </div>
        </>;
      }}
    </QftFilterDrawer>
  );
}
