import { describe, expect, it } from 'vitest';
import { HousingFilingPatchSchema, HousingFilingQuerySchema } from '@mengine/contracts';
import {
  allowedFilingActions,
  requiredBusinessDay,
  transition,
  type CurrentFiling,
} from '../src/modules/contract/contract-housing-filing';

const acceptedOn = '2026-12-01';

function row(status: CurrentFiling['status'], extra: Partial<CurrentFiling> = {}): CurrentFiling {
  return {
    status,
    version: 1,
    finalReviewResult: null,
    finalReviewReason: null,
    acceptedOn: status === 'PENDING_ENTRY' ? null : new Date(`${acceptedOn}T00:00:00Z`),
    finalReviewedOn: status === 'FILED' || status === 'FINAL_REJECTED' ? new Date('2026-12-03T00:00:00Z') : null,
    ...extra,
  };
}

const next = (status: CurrentFiling['status'], command: Parameters<typeof transition>[1]) =>
  transition(row(status), command);

describe('住建备案状态机（纯函数，五状态）', () => {
  it('允许边覆盖全部六条合法转换并给出目标状态', () => {
    expect(next('PENDING_ENTRY', { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn })).toMatchObject({ status: 'ENTERED', acceptedOn });
    expect(next('ENTERED', { action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 })).toMatchObject({ status: 'FINAL_REVIEW' });
    expect(next('FINAL_REVIEW', { action: 'MARK_FILED', expectedVersion: 3, finalReviewedOn: '2026-12-03' })).toMatchObject({
      status: 'FILED', finalReviewedOn: '2026-12-03',
    });
    expect(next('FINAL_REVIEW', { action: 'REJECT_FINAL_REVIEW', expectedVersion: 3, finalReviewedOn: '2026-12-03', reason: '缺材料' })).toMatchObject({
      status: 'FINAL_REJECTED', result: null, reason: '缺材料', eventResult: null, note: '缺材料',
    });
    expect(next('FINAL_REJECTED', { action: 'TERMINATE_CONTRACT', expectedVersion: 4 })).toMatchObject({
      status: 'FINAL_REJECTED', result: 'TERMINATE_CONTRACT',
    });
    expect(next('FINAL_REJECTED', { action: 'RESUBMIT_MATERIALS', expectedVersion: 4, acceptedOn: '2026-12-05' })).toMatchObject({
      status: 'ENTERED', acceptedOn: '2026-12-05', finalReviewedOn: null, eventResult: 'RESUBMIT_MATERIALS', note: null,
    });
  });

  it('同状态重复、跳步、已备案回退、无选择直返已录入全部拒绝', () => {
    const conflict = { errorCode: 'HOUSING_FILING_INVALID_TRANSITION' };
    expect(() => next('ENTERED', { action: 'MARK_ENTERED', expectedVersion: 2, acceptedOn })).toThrow(expect.objectContaining(conflict));
    expect(() => next('PENDING_ENTRY', { action: 'MARK_FILED', expectedVersion: 1, finalReviewedOn: '2026-12-03' })).toThrow(expect.objectContaining(conflict));
    expect(() => next('FILED', { action: 'RESUBMIT_MATERIALS', expectedVersion: 4, acceptedOn: '2026-12-05' })).toThrow(expect.objectContaining(conflict));
    expect(() => next('FINAL_REVIEW', { action: 'MARK_ENTERED', expectedVersion: 3, acceptedOn })).toThrow(expect.objectContaining(conflict));
  });

  it('终审未选结果进入终审后记录为空；终止后当前行保留结果而流水记同一次解除', () => {
    const review = next('ENTERED', { action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 });
    expect(review.result).toBeNull();
    expect(review.finalReviewedOn).toBeNull();
    const terminated = next('FINAL_REJECTED', { action: 'TERMINATE_CONTRACT', expectedVersion: 4 });
    expect(terminated.result).toBe('TERMINATE_CONTRACT');
    expect(terminated.eventResult).toBe('TERMINATE_CONTRACT');
  });

  it('终审日不得早于受理日，受理日缺失或非自然日拒绝', () => {
    expect(() => next('FINAL_REVIEW', { action: 'MARK_FILED', expectedVersion: 3, finalReviewedOn: '2026-11-30' }))
      .toThrow(expect.objectContaining({ errorCode: 'VALIDATION_ERROR' }));
    expect(() => next('PENDING_ENTRY', { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-02-30' }))
      .toThrow(expect.objectContaining({ errorCode: 'VALIDATION_ERROR' }));
    expect(() => next('PENDING_ENTRY', { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-1-1' }))
      .toThrow(expect.objectContaining({ errorCode: 'VALIDATION_ERROR' }));
  });

  it('业务日不得晚于上海当前自然日', () => {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date());
    const today = ['year', 'month', 'day'].map((name) => parts.find((part) => part.type === name)?.value).join('-');
    expect(requiredBusinessDay(today)).toBe(today);
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect(() => requiredBusinessDay(tomorrow)).toThrow(expect.objectContaining({ errorCode: 'VALIDATION_ERROR' }));
  });

  it('动作集：终审未通过只剩终止与重报，其它状态各按其边', () => {
    expect(allowedFilingActions(row('PENDING_ENTRY'))).toEqual(['MARK_ENTERED']);
    expect(allowedFilingActions(row('ENTERED'))).toEqual(['SUBMIT_FINAL_REVIEW']);
    expect(allowedFilingActions(row('FINAL_REVIEW'))).toEqual(['MARK_FILED', 'REJECT_FINAL_REVIEW']);
    expect(allowedFilingActions(row('FINAL_REJECTED'))).toEqual(['TERMINATE_CONTRACT', 'RESUBMIT_MATERIALS']);
    expect(allowedFilingActions(row('FINAL_REJECTED', { finalReviewResult: 'TERMINATE_CONTRACT' }))).toEqual([]);
  });
});

describe('住建备案窄载荷', () => {
  it('接受六个动作的最小载荷', () => {
    const payloads = [
      { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn },
      { action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 2 },
      { action: 'MARK_FILED', expectedVersion: 3, finalReviewedOn: '2026-12-03' },
      { action: 'REJECT_FINAL_REVIEW', expectedVersion: 3, finalReviewedOn: '2026-12-03', reason: '缺材料' },
      { action: 'TERMINATE_CONTRACT', expectedVersion: 4 },
      { action: 'RESUBMIT_MATERIALS', expectedVersion: 4, acceptedOn: '2026-12-05' },
    ];
    for (const payload of payloads) {
      expect(HousingFilingPatchSchema.safeParse(payload).success, JSON.stringify(payload)).toBe(true);
    }
  });

  it('拒绝夹带合同、企业或操作人字段，以及缺失业务日与非法版本', () => {
    expect(HousingFilingPatchSchema.safeParse({
      action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn, contractId: 'x',
    }).success).toBe(false);
    expect(HousingFilingPatchSchema.safeParse({
      action: 'SUBMIT_FINAL_REVIEW', expectedVersion: 1, operatorUserId: 'x',
    }).success).toBe(false);
    expect(HousingFilingPatchSchema.safeParse({ action: 'MARK_ENTERED', expectedVersion: 1 }).success).toBe(false);
    expect(HousingFilingPatchSchema.safeParse({ action: 'MARK_ENTERED', expectedVersion: 0, acceptedOn }).success).toBe(false);
    expect(HousingFilingPatchSchema.safeParse({ action: 'MARK_FILED', expectedVersion: 2, finalReviewedOn: '2026-02-30' }).success).toBe(false);
    expect(HousingFilingPatchSchema.safeParse({ action: 'MARK_FILED', expectedVersion: 2, finalReviewedOn: '2026-12-03', reason: '多余' }).success).toBe(false);
  });

  it('查询只接受页大小与游标', () => {
    expect(HousingFilingQuerySchema.parse({})).toEqual({ pageSize: 20 });
    expect(HousingFilingQuerySchema.safeParse({ pageSize: '51' }).success).toBe(false);
    expect(HousingFilingQuerySchema.safeParse({ cursor: 'not-a-uuid' }).success).toBe(false);
    expect(HousingFilingQuerySchema.safeParse({ pageSize: '10', contractId: 'x' }).success).toBe(false);
  });
});