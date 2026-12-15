import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupDeliveries, isResale, listDeliveries, makerName, upsertDeliveries, type DeliveryRow } from './deliveries.ts';
import { migrate, migrations, openDb } from './index.ts';

const row = (over: Partial<DeliveryRow> = {}): DeliveryRow => ({
  dlvrReqNo: 'R26TB01997234', requestName: '정보보안 솔루션 구매', chgOrd: 0, prdctSno: '1', companyId: 'nilesoft', companyName: '(주)나일소프트', bizNo: '1234567890',
  receivedDate: '2026-06-08', demanderCode: '1790364', demanderName: '고위공직자범죄수사처', demanderKind: '중앙행정기관',
  productClassNo: '43233205', productClassName: '트랜잭션보안및바이러스보호소프트웨어', productId: '24590125', productName: '웹방화벽',
  unitPrice: 45_500_000, qty: 1, amount: 45_500_000, deadline: '2026-07-08', contractNo: '002461624', contractStyle: '제3자단가계약',
  finalYn: true, incdecQty: 1, incdecAmt: 45_500_000, verified: false, idConflict: false, ...over,
});
const fresh = () => {
  const db = openDb(':memory:');
  migrate(db);
  return db;
};
const q = { from: '2026-06-01', to: '2026-06-30' };

test('0003 마이그레이션이 delivery_requests 테이블을 만든다', () => {
  const db = openDb(':memory:');
  assert.equal(migrate(db).length, 8);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r['name']);
  assert.ok(tables.includes('delivery_requests'));
});

test('0008 마이그레이션은 식별번호가 있는데 확인 대상 목록 밖인 행만 지운다 (확인 대상 · 식별번호 없는 행은 남긴다)', () => {
  const db = openDb(':memory:');
  migrate(db, migrations.slice(0, 7)); // 0008 이전 상태
  upsertDeliveries(db, [
    row({ prdctSno: '1', productId: '10000001', verified: true }),
    row({ prdctSno: '2', productId: '10000002', verified: false }), // 목록 밖: 지운다
    row({ prdctSno: '3', productId: '', productName: '', verified: false }), // 제품 정보 없음: 남긴다
    row({ dlvrReqNo: 'OTHER', prdctSno: '1', productId: '10000003', verified: false }), // 목록 밖: 지운다
  ], '2026-10-29T00:00:00Z');
  assert.equal(listDeliveries(db, q).length, 4);
  assert.deepEqual(migrate(db), ['0008_drop_unlisted_deliveries']);
  assert.deepEqual(listDeliveries(db, q).map((r) => `${r.dlvrReqNo}/${r.prdctSno}`).sort(), ['R26TB01997234/1', 'R26TB01997234/3']);
});

test('저장하고 그대로 읽는다 (빈 값 · 불리언 포함)', () => {
  const db = fresh();
  upsertDeliveries(db, [row(), row({ prdctSno: '2', unitPrice: null, qty: null, amount: null, incdecQty: null, incdecAmt: null, finalYn: false, verified: true, idConflict: true })], '2026-10-29T00:00:00Z');
  const all = listDeliveries(db, q);
  assert.equal(all.length, 2);
  assert.deepEqual(all.find((r) => r.prdctSno === '1'), row());
  const second = all.find((r) => r.prdctSno === '2');
  assert.equal(second?.amount, null);
  assert.equal(second?.finalYn, false);
  assert.equal(second?.idConflict, true);
});

test('같은 키를 다시 저장하면 갱신되고 중복 행이 생기지 않는다', () => {
  const db = fresh();
  upsertDeliveries(db, [row()], '2026-10-29T00:00:00Z');
  upsertDeliveries(db, [row({ amount: 1, productName: '변경됨' })], '2026-10-30T00:00:00Z');
  const all = listDeliveries(db, q);
  assert.equal(all.length, 1);
  assert.equal(all[0]?.amount, 1);
  assert.equal(all[0]?.productName, '변경됨');
});

