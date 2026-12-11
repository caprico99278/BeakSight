/**
 * 監査の中核（Task 24 の設計書 3 章、4.1。T24a）: `run` のコマンドから、CLI の表示を除いた部分を切り出したもの。CLI（`run-command.ts`）と
 * ワーカー（Task 24 の 4.2）で共用する。新しい実行の経路は作らない（Run の実行は `RunCoordinator`、判定は `run-checkpoint.ts`）。
 *
 * 段の順（今の `run` のコマンドと同じ。中断した Run の再開の設計書 4.7、4.7.1）:
 * 0. 出力先の監査中の印（SPEC-2、DEF-057。`src/core/run-exclusion.ts` の `acquireRunExclusion`。OS が持ち主の終わりと同時に放す排他）を取る。
 *    別の起動が持っていれば `RUN_ACTIVE`（終了コード 4。`startNew` でも同じ）。Run も出力も作らない。印は、Run の終わり（出力と保存の終わり方の
 *    後）まで持ち、例外の経路と、Run を始めずに終わる経路でも、必ず離す。印を持てたかを決められなかったときは、保存のセッションを始めない（止まる側）。
 * 1. `startNew` でなければ、途中の Run を選ぶ（`chooseRunToResume`）。版が違えば `VERSION_MISMATCH`（終了コード 4）。
 * 2. 再開の判断と開始の知らせ（設定が違う、壊れた保存）を、観測の口 `onRunStarting` に渡す。
 * 3. 保存のセッションを作り、Run Coordinator に、保存のセッション、再開の入力、止める印を渡して、Run を実行する。保存のセッションが始まると、
 *    観測の口 `onRunStarted` に、Run の ID、Run のディレクトリ、再開の判断を渡す。
 * 4. Run の後:
 *    1. `RunDirectoryUnavailableError` なら `RUN_DIRECTORY_UNAVAILABLE`（終了コードは、確定した Run の Run Status のとおり）。
 *    2. `RunResumeUnavailableError` なら `RESUME_UNAVAILABLE`（終了コード 4）。
 *    3. ほかの例外なら、保存の終わり方が `ABANDON` のときに `abandon()` を呼んでから、例外をそのまま返す（呼び出し側が扱う）。
 *    4. 出力を書く（`writeAuditRunOutputs`）。失敗したら、保存の終わり方に従ってから、例外をそのまま返す。
 *    5. 保存の終わり方に従い（失敗は警告の値として結果に入れる）、`RAN` を返す（終了コードは、書き出した後の Run Status のとおり）。
 *
 * 中核は、日本語の文を書かず、出力先（標準出力、標準エラー）も持たない。結果は、閉じた一覧の `kind` と、外から要る値だけを持つ。CLI の表示は、
 * 結果と観測の口の値から、今と同じ行を組み立てる。
 * 観測の口（`AuditRunObserver`）は、どれも任意である。口の例外と、口が返した Promise の reject は、握りつぶして監査を止めない（Run Coordinator の
 * `onProgress` と同じ扱い）。口は待たない。
 * 判定（ロック、再開できるか、設定、版、選び方、保存の終わり方）は、`run-checkpoint.ts` と Run Coordinator の関数を呼ぶだけで、ここには書かない。
 * ファイルの読み書きと削除は、`ArtifactWriter` に任せる（ARCH08）。
 * 認証つきの Run（`AuditRunDependencies.authentication`）では、この Run の書き手を、URL の秘密を伏せる書き手にする（T25f。`writerFor`）。保存と
 * 最後の出力のすべてを、同じ書き手で書く。
 */
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { launchChromium } from '../browser/chromium-launch.js';
import type { AuditConfig } from '../config/types.js';
import {
  DEBUG_TIMING_OFF, measureRunFinish, measuredRunFinishChunks, type DebugTimingLog, type DebugTimingSwitch,
} from '../core/debug-timing.js';
import type { NavigationPacer } from '../crawl/navigation-pacer.js';
import type {
  AuditRunResult, RunFinishingProgress, RunId, RunExecutionAutomaticRelogin, RunProgressReport, RunStatus,
} from '../core/contracts.js';
import type { RunPages } from '../core/run-page-store.js';
import {
  artifactFilePath,
  isPortableRelativeArtifactPath,
  listCheckpointRunDirectories,
  runArtifactDirectory,
} from '../core/artifact-layout.js';
import { CHECKED_WRITE_SCREENS_SCOPE, type AuditPageScopeKind } from '../core/audit-page-scope.js';
import { errorCodeOf } from '../core/errors.js';
import { acquireRunExclusion } from '../core/run-exclusion.js';
import { createSha256FingerprintOfChunks, isRunId } from '../core/ids.js';
import type { ObservationWindows } from '../core/observation-windows.js';
import { PRODUCTION_RUN_LANES, type RunLanes } from '../core/run-lane-governor.js';
import type { RunStageCarry } from './audit-stage-run.js';
import { effectiveRunConfigOf, runCheckpointAuthenticationOf, type RunAuthentication } from './authenticated-run.js';
import { readPlaywrightVersion, readToolVersion } from './environment.js';
import type { BrowserLauncher, BrowserLease } from './preflight.js';
import {
  checkRunCheckpointConsistency,
  checkRunCheckpointPageConsistency,
  decideRunResumption,
  runVersionDifferences,
  selectRunToResume,
  type RunCheckpointAuthentication,
  type RunResumeCandidate,
  type RunResumptionDecision,
  type RunVersionDifference,
} from './run-checkpoint.js';
import {
  RunCheckpointSession,
  type RunCheckpointSessionOptions,
  type RunCheckpointSessionStart,
  type RunCheckpointSessionStartOptions,
} from './run-checkpoint-session.js';
import { restoredRunPagesCollector } from './run-crawl/restored-run-pages.js';
import {
  RunCoordinator,
  RunDirectoryUnavailableError,
  RunResumeUnavailableError,
  excludedCrawlCandidateOf,
  type RunCoordinatorCheckpointConclusion,
  type RunCoordinatorDependencies,
  type RunCoordinatorResumeInput,
  type RunHandoverPort,
  type RunNotice,
  type RunResumeUnavailableReason,
} from './run-coordinator.js';
import { ArtifactWriteError, ArtifactWriter } from '../report/artifact-writer.js';
import type { ArtifactFileExists, BundleArtifactFiles } from '../report/artifact-references.js';
import { prepareChatGptBundleParts, type PreparedChatGptBundle, type ReadArtifactFile } from '../report/chatgpt-bundle.js';
import { renderHtmlReportChunks } from '../report/html-report.js';
import { reportSummaryDocumentOf } from '../report/report-summary.js';
import { createPublishedReportViewModelAssembly, type PublishedReportViewModelAssembly, type RunSummaryView } from '../report/view-model.js';
import { createAuditRunSafetyLedger } from '../safety/safety-ledger.js';
import { RUN_UNAVAILABLE_EXIT_CODE, exitCodeForRunStatus } from '../core/exit-codes.js';
import { SYSTEM_CLOCK, type Clock } from '../core/clock.js';

// ---------------------------------------------------------------------------------------------------------------
// 依存と指定
// ---------------------------------------------------------------------------------------------------------------

/**
 * Run を行う部品（本番は `RunCoordinator`）。MEM-3b: 確定した Run のページは、置き場所でも配列でもよい（テストの差し替えは配列を返す）。
 */
export interface AuditRunCoordinator {
  run(): Promise<AuditRunResult<RunPages>>;
  checkpointConclusion(): RunCoordinatorCheckpointConclusion;
  /** Q45（DEF-427）: Run の測りの記録の口（`run()` の後の終わりの処理の段を書く。テストの差し替えは省略してよい＝測らない）。 */
  debugTimingLog?(): DebugTimingLog;
}

