import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finishRun, startRun } from '../db/contracts.ts';
import { upsertAwards, type AwardRow } from '../db/awards.ts';
import { upsertBids, type BidRow } from '../db/bids.ts';
import { upsertDeliveries, type DeliveryRow } from '../db/deliveries.ts';
import { upsertMarket, type MarketRow } from '../db/market.ts';
import ExcelJS from 'exceljs';
import { migrate, openDb } from '../db/index.ts';
import { buildServer } from './server.ts';

test('/health는 200과 ok를 반환한다', async () => {
  const app = buildServer();
  const res = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { status: 'ok' });
  await app.close();
});

const companies = [{ id: 'sparrow', label: '스패로우' }, { id: 'nilesoft', label: '나일소프트' }];

function setup() {
  const db = openDb(':memory:');
  migrate(db);
  const app = buildServer({ db, companies, today: () => '2026-10-29' });
  return { db, app, get: (url: string) => app.inject({ method: 'GET', url }) };
}

test('db가 없으면 화면 경로는 없다', async () => {
  const res = await buildServer().inject({ method: 'GET', url: '/' });
  assert.equal(res.statusCode, 404);
});

test('첫 화면(/)은 납품요구 화면으로 이동하고 조회 조건을 그대로 넘긴다 (계약 화면은 없다)', async () => {
  const { get } = setup();
  const plain = await get('/');
  assert.equal(plain.statusCode, 302);
  assert.equal(plain.headers['location'], '/deliveries');
  const withQuery = await get('/?view=week&date=2026-10-29&company=sparrow');
  assert.equal(withQuery.headers['location'], '/deliveries?view=week&date=2026-10-29&company=sparrow');
  // 잘못된 조건도 그대로 넘긴다(이동한 화면이 400을 낸다). 주소는 항상 /deliveries로 시작한다.
  assert.equal((await get('/?view=year')).headers['location'], '/deliveries?view=year');
});

test('수집 실행 상태: 기록 없음 / 성공 / 실패 사유', async () => {
  const { db, get } = setup();
  assert.match((await get('/admin')).body, /납품요구 수집 기록이 없습니다/);
  const ok = startRun(db, '2026-01-01', '2026-10-28', '2026-10-29T00:00:00Z', 'dlvr_backfill');
  finishRun(db, ok, { status: 'success', fetched: 420, matched: 11, calls: 21, error: null }, '2026-10-29T00:01:00Z');
  const success = (await get('/admin')).body;
  assert.match(success, /성공/);
  assert.match(success, /2026-01-01 ~ 2026-10-28/);
  assert.match(success, /호출 21회/);
  assert.match(success, /2026-10-29 09:01 한국시간/);
  const bad = startRun(db, '2026-10-01', '2026-10-28', '2026-10-30T00:00:00Z', 'dlvr_daily');
  finishRun(db, bad, { status: 'failed', fetched: 0, matched: 0, calls: 3, error: '나라장터 API 호출 실패: <b>x</b>' }, '2026-10-30T00:00:05Z');
  const failed = (await get('/admin')).body;
  assert.match(failed, /실패/);
  assert.match(failed, /나라장터 API 호출 실패: &lt;b&gt;x&lt;\/b&gt;/);
  // 수집 상태는 관리 화면에만 보인다(사람 요구, 2026-10-29).
  for (const url of ['/deliveries', '/bids']) assert.doesNotMatch((await get(url)).body, /마지막 수집 상태|한국시간|npm run collect/, url);
});

test('이전 · 다음 링크와 단위 전환 링크를 만든다', async () => {
  const { get } = setup();
  const body = (await get('/deliveries?view=month&date=2026-10-29&company=sparrow')).body;
  // 납품요구 화면은 업체 선택 상자와 조회 단추를 그대로 가진다(시장 통계에서만 뺐다).
  assert.match(body, /<select name="company" aria-label="업체">/);
  assert.match(body, /<button type="submit">조회<\/button>/);
  assert.match(body, /href="\/deliveries\?view=month&amp;date=2026-09-01&amp;company=sparrow"/);
  assert.match(body, /href="\/deliveries\?view=month&amp;date=2026-11-01&amp;company=sparrow"/);
  assert.match(body, /href="\/deliveries\?view=week&amp;date=2026-10-29&amp;company=sparrow"/);
});

test('잘못된 단위 · 날짜 · 업체는 400이다', async () => {
  const { get } = setup();
  for (const url of ['/deliveries?view=year', '/deliveries?date=2026-02-30', '/deliveries?date=abc', '/deliveries?company=nope']) {
    assert.equal((await get(url)).statusCode, 400, url);
  }
});

test('관리 화면에는 계약 수집 상태가 없다 (계약 화면 · 계약 수집은 쓰지 않는다)', async () => {
  const { db, get } = setup();
  const d = startRun(db, '2026-10-29', '2026-10-29', '2026-10-30T00:00:00Z', 'daily');
  finishRun(db, d, { status: 'success', fetched: 4200, matched: 1, calls: 7, error: null }, '2026-10-30T00:02:00Z');
  const body = (await get('/admin')).body;
  assert.doesNotMatch(body, /계약\(경쟁사\) 수집|매일 증분\(등록일시\)/);
  assert.doesNotMatch(body, />계약</);
});

// ---- 납품요구 화면 ----
const dRow = (over: Partial<DeliveryRow> = {}): DeliveryRow => ({
  dlvrReqNo: 'R26TB01997234', requestName: '정보보안 솔루션 구매', chgOrd: 0, prdctSno: '1', companyId: 'nilesoft', companyName: '(주)나일소프트', bizNo: '1234567890',
  receivedDate: '2026-06-08', demanderCode: '1790364', demanderName: '고위공직자범죄수사처', demanderKind: '중앙행정기관',
  productClassNo: '43233205', productClassName: '트랜잭션보안및바이러스보호소프트웨어', productId: '24590125', productName: '웹방화벽',
  unitPrice: 45_500_000, qty: 2, amount: 91_000_000, deadline: '2026-07-08', contractNo: '002461624', contractStyle: '제3자단가계약',
  finalYn: true, incdecQty: 2, incdecAmt: 91_000_000, verified: false, idConflict: false, ...over,
});

function setupD(rows: DeliveryRow[] = []) {
  const db = openDb(':memory:');
  migrate(db);
  upsertDeliveries(db, rows, '2026-10-29T00:00:00Z');
  const app = buildServer({ db, companies, today: () => '2026-06-15' });
  return { db, app, get: (url: string) => app.inject({ method: 'GET', url }) };
}

test('납품요구 화면: 접수일자 기준으로 수요기관 · 물품 · 수량 · 금액을 보여 준다', async () => {
  const { get } = setupD([dRow(), dRow({ dlvrReqNo: 'OLD', receivedDate: '2026-05-31', demanderName: '지난달 기관' })]);
  const res = await get('/deliveries');
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'] as string, /text\/html/);
  assert.match(res.body, /고위공직자범죄수사처/);
  assert.match(res.body, /\(주\)나일소프트/);
  assert.match(res.body, /24590125/);
  assert.match(res.body, /웹방화벽/);
  assert.match(res.body, /91,000,000/);
  assert.match(res.body, /45,500,000/);
  assert.match(res.body, /2026-06-01 ~ 2026-06-30/);
  assert.doesNotMatch(res.body, /지난달 기관/);
  // 납품기한 열은 화면에 없다(사람 결정, 2026-12-14). 열 머리글 9개 → 8개.
  assert.doesNotMatch(res.body, /납품기한|2026-07-08/);
  // 계약방식 · 납품요구 열도 화면에 없다(사람 결정, 2026-12-15): 계약방식과 납품요구번호는 보이지 않는다. 열 머리글 8개 → 7개.
  assert.doesNotMatch(res.body, /계약방식|제3자단가계약|R26TB01997234/);
  assert.match(res.body, /묶음 아래에 합계 금액 행이 붙습니다/); // 안내문도 합계 행을 말한다
  // 열 이름: 단가에는 (원)을 붙이지 않고, 금액은 "금액(VAT포함)"이다(사람 결정, 2026-12-15).
  assert.match(res.body, /<th class="num">단가<\/th><th class="num">금액\(VAT포함\)<\/th>/);
  assert.doesNotMatch(res.body, /단가\(원\)|금액\(원\)/);
  assert.equal(((res.body.match(/<thead>[\s\S]*?<\/thead>/) as RegExpMatchArray)[0].match(/<th[ >]/g) ?? []).length, 7);
});

