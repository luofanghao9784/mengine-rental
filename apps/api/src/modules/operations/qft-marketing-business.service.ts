import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import { addMoney, compareMoney, encryptPii, maskPhone, subMoney, toDecimal, toMoneyStr } from '@mengine/domain-rules';
import type { Prisma, QuotaType } from '@mengine/database';
import {
  assertContractOperationalInScope,
  assertRoomOperationalInScope,
  assertStoreIdInTenantScope,
  buildContractOperationalScopeWhere,
  buildPrimaryRoomOperationalScopeWhere,
  isStoreIdInTenantScope,
  isUnrestrictedScope,
} from '../../common/data-scope.helper';
import { buildQftExcelBuffer } from '../../common/excel.util';
import { DomainHttpException } from '../../common/http-envelope';
import { appendAuditLog } from '../../common/outbox.service';
import { defaultWorkStoreId, workStoreWhere } from '../../common/work-context';
import type { TenantContext } from '../../common/tenant.context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';

export interface ChannelCatalogItem {
  channelCode: string;
  channelName: string;
  providerBadge: string;
  description: string;
}

const PROMOTION_CHANNEL_CATALOG: ChannelCatalogItem[] = [
  {
    channelCode: 'CHANNEL_58',
    channelName: '58 同城房产',
    providerBadge: '主流端口',
    description: '支持合租/整租标准房源一键发房、实时改价同步与线索回流。',
  },
  {
    channelCode: 'BRAND_58',
    channelName: '58 品牌馆',
    providerBadge: '品牌公寓',
    description: '集中式长租品牌专属旗舰馆展示与品牌核验房源分发。',
  },
  {
    channelCode: 'BEIKE',
    channelName: '贝壳找房 / 链家发房',
    providerBadge: '真房源通道',
    description: '对接真房源验真体系，签约自动下架与房价一致性巡检。',
  },
  {
    channelCode: 'XIANYU',
    channelName: '闲鱼租房',
    providerBadge: '轻量流量',
    description: '面向年轻租客群体快速同步图文视频房源与免中介标签。',
  },
  {
    channelCode: 'FANG',
    channelName: '房天下',
    providerBadge: '门户渠道',
    description: '支持按门店绑定商户账号，定时同步空置可租房态。',
  },
  {
    channelCode: 'JIANRONG',
    channelName: '建融家园',
    providerBadge: '银企合作',
    description: '建行长租住房金融生态联合发房通道，支持备案同步。',
  },
  {
    channelCode: 'CHUFANGTONG',
    channelName: '出房通联合分发',
    providerBadge: '全房通联运',
    description: '一站式多渠道聚合分发与预约咨询线索统一回流工作台。',
  },
];

export interface StoreSkuItem {
  skuCode: string;
  orderCategory: 'ONLINE_STORE' | 'RECHARGE';
  skuName: string;
  subTitle: string;
  specLabel: string;
  unitPrice: string;
  unitLabel: string;
  quotaType: QuotaType | null;
  quotaPerUnit: number;
  tag: string;
}

const ONLINE_STORE_SKUS: StoreSkuItem[] = [
  {
    skuCode: 'HARDWARE_LOCK_NB01',
    orderCategory: 'ONLINE_STORE',
    skuName: '全房通优选 NB-IoT 联网密码门锁',
    subTitle: '支持临时密码、租客授权时段、离店自动失效及门锁电量上报',
    specLabel: '含标准锁体安装及 3 年通讯流量卡',
    unitPrice: '399.00',
    unitLabel: '把',
    quotaType: null,
    quotaPerUnit: 0,
    tag: '热销智能锁',
  },
  {
    skuCode: 'HARDWARE_ELEC_4G',
    orderCategory: 'ONLINE_STORE',
    skuName: '导轨式 4G 预付费智能分体电表',
    subTitle: '欠费自动拉闸（支持夜间保电时段），在线购电自动生成账单',
    specLabel: '单相 60A 直连 4G 物联网版',
    unitPrice: '189.00',
    unitLabel: '台',
    quotaType: null,
    quotaPerUnit: 0,
    tag: '水电计费',
  },
  {
    skuCode: 'HARDWARE_WATER_COLD',
    orderCategory: 'ONLINE_STORE',
    skuName: '远传光电直读冷水表（DN15）',
    subTitle: '定时自动抄表，适配集中式公寓与合租公摊分账场景',
    specLabel: 'DN15 IP68 防水脉冲+NB 双模',
    unitPrice: '215.00',
    unitLabel: '只',
    quotaType: null,
    quotaPerUnit: 0,
    tag: '水务硬件',
  },
  {
    skuCode: 'HARDWARE_GATEWAY_PRO',
    orderCategory: 'ONLINE_STORE',
    skuName: '企业级 Zigbee + 4G 多协议网关采集器',
    subTitle: '单台稳定挂载 64 台门锁与水电表，支持断网本地策略续航',
    specLabel: '金属机身 + PoE 供电口',
    unitPrice: '320.00',
    unitLabel: '台',
    quotaType: null,
    quotaPerUnit: 0,
    tag: '网关中台',
  },
  {
    skuCode: 'SAAS_SIGN_PACK_500',
    orderCategory: 'ONLINE_STORE',
    skuName: 'CA 电子签章企业尊享 500 份权益包',
    subTitle: '含租客/房东/企业三方合同在线签署、实名签章及存证回执',
    specLabel: '下单支付即刻写入电子合同配额',
    unitPrice: '750.00',
    unitLabel: '套',
    quotaType: 'ELECTRONIC_CONTRACT',
    quotaPerUnit: 500,
    tag: '电子签约',
  },
  {
    skuCode: 'SAAS_RISK_VERIFY_300',
    orderCategory: 'ONLINE_STORE',
    skuName: '租客实名核验 + 人脸识别合规套件',
    subTitle: '公安三要素核验 + 微信端活体签约防冒签风控组合包',
    specLabel: '含 300 次实名认证配额增量',
    unitPrice: '120.00',
    unitLabel: '套',
    quotaType: 'REALNAME_CERT',
    quotaPerUnit: 300,
    tag: '实名风控',
  },
];

const RECHARGE_SKUS: StoreSkuItem[] = [
  {
    skuCode: 'SMS_PACK_1000',
    orderCategory: 'RECHARGE',
    skuName: 'SaaS 通知短信 1,000 条充值包',
    subTitle: '用于交租提醒、水电告警、电子合同签署通知与密码下发',
    specLabel: '+1,000 条短信配额（单价 ¥0.05/条）',
    unitPrice: '50.00',
    unitLabel: '包',
    quotaType: 'SMS_COUNT',
    quotaPerUnit: 1000,
    tag: '短信充值',
  },
  {
    skuCode: 'SMS_PACK_5000',
    orderCategory: 'RECHARGE',
    skuName: 'SaaS 通知短信 5,000 条大客户包',
    subTitle: '大促群发、批量催收及智能锁密码通知通用，长期有效',
    specLabel: '+5,000 条短信配额（单价 ¥0.044/条）',
    unitPrice: '220.00',
    unitLabel: '包',
    quotaType: 'SMS_COUNT',
    quotaPerUnit: 5000,
    tag: '超值推荐',
  },
  {
    skuCode: 'ECONTRACT_PACK_200',
    orderCategory: 'RECHARGE',
    skuName: '电子合同签署 200 份加购包',
    subTitle: '慧签约 / 上上签适配器直扣额度，签署失败自动退回额度',
    specLabel: '+200 份电子合同配额',
    unitPrice: '360.00',
    unitLabel: '包',
    quotaType: 'ELECTRONIC_CONTRACT',
    quotaPerUnit: 200,
    tag: '签约续费',
  },
  {
    skuCode: 'ROOM_CAPACITY_100',
    orderCategory: 'RECHARGE',
    skuName: 'SaaS 管理房间数 +100 间扩容包',
    subTitle: '按在租与可租活跃房源池核减，支持合租拆间与集中式楼栋',
    specLabel: '+100 间房间配额',
    unitPrice: '600.00',
    unitLabel: '包',
    quotaType: 'ROOM_COUNT',
    quotaPerUnit: 100,
    tag: '房源扩容',
  },
  {
    skuCode: 'FACE_VERIFY_500',
    orderCategory: 'RECHARGE',
    skuName: '高敏操作人脸识别 500 次核验包',
    subTitle: '员工授权、改价、退房核销高敏登录认证及微信租客刷脸认证',
    specLabel: '+500 次人脸识别配额',
    unitPrice: '180.00',
    unitLabel: '包',
    quotaType: 'FACE_RECOGNITION',
    quotaPerUnit: 500,
    tag: '安全风控',
  },
  {
    skuCode: 'REALNAME_CERT_500',
    orderCategory: 'RECHARGE',
    skuName: '实名认证 + 背调 500 次充值包',
    subTitle: '支持签约前身份证二要素/三要素实时实名校验',
    specLabel: '+500 次实名认证配额',
    unitPrice: '150.00',
    unitLabel: '包',
    quotaType: 'REALNAME_CERT',
    quotaPerUnit: 500,
    tag: '实名认证',
  },
];

export interface AppMarketCatalogItem {
  appCode: string;
  appName: string;
  appCategory: string;
  providerName: string;
  pricingMode: string;
  description: string;
  highlights: string[];
}

