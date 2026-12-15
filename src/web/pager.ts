import { esc } from './html.ts';

// 목록은 한 쪽에 20개씩 보여 준다(사람 결정, 2026-12-15). 자바스크립트 없이 주소의 쪽 번호로 넘긴다.
export const PAGE_SIZE = 20;

export interface Paged<T> {
  items: T[];
  page: number;
  pages: number;
  total: number;
  // 이 쪽이 전체의 몇 번째부터 몇 번째까지인지(1부터, 비었으면 0 · 0).
  from: number;
  to: number;
}

// requested는 주소에서 받은 쪽 번호 문자열이다. 양의 정수가 아니면 1쪽, 마지막 쪽보다 크면 마지막 쪽으로 맞춘다(오류 화면을 만들지 않는다).
export function paginate<T>(all: T[], requested: string | undefined, size = PAGE_SIZE): Paged<T> {
  const total = all.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const asked = typeof requested === 'string' && /^[1-9]\d*$/.test(requested) ? Number(requested) : 1;
  const page = Math.min(asked, pages);
  const start = (page - 1) * size;
  const items = all.slice(start, start + size);
  return { items, page, pages, total, from: items.length === 0 ? 0 : start + 1, to: start + items.length };
}

// 쪽 이동 막대. 쪽이 하나뿐이면 그리지 않는다. 쪽 번호는 처음 · 마지막 · 현재 앞뒤 두 쪽만 보이고 사이는 …로 줄인다.
// hrefFor(n)은 n쪽 주소(이스케이프 전)를 돌려준다.
export function pagerHtml(p: Paged<unknown>, hrefFor: (page: number) => string, unit: string): string {
  if (p.pages <= 1) return '';
  const shown = [...new Set([1, p.pages, ...[-2, -1, 0, 1, 2].map((d) => p.page + d)])].filter((n) => n >= 1 && n <= p.pages).sort((a, b) => a - b);
  const link = (n: number, label: string, rel = ''): string => `<a${rel === '' ? '' : ` rel="${rel}"`} href="${esc(hrefFor(n))}">${label}</a>`;
  const numbers = shown
    .map((n, i) => `${i > 0 && n - (shown[i - 1] as number) > 1 ? '<span class="muted">…</span>' : ''}${n === p.page ? `<b aria-current="page">${n}</b>` : link(n, String(n))}`)
    .join('');
  return `<nav class="pager row" aria-label="쪽 이동"><span class="muted">${p.total}${esc(unit)} 중 ${p.from}–${p.to}</span><span class="grow"></span>${p.page > 1 ? link(p.page - 1, '← 이전', 'prev') : ''}${numbers}${p.page < p.pages ? link(p.page + 1, '다음 →', 'next') : ''}</nav>`;
}
