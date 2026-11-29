'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';
import { IotNotice, SelectFilter, TextFilter } from './iot-shared';

/**
 * 全房通「设备授权 → 授权账号 → 供应商品牌」下拉原文，顺序照采集记录。
 * 不从后端品牌表推导，避免品牌清单被本地数据裁剪。
 */
export const SUPPLIER_BRANDS = [
  '云丁',
  '超仪',
  '智房',
  '科技侠',
  '蜂电',
  '智房门锁',
  '领虎',
  '辰域',
  '创佳门锁',
  '慧享佳',
  '宜管家',
  '集社',
  '乐开',
  '凯迪仕',
  '科德',
  '全民认证',
  '久婵物联',
  '小之物联',
  '合众致达',
  '汉光',
  '雷优',
  '威流',
  '若禅',
  '安科瑞',
  '亿玛',
  '杨格',
  '华立',
] as const;

/**
 * 采集记录里的供应商品牌中文名与种子品牌编号的对应关系。
 * 接口返回的 brandName 带英文后缀（如「科技侠 (Sciener)」），不能拿中文名全等过滤。
 * 「智房」在种子里对应电水表 10003、新版 10015 与网关 10030 三类账号，必须一并命中；
 * 「智房门锁」10006 是独立品牌，不能被「智房」收入。
 */
const SUPPLIER_BRAND_NOS: Record<string, readonly string[]> = {
  云丁: ['10001'],
  超仪: ['10002'],
  智房: ['10003', '10015', '10030'],
  科技侠: ['10004'],
  蜂电: ['10005'],
  智房门锁: ['10006'],
  领虎: ['10007'],
  辰域: ['10013'],
  创佳门锁: ['10012'],
  慧享佳: ['10016'],
  宜管家: ['10017'],
  集社: ['10018'],
  乐开: ['10019'],
  凯迪仕: ['10020'],
  科德: ['10024'],
  全民认证: ['10025'],
  久婵物联: ['10028'],
  小之物联: ['10039'],
  合众致达: ['10042'],
  汉光: ['10043'],
  雷优: ['10044'],
  威流: ['10045'],
  若禅: ['10046'],
  安科瑞: ['10047'],
  亿玛: ['10048'],
  杨格: ['10049'],
  华立: ['10053'],
};

const SUPPLIER_BRAND_OPTIONS = [
  { value: '', label: '全部' },
  ...SUPPLIER_BRANDS.map((brand) => ({ value: SUPPLIER_BRAND_NOS[brand]?.[0] ?? brand, label: brand })),
];

const AUTH_COLUMNS = ['账号自定义名称', '供应商品牌', '供应商账号', '账号下设备数量', '授权日期', '授权状态', '操作'];

interface VendorAccount {
  id: string;
  brandNo?: string;
  brandName: string;
  accountAlias: string;
  authStatus?: string | null;
  createdAt?: string | null;
}

function supplierBrandFor(brandNo: string): { brand: string; brandNos: readonly string[] } | undefined {
  const brand = SUPPLIER_BRANDS.find((item) => SUPPLIER_BRAND_NOS[item].includes(brandNo));
  return brand ? { brand, brandNos: SUPPLIER_BRAND_NOS[brand] } : undefined;
}

function vendorBrandNameMatches(brandName: string, brand: string): boolean {
  // 「智房」的中文名前缀兜底不能命中独立的「智房门锁」品牌。
  if (brand === '智房') return brandName.startsWith('智房') && !brandName.startsWith('智房门锁');
  return brandName.startsWith(brand);
}

function vendorBrandMatches(row: VendorAccount, brandNo: string): boolean {
  const group = supplierBrandFor(brandNo);
  if (!group) return false;
  if (row.brandNo) return group.brandNos.includes(row.brandNo);
  // 兼容没有 brandNo 的历史数据：按品牌中文名前缀兜底，避免英文后缀导致漏筛。
  return vendorBrandNameMatches(row.brandName, group.brand);
}

