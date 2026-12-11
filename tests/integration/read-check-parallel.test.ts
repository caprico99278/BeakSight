// PERF-07 の R4（設計書 `doc/design/2026-11-26-beaksight-perf-07-read-check-parallel-design.md` 5 章・6 章）: 見るだけの確かめ（本物の `executeReadCheckRun`）の
// 並列度 2（`readCheckParallelism`。テストの依存の注入だけ）を、既存の READ の確かめの fixture と T27e と同じ定義（`read-check-parallel-site.ts`）で確かめる。
// - ログインのない Run（`sessionLostPathPrefix` が null）: P=1 と P=2 の `read-evidence.json` の意味の違い 0（`read-evidence-meaning`）。サーバの記録で、読み取りでない
//   要求が同じ（0）・DELETE 0・レーンの次の画面の前の間隔が設定の最小以上（許容なし）で画面の中は待たない（DEF-340）・秘密の目印が成果物に生で出ない。P=2 は 2 つのまとまりを重ねて読む。
// - 認証付きの Run: 2 系列の持ち越しがなければ P=1（まとまりを重ねずに今の順）。持ち越しがあれば、レーンごとに別のセッション（2 系列）で読み、意味は P=1 と同じ。
// L7 の連鎖（ジョブの管理・ログイン・操作のさがし）は通さない（持ち越しの口 `laneSeriesSeed` に 2 つのセッションの状態を直接渡す。連鎖は `discovery-lane-login`）。
// テストの既定の Chromium（`BEAKSIGHT_TEST_DEFAULT_CHROMIUM=cli` で CLI の起動の設定）。ブラウザは同時に 1 本。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchHeadlessChromium } from '../helpers/chromium.js';
import {
  READ_CHECK_PARALLEL_INTERVAL_MS,
  startReadCheckParallelSite,
  type ReadCheckParallelRun,
  type ReadCheckParallelSite,
} from '../helpers/read-check-parallel-site.js';
import { loadsBreakingTheScreenInterval, mostInOneMinute } from '../helpers/navigation-pacer.js';
import { readEvidenceMeaningDifferences } from '../helpers/read-evidence-meaning.js';

const TIMEOUT_MS = 240_000;
let fixture: ReadCheckParallelSite;
let outputDirectory = '';

/** サーバの記録の確かめ（読み取りだけ・DELETE 0・文書の間隔が最小以上・秘密の目印が出ない）。 */
const expectServerRecord = (run: ReadCheckParallelRun, label: string): void => {
  expect(run.nonReads, label).toEqual([]);
  // DEF-340: 間隔は、レーンの次の画面の前だけ（まとまりの中の READ の URL は待たない。ほかのレーンを待たない）。
  expect(loadsBreakingTheScreenInterval(run.loads, READ_CHECK_PARALLEL_INTERVAL_MS), label).toEqual([]);
  expect(run.loads.map(({ load }) => load).sort(), label).toEqual([
    ...Array.from({ length: 3 }, () => 'NEXT_SCREEN'), ...Array.from({ length: run.documents.length - 3 }, () => 'WITHIN_SCREEN'),
  ]);
  expect(fixture.site.secretValues().filter((marker) => run.text.includes(marker)), label).toEqual([]);
};

/** 2 つ目のまとまりの最初の文書が、1 つ目のまとまりの最後の文書より前に届いたか（重ねて読んだか）。 */
const overlapped = (run: ReadCheckParallelRun): boolean => {
  const paths = run.documents.map(({ path }) => path);
  return paths.indexOf(fixture.groupPaths.second) < paths.lastIndexOf(fixture.groupPaths.first);
};

describe('PERF-07 R4: the READ checks in parallel (P=2) with the real READ check flow', () => {
  beforeAll(async () => {
    outputDirectory = await mkdtemp(join(tmpdir(), 'beaksight-read-check-parallel-'));
    fixture = await startReadCheckParallelSite(() => launchHeadlessChromium(), outputDirectory);
  }, TIMEOUT_MS);

  afterAll(async () => {
    await fixture?.close();
    await rm(outputDirectory, { recursive: true, force: true });
  });

  it('reads a public Run at P=2 with the meaning of P=1, overlapping the groups, with reads only and the interval', async () => {
    const session = fixture.site.issueSession();
    const serial = await fixture.readChecksWith(1, fixture.authenticationFor(session, false));
    const parallel = await fixture.readChecksWith(2, fixture.authenticationFor(session, false));
    console.info(`[DEF-340] most loads in one minute P=1 ${String(mostInOneMinute(serial.loads.map(({ startedAtMs }) => startedAtMs)))},`
      + ` P=2 ${String(mostInOneMinute(parallel.loads.map(({ startedAtMs }) => startedAtMs)))}`);
    console.info(`[PERF-07 R4] public elapsed P=1 ${String(serial.elapsedMs)} ms, P=2 ${String(parallel.elapsedMs)} ms`);
    expect(serial.document.endReason).toBe('COMPLETED');
    expect(readEvidenceMeaningDifferences(serial.meaning, parallel.meaning)).toEqual([]);
    expectServerRecord(serial, 'P=1');
    expectServerRecord(parallel, 'P=2');
    expect(parallel.documents.length).toBe(serial.documents.length);
    expect([overlapped(serial), overlapped(parallel)]).toEqual([false, true]);
  });

  it('reads an authenticated Run at P=1 without the carried series, and on the two series with them, with the meaning of P=1', async () => {
    const { site } = fixture;
    const session = site.issueSession();
    const serial = await fixture.readChecksWith(2, fixture.authenticationFor(session, true));
    const [first, second] = [site.issueSession(), site.issueSession()];
    const carried = await fixture.readChecksWith(2, fixture.authenticationFor(session, true), { first: fixture.stateOf(first), second: fixture.stateOf(second) });
    console.info(`[PERF-07 R4] signed in elapsed no carry ${String(serial.elapsedMs)} ms, carried ${String(carried.elapsedMs)} ms;`
      + ` pages per series ${JSON.stringify([site.adminPagesOf(first), site.adminPagesOf(second)])}`);
    // 持ち越しがなければ、まとまりを重ねずに今の順で読む（P=1）。
    expect(serial.document.endReason).toBe('COMPLETED');
    expect(overlapped(serial)).toBe(false);
    // 持ち越しがあれば、2 つの系列（レーン 0 が系列 1、レーン 1 が系列 2）のセッションで重ねて読む。
    expect([site.adminPagesOf(first) > 0, site.adminPagesOf(second) > 0, overlapped(carried)]).toEqual([true, true, true]);
    expect(readEvidenceMeaningDifferences(serial.meaning, carried.meaning)).toEqual([]);
    expectServerRecord(serial, 'no carry');
    expectServerRecord(carried, 'carried');
  });
});
