// PERF-06 の L7（設計書 `doc/design/2026-11-26-beaksight-perf-06-auth-lane-login-design.md` 3 章・5 章）: 本物のジョブの管理（親の `discoveryLaneLogin` を入）と、
// 本物のワーカーの流れ（点検 → 操作のさがし → READ の段の連鎖・自動ログイン・2 本目のログイン）を同じ process の中でつなぎ（`lane-login-chain.ts`）、スクリプトで
// 送るログインのサイト（`lane-login-site.ts`）を、操作のさがしと READ の並列度 2（依存の注入）で点検する。比べの相手は、2 本目のログインを許さない同じ型の Run（P=1）。
// - 1 人 1 セッションの 3 型: COMPLETED、`P1_SINGLE_SESSION`、ログインの送信 2 回、DEF-200 のし直し 0、意味の違い 0。
// - 複数セッションの 3 型: `P2` で COMPLETED、失効 0、意味の違い 0、READ の段へ 2 系列を持ち越す（PERF-07 R5）。
// - access が期限だけの 1 人 1 セッション: 確かめを通った後の切れから生き残りの系列で COMPLETED（切れた画面は読み直す）、意味の違い 0。
// - 2 本目のログインの失敗: `P1_LANE_LOGIN_FAILED` で COMPLETED。
// - どの場面も、サーバに届いた読み取りでない要求はログインの送信とサイトの refresh だけ（CORS の事前確認を除く）。DELETE 0。資格情報と鍵が記録・checkpoint に
//   生で出ない。
// 1 つの場面が流すまとめて実行は 1 回（P=1 は型ごとに 1 回だけ流し、P=1 の場面と比べの場面で使い回す。Q27b）。
// テストの既定の Chromium（`BEAKSIGHT_TEST_DEFAULT_CHROMIUM=cli` で CLI の起動の設定）。ブラウザは同時に 1 本。
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { DISCOVERY_ARTIFACT_FILE_NAME, DISCOVERY_CHECKPOINT_RELATIVE_PATH, artifactFilePath } from '../../src/core/artifact-layout.js';
import type { CoverageQueueSnapshot } from '../../src/discovery/coverage-queue.js';
import type { DiscoveryDocument } from '../../src/discovery/discovery-result.js';
import { launchHeadlessChromium } from '../helpers/chromium.js';
import { discoveryMeaningDifferences, discoveryMeaningOf, type DiscoveryMeaning } from '../helpers/discovery-meaning.js';
import { runLaneLoginChain, type LaneLoginChainRun } from '../helpers/lane-login-chain.js';
import { oncePerKey } from '../helpers/once-per-key.js';
import {
  LANE_LOGIN_GRANTS,
  LANE_LOGIN_SERVICE_PATHS,
  LANE_LOGIN_VARIANTS,
  startLaneLoginSite,
  type LaneLoginSite,
  type LaneLoginSiteOptions,
  type LaneLoginVariant,
} from '../helpers/lane-login-site.js';
import { READ_METHODS } from '../helpers/leak-places.js';

/** DEF-340: refresh の応答の遅れ（ms。fixture の値）と、READ の確かめの定義を同じ画面に作る数。 */
const SLOW_REFRESH_MS = 1_500;
const READ_CHECK_REPEATS = 2;

interface ChainFacts {
  readonly run: LaneLoginChainRun;
  readonly document: DiscoveryDocument;
  readonly meaning: DiscoveryMeaning;
  readonly decision: string | null;
  readonly loginPosts: number;
  readonly relogins: number;
  readonly nonReads: readonly string[];
  readonly families: readonly string[];
  readonly refusedRefreshes: number;
  readonly secretsInRecords: readonly string[];
}

/**
 * DEF-428: 場面の中で動いているまとめて実行。時間切れの後に残ったものは、その場面の後始末（afterEach）で止め、ジョブの管理が閉じるのを待つ
 * （1 つの process に管理は 1 つだけなので、残すと次の場面が管理を作れない）。
 */
const running = new Set<Promise<LaneLoginChainRun>>();
let stopRunning = new AbortController();