export function IotDeviceAuthDialog({ onClose }: { onClose: () => void }) {
  const { profile } = useAuth();
  const [brandNo, setBrandNo] = useState('');
  const [aliasDraft, setAliasDraft] = useState('');
  const [alias, setAlias] = useState('');
  const [notice, setNotice] = useState('');

  const vendors = useQuery({
    queryKey: ['iot-vendor-accounts', profile?.companyId],
    enabled: Boolean(profile),
    retry: false,
    queryFn: async () => (await apiRequest<VendorAccount[]>('/api/v1/iot/vendor-accounts')).data,
  });

  const accounts = vendors.data ?? [];
  const rows = accounts.filter((row) => {
    if (brandNo && !vendorBrandMatches(row, brandNo)) return false;
    if (alias && !row.accountAlias.includes(alias)) return false;
    return true;
  });
  const failed = vendors.isError;
  const loaded = vendors.isSuccess;
  const noAccounts = loaded && accounts.length === 0;

  function reset() {
    setBrandNo('');
    setAliasDraft('');
    setAlias('');
    setNotice('');
  }

  return (
    <QftDetailModal
      open
      title="授权账号"
      maxWidthClass="max-w-4xl"
      headerActions={(
        <button
          type="button"
          className="mw-btn mw-btn-primary"
          onClick={() => setNotice('添加授权表单待采集')}
        >
          添加授权
        </button>
      )}
      onClose={onClose}
    >
      <div className="space-y-3 text-[13px]">
        {noAccounts && (
          <p className="text-[#526077]">当前还没有可用的授权账号，请先完成授权后再继续绑定门锁。</p>
        )}
        {failed && (
          <p role="alert" className="text-[#a43e42]">授权账号加载失败，请稍后重试。</p>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <SelectFilter
            label="供应商品牌"
            value={brandNo}
            options={SUPPLIER_BRAND_OPTIONS}
            onChange={(value) => { setBrandNo(value); setNotice(''); }}
          />
          <TextFilter
            label="账号自定义名称"
            value={aliasDraft}
            placeholder="请输入"
            onChange={setAliasDraft}
          />
          <button type="button" className="mw-btn mw-btn-primary" onClick={() => { setAlias(aliasDraft.trim()); setNotice(''); }}>
            搜索
          </button>
          <button type="button" className="mw-btn mw-btn-outline" onClick={reset}>
            重置
          </button>
        </div>
        <IotNotice text={notice} />
        <div className="overflow-x-auto">
          <table className="mw-qft-table">
            <thead>
              <tr>
                {AUTH_COLUMNS.map((column) => <th key={column}>{column}</th>)}
              </tr>
            </thead>
            <tbody>
              {!loaded && !failed ? (
                <tr>
                  <td colSpan={AUTH_COLUMNS.length} className="px-4 py-10 text-center text-[#8b8fa3]">正在加载...</td>
                </tr>
              ) : failed ? (
                <tr>
                  <td colSpan={AUTH_COLUMNS.length} className="px-4 py-10 text-center text-[#a43e42]">加载失败</td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={AUTH_COLUMNS.length} className="px-4 py-10 text-center text-[#8b8fa3]">暂无数据</td>
                </tr>
              ) : rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.accountAlias}</td>
                  <td>{row.brandName}</td>
                  <td>—</td>
                  <td>—</td>
                  <td>—</td>
                  <td>{row.authStatus?.trim() || '—'}</td>
                  <td>—</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </QftDetailModal>
  );
}

type ConfigSection = 'lock' | 'electricity' | 'water' | 'records';

const CONFIG_SECTIONS: Array<{ key: ConfigSection; label: string }> = [
  { key: 'lock', label: '门锁配置' },
  { key: 'electricity', label: '电表配置' },
  { key: 'water', label: '水表配置' },
  { key: 'records', label: '操作记录' },
];

export const HARDWARE_CONFIG_TITLE = '智能硬件配置（支持科技侠、智房门锁、智房联网锁、创佳门锁、慧享佳，其他品牌将陆续支持，敬请期待）';

function ConfigRadio({
  name,
  label,
  options,
  value,
  onChange,
}: {
  name: string;
  label: string;
  options: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <fieldset className="space-y-1" data-qft-config-radio={label}>
      <legend className="text-[12px] text-[#526077]">{label}</legend>
      <div className="flex flex-wrap gap-3">
        {options.map((option) => (
          <label key={option} className="flex items-center gap-1">
            <input
              type="radio"
              name={name}
              checked={value === option}
              onChange={() => onChange(option)}
            />
            {option}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function NumberLine({
  label,
  suffix,
  value,
  onChange,
}: {
  label: string;
  suffix: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[12px] text-[#526077]">{label}</span>
      <input
        aria-label={label}
        value={value}
        placeholder="请输入"
        onChange={(event) => onChange(event.target.value)}
        className="mw-input w-28"
      />
      <span className="text-[12px] text-[#526077]">{suffix}</span>
    </div>
  );
}

export function IotHardwareConfigDialog({ onClose }: { onClose: () => void }) {
  const [section, setSection] = useState<ConfigSection>('lock');
  const [notice, setNotice] = useState('');
  const [lockOverdue, setLockOverdue] = useState('不冻结密码指纹IC卡');
  const [lockSendScene, setLockSendScene] = useState('不自动发送');
  const [lockReason, setLockReason] = useState(false);
  const [price, setPrice] = useState('');
  const [electricPrice, setElectricPrice] = useState('');
  const [surcharge, setSurcharge] = useState('');
  const [electricOverdue, setElectricOverdue] = useState('');
  const [overdueDays, setOverdueDays] = useState('');
  const [contractExpire, setContractExpire] = useState('');
  const [maxPower, setMaxPower] = useState('');
  const [electricPayModel, setElectricPayModel] = useState('');
  const [registerClear, setRegisterClear] = useState('');
  const [checkoutClear, setCheckoutClear] = useState('');
  const [vacantMinutes, setVacantMinutes] = useState('');
  const [minRecharge, setMinRecharge] = useState('');
  const [overdraft, setOverdraft] = useState('');
  const [powerOffAt, setPowerOffAt] = useState('');
  const [powerOffStart, setPowerOffStart] = useState('');
  const [powerOffEnd, setPowerOffEnd] = useState('');
  const [lowNoticeAt, setLowNoticeAt] = useState('');
  const [coldWaterPrice, setColdWaterPrice] = useState('');
  const [hotWaterPrice, setHotWaterPrice] = useState('');
  const [waterPayModel, setWaterPayModel] = useState('');
  const [waterAbnormal, setWaterAbnormal] = useState('');
  const [recordStart, setRecordStart] = useState('');
  const [recordEnd, setRecordEnd] = useState('');

  function pending(message: string) {
    setNotice(message);
  }

  return (
    <QftDetailModal
      open
      title={HARDWARE_CONFIG_TITLE}
      maxWidthClass="max-w-5xl"
      onClose={onClose}
    >
      <div className="flex min-h-[520px] gap-4 text-[13px]">
        <nav aria-label="智能硬件配置左侧菜单" className="w-32 shrink-0 space-y-1 border-r border-[#edf1f7] pr-3">
          {CONFIG_SECTIONS.map((item) => (
            <button
              key={item.key}
              type="button"
              data-qft-config-nav={item.label}
              aria-pressed={section === item.key}
              onClick={() => { setSection(item.key); setNotice(''); }}
              className={`block w-full rounded-[6px] px-2 py-1.5 text-left ${
                section === item.key ? 'bg-[#e8eefc] font-semibold text-[#245ce5]' : 'text-[#526077]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1 space-y-3">
          <IotNotice text={notice} />
          {section === 'lock' && (
            <>
              <section className="space-y-2">
                <h3 className="font-semibold">自动冻结键盘密码、蓝牙钥匙、指纹、IC卡</h3>
                <p className="text-[12px] text-[#647189]">
                  是否支持自动冻结请以当前门锁型号为准。智房门锁当前不支持自动冻结键盘密码；需冻结或解冻时，请使用全房通 App 打开蓝牙后到门锁附近操作。
                </p>
                <ConfigRadio
                  name="lock-overdue"
                  label="租客账单逾期"
                  value={lockOverdue}
                  onChange={setLockOverdue}
                  options={['自动冻结密码指纹IC卡', '不冻结密码指纹IC卡']}
                />
              </section>
              <section className="space-y-2">
                <h3 className="font-semibold">自动发送键盘密码、蓝牙钥匙</h3>
                <ConfigRadio
                  name="lock-send"
                  label="自动发送场景"
                  value={lockSendScene}
                  onChange={setLockSendScene}
                  options={['支付完押金和第一期租金账单', '登记租客且审批完成', '按每期支付账单发送', '不自动发送']}
                />
                <p className="text-[12px] text-[#647189]">自动发送场景说明 6 条待采集。</p>
              </section>
              <section className="space-y-2">
                <h3 className="font-semibold">开锁原因</h3>
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={lockReason} onChange={(event) => setLockReason(event.target.checked)} />
                  临时密码、蓝牙开锁须记录开锁原因
                </label>
                <button type="button" className="text-[12px] text-[#245ce5]" onClick={() => pending('开锁原因示例图待采集')}>
                  查看示例图
                </button>
              </section>
            </>
          )}
          {section === 'electricity' && (
            <>
              <section className="space-y-2">
                <h3 className="font-semibold">电价设置</h3>
                <p className="text-[12px] text-[#526077]">全局电价设置</p>
                <NumberLine label="价格" suffix="元/度" value={price} onChange={setPrice} />
                <NumberLine label="电价" suffix="元/度" value={electricPrice} onChange={setElectricPrice} />
                <NumberLine label="附加费" suffix="元/度" value={surcharge} onChange={setSurcharge} />
                <p className="text-[12px] text-[#647189]">全局默认价格，如有特殊价格请去房间内单独设置</p>
                <button type="button" className="text-[12px] text-[#245ce5]" onClick={() => pending('按小区/项目设置电价待采集')}>
                  如需按小区/项目设置，请点击
                </button>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="mw-btn mw-btn-outline" onClick={() => pending('阶梯电价设置待采集')}>设置阶梯电价</button>
                  <button type="button" className="mw-btn mw-btn-outline" onClick={() => pending('峰谷电价设置待采集')}>设置峰谷电价</button>
                </div>
              </section>
              <section className="space-y-2">
                <h3 className="font-semibold">其他设置</h3>
                <div className="flex flex-wrap items-center gap-3">
                  <ConfigRadio
                    name="electric-overdue"
                    label="租客账单逾期"
                    value={electricOverdue}
                    onChange={setElectricOverdue}
                    options={['自动断电', '不自动断电']}
                  />
                  <NumberLine label="逾期宽限" suffix="天" value={overdueDays} onChange={setOverdueDays} />
                </div>
                <ConfigRadio
                  name="contract-expire"
                  label="租客合同到期"
                  value={contractExpire}
                  onChange={setContractExpire}
                  options={['自动断电', '不自动断电']}
                />
                <NumberLine label="最大功率超过" suffix="KW 后将自动断电" value={maxPower} onChange={setMaxPower} />
                <ConfigRadio
                  name="electric-pay"
                  label="付费模式设置"
                  value={electricPayModel}
                  onChange={setElectricPayModel}
                  options={['充值预付费', '抄表后付费']}
                />
                <ConfigRadio
                  name="register-clear"
                  label="登记租客剩余电量"
                  value={registerClear}
                  onChange={setRegisterClear}
                  options={['自动清零', '不清零']}
                />
                <ConfigRadio
                  name="checkout-clear"
                  label="退房后剩余电量"
                  value={checkoutClear}
                  onChange={setCheckoutClear}
                  options={['自动清零', '不清零']}
                />
                <NumberLine label="空房用电时长超过" suffix="分钟后自动断电" value={vacantMinutes} onChange={setVacantMinutes} />
                <NumberLine label="租客最低充值" suffix="元" value={minRecharge} onChange={setMinRecharge} />
                <NumberLine label="透支额度" suffix="度" value={overdraft} onChange={setOverdraft} />
                <NumberLine label="剩余电量小于等于" suffix="度，度自动断电，同时发送一次短信给租客提醒" value={powerOffAt} onChange={setPowerOffAt} />
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12px] text-[#526077]">低电量不断电时段</span>
                  <input aria-label="低电量不断电时段开始" value={powerOffStart} placeholder="请输入" onChange={(event) => setPowerOffStart(event.target.value)} className="mw-input w-24" />
                  <span className="text-[12px] text-[#526077]">至次日</span>
                  <input aria-label="低电量不断电时段结束" value={powerOffEnd} placeholder="请输入" onChange={(event) => setPowerOffEnd(event.target.value)} className="mw-input w-24" />
                </div>
                <NumberLine label="剩余电量低于" suffix="度（短信、小程序、公众号充值提醒）" value={lowNoticeAt} onChange={setLowNoticeAt} />
                <p className="text-[12px] text-[#647189]">其他说明 4 条待采集。</p>
              </section>
            </>
          )}
          {section === 'water' && (
            <>
              <section className="space-y-2">
                <h3 className="font-semibold">水价设置</h3>
                <p className="text-[12px] text-[#526077]">全局水价设置</p>
                <NumberLine label="冷水" suffix="元/吨" value={coldWaterPrice} onChange={setColdWaterPrice} />
                <NumberLine label="热水" suffix="元/吨" value={hotWaterPrice} onChange={setHotWaterPrice} />
              </section>
              <section className="space-y-2">
                <h3 className="font-semibold">其他设置</h3>
                <ConfigRadio
                  name="water-pay"
                  label="付费模式设置"
                  value={waterPayModel}
                  onChange={setWaterPayModel}
                  options={['充值预付费', '抄表后付费']}
                />
                <ConfigRadio
                  name="water-abnormal"
                  label="当日水表使用异常"
                  value={waterAbnormal}
                  onChange={setWaterAbnormal}
                  options={['开启', '关闭']}
                />
              </section>
            </>
          )}
          {section === 'records' && (
            <section className="space-y-3">
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex items-center gap-1 text-[12px] text-[#526077]">
                  <span>操作日期</span>
                  <input aria-label="操作日期开始" type="date" value={recordStart} onChange={(event) => setRecordStart(event.target.value)} className="mw-input w-36" />
                  <span>至</span>
                  <input aria-label="操作日期结束" type="date" value={recordEnd} onChange={(event) => setRecordEnd(event.target.value)} className="mw-input w-36" />
                </label>
                <SelectFilter label="操作模块" value="" disabled placeholder="待采集" options={[]} />
                <SelectFilter label="操作类型" value="" disabled placeholder="待采集" options={[]} />
                <button type="button" className="mw-btn mw-btn-primary" onClick={() => pending('操作记录筛选待采集')}>搜索</button>
                <button
                  type="button"
                  className="mw-btn mw-btn-outline"
                  onClick={() => { setRecordStart(''); setRecordEnd(''); setNotice(''); }}
                >
                  重置
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      {['操作时间', '操作人', '操作模块', '操作类型', '备注'].map((column) => <th key={column}>{column}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td colSpan={5} className="px-4 py-10 text-center text-[#8b8fa3]">暂无数据</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2 border-t border-[#edf1f7] pt-3">
        <button type="button" className="mw-btn mw-btn-outline" onClick={onClose}>取消</button>
        <button
          type="button"
          className="mw-btn mw-btn-primary"
          onClick={() => pending('当前配置已保留在界面，保存接口与生效逻辑待采集，未下发控制指令。')}
        >
          保存当前配置
        </button>
      </div>
    </QftDetailModal>
  );
}