// D-04（Q39）: ジョブの結果のファイルの読み取りと記録の持ち主（ジョブの管理 `../audit-job-manager.ts` から分けた。振る舞いは同じ）。ワーカーが Run の
// ディレクトリに書いた成果物（`discovery.json`・`read-evidence.json`・`action-run.json`・`entry-check.json`）を、リンクをたどらずに読み、成果物の
// スキーマとジョブの値で確かめた結果（`JobResultVerdict`）を返す。確かめた発見の索引と READ の確かめの結果を管理データに記録する（`recordJobResult`）。
// 書き込みの結果の締め（`#settleWrite`）は、ジョブの管理に残す（予約を締める口を参照してよいのは、保存の部品とジョブの管理だけ）。
import {
  ACTION_RUN_ARTIFACT_FILE_NAME,
  DISCOVERY_ARTIFACT_FILE_NAME,
  ENTRY_CHECK_ARTIFACT_FILE_NAME,
  READ_EVIDENCE_ARTIFACT_FILE_NAME,
} from '../../../core/artifact-layout.js';
import { readContainedArtifactFile } from '../../../core/contained-artifact-file.js';
import type { RunStatus } from '../../../core/contracts.js';
import { sortedKeysJsonOf } from '../../../core/sorted-keys-json.js';
import { validateArtifact, type ArtifactSchemaName } from '../../../core/schema-validator.js';
import {
  discoveryCandidatesOf,
  discoveryReadPagePaths,
  discoverySummaryOf,
  mergeDiscoveryCandidates,
  sameJobAuthenticationSummary,
  type DiscoveryDocument,
} from '../../../discovery/discovery-result.js';
import { readCheckEvidenceTargetOf, readEvidenceSummaryOf, type ReadEvidenceDocument } from '../../../discovery/read-check-evaluation.js';
import type { ActionRunDocument } from '../../actions/action-contracts.js';
import { actionRunMatchesWriteStart } from '../../actions/action-api-summary.js';
import { entryCheckSummaryOf, type EntryCheckDocument } from '../../entry-check.js';
import type { ControlDatabase } from '../../store/control-database.js';
import {
  WORKER_DISCOVERY_JOB_KIND,
  WORKER_ENTRY_CHECK_JOB_KIND,
  WORKER_READ_CHECK_JOB_KIND,
  isWorkerStartApiWrite,
  isWorkerWriteJobKind,
  type WorkerStartApiWrite,
  type WorkerStartReadCheck,
  type WorkerStartSearchCheck,
  type WorkerStartWrite,
} from '../../worker-protocol.js';
import { discoveryIndexEntryOf, recordDiscoveryCandidates } from '../discovery-index-store.js';
import type { AuditJobFailureReason, AuditJobKind, WriteReportCheck } from '../job-records.js';
import { recordReadCheckResults } from '../read-check-store.js';
import { checkWriteReport } from '../write-report-check.js';
import type { FinishedJobEnding, JobEnding, JobResultVerdict, WriteJobState } from './job-state.js';

/** 結果を読むジョブの値（ジョブの管理の追っているジョブのうち、結果の確かめと記録が読む欄）。 */
export interface JobResultSource {
  readonly jobId: string;
  readonly jobKind: AuditJobKind;
  readonly profileId: string;
  readonly outputDirectory: string;
  readonly readChecks: readonly WorkerStartReadCheck[] | null;
  readonly searchChecks: readonly WorkerStartSearchCheck[] | null;
  readonly writeSpec: WorkerStartWrite | WorkerStartApiWrite | null;
  readonly write: WriteJobState | null;
  readonly ending: JobEnding | null;
}

/** 確かめた結果を記録する先（管理データと、背後の誤りの受け手）。 */
export interface JobResultRecording {
  readonly database: ControlDatabase;
  readonly onBackgroundError: (error: unknown) => void;
}

/** 入口の確かめの結果を読めないときの、ジョブの失敗の理由（T43c）。 */
const ENTRY_CHECK_RESULT_INVALID_REASON = 'ENTRY_CHECK_RESULT_INVALID' satisfies AuditJobFailureReason;

/** 入口の確かめの結果を読めない・合わない（T43c）。 */
const ENTRY_CHECK_RESULT_INVALID: JobResultVerdict = Object.freeze({ kind: 'INVALID', reason: ENTRY_CHECK_RESULT_INVALID_REASON });

