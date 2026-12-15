import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countIn, keywordCounts, keywordTrend, periodTrio, trendBuckets } from './stats.ts';

test('trendBuckets: 일 · 주(월~일) · 월 단위로 오래된 기간부터 n개를 만든다', () => {
  assert.deepEqual(trendBuckets('day', '2026-10-29', 3), [
    { label: '10-27', from: '2026-10-27', to: '2026-10-27' },
    { label: '10-28', from: '2026-10-28', to: '2026-10-28' },
    { label: '10-29', from: '2026-10-29', to: '2026-10-29' },
  ]);
  // 2026-10-29는 목요일 → 이 주는 10-26~11-01
  assert.deepEqual(trendBuckets('week', '2026-10-29', 3), [
    { label: '10-12~', from: '2026-10-12', to: '2026-10-18' },
    { label: '10-19~', from: '2026-10-19', to: '2026-10-25' },
    { label: '10-26~', from: '2026-10-26', to: '2026-11-01' },
  ]);
  assert.deepEqual(trendBuckets('month', '2026-10-29', 3), [
    { label: '2026-08', from: '2026-08-01', to: '2026-08-31' },
    { label: '2026-09', from: '2026-09-01', to: '2026-09-30' },
    { label: '2026-10', from: '2026-10-01', to: '2026-10-31' },
  ]);
  // 연도 경계
  assert.deepEqual(trendBuckets('month', '2027-01-15', 2).map((b) => b.label), ['2026-12', '2027-01']);
});

test('countIn: 기간(양끝 포함) 안의 항목 수', () => {
  const items = [{ date: '2026-10-01' }, { date: '2026-10-15' }, { date: '2026-10-31' }, { date: '2026-11-01' }, { date: '2026-09-30' }];
  assert.equal(countIn(items, { from: '2026-10-01', to: '2026-10-31' }), 3);
  assert.equal(countIn(items, { from: '2026-12-01', to: '2026-12-31' }), 0);
});

test('periodTrio: 고른 날짜 기준 일 · 주 · 월 건수', () => {
  const items = ['2026-10-29', '2026-10-29', '2026-10-27', '2026-10-05', '2026-09-30'].map((date) => ({ date }));
  assert.deepEqual(periodTrio(items, '2026-10-29'), { day: 2, week: 3, month: 4 });
});

test('keywordCounts: 설정 키워드 순서로 세고, 설정에 없는 키워드는 무시한다', () => {
  const items = [{ keywords: ['솔루션', '컨설팅'] }, { keywords: ['솔루션'] }, { keywords: ['AI'] }, { keywords: [] }];
  assert.deepEqual(keywordCounts(items, ['컨설팅', '솔루션', 'SBOM']), [
    { keyword: '컨설팅', count: 1 }, { keyword: '솔루션', count: 2 }, { keyword: 'SBOM', count: 0 },
  ]);
});

test('keywordTrend: 기간별 키워드 건수와 합계 (합계 많은 순, 발생 없는 키워드는 뺀다)', () => {
  const buckets = trendBuckets('day', '2026-10-29', 3);
  const items = [
    { date: '2026-10-27', keywords: ['솔루션'] },
    { date: '2026-10-28', keywords: ['솔루션', '컨설팅'] },
    { date: '2026-10-29', keywords: ['컨설팅'] },
    { date: '2026-10-29', keywords: ['컨설팅', 'AI'] },
    { date: '2026-10-20', keywords: ['솔루션'] }, // 기간 밖
  ];
  const trend = keywordTrend(items, ['솔루션', '컨설팅', 'SBOM'], buckets);
  assert.deepEqual(trend, [
    { keyword: '컨설팅', counts: [0, 1, 2], total: 3 },
    { keyword: '솔루션', counts: [1, 1, 0], total: 2 },
  ]);
});
