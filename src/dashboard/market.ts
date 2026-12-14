import type { MarketRow } from '../db/market.ts';

// 시장 통계(경쟁사 비교 · 점유율)용 집계. 입력은 `listMarket`이 돌려준 행(가장 큰 변경 차수 값, 취소는 금액 0)이고, 모두 순수 함수다.
// "시장"은 쇼핑몰 납품요구 중 보안 소프트웨어 분류 전체이며, 제조사는 규격명의 둘째 항목이다.

export interface Company {
  id: string;
  label: string;
  // 확인 대상 제품(설정의 제품 식별번호 목록). 시장 통계는 이 제품만 대상으로 한다.
  productIds?: string[];
}

// 우리 회사(스패로우)의 업체 id. 화면에서 강조하고 상위 수요기관 · 제품의 기본 대상이다.
export const OUR_COMPANY_ID = 'sparrow';

// 시장 통계의 대상: 제조사가 모니터링 업체이고 그 업체의 확인 대상 제품 목록에 있는 행만 남긴다.
// 보안 소프트웨어 분류 전체(안랩 등 다른 제조사 · 목록 밖 제품)는 우리가 비교하려는 시장이 아니라 제외한다(사람 결정, 2026-12-14).
export function confirmedOnly(rows: MarketRow[], companies: Company[]): MarketRow[] {
  const byLabel = new Map(companies.map((c) => [c.label, new Set(c.productIds ?? [])]));
  return rows.filter((r) => byLabel.get(r.maker)?.has(r.productId) === true);
}

const UNKNOWN_MAKER = '(제조사 미상)';

const amountOf = (r: MarketRow): number => r.amount ?? 0;
const makerOf = (r: MarketRow): string => (r.maker === '' ? UNKNOWN_MAKER : r.maker);

export interface MakerStat {
  maker: string;
  amount: number;
  // 금액이 있는(취소가 아닌) 납품요구의 수. 같은 납품요구의 물품이 여럿이어도 한 번 센다.
  requests: number;
}

// 소수 첫째 자리까지의 백분율. 분모가 0이면 0.
export const percent = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// 제조사별 금액 합 · 납품요구 건수. 금액 큰 순, 같으면 이름순.
export function makerStats(rows: MarketRow[]): MakerStat[] {
  const stats = new Map<string, { amount: number; reqs: Set<string> }>();
  for (const r of rows) {
    const key = makerOf(r);
    const entry = stats.get(key) ?? { amount: 0, reqs: new Set<string>() };
    entry.amount += amountOf(r);
    if (amountOf(r) > 0) entry.reqs.add(r.dlvrReqNo);
    stats.set(key, entry);
  }
  return [...stats].map(([maker, e]) => ({ maker, amount: e.amount, requests: e.reqs.size })).sort((a, b) => b.amount - a.amount || byName(a.maker, b.maker));
}

export function marketTotals(rows: MarketRow[]): { amount: number; requests: number } {
  const reqs = new Set<string>();
  let amount = 0;
  for (const r of rows) {
    amount += amountOf(r);
    if (amountOf(r) > 0) reqs.add(r.dlvrReqNo);
  }
  return { amount, requests: reqs.size };
}

export interface CompanyCompare {
  id: string;
  label: string;
  amount: number;
  requests: number;
  // 시장 전체 금액 대비 점유율(%).
  share: number;
  prevAmount: number;
  // 직전 기간 대비 증감(%). 직전 금액이 0이면 비교하지 않는다(null).
  change: number | null;
}

