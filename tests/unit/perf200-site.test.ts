// PERF-04（設計書 `doc/design/2026-11-26-beaksight-perf-04-parallel-page-audit-benchmark-design.md` 1 章の 2。PERF-01 の報告 9 章）: 200 画面の fixture の生成器。
import { describe, expect, it } from 'vitest';
import { generatePerf200Site, perf200GroupPagesOf } from '../../fixtures/perf200-site.js';

describe('PERF-04: the generated 200-page fixture site', () => {
  it('makes the same site from the fixed seed, with the groups A-G of the PERF-01 report and the expected depths of group B', () => {
    const site = generatePerf200Site();
    expect(generatePerf200Site().pages).toEqual(site.pages);
    const counts: Record<string, number> = {};
    for (const page of perf200GroupPagesOf(site)) {
      counts[page.group ?? '-'] = (counts[page.group ?? '-'] ?? 0) + 1;
    }
    expect(counts).toEqual({ A: 60, B: 80, C: 20, D: 15, E: 15, F: 5, G: 5 });
    // B 群: 群ごとに LIGHT と SAME があり、先頭が不完全な群（9・10）は 2 枚目が 1 回目。
    const groupB = site.pages.filter(({ group, role }) => group === 'B' && role === 'PAGE');
    for (let group = 1; group <= 10; group += 1) {
      const members = groupB.filter(({ path }) => path.includes(`/g${String(group).padStart(2, '0')}-`));
      expect(new Set(members.map(({ depth }) => depth))).toEqual(new Set(['FULL', 'LIGHT', 'SAME']));
      expect(members.filter(({ depth }) => depth === 'FULL').length).toBe(group >= 9 ? 2 : 1);
    }
    // 生成した応答がある（群の画面は HTML か 302）。
    expect(perf200GroupPagesOf(site).filter(({ path }) => site.responseOf(path.split('?', 1)[0] ?? path) === null)).toEqual([]);
  });
});
