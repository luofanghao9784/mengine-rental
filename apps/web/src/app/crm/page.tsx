'use client';

import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Trophy, Users, X } from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { ReserveHousingTab } from '@/components/crm/reserve-housing-tab';
import { ReserveCustomerTab } from '@/components/crm/reserve-customer-tab';
import { buildCrmMemberOptions } from '@/components/crm/crm-member-options';
import { ReserveHousingPreferenceModal } from '@/components/crm/reserve-preference-settings-modal';
import type { OrgTreeNode } from '@/components/property/property-labels';
import { apiRequest } from '@/lib/api';

function CrmContent() {
  const { profile, hasPermission } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const rawTab = searchParams.get('tab');
  const urlTab = rawTab === 'customers' || rawTab === 'reserve-customer' ? 'customers' : 'housings';
  const [tab, setTab] = useState<'housings' | 'customers'>(urlTab);
  useEffect(() => {
    setTab(urlTab);
  }, [urlTab]);

  const [rankingModalOpen, setRankingModalOpen] = useState(false);
  const [protectModalOpen, setProtectModalOpen] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // 储备客源仍沿用旧的私客 / 私盘保护规则表单，9.1 只替换储备房源的偏好设置。
  const [customerProtectForm, setCustomerProtectForm] = useState({
    privateProtectDays: 15,
    autoReleasePublicDays: 30,
    maxPrivateCustomersPerStaff: 50,
    reserveHousingRequireAudit: true,
    preventDuplicatePhone: true,
  });

  const { data: rankingsData } = useQuery({
    queryKey: ['crm-rankings', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (
        await apiRequest<{
          summary: {
            totalReserveHousings: number;
            totalReserveCustomers: number;
            privateCustomers: number;
            publicCustomers: number;
            signedCustomers: number;
          };
          reserveHousingMonthly: Array<{ month: string; count: number }>;
          reserveHousingForCurrentMember: { memberId: string; thisMonthCount: number; totalCount: number };
          rankings: Array<{
            memberId: string;
            displayName: string;
            storeName: string;
            reserveHousingCount: number;
            reserveHousingThisMonthCount: number;
            convertedHousingCount: number;
            reserveCustomerCount: number;
            signedCustomerCount: number;
            formalHousingCount: number;
            leasedRoomCount: number;
            score: number;
          }>;
        }>('/api/v1/crm/rankings')
      ).data,
  });

  const { data: protectRuleData } = useQuery({
    queryKey: ['crm-protect-rules', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (
        await apiRequest<{
          privateProtectDays: number;
          autoReleasePublicDays: number;
          maxPrivateCustomersPerStaff: number;
          reserveHousingRequireAudit: boolean;
          preventDuplicatePhone: boolean;
        }>('/api/v1/crm/protect-rules')
      ).data,
  });

  /**
   * 业务员下拉与录入候选走 org/tree（不要求 SYSTEM_ORG_MANAGE），
   * 店长 / 业务员有客源权限也能拿到线下可读成员；不再使用要求系统组织管理的 org/members。
   */
  const { data: orgTree } = useQuery<OrgTreeNode[]>({
    queryKey: ['crm-org-tree', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<OrgTreeNode[]>('/api/v1/org/tree')).data,
  });

  /** 储备房源业务员下拉沿用 9.1 的专用接口；客源侧仍从 org/tree 组装候选。 */
  const { data: housingMembers } = useQuery<Array<{ id: string; displayName: string; storeName?: string }>>({
    queryKey: ['crm-reserve-housing-salesmen', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (await apiRequest<Array<{ id: string; displayName: string; storeName?: string }>>(
        '/api/v1/crm/reserve-housings/salesmen',
      )).data,
  });

  const members = useMemo(
    () => buildCrmMemberOptions(orgTree, { id: profile?.memberId, displayName: profile?.displayName, storeId: profile?.storeId }),
    [orgTree, profile?.memberId, profile?.displayName, profile?.storeId],
  );

  const memberMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const mem of members) m.set(mem.id, mem.displayName);
    return m;
  }, [members]);

  const housingMemberMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const mem of housingMembers ?? []) m.set(mem.id, mem.displayName);
    return m;
  }, [housingMembers]);

  const initialCustomerRules = useRef<typeof customerProtectForm | null>(null);
  const customerProtectSessionRef = useRef(0);
  const customerProtectVisibleRef = useRef(false);
  const customerProtectVisible = tab === 'customers' && protectModalOpen;
  useEffect(() => {
    if (customerProtectVisible !== customerProtectVisibleRef.current) {
      // 每次真正打开 / 关闭客源弹窗都是一个新会话：
      // 关闭时让在途旧请求失效，打开时重置本次草稿的审核初值。
      customerProtectSessionRef.current += 1;
      if (customerProtectVisible) {
        initialCustomerRules.current = null;
      }
    }
    customerProtectVisibleRef.current = customerProtectVisible;
    if (!customerProtectVisible) {
      initialCustomerRules.current = null;
      return;
    }
    // 只在本次打开后第一次拿到规则时回填；后台刷新不得重置正在编辑的草稿。
    if (!protectRuleData || initialCustomerRules.current) return;
    setCustomerProtectForm({ ...protectRuleData });
    initialCustomerRules.current = { ...protectRuleData };
  }, [customerProtectVisible, protectRuleData]);

  const handleSaveCustomerProtectRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const initial = initialCustomerRules.current;
    if (!protectRuleData || !initial) {
      // 规则没加载时表单还是默认值，禁止整包保存覆盖别人刚改的规则。
      setErrorMsg('企业保护规则尚未加载，暂不能保存');
      return;
    }
    const session = customerProtectSessionRef.current;
    try {
      const changes = Object.fromEntries(
        Object.entries(customerProtectForm).filter(([key, value]) => value !== initial[key as keyof typeof initial]),
      );
      if (Object.keys(changes).length > 0) {
        await apiRequest('/api/v1/crm/protect-rules', { method: 'PATCH', body: changes });
        await queryClient.invalidateQueries({ queryKey: ['crm-protect-rules'] });
      }
      // 保存期间关闭再打开的是新草稿，旧请求成功不得把它关掉。
      if (customerProtectSessionRef.current !== session) return;
      setProtectModalOpen(false);
      setStatusNotice('已保存企业私客/私盘自动掉公保护规则');
    } catch (err) {
      if (customerProtectSessionRef.current === session) setErrorMsg((err as Error).message);
    }
  };

  const refreshCrm = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['reserve-housings'] }),
      // 页脚盘源 / 审核小计与下一次按业务员移交都读这个独立摘要，写入成功后必须一起刷新。
      queryClient.invalidateQueries({ queryKey: ['reserve-housing-filter-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['reserve-customers'] }),
      queryClient.invalidateQueries({ queryKey: ['crm-rankings'] }),
      queryClient.invalidateQueries({ queryKey: ['approvals'] }),
      queryClient.invalidateQueries({ queryKey: ['rooms'] }),
    ]);
  };

  const switchTab = (next: 'housings' | 'customers') => {
    setTab(next);
    router.replace(`/crm?tab=${next}`);
  };

  const canBatchHousingSalesman =
    hasPermission(AUTH_CODES.RESERVE_HOUSING_BATCH_SALEMAN) || hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);
  const canBatchCustomerSalesman =
    hasPermission(AUTH_CODES.LEASE_HOUSING_VIEW) && hasPermission(AUTH_CODES.RESERVE_BACTH_EDITSALESMAN);

  const tabButtons = (
    <div className="flex items-center gap-6">
      <button
        type="button"
        onClick={() => switchTab('housings')}
        className={`relative inline-flex items-center gap-1.5 whitespace-nowrap py-2.5 text-[13.5px] transition ${
          tab === 'housings'
            ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
            : 'text-[#526077] hover:text-[#191b2e]'
        }`}
      >
        <Building2 className="h-3.5 w-3.5" />
        储备房源
      </button>
      <button
        type="button"
        onClick={() => switchTab('customers')}
        className={`relative inline-flex items-center gap-1.5 whitespace-nowrap py-2.5 text-[13.5px] transition ${
          tab === 'customers'
            ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
            : 'text-[#526077] hover:text-[#191b2e]'
        }`}
      >
        <Users className="h-3.5 w-3.5" />
        储备客源
      </button>
    </div>
  );

  return (
    <AppShell>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="mw-saas-sheet flex flex-col">
          <h1 className="sr-only">{tab === 'housings' ? '储备房源' : '储备客源'}</h1>

          {tab === 'housings' ? (
            <ReserveHousingTab
              tabButtons={tabButtons}
              canBatchSalesman={canBatchHousingSalesman}
              onOpenProtectSettings={() => setProtectModalOpen(true)}
              onOpenRankings={() => setRankingModalOpen(true)}
              onRefresh={refreshCrm}
              onNotice={setStatusNotice}
              onError={setErrorMsg}
              errorMessage={errorMsg}
              statusNotice={statusNotice}
              memberMap={housingMemberMap}
              members={housingMembers ?? []}
              profileCompanyId={profile?.companyId}
              profileDisplayName={profile?.displayName}
              profileMemberId={profile?.memberId}
              profileWorkContext={profile?.workContext}
              profilePermissionScope={
                profile
                  ? {
                      dataRange: profile.dataRange,
                      groupId: profile.groupId,
                      storeId: profile.storeId,
                      isSuperManager: profile.isSuperManager,
                      positionId: profile.positionId,
                      authCodes: profile.authCodes,
                      fieldMaskingConfig: profile.fieldMaskingConfig,
                      visibleRangePolicy: profile.visibleRangePolicy,
                    }
                  : null
              }
              rankings={rankingsData}
            />
          ) : (
            <ReserveCustomerTab
              orgTree={orgTree}
              tabButtons={tabButtons}
              canBatchSalesman={canBatchCustomerSalesman}
              onOpenProtectSettings={() => setProtectModalOpen(true)}
              onOpenRankings={() => setRankingModalOpen(true)}
              onRefresh={refreshCrm}
              onNotice={setStatusNotice}
              onError={setErrorMsg}
              errorMessage={errorMsg}
              statusNotice={statusNotice}
              memberMap={memberMap}
              members={members ?? []}
              profileCompanyId={profile?.companyId}
              profileDisplayName={profile?.displayName}
              profileMemberId={profile?.memberId}
              protectRuleData={protectRuleData}
            />
          )}

          <ReserveHousingPreferenceModal
            open={tab === 'housings' && protectModalOpen}
            protectRules={protectRuleData}
            onClose={() => setProtectModalOpen(false)}
            onSaved={(message) => {
              setStatusNotice(message);
              void queryClient.invalidateQueries({ queryKey: ['crm-protect-rules'] });
            }}
            onError={setErrorMsg}
          />

          {tab === 'customers' && protectModalOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
              <form
                onSubmit={(e) => void handleSaveCustomerProtectRules(e)}
                className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 text-[12.5px] shadow-2xl"
              >
                <h3 className="text-[15.5px] font-semibold text-[#191b2e]">偏好设置</h3>
                {errorMsg && (
                  <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                    {errorMsg}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-[#526077]">私客保护期 (天)</span>
                    <input
                      type="number"
                      min={1}
                      value={customerProtectForm.privateProtectDays}
                      onChange={(e) =>
                        setCustomerProtectForm({
                          ...customerProtectForm,
                          privateProtectDays: Number(e.target.value || 15),
                        })
                      }
                      className="h-[34px] w-full rounded border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[#526077]">超时未跟进掉公天数</span>
                    <input
                      type="number"
                      min={1}
                      value={customerProtectForm.autoReleasePublicDays}
                      onChange={(e) =>
                        setCustomerProtectForm({
                          ...customerProtectForm,
                          autoReleasePublicDays: Number(e.target.value || 30),
                        })
                      }
                      className="h-[34px] w-full rounded border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </label>
                </div>
                <label className="block space-y-1">
                  <span className="text-[#526077]">单员工最大私客上限 (人)</span>
                  <input
                    type="number"
                    min={1}
                    value={customerProtectForm.maxPrivateCustomersPerStaff}
                    onChange={(e) =>
                      setCustomerProtectForm({
                        ...customerProtectForm,
                        maxPrivateCustomersPerStaff: Number(e.target.value || 50),
                      })
                    }
                    className="h-[34px] w-full rounded border border-[#dce4ec] px-2.5 font-mono"
                  />
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={customerProtectForm.reserveHousingRequireAudit}
                    onChange={(e) => {
                      setCustomerProtectForm({
                        ...customerProtectForm,
                        reserveHousingRequireAudit: e.target.checked,
                      });
                    }}
                  />
                  <span>储备房源转正式房源前强制走拿房审批流</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={customerProtectForm.preventDuplicatePhone}
                    onChange={(e) =>
                      setCustomerProtectForm({
                        ...customerProtectForm,
                        preventDuplicatePhone: e.target.checked,
                      })
                    }
                  />
                  <span>启用手机号盲索引跨门店撞单查重提醒</span>
                </label>
                <div className="flex justify-end gap-2 pt-2">
                  <button type="button" onClick={() => setProtectModalOpen(false)} className="mw-btn-secondary px-3.5 py-2">
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={!protectRuleData}
                    className="mw-btn-primary px-4 py-2 font-medium disabled:opacity-50"
                  >
                    保存规则
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>

        {rankingModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <div className="w-full max-w-lg space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2.5">
                <div className="flex items-center gap-2 text-[15px] font-semibold text-[#191b2e]">
                  <Trophy className="h-4 w-4 text-[#eb9b12]" />
                  <span>本月录房 / 录客排行榜</span>
                  <span className="rounded bg-[#eef4ff] px-1.5 py-0.5 text-[10.5px] font-normal text-[#185bb1]">实时积分</span>
                </div>
                <button
                  type="button"
                  aria-label="关闭排行榜弹窗"
                  onClick={() => setRankingModalOpen(false)}
                  className="rounded p-1 text-[#8b8fa3] hover:bg-[#f3f6fa]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3 text-[12px]">
                <div className="rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3">
                  <div className="text-[#647189]">在池储备房</div>
                  <div className="mt-0.5 font-mono text-[18px] font-semibold text-[#191b2e]">
                    {rankingsData?.summary.totalReserveHousings ?? 0}
                  </div>
                </div>
                <div className="rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3">
                  <div className="text-[#647189]">已签约转化</div>
                  <div className="mt-0.5 font-mono text-[18px] font-semibold text-[#216c54]">
                    {rankingsData?.summary.signedCustomers ?? 0}
                  </div>
                </div>
              </div>
              <div className="max-h-72 space-y-2 overflow-y-auto">
                {(rankingsData?.rankings ?? []).slice(0, 10).map((r, idx) => (
                  <div
                    key={r.memberId}
                    className="flex items-center justify-between rounded-[10px] border border-[#edf1f7] bg-[#fbfcfe] px-3 py-2 text-[12px]"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className={`flex h-5 w-5 items-center justify-center rounded-full font-mono text-[10.5px] font-bold ${
                          idx === 0
                            ? 'bg-[#fef7ec] text-[#9a5b10]'
                            : idx === 1
                              ? 'bg-[#eef4ff] text-[#185bb1]'
                              : 'bg-[#f1f5f9] text-[#647189]'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <div>
                        <div className="font-medium text-[#191b2e]">{r.displayName}</div>
                        <div className="text-[11px] text-[#8b8fa3]">
                          {r.storeName} · 录房{r.reserveHousingCount}/客{r.reserveCustomerCount}
                        </div>
                      </div>
                    </div>
                    <div className="text-right font-mono font-semibold text-[#245ce5]">{r.score}分</div>
                  </div>
                ))}
              </div>
              <div className="flex justify-end pt-1">
                <button type="button" onClick={() => setRankingModalOpen(false)} className="mw-btn-secondary px-4 py-1.5 text-[12px]">
                  关闭
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default function CrmPage() {
  return (
    <Suspense fallback={<div className="mw-workspace-bg min-h-screen p-8 text-sm text-[#647189]">正在加载储备与客源 CRM...</div>}>
      <CrmContent />
    </Suspense>
  );
}
