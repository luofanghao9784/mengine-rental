import { randomUUID } from 'node:crypto';
import { AUTH_CODES, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { maskPersonName, REDACTED_MONEY } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
import { buildQftExcelBuffer } from '../src/common/excel.util';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import type { FlowRemark } from '../src/modules/finance/finance-bill-redaction';
import { FinanceExcelService } from '../src/modules/finance/finance-excel.service';
import { FinanceService } from '../src/modules/finance/finance.service';

const staff: TenantContext = {
  memberId: '测试-勿用-员工', displayName: '测试-勿用-员工', userId: '测试-勿用-用户',
  positionId: '测试-勿用-岗位', companyId: '测试-勿用-公司', storeId: '测试-勿用-门店',
  cityId: '测试-勿用-城市', sessionId: '测试-勿用-会话', requestId: '测试-勿用-请求',
  groupId: null, phoneMasked: '', dataRange: 'STORE', visibleRangePolicy: DEFAULT_VISIBLE_RANGE,
  authCodes: [AUTH_CODES.FINANCE_FLOW_VIEW], isSuperManager: false, fieldMaskingConfig: {},
};
const serial = '测试-勿用-流水甲';
const original = '测试-勿用-原备注';
const edited = `${original}，已核对`;
const firstItem = '测试-勿用-明细甲';
const secondItem = '测试-勿用-明细乙';

function flow(serialNumber = serial, remark: string | null = original, itemRemarks = [firstItem, secondItem]) {
  const storedRemark: FlowRemark = { remark, remarkTenantName: null, remarkTemplate: null };
  return {
    id: `${serialNumber}-ID`, serialNumber, version: 1, ...storedRemark, companyId: staff.companyId, storeId: staff.storeId,
    store: { storeName: staff.storeId }, tradeDirection: 'RECEIVABLE', paymentMethodCode: 'cash', entrustPayoutOrders: [],
    allocations: itemRemarks.map((itemRemark, index) => ({
      id: `${serialNumber}-分摊-${index + 1}`,
      allocatedAmount: '1.00', bill: { tradeDirection: 'RECEIVABLE', counterpartyType: 'OTHER' },
      billItem: {
        tradeDirection: 'RECEIVABLE', feeSubject: { subjectName: firstItem }, remark: itemRemark,
        amount: '1.00', lateMoney: '0.00',
      },
    })),
  };
}

type ReportRow = Record<string, string | number>;

function keepColumns(row: ReportRow, headers: string[]) {
  for (const key of Object.keys(row)) {
    if (!headers.includes(key)) delete row[key];
  }
}

function editableReport(buffer: Buffer, service: FinanceExcelService, tenant = staff) {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<ReportRow>(sheet, { defval: '' });
  const importRows = (editedRows = rows) => {
    const editedSheet = XLSX.utils.json_to_sheet(editedRows);
    const [headers] = XLSX.utils.sheet_to_json<string[]>(editedSheet, { header: 1 });
    const serialColumn = headers.indexOf('财务流水号');
    editedRows.forEach((row, i) => {
      // __rowNum__ 是 SheetJS 读出的原工作表坐标。移动整行时搬原单元格批注，不从夹具生成。
      if (typeof row.__rowNum__ !== 'number') return;
      const comments = sheet[`A${row.__rowNum__ + 1}`]?.c;
      if (comments) editedSheet[XLSX.utils.encode_cell({ r: i + 1, c: serialColumn })].c = comments;
    });
    workbook.Sheets[sheetName] = editedSheet;
    return service.importFlowRemarksFromExcel(tenant, {
      fileName: '测试-勿用-备注.xlsx', dataBase64: XLSX.write(workbook, { type: 'base64', bookType: 'xlsx' }),
    });
  };
  const upload = (bytes: Buffer) => service.importFlowRemarksFromExcel(tenant, {
    fileName: '测试-勿用-备注.xlsx', dataBase64: bytes.toString('base64'),
  });
  function changeRemark(value: string) {
    const [headers] = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 });
    const cell = XLSX.utils.encode_cell({ r: 1, c: headers.indexOf('备注') });
    sheet[cell] = { t: 's', v: value };
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }
  return { rows, sheet, importRows, upload, changeRemark };
}

// 旧授权、候选流和原单都按调用方实际提交的 Prisma 条件过滤。
function matches(row: unknown, where: unknown): boolean {
  if (where === null || typeof where !== 'object') return row === where;
  if (row === null || typeof row !== 'object') return false;
  return Object.entries(where).every(([key, value]) => {
    const field = (row as Record<string, unknown>)[key];
    if (key === 'AND') return [value].flat().every(w => matches(row, w));
    if (key === 'OR') return value.some((w: unknown) => matches(row, w));
    if (value === null || typeof value !== 'object') return field === value;
    if ('in' in value) return value.in.includes(field);
    if ('equals' in value) return field === value.equals;
    if ('contains' in value) return typeof field === 'string' && field.toLowerCase().includes(value.contains.toLowerCase());
    if ('not' in value) return field !== value.not;
    if ('gt' in value) return field instanceof Prisma.Decimal && field.gt(value.gt);
    if ('is' in value) return matches(field, value.is);
    if ('isNot' in value) return !matches(field, value.isNot);
    if ('some' in value || 'none' in value) return Array.isArray(field) &&
      (!value.some || field.some(r => matches(r, value.some))) && (!value.none || !field.some(r => matches(r, value.none)));
    return matches(field, value);
  });
}

