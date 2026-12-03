// PERF-04（設計書 `doc/design/2026-11-26-beaksight-perf-04-parallel-page-audit-benchmark-design.md` 1 章の 4）: 手動の測定だけの Vitest の設定。普通のテストの組
// （ルートの `vitest.config.ts` の project・`tests/suites.ts`）には入れない。流し方は `parallel-page-audit-benchmark.perf.ts` の先頭の説明。
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/perf/**/*.perf.ts'],
    // 200 画面の Run（P=1 で数十分）を 1 本だけ流す。
    testTimeout: 2 * 60 * 60 * 1_000,
    hookTimeout: 60_000,
    maxWorkers: 1,
    fileParallelism: false,
  },
});
