import { compareCompanies, marketTotals, monthlyShare, ranking, topDemanders, type Company } from '../dashboard/market.ts';
import type { MarketRow } from '../db/market.ts';
import { esc, won } from './html.ts';

// 시장 통계 화면의 본문. 서버에서 HTML만 만들고(자바스크립트 없음) 막대는 인라인 스타일 너비로 그린다.
export interface MarketInput {
  rows: MarketRow[];
  months: { month: string; rows: MarketRow[] }[];
  companies: Company[];
  ourId: string;
  // 상위 수요기관의 대상 업체.
  selectedId: string;
  // 오늘이 속한 달(YYYY-MM). 월별 추이에서 이 달은 어제까지의 부분 값이라 표시한다.
  todayMonth: string;
  // 월별 추이 카드의 제목(최근 6개월 또는 연 단위의 "N년 월별 추이"). months는 최신 달부터 주어진다.
  trendTitle: string;
}

const RANK_TOP = 10;
const LIST_TOP = 5;

// 큰 금액은 억 · 만원으로 줄여 보인다(표에는 원 단위 전체를 쓴다).
export function brief(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}억원`;
  if (n >= 10_000) return `${won(Math.round(n / 10_000))}만원`;
  return `${won(n)}원`;
}

// 점유율 칸: 숫자와 막대(가장 큰 값을 100%로).
const shareCell = (share: number, max: number): string =>
  `<td class="share"><span>${share.toFixed(1)}%</span><div class="bar" style="width:${max > 0 ? Math.round((share / max) * 100) : 0}%"></div></td>`;

const BAR_NOTE = '<p class="muted">막대는 표 안에서 가장 큰 값을 기준으로 한 상대 길이입니다(숫자가 실제 점유율).</p>';

const empty = (text: string): string => `<div class="empty muted">${esc(text)}</div>`;

function kpis(input: MarketInput, ourLabel: string, ourRank: number | null): string {
  const total = marketTotals(input.rows);
  const ours = compareCompanies(input.companies, input.rows).find((c) => c.id === input.ourId);
  const card = (title: string, value: string, sub: string, cls = ''): string =>
    `<div class="card stat${cls}"><div class="stat-title">${esc(title)}</div><div class="stat-value">${value}</div><div class="stat-sub">${sub}</div></div>`;
  return `<div class="grid stats">
${card('AST 도구 시장', esc(brief(total.amount)), `납품요구 ${won(total.requests)}건`)}
${card(ourLabel, esc(brief(ours?.amount ?? 0)), `점유율 ${(ours?.share ?? 0).toFixed(1)}%`, ' ours')}
${card(`${ourLabel} 시장 순위`, ourRank === null ? '-' : `${ourRank}위`, '제조사 기준 금액 순위')}
</div>`;
}

function comparison(input: MarketInput): string {
  const compare = compareCompanies(input.companies, input.rows);
  const max = Math.max(0, ...compare.map((c) => c.share));
  const rows = compare
    .map((c) => `<tr${c.id === input.ourId ? ' class="ours"' : ''}><td>${esc(c.label)}</td><td class="num">${won(c.amount)}</td>${shareCell(c.share, max)}<td class="num">${won(c.requests)}</td></tr>`)
    .join('');
  return `<div class="card"><h2>경쟁사 비교</h2><div class="tablewrap"><table class="compact"><thead><tr><th>업체</th><th class="num">금액(원)</th><th>시장 점유율</th><th class="num">납품요구</th></tr></thead><tbody>${rows}</tbody></table></div>${BAR_NOTE}</div>`;
}

function rankingCard(input: MarketInput): string {
  const r = ranking(input.rows, input.companies, RANK_TOP, input.ourId);
  if (r.rows.length === 0) return `<div class="card"><h2>제조사 순위</h2>${empty('선택 기간에 수집된 시장 데이터가 없습니다.')}</div>`;
  const max = Math.max(0, ...r.rows.map((x) => x.share));
  const tag = (x: { monitored: boolean; ours: boolean }): string => (x.ours ? '' : x.monitored ? ' <span class="chip">모니터링</span>' : ' <span class="chip warn">새 경쟁사 후보</span>');
  const rows = r.rows
    .map((x, i) => `<tr${x.ours ? ' class="ours"' : ''}><td class="num">${i + 1}</td><td>${esc(x.maker)}${tag(x)}</td><td class="num">${won(x.amount)}</td>${shareCell(x.share, max)}<td class="num">${won(x.requests)}</td></tr>`)
    .join('');
  const rest = r.rest.makers === 0 ? '' : `<tr><td></td><td class="muted">나머지 ${r.rest.makers}곳</td><td class="num">${won(r.rest.amount)}</td><td class="share"><span>${r.rest.share.toFixed(1)}%</span></td><td></td></tr>`;
  return `<div class="card"><h2>제조사 순위</h2><div class="tablewrap"><table class="compact"><thead><tr><th class="num">#</th><th>제조사</th><th class="num">금액(원)</th><th>시장 점유율</th><th class="num">납품요구</th></tr></thead><tbody>${rows}${rest}</tbody></table></div>