const APP_MARKET_CATALOG: AppMarketCatalogItem[] = [
  {
    appCode: 'APP_CA_ECONTRACT',
    appName: 'CA 电子签章联运引擎',
    appCategory: '合规签约',
    providerName: '慧签约 / 上上签适配器',
    pricingMode: '按份扣减电子合同配额',
    description: '多法人主体公章备案、富文本条款变量渲染、签前预览与防重签幂等控制。',
    highlights: ['三方同步存证', '退房确认线上签字', '未签自动撤回'],
  },
  {
    appCode: 'APP_WECHAT_MINI_PORTAL',
    appName: '微信租客/房东双端微店',
    appCategory: '获客服务',
    providerName: '明擎官方微生态',
    pricingMode: '企业版免费赠送',
    description: '租客在线找房、看房预约、交租、报修、投诉与满意度评价全闭环服务入口。',
    highlights: ['自助扫码缴租', '线上退房申请', '房东月结账单'],
  },
  {
    appCode: 'APP_IOT_HYBRID_HUB',
    appName: '32 品牌智能锁/水电表物联中台',
    appCategory: '智能硬件',
    providerName: '明擎 IoT 适配器中心',
    pricingMode: '按设备接入数计费',
    description: '聚合科技侠、智房、果加、云丁、蛋贝等 32 品牌网关门锁水电表统一指令编排。',
    highlights: ['超期自动冻结密码', '夜间保电防护窗口', '异常设备一键巡检'],
  },
  {
    appCode: 'APP_OCR_ID_CERT',
    appName: '身份证 / 产权证 OCR 核验',
    appCategory: '风控核验',
    providerName: '公安联网核验适配器',
    pricingMode: '按实名认证配额计费',
    description: '拍证件照自动识别姓名身份证号、银行卡开户行及产权证明关键字段。',
    highlights: ['签约一键回填', '黑名单自动拦截', '密文落库脱敏'],
  },
  {
    appCode: 'APP_TAX_E_INVOICE',
    appName: '企业电子发票税控直连插件',
    appCategory: '财税合规',
    providerName: '诺诺 / 百旺税控适配器',
    pricingMode: '按法人主体年费 ¥1,200/年',
    description: '租客在线申请开票直通财务开票审核，红冲蓝票台账与流水账实时核销关联。',
    highlights: ['多税号开票抬头', '开票状态同步微店', '批量红冲追踪'],
  },
  {
    appCode: 'APP_MULTI_CHANNEL_SYNC',
    appName: '58/贝壳/闲鱼全网推房聚合',
    appCategory: '营销获客',
    providerName: '全房通渠道联运中心',
    pricingMode: '按平台账号授权免费开通',
    description: '一次维护房源图片视频与定价，一键多平台分发并自动随租约状态上下架。',
    highlights: ['合规敏感词过滤', '调价秒级同步', '咨询线索回流CRM'],
  },
  {
    appCode: 'APP_GOV_SUPERVISION',
    appName: '住建资金监管自动报送插件',
    appCategory: '政务监管',
    providerName: '地方住建专户适配器',
    pricingMode: '城市监管项目专项开通',
    description: '支持上海、杭州、深圳等重点城市押金及长周期租金自动备案报送与分期解冻。',
    highlights: ['监管回执存证', '解冻额度防超支校验', '异常重报跟踪'],
  },
  {
    appCode: 'APP_BANK_PAYOUT_LINK',
    appName: '财务银企直连代付对账',
    appCategory: '资金清分',
    providerName: '聚合支付与四级代付中台',
    pricingMode: '按通道费率千分之二计费',
    description: '严格遵守 4 段代付守恒方程，支撑多门店收款钱包分账与房东批量代付回单。',
    highlights: ['多级审核不越权', '代付回单批量导出', '冻结金额严格隔离'],
  },
];

const QUOTA_LABEL_MAP: Record<QuotaType, string> = {
  ROOM_COUNT: '房间管理配额',
  SMS_COUNT: '通知短信配额',
  ELECTRONIC_CONTRACT: '电子合同签署',
  THIRD_PARTY_CONTRACT: '第三方合同份数',
  IMAGE_COUNT: '房源图片存储',
  FACE_RECOGNITION: '人脸核验次数',
  REALNAME_CERT: '实名认证次数',
  ROOM_VIDEO: '房源视频存储',
  PERSON_REPORT: '租客背调报告',
  INVOICE_SUBJECT: '开票法人主体',
};

function fmtDate(val: Date | null | undefined): string | null {
  if (!val) return null;
  return val.toISOString().slice(0, 10);
}