function mockService(flows: ReturnType<typeof flow>[], bills: object[] = [], receipts: object[] = []) {
  type AuditKey = { companyId: string; entityType: string; entityId: string; actionCode: string };
  const audit = vi.fn<(_entry: { data: AuditKey & { beforeState: unknown; afterState: unknown } }) => void>();
  const tx = {
    businessRuleConfig: { findFirst: () => null },
    positionRole: { findFirst: () => ({ corePermissions: buildDefaultPositionCorePermissions(true) }) },
    $queryRaw: vi.fn(() => flows.map(({ id }) => ({ id }))), // 仅导出用；原单范围及凭据仍由服务复核。
    financeBill: { findMany: vi.fn(({ where }: Prisma.FinanceBillFindManyArgs) => bills.filter(b => matches(b, where))) },
    financialAuditLog: {
      create: audit,
      findMany: vi.fn(({ where }: Prisma.FinancialAuditLogFindManyArgs) => receipts.filter(log => matches(log, where))),
      findFirst: ({ where }: { where: AuditKey }) => audit.mock.calls.map(([entry]) => entry.data)
        .reverse().find((log) => log.companyId === where.companyId && log.entityType === where.entityType &&
          log.entityId === where.entityId && log.actionCode === where.actionCode) ?? null,
    },
    financeFlowRecord: {
      findMany: vi.fn(({ where, select }: Prisma.FinanceFlowRecordFindManyArgs) => {
        const rows = flows.filter(f => matches(f, where));
        const fields = typeof select?.allocations === 'object' && select.allocations.select;
        return rows.map(f => {
          if (!fields) return { ...f };
          const allocations = f.allocations.map(({ id, bill, billItem }) => ({
            bill, ...(fields.id && { id }), ...(fields.billItem && { billItem }),
          }));
          return { ...f, allocations };
        });
      }),
      findFirst: ({ where }: Prisma.FinanceFlowRecordFindFirstArgs) => {
        const row = flows.find(f => matches(f, where));
        return row && { ...row };
      },
      count: ({ where }: Prisma.FinanceFlowRecordCountArgs) => flows.filter(f => matches(f, where)).length,
      updateMany: vi.fn(({ where, data }: {
        where: { id: string; version: number };
        data: { remark: string; remarkTemplate: string | null; version: { increment: number } };
      }) => {
        const match = flows.find((f) => f.id === where.id && f.version === where.version);
        if (!match) return { count: 0 };
        Object.assign(match, data, { version: match.version + data.version.increment });
        return { count: 1 };
      }),
    },
  };
  const prisma = {
    withTenant: (_companyId: string, run: (client: typeof tx) => unknown) => run(tx),
  } as unknown as TenantPrismaService;
  const service = new FinanceExcelService(prisma, new FinanceService(prisma));
  return { service, audit, tx };
}

async function exportReport(mode: 'items' | 'summary' | 'template', ...flows: ReturnType<typeof flow>[]) {
  const { service, audit, tx } = mockService(flows);
  const { buffer } = mode === 'template'
    ? service.buildFlowRemarksTemplate()
    : await service.exportFlowsExcel(staff, { viewMode: mode });
  const exportSummary = async () => {
    const { buffer } = await service.exportFlowsExcel(staff, { viewMode: 'summary' });
    const wb = XLSX.read(buffer, { type: 'buffer' });
    return XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  };
  const lookup = tx.financeFlowRecord.findMany;
  lookup.mockClear();
  return { ...editableReport(buffer, service), audit, exportSummary, lookup };
}

function exportDetails(...flows: ReturnType<typeof flow>[]) {
  return exportReport('items', ...flows);
}

type Scope = 'SELF' | 'GROUP' | 'SELF_RELATED' | 'STORE' | 'COMPANY';
const stageRemark = '测试-勿用-已付20.00元';
const matched = { totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] };
function stageFixture(scope: Scope = 'GROUP') {
  const groupId = randomUUID(), otherStore = randomUUID();
  const tenant: TenantContext = { ...staff, dataRange: scope === 'SELF_RELATED' ? 'STORE' : scope, groupId,
    visibleRangePolicy: { ...DEFAULT_VISIBLE_RANGE, primaryScopeMode: scope === 'SELF_RELATED' ? scope : 'ALL' },
    fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: true },
    primaryVisibleStoreIds: [staff.storeId, otherStore],
    workContextOptions: { canSelectCompany: scope === 'COMPANY', canSelectCity: scope === 'COMPANY',
      stores: [staff.storeId, otherStore].map((id, i) => ({ id, storeName: id, cityId: i ? otherStore : staff.cityId, cityName: '测试-勿用-市' })),
      context: scope === 'COMPANY' ? { workScopeMode: 'COMPANY', currentWorkCityId: null, currentWorkStoreId: null } :
        { workScopeMode: 'STORE', currentWorkCityId: staff.cityId, currentWorkStoreId: staff.storeId } },
  };
  function bill(own: boolean) {
    const id: string = randomUUID();
    return { id, companyId: staff.companyId, storeId: staff.storeId,
      salesmanMemberId: own && scope !== 'GROUP' ? staff.memberId : randomUUID(),
      housing: { storeId: staff.storeId, groupId: own ? groupId : randomUUID(), deletedAt: null, businessType: 'WHOLE' },
      sourceType: 'CONTRACT_CYCLE', counterpartyType: 'LANDLORD', tradeDirection: 'PAYABLE', billTerm: '第1期',
      billStatus: 'PARTIAL', items: [] as object[], deletedAt: null as Date | null, isInvalid: false, version: 2,
      realAmount: new Prisma.Decimal('20.00'), receivableAmount: new Prisma.Decimal('100.00'), debtAmount: new Prisma.Decimal('80.00') };
  }
  function payment(label: string) {
    return { ...flow(`测试-勿用-${label}`, stageRemark, []), id: randomUUID(), tradeDirection: 'PAYABLE', natureCode: 'NORMAL',
      transactionAt: new Date('2032-01-01T12:00:00Z'), tradeAmount: new Prisma.Decimal('20.00'), companyServiceFee: new Prisma.Decimal(0),
      isReversed: false, reversedFromFlowId: null as string | null, _count: { allocations: 0 },
      auditorMemberId: null as string | null, reviewerMemberId: null, cashierMemberId: null, finalAuditorMemberId: null };
  }
  function voucher(f: ReturnType<typeof payment>, b: ReturnType<typeof bill>, actorMemberId: string) {
    return { companyId: staff.companyId, entityId: f.id, actionCode: 'LANDLORD_STAGE_SETTLED', entityType: 'FinanceFlowRecord',
      deltaAmount: f.tradeAmount, afterState: { billId: b.id, tradeDirection: 'PAYABLE' }, actorMemberId };
  }
  const first = payment('同组'), other = payment('他组'), ownBill = bill(true), otherBill = bill(false);
  const flows = [first, other], bills = [ownBill, otherBill];
  const logs = [voucher(first, ownBill, randomUUID()), voucher(other, otherBill, tenant.memberId)];
  const { service, audit, tx } = mockService(flows, bills, logs);
  async function report(viewMode = 'summary', exporter = tenant) {
    const { buffer } = await service.exportFlowsExcel(exporter, { keyword: first.serialNumber, viewMode });
    return { buffer, ...editableReport(buffer, service, tenant) };
  }
  function uploadRows(rows: string[][]) {
    return service.importFlowRemarksFromExcel(tenant, { fileName: '测试-勿用-备注.xlsx',
      dataBase64: buildQftExcelBuffer(['财务流水号', '备注'], rows).toString('base64') });
  }
  return { first, other, bills, flows, ownBill, otherBill, logs, tx, audit, report, uploadRows, bill, payment, voucher, tenant, otherStore, service };
}