// 모니터링 업체별 비교: 금액 큰 순(같으면 업체 목록 순서).
export function compareCompanies(companies: Company[], current: MarketRow[], previous: MarketRow[]): CompanyCompare[] {
  const now = new Map(makerStats(current).map((s) => [s.maker, s]));
  const before = new Map(makerStats(previous).map((s) => [s.maker, s]));
  const total = marketTotals(current).amount;
  return companies
    .map((c, i) => {
      const cur = now.get(c.label);
      const prev = before.get(c.label)?.amount ?? 0;
      const amount = cur?.amount ?? 0;
      return {
        order: i,
        row: {
          id: c.id, label: c.label, amount, requests: cur?.requests ?? 0, share: percent(amount, total), prevAmount: prev,
          change: prev > 0 ? Math.round(((amount - prev) / prev) * 1000) / 10 : null,
        },
      };
    })
    .sort((a, b) => b.row.amount - a.row.amount || a.order - b.order)
    .map((x) => x.row);
}

export interface RankRow extends MakerStat {
  share: number;
  // 모니터링 대상 업체인지 · 우리 회사인지.
  monitored: boolean;
  ours: boolean;
}

// 제조사 순위 상위 top개와 나머지(개수 · 금액 · 점유율). 모니터링 대상이 아닌 제조사가 상위에 있으면 새 경쟁사 후보다.
export function ranking(rows: MarketRow[], companies: Company[], top: number, ourId: string): { rows: RankRow[]; rest: { makers: number; amount: number; share: number } } {
  const stats = makerStats(rows);
  const total = marketTotals(rows).amount;
  const labels = new Map(companies.map((c) => [c.label, c.id]));
  const head = stats.slice(0, top).map((s) => ({
    ...s, share: percent(s.amount, total), monitored: labels.has(s.maker), ours: labels.get(s.maker) === ourId,
  }));
  const tail = stats.slice(top);
  const restAmount = tail.reduce((sum, s) => sum + s.amount, 0);
  return { rows: head, rest: { makers: tail.length, amount: restAmount, share: percent(restAmount, total) } };
}

// 선택한 제조사의 수요기관 순위(금액 큰 순). 수요기관은 코드가 있으면 코드로, 없으면 이름으로 구별한다.
export function topDemanders(rows: MarketRow[], maker: string, n: number): { name: string; kind: string; amount: number; requests: number }[] {
  const groups = new Map<string, { name: string; kind: string; amount: number; reqs: Set<string> }>();
  for (const r of rows) {
    if (r.maker !== maker) continue;
    const key = r.demanderCode || r.demanderName;
    const g = groups.get(key) ?? { name: r.demanderName, kind: r.demanderKind, amount: 0, reqs: new Set<string>() };
    g.amount += amountOf(r);
    if (amountOf(r) > 0) g.reqs.add(r.dlvrReqNo);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => ({ name: g.name, kind: g.kind, amount: g.amount, requests: g.reqs.size }))
    .sort((a, b) => b.amount - a.amount || byName(a.name, b.name))
    .slice(0, n);
}

// 선택한 제조사의 제품 순위(금액 큰 순). 수량은 취소를 뺀 합이다.
export function topProducts(rows: MarketRow[], maker: string, n: number): { productId: string; name: string; amount: number; qty: number }[] {
  const groups = new Map<string, { productId: string; name: string; amount: number; qty: number }>();
  for (const r of rows) {
    if (r.maker !== maker) continue;
    const key = r.productId || r.productName;
    const g = groups.get(key) ?? { productId: r.productId, name: r.productName, amount: 0, qty: 0 };
    g.amount += amountOf(r);
    g.qty += r.qty ?? 0;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.amount - a.amount || byName(a.productId, b.productId)).slice(0, n);
}

// 월별 시장 금액 · 우리 금액 · 점유율. months는 오래된 달부터.
export function monthlyShare(months: { month: string; rows: MarketRow[] }[], ourLabel: string): { month: string; market: number; ours: number; share: number }[] {
  return months.map(({ month, rows }) => {
    const market = marketTotals(rows).amount;
    const ours = makerStats(rows).find((s) => s.maker === ourLabel)?.amount ?? 0;
    return { month, market, ours, share: percent(ours, market) };
  });
}
