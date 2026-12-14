import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MarketRow } from '../db/market.ts';
import { compareCompanies, confirmedOnly, makerStats, marketTotals, monthlyShare, percent, ranking, topDemanders, topProducts } from './market.ts';

const row = (over: Partial<MarketRow> = {}): MarketRow => ({
  dlvrReqNo: 'R1', chgOrd: 0, prdctSno: '1', corpName: '판매사', maker: '스패로우', receivedDate: '2026-12-01',
  demanderCode: '111', demanderName: '가 기관', demanderKind: '중앙행정기관', productId: '26181128', productName: '보안소프트웨어, 스패로우, Std',
  qty: 1, amount: 1000, finalYn: true, ...over,
});
const companies = [{ id: 'sparrow', label: '스패로우' }, { id: 'ssr', label: '에스에스알' }, { id: 'redpen', label: '레드펜소프트' }];

test('confirmedOnly: 제조사 업체의 확인 대상 제품 목록에 있는 행만 남긴다 (다른 제조사 · 목록 밖 제품 · 다른 업체의 목록에만 있는 제품은 제외)', () => {
  const list = [
    { id: 'sparrow', label: '스패로우', productIds: ['P1', 'P9'] },
    { id: 'ssr', label: '에스에스알', productIds: ['P2', 'P9'] }, // P9는 두 업체의 목록에 모두 있다(대조 필요 제품)
    { id: 'redpen', label: '레드펜소프트', productIds: [] },
  ];
  const rows = [
    row({ dlvrReqNo: 'A', maker: '스패로우', productId: 'P1' }), // 확인 대상
    row({ dlvrReqNo: 'B', maker: '스패로우', productId: 'P2' }), // 에스에스알 목록의 제품이 스패로우 제조사로 나옴: 스패로우 목록에 없다
    row({ dlvrReqNo: 'C', maker: '스패로우', productId: 'NEW' }), // 목록 밖(신제품)
    row({ dlvrReqNo: 'D', maker: '안랩', productId: 'P1' }), // 모니터링 업체가 아닌 제조사
    row({ dlvrReqNo: 'E', maker: '에스에스알', productId: 'P9' }), // 공용 번호: 제조사 업체의 목록에 있으면 확인 대상
    row({ dlvrReqNo: 'F', maker: '레드펜소프트', productId: 'X' }), // 목록이 비어 있다
  ];
  assert.deepEqual(confirmedOnly(rows, list).map((r) => r.dlvrReqNo), ['A', 'E']);
  // 업체에 제품 목록이 없으면(설정하지 않으면) 아무것도 확인 대상이 아니다.
  assert.deepEqual(confirmedOnly(rows, [{ id: 'sparrow', label: '스패로우' }]), []);
  assert.deepEqual(confirmedOnly([], list), []);
});

test('makerStats: 제조사별 금액 합 · 납품요구 건수(금액이 있는 요구만), 금액 큰 순, 같으면 이름순', () => {
  const stats = makerStats([
    row({ dlvrReqNo: 'A', prdctSno: '1', maker: '스패로우', amount: 300 }),
    row({ dlvrReqNo: 'A', prdctSno: '2', maker: '스패로우', amount: 200 }), // 같은 납품요구의 둘째 물품은 건수에 한 번만
    row({ dlvrReqNo: 'B', maker: '안랩', amount: 500 }),
    row({ dlvrReqNo: 'C', maker: '에스에스알', amount: 500 }),
    row({ dlvrReqNo: 'D', maker: '스패로우', amount: 0, qty: 0 }), // 취소: 건수에 세지 않는다
    row({ dlvrReqNo: 'E', maker: '', amount: null }),
  ]);
  assert.deepEqual(stats, [
    { maker: '스패로우', amount: 500, requests: 1 },
    { maker: '안랩', amount: 500, requests: 1 },
    { maker: '에스에스알', amount: 500, requests: 1 },
    { maker: '(제조사 미상)', amount: 0, requests: 0 },
  ]);
});

test('marketTotals: 전체 금액과 납품요구 건수(제조사가 달라도 같은 번호는 한 번)', () => {
  assert.deepEqual(marketTotals([row({ dlvrReqNo: 'A', amount: 100 }), row({ dlvrReqNo: 'A', prdctSno: '2', maker: '안랩', amount: 50 }), row({ dlvrReqNo: 'B', amount: 0, qty: 0 })]), { amount: 150, requests: 1 });
  assert.deepEqual(marketTotals([]), { amount: 0, requests: 0 });
});