/** 監査の中核に注入するもの（本番の既定値は `PRODUCTION_RUN_DEPENDENCIES`）。CLI の `RunCommandDependencies` と同じものである。 */
export interface AuditRunDependencies {
  /** Chromium を起動する関数。 */
  readonly launchBrowser: BrowserLauncher;
  /** RB-5: ワーカーの Browser の lease（ワーカーだけが渡す。Run Coordinator の `browserLease`）。CLI の本番の値は持たない。 */
  readonly browserLease?: BrowserLease | undefined;
  /** 時計（Q18b。本番は `SYSTEM_CLOCK`）。時刻は `date()`、期限と実行時間は `now()`。 */
  readonly clock: Clock;
  /**
   * Run Coordinator を作る関数（テスト用の差し替え口。R17r の Minor-2）。省略すると `new RunCoordinator(dependencies)`。
   * 本番の `run` が、確定した Run を書き出すことと、Run の後に保存の終わり方（`checkpointConclusion()`）に従うことを、テストで確かめるために使う。
   */
  readonly createRunCoordinator?: (dependencies: RunCoordinatorDependencies) => AuditRunCoordinator;
  /**
   * 止める印（中断した Run の再開の設計書 4.6.1）。省略すると、止めない。Run Coordinator に、そのまま渡す（CLI はシグナル、ワーカーは
   * 止める要求とつなぐ）。
   */
  readonly stopSignal?: AbortSignal | undefined;
  /**
   * 認証つきの Run の指定（Task 25 の設計書 4.4 と、変更履歴の 2026-10-10 の T25d の Blocker の行の (1)。T25d）。ワーカーが、ログインの段の後に
   * 渡す（秘密はメモリだけ）。Run Coordinator に、そのまま渡す。渡したときは、再開の比べ（設定の違い）に、認証つきの Run の有効な設定
   * （`effectiveRunConfigOf`。`audit.interactions` が false）を使う（Run Coordinator が保存する有効な設定と同じ形にして、止まった Run を
   * 再開できるようにする）。省略すると、今と完全に同じ（CLI は渡さない）。
   * T25f: Run のディレクトリの書き出し（`ArtifactWriter`。保存、最後の出力）は、URL の秘密を伏せる書き手（`urlSecretRedaction: true`。
   * Task 25 の設計書 4.6）にする。T44g: 渡さないとき（公開監査）も同じ書き手にする。
   */
  readonly authentication?: RunAuthentication | undefined;
  /**
   * 外から渡す、ページの読み込みの間隔を守る部品（CCX-22。CC-085）。ワーカーが、自動ログインの段と同じものを渡す。Run Coordinator に、そのまま
   * 渡す（使い方と、再開のときに使わないことは `RunCoordinatorDependencies.navigationPacer`）。省略すると、今と完全に同じ（CLI は渡さない）。
   */
  readonly navigationPacer?: NavigationPacer | undefined;
  /**
   * 待つ関数（DEF-141。テストの差し替え口）。Run Coordinator の `sleep` に、そのまま渡す（読み込みの間隔、サイトの不調の確かめ直し、承認したサービスの
   * Origin への要求の 1 分あたりの上限の待ち）。省略すると本番の待ち（CLI とワーカーは渡さない）。テストは `now` と組にして、待ちを短くする。
   */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  /**
   * RB-2（TEST-TIME-B）: テストだけ。観察の窓の一式。Run Coordinator に、そのまま渡す。省略すると本番の値（CLI と本番の Run の依存 `PRODUCTION_RUN_DEPENDENCIES`
   * は渡さない。ワーカーは process の組み立てのテストだけの口からだけ渡す）。
   */
  readonly observationWindows?: ObservationWindows | undefined;
  /**
   * PERF-09 G5（設計書 `2026-11-26-beaksight-perf-09-lane-governor-design.md` 2 章・7 章）: 段の並列度の求め（求める並列度と governor）。本番の入口は
   * `PRODUCTION_RUN_LANES`（天井 4、本物の読み取り）。Run Coordinator の `pageWorkParallelism`・`runLaneGovernor` に渡し、ワーカーは操作のさがしと READ の段にも渡す。
   * 適格の関数が認証付きなどを今どおり絞る。省略すると、今と同じ固定（P=1）。
   */
  readonly runLanes?: RunLanes | undefined;
  /**
   * FM2d（設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 3A.1）: まとめて実行の段の持ち越し（`RunStageCarry`）。ワーカーが渡す。Run Coordinator に、
   * そのまま渡す（使い方は `RunCoordinatorDependencies.stageCarry`）。メモリの中だけで、成果物・保存・ログに書かない。省略すると、今と完全に同じ（CLI は渡さない）。
   */
  readonly stageCarry?: RunStageCarry | undefined;
  /**
   * DBG-1（設計書 `2026-11-20-beaksight-discovery-skip-and-debug-timing-design.md` 2.2）: 測りの記録の入切を読む口（起動の入口が作る）。Run Coordinator に、
   * そのまま渡す（Run の始めに 1 回呼ぶ）。省略すると切。
   */
  readonly debugTimingSwitch?: DebugTimingSwitch | undefined;
  /**
   * SWAP-2 B2（設計書 `2026-11-30-beaksight-live-version-swap-design.md` 7 章）: 引き継ぎの口。ワーカーが、引き継げる点検の段だけで渡す。Run Coordinator に、そのまま
   * 渡す（保存を始められない Run には渡さない）。省略すると、今と完全に同じ（CLI は渡さない）。
   */
  readonly handover?: RunHandoverPort | undefined;
}

/** 監査の中核の指定（CLI の引数から決まるもの）。 */
export interface AuditRunOptions {
  /** `--new` を付けた（途中の Run を探さずに、新しい Run を始める。中断した Run の再開の設計書 4.7）。 */
  readonly startNew: boolean;
  /**
   * PRE42-BN（2026-10-24 のユーザーの判断）: 画面のジョブのプロファイルの名前（ワーカーが `START` の `profileName` から入れる）。ChatGPT 用バンドルの
   * ファイル名だけに使う（`writeAuditRunOutputs` → `ArtifactWriter.writePresentation`）。成果物の中身と、再開の比べには使わない。省略（CLI の実行）は、
   * 名前の部分のない今の形。
   */
  readonly profileName?: string | undefined;
  /**
   * OP-H（撮影 UI-W4 の 3）: 画面の点検で、この Run（監査の段）の後に登録・更新を試す、チェックした画面の数（ワーカーが `START` の `chain.writeScreenCount`
   * から入れる）。報告のまとめの 1 行だけに使う（`buildReportViewModel` の事実）。成果物の `run.json` と、再開の比べには使わない。省略（CLI の実行、チェックの
   * ない点検）は、今の報告のまま。
   */
  readonly plannedWriteScreenCount?: number | undefined;
  /**
   * DEF-200（設計書 `2026-11-04-beaksight-login-session-design.md` 3.4）: ログインの切れの後に、自動ログインでログインし直して自動で始めた実行の印と回数（ワーカーだけが
   * 入れる）。この実行の記録（保存と `run.json`）に残す。省略（CLI の実行、ふつうの開始）は今のまま。
   */
  readonly automaticRelogin?: RunExecutionAutomaticRelogin | undefined;
  /**
   * WSO: 「チェックした画面だけ」の点検で読む画面の URL（ワーカーが `START` の `chain.checkedScreenPages` から入れる）。Run Coordinator の `pageScope` にそのまま
   * 渡し、再開する Run は同じ範囲の Run から選ぶ。省略（CLI の実行、サイトの全部の画面の点検）は今のまま。
   */
  readonly pageScope?: readonly string[] | undefined;
  /**
   * SWAP-2 B2（設計書 `2026-11-30-beaksight-live-version-swap-design.md` 7 章）: 続ける Run の ID（ワーカーが `START` の `resumeRunId` から入れる）。選んだ結果がその Run の
   * `RESUME` でなければ、新しい Run を始めず、保存も変えずに `RESUME_UNAVAILABLE` で終える（版が違えば、今の `VERSION_MISMATCH`）。省略（CLI の実行、ふつうの開始）は
   * 今のまま。
   */
  readonly resumeRunId?: RunId | undefined;
}

/** 監査の中核の指定の既定値（`--new` なし）。 */
export const DEFAULT_AUDIT_RUN_OPTIONS: AuditRunOptions = Object.freeze({ startNew: false });

