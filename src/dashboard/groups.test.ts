import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allocateOrder, classify, GROUP_TABS, loadGroupConfig, parseGroupConfig, parseGroupKey, type ProductGroup } from './groups.ts';

const cfg = loadGroupConfig(); // 실제 설정 파일(config/product-groups.json)

// 스패로우 구성요소(사진 기준 금액)
const PLATFORM = { productId: '26181128', amount: 16_500_000 }; // 플랫폼 Std (공통)
const USER = { productId: '26181140', amount: 13_200_000 }; // 사용자 계정 (공통)
const CICD = { productId: '26181135', amount: 5_500_000 }; // CI/CD (공통)
const SRC_WEAK = { productId: '26181130', amount: 5_500_000 }; // 소스 보안약점 (SAST 전용)
const WEB = { productId: '26181132', amount: 17_600_000 }; // 웹 취약점 (DAST 전용)
const OSS = { productId: '26181133', amount: 22_000_000 }; // 오픈소스 취약점 (SCA 전용)
const INTEG = { productId: '26181134', amount: 44_000_000 }; // 통합 분석권한

const sum = (xs: { amount: number | null }[]): number => xs.reduce((s, x) => s + (x.amount ?? 0), 0);
const total = (items: { productId: string; amount: number | null }[], group: ProductGroup, company = 'sparrow'): number => sum(allocateOrder(cfg, company, items, group));

test('탭: 주소 값 · 이름', () => {
  assert.deepEqual(GROUP_TABS.map((t) => [t.key, t.label]), [['all', 'AST도구통합'], ['sast', 'SAST'], ['dast', 'DAST'], ['sca', 'SCA']]);
  assert.equal(parseGroupKey(undefined), 'all');
  assert.equal(parseGroupKey('dast'), 'dast');
  for (const bad of ['', 'DAST', 'x', ['sast', 'dast']]) assert.equal(parseGroupKey(bad as string), null, String(bad));
});

test('분류표: 스패로우 10개 구성요소가 사진의 배분 방식과 같다', () => {
  const kinds = (id: string) => classify(cfg, 'sparrow', id);
  for (const id of ['26181128', '26181129', '26181135', '26181140']) assert.deepEqual(kinds(id), { kind: 'common' }, id);
  assert.deepEqual(kinds('26181134'), { kind: 'integrated' });
  assert.deepEqual(kinds('26181130'), { kind: 'dedicated', groups: ['SAST'] });
  assert.deepEqual(kinds('26181131'), { kind: 'dedicated', groups: ['SAST'] });
  assert.deepEqual(kinds('26181132'), { kind: 'dedicated', groups: ['DAST'] });
  assert.deepEqual(kinds('26181133'), { kind: 'dedicated', groups: ['SCA'] });
  assert.deepEqual(kinds('26181136'), { kind: 'dedicated', groups: ['SCA'] });
  assert.equal(kinds('99999999'), null); // 분류표에 없는 제품
  assert.equal(classify(cfg, 'nobody', '26181130'), null);
});

test('분류표: 경쟁사 제품 (사진의 SAST · DAST · SCA 제조사별 실적 목록)', () => {
  const g = (company: string, id: string) => (classify(cfg, company, id) as { groups: string[] } | null)?.groups ?? null;
  assert.deepEqual(g('ssr', '25057573'), ['SAST']); // CODE-RAY XG V6.0 R2
  assert.deepEqual(g('ssr', '25613507'), ['DAST']); // SCAN-RAY XG V6.0
  assert.deepEqual(g('codemind', '25096643'), ['SAST']); // CODEMIND v4.5
  assert.deepEqual(g('infoline', '25179894'), ['SAST']); // BigLook V7.0
  assert.deepEqual(g('haros', '25175660'), ['SAST']); // Fortify Enterprise
  assert.equal(g('haros', '22752086'), null); // ShellGuard는 분류하지 않는다
  assert.deepEqual(g('codeone', '25594646'), ['DAST']); // AMS v1.8
  assert.deepEqual(g('nilesoft', '23382721'), ['DAST']); // Secuguard WSE WebSCAN
  assert.deepEqual(g('nilesoft', '22849502'), ['DAST']); // Secuguard WSE / WebSCAN 묶음
  assert.deepEqual(g('labradorlabs', '25160977'), ['SCA']); // 래브라도OSS
  assert.deepEqual(g('redpen', '12345678'), ['SCA']); // 레드펜소프트는 제품 식별번호가 아직 없어 업체 기본값
  assert.deepEqual(g('infoline', '24003938'), ['SAST', 'DAST']); // BigLook V6.0 / Fuzzer V3.0 묶음
  assert.deepEqual(g('ssr', '22849502'), ['SAST']);
  // 같은 번호라도 업체별로 따로 본다: 정보라인의 22849502는 WASS라 분류하지 않는다
  assert.equal(g('infoline', '22849502'), null);
  assert.equal(g('infoline', '21925934'), null); // BigLook WASS
  assert.equal(g('codemind', '23238176'), null); // Codemind CSI
  assert.equal(g('nilesoft', '22300118'), null); // WebSCAN이 아닌 Secuguard WSE
});

