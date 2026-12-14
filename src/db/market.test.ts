import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrate, openDb } from './index.ts';
import { listMarket, upsertMarket, type MarketRow } from './market.ts';

const row = (over: Partial<MarketRow> = {}): MarketRow => ({
  dlvrReqNo: 'R26TB00000001', chgOrd: 0, prdctSno: '1', corpName: '소프트캠프 주식회사', maker: '레드펜소프트', receivedDate: '2026-12-01',
  demanderCode: '111', demanderName: '가 기관', demanderKind: '중앙행정기관', productId: '26175898', productName: 'XSCAN Server Runtime V1.0',
  qty: 1, amount: 495_000, finalYn: true, ...over,
});
const fresh = () => {
  const db = openDb(':memory:');
  migrate(db);
  return db;
};
const q = { from: '2026-12-01', to: '2026-12-31' };

test('0007 마이그레이션이 market_deliveries 테이블을 만든다', () => {
  const db = openDb(':memory:');
  migrate(db);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r['name']);
  assert.ok(tables.includes('market_deliveries'));
});

test('저장하고 그대로 읽는다 (빈 금액 · 빈 제조사 포함)', () => {
  const db = fresh();
  upsertMarket(db, [row(), row({ prdctSno: '2', maker: '', amount: null, qty: null, finalYn: false })], '2026-12-14T00:00:00Z');
  const all = listMarket(db, q);
  assert.equal(all.length, 2);
  assert.deepEqual(all[0], row());
  assert.deepEqual([all[1]?.maker, all[1]?.amount, all[1]?.qty, all[1]?.finalYn], ['', null, null, false]);
});

test('같은 키를 다시 저장하면 갱신되고 중복 행이 생기지 않는다', () => {
  const db = fresh();
  upsertMarket(db, [row()], '2026-12-14T00:00:00Z');
  upsertMarket(db, [row({ amount: 600_000 })], '2026-12-15T00:00:00Z');
  const all = listMarket(db, q);
  assert.equal(all.length, 1);
  assert.equal(all[0]?.amount, 600_000);
});

test('변경 차수가 여럿이면 저장은 모두 하고, 조회는 값은 가장 큰 차수의 것 · 기간은 최초 접수일자로 판정한다', () => {
  const db = fresh();
  upsertMarket(db, [
    row({ chgOrd: 0, receivedDate: '2026-11-30', amount: 1000 }),
    row({ chgOrd: 1, receivedDate: '2026-12-02', amount: 0, qty: 0 }), // 취소: 다른 달에 접수된 변경본
  ], '2026-12-14T00:00:00Z');
  assert.deepEqual(listMarket(db, q), []); // 최초 접수일자가 11월이라 12월에는 없다
  const nov = listMarket(db, { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(nov.length, 1);
  assert.deepEqual([nov[0]?.chgOrd, nov[0]?.amount, nov[0]?.qty, nov[0]?.receivedDate], [1, 0, 0, '2026-11-30']);
});

test('판매 업체가 다르면 같은 번호여도 따로 저장하고, 기간(양끝 포함)으로 거른다', () => {
  const db = fresh();
  upsertMarket(db, [
    row({ corpName: 'A', receivedDate: '2026-12-01' }),
    row({ corpName: 'B', receivedDate: '2026-12-31' }),
    row({ dlvrReqNo: 'R2', receivedDate: '2027-01-01' }),
  ], '2026-12-14T00:00:00Z');
  assert.deepEqual(listMarket(db, q).map((r) => r.corpName).sort(), ['A', 'B']);
});

test('저장 중 오류가 나면 일부만 저장되지 않는다', () => {
  const db = fresh();
  assert.throws(() => upsertMarket(db, [row(), row({ receivedDate: null as unknown as string })], '2026-12-14T00:00:00Z'));
  assert.deepEqual(listMarket(db, { from: '2026-01-01', to: '2026-12-31' }), []);
});
