import ExcelJS from 'exceljs';
import { groupDeliveries, isResale, type DeliveryRow } from '../db/deliveries.ts';

export interface ExportInput {
  // 'YYYY-MM'
  month: string;
  // 업체를 골랐다면 그 표시 이름(파일명에 붙는다).
  companyLabel: string | null;
  // 업체 id → 표시 이름(제조사 칸 · 재판매 판정에 쓴다).
  companyLabels: Record<string, string>;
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
  { header: '판매업체', width: 26 },
];

// 날짜는 날짜 셀로 넣는다(정렬 · 필터가 되도록). UTC 자정으로 만들어 표시 날짜가 어긋나지 않게 한다.
const toDate = (iso: string): Date => new Date(`${iso}T00:00:00Z`);

// 화면과 같은 묶음(접수일자 · 업체 · 수요기관이 같은 물품)은 앞 세 칸(납품요구일자 · 제조사 · 수요기관명)을 세로로 병합한다.
// 공사명 · 물품 · 금액은 행마다 따로 둔다. 병합 칸이 있으면 그 열로 정렬 · 필터를 하기 어렵다.
const MERGED_COLUMNS = [1, 2, 3];

function addSheet(wb: ExcelJS.Workbook, name: string, groups: DeliveryRow[][], labels: Record<string, string>): void {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = COLUMNS.map((c) => ({ header: c.header, width: c.width }));
  ws.getRow(1).font = { bold: true };
  let row = 2;
  for (const group of groups) {
    for (const d of group) {
      const label = labels[d.companyId] ?? d.companyName;
      // 제조사 칸은 항상 업체 표시 이름이다(같은 제조사가 "(주)…"와 표시 이름 두 값으로 갈라져 필터가 어긋나지 않게). 판매업체 칸은 재판매일 때만 채운다.
      ws.addRow([toDate(d.receivedDate), label, d.demanderName, d.requestName, d.productClassNo, d.productName, d.productId, d.amount, isResale(d, label) ? d.companyName : null]);
    }
    if (group.length > 1) for (const col of MERGED_COLUMNS) ws.mergeCells(row, col, row + group.length - 1, col);
    row += group.length;
  }
  for (const col of MERGED_COLUMNS) ws.getColumn(col).alignment = { vertical: 'top' };
  ws.getColumn(1).numFmt = 'yyyy-mm-dd';
  ws.getColumn(8).numFmt = '#,##0';
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
}

// 선택한 달의 납품요구(물품 하나가 한 행, 같은 접수일자 · 업체 · 수요기관은 이어 붙여 앞 세 칸을 병합)를 "납품요구" 시트 하나로 만든다. 계약은 쓰지 않는다(사람 결정, 2026-12-14).
// 외부 데이터는 모두 문자열 셀로 들어가 수식으로 해석되지 않는다.
export async function buildWorkbook(input: ExportInput): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'sparrow-ax';

  addSheet(wb, '납품요구', groupDeliveries(input.deliveries), input.companyLabels);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// 파일명: 경쟁사_실적_YYYY-MM.xlsx (업체를 고르면 _업체 표시 이름). 파일명에 쓸 수 없는 문자 · 제어문자는 _로 바꾼다.
export function exportFileName(month: string, companyLabel: string | null): string {
  const label = companyLabel === null ? '' : `_${companyLabel.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')}`;
  return `경쟁사_실적_${month}${label}.xlsx`;
}
