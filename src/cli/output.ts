/**
 * CLI の表示の組み立て（Task 14〜17 の設計書 第7章、UI追補設計書 第3章、`ui-ux-ssot.md` 第5章）。
 * - 日本語の文言は `src/presentation/messages.ts`、ラベルは `src/presentation/catalog.ts`、件数の書式は `src/presentation/format.ts`
 *   から取る。このファイルには、行の並べ方（字下げ、箇条書きの印）だけを置く。
 * - 実行の結果の件数は、表示用モデル（`ReportViewModel.summary`）から取る。数え直さない（UI追補設計書 4.1）。
 * - 実行中の進み具合の件数と時間は、Run Coordinator が渡す事実（`RunProgressReport`）から取る。計算しない（サイトへの負荷の制御の設計書 4.8）。
 * - 技術的な詳細（英語のエラーの文、パス）は、1行にして、そのまま示す。スタックトレースは示さない。
 */
import type { ConfigError, ConfigErrorKind } from '../config/config-error.js';
import type { AuditConfig } from '../config/types.js';
import { RUN_ARTIFACT_FILE_NAMES, artifactFilePath, bundleFileName } from '../core/artifact-layout.js';
import { BEAKSIGHT_BLOCK_RELATIONS } from '../core/beaksight-block-relation.js';
import { RUN_STATUSES, type RunProgressReport, type RunStatus } from '../core/contracts.js';
import { safeErrorMessage } from '../core/errors.js';
import { normalizeWhitespace, replaceControlCharacters } from '../core/text.js';
import {
  BEAKSIGHT_BLOCK_RELATION_CATALOG,
  RUN_EXECUTION_END_REASON_CATALOG,
  RUN_STATUS_CATALOG,
  SEVERITY_CATALOG,
  SEVERITY_GROUP_CATALOG,
  SEVERITY_GROUPS,
  severitiesInGroup,
  sortByDisplayOrder,
} from '../presentation/catalog.js';
import { formatCount, formatDuration, formatElapsedTime, formatInteger, formatRequestsWithPeak, formatTimes } from '../presentation/format.js';
import type { RunVersionDifference, RunVersionField } from '../orchestration/run-checkpoint.js';
import type { AuditRunCheckpointWarning, AuditRunResumeDecision, AuditRunStartNotice } from '../orchestration/audit-run.js';
import type { RunNotice, RunResumeUnavailableReason } from '../orchestration/run-coordinator.js';
import {
  AUDIT_SEND_TEXT,
  BEAKSIGHT_BLOCK_RELATION_SUMMARY_TEXT,
  CLI_COMMAND_DESCRIPTIONS,
  CLI_OPTION_DESCRIPTIONS,
  CLI_TEXT,
  MEASUREMENT_TAG_TEXT,
  PAGE_COVERAGE_ITEMS,
  RUN_SUMMARY_TEXT,
  authSessionLostNoticeText,
  checkpointStoreFailedText,
  cliCountText,
  cliFieldText,
  countWithDetailsText,
  describeConfigError,
  differentConfigRunText,
  differentVersionRunText,
  evidenceSufficiencyEntries,
  finalizingRunText,
  findingGroupCountsLabelText,
  finishedCheckpointCleanupFailedText,
  labelWithCodeText,
  listText,
  progressItemsText,
  resumingRunText,
  serviceRequestPacingWaitText,
  siteUnavailableRecheckText,
  siteUnavailableSlowdownText,
  siteUnavailableStopText,
  specifiedLimitText,
  truncatedListText,
  unreadableCheckpointText,
  versionDifferenceText,
} from '../presentation/messages.js';
import type { RunSummaryView } from '../report/view-model.js';
import { CLI_COMMANDS, CLI_OPTION_NAMES } from './arguments.js';
import {
  CONFIG_ERROR_EXIT_CODE,
  CONFIG_ERROR_OUTCOME,
  INTERRUPTED_EXIT_CODE,
  INTERRUPTED_OUTCOME,
  RUN_UNAVAILABLE_EXIT_CODE,
  RUN_UNAVAILABLE_OUTCOME,
  exitCodeForRunStatus,
} from '../core/exit-codes.js';

