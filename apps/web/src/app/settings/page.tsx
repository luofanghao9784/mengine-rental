'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Edit3, MessageSquare, Plus, RotateCcw, Send, ShieldAlert, Trash2, UserCog, UserMinus } from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { RbacCenter } from '@/components/rbac/rbac-center';
import {
  OrgArchitectureTree,
  type OrgTreeNode,
  type SelectedOrgNode,
  type StoreMetaMap,
} from '@/components/org-architecture-tree';
import { apiRequest } from '@/lib/api';
import { QUOTA_LABELS, RULE_DOMAIN_LABELS, SCOPE_TIER_LABELS } from '@/lib/labels';

interface MemberRow {
  id: string;
  storeId: string;
  groupId: string | null;
  positionId: string;
  userNumber: string;
  displayName: string;
  storeName?: string;
  groupName?: string | null;
  positionName?: string;
  employmentStatus: string;
}

interface SmsTemplateItem {
  templateCode: string;
  modelName: string;
  moduleName: string;
  triggerMode: 'AUTO_EVENT' | 'MANUAL_BATCH' | 'SCHEDULED';
  content: string;
  isEnabled: boolean;
}

const AUDIT_GATE_ITEMS = [
  { key: 'tenantsBefore', label: '租客签前审核' },
  { key: 'tenantsAfter', label: '租客签后复核' },
  { key: 'housingBefore', label: '房东签前审核' },
  { key: 'housingAfter', label: '房东签后复核' },
  { key: 'tenantCheckout', label: '租客退房审批门控' },
  { key: 'landlordCheckout', label: '房东退房审批门控' },
  { key: 'earnestRegister', label: '定金下定审批门控' },
  { key: 'earnestRefund', label: '定金退款审批门控' },
  { key: 'deliveryOrder', label: '交割清单审批门控' },
  { key: 'couponGrant', label: '代金券发放审批门控' },
  { key: 'repairPreAudit', label: '维修/保洁工单前置立项审批' },
  { key: 'repairCreditPost', label: '工单挂账入账审批' },
];

const FINANCE_POLICY_ITEMS = [
  { key: 'forbidModifyReceivable', label: '禁止修改已生成未收账单金额' },
  { key: 'forbidDirectDeleteFlow', label: '禁止直接删除/作废财务账单与流水' },
  { key: 'pictureSet', label: '收款核销必须上传付款凭证图片' },
  { key: 'reviewRequired', label: '启用流水二级复核节点' },
  { key: 'auditRequired', label: '启用流水一级初审节点' },
  { key: 'cashierRequired', label: '启用流水出纳复核节点' },
  { key: 'finalAuditRequired', label: '启用流水终审封账节点' },
];

interface PositionSummary {
  id: string;
  roleCode: string;
  roleName: string;
  dataRange: string;
  memberCount: number;
}

type SettingsTab =
  | 'stores'
  | 'rbac'
  | 'dict'
  | 'sms'
  | 'contract'
  | 'payment'
  | 'wechat'
  | 'rules'
  | 'blacklist'
  | 'recycle'
  | 'quotas';

function normalizeSettingsTab(raw: string | null): SettingsTab {
  if (!raw || raw === 'org' || raw === 'stores') return 'stores';
  if (
    raw === 'rbac' ||
    raw === 'dict' ||
    raw === 'sms' ||
    raw === 'contract' ||
    raw === 'payment' ||
    raw === 'wechat' ||
    raw === 'rules' ||
    raw === 'blacklist' ||
    raw === 'recycle' ||
    raw === 'quotas'
  ) {
    return raw;
  }
  return 'stores';
}