test('변경 차수가 여럿이면 저장은 모두 하고, 조회는 가장 큰 차수만 보여 준다', () => {
  const db = fresh();
  upsertDeliveries(db, [
    row({ chgOrd: 0, amount: 100 }),
    row({ chgOrd: 2, amount: 300 }),
    row({ chgOrd: 1, amount: 200 }),
    row({ prdctSno: '2', chgOrd: 0, amount: 50 }),
  ], '2026-10-29T00:00:00Z');
  const all = listDeliveries(db, q);
  assert.deepEqual(all.map((r) => [r.prdctSno, r.chgOrd, r.amount]).sort(), [['1', 2, 300], ['2', 0, 50]]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM delivery_requests').get()?.['n'], 4);
});

test('같은 납품요구에 업체가 둘이면 행이 둘이다 (공동수급)', () => {
  const db = fresh();
  upsertDeliveries(db, [row(), row({ companyId: 'ssr', companyName: '(주)에스에스알' })], '2026-10-29T00:00:00Z');
  assert.equal(listDeliveries(db, q).length, 2);
});

test('접수일자 기간(양끝 포함) · 업체로 거르고 최근 접수일자 순으로 정렬한다', () => {
  const db = fresh();
  upsertDeliveries(db, [
    row({ dlvrReqNo: 'A', receivedDate: '2026-06-01' }),
    row({ dlvrReqNo: 'B', receivedDate: '2026-06-30', companyId: 'ssr' }),
    row({ dlvrReqNo: 'C', receivedDate: '2026-07-01' }),
    row({ dlvrReqNo: 'D', receivedDate: '2026-05-31' }),
  ], '2026-10-29T00:00:00Z');
  assert.deepEqual(listDeliveries(db, q).map((r) => r.dlvrReqNo), ['B', 'A']);
  assert.deepEqual(listDeliveries(db, { ...q, companyId: 'nilesoft' }).map((r) => r.dlvrReqNo), ['A']);
  assert.deepEqual(listDeliveries(db, { from: '2026-12-01', to: '2026-12-31' }), []);
});

test('groupDeliveries: 접수일자 · 업체 · 수요기관(코드 우선, 없으면 이름)이 같으면 한 묶음이고, 묶음은 처음 나온 순서, 묶음 안은 주어진 순서다', () => {
  const a1 = row({ dlvrReqNo: 'A', prdctSno: '1' });
  const other = row({ dlvrReqNo: 'B', companyId: 'sparrow', companyName: '주식회사 스패로우' });
  const a2 = row({ dlvrReqNo: 'C', prdctSno: '2' });
  const otherDay = row({ dlvrReqNo: 'D', receivedDate: '2026-06-09' });
  const otherDemander = row({ dlvrReqNo: 'E', demanderCode: '222', demanderName: '다른 기관' });
  const noCode1 = row({ dlvrReqNo: 'F', demanderCode: '', demanderName: '코드 없는 기관' });
  const noCode2 = row({ dlvrReqNo: 'G', demanderCode: '', demanderName: '코드 없는 기관' });
  const noCodeOther = row({ dlvrReqNo: 'H', demanderCode: '', demanderName: '또 다른 기관' });
  const groups = groupDeliveries([a1, other, a2, otherDay, otherDemander, noCode1, noCode2, noCodeOther]);
  assert.deepEqual(groups.map((g) => g.map((r) => r.dlvrReqNo)), [['A', 'C'], ['B'], ['D'], ['E'], ['F', 'G'], ['H']]);
  assert.deepEqual(groupDeliveries([]), []);
});

test('isResale · makerName: 판매 업체명이 업체 표시 이름과 같으면(법인 표기 · 공백 무시) 직접 판매, 다르면 재판매다', () => {
  const direct = (name: string, label: string) => isResale(row({ companyName: name }), label);
  assert.equal(direct('(주)나일소프트', '나일소프트'), false);
  assert.equal(direct('주식회사 스패로우', '스패로우'), false);
  assert.equal(direct('코드마인드 주식회사', '코드마인드'), false);
  assert.equal(direct('(주) 에스에스알', '에스에스알'), false);
  assert.equal(direct('소프트캠프 주식회사', '레드펜소프트'), true);
  assert.equal(direct('(주)트리니티소프트', '에스에스알'), true);
  const resale = row({ companyName: '소프트캠프 주식회사' });
  assert.equal(makerName(resale, '레드펜소프트'), '레드펜소프트'); // 재판매는 제조사 이름
  assert.equal(makerName(row({ companyName: '(주)나일소프트' }), '나일소프트'), '(주)나일소프트'); // 직접 판매는 지금까지처럼 등록 상호
});

test('저장 중 오류가 나면 일부만 저장되지 않는다', () => {
  const db = fresh();
  assert.throws(() => upsertDeliveries(db, [row(), row({ dlvrReqNo: 'BAD', receivedDate: null as unknown as string })], '2026-10-29T00:00:00Z'));
  assert.deepEqual(listDeliveries(db, { from: '2026-01-01', to: '2026-12-31' }), []);
});

test('변경본의 접수일자가 다른 달이어도 납품요구는 최초 접수일자의 기간에 남고, 값은 최신 차수의 것이다', () => {
  const db = fresh();
  upsertDeliveries(db, [
    row({ dlvrReqNo: 'C', chgOrd: 0, receivedDate: '2026-05-31', qty: 18, amount: 29_700_000, finalYn: false }),
    row({ dlvrReqNo: 'C', chgOrd: 1, receivedDate: '2026-06-02', qty: 0, amount: 0, incdecQty: -18, incdecAmt: -29_700_000, finalYn: true }),
  ], '2026-10-29T00:00:00Z');
  const may = listDeliveries(db, { from: '2026-05-01', to: '2026-05-31' });
  assert.equal(may.length, 1);
  assert.deepEqual([may[0]?.receivedDate, may[0]?.chgOrd, may[0]?.qty, may[0]?.amount], ['2026-05-31', 1, 0, 0]);
  assert.deepEqual(listDeliveries(db, { from: '2026-06-01', to: '2026-06-30' }), []);
});