test('모든 화면의 본문 폭이 같게 넓고(탭을 옮겨도 폭이 변하지 않는다), 납품요구의 접수일자 · 업체 · 수요기관 칸은 줄바꿈 없이 한 줄로 나온다', async () => {
  const { get } = setupD([dRow({ receivedDate: '2026-06-15' })]);
  for (const url of ['/deliveries', '/market', '/bids', '/admin']) {
    const body = (await get(`${url}${url === '/admin' ? '' : '?view=month&date=2026-06-15'}`)).body;
    assert.match(body, /main\{max-width:1800px;/, url); // 화면마다 폭이 다르면 탭을 바꿀 때 표가 작아졌다 커진다
    assert.match(body, /<main>/, url);
  }
  const page = (await get('/deliveries?view=month&date=2026-06-15')).body;
  assert.match(page, /tbody\.grp td\[rowspan\]\{white-space:nowrap\}/); // 왼쪽 세 칸은 줄바꿈 없음
});

test('납품요구 화면: 건(묶음)이 20개를 넘으면 쪽으로 나누고, 요약은 전체 기준이다', async () => {
  // 수요기관이 다른 25건 → 묶음 25개
  const { get } = setupD(Array.from({ length: 25 }, (_, i) => dRow({ dlvrReqNo: `P${String(i).padStart(2, '0')}`, demanderCode: `D${i}`, demanderName: `기관${i}`, receivedDate: '2026-06-15' })));
  const groups = (b: string): number => (b.match(/<tbody class="grp">/g) ?? []).length;
  const first = (await get('/deliveries?view=month&date=2026-06-15')).body;
  assert.equal(groups(first), 20);
  assert.match(first, /25행 · 납품요구 25건 · 수요기관 25곳/); // 요약은 쪽과 상관없이 전체
  assert.match(first, /<nav class="pager row" aria-label="쪽 이동">/);
  assert.match(first, /25건 중 1–20/);
  assert.match(first, /<a rel="next" href="\/deliveries\?view=month&amp;date=2026-06-15&amp;page=2">다음 →<\/a>/);
  assert.doesNotMatch(first, /rel="prev"/); // 첫 쪽에는 쪽 이전이 없다(기간 이전 링크와 다르다)
  const second = (await get('/deliveries?view=month&date=2026-06-15&page=2')).body;
  assert.equal(groups(second), 5);
  assert.match(second, /25건 중 21–25/);
  assert.match(second, /<a rel="prev" href="\/deliveries\?view=month&amp;date=2026-06-15">← 이전<\/a>/); // 1쪽 주소에는 page가 없다
  // 이상한 쪽 번호는 오류 없이 맞춘다
  assert.equal(groups((await get('/deliveries?view=month&date=2026-06-15&page=99')).body), 5);
  assert.equal(groups((await get('/deliveries?view=month&date=2026-06-15&page=abc')).body), 20);
  const twice = await get('/deliveries?view=month&date=2026-06-15&page=2&page=2'); // 같은 이름 두 번 → 배열로 들어와도 오류 없이 1쪽
  assert.equal(twice.statusCode, 200);
  assert.equal(groups(twice.body), 20);
  // 업체 조건은 쪽 링크에 남고, 기간 이동 링크(이전 · 다음 달)에는 쪽 번호가 따라가지 않는다
  const filtered = (await get('/deliveries?view=month&date=2026-06-15&company=nilesoft&page=2')).body;
  assert.match(filtered, /href="\/deliveries\?view=month&amp;date=2026-06-15&amp;company=nilesoft">← 이전/);
  assert.doesNotMatch(filtered, /href="[^"]*(?:date=2026-05-01|date=2026-07-01)[^"]*page=/);
});

test('납품요구 화면: 20건 이하면 쪽 나누기가 없다', async () => {
  const { get } = setupD(Array.from({ length: 20 }, (_, i) => dRow({ dlvrReqNo: `Q${i}`, demanderCode: `D${i}`, demanderName: `기관${i}` })));
  const body = (await get('/deliveries?view=month&date=2026-06-15')).body;
  assert.equal((body.match(/<tbody class="grp">/g) ?? []).length, 20);
  assert.doesNotMatch(body, /class="pager/);
});

test('납품요구 화면: 일 · 주 · 업체로 거르고 건수 · 수요기관 수 · 금액 합계를 보여 준다', async () => {
  const { get } = setupD([
    dRow({ dlvrReqNo: 'A', receivedDate: '2026-06-15', amount: 100, demanderCode: '111', demanderName: '가 기관' }),
    dRow({ dlvrReqNo: 'A', prdctSno: '2', receivedDate: '2026-06-15', amount: 50, demanderCode: '111', demanderName: '가 기관' }),
    dRow({ dlvrReqNo: 'B', receivedDate: '2026-06-10', amount: 10, companyId: 'sparrow', companyName: '주식회사 스패로우', demanderCode: '222', demanderName: '나 기관' }),
  ]);
  const month = (await get('/deliveries?view=month&date=2026-06-15')).body;
  assert.match(month, /3행 · 납품요구 2건 · 수요기관 2곳 · 합계 160원/);
  const day = (await get('/deliveries?view=day&date=2026-06-15')).body;
  assert.match(day, /2행 · 납품요구 1건 · 수요기관 1곳 · 합계 150원/);
  const company = (await get('/deliveries?view=month&date=2026-06-15&company=sparrow')).body;
  assert.match(company, /1행/);
  assert.doesNotMatch(company, /가 기관/);
});

test('납품요구 화면: 합계 행은 금액이 빈 행을 0으로 더하고 모두 비면 "-"이며, 취소(금액 0) 행은 합계에 영향이 없다', async () => {
  const day = { receivedDate: '2026-06-15' };
  const { get } = setupD([
    dRow({ ...day, demanderCode: '1', demanderName: '일부 비움', dlvrReqNo: 'A', prdctSno: '1', productId: 'GA1', amount: 5_000 }),
    dRow({ ...day, demanderCode: '1', demanderName: '일부 비움', dlvrReqNo: 'A', prdctSno: '2', productId: 'GA2', amount: null }),
    dRow({ ...day, demanderCode: '2', demanderName: '모두 비움', dlvrReqNo: 'B', productId: 'GB1', amount: null }),
    dRow({ ...day, demanderCode: '3', demanderName: '취소 포함', dlvrReqNo: 'C', prdctSno: '1', productId: 'GC1', amount: 10_000 }),
    dRow({ ...day, demanderCode: '3', demanderName: '취소 포함', dlvrReqNo: 'C', prdctSno: '2', productId: 'GC2', chgOrd: 1, qty: 0, amount: 0, incdecQty: -1, incdecAmt: -7_000 }),
  ]);
  const body = (await get('/deliveries?view=month&date=2026-06-15')).body;
  const groups = body.split('<tbody class="grp">').slice(1).map((g) => g.split('</tbody>')[0] as string);
  const total = (marker: string): string => (groups.find((g) => g.includes(marker))!.match(/<tr class="sub"><td colspan="3" class="num">합계<\/td><td class="num">([^<]*)<\/td>/) as RegExpMatchArray)[1] as string;
  assert.equal(total('GA1'), '5,000'); // 빈 금액은 0으로 더한다(상단 요약과 같은 규칙)
  assert.equal(total('GB1'), '-'); // 모두 비면 "-"
  assert.equal(total('GC1'), '10,000'); // 취소 행(금액 0)은 합계에 영향이 없다
});

test('납품요구 화면: 같은 접수일자 · 업체 · 수요기관의 물품은 한 묶음으로 보이고, 물품별 수량 · 단가 · 금액은 따로 나온다', async () => {
  const same = { receivedDate: '2026-06-15', demanderCode: '111', demanderName: '가 기관' };
  const { get } = setupD([
    dRow({ ...same, dlvrReqNo: 'A', prdctSno: '1', productId: '25613507', productName: 'SCAN-RAY User', qty: 1, unitPrice: 3_300_000, amount: 3_300_000 }),
    dRow({ ...same, dlvrReqNo: 'A', prdctSno: '2', productId: '25613508', productName: 'SCAN-RAY Server', qty: 1, unitPrice: 15_400_000, amount: 15_400_000 }),
    // 같은 날 · 같은 기관이어도 업체가 다르면 묶지 않는다.
    dRow({ ...same, dlvrReqNo: 'B', companyId: 'sparrow', companyName: '주식회사 스패로우', productId: '26181128', productName: 'Sparrow Std', unitPrice: 7_000_000, amount: 7_000_000 }),
    // 같은 업체 · 같은 기관이어도 접수일자가 다르면 묶지 않는다.
    dRow({ ...same, receivedDate: '2026-06-10', dlvrReqNo: 'C', productId: '24590125', productName: '웹방화벽', unitPrice: 9_000_000, amount: 9_000_000 }),
    // 같은 날 · 같은 업체여도 수요기관이 다르면 묶지 않는다.
    dRow({ ...same, demanderCode: '222', demanderName: '나 기관', dlvrReqNo: 'D', productId: '24590126', productName: 'WAF', unitPrice: 1_000_000, amount: 1_000_000 }),
  ]);
  const body = (await get('/deliveries?view=month&date=2026-06-15')).body;
  const groups = body.split('<tbody class="grp">').slice(1).map((g) => g.split('</tbody>')[0] as string);
  assert.equal(groups.length, 4);
  const merged = groups.find((g) => g.includes('SCAN-RAY User'))!;
  // 묶음의 접수일자 · 업체 · 수요기관 칸은 한 번만 나오고 두 행에 걸친다. 물품 · 단가 · 금액은 행마다 따로다.
  assert.equal((merged.match(/rowspan="3"/g) ?? []).length, 3); // 물품 2행 + 합계 행 1행에 걸친다
  assert.equal((merged.match(/\(주\)나일소프트/g) ?? []).length, 1);
  assert.equal((merged.match(/가 기관/g) ?? []).length, 1);
  assert.equal((merged.match(/<tr>/g) ?? []).length, 2);
  // 칸 수: 묶음 첫 행은 rowspan 3칸 + 물품 · 수량 · 단가 · 금액 4칸 = 7칸(머리글과 같다), 나머지 물품 행은 4칸, 합계 행은 2칸("합계" 라벨 + 금액)이다.
  const rowsOf = merged.split(/<tr[ >]/).slice(1);
  assert.deepEqual(rowsOf.map((r) => (r.match(/<td[ >]/g) ?? []).length), [7, 4, 2]);
  // 건마다 아래에 합계 행이 하나 있고, 총 금액만 적는다(단가 합계는 없다): 3,300,000 + 15,400,000 = 18,700,000
  assert.equal((merged.match(/<tr class="sub">/g) ?? []).length, 1);
  assert.match(merged, /<tr class="sub"><td colspan="3" class="num">합계<\/td><td class="num">18,700,000<\/td><\/tr>/);
  assert.match(merged, /SCAN-RAY User[\s\S]*3,300,000[\s\S]*3,300,000[\s\S]*SCAN-RAY Server[\s\S]*15,400,000[\s\S]*15,400,000/);
  // 물품이 하나뿐인 건에도 합계 행이 있다(rowspan 2칸 · 3군데, 합계 = 그 물품 금액).
  for (const g of groups.filter((x) => x !== merged)) {
    assert.equal((g.match(/rowspan="2"/g) ?? []).length, 3);
    assert.equal((g.match(/<tr class="sub">/g) ?? []).length, 1);
  }
  assert.match(groups.find((g) => g.includes('Sparrow Std'))!, /<tr class="sub">[^]*7,000,000<\/td><\/tr>/);
  // 요약의 행 수는 물품 기준 그대로다(5행).
  assert.match(body, /5행 · 납품요구 4건 · 수요기관 2곳/);
});

test('납품요구 화면: 묶음 안에서 표시(취소 · 변경 차수 · 단가 ≠ 금액)는 해당 물품 행에만 붙고, 떨어져 있는 같은 키도 한 묶음이 된다', async () => {
  const same = { receivedDate: '2026-06-15', demanderCode: '111', demanderName: '가 기관' };
  const { get } = setupD([
    dRow({ ...same, dlvrReqNo: 'A', productId: '10000001', productName: '제품일', qty: 2, unitPrice: 4_000, amount: 8_000 }),
    // 납품요구번호 정렬상 같은 키의 두 건 사이에 다른 업체 행이 끼어도 한 묶음이다.
    dRow({ ...same, dlvrReqNo: 'B', companyId: 'sparrow', companyName: '주식회사 스패로우', productId: '10000009', productName: '타사 제품' }),
    dRow({ ...same, dlvrReqNo: 'C', productId: '10000002', productName: '제품이', chgOrd: 1, qty: 0, amount: 0, incdecQty: -2, incdecAmt: -8_000 }),
    // 수요기관 코드가 비면 이름으로 묶는다.
    dRow({ receivedDate: '2026-06-14', demanderCode: '', demanderName: '코드 없는 기관', dlvrReqNo: 'D', productId: '10000003', productName: '제품삼' }),
    dRow({ receivedDate: '2026-06-14', demanderCode: '', demanderName: '코드 없는 기관', dlvrReqNo: 'E', productId: '10000004', productName: '제품사' }),
  ]);
  const body = (await get('/deliveries?view=month&date=2026-06-15')).body;
  const groups = body.split('<tbody class="grp">').slice(1).map((g) => g.split('</tbody>')[0] as string);
  assert.equal(groups.length, 3);
  const nile = groups.find((g) => g.includes('제품일'))!;
  const rows = nile.split('<tr>').slice(1);
  assert.equal(rows.length, 2);
  // 같은 업체의 두 물품이 한 묶음이고(사이에 낀 다른 업체 행은 따로), 취소 표시는 둘째 행에만 있다.
  assert.match(rows[1]!, /제품이/);
  assert.match(rows[1]!, /취소\(수량 0\)/);
  assert.match(rows[1]!, /변경 1차/);
  assert.doesNotMatch(rows[0]!, /취소|변경 1차/);
  // 단가와 금액은 칸이 다르다(수량 2 · 단가 4,000 · 금액 8,000).
  assert.match(rows[0]!, /<td class="num">2<\/td><td class="num">4,000<\/td><td class="num">8,000<\/td>/);
  assert.equal((groups.find((g) => g.includes('제품삼'))!.match(/<tr>/g) ?? []).length, 2);
});

test('납품요구 화면: 재판매 건은 제조사 이름을 업체로 보이고 판매 업체를 따로 적는다 (직접 판매는 그대로)', async () => {
  const { get } = setupD([
    dRow({ dlvrReqNo: 'R1', companyName: '소프트캠프 주식회사', productName: 'XSCAN', demanderCode: '111', demanderName: '가 기관' }),
    dRow({ dlvrReqNo: 'R2', companyName: '(주)나일소프트', productName: '웹방화벽', demanderCode: '222', demanderName: '나 기관' }),
  ]);
  const body = (await get('/deliveries?view=month&date=2026-06-15')).body;
  const groups = body.split('<tbody class="grp">').slice(1).map((g) => g.split('</tbody>')[0] as string);
  const resale = groups.find((g) => g.includes('XSCAN'))!;
  const direct = groups.find((g) => g.includes('웹방화벽'))!;
  assert.match(resale, /<td rowspan="2">나일소프트<\/td>/); // 제조사 표시 이름
  // 판매 업체는 제품 칸(같은 <td>) 안에 이어서 적는다(열을 뺀 뒤에도 정보는 남는다)
  assert.match(resale, /<td>(?:(?!<\/td>)[\s\S])*XSCAN(?:(?!<\/td>)[\s\S])*판매: 소프트캠프 주식회사/);
  assert.match(direct, /<td rowspan="2">\(주\)나일소프트<\/td>/);
  assert.doesNotMatch(direct, /판매:/);
});

test('납품요구 화면: 대조 필요 · 최종 아님 · 변경 차수 표시만 남고 확인 대상 · 목록 밖 태그는 없다', async () => {
  const { get } = setupD([
    dRow({ dlvrReqNo: 'V', verified: true }),
    dRow({ dlvrReqNo: 'X', verified: true, idConflict: true }),
    dRow({ dlvrReqNo: 'N', verified: false }),
    dRow({ dlvrReqNo: 'F', finalYn: false, chgOrd: 2 }),
    dRow({ dlvrReqNo: 'C', chgOrd: 1, qty: 0, amount: 0, incdecQty: -2, incdecAmt: -91_000_000 }),
    dRow({ dlvrReqNo: 'E', productId: '', productName: '' }),
  ]);
  const body = (await get('/deliveries')).body;
  assert.doesNotMatch(body, /확인 대상|목록 밖/); // 목록 밖 행은 저장하지 않아 구분 태그가 필요 없다(사람 결정, 2026-12-15)
  assert.match(body, /대조 필요/);
  assert.match(body, /최종 아님/);
  assert.match(body, /변경 2차/);
  assert.match(body, /취소\(수량 0\)/);
  assert.match(body, /제품 정보 없음/);
});

test('납품요구 화면: 데이터의 HTML은 이스케이프되고, 빈 상태 · 수집 상태 · 잘못된 조건 처리', async () => {
  const xss = setupD([dRow({ demanderName: '<script>alert(1)</script>', productName: '<img src=x onerror=alert(2)>' })]);
  const body = (await xss.get('/deliveries')).body;
  assert.doesNotMatch(body, /<script>alert\(1\)/);
  assert.doesNotMatch(body, /<img src=x/);
  assert.match(body, /&lt;script&gt;/);

  const { db, get } = setupD();
  assert.match((await get('/deliveries')).body, /해당 기간에 수집된 납품요구가 없습니다/);
  assert.match((await get('/admin')).body, /납품요구 수집 기록이 없습니다/);
  const r = startRun(db, '2026-01-01', '2026-10-28', '2026-10-29T00:00:00Z', 'dlvr_backfill');
  finishRun(db, r, { status: 'success', fetched: 1288, matched: 13, calls: 2, error: null }, '2026-10-29T00:01:00Z');
  const status = (await get('/admin')).body;
  assert.match(status, /납품요구 백필/);
  assert.match(status, /납품요구 13행 저장/);
  for (const url of ['/deliveries?view=year', '/deliveries?date=abc', '/deliveries?company=nope']) assert.equal((await get(url)).statusCode, 400, url);
});

test('관리 화면: 납품요구 교차 검증의 마지막 실행과 메모가 납품요구 수집 묶음에 보인다', async () => {
  const { db, get } = setupD();
  const v = startRun(db, '2026-10-16', '2026-10-29', '2026-10-30T00:00:00Z', 'dlvr_verify');
  finishRun(db, v, { status: 'success', fetched: 30, matched: 5, calls: 1, error: null, note: '교차 검증: 새로 찾은 납품요구 2행 · 그중 매일 수집이 놓친 것 1행' }, '2026-10-30T00:01:00Z');
  const body = (await get('/admin')).body;
  assert.match(body, /납품요구 교차 검증/);
  assert.match(body, /새로 찾은 납품요구 2행 · 그중 매일 수집이 놓친 것 1행/);
  assert.doesNotMatch(body, /납품요구 수집 기록이 없습니다/);
});

test('납품요구 화면은 입찰공고 · 관리로 이동하는 링크를 갖고 계약 탭은 없다', async () => {
  const { get } = setupD();
  const body = (await get('/deliveries?view=month&date=2026-06-15')).body;
  assert.match(body, /href="\/bids\?view=month&amp;date=2026-06-15"[^>]*>입찰공고/);
  assert.match(body, /href="\/admin"[^>]*>관리/);
  assert.doesNotMatch(body, />계약</);
});

// ---- 로고 ----
test('로고: 정적 파일을 PNG로 제공하고, 모든 화면 머리글에 넣으며, CSP는 같은 출처 이미지만 허용한다', async () => {
  const { get } = setupD();
  const logo = await get('/assets/sparrow-logo.png');
  assert.equal(logo.statusCode, 200);
  assert.equal(logo.headers['content-type'], 'image/png');
  assert.equal(logo.headers['x-content-type-options'], 'nosniff');
  assert.match(logo.headers['cache-control'] as string, /max-age=/);
  assert.equal(logo.rawPayload.subarray(1, 4).toString(), 'PNG');
  assert.equal((await get('/assets/other.png')).statusCode, 404);
  assert.equal((await get('/assets/..%2Fserver.ts')).statusCode, 404);
  for (const url of ['/deliveries', '/market', '/bids', '/admin']) {
    const res = await get(url);
    assert.match(res.body, /<h1><img class="logo" src="\/assets\/sparrow-logo\.png" alt="SPARROW"><span>경쟁사 모니터링<\/span><\/h1>/, url);
    assert.match(res.headers['content-security-policy'] as string, /img-src 'self'/, url);
    assert.match(res.headers['content-security-policy'] as string, /default-src 'none'/, url);
  }
});

// ---- 시장 통계 화면 ----
const mRow = (over: Partial<MarketRow> = {}): MarketRow => ({
  dlvrReqNo: 'M1', chgOrd: 0, prdctSno: '1', corpName: '판매사', maker: '스패로우', receivedDate: '2026-12-05', demanderCode: '111', demanderName: '가 기관',
  demanderKind: '중앙행정기관', productId: 'P1', productName: '보안소프트웨어, 스패로우, 제품일', qty: 1, amount: 600_000_000, finalYn: true, ...over,
});

function setupM(rows: MarketRow[] = []) {
  const db = openDb(':memory:');
  migrate(db);
  upsertMarket(db, rows, '2026-12-14T00:00:00Z');
  // 시장 통계는 확인 대상 제품(업체 설정의 제품 목록)만 대상이다: 스패로우는 P1, 나일소프트는 P2.
  const marketCompanies = [{ id: 'sparrow', label: '스패로우', productIds: ['P1'] }, { id: 'nilesoft', label: '나일소프트', productIds: ['P2'] }];
  const app = buildServer({ db, companies: marketCompanies, today: () => '2026-12-14' });
  return { db, app, get: (url: string) => app.inject({ method: 'GET', url }) };
}

const marketRows = (): MarketRow[] => [
  mRow({ dlvrReqNo: 'A', amount: 600_000_000 }),
  mRow({ dlvrReqNo: 'B', maker: '나일소프트', demanderCode: '222', demanderName: '나 기관', productId: 'P2', productName: '보안소프트웨어, 나일소프트, 제품이', amount: 300_000_000 }),
  mRow({ dlvrReqNo: 'C', maker: '안랩', demanderCode: '333', demanderName: '다 기관', productId: 'P3', productName: '보안소프트웨어, 안랩, 제품삼', amount: 700_000_000 }),
  // 11월: 스패로우 4억 + 안랩 1억 / 10월: 스패로우 2억 (11월은 끝난 달이지만 직전 대비는 보여 주지 않는다)
  mRow({ dlvrReqNo: 'N1', receivedDate: '2026-11-10', amount: 400_000_000 }),
  mRow({ dlvrReqNo: 'N2', maker: '안랩', receivedDate: '2026-11-11', amount: 100_000_000 }),
  mRow({ dlvrReqNo: 'O1', receivedDate: '2026-10-10', amount: 200_000_000 }),
];

test('시장 통계 화면: AST 도구 시장 · 스패로우 금액 · 스패로우 시장 점유율을 요약 카드 세 장으로 보여 준다', async () => {
  const { get } = setupM(marketRows());
  const res = await get('/market?view=month&date=2026-12-14');
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'] as string, /text\/html/);
  assert.match(res.headers['content-security-policy'] as string, /default-src 'none'/);
  const body = res.body;
  assert.match(body, /2026-12-01 ~ 2026-12-31/);
  assert.match(body, /<div class="stat-title">AST 도구 시장<\/div>/); // 카드 이름(상단 요약이 아니라)
  assert.equal((body.match(/class="card stat/g) ?? []).length, 3); // 시장 · 스패로우 · 스패로우 시장 점유율
  // 마지막 카드는 순위가 아니라 시장 점유율이다(사람 결정, 2026-12-15).
  assert.match(body, /<div class="stat-title">스패로우 시장 점유율<\/div><div class="stat-value">66\.7%<\/div>/);
  assert.doesNotMatch(body, /시장 순위|금액 순위|\d위</);
  // AST 도구 시장 카드에는 보조 문구(납품요구 N건)가 없다. 스패로우 금액 카드에는 점유율 대신 스패로우의 납품요구 건수가 있다(점유율은 세 번째 카드에 있다; 사람 결정, 2026-12-15). 스패로우는 1건(A).
  assert.match(body, /<div class="stat-title">AST 도구 시장<\/div><div class="stat-value">9\.0억원<\/div><\/div>/);
  assert.match(body, /<div class="stat-title">스패로우<\/div><div class="stat-value">6\.0억원<\/div><div class="stat-sub">납품요구 1건<\/div>/);
  assert.doesNotMatch(body, /점유율 \d/);
  // 군더더기 문구는 없다: 직전 대비 · 우리 · (확인 대상 제품) · 경쟁사 합 카드
  assert.doesNotMatch(body, /직전 대비|우리|\(확인 대상 제품\)|경쟁사 \d+곳 합/);
  assert.match(body, /9\.0억원/); // 6억 + 3억 (안랩 7억은 확인 대상 제품이 아니라 제외)
  assert.match(body, /66\.7%/); // 스패로우 점유율 = 6 / 9
  assert.doesNotMatch(body, /16\.0억원/);
  assert.doesNotMatch(body, /[▲▼]/);
});

test('시장 통계 화면: 끝난 기간에도 직전 기간 대비는 보여 주지 않는다', async () => {
  const { get } = setupM(marketRows());
  const body = (await get('/market?view=month&date=2026-11-15')).body;
  assert.match(body, /2026-11-01 ~ 2026-11-30/);
  assert.match(body, /4\.0억원/); // 11월 시장: 스패로우 4억(안랩 1억은 제외)
  assert.match(body, /100\.0%/); // 스패로우 점유율
  assert.doesNotMatch(body, /직전 대비|[▲▼]/); // 10월(2억)과 비교하지 않는다
});

test('시장 통계 화면: 경쟁사 비교 표는 모니터링 업체를 금액 큰 순으로 보여 주고 스패로우 행을 강조한다', async () => {
  const { get } = setupM(marketRows());
  const body = (await get('/market?view=month&date=2026-12-14')).body;
  const section = body.slice(body.indexOf('경쟁사 비교'), body.indexOf('제조사 순위'));
  assert.ok(section.indexOf('스패로우') < section.indexOf('나일소프트'));
  assert.match(section, /<tr class="ours">/);
  assert.doesNotMatch(section, /우리|직전/);
  assert.match(section, /600,000,000/);
  assert.match(section, /33\.3%/); // 나일소프트 3 / 9
});

test('시장 통계 화면: 제조사 순위에 "모니터링" 태그가 없고, "막대는 …" 설명 문구도 없다', async () => {
  const { get } = setupM(marketRows());
  const body = (await get('/market?view=month&date=2026-12-14')).body;
  const section = body.slice(body.indexOf('제조사 순위'), body.indexOf('상위 수요기관'));
  assert.match(section, /나일소프트/); // 모니터링 업체 행은 그대로 있다
  assert.doesNotMatch(body, /class="chip">모니터링|막대는|상대 길이/);
});

test('시장 통계 화면: 시장은 확인 대상 제품만이다 (모니터링 업체가 아닌 제조사 · 목록 밖 제품은 제외)', async () => {
  const rows = [
    ...marketRows(),
    mRow({ dlvrReqNo: 'OUT', productId: 'NEW', productName: '보안소프트웨어, 스패로우, 목록밖신제품', amount: 100_000_000 }), // 스패로우 제조사이지만 확인 대상이 아닌 제품
  ];
  const { get } = setupM(rows);
  const body = (await get('/market?view=month&date=2026-12-14')).body;
  const section = body.slice(body.indexOf('제조사 순위'), body.indexOf('상위 수요기관'));
  assert.match(section, /스패로우/);
  assert.doesNotMatch(section, /안랩/);
  assert.doesNotMatch(body, /목록밖신제품/);
  assert.match(body, /9\.0억원/); // 6억 + 3억 그대로: 목록 밖 1억도 빠진다
  assert.match(body, /확인 대상 제품/); // 범위 안내
});

test('시장 통계 화면: 업체 선택은 없고 상위 수요기관은 스패로우 기준이다 (상위 제품 표도 없다)', async () => {
  const { get } = setupM(marketRows());
  const pick = (body: string) => body.slice(body.indexOf('상위 수요기관'), body.indexOf('최근 6개월'));
  const def = pick((await get('/market?view=month&date=2026-12-14')).body);
  assert.match(def, /가 기관/);
  assert.doesNotMatch(def, /나 기관/);
  assert.doesNotMatch((await get('/market?view=month&date=2026-12-14')).body, /상위 제품|제품일/);
  // 업체 선택 상자 · 조회 단추 · 엑셀 링크가 없고, 옛 주소의 company 값은 무시한다(스패로우 기준 그대로).
  const whole = (await get('/market?view=month&date=2026-12-14')).body;
  assert.doesNotMatch(whole, /<select|name="company"|<button|export\.xlsx|company=/);
  const old = pick((await get('/market?view=month&date=2026-12-14&company=nilesoft')).body);
  assert.match(old, /가 기관/);
  assert.doesNotMatch(old, /나 기관/);
});

test('시장 통계 화면: 최근 6개월 추이에 월별 시장 금액 · 스패로우 금액 · 점유율이 나온다', async () => {
  const { get } = setupM(marketRows());
  const body = (await get('/market?view=month&date=2026-12-14')).body;
  const section = body.slice(body.indexOf('최근 6개월'));
  // 최신순: 12월이 먼저, 7월이 마지막
  const at = (m: string) => section.indexOf(m);
  for (const month of ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']) assert.ok(at(month) >= 0, month);
  assert.ok(at('2026-12') < at('2026-11') && at('2026-11') < at('2026-10') && at('2026-10') < at('2026-09') && at('2026-09') < at('2026-08') && at('2026-08') < at('2026-07'));
  assert.match(section, /100\.0%/); // 11월: 스패로우 4억 / 시장 4억(안랩 1억은 확인 대상이 아니라 제외)
  assert.match(section, /2026-12<span class="muted"> \(진행 중\)<\/span>/); // 오늘이 속한 달은 부분 값
  assert.doesNotMatch(section, /2026-11<span/);
});

test('시장 통계 화면: 데이터의 HTML은 이스케이프되고, 데이터가 없으면 안내를 보여 주며, 잘못된 조건은 400이다', async () => {
  // 시장 통계에는 확인 대상 제품(P1)만 나오므로 악성 문자열은 그 제품의 수요기관 · 제품 이름 · 유형에 넣는다.
  const xss = setupM([
    mRow({ dlvrReqNo: 'X2', demanderName: '<img src=x onerror=alert(2)>', demanderKind: '<b>유형</b>' }), // 스패로우의 상위 수요기관 카드
  ]);
  const body = (await xss.get('/market?view=month&date=2026-12-14')).body;
  assert.doesNotMatch(body, /<img src=x/);
  assert.doesNotMatch(body, /<b>유형/);
  assert.match(body, /&lt;img src=x/); // 수요기관 이름이 실제로 화면에 나왔고 이스케이프되었다

  // 업체 표시 이름도 이스케이프된다(설정 값이지만 화면에 그대로 나온다).
  const evil = openDb(':memory:');
  migrate(evil);
  upsertMarket(evil, [mRow({ maker: '<script>alert(9)</script>' })], '2026-12-14T00:00:00Z');
  const evilApp = buildServer({ db: evil, companies: [{ id: 'sparrow', label: '<script>alert(9)</script>', productIds: ['P1'] }], today: () => '2026-12-14' });
  const evilBody = (await evilApp.inject({ method: 'GET', url: '/market?view=month&date=2026-12-14' })).body;
  assert.doesNotMatch(evilBody, /<script>alert\(9\)/);
  assert.match(evilBody, /&lt;script&gt;alert\(9\)/);

  const empty = setupM();
  const res = await empty.get('/market?view=month&date=2026-12-14');
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /수집된 시장 데이터가 없습니다/);
  for (const url of ['/market?view=decade', '/market?date=abc']) assert.equal((await empty.get(url)).statusCode, 400, url);
  assert.equal((await empty.get('/market?company=nope')).statusCode, 200); // 업체 선택이 없어져 옛 주소의 company 값은 무시한다
});

test('시장 통계 화면: 연 단위 보기는 그 해 전체를 합치고 월별 추이를 최신순으로 보여 준다', async () => {
  const { get } = setupM(marketRows());
  const res = await get('/market?view=year&date=2026-11-15');
  assert.equal(res.statusCode, 200);
  const body = res.body;
  assert.match(body, /2026-01-01 ~ 2026-12-31/);
  assert.match(body, /href="\/market\?view=year&amp;date=2026-11-15"[^>]*>년/);
  assert.match(body, /15\.0억원/); // 10월 2억 + 11월 4억 + 12월 9억 (확인 대상 제품만)
  assert.match(body, /80\.0%/); // 스패로우 12억 / 15억
  assert.doesNotMatch(body, /직전 대비/);
  assert.match(body, /2026년 월별 추이/);
  const section = body.slice(body.indexOf('월별 추이'));
  assert.ok(section.indexOf('2026-12') < section.indexOf('2026-11') && section.indexOf('2026-11') < section.indexOf('2026-01'));
  assert.doesNotMatch(section, /2025-/); // 그 해의 달만
  // 연 단위가 없는 다른 화면으로 가는 상단 탭은 월 보기로 바꿔 싣는다(연 단위를 받지 않는 화면이라 400이 나지 않게).
  assert.match(body, /href="\/deliveries\?view=month&amp;date=2026-11-15"[^>]*>납품요구/);
  assert.match(body, /href="\/bids\?view=month&amp;date=2026-11-15"[^>]*>입찰공고/);
  assert.equal((await get('/deliveries?view=month&date=2026-11-15')).statusCode, 200);
  // 이전 · 다음은 한 해씩
  assert.match(body, /href="\/market\?view=year&amp;date=2025-01-01"/);
  assert.match(body, /href="\/market\?view=year&amp;date=2027-01-01"/);
});

test('시장 통계 화면: 연 단위 월별 추이는 오늘이 속한 달까지만, 과거 해는 12개월 전부, 미래 해는 빈 안내다', async () => {
  const build = (todayIso: string) => {
    const db = openDb(':memory:');
    migrate(db);
    upsertMarket(db, [mRow({ dlvrReqNo: 'A', receivedDate: '2025-03-05' }), mRow({ dlvrReqNo: 'B', receivedDate: '2026-03-05' })], '2026-12-14T00:00:00Z');
    const app = buildServer({ db, companies: [{ id: 'sparrow', label: '스패로우', productIds: ['P1'] }], today: () => todayIso });
    return (url: string) => app.inject({ method: 'GET', url });
  };
  const months = (body: string) => [...body.slice(body.indexOf('월별 추이')).matchAll(/<td>(\d{4}-\d{2})/g)].map((m) => m[1]);
  // 오늘이 2026-06-15이면 2026년은 6월까지만, 최신 달부터
  const midYear = (await build('2026-06-15')('/market?view=year&date=2026-03-01')).body;
  assert.deepEqual(months(midYear), ['2026-06', '2026-05', '2026-04', '2026-03', '2026-02', '2026-01']);
  // 지난 해는 12개월 전부(최신 달부터)
  const past = (await build('2026-06-15')('/market?view=year&date=2025-06-15')).body;
  assert.deepEqual(months(past), ['2025-12', '2025-11', '2025-10', '2025-09', '2025-08', '2025-07', '2025-06', '2025-05', '2025-04', '2025-03', '2025-02', '2025-01']);
  // 미래 해: 200이고 데이터 없음 안내, 월 목록이 비어 있다
  const future = await build('2026-06-15')('/market?view=year&date=2027-01-01');
  assert.equal(future.statusCode, 200);
  assert.match(future.body, /수집된 시장 데이터가 없습니다/);
});

test('시장 통계 화면: 끝난 해도 직전 해 대비는 없고, 다른 화면은 연 단위를 받지 않는다', async () => {
  const { get } = setupM([
    mRow({ dlvrReqNo: 'Y24', receivedDate: '2024-05-10', amount: 100_000_000 }),
    mRow({ dlvrReqNo: 'Y25', receivedDate: '2025-05-10', amount: 300_000_000 }),
  ]);
  const body = (await get('/market?view=year&date=2025-06-15')).body;
  assert.match(body, /3\.0억원/);
  assert.doesNotMatch(body, /직전 대비|[▲▼]/); // 2024년(1억)과 비교하지 않는다
  assert.equal((await get('/deliveries?view=year')).statusCode, 400);
  assert.equal((await get('/bids?view=year')).statusCode, 400);
});

test('시장 통계 화면: 다른 화면의 탭에 시장 통계 링크가 있고 엑셀 링크는 없다', async () => {
  const { get } = setupM();
  const other = (await get('/deliveries?view=month&date=2026-06-15')).body;
  assert.match(other, /href="\/market\?view=month&amp;date=2026-06-15"[^>]*>시장 통계/);
  assert.doesNotMatch((await get('/market')).body, /export\.xlsx/);
});

// ---- 엑셀 내보내기 ----
function setupX() {
  const db = openDb(':memory:');
  migrate(db);
  upsertDeliveries(db, [
    dRow({ dlvrReqNo: 'D1', receivedDate: '2026-06-08', demanderName: '6월 기관' }),
    dRow({ dlvrReqNo: 'D2', receivedDate: '2026-05-31', demanderName: '5월 기관' }),
    dRow({ dlvrReqNo: 'D3', receivedDate: '2026-06-09', companyId: 'sparrow', companyName: '주식회사 스패로우', demanderName: '스패로우 기관' }),
  ], '2026-10-29T00:00:00Z');
  const app = buildServer({ db, companies, today: () => '2026-06-15' });
  return { get: (url: string) => app.inject({ method: 'GET', url }) };
}

async function load(res: { rawPayload: Buffer }): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.rawPayload as unknown as ArrayBuffer);
  return wb;
}

test('엑셀: 고른 날짜가 속한 달 전체를 납품요구 시트 하나로 내려받는다 (일/주 보기여도 그 달 전체)', async () => {
  const { get } = setupX();
  const res = await get('/export.xlsx?view=day&date=2026-06-15');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.match(res.headers['content-disposition'] as string, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
  assert.match(res.headers['content-disposition'] as string, new RegExp(encodeURIComponent('경쟁사_실적_2026-06.xlsx')));
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['cache-control'], 'no-store');
  const wb = await load(res);
  const names = (ws: ExcelJS.Worksheet) => ws.getColumn(3).values.slice(2);
  assert.deepEqual(names(wb.getWorksheet('납품요구')!).sort(), ['6월 기관', '스패로우 기관']);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['납품요구']); // 계약 시트는 없다
});

test('엑셀: 업체를 고르면 그 업체만, 파일명에 업체 이름이 붙는다', async () => {
  const { get } = setupX();
  const res = await get('/export.xlsx?date=2026-06-15&company=sparrow');
  assert.match(res.headers['content-disposition'] as string, new RegExp(encodeURIComponent('경쟁사_실적_2026-06_스패로우.xlsx')));
  const wb = await load(res);
  assert.deepEqual(wb.getWorksheet('납품요구')!.getColumn(3).values.slice(2), ['스패로우 기관']);
});

test('엑셀: 잘못된 조건은 400, db가 없으면 경로가 없다', async () => {
  const { get } = setupX();
  for (const url of ['/export.xlsx?date=abc', '/export.xlsx?date=2026-02-30', '/export.xlsx?company=nope', '/export.xlsx?view=year']) {
    assert.equal((await get(url)).statusCode, 400, url);
  }
  assert.equal((await buildServer().inject({ method: 'GET', url: '/export.xlsx' })).statusCode, 404);
});

test('납품요구 화면에 엑셀 내보내기 링크가 있고 화면 조건(날짜 · 업체)을 그대로 싣는다', async () => {
  const { get } = setupX();
  const deliveries = (await get('/deliveries?view=day&date=2026-06-15&company=sparrow')).body;
  assert.match(deliveries, /href="\/export\.xlsx\?date=2026-06-15&amp;company=sparrow"[^>]*>엑셀 내보내기/);
});

test('엑셀: 업체 이름의 따옴표 · 괄호 · 개행이 있어도 헤더가 깨지지 않는다 (RFC 5987 인코딩)', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const app = buildServer({ db, companies: [{ id: 'x', label: "a'b(c)*\r\nd" }], today: () => '2026-06-15' });
  const res = await app.inject({ method: 'GET', url: '/export.xlsx?date=2026-06-15&company=x' });
  const header = res.headers['content-disposition'] as string;
  assert.equal(res.statusCode, 200);
  assert.ok(!/[\r\n]/.test(header));
  const star = header.split("filename*=UTF-8''")[1]!;
  assert.ok(!/['()*]/.test(star), star);
  assert.equal(decodeURIComponent(star), "경쟁사_실적_2026-06_a'b(c)___d.xlsx");
});

// ---- 입찰공고 화면 ----
const bRow = (over: Partial<BidRow> = {}): BidRow => ({
  bidNtceNo: 'R26BK01000001', bidNtceOrd: '000', title: '소스코드 보안약점 진단 용역', status: '일반공고', workKind: '용역',
  noticeDate: '2026-10-27', noticeTime: '09:30', demanderName: '한국정보보호진흥원', demanderCode: '1234567', noticeOrgName: '한국정보보호진흥원',
  noticeOrgCode: '1234567', estimatedPrice: 90_000_000, budgetAmount: 99_000_000, bidBegin: '2026-10-27 09:30', regClose: '2026-11-03 17:00',
  bidClose: '2026-11-05 10:00', opening: '2026-11-05 11:00', url: 'https://www.g2b.go.kr/x?bidno=R26BK01000001', contractMethod: '제한경쟁',
  keywords: ['소스코드', '보안약점'], ...over,
});

function setupB(rows: BidRow[] = []) {
  const db = openDb(':memory:');
  migrate(db);
  upsertBids(db, rows, '2026-10-29T00:00:00Z');
  const app = buildServer({ db, companies, today: () => '2026-10-29', keywords: ['소스코드', '보안약점', '솔루션'] });
  return { db, app, get: (url: string) => app.inject({ method: 'GET', url }) };
}

test('입찰공고 화면: 공고명 · 수요처 · 추정가격 · 입찰일 · 등록마감 · 투찰마감 · 개찰 · 공고 링크를 보여 준다', async () => {
  const { get } = setupB([bRow(), bRow({ bidNtceNo: 'OLD', noticeDate: '2026-09-30', title: '지난달 공고' })]);
  const res = await get('/bids');
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'] as string, /text\/html/);
  const body = res.body;
  assert.match(body, /소스코드 보안약점 진단 용역/);
  assert.match(body, /한국정보보호진흥원/);
  assert.match(body, /90,000,000/);
  assert.match(body, /배정예산 99,000,000/);
  assert.match(body, /2026-10-27 09:30/);
  assert.match(body, /2026-11-03 17:00/);
  assert.match(body, /2026-11-05 10:00/);
  assert.match(body, /href="https:\/\/www\.g2b\.go\.kr\/x\?bidno=R26BK01000001" target="_blank" rel="noopener noreferrer">공고 보기/);
  assert.match(body, /2026-10-01 ~ 2026-10-31/);
  assert.doesNotMatch(body, /지난달 공고/);
});

test('입찰공고 화면: 수요기관 · 키워드 · 일/주 기간으로 거르고 요약을 보여 준다', async () => {
  const { get } = setupB([
    bRow({ bidNtceNo: 'A', noticeDate: '2026-10-29', demanderName: '가 기관', title: '가 공고', keywords: ['솔루션'] }),
    bRow({ bidNtceNo: 'B', noticeDate: '2026-10-27', demanderName: '나 기관', title: '나 공고', keywords: ['소스코드'] }),
    bRow({ bidNtceNo: 'C', noticeDate: '2026-10-05', demanderName: '가 기관', title: '다 공고', keywords: ['소스코드'] }),
  ]);
  const month = (await get('/bids?view=month&date=2026-10-29')).body;
  assert.match(month, /3건 · 수요기관 2곳/);
  const day = (await get('/bids?view=day&date=2026-10-29')).body;
  assert.match(day, /가 공고/);
  assert.doesNotMatch(day, /나 공고/);
  const week = (await get('/bids?view=week&date=2026-10-29')).body;
  assert.match(week, /가 공고/);
  assert.match(week, /나 공고/);
  assert.doesNotMatch(week, /다 공고/);
  const org = (await get('/bids?date=2026-10-29&demander=' + encodeURIComponent('가 기관'))).body;
  assert.match(org, /가 공고/);
  assert.match(org, /다 공고/);
  assert.doesNotMatch(org, /나 공고/);
  const kw = (await get('/bids?date=2026-10-29&keyword=' + encodeURIComponent('솔루션'))).body;
  assert.match(kw, /가 공고/);
  assert.doesNotMatch(kw, /나 공고/);
  // 수요기관 선택지는 그 기간에 나온 기관, 키워드 선택지는 설정의 키워드다.
  assert.match(month, /<option value="나 기관">/);
  assert.match(month, /<button type="submit">조회<\/button>/); // 입찰공고 화면도 조회 단추가 있다
  assert.match(month, /<option value="솔루션">/);
});

test('입찰공고 화면: 상태 · 업무구분 · 키워드 표시, 링크는 http(s)만 링크로 만든다', async () => {
  const { get } = setupB([
    bRow({ bidNtceNo: 'S', status: '정정공고', bidNtceOrd: '001' }),
    bRow({ bidNtceNo: 'T', status: '취소공고' }),
    bRow({ bidNtceNo: 'J', url: 'javascript:alert(1)' }),
    bRow({ bidNtceNo: 'N', url: '', estimatedPrice: null, budgetAmount: null, regClose: '' }),
  ]);
  const body = (await get('/bids')).body;
  assert.match(body, /정정공고/);
  assert.match(body, /취소공고/);
  assert.match(body, /차수 001/);
  assert.match(body, /용역/);
  assert.match(body, /소스코드/);
  assert.doesNotMatch(body, /href="javascript:/);
  assert.doesNotMatch(body, /javascript:alert/);
});

test('입찰공고 화면: 데이터의 HTML은 이스케이프되고, 빈 상태 · 수집 상태 · 잘못된 조건 처리', async () => {
  const xss = setupB([bRow({ title: '<script>alert(1)</script>', demanderName: '<img src=x onerror=alert(2)>' })]);
  const body = (await xss.get('/bids')).body;
  assert.doesNotMatch(body, /<script>alert\(1\)/);
  assert.doesNotMatch(body, /<img src=x/);
  assert.match(body, /&lt;script&gt;/);

  const { db, get } = setupB();
  assert.match((await get('/bids')).body, /해당 기간에 수집된 입찰공고가 없습니다/);
  assert.match((await get('/admin')).body, /입찰공고 수집 기록이 없습니다/);
  const r = startRun(db, '2026-10-28', '2026-10-28', '2026-10-29T00:00:00Z', 'bid_daily');
  finishRun(db, r, { status: 'success', fetched: 1906, matched: 7, calls: 4, error: null }, '2026-10-29T00:01:00Z');
  const status = (await get('/admin')).body;
  assert.match(status, /입찰공고 매일/);
  assert.match(status, /수신 1906건 · 키워드 적중 7건 저장/);
  for (const url of ['/bids?view=year', '/bids?date=abc', '/bids?keyword=nope', '/bids?demander=' + 'x'.repeat(201)]) assert.equal((await get(url)).statusCode, 400, url);
});

test('납품요구 · 입찰공고 화면은 서로 이동하는 링크를 갖고(계약 탭은 없다), 입찰공고 화면에는 엑셀 링크가 없다', async () => {
  const { get } = setupB();
  for (const url of ['/deliveries', '/bids']) {
    const body = (await get(url)).body;
    assert.match(body, /href="\/bids\?view=month&amp;date=2026-10-29"[^>]*>입찰공고/);
    assert.match(body, /href="\/deliveries\?view=month&amp;date=2026-10-29"[^>]*>납품요구/);
    assert.match(body, /href="\/admin"[^>]*>관리/);
    assert.doesNotMatch(body, />계약</);
  }
  assert.doesNotMatch((await get('/bids')).body, /export\.xlsx/);
});

test('입찰공고 화면: 고른 수요기관이 그 기간에 없어도 선택 상자에 남는다 (기간 이동 후 조건이 조용히 바뀌지 않게)', async () => {
  const { get } = setupB([bRow({ demanderName: '가 기관' })]);
  const body = (await get('/bids?date=2026-12-01&demander=' + encodeURIComponent('가 기관'))).body;
  assert.match(body, /<option value="가 기관" selected>/);
  assert.match(body, /0건/);
});

// ---- 관리 화면 ----
test('관리 화면: 납품요구 · 입찰공고 · 낙찰정보 수집 상태를 묶음별로 보여 주고, 접근 제한 없이 링크로 들어간다', async () => {
  const { db, get } = setupB();
  const res = await get('/admin');
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'] as string, /text\/html/);
  for (const title of ['납품요구 수집', '입찰공고 수집', '낙찰정보 수집']) assert.match(res.body, new RegExp(title), title);
  assert.equal((res.body.match(/수집 기록이 없습니다/g) ?? []).length, 3);
  const a = startRun(db, '2026-10-28', '2026-10-28', '2026-10-29T00:00:00Z', 'award_daily');
  finishRun(db, a, { status: 'success', fetched: 45484, matched: 5, calls: 46, error: null, note: '쪽 이동 확인: 2번 받음, 고유 45484행' }, '2026-10-29T00:03:00Z');
  const after = (await get('/admin')).body;
  assert.match(after, /낙찰정보 매일/);
  assert.match(after, /수신 45484행 · 키워드 적중 공고 5건 저장/);
  assert.match(after, /쪽 이동 확인/);
  assert.equal((after.match(/수집 기록이 없습니다/g) ?? []).length, 2);
  assert.doesNotMatch(after, />계약</);
});

// ---- 낙찰정보 (입찰공고 화면의 두 번째 목록) ----
const aRow = (over: Partial<AwardRow> = {}): AwardRow => ({
  bidNtceNo: 'R26BK01000001', bidNtceOrd: '000', title: '소스코드 보안약점 진단 용역', workKind: '용역', demanderName: '한국정보보호진흥원', demanderCode: '1234567',
  estimatedPrice: 90_000_000, reservePrice: 88_000_000, baseAmount: 89_000_000, opening: '2026-10-27 11:00', result: '개찰완료', bidderCount: 3,
  winnerName: '주식회사 낙찰', winnerAmount: 80_000_000, winnerRate: 89.9, winnerDate: '2026-10-28', keywords: ['소스코드'], ...over,
});

test('입찰공고 화면: 낙찰정보 목록에 공고명 · 수요처 · 기초금액 · 낙찰처 · 낙찰금액 · 공고 링크를 보여 준다', async () => {
  const { db, get } = setupB([bRow()]);
  upsertAwards(db, [aRow(), aRow({ bidNtceNo: 'OLD', opening: '2026-09-30 11:00', title: '지난달 낙찰' })], '2026-10-29T00:00:00Z');
  const body = (await get('/bids')).body;
  assert.match(body, /<h2>낙찰정보<\/h2>/);
  assert.match(body, /주식회사 낙찰/);
  assert.match(body, /89,000,000/);
  assert.match(body, /80,000,000/);
  assert.match(body, /낙찰률 89\.9%/);
  assert.match(body, /2026-10-27 11:00/);
  assert.match(body, /href="https:\/\/www\.g2b\.go\.kr\/x\?bidno=R26BK01000001"/);
  assert.doesNotMatch(body, /지난달 낙찰/);
});

test('입찰공고 화면: 입찰공고 목록과 낙찰정보 목록은 각각 20개씩 쪽으로 나뉜다(쪽 번호는 서로 독립)', async () => {
  const pad = (i: number): string => String(i).padStart(3, '0');
  const { db, get } = setupB(Array.from({ length: 25 }, (_, i) => bRow({ bidNtceNo: `B${pad(i)}`, title: `공고-${pad(i)}`, demanderName: `기관${pad(i)}` })));
  upsertAwards(db, Array.from({ length: 25 }, (_, i) => aRow({ bidNtceNo: `W${pad(i)}`, title: `낙찰-${pad(i)}`, opening: '2026-10-27 11:00' })), '2026-10-29T00:00:00Z');
  const count = (b: string, re: RegExp): number => (b.match(re) ?? []).length;
  const bids = (b: string): number => count(b.slice(b.indexOf('<h2>입찰공고</h2>'), b.indexOf('<h2>낙찰정보</h2>')), /공고-\d{3}/g);
  const awards = (b: string): number => count(b.slice(b.indexOf('<h2>낙찰정보</h2>')), /낙찰-\d{3}/g);
  const base = '/bids?view=month&date=2026-10-29';
  const p1 = (await get(base)).body;
  assert.deepEqual([bids(p1), awards(p1)], [20, 20]);
  assert.match(p1, /25건 중 1–20/);
  assert.match(p1, /<a rel="next" href="\/bids\?view=month&amp;date=2026-10-29&amp;page=2">다음 →<\/a>/); // 입찰공고 목록
  assert.match(p1, /<a rel="next" href="\/bids\?view=month&amp;date=2026-10-29&amp;apage=2">다음 →<\/a>/); // 낙찰정보 목록
  assert.match(p1, /신규 입찰공고 건수/); // 대시보드는 쪽과 상관없이 그대로
  // 입찰공고만 2쪽: 낙찰정보는 1쪽 그대로이고, 낙찰정보 쪽 링크는 입찰공고 쪽 번호를 유지한다
  const p2 = (await get(`${base}&page=2`)).body;
  assert.deepEqual([bids(p2), awards(p2)], [5, 20]);
  assert.match(p2, /href="\/bids\?view=month&amp;date=2026-10-29&amp;page=2&amp;apage=2">다음 →/);
  // 낙찰정보만 2쪽
  const a2 = (await get(`${base}&apage=2`)).body;
  assert.deepEqual([bids(a2), awards(a2)], [20, 5]);
  assert.match(a2, /href="\/bids\?view=month&amp;date=2026-10-29&amp;page=2&amp;apage=2">다음 →/); // 입찰공고 다음 쪽 링크는 낙찰정보 2쪽을 유지
  // 수요기관 · 키워드 조건은 쪽 링크에 남는다
  const kw = (await get(`${base}&keyword=${encodeURIComponent('소스코드')}`)).body;
  assert.match(kw, /href="\/bids\?view=month&amp;date=2026-10-29&amp;keyword=%EC%86%8C%EC%8A%A4%EC%BD%94%EB%93%9C&amp;page=2">다음 →/);
  // 이상한 쪽 번호
  assert.deepEqual([bids((await get(`${base}&page=99&apage=zzz`)).body), awards((await get(`${base}&page=99&apage=zzz`)).body)], [5, 20]);
});

test('입찰공고 화면: 낙찰자 미확정 · 유찰 · 공고 없는 단독 낙찰을 구분해서 보여 준다', async () => {
  const { db, get } = setupB([bRow()]);
  upsertAwards(db, [
    aRow({ bidNtceNo: 'P', winnerName: '', winnerAmount: null, winnerRate: null, winnerDate: '' }),
    aRow({ bidNtceNo: 'F', result: '유찰', winnerName: '', winnerAmount: null, winnerRate: null, winnerDate: '' }),
    aRow({ bidNtceNo: 'ALONE' }),
  ], '2026-10-29T00:00:00Z');
  const body = (await get('/bids')).body;
  assert.match(body, /낙찰자 미확정/);
  assert.match(body, /유찰/);
  assert.match(body, /공고 미수집\(단독\)/);
});

test('입찰공고 화면: 수요기관 · 키워드 조건이 낙찰정보에도 적용되고 요약에 낙찰 건수가 들어간다', async () => {
  const { db, get } = setupB([bRow({ demanderName: '가 기관' })]);
  upsertAwards(db, [
    aRow({ bidNtceNo: 'A', title: '가 낙찰', demanderName: '가 기관', keywords: ['솔루션'] }),
    aRow({ bidNtceNo: 'B', title: '나 낙찰', demanderName: '나 기관', keywords: ['소스코드'] }),
  ], '2026-10-29T00:00:00Z');
  const all = (await get('/bids')).body;
  assert.match(all, /1건 · 수요기관 1곳 · 낙찰 2건/);
  const org = (await get('/bids?demander=' + encodeURIComponent('가 기관'))).body;
  assert.match(org, /가 낙찰/);
  assert.doesNotMatch(org, /나 낙찰/);
  const kw = (await get('/bids?keyword=' + encodeURIComponent('소스코드'))).body;
  assert.match(kw, /나 낙찰/);
  assert.doesNotMatch(kw, /가 낙찰/);
  assert.match(all, /<option value="나 기관">/);
});

test('입찰공고 화면: 낙찰정보의 HTML도 이스케이프되고, 낙찰 목록이 비면 빈 상태 문구를 보여 준다', async () => {
  const { db, get } = setupB([bRow()]);
  assert.match((await get('/bids')).body, /해당 기간에 수집된 낙찰정보가 없습니다/);
  upsertAwards(db, [aRow({ title: '<script>alert(1)</script>', winnerName: '<img src=x onerror=alert(2)>' })], '2026-10-29T00:00:00Z');
  const body = (await get('/bids')).body;
  assert.doesNotMatch(body, /<script>alert\(1\)/);
  assert.doesNotMatch(body, /<img src=x/);
});

// ---- 입찰 · 낙찰 대시보드 ----
function setupDash() {
  const { db, get } = setupB([
    bRow({ bidNtceNo: 'A', noticeDate: '2026-10-29', demanderName: '가 기관', keywords: ['솔루션'] }),
    bRow({ bidNtceNo: 'B', noticeDate: '2026-10-29', demanderName: '가 기관', keywords: ['솔루션', '소스코드'] }),
    bRow({ bidNtceNo: 'C', noticeDate: '2026-10-27', demanderName: '나 기관', keywords: ['소스코드'] }),
    bRow({ bidNtceNo: 'D', noticeDate: '2026-10-05', demanderName: '나 기관', keywords: ['보안약점'] }),
    bRow({ bidNtceNo: 'E', noticeDate: '2026-09-30', demanderName: '다 기관', keywords: ['솔루션'] }),
  ]);
  upsertAwards(db, [
    aRow({ bidNtceNo: 'X', opening: '2026-10-29 11:00', demanderName: '가 기관', keywords: ['솔루션'] }),
    aRow({ bidNtceNo: 'Y', opening: '2026-10-05 11:00', demanderName: '나 기관', keywords: ['소스코드'] }),
  ], '2026-10-29T00:00:00Z');
  return { get };
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('대시보드: 신규 입찰공고 · 낙찰 건수를 고른 날짜 기준 일 · 주 · 월로 보여 준다', async () => {
  const { get } = setupDash();
  const body = (await get('/bids?view=day&date=2026-10-29')).body;
  // 입찰공고: 일 2(A,B) · 주 3(A,B,C) · 월 4(+D)
  assert.match(body, /<h2>신규 입찰공고 건수<\/h2><div class="kpi"><div class="kpi-cell on"><div class="kpi-n">2<\/div>[^]*?<div class="kpi-n">3<\/div>[^]*?<div class="kpi-n">4<\/div>/);
  // 낙찰: 일 1(X) · 주 1 · 월 2(+Y)
  assert.match(body, /<h2>신규 낙찰 건수<\/h2><div class="kpi"><div class="kpi-cell on"><div class="kpi-n">1<\/div>[^]*?<div class="kpi-n">1<\/div>[^]*?<div class="kpi-n">2<\/div>/);
  // 보기 단위에 맞는 칸이 강조된다
  const month = (await get('/bids?view=month&date=2026-10-29')).body;
  assert.match(month, /<div class="kpi-cell on"><div class="kpi-n">4<\/div><div class="muted">월<\/div>/);
});

test('대시보드: "수요기관별 현황" 카드는 없다 (사람 결정, 2026-12-15) — 건수 카드와 키워드별 카드는 그대로', async () => {
  const { get } = setupDash();
  const body = (await get('/bids?view=month&date=2026-10-29')).body;
  assert.doesNotMatch(body, /수요기관별 현황/);
  assert.match(body, /<h2>신규 입찰공고 건수<\/h2>/);
  assert.match(body, /<h2>공고 키워드별 발생 건수/);
  assert.match(body, /<h2>공고 키워드별 사업 추세/);
});

test('대시보드: 키워드별 발생 건수와 추세 표 (필터 키워드만)', async () => {
  const { get } = setupDash();
  const body = (await get('/bids?view=month&date=2026-10-29')).body;
  const counts = text(body.slice(body.indexOf('공고 키워드별 발생 건수'), body.indexOf('공고 키워드별 사업 추세')));
  // 10월 입찰공고: 솔루션 2(A,B) · 소스코드 2(B,C) · 보안약점 1(D) / 낙찰: 솔루션 1 · 소스코드 1
  assert.match(counts, /솔루션 2 1/);
  assert.match(counts, /소스코드 2 1/);
  assert.match(counts, /보안약점 1 0/);
  // 추세(월 6개): 마지막 두 칸은 9월, 10월. 솔루션: 9월 1(E) → 10월 2
  const trend = body.slice(body.indexOf('공고 키워드별 사업 추세'));
  assert.match(trend, /<th class="num">2026-09<\/th><th class="num">2026-10<div class="muted">진행 중<\/div><\/th><th class="num">합계<\/th>/);
  // 마지막 칸(10월)은 진행 중이라 완결된 두 기간(8월 · 9월)을 비교하는데 8월은 수집 전이라 비교하지 않는다.
  assert.match(text(trend), /솔루션 [^]*? 1 2 3 -/);
  assert.match(trend, /진행 중/);
  assert.match(trend, /style="background:color-mix\(in srgb, var\(--accent\) /);
  assert.doesNotMatch(trend, /AI|개인정보/);
});

test('대시보드: 수요기관 · 키워드 조건이 대시보드 전체에 적용된다', async () => {
  const { get } = setupDash();
  const org = (await get('/bids?view=month&date=2026-10-29&demander=' + encodeURIComponent('가 기관'))).body;
  assert.match(org, /<h2>신규 입찰공고 건수<\/h2><div class="kpi"><div class="kpi-cell"><div class="kpi-n">2<\/div>/);
  // 수요기관 조건은 키워드별 건수에도 적용된다: 가 기관(A: 솔루션, B: 솔루션 · 소스코드)만 남아 보안약점(D, 나 기관)은 사라진다.
  const orgCounts = text(org.slice(org.indexOf('공고 키워드별 발생 건수'), org.indexOf('공고 키워드별 사업 추세')));
  assert.match(orgCounts, /솔루션 2 /);
  assert.doesNotMatch(orgCounts, /보안약점/);
  const kw = (await get('/bids?view=month&date=2026-10-29&keyword=' + encodeURIComponent('보안약점'))).body;
  assert.match(kw, /<h2>신규 입찰공고 건수<\/h2><div class="kpi">[^]*?<div class="kpi-n">1<\/div><div class="muted">월/);
  const trend = text(kw.slice(kw.indexOf('공고 키워드별 사업 추세')));
  assert.match(trend, /보안약점/);
  assert.doesNotMatch(trend, /솔루션/);
});

test('대시보드: 일 보기는 14일, 주 보기는 8주 추세, 데이터가 없으면 안내 문구', async () => {
  const { get } = setupDash();
  const day = (await get('/bids?view=day&date=2026-10-29')).body;
  assert.equal((day.slice(day.indexOf('공고 키워드별 사업 추세')).match(/<th class="num">\d\d-\d\d(?:<div class="muted">진행 중<\/div>)?<\/th>/g) ?? []).length, 14);
  const week = (await get('/bids?view=week&date=2026-10-29')).body;
  assert.equal((week.slice(week.indexOf('공고 키워드별 사업 추세')).match(/<th class="num">\d\d-\d\d~(?:<div class="muted">진행 중<\/div>)?<\/th>/g) ?? []).length, 8);
  const empty = setupB();
  const body = (await empty.get('/bids')).body;
  assert.match(body, /선택 기간에 키워드에 걸린 공고가 없습니다/);
  assert.match(body, /추세를 그릴 수 없습니다/);
});

test('대시보드: 수요기관 이름 등은 이스케이프된다', async () => {
  const { get } = setupB([bRow({ demanderName: '<script>alert(1)</script>', keywords: ['솔루션'] })]);
  const body = (await get('/bids')).body;
  assert.doesNotMatch(body, /<script>alert\(1\)/);
});

test('대시보드: 수집이 시작되기 전 기간이 추세 표에 있으면 "수집 전" 안내를 보여 준다', async () => {
  const { get } = setupDash();
  // 월 보기는 6개월(2026-05~10)을 보고 첫 수집일은 2026-09-30 → 안내가 나온다
  const month = (await get('/bids?view=month&date=2026-10-29')).body;
  assert.match(month, /입찰공고 수집은 2026-09-30부터 쌓였습니다/);
  assert.match(month, /수집 전/);
  // 일 보기는 14일(10-16~10-29)이 모두 수집 이후 → 안내 없음
  const day = (await get('/bids?view=day&date=2026-10-29')).body;
  assert.doesNotMatch(day, /입찰공고 수집은/);
});

test('대시보드: 직전 대비는 완결된 마지막 두 기간을 비교하고, 진행 중인 마지막 칸은 표시한다', async () => {
  const { get } = setupB([
    bRow({ bidNtceNo: 'A', noticeDate: '2026-10-26', keywords: ['솔루션'] }),
    bRow({ bidNtceNo: 'B', noticeDate: '2026-10-27', keywords: ['솔루션'] }),
    bRow({ bidNtceNo: 'C', noticeDate: '2026-10-27', keywords: ['솔루션'] }),
  ]);
  // 오늘 2026-10-29: 일 보기 마지막 칸(10-29)은 진행 중 → 10-28(0)과 10-27(2) 비교 = ▼ 2
  const open = (await get('/bids?view=day&date=2026-10-29')).body;
  assert.match(open, /진행 중/);
  assert.match(text(open.slice(open.indexOf('공고 키워드별 사업 추세'))), /솔루션 [^]*? ▼ 2/);
  // 10-27로 고르면 마지막 칸이 완결(10-27 = 2건, 10-26 = 1건) → ▲ 1
  const done = (await get('/bids?view=day&date=2026-10-27')).body;
  assert.doesNotMatch(done, /<span class="muted">진행 중<\/span>/);
  assert.match(text(done.slice(done.indexOf('공고 키워드별 사업 추세'))), /솔루션 [^]*? ▲ 1/);
  assert.match(done, /진행 중인 기간은 제외/);
});

test('대시보드: 키워드를 고르면 키워드별 건수와 추세도 그 키워드 한 줄로 제한된다 (다른 키워드가 든 공고여도)', async () => {
  const { get } = setupDash();
  const body = (await get('/bids?view=month&date=2026-10-29&keyword=' + encodeURIComponent('솔루션'))).body;
  // 공고 B는 솔루션 · 소스코드 둘 다 가졌지만 소스코드 줄은 나오지 않는다
  const counts = text(body.slice(body.indexOf('공고 키워드별 발생 건수'), body.indexOf('공고 키워드별 사업 추세')));
  assert.match(counts, /솔루션 2 1/);
  assert.doesNotMatch(counts, /소스코드/);
  const trendCard = body.slice(body.indexOf('공고 키워드별 사업 추세'), body.indexOf('건수는 (공고번호, 차수) 행 기준'));
  assert.match(text(trendCard), /솔루션/);
  assert.doesNotMatch(text(trendCard), /소스코드/);
});

test('대시보드: 건수 기준(차수 행) · 키워드 중복 계산 안내와 낙찰정보 수집 시작일 안내', async () => {
  const { get } = setupDash();
  const body = (await get('/bids?view=month&date=2026-10-29')).body;
  assert.match(body, /건수는 \(공고번호, 차수\) 행 기준/);
  assert.match(body, /여러 키워드에 걸리면 각각 세므로/);
  assert.match(body, /낙찰정보 수집은 2026-10-05부터/);
  const none = (await setupB().get('/bids')).body;
  assert.match(none, /낙찰정보 수집 기록이 없습니다/);
});

// ---- 제품군(SAST · DAST · SCA) 탭 (WO-20261214-24) ----
const SPARROW_IDS = ['26181128', '26181129', '26181130', '26181132', '26181133', '26181134', '26181135', '26181140'];
const groupCompanies = [{ id: 'sparrow', label: '스패로우', productIds: SPARROW_IDS }, { id: 'ssr', label: '에스에스알', productIds: ['25057573', '25613507'] }];

const sRow = (productId: string, amount: number, over: Partial<DeliveryRow> = {}): DeliveryRow =>
  dRow({ companyId: 'sparrow', companyName: '(주)스패로우', receivedDate: '2026-12-05', demanderCode: 'A', demanderName: 'A기관', productId, productName: `제품${productId}`, prdctSno: productId, qty: 1, unitPrice: amount, amount, ...over });

// 건 A: 플랫폼 + 사용자 계정 + SAST + DAST / 건 B: DAST만 / 건 C: 통합 분석권한 2개(수량 2, 8,800만원)
const groupDeliveryRows = (): DeliveryRow[] => [
  sRow('26181128', 16_500_000), sRow('26181140', 13_200_000), sRow('26181130', 5_500_000), sRow('26181132', 17_600_000),
  sRow('26181132', 17_600_000, { dlvrReqNo: 'B', demanderCode: 'B', demanderName: 'B기관' }),
  sRow('26181128', 16_500_000, { dlvrReqNo: 'C', demanderCode: 'C', demanderName: 'C기관' }),
  sRow('26181134', 88_000_000, { dlvrReqNo: 'C', demanderCode: 'C', demanderName: 'C기관', prdctSno: '2', qty: 2, unitPrice: 44_000_000 }),
];

function setupG(rows: DeliveryRow[], market: MarketRow[] = []) {
  const db = openDb(':memory:');
  migrate(db);
  upsertDeliveries(db, rows, '2026-12-14T00:00:00Z');
  upsertMarket(db, market, '2026-12-14T00:00:00Z');
  const app = buildServer({ db, companies: groupCompanies, today: () => '2026-12-14' });
  return { app, get: (url: string) => app.inject({ method: 'GET', url }) };
}

test('제품군 탭: 납품요구 · 시장 통계 화면에만 있고 현재 탭이 표시되며 입찰공고 · 관리에는 없다', async () => {
  const { get } = setupG([]);
  for (const url of ['/deliveries?view=month&date=2026-12-05', '/market?view=month&date=2026-12-05']) {
    const body = (await get(url)).body;
    const nav = (body.match(/<nav class="groups row"[\s\S]*?<\/nav>/) as RegExpMatchArray | null)?.[0] ?? '';
    assert.match(nav, /aria-label="제품군"/, url);
    for (const label of ['AST도구통합', 'SAST', 'DAST', 'SCA']) assert.match(nav, new RegExp(`>${label}</a>`), `${url} ${label}`);
    assert.match(nav, /<a class="on" aria-current="page" href="[^"]*">AST도구통합<\/a>/, url); // group이 없으면 통합이 현재 탭
    assert.doesNotMatch(nav, /group=all/, url); // 통합 주소에는 group을 싣지 않는다
    assert.match(nav, /group=sast/, url);
  }
  for (const url of ['/bids', '/admin']) assert.doesNotMatch((await get(url)).body, /class="groups row"/, url);
  const sast = (await get('/deliveries?view=month&date=2026-12-05&group=sast')).body;
  assert.match(sast, /<a class="on" aria-current="page" href="[^"]*group=sast">SAST<\/a>/);
});

test('제품군 탭: 알 수 없는 group 값은 400 (배열로 겹쳐 와도)', async () => {
  const { get } = setupG([]);
  for (const bad of ['group=XAST', 'group=SAST', 'group=', 'group=sast&group=dast']) {
    assert.equal((await get(`/deliveries?view=month&date=2026-12-05&${bad}`)).statusCode, 400, bad);
    assert.equal((await get(`/market?view=month&date=2026-12-05&${bad}`)).statusCode, 400, bad);
  }
  assert.equal((await get('/deliveries?view=month&date=2026-12-05&group=all')).statusCode, 400); // all는 주소에 쓰지 않는다
});

test('납품요구 · 제품군 탭: SAST = 플랫폼 + 사용자 계정 + SAST 전용, DAST = 플랫폼 + 사용자 계정 + DAST 전용 (사진 규칙)', async () => {
  const { get } = setupG(groupDeliveryRows());
  const all = await get('/deliveries?view=month&date=2026-12-05');
  assert.match(all.body, /제품26181132/); // 통합 탭: 전부 그대로
  assert.match(all.body, /7행 · 납품요구 3건 · 수요기관 3곳/);

  const sast = (await get('/deliveries?view=month&date=2026-12-05&group=sast')).body;
  assert.match(sast, /제품26181128/);
  assert.match(sast, /제품26181140/);
  assert.match(sast, /제품26181130/);
  assert.doesNotMatch(sast, /제품26181132/); // DAST 전용 제품은 SAST 탭에 없다
  assert.doesNotMatch(sast, /B기관/); // DAST만 산 건은 SAST 탭에 없다
  assert.match(sast, /35,200,000/); // 건 A의 SAST 실적 = 16,500,000 + 13,200,000 + 5,500,000
  assert.match(sast, /납품요구 2건 · 수요기관 2곳 · 합계 /); // A, C

  const dast = (await get('/deliveries?view=month&date=2026-12-05&group=dast')).body;
  assert.match(dast, /제품26181132/);
  assert.doesNotMatch(dast, /제품26181130/);
  assert.match(dast, /47,300,000/); // 건 A의 DAST 실적 = 16,500,000 + 13,200,000 + 17,600,000
  assert.match(dast, /B기관/);

  // SCA 전용 제품이 없으니 SCA 실적은 통합 분석권한이 있는 건 C뿐이다
  const sca = (await get('/deliveries?view=month&date=2026-12-05&group=sca')).body;
  assert.doesNotMatch(sca, /A기관|B기관/);
  assert.match(sca, /C기관/);
});

test('납품요구 · 제품군 탭: 통합 분석권한은 배분 비율 칩과 배분 금액 · 배분 단가로 나온다 (SAST 20 · DAST 35 · SCA 45%)', async () => {
  const { get } = setupG(groupDeliveryRows());
  const dast = (await get('/deliveries?view=month&date=2026-12-05&group=dast')).body;
  assert.match(dast, /<span class="chip">통합 분석권한 35% 배분<\/span>/);
  assert.match(dast, /30,800,000/); // 8,800만원의 35%
  assert.match(dast, /15,400,000/); // 배분 단가 = 3,080만 ÷ 2
  assert.doesNotMatch(dast, /88,000,000|44,000,000/); // 원래 금액은 이 탭에 보이지 않는다
  const sca = (await get('/deliveries?view=month&date=2026-12-05&group=sca')).body;
  assert.match(sca, /통합 분석권한 45% 배분/);
  assert.match(sca, /39,600,000/);
  assert.doesNotMatch((await get('/deliveries?view=month&date=2026-12-05')).body, /통합 분석권한 \d+% 배분/); // 통합 탭에는 칩이 없다
});

test('제품군 탭: 제품군 선택은 기간 이동 · 단위 탭 · 화면 이동 · 조회 양식 · 쪽 링크에 따라간다', async () => {
  const { get } = setupG(Array.from({ length: 25 }, (_, i) => sRow('26181130', 100, { dlvrReqNo: `Q${i}`, demanderCode: `D${i}`, demanderName: `기관${i}` })));
  const body = (await get('/deliveries?view=month&date=2026-12-05&group=sast')).body;
  assert.match(body, /<a href="\/deliveries\?view=month&amp;date=2026-11-01&amp;group=sast">← 이전<\/a>/);
  assert.match(body, /href="\/deliveries\?view=week&amp;date=2026-12-05&amp;group=sast">주<\/a>/);
  assert.match(body, /href="\/market\?view=month&amp;date=2026-12-05&amp;group=sast">시장 통계<\/a>/);
  assert.match(body, /<input type="hidden" name="group" value="sast">/);
  assert.match(body, /<a rel="next" href="\/deliveries\?view=month&amp;date=2026-12-05&amp;group=sast&amp;page=2">다음 →<\/a>/);
  // 통합 탭에서는 아무것도 붙지 않는다
  const plain = (await get('/deliveries?view=month&date=2026-12-05')).body;
  assert.doesNotMatch(plain.replace(/<nav class="groups row"[\s\S]*?<\/nav>/, ''), /group=/); // 제품군 탭 자체의 링크만 group을 싣는다
  assert.doesNotMatch(plain, /name="group"/);
});

test('납품요구 · 제품군 탭: 엑셀 내보내기는 제품군과 상관없이 그대로다', async () => {
  const { get } = setupG(groupDeliveryRows());
  const body = (await get('/deliveries?view=month&date=2026-12-05&group=sast')).body;
  assert.match(body, /href="\/export\.xlsx\?date=2026-12-05"/);
});

const gMarketRow = (over: Partial<MarketRow>): MarketRow =>
  mRow({ receivedDate: '2026-12-05', demanderCode: 'A', demanderName: 'A기관', corpName: '판매사', ...over });

// 스패로우 건 하나(플랫폼 1,650만 + SAST 550만 + DAST 1,760만) + 에스에스알 CODE-RAY(SAST) 100만 + SCAN-RAY(DAST) 50만
const groupMarketRows = (): MarketRow[] => [
  gMarketRow({ dlvrReqNo: 'S1', prdctSno: '1', productId: '26181128', amount: 16_500_000 }),
  gMarketRow({ dlvrReqNo: 'S1', prdctSno: '2', productId: '26181130', amount: 5_500_000 }),
  gMarketRow({ dlvrReqNo: 'S1', prdctSno: '3', productId: '26181132', amount: 17_600_000 }),
  gMarketRow({ dlvrReqNo: 'X1', maker: '에스에스알', demanderCode: 'B', demanderName: 'B기관', productId: '25057573', amount: 1_000_000 }),
  gMarketRow({ dlvrReqNo: 'X2', maker: '에스에스알', demanderCode: 'C', demanderName: 'C기관', productId: '25613507', amount: 500_000 }),
];

test('시장 통계 · 제품군 탭: 시장 · 스패로우 · 점유율이 그 제품군 실적으로만 계산된다', async () => {
  const { get } = setupG([], groupMarketRows());
  const all = (await get('/market?view=month&date=2026-12-05')).body;
  assert.match(all, /<div class="stat-title">AST 도구 시장<\/div><div class="stat-value">4,110만원<\/div>/);

  const sast = (await get('/market?view=month&date=2026-12-05&group=sast')).body;
  // SAST: 스패로우 1,650만 + 550만 = 2,200만, 에스에스알 CODE-RAY 100만 → 시장 2,300만, 점유율 95.7%
  assert.match(sast, /<div class="stat-title">SAST 시장<\/div><div class="stat-value">2,300만원<\/div>/);
  assert.match(sast, /<div class="stat-title">스패로우<\/div><div class="stat-value">2,200만원<\/div>/);
  assert.match(sast, /<div class="stat-title">스패로우 시장 점유율<\/div><div class="stat-value">95\.7%<\/div><div class="stat-sub">SAST 시장 금액 기준<\/div>/);
  assert.doesNotMatch(sast, /AST 도구 시장/);

  const dast = (await get('/market?view=month&date=2026-12-05&group=dast')).body;
  // DAST: 스패로우 1,650만 + 1,760만 = 3,410만, 에스에스알 SCAN-RAY 50만 → 시장 3,460만
  assert.match(dast, /<div class="stat-title">DAST 시장<\/div><div class="stat-value">3,460만원<\/div>/);
  assert.match(dast, /<div class="stat-title">스패로우<\/div><div class="stat-value">3,410만원<\/div>/);

  // SCA에는 스패로우 전용 제품도 경쟁사 제품도 없다 → 안내
  const sca = (await get('/market?view=month&date=2026-12-05&group=sca')).body;
  assert.match(sca, /수집된 시장 데이터가 없습니다/);
});

test('시장 통계 · 제품군 탭: 월별 추이와 제조사 순위도 같은 제품군 기준이고, 제품군 선택이 링크에 따라간다', async () => {
  const { get } = setupG([], groupMarketRows());
  const sast = (await get('/market?view=month&date=2026-12-05&group=sast')).body;
  assert.match(sast, /<tr><td>2026-12[\s\S]*?23,000,000/); // 월별 시장 금액이 SAST 기준 2,300만
  const rank = (sast.match(/<h2>제조사 순위<\/h2>[\s\S]*?<\/table>/) as RegExpMatchArray)[0];
  assert.match(rank, /스패로우[\s\S]*22,000,000[\s\S]*에스에스알[\s\S]*1,000,000/);
  assert.match(sast, /href="\/market\?view=week&amp;date=2026-12-05&amp;group=sast">주<\/a>/);
  assert.match(sast, /<a href="\/market\?view=month&amp;date=2026-11-01&amp;group=sast">← 이전<\/a>/);
  assert.match(sast, /href="\/deliveries\?view=month&amp;date=2026-12-05&amp;group=sast">납품요구<\/a>/);
});

// ---- 기간 표시 (WO-20261214-24) ----
test('기간 표시: 월 보기는 큰 제목 "2026년 12월"과 1~12월 선택 칸(현재 달 강조)을 보여 준다', async () => {
  const { get } = setupG([]);
  const body = (await get('/deliveries?view=month&date=2026-12-05')).body;
  assert.match(body, /<div class="period-title">2026년 12월<\/div>/);
  assert.match(body, /2026-12-01 ~ 2026-12-31/); // 정확한 기간도 그대로 보인다
  const months = (body.match(/<nav class="months row"[\s\S]*?<\/nav>/) as RegExpMatchArray)[0];
  assert.equal((months.match(/>\d+월<\/(a|b)>/g) ?? []).length, 12);
  assert.match(months, /<b class="on" aria-current="date">12월<\/b>/); // 지금 보는 달
  assert.match(months, /<a href="\/deliveries\?view=month&amp;date=2026-11-01">11월<\/a>/);
  assert.match(months, /aria-label="2025년으로"[^>]*href="\/deliveries\?view=month&amp;date=2025-12-01"/); // 해 이동
  assert.match(months, /aria-label="2027년으로"[^>]*href="\/deliveries\?view=month&amp;date=2027-12-01"/);
  // 업체 선택 · 제품군 선택이 월 이동에 따라간다
  const withCond = (await get('/deliveries?view=month&date=2026-12-05&company=sparrow&group=dast')).body;
  assert.match(withCond, /<a href="\/deliveries\?view=month&amp;date=2026-11-01&amp;company=sparrow&amp;group=dast">11월<\/a>/);
});

test('기간 표시: 일 · 주 보기는 큰 제목만(선택 칸 없음), 년 보기는 "‹ 2025  2026  2027 ›" 연 선택 칸', async () => {
  const { get } = setupG([]);
  const day = (await get('/deliveries?view=day&date=2026-12-15')).body;
  assert.match(day, /<div class="period-title">2026년 12월<span class="period-sub">15일 \(화\)<\/span><\/div>/);
  assert.doesNotMatch(day, /class="months row"/); // 월 선택 칸은 월 · 년 보기에만 있다
  const week = (await get('/deliveries?view=week&date=2026-12-14')).body;
  assert.match(week, /<div class="period-title">2026년 12월<span class="period-sub">14일 ~ 20일 주<\/span><\/div>/);
  assert.doesNotMatch(week, /class="months row"/);
  const year = (await get('/market?view=year&date=2026-12-14')).body;
  assert.match(year, /<div class="period-title">2026년<\/div>/);
  const yearNav = (year.match(/<nav class="months row"[\s\S]*?<\/nav>/) as RegExpMatchArray)[0];
  assert.match(yearNav, /aria-label="연 선택"/);
  assert.match(yearNav, /‹ 2025<\/a><b class="on" aria-current="date">2026<\/b><a [^>]*>2027 ›<\/a>/); // 연 보기에는 달 칸이 없고 해만 고른다
  assert.doesNotMatch(yearNav, /\d+월/);
  assert.match(yearNav, /href="\/market\?view=year&amp;date=2025-01-01"/);
  // 달이 걸치는 주
  const span = (await get('/deliveries?view=week&date=2026-12-28')).body;
  assert.match(span, /<span class="period-sub">28일 ~ 1월 3일 주<\/span>/);
});

test('기간 표시: 오늘이 속한 달 뒤의 달 칸은 흐리게 표시된다(링크는 유지, 보고 있는 달은 그대로 강조)', async () => {
  const { get } = setupG([]);
  const now = ((await get('/deliveries?view=month&date=2026-12-05')).body.match(/<nav class="months row"[\s\S]*?<\/nav>/) as RegExpMatchArray)[0];
  assert.doesNotMatch(now, /class="future"/); // 오늘(2026-12-14)이 12월이니 2026년에는 흐린 칸이 없다
  const next = ((await get('/deliveries?view=month&date=2027-03-05')).body.match(/<nav class="months row"[\s\S]*?<\/nav>/) as RegExpMatchArray)[0];
  assert.match(next, /<a class="future" href="[^"]*date=2027-01-01">1월<\/a>/);
  assert.match(next, /<b class="on" aria-current="date">3월<\/b>/);
});