/** 使い方の表示で使う、プログラムの名前（`package.json` の `bin`）。 */
const PROGRAM_NAME = 'beaksight';
/** 見出しの下の項目の字下げ。 */
const ITEM_INDENT = '  ';
/** 項目の説明の字下げ。 */
const DESCRIPTION_INDENT = '      ';
/** 詳細の一覧の、箇条書きの印。 */
const DETAIL_BULLET = '- ';
/** 見出しの後ろの区切り。 */
const HEADING_SUFFIX = ':';

/** 使い方の表示を添える、設定のエラーの種類（CLI の引数とコマンドの誤り）。 */
const USAGE_ERROR_KINDS: ReadonlySet<ConfigErrorKind> = new Set<ConfigErrorKind>([
  'COMMAND_MISSING',
  'UNKNOWN_COMMAND',
  'INVALID_ARGUMENTS',
  'CONFLICTING_ARGUMENTS',
]);

/** 制御文字（Unicode の一般カテゴリ Cc）の置き換え。端末の表示を乱さないよう、空白にする。 */
const CONTROL_CHARACTER_REPLACEMENT = ' ';

/** 不明な値（例外、文字列）を、1行の技術的な詳細にする（上限付き。制御文字と改行は空白にする）。 */
export const technicalDetailText = (value: unknown): string =>
  normalizeWhitespace(replaceControlCharacters(safeErrorMessage(value), CONTROL_CHARACTER_REPLACEMENT));

const heading = (text: string): string => `${text}${HEADING_SUFFIX}`;

/** 技術的な詳細の一覧の行（なければ空）。 */
const detailLines = (details: readonly unknown[]): readonly string[] =>
  details.length === 0
    ? []
    : [heading(CLI_TEXT.detailsHeading), ...details.map((detail) => `${ITEM_INDENT}${DETAIL_BULLET}${technicalDetailText(detail)}`)];

/** 使い方の行。コマンドとオプションは CLI の一覧の順、終了コードは終了コードの表の順（小さい順）。 */
export function usageLines(): readonly string[] {
  const exitCodeRows = [
    ...RUN_STATUSES.map((status) => ({
      code: exitCodeForRunStatus(status),
      label: labelWithCodeText(RUN_STATUS_CATALOG[status].label, status),
    })),
    { code: CONFIG_ERROR_EXIT_CODE, label: labelWithCodeText(CLI_TEXT.configErrorHeading, CONFIG_ERROR_OUTCOME) },
    // 設定のエラーと同じ値（中断した Run の再開の設計書 4.7.1）。並べ替えは安定なので、設定のエラーの行の後に並ぶ。
    { code: RUN_UNAVAILABLE_EXIT_CODE, label: labelWithCodeText(CLI_TEXT.runUnavailableHeading, RUN_UNAVAILABLE_OUTCOME) },
    // 中断（2回目のシグナル。最後の処理をしていない。中断した Run の再開の設計書 4.7、4.7.1）。
    { code: INTERRUPTED_EXIT_CODE, label: labelWithCodeText(CLI_TEXT.interruptedHeading, INTERRUPTED_OUTCOME) },
  ].sort((left, right) => left.code - right.code);
  return [
    cliFieldText(CLI_TEXT.usage.heading, [PROGRAM_NAME, CLI_TEXT.usage.commandPlaceholder, CLI_TEXT.usage.optionsPlaceholder].join(' ')),
    '',
    heading(CLI_TEXT.usage.commandsHeading),
    ...CLI_COMMANDS.flatMap((command) => [`${ITEM_INDENT}${command}`, `${DESCRIPTION_INDENT}${CLI_COMMAND_DESCRIPTIONS[command]}`]),
    '',
    heading(CLI_TEXT.usage.optionsHeading),
    ...CLI_OPTION_NAMES.flatMap((name) => {
      const { valueName, description } = CLI_OPTION_DESCRIPTIONS[name];
      const option = valueName === null ? `--${name}` : `--${name} <${valueName}>`;
      return [`${ITEM_INDENT}${option}`, `${DESCRIPTION_INDENT}${description}`];
    }),
    '',
    heading(CLI_TEXT.usage.exitCodesHeading),
    ...exitCodeRows.map(({ code, label }) => `${ITEM_INDENT}${code}${ITEM_INDENT}${label}`),
  ];
}

