import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { deliveriesByGroup, GROUP_TABS, loadGroupConfig, marketByGroup, parseGroupKey, type GroupConfig, type GroupKey } from '../dashboard/groups.ts';
import { trendBuckets } from '../dashboard/stats.ts';
import { firstAwardDate, listAwards, type AwardView } from '../db/awards.ts';
import { firstNoticeDate, listBids, type BidRow } from '../db/bids.ts';
import { lastRunByKind, type RunKind, type RunRecord } from '../db/contracts.ts';
import { confirmedOnly, OUR_COMPANY_ID } from '../dashboard/market.ts';
import { groupDeliveries, isResale, listDeliveries, makerName, type DeliveryRow } from '../db/deliveries.ts';
import { listMarket } from '../db/market.ts';
import { buildWorkbook, exportFileName } from '../export/excel.ts';
import { addDays, periodRange, shiftPeriod, shiftYear, todayKst, yearRange, type PeriodView } from '../filters/dates.ts';
import { dashboardHtml, TREND_COUNT, type DashItem } from './dashboard.ts';
import { marketBody } from './market.ts';
import { esc, won } from './html.ts';
import { pagerHtml, paginate } from './pager.ts';

export interface ServerOptions {
  db?: DatabaseSync;
  // 업체 선택 목록(설정의 id · 표시 이름).
  // productIds: 확인 대상 제품(설정의 제품 식별번호). 시장 통계가 이 제품만 대상으로 한다.
  companies?: { id: string; label: string; productIds?: string[] }[];
  today?: () => string;
  // 입찰공고 화면의 키워드 선택지(설정의 필터 키워드).
  keywords?: string[];
  // 제품군(SAST · DAST · SCA) 분류표. 없으면 config/product-groups.json을 읽는다.
  groups?: GroupConfig;
}

// 연 단위는 시장 통계 화면에만 있다.
type ViewKey = PeriodView | 'year';
const rangeOf = (view: ViewKey, date: string): { from: string; to: string } => (view === 'year' ? yearRange(date) : periodRange(view, date));
const shiftOf = (view: ViewKey, date: string, direction: -1 | 1): string => (view === 'year' ? shiftYear(date, direction) : shiftPeriod(view, date, direction));

const VIEWS: { view: ViewKey; label: string }[] = [
  { view: 'day', label: '일' },
  { view: 'week', label: '주' },
  { view: 'month', label: '월' },
];
const MARKET_VIEWS: { view: ViewKey; label: string }[] = [...VIEWS, { view: 'year', label: '년' }];

// RFC 5987 filename*: encodeURIComponent가 인코딩하지 않는 ' ( ) * 도 퍼센트 인코딩한다.
const encodeRfc5987 = (s: string): string => encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