test('분류표: 통합 분석권한 배분 비율은 20 · 35 · 45%(합 100)', () => {
  assert.deepEqual(cfg.integratedShare, { SAST: 20, DAST: 35, SCA: 45 });
});

test('배분: 사진의 통합 분석권한 4,400만원은 880만원 · 1,540만원 · 1,980만원으로 나뉜다', () => {
  const shares = (['SAST', 'DAST', 'SCA'] as const).map((g) => total([INTEG], g));
  assert.deepEqual(shares, [8_800_000, 15_400_000, 19_800_000]);
  assert.equal(shares.reduce((a, b) => a + b, 0), 44_000_000);
});

test('배분: 플랫폼 · 사용자 계정 · SAST · DAST를 산 건 → SAST = 플랫폼 + 사용자 + SAST, DAST = 플랫폼 + 사용자 + DAST, SCA = 없음', () => {
  const order = [PLATFORM, USER, SRC_WEAK, WEB];
  assert.equal(total(order, 'SAST'), 16_500_000 + 13_200_000 + 5_500_000);
  assert.equal(total(order, 'DAST'), 16_500_000 + 13_200_000 + 17_600_000);
  assert.deepEqual(allocateOrder(cfg, 'sparrow', order, 'SCA'), []); // 오픈소스 제품이 없으니 SCA 실적은 없다(공통 구성요소만으로는 잡히지 않는다)
  // 어느 제품군에 속한 항목인지(배분된 항목만 나온다)
  assert.deepEqual(allocateOrder(cfg, 'sparrow', order, 'SAST').map((a) => a.item.productId), ['26181128', '26181140', '26181130']);
});

test('배분: 실제 12월 건(플랫폼 Std + 소스 보안약점 + 사용자 계정) → SAST 3,520만원, DAST · SCA는 없음', () => {
  const dec = [PLATFORM, SRC_WEAK, USER];
  assert.equal(total(dec, 'SAST'), 35_200_000);
  assert.deepEqual([allocateOrder(cfg, 'sparrow', dec, 'DAST').length, allocateOrder(cfg, 'sparrow', dec, 'SCA').length], [0, 0]);
});

test('배분: 통합 분석권한을 산 건은 세 제품군 모두에 공통 구성요소 + 배분액이 들어간다', () => {
  const order = [PLATFORM, USER, INTEG];
  assert.equal(total(order, 'SAST'), 16_500_000 + 13_200_000 + 8_800_000);
  assert.equal(total(order, 'DAST'), 16_500_000 + 13_200_000 + 15_400_000);
  assert.equal(total(order, 'SCA'), 16_500_000 + 13_200_000 + 19_800_000);
  // 통합 배분 항목에는 배분 비율이 붙는다
  assert.deepEqual(allocateOrder(cfg, 'sparrow', order, 'DAST').map((a) => a.sharePct), [null, null, 35]);
});

test('배분: 통합 + 전용 제품을 같이 산 건은 전용 금액이 더해진다', () => {
  assert.equal(total([PLATFORM, INTEG, SRC_WEAK, OSS], 'SAST'), 16_500_000 + 8_800_000 + 5_500_000);
  assert.equal(total([PLATFORM, INTEG, SRC_WEAK, OSS], 'SCA'), 16_500_000 + 19_800_000 + 22_000_000);
});

test('배분: 공통 구성요소만 산 건은 어느 제품군에도 잡히지 않는다(AST도구통합에만)', () => {
  for (const g of ['SAST', 'DAST', 'SCA'] as const) assert.deepEqual(allocateOrder(cfg, 'sparrow', [PLATFORM, USER, CICD], g), [], g);
});

test('배분: 할인으로 금액이 달라도 통합 분석권한의 세 몫 합이 항상 원래 금액이다(1원 단위 나머지는 마지막 몫)', () => {
  for (const amount of [1, 7, 999_999, 1_000_001, 39_600_000, 44_000_000]) {
    const parts = (['SAST', 'DAST', 'SCA'] as const).map((g) => total([{ productId: '26181134', amount }], g));
    assert.equal(parts.reduce((a, b) => a + b, 0), amount, String(amount));
    assert.ok(parts.every((p) => Number.isInteger(p) && p >= 0), String(amount));
  }
});

