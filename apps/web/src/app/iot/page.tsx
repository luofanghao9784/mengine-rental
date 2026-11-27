'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BatteryWarning,
  BellRing,
  Cpu,
  History,
  KeyRound,
  Layers,
  Lock,
  Plus,
  Power,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  Sliders,
  Trash2,
  Unlock,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { AppShell } from '@/components/app-shell';
import { useWorkStores } from '@/lib/work-stores';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import {
  IOT_AUTH_STATUS_LABELS,
  IOT_COMMAND_LABELS,
  IOT_DEVICE_TYPE_LABELS,
  IOT_ENFORCE_TRIGGER_LABELS,
  IOT_METER_EVENT_LABELS,
  IOT_NOTIFY_ROLE_LABELS,
  IOT_PAY_MODEL_LABELS,
} from '@/lib/labels';

type NotifyRoleCode = 'BUTLER' | 'IN_SALESMAN' | 'OUT_SALESMAN';

interface SmartDeviceRow {
  id: string;
  deviceType: string;
  brandNo: string;
  brandName: string;
  gatewayMode?: string;
  deviceSerialNo: string;
  deviceName: string | null;
  storeName: string | null;
  roomLabel: string;
  housingId?: string | null;
  roomId: string | null;
  onlineState: number;
  relayState: number | null;
  batteryPct: number | null;
  lowBatteryFlag: boolean;
  payModel: 'PREPAID' | 'POSTPAID' | null;
  unitPrice: string | null;
  surplusQuantity: string | null;
  unpaidQuantity: string | null;
  autoAuthorizeFlag: boolean;
  abnormalCode: string | null;
  abnormalMessage: string | null;
  abnormalNotifyRoles?: NotifyRoleCode[];
  butlerMemberId?: string | null;
  butlerName: string | null;
  lastSyncedAt?: string | null;
}

interface DeviceSummary {
  total: number;
  onlineTotal: number;
  offlineTotal: number;
  onTotal: number;
  offTotal: number;
  lowBatteryTotal: number;
  prepaidTotal?: number;
  lowSurplusTotal?: number;
  abnormalByType: { lock: number; electricity: number; water: number };
}

interface AbnormalStatsData {
  totalDevices: number;
  totalAbnormal: number;
  offlineCount: number;
  lowBatteryCount: number;
  lowSurplusCount: number;
  abnormalCodeCount: number;
  byDeviceType: Record<string, number>;
  notifyRoleBreakdown: Record<NotifyRoleCode, number>;
}

interface UnifiedDeviceResponse {
  deviceType: string;
  canonicalDeviceType: string;
  summary: DeviceSummary;
  abnormalStats?: AbnormalStatsData;
  items: SmartDeviceRow[];
  pagination: { page: number; pageSize: number; total: number };
}

interface NotifyTargetsData {
  deviceId: string;
  deviceType: string;
  abnormalNotifyRoles: NotifyRoleCode[];
  butlerMemberId: string | null;
  butlerName: string | null;
  inSalesmanMemberId: string | null;
  inSalesmanName: string | null;
  outSalesmanMemberId: string | null;
  outSalesmanName: string | null;
  recipients: Array<{
    role: NotifyRoleCode;
    memberId: string;
    displayName: string;
    phoneMasked: string | null;
  }>;
}

interface LockPasswordRow {
  id: string;
  outPasswordId: string | null;
  holderName: string;
  authMode: number;
  passwordType: number;
  status: string;
  autoFrozen: boolean;
  validStartAt: string;
  validEndAt: string;
}

interface MeterRecordRow {
  id: string;
  deviceId: string;
  roomId: string | null;
  eventType: string;
  quantityDelta: string | null;
  readingAfter: string | null;
  amountYuan: string | null;
  operatorName: string | null;
  remark: string | null;
  createdAt: string;
}

interface UtilityRuleRow {
  id: string;
  utilityType: 'ELECTRICITY_METER' | 'COLD_WATER_METER';
  payModel: 'PREPAID' | 'POSTPAID';
  basePrice: string;
  surchargePrice: string;
  hotWaterPrice: string | null;
  billOverduePowerOff: boolean;
  billOverdueDays: number;
  controlElectricOnWaterDebt: boolean;
  lowPowerProtectionEnabled: boolean;
  protectionStartHour: number;
  protectionEndHour: number;
  abnormalNotifyRoles?: NotifyRoleCode[];
}

const ALL_NOTIFY_ROLES: NotifyRoleCode[] = ['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN'];

function toggleRole(list: NotifyRoleCode[], role: NotifyRoleCode): NotifyRoleCode[] {
  return list.includes(role) ? list.filter((r) => r !== role) : [...list, role];
}

