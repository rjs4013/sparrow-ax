import ExcelJS from 'exceljs';
import type { DeliveryRow } from '../db/deliveries.ts';

export interface ExportInput {
  // 'YYYY-MM'
  month: string;
  // 업체를 골랐다면 그 표시 이름(파일명에 붙는다).
  companyLabel: string | null;
  deliveries: DeliveryRow[];
}

// 요구사항 7.4의 7개 항목 + 제조사(업체).
const COLUMNS: { header: string; width: number }[] = [
  { header: '납품요구일자', width: 22 },
  { header: '제조사', width: 20 },
  { header: '수요기관명', width: 26 },
  { header: '공사명', width: 40 },
  { header: '물품분류번호', width: 14 },
  { header: '물품식별명', width: 44 },
  { header: '물품식별번호', width: 16 },
  { header: '금액', width: 18 },
];

// 날짜는 날짜 셀로 넣는다(정렬 · 필터가 되도록). UTC 자정으로 만들어 표시 날짜가 어긋나지 않게 한다.
const toDate = (iso: string): Date => new Date(`${iso}T00:00:00Z`);

function addSheet(wb: ExcelJS.Workbook, name: string, rows: (string | number | Date | null)[][]): void {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = COLUMNS.map((c) => ({ header: c.header, width: c.width }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow(r);
  ws.getColumn(1).numFmt = 'yyyy-mm-dd';
  ws.getColumn(8).numFmt = '#,##0';
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
}

// 선택한 달의 납품요구(물품 하나가 한 행)를 "납품요구" 시트 하나로 만든다. 계약은 쓰지 않는다(사람 결정, 2026-12-14).
// 외부 데이터는 모두 문자열 셀로 들어가 수식으로 해석되지 않는다.
export async function buildWorkbook(input: ExportInput): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'sparrow-ax';

  addSheet(wb, '납품요구', input.deliveries.map((d) => [
    toDate(d.receivedDate), d.companyName, d.demanderName, d.requestName, d.productClassNo, d.productName, d.productId, d.amount,
  ]));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// 파일명: 경쟁사_실적_YYYY-MM.xlsx (업체를 고르면 _업체 표시 이름). 파일명에 쓸 수 없는 문자 · 제어문자는 _로 바꾼다.
export function exportFileName(month: string, companyLabel: string | null): string {
  const label = companyLabel === null ? '' : `_${companyLabel.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')}`;
  return `경쟁사_실적_${month}${label}.xlsx`;
}