test('배분: 금액이 비어 있는 항목은 비어 있는 채로 남는다', () => {
  const out = allocateOrder(cfg, 'sparrow', [PLATFORM, { productId: '26181134', amount: null }, SRC_WEAK], 'SAST');
  assert.deepEqual(out.map((a) => a.amount), [16_500_000, null, 5_500_000]);
});

test('배분: 스패로우 옛 제품(SAST/SAQT · DAST · SCA)은 제품 단위로 제품군에 들어간다', () => {
  assert.equal(total([{ productId: '24484590', amount: 100 }], 'SAST'), 100);
  assert.equal(total([{ productId: '24484590', amount: 100 }], 'DAST'), 0);
  assert.equal(total([{ productId: '24633851', amount: 200 }], 'DAST'), 200);
  assert.equal(total([{ productId: '24682638', amount: 300 }], 'SCA'), 300);
});

test('배분: 경쟁사는 제품이 속한 제품군에만 전액이고, 분류하지 않은 제품은 제품군 탭에 없다', () => {
  const coderay = [{ productId: '25057573', amount: 15_950_000 }];
  assert.equal(total(coderay, 'SAST', 'ssr'), 15_950_000);
  assert.equal(total(coderay, 'DAST', 'ssr'), 0);
  assert.deepEqual(allocateOrder(cfg, 'haros', [{ productId: '22752086', amount: 1 }], 'SAST'), []); // ShellGuard
  // 묶음 제품은 두 제품군 모두에 전액
  const bundle = [{ productId: '24003938', amount: 10_000 }];
  assert.equal(total(bundle, 'SAST', 'infoline'), 10_000);
  assert.equal(total(bundle, 'DAST', 'infoline'), 10_000);
});

test('parseGroupConfig: 잘못된 설정은 이유를 알려 주며 거부한다', () => {
  const ok = { integratedShare: { SAST: 20, DAST: 35, SCA: 45 }, companies: { a: { default: 'SAST' } } };
  assert.doesNotThrow(() => parseGroupConfig(ok));
  assert.throws(() => parseGroupConfig({ ...ok, integratedShare: { SAST: 20, DAST: 35, SCA: 40 } }), /100/);
  assert.throws(() => parseGroupConfig({ ...ok, integratedShare: { SAST: 20, DAST: 80 } }), /integratedShare/);
  assert.throws(() => parseGroupConfig({ ...ok, companies: { a: { default: 'XAST' } } }), /XAST/);
  assert.throws(() => parseGroupConfig({ ...ok, companies: { a: { products: { '123': ['SAST', 'ZZZ'] } } } }), /ZZZ/);
  assert.throws(() => parseGroupConfig({ ...ok, companies: { a: { common: ['26181128'], products: { '26181128': 'SAST' } } } }), /26181128/); // 같은 제품이 두 곳에
  assert.throws(() => parseGroupConfig({ ...ok, companies: [] }), /companies/);
  assert.throws(() => parseGroupConfig({ ...ok, companies: { a: 'SAST' } }), /companies\.a/); // 업체 값이 객체가 아니면 빈 설정으로 넘어가지 않는다
  assert.throws(() => parseGroupConfig({ ...ok, companies: { a: { products: ['26181130'] } } }), /products/);
  assert.throws(() => parseGroupConfig(null), /형식/);
});

// ---- 화면용 변환: 시장 통계 행 · 납품요구 묶음 ----
import { deliveriesByGroup, marketByGroup } from './groups.ts';
import type { DeliveryRow } from '../db/deliveries.ts';
import type { MarketRow } from '../db/market.ts';

const mrow = (o: Partial<MarketRow> & { productId: string; amount: number | null }): MarketRow => ({
  dlvrReqNo: 'R1', chgOrd: 0, prdctSno: '1', corpName: '(주)스패로우', maker: '스패로우', receivedDate: '2026-12-10',
  demanderCode: 'D1', demanderName: '수요기관A', demanderKind: '중앙행정기관', productName: '', qty: 1, finalYn: true, ...o,
});
const LABELS = new Map([['스패로우', 'sparrow'], ['에스에스알', 'ssr'], ['정보라인', 'infoline'], ['하로스', 'haros']]);

