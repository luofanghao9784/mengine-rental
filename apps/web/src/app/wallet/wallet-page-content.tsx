'use client';

import { MASKED_WALLET_DISPLAY } from '@mengine/contracts';
import React, { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import {
  QFT_WALLET_ACTIONS,
  QFT_WALLET_MENU,
} from '@/components/qft/qft-rent-shell-config';

/**
 * 钱包账户页（batch-A「我的钱包」已采界面）。
 *
 * 只铺界面：充值 / 收款 / 转账(代付) / 提现均未接入，点击只提示待采集；
 * 余额、商户号、银行卡号等采集时不记录，这里统一用「—」或「已遮」。
 */
export function WalletPageContent() {
  const [activeKey, setActiveKey] = useState('account');
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <AppShell>
      <div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="qft-wallet-page">
        <header className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#e5eaf2] bg-white px-4 py-2.5">
          <div>
            <h1 className="text-[14px] font-semibold text-[#191b2e]">钱包概览</h1>
            <p className="mt-0.5 text-[11.5px] text-[#647189]">资金银行存管接收中</p>
          </div>
          <button type="button" className="mw-btn-secondary px-3 py-1.5 text-[12px]" title="待采集">
            公告
          </button>
        </header>

        <div className="flex min-h-0 flex-1 gap-2">
          <aside aria-label="钱包菜单" className="w-52 shrink-0 rounded-[10px] border border-[#e5eaf2] bg-white p-2 text-[12.5px]">
            {QFT_WALLET_MENU.map((item) => (
              <div key={item.key} className="mb-1">
                <button
                  type="button"
                  onClick={() => setActiveKey(item.key)}
                  className={`flex w-full items-center rounded-lg px-3 py-2 text-left transition ${
                    activeKey === item.key || (item.children ?? []).some((child) => child.key === activeKey)
                      ? 'bg-[#eef4ff] font-semibold text-[#185bb1]'
                      : 'text-[#4f5368] hover:bg-[#f3f6fa]'
                  }`}
                >
                  {item.label}
                </button>
                {item.children && (
                  <div className="ml-3 border-l border-[#edf1f7] pl-2">
                    {item.children.map((child) => (
                      <button
                        key={child.key}
                        type="button"
                        onClick={() => setActiveKey(child.key)}
                        className={`flex w-full items-center rounded-lg px-3 py-1.5 text-left text-[12px] transition ${
                          activeKey === child.key
                            ? 'bg-[#f3f6fa] font-medium text-[#185bb1]'
                            : 'text-[#526077] hover:bg-[#f3f6fa]'
                        }`}
                      >
                        {child.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </aside>

          <section className="min-w-0 flex-1 space-y-2 overflow-y-auto">
            <div className="rounded-[10px] border border-[#e5eaf2] bg-white p-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#f0f4f9] pb-3">
                <div>
                  <div className="text-[11.5px] text-[#647189]">账户余额(元)</div>
                  <div className="mt-1 font-mono text-[24px] font-semibold text-[#191b2e]">—</div>
                  <button type="button" className="mt-1 text-[11.5px] text-[#245ce5] hover:underline">
                    收支明细
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {QFT_WALLET_ACTIONS.map((action) => (
                    <button
                      key={action}
                      type="button"
                      onClick={() => setNotice(`待接入：${action}尚未接入资金通道，本次不发请求`)}
                      className="mw-btn-secondary px-3 py-1.5 text-[12px] font-medium"
                    >
                      {action}
                    </button>
                  ))}
                </div>
              </div>

              {notice && (
                <div role="status" className="mt-3 rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2 text-[11.5px] text-[#9a5b10]">
                  {notice}
                </div>
              )}

              <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
                {[
                  { label: '可用余额(元)', value: '—' },
                  { label: '提现中(元)', value: '—' },
                  { label: '在途金额(元)', value: '—' },
                  { label: '历史账户金额(元)', value: '—' },
                ].map((metric) => (
                  <div key={metric.label} className="rounded-[8px] bg-[#f8fafc] px-3 py-2">
                    <div className="text-[11px] text-[#647189]">{metric.label}</div>
                    <div className="mt-1 font-mono text-[14px] text-[#191b2e]">{metric.value}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-[10px] border border-[#e5eaf2] bg-white p-4">
              <div className="text-[13px] font-semibold text-[#191b2e]">收款信息</div>
              <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-[12px] lg:grid-cols-4">
                {[
                  ['商户号', '—'],
                  ['商户名称', '—'],
                  ['账户状态', '正常'],
                  ['银行名称', '—'],
                  ['银行账户名', MASKED_WALLET_DISPLAY],
                  ['银行卡号', MASKED_WALLET_DISPLAY],
                  ['提现手机号', MASKED_WALLET_DISPLAY],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-[#647189]">{label}</dt>
                    <dd className="mt-0.5 text-[#191b2e]">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
}