/** 設定のエラーの行（日本語の説明、技術的な詳細の一覧、引数の誤りなら使い方）。 */
export function configErrorLines(error: ConfigError): readonly string[] {
  return [
    cliFieldText(CLI_TEXT.configErrorHeading, describeConfigError(error.kind)),
    ...detailLines(error.details),
    ...(USAGE_ERROR_KINDS.has(error.kind) ? ['', ...usageLines()] : []),
  ];
}

/** Run の外の失敗（artifact の書き出しの失敗、予期しない例外）の行。例外の文を、技術的な詳細として1行で示す。 */
export function failureLines(description: string, error: unknown): readonly string[] {
  return [description, ...detailLines([error])];
}

/**
 * Run のディレクトリを作れなかった Run の行（DEF-009）。artifact は書かないので、結果の要約（artifact の場所）の代わりに示す。
 * 日本語の説明、Run Status（値そのものを添える）、作れなかった Run のディレクトリのパス、技術的な詳細（作成の失敗の1行）の順。
 */
export function runDirectoryUnavailableLines(input: {
  readonly alreadyExists: boolean;
  readonly runStatus: RunStatus;
  readonly runDirectory: string;
  readonly cause: unknown;
}): readonly string[] {
  return [
    input.alreadyExists ? CLI_TEXT.failure.runDirectoryExists : CLI_TEXT.failure.runDirectoryUnavailable,
    cliFieldText(RUN_SUMMARY_TEXT.runStatus, labelWithCodeText(RUN_STATUS_CATALOG[input.runStatus].label, input.runStatus)),
    cliFieldText(CLI_TEXT.failure.runDirectory, input.runDirectory),
    ...detailLines([input.cause]),
  ];
}

/** `validate-config` の成功の行。 */
export function validConfigLines(config: AuditConfig): readonly string[] {
  return [
    CLI_TEXT.validateConfig.succeeded,
    cliFieldText(RUN_SUMMARY_TEXT.target, config.target.id),
    cliFieldText(RUN_SUMMARY_TEXT.startUrl, config.site.startUrl),
  ];
}

/** `run` の開始の行（出力先の Run のディレクトリは、Run の ID が決まった後の、結果の行で示す）。 */
export function runStartedLines(config: AuditConfig): readonly string[] {
  return [
    CLI_TEXT.run.started,
    cliFieldText(RUN_SUMMARY_TEXT.target, config.target.id),
    cliFieldText(RUN_SUMMARY_TEXT.startUrl, config.site.startUrl),
  ];
}

/**
 * `run` の実行中の進み具合の1行（サイトへの負荷の制御の設計書 4.8）。ページの監査が1つ終わるたびに、Run Coordinator が渡す事実
 * （`RunProgressReport`）から作る。値は、事実をそのまま書式にかけるだけで、計算しない（直近の1分の件数も、事実のもの）。
 * 項目の順: 監査を終えたページ（発見したページと、ページ数の上限を添える）、ページの読み込みの回数、許可 Origin への要求（直近の1分の
 * 件数と、1分あたりの最大を添える）、許可 Origin の外への要求、経過時間。
 */
/**
 * `run` の実行中の知らせの1行（Run Coordinator の `RunNotice`。サイトが応答しないときに Run を止める設計書 3.5.4、3.6.2）。知らせの事実
 * （種類と、その値）を、文言（`messages.ts`）と書式（`format.ts`）にかけるだけで、計算しない。
 * - `SITE_UNAVAILABLE_RECHECK`: サイトの不調でページを捨てた後、待ってから同じページを確かめ直す（待つ時間は `formatDuration`。何回目かと
 *   最大の回数は、そのまま）。
 * - `SITE_UNAVAILABLE_SLOWDOWN`: 確かめ直しで応答が戻ったので、ページの読み込みの間隔を延ばして続ける（新しい間隔は `formatDuration`）。
 * - `SERVICE_REQUEST_PACING_WAIT`（DEF-141）: 承認したサービスへの要求の 1 分あたりの上限で、次の読み込みの前に待つ（待つ時間と合計は `formatDuration`。
 *   回数は、そのまま）。
 */
