import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAGE_SIZE, pagerHtml, paginate } from './pager.ts';

const nums = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

test('paginate: 한 쪽에 20개씩 자르고 몇 번째부터 몇 번째인지 알려 준다', () => {
  assert.equal(PAGE_SIZE, 20);
  const first = paginate(nums(45), undefined);
  assert.deepEqual(first.items, nums(20));
  assert.deepEqual({ page: first.page, pages: first.pages, total: first.total, from: first.from, to: first.to }, { page: 1, pages: 3, total: 45, from: 1, to: 20 });
  const last = paginate(nums(45), '3');
  assert.deepEqual(last.items, [41, 42, 43, 44, 45]);
  assert.deepEqual({ page: last.page, from: last.from, to: last.to }, { page: 3, from: 41, to: 45 });
  // 딱 20개면 한 쪽, 21개면 두 쪽
  assert.equal(paginate(nums(20), undefined).pages, 1);
  assert.equal(paginate(nums(21), undefined).pages, 2);
});

test('paginate: 쪽 번호가 이상하면 조용히 가까운 쪽으로 맞춘다(오류 화면을 만들지 않는다)', () => {
  assert.equal(paginate(nums(45), '99').page, 3); // 너무 큰 쪽 → 마지막 쪽
  for (const bad of ['abc', '0', '-1', '', '1.5', '2abc', undefined]) assert.equal(paginate(nums(45), bad).page, 1, String(bad));
  assert.equal(paginate(nums(45), '99999999999999999999').page, 3);
  // 같은 이름이 주소에 두 번 오면(page=1&page=2) Fastify는 배열로 준다 — 문자열이 아니므로 1쪽이다.
  assert.equal(paginate(nums(45), ['2', '3'] as unknown as string).page, 1);
  const empty = paginate([], '5');
  assert.deepEqual({ items: empty.items, page: empty.page, pages: empty.pages, total: empty.total, from: empty.from, to: empty.to }, { items: [], page: 1, pages: 1, total: 0, from: 0, to: 0 });
});

test('pagerHtml: 한 쪽뿐이면 아무것도 그리지 않는다', () => {
  assert.equal(pagerHtml(paginate(nums(20), undefined), (n) => `/x?page=${n}`, '건'), '');
  assert.equal(pagerHtml(paginate([], undefined), (n) => `/x?page=${n}`, '건'), '');
});

test('pagerHtml: 이전 · 다음 · 쪽 번호 링크와 현재 쪽 표시, 건수 안내', () => {
  const html = pagerHtml(paginate(nums(45), '2'), (n) => `/x?a=1&page=${n}`, '건');
  assert.match(html, /<nav class="pager row" aria-label="쪽 이동">/);
  assert.match(html, /45건 중 21–40/);
  assert.match(html, /<a rel="prev" href="\/x\?a=1&amp;page=1">← 이전<\/a>/);
  assert.match(html, /<a rel="next" href="\/x\?a=1&amp;page=3">다음 →<\/a>/);
  assert.match(html, /<b aria-current="page">2<\/b>/);
  assert.match(html, /<a href="\/x\?a=1&amp;page=1">1<\/a>/);
  assert.match(html, /<a href="\/x\?a=1&amp;page=3">3<\/a>/);
  assert.doesNotMatch(html, /…/);
  // 첫 쪽에는 이전이, 마지막 쪽에는 다음이 없다
  assert.doesNotMatch(pagerHtml(paginate(nums(45), '1'), (n) => `/x?page=${n}`, '건'), /← 이전/);
  assert.doesNotMatch(pagerHtml(paginate(nums(45), '3'), (n) => `/x?page=${n}`, '건'), /다음 →/);
});

test('pagerHtml: 쪽이 많으면 처음 · 마지막 · 현재 주변만 보이고 사이는 …로 줄인다', () => {
  const html = pagerHtml(paginate(nums(400), '10'), (n) => `/x?page=${n}`, '건'); // 20쪽 중 10쪽
  const shown = [...html.matchAll(/<(?:a href|b aria-current="page")[^>]*>(\d+)<\/(?:a|b)>/g)].map((m) => Number(m[1]));
  assert.deepEqual(shown, [1, 8, 9, 10, 11, 12, 20]);
  assert.equal((html.match(/…/g) ?? []).length, 2);
});

test('pagerHtml: 링크 주소는 이스케이프된다', () => {
  const html = pagerHtml(paginate(nums(45), undefined), (n) => `/x?q="><b>&page=${n}`, '건');
  assert.doesNotMatch(html, /"><b>/);
  assert.match(html, /&quot;&gt;&lt;b&gt;&amp;page=2/);
});