/** 発見の結果を読めないときの、ジョブの失敗の理由（T27d）。 */
export const DISCOVERY_RESULT_INVALID_REASON = 'DISCOVERY_RESULT_INVALID' satisfies AuditJobFailureReason;

/** READ の確かめの結果を読めないときの、ジョブの失敗の理由（T27e）。 */
export const READ_CHECK_RESULT_INVALID_REASON = 'READ_CHECK_RESULT_INVALID' satisfies AuditJobFailureReason;

/** 書き込みの結果を読めないときの、ジョブの失敗の理由（T30e）。 */
export const WRITE_RESULT_INVALID_REASON = 'WRITE_RESULT_INVALID' satisfies AuditJobFailureReason;

/** 書き込みの結果を読めない・合わない（T30e）。 */
export const WRITE_RESULT_INVALID: JobResultVerdict = Object.freeze({ kind: 'INVALID', reason: WRITE_RESULT_INVALID_REASON });
/** T32g: `action-run.json` を使えなかったジョブの、報告の確かめの結果（報告を照らしていない。配らない）。 */
export const WRITE_REPORT_RESULT_INVALID = 'RESULT_INVALID' satisfies WriteReportCheck;

/** 発見の結果を読めない・合わない（T27d）。 */
const DISCOVERY_RESULT_INVALID: JobResultVerdict = Object.freeze({ kind: 'INVALID', reason: DISCOVERY_RESULT_INVALID_REASON });

/** READ の確かめの結果を読めない・合わない（T27e）。 */
const READ_CHECK_RESULT_INVALID: JobResultVerdict = Object.freeze({ kind: 'INVALID', reason: READ_CHECK_RESULT_INVALID_REASON });

/** 索引に記録する発見の Run の状態（画面を読んだ Run。`FAILED` と `ABORTED_BY_SAFETY` は記録しない。T27d）。 */
const DISCOVERY_INDEXED_RUN_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>(['COMPLETE', 'PARTIAL']);

/**
 * 出力先（`outputDirectory`）の Run のディレクトリ（`runDirectory`。出力先からの相対）の成果物（`fileName`）を、リンクをたどらずに読み
 * （`readContainedArtifactFile`）、成果物のスキーマ（`schema`）で確かめた値を返す（T27d・T27e で共有）。読めない・JSON でない・合わなければ
 * `null`。例外を投げない。
 */
export async function readRunArtifact(outputDirectory: string, runDirectory: string, fileName: string, schema: ArtifactSchemaName): Promise<unknown> {
  try {
    const read = await readContainedArtifactFile(outputDirectory, `${runDirectory}/${fileName}`);
    if (!read.ok) {
      return null;
    }
    const value: unknown = JSON.parse(read.bytes.toString('utf8'));
    return (await validateArtifact(schema, value)).ok ? value : null;
  } catch {
    return null;
  }
}

/**
 * ジョブの結果のファイルを読んで確かめる（T27d の発見、T27e の READ の確かめ）。Run を実行した結果（`FINISHED` の `RAN`）でなければ、または発見と
 * READ の確かめでなければ `null`（今までどおりに記録する）。例外を投げない。
 */
export async function readJobResult(job: JobResultSource): Promise<JobResultVerdict | null> {
  const ending = job.ending;
  if (ending?.kind !== 'FINISHED' || ending.outcome.kind !== 'RAN') {
    return null;
  }
  if (job.jobKind === WORKER_DISCOVERY_JOB_KIND) {
    return readDiscoveryResult(job, ending);
  }
  if (job.jobKind === WORKER_READ_CHECK_JOB_KIND) {
    return readReadCheckResult(job, ending);
  }
  if (isWorkerWriteJobKind(job.jobKind)) {
    return readWriteResult(job, ending);
  }
  if (job.jobKind === WORKER_ENTRY_CHECK_JOB_KIND) {
    return readEntryCheckResult(job, ending);
  }
  return null;
}

/**
 * 入口の確かめのジョブの結果（`entry-check.json`）を読んで確かめる（T43c）。出力先の Run のディレクトリの `entry-check.json` を、リンクをたどらずに
 * 読み、成果物のスキーマ（`entry-check`）、ジョブの ID、Run の ID、Run Status、`FINISHED` の件数の要約と、ファイルから求めた要約の一致を確かめる。
 * どれかが通らなければ `INVALID`（ジョブは `ENTRY_CHECK_RESULT_INVALID`）。例外を投げない。管理データには結果を記録しない（成果物が正）。
 */