${BAR_NOTE}</div>`;
}

function topCards(input: MarketInput, label: string): string {
  const demanders = topDemanders(input.rows, label, LIST_TOP);
  const dem = demanders.length === 0
    ? empty('선택 기간의 실적이 없습니다.')
    : `<table class="compact"><thead><tr><th>수요기관</th><th class="num">금액(원)</th><th class="num">납품요구</th></tr></thead><tbody>${demanders
      .map((d) => `<tr><td>${esc(d.name)}<div class="muted">${esc(d.kind)}</div></td><td class="num">${won(d.amount)}</td><td class="num">${won(d.requests)}</td></tr>`).join('')}</tbody></table>`;
  return `<div class="card"><h2>${esc(label)} 상위 수요기관</h2>${dem}</div>`;
}

function monthly(input: MarketInput, ourLabel: string): string {
  const series = monthlyShare(input.months, ourLabel);
  const max = Math.max(0, ...series.map((s) => s.share));
  const rows = series
    .map((s) => `<tr><td>${esc(s.month)}${s.month === input.todayMonth ? '<span class="muted"> (진행 중)</span>' : ''}</td><td class="num">${won(s.market)}</td><td class="num">${won(s.ours)}</td>${shareCell(s.share, max)}</tr>`)
    .join('');
  return `<div class="card"><h2>${esc(input.trendTitle)} (${esc(ourLabel)} 점유율)</h2><div class="tablewrap"><table class="compact"><thead><tr><th>월</th><th class="num">시장 금액(원)</th><th class="num">${esc(ourLabel)} 금액(원)</th><th>점유율</th></tr></thead><tbody>${rows}</tbody></table></div>${BAR_NOTE}</div>`;
}

// 시장 통계 본문. 선택 기간에 시장 데이터가 하나도 없으면 안내만 보여 준다.
export function marketBody(input: MarketInput): { summary: string; body: string } {
  const total = marketTotals(input.rows);
  const ourLabel = input.companies.find((c) => c.id === input.ourId)?.label ?? '';
  const selected = input.companies.find((c) => c.id === input.selectedId)?.label ?? ourLabel;
  const summary = `AST 도구 시장 ${brief(total.amount)} · 납품요구 ${won(total.requests)}건`;
  if (input.rows.length === 0 && input.months.every((m) => m.rows.length === 0)) {
    return { summary, body: empty('수집된 시장 데이터가 없습니다. 납품요구를 수집하면 채워집니다.') };
  }
  const stats = ranking(input.rows, input.companies, Number.MAX_SAFE_INTEGER, input.ourId).rows;
  const ourIndex = stats.findIndex((s) => s.ours);
  const ourRank = ourIndex >= 0 && (stats[ourIndex]?.amount ?? 0) > 0 ? ourIndex + 1 : null;
  return { summary, body: `${kpis(input, ourLabel, ourRank)}\n${comparison(input)}\n${rankingCard(input)}\n${topCards(input, selected)}\n${monthly(input, ourLabel)}` };
}
