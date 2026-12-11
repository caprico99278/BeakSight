/**
 * T03: 結合の回で、長いファイル（`SLOW_LONG_TEST_FILES`）を先に始める Vitest の並べ方。
 * Vitest 4 の既定（`BaseSequencer`）は、同じ `sequence.groupOrder` の中を project の名前の順（heavy → integration）に並べ、その中を前の記録の長い順
 * （記録がなければファイルの大きい順）に並べる。作り直した写し（npm ci の直後）には記録がないので、1,000 秒を超えるファイルが 300 本のうち 180 番目ごろに
 * 始まり、回の壁を 300 秒ほど延ばしていた。ここでは、既定の順を土台にして、同じ group の中で長いファイルだけを先頭へ移す（ほかの順は変えない。
 * 流すファイル・並列の数・場面は変えない）。
 */
import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { SLOW_LONG_TEST_FILES } from '../suites.js';

const LONG_FILES: ReadonlySet<string> = new Set(SLOW_LONG_TEST_FILES);

const isLong = (spec: TestSpecification): boolean => LONG_FILES.has(relative(spec.project.config.root, spec.moduleId).split('\\').join('/'));

export class SlowLongFirstSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files);
    // Array.prototype.sort は安定なので、同じ印の中は既定の順のまま。
    return sorted.sort((a, b) => (a.project.config.sequence.groupOrder - b.project.config.sequence.groupOrder) || Number(isLong(b)) - Number(isLong(a)));
  }
}
