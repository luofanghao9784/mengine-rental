'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Check,
  ChevronDown,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import {
  countSelectedSubMetrics,
  WORKBENCH_CARD_MAP,
  WORKBENCH_CATALOG,
  WORKBENCH_CATEGORIES,
  type WorkbenchCategory,
  type WorkbenchRoleType,
} from './workbench-catalog';
import { QftBarChart } from './workbench-charts';
import type {
  HomepageSettingsData,
  ReminderTabKey,
  WorkbenchOverviewData,
} from './workbench-types';

// ============================================================================
// 1. 工作台「配置」63卡片 / 77指标目录弹窗
// ============================================================================
export function WorkbenchConfigModal({
  open,
  initialSelectedIds,
  onClose,
  onApply,
}: {
  open: boolean;
  initialSelectedIds: string[];
  onClose: () => void;
  onApply: (nextIds: string[]) => Promise<void> | void;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>(initialSelectedIds);
  const [activeCategory, setActiveCategory] = useState<'ALL' | WorkbenchCategory>('ALL');
  const [search, setSearch] = useState('');
  const [selectedPopoverOpen, setSelectedPopoverOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setSelectedIds(initialSelectedIds.filter((id) => Boolean(WORKBENCH_CARD_MAP[id] && !WORKBENCH_CARD_MAP[id].hiddenFromCatalog)));
      setSelectedPopoverOpen(false);
    }
  }, [open, initialSelectedIds]);

  const filteredCards = useMemo(() => {
    const q = search.trim().toLowerCase();
    return WORKBENCH_CATALOG.filter((c) => {
      if (activeCategory !== 'ALL' && c.category !== activeCategory) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.previewSummary.toLowerCase().includes(q) ||
        (c.subMetrics || []).some((m) => m.toLowerCase().includes(q))
      );
    });
  }, [activeCategory, search]);

  if (!open) return null;

  const selectedSet = new Set(selectedIds);
  const totalSelectedMetrics = countSelectedSubMetrics(selectedIds);
  const categorySelectedMetrics = countSelectedSubMetrics(
    filteredCards.filter((c) => selectedSet.has(c.id)).map((c) => c.id),
  );
  const allFilteredSelected =
    filteredCards.length > 0 && filteredCards.every((c) => selectedSet.has(c.id));

  const toggleCard = (id: string) => {
    if (selectedSet.has(id)) {
      setSelectedIds((prev) => prev.filter((x) => x !== id));
    } else {
      setSelectedIds((prev) => [...prev, id]);
    }
  };

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      const removeSet = new Set(filteredCards.map((c) => c.id));
      setSelectedIds((prev) => prev.filter((id) => !removeSet.has(id)));
    } else {
      const merged = new Set(selectedIds);
      for (const c of filteredCards) merged.add(c.id);
      setSelectedIds(Array.from(merged));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/40 p-4">
      <div className="flex h-[84vh] w-full max-w-5xl flex-col rounded-[16px] bg-white shadow-2xl">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#edf1f7] px-6 py-4">
          <div className="flex items-center gap-3">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">工作台指标卡片配置</h3>
            <span className="rounded-full bg-[#eef4ff] px-2.5 py-0.5 text-[11px] font-medium text-[#245ce5]">
              共 63 卡片 / 77 项子指标
            </span>
          </div>
          <div className="flex items-center gap-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b8fa3]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索指标或卡片名称"
                className="h-[34px] w-64 rounded-[8px] border border-[#dce4ec] bg-[#fafcff] pl-8 pr-3 text-[12px] focus:border-[#245ce5] focus:bg-white focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#7a8699] hover:bg-[#f4f7fb]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Category tabs */}
        <div className="flex flex-wrap items-center gap-5 border-b border-[#edf1f7] px-6 text-[13px]">
          <button
            type="button"
            onClick={() => setActiveCategory('ALL')}
            className={`relative py-3 font-medium transition ${
              activeCategory === 'ALL' ? 'text-[#245ce5]' : 'text-[#526077] hover:text-[#191b2e]'
            }`}
          >
            全部(77)
            {activeCategory === 'ALL' && (
              <span className="absolute bottom-0 left-0 right-0 h-[2px] rounded-full bg-[#245ce5]" />
            )}
          </button>
          {WORKBENCH_CATEGORIES.map((cat) => (
            <button
              key={cat.key}
              type="button"
              onClick={() => setActiveCategory(cat.key)}
              className={`relative py-3 font-medium transition ${
                activeCategory === cat.key ? 'text-[#245ce5]' : 'text-[#526077] hover:text-[#191b2e]'
              }`}
            >
              {cat.key}({cat.totalMetrics})
              {activeCategory === cat.key && (
                <span className="absolute bottom-0 left-0 right-0 h-[2px] rounded-full bg-[#245ce5]" />
              )}
            </button>
          ))}
        </div>

        {/* Action sub-bar */}
        <div className="flex items-center justify-between bg-[#fafcff] px-6 py-2.5 text-[12px] text-[#526077]">
          <div className="flex items-center gap-4">
            <label className="flex cursor-pointer items-center gap-1.5 font-medium text-[#191b2e]">
              <input
                type="checkbox"
                checked={allFilteredSelected}
                onChange={toggleSelectAllFiltered}
              />
              全选当前分类
            </label>
            <span className="text-[#d0d7e3]">|</span>
            <span>当前分类已选 {categorySelectedMetrics} 项</span>
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => setSelectedPopoverOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-[8px] border border-[#dce4ec] bg-white px-2.5 py-1 font-medium text-[#191b2e] hover:border-[#245ce5]/50"
            >
              已选 <span className="font-semibold text-[#245ce5]">{totalSelectedMetrics}/77</span>
              <ChevronDown className="h-3.5 w-3.5 text-[#7a8699]" />
            </button>

            {selectedPopoverOpen && (
              <div className="absolute right-0 top-9 z-30 w-72 rounded-[12px] border border-[#dce4ec] bg-white p-3 shadow-xl">
                <div className="mb-2 flex items-center justify-between text-[12px] font-semibold text-[#191b2e]">
                  <span>已启用卡片 ({selectedIds.length}张)</span>
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="text-[11px] font-normal text-[#ea5455] hover:underline"
                  >
                    清空全部
                  </button>
                </div>
                <div className="max-h-60 space-y-1 overflow-y-auto">
                  {selectedIds.length === 0 ? (
                    <div className="py-4 text-center text-[11px] text-[#8b8fa3]">暂无已选卡片</div>
                  ) : (
                    selectedIds.map((id) => {
                      const c = WORKBENCH_CARD_MAP[id];
                      if (!c) return null;
                      return (
                        <div
                          key={id}
                          className="flex items-center justify-between rounded bg-[#f7f9fc] px-2 py-1 text-[11.5px]"
                        >
                          <span className="truncate text-[#191b2e]">
                            {c.title}
                            {c.subMetricCount > 1 ? ` (${c.subMetricCount}子项)` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleCard(id)}
                            className="ml-2 text-[#8b8fa3] hover:text-[#ea5455]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Cards catalog grid */}
        <div className="flex-1 overflow-y-auto p-6">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            {filteredCards.map((c) => {
              const checked = selectedSet.has(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => toggleCard(c.id)}
                  className={`flex flex-col justify-between rounded-[12px] border p-3.5 text-left transition ${
                    checked
                      ? 'border-[#3b70f6] bg-[#f7faff] ring-1 ring-[#3b70f6]/20'
                      : 'border-[#e4eaf2] bg-white hover:border-[#b9c7db]'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[13px] font-semibold text-[#191b2e]">{c.title}</span>
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border ${
                          checked
                            ? 'border-[#245ce5] bg-[#245ce5] text-white'
                            : 'border-[#c7d3e3] bg-white'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3" />}
                      </span>
                    </div>

                    {c.isSplitCard && (
                      <div className="mt-1 flex items-center gap-1.5 text-[11px]">
                        <span className="rounded bg-[#e8f0ff] px-1.5 py-0.5 font-medium text-[#245ce5]">
                          拆分卡片
                        </span>
                        <span className="text-[#7a8699]">含{c.subMetricCount}子项</span>
                      </div>
                    )}
                  </div>

                  <div className="mt-3 rounded-[8px] border border-[#eef2f7] bg-white p-2.5 text-[11px] leading-relaxed text-[#647189]">
                    <div className="mb-1 flex items-center justify-between text-[10px] text-[#9aa5b5]">
                      <span>{c.category}</span>
                      <span>
                        {c.colSpan === 12 ? '宽卡(2×)' : c.rowSpan === 1 ? 'KPI小卡' : '标准卡'}
                      </span>
                    </div>
                    <p className="line-clamp-2 text-[#526077]">{c.previewSummary}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-[#edf1f7] px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="mw-btn-secondary h-[34px] px-4 text-[13px]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onApply(selectedIds);
                onClose();
              } finally {
                setSaving(false);
              }
            }}
            className="mw-btn-primary h-[34px] px-5 text-[13px] font-medium"
          >
            {saving ? '应用中...' : '应用指标'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 2. 首页设置 (5 页签弹窗)
// ============================================================================
export function HomepageSettingsModal({
  open,
  initialSettings,
  positions,
  onClose,
  onSave,
}: {
  open: boolean;
  initialSettings: HomepageSettingsData;
  positions: Array<{ id: string; roleName: string }>;
  onClose: () => void;
  onSave: (next: HomepageSettingsData) => Promise<void>;
}) {
  const [tab, setTab] = useState<'finance' | 'vacancy' | 'countdown' | 'todo' | 'scope'>('finance');
  const [form, setForm] = useState<HomepageSettingsData>(initialSettings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setForm(initialSettings);
  }, [open, initialSettings]);

  if (!open) return null;

  const toggleSalesMode = (mode: 'BY_BUTLER' | 'SELF_IN' | 'SELF_OUT' | 'NONE') => {
    if (mode === 'NONE') {
      setForm({ ...form, salesStatsModes: form.salesStatsModes.includes('NONE') ? ['BY_BUTLER'] : ['NONE'] });
      return;
    }
    const base = form.salesStatsModes.filter((m) => m !== 'NONE');
    const next = base.includes(mode) ? base.filter((m) => m !== mode) : [...base, mode];
    setForm({ ...form, salesStatsModes: next.length > 0 ? next : ['BY_BUTLER'] });
  };

  const setReminderPosSlot = (
    field: 'financeReminderPositionIds' | 'vacancyReminderPositionIds',
    slotIdx: number,
    value: string,
  ) => {
    const arr = [...form[field]];
    while (arr.length <= slotIdx) arr.push('');
    arr[slotIdx] = value;
    setForm({ ...form, [field]: arr.filter(Boolean).slice(0, 3) });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/40 p-4">
      <div className="flex w-full max-w-3xl flex-col rounded-[16px] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#edf1f7] px-6 py-4">
          <h3 className="text-[16px] font-semibold text-[#191b2e]">首页设置</h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-[#7a8699] hover:bg-[#f4f7fb]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-6">
          {/* 5 QFT Tabs */}
          <div className="flex flex-wrap gap-2">
            {[
              { k: 'finance', l: '收支提醒' },
              { k: 'vacancy', l: '空置提醒' },
              { k: 'countdown', l: '首页倒计时' },
              { k: 'todo', l: '待办提醒' },
              { k: 'scope', l: '可看数据设置' },
            ].map((t) => (
              <button
                key={t.k}
                type="button"
                onClick={() => setTab(t.k as typeof tab)}
                className={`rounded-[6px] border px-4 py-1.5 text-[12.5px] font-medium transition ${
                  tab === t.k
                    ? 'border-[#3b70f6] bg-[#edf3ff] text-[#245ce5]'
                    : 'border-[#dce4ec] bg-white text-[#526077] hover:border-[#b9c7db]'
                }`}
              >
                {t.l}
              </button>
            ))}
          </div>

          {tab === 'finance' && (
            <div className="space-y-4">
              <div className="border-b border-[#edf1f7] pb-2 text-[13px] font-semibold text-[#191b2e]">
                应收/应支提醒设置
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[#191b2e]">
                <input
                  type="checkbox"
                  checked={form.financeReminderEnabled}
                  onChange={(e) => setForm({ ...form, financeReminderEnabled: e.target.checked })}
                />
                勾选后每天弹出提醒（选择后，将会为以下职位的员工在登录系统时弹出收支提醒）
              </label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="flex items-center gap-2 text-[12px]">
                    <span className="shrink-0 text-[#526077]">提醒职位：</span>
                    <MwSelect
                      size="sm"
                      value={form.financeReminderPositionIds[idx] || ''}
                      onChange={(e) => setReminderPosSlot('financeReminderPositionIds', idx, e.target.value)}
                      className="flex-1"
                    >
                      <option value="">请选择</option>
                      {positions.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.roleName}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                ))}
              </div>
              <div className="rounded-[10px] bg-[#f7f9fc] p-3.5 text-[12px] leading-relaxed text-[#647189]">
                功能说明：有的职位，如财务人员，我们希望她每次登录系统就能看到今天应该收入的房租或欠款，勾选这里后，该岗位每次登录系统都会自动弹出提示框。
              </div>
            </div>
          )}

          {tab === 'vacancy' && (
            <div className="space-y-4">
              <div className="border-b border-[#edf1f7] pb-2 text-[13px] font-semibold text-[#191b2e]">
                空置房源超期提醒设置
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[#191b2e]">
                <input
                  type="checkbox"
                  checked={form.vacancyReminderEnabled}
                  onChange={(e) => setForm({ ...form, vacancyReminderEnabled: e.target.checked })}
                />
                勾选后每天弹出提醒（选择后，将会为以下职位的员工在登录系统时弹出空置房源超期提醒）
              </label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="flex items-center gap-2 text-[12px]">
                    <span className="shrink-0 text-[#526077]">提醒职位：</span>
                    <MwSelect
                      size="sm"
                      value={form.vacancyReminderPositionIds[idx] || ''}
                      onChange={(e) => setReminderPosSlot('vacancyReminderPositionIds', idx, e.target.value)}
                      className="flex-1"
                    >
                      <option value="">请选择</option>
                      {positions.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.roleName}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'countdown' && (
            <div className="space-y-4">
              <div className="border-b border-[#edf1f7] pb-2 text-[13px] font-semibold text-[#191b2e]">
                工作台安全锁屏倒计时设置
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[#191b2e]">
                <input
                  type="checkbox"
                  checked={form.lockScreenEnabled}
                  onChange={(e) => setForm({ ...form, lockScreenEnabled: e.target.checked })}
                />
                启用锁屏（超过指定无操作时间自动遮罩工作台数据）
              </label>
              <div className="flex items-center gap-2 text-[13px]">
                <span className="text-[#526077]">倒计时：</span>
                <MwSelect
                  size="sm"
                  value={String(form.lockScreenCountdownSec)}
                  onChange={(e) => setForm({ ...form, lockScreenCountdownSec: Number(e.target.value) })}
                  className="w-40"
                >
                  <option value="120">120 秒</option>
                  <option value="300">300 秒</option>
                  <option value="600">600 秒</option>
                  <option value="1800">1800 秒</option>
                  <option value="3600">3600 秒</option>
                </MwSelect>
              </div>
            </div>
          )}

          {tab === 'todo' && (
            <div className="space-y-4">
              <div className="border-b border-[#edf1f7] pb-2 text-[13px] font-semibold text-[#191b2e]">
                强制待办提醒设置
              </div>
              <label className="flex cursor-pointer items-start gap-2 rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-4 text-[13px] leading-relaxed text-[#191b2e]">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={form.forceTodoPopupEnabled}
                  onChange={(e) => setForm({ ...form, forceTodoPopupEnabled: e.target.checked })}
                />
                <span>
                  勾选后每天为有待办的员工强制弹出待办提醒，不看完所有未读提醒，进入不了系统界面，这样能有效避免员工遗漏工作，建议勾选。
                </span>
              </label>
            </div>
          )}

          {tab === 'scope' && (
            <div className="space-y-4 text-[12.5px]">
              <div className="space-y-2 rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-3.5">
                <div className="font-semibold text-[#191b2e]">老板首页应收/应支账单及租客/房东统计显示设置</div>
                <div className="space-y-1.5 text-[#4f5368]">
                  {[
                    { k: 'ALL', l: '查看所有统计数据' },
                    { k: 'VISIBLE_ROOMS', l: '查看可见房源的统计数据' },
                    { k: 'SELF_ONLY', l: '仅查看本人收房/出房的统计数据' },
                  ].map((opt) => (
                    <label key={opt.k} className="flex cursor-pointer items-center gap-2">
                      <input
                        type="radio"
                        name="bossDataScope"
                        checked={form.bossDataScope === opt.k}
                        onChange={() => setForm({ ...form, bossDataScope: opt.k as HomepageSettingsData['bossDataScope'] })}
                      />
                      <span>{opt.l}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="space-y-2 rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-3.5">
                <div className="font-semibold text-[#191b2e]">财务首页应收/应支账单及租客/房东统计显示设置</div>
                <div className="space-y-1.5 text-[#4f5368]">
                  {[
                    { k: 'ALL', l: '查看所有统计数据' },
                    { k: 'VISIBLE_ROOMS', l: '查看可见房源的统计数据' },
                    { k: 'SELF_ONLY', l: '仅查看本人收房/出房的统计数据' },
                  ].map((opt) => (
                    <label key={opt.k} className="flex cursor-pointer items-center gap-2">
                      <input
                        type="radio"
                        name="financeDataScope"
                        checked={form.financeDataScope === opt.k}
                        onChange={() =>
                          setForm({ ...form, financeDataScope: opt.k as HomepageSettingsData['financeDataScope'] })
                        }
                      />
                      <span>{opt.l}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="space-y-2 rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#191b2e]">业务员首页应收应支板块显示类型设置</span>
                  <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[#245ce5]">
                    <input
                      type="checkbox"
                      checked={form.salesSeeAllExpiring}
                      onChange={(e) => setForm({ ...form, salesSeeAllExpiring: e.target.checked })}
                    />
                    看全部到期租客/房东统计
                  </label>
                </div>
                <div className="space-y-1.5 text-[#4f5368]">
                  {[
                    { k: 'BY_BUTLER', l: '按管家统计（即按设置的管家显示自己管辖的房间数据）' },
                    { k: 'SELF_IN', l: '本人收房统计（即收房业务员为本人）' },
                    { k: 'SELF_OUT', l: '本人出房统计（即出房业务员为本人）' },
                    { k: 'NONE', l: '不展示（选择这个，业务员收支提醒为空白，全部数据为0）' },
                  ].map((opt) => (
                    <label key={opt.k} className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={form.salesStatsModes.includes(opt.k as 'BY_BUTLER' | 'SELF_IN' | 'SELF_OUT' | 'NONE')}
                        onChange={() => toggleSalesMode(opt.k as 'BY_BUTLER' | 'SELF_IN' | 'SELF_OUT' | 'NONE')}
                      />
                      <span>{opt.l}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-[#edf1f7] px-6 py-3.5">
          <button type="button" onClick={onClose} className="mw-btn-secondary h-[34px] px-4 text-[13px]">
            关闭
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSave(form);
                onClose();
              } finally {
                setSaving(false);
              }
            }}
            className="mw-btn-primary h-[34px] px-5 text-[13px] font-medium"
          >
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 3. 收支提醒详情 (8 页签钻取弹窗)
// ============================================================================
const REMINDER_TABS: Array<{ key: ReminderTabKey; label: string; isContract?: boolean }> = [
  { key: 'dueRecv', label: '已到期应收' },
  { key: 'duePay', label: '已到期应支' },
  { key: 'futureRecv', label: '未来应收' },
  { key: 'futurePay', label: '未来应支' },
  { key: 'overdueTenant', label: '已逾期租客欠款' },
  { key: 'expiredTenant', label: '租客已到期', isContract: true },
  { key: 'todayExpireTenant', label: '今日租客到期', isContract: true },
  { key: 'future30dTenant', label: '未来30天到期', isContract: true },
];

export function FinanceReminderDetailModal({
  open,
  initialTab,
  data,
  onClose,
}: {
  open: boolean;
  initialTab: ReminderTabKey;
  data: WorkbenchOverviewData;
  onClose: () => void;
}) {
  const [activeTab, setActiveTab] = useState<ReminderTabKey>(initialTab);
  useEffect(() => {
    if (open) setActiveTab(initialTab);
  }, [open, initialTab]);

  if (!open) return null;

  const activeSpec = REMINDER_TABS.find((t) => t.key === activeTab) || REMINDER_TABS[0];
  const rows = data.financeAnalytics.reminderLists[activeTab] || [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/40 p-4">
      <div className="flex max-h-[82vh] w-full max-w-4xl flex-col rounded-[16px] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#edf1f7] px-6 py-4">
          <h3 className="text-[16px] font-semibold text-[#191b2e]">收支提醒详情</h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-[#7a8699] hover:bg-[#f4f7fb]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5 border-b border-[#edf1f7] px-6 py-2.5 text-[12px]">
          {REMINDER_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setActiveTab(t.key)}
              className={`rounded-full border px-3 py-1 transition ${
                activeTab === t.key
                  ? 'border-[#245ce5] bg-[#edf3ff] font-semibold text-[#245ce5]'
                  : 'border-[#dce4ec] bg-white text-[#526077]'
              }`}
            >
              {t.label} ({data.financeAnalytics.reminderLists[t.key]?.length || 0})
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-auto p-6">
          {rows.length === 0 ? (
            <div className="rounded-[12px] border border-dashed border-[#dce4ec] py-12 text-center text-[13px] text-[#8b8fa3]">
              当前页签下暂无待办明细记录
            </div>
          ) : (
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                <tr>
                  <th className="px-3 py-2.5">{activeSpec.isContract ? '合同编号' : '账单编号'}</th>
                  <th className="px-3 py-2.5">收付款 / 签约人</th>
                  <th className="px-3 py-2.5">房源物业地址</th>
                  <th className="px-3 py-2.5">{activeSpec.isContract ? '合同到期日' : '应收付日'}</th>
                  <th className="px-3 py-2.5">{activeSpec.isContract ? '月租金' : '未结金额'}</th>
                  <th className="px-3 py-2.5">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f3f6fa]">
                {rows.map((r, i) => (
                  <tr key={String(r.id || i)} className="hover:bg-[#f8fbff]">
                    <td className="px-3 py-2.5 font-mono font-semibold text-[#245ce5]">
                      {String(r.contractNo || r.billCode || '-')}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-[#191b2e]">{String(r.counterpartyName || '-')}</td>
                    <td className="px-3 py-2.5 text-[#526077]">{String(r.propertyAddress || '-')}</td>
                    <td className="px-3 py-2.5 font-mono tabular-nums text-[#526077]">
                      {String(r.contractEnd || r.tradeDate || '-')}
                    </td>
                    <td className="px-3 py-2.5 font-mono font-semibold tabular-nums text-[#191b2e]">
                      ¥{String(r.rentPrice || r.amount || '0.00')}
                    </td>
                    <td className="px-3 py-2.5">
                      <Link
                        href={activeSpec.isContract ? '/contracts?tab=tenant' : '/finance?tab=bills'}
                        onClick={onClose}
                        className="text-[#245ce5] hover:underline"
                      >
                        前往处理 →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 4. 公司业绩详情 (3 页签弹窗)
// ============================================================================
export function CompanyPerformanceDetailModal({
  open,
  initialTab,
  data,
  onClose,
}: {
  open: boolean;
  initialTab: 'out' | 'in' | 'ranking';
  data: WorkbenchOverviewData;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'out' | 'in' | 'ranking'>(initialTab);
  const [dateMode, setDateMode] = useState<'byContractStart' | 'byCreatedAt'>('byContractStart');

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  if (!open) return null;

  const series =
    tab === 'out'
      ? data.performance.last12MonthsOut[dateMode]
      : data.performance.last12MonthsIn[dateMode];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/40 p-4">
      <div className="flex max-h-[84vh] w-full max-w-4xl flex-col rounded-[16px] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#edf1f7] px-6 py-4">
          <h3 className="text-[16px] font-semibold text-[#191b2e]">公司业绩详情</h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-[#7a8699] hover:bg-[#f4f7fb]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between border-b border-[#edf1f7] px-6 py-2.5 text-[13px]">
          <div className="flex gap-3">
            {[
              { k: 'out', l: '近1年出房业绩' },
              { k: 'in', l: '近1年收房业绩' },
              { k: 'ranking', l: '业务员业绩排名' },
            ].map((t) => (
              <button
                key={t.k}
                type="button"
                onClick={() => setTab(t.k as typeof tab)}
                className={`rounded-full px-3.5 py-1 text-[12px] font-medium ${
                  tab === t.k ? 'bg-[#edf3ff] text-[#245ce5]' : 'text-[#526077] hover:bg-[#f4f7fb]'
                }`}
              >
                {t.l}
              </button>
            ))}
          </div>

          {tab !== 'ranking' && (
            <div className="inline-flex rounded-[6px] bg-[#f4f7fb] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setDateMode('byContractStart')}
                className={`rounded-[5px] px-2.5 py-1 ${
                  dateMode === 'byContractStart' ? 'bg-white font-semibold text-[#245ce5] shadow-xs' : 'text-[#647189]'
                }`}
              >
                按合同开始
              </button>
              <button
                type="button"
                onClick={() => setDateMode('byCreatedAt')}
                className={`rounded-[5px] px-2.5 py-1 ${
                  dateMode === 'byCreatedAt' ? 'bg-white font-semibold text-[#245ce5] shadow-xs' : 'text-[#647189]'
                }`}
              >
                按信息录入
              </button>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-auto p-6">
          {tab === 'ranking' ? (
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                <tr>
                  <th className="px-3 py-2.5">排名</th>
                  <th className="px-3 py-2.5">业务员 / 管家</th>
                  <th className="px-3 py-2.5">新出房单数</th>
                  <th className="px-3 py-2.5">新收房套数</th>
                  <th className="px-3 py-2.5">租客续约单数</th>
                  <th className="px-3 py-2.5">累计签约月租额</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f3f6fa]">
                {data.performance.salesmanRanking.map((s, idx) => (
                  <tr key={s.memberId} className="hover:bg-[#f8fbff]">
                    <td className="px-3 py-2.5 font-semibold text-[#245ce5]">#{idx + 1}</td>
                    <td className="px-3 py-2.5 font-medium text-[#191b2e]">{s.displayName}</td>
                    <td className="px-3 py-2.5 font-mono tabular-nums">{s.tenantDeals}</td>
                    <td className="px-3 py-2.5 font-mono tabular-nums">{s.landlordDeals}</td>
                    <td className="px-3 py-2.5 font-mono tabular-nums">{s.renewDeals}</td>
                    <td className="px-3 py-2.5 font-mono font-semibold tabular-nums">¥{s.totalRent}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="h-[320px]">
              <QftBarChart
                data={series
                  .slice()
                  .reverse()
                  .map((m) => ({ label: m.label, primary: m.newCount, secondary: m.renewCount }))}
                unitLabel="单位:间"
                primaryLegend={tab === 'out' ? '新出房' : '新收房'}
                secondaryLegend="续租房"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 5. 空置预警详情弹窗
// ============================================================================
export function VacancyDetailModal({
  open,
  data,
  onClose,
}: {
  open: boolean;
  data: WorkbenchOverviewData;
  onClose: () => void;
}) {
  const [bizFilter, setBizFilter] = useState('');
  const [bucketFilter, setBucketFilter] = useState('');

  if (!open) return null;

  const filtered = data.vacancy.vacantRoomsList.filter((r) => {
    if (bizFilter && r.businessType !== bizFilter) return false;
    if (r.vacantDays == null) return !bucketFilter;
    if (bucketFilter === '0_7' && r.vacantDays > 7) return false;
    if (bucketFilter === '8_15' && (r.vacantDays < 8 || r.vacantDays > 15)) return false;
    if (bucketFilter === '16_30' && (r.vacantDays < 16 || r.vacantDays > 30)) return false;
    if (bucketFilter === '30p' && r.vacantDays <= 30) return false;
    return true;
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/40 p-4">
      <div className="flex max-h-[82vh] w-full max-w-4xl flex-col rounded-[16px] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#edf1f7] px-6 py-4">
          <h3 className="text-[16px] font-semibold text-[#191b2e]">
            空置预警详情（累计有效空置 {data.vacancy.totalVacant} 间）
          </h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-[#7a8699] hover:bg-[#f4f7fb]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-b border-[#edf1f7] bg-[#fafcff] px-6 py-3 text-[12px]">
          <MwSelect size="sm" value={bizFilter} onChange={(e) => setBizFilter(e.target.value)} className="w-32">
            <option value="">全部业态</option>
            <option value="WHOLE">整租</option>
            <option value="JOINT">合租</option>
            <option value="CENTRALIZED">集中式</option>
          </MwSelect>
          <MwSelect size="sm" value={bucketFilter} onChange={(e) => setBucketFilter(e.target.value)} className="w-40">
            <option value="">全部空置天数</option>
            <option value="0_7">0 - 7 天</option>
            <option value="8_15">8 - 15 天</option>
            <option value="16_30">16 - 30 天</option>
            <option value="30p">30 天以上</option>
          </MwSelect>
        </div>

        <div className="flex-1 overflow-auto p-6">
          {filtered.length === 0 ? (
            <div className="rounded-[12px] border border-dashed border-[#dce4ec] py-12 text-center text-[13px] text-[#8b8fa3]">
              暂无符合筛选条件的空置房间
            </div>
          ) : (
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                <tr>
                  <th className="px-3 py-2.5">房源位置 / 房间</th>
                  <th className="px-3 py-2.5">业态</th>
                  <th className="px-3 py-2.5">挂牌月租</th>
                  <th className="px-3 py-2.5">空置天数</th>
                  <th className="px-3 py-2.5">责任管家</th>
                  <th className="px-3 py-2.5">跳转</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f3f6fa]">
                {filtered.map((r) => (
                  <tr key={r.roomId} className="hover:bg-[#f8fbff]">
                    <td className="px-3 py-2.5 font-medium text-[#191b2e]">{r.address}</td>
                    <td className="px-3 py-2.5 text-[#526077]">
                      {r.businessType === 'WHOLE' ? '整租' : r.businessType === 'JOINT' ? '合租' : '集中式'}
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums">¥{r.pricingAmount}</td>
                    <td className="px-3 py-2.5 font-semibold text-[#ea5455] tabular-nums">{r.vacantDays == null ? '-' : `${r.vacantDays} 天`}</td>
                    <td className="px-3 py-2.5 text-[#526077]">{r.butlerName}</td>
                    <td className="px-3 py-2.5">
                      <Link
                        href={
                          r.businessType === 'WHOLE'
                            ? '/renting/exclusive-house'
                            : r.businessType === 'CENTRALIZED'
                              ? '/renting/centralized-house'
                              : '/renting/shared-house'
                        }
                        onClick={onClose}
                        className="text-[#245ce5] hover:underline"
                      >
                        查看房态 →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 6. 我的待办事项弹窗
// ============================================================================
export function TodoListModal({
  open,
  todos,
  canWriteRoomMemos,
  onClose,
  onMarkRead,
  onDeleteTodo,
}: {
  open: boolean;
  todos: WorkbenchOverviewData['todos'];
  canWriteRoomMemos: boolean;
  onClose: () => void;
  onMarkRead: (id: string, source: 'ALERT' | 'MEMO') => Promise<void>;
  onDeleteTodo: (id: string, source: 'ALERT' | 'MEMO') => Promise<void>;
}) {
  const [tab, setTab] = useState<'unread' | 'read'>('unread');
  const [kw, setKw] = useState('');

  if (!open) return null;

  const list = todos[tab].filter((t) =>
    !kw.trim() ? true : t.title.toLowerCase().includes(kw.trim().toLowerCase()) || t.typeLabel.toLowerCase().includes(kw.trim().toLowerCase()),
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/40 p-4">
      <div className="flex max-h-[82vh] w-full max-w-3xl flex-col rounded-[16px] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#edf1f7] px-6 py-4">
          <h3 className="text-[16px] font-semibold text-[#191b2e]">我的待办事项</h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-[#7a8699] hover:bg-[#f4f7fb]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#edf1f7] px-6 py-3">
          <div className="flex gap-2 text-[12px]">
            <button
              type="button"
              onClick={() => setTab('unread')}
              className={`rounded-full px-3 py-1 font-medium ${
                tab === 'unread' ? 'bg-[#edf3ff] text-[#245ce5]' : 'text-[#526077]'
              }`}
            >
              未读 ({todos.unread.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('read')}
              className={`rounded-full px-3 py-1 font-medium ${
                tab === 'read' ? 'bg-[#edf3ff] text-[#245ce5]' : 'text-[#526077]'
              }`}
            >
              已读 ({todos.read.length})
            </button>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b8fa3]" />
            <input
              value={kw}
              onChange={(e) => setKw(e.target.value)}
              placeholder="搜索提醒类型或内容"
              className="h-[32px] w-56 rounded-[8px] border border-[#dce4ec] pl-8 pr-2.5 text-[12px]"
            />
          </div>
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto p-6">
          {list.length === 0 ? (
            <div className="rounded-[12px] border border-dashed border-[#dce4ec] py-12 text-center text-[13px] text-[#8b8fa3]">
              暂无对应待办提醒
            </div>
          ) : (
            list.map((t) => (
              <div
                key={`${t.source}-${t.id}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[#edf1f7] bg-[#fafcff] p-3.5 text-[12.5px]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-[#e8f0ff] px-1.5 py-0.5 text-[10.5px] font-medium text-[#245ce5]">
                      {t.source === 'ALERT' ? '风控提醒' : '房源备忘'}
                    </span>
                    <span className="font-mono text-[11px] text-[#7a8699]">
                      {t.createdAt.slice(0, 16).replace('T', ' ')}
                    </span>
                  </div>
                  <div className="mt-1 font-medium text-[#191b2e]">{t.title}</div>
                </div>
                {(t.source === 'ALERT' || canWriteRoomMemos) && (
                  <div className="flex items-center gap-2">
                    {!t.isRead && (
                      <button
                        type="button"
                        onClick={() => void onMarkRead(t.id, t.source)}
                        className="mw-btn-secondary px-2.5 py-1 text-[11.5px]"
                      >
                        标记已读
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void onDeleteTodo(t.id, t.source)}
                      className="rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-1 text-[11.5px] text-[#a43e42]"
                    >
                      删除
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 7. 系统公告查看 / 发布弹窗
// ============================================================================
export function AnnouncementModal({
  open,
  initialMode,
  announcements,
  onClose,
  onCreate,
  onDelete,
}: {
  open: boolean;
  initialMode: 'list' | 'create';
  announcements: WorkbenchOverviewData['announcements'];
  onClose: () => void;
  onCreate: (input: { title: string; content: string; isPinned: boolean }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [mode, setMode] = useState<'list' | 'create'>(initialMode);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [isPinned, setIsPinned] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setTitle('');
      setContent('');
      setIsPinned(false);
    }
  }, [open, initialMode]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/40 p-4">
      <div className="flex max-h-[82vh] w-full max-w-2xl flex-col rounded-[16px] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#edf1f7] px-6 py-4">
          <h3 className="text-[16px] font-semibold text-[#191b2e]">
            {mode === 'create' ? '发布系统公告' : '查看系统公告'}
          </h3>
          <div className="flex items-center gap-2">
            {mode === 'list' ? (
              <button
                type="button"
                onClick={() => setMode('create')}
                className="mw-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-[12px]"
              >
                <Plus className="h-3.5 w-3.5" />
                发布新公告
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setMode('list')}
                className="mw-btn-secondary px-3 py-1.5 text-[12px]"
              >
                返回公告列表
              </button>
            )}
            <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-[#7a8699] hover:bg-[#f4f7fb]">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {mode === 'create' ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSubmitting(true);
                try {
                  await onCreate({ title, content, isPinned });
                  setMode('list');
                } finally {
                  setSubmitting(false);
                }
              }}
              className="space-y-4"
            >
              <div>
                <label className="text-[12px] font-medium text-[#526077]">公告标题</label>
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="请输入公告标题"
                  className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[13px]"
                />
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">公告正文</label>
                <textarea
                  required
                  rows={4}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="请输入通知正文内容"
                  className="mt-1 w-full rounded-[8px] border border-[#dce4ec] p-3 text-[13px]"
                />
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-[#191b2e]">
                <input
                  type="checkbox"
                  checked={isPinned}
                  onChange={(e) => setIsPinned(e.target.checked)}
                />
                置顶显示在工作台「最新公告」顶部
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setMode('list')} className="mw-btn-secondary px-4 py-2 text-[13px]">
                  取消
                </button>
                <button type="submit" disabled={submitting} className="mw-btn-primary px-5 py-2 text-[13px] font-medium">
                  {submitting ? '发布中...' : '确认发布'}
                </button>
              </div>
            </form>
          ) : announcements.length === 0 ? (
            <div className="rounded-[12px] border border-dashed border-[#dce4ec] py-12 text-center text-[13px] text-[#8b8fa3]">
              暂无系统公告
            </div>
          ) : (
            <div className="space-y-3">
              {announcements.map((a) => (
                <div key={a.id} className="rounded-[12px] border border-[#edf1f7] bg-[#fafcff] p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {a.isPinned && (
                        <span className="rounded bg-[#fff1f0] px-1.5 py-0.5 text-[10px] font-semibold text-[#cf1322]">
                          置顶
                        </span>
                      )}
                      <h4 className="text-[14px] font-semibold text-[#191b2e]">{a.title}</h4>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onDelete(a.id)}
                      className="rounded p-1 text-[#8b8fa3] hover:bg-[#fff1f0] hover:text-[#ea5455]"
                      title="删除公告"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-[12.5px] leading-relaxed text-[#4f5368]">{a.content}</p>
                  <div className="mt-2 text-[11px] text-[#8b8fa3]">
                    发布人：{a.publisherName} · {a.publishedAt.slice(0, 16).replace('T', ' ')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 8. 新建自定义工作台视图弹窗
// ============================================================================
export function CreateCustomViewModal({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (input: { viewName: string; roleType: WorkbenchRoleType; scope: 'PERSONAL' | 'COMPANY' }) => Promise<void>;
}) {
  const [viewName, setViewName] = useState('');
  const [roleType, setRoleType] = useState<WorkbenchRoleType>('boss');
  const [scope, setScope] = useState<'PERSONAL' | 'COMPANY'>('PERSONAL');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setViewName('');
      setRoleType('boss');
      setScope('PERSONAL');
    }
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/40 p-4">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setSaving(true);
          try {
            await onCreate({ viewName, roleType, scope });
            onClose();
          } finally {
            setSaving(false);
          }
        }}
        className="w-full max-w-md space-y-4 rounded-[16px] bg-white p-6 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#191b2e]">创建自定义工作台视图</h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-[#7a8699] hover:bg-[#f4f7fb]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div>
          <label className="text-[12px] font-medium text-[#526077]">视图名称</label>
          <input
            required
            value={viewName}
            onChange={(e) => setViewName(e.target.value)}
            placeholder="例如：华东门店月度巡检视图"
            className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[13px]"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[12px] font-medium text-[#526077]">视图类型</label>
            <MwSelect size="md" value={scope} onChange={(e) => setScope(e.target.value as 'PERSONAL' | 'COMPANY')} className="mt-1 w-full">
              <option value="PERSONAL">个人自定义视图</option>
              <option value="COMPANY">公司共享视图</option>
            </MwSelect>
          </div>
          <div>
            <label className="text-[12px] font-medium text-[#526077]">基础指标预设</label>
            <MwSelect size="md" value={roleType} onChange={(e) => setRoleType(e.target.value as WorkbenchRoleType)} className="mt-1 w-full">
              <option value="boss">老板首页预设</option>
              <option value="finance">财务首页预设</option>
              <option value="sales">业务员首页预设</option>
            </MwSelect>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-4 py-2 text-[13px]">
            取消
          </button>
          <button type="submit" disabled={saving} className="mw-btn-primary px-5 py-2 text-[13px] font-medium">
            {saving ? '创建中...' : '确认创建'}
          </button>
        </div>
      </form>
    </div>
  );
}
