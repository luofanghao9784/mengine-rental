'use client';

import React, { useState } from 'react';

type ApplicationTabId = 'ATTENDANCE' | 'REIMBURSE' | 'PURCHASE' | 'OTHER' | 'LEAVE_REPORT';

const APPLICATION_TABS: Array<{ id: ApplicationTabId; label: string; collected: boolean }> = [
  { id: 'ATTENDANCE', label: '考勤类申请', collected: true },
  { id: 'REIMBURSE', label: '报销类申请', collected: true },
  { id: 'PURCHASE', label: '采购类申请', collected: false },
  { id: 'OTHER', label: '其他申请', collected: false },
  { id: 'LEAVE_REPORT', label: '请假申请报表', collected: false },
];

/**
 * F5-2 只采到「考勤类申请」「报销类申请」两个子页签的入口与空列表。
 * 采购、其他、请假申请报表未采；本任务不编列、筛选、操作细节，也不实现通过/导出。
 */
export function ApplicationsTab({ onNotify }: { onNotify: (msg: string) => void }) {
  const [activeTab, setActiveTab] = useState<ApplicationTabId>('ATTENDANCE');
  const active = APPLICATION_TABS.find((item) => item.id === activeTab) ?? APPLICATION_TABS[0]!;

  return (
    <div className="flex flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4">
        <div className="flex items-center gap-5">
          {APPLICATION_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setActiveTab(item.id);
                if (!item.collected) onNotify(`${item.label}待采集`);
              }}
              className={`relative whitespace-nowrap py-2 text-[12.5px] transition ${
                activeTab === item.id
                  ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
                  : 'text-[#526077] hover:text-[#191b2e]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-[#8b8fa3]">列表自定义待采集</span>
      </div>

      {active.id === 'REIMBURSE' ? (
        <div className="mw-saas-sheet-body max-h-[calc(100vh-300px)] overflow-auto">
          <table className="mw-qft-table">
            <thead>
              <tr>
                {['店面', '房源编号', '申请人', '物业地址', '管家', '报销名称', '报销种类', '原因', '备注', '提交时间', '报销金额', '审批', '其他操作'].map((title) => (
                  <th key={title}>{title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td colSpan={13} className="px-4 py-12 text-center text-[#8b8fa3]">
                  列表中无数据存在！
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : active.id === 'ATTENDANCE' ? (
        <div className="flex min-h-[420px] items-center justify-center text-[13px] text-[#8b8fa3]">
          暂无考勤类申请记录
        </div>
      ) : (
        <div className="flex min-h-[420px] items-center justify-center text-[13px] text-[#8b8fa3]">
          {active.label}待采集
        </div>
      )}

      <div className="flex shrink-0 items-center justify-between border-t border-[#e8eef5] bg-[#fafbfd] px-3.5 py-2 text-[12px] text-[#526077]">
        <span>显示 0 到 0 条记录</span>
        {active.id === 'REIMBURSE' ? (
          <span className="text-[#647189]">审核通过报销 0元 / 未审核报销 0元 / 未通过报销 0元 / 总报销金额 0元</span>
        ) : (
          <span className="text-[#647189]">本页签仅展示已采入口与空列表</span>
        )}
      </div>
    </div>
  );
}
