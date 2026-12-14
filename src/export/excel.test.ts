import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import type { DeliveryRow } from '../db/deliveries.ts';
import { buildWorkbook, exportFileName } from './excel.ts';

const delivery = (over: Partial<DeliveryRow> = {}): DeliveryRow => ({
  dlvrReqNo: 'R26TB01997234', requestName: '정보보안 솔루션 구매', chgOrd: 0, prdctSno: '1', companyId: 'nilesoft', companyName: '(주)나일소프트',
  bizNo: '1234567890', receivedDate: '2026-06-08', demanderCode: '1790364', demanderName: '고위공직자범죄수사처', demanderKind: '중앙행정기관',
  productClassNo: '43233205', productClassName: '트랜잭션보안및바이러스보호소프트웨어', productId: '24590125', productName: '웹방화벽',
  unitPrice: 45_500_000, qty: 2, amount: 91_000_000, deadline: '2026-07-08', contractNo: '002461624', contractStyle: '제3자단가계약',
  finalYn: true, incdecQty: 2, incdecAmt: 91_000_000, verified: false, idConflict: false, ...over,
});
const input = { month: '2026-06', companyLabel: null, deliveries: [delivery()] };

async function read(buf: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb;
}
const headers = (ws: ExcelJS.Worksheet) => (ws.getRow(1).values as unknown[]).slice(1);

test('납품요구 시트 하나만 있고(계약 시트는 없다) 요구사항 7개 항목 + 제조사 열이 있다', async () => {
  const wb = await read(await buildWorkbook(input));
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['납품요구']);
  assert.deepEqual(headers(wb.getWorksheet('납품요구')!), ['납품요구일자', '제조사', '수요기관명', '공사명', '물품분류번호', '물품식별명', '물품식별번호', '금액']);
});

test('납품요구 시트: 물품 하나가 한 행이고 접수일자는 날짜 셀, 금액은 숫자 셀이다', async () => {
  const ws = (await read(await buildWorkbook(input))).getWorksheet('납품요구')!;
  const row = ws.getRow(2);
  const date = row.getCell(1).value;
  assert.ok(date instanceof Date);
  assert.equal((date as Date).toISOString().slice(0, 10), '2026-06-08');
  assert.equal(row.getCell(2).value, '(주)나일소프트');
  assert.equal(row.getCell(3).value, '고위공직자범죄수사처');
  assert.equal(row.getCell(4).value, '정보보안 솔루션 구매');
  assert.equal(row.getCell(5).value, '43233205');
  assert.equal(row.getCell(6).value, '웹방화벽');
  assert.equal(row.getCell(7).value, '24590125');
  assert.equal(row.getCell(8).value, 91_000_000);
  assert.equal(typeof row.getCell(8).value, 'number');
  assert.equal(ws.rowCount, 2);
});

test('금액이 없으면 빈 셀이고, 데이터가 없어도 머리글 행은 있다', async () => {
  const withNull = (await read(await buildWorkbook({ ...input, deliveries: [delivery({ amount: null })] }))).getWorksheet('납품요구')!;
  assert.equal(withNull.getRow(2).getCell(8).value, null);
  const empty = await read(await buildWorkbook({ ...input, deliveries: [] }));
  assert.equal(empty.getWorksheet('납품요구')!.rowCount, 1);
});

test('주어진 순서를 그대로 쓰고, 수식처럼 보이는 외부 값도 문자열로 저장한다', async () => {
  const wb = await read(await buildWorkbook({
    ...input,
    deliveries: [delivery({ demanderName: '=1+1', requestName: '+SUM(A1)' }), delivery({ dlvrReqNo: 'B', demanderName: '두번째' })],
  }));
  const ws = wb.getWorksheet('납품요구')!;
  assert.equal(ws.getRow(2).getCell(3).value, '=1+1');
  assert.equal(ws.getRow(2).getCell(4).value, '+SUM(A1)');
  assert.equal(typeof ws.getRow(2).getCell(3).value, 'string');
  assert.equal(ws.getRow(3).getCell(3).value, '두번째');
});

test('파일명: 월, 업체를 고르면 업체 이름이 붙고 파일명에 쓸 수 없는 문자는 바꾼다', () => {
  assert.equal(exportFileName('2026-06', null), '경쟁사_실적_2026-06.xlsx');
  assert.equal(exportFileName('2026-06', '스패로우'), '경쟁사_실적_2026-06_스패로우.xlsx');
  assert.equal(exportFileName('2026-06', 'a/b\\c:d*e?f"g<h>i|j'), '경쟁사_실적_2026-06_a_b_c_d_e_f_g_h_i_j.xlsx');
  // 개행 등 제어문자도 바꾼다.
  assert.equal(exportFileName('2026-06', 'a\r\nb\tc'), '경쟁사_실적_2026-06_a__b_c.xlsx');
});