/**
 * 本番の依存（Playwright の Chromium と、実際の時計）。Chromium は、CLI の起動の設定（`chromiumLaunchOptions`。channel、ページの先読みを
 * 止める引数、Playwright の既定のシグナルの処理を止める指定）で起動する。設定の値と理由は、`src/browser/chromium-launch.ts` の1か所に置く
 * （中断した Run の再開の設計書 4.7、4.10、サイトへの負荷の制御の設計書 4.9）。EL-12: 起動は、外部のアプリの起動を止める起動の部品
 * （`launchChromium`。一時のプロファイルの設定と自己検査）で行う。
 */
export const PRODUCTION_RUN_DEPENDENCIES: AuditRunDependencies = Object.freeze<AuditRunDependencies>({
  launchBrowser: (options) => launchChromium({ headless: options.headless }),
  clock: SYSTEM_CLOCK,
  // PERF-09 G5: 段の並列度は自動（天井 4。端末のメモリ・CPU と減速で上げ下げする）。
  runLanes: PRODUCTION_RUN_LANES,
});

// ---------------------------------------------------------------------------------------------------------------
// 結果と観測の口
// ---------------------------------------------------------------------------------------------------------------

/**
 * 再開の判断の種類の閉じた一覧。
 * - `NEW_RUN`: 新しい Run を始める（`startNew`、途中の Run がない、設定が違う、壊れた保存、再開できない保存）。
 * - `RESUME`: 途中の Run を、続きから再開する（`decideRunResumption` の `RESUME`）。
 * - `FINALIZE_ONLY`: 違反を検出した後の途中の Run なので、新しいページを監査せずに、最後の処理だけを行う（`decideRunResumption` の値）。
 */
export const AUDIT_RUN_RESUME_DECISION_KINDS = Object.freeze([
  'NEW_RUN',
  'RESUME',
  'FINALIZE_ONLY',
] as const satisfies readonly ('NEW_RUN' | Exclude<RunResumptionDecision, 'NOT_RESUMABLE'>)[]);
export type AuditRunResumeDecisionKind = (typeof AUDIT_RUN_RESUME_DECISION_KINDS)[number];

/** 再開の判断。再開するときは、途中の Run の ID と Run のディレクトリ、`RESUME` なら監査を終えたページの数を持つ。 */
export type AuditRunResumeDecision =
  | { readonly kind: Extract<AuditRunResumeDecisionKind, 'NEW_RUN'> }
  | {
    readonly kind: Extract<AuditRunResumeDecisionKind, 'RESUME'>;
    readonly runId: RunId;
    readonly runDirectory: string;
    /** 保存の、監査を終えたページの数（`completedPageIds` の数）。 */
    readonly completedPages: number;
  }
  | { readonly kind: Extract<AuditRunResumeDecisionKind, 'FINALIZE_ONLY'>; readonly runId: RunId; readonly runDirectory: string };

/**
 * 開始の知らせの種類の閉じた一覧（Run を始める前に、途中の Run について知らせること）。
 * - `CHECKPOINT_UNREADABLE`: 途中の Run の保存を読めないので、再開の対象にしない（壊れた保存）。
 * - `CONFIG_DIFFERS`: 設定が違うので、途中の Run を再開せずに、新しい Run を始める（違う項目のパスを持つ）。
 */
export const AUDIT_RUN_START_NOTICE_KINDS = Object.freeze(['CHECKPOINT_UNREADABLE', 'CONFIG_DIFFERS'] as const);
export type AuditRunStartNoticeKind = (typeof AUDIT_RUN_START_NOTICE_KINDS)[number];

/** 開始の知らせ（知らせる順に並べる）。 */
export type AuditRunStartNotice =
  | { readonly kind: Extract<AuditRunStartNoticeKind, 'CHECKPOINT_UNREADABLE'>; readonly runId: RunId }
  | { readonly kind: Extract<AuditRunStartNoticeKind, 'CONFIG_DIFFERS'>; readonly runId: RunId; readonly differences: readonly string[] };

/** Run を始める前の判断（観測の口 `onRunStarting` に渡す値）。 */
export interface AuditRunStart {
  readonly resumeDecision: AuditRunResumeDecision;
  readonly notices: readonly AuditRunStartNotice[];
}

/** 保存のセッションが始まった Run（観測の口 `onRunStarted` に渡す値）。 */
export interface AuditRunStarted {
  readonly runId: RunId;
  /** Run のディレクトリ（出力先の中。絶対のパス）。 */
  readonly runDirectory: string;
  readonly resumeDecision: AuditRunResumeDecision;
}

/**
 * Run の後の保存の終わり方の失敗の種類の閉じた一覧（終了コードは変えない警告）。
 * - `CHECKPOINT_FINISH_FAILED`: 最後の出力を書いた後に、保存の終わり（最後の状態）を書けなかった（セッションはやめた）。
 * - `CHECKPOINT_CLEANUP_FAILED`: 終わった Run の、使わない再開のための保存を消せなかった（`path` は、消せなかったもの）。
 */
export const AUDIT_RUN_CHECKPOINT_WARNING_KINDS = Object.freeze(['CHECKPOINT_FINISH_FAILED', 'CHECKPOINT_CLEANUP_FAILED'] as const);
export type AuditRunCheckpointWarningKind = (typeof AUDIT_RUN_CHECKPOINT_WARNING_KINDS)[number];

export type AuditRunCheckpointWarning =
  | { readonly kind: Extract<AuditRunCheckpointWarningKind, 'CHECKPOINT_FINISH_FAILED'> }
  | { readonly kind: Extract<AuditRunCheckpointWarningKind, 'CHECKPOINT_CLEANUP_FAILED'>; readonly path: string };

/**
 * 監査の中核の結果の種類の閉じた一覧（今の `run` のコマンドの分岐）。
 * - `RAN`: Run を実行し、出力を書いた（終了コードは、書き出した後の Run Status のとおり）。
 * - `RUN_ACTIVE`: 出力先で別の起動が Run を動かしている（出力先のロック。SPEC-2、DEF-057）ので、Run を始めなかった（終了コード 4）。
 * - `VERSION_MISMATCH`: 途中の Run の版が違うので、Run を始めなかった（終了コード 4）。
 * - `RUN_DIRECTORY_UNAVAILABLE`: Run のディレクトリを作れなかったので、出力を書かなかった（DEF-009。終了コードは、確定した Run の Run Status
 *   のとおり）。
 * - `RESUME_UNAVAILABLE`: 再開のときに、保存のセッションを始められなかった（終了コード 4）。SWAP-2 B2: 続ける Run の指定（`resumeRunId`）の Run を続けられなかった
 *   ときも同じ（理由の値と画面の文は増やさない）。
 * 設定が違う途中の Run は、Run を始めない結果ではなく、知らせ（`CONFIG_DIFFERS`）を添えて新しい Run を始める（今の振る舞い）。
 */
export const AUDIT_RUN_OUTCOME_KINDS = Object.freeze([
  'RAN',
  'RUN_ACTIVE',
  'VERSION_MISMATCH',
  'RUN_DIRECTORY_UNAVAILABLE',
  'RESUME_UNAVAILABLE',
] as const);
export type AuditRunOutcomeKind = (typeof AUDIT_RUN_OUTCOME_KINDS)[number];