function SettingsContent() {
  const { profile, hasPermission } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const urlTab = normalizeSettingsTab(searchParams.get('tab'));
  const [tab, setTab] = useState<SettingsTab>(urlTab);
  useEffect(() => {
    setTab(urlTab);
  }, [urlTab]);

  const [blkForm, setBlkForm] = useState({ personName: '', phone: '', idNumber: '', reason: '' });
  const [caForm, setCaForm] = useState({ legalSubjectId: '', providerCode: 'HUIQIANYUE' as 'HUIQIANYUE' | 'BESTSIGN' | 'INTERNAL_SEAL', externalAccountId: '' });

  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedOrgNode, setSelectedOrgNode] = useState<SelectedOrgNode>(null);
  useEffect(() => {
    setSelectedOrgNode(null);
  }, [profile?.companyId]);
  const [resignTarget, setResignTarget] = useState<MemberRow | null>(null);
  const [successorId, setSuccessorId] = useState('');
  const [onboardOpen, setOnboardOpen] = useState(false);
  const [onboardForm, setOnboardForm] = useState({
    realName: '新入职管家（示例）',
    phone: '13800008899',
    userNumber: `EMP-${Date.now().toString().slice(-4)}`,
    storeId: '',
    positionId: '',
  });

  // Org Create / Member Assign modals
  const [storeModalOpen, setStoreModalOpen] = useState(false);
  const [storeForm, setStoreForm] = useState({ cityId: '', storeCode: '', storeName: '', isHeadquarters: false });
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [groupForm, setGroupForm] = useState({ storeId: '', groupName: '' });
  const [communityModalOpen, setCommunityModalOpen] = useState(false);
  const [communityForm, setCommunityForm] = useState({ cityId: '', areaName: '', communityName: '', address: '' });
  const [memberAssignTarget, setMemberAssignTarget] = useState<MemberRow | null>(null);
  const [memberAssignForm, setMemberAssignForm] = useState({
    storeId: '',
    groupId: '',
    positionId: '',
    employmentStatus: 'ACTIVE' as 'PROBATION' | 'ACTIVE' | 'RESIGNED' | 'TRANSFERRED',
  });

  // Rule inheritance state
  const urlDomainParam = searchParams.get('domain');
  const normalizedUrlDomain: 'RENTAL_DEFAULT' | 'AUDIT_GATE' | 'FINANCE_POLICY' =
    urlDomainParam === 'AUDIT_GATE' || urlDomainParam === 'FINANCE_POLICY' ? urlDomainParam : 'RENTAL_DEFAULT';
  const [ruleDomain, setRuleDomain] = useState<'RENTAL_DEFAULT' | 'AUDIT_GATE' | 'FINANCE_POLICY'>(normalizedUrlDomain);
  useEffect(() => {
    if (urlDomainParam === 'RENTAL_DEFAULT' || urlDomainParam === 'AUDIT_GATE' || urlDomainParam === 'FINANCE_POLICY') {
      setRuleDomain(urlDomainParam);
    }
  }, [urlDomainParam]);

  const [recycleSubTab, setRecycleSubTab] = useState<'housings' | 'rooms'>('housings');
  const [purgeTarget, setPurgeTarget] = useState<{ kind: 'housing' | 'room'; id: string; label: string } | null>(null);
  const [purging, setPurging] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [ruleScopeType, setRuleScopeType] = useState<'COMPANY' | 'STORE'>('COMPANY');
  const [ruleAdvanceDays, setRuleAdvanceDays] = useState('15');
  const [ruleBurnDays, setRuleBurnDays] = useState('30');
  const [ruleToggleMap, setRuleToggleMap] = useState<Record<string, boolean>>({});

  // Dictionary add / edit state
  const [selectedDictCode, setSelectedDictCode] = useState('house_tag');
  const [newDictKey, setNewDictKey] = useState('');
  const [newDictLabel, setNewDictLabel] = useState('');
  const [editDictTarget, setEditDictTarget] = useState<{ id: string; dictCode: string; itemLabel: string } | null>(null);

  // SMS template state
  const [smsEditTarget, setSmsEditTarget] = useState<SmsTemplateItem | null>(null);
  const [smsSimTarget, setSmsSimTarget] = useState<SmsTemplateItem | null>(null);
  const [smsSimPhone, setSmsSimPhone] = useState('13988887777');
  const [smsSimTenantName, setSmsSimTenantName] = useState('张承租（测试）');
  const [smsSimAddress, setSmsSimAddress] = useState('翠湖社区 A栋 101');

  const { data: orgTree } = useQuery({
    queryKey: ['org-tree', profile?.companyId],
    enabled: Boolean(profile && tab === 'stores'),
    queryFn: async () => (await apiRequest<OrgTreeNode[]>('/api/v1/org/tree')).data,
  });

  const { data: members } = useQuery({
    queryKey: ['org-members', profile?.companyId],
    enabled: Boolean(profile && tab === 'stores' && hasPermission(AUTH_CODES.SYSTEM_ORG_MANAGE)),
    queryFn: async () => (await apiRequest<MemberRow[]>('/api/v1/org/members?pageSize=50')).data,
  });

  const { data: stores } = useQuery({
    queryKey: ['stores', profile?.companyId],
    enabled: Boolean(profile && (tab === 'stores' || onboardOpen) && hasPermission(AUTH_CODES.SYSTEM_ORG_MANAGE)),
    queryFn: async () =>
      (
        await apiRequest<{
          id: string;
          storeName: string;
          cityName: string;
          storeCode: string;
          isHeadquarters: boolean;
          staffCount: number;
          totalRooms: number;
          vacantRooms: number;
        }[]>('/api/v1/org/stores')
      ).data,
  });

  const storeMetaById = useMemo<StoreMetaMap>(() => {
    const map: StoreMetaMap = {};
    for (const s of stores ?? []) {
      map[s.id] = {
        isHeadquarters: s.isHeadquarters,
        totalRooms: s.totalRooms,
        vacantRooms: s.vacantRooms,
      };
    }
    return map;
  }, [stores]);

  const filteredMembers = useMemo(() => {
    const list = members ?? [];
    if (!selectedOrgNode) return list;
    if (selectedOrgNode.nodeType === 'CITY') {
      const cityNode = (orgTree ?? []).find((n) => n.nodeType === 'CITY' && n.id === selectedOrgNode.id);
      const storeIds = new Set(
        (cityNode?.children ?? []).filter((c) => c.nodeType === 'STORE').map((c) => c.id),
      );
      return list.filter((m) => storeIds.has(m.storeId));
    }
    if (selectedOrgNode.nodeType === 'STORE') {
      return list.filter((m) => m.storeId === selectedOrgNode.id);
    }
    if (selectedOrgNode.nodeType === 'GROUP') {
      return list.filter((m) => m.groupId === selectedOrgNode.id);
    }
    if (selectedOrgNode.nodeType === 'MEMBER') {
      return list.filter((m) => m.id === selectedOrgNode.id);
    }
    return list;
  }, [members, orgTree, selectedOrgNode]);

  const { data: caChannels } = useQuery({
    queryKey: ['ca-channels', profile?.companyId],
    enabled: Boolean(profile && tab === 'contract'),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{
            id: string;
            providerCode: string;
            externalAccountId: string | null;
            enterpriseStatus: string;
            isActive: boolean;
            legalSubject?: { subjectName: string };
          }>
        >('/api/v1/contract-channels')
      ).data,
  });

  const { data: legalSubjects } = useQuery({
    queryKey: ['legal-subjects', profile?.companyId],
    enabled: Boolean(profile && tab === 'contract'),
    queryFn: async () => (await apiRequest<Array<{ id: string; subjectName: string; legalPersonName: string | null }>>('/api/v1/legal-subjects')).data,
  });

  const { data: walletsList } = useQuery({
    queryKey: ['settings-wallets', profile?.companyId],
    enabled: Boolean(profile && tab === 'payment' && hasPermission(AUTH_CODES.FINANCE_PAYOUT_MANAGE)),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{
            id: string;
            walletName: string;
            motherMerchantNo: string | null;
            sonMerchantNo: string | null;
            ableBalance: string;
            freezeBalance: string;
            settlingAbleBalance: string;
            settlingFreezeBalance: string;
            channelFeeRate?: string;
            isLedgerEnabled: boolean;
          }>
        >('/api/v1/finance/wallets')
      ).data,
  });

  const { data: wechatCfg } = useQuery({
    queryKey: ['settings-wechat-config', profile?.companyId],
    enabled: Boolean(profile && tab === 'wechat'),
    queryFn: async () =>
      (
        await apiRequest<{
          officialAccountName: string;
          miniProgramAppId: string;
          tenantPortalEnabled: boolean;
          landlordPortalEnabled: boolean;
          onlinePayOrder: 'RENT_FIRST_THEN_UTILITY' | 'UTILITY_FIRST_THEN_RENT' | 'ANY_ORDER';
          realNameLoginRequired: boolean;
          allowSelfCheckout: boolean;
          allowSelfRepair: boolean;
          allowLandlordFeedback: boolean;
          autoPublishToWechat: boolean;
          paymentBannerNotice: string;
        }>('/api/v1/settings/wechat-config')
      ).data,
  });

  const [wechatForm, setWechatForm] = useState({
    officialAccountName: '',
    miniProgramAppId: '',
    tenantPortalEnabled: true,
    landlordPortalEnabled: true,
    onlinePayOrder: 'RENT_FIRST_THEN_UTILITY' as 'RENT_FIRST_THEN_UTILITY' | 'UTILITY_FIRST_THEN_RENT' | 'ANY_ORDER',
    realNameLoginRequired: true,
    allowSelfCheckout: true,
    allowSelfRepair: true,
    allowLandlordFeedback: true,
    autoPublishToWechat: true,
    paymentBannerNotice: '',
  });

  useEffect(() => {
    if (wechatCfg) {
      setWechatForm(wechatCfg);
    }
  }, [wechatCfg]);

  const { data: blacklistRows } = useQuery({
    queryKey: ['tenant-blacklist', profile?.companyId],
    enabled: Boolean(profile && tab === 'blacklist'),
    queryFn: async () =>
      (
        await apiRequest<Array<{ id: string; personName: string; phoneMasked: string; idType: string; reason: string; createdAt: string }>>(
          '/api/v1/contracts/blacklist',
        )
      ).data,
  });

  const { data: recycleHousings } = useQuery({
    queryKey: ['recycle-housings', profile?.companyId],
    enabled: Boolean(profile && tab === 'recycle'),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{
            id: string;
            houseCode: string;
            businessType: string;
            storeName: string;
            communityName: string;
            doorNumber: string;
            roomCount: number;
            ownerFloorPrice: string | null;
            deletedAt: string | null;
          }>
        >('/api/v1/recycle-bin/housings')
      ).data,
  });

  const { data: recycleRooms } = useQuery({
    queryKey: ['recycle-rooms', profile?.companyId],
    enabled: Boolean(profile && tab === 'recycle'),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{
            id: string;
            housingId: string;
            houseCode: string;
            roomNumber: string;
            businessType: string;
            storeName: string;
            communityName: string;
            doorNumber: string;
            pricingAmount: string;
            housingDeleted: boolean;
            deletedAt: string | null;
          }>
        >('/api/v1/recycle-bin/rooms')
      ).data,
  });

  const { data: positions } = useQuery({
    queryKey: ['rbac-positions', profile?.companyId],
    enabled: Boolean(profile && (tab === 'rbac' || tab === 'stores' || onboardOpen) && hasPermission(AUTH_CODES.SYSTEM_RBAC_MANAGE)),
    queryFn: async () => (await apiRequest<PositionSummary[]>('/api/v1/rbac/positions')).data,
  });

  const { data: cities } = useQuery({
    queryKey: ['org-cities', profile?.companyId],
    enabled: Boolean(profile && (tab === 'stores' || storeModalOpen || communityModalOpen)),
    queryFn: async () => (await apiRequest<{ id: string; cityCode: string; cityName: string }[]>('/api/v1/org/cities')).data,
  });

  const { data: groups } = useQuery({
    queryKey: ['org-groups', profile?.companyId],
    enabled: Boolean(profile && tab === 'stores'),
    queryFn: async () => (await apiRequest<{ id: string; storeId: string; groupName: string }[]>('/api/v1/org/groups')).data,
  });

  const { data: smsTemplates } = useQuery({
    queryKey: ['sms-templates', profile?.companyId],
    enabled: Boolean(profile && tab === 'sms'),
    queryFn: async () => (await apiRequest<SmsTemplateItem[]>('/api/v1/settings/sms-templates')).data,
  });

  const { data: effectiveRules } = useQuery({
    queryKey: ['rules-effective', profile?.companyId, ruleDomain, ruleScopeType, profile?.storeId],
    enabled: Boolean(profile && tab === 'rules' && hasPermission(AUTH_CODES.SYSTEM_RULES_MANAGE)),
    queryFn: async () =>
      (
        await apiRequest<{ ruleKey: string; effectiveValue: Record<string, unknown>; sourceScope: string; keySources: Record<string, string> }[]>(
          `/api/v1/rules/effective?ruleDomain=${ruleDomain}${ruleDomain === 'RENTAL_DEFAULT' ? '&businessType=WHOLE' : ''}${ruleScopeType === 'STORE' ? `&storeId=${profile!.storeId}` : ''}`,
        )
      ).data,
  });

  useEffect(() => {
    if (!effectiveRules || effectiveRules.length === 0) return;
    const primary = effectiveRules[0]?.effectiveValue || {};
    if (ruleDomain === 'RENTAL_DEFAULT') {
      if (primary.tenantsAdvanceDays !== undefined) setRuleAdvanceDays(String(primary.tenantsAdvanceDays));
      if (primary.burnHouseWarnDays !== undefined) setRuleBurnDays(String(primary.burnHouseWarnDays));
      return;
    }
    const nextMap: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(primary)) {
      if (typeof v === 'boolean') nextMap[k] = v;
    }
    if (ruleDomain === 'FINANCE_POLICY') {
      if (primary.noUpdateMoney !== undefined && nextMap.forbidModifyReceivable === undefined) {
        nextMap.forbidModifyReceivable = Boolean(primary.noUpdateMoney);
      }
      if (primary.directDeleteFinance !== undefined && nextMap.forbidDirectDeleteFlow === undefined) {
        nextMap.forbidDirectDeleteFlow = !Boolean(primary.directDeleteFinance);
      }
    }
    setRuleToggleMap(nextMap);
  }, [effectiveRules, ruleDomain]);

  const { data: dictTree } = useQuery({
    queryKey: ['dict-tree', profile?.companyId],
    enabled: Boolean(profile && tab === 'dict'),
    queryFn: async () =>
      (
        await apiRequest<
          {
            categoryCode: string;
            categoryName: string;
            items: { id: string; dictCode: string; itemKey: string; itemLabel: string; isActive: boolean; isSystem: boolean }[];
          }[]
        >('/api/v1/dictionaries/tree')
      ).data,
  });

  const allDictCodes = useMemo(() => {
    const codes = new Set<string>(['house_tag']);
    for (const cat of dictTree || []) {
      for (const it of cat.items) codes.add(it.dictCode);
    }
    return Array.from(codes);
  }, [dictTree]);

  const { data: quotas } = useQuery({
    queryKey: ['tenant-quotas', profile?.companyId],
    enabled: Boolean(profile && tab === 'quotas'),
    queryFn: async () =>
      (await apiRequest<{ id: string; quotaType: string; totalPurchased: number; usedAmount: number }[]>('/api/v1/tenant/quotas')).data,
  });

  const handleAddBlacklist = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    await apiRequest('/api/v1/contracts/blacklist', { method: 'POST', body: blkForm });
    setBlkForm({ personName: '', phone: '', idNumber: '', reason: '' });
    setStatusMsg('已将该租客写入企业风控黑名单，后续签署租约将强制拦截');
    await queryClient.invalidateQueries({ queryKey: ['tenant-blacklist'] });
  };

  const handleRemoveBlacklist = async (id: string) => {
    setStatusMsg(null);
    await apiRequest(`/api/v1/contracts/blacklist/${id}`, { method: 'DELETE' });
    setStatusMsg('已从企业黑名单移除');
    await queryClient.invalidateQueries({ queryKey: ['tenant-blacklist'] });
  };

  const handleRestoreHousing = async (housingId: string) => {
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      await apiRequest(`/api/v1/recycle-bin/housings/${housingId}/restore`, { method: 'POST' });
      setStatusMsg('房源及下属房间已从回收站恢复并重新启用');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['recycle-housings'] }),
        queryClient.invalidateQueries({ queryKey: ['recycle-rooms'] }),
        queryClient.invalidateQueries({ queryKey: ['rooms'] }),
      ]);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleRestoreRoom = async (roomId: string) => {
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      await apiRequest(`/api/v1/recycle-bin/rooms/${roomId}/restore`, { method: 'POST' });
      setStatusMsg('房间已从回收站恢复并重新占用 1 间房源配额');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['recycle-rooms'] }),
        queryClient.invalidateQueries({ queryKey: ['rooms'] }),
      ]);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleConfirmPurge = async () => {
    if (!purgeTarget) return;
    setPurging(true);
    setPurgeError(null);
    try {
      const endpoint =
        purgeTarget.kind === 'housing'
          ? `/api/v1/recycle-bin/housings/${purgeTarget.id}`
          : `/api/v1/recycle-bin/rooms/${purgeTarget.id}`;
      await apiRequest(endpoint, { method: 'DELETE' });
      setStatusMsg(`已从回收站彻底删除：${purgeTarget.label}`);
      setPurgeTarget(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['recycle-housings'] }),
        queryClient.invalidateQueries({ queryKey: ['recycle-rooms'] }),
        queryClient.invalidateQueries({ queryKey: ['rooms'] }),
      ]);
    } catch (err) {
      setPurgeError((err as Error).message);
    } finally {
      setPurging(false);
    }
  };

  const handleAddCaChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    const subjId = caForm.legalSubjectId || legalSubjects?.[0]?.id;
    if (!subjId) return;
    await apiRequest('/api/v1/contract-channels', {
      method: 'POST',
      body: { ...caForm, legalSubjectId: subjId, applicableStoreIds: [], noCaSignEnabled: false },
    });
    setCaForm({ legalSubjectId: '', providerCode: 'HUIQIANYUE', externalAccountId: '' });
    setStatusMsg('已新增电子签章通道授权配置');
    await queryClient.invalidateQueries({ queryKey: ['ca-channels'] });
  };

  const switchTab = (next: SettingsTab) => {
    setStatusMsg(null);
    setTab(next);
    router.replace(`/settings?tab=${next}`);
  };

  const handleSaveRuleOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setStatusMsg(null);
    const scopeId = ruleScopeType === 'COMPANY' ? profile.companyId : profile.storeId;
    const body =
      ruleDomain === 'RENTAL_DEFAULT'
        ? {
            ruleDomain: 'RENTAL_DEFAULT',
            businessType: 'WHOLE',
            ruleKey: 'rental_defaults:WHOLE',
            rulePayload: {
              tenantsAdvanceDays: Number(ruleAdvanceDays),
              burnHouseWarnDays: Number(ruleBurnDays),
            },
          }
        : ruleDomain === 'FINANCE_POLICY'
          ? {
              ruleDomain: 'FINANCE_POLICY',
              businessType: null,
              ruleKey: 'finance_controls',
              rulePayload: {
                ...ruleToggleMap,
                noUpdateMoney: Boolean(ruleToggleMap.forbidModifyReceivable),
                directDeleteFinance: !Boolean(ruleToggleMap.forbidDirectDeleteFlow),
              },
            }
          : {
              ruleDomain: 'AUDIT_GATE',
              businessType: null,
              ruleKey: 'contract_gates',
              rulePayload: ruleToggleMap,
            };
    await apiRequest(`/api/v1/rules/${ruleScopeType}/${scopeId}`, {
      method: 'PUT',
      body,
    });
    setStatusMsg(`已在 ${SCOPE_TIER_LABELS[ruleScopeType]} 保存「${RULE_DOMAIN_LABELS[ruleDomain]}」配置`);
    await queryClient.invalidateQueries({ queryKey: ['rules-effective'] });
  };

  const handleResignTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resignTarget) return;
    const succ = successorId || members?.find((m) => m.id !== resignTarget.id && m.employmentStatus === 'ACTIVE')?.id;
    if (!succ) return;
    const res = await apiRequest<{ transferredRooms: number; transferredContracts: number }>(
      `/api/v1/org/members/${resignTarget.id}/resign-transfer`,
      {
        method: 'POST',
        body: {
          successorMemberId: succ,
          leaveDate: new Date().toISOString().slice(0, 10),
          leaveReason: '岗位离职交接',
        },
      },
    );
    setResignTarget(null);
    setStatusMsg(`已完成离职资产原子交接：转移房间 ${res.data.transferredRooms} 间，合同 ${res.data.transferredContracts} 份`);
    await queryClient.invalidateQueries({ queryKey: ['org-members'] });
    await queryClient.invalidateQueries({ queryKey: ['org-tree'] });
  };

  const handleOnboardMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    await apiRequest('/api/v1/org/members', {
      method: 'POST',
      body: {
        ...onboardForm,
        storeId: onboardForm.storeId || stores?.[0]?.id || profile?.storeId,
        positionId: onboardForm.positionId || positions?.[0]?.id,
      },
    });
    setOnboardOpen(false);
    setStatusMsg('已完成员工入职登记并加入组织树');
    await queryClient.invalidateQueries({ queryKey: ['org-members'] });
    await queryClient.invalidateQueries({ queryKey: ['org-tree'] });
  };

  const handleAddCustomDict = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDictLabel.trim()) return;
    const code = selectedDictCode || 'house_tag';
    await apiRequest(`/api/v1/dictionaries/${code}/items`, {
      method: 'POST',
      body: {
        itemKey: newDictKey.trim() || `${code}_${Date.now().toString().slice(-5)}`,
        itemLabel: newDictLabel.trim(),
        sortOrder: 50,
      },
    });
    setNewDictKey('');
    setNewDictLabel('');
    setStatusMsg(`已为字典组 ${code} 新增词条`);
    await queryClient.invalidateQueries({ queryKey: ['dict-tree'] });
  };

  const handleToggleDictItem = async (item: { id: string; dictCode: string; isActive: boolean }) => {
    await apiRequest(`/api/v1/dictionaries/${item.dictCode}/items/${item.id}`, {
      method: 'PATCH',
      body: { isActive: !item.isActive },
    });
    setStatusMsg(`已${item.isActive ? '停用' : '启用'}字典项`);
    await queryClient.invalidateQueries({ queryKey: ['dict-tree'] });
  };

  const handleSaveDictEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editDictTarget || !editDictTarget.itemLabel.trim()) return;
    await apiRequest(`/api/v1/dictionaries/${editDictTarget.dictCode}/items/${editDictTarget.id}`, {
      method: 'PATCH',
      body: { itemLabel: editDictTarget.itemLabel.trim() },
    });
    setEditDictTarget(null);
    setStatusMsg('已修改字典展示名称');
    await queryClient.invalidateQueries({ queryKey: ['dict-tree'] });
  };

  const handleCreateStore = async (e: React.FormEvent) => {
    e.preventDefault();
    const cityId = storeForm.cityId || cities?.[0]?.id;
    if (!cityId) return;
    await apiRequest('/api/v1/org/stores', {
      method: 'POST',
      body: { ...storeForm, cityId },
    });
    setStoreModalOpen(false);
    setStoreForm({ cityId: '', storeCode: '', storeName: '', isHeadquarters: false });
    setStatusMsg('已新建门店并挂载至城市组织树');
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['stores'] }),
      queryClient.invalidateQueries({ queryKey: ['org-tree'] }),
    ]);
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const storeId = groupForm.storeId || stores?.[0]?.id;
    if (!storeId) return;
    await apiRequest('/api/v1/org/groups', {
      method: 'POST',
      body: { storeId, groupName: groupForm.groupName },
    });
    setGroupModalOpen(false);
    setGroupForm({ storeId: '', groupName: '' });
    setStatusMsg('已新建门店作业分组');
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['org-groups'] }),
      queryClient.invalidateQueries({ queryKey: ['org-tree'] }),
    ]);
  };

  const handleCreateCommunity = async (e: React.FormEvent) => {
    e.preventDefault();
    const cityId = communityForm.cityId || cities?.[0]?.id;
    if (!cityId) return;
    await apiRequest('/api/v1/properties/communities', {
      method: 'POST',
      body: { ...communityForm, cityId, areaName: communityForm.areaName || null },
    });
    setCommunityModalOpen(false);
    setCommunityForm({ cityId: '', areaName: '', communityName: '', address: '' });
    setStatusMsg('已录入标准小区档案，可在录房时直接下拉选用');
    await queryClient.invalidateQueries({ queryKey: ['communities'] });
  };

  const handleAssignMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memberAssignTarget) return;
    await apiRequest(`/api/v1/org/members/${memberAssignTarget.id}`, {
      method: 'PATCH',
      body: {
        storeId: memberAssignForm.storeId,
        groupId: memberAssignForm.groupId || null,
        positionId: memberAssignForm.positionId,
        employmentStatus: memberAssignForm.employmentStatus,
      },
    });
    setMemberAssignTarget(null);
    setStatusMsg('已完成员工调店调岗及在职状态更新');
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['org-members'] }),
      queryClient.invalidateQueries({ queryKey: ['org-tree'] }),
    ]);
  };

  const handleToggleSmsTemplate = async (t: SmsTemplateItem) => {
    await apiRequest(`/api/v1/settings/sms-templates/${t.templateCode}`, {
      method: 'PUT',
      body: {
        modelName: t.modelName,
        moduleName: t.moduleName,
        triggerMode: t.triggerMode,
        content: t.content,
        isEnabled: !t.isEnabled,
      },
    });
    setStatusMsg(`短信模板「${t.modelName}」已${t.isEnabled ? '停用' : '启用'}`);
    await queryClient.invalidateQueries({ queryKey: ['sms-templates'] });
  };

  const handleSaveSmsTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!smsEditTarget) return;
    await apiRequest(`/api/v1/settings/sms-templates/${smsEditTarget.templateCode}`, {
      method: 'PUT',
      body: {
        modelName: smsEditTarget.modelName,
        moduleName: smsEditTarget.moduleName,
        triggerMode: smsEditTarget.triggerMode,
        content: smsEditTarget.content,
        isEnabled: smsEditTarget.isEnabled,
      },
    });
    setSmsEditTarget(null);
    setStatusMsg('已保存短信模板文案与触发配置');
    await queryClient.invalidateQueries({ queryKey: ['sms-templates'] });
  };

  const handleSimulateSms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!smsSimTarget) return;
    const res = await apiRequest<{ renderedContent: string; recipientMasked: string }>(
      '/api/v1/settings/sms-templates/simulate',
      {
        method: 'POST',
        body: {
          templateCode: smsSimTarget.templateCode,
          recipientPhone: smsSimPhone,
          variables: {
            tenantName: smsSimTenantName,
            address: smsSimAddress,
            billTerm: '2026-12期',
            amount: '2600.00',
            password: '****',
          },
        },
      },
    );
    setSmsSimTarget(null);
    setStatusMsg(`已模拟发送至 ${res.data.recipientMasked}：${res.data.renderedContent}`);
    await queryClient.invalidateQueries({ queryKey: ['tenant-quotas'] });
  };

  const handleSaveWechatConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      await apiRequest('/api/v1/settings/wechat-config', {
        method: 'PUT',
        body: wechatForm,
      });
      setStatusMsg('已保存微信公众号、小程序与在线缴费规则配置');
      await queryClient.invalidateQueries({ queryKey: ['settings-wechat-config'] });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存微信配置失败');
    }
  };

  return (
    <AppShell>
      <div className="space-y-3">
        <h1 className="sr-only">系统设置</h1>

        <div className="mw-qft-toolbar mw-page-header">
          <div className="flex flex-wrap gap-1 rounded-[10px] border border-[#dce4ec] bg-[#f2f5fb] p-0.5 text-[12px] font-medium">
            {[
              { id: 'stores', label: '店面设置' },
              { id: 'rbac', label: '员工授权' },
              { id: 'dict', label: '字典设置' },
              { id: 'sms', label: '短信设置' },
              { id: 'contract', label: '合同设置' },
              { id: 'payment', label: '支付设置' },
              { id: 'wechat', label: '微信设置' },
              { id: 'rules', label: '业态默认规则' },
              { id: 'blacklist', label: '租客黑名单' },
              { id: 'recycle', label: '房源回收站' },
              { id: 'quotas', label: '账号配额' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => switchTab(t.id as SettingsTab)}
                className={`rounded-[8px] px-2.5 py-1.5 whitespace-nowrap transition ${
                  tab === t.id ? 'bg-white text-[#245ce5] font-semibold shadow-xs' : 'text-[#526077] hover:text-[#191b2e]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'stores' && hasPermission(AUTH_CODES.SYSTEM_ORG_MANAGE) && (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setCommunityModalOpen(true)}
                className="mw-btn-secondary inline-flex h-[34px] items-center gap-1 px-2.5 text-[12px] font-medium"
              >
                <Building2 className="h-3.5 w-3.5" />
                新增小区
              </button>
              <button
                type="button"
                onClick={() => setGroupModalOpen(true)}
                className="mw-btn-secondary inline-flex h-[34px] items-center gap-1 px-2.5 text-[12px] font-medium"
              >
                <Plus className="h-3.5 w-3.5" />
                新建分组
              </button>
              <button
                type="button"
                onClick={() => setStoreModalOpen(true)}
                className="mw-btn-secondary inline-flex h-[34px] items-center gap-1 px-2.5 text-[12px] font-medium"
              >
                <Plus className="h-3.5 w-3.5" />
                新建门店
              </button>
              <button
                type="button"
                onClick={() => setOnboardOpen(true)}
                className="mw-btn-primary inline-flex h-[34px] items-center gap-1 px-3 text-[12px] font-medium"
              >
                <Plus className="h-3.5 w-3.5" />
                新增员工入职
              </button>
            </div>
          )}
        </div>

        {errorMsg && (
          <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] font-medium text-[#a43e42]">
            {errorMsg}
          </div>
        )}
        {statusMsg && (
          <div className="rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] font-medium text-[#216c54]">
            {statusMsg}
          </div>
        )}

        {/* TAB 1: STORES, ORG TREE & RESIGN */}
        {tab === 'stores' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {stores?.map((s) => (
                <div key={s.id} className="mw-card p-4 text-[12px]">
                  <div className="flex items-center justify-between">
                    <span className="text-[14px] font-semibold text-[#191b2e]">{s.storeName}</span>
                    {s.isHeadquarters && (
                      <span className="rounded-full bg-[#e4eeff] px-2 py-0.5 text-[10px] font-medium text-[#185bb1]">总部直营</span>
                    )}
                  </div>
                  <div className="mt-1 text-[#647189]">{s.cityName} · {s.storeCode}</div>
                  <div className="mt-2.5 flex justify-between border-t border-[#f3f6fa] pt-2 text-[#4f5368] tabular-nums">
                    <span>在岗 {s.staffCount} 人</span>
                    <span>管辖 {s.totalRooms} 间 (可租 {s.vacantRooms})</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <OrgArchitectureTree
                nodes={orgTree}
                selectedNode={selectedOrgNode}
                onSelect={setSelectedOrgNode}
                storeMetaById={storeMetaById}
                loading={!orgTree}
              />
              <div className="mw-card p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#eef2f7] pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[15px] font-semibold text-[#191b2e]">企业员工与离职资产一键交接</h3>
                    <span className="rounded-full border border-[#e3eaf3] bg-[#f4f7fb] px-2 py-0.5 text-[11px] font-medium text-[#526077] tabular-nums">
                      {filteredMembers.length} 人
                    </span>
                  </div>
                  {selectedOrgNode && (
                    <div className="flex items-center gap-2">
                      <span className="max-w-[200px] truncate rounded-full border border-[#bfd3ff] bg-[#eef4ff] px-2.5 py-0.5 text-[11px] font-medium text-[#185bb1]">
                        筛选：{selectedOrgNode.label}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedOrgNode(null)}
                        className="text-[11.5px] font-medium text-[#245ce5] hover:underline"
                      >
                        查看全部
                      </button>
                    </div>
                  )}
                </div>

                {filteredMembers.length === 0 ? (
                  <div className="rounded-[12px] border border-dashed border-[#dce4ec] bg-[#fafcff] py-10 text-center text-[12px] text-[#8b8fa3]">
                    <p>{selectedOrgNode ? '当前组织节点下暂无员工' : '暂无员工记录'}</p>
                    {selectedOrgNode && (
                      <button
                        type="button"
                        onClick={() => setSelectedOrgNode(null)}
                        className="mt-2 font-medium text-[#245ce5] hover:underline"
                      >
                        查看全部员工
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredMembers.map((m) => (
                      <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3 text-[12px]">
                        <div>
                          <div className="flex items-center gap-2 font-semibold text-[#191b2e]">
                            <span>
                              {m.displayName} ({m.userNumber})
                            </span>
                            <span
                              className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                                m.employmentStatus === 'ACTIVE'
                                  ? 'border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]'
                                  : 'border-[#e2e8f0] bg-[#f1f5f9] text-[#647189]'
                              }`}
                            >
                              {m.employmentStatus === 'ACTIVE' ? '在职' : m.employmentStatus === 'RESIGNED' ? '已离职' : m.employmentStatus}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[#647189]">
                            {m.storeName}
                            {m.groupName ? ` · ${m.groupName}` : ''} · {m.positionName}
                          </div>
                        </div>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setMemberAssignForm({
                                storeId: m.storeId,
                                groupId: m.groupId || '',
                                positionId: m.positionId,
                                employmentStatus: (m.employmentStatus as typeof memberAssignForm.employmentStatus) || 'ACTIVE',
                              });
                              setMemberAssignTarget(m);
                            }}
                            className="mw-btn-secondary inline-flex items-center gap-1 whitespace-nowrap px-2.5 py-1 text-[11px]"
                          >
                            <UserCog className="h-3 w-3 text-[#245ce5]" />
                            调岗调店
                          </button>
                          {m.employmentStatus === 'ACTIVE' && m.id !== profile?.memberId && (
                            <button
                              type="button"
                              onClick={() => setResignTarget(m)}
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-1 text-[11px] text-[#a43e42]"
                            >
                              <UserMinus className="h-3 w-3" />
                              离职交接
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: RBAC FULL 3-LAYER POLICY CENTER */}
        {tab === 'rbac' && <RbacCenter />}

        {/* TAB 3: 3-TIER RULE INHERITANCE */}
        {tab === 'rules' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="mw-card space-y-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold text-[#191b2e]">生效规则解析链 (单间 &gt; 小区 &gt; 门店 &gt; 公司)</h3>
                <div className="flex gap-2">
                  <MwSelect
                    aria-label="规则域筛选"
                    size="sm"
                    value={ruleDomain}
                    onChange={(e) => setRuleDomain(e.target.value as typeof ruleDomain)}
                    className="min-w-[144px]"
                  >
                    {(['RENTAL_DEFAULT', 'AUDIT_GATE', 'FINANCE_POLICY'] as const).map((d) => (
                      <option key={d} value={d}>
                        {RULE_DOMAIN_LABELS[d]}
                      </option>
                    ))}
                  </MwSelect>
                  <MwSelect
                    aria-label="生效层级"
                    size="sm"
                    value={ruleScopeType}
                    onChange={(e) => setRuleScopeType(e.target.value as 'COMPANY' | 'STORE')}
                    className="min-w-[144px]"
                  >
                    <option value="COMPANY">仅公司基准层</option>
                    <option value="STORE">当前门店生效值</option>
                  </MwSelect>
                </div>
              </div>

              {effectiveRules?.map((r) => (
                <div key={r.ruleKey} className="space-y-2 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-4 text-[12px]">
                  <div className="flex items-center justify-between font-semibold">
                    <span className="font-mono text-[#191b2e]">{r.ruleKey}</span>
                    <span className="rounded-full border border-[#bfd6ff] bg-[#e4eeff] px-2.5 py-0.5 text-[11px] text-[#185bb1]">
                      最终来源: {SCOPE_TIER_LABELS[r.sourceScope] || r.sourceScope}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {Object.entries(r.effectiveValue).map(([k, v]) => (
                      <div key={k} className="flex items-center justify-between rounded bg-white px-2.5 py-1 border border-[#dce4ec]/60">
                        <span className="text-[#526077]">{k}</span>
                        <span className="font-mono font-medium text-[#191b2e]">
                          {String(v)}{' '}
                          <span className="text-[10px] text-[#8b8fa3]">
                            ({SCOPE_TIER_LABELS[r.keySources[k]] || r.keySources[k]})
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <form onSubmit={(e) => void handleSaveRuleOverride(e)} className="mw-card space-y-4 p-5">
              <h3 className="text-[15px] font-semibold text-[#191b2e]">
                写入 {SCOPE_TIER_LABELS[ruleScopeType]} 「{RULE_DOMAIN_LABELS[ruleDomain]}」覆写
              </h3>
              {ruleDomain === 'RENTAL_DEFAULT' && (
                <>
                  <div>
                    <label className="text-[12px] font-medium text-[#526077]">租客催租提前天数 (whole)</label>
                    <input value={ruleAdvanceDays} onChange={(e) => setRuleAdvanceDays(e.target.value)} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[13px]" />
                  </div>
                  <div>
                    <label className="text-[12px] font-medium text-[#526077]">空置烧房预警天数 (whole)</label>
                    <input value={ruleBurnDays} onChange={(e) => setRuleBurnDays(e.target.value)} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[13px]" />
                  </div>
                </>
              )}
              {ruleDomain === 'FINANCE_POLICY' && (
                <div className="space-y-2 rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3.5">
                  <div className="text-[11px] font-semibold text-[#647189]">财务强控策略 (finance_controls)</div>
                  {FINANCE_POLICY_ITEMS.map((item) => (
                    <label key={item.key} className="flex items-center gap-2 text-[12px] text-[#293746]">
                      <input
                        type="checkbox"
                        checked={Boolean(ruleToggleMap[item.key])}
                        onChange={(e) => setRuleToggleMap({ ...ruleToggleMap, [item.key]: e.target.checked })}
                      />
                      {item.label}
                    </label>
                  ))}
                </div>
              )}
              {ruleDomain === 'AUDIT_GATE' && (
                <div className="max-h-72 space-y-2 overflow-y-auto rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3.5">
                  <div className="text-[11px] font-semibold text-[#647189]">12 维业务审批门控开关 (contract_gates)</div>
                  {AUDIT_GATE_ITEMS.map((item) => (
                    <label key={item.key} className="flex items-center gap-2 text-[12px] text-[#293746]">
                      <input
                        type="checkbox"
                        checked={Boolean(ruleToggleMap[item.key])}
                        onChange={(e) => setRuleToggleMap({ ...ruleToggleMap, [item.key]: e.target.checked })}
                      />
                      {item.label}
                    </label>
                  ))}
                </div>
              )}
              <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                写入覆盖配置
              </button>
            </form>
          </div>
        )}

        {/* TAB 4: DICTIONARY TREE (ALL 7 CATEGORIES / 29 CODES) */}
        {tab === 'dict' && (
          <div className="mw-card space-y-4 p-5">
            <form onSubmit={(e) => void handleAddCustomDict(e)} className="flex flex-wrap gap-2">
              <MwSelect
                aria-label="选择字典分类"
                size="md"
                value={selectedDictCode}
                onChange={(e) => setSelectedDictCode(e.target.value)}
                className="min-w-[180px]"
              >
                {allDictCodes.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </MwSelect>
              <input
                placeholder="词条编码 key (可选)"
                value={newDictKey}
                onChange={(e) => setNewDictKey(e.target.value)}
                className="h-[38px] w-40 rounded-[8px] border border-[#dce4ec] px-3 font-mono text-[12px]"
              />
              <input
                placeholder="新增字典展示名称..."
                value={newDictLabel}
                onChange={(e) => setNewDictLabel(e.target.value)}
                className="h-[38px] flex-1 min-w-[180px] rounded-[8px] border border-[#dce4ec] px-3 text-[13px]"
              />
              <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                新增字典项
              </button>
            </form>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {dictTree?.map((cat) => (
                <div key={cat.categoryCode} className="rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-4">
                  <div className="text-[14px] font-semibold text-[#191b2e]">{cat.categoryName}</div>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {cat.items.map((it) => (
                      <div
                        key={it.id}
                        title={`${it.dictCode} (${it.itemKey})`}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] ${
                          it.isActive ? 'border-[#dce4ec] bg-white text-[#4f5368]' : 'border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42] line-through'
                        }`}
                      >
                        <button type="button" onClick={() => void handleToggleDictItem(it)} className="hover:text-[#245ce5]">
                          {it.itemLabel}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditDictTarget({ id: it.id, dictCode: it.dictCode, itemLabel: it.itemLabel })}
                          className="text-[#8b8fa3] hover:text-[#245ce5]"
                        >
                          <Edit3 className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB: SMS TEMPLATE CENTER */}
        {tab === 'sms' && (
          <div className="mw-card space-y-4 p-5">
            <div>
              <h2 className="text-[15px] font-semibold text-[#191b2e]">业务短信模板与测试发送</h2>
              <p className="mt-0.5 text-[12px] text-[#647189]">
                控制电子签约邀请、欠费催收、电表余额预警与门锁密码下发的短信开关与文案（模拟发送会真实扣减短信账号配额）
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {smsTemplates?.map((tpl) => (
                <div key={tpl.templateCode} className="flex flex-col justify-between space-y-3 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-4 text-[12px]">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-semibold text-[#191b2e]">
                        <MessageSquare className="h-3.5 w-3.5 text-[#245ce5]" />
                        {tpl.modelName}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleToggleSmsTemplate(tpl)}
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-medium ${
                          tpl.isEnabled ? 'bg-[#edf8f2] text-[#216c54]' : 'bg-[#f3f6fa] text-[#8b8fa3]'
                        }`}
                      >
                        {tpl.isEnabled ? '已启用 (点击停用)' : '已停用 (点击启用)'}
                      </button>
                    </div>
                    <div className="font-mono text-[11px] text-[#647189]">
                      {tpl.templateCode} · {tpl.moduleName} ·{' '}
                      {tpl.triggerMode === 'AUTO_EVENT' ? '事件自动触发' : tpl.triggerMode === 'MANUAL_BATCH' ? '手工批量群发' : '定时巡检'}
                    </div>
                    <div className="rounded-[8px] border border-[#dce4ec] bg-white p-2.5 text-[12px] leading-relaxed text-[#293746]">
                      {tpl.content}
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setSmsEditTarget(tpl)}
                      className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px]"
                    >
                      <Edit3 className="h-3 w-3" />
                      编辑模板
                    </button>
                    <button
                      type="button"
                      onClick={() => setSmsSimTarget(tpl)}
                      className="mw-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium"
                    >
                      <Send className="h-3 w-3" />
                      模拟发送测试
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 5: QUOTA LEDGER */}
        {tab === 'quotas' && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {quotas?.map((q) => {
              const pct = q.totalPurchased > 0 ? Math.min(100, Math.round((q.usedAmount / q.totalPurchased) * 100)) : 0;
              return (
                <div key={q.id} className="mw-card space-y-2.5 p-4">
                  <div className="flex justify-between text-[12px] font-semibold text-[#191b2e]">
                    <span>{QUOTA_LABELS[q.quotaType] || q.quotaType}</span>
                    <span className="font-mono tabular-nums text-[#245ce5]">
                      {q.usedAmount} / {q.totalPurchased}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#e4eeff]">
                    <div className="h-full rounded-full bg-[#245ce5]" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* TAB 6: CONTRACT CA CHANNELS & LEGAL SUBJECTS */}
        {tab === 'contract' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="mw-card p-5">
              <h3 className="mb-3 text-[15px] font-semibold text-[#191b2e]">企业签约法人主体</h3>
              <div className="space-y-2">
                {legalSubjects?.map((ls) => (
                  <div key={ls.id} className="rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3 text-[12px]">
                    <div className="font-semibold text-[#191b2e]">{ls.subjectName}</div>
                    <div className="mt-0.5 text-[#647189]">法人：{ls.legalPersonName || '待完善'}</div>
                  </div>
                ))}
              </div>
              <form onSubmit={(e) => void handleAddCaChannel(e)} className="mt-4 space-y-2.5 rounded-[10px] border border-[#dce4ec] p-3.5 text-[12px]">
                <div className="font-semibold text-[#191b2e]">新增 CA 电子签章通道</div>
                <MwSelect
                  size="md"
                  value={caForm.providerCode}
                  onChange={(e) => setCaForm({ ...caForm, providerCode: e.target.value as typeof caForm.providerCode })}
                  className="w-full"
                >
                  <option value="HUIQIANYUE">慧签约 (HUIQIANYUE)</option>
                  <option value="BESTSIGN">上上签 (BESTSIGN)</option>
                  <option value="INTERNAL_SEAL">内部电子签章</option>
                </MwSelect>
                <input placeholder="通道企业 AccountId" value={caForm.externalAccountId} onChange={(e) => setCaForm({ ...caForm, externalAccountId: e.target.value })} className="h-[36px] w-full rounded border border-[#dce4ec] px-2.5" />
                <button type="submit" className="mw-btn-primary px-3.5 py-1.5 text-[12px]">新增绑定通道</button>
              </form>
            </div>
            <div className="mw-card p-5">
              <h3 className="mb-3 text-[15px] font-semibold text-[#191b2e]">已授权电子签通道矩阵</h3>
              <div className="space-y-2.5">
                {caChannels?.map((ch) => (
                  <div key={ch.id} className="flex items-center justify-between rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3 text-[12px]">
                    <div>
                      <div className="font-semibold text-[#191b2e]">{ch.providerCode} · {ch.legalSubject?.subjectName}</div>
                      <div className="font-mono text-[11px] text-[#647189]">账号：{ch.externalAccountId || '默认通道'}</div>
                    </div>
                    <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${ch.isActive ? 'bg-[#edf8f2] text-[#216c54]' : 'bg-[#f3f6fa] text-[#8b8fa3]'}`}>
                      {ch.isActive ? '已认证启用' : '备用停用'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB 7: PAYMENT & MERCHANT WALLETS */}
        {tab === 'payment' && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {walletsList?.map((w) => (
              <div key={w.id} className="mw-card p-5 text-[13px]">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#191b2e]">{w.walletName}</span>
                  <span className="rounded-full bg-[#e4eeff] px-2.5 py-0.5 text-[11px] font-medium text-[#185bb1]">
                    {w.isLedgerEnabled ? '多主体分账已启用' : '直连收银台'}
                  </span>
                </div>
                <div className="mt-1 font-mono text-[11px] text-[#647189]">
                  母商户：{w.motherMerchantNo || '未配置'} · 子商户：{w.sonMerchantNo || '未配置'}
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3 text-[12px]">
                  <div>
                    <div className="text-[#8b8fa3]">总余额</div>
                    <div className="font-mono font-semibold text-[#191b2e]">
                      ¥{(Number(w.ableBalance || 0) + Number(w.freezeBalance || 0)).toFixed(2)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#8b8fa3]">可用余额</div>
                    <div className="font-mono font-semibold text-[#216c54]">¥{w.ableBalance ?? '0.00'}</div>
                  </div>
                  <div>
                    <div className="text-[#8b8fa3]">冻结余额</div>
                    <div className="font-mono font-semibold text-[#9a5b10]">¥{w.freezeBalance ?? '0.00'}</div>
                  </div>
                </div>
                <div className="mt-2 font-mono text-[11px] text-[#647189]">
                  在途可用：¥{w.settlingAbleBalance ?? '0.00'} · 在途冻结：¥{w.settlingFreezeBalance ?? '0.00'}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* TAB: WECHAT PORTAL & MINI-PROGRAM CONFIG */}
        {tab === 'wechat' && (
          <form onSubmit={(e) => void handleSaveWechatConfig(e)} className="mw-card max-w-3xl space-y-4 p-6 text-[13px]">
            <div>
              <h2 className="text-[16px] font-semibold text-[#191b2e]">微信公众号、小程序与在线缴费配置</h2>
              <p className="mt-1 text-[12px] text-[#647189]">
                统一配置租客端自助服务、房东反馈入口、在线缴租顺序及房态微信自动发房开关
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#526077]">微信公众号名称</label>
                <input
                  required
                  value={wechatForm.officialAccountName}
                  onChange={(e) => setWechatForm({ ...wechatForm, officialAccountName: e.target.value })}
                  placeholder="如：明擎示例智慧公寓"
                  className="h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[12px]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#526077]">微信小程序 AppID</label>
                <input
                  value={wechatForm.miniProgramAppId}
                  onChange={(e) => setWechatForm({ ...wechatForm, miniProgramAppId: e.target.value })}
                  placeholder="wx..."
                  className="h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-3 font-mono text-[12px]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#526077]">微信在线缴租清账顺序</label>
                <MwSelect
                  size="md"
                  value={wechatForm.onlinePayOrder}
                  onChange={(e) =>
                    setWechatForm({
                      ...wechatForm,
                      onlinePayOrder: e.target.value as typeof wechatForm.onlinePayOrder,
                    })
                  }
                  className="w-full"
                >
                  <option value="RENT_FIRST_THEN_UTILITY">优先缴租/押金后再缴水电费</option>
                  <option value="UTILITY_FIRST_THEN_RENT">优先结清水电费后再缴房租</option>
                  <option value="ANY_ORDER">允许租客自由勾选账单合并支付</option>
                </MwSelect>
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#526077]">在线缴费页横幅公告</label>
                <input
                  value={wechatForm.paymentBannerNotice}
                  onChange={(e) => setWechatForm({ ...wechatForm, paymentBannerNotice: e.target.value })}
                  placeholder="如：在线交租免手续费，预付费电表实时自动合闸"
                  className="h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[12px]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-4 text-[12px] md:grid-cols-2">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={wechatForm.tenantPortalEnabled}
                  onChange={(e) => setWechatForm({ ...wechatForm, tenantPortalEnabled: e.target.checked })}
                />
                启用微信租客服务号 / 小程序端口
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={wechatForm.landlordPortalEnabled}
                  onChange={(e) => setWechatForm({ ...wechatForm, landlordPortalEnabled: e.target.checked })}
                />
                启用微信房东账单查收与对账入口
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={wechatForm.realNameLoginRequired}
                  onChange={(e) => setWechatForm({ ...wechatForm, realNameLoginRequired: e.target.checked })}
                />
                微信号绑定强制校验租约实名手机号
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={wechatForm.allowSelfCheckout}
                  onChange={(e) => setWechatForm({ ...wechatForm, allowSelfCheckout: e.target.checked })}
                />
                允许租客端自助提交退房与转租申请
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={wechatForm.allowSelfRepair}
                  onChange={(e) => setWechatForm({ ...wechatForm, allowSelfRepair: e.target.checked })}
                />
                允许租客端自助提交报修与授权进门
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={wechatForm.allowLandlordFeedback}
                  onChange={(e) => setWechatForm({ ...wechatForm, allowLandlordFeedback: e.target.checked })}
                />
                开启房东意见反馈直通工单台账
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={wechatForm.autoPublishToWechat}
                  onChange={(e) => setWechatForm({ ...wechatForm, autoPublishToWechat: e.target.checked })}
                />
                空置房源自动同步上架微信找房页
              </label>
            </div>

            <div className="flex justify-end">
              <button type="submit" className="mw-btn-primary px-5 py-2 text-[12px] font-medium">
                保存微信平台设置
              </button>
            </div>
          </form>
        )}

        {/* TAB 8: TENANT BLACKLIST */}
        {tab === 'blacklist' && (
          <div className="space-y-4">
            <form onSubmit={(e) => void handleAddBlacklist(e)} className="mw-card grid grid-cols-1 gap-3 p-4 md:grid-cols-5">
              <input required placeholder="人员姓名" value={blkForm.personName} onChange={(e) => setBlkForm({ ...blkForm, personName: e.target.value })} className="h-[36px] rounded-[8px] border border-[#dce4ec] px-2.5 text-[12px]" />
              <input required placeholder="手机号 (精确盲索引拦截)" value={blkForm.phone} onChange={(e) => setBlkForm({ ...blkForm, phone: e.target.value })} className="h-[36px] rounded-[8px] border border-[#dce4ec] px-2.5 text-[12px]" />
              <input placeholder="身份证号(选填)" value={blkForm.idNumber} onChange={(e) => setBlkForm({ ...blkForm, idNumber: e.target.value })} className="h-[36px] rounded-[8px] border border-[#dce4ec] px-2.5 text-[12px]" />
              <input required placeholder="拉黑原因" value={blkForm.reason} onChange={(e) => setBlkForm({ ...blkForm, reason: e.target.value })} className="h-[36px] rounded-[8px] border border-[#dce4ec] px-2.5 text-[12px]" />
              <button type="submit" className="mw-btn-primary inline-flex h-[36px] items-center justify-center gap-1 px-3 text-[12px] font-medium">
                <ShieldAlert className="h-3.5 w-3.5" />
                加入黑名单
              </button>
            </form>
            <div className="mw-card overflow-x-auto">
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                  <tr>
                    <th className="px-3 py-2.5">姓名</th>
                    <th className="px-3 py-2.5">手机号 (脱敏)</th>
                    <th className="px-3 py-2.5">风控原因</th>
                    <th className="px-3 py-2.5">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f3f6fa]">
                  {(blacklistRows || []).map((b) => (
                    <tr key={b.id} className="hover:bg-[#f8fbff]">
                      <td className="whitespace-nowrap px-3 py-2.5 font-medium text-[#191b2e]">{b.personName}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[#4f5368]">{b.phoneMasked}</td>
                      <td className="px-3 py-2.5 text-[#a43e42]">{b.reason}</td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <button type="button" onClick={() => void handleRemoveBlacklist(b.id)} className="inline-flex items-center gap-1 text-[#647189] hover:text-[#a43e42]">
                          <Trash2 className="h-3.5 w-3.5" />
                          移出黑名单
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 9: RECYCLE BIN HOUSINGS & ROOMS */}
        {tab === 'recycle' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex gap-1 rounded-[10px] border border-[#dce4ec] bg-[#f2f5fb] p-0.5 text-[12px] font-medium">
                <button
                  type="button"
                  onClick={() => setRecycleSubTab('housings')}
                  className={`rounded-[8px] px-3 py-1.5 transition ${
                    recycleSubTab === 'housings' ? 'bg-white font-semibold text-[#245ce5] shadow-xs' : 'text-[#526077]'
                  }`}
                >
                  已删房源 ({recycleHousings?.length ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => setRecycleSubTab('rooms')}
                  className={`rounded-[8px] px-3 py-1.5 transition ${
                    recycleSubTab === 'rooms' ? 'bg-white font-semibold text-[#245ce5] shadow-xs' : 'text-[#526077]'
                  }`}
                >
                  已删房间 ({recycleRooms?.length ?? 0})
                </button>
              </div>
              <span className="text-[11.5px] text-[#647189]">
                存在历史合同/账单/工单关联的记录受审计保护，仅支持「一键恢复」不可彻底删除
              </span>
            </div>

            {recycleSubTab === 'housings' && (
              <div className="mw-card overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                    <tr>
                      <th className="px-3 py-2.5">房源编号</th>
                      <th className="px-3 py-2.5">门店 / 小区门牌</th>
                      <th className="px-3 py-2.5">间数 / 底价</th>
                      <th className="px-3 py-2.5">移入时间</th>
                      <th className="px-3 py-2.5">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#f3f6fa]">
                    {(!recycleHousings || recycleHousings.length === 0) && (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-[#8b8fa3]">
                          回收站暂无已移除整套房源
                        </td>
                      </tr>
                    )}
                    {recycleHousings?.map((h) => (
                      <tr key={h.id} className="hover:bg-[#f8fbff]">
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono font-semibold text-[#191b2e]">{h.houseCode}</td>
                        <td className="px-3 py-2.5 text-[#4f5368]">{h.storeName} · {h.communityName} {h.doorNumber}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono">{h.roomCount} 间 · ¥{h.ownerFloorPrice || '0.00'}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-[#8b8fa3]">{h.deletedAt ? new Date(h.deletedAt).toLocaleString('zh-CN') : '—'}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          <div className="flex flex-nowrap gap-1.5">
                            <button type="button" onClick={() => void handleRestoreHousing(h.id)} className="mw-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-[11px]">
                              <RotateCcw className="h-3 w-3" />
                              一键恢复
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setPurgeError(null);
                                setPurgeTarget({
                                  kind: 'housing',
                                  id: h.id,
                                  label: `${h.houseCode} (${h.communityName} ${h.doorNumber})`,
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-1 text-[11px] text-[#a43e42] hover:bg-[#feeceb]"
                            >
                              <Trash2 className="h-3 w-3" />
                              彻底删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {recycleSubTab === 'rooms' && (
              <div className="mw-card overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                    <tr>
                      <th className="px-3 py-2.5">房源编号 / 室号</th>
                      <th className="px-3 py-2.5">门店 / 小区门牌</th>
                      <th className="px-3 py-2.5">挂牌月租</th>
                      <th className="px-3 py-2.5">移入时间</th>
                      <th className="px-3 py-2.5">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#f3f6fa]">
                    {(!recycleRooms || recycleRooms.length === 0) && (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-[#8b8fa3]">
                          回收站暂无已移除单间
                        </td>
                      </tr>
                    )}
                    {recycleRooms?.map((r) => (
                      <tr key={r.id} className="hover:bg-[#f8fbff]">
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono font-semibold text-[#191b2e]">
                          {r.houseCode} · {r.roomNumber}
                        </td>
                        <td className="px-3 py-2.5 text-[#4f5368]">
                          {r.storeName} · {r.communityName} {r.doorNumber}
                          {r.housingDeleted && <span className="ml-1.5 rounded bg-[#fff6f5] px-1.5 py-0.5 text-[10px] text-[#a43e42]">所属整套亦在回收站</span>}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono">¥{r.pricingAmount}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-[#8b8fa3]">{r.deletedAt ? new Date(r.deletedAt).toLocaleString('zh-CN') : '—'}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          <div className="flex flex-nowrap gap-1.5">
                            <button type="button" onClick={() => void handleRestoreRoom(r.id)} className="mw-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-[11px]">
                              <RotateCcw className="h-3 w-3" />
                              一键恢复
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setPurgeError(null);
                                setPurgeTarget({
                                  kind: 'room',
                                  id: r.id,
                                  label: `${r.houseCode} · ${r.roomNumber}`,
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-1 text-[11px] text-[#a43e42] hover:bg-[#feeceb]"
                            >
                              <Trash2 className="h-3 w-3" />
                              彻底删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Resign Transfer Modal */}
        {resignTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleResignTransfer(e)} className="w-full max-w-md space-y-4 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">离职资产原子交接 — {resignTarget.displayName}</h3>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">选择接任员工</label>
                <MwSelect
                  size="md"
                  value={successorId || members?.find((m) => m.id !== resignTarget.id)?.id || ''}
                  onChange={(e) => setSuccessorId(e.target.value)}
                  className="mt-1 w-full"
                >
                  {members
                    ?.filter((m) => m.id !== resignTarget.id && m.employmentStatus === 'ACTIVE')
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName} ({m.storeName})
                      </option>
                    ))}
                </MwSelect>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setResignTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                  取消
                </button>
                <button type="submit" className="rounded-[8px] bg-[#a43e42] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#8d3337]">
                  确认转移并停用账号
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Onboard Member Modal */}
        {onboardOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleOnboardMember(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">新增员工入职登记</h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] text-[#526077]">员工姓名</label>
                  <input required value={onboardForm.realName} onChange={(e) => setOnboardForm({ ...onboardForm, realName: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] text-[#526077]">工号</label>
                  <input required value={onboardForm.userNumber} onChange={(e) => setOnboardForm({ ...onboardForm, userNumber: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">手机号</label>
                <input required value={onboardForm.phone} onChange={(e) => setOnboardForm({ ...onboardForm, phone: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] text-[#526077]">归属门店</label>
                  <MwSelect
                    size="md"
                    value={onboardForm.storeId || stores?.[0]?.id || ''}
                    onChange={(e) => setOnboardForm({ ...onboardForm, storeId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    {stores?.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.storeName}
                      </option>
                    ))}
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[12px] text-[#526077]">职位角色</label>
                  <MwSelect
                    size="md"
                    value={onboardForm.positionId || positions?.[0]?.id || ''}
                    onChange={(e) => setOnboardForm({ ...onboardForm, positionId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    {positions?.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.roleName}
                      </option>
                    ))}
                  </MwSelect>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setOnboardOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                  取消
                </button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                  确认入职
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Create Store Modal */}
        {storeModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleCreateStore(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">新建门店组织节点</h3>
              <div>
                <label className="text-[12px] text-[#526077]">归属运营城市</label>
                <MwSelect
                  size="md"
                  value={storeForm.cityId || cities?.[0]?.id || ''}
                  onChange={(e) => setStoreForm({ ...storeForm, cityId: e.target.value })}
                  className="mt-1 w-full"
                >
                  {cities?.map((c) => (
                    <option key={c.id} value={c.id}>{c.cityName} ({c.cityCode})</option>
                  ))}
                </MwSelect>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] text-[#526077]">门店编码</label>
                  <input required placeholder="如：PD-STORE-02" value={storeForm.storeCode} onChange={(e) => setStoreForm({ ...storeForm, storeCode: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] text-[#526077]">门店名称</label>
                  <input required placeholder="如：张江高科店" value={storeForm.storeName} onChange={(e) => setStoreForm({ ...storeForm, storeName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <label className="inline-flex items-center gap-1.5 text-[12px] text-[#4f5368]">
                <input type="checkbox" checked={storeForm.isHeadquarters} onChange={(e) => setStoreForm({ ...storeForm, isHeadquarters: e.target.checked })} />
                设为企业直营总部节点
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setStoreModalOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认新建门店</button>
              </div>
            </form>
          </div>
        )}

        {/* Create Group Modal */}
        {groupModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleCreateGroup(e)} className="w-full max-w-sm space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">新建门店作业分组</h3>
              <div>
                <label className="text-[12px] text-[#526077]">归属门店</label>
                <MwSelect
                  size="md"
                  value={groupForm.storeId || stores?.[0]?.id || ''}
                  onChange={(e) => setGroupForm({ ...groupForm, storeId: e.target.value })}
                  className="mt-1 w-full"
                >
                  {stores?.map((s) => (
                    <option key={s.id} value={s.id}>{s.storeName}</option>
                  ))}
                </MwSelect>
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">分组名称</label>
                <input required placeholder="如：陆家嘴管家二组" value={groupForm.groupName} onChange={(e) => setGroupForm({ ...groupForm, groupName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setGroupModalOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认新建分组</button>
              </div>
            </form>
          </div>
        )}

        {/* Create Community Modal */}
        {communityModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleCreateCommunity(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">录入标准物业小区</h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] text-[#526077]">所在城市</label>
                  <MwSelect
                    size="md"
                    value={communityForm.cityId || cities?.[0]?.id || ''}
                    onChange={(e) => setCommunityForm({ ...communityForm, cityId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    {cities?.map((c) => (
                      <option key={c.id} value={c.id}>{c.cityName}</option>
                    ))}
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[12px] text-[#526077]">行政区/商圈</label>
                  <input placeholder="如：浦东新区" value={communityForm.areaName} onChange={(e) => setCommunityForm({ ...communityForm, areaName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">小区名称</label>
                <input required placeholder="如：陆家嘴壹号院" value={communityForm.communityName} onChange={(e) => setCommunityForm({ ...communityForm, communityName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">详细街道门牌地址</label>
                <input required placeholder="如：银城中路88号" value={communityForm.address} onChange={(e) => setCommunityForm({ ...communityForm, address: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setCommunityModalOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">保存小区档案</button>
              </div>
            </form>
          </div>
        )}

        {/* Member Assign / Transfer Modal */}
        {memberAssignTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleAssignMember(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">员工调店调岗 — {memberAssignTarget.displayName}</h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] text-[#526077]">调整门店</label>
                  <MwSelect
                    size="md"
                    value={memberAssignForm.storeId}
                    onChange={(e) => setMemberAssignForm({ ...memberAssignForm, storeId: e.target.value, groupId: '' })}
                    className="mt-1 w-full"
                  >
                    {stores?.map((s) => (
                      <option key={s.id} value={s.id}>{s.storeName}</option>
                    ))}
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[12px] text-[#526077]">作业分组</label>
                  <MwSelect
                    size="md"
                    value={memberAssignForm.groupId}
                    onChange={(e) => setMemberAssignForm({ ...memberAssignForm, groupId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    <option value="">暂不归属分组</option>
                    {groups?.filter((g) => g.storeId === memberAssignForm.storeId).map((g) => (
                      <option key={g.id} value={g.id}>{g.groupName}</option>
                    ))}
                  </MwSelect>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] text-[#526077]">职位角色</label>
                  <MwSelect
                    size="md"
                    value={memberAssignForm.positionId}
                    onChange={(e) => setMemberAssignForm({ ...memberAssignForm, positionId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    {positions?.map((p) => (
                      <option key={p.id} value={p.id}>{p.roleName}</option>
                    ))}
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[12px] text-[#526077]">在职状态</label>
                  <MwSelect
                    size="md"
                    value={memberAssignForm.employmentStatus}
                    onChange={(e) => setMemberAssignForm({ ...memberAssignForm, employmentStatus: e.target.value as typeof memberAssignForm.employmentStatus })}
                    className="mt-1 w-full"
                  >
                    <option value="ACTIVE">在职 (ACTIVE)</option>
                    <option value="PROBATION">试用期 (PROBATION)</option>
                    <option value="TRANSFERRED">调任中 (TRANSFERRED)</option>
                  </MwSelect>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setMemberAssignTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">保存调岗调店</button>
              </div>
            </form>
          </div>
        )}

        {/* Edit Dictionary Item Modal */}
        {editDictTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleSaveDictEdit(e)} className="w-full max-w-sm space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">修改字典展示名 ({editDictTarget.dictCode})</h3>
              <input required value={editDictTarget.itemLabel} onChange={(e) => setEditDictTarget({ ...editDictTarget, itemLabel: e.target.value })} className="h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-3 text-[13px]" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setEditDictTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">保存</button>
              </div>
            </form>
          </div>
        )}

        {/* Edit SMS Template Modal */}
        {smsEditTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleSaveSmsTemplate(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">编辑短信模板 — {smsEditTarget.templateCode}</h3>
              <div>
                <label className="text-[12px] text-[#526077]">模板标题</label>
                <input required value={smsEditTarget.modelName} onChange={(e) => setSmsEditTarget({ ...smsEditTarget, modelName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">触发方式</label>
                <MwSelect
                  size="md"
                  value={smsEditTarget.triggerMode}
                  onChange={(e) => setSmsEditTarget({ ...smsEditTarget, triggerMode: e.target.value as SmsTemplateItem['triggerMode'] })}
                  className="mt-1 w-full"
                >
                  <option value="AUTO_EVENT">事件自动触发</option>
                  <option value="MANUAL_BATCH">手工批量群发</option>
                  <option value="SCHEDULED">定时巡检发送</option>
                </MwSelect>
              </div>
              <div>
                <label className="text-[12px] text-[#526077]">短信正文内容（支持 {`{{companyName}} / {{tenantName}} / {{amount}}`} 变量）</label>
                <textarea rows={4} required value={smsEditTarget.content} onChange={(e) => setSmsEditTarget({ ...smsEditTarget, content: e.target.value })} className="mt-1 w-full rounded-[8px] border border-[#dce4ec] p-2.5 text-[12px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setSmsEditTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">保存模板</button>
              </div>
            </form>
          </div>
        )}

        {/* Simulate SMS Send Modal */}
        {smsSimTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleSimulateSms(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">模拟短信触发发送 — {smsSimTarget.modelName}</h3>
              <div>
                <label className="text-[12px] text-[#526077]">测试接收手机号</label>
                <input required value={smsSimPhone} onChange={(e) => setSmsSimPhone(e.target.value)} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] text-[#526077]">租客变量 {`{{tenantName}}`}</label>
                  <input value={smsSimTenantName} onChange={(e) => setSmsSimTenantName(e.target.value)} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] text-[#526077]">房源变量 {`{{address}}`}</label>
                  <input value={smsSimAddress} onChange={(e) => setSmsSimAddress(e.target.value)} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setSmsSimTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">立即模拟发送并核销 1 条配额</button>
              </div>
            </form>
          </div>
        )}

        <MwConfirmDialog
          open={Boolean(purgeTarget)}
          title="彻底删除确认（不可恢复）"
          description={`确认从回收站永久删除「${purgeTarget?.label || ''}」吗？此操作将物理清除该记录且无法恢复。`}
          confirmText="确认彻底删除"
          loading={purging}
          error={purgeError}
          onConfirm={handleConfirmPurge}
          onCancel={() => setPurgeTarget(null)}
        />
      </div>
    </AppShell>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-[#647189]">正在加载系统配置...</div>}>
      <SettingsContent />
    </Suspense>
  );
}
