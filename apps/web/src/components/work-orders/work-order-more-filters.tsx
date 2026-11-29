'use client';

import React from 'react';
import { QftFilterDrawer } from '@/components/qft/qft-filter-drawer';
import { MwSelect } from '@/components/mw-select';
import {
  INITIAL_WORK_ORDER_MORE_FILTERS,
  WORK_ORDER_BUSINESS_OPTIONS,
  WORK_ORDER_CLAIM_OPTIONS,
  WORK_ORDER_DIRECT_ENTRY_OPTIONS,
  WORK_ORDER_HANDBACK_OPTIONS_CLEANING,
  WORK_ORDER_HANDBACK_OPTIONS_REPAIR,
  WORK_ORDER_VISIT_OPTIONS,
  type WorkOrderCommunityOption,
  type WorkOrderMemberOption,
  type WorkOrderMoreFilterState,
  type WorkOrderStoreOption,
} from './repair-tab';

const INPUT_CLASS = 'h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5';

export function WorkOrderMoreFiltersDrawer({
  open,
  kind,
  value,
  stores,
  communities,
  members,
  frozen = false,
  onApply,
  onClose,
}: {
  open: boolean;
  kind: 'REPAIR' | 'CLEANING';
  value: WorkOrderMoreFilterState;
  stores: WorkOrderStoreOption[];
  communities: WorkOrderCommunityOption[];
  members: WorkOrderMemberOption[];
  frozen?: boolean;
  onApply: (next: WorkOrderMoreFilterState, frozen: boolean, cleared: boolean) => void;
  onClose: () => void;
}) {
  const isCleaning = kind === 'CLEANING';
  const typeLabel = isCleaning ? '保洁类型' : '维修类型';
  const personLabel = isCleaning ? '保洁人员' : '维修人员';
  const noLabel = isCleaning ? '保洁编号' : '维修编号';
  const handbackOptions = isCleaning ? WORK_ORDER_HANDBACK_OPTIONS_CLEANING : WORK_ORDER_HANDBACK_OPTIONS_REPAIR;
  const typeOptions = isCleaning
    ? ['全部', '空房保洁', '定时保洁', '收费保洁']
    : ['全部', '租客报修', '空置维修', '公区维修', '在线报修'];
  const areaNames = [...new Set(communities.map((item) => item.areaName).filter((name): name is string => Boolean(name)))];

  return (
    <QftFilterDrawer
      open={open}
      value={value}
      emptyValue={INITIAL_WORK_ORDER_MORE_FILTERS}
      frozen={frozen}
      onApply={onApply}
      onClose={onClose}
    >
      {(draft, onChange) => {
        const setField = <K extends keyof WorkOrderMoreFilterState>(key: K, next: WorkOrderMoreFilterState[K]) => {
          onChange({ ...draft, [key]: next });
        };
        return (
          <>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="统计月份">统计月份</span>
                <input
                  type="month"
                  aria-label="筛选统计月份"
                  value={draft.statMonth}
                  onChange={(event) => setField('statMonth', event.target.value)}
                  className={INPUT_CLASS}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="店面">店面</span>
                <MwSelect size="sm" aria-label="筛选店面" value={draft.storeId} onChange={(event) => setField('storeId', event.target.value)} className="w-full">
                  <option value="">全部店面</option>
                  {stores.map((store) => (
                    <option key={store.id} value={store.id}>
                      {store.storeName}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter={typeLabel}>{typeLabel}</span>
                <MwSelect size="sm" aria-label={`筛选${typeLabel}`} value={draft.categoryCode} onChange={(event) => setField('categoryCode', event.target.value)} className="w-full">
                  {typeOptions.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="门牌号">门牌号</span>
                <input
                  aria-label="筛选门牌号"
                  value={draft.doorNumber}
                  onChange={(event) => setField('doorNumber', event.target.value)}
                  className={INPUT_CLASS}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="是否交差">是否交差</span>
                <MwSelect size="sm" aria-label="是否交差" value={draft.handback} onChange={(event) => setField('handback', event.target.value)} className="w-full">
                  {handbackOptions.map((option) => (
                    <option key={option} value={option === '请选择' ? '' : option}>
                      {option}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="区域">区域</span>
                <MwSelect size="sm" aria-label="区域" value={draft.areaName} onChange={(event) => setField('areaName', event.target.value)} className="w-full">
                  <option value="">全部区域</option>
                  {areaNames.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="物业地址">物业地址</span>
                <MwSelect size="sm" aria-label="物业地址" value={draft.communityId} onChange={(event) => setField('communityId', event.target.value)} className="w-full">
                  <option value="">全部物业地址</option>
                  {communities.map((community) => (
                    <option key={community.id} value={community.id}>
                      {community.communityName}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <div className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="座幢/单元">座幢/单元</span>
                <div className="flex items-center gap-1.5">
                  <input
                    aria-label="座幢"
                    placeholder="座幢"
                    value={draft.building}
                    onChange={(event) => setField('building', event.target.value)}
                    className={INPUT_CLASS}
                  />
                  <input
                    aria-label="单元"
                    placeholder="单元"
                    value={draft.unit}
                    onChange={(event) => setField('unit', event.target.value)}
                    className={INPUT_CLASS}
                  />
                </div>
              </div>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="是否回访">是否回访</span>
                <MwSelect size="sm" aria-label="是否回访" value={draft.visitStatus} onChange={(event) => setField('visitStatus', event.target.value)} className="w-full">
                  {WORK_ORDER_VISIT_OPTIONS.map((option) => (
                    <option key={option} value={option === '请选择' ? '' : option}>
                      {option}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="业务类型">业务类型</span>
                <MwSelect size="sm" aria-label="业务类型" value={draft.businessType} onChange={(event) => setField('businessType', event.target.value)} className="w-full">
                  {WORK_ORDER_BUSINESS_OPTIONS.map((option) => (
                    <option key={option} value={option === '请选择' ? '' : option}>
                      {option}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter={personLabel}>{personLabel}</span>
                <MwSelect size="sm" aria-label={personLabel} value={draft.assigneeMemberId} onChange={(event) => setField('assigneeMemberId', event.target.value)} className="w-full">
                  <option value="">全部人员</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.displayName}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="是否允许直接进门">是否允许直接进门</span>
                <MwSelect size="sm" aria-label="是否允许直接进门" value={draft.allowDirectEnter} onChange={(event) => setField('allowDirectEnter', event.target.value)} className="w-full">
                  {WORK_ORDER_DIRECT_ENTRY_OPTIONS.map((option) => (
                    <option key={option} value={option === '请选择' ? '' : option}>
                      {option}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="派单人">派单人</span>
                <MwSelect size="sm" aria-label="派单人" value={draft.dispatcherMemberId} onChange={(event) => setField('dispatcherMemberId', event.target.value)} className="w-full">
                  <option value="">全部人员</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.displayName}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <div className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="派单时间">派单时间</span>
                <div className="flex items-center gap-1.5">
                  <input type="date" aria-label="派单时间开始" value={draft.dispatchedAtStart} onChange={(event) => setField('dispatchedAtStart', event.target.value)} className={INPUT_CLASS} />
                  <span className="text-[#8b8fa3]">至</span>
                  <input type="date" aria-label="派单时间结束" value={draft.dispatchedAtEnd} onChange={(event) => setField('dispatchedAtEnd', event.target.value)} className={INPUT_CLASS} />
                </div>
              </div>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="工单管家">工单管家</span>
                <MwSelect size="sm" aria-label="工单管家" value={draft.butlerMemberId} onChange={(event) => setField('butlerMemberId', event.target.value)} className="w-full">
                  <option value="">全部人员</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.displayName}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="领取任务">领取任务</span>
                <MwSelect size="sm" aria-label="领取任务" value={draft.taskClaim} onChange={(event) => setField('taskClaim', event.target.value)} className="w-full">
                  {WORK_ORDER_CLAIM_OPTIONS.map((option) => (
                    <option key={option} value={option === '请选择' ? '' : option}>
                      {option}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="登记人">登记人</span>
                <MwSelect size="sm" aria-label="登记人" value={draft.registrarMemberId} onChange={(event) => setField('registrarMemberId', event.target.value)} className="w-full">
                  <option value="">全部人员</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.displayName}
                    </option>
                  ))}
                </MwSelect>
              </label>
              <div className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="时间段">时间段</span>
                <div className="flex items-center gap-1.5">
                  <input type="date" aria-label="时间段开始" value={draft.expectedAtStart} onChange={(event) => setField('expectedAtStart', event.target.value)} className={INPUT_CLASS} />
                  <span className="text-[#8b8fa3]">至</span>
                  <input type="date" aria-label="时间段结束" value={draft.expectedAtEnd} onChange={(event) => setField('expectedAtEnd', event.target.value)} className={INPUT_CLASS} />
                </div>
              </div>
              <div className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="完成时间">完成时间</span>
                <div className="flex items-center gap-1.5">
                  <input type="date" aria-label="完成时间开始" value={draft.completedAtStart} onChange={(event) => setField('completedAtStart', event.target.value)} className={INPUT_CLASS} />
                  <span className="text-[#8b8fa3]">至</span>
                  <input type="date" aria-label="完成时间结束" value={draft.completedAtEnd} onChange={(event) => setField('completedAtEnd', event.target.value)} className={INPUT_CLASS} />
                </div>
              </div>
              <div className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="回访时间">回访时间</span>
                <div className="flex items-center gap-1.5">
                  <input type="date" aria-label="回访时间开始" value={draft.visitAtStart} onChange={(event) => setField('visitAtStart', event.target.value)} className={INPUT_CLASS} />
                  <span className="text-[#8b8fa3]">至</span>
                  <input type="date" aria-label="回访时间结束" value={draft.visitAtEnd} onChange={(event) => setField('visitAtEnd', event.target.value)} className={INPUT_CLASS} />
                </div>
              </div>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter="房源编号">房源编号</span>
                <input aria-label="房源编号" value={draft.houseCode} onChange={(event) => setField('houseCode', event.target.value)} className={INPUT_CLASS} />
              </label>
              <label className="space-y-1">
                <span className="text-[#526077]" data-wo-more-filter={noLabel}>{noLabel}</span>
                <input aria-label={noLabel} value={draft.orderNo} onChange={(event) => setField('orderNo', event.target.value)} className={INPUT_CLASS} />
              </label>
            </div>
          </>
        );
      }}
    </QftFilterDrawer>
  );
}