describe.each(['summary', 'items', 'template'] as const)('无库 #387 分期备注交接 %s', mode => {
  const hidden = `测试-勿用-已付${REDACTED_MONEY}元`;
  const ambiguous = '备注含脱敏金额占位且无法确认，请在页面修改';
  async function handoff(remark: string | null = stageRemark) {
    const f = stageFixture();
    f.first.remark = remark;
    const exporter = { ...f.tenant, memberId: randomUUID(), fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: false } };
    const source = await f.report(mode === 'template' ? 'summary' : mode, exporter);
    const buffer = mode === 'template' ? buildQftExcelBuffer(['财务流水号', '备注'],
      source.rows.map(row => [row['财务流水号'], row['备注']])) : source.buffer;
    const report = editableReport(buffer, f.service, f.tenant);
    function expectUnwritten() {
      expect(f.tx.financeFlowRecord.updateMany).not.toHaveBeenCalled();
      expect(f.audit).not.toHaveBeenCalled();
      expect([f.first.remark, f.first.version]).toEqual([remark, 1]);
    }
    return { ...f, buffer, report, expectUnwritten };
  }

  it('空备注复制页面的「—」不写入', async () => {
    const f = await handoff(null);
    expect(f.report.rows).toMatchObject([{ 财务流水号: f.first.serialNumber, 备注: '' }]);
    expect(await f.report.upload(f.report.changeRemark('—'))).toEqual(matched);
    f.expectUnwritten();
  });

  it('有金额权的同组财务原样导回金额占位（含全角）不写入', async () => {
    const f = await handoff();
    expect(f.report.rows).toMatchObject([{ 财务流水号: f.first.serialNumber, 备注: hidden }]);
    expect(await f.report.upload(f.buffer)).toEqual(matched);
    expect(await f.report.upload(f.report.changeRemark(hidden.replace(REDACTED_MONEY, '＊＊＊')))).toEqual(matched);
    f.expectUnwritten();
  });

  it.each([REDACTED_MONEY, '＊＊＊'])('同号回显后有无法确认的 %s 编辑，只报该行错且整笔不写', async placeholder => {
    const f = await handoff();
    const [echo] = f.report.rows;
    const changed = { ...echo, 备注: `测试-勿用-已付${placeholder}元，补充` };
    expect(await f.report.importRows([changed])).toEqual({ ...matched, errors: [{ rowNo: 2, message: ambiguous }] });
    expect(await f.report.importRows([echo, changed])).toEqual({
      ...matched, totalRows: 2, errors: [{ rowNo: 3, message: ambiguous }],
    });
    f.expectUnwritten();
  });

  it('同号回显不参与冲突；无占位的改动只写目标一次', async () => {
    const f = await handoff();
    const [echo] = f.report.rows;
    expect(await f.report.importRows([echo, { ...echo, 备注: edited }])).toEqual({ ...matched, totalRows: 2, updatedCount: 1 });
    expect(f.tx.financeFlowRecord.updateMany).toHaveBeenCalledTimes(1);
    expect([f.first.remark, f.first.version]).toEqual([edited, 2]);
    expect(f.audit.mock.calls.map(([entry]) => entry.data)).toMatchObject([{ entityId: f.first.id, actionCode: 'FLOW_REMARK_IMPORTED',
      actorMemberId: f.tenant.memberId, beforeState: { remark: stageRemark }, afterState: { remark: edited } }]);
  });

  it('原文中的字面星号原样导回不写入；非空原文可明确改成「—」', async () => {
    const f = await handoff(`测试-勿用-标记${REDACTED_MONEY}`);
    expect(await f.report.upload(f.buffer)).toEqual(matched);
    f.expectUnwritten();
    const dash = f.report.changeRemark('—');
    expect(await f.report.upload(dash)).toEqual({ ...matched, updatedCount: 1 });
    expect(await f.report.upload(dash)).toEqual(matched);
    expect([f.first.remark, f.first.version]).toEqual(['—', 2]);
    expect(f.audit).toHaveBeenCalledTimes(1);
  });
});

