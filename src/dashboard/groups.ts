import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { DeliveryRow } from '../db/deliveries.ts';
import type { MarketRow } from '../db/market.ts';

// 제품군(SAST · DAST · SCA) 분류와 실적 배분 (사람 결정, 2026-12-15).
// 스패로우는 플랫폼 · 사용자 계정 · 분석 권한으로 나눠 팔기 때문에 한 건의 실적을 제품군별로 다시 계산한다:
// - 공통(플랫폼 · 사용자 계정 · CI/CD): 그 건에서 산 제품군마다 전액이 들어간다.
// - 제품군 전용(소스 보안약점 · 웹 취약점 · 오픈소스 …): 그 제품군에만 전액.
// - 통합 분석권한: 설정의 비율(사진 기준 20 · 35 · 45%)로 세 제품군에 나눈다.
// 어느 제품군에서든 그 건에 전용 제품(또는 통합 분석권한)이 없으면 그 제품군 실적은 없다(공통만 산 건은 AST도구통합에만 잡힌다).
export const PRODUCT_GROUPS = ['SAST', 'DAST', 'SCA'] as const;
export type ProductGroup = (typeof PRODUCT_GROUPS)[number];

// 화면 탭: 주소의 group 값과 이름. all = AST도구통합(제품군 구분 없이 전체).
export type GroupKey = 'all' | 'sast' | 'dast' | 'sca';
export const GROUP_TABS: { key: GroupKey; label: string; group: ProductGroup | null }[] = [
  { key: 'all', label: 'AST도구통합', group: null },
  { key: 'sast', label: 'SAST', group: 'SAST' },
  { key: 'dast', label: 'DAST', group: 'DAST' },
  { key: 'sca', label: 'SCA', group: 'SCA' },
];

// 주소의 group 값. 없으면 all, 모르는 값이면 null(호출하는 쪽이 400으로 거절한다).
export function parseGroupKey(value: string | undefined): GroupKey | null {
  if (value === undefined) return 'all';
  return GROUP_TABS.some((t) => t.key === value) ? (value as GroupKey) : null;
}

interface CompanyGroups {
  common: Set<string>;
  integrated: Set<string>;
  products: Map<string, ProductGroup[]>;
  // 번호가 따로 적히지 않은 이 업체의 모든 제품이 속한 제품군(없으면 분류하지 않음).
  fallback: ProductGroup[];
}

export interface GroupConfig {
  // 통합 분석권한 배분 비율(%). 합이 100이다.
  integratedShare: Record<ProductGroup, number>;
  companies: Map<string, CompanyGroups>;
}

const isGroup = (v: unknown): v is ProductGroup => typeof v === 'string' && (PRODUCT_GROUPS as readonly string[]).includes(v);

function groupsOf(v: unknown, where: string): ProductGroup[] {
  const list = Array.isArray(v) ? v : [v];
  if (list.length === 0) throw new Error(`${where}: 제품군이 비어 있습니다`);
  for (const g of list) if (!isGroup(g)) throw new Error(`${where}: 제품군은 ${PRODUCT_GROUPS.join(' | ')} 중 하나여야 합니다: ${String(g)}`);
  return [...new Set(list as ProductGroup[])];
}

const ids = (v: unknown, where: string): Set<string> => {
  if (v === undefined) return new Set();
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x === '')) throw new Error(`${where}: 상품 식별번호 문자열 목록이어야 합니다`);
  return new Set(v as string[]);
};

export function parseGroupConfig(raw: unknown): GroupConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('제품군 설정 형식이 올바르지 않습니다(객체여야 함)');
  const root = raw as Record<string, unknown>;
  const share = root['integratedShare'] as Record<string, unknown> | undefined;
  if (typeof share !== 'object' || share === null) throw new Error('integratedShare가 필요합니다(제품군별 %)');
  const integratedShare = {} as Record<ProductGroup, number>;
  for (const g of PRODUCT_GROUPS) {
    const v = share[g];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100) throw new Error(`integratedShare.${g}는 0~100 정수여야 합니다`);
    integratedShare[g] = v;
  }
  if (PRODUCT_GROUPS.reduce((s, g) => s + integratedShare[g], 0) !== 100) throw new Error('integratedShare의 합은 100이어야 합니다');

  const rawCompanies = root['companies'];
  if (typeof rawCompanies !== 'object' || rawCompanies === null || Array.isArray(rawCompanies)) throw new Error('companies는 업체 id를 키로 하는 객체여야 합니다');
  const companies = new Map<string, CompanyGroups>();
  for (const [id, value] of Object.entries(rawCompanies)) {
    const where = `companies.${id}`;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where}: 객체여야 합니다`);
    const c = value as Record<string, unknown>;
    const rawProducts = c['products'] ?? {};
    if (typeof rawProducts !== 'object' || rawProducts === null || Array.isArray(rawProducts)) throw new Error(`${where}.products: 상품 식별번호를 키로 하는 객체여야 합니다`);
    const common = ids(c['common'], `${where}.common`);
    const integrated = ids(c['integrated'], `${where}.integrated`);
    const products = new Map<string, ProductGroup[]>();
    for (const [pid, g] of Object.entries(rawProducts as Record<string, unknown>)) products.set(pid, groupsOf(g, `${where}.products.${pid}`));
    for (const pid of [...common, ...integrated]) {
      if (products.has(pid) || (common.has(pid) && integrated.has(pid))) throw new Error(`${where}: 상품 식별번호 ${pid}가 두 곳에 적혀 있습니다`);
    }
    companies.set(id, { common, integrated, products, fallback: c['default'] === undefined ? [] : groupsOf(c['default'], `${where}.default`) });
  }
  return { integratedShare, companies };
}

export function loadGroupConfig(path: URL | string = new URL('../../config/product-groups.json', import.meta.url)): GroupConfig {
  try {
    return parseGroupConfig(JSON.parse(readFileSync(path, 'utf8')));
  } catch (err) {
    const where = path instanceof URL ? fileURLToPath(path) : path;
    throw new Error(`${where}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