const CSS = `
:root{color-scheme:light dark;--bg:#f3f5f9;--fg:#101828;--muted:#667085;--card:#fff;--line:#e5e9f0;--soft:#f7f9fc;--accent:#2f5bea;--ours:#0a7f57;--ours-soft:#e3f5ec;--ok:#15803d;--bad:#c0362c;--warn:#b45309;--warn-soft:#fdf1e3;--chip:#eef1f6;--shadow:0 1px 2px rgba(16,24,40,.04),0 1px 3px rgba(16,24,40,.06)}
@media (prefers-color-scheme:dark){:root{--bg:#0f1218;--fg:#e7eaf0;--muted:#98a2b3;--card:#171b23;--line:#262c38;--soft:#1b202a;--accent:#7aa2ff;--ours:#34d399;--ours-soft:#14312a;--ok:#4ade80;--bad:#f87171;--warn:#fbbf24;--warn-soft:#3a2d12;--chip:#232936;--shadow:none}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.55 "Pretendard","Noto Sans KR","Malgun Gothic","Apple SD Gothic Neo",system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:1800px;margin:0 auto;padding:24px 20px 56px}h2{font-size:15px;font-weight:700;letter-spacing:-.01em;margin:0 0 10px}
h1{display:flex;align-items:center;gap:10px;font-size:20px;font-weight:700;letter-spacing:-.02em;margin:0 0 14px}
.logo{display:block;height:24px;width:auto}h1 span{padding-left:12px;border-left:1px solid var(--line)}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin-bottom:14px;box-shadow:var(--shadow)}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.grow{flex:1}.muted{color:var(--muted)}
.pages{gap:2px;margin:0 0 16px;border-bottom:1px solid var(--line)}
.pages a{padding:9px 16px;margin-bottom:-1px;border-bottom:2px solid transparent;color:var(--muted);font-weight:600;text-decoration:none}
.pages a:hover{color:var(--fg)}.pages a.on{color:var(--accent);border-bottom-color:var(--accent)}
.tabs.row{gap:0}.tabs a{padding:5px 14px;border:1px solid var(--line);margin-left:-1px;color:var(--fg);text-decoration:none;background:var(--card)}
.tabs a:first-child{margin-left:0;border-radius:8px 0 0 8px}.tabs a:last-child{border-radius:0 8px 8px 0}.tabs a.on{background:var(--accent);color:#fff;border-color:var(--accent);font-weight:600}
.nav a,.dl{padding:5px 12px;border:1px solid var(--line);border-radius:8px;color:var(--fg);text-decoration:none;background:var(--card)}.nav a:hover,.dl:hover{border-color:var(--accent);color:var(--accent)}
.groups{gap:6px;margin:0 0 14px}.groups a{padding:6px 16px;border:1px solid var(--line);border-radius:999px;color:var(--fg);background:var(--card);text-decoration:none;font-weight:600}.groups a:hover{border-color:var(--accent);color:var(--accent)}.groups a.on{background:var(--accent);border-color:var(--accent);color:#fff}
.period{display:flex;flex-wrap:wrap;align-items:center;gap:6px 28px}.period-title{font-size:30px;font-weight:800;letter-spacing:-.03em;line-height:1.2}.period-sub{margin-left:12px;font-size:18px;font-weight:600;color:var(--muted);letter-spacing:-.01em}
.months{gap:4px;margin-left:auto}.months a,.months b{min-width:44px;text-align:center;padding:5px 8px;border:1px solid var(--line);border-radius:8px;color:var(--fg);background:var(--card);text-decoration:none;font-weight:600}.months a:hover{border-color:var(--accent);color:var(--accent)}.months a.future{color:var(--muted);font-weight:500}.months b.on{background:var(--accent);border-color:var(--accent);color:#fff}.months a.year{font-weight:500;color:var(--muted)}
.pager{gap:4px;margin-top:14px}.pager a,.pager b{padding:4px 11px;border:1px solid var(--line);border-radius:8px;text-decoration:none;color:var(--fg);background:var(--card)}.pager a:hover{border-color:var(--accent);color:var(--accent)}.pager b{background:var(--accent);border-color:var(--accent);color:#fff}
select,button{font:inherit;padding:5px 10px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg)}
button{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600;cursor:pointer}button:hover{filter:brightness(1.08)}
select:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.status-success{color:var(--ok);font-weight:600}.status-failed{color:var(--bad);font-weight:600}.status-running{color:var(--warn);font-weight:600}.runline{padding:8px 0;border-top:1px solid var(--line)}.runline:first-of-type{border-top:0}
.tablewrap{overflow-x:auto}table{border-collapse:collapse;width:100%;min-width:900px;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:12px;color:var(--muted);font-weight:600;white-space:nowrap;background:var(--soft)}
thead th:first-child{border-top-left-radius:8px}thead th:last-child{border-top-right-radius:8px}tbody tr:hover td{background:var(--soft)}
td.num,th.num{text-align:right;white-space:nowrap}td a{white-space:nowrap}.chip{display:inline-block;padding:2px 9px;border-radius:999px;background:var(--chip);font-size:12px;font-weight:600;margin:0 4px 2px 0;white-space:nowrap}
.chip.ok{background:var(--ours-soft);color:var(--ours)}.chip.warn{background:var(--warn-soft);color:var(--warn)}.empty{padding:32px;text-align:center}
.grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(320px,1fr))}.grid>.card{margin-bottom:0}.grid+.grid,.grid+.card,.card+.grid{margin-top:14px}
.kpi{display:flex;gap:8px}.kpi-cell{flex:1;text-align:center;padding:10px 4px;border:1px solid var(--line);border-radius:10px}.kpi-cell.on{background:var(--soft);border-color:var(--accent)}.kpi-n{font-size:24px;font-weight:700;line-height:1.2}
.stats{grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}.stat{padding:16px 18px}.stat-title{font-size:12px;color:var(--muted);font-weight:600}.stat-value{font-size:28px;font-weight:700;letter-spacing:-.02em;margin:4px 0 2px}.stat-sub{font-size:12px;color:var(--muted)}
.stat.ours{border-color:var(--ours);box-shadow:inset 3px 0 0 var(--ours)}.stat.ours .stat-value{color:var(--ours)}
tr.ours td{background:var(--ours-soft);font-weight:600}tr.ours:hover td{background:var(--ours-soft)}
td.share{min-width:150px}td.share span{display:block;font-size:12px}
tbody.grp tr:last-child td{border-bottom:2px solid var(--line)}tbody.grp td[rowspan]{white-space:nowrap}tbody.grp tr.sub td{background:var(--soft);font-weight:700}tbody.grp tr.sub td:first-child{color:var(--muted);font-weight:600}table.compact{min-width:0}.bar{height:6px;border-radius:999px;background:linear-gradient(90deg,var(--accent),var(--ours));opacity:.85;margin-top:4px}td.heat{min-width:48px}.up{color:var(--ok);font-weight:600}.down{color:var(--bad);font-weight:600}
@media (max-width:640px){main{padding:14px 12px 40px}h1{font-size:18px}.stat-value{font-size:24px}.pages a{padding:8px 12px}.grid{grid-template-columns:1fr}}
`;

const LOGO = readFileSync(new URL('./assets/sparrow-logo.png', import.meta.url));

// 머리글: 회사 로고(같은 출처의 정적 파일)와 화면 이름.
const HEADER = '<h1><img class="logo" src="/assets/sparrow-logo.png" alt="SPARROW"><span>경쟁사 모니터링</span></h1>';

type Page = 'deliveries' | 'market' | 'bids';
const PATH: Record<Page, string> = { deliveries: '/deliveries', market: '/market', bids: '/bids' };
const PAGE_LABEL: Record<Page, string> = { deliveries: '납품요구', market: '시장 통계', bids: '입찰공고' };