describe('无库 #387 无明细分期原流按完整号导回', () => {
  it('没有原单凭据但有旧行权的普通流水仍可写入「—」和字面星号', async () => {
    const f = stageFixture();
    f.logs.length = 0;
    f.first.auditorMemberId = f.tenant.memberId;
    f.first.remark = null;
    for (const cell of ['—', `测试-勿用-${REDACTED_MONEY}`]) {
      expect(await f.uploadRows([[f.first.serialNumber, cell]])).toEqual({ ...matched, updatedCount: 1 });
      expect(f.first.remark).toBe(cell);
    }
    expect(f.first.version).toBe(3);
    expect(f.audit).toHaveBeenCalledTimes(2);
  });
  describe.each(['SELF', 'GROUP', 'SELF_RELATED', 'STORE', 'COMPANY'] as const)('%s', scope => {
    it.each(['summary', 'items'])('%s 原件已匹配，改单格写一笔，原文件的修改版重传不再写', async mode => {
      const f = stageFixture(scope);
      const heads = JSON.stringify(f.bills);
      const report = await f.report(mode);
      expect(report.rows).toMatchObject([{ 财务流水号: f.first.serialNumber, 备注: stageRemark, 实付金额: 20 }]);
      expect(await report.upload(report.buffer)).toEqual(matched);
      expect([f.first.version, f.audit.mock.calls.length]).toEqual([1, 0]);
      const bytes = report.changeRemark(edited);
      expect(await report.upload(bytes)).toEqual({ ...matched, updatedCount: 1 });
      expect(await report.upload(bytes)).toEqual(matched);
      expect([f.first.remark, f.first.version, f.other.remark, f.other.version]).toEqual([edited, 2, stageRemark, 1]);
      expect(f.audit.mock.calls.map(([entry]) => entry.data)).toMatchObject([{ entityId: f.first.id, actionCode: 'FLOW_REMARK_IMPORTED',
        actorMemberId: f.tenant.memberId, beforeState: { remark: stageRemark }, afterState: { remark: edited } }]);
      expect(JSON.stringify(f.bills)).toBe(heads);
    });
  });
  it('同店他组的日志操作人没有行权；混入旧审级也授权的同组号只写一次', async () => {
    const f = stageFixture();
    f.first.auditorMemberId = f.tenant.memberId;
    expect(await f.uploadRows([f.other, f.first, f.other, f.first].map(r => [r.serialNumber, edited]))).toEqual({
      totalRows: 4, updatedCount: 1, notFoundSerials: [f.other.serialNumber, f.other.serialNumber], errors: [],
    });
    expect([f.first.version, f.other.version, f.other.remark]).toEqual([2, 1, stageRemark]);
    expect(f.audit.mock.calls.map(([e]) => e.data.entityId)).toEqual([f.first.id]);
  });
  it('GROUP 无组时只保留本人相关单；同店他人的原流号未匹配', async () => {
    const f = stageFixture();
    f.tenant.groupId = null;
    f.ownBill.salesmanMemberId = f.tenant.memberId;
    expect(await f.uploadRows([f.other, f.first].map(r => [r.serialNumber, edited]))).toEqual({
      totalRows: 2, updatedCount: 1, notFoundSerials: [f.other.serialNumber], errors: [],
    });
    expect([f.first.remark, f.first.version, f.other.remark, f.other.version]).toEqual([edited, 2, stageRemark, 1]);
    expect(f.audit.mock.calls.map(([e]) => e.data.entityId)).toEqual([f.first.id]);
  });
  it.each(['STORE', 'COMPANY'] as const)('%s 仍可按完整号修改同店他组的流水', async scope => {
    const f = stageFixture(scope);
    expect(await f.uploadRows([[f.other.serialNumber, edited]])).toEqual({ ...matched, updatedCount: 1 });
    expect([f.first.remark, f.first.version, f.other.remark, f.other.version]).toEqual([stageRemark, 1, edited, 2]);
    expect(f.audit.mock.calls.map(([e]) => e.data.entityId)).toEqual([f.other.id]);
  });
  it('查证期间原流版本改变，不以重读的新版本覆盖他人的备注', async () => {
    const f = stageFixture(), latest = '测试-勿用-他人刚保存';
    f.tx.financeBill.findMany.mockImplementationOnce(({ where }) => {
      Object.assign(f.first, { version: 2, remark: latest });
      return f.bills.filter(b => matches(b, where));
    });
    await expect(f.uploadRows([[f.first.serialNumber, edited]])).rejects.toMatchObject({ status: 409, errorCode: 'VERSION_CONFLICT' });
    expect([f.first.remark, f.first.version, f.audit.mock.calls.length]).toEqual([latest, 2, 0]);
  });
  it.each(['CITY', 'STORE'] as const)('公司岗收窄至其他 %s，旧号不能导回', async mode => {
    const f = stageFixture('COMPANY');
    f.tenant.workContextOptions!.context = { workScopeMode: mode, currentWorkCityId: f.otherStore,
      currentWorkStoreId: mode === 'STORE' ? f.otherStore : null };
    expect(await f.uploadRows([[f.first.serialNumber, edited]])).toEqual({ ...matched, notFoundSerials: [f.first.serialNumber] });
    expect([f.first.version, f.first.remark, f.audit.mock.calls.length]).toEqual([1, stageRemark, 0]);
  });
  it.each([
    ['无凭据', f => f.logs.shift()], ['坏单号', f => { f.logs[0].afterState.billId = '测试-勿用-坏号'; }],
    ['错向', f => { f.logs[0].afterState.tradeDirection = 'RECEIVABLE'; }],
    ['非正', f => { f.logs[0].deltaAmount = new Prisma.Decimal(0); }],
    ['毛额不符', f => { f.logs[0].deltaAmount = new Prisma.Decimal('80.00'); }],
    ['同单重证', f => f.logs.push(f.logs[0])], ['重证指向他组', f => f.logs.push(f.voucher(f.first, f.otherBill, f.tenant.memberId))],
    ['错店', f => { f.ownBill.storeId = f.otherStore; }], ['已冲', f => { f.first.isReversed = true; }],
    ['派生流', f => { f.first.reversedFromFlowId = f.other.id; }], ['冲正', f => { f.first.natureCode = 'REVERSAL'; }],
    ['作废', f => { f.ownBill.isInvalid = true; }], ['软删', f => { f.ownBill.deletedAt = new Date(); }],
    ['已付归零', f => { f.ownBill.realAmount = new Prisma.Decimal(0); }],
  ] satisfies [string, (f: ReturnType<typeof stageFixture>) => void][])('%s 不增加授权，不写备注和审计', async (_, change) => {
    const f = stageFixture();
    change(f);
    expect(await f.uploadRows([[f.first.serialNumber, edited]])).toEqual({ ...matched, notFoundSerials: [f.first.serialNumber] });
    expect([f.first.remark, f.first.version, f.audit.mock.calls.length]).toEqual([stageRemark, 1, 0]);
  });
  it('可见流水金额、不可见首期金额：原件不写，带占位改字报行错，不含占位的新备注可写', async () => {
    const f = stageFixture();
    f.tenant.fieldMaskingConfig.viewHouseDepositMoney = false;
    const r = await f.report('items');
    const hidden = `测试-勿用-已付${REDACTED_MONEY}元`;
    expect(r.rows).toMatchObject([{ 备注: hidden, 实付金额: 20 }]);
    expect(await r.upload(r.buffer)).toEqual(matched);
    expect(await r.upload(r.changeRemark(`${hidden}，已核对`))).toEqual({ ...matched,
      errors: [{ rowNo: 2, message: '备注含脱敏金额，请由可查看该方向金额的员工修改' }] });
    expect([f.first.version, f.first.remark, f.audit.mock.calls.length]).toEqual([1, stageRemark, 0]);
    expect(await r.upload(r.changeRemark(edited))).toEqual({ ...matched, updatedCount: 1 });
    expect([f.first.version, f.first.remark, f.audit.mock.calls.length]).toEqual([2, edited, 1]);
  });
  it.each(['正常', '旧审级可见、已冲作废', '旧审级可见、已冲软删'])('%s：姓名与金额遮蔽原样导回保护原文', async state => {
    const f = stageFixture();
    f.tenant.fieldMaskingConfig.viewHouseDepositMoney = false;
    const name = '测试-勿用-租客', original = `${name}交款20.00元`;
    Object.assign(f.first, { remarkTenantName: name, remark: original, remarkTemplate: '%n交款20.00元' });
    const r = await f.report();
    expect(r.rows).toMatchObject([{ 备注: `${maskPersonName(name)}交款${REDACTED_MONEY}元` }]);
    if (state !== '正常') {
      Object.assign(f.first, { isReversed: true, version: 2, auditorMemberId: f.tenant.memberId });
      f.ownBill.realAmount = new Prisma.Decimal(0);
      if (state.endsWith('软删')) f.ownBill.deletedAt = new Date();
      else f.ownBill.billStatus = 'CANCELLED';
    }
    const version = f.first.version;
    expect(await r.upload(r.buffer)).toEqual(matched);
    expect([f.first.remark, f.first.remarkTemplate, f.first.version, f.audit.mock.calls.length]).toEqual([original, '%n交款20.00元', version, 0]);
  });
  it('201 个不同完整号分两批查流、查证、查原单；不使用整店导出扫描', async () => {
    const f = stageFixture();
    const selected = [f.first];
    for (let i = 0; i < 200; i++) {
      const flow = f.payment(`分批${i}`), bill = f.bill(true);
      f.flows.push(flow); f.bills.push(bill); f.logs.push(f.voucher(flow, bill, randomUUID()));
      selected.push(flow);
    }
    expect(await f.uploadRows(selected.map(r => [r.serialNumber, edited]))).toEqual({ ...matched, totalRows: 201, updatedCount: 201 });
    expect(f.tx.$queryRaw).not.toHaveBeenCalled();
    expect(f.tx.financeFlowRecord.findMany.mock.calls.length).toBeLessThanOrEqual(8);
    const ranges = f.tx.financialAuditLog.findMany.mock.calls.map(([q]) => q.where?.entityId);
    const batches = [selected.slice(0, 200), selected.slice(200)].map(batch => ({ in: batch.map(r => r.id) }));
    expect(ranges).toEqual([batches[0], batches[0], batches[1], batches[1]]);
    expect(f.tx.financeBill.findMany).toHaveBeenCalledTimes(4);
    expect(f.audit.mock.calls.map(([e]) => e.data.entityId)).toEqual(selected.map(r => r.id));
  });
});