test('marketByGroup: 건(같은 접수일자 · 제조사 · 수요기관)마다 제품군에 들어가는 행만 배분 금액으로 남긴다', () => {
  const rows = [
    mrow({ productId: '26181128', amount: 16_500_000 }), // 플랫폼 (공통)
    mrow({ productId: '26181140', amount: 13_200_000, prdctSno: '2' }), // 사용자 계정 (공통)
    mrow({ productId: '26181130', amount: 5_500_000, prdctSno: '3' }), // SAST 전용
    mrow({ productId: '26181134', amount: 44_000_000, prdctSno: '4' }), // 통합 분석권한
  ];
  const sast = marketByGroup(cfg, LABELS, rows, 'SAST');
  assert.deepEqual(sast.map((r) => r.amount), [16_500_000, 13_200_000, 5_500_000, 8_800_000]);
  const dast = marketByGroup(cfg, LABELS, rows, 'DAST');
  assert.deepEqual(dast.map((r) => [r.productId, r.amount]), [['26181128', 16_500_000], ['26181140', 13_200_000], ['26181134', 15_400_000]]); // 전용 SAST는 빠진다
  assert.equal(marketByGroup(cfg, LABELS, rows, 'SCA').reduce((s, r) => s + (r.amount ?? 0), 0), 16_500_000 + 13_200_000 + 19_800_000);
});

test('marketByGroup: 다른 건의 공통 구성요소는 섞이지 않는다 (같은 수요기관이라도 접수일자가 다르면 다른 건)', () => {
  const rows = [
    mrow({ productId: '26181128', amount: 100 }), // 12-10: 플랫폼만 산 건
    mrow({ productId: '26181130', amount: 50, receivedDate: '2026-12-11', dlvrReqNo: 'R2' }), // 12-11: SAST만 산 건
  ];
  assert.deepEqual(marketByGroup(cfg, LABELS, rows, 'SAST').map((r) => r.amount), [50]);
});

test('marketByGroup: 경쟁사는 자기 제품군 제품만, 분류하지 않은 제품(ShellGuard)은 어느 제품군에도 없다', () => {
  const rows = [
    mrow({ maker: '에스에스알', productId: '25057573', amount: 1000, dlvrReqNo: 'S1' }), // CODE-RAY (SAST)
    mrow({ maker: '에스에스알', productId: '25613507', amount: 700, dlvrReqNo: 'S2' }), // SCAN-RAY (DAST)
    mrow({ maker: '하로스', productId: '22752086', amount: 300, dlvrReqNo: 'H1' }), // ShellGuard
  ];
  assert.deepEqual(marketByGroup(cfg, LABELS, rows, 'SAST').map((r) => r.amount), [1000]);
  assert.deepEqual(marketByGroup(cfg, LABELS, rows, 'DAST').map((r) => r.amount), [700]);
  assert.deepEqual(marketByGroup(cfg, LABELS, rows, 'SCA'), []);
});

const drow = (o: Partial<DeliveryRow> & { productId: string; amount: number | null }): DeliveryRow => ({
  dlvrReqNo: 'R1', requestName: '', chgOrd: 0, prdctSno: '1', companyId: 'sparrow', companyName: '(주)스패로우', bizNo: '', receivedDate: '2026-12-10',
  demanderCode: 'D1', demanderName: '수요기관A', demanderKind: '', productClassNo: '', productClassName: '', productName: '', unitPrice: o.amount, qty: 1,
  deadline: '', contractNo: '', finalYn: true, idConflict: false, ...o,
} as DeliveryRow);

test('deliveriesByGroup: 제품군에 안 맞는 건은 사라지고, 통합 분석권한 행에는 배분 비율과 배분 단가가 붙는다', () => {
  const g1 = [drow({ productId: '26181128', amount: 1000 }), drow({ productId: '26181134', amount: 44_000_000, qty: 2, unitPrice: 22_000_000, prdctSno: '2' })];
  const g2 = [drow({ productId: '26181130', amount: 500, demanderCode: 'D2', demanderName: '수요기관B' })]; // SAST 전용 건
  const dast = deliveriesByGroup(cfg, [g1, g2], 'DAST');
  assert.equal(dast.length, 1); // 두 번째 건은 DAST에 없다
  assert.deepEqual(dast[0]?.map((r) => [r.productId, r.amount, r.sharePct]), [['26181128', 1000, null], ['26181134', 15_400_000, 35]]);
  assert.equal(dast[0]?.[1]?.unitPrice, 7_700_000); // 배분 금액 ÷ 수량
  assert.equal(dast[0]?.[0]?.unitPrice, 1000); // 공통 행의 단가는 그대로
  assert.deepEqual(deliveriesByGroup(cfg, [g1, g2], 'SAST').map((g) => g.length), [2, 1]);
});