/** サイトの方針と型を替え（Origin は同じ。候補の digest が Origin を含むので、比べる Run は同じサイトで流す）、まとめて実行を 1 回動かし、確かめる事実を集める。 */
async function chainOn(site: LaneLoginSite, siteOptions: LaneLoginSiteOptions, laneLogin: boolean, readCheckRepeats?: number): Promise<ChainFacts> {
  site.reset(siteOptions);
  const workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-lane-login-'));
  try {
    const chain = runLaneLoginChain({
      site, workDirectory, launch: () => launchHeadlessChromium(), laneLogin, parallelism: 2, signal: stopRunning.signal, ...(readCheckRepeats === undefined ? {} : { readCheckRepeats }),
    });
    running.add(chain);
    const run = await chain.finally(() => running.delete(chain));
    const runDirectory = run.discoveryRunDirectory;
    if (runDirectory === null) throw new Error(`the discovery stage did not run: ${JSON.stringify(run.jobStates)}`);
    const checkpointFile = artifactFilePath(runDirectory, DISCOVERY_CHECKPOINT_RELATIVE_PATH);
    const documentText = readFileSync(artifactFilePath(runDirectory, DISCOVERY_ARTIFACT_FILE_NAME), 'utf8');
    const checkpointText = existsSync(checkpointFile) ? readFileSync(checkpointFile, 'utf8') : '{}';
    const document = JSON.parse(documentText) as DiscoveryDocument & { readonly discoveryLanes?: { readonly decision: string } };
    const checkpoint = JSON.parse(checkpointText) as { readonly coverage: CoverageQueueSnapshot; readonly sharedLayoutDigests?: readonly string[] };
    const meaning = discoveryMeaningOf({ document, checkpoint });
    const serviceArrivals = site.arrivals.filter(({ origin }) => origin === 'service');
    return {
      run, document, meaning,
      decision: document.discoveryLanes?.decision ?? null,
      loginPosts: serviceArrivals.filter(({ method, path, search }) =>
        method === 'POST' && path === LANE_LOGIN_SERVICE_PATHS.token && new URLSearchParams(search).get('grant_type') === LANE_LOGIN_GRANTS.password).length,
      relogins: run.parentMessages.filter((message) => message['type'] === 'RELOGIN_STAGE').length,
      nonReads: [...new Set(site.arrivals.filter(({ method, preflight }) => !READ_METHODS.has(method) && !preflight)
        .map(({ origin, method, path, search }) => `${origin} ${method} ${path}${search}`))].sort(),
      families: site.families(),
      refusedRefreshes: site.refusedRefreshes(),
      secretsInRecords: site.secretValues().filter((value) => documentText.includes(value) || checkpointText.includes(value)),
    };
  } finally {
    await rm(workDirectory, { recursive: true, force: true });
  }
}

/** 1 つのサイトで場面を流し、終わったら閉じる。 */
async function withSite(initial: LaneLoginSiteOptions, body: (site: LaneLoginSite) => Promise<void>): Promise<void> {
  const site = await startLaneLoginSite(initial);
  try {
    await body(site);
  } finally {
    await site.close();
  }
}

/** どの場面にも共通の確かめ（終わり方・読み取りでない要求・記録の秘密）。 */
function expectFinished(facts: ChainFacts, label: string): void {
  expect(facts.run.chain?.state, label).toBe('FINISHED');
  expect(facts.run.chain?.stopReason, label).toBeNull();
  expect(facts.run.jobStates, label).toEqual(['AUDIT FINISHED COMPLETE', 'DISCOVERY FINISHED COMPLETE', 'READ_CHECK FINISHED COMPLETE']);
  expect(facts.document.endReason, label).toBe('COMPLETED');
  // 操作のさがしは 4 画面（入口と `/p/` の 3 画面）をどれも読んだ。
  expect(facts.document.pages.filter(({ state }) => state === 'READ').length, label).toBe(4);
  expect(facts.relogins, label).toBe(0);
  const allowed = [
    `service POST ${LANE_LOGIN_SERVICE_PATHS.token}?grant_type=${LANE_LOGIN_GRANTS.password}`,
    `service POST ${LANE_LOGIN_SERVICE_PATHS.token}?grant_type=${LANE_LOGIN_GRANTS.refresh}`,
  ];
  expect(facts.nonReads.filter((line) => !allowed.includes(line)), label).toEqual([]);
  expect(facts.secretsInRecords, label).toEqual([]);
}

