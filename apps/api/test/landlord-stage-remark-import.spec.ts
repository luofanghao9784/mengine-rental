import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AUTH_CODES, buildDefaultPositionCorePermissions, type WorkContextDto } from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone, REDACTED_MONEY } from '@mengine/domain-rules';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { AppModule } from '../src/app.module';
import { buildQftExcelBuffer } from '../src/common/excel.util';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

const companyId = DEMO_IDS.companyAlpha, storeId = DEMO_IDS.storePudong;
const prefix = `测试-勿用-${randomUUID().replaceAll('-', '').slice(0, 16)}-`;
const flows = '/api/v1/finance/flows', bills = '/api/v1/finance/bills';
const matched = { totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] };
type Profile = { memberId: string; authCodes: string[]; workContext: WorkContextDto };
type Flow = { id: string; serialNumber: string; version: number; remark: string | null };
type Bill = { id: string; version: number; contractId: string; billTerm: string };

describe('#387 分期原流备注导回 HTTP', () => {
  let app: NestFastifyApplication, db: TenantPrismaService, admin: string;
  const housingIds: string[] = [], keys: string[] = [], userIds: string[] = [], positions: string[] = [];
  const foreignId = randomUUID(), foreignBillId = randomUUID();
  async function request<T>(method: 'GET' | 'POST' | 'PUT', url: string, status: number, actor?: string, body?: object, key?: string) {
    const res = await app.inject({ method, url, headers: { ...(actor && { authorization: `Bearer ${actor}` }),
      ...(key && { 'idempotency-key': key }), ...(body && { 'content-type': 'application/json' }) }, payload: body && JSON.stringify(body) });
    expect(res.statusCode, `${method} ${url}`).toBe(status);
    return res.json().data as T;
  }
  async function login(account: string) {
    const data = await request<{ tokens: { accessToken: string } }>('POST', '/api/v1/auth/login', 200, undefined,
      { account, companyId, password: process.env.E2E_SEED_PASSWORD });
    return data.tokens.accessToken;
  }
  const profile = (actor: string) => request<Profile>('GET', '/api/v1/auth/me', 200, actor);
  const switchStore = (actor: string, id: string) => request('PUT', '/api/v1/auth/work-context', 200, actor, { mode: 'STORE', storeId: id });
  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(TenantPrismaService);
    admin = await login('admin@demo.local');
    await switchStore(admin, storeId);
  });
  async function employee(label: string, code: string, viewHouseDepositMoney?: boolean) {
    const name = `${prefix}${label}`, account = `${name}@example.invalid`, phone = `000${randomInt(10000000, 100000000)}`;
    const user = await db.runtime.userAccount.create({ data: { realName: name, username: account,
      phoneEncrypted: encryptPii(phone), phoneMasked: maskPhone(phone), phoneHash: hmacBlindIndex(phone),
      passwordHash: hashPassword(process.env.E2E_SEED_PASSWORD!) } });
    userIds.push(user.id);
    const positionId = await db.withTenant(companyId, async tx => {
      const p = await tx.positionRole.create({ data: { companyId, roleName: name, roleCode: name, dataRange: 'GROUP',
        ...(viewHouseDepositMoney !== undefined && { fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney },
          corePermissions: buildDefaultPositionCorePermissions(true) as unknown as Prisma.InputJsonValue }),
        visibleRangePolicy: { create: { companyId, primaryScopeMode: 'ALL', canSeeStoreIds: [DEMO_IDS.storeXuhui] } } } });
      const perm = await tx.platformPermissionCatalog.findFirstOrThrow({ where: { authCode: code } });
      await tx.positionPermission.create({ data: { companyId, authCode: code, positionId: p.id, permissionId: perm.id } });
      await tx.companyMember.create({ data: { companyId, storeId, userId: user.id, groupId: DEMO_IDS.groupPudongA,
        positionId: p.id, userNumber: name, displayName: name } });
      return p.id;
    });
    positions.push(positionId);
    const actor = await login(account), me = await profile(actor);
    expect(me).toMatchObject({ isSuperManager: false, dataRange: 'GROUP', groupId: DEMO_IDS.groupPudongA,
      workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId } });
    expect(me.authCodes).toEqual([code]);
    return { actor, me };
  }
  async function paidStage(label: string, groupId: string) {
    const houseCode = prefix + label;
    const house = await request<{ id: string; landlordContractId: string }>('POST', '/api/v1/housings/register', 201, admin, {
      storeId, groupId, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
      houseCode, doorNumber: houseCode, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
      landlordName: `${houseCode}房东`, landlordPhone: `138${randomInt(10000000, 100000000)}`,
      hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31', joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
    });
    housingIds.push(house.id);
    for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN'] as const) {
      const pending = await db.withTenant(companyId, tx => tx.approvalInstance.findMany({
        where: { companyId, bizEntityId: house.landlordContractId, bizScene: scene, auditStatus: 'PENDING' },
      }));
      for (const a of pending) await request('POST', `/api/v1/approvals/${a.id}/decision`, 200, admin, { decision: 'APPROVE', version: a.version });
    }
    const list = await request<Bill[]>('GET', `${bills}?keyword=${encodeURIComponent(houseCode)}&tradeDirection=PAYABLE`, 200, admin);
    const stages = list.filter(b => b.contractId === house.landlordContractId && b.billTerm === '第1期');
    expect(stages).toHaveLength(1);
    const [bill] = stages, key = randomUUID();
    keys.push(key);
    const flow = await request<Flow>('POST', `${bills}/${bill.id}/settle`, 200, admin, { version: bill.version, tradeAmount: '20.00',
      paymentMethodCode: 'cash', transactionAt: '2032-01-01T12:00:00Z', evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'] }, key);
    return { bill, flow };
  }
  const snapshot = (company: string, id: string) => db.withTenant(company, async tx => ({
    flow: await tx.financeFlowRecord.findUniqueOrThrow({ where: { companyId: company, id },
      select: { id: true, serialNumber: true, version: true, remark: true, auditorMemberId: true, reviewerMemberId: true,
        cashierMemberId: true, finalAuditorMemberId: true, _count: { select: { allocations: true } } } }),
    audits: await tx.financialAuditLog.findMany({ where: { companyId: company, entityType: 'FinanceFlowRecord', entityId: id, actionCode: 'FLOW_REMARK_IMPORTED' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { actorMemberId: true, beforeState: true, afterState: true } }),
  }));
  it('受限账号原件、改单格、重传、混入他组及乙企业，切店和缺权均不误写', async () => {
    const { actor, me } = await employee('同组', AUTH_CODES.FINANCE_FLOW_VIEW);
    const denied = await employee('无流水权', AUTH_CODES.FINANCE_BILL_VIEW);
    const target = await paidStage('目标', DEMO_IDS.groupPudongA), control = await paidStage('对照', DEMO_IDS.groupPudongB);
    const beta = DEMO_IDS.companyBeta, foreignSerial = `${prefix}乙企业原流`;
    await db.withTenant(beta, async tx => {
      const base = { companyId: beta, storeId: DEMO_IDS.storeNanshan, tradeDirection: 'PAYABLE' as const };
      const day = new Date('2032-01-01T12:00:00Z');
      await tx.financeBill.create({ data: { ...base, id: foreignBillId, sourceType: 'CONTRACT_CYCLE', billTerm: '第1期',
        billCode: `${prefix}乙企业首期`, counterpartyType: 'LANDLORD', counterpartyName: `${prefix}房东`,
        tradeDate: day, receivableAmount: '100.00', realAmount: '20.00', debtAmount: '80.00', billStatus: 'PARTIAL' } });
      await tx.financeFlowRecord.create({ data: { ...base, id: foreignId, serialNumber: foreignSerial, transactionAt: day,
        paymentMethodCode: 'cash', tradeAmount: '20.00', remark: `${prefix}乙企业原文` } });
      await tx.financialAuditLog.create({ data: { companyId: beta, entityId: foreignId, entityType: 'FinanceFlowRecord',
        actionCode: 'LANDLORD_STAGE_SETTLED', deltaAmount: '20.00', afterState: { billId: foreignBillId, tradeDirection: 'PAYABLE' } } });
    });
    expect(await db.withTenant(companyId, tx => tx.financeFlowRecord.count({ where: { companyId, serialNumber: foreignSerial } }))).toBe(0);
    const foreignBefore = await snapshot(beta, foreignId), controlBefore = await snapshot(companyId, control.flow.id);
    expect(foreignBefore).toMatchObject({ flow: { id: foreignId, serialNumber: foreignSerial, remark: `${prefix}乙企业原文`, version: 1 }, audits: [] });
    const before = await snapshot(companyId, target.flow.id);
    expect(before).toMatchObject({ flow: { auditorMemberId: null, reviewerMemberId: null, cashierMemberId: null,
      finalAuditorMemberId: null, _count: { allocations: 0 } }, audits: [] });
    const heads = () => db.withTenant(companyId, tx => tx.financeBill.findMany({
      where: { companyId, id: { in: [target.bill.id, control.bill.id] } }, orderBy: { id: 'asc' },
      select: { id: true, version: true, realAmount: true, debtAmount: true, receivableAmount: true },
    }));
    const headsBefore = await heads();
    expect(headsBefore.map(b => [b.receivableAmount, b.realAmount, b.debtAmount].map(n => n.toFixed(2))))
      .toEqual([['100.00', '20.00', '80.00'], ['100.00', '20.00', '80.00']]);
    const res = await app.inject({ method: 'GET', url: `${flows}/export?viewMode=summary&keyword=${encodeURIComponent(target.flow.serialNumber)}`,
      headers: { authorization: `Bearer ${actor}` } });
    expect(res.statusCode).toBe(200);
    const workbook = XLSX.read(res.rawPayload, { type: 'buffer' }), sheet = workbook.Sheets['第1页'];
    const [headers, row, ...rest] = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 });
    const serial = headers.indexOf('财务流水号'), remark = headers.indexOf('备注');
    expect([row[serial], rest.length]).toEqual([target.flow.serialNumber, 0]);
    const upload = (bytes: Buffer, expectedWorkContext = me.workContext, status = 200, token = actor) =>
      request('POST', `${flows}/import-remarks`, status, token, { fileName: `${prefix}备注.xlsx`, expectedWorkContext, dataBase64: bytes.toString('base64') });
    expect(await upload(res.rawPayload)).toEqual(matched);
    expect(await snapshot(companyId, target.flow.id)).toEqual(before);
    const edited = `${prefix}已核对`, write = () => XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    sheet[XLSX.utils.encode_cell({ r: 1, c: remark })] = { t: 's', v: edited };
    const changed = write();
    expect(await upload(changed)).toEqual({ ...matched, updatedCount: 1 });
    expect(await upload(changed)).toEqual(matched);
    const missing = [control.flow.serialNumber, foreignSerial];
    XLSX.utils.sheet_add_aoa(sheet, missing.map(s => { const r = []; r[serial] = s; r[remark] = edited; return r; }), { origin: -1 });
    expect(await upload(write())).toEqual({ ...matched, totalRows: 3, notFoundSerials: missing });
    // 用与现值不同的原件探测拒绝路径，防止“误授权但恰好零修改”蒙混过关。
    await upload(res.rawPayload, denied.me.workContext, 403, denied.actor);
    await switchStore(actor, DEMO_IDS.storeXuhui);
    const current = (await profile(actor)).workContext;
    expect(current.currentWorkStoreId).toBe(DEMO_IDS.storeXuhui);
    await upload(res.rawPayload, me.workContext, 409);
    expect(await upload(res.rawPayload, current)).toEqual({ ...matched, notFoundSerials: [target.flow.serialNumber] });
    expect(await snapshot(companyId, target.flow.id)).toEqual({
      flow: { ...before.flow, version: before.flow.version + 1, remark: edited },
      audits: [{ actorMemberId: me.memberId, beforeState: { remark: before.flow.remark }, afterState: { remark: edited } }],
    });
    expect(await snapshot(companyId, control.flow.id)).toEqual(controlBefore);
    expect(await snapshot(beta, foreignId)).toEqual(foreignBefore);
    expect(await heads()).toEqual(headsBefore);
  });
  it('同组财务导回空备注页面值、受限员工的汇总和明细原件，保留原文、版本和审计', async () => {
    const restricted = await employee('受限导出', AUTH_CODES.FINANCE_FLOW_VIEW, false);
    const finance = await employee('有金额权', AUTH_CODES.FINANCE_FLOW_VIEW, true);
    const { flow } = await paidStage('备注交接', DEMO_IDS.groupPudongA);
    const read = () => snapshot(companyId, flow.id);
    const template = (...cells: string[]) => buildQftExcelBuffer(['财务流水号', '备注'], cells.map(cell => [flow.serialNumber, cell]));
    const upload = (bytes: Buffer) => request('POST', `${flows}/import-remarks`, 200, finance.actor, {
      fileName: `${prefix}交接.xlsx`, expectedWorkContext: finance.me.workContext, dataBase64: bytes.toString('base64'),
    });
    async function download(actor: string, mode: string, expectedRemark: string) {
      const res = await app.inject({ method: 'GET', url: `${flows}/export?viewMode=${mode}&keyword=${encodeURIComponent(flow.serialNumber)}`,
        headers: { authorization: `Bearer ${actor}` } });
      expect(res.statusCode).toBe(200);
      const wb = XLSX.read(res.rawPayload, { type: 'buffer' });
      expect(XLSX.utils.sheet_to_json(wb.Sheets['第1页'])).toMatchObject([{ 财务流水号: flow.serialNumber, 备注: expectedRemark }]);
      return res.rawPayload;
    }
    const empty = await read();
    expect(empty).toMatchObject({ flow: { remark: null, _count: { allocations: 0 } }, audits: [] });
    expect(await upload(template('—'))).toEqual(matched);
    expect(await read()).toEqual(empty);

    const original = '测试-勿用-已付20.00元', hidden = `测试-勿用-已付${REDACTED_MONEY}元`;
    expect(await upload(template(original))).toEqual({ ...matched, updatedCount: 1 });
    const before = await read();
    expect(before).toEqual({ flow: { ...empty.flow, remark: original, version: empty.flow.version + 1 },
      audits: [{ actorMemberId: finance.me.memberId, beforeState: { remark: null }, afterState: { remark: original } }] });
    await download(finance.actor, 'summary', original);
    for (const mode of ['summary', 'items']) {
      expect(await upload(await download(restricted.actor, mode, hidden))).toEqual(matched);
      expect(await read()).toEqual(before);
    }
    expect(await upload(template(hidden, `${hidden}，补充`))).toEqual({ ...matched, totalRows: 2,
      errors: [{ rowNo: 3, message: '备注含脱敏金额占位且无法确认，请在页面修改' }] });
    expect(await read()).toEqual(before);
    const edited = '测试-勿用-核对完成';
    expect(await upload(template(hidden, edited))).toEqual({ ...matched, totalRows: 2, updatedCount: 1 });
    const after = await read();
    expect(after.flow).toEqual({ ...before.flow, version: before.flow.version + 1, remark: edited });
    expect(after.audits).toHaveLength(2);
    expect(after.audits).toContainEqual({ actorMemberId: finance.me.memberId, beforeState: { remark: original }, afterState: { remark: edited } });

    // 构造修复前就存有字面星号的原文；这不是一次新的备注导入。
    const literal = `测试-勿用-历史标记${REDACTED_MONEY}`;
    await db.withTenant(companyId, tx => tx.financeFlowRecord.update({
      where: { companyId, id: flow.id }, data: { remark: literal, version: { increment: 1 } },
    }));
    const historical = await read();
    expect(historical.flow.remark).toBe(literal);
    expect(await upload(await download(restricted.actor, 'items', literal))).toEqual(matched);
    expect(await read()).toEqual(historical);
  });
  afterAll(async () => {
    try {
      if (!db) return;
      const { cleanup } = await import(path.resolve(__dirname, '../../../scripts/post-deploy/cleanup-fixtures.mjs'));
      await db.withTenant(DEMO_IDS.companyBeta, async tx => {
        await tx.financeFlowRecord.deleteMany({ where: { id: foreignId, serialNumber: `${prefix}乙企业原流` } });
        await tx.financeBill.deleteMany({ where: { id: foreignBillId, billCode: `${prefix}乙企业首期` } });
      });
      await db.withTenant(companyId, async tx => {
        const originals = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: { in: keys } }, select: { id: true } });
        const ids = originals.map(f => f.id);
        await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateType: 'FinanceFlowRecord', aggregateId: { in: ids } } });
        await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: ids } } });
        expect(await cleanup(tx, { prefix, housingIds })).toBeTruthy();
        await tx.companyMember.deleteMany({ where: { companyId, userId: { in: userIds } } });
        await tx.positionRole.deleteMany({ where: { companyId, id: { in: positions } } });
      });
      await db.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
    } finally { await app?.close(); }
  });
});
