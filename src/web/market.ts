import { compareCompanies, marketTotals, monthlyShare, percent, ranking, topDemanders, topProducts, type Company } from '../dashboard/market.ts';
import type { MarketRow } from '../db/market.ts';
import { esc, won } from './html.ts';

// 시장 통계 화면의 본문. 서버에서 HTML만 만들고(자바스크립트 없음) 막대는 인라인 스타일 너비로 그린다.
export interface MarketInput {
  rows: MarketRow[];
  previous: MarketRow[];
  months: { month: string; rows: MarketRow[] }[];
  companies: Company[];
  ourId: string;
  // 상위 수요기관 · 제품의 대상 업체.
  selectedId: string;
  // 기간이 아직 끝나지 않았는가(수집은 어제까지라 오늘이 속한 기간). 그러면 끝난 직전 기간과 단순 비교하지 않는다.
  inProgress: boolean;
  // 오늘이 속한 달(YYYY-MM). 6개월 추이에서 이 달은 어제까지의 부분 값이라 표시한다.
  todayMonth: string;
}

const RANK_TOP = 10;
const LIST_TOP = 5;

// 큰 금액은 억 · 만원으로 줄여 보인다(표에는 원 단위 전체를 쓴다).
export function brief(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}억원`;
  if (n >= 10_000) return `${won(Math.round(n / 10_000))}만원`;
  return `${won(n)}원`;
}

const arrow = (change: number | null): string =>
  change === null ? '<span class="muted">-</span>' : change >= 0 ? `<span class="up">▲ ${change.toFixed(1)}%</span>` : `<span class="down">▼ ${Math.abs(change).toFixed(1)}%</span>`;

// 점유율 칸: 숫자와 막대(가장 큰 값을 100%로).
const shareCell = (share: number, max: number): string =>
  `<td class="share"><span>${share.toFixed(1)}%</span><div class="bar" style="width:${max > 0 ? Math.round((share / max) * 100) : 0}%"></div></td>`;

const BAR_NOTE = '<p class="muted">막대는 표 안에서 가장 큰 값을 기준으로 한 상대 길이입니다(숫자가 실제 점유율).</p>';

const empty = (text: string): string => `<div class="empty muted">${esc(text)}</div>`;

function kpis(input: MarketInput, ourLabel: string, ourRank: number | null): string {
  const total = marketTotals(input.rows);
  const prevTotal = marketTotals(input.previous);
  const compare = compareCompanies(input.companies, input.rows, input.previous);
  const ours = compare.find((c) => c.id === input.ourId);
  const rivals = compare.filter((c) => c.id !== input.ourId);
  const rivalAmount = rivals.reduce((sum, c) => sum + c.amount, 0);
  const rivalPrev = rivals.reduce((sum, c) => sum + c.prevAmount, 0);
  const change = (now: number, prev: number): number | null => (prev > 0 ? Math.round(((now - prev) / prev) * 1000) / 10 : null);
  const card = (title: string, value: string, sub: string, cls = ''): string =>
    `<div class="card stat${cls}"><div class="stat-title">${esc(title)}</div><div class="stat-value">${value}</div><div class="stat-sub">${sub}</div></div>`;
  return `<div class="grid stats">
${card('시장 전체', esc(brief(total.amount)), `납품요구 ${won(total.requests)}건 · 직전 대비 ${arrow(change(total.amount, prevTotal.amount))}`)}
${card(`${ourLabel} (우리)`, esc(brief(ours?.amount ?? 0)), `점유율 ${(ours?.share ?? 0).toFixed(1)}% · 직전 대비 ${arrow(ours?.change ?? null)}`, ' ours')}
${card(`경쟁사 ${rivals.length}곳 합`, esc(brief(rivalAmount)), `점유율 ${percent(rivalAmount, total.amount).toFixed(1)}% · 직전 대비 ${arrow(change(rivalAmount, rivalPrev))}`)}
${card(`${ourLabel} 시장 순위`, ourRank === null ? '-' : `${ourRank}위`, '제조사 기준 금액 순위')}
</div>`;
}

function comparison(input: MarketInput): string {
  const compare = compareCompanies(input.companies, input.rows, input.previous);
  const max = Math.max(0, ...compare.map((c) => c.share));
  const rows = compare
    .map((c) => `<tr${c.id === input.ourId ? ' class="ours"' : ''}><td>${esc(c.label)}${c.id === input.ourId ? ' <span class="chip ok">우리</span>' : ''}</td><td class="num">${won(c.amount)}</td>${shareCell(c.share, max)}<td class="num">${won(c.requests)}</td><td class="num">${arrow(c.change)}</td></tr>`)
    .join('');
  return `<div class="card"><h2>경쟁사 비교</h2><div class="tablewrap"><table class="compact"><thead><tr><th>업체</th><th class="num">금액(원)</th><th>시장 점유율</th><th class="num">납품요구</th><th class="num">직전 대비</th></tr></thead><tbody>${rows}</tbody></table></div>${BAR_NOTE}</div>`;
}

function rankingCard(input: MarketInput): string {
  const r = ranking(input.rows, input.companies, RANK_TOP, input.ourId);
  if (r.rows.length === 0) return `<div class="card"><h2>제조사 순위 (시장 전체)</h2>${empty('선택 기간에 수집된 시장 데이터가 없습니다.')}</div>`;
  const max = Math.max(0, ...r.rows.map((x) => x.share));
  const tag = (x: { monitored: boolean; ours: boolean }): string => (x.ours ? '<span class="chip ok">우리</span>' : x.monitored ? '<span class="chip">모니터링</span>' : '<span class="chip warn">새 경쟁사 후보</span>');
  const rows = r.rows
    .map((x, i) => `<tr${x.ours ? ' class="ours"' : ''}><td class="num">${i + 1}</td><td>${esc(x.maker)} ${tag(x)}</td><td class="num">${won(x.amount)}</td>${shareCell(x.share, max)}<td class="num">${won(x.requests)}</td></tr>`)
    .join('');
  const rest = r.rest.makers === 0 ? '' : `<tr><td></td><td class="muted">나머지 ${r.rest.makers}곳</td><td class="num">${won(r.rest.amount)}</td><td class="share"><span>${r.rest.share.toFixed(1)}%</span></td><td></td></tr>`;
  return `<div class="card"><h2>제조사 순위 (시장 전체)</h2><div class="tablewrap"><table class="compact"><thead><tr><th class="num">#</th><th>제조사</th><th class="num">금액(원)</th><th>시장 점유율</th><th class="num">납품요구</th></tr></thead><tbody>${rows}${rest}</tbody></table></div>