async function readEntryCheckResult(job: JobResultSource, ending: FinishedJobEnding): Promise<JobResultVerdict> {
  const { runId, runDirectory, runStatus } = ending.outcome;
  const reported = ending.entryCheck;
  if (runDirectory === null || reported === null) {
    return ENTRY_CHECK_RESULT_INVALID;
  }
  const value = await readRunArtifact(job.outputDirectory, runDirectory, ENTRY_CHECK_ARTIFACT_FILE_NAME, 'entry-check');
  if (value === null) {
    return ENTRY_CHECK_RESULT_INVALID;
  }
  const document = value as EntryCheckDocument;
  const summary = entryCheckSummaryOf(document);
  if (
    document.jobId !== job.jobId
    || document.runId !== runId
    || document.runStatus !== runStatus
    || summary.endReason !== reported.endReason
    || summary.loginPage !== reported.loginPage
    || summary.proposedSelectors !== reported.proposedSelectors
  ) {
    return ENTRY_CHECK_RESULT_INVALID;
  }
  return Object.freeze({ kind: 'ENTRY_CHECK', document });
}

/**
 * 書き込みのジョブの結果（`action-run.json`）を読んで確かめる（T30e）。出力先の Run のディレクトリの `action-run.json` を、リンクをたどらずに読み、
 * 成果物のスキーマ（`action-run`）、ジョブの ID、Run の ID、プロファイル、シナリオと版、許可、送信の報告（受けていれば同じ送信の状態と止めた理由）を
 * 確かめる。T31f: `update`（UPDATE の記録）は、UPDATE のジョブだけが持ち、対象の ID が `START` で写した値（許可の対象の ID）と同じ。どれかが
 * 通らなければ `INVALID`。例外を投げない。
 */
async function readWriteResult(job: JobResultSource, ending: FinishedJobEnding): Promise<JobResultVerdict> {
  const { runId, runDirectory } = ending.outcome;
  const write = job.write;
  if (runDirectory === null || write === null) {
    return WRITE_RESULT_INVALID;
  }
  const value = await readRunArtifact(job.outputDirectory, runDirectory, ACTION_RUN_ARTIFACT_FILE_NAME, 'action-run');
  if (value === null) {
    return WRITE_RESULT_INVALID;
  }
  const document = value as ActionRunDocument;
  const reported = write.submission;
  if (
    document.jobId !== job.jobId
    || document.runId !== runId
    || document.profileId !== job.profileId
    || document.scenarioId !== write.scenarioId
    || document.scenarioRevision !== write.scenarioRevision
    || document.grantId !== write.grantId
    // T30f: seed の記録は、START で送ったものと同じ（ほかの生成の記録を書いた成果物は使わない）。
    || job.writeSpec === null
    || sortedKeysJsonOf(document.seedRecord) !== sortedKeysJsonOf(job.writeSpec.seedRecord)
    || (reported !== null && (document.submission !== reported.submission || document.blockReason !== reported.blockReason))
    // T41b: API の更新の START も対象の ID を持つ（`update.targetRecordId`）。記録の対象の ID は、form と同じく START の対象の ID と同じ。
    || (document.update?.targetRecordId ?? null) !== (job.writeSpec.update?.targetRecordId ?? null)
    // T40c（Task 40 の設計書 3.4）: 版 1.1 の送り方と API の要約が、`START` の書き込みの指定（承認した API の指定）と同じ（FORM の START には
    // FORM の記録だけ。手書きの確かめ `actionRunRuleErrors` を含む）。
    || !actionRunMatchesWriteStart(document, isWorkerStartApiWrite(job.writeSpec) ? job.writeSpec.api : null)
  ) {
    return WRITE_RESULT_INVALID;
  }
  // T32g: 報告（2 つの JSON、HTML、バンドル）を照らす（`START` の承認の要約の事実との一致は、親のメモリにあるここでだけ照らせる）。
  const reportCheck = await checkWriteReport({
    actionRun: document,
    approvalFacts: job.writeSpec.approvalFacts,
    readFile: async (fileName) => {
      const read = await readContainedArtifactFile(job.outputDirectory, `${runDirectory}/${fileName}`);
      return read.ok ? read.bytes : null;
    },
  });
  return Object.freeze({ kind: 'WRITE', document, reportCheck });
}

