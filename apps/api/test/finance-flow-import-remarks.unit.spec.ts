import { AUTH_CODES } from '@mengine/contracts';
import { maskPersonName } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { DEFAULT_VISIBLE_RANGE } from '../src/common/auth.guards';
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
    id: `${serialNumber}-ID`, serialNumber, version: 1, ...storedRemark,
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

function editableReport(buffer: Buffer, service: FinanceExcelService) {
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
    return service.importFlowRemarksFromExcel(staff, {
      fileName: '测试-勿用-备注.xlsx', dataBase64: XLSX.write(workbook, { type: 'base64', bookType: 'xlsx' }),
    });
  };
  return { rows, sheet, importRows };
}

async function exportReport(mode: 'items' | 'summary' | 'template', ...flows: ReturnType<typeof flow>[]) {
  type AuditKey = { companyId: string; entityType: string; entityId: string; actionCode: string };
  const audit = vi.fn<(_entry: { data: AuditKey & { beforeState: unknown; afterState: unknown } }) => void>();
  const tx = {
    businessRuleConfig: { findFirst: () => null },
    positionRole: { findFirst: () => null },
    financialAuditLog: {
      create: audit,
      findFirst: ({ where }: { where: AuditKey }) => audit.mock.calls.map(([entry]) => entry.data)
        .reverse().find((log) => log.companyId === where.companyId && log.entityType === where.entityType &&
          log.entityId === where.entityId && log.actionCode === where.actionCode) ?? null,
    },
    financeFlowRecord: {
      findMany: () => flows,
      findFirst: vi.fn(({ where, select }: {
        where: { AND: [unknown, { serialNumber: string }] };
        select: { allocations: { select: { id?: boolean; billItem: unknown } } };
      }) => {
        const match = flows.find((f) => f.serialNumber === where.AND[1].serialNumber);
        const fields = select.allocations.select;
        return match && {
          ...match,
          allocations: match.allocations.map(({ id, bill, billItem }) => ({
            bill, ...(fields.id ? { id } : {}), ...(fields.billItem ? { billItem } : {}),
          })),
        };
      }),
      updateMany: ({ where, data }: {
        where: { id: string; version: number };
        data: { remark: string; remarkTemplate: string | null; version: { increment: number } };
      }) => {
        const match = flows.find((f) => f.id === where.id && f.version === where.version);
        if (!match) return { count: 0 };
        Object.assign(match, data, { version: match.version + data.version.increment });
        return { count: 1 };
      },
    },
  };
  const prisma = {
    withTenant: (_companyId: string, run: (client: typeof tx) => unknown) => run(tx),
  } as unknown as TenantPrismaService;
  const service = new FinanceExcelService(prisma, new FinanceService(prisma));
  const { buffer } = mode === 'template'
    ? service.buildFlowRemarksTemplate()
    : await service.exportFlowsExcel(staff, { viewMode: mode });
  const exportSummary = async () => {
    const { buffer } = await service.exportFlowsExcel(staff, { viewMode: 'summary' });
    const wb = XLSX.read(buffer, { type: 'buffer' });
    return XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  };
  return { ...editableReport(buffer, service), audit, exportSummary, lookup: tx.financeFlowRecord.findFirst };
}

function exportDetails(...flows: ReturnType<typeof flow>[]) {
  return exportReport('items', ...flows);
}

describe('#277 同一流水多条分摊的明细备注导回', () => {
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
      where: { AND: [expect.anything(), { serialNumber: serial }] }, select: { allocations: { select: { id: true } } },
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
