import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import type { FastifyReply } from 'fastify';
import * as XLSX from 'xlsx';
import { DomainHttpException } from './http-envelope';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const EXCEL_MIME_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export type ExcelCell = string | number | XLSX.CellObject;

export function textWithHiddenComment(value: string, text: string, author: string): XLSX.CellObject {
  const comments: XLSX.Comments = [{ a: author, t: text }];
  comments.hidden = true;
  return { t: 's', v: value, c: comments };
}

/**
 * Build a .xlsx workbook matching QFT's default sheet naming ('第1页') and explicit column widths.
 */
export function buildQftExcelBuffer(
  headers: string[],
  rows: ExcelCell[][],
  sheetName = '第1页',
): Buffer {
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);

  ws['!cols'] = headers.map((header, colIdx) => {
    let maxLen = header.length * 2;
    for (let r = 0; r < Math.min(rows.length, 100); r += 1) {
      const val = rows[r]?.[colIdx];
      if (val !== undefined && val !== null) {
        const s = String(typeof val === 'object' ? val.v : val);
        const approxWidth = /[\u4e00-\u9fa5]/.test(s) ? s.length * 2 : s.length;
        if (approxWidth > maxLen) maxLen = approxWidth;
      }
    }
    return { wch: Math.min(38, Math.max(11, maxLen + 2)) };
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

type UploadedExcelRow = { rowNo: number; values: Record<string, string>; comment?: string };

/**
 * Decode Base64 uploaded Excel/CSV content and convert the first sheet into trimmed row records.
 */
export function parseUploadedExcelRows(
  dataBase64: string,
  maxRows = 5000,
  untrimmedHeaders: readonly string[] = [],
  readComment?: { header: string; author: string },
): { headers: string[]; rows: UploadedExcelRow[] } {
  const cleaned = dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '导入文件不能为空且大小不能超过 10MB',
    );
  }

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  } catch {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '无法解析导入文件，请使用标准 .xlsx / .xls / .csv 格式',
    );
  }

  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'Excel 文件中缺少工作表');
  }

  const ws = wb.Sheets[firstSheetName];
  const matrix = XLSX.utils.sheet_to_json<Array<string | number | boolean | null>>(ws, {
    header: 1,
    defval: '',
    raw: true,
  });

  if (matrix.length === 0) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '导入表格为空');
  }

  const headers = (matrix[0] || []).map((cell) => String(cell ?? '').trim());
  if (headers.every((h) => !h)) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '首行表头不能为空');
  }

  const commentCol = readComment ? headers.lastIndexOf(readComment.header) : -1;
  const start = commentCol >= 0 ? XLSX.utils.decode_range(ws['!ref']!).s : { r: 0, c: 0 };
  const rows: UploadedExcelRow[] = [];
  for (let i = 1; i < matrix.length; i += 1) {
    const rawRow = matrix[i] || [];
    const values: Record<string, string> = {};
    let hasContent = false;
    for (let c = 0; c < headers.length; c += 1) {
      const h = headers[c];
      if (!h) continue;
      const cellStr = String(rawRow[c] ?? '');
      if (cellStr.trim() !== '') hasContent = true;
      values[h] = untrimmedHeaders.includes(h) ? cellStr : cellStr.trim();
    }
    if (!hasContent) continue;
    const row: UploadedExcelRow = { rowNo: start.r + i + 1, values };
    if (commentCol >= 0) {
      const cell: XLSX.CellObject | undefined = ws[XLSX.utils.encode_cell({ r: start.r + i, c: start.c + commentCol })];
      const note = cell?.c?.find(({ a }) => a === readComment?.author);
      if (note) row.comment = note.t;
    }
    rows.push(row);
    if (rows.length > maxRows) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `单次最多导入 ${maxRows} 条记录，请拆分文件后重试`,
      );
    }
  }

  return { headers, rows };
}

/**
 * Normalize YYYY-MM-DD, YYYY/MM/DD or Excel serial date values into ISO YYYY-MM-DD strings.
 */
export function normalizeExcelDateString(raw: string | undefined): string | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const slashMatch = s.match(/^(\d{4})[./](\d{1,2})[./](\d{1,2})/);
  if (slashMatch) {
    return `${slashMatch[1]}-${slashMatch[2].padStart(2, '0')}-${slashMatch[3].padStart(2, '0')}`;
  }
  if (/^\d+(\.\d+)?$/.test(s)) {
    const parsed = XLSX.SSF.parse_date_code(Number(s));
    if (parsed && parsed.y >= 1990 && parsed.y <= 2100) {
      return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
  }
  return null;
}

/**
 * Send raw Excel buffer directly through Fastify without JSON envelope wrapping.
 */
export function sendExcelReply(reply: FastifyReply, filename: string, buffer: Buffer): void {
  const encoded = encodeURIComponent(filename);
  reply
    .header('Content-Type', EXCEL_MIME_XLSX)
    .header('Content-Disposition', `attachment; filename="export.xlsx"; filename*=UTF-8''${encoded}`)
    .header('Cache-Control', 'no-store')
    .send(buffer);
}