@Injectable()
export class QftMarketingBusinessService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private assertUnrestrictedForCompanyTemplate(tenant: TenantContext, message: string): void {
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, message);
    }
  }

  private async getAccessibleRoomIdSet(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    roomIds: Array<string | null | undefined>,
  ): Promise<Set<string>> {
    const unique = Array.from(new Set(roomIds.filter((id): id is string => Boolean(id))));
    if (unique.length === 0) return new Set();
    if (isUnrestrictedScope(tenant) && !workStoreWhere(tenant).storeId) return new Set(unique);
    const rows = await tx.room.findMany({
      where: { AND: [buildPrimaryRoomOperationalScopeWhere(tenant), { id: { in: unique } }] },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  private async getAccessibleContractIdSet(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    contractIds: Array<string | null | undefined>,
  ): Promise<Set<string>> {
    const unique = Array.from(new Set(contractIds.filter((id): id is string => Boolean(id))));
    if (unique.length === 0) return new Set();
    if (isUnrestrictedScope(tenant) && !workStoreWhere(tenant).storeId) return new Set(unique);
    const rows = await tx.contractTreaty.findMany({
      where: { AND: [buildContractOperationalScopeWhere(tenant), { id: { in: unique } }] },
      select: { id: true },
    });
    return new Set(rows.map((c) => c.id));
  }

  private isRecordInScope(
    tenant: TenantContext,
    record: { storeId?: string | null; creatorMemberId?: string | null; roomId?: string | null; contractId?: string | null },
    accessibleRoomIds: Set<string>,
    accessibleContractIds: Set<string>,
  ): boolean {
    const hasWorkFilter = !!workStoreWhere(tenant).storeId;
    if (hasWorkFilter && record.storeId && !isStoreIdInTenantScope(tenant, record.storeId)) return false;
    if (isUnrestrictedScope(tenant) && !hasWorkFilter) return true;
    if (record.roomId) {
      return accessibleRoomIds.has(record.roomId);
    }
    if (record.contractId) {
      return accessibleContractIds.has(record.contractId);
    }
    if (isUnrestrictedScope(tenant)) return isStoreIdInTenantScope(tenant, record.storeId);
    if (tenant.dataRange === 'SELF' || tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      return (
        record.creatorMemberId === tenant.memberId &&
        (tenant.dataRange !== 'SELF' || !record.storeId || isStoreIdInTenantScope(tenant, record.storeId))
      );
    }
    if (tenant.dataRange === 'GROUP') {
      return (
        Boolean(record.storeId && isStoreIdInTenantScope(tenant, record.storeId)) &&
        record.creatorMemberId === tenant.memberId
      );
    }
    if (record.storeId) {
      return isStoreIdInTenantScope(tenant, record.storeId);
    }
    return record.creatorMemberId === tenant.memberId;
  }

  private async assertScopedRecordAccess(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    record: { storeId?: string | null; creatorMemberId?: string | null; roomId?: string | null; contractId?: string | null },
    notFoundMessage: string,
  ): Promise<void> {
    const hasWorkFilter = !!workStoreWhere(tenant).storeId;
    if (hasWorkFilter && record.storeId) assertStoreIdInTenantScope(tenant, record.storeId, notFoundMessage);
    if (isUnrestrictedScope(tenant) && !hasWorkFilter) return;
    if (record.roomId) {
      await assertRoomOperationalInScope(tx, tenant, record.roomId, notFoundMessage);
      return;
    }
    if (record.contractId) {
      await assertContractOperationalInScope(tx, tenant, record.contractId, notFoundMessage);
      return;
    }
    const ok = this.isRecordInScope(tenant, record, new Set(), new Set());
    if (!ok) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
    }
  }

  // ============================================================================
  // 1. 营销推广 · 代金券 (活动台账 + 发放核销 + Excel导出)
  // ============================================================================

  async listCouponsOverview(
    tenant: TenantContext,
    query: { campaignId?: string; issueStatus?: string; status?: string; keyword?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const unrestricted = isUnrestrictedScope(tenant);
      const roomScopeWhere = buildPrimaryRoomOperationalScopeWhere(tenant);
      const [allCampaigns, allIssuesRaw, rooms] = await Promise.all([
        tx.marketingCouponCampaign.findMany({ orderBy: [{ createdAt: 'desc' }] }),
        tx.marketingCouponIssue.findMany({
          include: { campaign: { select: { campaignName: true, couponType: true, campaignCode: true } } },
          orderBy: [{ issuedAt: 'desc' }],
        }),
        tx.room.findMany({
          where: roomScopeWhere,
          include: { housing: { select: { doorNumber: true, community: { select: { communityName: true } } } } },
          orderBy: [{ houseCode: 'asc' }, { roomNumber: 'asc' }],
          take: 100,
        }),
      ]);

      const campaigns = unrestricted
        ? allCampaigns
        : allCampaigns.filter((c) => !c.storeId || isStoreIdInTenantScope(tenant, c.storeId));
      const accessibleRoomIds = await this.getAccessibleRoomIdSet(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        allIssuesRaw.map((i) => i.roomId),
      );
      const emptyContracts = new Set<string>();
      const allIssues = allIssuesRaw.filter((i) =>
        this.isRecordInScope(tenant, i, accessibleRoomIds, emptyContracts),
      );

      const kw = query.keyword?.trim().toLowerCase() ?? '';
      const filteredCampaigns = campaigns.filter((c) => {
        if (query.status && c.status !== query.status) return false;
        if (kw && !`${c.campaignCode} ${c.campaignName} ${c.remark ?? ''}`.toLowerCase().includes(kw)) return false;
        return true;
      });

      const filteredIssues = allIssues.filter((i) => {
        if (query.campaignId && i.campaignId !== query.campaignId) return false;
        if (query.issueStatus && i.issueStatus !== query.issueStatus) return false;
        if (
          kw &&
          !`${i.couponCode} ${i.recipientName} ${i.roomAddress} ${i.campaign.campaignName}`.toLowerCase().includes(kw)
        ) {
          return false;
        }
        return true;
      });

      const totalUsedDiscountAmount = allIssues
        .filter((i) => i.issueStatus === 'USED')
        .reduce((acc, i) => acc.plus(toDecimal(i.faceValue)), toDecimal('0'))
        .toDecimalPlaces(2)
        .toFixed(2);

      return {
        summary: {
          campaignCount: campaigns.length,
          activeCampaignCount: campaigns.filter((c) => c.status === 'ACTIVE').length,
          totalIssued: allIssues.length,
          totalUsed: allIssues.filter((i) => i.issueStatus === 'USED').length,
          unusedCount: allIssues.filter((i) => i.issueStatus === 'UNUSED').length,
          totalUsedDiscountAmount,
        },
        campaigns: filteredCampaigns.map((c) => ({
          id: c.id,
          storeId: c.storeId,
          campaignCode: c.campaignCode,
          campaignName: c.campaignName,
          couponType: c.couponType,
          faceValue: toMoneyStr(c.faceValue),
          minSpendAmount: toMoneyStr(c.minSpendAmount),
          totalQuota: c.totalQuota,
          issuedCount: c.issuedCount,
          usedCount: c.usedCount,
          remainingQuota: Math.max(0, c.totalQuota - c.issuedCount),
          applicableScope: c.applicableScope,
          validFrom: fmtDate(c.validFrom)!,
          validTo: fmtDate(c.validTo)!,
          status: c.status,
          approvalRequired: c.approvalRequired,
          remark: c.remark,
          createdByName: c.createdByName,
          createdAt: c.createdAt.toISOString(),
        })),
        issues: filteredIssues.map((i) => ({
          id: i.id,
          campaignId: i.campaignId,
          campaignCode: i.campaign.campaignCode,
          campaignName: i.campaign.campaignName,
          couponType: i.campaign.couponType,
          couponCode: i.couponCode,
          recipientName: i.recipientName,
          recipientPhoneMasked: i.recipientPhoneMasked,
          roomId: i.roomId,
          roomAddress: i.roomAddress,
          faceValue: toMoneyStr(i.faceValue),
          issueStatus: i.issueStatus,
          issuedByName: i.issuedByName,
          issuedAt: i.issuedAt.toISOString(),
          usedAt: i.usedAt ? i.usedAt.toISOString() : null,
          usedBillCode: i.usedBillCode,
          remark: i.remark,
        })),
        availableRooms: rooms.map((r) => ({
          id: r.id,
          label: `${r.housing.community.communityName} ${r.housing.doorNumber} · ${r.roomNumber}`,
          businessType: r.businessType,
          pricingAmount: toMoneyStr(r.pricingAmount),
        })),
      };
    });
  }

  async createCouponCampaign(
    tenant: TenantContext,
    input: {
      storeId?: string | null;
      campaignCode?: string;
      campaignName: string;
      couponType: 'CASH' | 'DISCOUNT' | 'RENT_FREE';
      faceValue: string;
      minSpendAmount: string;
      totalQuota: number;
      applicableScope: 'ALL' | 'JOINT' | 'WHOLE' | 'CENTRALIZED';
      validFrom: string;
      validTo: string;
      status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED';
      approvalRequired: boolean;
      remark?: string | null;
    },
  ) {
    if (input.validTo < input.validFrom) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '有效期截止日期不能早于开始日期');
    }
    this.assertUnrestrictedForCompanyTemplate(tenant, '仅企业级管理员可创建全公司代金券活动模板');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const code = input.campaignCode?.trim() || `DJQ-${Date.now().toString().slice(-8)}`;
      const created = await tx.marketingCouponCampaign.create({
        data: {
          companyId: tenant.companyId,
          storeId: input.storeId ?? null,
          campaignCode: code,
          campaignName: input.campaignName.trim(),
          couponType: input.couponType,
          faceValue: toMoneyStr(input.faceValue),
          minSpendAmount: toMoneyStr(input.minSpendAmount),
          totalQuota: input.totalQuota,
          applicableScope: input.applicableScope,
          validFrom: new Date(input.validFrom),
          validTo: new Date(input.validTo),
          status: input.status,
          approvalRequired: input.approvalRequired,
          remark: input.remark ?? null,
          createdByName: tenant.displayName,
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'MarketingCouponCampaign',
        entityId: created.id,
        actionCode: 'COUPON_CAMPAIGN_CREATE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { campaignCode: created.campaignCode, campaignName: created.campaignName, totalQuota: created.totalQuota },
      });
      return { id: created.id, campaignCode: created.campaignCode, status: created.status };
    });
  }

  async updateCouponCampaign(
    tenant: TenantContext,
    id: string,
    input: {
      campaignName?: string;
      couponType?: 'CASH' | 'DISCOUNT' | 'RENT_FREE';
      faceValue?: string;
      minSpendAmount?: string;
      totalQuota?: number;
      applicableScope?: 'ALL' | 'JOINT' | 'WHOLE' | 'CENTRALIZED';
      validFrom?: string;
      validTo?: string;
      status?: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED';
      approvalRequired?: boolean;
      remark?: string | null;
    },
  ) {
    this.assertUnrestrictedForCompanyTemplate(tenant, '仅企业级管理员可修改全公司代金券活动模板');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.marketingCouponCampaign.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '代金券活动不存在');
      }
      if (input.totalQuota !== undefined && input.totalQuota < existing.issuedCount) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          `总配额不能小于已发放数量（${existing.issuedCount}）`,
        );
      }
      const nextFrom = input.validFrom ? new Date(input.validFrom) : existing.validFrom;
      const nextTo = input.validTo ? new Date(input.validTo) : existing.validTo;
      if (nextTo < nextFrom) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '有效期截止日期不能早于开始日期');
      }
      const updated = await tx.marketingCouponCampaign.update({
        where: { id },
        data: {
          ...(input.campaignName !== undefined ? { campaignName: input.campaignName.trim() } : {}),
          ...(input.couponType !== undefined ? { couponType: input.couponType } : {}),
          ...(input.faceValue !== undefined ? { faceValue: toMoneyStr(input.faceValue) } : {}),
          ...(input.minSpendAmount !== undefined ? { minSpendAmount: toMoneyStr(input.minSpendAmount) } : {}),
          ...(input.totalQuota !== undefined ? { totalQuota: input.totalQuota } : {}),
          ...(input.applicableScope !== undefined ? { applicableScope: input.applicableScope } : {}),
          validFrom: nextFrom,
          validTo: nextTo,
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.approvalRequired !== undefined ? { approvalRequired: input.approvalRequired } : {}),
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
      });
      return { id: updated.id, status: updated.status, totalQuota: updated.totalQuota };
    });
  }

  async deleteCouponCampaign(tenant: TenantContext, id: string) {
    this.assertUnrestrictedForCompanyTemplate(tenant, '仅企业级管理员可删除全公司代金券活动模板');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.marketingCouponCampaign.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '代金券活动不存在');
      }
      if (existing.usedCount > 0) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '该代金券活动已有核销账单流水，禁止删除；请改为暂停或结束状态',
        );
      }
      await tx.marketingCouponCampaign.delete({ where: { id } });
      return { deleted: true, id };
    });
  }

  async issueCoupon(
    tenant: TenantContext,
    input: {
      campaignId: string;
      recipientName: string;
      recipientPhone: string;
      storeId?: string | null;
      roomId?: string | null;
      roomAddress: string;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const campaign = await tx.marketingCouponCampaign.findFirst({ where: { id: input.campaignId } });
      if (!campaign) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '代金券活动不存在');
      }
      if (!isUnrestrictedScope(tenant) && campaign.storeId && !isStoreIdInTenantScope(tenant, campaign.storeId)) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '代金券活动不存在或超出门店数据权限范围');
      }
      if (campaign.status !== 'ACTIVE') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅进行中（ACTIVE）的代金券活动才允许发放',
        );
      }
      if (campaign.issuedCount >= campaign.totalQuota) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.QUOTA_EXCEEDED, '该代金券活动发放配额已满');
      }

      let resolvedStoreId: string | null = input.storeId ?? null;
      if (input.roomId) {
        await assertRoomOperationalInScope(
          tx as unknown as Prisma.TransactionClient,
          tenant,
          input.roomId,
          '目标房间不存在或超出数据权限范围',
        );
        const room = await tx.room.findFirst({
          where: { id: input.roomId, deletedAt: null },
          select: { storeId: true },
        });
        if (room && !resolvedStoreId) {
          resolvedStoreId = room.storeId;
        }
      }
      if (resolvedStoreId) {
        assertStoreIdInTenantScope(tenant, resolvedStoreId, '目标门店不存在或超出数据权限范围');
      } else {
        resolvedStoreId = defaultWorkStoreId(tenant);
      }

      const couponCode = `CPN-${new Date().toISOString().slice(2, 7).replace('-', '')}-${Math.floor(1000 + Math.random() * 9000)}-${Date.now().toString().slice(-3)}`;
      const issue = await tx.marketingCouponIssue.create({
        data: {
          companyId: tenant.companyId,
          campaignId: campaign.id,
          storeId: resolvedStoreId,
          creatorMemberId: tenant.memberId,
          couponCode,
          recipientName: input.recipientName.trim(),
          recipientPhoneEncrypted: encryptPii(input.recipientPhone.trim()),
          recipientPhoneMasked: maskPhone(input.recipientPhone.trim()),
          roomId: input.roomId ?? null,
          roomAddress: input.roomAddress.trim(),
          faceValue: campaign.faceValue,
          issueStatus: 'UNUSED',
          issuedByName: tenant.displayName,
          remark: input.remark ?? null,
        },
      });

      await tx.marketingCouponCampaign.update({
        where: { id: campaign.id },
        data: { issuedCount: { increment: 1 } },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'MarketingCouponIssue',
        entityId: issue.id,
        actionCode: 'COUPON_ISSUE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { couponCode: issue.couponCode, recipientName: issue.recipientName, faceValue: toMoneyStr(issue.faceValue) },
      });

      return { id: issue.id, couponCode: issue.couponCode, issueStatus: issue.issueStatus };
    });
  }

  async useCoupon(
    tenant: TenantContext,
    id: string,
    input: { usedBillCode?: string | null; remark?: string | null },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const issue = await tx.marketingCouponIssue.findFirst({ where: { id } });
      if (!issue) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '代金券发放记录不存在');
      }
      await this.assertScopedRecordAccess(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        issue,
        '代金券发放记录不存在',
      );
      if (issue.issueStatus !== 'UNUSED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅未使用状态的代金券才允许核销',
        );
      }

      const updated = await tx.marketingCouponIssue.update({
        where: { id },
        data: {
          issueStatus: 'USED',
          usedAt: new Date(),
          usedBillCode: input.usedBillCode?.trim() || `ZD-COUPON-${Date.now().toString().slice(-6)}`,
          ...(input.remark ? { remark: input.remark } : {}),
        },
      });
      await tx.marketingCouponCampaign.update({
        where: { id: issue.campaignId },
        data: { usedCount: { increment: 1 } },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'MarketingCouponIssue',
        entityId: updated.id,
        actionCode: 'COUPON_USE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { couponCode: updated.couponCode, usedBillCode: updated.usedBillCode },
      });
      return { id: updated.id, issueStatus: updated.issueStatus, usedBillCode: updated.usedBillCode };
    });
  }

  async voidCoupon(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const issue = await tx.marketingCouponIssue.findFirst({ where: { id } });
      if (!issue) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '代金券发放记录不存在');
      }
      await this.assertScopedRecordAccess(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        issue,
        '代金券发放记录不存在',
      );
      if (issue.issueStatus !== 'UNUSED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅未使用状态的代金券才允许作废',
        );
      }
      const updated = await tx.marketingCouponIssue.update({
        where: { id },
        data: { issueStatus: 'VOIDED' },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'MarketingCouponIssue',
        entityId: updated.id,
        actionCode: 'COUPON_VOID',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { couponCode: updated.couponCode, issueStatus: updated.issueStatus },
      });
      return { id: updated.id, issueStatus: updated.issueStatus };
    });
  }

  async exportCouponIssuesXlsx(tenant: TenantContext, query: { campaignId?: string; issueStatus?: string; keyword?: string }) {
    const data = await this.listCouponsOverview(tenant, query);
    const statusMap: Record<string, string> = { UNUSED: '未使用', USED: '已核销', EXPIRED: '已过期', VOIDED: '已作废' };
    const headers = ['券码', '活动名称', '面额(元)', '领券人', '联系电话', '绑定房源', '状态', '发放人', '发放时间', '核销账单号', '备注'];
    const rows = data.issues.map((i) => [
      i.couponCode,
      i.campaignName,
      i.faceValue,
      i.recipientName,
      i.recipientPhoneMasked,
      i.roomAddress,
      statusMap[i.issueStatus] ?? i.issueStatus,
      i.issuedByName,
      i.issuedAt.slice(0, 19).replace('T', ' '),
      i.usedBillCode ?? '',
      i.remark ?? '',
    ]);
    return buildQftExcelBuffer(headers, rows, '代金券发放核销明细');
  }

  // ============================================================================
  // 2. 营销推广 · 房源推广 / 出房通 / 发房审核 (Clean-Room Adapter)
  // ============================================================================

  async listPromotionOverview(
    tenant: TenantContext,
    query: { channelCode?: string; publishStatus?: string; keyword?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const unrestricted = isUnrestrictedScope(tenant);
      const roomScopeWhere = buildPrimaryRoomOperationalScopeWhere(tenant);
      const [dbChannels, allListingsRaw, rooms] = await Promise.all([
        tx.marketingPromotionChannel.findMany({ orderBy: [{ createdAt: 'asc' }] }),
        tx.marketingPromotionListing.findMany({ orderBy: [{ createdAt: 'desc' }] }),
        tx.room.findMany({
          where: roomScopeWhere,
          include: { housing: { select: { doorNumber: true, community: { select: { communityName: true } } } } },
          orderBy: [{ houseCode: 'asc' }, { roomNumber: 'asc' }],
          take: 100,
        }),
      ]);

      const accessibleRoomIds = await this.getAccessibleRoomIdSet(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        allListingsRaw.map((l) => l.roomId),
      );
      const emptyContracts = new Set<string>();
      const listings = allListingsRaw.filter((l) =>
        this.isRecordInScope(tenant, l, accessibleRoomIds, emptyContracts),
      );

      const channelByCode = new Map(dbChannels.map((c) => [c.channelCode, c]));
      const channels = PROMOTION_CHANNEL_CATALOG.map((meta) => {
        const saved = channelByCode.get(meta.channelCode);
        const channelListings = listings.filter((l) => l.channelCode === meta.channelCode);
        return {
          channelCode: meta.channelCode,
          channelName: meta.channelName,
          providerBadge: meta.providerBadge,
          description: meta.description,
          accountName: saved?.accountName ?? null,
          appKeyMasked: saved?.appKeyMasked ?? null,
          authStatus: saved?.authStatus ?? 'UNBOUND',
          autoSyncPrice: saved?.autoSyncPrice ?? true,
          autoOffShelfWhenRented: saved?.autoOffShelfWhenRented ?? true,
          syncSummaryJson: saved?.syncSummaryJson ?? null,
          lastSyncedAt: saved?.lastSyncedAt ? saved.lastSyncedAt.toISOString() : null,
          publishedCount: channelListings.filter((l) => l.publishStatus === 'PUBLISHED').length,
          pendingAuditCount: channelListings.filter((l) => l.publishStatus === 'PENDING_AUDIT').length,
          viewsTotal: channelListings.reduce((acc, l) => acc + l.viewsCount, 0),
          inquiriesTotal: channelListings.reduce((acc, l) => acc + l.inquiriesCount, 0),
        };
      });

      const kw = query.keyword?.trim().toLowerCase() ?? '';
      const filteredListings = listings.filter((l) => {
        if (query.channelCode && l.channelCode !== query.channelCode) return false;
        if (query.publishStatus && l.publishStatus !== query.publishStatus) return false;
        if (kw && !`${l.title} ${l.roomAddress} ${l.channelName} ${l.externalListingId ?? ''}`.toLowerCase().includes(kw)) {
          return false;
        }
        return true;
      });

      return {
        summary: {
          boundChannelCount: channels.filter((c) => c.authStatus === 'AUTHORIZED' || c.authStatus === 'SANDBOX').length,
          publishedListingCount: listings.filter((l) => l.publishStatus === 'PUBLISHED').length,
          pendingAuditCount: listings.filter((l) => l.publishStatus === 'PENDING_AUDIT').length,
          totalViews: listings.reduce((acc, l) => acc + l.viewsCount, 0),
          totalInquiries: listings.reduce((acc, l) => acc + l.inquiriesCount, 0),
        },
        channels,
        listings: filteredListings.map((l) => ({
          id: l.id,
          roomId: l.roomId,
          channelCode: l.channelCode,
          channelName: l.channelName,
          externalListingId: l.externalListingId,
          title: l.title,
          roomAddress: l.roomAddress,
          businessType: l.businessType,
          listedPrice: toMoneyStr(l.listedPrice),
          publishStatus: l.publishStatus,
          auditRemark: l.auditRemark,
          viewsCount: l.viewsCount,
          inquiriesCount: l.inquiriesCount,
          publishedAt: l.publishedAt ? l.publishedAt.toISOString() : null,
          lastSyncedAt: l.lastSyncedAt ? l.lastSyncedAt.toISOString() : null,
        })),
        candidateRooms: rooms.map((r) => ({
          id: r.id,
          label: `${r.housing.community.communityName} ${r.housing.doorNumber} · ${r.roomNumber}`,
          businessType: r.businessType,
          leaseState: r.leaseState,
          pricingAmount: toMoneyStr(r.pricingAmount),
        })),
      };
    });
  }

  async upsertPromotionChannel(
    tenant: TenantContext,
    channelCode: string,
    input: {
      accountName: string;
      appKeyMasked?: string | null;
      authStatus: 'UNBOUND' | 'AUTHORIZED' | 'EXPIRED' | 'SANDBOX';
      autoSyncPrice: boolean;
      autoOffShelfWhenRented: boolean;
    },
  ) {
    this.assertUnrestrictedForCompanyTemplate(tenant, '仅企业级管理员可配置全公司推广渠道');
    const meta = PROMOTION_CHANNEL_CATALOG.find((c) => c.channelCode === channelCode);
    if (!meta) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, `未识别的推广渠道 ${channelCode}`);
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const saved = await tx.marketingPromotionChannel.upsert({
        where: { companyId_channelCode: { companyId: tenant.companyId, channelCode } },
        update: {
          accountName: input.accountName.trim(),
          appKeyMasked: input.appKeyMasked?.trim() || `${channelCode.toLowerCase()}_****_sandbox`,
          authStatus: input.authStatus,
          autoSyncPrice: input.autoSyncPrice,
          autoOffShelfWhenRented: input.autoOffShelfWhenRented,
        },
        create: {
          companyId: tenant.companyId,
          channelCode,
          channelName: meta.channelName,
          accountName: input.accountName.trim(),
          appKeyMasked: input.appKeyMasked?.trim() || `${channelCode.toLowerCase()}_****_sandbox`,
          authStatus: input.authStatus,
          autoSyncPrice: input.autoSyncPrice,
          autoOffShelfWhenRented: input.autoOffShelfWhenRented,
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'MarketingPromotionChannel',
        entityId: saved.id,
        actionCode: 'PROMOTION_CHANNEL_UPSERT',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { channelCode: saved.channelCode, authStatus: saved.authStatus },
      });
      return { id: saved.id, channelCode: saved.channelCode, authStatus: saved.authStatus };
    });
  }

  async syncPromotionChannel(tenant: TenantContext, channelCode: string) {
    this.assertUnrestrictedForCompanyTemplate(tenant, '仅企业级管理员可触发全公司推广渠道同步');
    const meta = PROMOTION_CHANNEL_CATALOG.find((c) => c.channelCode === channelCode);
    if (!meta) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, `未识别的推广渠道 ${channelCode}`);
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const now = new Date();
      const publishedListings = await tx.marketingPromotionListing.findMany({
        where: { channelCode, publishStatus: 'PUBLISHED' },
      });
      const receipt = `SYNC-${channelCode.slice(0, 4)}-${now.toISOString().slice(0, 10).replaceAll('-', '')}-${Date.now().toString().slice(-4)}`;
      const summaryJson = {
        onlineCount: publishedListings.length,
        lastReceipt: receipt,
        mode: 'CLEAN_ROOM_SANDBOX_ADAPTER',
      };

      const ch = await tx.marketingPromotionChannel.upsert({
        where: { companyId_channelCode: { companyId: tenant.companyId, channelCode } },
        update: {
          lastSyncedAt: now,
          syncSummaryJson: summaryJson as Prisma.InputJsonValue,
        },
        create: {
          companyId: tenant.companyId,
          channelCode,
          channelName: meta.channelName,
          accountName: `${meta.channelName}(沙箱联调账号)`,
          appKeyMasked: `${channelCode.toLowerCase()}_****_sandbox`,
          authStatus: 'SANDBOX',
          lastSyncedAt: now,
          syncSummaryJson: summaryJson as Prisma.InputJsonValue,
        },
      });

      if (publishedListings.length > 0) {
        await tx.marketingPromotionListing.updateMany({
          where: { channelCode, publishStatus: 'PUBLISHED' },
          data: { lastSyncedAt: now },
        });
      }

      return {
        channelCode: ch.channelCode,
        lastSyncedAt: now.toISOString(),
        syncedListingCount: publishedListings.length,
        receipt,
      };
    });
  }

  async createPromotionListing(
    tenant: TenantContext,
    input: {
      storeId?: string | null;
      roomId?: string | null;
      channelCode: string;
      title: string;
      roomAddress: string;
      businessType: 'JOINT' | 'WHOLE' | 'CENTRALIZED';
      listedPrice: string;
      publishStatus: 'DRAFT' | 'PENDING_AUDIT' | 'PUBLISHED';
      auditRemark?: string | null;
    },
  ) {
    const meta = PROMOTION_CHANNEL_CATALOG.find((c) => c.channelCode === input.channelCode);
    if (!meta) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, `未识别的推广渠道 ${input.channelCode}`);
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      let resolvedStoreId: string | null = input.storeId ?? null;
      if (input.roomId) {
        await assertRoomOperationalInScope(
          tx as unknown as Prisma.TransactionClient,
          tenant,
          input.roomId,
          '目标房间不存在或超出数据权限范围',
        );
        const room = await tx.room.findFirst({
          where: { id: input.roomId, deletedAt: null },
          select: { storeId: true },
        });
        if (room && !resolvedStoreId) {
          resolvedStoreId = room.storeId;
        }
      }
      if (resolvedStoreId) {
        assertStoreIdInTenantScope(tenant, resolvedStoreId, '目标门店不存在或超出数据权限范围');
      } else {
        resolvedStoreId = defaultWorkStoreId(tenant);
      }
      const now = new Date();
      const extId = `EXT-${input.channelCode.slice(0, 3)}-${Date.now().toString().slice(-6)}`;
      const created = await tx.marketingPromotionListing.create({
        data: {
          companyId: tenant.companyId,
          storeId: resolvedStoreId,
          creatorMemberId: tenant.memberId,
          roomId: input.roomId ?? null,
          channelCode: input.channelCode,
          channelName: meta.channelName,
          externalListingId: extId,
          title: input.title.trim(),
          roomAddress: input.roomAddress.trim(),
          businessType: input.businessType,
          listedPrice: toMoneyStr(input.listedPrice),
          publishStatus: input.publishStatus,
          auditRemark: input.auditRemark ?? null,
          publishedAt: input.publishStatus === 'PUBLISHED' ? now : null,
          lastSyncedAt: input.publishStatus === 'PUBLISHED' ? now : null,
        },
      });
      return { id: created.id, publishStatus: created.publishStatus, externalListingId: created.externalListingId };
    });
  }

  async auditPromotionListing(
    tenant: TenantContext,
    id: string,
    input: { decision: 'APPROVE' | 'REJECT'; auditRemark?: string | null },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.marketingPromotionListing.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '推广发房记录不存在');
      }
      await this.assertScopedRecordAccess(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        existing,
        '推广发房记录不存在',
      );
      const now = new Date();
      const updated = await tx.marketingPromotionListing.update({
        where: { id },
        data: {
          publishStatus: input.decision === 'APPROVE' ? 'PUBLISHED' : 'REJECTED',
          auditRemark: input.auditRemark ?? (input.decision === 'APPROVE' ? '发房审核通过并推送沙箱渠道' : '审核驳回，请补充实拍图'),
          publishedAt: input.decision === 'APPROVE' ? now : existing.publishedAt,
          lastSyncedAt: input.decision === 'APPROVE' ? now : existing.lastSyncedAt,
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'MarketingPromotionListing',
        entityId: updated.id,
        actionCode: `PROMOTION_LISTING_${input.decision}`,
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { title: updated.title, publishStatus: updated.publishStatus },
      });
      return { id: updated.id, publishStatus: updated.publishStatus };
    });
  }

  async offlinePromotionListing(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.marketingPromotionListing.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '推广发房记录不存在');
      }
      await this.assertScopedRecordAccess(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        existing,
        '推广发房记录不存在',
      );
      const updated = await tx.marketingPromotionListing.update({
        where: { id },
        data: { publishStatus: 'OFFLINE', lastSyncedAt: new Date() },
      });
      return { id: updated.id, publishStatus: updated.publishStatus };
    });
  }

  async deletePromotionListing(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.marketingPromotionListing.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '推广发房记录不存在');
      }
      await this.assertScopedRecordAccess(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        existing,
        '推广发房记录不存在',
      );
      await tx.marketingPromotionListing.delete({ where: { id } });
      return { deleted: true, id };
    });
  }

  // ============================================================================
  // 3. 营销推广 · 58 租客直签订单
  // ============================================================================

  async listTenant58Orders(tenant: TenantContext, query: { orderStatus?: string; keyword?: string }) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const roomScopeWhere = buildPrimaryRoomOperationalScopeWhere(tenant);
      const [allOrdersRaw, rooms] = await Promise.all([
        tx.marketingTenant58Order.findMany({ orderBy: [{ createdAt: 'desc' }] }),
        tx.room.findMany({
          where: roomScopeWhere,
          include: { housing: { select: { doorNumber: true, community: { select: { communityName: true } } } } },
          orderBy: [{ houseCode: 'asc' }, { roomNumber: 'asc' }],
          take: 100,
        }),
      ]);

      const accessibleRoomIds = await this.getAccessibleRoomIdSet(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        allOrdersRaw.map((o) => o.roomId),
      );
      const emptyContracts = new Set<string>();
      const allOrders = allOrdersRaw.filter((o) =>
        this.isRecordInScope(tenant, o, accessibleRoomIds, emptyContracts),
      );

      const kw = query.keyword?.trim().toLowerCase() ?? '';
      const filtered = allOrders.filter((o) => {
        if (query.orderStatus && o.orderStatus !== query.orderStatus) return false;
        if (kw && !`${o.orderNo} ${o.tenantName} ${o.roomAddress} ${o.contractNo ?? ''}`.toLowerCase().includes(kw)) {
          return false;
        }
        return true;
      });

      return {
        summary: {
          total: allOrders.length,
          pendingCount: allOrders.filter((o) => o.orderStatus === 'PENDING').length,
          confirmedCount: allOrders.filter((o) => o.orderStatus === 'CONFIRMED').length,
          signedCount: allOrders.filter((o) => o.orderStatus === 'SIGNED').length,
          cancelledCount: allOrders.filter((o) => o.orderStatus === 'CANCELLED').length,
        },
        items: filtered.map((o) => ({
          id: o.id,
          orderNo: o.orderNo,
          channelName: o.channelName,
          roomId: o.roomId,
          roomAddress: o.roomAddress,
          tenantName: o.tenantName,
          tenantPhoneMasked: o.tenantPhoneMasked,
          monthlyRent: toMoneyStr(o.monthlyRent),
          leaseMonths: o.leaseMonths,
          moveInDate: fmtDate(o.moveInDate),
          orderStatus: o.orderStatus,
          contractNo: o.contractNo,
          followNote: o.followNote,
          createdAt: o.createdAt.toISOString(),
        })),
        availableRooms: rooms.map((r) => ({
          id: r.id,
          label: `${r.housing.community.communityName} ${r.housing.doorNumber} · ${r.roomNumber}`,
          pricingAmount: toMoneyStr(r.pricingAmount),
        })),
      };
    });
  }

  async createTenant58Order(
    tenant: TenantContext,
    input: {
      storeId?: string | null;
      roomId?: string | null;
      roomAddress: string;
      tenantName: string;
      tenantPhone: string;
      monthlyRent: string;
      leaseMonths: number;
      moveInDate?: string | null;
      followNote?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      let resolvedStoreId: string | null = input.storeId ?? null;
      if (input.roomId) {
        await assertRoomOperationalInScope(
          tx as unknown as Prisma.TransactionClient,
          tenant,
          input.roomId,
          '目标房间不存在或超出数据权限范围',
        );
        const room = await tx.room.findFirst({
          where: { id: input.roomId, deletedAt: null },
          select: { storeId: true },
        });
        if (room && !resolvedStoreId) {
          resolvedStoreId = room.storeId;
        }
      }
      if (resolvedStoreId) {
        assertStoreIdInTenantScope(tenant, resolvedStoreId, '目标门店不存在或超出数据权限范围');
      } else {
        resolvedStoreId = defaultWorkStoreId(tenant);
      }
      const orderNo = `WB58-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${Date.now().toString().slice(-4)}`;
      const created = await tx.marketingTenant58Order.create({
        data: {
          companyId: tenant.companyId,
          storeId: resolvedStoreId,
          creatorMemberId: tenant.memberId,
          orderNo,
          channelName: '58租客',
          roomId: input.roomId ?? null,
          roomAddress: input.roomAddress.trim(),
          tenantName: input.tenantName.trim(),
          tenantPhoneEncrypted: encryptPii(input.tenantPhone.trim()),
          tenantPhoneMasked: maskPhone(input.tenantPhone.trim()),
          monthlyRent: toMoneyStr(input.monthlyRent),
          leaseMonths: input.leaseMonths,
          moveInDate: input.moveInDate ? new Date(input.moveInDate) : null,
          orderStatus: 'PENDING',
          followNote: input.followNote ?? null,
        },
      });
      return { id: created.id, orderNo: created.orderNo, orderStatus: created.orderStatus };
    });
  }

  async updateTenant58OrderStatus(
    tenant: TenantContext,
    id: string,
    input: { orderStatus: 'PENDING' | 'CONFIRMED' | 'SIGNED' | 'CANCELLED'; contractNo?: string | null; followNote?: string | null },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.marketingTenant58Order.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '58租客直签订单不存在');
      }
      await this.assertScopedRecordAccess(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        existing,
        '58租客直签订单不存在',
      );
      const updated = await tx.marketingTenant58Order.update({
        where: { id },
        data: {
          orderStatus: input.orderStatus,
          ...(input.contractNo !== undefined ? { contractNo: input.contractNo } : {}),
          ...(input.followNote !== undefined ? { followNote: input.followNote } : {}),
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'MarketingTenant58Order',
        entityId: updated.id,
        actionCode: `TENANT58_ORDER_${input.orderStatus}`,
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { orderNo: updated.orderNo, orderStatus: updated.orderStatus, contractNo: updated.contractNo },
      });
      return { id: updated.id, orderStatus: updated.orderStatus, contractNo: updated.contractNo };
    });
  }

  async deleteTenant58Order(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.marketingTenant58Order.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '58租客直签订单不存在');
      }
      await this.assertScopedRecordAccess(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        existing,
        '58租客直签订单不存在',
      );
      await tx.marketingTenant58Order.delete({ where: { id } });
      return { deleted: true, id };
    });
  }

  async exportTenant58OrdersXlsx(tenant: TenantContext, query: { orderStatus?: string; keyword?: string }) {
    const data = await this.listTenant58Orders(tenant, query);
    const statusMap: Record<string, string> = {
      PENDING: '待确认',
      CONFIRMED: '已确认',
      SIGNED: '已签约',
      CANCELLED: '已取消',
    };
    const headers = ['订单编号', '渠道', '房源地址', '租客姓名', '联系电话', '月租金(元)', '租期(月)', '意向入住日', '状态', '关联合同号', '跟进备注'];
    const rows = data.items.map((o) => [
      o.orderNo,
      o.channelName,
      o.roomAddress,
      o.tenantName,
      o.tenantPhoneMasked,
      o.monthlyRent,
      o.leaseMonths,
      o.moveInDate ?? '',
      statusMap[o.orderStatus] ?? o.orderStatus,
      o.contractNo ?? '',
      o.followNote ?? '',
    ]);
    return buildQftExcelBuffer(headers, rows, '58租客直签订单');
  }

  // ============================================================================
  // 4. 营销推广 · 资金监管台账 (监管报送回执 + 资金解冻守恒 + Excel导出)
  // ============================================================================

  async listCapitalSupervisions(tenant: TenantContext, query: { reportStatus?: string; cityName?: string; keyword?: string }) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const allRaw = await tx.marketingCapitalSupervision.findMany({ orderBy: [{ createdAt: 'desc' }] });
      const accessibleContractIds = await this.getAccessibleContractIdSet(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        allRaw.map((s) => s.contractId),
      );
      const emptyRooms = new Set<string>();
      const all = allRaw.filter((s) =>
        this.isRecordInScope(tenant, s, emptyRooms, accessibleContractIds),
      );
      const kw = query.keyword?.trim().toLowerCase() ?? '';
      const filtered = all.filter((s) => {
        if (query.reportStatus && s.reportStatus !== query.reportStatus) return false;
        if (query.cityName && s.cityName !== query.cityName) return false;
        if (
          kw &&
          !`${s.supervisionNo} ${s.roomAddress} ${s.tenantName} ${s.contractNo ?? ''} ${s.regulatorName}`
            .toLowerCase()
            .includes(kw)
        ) {
          return false;
        }
        return true;
      });

      const sumDec = (getter: (s: (typeof all)[number]) => Prisma.Decimal) =>
        all.reduce((acc, s) => acc.plus(toDecimal(getter(s))), toDecimal('0')).toDecimalPlaces(2).toFixed(2);

      return {
        summary: {
          totalCount: all.length,
          pendingReportCount: all.filter((s) => s.reportStatus === 'PENDING_REPORT').length,
          supervisingCount: all.filter((s) => s.reportStatus === 'SUPERVISING' || s.reportStatus === 'REPORTED').length,
          releasedCount: all.filter((s) => s.reportStatus === 'RELEASED').length,
          totalSupervisedAmount: sumDec((s) => s.supervisedAmount),
          totalReleasedAmount: sumDec((s) => s.releasedAmount),
          totalPendingAmount: sumDec((s) => s.pendingAmount),
        },
        items: filtered.map((s) => ({
          id: s.id,
          supervisionNo: s.supervisionNo,
          cityName: s.cityName,
          regulatorName: s.regulatorName,
          bankName: s.bankName,
          escrowAccountMasked: s.escrowAccountMasked,
          contractId: s.contractId,
          contractNo: s.contractNo,
          roomAddress: s.roomAddress,
          tenantName: s.tenantName,
          supervisedAmount: toMoneyStr(s.supervisedAmount),
          releasedAmount: toMoneyStr(s.releasedAmount),
          pendingAmount: toMoneyStr(s.pendingAmount),
          reportStatus: s.reportStatus,
          reportedAt: s.reportedAt ? s.reportedAt.toISOString() : null,
          lastReceiptNo: s.lastReceiptNo,
          remark: s.remark,
          createdAt: s.createdAt.toISOString(),
        })),
      };
    });
  }

  async createCapitalSupervision(
    tenant: TenantContext,
    input: {
      cityName: string;
      regulatorName: string;
      bankName: string;
      escrowAccountMasked: string;
      storeId?: string | null;
      contractId?: string | null;
      contractNo?: string | null;
      roomAddress: string;
      tenantName: string;
      supervisedAmount: string;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      let resolvedStoreId: string | null = input.storeId ?? null;
      if (input.contractId) {
        await assertContractOperationalInScope(
          tx as unknown as Prisma.TransactionClient,
          tenant,
          input.contractId,
          '关联合同不存在或超出数据权限范围',
        );
        const contract = await tx.contractTreaty.findFirst({
          where: { id: input.contractId, deletedAt: null },
          select: { storeId: true },
        });
        if (contract && !resolvedStoreId) {
          resolvedStoreId = contract.storeId;
        }
      }
      if (resolvedStoreId) {
        assertStoreIdInTenantScope(tenant, resolvedStoreId, '目标门店不存在或超出数据权限范围');
      } else {
        resolvedStoreId = defaultWorkStoreId(tenant);
      }
      const amount = toMoneyStr(input.supervisedAmount);
      const supervisionNo = `ZJJG-${new Date().toISOString().slice(2, 7).replace('-', '')}-${Date.now().toString().slice(-4)}`;
      const created = await tx.marketingCapitalSupervision.create({
        data: {
          companyId: tenant.companyId,
          storeId: resolvedStoreId,
          creatorMemberId: tenant.memberId,
          supervisionNo,
          cityName: input.cityName.trim(),
          regulatorName: input.regulatorName.trim(),
          bankName: input.bankName.trim(),
          escrowAccountMasked: input.escrowAccountMasked.trim(),
          contractId: input.contractId ?? null,
          contractNo: input.contractNo ?? null,
          roomAddress: input.roomAddress.trim(),
          tenantName: input.tenantName.trim(),
          supervisedAmount: amount,
          releasedAmount: '0.00',
          pendingAmount: amount,
          reportStatus: 'PENDING_REPORT',
          remark: input.remark ?? null,
        },
      });
      return { id: created.id, supervisionNo: created.supervisionNo, reportStatus: created.reportStatus };
    });
  }

  async reportCapitalSupervision(tenant: TenantContext, id: string, input: { remark?: string | null }) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.marketingCapitalSupervision.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '资金监管台账不存在');
      }
      await this.assertScopedRecordAccess(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        existing,
        '资金监管台账不存在',
      );
      if (!['PENDING_REPORT', 'EXCEPTION'].includes(existing.reportStatus)) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '当前监管记录已报送或已解冻，无需重复报送',
        );
      }
      const receiptNo = `SUP-RCPT-${Date.now().toString().slice(-8)}`;
      const updated = await tx.marketingCapitalSupervision.update({
        where: { id },
        data: {
          reportStatus: 'SUPERVISING',
          reportedAt: new Date(),
          lastReceiptNo: receiptNo,
          ...(input.remark ? { remark: input.remark } : {}),
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'MarketingCapitalSupervision',
        entityId: updated.id,
        actionCode: 'CAPITAL_SUPERVISION_REPORT',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { supervisionNo: updated.supervisionNo, receiptNo, reportStatus: updated.reportStatus },
      });
      return { id: updated.id, reportStatus: updated.reportStatus, lastReceiptNo: updated.lastReceiptNo };
    });
  }

  async releaseCapitalSupervision(
    tenant: TenantContext,
    id: string,
    input: { releaseAmount: string; remark?: string | null },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.marketingCapitalSupervision.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '资金监管台账不存在');
      }
      await this.assertScopedRecordAccess(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        existing,
        '资金监管台账不存在',
      );
      if (!['SUPERVISING', 'REPORTED'].includes(existing.reportStatus)) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅处于监管中状态的台账才能办理资金解冻',
        );
      }
      const relAmt = toDecimal(input.releaseAmount);
      if (relAmt.lte(0)) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '解冻释放金额必须大于 0');
      }
      const nextReleased = addMoney(existing.releasedAmount, relAmt);
      if (compareMoney(nextReleased, existing.supervisedAmount) > 0) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          `累计解冻金额（¥${nextReleased}）超过监管总额（¥${toMoneyStr(existing.supervisedAmount)}）`,
        );
      }
      const nextPending = subMoney(existing.supervisedAmount, nextReleased);
      const nextStatus = compareMoney(nextPending, '0') === 0 ? 'RELEASED' : 'SUPERVISING';

      const updated = await tx.marketingCapitalSupervision.update({
        where: { id },
        data: {
          releasedAmount: nextReleased,
          pendingAmount: nextPending,
          reportStatus: nextStatus,
          ...(input.remark ? { remark: input.remark } : {}),
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'MarketingCapitalSupervision',
        entityId: updated.id,
        actionCode: 'CAPITAL_SUPERVISION_RELEASE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        deltaAmount: toMoneyStr(relAmt),
        afterState: {
          supervisionNo: updated.supervisionNo,
          releasedAmount: toMoneyStr(updated.releasedAmount),
          pendingAmount: toMoneyStr(updated.pendingAmount),
          reportStatus: updated.reportStatus,
        },
      });
      return {
        id: updated.id,
        releasedAmount: toMoneyStr(updated.releasedAmount),
        pendingAmount: toMoneyStr(updated.pendingAmount),
        reportStatus: updated.reportStatus,
      };
    });
  }

  async deleteCapitalSupervision(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.marketingCapitalSupervision.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '资金监管台账不存在');
      }
      await this.assertScopedRecordAccess(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        existing,
        '资金监管台账不存在',
      );
      if (existing.reportStatus === 'SUPERVISING' && compareMoney(existing.pendingAmount, '0') > 0) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '仍有未解冻在管资金，禁止直接删除监管台账',
        );
      }
      await tx.marketingCapitalSupervision.delete({ where: { id } });
      return { deleted: true, id };
    });
  }

  async exportCapitalSupervisionsXlsx(tenant: TenantContext, query: { reportStatus?: string; cityName?: string; keyword?: string }) {
    const data = await this.listCapitalSupervisions(tenant, query);
    const statusMap: Record<string, string> = {
      PENDING_REPORT: '待报送',
      REPORTED: '已报送',
      SUPERVISING: '监管中',
      RELEASED: '已解冻',
      EXCEPTION: '报送异常',
    };
    const headers = [
      '监管单号',
      '城市',
      '监管机构',
      '托管银行',
      '专户账号',
      '合同编号',
      '房源地址',
      '租客姓名',
      '监管总额(元)',
      '已解冻(元)',
      '在管余额(元)',
      '监管状态',
      '监管回执号',
      '备注',
    ];
    const rows = data.items.map((s) => [
      s.supervisionNo,
      s.cityName,
      s.regulatorName,
      s.bankName,
      s.escrowAccountMasked,
      s.contractNo ?? '',
      s.roomAddress,
      s.tenantName,
      s.supervisedAmount,
      s.releasedAmount,
      s.pendingAmount,
      statusMap[s.reportStatus] ?? s.reportStatus,
      s.lastReceiptNo ?? '',
      s.remark ?? '',
    ]);
    return buildQftExcelBuffer(headers, rows, '资金监管台账');
  }

  // ============================================================================
  // 5. 商务中心 · 在线商城 / 充值缴费(联动 TenantQuotaLedger) / 应用市场
  // ============================================================================

  async getBusinessOverview(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const [ledgers, txs, orders, subs] = await Promise.all([
        tx.tenantQuotaLedger.findMany({ orderBy: [{ quotaType: 'asc' }] }),
        tx.tenantQuotaTransaction.findMany({ orderBy: [{ createdAt: 'desc' }], take: 30 }),
        tx.businessServiceOrder.findMany({ orderBy: [{ createdAt: 'desc' }], take: 100 }),
        tx.businessAppSubscription.findMany({ orderBy: [{ createdAt: 'asc' }] }),
      ]);

      const subMap = new Map(subs.map((s) => [s.appCode, s]));
      const quotas = ledgers.map((l) => ({
        id: l.id,
        quotaType: l.quotaType,
        quotaLabel: QUOTA_LABEL_MAP[l.quotaType] ?? l.quotaType,
        totalPurchased: l.totalPurchased,
        usedAmount: l.usedAmount,
        reservedAmount: l.reservedAmount,
        remainingAmount: Math.max(0, l.totalPurchased - l.usedAmount - l.reservedAmount),
        expiresAt: l.expiresAt ? l.expiresAt.toISOString() : null,
      }));

      const paidOrders = orders.filter((o) => o.payStatus === 'PAID');
      const totalSpendAmount = paidOrders
        .reduce((acc, o) => acc.plus(toDecimal(o.totalAmount)), toDecimal('0'))
        .toDecimalPlaces(2)
        .toFixed(2);

      return {
        summary: {
          quotaTypesCount: quotas.length,
          totalOrdersCount: orders.length,
          paidOrdersCount: paidOrders.length,
          unpaidOrdersCount: orders.filter((o) => o.payStatus === 'UNPAID').length,
          totalSpendAmount,
          activeAppsCount: subs.filter((s) => s.subStatus === 'ACTIVE' || s.subStatus === 'TRIAL').length,
        },
        quotas,
        recentTransactions: txs.map((t) => ({
          id: t.id,
          quotaType: t.quotaType,
          quotaLabel: QUOTA_LABEL_MAP[t.quotaType] ?? t.quotaType,
          delta: t.delta,
          balanceAfter: t.balanceAfter,
          bizRefType: t.bizRefType,
          bizRefId: t.bizRefId,
          remark: t.remark,
          createdAt: t.createdAt.toISOString(),
        })),
        storeCatalog: ONLINE_STORE_SKUS,
        rechargeCatalog: RECHARGE_SKUS,
        appCatalog: APP_MARKET_CATALOG.map((app) => {
          const sub = subMap.get(app.appCode);
          return {
            ...app,
            subStatus: sub?.subStatus ?? 'UNSUBSCRIBED',
            expiresAt: sub?.expiresAt ? sub.expiresAt.toISOString() : null,
            activatedByName: sub?.activatedByName ?? null,
          };
        }),
        orders: orders.map((o) => ({
          id: o.id,
          orderNo: o.orderNo,
          orderCategory: o.orderCategory,
          skuCode: o.skuCode,
          skuName: o.skuName,
          quotaType: o.quotaType,
          quotaLabel: o.quotaType ? QUOTA_LABEL_MAP[o.quotaType] ?? o.quotaType : null,
          quotaDelta: o.quotaDelta,
          quantity: o.quantity,
          unitPrice: toMoneyStr(o.unitPrice),
          totalAmount: toMoneyStr(o.totalAmount),
          payChannel: o.payChannel,
          payStatus: o.payStatus,
          paySerialNo: o.paySerialNo,
          invoiceStatus: o.invoiceStatus,
          operatorName: o.operatorName,
          paidAt: o.paidAt ? o.paidAt.toISOString() : null,
          remark: o.remark,
          createdAt: o.createdAt.toISOString(),
        })),
      };
    });
  }

  private async settlePaidOrderInTx(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    order: {
      id: string;
      orderNo: string;
      skuName: string;
      quotaType: QuotaType | null;
      quotaDelta: number;
      totalAmount: Prisma.Decimal;
    },
    payChannel: string,
  ) {
    const now = new Date();
    const paySerialNo = `BIZ-PAY-${now.toISOString().slice(0, 10).replaceAll('-', '')}${Date.now().toString().slice(-6)}`;
    const updatedOrder = await tx.businessServiceOrder.update({
      where: { id: order.id },
      data: {
        payChannel,
        payStatus: 'PAID',
        paySerialNo,
        paidAt: now,
      },
    });

    let ledgerAfter: { quotaType: QuotaType; totalPurchased: number; remainingAmount: number } | null = null;
    if (order.quotaType && order.quotaDelta > 0) {
      const existingLedger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: order.quotaType } },
      });

      const nextLedger = existingLedger
        ? await tx.tenantQuotaLedger.update({
            where: { id: existingLedger.id },
            data: { totalPurchased: { increment: order.quotaDelta }, version: { increment: 1 } },
          })
        : await tx.tenantQuotaLedger.create({
            data: {
              companyId: tenant.companyId,
              quotaType: order.quotaType,
              totalPurchased: order.quotaDelta,
              usedAmount: 0,
              reservedAmount: 0,
            },
          });

      const remaining = Math.max(0, nextLedger.totalPurchased - nextLedger.usedAmount - nextLedger.reservedAmount);
      await tx.tenantQuotaTransaction.create({
        data: {
          companyId: tenant.companyId,
          ledgerId: nextLedger.id,
          quotaType: order.quotaType,
          delta: order.quotaDelta,
          balanceAfter: remaining,
          bizRefType: 'BUSINESS_ORDER',
          bizRefId: order.id,
          operatorMemberId: tenant.memberId,
          remark: `商务中心购买【${order.skuName}】即时到账`,
          idempotencyKey: `BIZ_PAY_${order.id}`,
        },
      });
      ledgerAfter = {
        quotaType: nextLedger.quotaType,
        totalPurchased: nextLedger.totalPurchased,
        remainingAmount: remaining,
      };
    }

    await appendAuditLog(tx, {
      companyId: tenant.companyId,
      entityType: 'BusinessServiceOrder',
      entityId: order.id,
      actionCode: 'BUSINESS_ORDER_PAID',
      actorMemberId: tenant.memberId,
      requestId: tenant.requestId,
      deltaAmount: toMoneyStr(order.totalAmount),
      afterState: {
        orderNo: order.orderNo,
        paySerialNo,
        quotaType: order.quotaType,
        quotaDelta: order.quotaDelta,
      },
    });

    return {
      id: updatedOrder.id,
      orderNo: updatedOrder.orderNo,
      payStatus: updatedOrder.payStatus,
      paySerialNo: updatedOrder.paySerialNo,
      ledgerAfter,
    };
  }

  async createBusinessOrder(
    tenant: TenantContext,
    input: {
      orderCategory: 'ONLINE_STORE' | 'RECHARGE' | 'APP_MARKET';
      skuCode: string;
      quantity: number;
      payChannel: 'ALIPAY' | 'WECHAT_PAY' | 'BANK_TRANSFER' | 'SANDBOX_BALANCE';
      payImmediately: boolean;
      remark?: string | null;
    },
  ) {
    this.assertUnrestrictedForCompanyTemplate(tenant, '仅企业级管理员可创建全公司商务订单');
    const sku = [...ONLINE_STORE_SKUS, ...RECHARGE_SKUS].find((s) => s.skuCode === input.skuCode);
    if (!sku) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, `未找到商品或充值套餐：${input.skuCode}`);
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const orderNo = `SW-${new Date().toISOString().slice(2, 7).replace('-', '')}-${Date.now().toString().slice(-6)}`;
      const totalAmount = toMoneyStr(toDecimal(sku.unitPrice).mul(input.quantity));
      const quotaDelta = sku.quotaPerUnit * input.quantity;
      const created = await tx.businessServiceOrder.create({
        data: {
          companyId: tenant.companyId,
          orderNo,
          orderCategory: input.orderCategory,
          skuCode: sku.skuCode,
          skuName: sku.skuName,
          quotaType: sku.quotaType,
          quotaDelta,
          quantity: input.quantity,
          unitPrice: sku.unitPrice,
          totalAmount,
          payChannel: input.payChannel,
          payStatus: 'UNPAID',
          invoiceStatus: 'NONE',
          operatorMemberId: tenant.memberId,
          operatorName: tenant.displayName,
          remark: input.remark ?? null,
        },
      });

      if (input.payImmediately) {
        return this.settlePaidOrderInTx(tx, tenant, created, input.payChannel);
      }

      return {
        id: created.id,
        orderNo: created.orderNo,
        payStatus: created.payStatus,
        totalAmount: toMoneyStr(created.totalAmount),
        ledgerAfter: null,
      };
    });
  }

  async payBusinessOrder(
    tenant: TenantContext,
    id: string,
    input: { payChannel?: 'ALIPAY' | 'WECHAT_PAY' | 'BANK_TRANSFER' | 'SANDBOX_BALANCE' },
  ) {
    this.assertUnrestrictedForCompanyTemplate(tenant, '仅企业级管理员可支付结算全公司商务订单');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.businessServiceOrder.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '商务订单不存在');
      }
      if (existing.payStatus !== 'UNPAID') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '该订单已支付或已取消，禁止重复支付结算',
        );
      }
      return this.settlePaidOrderInTx(tx, tenant, existing, input.payChannel ?? existing.payChannel);
    });
  }

  async requestOrderInvoice(tenant: TenantContext, id: string) {
    this.assertUnrestrictedForCompanyTemplate(tenant, '仅企业级管理员可为全公司商务订单申请开票');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.businessServiceOrder.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '商务订单不存在');
      }
      if (existing.payStatus !== 'PAID') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅已完成支付的订单才支持申请电子发票',
        );
      }
      const updated = await tx.businessServiceOrder.update({
        where: { id },
        data: { invoiceStatus: 'ISSUED' },
      });
      return { id: updated.id, invoiceStatus: updated.invoiceStatus };
    });
  }

  async deleteBusinessOrder(tenant: TenantContext, id: string) {
    this.assertUnrestrictedForCompanyTemplate(tenant, '仅企业级管理员可删除全公司商务订单');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.businessServiceOrder.findFirst({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '商务订单不存在');
      }
      if (existing.payStatus === 'PAID') {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '已支付订单涉及配额账本与审计流水，禁止删除');
      }
      await tx.businessServiceOrder.delete({ where: { id } });
      return { deleted: true, id };
    });
  }

  async toggleBusinessApp(
    tenant: TenantContext,
    appCode: string,
    input: { subStatus: 'TRIAL' | 'ACTIVE' | 'DISABLED' },
  ) {
    this.assertUnrestrictedForCompanyTemplate(tenant, '仅企业级管理员可启停全公司SaaS应用订阅');
    const meta = APP_MARKET_CATALOG.find((a) => a.appCode === appCode);
    if (!meta) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, `应用市场未收录插件：${appCode}`);
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const expiresAt =
        input.subStatus === 'DISABLED'
          ? null
          : new Date(Date.now() + (input.subStatus === 'TRIAL' ? 30 : 365) * 86400_000);

      const saved = await tx.businessAppSubscription.upsert({
        where: { companyId_appCode: { companyId: tenant.companyId, appCode } },
        update: {
          subStatus: input.subStatus,
          expiresAt,
          activatedByName: tenant.displayName,
        },
        create: {
          companyId: tenant.companyId,
          appCode: meta.appCode,
          appName: meta.appName,
          appCategory: meta.appCategory,
          providerName: meta.providerName,
          pricingMode: meta.pricingMode,
          subStatus: input.subStatus,
          expiresAt,
          activatedByName: tenant.displayName,
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'BusinessAppSubscription',
        entityId: saved.id,
        actionCode: `BUSINESS_APP_${input.subStatus}`,
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { appCode: saved.appCode, subStatus: saved.subStatus },
      });
      return {
        appCode: saved.appCode,
        subStatus: saved.subStatus,
        expiresAt: saved.expiresAt ? saved.expiresAt.toISOString() : null,
      };
    });
  }
}