/**
 * 発見のジョブの結果（`discovery.json`）を読んで確かめる（T27d。Task 27 の設計書の変更履歴「T27b・T27c の報告と T27d の前の判断」の (3)、
 * 「Blocker: T27d」の行）。
 * - 出力先（開始の直前のターゲット設定）の、Run のディレクトリの `discovery.json` を、リンクをたどらずに読む（`readRunArtifact`）。
 * - 成果物のスキーマ（`discovery`）、ジョブの ID、Run の ID、Run Status、`FINISHED` の件数の要約と、ファイルから求めた件数の一致を確かめる。
 * どれかが通らなければ `INVALID`。例外を投げない。
 */
async function readDiscoveryResult(job: JobResultSource, ending: FinishedJobEnding): Promise<JobResultVerdict> {
  const { runId, runDirectory, runStatus } = ending.outcome;
  if (runDirectory === null) {
    return DISCOVERY_RESULT_INVALID;
  }
  const value = await readRunArtifact(job.outputDirectory, runDirectory, DISCOVERY_ARTIFACT_FILE_NAME, 'discovery');
  if (value === null) {
    return DISCOVERY_RESULT_INVALID;
  }
  const document = value as DiscoveryDocument;
  const summary = discoverySummaryOf(document);
  const reported = ending.discovery;
  if (
    document.jobId !== job.jobId
    || document.runId !== runId
    || document.runStatus !== runStatus
    || reported === null
    || summary.pagesRead !== reported.pagesRead
    || summary.pagesNotRead !== reported.pagesNotRead
    || summary.candidates !== reported.candidates
    // T37a（Task 37 の設計書 3.1）: 監査の段の数も、成果物と同じ（どちらもないか、同じ数）。
    || !sameJobAuthenticationSummary(summary.authentication, reported.authentication)
  ) {
    return DISCOVERY_RESULT_INVALID;
  }
  return Object.freeze({ kind: 'DISCOVERY', document });
}

/**
 * READ の確かめのジョブの結果（`read-evidence.json`）を読んで確かめる（T27e）。出力先の Run のディレクトリの `read-evidence.json` を、リンクを
 * たどらずに読み、成果物のスキーマ（`read-evidence`）、ジョブの ID、Run の ID、Run Status、`FINISHED` の件数の要約、定義の一覧（`START` の定義と
 * 同じ ID・版・対象の識別の digest が同じ順）を確かめる。どれかが通らなければ `INVALID`。例外を投げない。
 */
async function readReadCheckResult(job: JobResultSource, ending: FinishedJobEnding): Promise<JobResultVerdict> {
  const { runId, runDirectory, runStatus } = ending.outcome;
  if (runDirectory === null || job.readChecks === null) {
    return READ_CHECK_RESULT_INVALID;
  }
  const value = await readRunArtifact(job.outputDirectory, runDirectory, READ_EVIDENCE_ARTIFACT_FILE_NAME, 'read-evidence');
  if (value === null) {
    return READ_CHECK_RESULT_INVALID;
  }
  const document = value as ReadEvidenceDocument;
  const summary = readEvidenceSummaryOf(document);
  const reported = ending.readCheck;
  const started = job.readChecks;
  // T37d: 対象（種類、候補の識別の digest、画面の path）も、開始の定義と同じ（`readCheckEvidenceTargetOf` の形で比べる）。
  const sameChecks = document.checks.length === started.length && document.checks.every((check, index) => {
    const startedCheck = started[index];
    if (startedCheck === undefined || check.readCheckId !== startedCheck.readCheckId || check.readCheckRevision !== startedCheck.readCheckRevision) {
      return false;
    }
    const target = readCheckEvidenceTargetOf(startedCheck.definition);
    return check.targetKind === target.targetKind
      && check.targetIdentityDigest === target.targetIdentityDigest
      && check.targetPagePath === target.targetPagePath;
  });
  // RCA-6: 検索の確かめの組も、開始の組と同じ鍵が同じ順（件数の要約の組の数と誤りの数も、成果物と同じ）。
  const startedSearch = job.searchChecks ?? [];
  const sameSearchChecks = document.searchChecks.length === startedSearch.length
    && document.searchChecks.every((check, index) => check.key === startedSearch[index]?.key);
  if (
    document.jobId !== job.jobId
    || document.runId !== runId
    || document.runStatus !== runStatus
    || reported === null
    || summary.checks !== reported.checks
    || summary.executed !== reported.executed
    || summary.searchChecks !== reported.searchChecks
    || summary.searchCheckErrors !== reported.searchCheckErrors
    || !sameSearchChecks
    // T37a（Task 37 の設計書 3.1）: 監査の段の数も、成果物と同じ（どちらもないか、同じ数）。
    || !sameJobAuthenticationSummary(summary.authentication, reported.authentication)
    || !sameChecks
  ) {
    return READ_CHECK_RESULT_INVALID;
  }
  return Object.freeze({ kind: 'READ_CHECK', document });
}

