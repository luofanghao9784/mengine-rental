'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';

const TOP_TABS = [
  { key: 'flows', label: '流水账', href: '/finance?tab=flows' },
  { key: 'arrears', label: '欠款统计', href: '/finance?tab=arrears' },
  { key: 'statements', label: '财务报表', href: null },
] as const;

const SUB_TABS = ['应收房租报表', '应支房租报表', '收支计划统计报表', '股东收益报表'] as const;

type StatementSubTab = (typeof SUB_TABS)[number];

/**
 * 财务报表页承接欠款统计「应收账单收部分」跳转（已采路径 ?arrearsJump=1）。
 * 本页只落地到「应收房租报表」，报表列、筛选与批量操作按后续 PR 对齐。
 */
export default function FinancialStatementsPage() {
  const [subTab, setSubTab] = useState<StatementSubTab>('应收房租报表');

  return (
    <AppShell>
      <div className="space-y-3">
        <h1 className="sr-only">财务报表</h1>

        <div className="mw-qft-toolbar mw-page-header">
          <div className="flex flex-wrap gap-1 rounded-[10px] border border-[#dce4ec] bg-[#f2f5fb] p-0.5 text-[12px] font-medium">
            {TOP_TABS.map((t) =>
              t.href ? (
                <Link
                  key={t.key}
                  href={t.href}
                  className="inline-flex items-center rounded-[8px] px-3 py-1.5 whitespace-nowrap text-[#526077] transition hover:text-[#191b2e]"
                >
                  {t.label}
                </Link>
              ) : (
                <span
                  key={t.key}
                  className="inline-flex items-center rounded-[8px] bg-white px-3 py-1.5 font-semibold whitespace-nowrap text-[#245ce5] shadow-xs"
                >
                  {t.label}
                </span>
              ),
            )}
          </div>
        </div>

        <div className="mw-saas-sheet">
          <div className="flex items-center gap-6 overflow-x-auto border-b border-[#e5eaf2] bg-white px-4">
            {SUB_TABS.map((label) => (
              <button
                key={label}
                type="button"
                onClick={() => setSubTab(label)}
                className={`relative whitespace-nowrap py-2.5 text-[13px] transition ${
                  subTab === label
                    ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
                    : 'text-[#526077] hover:text-[#191b2e]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mw-saas-sheet-body px-4 py-6 text-[12px] text-[#647189]">
            {subTab === '应收房租报表' ? (
              <div>
                <h2 className="text-[13px] font-semibold text-[#191b2e]">应收房租报表</h2>
                <p className="mt-2">应收房租报表明细待采集。</p>
              </div>
            ) : (
              <p>该报表待采集。</p>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}