/** 監査の中核の結果。どれも終了コード（`exit-codes.ts` の表の値）を持つ。 */
export type AuditRunOutcome =
  | {
    readonly kind: Extract<AuditRunOutcomeKind, 'RAN'>;
    readonly runId: RunId;
    /** 出力を書いた Run のディレクトリ。 */
    readonly runDirectory: string;
    /** 書き出した後の Run Status（スキーマに合わない場合は、導き直した後のもの）。 */
    readonly runStatus: RunStatus;
    readonly exitCode: number;
    readonly resumeDecision: AuditRunResumeDecision;
    readonly notices: readonly AuditRunStartNotice[];
    /** 表示用モデルの要約（結果の表示に使う。数え直さない）。 */
    readonly summary: RunSummaryView;
    readonly checkpointWarnings: readonly AuditRunCheckpointWarning[];
  }
  | { readonly kind: Extract<AuditRunOutcomeKind, 'RUN_ACTIVE'>; readonly exitCode: number }
  | {
    readonly kind: Extract<AuditRunOutcomeKind, 'VERSION_MISMATCH'>;
    readonly runId: RunId;
    readonly runDirectory: string;
    readonly differences: readonly RunVersionDifference[];
    readonly exitCode: number;
  }
  | {
    readonly kind: Extract<AuditRunOutcomeKind, 'RUN_DIRECTORY_UNAVAILABLE'>;
    readonly runId: RunId;
    /** 作れなかった Run のディレクトリ。 */
    readonly runDirectory: string;
    readonly runStatus: RunStatus;
    /** 同じ名前の Run のディレクトリが、すでにあったか。 */
    readonly alreadyExists: boolean;
    /** 作成の失敗（技術的な詳細）。 */
    readonly cause: unknown;
    readonly exitCode: number;
    readonly resumeDecision: AuditRunResumeDecision;
    readonly notices: readonly AuditRunStartNotice[];
  }
  | {
    readonly kind: Extract<AuditRunOutcomeKind, 'RESUME_UNAVAILABLE'>;
    readonly runId: RunId;
    readonly runDirectory: string;
    readonly reason: RunResumeUnavailableReason;
    /** `CHECKPOINT_STORE_FAILED` では、始め方の reject の値（技術的な詳細）。 */
    readonly cause: unknown;
    readonly exitCode: number;
    readonly resumeDecision: AuditRunResumeDecision;
    readonly notices: readonly AuditRunStartNotice[];
  };

/**
 * 観測の口。どれも任意である。口の例外と、口が返した Promise の reject は、握りつぶして監査を止めない。口は待たない。
 * 呼ばれる順: `onRunStarting`（Run を始める前に1回）→ `onRunStarted`（保存のセッションが始まったときに1回）→ `onProgress`・`onNotice`
 * （Run の途中で、Run Coordinator が渡すたびに）→ `onFinalizing`（「Run の終わり」の段に入る前に1回。DEF-143）。Run を始めない結果（`RUN_ACTIVE`、
 * `VERSION_MISMATCH`）では、どれも呼ばない。
 * Run のディレクトリを作れなかった場合と、保存のセッションを始められなかった場合は、`onRunStarted` を呼ばない。
 */
export interface AuditRunObserver {
  /** 再開の判断と開始の知らせ（Run Coordinator を作る前）。 */
  readonly onRunStarting?: ((start: AuditRunStart) => void) | undefined;
  /** Run の ID、Run のディレクトリ、再開の判断（保存のセッションが始まった直後。PREFLIGHT の前）。 */
  readonly onRunStarted?: ((started: AuditRunStarted) => void) | undefined;
  /** 実行中の進み具合（Run Coordinator の `onProgress` の値そのもの）。 */
  readonly onProgress?: ((report: RunProgressReport) => void) | undefined;
  /** 実行中の知らせ（Run Coordinator の `onNotice` の値そのもの）。 */
  readonly onNotice?: ((notice: RunNotice) => void) | undefined;
  /**
   * DEF-143（設計書 `2026-10-20-beaksight-worker-heartbeat-heavy-steps-design.md` 4 章の判断）: 「Run の終わり」の段（Browser を閉じる処理、集計、成果物の
   * 書き出し、止めたときの片付け）に入る知らせ（Run Coordinator の `onFinalizing`）。ワーカーは、親へ `RUN_FINALIZING` を送る。
   */
  readonly onFinalizing?: (() => void) | undefined;
  /**
   * D436（設計書 `2026-10-26-beaksight-plain-ui-design.md` 13 章の 11 の「まとめの段」）: 終わりの処理の今の段。`RECORD` は `onFinalizing` と同時に 1 回、
   * `REPORT` は結果の記録を書き終えた後に 1 回と、まとめファイルの部の数が決まった後と部を 1 つ書き終えるたびに（書き終えた部の数と全部の数つき）。
   * ワーカーは、最後の進み具合に足して `PROGRESS` で送る（表示のためだけ）。
   */
  readonly onFinishingStep?: ((finishing: RunFinishingProgress) => void) | undefined;
}

