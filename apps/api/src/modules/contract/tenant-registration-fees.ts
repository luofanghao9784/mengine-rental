import { isDeepStrictEqual } from 'node:util';
import { HttpStatus } from '@nestjs/common';
import { ContractRentStageInputSchema, ERROR_CODES, nonNegativeMoneySchema, uuidSchema } from '@mengine/contracts';
import type { TenantTxClient } from '@mengine/database';
import {
  addMoney, allocateFeesToStages, generateContractRentStages, readFeeCostMethod, toDecimal,
  toMoneyStr, validatePaymentMethodAgainstLeaseTerm, type RentStagePreview,
} from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';
import {
  deriveLeaseTermFromDates, isValidIsoDateStr, normalizeTenantOtherDeposits, parseTenantPaymentMethod, previewQftTenantSchedule,
} from './tenant-registration.helper';

function invalid(message: string): never {
  throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, message);
}

function money(value: unknown, label: string) {
  const parsed = nonNegativeMoneySchema.safeParse(value);
  if (!parsed.success) invalid(`${label}：金额格式无效`);
  return parsed.data;
}

type NewFee = {
  costName: string;
  costMethod: number;
  costMoney: string;
  feeSubjectId: string | null;
  dicId: string | null;
  remark: string | null;
};

type LegacyFee = { feeSubjectId: string; amount: string; remark?: string };
type FeeRow = { current?: NewFee; legacy?: LegacyFee };
type Subject = { id: string; groupCode: string; subjectCode: string; subjectName: string };
type RegistrationFee = { subject: Subject; snapshot: NewFee | LegacyFee };
export type RegistrationStageFee = LegacyFee & { subject: Subject };

const tenantSubjectCodes = new Map([['物管费', 'tenant_mgmt'], ['服务费', 'tenant_service']]);

function matchesSubject(fee: NewFee, subject: Subject, broadbandSubjectId: string | null) {
  if (subject.groupCode !== '57' || (fee.feeSubjectId && subject.id !== fee.feeSubjectId)) return false;
  const name = fee.costName;
  if (name === '宽带费') return subject.id === broadbandSubjectId && subject.subjectName === name;
  const code = tenantSubjectCodes.get(name);
  if (code) {
    return Boolean(fee.feeSubjectId || subject.subjectCode === code) &&
      (subject.subjectName === name || subject.subjectName === `租客${name}`);
  }
  return subject.subjectName === name && (name === '中介费' || name === '预存费' || Boolean(fee.feeSubjectId));
}

function blank(value: unknown) {
  return value == null || (typeof value === 'string' && !value.trim());
}

/** 先校验原金额，再逐行判断两种表示是否生效；保留行身份直至科目核实。 */
export function readRegistrationFeeRows(raw: unknown): FeeRow[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) invalid('其他付费须按行提交');
  const rows: FeeRow[] = [];
  for (const value of raw) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('其他付费行格式无效');
    const row = value as Record<string, unknown>;
    const name = typeof row.costName === 'string' ? row.costName.trim() : '';
    const label = name || '其他付费';
    const costMoney = blank(row.costMoney) ? '0.00' : money(row.costMoney, label);
    const costMethod = readFeeCostMethod(row.costMethod);
    const fee: FeeRow = {};
    if (costMoney !== '0.00' && costMethod !== 0) {
      if (!name) invalid('正额其他付费缺少费名');
      if (costMethod == null || costMethod < 1) invalid(`${name}：收费方式无效`);
      if (costMethod === 2) invalid(`${name}：首期退还与正额应收冲突，请确认退还条款`);
      const id = row.feeSubjectId;
      if (id != null && !uuidSchema.safeParse(id).success) invalid(`${name}：费用科目 ID 无效`);
      fee.current = {
        costName: name,
        costMoney,
        costMethod,
        feeSubjectId: typeof id === 'string' ? id.toLowerCase() : null,
        dicId: typeof row.dicId === 'string' ? row.dicId : null,
        remark: typeof row.remark === 'string' ? row.remark : null,
      };
    }
    if (typeof row.feeSubjectId === 'string' && !blank(row.amount)) {
      const amount = money(row.amount, label);
      if (amount !== '0.00') {
        if (!uuidSchema.safeParse(row.feeSubjectId).success) invalid(`${label}：费用科目 ID 无效`);
        fee.legacy = { feeSubjectId: row.feeSubjectId.toLowerCase(), amount };
        // 同行混传时 remark 属于新版，即使新版只是占位。
        const hasNewFeeFields = 'costName' in row || 'costMethod' in row || 'costMoney' in row || 'dicId' in row;
        if (!hasNewFeeFields && typeof row.remark === 'string') fee.legacy.remark = row.remark;
      }
    }
    if (fee.current || fee.legacy) rows.push(fee);
  }
  return rows;
}