/**
 * 確かめたジョブの結果を記録する（T27d の発見の索引、T27e の READ の確かめの結果）。ジョブを終わりにする書き込みの前に、別のトランザクションで
 * 行う（途中で落ちたら、記録は済みでジョブは中断になる）。記録できたら（記録しない Run も）`null`、読めない・合わない・記録できなければ、ジョブの
 * 失敗の理由を返す。
 */
export function recordJobResult(recording: JobResultRecording, job: JobResultSource, result: JobResultVerdict, at: string): AuditJobFailureReason | null {
  switch (result.kind) {
    case 'INVALID':
      return result.reason;
    case 'DISCOVERY':
      return recordDiscoveryIndex(recording, job, result.document, at) ? null : DISCOVERY_RESULT_INVALID_REASON;
    case 'READ_CHECK':
      return recordReadCheckResultsOf(recording, job, result.document, at) ? null : READ_CHECK_RESULT_INVALID_REASON;
    case 'WRITE':
      // T30e: 書き込みの結果は、ジョブの管理の `#exited` の締め（`#settleWrite`）が記録する。
      return null;
    case 'ENTRY_CHECK':
      // T43c: 入口の確かめの結果は記録しない（成果物が正。画面は確かめた成果物を読む）。
      return null;
  }
}

/**
 * 確かめた発見の結果を、候補の索引に記録する（T27d）。画面を読んだ Run（Run Status が `COMPLETE` か `PARTIAL`）だけ、同じ識別の digest の候補を
 * まとめ（`mergeDiscoveryCandidates`）、読み切れた画面の path（`discoveryReadPagePaths`）とともに、1 つのトランザクションで書く
 * （`recordDiscoveryCandidates`）。記録できたか（記録しない Run も真）を返す。索引が受けない形なら偽。
 */
function recordDiscoveryIndex({ database, onBackgroundError }: JobResultRecording, job: JobResultSource, document: DiscoveryDocument, at: string): boolean {
  if (!DISCOVERY_INDEXED_RUN_STATUSES.has(document.runStatus)) {
    return true;
  }
  try {
    recordDiscoveryCandidates(database, {
      profileId: job.profileId,
      jobId: job.jobId,
      at,
      entries: mergeDiscoveryCandidates(discoveryCandidatesOf(document)).map(discoveryIndexEntryOf),
      readPagePaths: discoveryReadPagePaths(document),
    });
    return true;
  } catch (error) {
    if (!(error instanceof RangeError)) {
      onBackgroundError(error);
    }
    return false;
  }
}

/**
 * 確かめた READ の確かめの結果を、`read_check_results` に記録する（T27e）。確かめた定義（`EXECUTED`）の結果を、1 つのトランザクションで書く
 * （`recordReadCheckResults`。定義の版が今の版と違う結果は、記録の部品が書かない）。記録できたか（確かめた定義が 0 件でも真）を返す。記録の部品が
 * 受けない形なら偽（何も書かない）。
 */
function recordReadCheckResultsOf({ database, onBackgroundError }: JobResultRecording, job: JobResultSource, document: ReadEvidenceDocument, at: string): boolean {
  try {
    recordReadCheckResults(database, document.checks.flatMap((check) => (check.state === 'EXECUTED'
      ? [{ jobId: job.jobId, readCheckId: check.readCheckId, readCheckRevision: check.readCheckRevision, result: check.result, at }]
      : [])));
    return true;
  } catch (error) {
    if (!(error instanceof RangeError)) {
      onBackgroundError(error);
    }
    return false;
  }
}
