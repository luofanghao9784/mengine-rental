import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES, HOUSING_FILING_FLAG_KEY } from '@mengine/contracts';
import {
  Prisma, type ContractHousingFiling, type ContractHousingFilingResult, type ContractHousingFilingStatus,
  type TenantTxClient,
} from '@mengine/database';
import { DomainHttpException } from '../../common/http-envelope';
import type { TenantPrismaService } from '../../common/tenant-prisma.service';

export type FilingAction =
  | { action: 'MARK_ENTERED'; acceptedOn: string }
  | { action: 'SUBMIT_FINAL_REVIEW' }
  | { action: 'MARK_FILED'; finalReviewedOn: string }
  | { action: 'REJECT_FINAL_REVIEW'; finalReviewedOn: string; reason?: string }
  | { action: 'TERMINATE_CONTRACT' }
  | { action: 'RESUBMIT_MATERIALS'; acceptedOn: string };

export type HousingFilingCommand = FilingAction & { expectedVersion: number };

type FilingTarget = Readonly<{ companyId: string; contractId: string; operatorUserId: string }>;

export type FilingAuthorization = {
  /** 只用本事务；先锁授权依赖，再锁房源和范围依赖的房间（同表按 ID），核心随后锁合同。 */
  lockDependencies(tx: TenantTxClient, target: FilingTarget): Promise<void>;
  /** 所有依赖和合同已加锁。只用本事务的新语句复验，不能复用 guard 的授权快照。 */
  revalidate(tx: TenantTxClient, target: FilingTarget): Promise<boolean>;
};

type CommitInput = FilingTarget & { command: HousingFilingCommand; authorization?: FilingAuthorization };
export type FilingProjection = Pick<ContractHousingFiling, 'status' | 'version'>;
export type CurrentFiling = FilingProjection & Pick<ContractHousingFiling, 'finalReviewResult' | 'finalReviewReason' | 'acceptedOn' | 'finalReviewedOn'>;

const transitions = {
  MARK_ENTERED: { from: 'PENDING_ENTRY', to: 'ENTERED' },
  SUBMIT_FINAL_REVIEW: { from: 'ENTERED', to: 'FINAL_REVIEW' },
  MARK_FILED: { from: 'FINAL_REVIEW', to: 'FILED' },
  REJECT_FINAL_REVIEW: { from: 'FINAL_REVIEW', to: 'FINAL_REJECTED' },
  TERMINATE_CONTRACT: { from: 'FINAL_REJECTED', to: 'FINAL_REJECTED' },
  RESUBMIT_MATERIALS: { from: 'FINAL_REJECTED', to: 'ENTERED' },
} satisfies Record<FilingAction['action'], { from: ContractHousingFilingStatus; to: ContractHousingFilingStatus }>;

function notFound() {
  return new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '备案不可访问');
}

function versionConflict() {
  return new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, '备案版本已变化，请刷新后确认');
}

const shanghaiCalendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit',
});

function invalidDates() {
  return new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '备案业务日期无效');
}

/** 纯函数：校验 `YYYY-MM-DD` 是真实日历日且不晚于当前上海自然日。 */
export function requiredBusinessDay(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
    throw invalidDates();
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  const parts = shanghaiCalendar.formatToParts(new Date());
  const today = ['year', 'month', 'day'].map(name => parts.find(part => part.type === name)?.value).join('-');
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value || value > today) throw invalidDates();
  return value;
}

/** 纯函数：按当前行和命令算出目标状态、结果与业务日；非法边直接抛业务异常。 */
export function transition(current: CurrentFiling, command: HousingFilingCommand) {
  const rule = transitions[command.action];
  if (!rule || current.status !== rule.from || current.finalReviewResult !== null) {
    throw new DomainHttpException(HttpStatus.CONFLICT, 'HOUSING_FILING_INVALID_TRANSITION', '当前进度不允许此备案操作');
  }
  const status = rule.to;
  const result: ContractHousingFilingResult | null = command.action === 'TERMINATE_CONTRACT' ? 'TERMINATE_CONTRACT' : null;
  const reason = command.action === 'REJECT_FINAL_REVIEW' ? command.reason ?? null
    : status === 'FINAL_REJECTED' ? current.finalReviewReason : null;
  const eventResult: ContractHousingFilingResult | null = command.action === 'RESUBMIT_MATERIALS' ? 'RESUBMIT_MATERIALS' : result;
  const recordsAcceptance = command.action === 'MARK_ENTERED' || command.action === 'RESUBMIT_MATERIALS';
  const acceptedOn = recordsAcceptance ? requiredBusinessDay(command.acceptedOn) : current.acceptedOn?.toISOString().slice(0, 10);
  if (!acceptedOn) throw new Error('备案缺少已持久化的受理日');
  const finalReviewedOn = command.action === 'MARK_FILED' || command.action === 'REJECT_FINAL_REVIEW'
    ? requiredBusinessDay(command.finalReviewedOn)
    : recordsAcceptance ? null : current.finalReviewedOn?.toISOString().slice(0, 10) ?? null;
  if (finalReviewedOn !== null && finalReviewedOn < acceptedOn) throw invalidDates();
  return { status, result, reason, eventResult, acceptedOn, finalReviewedOn, note: command.action === 'REJECT_FINAL_REVIEW' ? reason : null };
}