/** 租客其他付费字典中，维护者用「宽带费」词条的 itemKey 指向已确认的科目 ID。 */
export async function resolveRegistrationFees(tx: TenantTxClient, companyId: string, rows: FeeRow[]): Promise<RegistrationFee[]> {
  if (!rows.length) return [];
  const hasNew = rows.some((r) => r.current);
  const ids = rows.flatMap((r) => r.legacy ? [r.legacy.feeSubjectId] : []);
  const subjects = await tx.feeSubject.findMany({
    where: { companyId, OR: [{ id: { in: ids } }, ...(hasNew ? [{ groupCode: '57' }] : [])] },
    select: { id: true, groupCode: true, subjectCode: true, subjectName: true, isActive: true, tradeDirection: true, level: true },
  });
  const broadband = rows.some((r) => r.current?.costName === '宽带费')
    ? await tx.sysDictionaryItem.findMany({ where: { companyId, dictCode: 'tenants_other_cost', itemLabel: '宽带费', isActive: true }, select: { itemKey: true } })
    : [];
  const resolved: RegistrationFee[] = [];
  const broadbandSubjectId = broadband.length === 1 ? broadband[0].itemKey.toLowerCase() : null;
  const currentIds = new Set<string>();
  const legacyIds = new Set<string>();
  for (const { current, legacy } of rows) {
    const legacySubject = legacy && subjects.find((s) => s.id === legacy.feeSubjectId);
    if (!current) {
      if (legacy && legacySubject) {
        legacyIds.add(legacySubject.id);
        resolved.push({ subject: legacySubject, snapshot: legacy });
      }
      continue;
    }
    const { costName } = current;
    const candidates = subjects.filter((s) => matchesSubject(current, s, broadbandSubjectId));
    const subject = candidates[0];
    if (candidates.length !== 1 || !subject.isActive || subject.level !== 2 || subject.tradeDirection === 'PAYABLE') {
      invalid(`${costName}：缺少或无法确认有效应收科目，请由有「维护系统字典与费用科目」权限的人在公司配置中确认后再登记`);
    }
    if (legacySubject && legacy && (legacySubject.id !== subject.id || legacy.amount !== current.costMoney || current.costMethod !== 1)) {
      invalid(`${costName}：同一行的新旧收费条款冲突`);
    }
    currentIds.add(subject.id);
    resolved.push({ subject, snapshot: { ...current, feeSubjectId: subject.id } });
  }
  for (const id of legacyIds) {
    if (currentIds.has(id)) invalid('分行的新旧费用引用同一科目：同笔只留一种表示，不同笔请按单一格式分行重提');
  }
  return resolved;
}

