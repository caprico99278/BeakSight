/**
 * 画面のサーバの依存の置き場所（RB-7。テストの再構築の設計書 2 章 6、plan の 6 章 C）。サーバだけで使う。
 * - 画面のサーバの process の中の、データの根（管理データ・資格情報・ターゲット設定・出力の根。ワーカーの cwd）と、監査のワーカーの入口を、ここ 1 か所で決める。
 *   管理データの接続（`control-store`）、ジョブの管理（`audit-jobs`）、資格情報の部品（`credential-runtime`）は、ここから読む。
 * - 本番の値は `productionLocalUiRuntimeOptions` だけが作る（データの根は、このモジュールの場所から決めたリポジトリの root。ワーカーは、
 *   今の版 `<root>/builds/<buildId>/dist/worker/audit-worker.js`）。本番の起動の部品と開発のサーバは、何も入れずに使う（最初に読んだときに本番の値になる）。
 * - SWAP-1（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 2 章）: ワーカーの版は、始めは画面のサーバの起動のときの版。動いている間の組み立ては、
 *   この process の版を変えない・消さない（使用中の印）。
 * - SWAP-2 束 C1（同 7 章）: 組み立てた画面のサーバ（今の版の束から動くもの）だけが、新しい作業を新しい版で始めるための口（`workerVersions`）を渡す。判定はジョブの管理
 *   （`version-swap.ts`・`worker-versions.ts`）。開発のサーバ（束がない）とテストは渡さない（起動のときの版のまま）。印は、この process の終わりまで外さない。
 * - テストだけが `installLocalUiRuntime` で別の根と入口を入れる（最初に読む前だけ。後からは入れ替えられない）。資格情報の部品は、いつも入れた根の本物
 *   （`createCredentialStore(<根>)`。差し替えの口を作らない。秘密の目印の確かめを本物の暗号化のまま行うため）。
 * - 利用者が触れる口（環境変数・引数・設定）からは変えられない（このファイルは `process.env`・`process.argv` を読まない）。本番のコードが
 *   `installLocalUiRuntime` を呼ばないことは、Gate `local-ui-runtime-boundary` が確かめる。
 */
import { isAbsolute, join } from 'node:path';
import type { AuditWorkerVersions } from '../../../../src/control/job/audit-job-manager.js';
import {
  BUILDS_DIRECTORY_NAME,
  BUILD_OUTPUT_DIRECTORY_NAME,
  buildLocationOf,
  claimBuild,
  claimCurrentBuild,
  readCurrentBuild,
  readSwapDigest,
  type BuildVersion,
} from '../../../../src/core/build-versions.js';
import { repositoryRootOf } from './repository-root';

/** 画面のサーバの依存。 */
export interface LocalUiRuntimeOptions {
  /** データの根（絶対パス）。 */
  readonly dataRoot: string;
  /** 監査のワーカーの入口（絶対パス）。 */
  readonly workerPath: string;
  /** 新しい作業を新しい版で始めるための口（組み立てた画面のサーバだけ。なければ、起動のときの版のまま）。 */
  readonly workerVersions?: AuditWorkerVersions;
}

/** 版のフォルダからの、監査のワーカーの入口（`npm run build` の出力）。 */
const WORKER_ENTRY_SEGMENTS = Object.freeze([BUILD_OUTPUT_DIRECTORY_NAME, 'worker', 'audit-worker.js'] as const);

let options: LocalUiRuntimeOptions | null = null;

const workerPathOf = (versionDirectory: string): string => join(versionDirectory, ...WORKER_ENTRY_SEGMENTS);

/** 新しい作業を新しい版で始めるための口。操作画面が版の束から動いていなければ（開発のサーバ・テスト）`undefined`。 */
const workerVersionsOf = (buildsDirectory: string, initial: BuildVersion): AuditWorkerVersions | undefined => {
  const ui = buildLocationOf(import.meta.url);
  return ui === null ? undefined : Object.freeze({
    initial: Object.freeze({ buildId: initial.buildId, digest: readSwapDigest(initial.directory) }),
    localUiDigest: readSwapDigest(join(ui.buildsDirectory, ui.buildId)),
    readCandidate: () => {
      const current = readCurrentBuild(buildsDirectory);
      return current === null ? null : { ...current, digest: readSwapDigest(join(buildsDirectory, current.buildId)) };
    },
    claimWorkerPath: (buildId: string) => {
      const claimed = claimBuild(buildsDirectory, buildId);
      return claimed === null ? null : workerPathOf(claimed.directory);
    },
  });
};

/**
 * 本番の値（リポジトリの root と、今の版のワーカー）。組み立てた版がなければ、ワーカーの入口はない場所になる（古い出力のワーカーを起こさない。ジョブの管理が、
 * 起動できないと記録する）。
 */
export const productionLocalUiRuntimeOptions = (): LocalUiRuntimeOptions => {
  const root = repositoryRootOf(import.meta.url);
  const buildsDirectory = join(root, BUILDS_DIRECTORY_NAME);
  const version = claimCurrentBuild(buildsDirectory);
  const workerVersions = version === null ? undefined : workerVersionsOf(buildsDirectory, version);
  return Object.freeze({
    dataRoot: root,
    workerPath: workerPathOf(version?.directory ?? buildsDirectory),
    ...(workerVersions === undefined ? {} : { workerVersions }),
  });
};

/** この process の依存（入れていなければ、本番の値に決める）。 */
export const localUiRuntimeOptions = (): LocalUiRuntimeOptions => {
  options ??= productionLocalUiRuntimeOptions();
  return options;
};

/** テストだけ: 別の根と入口を入れる（版は入れ替えない）。もう決まっていれば（読んだ後・2 回目）、絶対パスでなければ、誤り（fail-closed）。 */
export const installLocalUiRuntime = (installed: Pick<LocalUiRuntimeOptions, 'dataRoot' | 'workerPath'>): void => {
  if (options !== null) {
    throw new Error('the local UI runtime is already decided');
  }
  if (!isAbsolute(installed.dataRoot) || !isAbsolute(installed.workerPath)) {
    throw new Error('the local UI runtime paths must be absolute');
  }
  options = Object.freeze({ dataRoot: installed.dataRoot.replaceAll('\\', '/'), workerPath: installed.workerPath });
};