test('percent: 소수 첫째 자리까지, 분모가 0이면 0', () => {
  assert.equal(percent(1, 3), 33.3);
  assert.equal(percent(2, 3), 66.7);
  assert.equal(percent(5, 0), 0);
  assert.equal(percent(0, 10), 0);
});

test('compareCompanies: 모니터링 업체별 금액 · 건수 · 시장 점유율 · 직전 기간 대비, 금액 큰 순(같으면 목록 순서)', () => {
  const now = [
    row({ dlvrReqNo: 'A', maker: '스패로우', amount: 600 }),
    row({ dlvrReqNo: 'B', maker: '에스에스알', amount: 300 }),
    row({ dlvrReqNo: 'C', maker: '안랩', amount: 100 }), // 모니터링 대상이 아닌 제조사: 시장 합계에만 들어간다
  ];
  const before = [row({ dlvrReqNo: 'Z', maker: '스패로우', amount: 400 }), row({ dlvrReqNo: 'Y', maker: '에스에스알', amount: 0, qty: 0 })];
  assert.deepEqual(compareCompanies(companies, now, before), [
    { id: 'sparrow', label: '스패로우', amount: 600, requests: 1, share: 60, prevAmount: 400, change: 50 },
    { id: 'ssr', label: '에스에스알', amount: 300, requests: 1, share: 30, prevAmount: 0, change: null }, // 직전이 0이면 비교하지 않는다
    { id: 'redpen', label: '레드펜소프트', amount: 0, requests: 0, share: 0, prevAmount: 0, change: null },
  ]);
});

test('ranking: 제조사 순위 상위 N + 나머지, 모니터링 · 우리 표시와 시장 점유율', () => {
  const rows = [
    row({ dlvrReqNo: 'A', maker: '안랩', amount: 700 }),
    row({ dlvrReqNo: 'B', maker: '스패로우', amount: 200 }),
    row({ dlvrReqNo: 'C', maker: '소만사', amount: 60 }),
    row({ dlvrReqNo: 'D', maker: '넷앤드', amount: 40 }),
  ];
  const r = ranking(rows, companies, 2, 'sparrow');
  assert.deepEqual(r.rows, [
    { maker: '안랩', amount: 700, requests: 1, share: 70, monitored: false, ours: false },
    { maker: '스패로우', amount: 200, requests: 1, share: 20, monitored: true, ours: true },
  ]);
  assert.deepEqual(r.rest, { makers: 2, amount: 100, share: 10 });
  assert.deepEqual(ranking([], companies, 5, 'sparrow'), { rows: [], rest: { makers: 0, amount: 0, share: 0 } });
});

test('topDemanders · topProducts: 선택한 제조사의 수요기관 · 제품을 금액 큰 순으로 상위 N개', () => {
  const rows = [
    row({ dlvrReqNo: 'A', demanderCode: '111', demanderName: '가 기관', amount: 100, productId: 'P1', productName: '제품일', qty: 2 }),
    row({ dlvrReqNo: 'B', demanderCode: '111', demanderName: '가 기관', amount: 300, productId: 'P2', productName: '제품이', qty: 1 }),
    row({ dlvrReqNo: 'C', demanderCode: '', demanderName: '코드 없는 기관', amount: 50, productId: 'P1', productName: '제품일', qty: 1 }),
    row({ dlvrReqNo: 'D', maker: '안랩', demanderCode: '999', demanderName: '타사 기관', amount: 9999 }),
  ];
  assert.deepEqual(topDemanders(rows, '스패로우', 5), [
    { name: '가 기관', kind: '중앙행정기관', amount: 400, requests: 2 },
    { name: '코드 없는 기관', kind: '중앙행정기관', amount: 50, requests: 1 },
  ]);
  assert.deepEqual(topProducts(rows, '스패로우', 1), [{ productId: 'P2', name: '제품이', amount: 300, qty: 1 }]);
  assert.deepEqual(topProducts(rows, '없는제조사', 5), []);
});

test('monthlyShare: 월별 시장 금액 · 우리 금액 · 점유율', () => {
  const out = monthlyShare([
    { month: '2026-11', rows: [row({ dlvrReqNo: 'A', amount: 100 }), row({ dlvrReqNo: 'B', maker: '안랩', amount: 300 })] },
    { month: '2026-12', rows: [] },
  ], '스패로우');
  assert.deepEqual(out, [
    { month: '2026-11', market: 400, ours: 100, share: 25 },
    { month: '2026-12', market: 0, ours: 0, share: 0 },
  ]);
});