/** 観測の口を、例外と reject を握りつぶして呼ぶ（Run Coordinator の `#reportProgress` と同じ扱い）。 */
function notifyObserver<T>(hook: ((value: T) => void) | undefined, value: T): void {
  if (hook === undefined) {
    return;
  }
  try {
    // 型は `void` を返す関数だが、async の関数も渡せるので、返った Promise の reject も握りつぶす（扱われない reject にしない）。
    const returned: unknown = hook(value);
    if (returned instanceof Promise) {
      returned.catch(() => undefined);
    }
  } catch {
    // 観測の失敗で、監査を止めない。
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 監査の中核
// ---------------------------------------------------------------------------------------------------------------

/**
 * 保存のセッションが始まったら、Run のディレクトリを知らせるセッション（`RunCheckpointSession` の意味は変えない）。Run Coordinator は、
 * 新しい Run では Run のディレクトリを作った直後、再開では前の回の Run のディレクトリで、`start` を呼ぶ。始められたときだけ、`onStarted` を呼ぶ
 * （呼び出し側が、例外を握りつぶす）。
 * SPEC-2: 出力先の監査中の印を持てたかを決められなかったとき（`lockFailure`）は、始めずに、その失敗で reject する（印なしでサイトを読まない。
 * Run Coordinator は、PREFLIGHT の前に Run を止める）。
 */
class StartNotifyingRunCheckpointSession extends RunCheckpointSession {
  readonly #onStarted: (runDirectory: string) => void;
  readonly #lockFailure: { readonly cause: unknown } | null;

  constructor(options: RunCheckpointSessionOptions, onStarted: (runDirectory: string) => void, lockFailure: { readonly cause: unknown } | null) {
    super(options);
    this.#onStarted = onStarted;
    this.#lockFailure = lockFailure;
  }

  override async start(runDirectory: string, options: RunCheckpointSessionStartOptions): Promise<RunCheckpointSessionStart> {
    if (this.#lockFailure !== null) {
      throw this.#lockFailure.cause;
    }
    const started = await super.start(runDirectory, options);
    this.#onStarted(runDirectory);
    return started;
  }
}

/**
 * この Run の書き手（T25f。Task 25 の設計書 4.6）。Run のディレクトリに書く値の URL の秘密を伏せる書き手（`urlSecretRedaction: true`）。T44g（Task 44 の
 * 設計書 P4-1。案 2）: 公開監査も同じ書き手（既定の書き手と同じ。記録した要求の URL の値も伏せる）。T35c（Task 35 の設計書 3.6）: スクリプトで送るログインの
 * 監査の Run は、承認したサービスの Origin の URL の query の値と path の値に見える区切りも伏せる（`serviceOrigins`）。
 */
function writerFor(dependencies: Pick<AuditRunDependencies, 'authentication'>): ArtifactWriter {
  const serviceOrigins = dependencies.authentication?.auditStage?.approvedServiceOrigins;
  return new ArtifactWriter({ urlSecretRedaction: true, ...(serviceOrigins === undefined ? {} : { serviceOrigins }) });
}

/**
 * 保存のセッションが始まった Run のディレクトリから、Run の ID を求める。再開なら、再開の判断の Run の ID。新しい Run なら、Run のディレクトリの
 * 名前が Run の ID の形で、出力先の中のその Run のディレクトリ（`runArtifactDirectory`）と同じときの、その名前。どちらでもなければ `null`。
 */
function startedRunId(outputDirectory: string, runDirectory: string, decision: AuditRunResumeDecision): RunId | null {
  if (decision.kind !== 'NEW_RUN') {
    return decision.runDirectory === runDirectory ? decision.runId : null;
  }
  const name = basename(runDirectory);
  return isRunId(name) && runArtifactDirectory(outputDirectory, name) === runDirectory ? name : null;
}

/**
 * 監査を実行し、型つきの結果を返す（段の順は、ファイルの先頭の説明）。Run の外の失敗（出力の書き出しの `ArtifactWriteError`、予期しない例外）は、
 * 保存の終わり方に従ってから、そのまま reject する（呼び出し側が `classifyCliFailure` で終了コードにする）。
 */
export async function executeAuditRun(
  config: AuditConfig,
  dependencies: AuditRunDependencies = PRODUCTION_RUN_DEPENDENCIES,
  options: AuditRunOptions = DEFAULT_AUDIT_RUN_OPTIONS,
  observer: AuditRunObserver = {},
): Promise<AuditRunOutcome> {
  const outputDirectory = resolve(config.output.directory);
  const writer = writerFor(dependencies);

  // 0. 出力先 + 対象の ID のロック（SPEC-2、DEF-057、PAR-a）。別の起動が持っていれば、Run を始めない。
  const runLock = await acquireRunExclusion(outputDirectory, config.target.id);
  if (runLock.kind === 'HELD') {
    return { kind: 'RUN_ACTIVE', exitCode: RUN_UNAVAILABLE_EXIT_CODE };
  }
  try {
    return await startAndRunAudit({
      config, dependencies, options, observer, outputDirectory, writer,
      lockFailure: runLock.kind === 'UNAVAILABLE' ? { cause: runLock.cause } : null,
    });
  } finally {
    // Run の終わり（出力と保存の終わり方の後）と、例外の経路と、Run を始めずに終わった経路で、必ず離す。
    if (runLock.kind === 'ACQUIRED') {
      await runLock.release();
    }
  }
}

/**
 * 出力先の監査中の印を持ったまま、再開する Run を選び、Run を実行する（`executeAuditRun` の 1〜4。ファイルの先頭の説明）。`lockFailure` は、印を
 * 持てたかを決められなかったときの失敗（保存のセッションを始めない）。
 */
async function startAndRunAudit(input: {
  readonly config: AuditConfig;
  readonly dependencies: AuditRunDependencies;
  readonly options: AuditRunOptions;
  readonly observer: AuditRunObserver;
  readonly outputDirectory: string;
  readonly writer: ArtifactWriter;
  readonly lockFailure: { readonly cause: unknown } | null;
}): Promise<AuditRunOutcome> {
  const { config, dependencies, options, observer, outputDirectory, writer, lockFailure } = input;

  // 1. 途中の Run を選ぶ（`startNew` のときは探さない）。
  // T25d: 認証つきの Run は、Run Coordinator が保存する有効な設定と同じ口（`effectiveRunConfigOf`）で比べる。
  const resumeComparisonConfig = effectiveRunConfigOf(config, dependencies.authentication);
  // T25g-2: Run の種類（認証つきかどうかと、認証の設定を区別する値）も比べる（認証つきの Run と公開監査の Run は、互いに再開しない）。
  const resumeComparisonKind = dependencies.authentication === undefined
    ? null
    : runCheckpointAuthenticationOf(dependencies.authentication);
  const choice: RunResumeChoice = options.startNew
    ? NEW_RUN_CHOICE
    : await chooseRunToResume(writer, outputDirectory, resumeComparisonConfig, resumeComparisonKind,
      options.pageScope === undefined ? null : CHECKED_WRITE_SCREENS_SCOPE);
  if (choice.kind === 'VERSION_DIFFERS') {
    return {
      kind: 'VERSION_MISMATCH',
      runId: choice.runId,
      runDirectory: choice.runDirectory,
      differences: choice.differences,
      exitCode: RUN_UNAVAILABLE_EXIT_CODE,
    };
  }
  const { resumeDecision, notices } = choice;
  // SWAP-2 B2: 続ける Run の指定があれば、その Run の続きだけを始める（新しい Run・最後の処理だけ・別の Run は始めない。保存には書かない）。
  const { resumeRunId } = options;
  if (resumeRunId !== undefined && (resumeDecision.kind !== 'RESUME' || resumeDecision.runId !== resumeRunId)) {
    return {
      kind: 'RESUME_UNAVAILABLE',
      runId: resumeRunId,
      runDirectory: runArtifactDirectory(outputDirectory, resumeRunId),
      reason: 'CHECKPOINT_STORE_FAILED',
      cause: new Error('the run to continue was not chosen to resume'),
      exitCode: RUN_UNAVAILABLE_EXIT_CODE,
      resumeDecision,
      notices,
    };
  }
  notifyObserver(observer.onRunStarting, { resumeDecision, notices });

  // 2. 保存のセッションと Run Coordinator。
  const session = new StartNotifyingRunCheckpointSession({ store: writer }, (runDirectory) => {
    const runId = startedRunId(outputDirectory, runDirectory, resumeDecision);
    if (runId !== null) {
      notifyObserver(observer.onRunStarted, { runId, runDirectory, resumeDecision });
    }
  }, lockFailure);
  const resumeFrom = choice.kind === 'RESUME' ? choice.resumeFrom : undefined;
  const createRunCoordinator = dependencies.createRunCoordinator
    ?? ((coordinatorDependencies: RunCoordinatorDependencies) => new RunCoordinator(coordinatorDependencies));
  const coordinator = createRunCoordinator({
    config,
    launchBrowser: dependencies.launchBrowser,
    ...(dependencies.browserLease === undefined ? {} : { browserLease: dependencies.browserLease }),
    // DEF-418: 点検の Run の Ledger は、内部の不調を記録して続ける（送信が届いたおそれのある違反だけで Run を止める）。
    createSafetyLedger: createAuditRunSafetyLedger,
    clock: dependencies.clock,
    outputDirectory,
    // 進み具合と知らせは、観測の口に渡す（Run Coordinator も、受け手の例外を握りつぶす）。
    onProgress: (report) => notifyObserver(observer.onProgress, report),
    onNotice: (notice) => notifyObserver(observer.onNotice, notice),
    // DEF-143: 「Run の終わり」の段に入る知らせ（この後の成果物の書き出しも、その段に含む）。
    // D436: その段の始め（ページの作業の終わり）から、結果の記録を書き終えるまでが、まとめの段の `RECORD`。
    onFinalizing: () => {
      notifyObserver(observer.onFinalizing, undefined);
      notifyObserver(observer.onFinishingStep, { step: 'RECORD' });
    },
    checkpointSession: session,
    ...(resumeFrom === undefined ? {} : { resumeFrom }),
    // DEF-200: ログインし直して自動で始めた実行の印と回数（あるときだけ）。
    ...(options.automaticRelogin === undefined ? {} : { automaticRelogin: options.automaticRelogin }),
    // WSO: 「チェックした画面だけ」の点検で読む画面（あるときだけ）。
    ...(options.pageScope === undefined ? {} : { pageScope: options.pageScope }),
    ...(dependencies.stopSignal === undefined ? {} : { stopSignal: dependencies.stopSignal }),
    ...(dependencies.authentication === undefined ? {} : { authentication: dependencies.authentication }),
    ...(dependencies.navigationPacer === undefined ? {} : { navigationPacer: dependencies.navigationPacer }),
    ...(dependencies.sleep === undefined ? {} : { sleep: dependencies.sleep }),
    ...(dependencies.observationWindows === undefined ? {} : { observationWindows: dependencies.observationWindows }),
    // FM2d: まとめて実行の段の持ち越し（ワーカーだけが渡す。メモリの中だけ）。
    ...(dependencies.stageCarry === undefined ? {} : { stageCarry: dependencies.stageCarry }),
    // DBG-1: 測りの記録の入切を読む口（あるときだけ）。
    ...(dependencies.debugTimingSwitch === undefined ? {} : { debugTimingSwitch: dependencies.debugTimingSwitch }),
    // SWAP-2 B2: 引き継ぎの口（あるときだけ。保存のセッションを始められない Run には渡さない）。
    ...(dependencies.handover === undefined || lockFailure !== null ? {} : { handover: dependencies.handover }),
    // PERF-09 G5: 段の並列度の求め（あるときだけ）。
    ...(dependencies.runLanes === undefined
      ? {}
      : { pageWorkParallelism: dependencies.runLanes.parallelism, runLaneGovernor: dependencies.runLanes.governor }),
  });

  // 3. Run の後。
  let result: AuditRunResult<RunPages>;
  try {
    result = await coordinator.run();
  } catch (error) {
    if (error instanceof RunDirectoryUnavailableError) {
      const { runId, runStatus } = error.result.run;
      return {
        kind: 'RUN_DIRECTORY_UNAVAILABLE',
        runId,
        runDirectory: error.runDirectory,
        runStatus,
        alreadyExists: error.alreadyExists,
        cause: error.cause,
        exitCode: exitCodeForRunStatus(runStatus),
        resumeDecision,
        notices,
      };
    }
    if (error instanceof RunResumeUnavailableError) {
      return {
        kind: 'RESUME_UNAVAILABLE',
        runId: error.runId,
        runDirectory: error.runDirectory,
        reason: error.reason,
        cause: error.cause,
        exitCode: RUN_UNAVAILABLE_EXIT_CODE,
        resumeDecision,
        notices,
      };
    }
    if (coordinator.checkpointConclusion().action === 'ABANDON') {
      await session.abandon();
    }
    throw error;
  }
  const conclusion = coordinator.checkpointConclusion();
  // Q45（DEF-427）: Run の後の終わりの処理の段も、Run の測りの記録に書く（切なら何もしない）。
  const debugTiming = coordinator.debugTimingLog?.() ?? DEBUG_TIMING_OFF;
  let outputs: AuditRunOutputs;
  try {
    // MEM-3d: Run Coordinator の置き場所を、そのまま書き出し・表示用モデル・HTML・バンドルに渡す（全ページを配列に戻さない）。
    // DEF-296: リンクの確かめは、巡回と同じ除外の判定で、読む範囲の外の行き先を分ける。
    outputs = await writeAuditRunOutputs(result, outputDirectory, writer, options.profileName, options.plannedWriteScreenCount,
      excludedCrawlCandidateOf(config, dependencies.authentication ?? null), debugTiming,
      (finishing) => notifyObserver(observer.onFinishingStep, finishing));
  } catch (error) {
    await concludeCheckpointAfterOutputFailure(conclusion, session);
    await debugTiming.flush();
    throw error;
  }
  const checkpointRunDirectory = resumeFrom?.runDirectory ?? runArtifactDirectory(outputDirectory, result.run.runId);
  const checkpointWarnings = await concludeCheckpoint({ conclusion, session, writer, runDirectory: checkpointRunDirectory, debugTiming });
  await debugTiming.flush();
  return {
    kind: 'RAN',
    runId: outputs.runId,
    runDirectory: outputs.runDirectory,
    runStatus: outputs.runStatus,
    exitCode: outputs.exitCode,
    resumeDecision,
    notices,
    summary: outputs.summary,
    checkpointWarnings,
  };
}

/**
 * 途中の Run の選び方の結果。
 * - `NEW_RUN`: 新しい Run を始める。`notices` は、開始の前の知らせ（設定が違う、壊れた保存）。
 * - `RESUME`: `resumeFrom` で再開する（再開の判断は `RESUME` か `FINALIZE_ONLY`）。`notices` は、ほかの知らせ。
 * - `VERSION_DIFFERS`: 版が違うので、Run を始めずに終える。
 */
type RunResumeChoice =
  | {
    readonly kind: 'NEW_RUN';
    readonly resumeDecision: AuditRunResumeDecision;
    readonly notices: readonly AuditRunStartNotice[];
  }
  | {
    readonly kind: 'RESUME';
    readonly resumeFrom: RunCoordinatorResumeInput;
    readonly resumeDecision: AuditRunResumeDecision;
    readonly notices: readonly AuditRunStartNotice[];
  }
  | {
    readonly kind: 'VERSION_DIFFERS';
    readonly runId: RunId;
    readonly runDirectory: string;
    readonly differences: readonly RunVersionDifference[];
  };

const NEW_RUN_DECISION: AuditRunResumeDecision = Object.freeze({ kind: 'NEW_RUN' });

const NEW_RUN_CHOICE: RunResumeChoice = Object.freeze({ kind: 'NEW_RUN', resumeDecision: NEW_RUN_DECISION, notices: Object.freeze([]) });

/**
 * 途中の Run を探して選ぶ（中断した Run の再開の設計書 4.7.1 の「途中の Run を探す読み方」「選び方」「版の確かめ」）。
 * 1. 保存のある Run のディレクトリ（`listCheckpointRunDirectories`）の `state.json`（使えなければ `state.prev.json`）だけを読む
 *    （`readCheckpointState`）。読めなかった Run は、壊れた保存として知らせる。
 * 2. 読めた Run から、`selectRunToResume` で選ぶ。設定が違えば知らせて、新しい Run を始める。
 * 3. 再開するなら、今の BeakSight と Playwright の版を、`runVersionDifferences` で保存の版と比べる。違えば `VERSION_DIFFERS`。
 * 4. 版が同じなら、ページの保存まで読む（`readCheckpoint`）。読めなければ、壊れた保存として知らせ、新しい Run を始める。読めた保存の
 *    `decideRunResumption` が `NOT_RESUMABLE` なら（`state.prev.json` に戻った場合などに起こりうる）、知らせずに新しい Run を始める。
 * 5. 再開するなら、`RESUME` なら監査を終えたページの数を添えて、`FINALIZE_ONLY` なら最後の処理だけを行うと、再開の判断に入れる。
 */
async function chooseRunToResume(
  writer: ArtifactWriter,
  outputDirectory: string,
  config: AuditConfig,
  currentKind: RunCheckpointAuthentication | null,
  /** WSO: 今回の点検の範囲（サイトの全部の画面は null）。同じ範囲の Run だけを候補にする。 */
  currentPageScope: AuditPageScopeKind | null,
): Promise<RunResumeChoice> {
  const notices: AuditRunStartNotice[] = [];
  const readable: RunResumeCandidate[] = [];
  for (const { runId, runDirectory } of await listCheckpointRunDirectories(outputDirectory)) {
    const read = await writer.readCheckpointState(runDirectory, checkRunCheckpointConsistency);
    if (read.ok) {
      readable.push({ runId, runDirectory, checkpoint: read.state });
    } else {
      notices.push({ kind: 'CHECKPOINT_UNREADABLE', runId });
    }
  }
  const selection = selectRunToResume(readable, config, currentKind, currentPageScope);
  if (selection.kind === 'START_NEW') {
    return { kind: 'NEW_RUN', resumeDecision: NEW_RUN_DECISION, notices };
  }
  const { candidate } = selection;
  if (selection.kind === 'CONFIG_DIFFERS') {
    return {
      kind: 'NEW_RUN',
      resumeDecision: NEW_RUN_DECISION,
      notices: [...notices, { kind: 'CONFIG_DIFFERS', runId: candidate.runId, differences: selection.differences }],
    };
  }
  const versionDifferences = runVersionDifferences(candidate.checkpoint, {
    toolVersion: await readToolVersion(),
    playwrightVersion: readPlaywrightVersion(),
  });
  if (versionDifferences.length > 0) {
    return { kind: 'VERSION_DIFFERS', runId: candidate.runId, runDirectory: candidate.runDirectory, differences: versionDifferences };
  }
  // MEM-3c（DEF-266）: ページの保存は 1 つずつ読み、要約と圧縮した本体の置き場所に入れる（全ページの保存を配列で持たない）。
  const full = await writer.readCheckpointCollected(candidate.runDirectory, {
    checkState: checkRunCheckpointConsistency,
    checkPage: checkRunCheckpointPageConsistency,
  }, restoredRunPagesCollector());
  if (!full.ok) {
    return {
      kind: 'NEW_RUN',
      resumeDecision: NEW_RUN_DECISION,
      notices: [...notices, { kind: 'CHECKPOINT_UNREADABLE', runId: candidate.runId }],
    };
  }
  const decision = decideRunResumption(full.state);
  if (decision === 'NOT_RESUMABLE') {
    return { kind: 'NEW_RUN', resumeDecision: NEW_RUN_DECISION, notices };
  }
  return {
    kind: 'RESUME',
    resumeFrom: { runDirectory: candidate.runDirectory, checkpoint: full.state, pages: full.pages },
    resumeDecision: decision === 'RESUME'
      ? { kind: 'RESUME', runId: candidate.runId, runDirectory: candidate.runDirectory, completedPages: full.state.completedPageIds.length }
      : { kind: 'FINALIZE_ONLY', runId: candidate.runId, runDirectory: candidate.runDirectory },
    notices,
  };
}

/**
 * 出力を書き終えた後に、保存の終わり方（Run Coordinator の `checkpointConclusion()`）に従う（中断した Run の再開の設計書 4.7.1 の「Run の後」）。
 * - `FINISH`: セッションの `finish` に最後の状態の保存を渡す。失敗したら、警告（`CHECKPOINT_FINISH_FAILED`）を加え、`abandon()` を呼ぶ。
 *   最後の状態が `FINISHED` で、`finish` が成功したら、`ArtifactWriter.removeFinishedCheckpointFiles` で、使わない保存を片付ける。失敗したら、
 *   警告（`CHECKPOINT_CLEANUP_FAILED`。消せなかったパス）を加える。ただし、安全の決まりに反する事象を検出した Run
 *   （`progress.safetyViolationDetected` が真）は、後で調べられるよう、`FINISHED` でも片付けない（ページの保存と `state.prev.json` を残す。
 *   再開はしない）。
 * - `ABANDON`: `abandon()` を呼ぶ。
 * - `NONE`: 何もしない。
 * どれも、終了コードを変えない（Run Status のとおり）。警告を、起きた順に返す。
 */
async function concludeCheckpoint(input: {
  readonly conclusion: RunCoordinatorCheckpointConclusion;
  readonly session: RunCheckpointSession;
  readonly writer: ArtifactWriter;
  readonly runDirectory: string;
  readonly debugTiming: DebugTimingLog;
}): Promise<readonly AuditRunCheckpointWarning[]> {
  const { conclusion, session, writer, runDirectory, debugTiming } = input;
  if (conclusion.action === 'ABANDON') {
    await session.abandon();
    return [];
  }
  if (conclusion.action !== 'FINISH') {
    return [];
  }
  try {
    await measureRunFinish(debugTiming, 'CHECKPOINT_FINISH', () => session.finish(conclusion.checkpoint));
  } catch {
    await session.abandon();
    return [{ kind: 'CHECKPOINT_FINISH_FAILED' }];
  }
  if (conclusion.checkpoint.state !== 'FINISHED' || conclusion.checkpoint.progress.safetyViolationDetected) {
    return [];
  }
  try {
    await measureRunFinish(debugTiming, 'CHECKPOINT_CLEANUP', () => writer.removeFinishedCheckpointFiles(runDirectory));
  } catch (error) {
    return [{ kind: 'CHECKPOINT_CLEANUP_FAILED', path: error instanceof ArtifactWriteError ? error.path : runDirectory }];
  }
  return [];
}

/**
 * 最後の出力の書き出し（`writeAuditRunOutputs`）に失敗したときに、保存の終わり方（Run Coordinator の `checkpointConclusion()`）に従う（中断した
 * Run の再開の設計書 4.7.1 の「Run の後」、4.10 の Important-1 の (b)）。呼び出し側は、この後に、出力の失敗を今のとおり返す。
 * - `FINISH` で `finishEvenIfOutputFails` が真: セッションの `finish` に最後の状態の保存を渡す（違反を検出した Run を、出力がなくても再開
 *   しない状態にする）。失敗したら、`abandon()` を呼ぶ。どちらの場合も、終わった Run の保存の片付け（`removeFinishedCheckpointFiles`）は
 *   しない（出力がないので、ページの保存を残す）。
 * - `FINISH` で偽と、`ABANDON`: `abandon()` を呼ぶ（出力をやり直せるよう、保存の状態を変えない）。
 * - `NONE`: 何もしない。
 * どれを行うかは、項目の値だけで決める（Run Status は見ない。真にするかは `decideRunCheckpointConclusion` が決める）。
 */
async function concludeCheckpointAfterOutputFailure(
  conclusion: RunCoordinatorCheckpointConclusion,
  session: RunCheckpointSession,
): Promise<void> {
  if (conclusion.action === 'NONE') {
    return;
  }
  if (conclusion.action === 'FINISH' && conclusion.finishEvenIfOutputFails) {
    try {
      await session.finish(conclusion.checkpoint);
      return;
    } catch {
      // 最後の状態を書けなかった場合も、出力の失敗を返す（下で `abandon()` を呼んで、セッションをやめる）。
    }
  }
  await session.abandon();
}

// ---------------------------------------------------------------------------------------------------------------
// 出力の書き出し
// ---------------------------------------------------------------------------------------------------------------

/**
 * 書き出し済みのファイルを、Run のディレクトリからの相対パスで読む関数を作る（設計書 6.1.9、U16d の報告）。
 * ファイルがない（`ENOENT`）場合は `null` を返し、ほかの入出力の失敗は、そのまま投げる。
 * 相対パスが安全でない場合は、読まずに `RangeError` を投げる（検証は `isPortableRelativeArtifactPath` の1か所。CC-027）。
 */
export const artifactFileReader = (runDirectory: string): ReadArtifactFile => async (relativePath) => {
  try {
    return await readFile(portableArtifactFilePath(runDirectory, relativePath));
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') {
      return null;
    }
    throw error;
  }
};

/**
 * MEM-1（DEF-266）: 書き出し済みのファイルが、Run のディレクトリからの相対パスにあるかを、読まずに（`stat` で）確かめる関数を作る（発表の前の参照の確かめ）。
 * ファイルがない（`ENOENT`）か、ファイルでなければ偽。ほかの入出力の失敗は、そのまま投げる。相対パスが安全でない場合は `RangeError`（`artifactFileReader` と同じ）。
 */
export const artifactFileExistence = (runDirectory: string): ArtifactFileExists => async (relativePath) =>
  (await existingArtifactFilePathOf(runDirectory, relativePath)) !== null;

/**
 * MEM-2（DEF-266）: ChatGPT 用バンドルを部ごとに作るための、書き出し済みのファイルの読み方を作る。
 * - `measure`: 「ない」の決まりは `artifactFileExistence` と同じ（`stat` で、ないかファイルでなければ `null`）。あれば、少しずつ読んで（`createReadStream`）
 *   大きさと sha256 を測る（中身は持たない）。
 * - `read`: `artifactFileReader` と同じ。
 */
export const artifactBundleFiles = (runDirectory: string): BundleArtifactFiles => ({
  measure: async (relativePath) => {
    const path = await existingArtifactFilePathOf(runDirectory, relativePath);
    return path === null ? null : createSha256FingerprintOfChunks(createReadStream(path));
  },
  read: artifactFileReader(runDirectory),
});

/**
 * 書き出し済みのファイルのパス（ない（`ENOENT`）か、ファイルでなければ `null`。読まずに `stat` で確かめる）。ほかの入出力の失敗は、そのまま投げる。相対パスが
 * 安全でない場合は `RangeError`。
 */
const existingArtifactFilePathOf = async (runDirectory: string, relativePath: string): Promise<string | null> => {
  const path = portableArtifactFilePath(runDirectory, relativePath);
  try {
    return (await stat(path)).isFile() ? path : null;
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') {
      return null;
    }
    throw error;
  }
};

