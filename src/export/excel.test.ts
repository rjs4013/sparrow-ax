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
const input = { month: '2026-06', companyLabel: null, companyLabels: { nilesoft: '나일소프트', sparrow: '스패로우' }, deliveries: [delivery()] };

async function read(buf: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb;
}
const headers = (ws: ExcelJS.Worksheet) => (ws.getRow(1).values as unknown[]).slice(1);

test('납품요구 시트 하나만 있고(계약 시트는 없다) 요구사항 7개 항목 + 제조사 열이 있다', async () => {
  const wb = await read(await buildWorkbook(input));
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['납품요구']);
  assert.deepEqual(headers(wb.getWorksheet('납품요구')!), ['납품요구일자', '제조사', '수요기관명', '공사명', '물품분류번호', '물품식별명', '물품식별번호', '금액', '판매업체']);
});

test('납품요구 시트: 물품 하나가 한 행이고 접수일자는 날짜 셀, 금액은 숫자 셀이다', async () => {
  const ws = (await read(await buildWorkbook(input))).getWorksheet('납품요구')!;
  const row = ws.getRow(2);
  const date = row.getCell(1).value;
  assert.ok(date instanceof Date);
  assert.equal((date as Date).toISOString().slice(0, 10), '2026-06-08');
  assert.equal(row.getCell(2).value, '나일소프트'); // 제조사 칸은 업체 표시 이름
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

test('서로 다른 묶음은 주어진 순서를 그대로 쓰고, 수식처럼 보이는 외부 값도 문자열로 저장한다', async () => {
  const wb = await read(await buildWorkbook({
    ...input,
    deliveries: [delivery({ demanderName: '=1+1', requestName: '+SUM(A1)' }), delivery({ dlvrReqNo: 'B', demanderCode: '999', demanderName: '두번째' })],
  }));
  const ws = wb.getWorksheet('납품요구')!;
  assert.equal(ws.getRow(2).getCell(3).value, '=1+1');
  assert.equal(ws.getRow(2).getCell(4).value, '+SUM(A1)');
  assert.equal(typeof ws.getRow(2).getCell(3).value, 'string');
  assert.equal(ws.getRow(3).getCell(3).value, '두번째');
});

test('제조사 칸은 항상 업체 표시 이름이고, 판매업체 칸은 재판매일 때만 판매 업체명을 적는다', async () => {
  const ws = (await read(await buildWorkbook({
    ...input,
    deliveries: [
      delivery({ dlvrReqNo: 'R1', companyName: '소프트캠프 주식회사', demanderCode: '1', demanderName: '가 기관' }),
      delivery({ dlvrReqNo: 'R2', companyName: '(주)나일소프트', demanderCode: '2', demanderName: '나 기관' }),
    ],
  }))).getWorksheet('납품요구')!;
  assert.deepEqual([2, 3].map((r) => ws.getRow(r).getCell(2).value), ['나일소프트', '나일소프트']); // 재판매든 직접 판매든 같은 제조사는 같은 값(필터가 갈라지지 않게)
  assert.deepEqual([2, 3].map((r) => ws.getRow(r).getCell(9).value ?? null), ['소프트캠프 주식회사', null]);
});

test('같은 접수일자 · 업체 · 수요기관의 물품은 앞 세 칸을 세로로 병합하고, 물품 · 공사명 · 금액은 행마다 따로 둔다', async () => {
  const same = { receivedDate: '2026-06-08', demanderCode: '111', demanderName: '가 기관' };
  const wb = await read(await buildWorkbook({
    ...input,
    deliveries: [
      delivery({ ...same, dlvrReqNo: 'A', requestName: '건명 일', productId: '25613507', productName: 'User', amount: 3_300_000 }),
      // 사이에 다른 업체 행이 끼어도 같은 묶음은 이어 붙는다.
      delivery({ ...same, dlvrReqNo: 'B', companyId: 'sparrow', companyName: '주식회사 스패로우', productId: '26181128', productName: 'Std', amount: 7_000_000 }),
      delivery({ ...same, dlvrReqNo: 'C', requestName: '건명 이', productId: '25613508', productName: 'Server', amount: 15_400_000 }),
      delivery({ receivedDate: '2026-06-09', dlvrReqNo: 'D', demanderCode: '222', demanderName: '나 기관', productId: '24590125', productName: 'WAF', amount: 1_000_000 }),
    ],
  }));
  const ws = wb.getWorksheet('납품요구')!;
  assert.equal(ws.rowCount, 5);
  // 첫 묶음(나일소프트 2행)은 A2:A3 · B2:B3 · C2:C3만 병합한다. 나머지 두 묶음은 한 행이라 병합이 없다.
  assert.deepEqual([...ws.model.merges].sort(), ['A2:A3', 'B2:B3', 'C2:C3']);
  assert.equal(ws.getRow(2).getCell(2).value, '나일소프트');
  assert.equal(ws.getRow(3).getCell(2).value, '나일소프트'); // 병합된 칸은 같은 값을 보여 준다
  assert.equal(ws.getRow(2).getCell(3).value, '가 기관');
  // 물품 · 공사명 · 금액은 행마다 따로다(금액은 숫자 셀).
  assert.deepEqual([2, 3].map((r) => ws.getRow(r).getCell(4).value), ['건명 일', '건명 이']);
  assert.deepEqual([2, 3].map((r) => ws.getRow(r).getCell(6).value), ['User', 'Server']);
  assert.deepEqual([2, 3].map((r) => ws.getRow(r).getCell(8).value), [3_300_000, 15_400_000]);
  // 스패로우 · 다른 날 · 다른 기관 행은 그대로 한 행씩이다.
  assert.equal(ws.getRow(4).getCell(2).value, '스패로우');
  assert.equal(ws.getRow(5).getCell(3).value, '나 기관');
});

test('파일명: 월, 업체를 고르면 업체 이름이 붙고 파일명에 쓸 수 없는 문자는 바꾼다', () => {
  assert.equal(exportFileName('2026-06', null), '경쟁사_실적_2026-06.xlsx');
  assert.equal(exportFileName('2026-06', '스패로우'), '경쟁사_실적_2026-06_스패로우.xlsx');
  assert.equal(exportFileName('2026-06', 'a/b\\c:d*e?f"g<h>i|j'), '경쟁사_실적_2026-06_a_b_c_d_e_f_g_h_i_j.xlsx');
  // 개행 등 제어문자도 바꾼다.
  assert.equal(exportFileName('2026-06', 'a\r\nb\tc'), '경쟁사_실적_2026-06_a__b_c.xlsx');
});
