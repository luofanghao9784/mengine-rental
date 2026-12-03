const PURE_STARS = /^\*+$/;
const BANK_MASK = /^\*{4} \*{4} \*{4} .{4}$/;
/** 长号前 3 后 4，短号前 2 后 2。兼容旧掩码的 UTF-16 码元和新掩码的 Unicode 码点，并匹配可见段保留的换行。 */
const LEGACY_PHONE_MASK = /^(?:.{3}\*{4}.{4}|.{2}\*{4}.{2})$/s;
const PHONE_MASK = new RegExp(LEGACY_PHONE_MASK.source, 'su');
/** 电话字段也拒绝证件及银行卡占位。去掉不可见字符后，四星两侧的可见段可能缩短，卡号的三组四星会连在一起。 */
const NORMALIZED_PHONE_MASK = /^(?:.{0,4}\*{4}|\*{12}).{0,4}$/su;
/** 与合同 / 登记服务里的证件掩码同形：不少于 8 位时为前 4 + 四星 + 末 4。 */
const ID_CARD_MASK = /^.{4}\*{4}.{4}$/;
/** maskPersonName：多于 1 个字时为首字加若干星。单字姓名的产出是单独一颗星，已由纯星规则覆盖。 */
const NAME_MASK = /^[^*\s]\*+$/u;
const UNSUPPORTED_CONTACT_CHARACTER = /[\p{White_Space}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const UNSUPPORTED_CONTACT_CHARACTERS = new RegExp(UNSUPPORTED_CONTACT_CHARACTER.source, 'gu');
const STORAGE_INVISIBLE_CONTACT_CHARACTERS = /[\p{White_Space}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
export const UNSUPPORTED_PHONE_UPDATE_MESSAGE = '联系电话含不支持的空白或不可见字符，请重新输入';

/**
 * 联系方式落库、哈希、去重键与必填文本比较共用的规范化。
 * 去掉 Unicode White_Space（含 U+0085 NEXT LINE 等会被 trim 漏掉的码点）、Format 与默认可忽略码点；
 * 只保留号码内部的普通空格（如 `+86 21-12345678`），其余空白一律去掉，最后 trim 首尾普通空格。
 */
export function normalizeContactStorageValue(value: string): string {
  return value
    .replace(STORAGE_INVISIBLE_CONTACT_CHARACTERS, (character) => (character === ' ' ? character : ''))
    .trim();
}

export const EMPTY_CONTACT_DISPLAY = '—';
export const MASKED_WALLET_DISPLAY = '已遮';
export const CONTACT_DISPLAY_PLACEHOLDERS: ReadonlySet<string> = new Set([
  // 供应商与 CRM 详情、formatCnDateTime、payeeServiceFeeText、房东详情及列表空态。
  EMPTY_CONTACT_DISPLAY, '-', '--', '无', '暂无', '暂无数据',
  // 客源来源、求租范围的缺省展示，意向租客、业主及经办人员缺失时的回退。
  '全部', '不限', '待采集', '待核', '待完善', '未命名', '业主', '未分配', '暂未分配', '待指派', '已清空',
  // 钱包、商户设置、巡房与核验字段的缺省回显。
  MASKED_WALLET_DISPLAY, '未填', '未绑定', '已隐藏', '未配置', '暂未设置', '未开通', '不可见', '已加密',
  '未设置', '暂未录入', '未登记', '未设置管家', '未设置主体', '未绑定房间', '尚未配置端口商户账号',
  '待补齐', '待赋码', '缺失产权信息', '尚未生成账单', '未命名小区', '未知门店', '未指定',
  '待定职位', '待分配', '未分配部门', '系统', '系统/未指定', '原执行人', '原业务员', '待接入',
  '出房通联运专户',
  '业主方', '业主产权方', '委托业主', '不限商圈', '不限意向商圈',
  // 表格、详情与预览在字段无数据时的展示。
  '无数据', '列表中无数据存在！', '暂无信息', '暂无备注', '暂无图片', '暂无评分', '— / —', '—%', '空 - 天',
  '共—套|合计—间;未租—间,已租—间', '合计 0 间：未租 0 间、已租 0 间',
  '暂无匹配的实收付流水记录', '暂无匹配的冲红实收付流水记录',
  '待核（计算口径未采集）', '待核（费用行与计算口径未采集）', '待采集（本次不写库）',
  '租客', '租客姓名', '未绑定端口', '未下发', '已清空（可填新号）', '已清空（可填新证）',
  '手机号', '证件号', '请输入手机号', '请输入证件号', '限制200字以内', '金额汇总因权限已脱敏',
  '无权查看房东敏感资料与托管合同详情', '无权查看房东与收房档案详情',
  // 列表与明细面板的空数据文案。
  '当前套房无欠款记录', '当前房间无未结清欠款', '当前筛选条件与数据范围下暂无可见房源', '暂无企业支付商户钱包记录', '暂无保洁工单记录',
  '暂无保洁或巡房记录', '暂无保洁记录', '暂无修改记录', '暂无催收记录', '暂无公司主体', '暂无公司共享视图', '暂无公告',
  '暂无关联房东收房合同（当前为自有/直管房源）', '暂无关联电子或纸质合同', '暂无关联财务实收付流水', '暂无其他收支计划',
  '暂无其他收支计划或杂费记账', '暂无出房成交合同', '暂无出房通在线分发记录', '暂无分摊明细记录', '暂无分组',
  '暂无匹配的代付流水记录', '暂无匹配的微信线上收款记录', '暂无匹配的房东套房资产记录', '暂无匹配的流水明细记录',
  '暂无匹配的集中式项目记录', '暂无匹配项', '暂无历史跟进记录', '暂无可推送空置房源', '暂无可选人员', '暂无可选项',
  '暂无合同/证件留档照片', '暂无同住人，点击右上角「新增同住人」添加', '暂无员工记录', '暂无在线商城采购记录', '暂无备忘提醒',
  '暂无备忘提醒记录', '暂无客户预约看房/带看记录', '暂无对应待办提醒', '暂无巡房管理记录', '暂无巡房记录',
  '暂无已核验物品，点击右上角“+ 添加配置项”录入清单', '暂无已流转审批节点记录（等待首签审定）', '暂无已选卡片',
  '暂无开票记录，可点击右上角「申请开票」发起电子发票申请', '暂无待办备忘提醒', '暂无待确认的高敏操作提醒', '暂无微信发房记录',
  '暂无房东合同', '暂无房东应付账单记录', '暂无房东微信反馈记录', '暂无房东电子合同', '暂无房东账单记录', '暂无房源',
  '暂无房源跟进记录', '暂无房源跟进记录，欢迎上方添加第一条', '暂无提交快照字段', '暂无操作日志', '暂无操作日志记录',
  '暂无收支计划数据', '暂无文件批量代付数据', '暂无未确认的高敏审计提醒', '暂无未读待办提醒', '暂无欠款记录', '暂无水电表计操作日志',
  '暂无水电表计读数或充值变更记录', '暂无水电规则', '暂无流水', '暂无物品增减 / 房屋交割记录', '暂无物品增减与交割资产记录',
  '暂无相关工单记录', '暂无看房实拍视频，点击右上角「上传视频」添加带看讲解视频', '暂无租客合同', '暂无符合当前筛选条件的房源套房',
  '暂无符合条件的代金券活动', '暂无符合条件的发券核销记录', '暂无符合条件的操作记录', '暂无符合筛选条件的员工',
  '暂无符合筛选条件的空置房间', '暂无管家分配与变更记录', '暂无系统公告', '暂无统计数据', '暂无续约合同记录', '暂无续约记录',
  '暂无维修工单记录', '暂无考勤类申请记录', '暂无职位记录', '暂无自定义合同模板，签章时默认采用平台标准电子契约模板', '暂无装修工程记录',
  '暂无装修方案明细项', '暂无该房间名下的固定资产台账', '暂无该房间的巡房任务或巡检记录', '暂无调价、打标或信息修改记录',
  '暂无财务实收付流水', '暂无费用明细', '暂无跟进记录', '暂无转租记录', '暂无退房或换房记录', '暂无配额变动流水', '暂无门店',
  '暂无门锁密码记录', '暂无集中式物品增配/搬出/置换记录', '暂无集中式装修申报或施工记录', '该房间暂无定金收付记录',
  '该房间暂无电子合同记录', '该房间暂无租客账单记录',
  // 添加欠费表单的应收科目下拉空态。
  '暂无可用应收科目',
  // 登记表单的只读回显、留空保留原值的提示。
  '无权查看', '无权查看明文', '无权查看或修改电话', '无权查看或修改证件号', '无权查看或修改银行卡号',
  '无权查看，保持原底价', '无权查看，留空沿用原底价', '无权查看，保持原报价', '无权查看，保持原押金', '押金脱敏',
  '脱敏姓名', '脱敏企业', '脱敏户名',
  '脱敏姓名（无权查看明文）', '脱敏企业（无权查看明文）', '脱敏户名（无权查看明文）',
  '留空表示不改', '留空表示不修改', '已登记（留空保持不变）', '保持原开户行（未设置）',
  // 姓名、电话、银行账号、证件与金额 formatter 的固定掩码。
  '*', '***', '****', '***********', '******************', '****已加密****',
]);

const normalizedPlaceholders = new Set(
  Array.from(CONTACT_DISPLAY_PLACEHOLDERS, (label) => label.replace(UNSUPPORTED_CONTACT_CHARACTERS, '')),
);

/** 联系资料写入时按字符拦截星号及常见圆点掩码，不依赖展示格式。 */
export function hasContactMaskMarker(value: unknown): boolean {
  return typeof value === 'string' && /[*＊﹡•●]/u.test(value);
}

function contactDisplayValueKind(value: unknown): 'blank' | 'placeholder' | undefined {
  if (typeof value !== 'string') return;
  const visible = value.replace(UNSUPPORTED_CONTACT_CHARACTERS, '');
  if (visible === '') return 'blank';
  if (
    normalizedPlaceholders.has(visible) ||
    visible.endsWith('（无权查看明文）') ||
    hasContactMaskMarker(visible)
  ) return 'placeholder';
}

/** 只规范化用于比较的副本。编辑框留空时由调用方保留原值。 */
export function isContactDisplayPlaceholder(value: unknown): boolean {
  return value !== '' && contactDisplayValueKind(value) !== undefined;
}

function matchesMaskedPlaceholder(value: string, normalizedPhone: boolean): boolean {
  return (
    PURE_STARS.test(value) ||
    BANK_MASK.test(value) ||
    (normalizedPhone && NORMALIZED_PHONE_MASK.test(value)) ||
    LEGACY_PHONE_MASK.test(value) ||
    PHONE_MASK.test(value) ||
    ID_CARD_MASK.test(value) ||
    NAME_MASK.test(value)
  );
}

/** 更新接口按展示侧的 trim 规则识别掩码，同时兼容首尾空白占据可见位的原串。 */
export function isMaskedPlaceholder(value: unknown, options?: { normalizedPhone?: boolean }): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  const trimmed = value.trim();
  const normalizedPhone = options?.normalizedPhone === true;
  return matchesMaskedPlaceholder(trimmed, normalizedPhone) ||
    (trimmed !== value && matchesMaskedPlaceholder(value, normalizedPhone));
}

/** 检查编辑输入原串，避免存储规范化掩盖非法字符。 */
export function hasUnsupportedContactUpdateCharacters(value: string): boolean {
  return UNSUPPORTED_CONTACT_CHARACTER.test(value);
}

export function contactNameUpdateError(value: string, fieldName: string): string | undefined {
  const kind = contactDisplayValueKind(value);
  if (kind === 'blank') return `${fieldName}不能只包含空白字符`;
  if (kind === 'placeholder') return `${fieldName}为脱敏占位，不能写回`;
  if (
    value.startsWith(' ') ||
    value.endsWith(' ') ||
    hasUnsupportedContactUpdateCharacters(value.replaceAll(' ', ''))
  ) {
    return `${fieldName}含不支持的空白或不可见字符，请重新输入`;
  }
}

/** 可见字符用于识别纯空白。编辑同时检查原串和待写入值；落库统一调用 normalizeContactStorageValue。 */
export function phoneWriteError(value: string, storageValue?: string): string | undefined {
  const kind = contactDisplayValueKind(value);
  if (kind === 'blank') return '联系电话不能只包含空白字符';
  if (kind === 'placeholder' || isContactDisplayPlaceholder(storageValue)) {
    return '联系电话为脱敏占位，不能写回；请填写完整号码';
  }
  if (
    storageValue !== undefined &&
    (hasUnsupportedContactUpdateCharacters(value) || hasUnsupportedContactUpdateCharacters(storageValue))
  ) {
    return UNSUPPORTED_PHONE_UPDATE_MESSAGE;
  }
}