/** Run のディレクトリからの相対パスのファイルのパス（相対パスが安全でない場合は `RangeError`。検証は `isPortableRelativeArtifactPath` の 1 か所。CC-027）。 */
const portableArtifactFilePath = (runDirectory: string, relativePath: string): string => {
  if (!isPortableRelativeArtifactPath(relativePath)) {
    throw new RangeError(`not a portable relative artifact path: ${JSON.stringify(relativePath)}`);
  }
  return artifactFilePath(runDirectory, relativePath);
};

/** 確定した Run を書き出した結果（`writeAuditRunOutputs`）。 */
export interface AuditRunOutputs {
  readonly runId: RunId;
  /** 書き出した Run のディレクトリ。 */
  readonly runDirectory: string;
  /** 書き出した後の Run Status（スキーマに合わない場合は、導き直した後のもの）。 */
  readonly runStatus: RunStatus;
  /** 書き出した後の Run Status の終了コード。 */
  readonly exitCode: number;
  /** 表示用モデルの要約。 */
  readonly summary: RunSummaryView;
  /** AUD-1d: 書いた ChatGPT 用バンドルの部の数（1 なら今の名前の 1 つの ZIP）。 */
  readonly bundlePartCount: number;
}

/**
 * 確定した Run（`AuditRunResult`）を書き出し、表示用モデルの要約と終了コードを返す（設計書 第7章、R17 の指摘2）。表示はしない。
 * Run Coordinator の実行とは分ける。MEM-3d（DEF-266）: ページは配列でも置き場所でもよい（Run Coordinator の置き場所を、全ページを戻さずにそのまま渡す。
 * Q51b（DEF-427）: 本体を戻すのは、writeRun の 2 回目と、伏せた本体を表示用モデルに足す 1 回。Run Coordinator の置き場所は、writeRun の 1 回目の材料を
 * 注記に持つ）。書き出しの順（設計書 6.1.8）:
 * 1. `ArtifactWriter.writeRun`（スキーマに合わない場合は、ここで Run Status が導き直される）。Q51b: 伏せたページを書く回で、表示用モデルの組み立て
 *    （`createPublishedReportViewModelAssembly`）にページを足す（`pageVisitor`）。
 * 2. 表示用モデルを仕上げる（`buildPublishedReportViewModel(written.result, artifactFileExistence(...))` と同じモデル。AUD-1c: 参照先があるかを確かめてから
 *    組み立てる。MEM-1: 確かめは読まずに `stat` で行う。Run Status を導き直したときは、導き直した Run から組み立て直す）
 * 3. `renderHtmlReportChunks(viewModel)`（MEM-4: 断片を順に描き、5. で受け取るたびに書く）
 * 4. `prepareChatGptBundleParts(viewModel, written.result, artifactBundleFiles(...))`（AUD-1d: 部に分けたバンドル。MEM-2: 部の割り当てと manifest を先に決める）
 * 5. `ArtifactWriter.writePresentation(written, { reportHtml, reportSummary, bundle: { bytes: 部を 1 つずつ渡すもの, lastExecutionFinishedAt, profileName } })`（PL-R: 報告の小さなまとめ
 *    `report-summary.json` は `reportSummaryDocumentOf(viewModel)`）（バンドルの名前は、最後の
 *    実行の終わりの時刻から作る。結果の行と同じ、表示用モデルの `executions.lastFinishedAt` を使う。ChatGPT 用バンドルのファイル名の
 *    設計書 2.1。PRE42-BN: 画面のジョブは、`profileName`（プロファイルの名前）を名前に入れる。CLI は渡さない）
 * 終了コードは、`writeRun` が返した最終の Run（導き直した後の Run Status）から、`exit-codes.ts` の表で決める。
 * 渡された `result` の Run Status（導き直しの前）は使わない。
 * `writer` は省略できる（既定は、公開監査の既定の書き手。`executeAuditRun` は、その Run の書き手を渡す。認証つきの Run では、URL の秘密を伏せる
 * 書き手なので、表示用モデル、HTML、バンドルも、伏せ字の後の最終の Run から作る。T25f）。
 * `profileName` は省略できる（PRE42-BN。画面のジョブのプロファイルの名前。バンドルのファイル名だけに使う。CLI は渡さない）。
 * `plannedWriteScreenCount` は省略できる（OP-H。この後に登録・更新するチェックした画面の数。表示用モデルの事実。CLI は渡さない）。
 * `isOutsideReadScope` は省略できる（DEF-296。巡回の候補の除外の判定 `excludedCrawlCandidateOf`。表示用モデルの事実。省略は、除外なし）。
 * `debugTiming` は省略できる（Q45。Run の測りの記録の口。書き出しの段ごとの時間を足す。省略は測らない）。
 * `onFinishingStep` は省略できる（D436。まとめの段 `REPORT` の知らせ。1. の後に 1 回、4. の後と部を 1 つ書き終えるたびに部の数つき。省略は知らせない）。
 */
