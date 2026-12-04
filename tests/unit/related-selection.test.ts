// SLIM-1: 流すテストを選ぶ判断（台帳・通る部品の印・速い組と遅い組）。
import { describe, expect, it } from 'vitest';
import { COMPONENT_TEST_LEDGER } from '../component-test-ledger.js';
import { WINDOWS_COMMAND_LINE_LIMIT, batchesWithinCommandLine, builtProductTestsFor, coversOf, ledgerSelectionOf, splitByGroup } from '../related-selection.js';

const LEDGER = [
  { component: 'src/safety/redact.ts', tests: ['tests/unit/redact.test.ts', 'tests/integration/secrets.test.ts'] },
  { component: 'src/presentation/', tests: ['tests/unit/messages.test.ts'] },
];

describe('SLIM-1: the selection of the related tests', () => {
  it('a changed file in the ledger selects only the tests of its row (a file or everything under a folder)', () => {
    expect(ledgerSelectionOf(['src/safety/redact.ts', 'src/presentation/messages.ts', 'src/core/deadline.ts'], LEDGER)).toEqual({
      matched: ['src/safety/redact.ts', 'src/presentation/messages.ts'],
      tests: ['tests/integration/secrets.test.ts', 'tests/unit/messages.test.ts', 'tests/unit/redact.test.ts'],
    });
    expect(ledgerSelectionOf(['src/safety/redact-more.ts'], LEDGER)).toEqual({ matched: [], tests: [] });
  });

  it('reads the covers mark of a test file', () => {
    expect(coversOf('// header\n// covers: src/discovery/, src/control/job/\nimport x;')).toEqual(['src/discovery/', 'src/control/job/']);
    expect(coversOf('// no mark here\n')).toBeUndefined();
  });

  it('selects a built product test by its covers mark, or by the entry when it has no mark', () => {
    const candidates = [
      { path: 'tests/integration/a-fork.test.ts', covers: ['src/discovery/'], touchesEntry: true },
      { path: 'tests/integration/b-fork.test.ts', covers: ['src/control/job/'], touchesEntry: true },
      { path: 'tests/integration/c-fork.test.ts', covers: undefined, touchesEntry: true },
      { path: 'tests/integration/d-fork.test.ts', covers: undefined, touchesEntry: false },
    ];
    expect(builtProductTestsFor(['src/discovery/probe.ts'], candidates)).toEqual(['tests/integration/a-fork.test.ts', 'tests/integration/c-fork.test.ts']);
  });

  it('splits the tests into the fast and slow groups by the slow list', () => {
    expect(splitByGroup(['b.test.ts', 'a.test.ts', 'b.test.ts', 'c.test.ts'], ['c.test.ts'])).toEqual({ fast: ['a.test.ts', 'b.test.ts'], slow: ['c.test.ts'] });
  });

  // N15: 子の process やパスの文字列で使う部品（伏せる語の検査・起動の部品）は import でたどれないので、台帳で対応するテストを選ぶ。
  it.each([
    ['tools/secret-terms/scan.mjs', 'tests/unit/secret-terms-scan-text.test.ts'],
    ['.claude/hooks/block-secret-terms.mjs', 'tests/unit/secret-terms-claude-hook-write.test.ts'],
    ['tools/launcher/start.mjs', 'tests/unit/root-launcher.test.ts'],
    ['tools/launcher/bootstrap.ps1', 'tests/unit/root-launcher-bootstrap.test.ts'],
    ['beaksight.sh', 'tests/unit/root-launcher-bootstrap.test.ts'],
    ['BeakSight.cmd', 'tests/architecture/root-launcher-files.test.ts'],
  ])('a change of %s selects %s by the ledger', (changed, test) => {
    expect(ledgerSelectionOf([changed], COMPONENT_TEST_LEDGER).tests).toContain(test);
  });

  // N15b: 選んだテストが多くても、Vitest を起こす命令は Windows のコマンドの長さの上限に収め、選んだテストを順を保って全部流す。
  it('splits many selected test files into batches whose command lines fit the Windows limit, keeping every file in order', () => {
    const fixed = ['C:/Program Files/nodejs/node.exe', 'C:/repo/node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1'];
    const files = Array.from({ length: 700 }, (_, index) => `C:/work/BeakSight/tests/integration/selected-related-${index}.test.ts`);
    const lineLength = (args: readonly string[]): number => args.map((arg) => (/\s/u.test(arg) ? arg.length + 2 : arg.length)).reduce((sum, length) => sum + length, args.length - 1);
    expect(lineLength([...fixed, ...files])).toBeGreaterThan(WINDOWS_COMMAND_LINE_LIMIT);
    const batches = batchesWithinCommandLine(fixed, files);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat()).toEqual(files);
    expect(batches.filter((batch) => lineLength([...fixed, ...batch]) >= WINDOWS_COMMAND_LINE_LIMIT)).toEqual([]);
    expect(batchesWithinCommandLine(fixed, files.slice(0, 3))).toEqual([files.slice(0, 3)]);
  });
});