<p class="muted">모니터링 대상이 아닌 제조사가 상위에 있으면 "새 경쟁사 후보"로 표시합니다.</p>${BAR_NOTE}</div>`;
}

function topCards(input: MarketInput, label: string): string {
  const demanders = topDemanders(input.rows, label, LIST_TOP);
  const products = topProducts(input.rows, label, LIST_TOP);
  const dem = demanders.length === 0
    ? empty('선택 기간의 실적이 없습니다.')
    : `<table class="compact"><thead><tr><th>수요기관</th><th class="num">금액(원)</th><th class="num">납품요구</th></tr></thead><tbody>${demanders
      .map((d) => `<tr><td>${esc(d.name)}<div class="muted">${esc(d.kind)}</div></td><td class="num">${won(d.amount)}</td><td class="num">${won(d.requests)}</td></tr>`).join('')}</tbody></table>`;
  const prod = products.length === 0
    ? empty('선택 기간의 실적이 없습니다.')
    : `<table class="compact"><thead><tr><th>제품</th><th class="num">수량</th><th class="num">금액(원)</th></tr></thead><tbody>${products
      .map((p) => `<tr><td>${esc(p.name)}<div class="muted">${esc(p.productId)}</div></td><td class="num">${won(p.qty)}</td><td class="num">${won(p.amount)}</td></tr>`).join('')}</tbody></table>`;
  return `<div class="grid"><div class="card"><h2>${esc(label)} 상위 수요기관</h2>${dem}</div><div class="card"><h2>${esc(label)} 상위 제품</h2>${prod}</div></div>`;
}

function monthly(input: MarketInput, ourLabel: string): string {
  const series = monthlyShare(input.months, ourLabel);
  const max = Math.max(0, ...series.map((s) => s.share));
  const rows = series
    .map((s) => `<tr><td>${esc(s.month)}${s.month === input.todayMonth ? '<span class="muted"> (진행 중)</span>' : ''}</td><td class="num">${won(s.market)}</td><td class="num">${won(s.ours)}</td>${shareCell(s.share, max)}</tr>`)
    .join('');
  return `<div class="card"><h2>최근 6개월 추이 (${esc(ourLabel)} 점유율)</h2><div class="tablewrap"><table class="compact"><thead><tr><th>월</th><th class="num">시장 금액(원)</th><th class="num">${esc(ourLabel)} 금액(원)</th><th>점유율</th></tr></thead><tbody>${rows}</tbody></table></div>${BAR_NOTE}</div>`;
}

// 시장 통계 본문. 선택 기간에 시장 데이터가 하나도 없으면 안내만 보여 준다.
export function marketBody(source: MarketInput): { summary: string; body: string } {
  // 진행 중인 기간은 직전 기간과 비교하지 않는다(직전 대비를 계산하지 않도록 직전 데이터를 비운다).
  const input = source.inProgress ? { ...source, previous: [] } : source;
  const total = marketTotals(input.rows);
  const ourLabel = input.companies.find((c) => c.id === input.ourId)?.label ?? '';
  const selected = input.companies.find((c) => c.id === input.selectedId)?.label ?? ourLabel;
  const summary = `시장 ${brief(total.amount)} · 납품요구 ${won(total.requests)}건`;
  if (input.rows.length === 0 && input.previous.length === 0 && input.months.every((m) => m.rows.length === 0)) {
    return { summary, body: empty('수집된 시장 데이터가 없습니다. 납품요구를 수집하면 채워집니다.') };
  }
  const stats = ranking(input.rows, input.companies, Number.MAX_SAFE_INTEGER, input.ourId).rows;
  const ourIndex = stats.findIndex((s) => s.ours);
  const ourRank = ourIndex >= 0 && (stats[ourIndex]?.amount ?? 0) > 0 ? ourIndex + 1 : null;
  const notice = source.inProgress ? '<p class="muted">진행 중인 기간이라 직전 대비는 표시하지 않습니다(데이터는 어제까지 수집됩니다).</p>' : '';
  return { summary, body: `${notice}${kpis(input, ourLabel, ourRank)}\n${comparison(input)}\n${rankingCard(input)}\n${topCards(input, selected)}\n${monthly(input, ourLabel)}` };
}