async function lockContract(tx: TenantTxClient, target: FilingTarget) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM public.contract_treaties
    WHERE company_id = ${target.companyId}::uuid AND id = ${target.contractId}::uuid
      AND deleted_at IS NULL AND rent_type = 'TENANT_RECEIVABLE'
    FOR SHARE`;
  if (rows.length !== 1) throw notFound();
}

async function writeFiling(tx: TenantTxClient, target: FilingTarget, command: HousingFilingCommand): Promise<FilingProjection> {
  const { companyId, contractId, operatorUserId } = target;
  const current = await tx.contractHousingFiling.findUnique({
    where: { companyId_contractId: { companyId, contractId } },
    select: { status: true, version: true, finalReviewResult: true, finalReviewReason: true, acceptedOn: true, finalReviewedOn: true },
  });
  if (!current) throw notFound();
  if (current.version !== command.expectedVersion) throw versionConflict();
  const next = transition(current, command);
  const [updated] = await tx.$queryRaw<FilingProjection[]>`
    UPDATE public.contract_housing_filings
    SET status = ${next.status}::public."ContractHousingFilingStatus",
        final_review_result = ${next.result}::public."ContractHousingFilingResult",
        final_review_reason = ${next.reason},
        accepted_on = ${next.acceptedOn}::date, final_reviewed_on = ${next.finalReviewedOn}::date,
        filed_at = CASE WHEN ${next.status} = 'FILED' THEN now() ELSE filed_at END,
        version = version + 1
    WHERE company_id = ${companyId}::uuid AND contract_id = ${contractId}::uuid AND version = ${command.expectedVersion}::int
    RETURNING status::text AS status, version`;
  if (!updated) throw versionConflict();

  await tx.$executeRaw`
    INSERT INTO public.contract_housing_filing_events
      (company_id, contract_id, from_status, to_status, final_review_result, note, operator_company_id, operator_user_id,
       accepted_on, final_reviewed_on)
    VALUES (${companyId}::uuid, ${contractId}::uuid, ${current.status}::public."ContractHousingFilingStatus",
            ${updated.status}::public."ContractHousingFilingStatus", ${next.eventResult}::public."ContractHousingFilingResult",
            ${next.note}, ${companyId}::uuid, ${operatorUserId}::uuid, ${next.acceptedOn}::date, ${next.finalReviewedOn}::date)`;
  return updated;
}

/**
 * 企业开关的唯一解释：只接受公司行的 `BOOLEAN` / `ON`；缺失、`OFF` 或异常值一律关。
 * 签约、读、写共用本函数，页面只用窄读接口返回的门禁结果，不再解析字符串。
 */
export async function isHousingFilingEnabled(tx: TenantTxClient, companyId: string): Promise<boolean> {
  const flag = await tx.companyFeatureFlag.findFirst({
    where: { companyId, flagKey: HOUSING_FILING_FLAG_KEY },
    select: { valueType: true, flagValue: true },
  });
  return flag?.valueType === 'BOOLEAN' && flag.flagValue === 'ON';
}

/**
 * 真签初始建档：同一签约事务内、开关打开时按唯一键「不存在才建」写一条 `PENDING_ENTRY`。
 * 自动建档不是状态转换，不写流水、不伪造操作者；重复调用不覆写既有行。
 */
export async function ensureHousingFilingOnSign(
  tx: TenantTxClient,
  { companyId, contractId }: { companyId: string; contractId: string },
): Promise<boolean> {
  if (!(await isHousingFilingEnabled(tx, companyId))) return false;
  const inserted = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO public.contract_housing_filings (company_id, contract_id)
    VALUES (${companyId}::uuid, ${contractId}::uuid)
    ON CONFLICT (company_id, contract_id) DO NOTHING
    RETURNING id`;
  return inserted.length === 1;
}

/** 当前行允许的动作集，仅供展示与复验；最终仍由 transition 独立判定。 */
export function allowedFilingActions(current: CurrentFiling): FilingAction['action'][] {
  if (current.finalReviewResult !== null) return [];
  return (Object.keys(transitions) as Array<FilingAction['action']>).filter(
    (action) => transitions[action].from === current.status,
  );
}

function isDatabaseLockAbort(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2010'
    && (error.meta?.code === '55P03' || error.meta?.code === '40P01');
}

export async function commitHousingFiling(
  db: Pick<TenantPrismaService, 'withTenant'>,
  { companyId, contractId, operatorUserId, command, authorization }: CommitInput,
): Promise<FilingProjection> {
  if (!authorization) throw notFound();
  if (!Number.isInteger(command.expectedVersion) || command.expectedVersion < 1 || command.expectedVersion > 2_147_483_647) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '备案版本必须为正整数');
  }
  const target: FilingTarget = { companyId, contractId, operatorUserId };
  let abortedStatement: Prisma.PrismaClientKnownRequestError | undefined;
  try {
    return await db.withTenant(companyId, async tx => {
      try {
        await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
        await authorization.lockDependencies(tx, target);
        await lockContract(tx, target);
        if (await authorization.revalidate(tx, target) !== true) throw notFound();
        return await writeFiling(tx, target, command);
      } catch (error) {
        // 同一事务的语句已使 PostgreSQL 中止；原错必须离开回调，不能继续或进入提交。
        if (isDatabaseLockAbort(error)) abortedStatement = error;
        throw error;
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } catch (error) {
    if (!abortedStatement || error !== abortedStatement) throw error;
    throw new DomainHttpException(HttpStatus.SERVICE_UNAVAILABLE, 'HOUSING_FILING_RETRYABLE', '备案繁忙，本次未保存，请稍后手动重新提交');
  }
}