export function runNoticeLines(notice: RunNotice): readonly string[] {
  switch (notice.kind) {
    case 'SERVICE_REQUEST_PACING_WAIT':
      return [serviceRequestPacingWaitText(formatDuration(notice.waitMs), notice.waitCount, formatDuration(notice.totalWaitMs))];
    case 'SITE_UNAVAILABLE_RECHECK':
      return [siteUnavailableRecheckText(notice.url, formatDuration(notice.delayMs), notice.attempt, notice.maxAttempts)];
    case 'SITE_UNAVAILABLE_SLOWDOWN':
      return [siteUnavailableSlowdownText(formatDuration(notice.minIntervalMs))];
    case 'AUTH_SESSION_LOST':
      // T25d: CLI は認証つきの Run を行わないが、知らせの種類を網羅する（同じ形の 1 行）。
      return [authSessionLostNoticeText(notice.url)];
  }
}

export function runProgressLines(report: RunProgressReport): readonly string[] {
  const text = CLI_TEXT.progress;
  return [
    cliFieldText(
      text.heading,
      progressItemsText([
        cliCountText(
          text.pagesFinished,
          countWithDetailsText(formatCount(report.pagesFinished), [
            cliCountText(RUN_SUMMARY_TEXT.coverage.discovered, formatCount(report.pagesDiscovered)),
            cliCountText(text.maxPages, specifiedLimitText(report.maxPages, formatCount)),
          ]),
        ),
        cliCountText(CLI_TEXT.run.navigationCount, formatTimes(report.navigationCount)),
        cliCountText(
          RUN_SUMMARY_TEXT.allowedOriginRequests,
          formatRequestsWithPeak(report.requests.allowedOrigins, report.recentPerMinute.allowedOrigins),
        ),
        cliCountText(text.otherOriginRequests, formatCount(report.requests.otherOrigins.count)),
        cliCountText(text.elapsed, formatElapsedTime(report.elapsedMs)),
      ]),
    ),
  ];
}

/**
 * `run` の結果の行（設計書 第7章）。値は、表示用モデルの `summary` から取る。
 * - Run Status の日本語のラベル（値そのものを添える）
 * - 出力先（Run のディレクトリ）と、HTML レポートとバンドルのパス（AUD-1d: 部に分けたときは、全部の部のパス。部の数は `bundlePartCount`）。バンドルの名前は、最後の実行の終わりの時刻
 *   （表示用モデルの `executions.lastFinishedAt`。どの実行かは表示用モデルが決める。CCX-19）から `bundleFileName` で作る（ChatGPT 用
 *   バンドルのファイル名の設計書 2.3。日時の書式を作り直さない）
 * - ページの網羅（発見、監査、一部未完了、失敗、スキップ）
 * - EV-5: 確かめを待つ問題と、まだ見ていない画面の 2 行（`evidenceSufficiencyEntries`。HTML と同じ言葉）
 * - severity の区分（サイト品質、Safety）ごとの、severity ごとの件数
 * - サイトへの負荷（ページの読み込みの回数と、許可 Origin への要求の件数と1分あたりの最大。サイトへの負荷の制御の設計書 4.5）。
 *   指摘の件数の行の後に置く（HTML レポートの要約の小節の順と同じ）。回数は `formatTimes`、要求の件数と最大は
 *   HTML レポートと共通の `formatRequestsWithPeak` で示す（L7）
 * - 実行の記録（実行の回数と再開の回数。例: `実行: 3回、再開 2回`。中断した Run の再開の設計書 4.8 の「表示」。R6）。負荷の行の後、
 *   未完了の理由の行の前に置く（HTML レポートの要約の小節の順と同じ）。実行が1回でも示す。回数は、表示用モデルの値を `formatTimes` で示す
 * - この起動の終わり方（例: `この起動の終わり方: 実行時間の上限で停止（STOPPED_BY_RUNTIME_LIMIT）`。中断した Run の再開の設計書 4.8 の
 *   2026-10-08 の追補。R9）。実行の記録の行の次に、毎回置く（`COMPLETED` でも示す）。終わり方は、表示用モデルの
 *   `executions.lastEndReason` のまま（ここで決め直さない）。ラベルは表示カタログで引き、Run の状態の行と同じ `labelWithCodeText` で
 *   コードを添える。説明の文は付けない
 * - サイトの不調で止めた場合は、止めたことと再開のしかたの1行（サイトが応答しないときに Run を止める設計書 3.4）。この起動の終わり方の
 *   行の次、未完了の理由の行の前に置く。出すかどうかと詳細は、表示用モデルの `siteUnavailableStop` のまま（ここで判断し直さない）
 * - 未完了の理由がある場合は、その件数
 * - BS-1: 計測のタグを観測した場合は、その行の数の 1 行（表示用モデルの `measurementTags` のまま）
 */
