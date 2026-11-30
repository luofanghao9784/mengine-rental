'use client';

import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { apiRequest } from '@/lib/api';
import {
  RESERVE_HOUSING_AUDIT_EXPLAIN,
  RESERVE_HOUSING_PREFERENCE_SECTIONS,
  RESERVE_HOUSING_PRIVATE_PROTECT_EXPLAIN,
  RESERVE_HOUSING_SHARE_PRIVACY_EXPLAIN,
  RESERVE_HOUSING_SHARE_PRIVACY_TITLE,
} from './reserve-housing-columns';

export interface ReserveHousingProtectRules {
  privateProtectDays: number;
  autoReleasePublicDays: number;
  maxPrivateCustomersPerStaff: number;
  reserveHousingRequireAudit: boolean;
  preventDuplicatePhone: boolean;
}

/**
 * 储备房源偏好设置（batch-E 9.1）：左侧四块、底部关闭 / 保存。
 *
 * 现有后端只落了 `reserveHousingRequireAudit` 等私客保护规则；私盘保护开关、
 * 分享隐私、其他设置没有完整后端，只铺界面并在保存时明确提示未生效，
 * 不臆造审批流，也不自动转公盘。
 */
export function ReserveHousingPreferenceModal({
  open,
  protectRules,
  onClose,
  onSaved,
  onError,
}: {
  open: boolean;
  protectRules?: ReserveHousingProtectRules | null;
  onClose: () => void;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [activeSection, setActiveSection] = useState<(typeof RESERVE_HOUSING_PREFERENCE_SECTIONS)[number]['key']>('audit');
  const [auditEnabled, setAuditEnabled] = useState(false);
  const [privateProtectEnabled, setPrivateProtectEnabled] = useState(false);
  const [shareHideDoorNumber, setShareHideDoorNumber] = useState(false);
  const [shareHideBuildingUnit, setShareHideBuildingUnit] = useState(false);
  const [attachmentRequired, setAttachmentRequired] = useState<'' | 'REQUIRED' | 'OPTIONAL'>('');
  const [saving, setSaving] = useState(false);
  const [auditLinkNotice, setAuditLinkNotice] = useState<string | null>(null);
  const [auditTouched, setAuditTouched] = useState(false);
  // 本次草稿拿到规则时的审核初值；null 表示规则还没到。保存时只提交真正改过的值。
  const auditInitialRef = useRef<boolean | null>(null);
  const wasOpenRef = useRef(false);
  const sessionRef = useRef(0);

  useEffect(() => {
    const changed = open !== wasOpenRef.current;
    wasOpenRef.current = open;
    if (changed) {
      // 打开 / 关闭都换代：两个弹窗共用一个开关，关闭房源弹窗后旧成功回调不能再关掉客源草稿。
      sessionRef.current += 1;
      auditInitialRef.current = null;
      if (open) {
        // 重开时清掉上一次请求遗留的「保存中」；旧请求的 finally 会按会话跳过清理。
        setSaving(false);
        setAuditTouched(false);
        setActiveSection('audit');
        const initial = protectRules ? Boolean(protectRules.reserveHousingRequireAudit) : null;
        auditInitialRef.current = initial;
        setAuditEnabled(initial ?? false);
        setPrivateProtectEnabled(false);
        setShareHideDoorNumber(false);
        setShareHideBuildingUnit(false);
        setAttachmentRequired('');
        setAuditLinkNotice(null);
      }
      return;
    }
    // 先开窗、后加载规则：只在本次草稿还没有初值时回填一次。
    // 后台刷新不得把「别人刚改的值」当成用户改动，也不能重置正在编辑的开关。
    if (open && auditInitialRef.current === null && protectRules) {
      const initial = Boolean(protectRules.reserveHousingRequireAudit);
      auditInitialRef.current = initial;
      if (!auditTouched) setAuditEnabled(initial);
    }
  }, [open, protectRules, auditTouched]);

  if (!open) return null;

  const handleSave = async () => {
    if (!protectRules) {
      onError('拿房审核开关保存失败：偏好规则尚未加载');
      return;
    }
    const session = sessionRef.current;
    setSaving(true);
    onError('');
    try {
      // 只有用户把审核开关改到本次草稿初值之外时才写这个键。
      // 打开时为关闭、期间别人改成开启、自己只改其他设置时，不能把 false 写回去。
      const auditChanged =
        auditInitialRef.current !== null && auditEnabled !== auditInitialRef.current;
      if (auditChanged) {
        await apiRequest('/api/v1/crm/protect-rules/reserve-housing-audit', {
          method: 'PUT',
          // 只提交这一个键，服务端按键合并，绝不整包覆盖其他保护规则。
          body: { reserveHousingRequireAudit: auditEnabled },
        });
      }
      // 提交期间关闭再打开时，第一次请求成功不得关掉第二次草稿。
      if (sessionRef.current !== session) return;
      onSaved(
        auditChanged
          ? '已保存偏好设置（拿房审核开关已写入，其余开关暂未接入）'
          : '已保存偏好设置（未改动拿房审核开关，其余开关暂未接入）',
      );
      onClose();
    } catch (err) {
      if (sessionRef.current === session) onError((err as Error).message);
    } finally {
      if (sessionRef.current === session) setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div
        role="dialog"
        aria-label="偏好设置"
        className="flex h-[78vh] max-h-[640px] w-full max-w-3xl flex-col overflow-hidden rounded-[16px] bg-white text-[12.5px] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#edf1f7] px-5 py-3">
          <h3 className="text-[15.5px] font-semibold text-[#191b2e]">偏好设置</h3>
          <button
            type="button"
            aria-label="关闭偏好设置"
            onClick={onClose}
            className="rounded p-1 text-[#8b8fa3] hover:bg-[#f3f6fa]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          <div className="w-40 shrink-0 border-r border-[#edf1f7] bg-[#f8fafc] py-2">
            {RESERVE_HOUSING_PREFERENCE_SECTIONS.map((section) => (
              <button
                key={section.key}
                type="button"
                onClick={() => setActiveSection(section.key)}
                className={`flex w-full border-l-2 px-4 py-2.5 text-left transition ${
                  activeSection === section.key
                    ? 'border-[#245ce5] bg-white font-semibold text-[#245ce5]'
                    : 'border-transparent text-[#4f5368] hover:bg-white/70'
                }`}
              >
                {section.label}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {activeSection === 'audit' && (
              <section className="space-y-3" aria-label="拿房审核设置">
                <h4 className="font-semibold text-[#191b2e]">拿房审核设置</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="开启拿房审核"
                    checked={auditEnabled}
                    onChange={(e) => {
                      setAuditTouched(true);
                      setAuditEnabled(e.target.checked);
                    }}
                  />
                  <span>开启拿房审核</span>
                </label>
                <button
                  type="button"
                  onClick={() => setAuditLinkNotice('审批人设置表单待采集，未写审批流')}
                  className="text-[#185bb1] underline-offset-2 hover:underline"
                >
                  【点此设置审批人】
                </button>
                {auditLinkNotice && (
                  <p className="text-[11px] text-[#9a5b10]" data-testid="audit-link-pending">
                    {auditLinkNotice}
                  </p>
                )}
                <p className="leading-6 text-[#647189]" data-testid="audit-explain">
                  <span className="font-medium text-[#526077]">功能说明：</span>
                  {RESERVE_HOUSING_AUDIT_EXPLAIN}
                </p>
              </section>
            )}

            {activeSection === 'protect' && (
              <section className="space-y-3" aria-label="私盘保护设置">
                <h4 className="font-semibold text-[#191b2e]">私盘保护设置</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="开启私盘保护"
                    checked={privateProtectEnabled}
                    onChange={(e) => setPrivateProtectEnabled(e.target.checked)}
                  />
                  <span>开启私盘保护</span>
                </label>
                <p className="leading-6 text-[#647189]" data-testid="private-protect-explain">
                  <span className="font-medium text-[#526077]">功能说明：</span>
                  {RESERVE_HOUSING_PRIVATE_PROTECT_EXPLAIN}
                </p>
              </section>
            )}

            {activeSection === 'share' && (
              <section className="space-y-3" aria-label="分享隐私设置">
                <h4 className="font-semibold text-[#191b2e]">{RESERVE_HOUSING_SHARE_PRIVACY_TITLE}</h4>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label="分享房源隐藏门牌号"
                    checked={shareHideDoorNumber}
                    onChange={(e) => setShareHideDoorNumber(e.target.checked)}
                  />
                  <span>分享房源隐藏门牌号</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label="分享房源隐藏座栋/单元"
                    checked={shareHideBuildingUnit}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setShareHideBuildingUnit(checked);
                      // 采集原文：取消【座栋/单元】时，【门牌号】跟随取消。
                      if (!checked) setShareHideDoorNumber(false);
                    }}
                  />
                  <span>分享房源隐藏座栋/单元</span>
                </label>
                <p className="leading-6 text-[#647189]" data-testid="share-privacy-explain">
                  <span className="font-medium text-[#526077]">功能说明：</span>
                  {RESERVE_HOUSING_SHARE_PRIVACY_EXPLAIN}
                </p>
              </section>
            )}

            {activeSection === 'other' && (
              <section className="space-y-3" aria-label="其他设置">
                <h4 className="font-semibold text-[#191b2e]">其他设置</h4>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-[#526077]">添加跟进的附件图片</span>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="radio"
                      name="reserve-housing-attachment-required"
                      aria-label="添加跟进的附件图片 必填"
                      checked={attachmentRequired === 'REQUIRED'}
                      onChange={() => setAttachmentRequired('REQUIRED')}
                    />
                    必填
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="radio"
                      name="reserve-housing-attachment-required"
                      aria-label="添加跟进的附件图片 非必填"
                      checked={attachmentRequired === 'OPTIONAL'}
                      onChange={() => setAttachmentRequired('OPTIONAL')}
                    />
                    非必填
                  </label>
                </div>
              </section>
            )}

            <p className="mt-4 border-t border-dashed border-[#eef2f7] pt-3 text-[11px] text-[#8b8fa3]" data-testid="preference-unsaved-scope">
              私盘保护开关、分享隐私、其他设置暂未接入后端，保存只更新拿房审核开关。
            </p>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-[#edf1f7] bg-[#f8fafc] px-5 py-3">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-4 py-2 text-[12px]">
            关闭
          </button>
          <button
            type="button"
            disabled={saving || !protectRules}
            onClick={() => void handleSave()}
            className="mw-btn-primary px-5 py-2 text-[12px] font-medium disabled:opacity-50"
          >
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}