export async function writeAuditRunOutputs(
  result: AuditRunResult<RunPages>,
  outputDirectory: string,
  writer: ArtifactWriter = new ArtifactWriter(),
  profileName: string | undefined = undefined,
  plannedWriteScreenCount: number | undefined = undefined,
  isOutsideReadScope: ((url: string) => boolean) | undefined = undefined,
  debugTiming: DebugTimingLog = DEBUG_TIMING_OFF,
  onFinishingStep: (finishing: RunFinishingProgress) => void = () => undefined,
): Promise<AuditRunOutputs> {
  // Q51b（DEF-427）: 表示用モデルのページは、writeRun が伏せたページを書く回で足す（worker が先のページを処理する間に組み立てる。全ページを戻し直さない）。
  const assemblies: PublishedReportViewModelAssembly[] = [];
  const written = await measureRunFinish(debugTiming, 'WRITE_RUN', () => writer.writeRun(result, {
    outputDirectory,
    pageVisitor: (redacted) => {
      const assembly = createPublishedReportViewModelAssembly(redacted);
      assemblies.push(assembly);
      return assembly.addPage;
    },
  }), () => ({ pages: result.pages.length }));
  onFinishingStep({ step: 'REPORT' });
  // AUD-1c: 発表の前に、参照先のファイルがあるかを確かめてから表示用モデルを作る（HTML とバンドルが同じ欠けの数を示す）。
  const viewModel = await measureRunFinish(debugTiming, 'VIEW_MODEL', () => assembledViewModelOf(assemblies).finish(
    written.result,
    artifactFileExistence(written.runDirectory),
    {
      ...(plannedWriteScreenCount === undefined ? {} : { plannedWriteScreenCount }),
      ...(isOutsideReadScope === undefined ? {} : { isOutsideReadScope }),
    },
  ));
  // MEM-4: HTML は、断片を順に描きながら書く（全部を 1 つの文字列にしない）。Q45: 描いて書き終えるまでを測る。
  const reportHtml = measuredRunFinishChunks(debugTiming, 'REPORT_HTML', renderHtmlReportChunks(viewModel));
  // AUD-1d: 集めた証拠を全部入れ、大きいときは部に分ける（部の名前は `bundleFileName`）。MEM-2: 部の割り当てと manifest を先に決め（参照の確かめもここで
  // 終える）、部は 1 つずつ作って書く。
  const prepared = await measureRunFinish(debugTiming, 'BUNDLE_PREPARE',
    () => prepareChatGptBundleParts(viewModel, written.result, artifactBundleFiles(written.runDirectory)));
  const reportParts = (written: number): void => onFinishingStep({ step: 'REPORT', bundleParts: { written, total: prepared.partCount } });
  reportParts(0);
  await writer.writePresentation(written, {
    reportHtml,
    // PL-R: 報告の小さなまとめ（同じ表示用モデルから。画面の作業の画面が問題の数を読む）。
    reportSummary: reportSummaryDocumentOf(viewModel),
    bundle: {
      bytes: { partCount: prepared.partCount, parts: measuredRunFinishChunks(debugTiming, 'BUNDLE_PARTS', bundlePartBytesOf(prepared, reportParts)) },
      lastExecutionFinishedAt: viewModel.summary.executions.lastFinishedAt,
      profileName,
    },
  });
  const { runId, runStatus } = written.result.run;
  return {
    runId,
    runDirectory: written.runDirectory,
    runStatus,
    exitCode: exitCodeForRunStatus(runStatus),
    summary: viewModel.summary,
    bundlePartCount: prepared.partCount,
  };
}

/** Q51b: writeRun が 1 回だけ渡した、表示用モデルの組み立て（`pageVisitor` の決まり。ほかの数は、作りの誤り）。 */
function assembledViewModelOf(assemblies: readonly PublishedReportViewModelAssembly[]): PublishedReportViewModelAssembly {
  const [assembly] = assemblies;
  if (assemblies.length !== 1 || assembly === undefined) {
    throw new Error(`writeRun must give the pages to one view model assembly, not ${String(assemblies.length)}`);
  }
  return assembly;
}

/**
 * 用意したバンドルの部の ZIP を、順に 1 つずつ作って渡す（`writePresentation` が受け取るたびに書く）。D436: 受け手が次の部を求めた時（渡した部を書き終えた時）に、
 * 書き終えた部の数を `onPartWritten` に渡す。
 */
async function* bundlePartBytesOf(
  prepared: PreparedChatGptBundle,
  onPartWritten: (written: number) => void,
): AsyncGenerator<Uint8Array, void, undefined> {
  let written = 0;
  for await (const part of prepared.parts()) {
    yield part.bytes;
    written += 1;
    onPartWritten(written);
  }
}