export default function IotPage() {
  const { profile } = useAuth();
  const queryClient = useQueryClient();

  const [deviceTypeTab, setDeviceTypeTab] = useState('SMART_LOCK');
  const [abnormalOnly, setAbnormalOnly] = useState(false);
  const [storeFilter, setStoreFilter] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [relayFilter, setRelayFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [pwdDrawerDev, setPwdDrawerDev] = useState<SmartDeviceRow | null>(null);
  const [recordsDrawerDev, setRecordsDrawerDev] = useState<SmartDeviceRow | null>(null);
  const [notifyPreviewDev, setNotifyPreviewDev] = useState<SmartDeviceRow | null>(null);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [bindModalOpen, setBindModalOpen] = useState(false);
  const [batchBindOpen, setBatchBindOpen] = useState(false);
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [enforceModalOpen, setEnforceModalOpen] = useState(false);

  const [editDev, setEditDev] = useState<SmartDeviceRow | null>(null);
  const [editForm, setEditForm] = useState({
    roomId: '',
    deviceName: '',
    payModel: 'PREPAID' as 'PREPAID' | 'POSTPAID',
    unitPrice: '0.8000',
    unpaidQuantity: '0.0000',
    autoAuthorizeFlag: true,
    abnormalNotifyRoles: ['BUTLER'] as NotifyRoleCode[],
  });

  const [rechargeDev, setRechargeDev] = useState<SmartDeviceRow | null>(null);
  const [rechargeForm, setRechargeForm] = useState({
    amountYuan: '',
    quantityDelta: '',
    generateBill: true,
    remark: '',
  });

  const [unbindTarget, setUnbindTarget] = useState<SmartDeviceRow | null>(null);
  const [unbinding, setUnbinding] = useState(false);

  const [enforceHour, setEnforceHour] = useState('14');
  const [enforceDryRun, setEnforceDryRun] = useState(true);
  const [enforceResult, setEnforceResult] = useState<{
    currentHour: number;
    inProtectionWindow: boolean;
    protectionWindowLabel: string;
    triggeredCount: number;
    executedCount: number;
    skippedCount: number;
    actions: Array<{ deviceSerialNo: string; roomLabel: string; trigger: string; outcome: string; reason: string }>;
  } | null>(null);

  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const [pwdForm, setPwdForm] = useState({ holderName: '', passwordType: 3, passcodePlain: '' });
  const [vendorForm, setVendorForm] = useState({ brandNo: '10004', accountAlias: '' });
  const [devForm, setDevForm] = useState({
    vendorAccountId: '',
    deviceSerialNo: '',
    deviceName: '',
    roomId: '',
    abnormalNotifyRoles: ['BUTLER'] as NotifyRoleCode[],
  });
  const [batchForm, setBatchForm] = useState({
    vendorAccountId: '',
    deviceType: 'ELECTRICITY_METER' as
      | 'SMART_LOCK'
      | 'ELECTRICITY_METER'
      | 'COLD_WATER_METER'
      | 'HOT_WATER_METER'
      | 'GATEWAY_COLLECTOR'
      | 'GAS_METER',
    payModel: 'PREPAID' as 'PREPAID' | 'POSTPAID',
    unitPrice: '0.8000',
    linesText: '',
  });

  const unifiedParams = new URLSearchParams({
    page: String(Math.max(1, page)),
    pageSize: String(Math.min(100, Math.max(1, pageSize))),
  });
  if (abnormalOnly) unifiedParams.set('abnormalOnly', 'true');
  if (storeFilter) unifiedParams.set('storeId', storeFilter);
  if (brandFilter) unifiedParams.set('brandNo', brandFilter);
  if (keyword.trim()) unifiedParams.set('keyword', keyword.trim());
  if (relayFilter === '0' || relayFilter === '1') unifiedParams.set('relayState', relayFilter);

  const { data: unifiedData, isLoading } = useQuery({
    queryKey: [
      'iot-unified',
      profile?.companyId,
      deviceTypeTab,
      abnormalOnly,
      storeFilter,
      brandFilter,
      keyword,
      relayFilter,
      page,
      pageSize,
    ],
    enabled: Boolean(profile),
    queryFn: async () =>
      (await apiRequest<UnifiedDeviceResponse>(`/api/v1/iot/unified/${deviceTypeTab}?${unifiedParams.toString()}`)).data,
  });

  const { data: abnormalStats } = useQuery({
    queryKey: ['iot-abnormal-stats', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<AbnormalStatsData>('/api/v1/iot/devices/abnormal-stats')).data,
  });

  const { data: stores } = useWorkStores();

  const { data: notifyTargets, isLoading: notifyLoading } = useQuery({
    queryKey: ['iot-notify-targets', notifyPreviewDev?.id],
    enabled: Boolean(profile && notifyPreviewDev),
    queryFn: async () =>
      (await apiRequest<NotifyTargetsData>(`/api/v1/iot/devices/${notifyPreviewDev!.id}/notify-targets`)).data,
  });

  const { data: passwords } = useQuery({
    queryKey: ['iot-passwords', pwdDrawerDev?.id],
    enabled: Boolean(profile && pwdDrawerDev),
    queryFn: async () =>
      (await apiRequest<LockPasswordRow[]>(`/api/v1/iot/devices/${pwdDrawerDev!.id}/passwords`)).data,
  });

  const { data: meterRecords } = useQuery({
    queryKey: ['iot-meter-records', recordsDrawerDev?.id],
    enabled: Boolean(profile && recordsDrawerDev),
    queryFn: async () =>
      (await apiRequest<MeterRecordRow[]>(`/api/v1/iot/devices/${recordsDrawerDev!.id}/records`)).data,
  });

  const { data: utilityRules } = useQuery({
    queryKey: ['iot-utility-rules', profile?.companyId],
    enabled: Boolean(profile && rulesModalOpen),
    queryFn: async () => (await apiRequest<UtilityRuleRow[]>('/api/v1/iot/utility-rules')).data,
  });

  const { data: brands } = useQuery({
    queryKey: ['iot-brands'],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<Array<{ brandNo: string; brandName: string }>>('/api/v1/iot/brands')).data,
  });

  const { data: vendorAccounts } = useQuery({
    queryKey: ['iot-vendors', profile?.companyId],
    enabled: Boolean(profile && (vendorModalOpen || bindModalOpen || batchBindOpen)),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{ id: string; brandNo: string; brandName: string; accountAlias: string; authStatus: string }>
        >('/api/v1/iot/vendor-accounts')
      ).data,
  });

  const { data: rooms } = useQuery({
    queryKey: ['iot-rooms', profile?.companyId],
    enabled: Boolean(profile && (bindModalOpen || Boolean(editDev))),
    queryFn: async () =>
      (await apiRequest<Array<{ id: string; storeId: string; houseCode: string; roomNumber: string }>>('/api/v1/rooms?pageSize=100'))
        .data,
  });

  const summary = unifiedData?.summary;
  const devices = unifiedData?.items ?? [];
  const totalDevicesCount = unifiedData?.pagination?.total ?? devices.length;
  const effectiveAbnormalStats = unifiedData?.abnormalStats ?? abnormalStats;

  const refreshIot = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['iot-unified'] }),
      queryClient.invalidateQueries({ queryKey: ['iot-abnormal-stats'] }),
      queryClient.invalidateQueries({ queryKey: ['iot-notify-targets'] }),
      queryClient.invalidateQueries({ queryKey: ['iot-passwords'] }),
      queryClient.invalidateQueries({ queryKey: ['iot-meter-records'] }),
      queryClient.invalidateQueries({ queryKey: ['iot-vendors'] }),
      queryClient.invalidateQueries({ queryKey: ['iot-utility-rules'] }),
    ]);
  };

  const runCommand = async (
    dev: SmartDeviceRow,
    commandType: 'UNLOCK' | 'POWER_ON' | 'POWER_OFF' | 'RECHARGE' | 'CLEAR_ABNORMAL',
  ) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/api/v1/iot/devices/${dev.id}/commands`, {
        method: 'POST',
        body: { commandType, ...(commandType === 'RECHARGE' ? { amount: '50.0000' } : {}) },
      });
      const cmdLabel = IOT_COMMAND_LABELS[commandType] || commandType;
      setStatusNotice(`设备 ${dev.deviceSerialNo}「${cmdLabel}」指令执行成功并写入台账日志`);
      await refreshIot();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleIssuePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pwdDrawerDev) return;
    setModalError(null);
    const now = new Date();
    const next7d = new Date(now.getTime() + 7 * 86400000);
    try {
      await apiRequest(`/api/v1/iot/devices/${pwdDrawerDev.id}/passwords`, {
        method: 'POST',
        body: {
          ...pwdForm,
          authMode: 1,
          validStartAt: now.toISOString(),
          validEndAt: next7d.toISOString(),
        },
      });
      setStatusNotice(`已下发密码授权予 ${pwdForm.holderName}`);
      setPwdForm({ holderName: '', passwordType: 3, passcodePlain: '' });
      await refreshIot();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '密码下发失败');
    }
  };

  const handleToggleFreeze = async (pwdId: string) => {
    setModalError(null);
    try {
      await apiRequest(`/api/v1/iot/passwords/${pwdId}/toggle-freeze`, { method: 'POST' });
      await refreshIot();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '状态切换失败');
    }
  };

  const handleCreateVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    try {
      await apiRequest('/api/v1/iot/vendor-accounts', { method: 'POST', body: vendorForm });
      setStatusNotice('已绑定厂商开放平台授权账号');
      setVendorForm((p) => ({ ...p, accountAlias: '' }));
      await refreshIot();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '创建厂商账号失败');
    }
  };

  const handleBindDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    const accId = devForm.vendorAccountId || vendorAccounts?.[0]?.id;
    const room = rooms?.find((r) => r.id === devForm.roomId) || rooms?.[0];
    if (!accId) {
      setModalError('请先选择或创建厂商授权账号');
      return;
    }
    try {
      await apiRequest('/api/v1/iot/devices', {
        method: 'POST',
        body: {
          vendorAccountId: accId,
          storeId: room?.storeId || null,
          roomId: room?.id || null,
          deviceType: deviceTypeTab,
          deviceSerialNo: devForm.deviceSerialNo.trim(),
          deviceName: devForm.deviceName.trim() || devForm.deviceSerialNo.trim(),
          payModel: deviceTypeTab === 'SMART_LOCK' || deviceTypeTab === 'GATEWAY_COLLECTOR' ? null : 'PREPAID',
          unitPrice: deviceTypeTab === 'ELECTRICITY_METER' ? '0.7800' : deviceTypeTab.includes('WATER') ? '4.5000' : null,
          abnormalNotifyRoles: devForm.abnormalNotifyRoles,
        },
      });
      setBindModalOpen(false);
      setDevForm({
        vendorAccountId: '',
        deviceSerialNo: '',
        deviceName: '',
        roomId: '',
        abnormalNotifyRoles: ['BUTLER'],
      });
      setStatusNotice('已绑定智能设备并配置异常通知角色');
      await refreshIot();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '设备绑定失败');
    }
  };

  const handleBatchBind = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    const accId = batchForm.vendorAccountId || vendorAccounts?.[0]?.id;
    if (!accId) {
      setModalError('请先选择厂商账号');
      return;
    }
    const items = batchForm.linesText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [sn, name] = line.split(/[,，]/).map((s) => s.trim());
        return { deviceSerialNo: sn, ...(name ? { deviceName: name } : {}) };
      })
      .filter((i) => i.deviceSerialNo.length >= 3);

    if (items.length === 0) {
      setModalError('请至少输入一行有效设备编号（至少3位字符）');
      return;
    }
    try {
      const res = await apiRequest<{ createdCount: number; skippedSerials: string[] }>('/api/v1/iot/devices/batch-bind', {
        method: 'POST',
        body: {
          vendorAccountId: accId,
          deviceType: batchForm.deviceType,
          payModel:
            batchForm.deviceType === 'SMART_LOCK' || batchForm.deviceType === 'GATEWAY_COLLECTOR'
              ? null
              : batchForm.payModel,
          unitPrice:
            batchForm.deviceType === 'SMART_LOCK' || batchForm.deviceType === 'GATEWAY_COLLECTOR'
              ? null
              : batchForm.unitPrice || null,
          items,
        },
      });
      setBatchBindOpen(false);
      setBatchForm((p) => ({ ...p, linesText: '' }));
      setStatusNotice(
        `批量绑表完成：新增 ${res.data.createdCount} 台` +
          (res.data.skippedSerials.length > 0 ? `，跳过已存在序列号：${res.data.skippedSerials.join('、')}` : ''),
      );
      await refreshIot();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '批量绑表失败');
    }
  };

  const openEditDevice = (d: SmartDeviceRow) => {
    setModalError(null);
    setEditDev(d);
    setEditForm({
      roomId: d.roomId || '',
      deviceName: d.deviceName || '',
      payModel: (d.payModel as 'PREPAID' | 'POSTPAID') || 'PREPAID',
      unitPrice: d.unitPrice || '0.8000',
      unpaidQuantity: d.unpaidQuantity || '0.0000',
      autoAuthorizeFlag: d.autoAuthorizeFlag,
      abnormalNotifyRoles:
        d.abnormalNotifyRoles && d.abnormalNotifyRoles.length > 0 ? d.abnormalNotifyRoles : ['BUTLER'],
    });
  };

  const handleSaveEditDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editDev) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/iot/devices/${editDev.id}`, {
        method: 'PATCH',
        body: {
          roomId: editForm.roomId || null,
          deviceName: editForm.deviceName.trim() || undefined,
          abnormalNotifyRoles: editForm.abnormalNotifyRoles,
          ...(editDev.deviceType !== 'SMART_LOCK' && editDev.deviceType !== 'GATEWAY_COLLECTOR'
            ? {
                payModel: editForm.payModel,
                unitPrice: editForm.unitPrice.trim() || null,
                unpaidQuantity: editForm.unpaidQuantity.trim() || null,
              }
            : { autoAuthorizeFlag: editForm.autoAuthorizeFlag }),
        },
      });
      setEditDev(null);
      setStatusNotice(`已更新设备 ${editDev.deviceSerialNo} 参数与异常通知角色配置`);
      await refreshIot();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '设备参数保存失败');
    }
  };

  const handleSubmitRecharge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rechargeDev) return;
    setModalError(null);
    const amountYuan = rechargeForm.amountYuan.trim() ? normalizeMoneyInput(rechargeForm.amountYuan) : undefined;
    const quantityDelta = rechargeForm.quantityDelta.trim() || undefined;
    if (!amountYuan && !quantityDelta) {
      setModalError('请输入充值金额或购买电量/水量');
      return;
    }
    try {
      const res = await apiRequest<{ generatedBill: { billCode: string } | null }>(
        `/api/v1/iot/devices/${rechargeDev.id}/records`,
        {
          method: 'POST',
          body: {
            eventType: 'RECHARGE',
            amountYuan,
            quantityDelta,
            generateBill: rechargeForm.generateBill,
            remark: rechargeForm.remark.trim() || undefined,
          },
        },
      );
      setRechargeDev(null);
      setStatusNotice(
        `已完成 ${rechargeDev.deviceSerialNo} 充值与余量更新` +
          (res.data.generatedBill ? `，同步生成财务账单 ${res.data.generatedBill.billCode}` : ''),
      );
      await refreshIot();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '充值操作失败');
    }
  };

  const handleSaveRuleToggle = async (r: UtilityRuleRow, patch: Partial<UtilityRuleRow>) => {
    setModalError(null);
    try {
      await apiRequest('/api/v1/iot/utility-rules', {
        method: 'PUT',
        body: { ...r, ...patch, scopeType: 'COMPANY', accountMode: 'DEVICE' },
      });
      setStatusNotice(`已保存${IOT_DEVICE_TYPE_LABELS[r.utilityType]}智能联动计费与通知策略`);
      await refreshIot();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '保存水电规则失败');
    }
  };

  const handleConfirmUnbind = async () => {
    if (!unbindTarget) return;
    setUnbinding(true);
    setModalError(null);
    try {
      await apiRequest(`/api/v1/iot/devices/${unbindTarget.id}`, { method: 'DELETE' });
      setStatusNotice(`已解绑设备 ${unbindTarget.deviceSerialNo}`);
      setUnbindTarget(null);
      await refreshIot();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setUnbinding(false);
    }
  };

  const handleRunEnforce = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    try {
      const res = await apiRequest<NonNullable<typeof enforceResult>>('/api/v1/iot/utility-rules/enforce', {
        method: 'POST',
        body: { simulatedHour: Number(enforceHour || 14), dryRun: enforceDryRun },
      });
      setEnforceResult(res.data);
      if (!enforceDryRun && res.data.executedCount > 0) {
        setStatusNotice(`风控巡检完成：已自动拉闸断电 ${res.data.executedCount} 台电表设备`);
        await refreshIot();
      }
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const resetFilters = () => {
    setAbnormalOnly(false);
    setStoreFilter('');
    setBrandFilter('');
    setRelayFilter('');
    setKeyword('');
    setPage(1);
  };

  return (
    <AppShell>
      <div className="mw-saas-sheet">
        <h1 className="sr-only">智能硬件</h1>

        {/* Top Toolbar: QFT 1:1 门锁/电表/冷水表/热水表/采集器 Tabs & Right Actions */}
        <div className="mw-saas-sheet-toolbar">
          <div className="flex items-center gap-5 overflow-x-auto">
            {[
              { code: 'SMART_LOCK', label: '门锁' },
              { code: 'ELECTRICITY_METER', label: '电表' },
              { code: 'COLD_WATER_METER', label: '冷水表' },
              { code: 'HOT_WATER_METER', label: '热水表' },
              { code: 'GATEWAY_COLLECTOR', label: '采集器' },
            ].map((t) => (
              <button
                key={t.code}
                type="button"
                onClick={() => {
                  setDeviceTypeTab(t.code);
                  setRelayFilter('');
                  setPage(1);
                }}
                className={`relative shrink-0 whitespace-nowrap py-1.5 text-[13.5px] transition ${
                  deviceTypeTab === t.code
                    ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:-bottom-[10px] after:h-[2px] after:bg-[#245ce5]'
                    : 'text-[#526077] hover:text-[#191b2e]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
              <input
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  setPage(1);
                }}
                placeholder={
                  deviceTypeTab === 'SMART_LOCK'
                    ? '综合查询：门锁编号 / 物业地址 / 门牌号'
                    : '综合查询：设备编号 / 物业地址 / 门牌号'
                }
                className="mw-input w-60 pl-8"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setModalError(null);
                setBatchBindOpen(true);
              }}
              className="mw-btn mw-btn-outline"
            >
              <Layers className="h-3.5 w-3.5 text-[#245ce5]" />
              批量绑定
            </button>
            <button
              type="button"
              onClick={() => {
                setAbnormalOnly((v) => !v);
                setPage(1);
              }}
              className={`mw-btn ${
                abnormalOnly
                  ? 'border border-[#f3c9cb] bg-[#fff1f0] text-[#a43e42]'
                  : 'mw-btn-outline'
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5 text-[#d97706]" />
              设备异常 (
              {(summary?.abnormalByType?.lock ?? 0) +
                (summary?.abnormalByType?.electricity ?? 0) +
                (summary?.abnormalByType?.water ?? 0)}
              )
            </button>
            <button
              type="button"
              onClick={() => {
                setModalError(null);
                setVendorModalOpen(true);
              }}
              className="mw-btn mw-btn-outline"
            >
              <Cpu className="h-3.5 w-3.5 text-[#245ce5]" />
              设备授权
            </button>
            <button
              type="button"
              onClick={() => {
                setModalError(null);
                setRulesModalOpen(true);
              }}
              className="mw-btn mw-btn-outline"
            >
              <Settings2 className="h-3.5 w-3.5 text-[#245ce5]" />
              硬件配置
            </button>
            <button
              type="button"
              onClick={() => {
                setModalError(null);
                setBindModalOpen(true);
              }}
              className="mw-btn mw-btn-primary"
            >
              <Plus className="h-3.5 w-3.5" />
              {deviceTypeTab === 'SMART_LOCK'
                ? '绑定门锁'
                : deviceTypeTab === 'ELECTRICITY_METER'
                  ? '绑定电表'
                  : deviceTypeTab === 'GATEWAY_COLLECTOR'
                    ? '新增采集器'
                    : '绑定水表'}
            </button>
          </div>
        </div>

        {/* Status Pills & Filter Strip */}
        <div className="mw-saas-sheet-filters flex-col items-stretch">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] tabular-nums">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-[#dce4ec] bg-white px-2.5 py-0.5 font-medium text-[#191b2e]">
                全部 ({summary?.total ?? 0})
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#bfe5d2] bg-[#edf8f2] px-2.5 py-0.5 font-medium text-[#216c54]">
                <Wifi className="h-3 w-3" /> 在线 ({summary?.onlineTotal ?? 0})
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-0.5 font-medium text-[#a43e42]">
                <WifiOff className="h-3 w-3" /> 离线 ({summary?.offlineTotal ?? 0})
              </span>
              {deviceTypeTab === 'SMART_LOCK' ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#f3d9a8] bg-[#fef7ec] px-2.5 py-0.5 font-medium text-[#9a5b10]">
                  <BatteryWarning className="h-3 w-3" /> 电量预警 ({summary?.lowBatteryTotal ?? 0})
                </span>
              ) : deviceTypeTab !== 'GATEWAY_COLLECTOR' ? (
                <>
                  <span className="rounded-full border border-[#dce4ec] bg-white px-2.5 py-0.5 text-[#4f5368]">
                    合闸 {summary?.onTotal ?? 0} / 断闸 {summary?.offTotal ?? 0}
                  </span>
                  <span className="rounded-full border border-[#f3d9a8] bg-[#fef7ec] px-2.5 py-0.5 text-[#9a5b10]">
                    {deviceTypeTab === 'ELECTRICITY_METER' ? '低电量' : '低水量'} ({summary?.lowSurplusTotal ?? 0})
                  </span>
                </>
              ) : null}
            </div>

            {effectiveAbnormalStats && (
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#526077]">
                <span>
                  异常推送：管家 {effectiveAbnormalStats.notifyRoleBreakdown?.BUTLER ?? 0} · 收房业务员{' '}
                  {effectiveAbnormalStats.notifyRoleBreakdown?.IN_SALESMAN ?? 0} · 出房业务员{' '}
                  {effectiveAbnormalStats.notifyRoleBreakdown?.OUT_SALESMAN ?? 0}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <MwSelect
              aria-label="店面"
              size="xs"
              value={storeFilter}
              onChange={(e) => {
                setStoreFilter(e.target.value);
                setPage(1);
              }}
              className="w-32"
            >
              <option value="">全部店面</option>
              {(stores ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.storeName}
                </option>
              ))}
            </MwSelect>

            <MwSelect
              aria-label="设备品牌"
              size="xs"
              value={brandFilter}
              onChange={(e) => {
                setBrandFilter(e.target.value);
                setPage(1);
              }}
              className="w-32"
            >
              <option value="">全部设备品牌</option>
              {(brands ?? []).map((b) => (
                <option key={b.brandNo} value={b.brandNo}>
                  {b.brandName}
                </option>
              ))}
            </MwSelect>

            {deviceTypeTab !== 'SMART_LOCK' && deviceTypeTab !== 'GATEWAY_COLLECTOR' && (
              <MwSelect
                aria-label="通断状态"
                size="xs"
                value={relayFilter}
                onChange={(e) => {
                  setRelayFilter(e.target.value);
                  setPage(1);
                }}
                className="w-32"
              >
                <option value="">全部状态</option>
                <option value="1">通电 / 通水</option>
                <option value="0">断电 / 断水</option>
              </MwSelect>
            )}

            <button type="button" onClick={resetFilters} className="mw-btn mw-btn-outline">
              <RotateCcw className="h-3 w-3" />
              重置
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="mx-4 mt-2.5 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">
            {errorMsg}
          </div>
        )}
        {statusNotice && (
          <div className="mx-4 mt-2.5 rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
            {statusNotice}
          </div>
        )}

        {/* Unified QFT Table */}
        <div className="mw-saas-sheet-body">
          <table className="mw-qft-table">
            <thead>
              <tr>
                <th>联网状态</th>
                <th>绑定房源</th>
                <th>设备品牌</th>
                <th>{deviceTypeTab === 'SMART_LOCK' ? '门锁编号' : '设备编号'}</th>
                <th>
                  {deviceTypeTab === 'SMART_LOCK'
                    ? '电量'
                    : deviceTypeTab === 'GATEWAY_COLLECTOR'
                      ? '设备名称'
                      : '余量 / 付费模式'}
                </th>
                <th>管家</th>
                <th className="mw-qft-sticky-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-[#8b8fa3]">
                    正在加载...
                  </td>
                </tr>
              ) : devices.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-[#8b8fa3]">
                    暂无设备数据
                  </td>
                </tr>
              ) : (
                devices.map((d) => {
                  const notifyRoles = d.abnormalNotifyRoles ?? ['BUTLER'];
                  return (
                    <tr key={d.id}>
                      <td>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            d.onlineState === 1 ? 'bg-[#edf8f2] text-[#216c54]' : 'bg-[#fff6f5] text-[#a43e42]'
                          }`}
                        >
                          {d.onlineState === 1 ? '在线' : '离线'}
                        </span>
                        {d.abnormalMessage && (
                          <div className="mt-1 max-w-[180px] truncate text-[11px] text-[#a43e42]" title={d.abnormalMessage}>
                            {d.abnormalMessage}
                          </div>
                        )}
                      </td>
                      <td className="max-w-[200px]">
                        <div className="truncate font-medium text-[#191b2e]" title={d.roomLabel}>
                          {d.roomLabel}
                        </div>
                        <div className="text-[11px] text-[#8b8fa3]">{d.storeName || '—'}</div>
                      </td>
                      <td className="whitespace-nowrap text-[#4f5368]">{d.brandName}</td>
                      <td className="whitespace-nowrap font-mono font-semibold text-[#191b2e]">
                        {d.deviceSerialNo}
                      </td>
                      <td className="whitespace-nowrap font-mono tabular-nums">
                        {d.deviceType === 'SMART_LOCK' ? (
                          <span className={d.lowBatteryFlag ? 'font-semibold text-[#a43e42]' : 'text-[#191b2e]'}>
                            {d.batteryPct ?? '--'}%
                          </span>
                        ) : d.deviceType === 'GATEWAY_COLLECTOR' ? (
                          <span className="font-sans text-[#526077]">{d.deviceName || '采集器'}</span>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[11px] ${
                                d.relayState === 1 ? 'bg-[#edf8f2] text-[#216c54]' : 'bg-[#fff6f5] text-[#a43e42]'
                              }`}
                            >
                              {d.relayState === 1 ? '通' : '断'}
                            </span>
                            <span className="rounded bg-[#f2f5fb] px-1.5 py-0.5 text-[10.5px] text-[#526077]">
                              {d.payModel ? IOT_PAY_MODEL_LABELS[d.payModel] || '预付费' : '预付费'}
                            </span>
                            <span className="text-[11px] text-[#4f5368]">
                              余 {d.surplusQuantity ?? '0.00'} · ¥{d.unitPrice ?? '—'}
                            </span>
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="flex items-center gap-1.5 text-[11.5px] text-[#191b2e]">
                          <span>{d.butlerName || '—'}</span>
                          {notifyRoles.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setNotifyPreviewDev(d)}
                              title={`推送对象：${notifyRoles.map((r) => IOT_NOTIFY_ROLE_LABELS[r] || r).join('、')}`}
                              className="inline-flex items-center gap-0.5 text-[11px] text-[#245ce5] hover:underline"
                            >
                              <BellRing className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="mw-qft-sticky-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {d.deviceType === 'SMART_LOCK' ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void runCommand(d, 'UNLOCK')}
                                className="mw-qft-btn-more"
                              >
                                <Unlock className="h-3 w-3" /> 远程开锁
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setModalError(null);
                                  setPwdDrawerDev(d);
                                }}
                                className="mw-qft-btn-view"
                              >
                                <KeyRound className="h-3 w-3" /> 发送授权
                              </button>
                            </>
                          ) : d.deviceType !== 'GATEWAY_COLLECTOR' ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void runCommand(d, d.relayState === 1 ? 'POWER_OFF' : 'POWER_ON')}
                                className="mw-qft-btn-view"
                              >
                                <Power className="h-3 w-3" /> {d.relayState === 1 ? '断电' : '通电'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setModalError(null);
                                  setRechargeDev(d);
                                  setRechargeForm({ amountYuan: '', quantityDelta: '', generateBill: true, remark: '' });
                                }}
                                className="mw-qft-btn-more"
                              >
                                <Zap className="h-3 w-3" /> 充值
                              </button>
                              <button
                                type="button"
                                onClick={() => setRecordsDrawerDev(d)}
                                className="mw-qft-btn-view"
                              >
                                <History className="h-3 w-3" /> 详情
                              </button>
                            </>
                          ) : null}

                          <button type="button" onClick={() => openEditDevice(d)} className="mw-qft-btn-view">
                            <Sliders className="h-3 w-3" /> 设置
                          </button>

                          {d.abnormalCode && (
                            <button
                              type="button"
                              onClick={() => void runCommand(d, 'CLEAR_ABNORMAL')}
                              className="mw-qft-btn-view"
                            >
                              消警
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              setModalError(null);
                              setUnbindTarget(d);
                            }}
                            title="解绑"
                            className="inline-flex h-[26px] items-center gap-0.5 rounded-[5px] border border-[#f3c9cb] bg-[#fff6f5] px-2 text-[11.5px] text-[#a43e42] hover:bg-[#fee2e2]"
                          >
                            <Trash2 className="h-3 w-3" /> 解绑
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <QftPagination
          page={page}
          pageSize={pageSize}
          total={totalDevicesCount}
          onPageChange={setPage}
          onPageSizeChange={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          leftSummary={
            <div className="flex items-center gap-4 text-[12px] text-[#526077] tabular-nums">
              <span>
                共 <strong className="text-[#191b2e]">{totalDevicesCount}</strong> 台设备
              </span>
              <span className="text-[#216c54]">在线 {summary?.onlineTotal ?? 0}</span>
              <span className="text-[#a43e42]">离线 {summary?.offlineTotal ?? 0}</span>
            </div>
          }
        />

        {/* Notify Targets Preview Modal */}
        <QftDetailModal
          open={Boolean(notifyPreviewDev)}
          title={`异常通知接收人预览 · ${notifyPreviewDev?.deviceSerialNo || ''}`}
          subtitle={`${notifyPreviewDev?.roomLabel || ''}`}
          maxWidthClass="max-w-[680px]"
          onClose={() => setNotifyPreviewDev(null)}
        >
          {notifyLoading ? (
            <div className="py-8 text-center text-[12.5px] text-[#8b8fa3]">正在解析房间管家与业务员通知对象...</div>
          ) : (
            <div className="space-y-4 text-[12.5px]">
              <div className="rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-3.5">
                <div className="mb-2 font-semibold text-[#191b2e]">当前设备启用通知角色</div>
                <div className="flex flex-wrap gap-2">
                  {(notifyTargets?.abnormalNotifyRoles ?? []).length === 0 ? (
                    <span className="text-[#8b8fa3]">暂未勾选异常通知角色</span>
                  ) : (
                    (notifyTargets?.abnormalNotifyRoles ?? []).map((r) => (
                      <span
                        key={r}
                        className="rounded-full border border-[#bfd6ff] bg-[#e4eeff] px-2.5 py-0.5 text-[11px] font-medium text-[#185bb1]"
                      >
                        {IOT_NOTIFY_ROLE_LABELS[r] || r}
                      </span>
                    ))
                  )}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 rounded-lg border border-[#e2e8f0] bg-white p-3.5">
                <div>
                  <div className="text-[11px] text-[#8b8fa3]">房间管家</div>
                  <div className="mt-0.5 font-medium text-[#191b2e]">{notifyTargets?.butlerName || '未分配'}</div>
                </div>
                <div>
                  <div className="text-[11px] text-[#8b8fa3]">收房业务员</div>
                  <div className="mt-0.5 font-medium text-[#191b2e]">{notifyTargets?.inSalesmanName || '未分配'}</div>
                </div>
                <div>
                  <div className="text-[11px] text-[#8b8fa3]">出房业务员</div>
                  <div className="mt-0.5 font-medium text-[#191b2e]">{notifyTargets?.outSalesmanName || '未分配'}</div>
                </div>
              </div>

              <div className="overflow-x-auto rounded-lg border border-[#e2e8f0]">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>通知角色</th>
                      <th>成员姓名</th>
                      <th>联系电话</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(!notifyTargets?.recipients || notifyTargets.recipients.length === 0) ? (
                      <tr>
                        <td colSpan={3} className="px-4 py-6 text-center text-[#8b8fa3]">
                          当前配置下暂无命中的实名通知成员（请在「参数设置」勾选角色或为房源分配管家/业务员）
                        </td>
                      </tr>
                    ) : (
                      notifyTargets.recipients.map((rec, idx) => (
                        <tr key={`${rec.role}-${rec.memberId}-${idx}`}>
                          <td>
                            <span className="rounded bg-[#e4eeff] px-2 py-0.5 text-[11px] font-medium text-[#185bb1]">
                              {IOT_NOTIFY_ROLE_LABELS[rec.role] || rec.role}
                            </span>
                          </td>
                          <td className="font-medium text-[#191b2e]">{rec.displayName}</td>
                          <td className="font-mono text-[#647189] tabular-nums">{rec.phoneMasked || '—'}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </QftDetailModal>

        {/* Lock Password Drawer */}
        {pwdDrawerDev && (
          <div className="fixed inset-0 z-40 flex justify-end bg-[#191b2e]/20 backdrop-blur-[1px]">
            <div className="flex h-full w-full max-w-md flex-col border-l border-[#dce4ec] bg-white shadow-2xl">
              <div className="flex items-center justify-between border-b border-[#dce4ec] px-5 py-4">
                <div>
                  <h3 className="text-[16px] font-semibold text-[#191b2e]">门锁密码与租期联动授权</h3>
                  <div className="text-[12px] text-[#647189]">
                    {pwdDrawerDev.deviceSerialNo} · {pwdDrawerDev.roomLabel}
                  </div>
                </div>
                <button type="button" onClick={() => setPwdDrawerDev(null)} className="rounded p-1 text-[#8b8fa3]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 space-y-4 overflow-y-auto p-5 text-[12px]">
                {modalError && (
                  <div className="rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[#a43e42]">{modalError}</div>
                )}
                <form
                  onSubmit={(e) => void handleIssuePassword(e)}
                  className="space-y-2.5 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-3.5"
                >
                  <div className="font-semibold text-[#191b2e]">下发新开锁密码 (AES 加密存储)</div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      required
                      placeholder="持有人姓名"
                      value={pwdForm.holderName}
                      onChange={(e) => setPwdForm({ ...pwdForm, holderName: e.target.value })}
                      className="mw-input"
                    />
                    <input
                      required
                      placeholder="6位数字密码"
                      value={pwdForm.passcodePlain}
                      onChange={(e) => setPwdForm({ ...pwdForm, passcodePlain: e.target.value })}
                      className="mw-input font-mono"
                    />
                  </div>
                  <button type="submit" className="mw-btn mw-btn-primary w-full">
                    立即下发平台密码 (7天有效)
                  </button>
                </form>

                <div className="space-y-2">
                  {passwords?.map((p) => (
                    <div key={p.id} className="flex items-center justify-between rounded-[10px] border border-[#dce4ec] p-3">
                      <div>
                        <div className="font-semibold text-[#191b2e]">{p.holderName}</div>
                        <div className="mt-0.5 text-[11px] text-[#8b8fa3]">
                          {p.passwordType === 1 ? '租客密码' : p.passwordType === 2 ? '管家长期密码' : '临时访客'} ·
                          有效期至 {p.validEndAt.slice(0, 10)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleToggleFreeze(p.id)}
                        className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium ${
                          p.status === 'FROZEN' ? 'bg-[#fff6f5] text-[#a43e42]' : 'bg-[#edf8f2] text-[#216c54]'
                        }`}
                      >
                        <Lock className="h-3 w-3" />
                        {p.status === 'FROZEN' ? '已冻结(点击解冻)' : '生效中(点击冻结)'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Meter Records Drawer */}
        {recordsDrawerDev && (
          <div className="fixed inset-0 z-40 flex justify-end bg-[#191b2e]/20 backdrop-blur-[1px]">
            <div className="flex h-full w-full max-w-md flex-col border-l border-[#dce4ec] bg-white shadow-2xl">
              <div className="flex items-center justify-between border-b border-[#dce4ec] px-5 py-4">
                <div>
                  <h3 className="text-[16px] font-semibold text-[#191b2e]">水电表充值与抄表日志</h3>
                  <div className="text-[12px] text-[#647189]">
                    {recordsDrawerDev.deviceSerialNo} · {recordsDrawerDev.roomLabel}
                  </div>
                </div>
                <button type="button" onClick={() => setRecordsDrawerDev(null)} className="rounded p-1 text-[#8b8fa3]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 space-y-2.5 overflow-y-auto p-5 text-[12px]">
                {meterRecords?.map((rec) => (
                  <div key={rec.id} className="rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3">
                    <div className="flex items-center justify-between font-semibold text-[#191b2e]">
                      <span>{IOT_METER_EVENT_LABELS[rec.eventType] || rec.eventType}</span>
                      <span className="font-mono text-[#245ce5]">{rec.amountYuan ? `¥${rec.amountYuan}` : ''}</span>
                    </div>
                    <div className="mt-1 flex justify-between font-mono text-[11px] text-[#4f5368]">
                      <span>
                        变动量：{rec.quantityDelta ?? '-'} · 余量：{rec.readingAfter ?? '-'}
                      </span>
                      <span>{rec.operatorName || '系统'}</span>
                    </div>
                    {rec.remark && <div className="mt-1 text-[11px] text-[#647189]">{rec.remark}</div>}
                    <div className="mt-1 font-mono text-[10.5px] text-[#8b8fa3]">
                      {rec.createdAt.slice(0, 19).replace('T', ' ')}
                    </div>
                  </div>
                ))}
                {meterRecords && meterRecords.length === 0 && (
                  <div className="py-10 text-center text-[#8b8fa3]">暂无水电表计操作日志</div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Device Edit Params Modal */}
        {editDev && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleSaveEditDevice(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12px] shadow-2xl"
            >
              <h3 className="text-[16px] font-semibold text-[#191b2e]">配置设备参数 — {editDev.deviceSerialNo}</h3>
              {modalError && (
                <div className="rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[#a43e42]">{modalError}</div>
              )}
              <div>
                <label className="mb-1 block text-[#647189]">设备名称</label>
                <input
                  value={editForm.deviceName}
                  onChange={(e) => setEditForm({ ...editForm, deviceName: e.target.value })}
                  className="mw-input w-full"
                />
              </div>
              <div>
                <label className="mb-1 block text-[#647189]">关联房源 (换房重绑)</label>
                <MwSelect
                  size="md"
                  value={editForm.roomId}
                  onChange={(e) => setEditForm({ ...editForm, roomId: e.target.value })}
                  className="w-full"
                >
                  <option value="">暂不绑定具体房间</option>
                  {rooms?.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.houseCode} · {r.roomNumber}
                    </option>
                  ))}
                </MwSelect>
              </div>
              {editDev.deviceType !== 'SMART_LOCK' && editDev.deviceType !== 'GATEWAY_COLLECTOR' && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="mb-1 block text-[#647189]">付费模式</label>
                    <MwSelect
                      size="md"
                      value={editForm.payModel}
                      onChange={(e) => setEditForm({ ...editForm, payModel: e.target.value as 'PREPAID' | 'POSTPAID' })}
                      className="w-full"
                    >
                      <option value="PREPAID">预付费</option>
                      <option value="POSTPAID">后付费</option>
                    </MwSelect>
                  </div>
                  <div>
                    <label className="mb-1 block text-[#647189]">单价 (元)</label>
                    <input
                      value={editForm.unitPrice}
                      onChange={(e) => setEditForm({ ...editForm, unitPrice: e.target.value })}
                      className="mw-input w-full font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[#647189]">未结电量/水</label>
                    <input
                      value={editForm.unpaidQuantity}
                      onChange={(e) => setEditForm({ ...editForm, unpaidQuantity: e.target.value })}
                      className="mw-input w-full font-mono"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-1.5 rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3">
                <div className="font-medium text-[#191b2e]">异常通知对象角色（可多选）</div>
                <div className="flex flex-wrap gap-3">
                  {ALL_NOTIFY_ROLES.map((role) => (
                    <label key={role} className="inline-flex cursor-pointer items-center gap-1.5 text-[#334155]">
                      <input
                        type="checkbox"
                        checked={editForm.abnormalNotifyRoles.includes(role)}
                        onChange={() =>
                          setEditForm({
                            ...editForm,
                            abnormalNotifyRoles: toggleRole(editForm.abnormalNotifyRoles, role),
                          })
                        }
                      />
                      <span>{IOT_NOTIFY_ROLE_LABELS[role]}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditDev(null)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  保存设置
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Recharge Modal */}
        {rechargeDev && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleSubmitRecharge(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12px] shadow-2xl"
            >
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                水电表充值 — {rechargeDev.deviceSerialNo}
              </h3>
              <p className="text-[#647189]">
                {rechargeDev.roomLabel} · 当前单价 ¥{rechargeDev.unitPrice || '0.8000'}
              </p>
              {modalError && (
                <div className="rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[#a43e42]">{modalError}</div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[#647189]">充值金额 (元)</label>
                  <input
                    placeholder="如 100.00"
                    value={rechargeForm.amountYuan}
                    onChange={(e) => setRechargeForm({ ...rechargeForm, amountYuan: e.target.value })}
                    className="mw-input w-full font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[#647189]">或指定度数 (度/吨)</label>
                  <input
                    placeholder="留空按单价自动换算"
                    value={rechargeForm.quantityDelta}
                    onChange={(e) => setRechargeForm({ ...rechargeForm, quantityDelta: e.target.value })}
                    className="mw-input w-full font-mono"
                  />
                </div>
              </div>
              <input
                placeholder="备注说明（选填）"
                value={rechargeForm.remark}
                onChange={(e) => setRechargeForm({ ...rechargeForm, remark: e.target.value })}
                className="mw-input w-full"
              />
              <label className="flex items-center gap-2 rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-2.5">
                <input
                  type="checkbox"
                  checked={rechargeForm.generateBill}
                  onChange={(e) => setRechargeForm({ ...rechargeForm, generateBill: e.target.checked })}
                />
                同步向该房间租客生成「智能表充值」应收账单
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setRechargeDev(null)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  确认充值
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Batch Bind Modal */}
        {batchBindOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleBatchBind(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12px] shadow-2xl"
            >
              <h3 className="text-[16px] font-semibold text-[#191b2e]">批量绑定</h3>
              {modalError && (
                <div className="rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[#a43e42]">{modalError}</div>
              )}
              <MwSelect
                size="md"
                value={batchForm.vendorAccountId || vendorAccounts?.[0]?.id || ''}
                onChange={(e) => setBatchForm({ ...batchForm, vendorAccountId: e.target.value })}
                className="w-full"
              >
                {vendorAccounts?.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.brandName} · {v.accountAlias}
                  </option>
                ))}
              </MwSelect>
              <div className="grid grid-cols-3 gap-2">
                <MwSelect
                  size="md"
                  value={batchForm.deviceType}
                  onChange={(e) =>
                    setBatchForm({ ...batchForm, deviceType: e.target.value as typeof batchForm.deviceType })
                  }
                >
                  <option value="ELECTRICITY_METER">智能电表</option>
                  <option value="COLD_WATER_METER">冷水表</option>
                  <option value="HOT_WATER_METER">热水表</option>
                  <option value="SMART_LOCK">智能门锁</option>
                </MwSelect>
                <MwSelect
                  size="md"
                  value={batchForm.payModel}
                  onChange={(e) => setBatchForm({ ...batchForm, payModel: e.target.value as 'PREPAID' | 'POSTPAID' })}
                >
                  <option value="PREPAID">预付费</option>
                  <option value="POSTPAID">后付费</option>
                </MwSelect>
                <input
                  value={batchForm.unitPrice}
                  onChange={(e) => setBatchForm({ ...batchForm, unitPrice: e.target.value })}
                  placeholder="单价"
                  className="mw-input font-mono"
                />
              </div>
              <textarea
                required
                rows={4}
                placeholder={'每行一台设备，格式：设备序列号[,设备别名]\n例：\nELEC-BATCH-101,101室智能电表\nELEC-BATCH-102,102室智能电表'}
                value={batchForm.linesText}
                onChange={(e) => setBatchForm({ ...batchForm, linesText: e.target.value })}
                className="w-full rounded border border-[#dce4ec] p-2.5 font-mono"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setBatchBindOpen(false)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  确认绑定
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Utility Linkage Rules Modal */}
        {rulesModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <div className="w-full max-w-xl space-y-4 rounded-[16px] border border-[#dce4ec] bg-white p-6 shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="text-[16px] font-semibold text-[#191b2e]">硬件配置（电表设置 / 水表设置）</h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRulesModalOpen(false);
                      setModalError(null);
                      setEnforceResult(null);
                      setEnforceModalOpen(true);
                    }}
                    className="mw-btn mw-btn-outline"
                  >
                    <ShieldAlert className="h-3.5 w-3.5 text-[#9a5b10]" />
                    欠费断电检查
                  </button>
                  <button type="button" onClick={() => setRulesModalOpen(false)} className="rounded p-1 text-[#8b8fa3]">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              {modalError && (
                <div className="rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <div className="space-y-3 text-[12px]">
                {utilityRules?.map((r) => {
                  const ruleRoles = r.abnormalNotifyRoles ?? ['BUTLER'];
                  return (
                    <div key={r.id} className="space-y-2 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-4">
                      <div className="flex items-center justify-between">
                        <span className="text-[14px] font-semibold text-[#191b2e]">
                          {IOT_DEVICE_TYPE_LABELS[r.utilityType]}
                        </span>
                        <span className="font-mono text-[#245ce5]">
                          基础 ¥{r.basePrice} + 附加 ¥{r.surchargePrice}{' '}
                          {r.hotWaterPrice ? `· 热水 ¥${r.hotWaterPrice}` : ''}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-3 pt-1">
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={r.billOverduePowerOff}
                            onChange={(e) => void handleSaveRuleToggle(r, { billOverduePowerOff: e.target.checked })}
                          />
                          账单逾期 ({r.billOverdueDays}天) 自动断电
                        </label>
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={r.lowPowerProtectionEnabled}
                            onChange={(e) =>
                              void handleSaveRuleToggle(r, { lowPowerProtectionEnabled: e.target.checked })
                            }
                          />
                          夜间保电不拉闸 ({r.protectionStartHour}:00 - {r.protectionEndHour}:00)
                        </label>
                        {r.utilityType === 'COLD_WATER_METER' && (
                          <label className="inline-flex items-center gap-1.5 font-semibold text-[#9a5b10]">
                            <input
                              type="checkbox"
                              checked={r.controlElectricOnWaterDebt}
                              onChange={(e) =>
                                void handleSaveRuleToggle(r, { controlElectricOnWaterDebt: e.target.checked })
                              }
                            />
                            欠水费跨设备联动电表断电
                          </label>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 border-t border-[#e2e8f0] pt-2">
                        <span className="font-medium text-[#526077]">异常通知角色：</span>
                        {ALL_NOTIFY_ROLES.map((role) => (
                          <label key={role} className="inline-flex cursor-pointer items-center gap-1 text-[#191b2e]">
                            <input
                              type="checkbox"
                              checked={ruleRoles.includes(role)}
                              onChange={() =>
                                void handleSaveRuleToggle(r, {
                                  abnormalNotifyRoles: toggleRole(ruleRoles, role),
                                })
                              }
                            />
                            <span>{IOT_NOTIFY_ROLE_LABELS[role]}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Vendor Account & Catalog Modal */}
        {vendorModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <div className="w-full max-w-lg space-y-4 rounded-[16px] border border-[#dce4ec] bg-white p-6 shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="text-[16px] font-semibold text-[#191b2e]">设备授权</h3>
                <button type="button" onClick={() => setVendorModalOpen(false)} className="rounded p-1 text-[#8b8fa3]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              {modalError && (
                <div className="rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <form onSubmit={(e) => void handleCreateVendor(e)} className="flex gap-2 text-[12px]">
                <MwSelect
                  size="md"
                  value={vendorForm.brandNo}
                  onChange={(e) => setVendorForm({ ...vendorForm, brandNo: e.target.value })}
                  className="min-w-[144px]"
                >
                  {brands?.map((b) => (
                    <option key={b.brandNo} value={b.brandNo}>
                      {b.brandNo} · {b.brandName}
                    </option>
                  ))}
                </MwSelect>
                <input
                  required
                  placeholder="授权账号别名"
                  value={vendorForm.accountAlias}
                  onChange={(e) => setVendorForm({ ...vendorForm, accountAlias: e.target.value })}
                  className="mw-input flex-1"
                />
                <button type="submit" className="mw-btn mw-btn-primary">
                  新增绑定
                </button>
              </form>
              <div className="max-h-56 space-y-2 overflow-y-auto text-[12px]">
                {vendorAccounts?.map((v) => {
                  const authBadge = IOT_AUTH_STATUS_LABELS[v.authStatus] || {
                    label: '已授权',
                    className: 'rounded-full bg-[#edf8f2] px-2 py-0.5 text-[11px] text-[#216c54]',
                  };
                  return (
                    <div
                      key={v.id}
                      className="flex items-center justify-between rounded-lg border border-[#dce4ec] bg-[#f8fbff] p-2.5"
                    >
                      <div>
                        <div className="font-semibold text-[#191b2e]">
                          {v.brandName} · {v.accountAlias}
                        </div>
                        <div className="text-[11px] text-[#8b8fa3]">品牌编号：{v.brandNo}</div>
                      </div>
                      <span className={authBadge.className}>{authBadge.label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Bind Single Device Modal */}
        {bindModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleBindDevice(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 shadow-2xl"
            >
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                {deviceTypeTab === 'SMART_LOCK'
                  ? '绑定门锁'
                  : deviceTypeTab === 'ELECTRICITY_METER'
                    ? '绑定电表'
                    : deviceTypeTab === 'GATEWAY_COLLECTOR'
                      ? '新增采集器'
                      : '绑定水表'}
              </h3>
              {modalError && (
                <div className="rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <MwSelect
                size="md"
                value={devForm.vendorAccountId || vendorAccounts?.[0]?.id || ''}
                onChange={(e) => setDevForm({ ...devForm, vendorAccountId: e.target.value })}
                className="w-full"
              >
                {vendorAccounts?.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.brandName} · {v.accountAlias}
                  </option>
                ))}
              </MwSelect>
              <MwSelect
                size="md"
                value={devForm.roomId || rooms?.[0]?.id || ''}
                onChange={(e) => setDevForm({ ...devForm, roomId: e.target.value })}
                className="w-full"
              >
                {rooms?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.houseCode} · {r.roomNumber}
                  </option>
                ))}
              </MwSelect>
              <input
                required
                placeholder="设备序列号 (如 ELEC-2026-001)"
                value={devForm.deviceSerialNo}
                onChange={(e) => setDevForm({ ...devForm, deviceSerialNo: e.target.value })}
                className="mw-input w-full font-mono"
              />
              <input
                placeholder="设备名称（选填）"
                value={devForm.deviceName}
                onChange={(e) => setDevForm({ ...devForm, deviceName: e.target.value })}
                className="mw-input w-full"
              />
              <div className="space-y-1.5 rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3 text-[12px]">
                <div className="font-medium text-[#191b2e]">异常通知对象角色（可多选）</div>
                <div className="flex flex-wrap gap-3">
                  {ALL_NOTIFY_ROLES.map((role) => (
                    <label key={role} className="inline-flex cursor-pointer items-center gap-1.5 text-[#334155]">
                      <input
                        type="checkbox"
                        checked={devForm.abnormalNotifyRoles.includes(role)}
                        onChange={() =>
                          setDevForm({
                            ...devForm,
                            abnormalNotifyRoles: toggleRole(devForm.abnormalNotifyRoles, role),
                          })
                        }
                      />
                      <span>{IOT_NOTIFY_ROLE_LABELS[role]}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setBindModalOpen(false)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  确认绑定
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Utility Enforcement Inspection Modal */}
        {enforceModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleRunEnforce(e)}
              className="w-full max-w-2xl space-y-4 rounded-[16px] border border-[#dce4ec] bg-white p-6 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-[16px] font-semibold text-[#191b2e]">欠费断电检查</h3>
                  <p className="text-[12px] text-[#647189]">
                    联合检查「以电控水欠水费」「逾期账单天数」「合同到期断电」三类触发条件，并严格校验夜间保电时段窗口
                  </p>
                </div>
                <button type="button" onClick={() => setEnforceModalOpen(false)} className="rounded p-1 text-[#8b8fa3]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              {modalError && (
                <div className="rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-3.5 text-[12px]">
                <label className="flex items-center gap-2">
                  <span>巡检模拟时段 (0–23点)</span>
                  <MwSelect
                    size="sm"
                    value={enforceHour}
                    onChange={(e) => setEnforceHour(e.target.value)}
                    className="min-w-[180px]"
                  >
                    {[9, 10, 14, 16, 18, 22, 2].map((h) => (
                      <option key={h} value={String(h)}>
                        {h}:00 {h >= 18 || h < 9 ? '(夜间保电时段)' : '(日间可执行时段)'}
                      </option>
                    ))}
                  </MwSelect>
                </label>
                <label className="inline-flex items-center gap-1.5 font-medium text-[#191b2e]">
                  <input
                    type="checkbox"
                    checked={enforceDryRun}
                    onChange={(e) => setEnforceDryRun(e.target.checked)}
                  />
                  仅试算预演 (不实际拉闸)
                </label>
                <button type="submit" className="mw-btn mw-btn-primary ml-auto">
                  {enforceDryRun ? '运行风控预演' : '立即执行断电巡检'}
                </button>
              </div>

              {enforceResult && (
                <div className="space-y-3 text-[12px]">
                  <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-[#dce4ec] bg-white px-3.5 py-2.5">
                    <span>
                      模拟时间：<b>{enforceResult.currentHour}:00</b>
                    </span>
                    <span>
                      保电窗口：<b>{enforceResult.protectionWindowLabel}</b>
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        enforceResult.inProtectionWindow ? 'bg-[#edf8f2] text-[#216c54]' : 'bg-[#fef7ec] text-[#9a5b10]'
                      }`}
                    >
                      {enforceResult.inProtectionWindow ? '保电窗口生效中（暂缓断电）' : '非保电窗口（允许联动拉闸）'}
                    </span>
                    <span className="ml-auto font-mono">
                      命中 {enforceResult.triggeredCount} · 执行 {enforceResult.executedCount} · 暂缓{' '}
                      {enforceResult.skippedCount}
                    </span>
                  </div>
                  <div className="max-h-56 overflow-y-auto rounded-[10px] border border-[#dce4ec]">
                    {enforceResult.actions.length === 0 ? (
                      <div className="p-5 text-center text-[#8b8fa3]">
                        当前供电电表均未命中欠费、以电控水或到期断电条件
                      </div>
                    ) : (
                      <table className="mw-qft-table">
                        <thead>
                          <tr>
                            <th>电表 / 房源</th>
                            <th>触发策略</th>
                            <th>处置结果</th>
                            <th>说明</th>
                          </tr>
                        </thead>
                        <tbody>
                          {enforceResult.actions.map((a) => (
                            <tr key={`${a.deviceSerialNo}-${a.trigger}`}>
                              <td className="font-mono">
                                {a.deviceSerialNo}
                                <div className="font-sans text-[11px] text-[#8b8fa3]">{a.roomLabel}</div>
                              </td>
                              <td className="font-medium text-[#9a5b10]">
                                {IOT_ENFORCE_TRIGGER_LABELS[a.trigger] ?? '规则触发'}
                              </td>
                              <td>
                                <span
                                  className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                                    a.outcome === 'SKIPPED_NIGHT_PROTECTION'
                                      ? 'bg-[#edf8f2] text-[#216c54]'
                                      : 'bg-[#fff6f5] text-[#a43e42]'
                                  }`}
                                >
                                  {a.outcome === 'SKIPPED_NIGHT_PROTECTION'
                                    ? '保电暂缓'
                                    : a.outcome === 'WOULD_POWER_OFF'
                                      ? '拟联动拉闸'
                                      : '已自动拉闸'}
                                </span>
                              </td>
                              <td className="text-[11px] text-[#4f5368]">{a.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              )}
            </form>
          </div>
        )}

        <MwConfirmDialog
          open={Boolean(unbindTarget)}
          title="确认解绑智能设备"
          description={`解除绑定「${unbindTarget?.deviceSerialNo ?? ''}」后，该房间门锁密码自动联动与水电拉合闸同步将停止，确认继续？`}
          confirmText="确认解绑"
          loading={unbinding}
          error={modalError}
          onConfirm={() => void handleConfirmUnbind()}
          onCancel={() => {
            if (!unbinding) {
              setModalError(null);
              setUnbindTarget(null);
            }
          }}
        />
      </div>
    </AppShell>
  );
}