// extra: 화면별 추가 조회 조건(입찰공고의 수요기관 · 키워드). 빈 값은 싣지 않는다.
function href(page: Page, view: ViewKey, date: string, company: string, extra: Record<string, string> = {}): string {
  const q = [
    `view=${view}`, `date=${date}`, ...(company === '' ? [] : [`company=${encodeURIComponent(company)}`]),
    ...Object.entries(extra).filter(([, v]) => v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`),
  ];
  return `${PATH[page]}?${q.join('&')}`;
}

// 저장된 UTC 시각을 한국 시간(UTC+9, 일광절약시간 없음)으로 보여 준다.
const kst = (iso: string): string => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : `${new Date(ms + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')} 한국시간`;
};

const KIND_LABEL: Record<RunKind, string> = {
  backfill: '백필(체결일자)', daily: '매일 증분(등록일시)', verify: '교차 검증',
  dlvr_backfill: '납품요구 백필(접수일자)', dlvr_daily: '납품요구 매일(접수일자)', dlvr_verify: '납품요구 교차 검증', bid_daily: '입찰공고 매일(공고일시)', award_daily: '낙찰정보 매일(개찰일시)',
};
// 관리 화면의 수집 상태 묶음.
const RUN_GROUPS: { title: string; kinds: RunKind[]; empty: string }[] = [
  { title: '납품요구 수집', kinds: ['dlvr_daily', 'dlvr_verify', 'dlvr_backfill'], empty: '납품요구 수집 기록이 없습니다. <code>npm run collect -- --mode dlvr-backfill</code>로 수집을 먼저 실행하세요.' },
  { title: '입찰공고 수집', kinds: ['bid_daily'], empty: '입찰공고 수집 기록이 없습니다. <code>npm run collect -- --mode bid-daily</code>로 수집을 먼저 실행하세요.' },
  { title: '낙찰정보 수집', kinds: ['award_daily'], empty: '낙찰정보 수집 기록이 없습니다. <code>npm run collect -- --mode award-daily</code>로 수집을 먼저 실행하세요.' },
];

function runLine(run: RunRecord): string {
  const label = { success: '성공', failed: '실패', running: '진행 중(또는 중단됨)' }[run.status];
  const range = run.rangeFrom === run.rangeTo ? run.rangeFrom : `${run.rangeFrom} ~ ${run.rangeTo}`;
  const what = run.kind === 'award_daily'
    ? `수신 ${run.fetched}행 · 키워드 적중 공고 ${run.matched}건 저장`
    : run.kind.startsWith('bid')
    ? `수신 ${run.fetched}건 · 키워드 적중 ${run.matched}건 저장`
    : run.kind.startsWith('dlvr') ? `수신 ${run.fetched}행 · 9개사 납품요구 ${run.matched}행 저장` : `수신 ${run.fetched}건 · 9개사 계약 ${run.matched}건 저장`;
  const detail = `${what} · 호출 ${run.calls}회`;
  return `<div class="runline"><div class="row"><b>${esc(KIND_LABEL[run.kind])}</b><span class="status-${run.status}">${label}</span>
<span>${esc(range)}</span><span class="muted">${esc(kst(run.finishedAt ?? run.startedAt))}</span></div>
<div class="muted">${esc(detail)}${run.note === null ? '' : ` · ${esc(run.note)}`}</div>${run.error === null ? '' : `<div class="status-failed">${esc(run.error)}</div>`}</div>`;
}

// 관리 화면: 수집 종류별 마지막 실행 상태. 접근 제한 없이 화면 위쪽 "관리" 탭으로 들어간다.
function adminPage(runs: Partial<Record<RunKind, RunRecord>>): string {
  const groups = RUN_GROUPS.map((g) => {
    const lines = g.kinds.flatMap((k) => (runs[k] ? [runLine(runs[k])] : []));
    return `<div class="card"><h2>${esc(g.title)}</h2>${lines.length === 0 ? `<div class="muted">${g.empty}</div>` : lines.join('')}</div>`;
  }).join('');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>경쟁사 모니터링 · 관리</title><style>${CSS}</style></head><body><main>
${HEADER}
<div class="pages row">${pagesBar(null, (p) => PATH[p])}</div>
<p class="muted">마지막 수집 상태입니다. 수집은 명령(<code>npm run collect -- --mode …</code>)으로 실행하고, 결과가 여기에 기록됩니다.</p>
${groups}
</main></body></html>`;
}

// 화면 이동 탭(납품요구 · 시장 통계 · 입찰공고 · 관리). active가 null이면 관리 화면이다.
function pagesBar(active: Page | null, linkFor: (p: Page) => string): string {
  const links = (['deliveries', 'market', 'bids'] as Page[])
    .map((p) => `<a class="${p === active ? 'on' : ''}" href="${esc(linkFor(p))}">${PAGE_LABEL[p]}</a>`).join('');
  return `${links}<a class="${active === null ? 'on' : ''}" href="/admin">관리</a>`;
}

function idChips(hasId: boolean, idConflict: boolean): string {
  return [
    // 식별번호가 비어 있으면 목록 안팎을 판정할 수 없다. (목록 밖 행은 저장하지 않으므로 확인 대상 · 목록 밖 태그는 없다.)
    ...(!hasId ? ['<span class="chip warn">제품 정보 없음</span>'] : []),
    ...(idConflict ? ['<span class="chip warn">대조 필요</span>'] : []),
  ].join('');
}

interface Shell {
  page: Page; view: ViewKey; date: string; company: string; companies: { id: string; label: string }[];
  range: { from: string; to: string };
  title: string; summary: string; body: string; note: string;
  // 본문 카드 아래에 이어 붙이는 카드(입찰공고 화면의 낙찰정보 목록), 위에 놓는 영역(입찰 · 낙찰 대시보드).
  after?: string;
  before?: string;
  // 입찰공고 화면처럼 업체 선택 대신 쓰는 조회 조건(선택 상자 HTML)과 그 값(이동 링크에 싣는다). 있으면 업체 선택 · 엑셀 링크는 없고, 빈 문자열이면 조회 조건 자체가 없는 화면(시장 통계)이라 조회 단추도 없다.
  controls?: string; extra?: Record<string, string>;
  // 본문이 자체 카드들을 가질 때 바깥 카드를 두지 않는다.
  bare?: boolean;
  // 기간 탭 목록(기본 일/주/월, 시장 통계는 연 단위까지).
  views?: { view: ViewKey; label: string }[];
  // 제품군 탭(납품요구 · 시장 통계 화면). 없으면 제품군 탭이 없는 화면이다.
  group?: GroupKey;
  // 오늘이 속한 달(YYYY-MM). 이 달 뒤의 달 칸을 흐리게 한다.
  todayMonth?: string;
}

const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];

// 지금 보는 기간을 큰 제목으로: "2026년 12월" + (일: "15일 (화)", 주: "14일 ~ 20일 주"). 연 보기는 "2026년"만.
// 같은 제목 안에서 기준 달(강조할 달 칸)도 정한다: 일은 그 날이 속한 달, 주 · 월은 기간 시작이 속한 달, 연은 없음.
function periodHeader(view: ViewKey, date: string, range: { from: string; to: string }): { title: string; year: string; month: string | null } {
  const [y = '', m = ''] = range.from.split('-');
  if (view === 'year') return { title: `<div class="period-title">${y}년</div>`, year: y, month: null };
  const [dy = '', dm = ''] = date.split('-');
  const dayNo = (iso: string): string => String(Number(iso.slice(8, 10)));
  const monthNo = (iso: string): string => String(Number(iso.slice(5, 7)));
  let sub = '';
  if (view === 'day') sub = `${dayNo(date)}일 (${WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()]})`;
  else if (view === 'week') sub = `${dayNo(range.from)}일 ~ ${range.to.slice(0, 7) === range.from.slice(0, 7) ? '' : `${monthNo(range.to)}월 `}${dayNo(range.to)}일 주`;
  const [py, pm] = view === 'day' ? [dy, dm] : [y, m];
  return { title: `<div class="period-title">${py}년 ${Number(pm)}월${sub === '' ? '' : `<span class="period-sub">${sub}</span>`}</div>`, year: py, month: pm };
}

// 납품요구 · 입찰공고 두 화면의 공통 뼈대: 화면 이동 탭, 기간 선택, 조회 조건(수집 상태는 관리 화면에만 있다).
function shell(s: Shell): string {
  const { page, view, date, company } = s;
  // 제품군 선택은 기간 이동 · 단위 탭 · 화면 이동 · 월 선택 링크에 따라간다(통합이면 싣지 않는다).
  const groupExtra: Record<string, string> = s.group === undefined || s.group === 'all' ? {} : { group: s.group };
  const extra = { ...(s.extra ?? {}), ...groupExtra };
  // 상단 탭: 연 단위가 없는 다른 화면으로는 월 보기로 바꿔 보낸다. 제품군 탭이 있는 화면끼리는 선택한 제품군을 유지한다.
  const pages = pagesBar(page, (p) => href(p, view === 'year' && p !== 'market' ? 'month' : view, date, company, p === 'bids' ? {} : groupExtra));
  const groupTabs = s.group === undefined ? '' : `<nav class="groups row" aria-label="제품군">${GROUP_TABS.map((t) => {
    const link = esc(href(page, view, date, company, { ...(s.extra ?? {}), ...(t.key === 'all' ? {} : { group: t.key }) }));
    return t.key === s.group ? `<a class="on" aria-current="page" href="${link}">${t.label}</a>` : `<a href="${link}">${t.label}</a>`;
  }).join('')}</nav>`;
  const head = periodHeader(view, date, s.range);
  const todayMonth = s.todayMonth ?? '';
  const monthChips = Array.from({ length: 12 }, (_, i) => {
    const mm = String(i + 1).padStart(2, '0');
    const label = `${i + 1}월`;
    if (head.month === mm) return `<b class="on" aria-current="date">${label}</b>`;
    const future = todayMonth !== '' && `${head.year}-${mm}` > todayMonth ? ' class="future"' : '';
    return `<a${future} href="${esc(href(page, 'month', `${head.year}-${mm}-01`, company, extra))}">${label}</a>`;
  }).join('');
  const yearLink = (delta: -1 | 1): string => {
    const y = String(Number(head.year) + delta).padStart(4, '0');
    return esc(view === 'year' ? href(page, 'year', `${y}-01-01`, company, extra) : href(page, 'month', `${y}-${head.month ?? '01'}-01`, company, extra));
  };
  const prevYear = `<a class="year" aria-label="${Number(head.year) - 1}년으로" href="${yearLink(-1)}">‹ ${Number(head.year) - 1}</a>`;
  const nextYear = `<a class="year" aria-label="${Number(head.year) + 1}년으로" href="${yearLink(1)}">${Number(head.year) + 1} ›</a>`;
  // 선택 칸은 월 · 년 보기에만 있다: 월 보기는 1~12월, 년 보기는 "‹ 2025  2026  2027 ›". 일 · 주 보기는 제목만.
  const picker = view === 'month' ? `<nav class="months row" aria-label="월 선택">${prevYear}${monthChips}${nextYear}</nav>`
    : view === 'year' ? `<nav class="months row" aria-label="연 선택">${prevYear}<b class="on" aria-current="date">${head.year}</b>${nextYear}</nav>` : '';
  const period = `<div class="card period">${head.title}<span class="muted">${esc(s.range.from)} ~ ${esc(s.range.to)}</span>${picker}</div>`;
  const tabs = (s.views ?? VIEWS).map((v) => `<a class="${v.view === view ? 'on' : ''}" href="${esc(href(page, v.view, date, company, extra))}">${v.label}</a>`).join('');
  const exportHref = `/export.xlsx?date=${date}${company === '' ? '' : `&company=${encodeURIComponent(company)}`}`;
  const options = [{ id: '', label: '전체 업체' }, ...s.companies]
    .map((c) => `<option value="${esc(c.id)}"${c.id === company ? ' selected' : ''}>${esc(c.label)}</option>`).join('');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>경쟁사 모니터링 · ${esc(s.title)}</title><style>${CSS}</style></head><body><main>
${HEADER}
<div class="pages row">${pages}</div>
${groupTabs}
${period}
<div class="card"><form method="get" action="${PATH[page]}" class="row"><input type="hidden" name="view" value="${view}"><input type="hidden" name="date" value="${esc(date)}">${s.group === undefined || s.group === 'all' ? '' : `<input type="hidden" name="group" value="${s.group}">`}
<span class="tabs row">${tabs}</span>
<span class="nav row"><a href="${esc(href(page, view, shiftOf(view, date, -1), company, extra))}">← 이전</a><a href="${esc(href(page, view, shiftOf(view, date, 1), company, extra))}">다음 →</a></span>
${s.controls ?? `<select name="company" aria-label="업체">${options}</select>`}${s.controls === '' ? '' : '<button type="submit">조회</button>'}
${s.controls !== undefined ? '' : `<a class="dl" href="${esc(exportHref)}" title="고른 날짜가 속한 달 전체를 엑셀로 내려받습니다">엑셀 내보내기</a>`}
<span class="grow"></span><span class="muted">${esc(s.summary)}</span></form></div>
${s.before ?? ''}
${s.bare ? s.body : `<div class="card">${s.body}</div>`}
${s.after ?? ''}
<p class="muted">${s.note}</p>
</main></body></html>`;
}

// 같은 접수일자 · 업체 · 수요기관의 물품(User · Server처럼 나뉜 품목)은 한 묶음으로 보인다(묶는 기준은 groupDeliveries).
// 접수일자 · 업체(제조사) · 수요기관 칸은 묶음에 한 번만 나오고(rowspan), 물품 · 수량 · 단가 · 금액은 물품마다 따로 나오고, 묶음(건) 아래에 합계 행이 하나 붙는다(총 금액만, 단가 합계는 없다; 사람 결정 2026-12-15). 재판매면 판매 업체와 변경 · 취소 표시는 제품 칸에 붙는다(계약방식 · 납품요구번호 열은 사람 결정으로 뺐다).
function deliveriesBody(groups: (DeliveryRow & { sharePct?: number | null })[][], labels: Map<string, string>): string {
  if (groups.length === 0) return '<div class="empty muted">해당 기간에 수집된 납품요구가 없습니다.</div>';
  const body = groups
    .map((group) => {
      const first = group[0] as DeliveryRow;
      const label = (r: DeliveryRow): string => labels.get(r.companyId) ?? r.companyName;
      // 왼쪽 세 칸은 물품 행들과 합계 행까지 걸친다.
      const span = ` rowspan="${group.length + 1}"`;
      const total = group.some((r) => r.amount !== null) ? won(group.reduce((sum, r) => sum + (r.amount ?? 0), 0)) : '-';
      return `<tbody class="grp">${group
        .map((r, i) => {
          // 변경 차수에서 수량이 0이 되면 취소다(실측: 변경 1차에서 수량 0 · 금액 0 · 증감 음수).
          const flags = `${r.finalYn ? '' : '<span class="chip warn">최종 아님</span>'}${r.chgOrd > 0 ? `<span class="chip">변경 ${r.chgOrd}차</span>` : ''}${r.chgOrd > 0 && r.qty === 0 ? '<span class="chip warn">취소(수량 0)</span>' : ''}`;
          const resale = isResale(r, label(r)) ? `<div class="muted">판매: ${esc(r.companyName)}</div>` : '';
          const share = r.sharePct == null ? '' : `<span class="chip">통합 분석권한 ${r.sharePct}% 배분</span>`;
          const product = `${idChips(r.productId !== '', r.idConflict)}<div class="muted">${esc(r.productId)}${r.productName ? ` ${esc(r.productName)}` : ''}</div>${resale}${share}${flags}`;
          const head = i === 0
            ? `<td${span}>${esc(first.receivedDate)}</td><td${span}>${esc(makerName(first, label(first)))}</td><td${span}>${esc(first.demanderName)}<div class="muted">${esc(first.demanderKind)}${first.demanderCode ? ` · ${esc(first.demanderCode)}` : ''}</div></td>`
            : '';
          return `<tr>${head}<td>${product}</td><td class="num">${r.qty === null ? '-' : won(r.qty)}</td><td class="num">${won(r.unitPrice)}</td><td class="num">${won(r.amount)}</td></tr>`;
        })
        .join('')}<tr class="sub"><td colspan="3" class="num">합계</td><td class="num">${total}</td></tr></tbody>`;
    })
    .join('');
  return `<div class="tablewrap"><table><thead><tr><th>접수일자</th><th>업체</th><th>수요기관</th><th>제품</th><th class="num">수량</th><th class="num">단가</th><th class="num">금액(VAT포함)</th></tr></thead>${body}</table></div>`;
}

// 외부 링크는 http(s)만 링크로 만든다(javascript: 같은 값 방어).
const safeLink = (url: string): string =>
  /^https?:\/\//i.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">공고 보기</a>` : '<span class="muted">-</span>';

function bidsBody(rows: BidRow[]): string {
  if (rows.length === 0) return '<div class="empty muted">해당 기간에 수집된 입찰공고가 없습니다.</div>';
  return `<div class="tablewrap"><table><thead><tr><th>공고명</th><th>수요처</th><th class="num">추정가격(원)</th><th>입찰일</th><th>등록마감</th><th>투찰마감</th><th>개찰</th><th>공고 링크</th></tr></thead><tbody>${rows
    .map((r) => {
      const status = r.status === '' || r.status === '일반공고' ? '' : `<span class="chip warn">${esc(r.status)}</span>`;
      const kind = r.workKind === '' ? '' : `<span class="chip">${esc(r.workKind)}</span>`;
      const kws = r.keywords.map((k) => `<span class="chip ok">${esc(k)}</span>`).join('');
      const budget = r.budgetAmount === null ? '' : `<div class="muted">배정예산 ${won(r.budgetAmount)}</div>`;
      return `<tr><td>${esc(r.title)}<div class="muted">${esc(r.bidNtceNo)} · 차수 ${esc(r.bidNtceOrd)}</div>${status}${kind}${kws}</td><td>${esc(r.demanderName)}</td><td class="num">${won(r.estimatedPrice)}${budget}</td><td>${esc(r.bidBegin || '-')}</td><td>${esc(r.regClose || '-')}</td><td>${esc(r.bidClose || '-')}</td><td>${esc(r.opening || '-')}</td><td>${safeLink(r.url)}</td></tr>`;
    })
    .join('')}</tbody></table></div>`;
}

function awardsBody(rows: AwardView[]): string {
  if (rows.length === 0) return '<div class="empty muted">해당 기간에 수집된 낙찰정보가 없습니다.</div>';
  return `<div class="tablewrap"><table><thead><tr><th>공고명</th><th>수요처</th><th class="num">기초금액(원)</th><th>낙찰처</th><th class="num">낙찰금액(원)</th><th>개찰</th><th>공고 링크</th></tr></thead><tbody>${rows
    .map((r) => {
      const result = r.result === '' || r.result === '개찰완료' ? '' : `<span class="chip warn">${esc(r.result)}</span>`;
      const notice = r.linked ? (r.noticeStatus === '' || r.noticeStatus === '일반공고' ? '' : `<span class="chip warn">${esc(r.noticeStatus)}</span>`) : '<span class="chip">공고 미수집(단독)</span>';
      const kws = r.keywords.map((k) => `<span class="chip ok">${esc(k)}</span>`).join('');
      const winner = r.winnerName !== ''
        ? esc(r.winnerName)
        : r.result === '개찰완료' || r.result === '' ? '<span class="muted">낙찰자 미확정</span>' : '<span class="muted">-</span>';
      const rate = r.winnerRate === null ? '' : `<div class="muted">낙찰률 ${esc(r.winnerRate)}%</div>`;
      const estimate = r.estimatedPrice === null ? '' : `<div class="muted">추정가격 ${won(r.estimatedPrice)}</div>`;
      return `<tr><td>${esc(r.title)}<div class="muted">${esc(r.bidNtceNo)} · 차수 ${esc(r.bidNtceOrd)} · 투찰 ${r.bidderCount}곳</div>${result}${notice}<span class="chip">${esc(r.workKind)}</span>${kws}</td><td>${esc(r.demanderName)}</td><td class="num">${won(r.baseAmount)}${estimate}</td><td>${winner}</td><td class="num">${won(r.winnerAmount)}${rate}</td><td>${esc(r.opening || '-')}</td><td>${r.linked ? safeLink(r.noticeUrl) : '<span class="muted">-</span>'}</td></tr>`;
    })
    .join('')}</tbody></table></div>`;
}

export function buildServer(opts: ServerOptions = {}) {
  const app = Fastify({ logger: false });
  app.get('/health', async () => ({ status: 'ok' }));

  // 로고: 고정된 파일 하나만 제공한다(경로 입력을 받지 않는다).
  app.get('/assets/sparrow-logo.png', async (_req, reply) =>
    reply.type('image/png').header('x-content-type-options', 'nosniff').header('cache-control', 'public, max-age=86400').send(LOGO));

  const { db } = opts;
  if (db) {
    const companies = opts.companies ?? [];
    const today = opts.today ?? todayKst;
    const groupConfig = opts.groups ?? loadGroupConfig();
    const BAD_GROUP = '잘못된 제품군입니다 (group: sast|dast|sca, 통합은 group을 쓰지 않습니다)';
    // 주소의 group 값. 통합(없음)은 'all', 모르는 값이나 all 명시는 null(400).
    const readGroup = (q: Record<string, string | undefined>): GroupKey | null => (q['group'] === 'all' ? null : parseGroupKey(q['group']));
    const CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

    const BAD = '잘못된 조회 조건입니다 (view: day|week|month, date: YYYY-MM-DD, company: 목록의 id)';
    // 화면 · 엑셀이 같이 쓰는 조회 조건 검증. 잘못되면 null.
    const parseConditions = (q: Record<string, string | undefined>): { view: PeriodView; date: string; company: string } | null => {
      const view = (q['view'] ?? 'month') as PeriodView;
      const date = q['date'] ?? today();
      const company = q['company'] ?? '';
      try {
        if (!VIEWS.some((v) => v.view === view)) throw new Error('view');
        addDays(date, 0);
        if (company !== '' && !companies.some((c) => c.id === company)) throw new Error('company');
      } catch {
        return null;
      }
      return { view, date, company };
    };

    // 엑셀 내보내기: 고른 날짜가 속한 달 전체(일/주 보기여도) + 업체 선택을 반영한다.
    app.get('/export.xlsx', async (req, reply) => {
      const cond = parseConditions(req.query as Record<string, string | undefined>);
      if (!cond) return reply.code(400).type('text/plain; charset=utf-8').send(BAD);
      const range = periodRange('month', cond.date);
      const month = range.from.slice(0, 7);
      const filter = { ...range, ...(cond.company === '' ? {} : { companyId: cond.company }) };
      const label = cond.company === '' ? null : (companies.find((c) => c.id === cond.company)?.label ?? cond.company);
      const file = await buildWorkbook({ month, companyLabel: label, companyLabels: Object.fromEntries(companies.map((c) => [c.id, c.label])), deliveries: listDeliveries(db, filter) });
      return reply
        .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('content-disposition', `attachment; filename="export_${month}.xlsx"; filename*=UTF-8''${encodeRfc5987(exportFileName(month, label))}`)
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .send(file);
    });

    // 관리 화면: 수집 종류별 마지막 실행 상태(접근 제한 없음).
    app.get('/admin', async (_req, reply) =>
      reply
        .type('text/html; charset=utf-8')
        .header('content-security-policy', CSP)
        .header('x-content-type-options', 'nosniff')
        .send(adminPage(lastRunByKind(db))));

    // 입찰공고 화면: 공고일자 기간(일 · 주 · 월) · 수요기관 · 공고 키워드 조건(낙찰정보도 같은 조건으로 거른다).
    const keywords = opts.keywords ?? [];
    app.get('/bids', async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      const cond = parseConditions({ ...(q['view'] === undefined ? {} : { view: q['view'] }), ...(q['date'] === undefined ? {} : { date: q['date'] }) });
      const demander = q['demander'] ?? '';
      const keyword = q['keyword'] ?? '';
      if (!cond || demander.length > 200 || (keyword !== '' && !keywords.includes(keyword))) {
        return reply.code(400).type('text/plain; charset=utf-8').send('잘못된 조회 조건입니다 (view: day|week|month, date: YYYY-MM-DD, demander: 200자 이하, keyword: 설정의 키워드)');
      }
      const { view, date } = cond;
      const range = periodRange(view, date);
      const inRange = listBids(db, range);
      const awardsInRange = listAwards(db, range);
      const matches = (d: string, k: string[]) => (demander === '' || d === demander) && (keyword === '' || k.includes(keyword));
      const rows = inRange.filter((r) => matches(r.demanderName, r.keywords));
      const awards = awardsInRange.filter((a) => matches(a.demanderName, a.keywords));

      // 대시보드: 일/주/월 건수와 추세 기간 전체를 덮는 범위의 입찰공고 · 낙찰정보에 같은 수요기관 · 키워드 조건을 적용해 집계한다.
      const month = periodRange('month', date);
      const week = periodRange('week', date);
      const trendFrom = trendBuckets(view, date, TREND_COUNT[view])[0]?.from ?? range.from;
      const wide = {
        from: [trendFrom, month.from, week.from, range.from].sort()[0] as string,
        to: [month.to, week.to, range.to].sort().reverse()[0] as string,
      };
      const dashBids: DashItem[] = listBids(db, wide).filter((r) => matches(r.demanderName, r.keywords))
        .map((r) => ({ date: r.noticeDate, demander: r.demanderName, keywords: r.keywords }));
      const dashAwards: DashItem[] = listAwards(db, wide).filter((a) => matches(a.demanderName, a.keywords))
        .map((a) => ({ date: a.opening.slice(0, 10), demander: a.demanderName, keywords: a.keywords }));
      // 키워드를 고르면 키워드별 건수 · 추세도 그 키워드 한 줄로 제한한다(다른 키워드가 함께 든 공고여도).
      const dashboard = dashboardHtml({
        view, date, range, bids: dashBids, awards: dashAwards, keywords: keyword === '' ? keywords : [keyword],
        dataFrom: firstNoticeDate(db), awardFrom: firstAwardDate(db), today: today(),
      });
      // 고른 수요기관이 이 기간에 없어도 선택 상자에 남겨, 기간을 옮겨도 조건이 조용히 바뀌지 않게 한다.
      const demanders = [...new Set([...inRange.map((r) => r.demanderName), ...awardsInRange.map((a) => a.demanderName), ...(demander === '' ? [] : [demander])])].sort();
      const opt = (value: string, label: string, selected: string) => `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`;
      const controls =
        `<select name="demander" aria-label="수요기관">${[opt('', '전체 수요기관', demander), ...demanders.map((d) => opt(d, d, demander))].join('')}</select>` +
        `<select name="keyword" aria-label="공고 키워드">${[opt('', '전체 키워드', keyword), ...keywords.map((k) => opt(k, k, keyword))].join('')}</select>`;
      // 입찰공고 · 낙찰정보 목록은 각각 20개씩 쪽으로 나뉜다. 쪽 번호는 서로 독립이라 한쪽 링크는 다른 쪽 번호를 유지한다.
      const bidPage = paginate(rows, q['page']);
      const awardPage = paginate(awards, q['apage']);
      const pageHref = (bidNo: number, awardNo: number): string => href('bids', view, date, '', { demander, keyword, page: bidNo === 1 ? '' : String(bidNo), apage: awardNo === 1 ? '' : String(awardNo) });
      const bidPager = pagerHtml(bidPage, (n) => pageHref(n, awardPage.page), '건');
      const awardPager = pagerHtml(awardPage, (n) => pageHref(bidPage.page, n), '건');
      const html = shell({
        page: 'bids', view, date, company: '', companies: [], range, title: '입찰공고',
        summary: `${rows.length}건 · 수요기관 ${new Set(rows.map((r) => r.demanderName)).size}곳 · 낙찰 ${awards.length}건`,
        before: dashboard, body: `<h2>입찰공고</h2>${bidsBody(bidPage.items)}${bidPager}`, after: `<div class="card"><h2>낙찰정보</h2>${awardsBody(awardPage.items)}${awardPager}</div>`, controls, extra: { demander, keyword },
        note: '입찰공고는 공고일자, 낙찰정보는 개찰일자 기준이며 공고명에 필터 키워드(대소문자 무시 포함)가 있는 것만 저장합니다. 입찰공고의 금액은 추정가격입니다(요구사항의 "기초금액"은 입찰공고 응답에는 없고 낙찰정보에는 있습니다). 정정 · 재입찰 공고는 차수가 다른 행이고, 낙찰자는 개찰 며칠 뒤에 확정되어 그 전에는 "낙찰자 미확정"으로 보입니다(다시 받으면 갱신). 한 공고에 낙찰자가 여럿(품목별)이면 처음 만난 낙찰자만 보입니다.',
      });
      return reply
        .type('text/html; charset=utf-8')
        .header('content-security-policy', CSP)
        .header('x-content-type-options', 'nosniff')
        .send(html);
    });

    // 시장 통계 화면: 보안 소프트웨어 분류 납품요구 전체(모든 판매 업체)에서 시장 · 스패로우 · 경쟁사 금액과 점유율을 보여 준다.
    // 일/주/월/연 기간은 최초 접수일자 기준이다. 업체 선택은 없고 상위 수요기관은 스패로우 기준이다.
    app.get('/market', async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      // 연 단위는 이 화면에만 있다: 날짜 검증은 공통 함수로 하고 view만 따로 본다(업체 조건은 없다).
      const isYear = q['view'] === 'year';
      const base = parseConditions({ ...(q['view'] === undefined || isYear ? {} : { view: q['view'] }), ...(q['date'] === undefined ? {} : { date: q['date'] }) });
      const cond = base === null ? null : { ...base, view: (isYear ? 'year' : base.view) as ViewKey };
      const ourId = companies.some((c) => c.id === OUR_COMPANY_ID) ? OUR_COMPANY_ID : (companies[0]?.id ?? '');
      if (!cond) return reply.code(400).type('text/plain; charset=utf-8').send(BAD);
      const group = readGroup(q);
      if (group === null) return reply.code(400).type('text/plain; charset=utf-8').send(BAD_GROUP);
      const tab = GROUP_TABS.find((t) => t.key === group);
      const { view, date } = cond;
      const range = rangeOf(view, date);
      // 시장은 확인 대상 제품만이다(보안 소프트웨어 분류 전체가 아니다). 제품군 탭이면 그 제품군 실적으로만 계산한다.
      const companyOf = new Map(companies.map((c) => [c.label, c.id]));
      const load = (r: { from: string; to: string }) => {
        const confirmed = confirmedOnly(listMarket(db, r), companies);
        return tab?.group ? marketByGroup(groupConfig, companyOf, confirmed, tab.group) : confirmed;
      };
      const rows = load(range);
      // 월별 추이는 최신 달부터: 연 단위는 그 해의 달(오늘이 속한 달까지), 그 밖에는 고른 날짜가 속한 달까지 최근 6개월.
      const todayMonth = today().slice(0, 7);
      const months: { month: string; rows: ReturnType<typeof listMarket> }[] = [];
      let trendTitle = '최근 6개월 추이';
      if (view === 'year') {
        const year = date.slice(0, 4);
        trendTitle = `${year}년 월별 추이`;
        for (let m = 12; m >= 1; m--) {
          const month = `${year}-${String(m).padStart(2, '0')}`;
          if (month > todayMonth) continue;
          months.push({ month, rows: load(periodRange('month', `${month}-01`)) });
        }
      } else {
        for (let d = date, i = 0; i < 6; i++, d = shiftPeriod('month', d, -1)) {
          const r = periodRange('month', d);
          months.push({ month: r.from.slice(0, 7), rows: load(r) });
        }
      }
      const { summary, body } = marketBody({ rows, months, companies, ourId, todayMonth, trendTitle, marketName: tab?.group ?? 'AST 도구' });
      const html = shell({
        page: 'market', view, date, company: '', companies: [], range, title: '시장 통계', summary, body, bare: true, views: MARKET_VIEWS, controls: '', group, todayMonth,
        note: '시장은 나라장터쇼핑몰 납품요구 중 보안 소프트웨어 분류(43233205)에서 모니터링 업체의 확인 대상 제품만 모은 것이며(분류 전체가 아닙니다), 직접 계약 · 입찰은 포함하지 않습니다. 제조사는 규격명의 둘째 항목이며 금액은 변경 차수를 반영한 값(취소는 0)입니다. 기간은 최초 접수일자 기준입니다.',
      });
      return reply
        .type('text/html; charset=utf-8')
        .header('content-security-policy', CSP)
        .header('x-content-type-options', 'nosniff')
        .send(html);
    });

    const page: Page = 'deliveries';
    // 첫 화면은 납품요구다(계약 화면은 쓰지 않는다). 주소에 붙은 조회 조건은 그대로 넘긴다.
    app.get('/', async (req, reply) => {
      const q = req.url.indexOf('?');
      return reply.redirect(`${PATH.deliveries}${q < 0 ? '' : req.url.slice(q)}`);
    });
    app.get(PATH[page], async (req, reply) => {
      const cond = parseConditions(req.query as Record<string, string | undefined>);
      if (!cond) return reply.code(400).type('text/plain; charset=utf-8').send(BAD);
      const query = req.query as Record<string, string | undefined>;
      const group = readGroup(query);
      if (group === null) return reply.code(400).type('text/plain; charset=utf-8').send(BAD_GROUP);
      const tab = GROUP_TABS.find((t) => t.key === group);
      const { view, date, company } = cond;
      const range = periodRange(view, date);
      const filter = { ...range, ...(company === '' ? {} : { companyId: company }) };
      const base = { page, view, date, company, companies, range, group, todayMonth: today().slice(0, 7) };

      // 제품군 탭이면 건(묶음)마다 그 제품군 실적으로 다시 계산한 행만 보인다. 통합 탭은 전부 그대로.
      const grouped = groupDeliveries(listDeliveries(db, filter));
      const shown = tab?.group ? deliveriesByGroup(groupConfig, grouped, tab.group) : grouped;
      const rows = shown.flat();
      const total = rows.reduce((sum, r) => sum + (r.amount ?? 0), 0);
      const requests = new Set(rows.map((r) => r.dlvrReqNo)).size;
      const demanders = new Set(rows.map((r) => r.demanderCode || r.demanderName)).size;
      // 한 쪽에 건(묶음) 20개씩. 요약은 쪽과 상관없이 전체 기준이다.
      const paged = paginate(shown, query['page']);
      const groupLink: Record<string, string> = group === 'all' ? {} : { group };
      const pager = pagerHtml(paged, (n) => href(page, view, date, company, { ...groupLink, page: n === 1 ? '' : String(n) }), '건');
      const html = shell({
        ...base, title: '납품요구', summary: `${rows.length}행 · 납품요구 ${requests}건 · 수요기관 ${demanders}곳 · 합계 ${won(total)}원`, body: `${deliveriesBody(paged.items, new Map(companies.map((c) => [c.id, c.label])))}${pager}`,
        note: '납품요구 접수일자 기준이며 한 행이 물품 하나입니다(같은 접수일자 · 업체 · 수요기관의 물품은 한 묶음으로 묶어 보여 주고, 수량 · 단가 · 금액은 물품마다 따로 나오고 묶음 아래에 합계 금액 행이 붙습니다). 변경 차수가 있는 납품요구는 최초 접수일자 기간에 최신 차수의 수량 · 금액으로 보여 줍니다(취소는 수량 0). 나라장터쇼핑몰의 납품요구 정보입니다.' + (tab?.group ? ` ${tab.label} 탭은 한 건에서 산 제품 중 ${tab.label}에 들어가는 것만 보여 줍니다: 플랫폼 · 사용자 계정 · CI/CD는 건에 ${tab.label} 전용 제품이 있을 때 전액, 통합 분석권한은 SAST 20% · DAST 35% · SCA 45%로 배분한 금액입니다(config/product-groups.json). 공통 구성요소는 건에서 산 제품군마다 들어가므로 제품군 금액을 더하면 AST도구통합보다 클 수 있습니다. 엑셀 내보내기는 제품군과 관계없이 전체입니다.` : ''),
      });
      return reply
        .type('text/html; charset=utf-8')
        .header('content-security-policy', CSP)
        .header('x-content-type-options', 'nosniff')
        .send(html);
    });
  }
  return app;
}