export type Classification = { kind: 'common' } | { kind: 'integrated' } | { kind: 'dedicated'; groups: ProductGroup[] };

// 업체의 상품 식별번호가 어떤 종류인지. 분류표에 없으면 null(제품군 탭에 나오지 않는다).
export function classify(cfg: GroupConfig, companyId: string, productId: string): Classification | null {
  const c = cfg.companies.get(companyId);
  if (!c) return null;
  if (c.common.has(productId)) return { kind: 'common' };
  if (c.integrated.has(productId)) return { kind: 'integrated' };
  const groups = c.products.get(productId) ?? (c.fallback.length > 0 ? c.fallback : null);
  return groups === null ? null : { kind: 'dedicated', groups };
}

// 통합 분석권한 금액을 비율대로 나눈 이 제품군의 몫. 반올림 나머지는 마지막 제품군이 가져가 세 몫의 합이 원래 금액이다.
function integratedPart(cfg: GroupConfig, amount: number, group: ProductGroup): number {
  let used = 0;
  for (let i = 0; i < PRODUCT_GROUPS.length; i++) {
    const g = PRODUCT_GROUPS[i] as ProductGroup;
    const part = i === PRODUCT_GROUPS.length - 1 ? amount - used : Math.round((amount * cfg.integratedShare[g]) / 100);
    if (g === group) return part;
    used += part;
  }
  return 0;
}

export interface Allocated<T> {
  item: T;
  // 이 제품군에 배분된 금액(원래 금액이 비어 있으면 null).
  amount: number | null;
  // 통합 분석권한이면 이 제품군에 배분된 비율(%), 아니면 null.
  sharePct: number | null;
}

// 한 건(같은 접수일자 · 수요기관 · 제조사의 항목들)이 이 제품군에 만드는 실적. 이 제품군과 관계없는 건이면 빈 목록이다.
// 항목 순서는 그대로 두고, 이 제품군에 들어가는 항목만 배분 금액과 함께 돌려준다.
export function allocateOrder<T extends { productId: string; amount: number | null }>(
  cfg: GroupConfig, companyId: string, items: T[], group: ProductGroup,
): Allocated<T>[] {
  const kinds = items.map((i) => classify(cfg, companyId, i.productId));
  const active = kinds.some((k) => k !== null && (k.kind === 'integrated' || (k.kind === 'dedicated' && k.groups.includes(group))));
  if (!active) return [];
  const out: Allocated<T>[] = [];
  items.forEach((item, i) => {
    const k = kinds[i];
    if (k === null || k === undefined) return;
    if (k.kind === 'common') out.push({ item, amount: item.amount, sharePct: null });
    else if (k.kind === 'integrated') out.push({ item, amount: item.amount === null ? null : integratedPart(cfg, item.amount, group), sharePct: cfg.integratedShare[group] });
    else if (k.groups.includes(group)) out.push({ item, amount: item.amount, sharePct: null });
  });
  return out;
}

// 같은 건(접수일자 · 업체 · 수요기관)으로 묶는다. 납품요구 화면의 묶음(groupDeliveries)과 같은 기준이라 두 화면의 금액이 맞는다.
const orderKey = (r: { receivedDate: string; demanderCode: string; demanderName: string }, company: string): string => `${r.receivedDate}|${company}|${r.demanderCode || r.demanderName}`;

// 시장 통계 행을 이 제품군의 실적으로 바꾼다: 건마다 allocateOrder를 적용해 이 제품군에 들어가는 행만 배분 금액으로 남긴다.
// companyOf는 제조사 이름 → 업체 id(분류표의 키). 순서는 입력 순서를 따른다.
export function marketByGroup(cfg: GroupConfig, companyOf: Map<string, string>, rows: MarketRow[], group: ProductGroup): MarketRow[] {
  const orders = new Map<string, MarketRow[]>();
  for (const r of rows) {
    const key = orderKey(r, r.maker);
    const list = orders.get(key);
    if (list) list.push(r);
    else orders.set(key, [r]);
  }
  const keep = new Map<MarketRow, number | null>();
  for (const list of orders.values()) {
    const company = companyOf.get((list[0] as MarketRow).maker);
    if (company === undefined) continue;
    for (const a of allocateOrder(cfg, company, list, group)) keep.set(a.item, a.amount);
  }
  return rows.filter((r) => keep.has(r)).map((r) => ({ ...r, amount: keep.get(r) ?? null }));
}

export type GroupedDeliveryRow = DeliveryRow & { sharePct: number | null };

// 납품요구 화면의 묶음(건)을 이 제품군의 실적으로 바꾼다. 이 제품군에 들어가는 항목이 없는 건은 사라진다.
// 통합 분석권한 행은 배분 금액과 배분 비율을 달고, 단가도 배분 금액 ÷ 수량(사진의 "배분단가")으로 바뀐다.
export function deliveriesByGroup(cfg: GroupConfig, groups: DeliveryRow[][], group: ProductGroup): GroupedDeliveryRow[][] {
  const out: GroupedDeliveryRow[][] = [];
  for (const g of groups) {
    const first = g[0];
    if (first === undefined) continue;
    const rows = allocateOrder(cfg, first.companyId, g, group).map(({ item, amount, sharePct }): GroupedDeliveryRow => ({
      ...item, amount, sharePct,
      unitPrice: sharePct === null ? item.unitPrice : amount !== null && item.qty ? Math.round(amount / item.qty) : null,
    }));
    if (rows.length > 0) out.push(rows);
  }
  return out;
}
