/**
 * RB-7（再構築の設計書 2 章 6、plan の 6 章 C）: 画面のサーバの依存の置き場所（`apps/local-ui/src/server/local-ui-runtime.ts`）の Architecture Gate。
 * テストが入れるデータの根とワーカーの入口（管理データ・資格情報の場所を変える口）を、本番の入口から使えないことを確かめる。判定は `source-scan.ts`
 * の文字列の走査だけ（近似の検査）。
 * - (1) 入れる口 `installLocalUiRuntime` を呼ぶ製品のコードはない（`src/`・`apps/local-ui/src`・`apps/local-ui/launcher`・`vite.config.ts`）。名前が
 *   現れるのは、定義（owner）と、2 つ目の入口の re-export（`launcher-bridge.ts`）だけ。呼ぶのはテストの起動の入口（`ui-test-launcher.ts`）。
 * - (2) 本番の値を作る `productionLocalUiRuntimeOptions` と、場所からリポジトリの root を決める `repositoryRootOf` を使うのは owner だけ（1 か所）。
 * - (3) owner は、環境変数と起動の引数（`process.env`・`process.argv`）を読まない（利用者が触れる口から根を変えられない）。
 * - (4) ワーカーの入口の本番の値（`audit-worker.js` の名前）を画面のコードに書くのは owner だけ。
 * - (5) 端末のメモリの読み取りの差し替え（ジョブの管理のオプション `machineMemory`）を渡す製品のコードはない。ジョブの管理は、渡されなければ端末の今の値を読む
 *   （REV-PAR の m-5。テストだけが値を差し込む）。
 * - (7)(8) SWAP-1: 今の版を取る所は、owner と起動の部品だけ。開発のサーバは、画面の版の置き場を監視しない。
 * - (9) SWAP-2 束 C1: 入れ替え先の版を取る所は、owner だけ。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  REPOSITORY_ROOT,
  countIdentifier,
  findCallSites,
  loadLocalUiSourceFiles,
  loadSourceFiles,
  loadTypeScriptFilesUnder,
  scanFile,
  scanSource,
  type ScannedSource,
} from './source-scan.js';

const OWNER_PATH = 'apps/local-ui/src/server/local-ui-runtime.ts';
const BRIDGE_PATH = 'apps/local-ui/src/server/launcher-bridge.ts';
const TEST_LAUNCHER_PATH = 'apps/local-ui/tests/helpers/ui-test-launcher.ts';
/** SWAP-1: 今の版を読む部品。 */
const BUILD_VERSIONS_PATH = 'src/core/build-versions.ts';
/** SWAP-1: 今の版を取る関数と、呼んでよい所。 */
const CLAIM_NAME = 'claimCurrentBuild';
const CLAIM_CALLERS: readonly string[] = ['apps/local-ui/launcher/serve.ts', OWNER_PATH];
/** SWAP-2 束 C1: 入れ替え先の版を取る関数。 */
const SWAP_CLAIM_NAME = 'claimBuild';
const VITE_CONFIG_PATH = 'apps/local-ui/vite.config.ts';
const INSTALL_NAME = 'installLocalUiRuntime';
const OWNER_ONLY_NAMES: readonly string[] = ['productionLocalUiRuntimeOptions', 'repositoryRootOf'];
const WORKER_ENTRY_NAME = 'audit-worker.js';
const ARGUMENT_READS = /\bprocess\s*\.\s*(?:env|argv)\b/u;
/** REV-PAR の m-5: 端末のメモリの読み取りの差し替えの口（ジョブの管理のオプション）と、その定義の場所。 */
const MACHINE_MEMORY_OPTION = 'machineMemory';
const JOB_MANAGER_PATH = 'src/control/job/audit-job-manager.ts';

/** 製品のコード（パスと走査の結果）。読み込みは 1 回だけ。 */
const PRODUCTION_FILES: readonly (ScannedSource & { readonly path: string })[] = [
  ...loadSourceFiles(),
  ...loadLocalUiSourceFiles(),
  ...loadTypeScriptFilesUnder('apps/local-ui/launcher'),
  scanFile({ path: VITE_CONFIG_PATH, content: readFileSync(join(REPOSITORY_ROOT, VITE_CONFIG_PATH), 'utf8') }),
];
const owner = PRODUCTION_FILES.find((file) => file.path === OWNER_PATH);