describe('无库 #277 同一流水多条分摊的明细备注导回', () => {
  it('仅在第一行追加尾文，后行未编辑也保留尾文，只更新和审计一次', async () => {
    const record = flow();
    const { rows, importRows, audit } = await exportDetails(record);
    expect(rows.map((row) => [row.财务流水号, row.备注])).toEqual([[serial, original], [serial, original]]);
    rows[0].备注 = edited;
    const result = await importRows();
    expect(record.remark).toBe(edited);
    expect(result).toEqual({ totalRows: 2, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect(record.version).toBe(2);
    expect(audit.mock.calls.map(([entry]) => [entry.data.beforeState, entry.data.afterState]))
      .toEqual([[{ remark: original }, { remark: edited }]]);
  });

  it('非连续的两行编辑不一致，提示冲突行，该流水零写入，另一笔仍成功', async () => {
    const record = flow();
    const other = flow('测试-勿用-流水乙', original, [firstItem]);
    const { rows, importRows, audit } = await exportDetails(record, other);
    rows[0].备注 = edited;
    rows[1].备注 = `${edited} `;
    rows[2].备注 = edited;
    const result = await importRows([rows[0], rows[2], rows[1]]);
    expect(result).toEqual({
      totalRows: 3, updatedCount: 1, notFoundSerials: [],
      errors: [{ rowNo: 4, message: `财务流水号「${serial}」与第 2 行修改后的备注不一致，本笔未导入` }],
    });
    expect([record.remark, record.version]).toEqual([original, 1]);
    expect([other.remark, other.version]).toEqual([edited, 2]);
    expect(audit.mock.calls.map(([entry]) => entry.data.entityId)).toEqual([other.id]);
  });

  it('只改末行，重传同一文件不撤销已保存的备注；明确统一各行后仍可改回', async () => {
    const record = flow();
    const { rows, importRows, audit } = await exportDetails(record);
    rows[1].备注 = edited;
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version]).toEqual([edited, 2]);

    expect(await importRows()).toEqual({
      totalRows: 2, updatedCount: 0, notFoundSerials: [],
      errors: [{ rowNo: 2, message: `财务流水号「${serial}」同时包含已导入的备注和可能的旧值，本笔未导入；如需修改，请将该流水各行备注填为同一值` }],
    });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([edited, 2, 1]);

    rows[1].备注 = original;
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([original, 3, 2]);
  });

  it('只修乙的冲突后重传，甲的末行编辑仍保留，只有乙新增一次更新和审计', async () => {
    const a = flow();
    const b = flow('测试-勿用-流水乙');
    const { rows, importRows, audit } = await exportDetails(a, b);
    rows[1].备注 = edited;
    rows[2].备注 = firstItem;
    rows[3].备注 = secondItem;
    expect(await importRows()).toEqual({
      totalRows: 4, updatedCount: 1, notFoundSerials: [],
      errors: [{ rowNo: 5, message: `财务流水号「${b.serialNumber}」与第 4 行修改后的备注不一致，本笔未导入` }],
    });
    expect([a.remark, a.version, b.remark, b.version]).toEqual([edited, 2, original, 1]);
    rows[3].备注 = firstItem;
    expect(await importRows()).toEqual({
      totalRows: 4, updatedCount: 1, notFoundSerials: [],
      errors: [{ rowNo: 2, message: `财务流水号「${serial}」同时包含已导入的备注和可能的旧值，本笔未导入；如需修改，请将该流水各行备注填为同一值` }],
    });
    expect([a.remark, a.version, b.remark, b.version]).toEqual([edited, 2, firstItem, 2]);
    expect(audit.mock.calls.map(([entry]) => entry.data.entityId)).toEqual([a.id, b.id]);
  });

  it.each([{ items: [firstItem] }, { items: [firstItem, secondItem] }])('都填同一新值，只写一笔（$items）', async ({ items }) => {
    const record = flow(serial, original, items);
    const { rows, importRows, audit } = await exportDetails(record);
    for (const row of rows) row.备注 = edited;
    expect(await importRows()).toEqual({ totalRows: items.length, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([edited, 2, 1]);
  });

  it('清空第一行原有流水备注也算编辑', async () => {
    const record = flow();
    const { rows, importRows, audit } = await exportDetails(record);
    rows[0].备注 = '';
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect(record.remark).toBe('');
    expect([record.version, audit.mock.calls.length]).toEqual([2, 1]);
  });

  it('空流水备注：跳过各行原样带出的明细备注，改成另一条分摊的备注仍算编辑', async () => {
    const record = flow(serial, null);
    const { rows, importRows, audit } = await exportDetails(record);
    expect(rows.map((row) => [row.收支原因, row.备注])).toEqual([[firstItem, firstItem], [secondItem, secondItem]]);
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 0, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
    rows[1].备注 = firstItem;
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([firstItem, 2, 1]);
  });

  it('收支原因相同但一行原备注为空：只把空行填成科目名也算编辑', async () => {
    const record = flow(serial, null, ['', firstItem]);
    const { rows, importRows, audit } = await exportDetails(record);
    expect(rows.map((row) => [row.收支原因, row.备注])).toEqual([[firstItem, ''], [firstItem, firstItem]]);
    rows[0].备注 = firstItem;
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect(record.remark).toBe(firstItem);
    expect([record.version, audit.mock.calls.length]).toEqual([2, 1]);
  });

  it('同科目同原因：首行填新备注、末行清空，不能把清空当成首行原值', async () => {
    const record = flow(serial, null, ['', firstItem]);
    const { rows, importRows, audit } = await exportDetails(record);
    expect(rows.map((r) => [r.流水明细, r.收支原因, r.备注])).toEqual([
      [firstItem, firstItem, ''], [firstItem, firstItem, firstItem],
    ]);
    rows[0].备注 = edited;
    rows[1].备注 = '';
    expect(await importRows()).toEqual({
      totalRows: 2, updatedCount: 0, notFoundSerials: [],
      errors: [{ rowNo: 3, message: `财务流水号「${serial}」与第 2 行修改后的备注不一致，本笔未导入` }],
    });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
  });

  it('同科目同原因：原样导回不报错，互换两行备注则报告冲突，两次均零写入', async () => {
    const record = flow(serial, null, ['', firstItem]);
    const { rows, importRows, audit } = await exportDetails(record);
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 0, notFoundSerials: [], errors: [] });
    [rows[0].备注, rows[1].备注] = [rows[1].备注, rows[0].备注];
    expect(await importRows()).toEqual({
      totalRows: 2, updatedCount: 0, notFoundSerials: [],
      errors: [{ rowNo: 3, message: `财务流水号「${serial}」与第 2 行修改后的备注不一致，本笔未导入` }],
    });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
  });

  it('只给收支原因追加空格：导回后汇总备注仍为空，不提升明细备注', async () => {
    const record = flow(serial, null, [firstItem]);
    const { rows, importRows, audit, exportSummary } = await exportDetails(record);
    expect([rows[0].收支原因, rows[0].备注]).toEqual([firstItem, firstItem]);
    rows[0].收支原因 += ' ';
    expect(await importRows()).toEqual({ totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] });
    expect((await exportSummary()).map((r) => r.备注)).toEqual(['']);
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
  });

  it('只清空流水明细标签，未编辑的明细备注不写回流水', async () => {
    const record = flow(serial, null);
    const { rows, importRows, audit } = await exportDetails(record);
    rows[0].流水明细 = '';
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 0, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version]).toEqual([null, 1]);
    expect(audit).not.toHaveBeenCalled();
  });

  it('清空带出的明细备注与另一行追加文字是不同编辑，不部分写入', async () => {
    const record = flow(serial, null);
    const { rows, importRows, audit } = await exportDetails(record);
    rows[0].备注 = '';
    rows[1].备注 += '，已核对';
    expect(await importRows()).toEqual({
      totalRows: 2, updatedCount: 0, notFoundSerials: [],
      errors: [{ rowNo: 3, message: `财务流水号「${serial}」与第 2 行修改后的备注不一致，本笔未导入` }],
    });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
  });

  it('含脱敏姓名的多行原样导回不写入；改首行尾文仍返回原有的行级错误', async () => {
    const name = '测试-勿用-租客';
    const record = flow(serial, `测试-勿用-收款：${name}`);
    record.remarkTenantName = name;
    record.remarkTemplate = '测试-勿用-收款：%n';
    for (const { bill } of record.allocations) bill.counterpartyType = 'TENANT';
    const { rows, importRows, audit } = await exportDetails(record);
    const display = `测试-勿用-收款：${maskPersonName(name)}`;
    expect(rows.map((row) => row.备注)).toEqual([display, display]);
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 0, notFoundSerials: [], errors: [] });
    rows[0].备注 += '，已核对';
    expect(await importRows()).toEqual({
      totalRows: 2, updatedCount: 0, notFoundSerials: [],
      errors: [{ rowNo: 2, message: '备注含脱敏姓名，请在页面上修改或请有权限的同事处理' }],
    });
    expect([record.remark, record.remarkTemplate, record.remarkTenantName, record.version, audit.mock.calls.length])
      .toEqual([`测试-勿用-收款：${name}`, '测试-勿用-收款：%n', name, 1, 0]);
  });

  it('交错的未匹配流水号仍按 Excel 行序逐条返回', async () => {
    const record = flow();
    const { rows, importRows, audit } = await exportDetails(record);
    const missing = ['测试-勿用-未匹配甲', '测试-勿用-未匹配乙', '测试-勿用-未匹配甲'];
    expect(await importRows(missing.map((serialNumber) => ({ ...rows[0], 财务流水号: serialNumber }))))
      .toEqual({ totalRows: 3, updatedCount: 0, notFoundSerials: missing, errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([original, 1, 0]);
  });

  it.each(['其他收入', '超期房租'])('只把「%s」明细标签改成另一行的「房租」，不写回分摊备注', async (subject) => {
    const record = flow(serial, null, ['房租', '']);
    record.allocations[0].billItem.feeSubject.subjectName = subject;
    record.allocations[1].billItem.feeSubject.subjectName = '房租';
    const { rows, importRows, exportSummary, audit } = await exportDetails(record);
    expect(rows.map((r) => [r.流水明细, r.收支原因, r.备注])).toEqual([[subject, '房租', '房租'], ['房租', '房租', '']]);
    rows[0].流水明细 = '房租';
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 0, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
    expect((await exportSummary()).map((r) => r.备注)).toEqual(['']);
  });

  it.each(['清空末行原因', '删除原因列'])('%s：首行追加、末行清空备注仍是两次不同编辑', async (action) => {
    const record = flow(serial, null);
    const { rows, importRows, exportSummary, audit } = await exportDetails(record);
    expect(rows.map((r) => [r.收支原因, r.备注])).toEqual([[firstItem, firstItem], [secondItem, secondItem]]);
    rows[0].备注 += '，已核对';
    rows[1].备注 = '';
    if (action === '清空末行原因') {
      rows[1].收支原因 = '';
    } else {
      for (const row of rows) delete row.收支原因;
    }
    expect(await importRows()).toEqual({
      totalRows: 2, updatedCount: 0, notFoundSerials: [],
      errors: [{ rowNo: 3, message: `财务流水号「${serial}」与第 2 行修改后的备注不一致，本笔未导入` }],
    });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
    expect((await exportSummary()).map((r) => r.备注)).toEqual(['']);
  });

  it.each(['清空原因', '删除流水明细列', '仅保留两列和原批注'])('%s 不提升原样的明细备注', async (action) => {
    const record = flow(serial, null, [firstItem]);
    const { rows, importRows, exportSummary, audit } = await exportDetails(record);
    expect(rows[0].备注).toBe(firstItem);
    if (action === '清空原因') rows[0].收支原因 = '';
    else if (action === '删除流水明细列') delete rows[0].流水明细;
    else keepColumns(rows[0], ['财务流水号', '备注']);
    expect(await importRows()).toEqual({ totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
    expect((await exportSummary()).map((r) => r.备注)).toEqual(['']);
  });

  it.each([2, 4])('同科目同原因：只改 Excel 第 %i 行的备注，不误报未编辑行', async (rowNo) => {
    const record = flow(serial, null, ['', firstItem, secondItem]);
    const { rows, importRows, audit } = await exportDetails(record);
    expect(rows.map((r) => [r.收支原因, r.备注])).toEqual([[firstItem, ''], [firstItem, firstItem], [secondItem, secondItem]]);
    rows[rowNo - 2].备注 = edited;
    expect(await importRows()).toEqual({ totalRows: 3, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([edited, 2, 1]);
  });

  it('36 列明细的流水号批注正文就是对应的分摊 ID', async () => {
    const record = flow(serial, null);
    const { sheet, rows } = await exportDetails(record);
    expect(Object.keys(rows[0])).toHaveLength(36);
    expect([sheet.A2, sheet.A3].map((cell) => cell.c?.map((c: XLSX.Comment) => c.t)))
      .toEqual(record.allocations.map(({ id }) => [id]));
  });

  it('按流水号查库时确实选择 allocations.id', async () => {
    const record = flow(serial, null);
    const { importRows, lookup, audit } = await exportDetails(record);
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 0, notFoundSerials: [], errors: [] });
    expect(lookup.mock.calls.map(([query]) => query)).toMatchObject([{
      where: { AND: [expect.anything(), { serialNumber: { in: [serial] } }] }, select: { allocations: { select: { id: true } } },
    }]);
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
  });

  it('同号整行互换原样导回零写；删除一行后只比较留下的那条分摊', async () => {
    const record = flow(serial, null, ['', firstItem]);
    const { rows, importRows, audit } = await exportDetails(record);
    expect(await importRows([rows[1], rows[0]])).toEqual({ totalRows: 2, updatedCount: 0, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
    rows[0].备注 = firstItem;
    expect(await importRows([rows[0]])).toEqual({ totalRows: 1, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([firstItem, 2, 1]);
  });

  it('标识重复或不属于已匹配的流水必须重导；同文件的其他流水仍可写', async () => {
    const a = flow();
    const b = flow('测试-勿用-流水乙');
    const c = flow('测试-勿用-流水丙', original, [firstItem]);
    const { rows, sheet, importRows, audit } = await exportDetails(a, b, c);
    sheet.A3.c = sheet.A2.c;
    sheet.A4.c = sheet.A6.c;
    for (const row of rows) row.备注 = edited;
    expect(await importRows()).toEqual({
      totalRows: 5, updatedCount: 1, notFoundSerials: [], errors: [
        { rowNo: 3, message: `财务流水号「${serial}」无法确认明细行对应的分摊，本笔未导入；请重新导出流水明细` },
        { rowNo: 4, message: `财务流水号「${b.serialNumber}」无法确认明细行对应的分摊，本笔未导入；请重新导出流水明细` },
      ],
    });
    expect([a.remark, a.version, b.remark, b.version, c.remark, c.version]).toEqual([original, 1, original, 1, edited, 2]);
    expect(audit.mock.calls.map(([entry]) => entry.data.entityId)).toEqual([c.id]);
  });

  it('旧明细仅余原因列可识别：缺标识且原值有歧义须重导；全组统一值可写', async () => {
    const record = flow(serial, null, ['', firstItem]);
    const { rows, sheet, importRows, audit } = await exportDetails(record);
    delete sheet.A2.c;
    delete sheet.A3.c;
    for (const row of rows) keepColumns(row, ['财务流水号', '收支原因', '备注']);
    expect(await importRows([rows[1]])).toEqual({
      totalRows: 1, updatedCount: 0, notFoundSerials: [],
      errors: [{ rowNo: 2, message: `财务流水号「${serial}」无法确认明细行对应的分摊，本笔未导入；请重新导出流水明细` }],
    });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
    rows[0].备注 = firstItem;
    expect(await importRows()).toEqual({ totalRows: 2, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([firstItem, 2, 1]);
  });

  it.each([{ items: [] }, { items: [firstItem] }, { items: [firstItem, firstItem] }])('无标识且原值唯一：原样不写、编辑仅写一次（$items）', async ({ items }) => {
    const record = flow(serial, null, items);
    const { rows, sheet, importRows, audit } = await exportDetails(record);
    for (let i = 0; i < rows.length; i++) delete sheet[`A${i + 2}`].c;
    expect(await importRows()).toEqual({ totalRows: rows.length, updatedCount: 0, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
    rows[0].备注 = edited;
    expect(await importRows()).toEqual({ totalRows: rows.length, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([edited, 2, 1]);
  });

  it.each(['summary', 'template'] as const)('%s 无分摊批注，只按流水展示值比较备注', async (mode) => {
    const record = flow(serial, null);
    const { rows, sheet, importRows, audit } = await exportReport(mode, record);
    expect(sheet.A2.c).toBeUndefined();
    if (mode === 'template') {
      rows[0].财务流水号 = serial;
      rows[0].备注 = '';
    }
    expect(rows.map((r) => r.备注)).toEqual(['']);
    expect(await importRows()).toEqual({ totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([null, 1, 0]);
    rows[0].备注 = firstItem;
    expect(await importRows()).toEqual({ totalRows: 1, updatedCount: 1, notFoundSerials: [], errors: [] });
    expect([record.remark, record.version, audit.mock.calls.length]).toEqual([firstItem, 2, 1]);
  });
});