function checkCoverage(stages: RentStagePreview[], start: string, end: string) {
  let next = start;
  for (const [i, stage] of stages.entries()) {
    if (stage.payCount !== i + 1 || !isValidIsoDateStr(stage.startDate) || !isValidIsoDateStr(stage.endDate) ||
        !isValidIsoDateStr(stage.dueDate) || stage.startDate !== next || stage.endDate < stage.startDate || stage.endDate > end) {
      invalid(`第 ${i + 1} 期与租期冲突：应从 ${next} 开始，结束日不得越界`);
    }
    next = new Date(Date.parse(`${stage.endDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  }
  if (!stages.length || stages[stages.length - 1].endDate !== end) invalid(`账期未覆盖 ${next} 至 ${end}`);
}

function readStageTable(table: unknown, key: string): RentStagePreview[] {
  if (!Array.isArray(table) || !table.length) invalid(`${key} 分期表不能为空`);
  return table.map((value, i) => {
    if (!value || typeof value !== 'object') invalid(`${key} 第 ${i + 1} 期格式无效`);
    const row = value as Record<string, unknown>;
    const parsed = ContractRentStageInputSchema.safeParse({
      ...row, payCount: readFeeCostMethod(row.payCount),
      freeRentDays: row.freeRentDays === undefined ? undefined : readFeeCostMethod(row.freeRentDays),
    });
    if (!parsed.success) invalid(`${key} 第 ${i + 1} 期 ${parsed.error.issues[0].path.join('.')} 无效`);
    return parsed.data;
  }).sort((a, b) => a.payCount - b.payCount);
}

export function readFeeLease(raw: Record<string, unknown>) {
  const start = String(raw.contractStart ?? raw.leaseStarttime ?? '').trim();
  const end = String(raw.contractEnd ?? raw.leaseEndtime ?? '').trim();
  if (!isValidIsoDateStr(start) || !isValidIsoDateStr(end) || end < start) invalid('合同起止日期无效');
  const paymentCode = raw.paymentMethodCode ?? raw.paymentMethod ?? '1';
  const method = parseTenantPaymentMethod(paymentCode);
  const code = String(paymentCode).trim();
  const keys = method === -1 ? ['irregularPayList', 'incomeList', 'rentStages'] : ['incomeList', 'rentStages'];
  const tables = keys.filter((key) => raw[key] !== undefined).map((key) => readStageTable(raw[key], key));
  if (method === -1 && !tables.length) invalid('不规则分期须提供完整的手填分期表');
  return { start, end, code, method, tables };
}

/** 只供租客新登记显式调用。先重建完整租金表，再逐笔分摊；两个保存 POST 都不能信任回传的试算。 */
export function registrationFeeSchedule(
  raw: Record<string, unknown>, lease: ReturnType<typeof readFeeLease>, end: string,
  insideAreaSqm: string | null, earnestDeduction: string, fees: RegistrationFee[],
) {
  const { start, method, code, tables } = lease;
  const term = deriveLeaseTermFromDates(start, end);
  const base = {
    ...raw, ...term, leaseStarttime: start, leaseEndtime: end, leasePrice: money(raw.rentPrice ?? raw.leasePrice, '租金'),
    giveDays: raw.freeRentDays ?? raw.giveDays, paymentMethod: method, otherFees: [],
    otherDeposits: normalizeTenantOtherDeposits(raw.otherDeposits),
  };
  let stages: RentStagePreview[];
  let regularPreview: ReturnType<typeof previewQftTenantSchedule> | undefined;
  if (method === -1) {
    stages = tables[0];
  } else if (/^[a-z_]+$/.test(code)) {
    stages = generateContractRentStages({
      contractStart: start,
      contractEnd: end,
      paymentMethodCode: code,
      rentPrice: base.leasePrice,
      freeRentDays: Number(base.giveDays ?? 0),
      annualEscalationPct: Number(raw.annualEscalationPct ?? 0),
    });
  } else {
    regularPreview = previewQftTenantSchedule(base, earnestDeduction, insideAreaSqm, true);
    stages = regularPreview.stages.map((s) => ({
      payCount: s.payCount, startDate: s.startDate, endDate: s.endDate, dueDate: s.dueDate, freeRentDays: s.freeRentDays, stageAmount: s.grossRentAmount,
    }));
  }
  checkCoverage(stages, start, end);
  for (const table of tables) {
    checkCoverage(table, start, end);
    const conflict = stages.findIndex((s, i) => !isDeepStrictEqual(s, table[i]));
    if (conflict !== -1 || stages.length !== table.length) invalid(`第 ${conflict === -1 ? stages.length + 1 : conflict + 1} 期与生效分期冲突`);
  }
  const stageFees: RegistrationStageFee[][] = stages.map(() => []);
  for (const { subject, snapshot } of fees) {
    const fee = 'costMethod' in snapshot ? snapshot : { costName: subject.subjectName, costMethod: 1, costMoney: snapshot.amount };
    const check = validatePaymentMethodAgainstLeaseTerm({ ...fee, ...term });
    if (!check.valid) invalid(`${fee.costName}：${check.message}`);
    // 方式 3 复用本系统周年分摊；全房通频次待采集。
    let amounts;
    try {
      amounts = allocateFeesToStages(stages, [fee], start, end, true);
    } catch (err) {
      invalid(`${fee.costName}：${err instanceof Error ? err.message : '收费周期无效'}`);
    }
    amounts.forEach((amount, i) => {
      if (amount.gt(0)) stageFees[i].push({ feeSubjectId: subject.id, subject, amount: toMoneyStr(amount), remark: snapshot.remark ?? undefined });
    });
  }
  // 以已校验的租金行试算抵扣和押金，两种引擎的日期与租金都不再二次生成。
  const preview = regularPreview ?? previewQftTenantSchedule({ ...base, paymentMethod: -1, irregularPayList: stages }, earnestDeduction, insideAreaSqm);
  preview.stages.forEach((s, i) => {
    const amount = toMoneyStr(stageFees[i].reduce((sum, f) => sum.plus(f.amount), toDecimal(0)));
    s.otherFeesAmount = s.otherFeeAdd = amount;
    s.stageTotalAmount = s.netPayableOrReceivable = addMoney(s.stageTotalAmount, amount);
    s.willGenerateBill = i === 0 || raw.generateAllStageBills !== false;
    preview.otherFeesTotal = addMoney(preview.otherFeesTotal, amount);
  });
  preview.billsToGenerateCount = preview.stages.filter((s) => s.willGenerateBill).length;
  preview.totalAmount = preview.totalReceivable = addMoney(preview.totalAmount, preview.otherFeesTotal);
  preview.incomeList = preview.stages;
  return { stages, stageFees, preview };
}