/** (1) 入れる口の名前が現れるファイル（定義と re-export のほか）。 */
const installMentionsOf = (files: readonly (ScannedSource & { readonly path: string })[]): readonly string[] =>
  files.filter((file) => file.path !== OWNER_PATH && file.path !== BRIDGE_PATH && countIdentifier(file.bare, INSTALL_NAME) > 0).map((file) => file.path);

/** (2)(4) owner の外で、owner だけの名前・ワーカーの入口の名前を使うファイル（`<パス>: <名前>`）。 */
const ownerOnlyUsesOf = (files: readonly (ScannedSource & { readonly path: string })[]): readonly string[] =>
  files.filter((file) => file.path !== OWNER_PATH).flatMap((file) => [
    ...OWNER_ONLY_NAMES.filter((name) => findCallSites(file.bare, name).length > 0),
    ...(file.path.startsWith('apps/local-ui/src/') && file.literals.some((literal) => literal.includes(WORKER_ENTRY_NAME)) ? [WORKER_ENTRY_NAME] : []),
  ].map((name) => `${file.path}: ${name}`));

const sample = (path: string, content: string): ScannedSource & { readonly path: string } => scanFile({ path, content });

describe('local-ui-runtime-boundary: the data root and the worker entry are installed only by the test launcher', () => {
  it('(1) no production code calls installLocalUiRuntime; the bridge only re-exports it and the test launcher calls it', () => {
    expect(installMentionsOf(PRODUCTION_FILES)).toEqual([]);
    const bridge = PRODUCTION_FILES.find((file) => file.path === BRIDGE_PATH);
    expect(findCallSites(bridge?.bare ?? '', INSTALL_NAME)).toEqual([]);
    expect(findCallSites(scanSource(readFileSync(join(REPOSITORY_ROOT, TEST_LAUNCHER_PATH), 'utf8')).bare, INSTALL_NAME)).toHaveLength(1);
    // 近似の検査が呼び出しを見つけること（launcher の中の呼び出し）。
    expect(installMentionsOf([sample('apps/local-ui/launcher/serve.ts', `bridge.${INSTALL_NAME}({ dataRoot, workerPath });`)])).toEqual(['apps/local-ui/launcher/serve.ts']);
  });

  it('(2)(4) the production values and the worker entry name are in the owner only', () => {
    expect(ownerOnlyUsesOf(PRODUCTION_FILES)).toEqual([]);
    expect(OWNER_ONLY_NAMES.every((name) => findCallSites(owner?.bare ?? '', name).length > 0)).toBe(true);
    expect(owner?.literals.some((literal) => literal.includes(WORKER_ENTRY_NAME))).toBe(true);
    expect(ownerOnlyUsesOf([
      sample('apps/local-ui/src/server/audit-jobs.ts', "const path = join(root, 'dist', 'worker', 'audit-worker.js');"),
      sample('apps/local-ui/src/server/control-store.ts', 'const root = repositoryRootOf(import.meta.url);'),
    ])).toEqual(['apps/local-ui/src/server/audit-jobs.ts: audit-worker.js', 'apps/local-ui/src/server/control-store.ts: repositoryRootOf']);
  });

  // REV-PAR の m-5: 本番の入口（画面のサーバのジョブの管理 `localUiAuditJobs`）は、端末のメモリの読み取りを差し替えず、ジョブの管理の既定（端末の今の値）を使う。
  it('(5) no production code passes machineMemory; the job manager defaults to the machine values', () => {
    const passes = (files: readonly (ScannedSource & { readonly path: string })[]): readonly string[] =>
      files.filter((file) => file.path !== JOB_MANAGER_PATH && countIdentifier(file.bare, MACHINE_MEMORY_OPTION) > 0).map((file) => file.path);
    expect(passes(PRODUCTION_FILES)).toEqual([]);
    expect(PRODUCTION_FILES.find((file) => file.path === JOB_MANAGER_PATH)?.code).toContain('options.machineMemory ?? readMachineMemory');
    expect(passes([sample('apps/local-ui/src/server/audit-jobs.ts', 'createAuditJobManager({ database, machineMemory: () => memory });')]))
      .toEqual(['apps/local-ui/src/server/audit-jobs.ts']);
  });

  // PERF-09 G5（設計書 `2026-11-26-beaksight-perf-09-lane-governor-design.md` 7 章の 1）: 本番のジョブの管理は、操作のさがしの 2 本目のログインを入れる。
  it('(6) the production job manager of the local UI turns the second login of the discovery on', () => {
    const jobs = PRODUCTION_FILES.find((file) => file.path === 'apps/local-ui/src/server/audit-jobs.ts');
    expect(jobs?.code).toMatch(/createAuditJobManager\(\{[^}]*\bdiscoveryLaneLogin: true\b/su);
  });

  // SWAP-1: 起動のときに 1 回だけ版を取る所は、owner（ワーカーの版）と起動の部品（画面の版）だけ（動いている間に取り直す所を足さない）。
  it('(7) only the owner and the launcher claim the current build version', () => {
    const callersOf = (files: readonly (ScannedSource & { readonly path: string })[]): readonly string[] =>
      files.filter((file) => file.path !== BUILD_VERSIONS_PATH && findCallSites(file.bare, CLAIM_NAME).length > 0).map((file) => file.path).sort();
    expect(callersOf(PRODUCTION_FILES)).toEqual(CLAIM_CALLERS);
    expect(callersOf([sample('src/control/job/audit-job-manager.ts', `const build = ${CLAIM_NAME}(directory);`)])).toEqual(['src/control/job/audit-job-manager.ts']);
  });

  // SWAP-2 束 C1: 入れ替え先の版を取る所は owner だけ（ジョブの管理には、owner の口 `workerVersions` だけを渡す）。
  it('(9) only the owner claims a version to swap to, and the job manager gets the ports of the owner', () => {
    const callersOf = (files: readonly (ScannedSource & { readonly path: string })[]): readonly string[] =>
      files.filter((file) => file.path !== BUILD_VERSIONS_PATH && findCallSites(file.bare, SWAP_CLAIM_NAME).length > 0).map((file) => file.path);
    expect(callersOf(PRODUCTION_FILES)).toEqual([OWNER_PATH]);
    expect(callersOf([sample('src/control/job/worker-versions.ts', `const build = ${SWAP_CLAIM_NAME}(directory, buildId);`)])).toEqual(['src/control/job/worker-versions.ts']);
    expect(PRODUCTION_FILES.find((file) => file.path === 'apps/local-ui/src/server/audit-jobs.ts')?.code).toContain('const { workerVersions } = localUiRuntimeOptions();');
  });

  // SWAP-1（レビューの I-1）: 開発のサーバの監視が組み立ての途中のフォルダを開くと、Windows では版の名前への変更が失敗する。
  it('(8) the development server does not watch the build versions of the UI', () => {
    const config = PRODUCTION_FILES.find((file) => file.path === VITE_CONFIG_PATH);
    expect(config?.code).toMatch(/watch:\s*\{\s*ignored:\s*\[`\*\*\/apps\/local-ui\/\$\{BUILDS_DIRECTORY_NAME\}\/\*\*`\]/u);
  });

  // SWAP-1: 版を決める部品（`src/core/build-versions.ts`）も同じ（利用者が版を選べる口を作らない）。
  it('(3) the owner and the build version reader read neither the environment variables nor the command arguments', () => {
    expect(ARGUMENT_READS.test(owner?.code ?? 'process.env')).toBe(false);
    expect(ARGUMENT_READS.test(PRODUCTION_FILES.find((file) => file.path === BUILD_VERSIONS_PATH)?.code ?? 'process.env')).toBe(false);
    expect(ARGUMENT_READS.test(scanSource('const root = process.env.ROOT;').code)).toBe(true);
  });
});