describe('PERF-06 L7: the discovery lanes with a login per lane, through the real job manager and worker flow', () => {
  afterEach(async () => {
    if (running.size === 0) return;
    stopRunning.abort();
    await Promise.allSettled(running);
    stopRunning = new AbortController();
  });

  /** 比べの相手（P=1）の Run の型: 3 型と、access が期限だけの ls-rotate。 */
  const ACCESS_ONLY_EXPIRY = 'ls-rotate with access only expiring';
  type ComparedCase = LaneLoginVariant | typeof ACCESS_ONLY_EXPIRY;
  // DEF-340（DEF-339 の確かめ）: 鍵を回す型は、refresh を遅らせ（1.5 秒）、操作さがし（選択肢で段が出るフォーム）と READ（同じ画面の 2 つの定義）に、同じ画面を間隔なしで
  // 続けて読み直させる。1 系列（P=1）でも 2 系列が互いを待たずに読んでも（P=2）、使い終えた鍵を送らない（断り 0・系列の失効 0）。
  const rotates = (key: ComparedCase): boolean => key !== 'cookie-sid' && key !== ACCESS_ONLY_EXPIRY;
  const siteOptionsOf = (key: ComparedCase, policy: 'single' | 'multi'): LaneLoginSiteOptions => {
    if (key === ACCESS_ONLY_EXPIRY) return { policy, variant: 'ls-rotate', accessOnlyExpiry: true };
    return { policy, variant: key, ...(rotates(key) ? { refreshDelayMs: SLOW_REFRESH_MS, stagedForms: true } : {}) };
  };

  /** 型ごとに 1 つのサイト（比べる Run は同じ Origin で流す）。ファイルの終わりに閉じる。 */
  const openSites: LaneLoginSite[] = [];
  const siteOf = oncePerKey(async (key: ComparedCase) => {
    const site = await startLaneLoginSite(siteOptionsOf(key, 'multi'));
    openSites.push(site);
    return site;
  });
  afterAll(async () => {
    await Promise.all(openSites.map((site) => site.close()));
  });

  const chainOf = async (key: ComparedCase, policy: 'single' | 'multi', laneLogin: boolean): Promise<ChainFacts> => {
    const site = await siteOf(key);
    return chainOn(site, siteOptionsOf(key, policy), laneLogin, rotates(key) ? READ_CHECK_REPEATS : undefined);
  };
  /** Q27b: P=1 の Run は型ごとに 1 回だけ流し、P=1 の場面と比べの場面で使い回す（同じサイト・同じ設定）。どの場面を単独で流しても、要る型を流す。 */
  const serialOf = oncePerKey((key: ComparedCase) => chainOf(key, 'multi', false));

  it.each(LANE_LOGIN_VARIANTS)('%s: P=1 reads on one series with one login and never refreshes with a used key', async (variant) => {
    const serial = await serialOf(variant);
    expectFinished(serial, 'P=1');
    expect(serial.decision).toBeNull();
    expect(serial.loginPosts).toBe(1);
    expect([serial.families, serial.refusedRefreshes]).toEqual([['ALIVE'], 0]);
    expect(serial.document.pages.some((page) => page.state === 'READ' && page.reloadedForProbe === true)).toBe(rotates(variant));
  });

  it.each(LANE_LOGIN_VARIANTS)('%s: a single-session site falls back to P=1 on the second login, with the meaning of P=1', async (variant) => {
    const serial = await serialOf(variant);
    const single = await chainOf(variant, 'single', true);
    expectFinished(single, 'single');
    expect(single.decision).toBe('P1_SINGLE_SESSION');
    expect(single.loginPosts).toBe(2);
    expect(discoveryMeaningDifferences(serial.meaning, single.meaning)).toEqual([]);
  });

  it.each(LANE_LOGIN_VARIANTS)('%s: a multi-session site reads at P=2 and carries two series to READ, with the meaning of P=1', async (variant) => {
    const serial = await serialOf(variant);
    const multi = await chainOf(variant, 'multi', true);
    expectFinished(multi, 'multi');
    expect(multi.decision).toBe('P2');
    expect(multi.loginPosts).toBe(2);
    expect([multi.families, multi.refusedRefreshes]).toEqual([['ALIVE', 'ALIVE'], 0]);
    expect(multi.run.readCheckSeriesCarried).toBe(true);
    expect(discoveryMeaningDifferences(serial.meaning, multi.meaning)).toEqual([]);
  });

  it('P=1 on a site whose access only expires finishes', async () => {
    expectFinished(await serialOf(ACCESS_ONLY_EXPIRY), 'P=1');
  });

  it('a single-session site whose access only expires loses the first series after the check, and finishes on the surviving series', async () => {
    const serial = await serialOf(ACCESS_ONLY_EXPIRY);
    const lazy = await chainOf(ACCESS_ONLY_EXPIRY, 'single', true);
    expectFinished(lazy, 'lazy');
    expect(lazy.decision).toBe('P2');
    expect(lazy.loginPosts).toBe(2);
    // 確かめを通った後に、1 本目の系列の refresh が断られた（途中の切れ）。READ の段へは 2 系列を持ち越さない。
    expect(lazy.refusedRefreshes).toBeGreaterThan(0);
    expect(lazy.run.readCheckSeriesCarried).toBe(false);
    expect(discoveryMeaningDifferences(serial.meaning, lazy.meaning)).toEqual([]);
  });

  it('a failed second login keeps the first series and reads at P=1', async () => {
    const failedOptions = { policy: 'multi', variant: 'cookie-sid', failLoginAfter: 1 } as const;
    await withSite(failedOptions, async (site) => {
      const failed = await chainOn(site, failedOptions, true);
      expectFinished(failed, 'failed');
      expect(failed.decision).toBe('P1_LANE_LOGIN_FAILED');
      // 1 本目の系列が生きていると親に知らせた（自動ログインを止めない）。
      expect(failed.run.workerMessages.filter(({ type }) => type === 'LANE_CHECKED')).toMatchObject([{ firstLaneAlive: true }]);
      expect(failed.loginPosts).toBe(2);
      expect(failed.families).toEqual(['ALIVE']);
    });
  });
});
