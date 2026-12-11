// 注入する axe の本文を探す部品（Q21b。Q46 で `src/evidence/accessibility-collector.ts` から移した）。`@axe-core/playwright` の場所を
// 探すので、Playwright のパッケージを参照してよい所（Gate `playwright-import-allowlist`）に置く。
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * Q21b: `from`（module の URL）から直接の依存の `@axe-core/playwright` を探し、その場所から axe-core を探して、圧縮形の本文を読む。
 * axe-core は `@axe-core/playwright` の依存なので、最上位に置かれず入れ子に置かれても、`@axe-core/playwright` が読むものと同じものを読む。
 */
export const readAxeMinifiedSourceFrom = (from: string | URL): string => {
  const axeBuilderEntry = createRequire(from).resolve('@axe-core/playwright');
  const axeCoreMain = createRequire(axeBuilderEntry).resolve('axe-core');
  return readFileSync(join(dirname(axeCoreMain), 'axe.min.js'), 'utf8');
};