export function runSummaryLines(summary: RunSummaryView, runDirectory: string, bundlePartCount = 1): readonly string[] {
  const coverage = RUN_SUMMARY_TEXT.coverage;
  const counts = summary.findingCounts;
  const { load, executions, beaksightBlockRelation: blockRelation } = summary;
  const groupLines = sortByDisplayOrder(SEVERITY_GROUPS, SEVERITY_GROUP_CATALOG).map((group) =>
    cliFieldText(
      findingGroupCountsLabelText(SEVERITY_GROUP_CATALOG[group].label),
      listText(
        severitiesInGroup(group).map((severity) => cliCountText(SEVERITY_CATALOG[severity].label, formatCount(counts.bySeverity[severity]))),
      ),
    ),
  );
  return [
    CLI_TEXT.run.resultHeading,
    cliFieldText(RUN_SUMMARY_TEXT.runStatus, labelWithCodeText(RUN_STATUS_CATALOG[summary.runStatus].label, summary.runStatus)),
    cliFieldText(CLI_TEXT.run.outputDirectory, runDirectory),
    cliFieldText(CLI_TEXT.run.report, artifactFilePath(runDirectory, RUN_ARTIFACT_FILE_NAMES.report)),
    // AUD-1d: 部に分けたバンドルは、全部の部のパス（部の順）。
    cliFieldText(
      CLI_TEXT.run.bundle,
      listText(Array.from({ length: bundlePartCount }, (_, index) =>
        artifactFilePath(runDirectory, bundleFileName(executions.lastFinishedAt, undefined, { partNumber: index + 1, partCount: bundlePartCount })))),
    ),
    cliFieldText(
      RUN_SUMMARY_TEXT.coverageHeading,
      // T44R2 の M-8: 項目の並びは `PAGE_COVERAGE_ITEMS`（1 か所）。
      listText(PAGE_COVERAGE_ITEMS.map((item) => cliCountText(coverage[item], formatCount(summary.coverage[item])))),
    ),
    // EV-5: 証拠の足り方（表示用モデルの数のまま。2 行）。網羅の行の次、指摘の件数の行の前に置く。
    ...evidenceSufficiencyEntries(summary.evidenceSufficiency, formatCount, summary.operationRecordCount).map(({ label, value }) => cliFieldText(label, value)),
    ...groupLines,
    // BN-d: BeakSight の遮断と結び付く指摘（バンドルの本体から外したサイト品質の指摘）の件数。出すかと件数は、表示用モデルの値のまま。
    ...(blockRelation.linkedFindingCount > 0
      ? [cliFieldText(
        BEAKSIGHT_BLOCK_RELATION_SUMMARY_TEXT.label,
        BEAKSIGHT_BLOCK_RELATION_SUMMARY_TEXT.value(listText(
          sortByDisplayOrder(BEAKSIGHT_BLOCK_RELATIONS, BEAKSIGHT_BLOCK_RELATION_CATALOG)
            .filter((relation) => relation !== 'NONE')
            .map((relation) => cliCountText(BEAKSIGHT_BLOCK_RELATION_CATALOG[relation].label, formatCount(blockRelation.byRelation[relation]))),
        )),
      )]
      : []),
    cliFieldText(
      RUN_SUMMARY_TEXT.loadHeading,
      listText([
        cliCountText(CLI_TEXT.run.navigationCount, formatTimes(load.navigationCount)),
        cliCountText(RUN_SUMMARY_TEXT.allowedOriginRequests, formatRequestsWithPeak(load.requests.allowedOrigins)),
      ]),
    ),
    cliFieldText(
      CLI_TEXT.run.executions,
      listText([formatTimes(executions.count), cliCountText(CLI_TEXT.run.resumes, formatTimes(executions.resumeCount))]),
    ),
    cliFieldText(
      CLI_TEXT.run.lastEndReason,
      labelWithCodeText(RUN_EXECUTION_END_REASON_CATALOG[executions.lastEndReason].label, executions.lastEndReason),
    ),
    ...(summary.siteUnavailableStop === null ? [] : [siteUnavailableStopText(summary.siteUnavailableStop.detail)]),
    // AS-b: 通したことの知らせ（出すかどうかは表示用モデルの `auditSend.prominent` のまま。件数は数え直さない）。
    ...(summary.auditSend.prominent
      ? [
        AUDIT_SEND_TEXT.passedNotice(formatCount(summary.auditSend.passedRequests)),
        // AS-c: 内訳（ほかの Origin への送信と、WebSocket の接続）。
        AUDIT_SEND_TEXT.passedDetail(formatCount(summary.auditSend.passedOtherOriginRequests), formatCount(summary.auditSend.passedWebSockets)),
        // AS-c fix round 1: Guard の判定を通らずに開いた接続と、危険な語の接続（出すかは表示用モデルの `webSocketCaution`）。
        ...(summary.auditSend.webSocketCaution
          ? [AUDIT_SEND_TEXT.webSocketCaution(formatCount(summary.auditSend.passedWebSocketsOutsideGuard), formatCount(summary.auditSend.passedDangerousWebSockets))]
          : []),
      ]
      : []),
    ...(summary.incompleteReasons.length > 0
      ? [cliFieldText(RUN_SUMMARY_TEXT.reasonsHeading, formatCount(summary.incompleteReasons.length))]
      : []),
    // BS-1: 計測のタグの行の数（表示用モデルの一覧のまま。0 なら出さない）。
    ...(summary.measurementTags.tags.length > 0
      ? [cliFieldText(MEASUREMENT_TAG_TEXT.cliLabel, MEASUREMENT_TAG_TEXT.cliValue(formatInteger(summary.measurementTags.tags.length)))]
      : []),
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// 中断した Run の再開の流れの行（中断した Run の再開の設計書 4.7、4.7.1。R5a）。文言は `messages.ts`、数の書式は `format.ts`、一覧を短くする
// 書式は `truncatedListText` のもの。ここには、値の並べ方だけを置く。
// ---------------------------------------------------------------------------------------------------------------

/** 設定が違う途中の Run の知らせで、違う項目のパスを並べる上限（設計書 4.7.1。残りは、件数だけを示す）。 */
export const MAX_LISTED_CONFIG_DIFFERENCES = 5;

/** 違う版の項目の、表示の名前（HTML レポートと共通の、BeakSight の版と Playwright の版のラベル。CCX-29）。 */
const RUN_VERSION_FIELD_LABELS = Object.freeze({
  toolVersion: RUN_SUMMARY_TEXT.toolVersion,
  playwrightVersion: RUN_SUMMARY_TEXT.playwrightVersion,
} as const satisfies Record<RunVersionField, string>);

/** 再開を始められなかった理由（`RunResumeUnavailableError.reason`）ごとの文言。書き漏れは、型のエラーになる。 */
const RUN_RESUME_UNAVAILABLE_TEXTS = Object.freeze({
  CHECKPOINT_STORE_FAILED: checkpointStoreFailedText,
} as const satisfies Record<RunResumeUnavailableReason, (runId: string) => string>);

/** 再開の流れの知らせ（開始の知らせ・再開の判断・保存の終わり方の警告）。種類（`kind`）は 3 つの一覧で重ならない。 */
export type RunResumeNotice = AuditRunStartNotice | AuditRunResumeDecision | AuditRunCheckpointWarning;

/**
 * 再開の流れの知らせの種類から行を引く表（設計書 4.7.1）。書き漏れは、型のエラーになる。
 * - `CHECKPOINT_UNREADABLE`: 途中の Run の再開のための保存を読めないので、再開の対象にしない（壊れた保存）。
 * - `CONFIG_DIFFERS`: 設定が違うので、途中の Run を再開せずに、新しい Run を始める。違う項目のパスは、`MAX_LISTED_CONFIG_DIFFERENCES` 件まで
 *   並べ、残りは件数だけを示す（`truncatedListText`）。
 * - `NEW_RUN`: 新しい Run では、知らせない。
 * - `RESUME`: 途中の Run を、続きから再開する。監査を終えたページの数は、実行中の進み具合の行と同じ書き方（`監査を終えたページ <件数>`）にする。
 * - `FINALIZE_ONLY`: 違反を検出した後の途中の Run なので、新しいページを監査せずに、最後の処理だけを行う。
 * - `CHECKPOINT_FINISH_FAILED`: 最後の出力を書いた後に、保存の終わりを書けなかった警告。
 * - `CHECKPOINT_CLEANUP_FAILED`: 終わった Run の、使わない再開のための保存を消せなかった警告（`path` は、消せなかったもの）。
 */
const RUN_RESUME_NOTICE_LINES: {
  readonly [K in RunResumeNotice['kind']]: (notice: Extract<RunResumeNotice, { readonly kind: K }>) => readonly string[];
} = Object.freeze({
  CHECKPOINT_UNREADABLE: ({ runId }) => [unreadableCheckpointText(runId)],
  CONFIG_DIFFERS: ({ runId, differences }) => [differentConfigRunText(runId, truncatedListText(differences, MAX_LISTED_CONFIG_DIFFERENCES))],
  NEW_RUN: () => [],
  RESUME: ({ runId, completedPages }) => [resumingRunText(runId, cliCountText(CLI_TEXT.progress.pagesFinished, formatCount(completedPages)))],
  FINALIZE_ONLY: ({ runId }) => [finalizingRunText(runId)],
  CHECKPOINT_FINISH_FAILED: () => [CLI_TEXT.resume.finishFailed],
  CHECKPOINT_CLEANUP_FAILED: ({ path }) => [finishedCheckpointCleanupFailedText(technicalDetailText(path))],
});

/** 再開の流れの知らせの行（種類ごとの行は `RUN_RESUME_NOTICE_LINES`）。 */
export const runResumeNoticeLines = (notice: RunResumeNotice): readonly string[] =>
  (RUN_RESUME_NOTICE_LINES[notice.kind] as (notice: RunResumeNotice) => readonly string[])(notice);

/** 版が違うので、途中の Run を再開できずに終える行。違う版の項目を、表示の名前、保存の値、今の値で、項目の順に並べる。 */
export function differentVersionRunLines(runId: string, differences: readonly RunVersionDifference[]): readonly string[] {
  return [differentVersionRunText(
    runId,
    listText(differences.map(({ field, saved, current }) => versionDifferenceText(RUN_VERSION_FIELD_LABELS[field], saved, current))),
  )];
}

/**
 * 再開を始められなかった（`RunResumeUnavailableError`）行。理由ごとの文言と、保存を読み書きできなかった場合は、1行の技術的な詳細
 * （`cause`）を示す。
 */
export function runResumeUnavailableLines(input: {
  readonly reason: RunResumeUnavailableReason;
  readonly runId: string;
  readonly cause: unknown;
}): readonly string[] {
  return [
    RUN_RESUME_UNAVAILABLE_TEXTS[input.reason](input.runId),
    ...(input.reason === 'CHECKPOINT_STORE_FAILED' ? detailLines([input.cause]) : []),
  ];
}
