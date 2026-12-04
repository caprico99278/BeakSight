/**
 * A-06: ジョブの終わり方（止めた理由）の語彙と、その Run Status への写しの唯一の owner。
 * - 語彙（`JOB_END_REASONS`）: 同じ意味（時間の上限・止める要求・ログインの切れ・サービスの要求の上限・サイトの不調・違反・事前の確認の失敗など）を 1 つの
 *   語にする。各ジョブの終わり方の閉じた一覧は、ここから使う分だけを選ぶ（操作さがし `DISCOVERY_END_REASONS`、READ の確かめ `READ_CHECK_END_REASONS`、
 *   入口の確かめ `ENTRY_CHECK_END_REASONS`）。点検の Run の実行の終わり方（`RUN_EXECUTION_END_REASONS`）は、成果物の文字列（`STOPPED_BY_*`）を版を上げずに
 *   残すため、`src/core/contracts.ts` が語彙からの読み替えの表で持つ。
 * - Run Status への写し（`jobRunStatusOf`）: 終わり方の種類（`JOB_END_KINDS`）を Run Status の入力に写し、ジョブは数（読まなかった・判定できなかったなど）だけを
 *   渡す。判定は唯一の owner `deriveRunStatus` に任せる（GATE-ARCH05）。
 * 表示の文言は、表示の表（`src/presentation/`）が持つ（ここは持たない）。
 */
import type { RunStatus } from './contracts.js';
import { deriveRunStatus } from './status.js';

/**
 * ジョブの終わり方の語彙（閉じた一覧）。
 * - `COMPLETED`: 最後まで終えた。`READ`: 入口の確かめで、開始の URL を読んだ。`LEFT_ALLOWED_ORIGINS`: 入口の確かめで、許可 Origin の外へ移った。
 * - `READ_FAILED`: 読み込めたが、凍結できない・読めなかった。`NAVIGATION_FAILED`: 読み込みが失敗した（時間切れを含む）。
 * - `MAX_PAGES_REACHED`・`MAX_RUNTIME_REACHED`: 読む画面の数・実行の時間の上限に届いた（設定どおりの終わり）。
 * - `STOPPED`: 止める要求で止まった。`AUTH_SESSION_LOST`: ログインの状態が切れた。`SERVICE_REQUEST_LIMIT_REACHED`: 承認したサービスの Origin への要求の
 *   上限に届いた。`SITE_UNAVAILABLE`: サイトの不調が続いた。`INTERRUPTED_ABNORMALLY`: 前の回のプロセスが途中で終わった（点検の Run の実行だけ）。
 * - `SAFETY_VIOLATION`: Safety Ledger に不変条件の違反があった。`PREFLIGHT_FAILED`: Run の前の確認が失敗した。
 */
export const JOB_END_REASONS = Object.freeze([
  'COMPLETED',
  'READ',
  'LEFT_ALLOWED_ORIGINS',
  'READ_FAILED',
  'NAVIGATION_FAILED',
  'MAX_PAGES_REACHED',
  'MAX_RUNTIME_REACHED',
  'STOPPED',
  'AUTH_SESSION_LOST',
  'SERVICE_REQUEST_LIMIT_REACHED',
  'SITE_UNAVAILABLE',
  'INTERRUPTED_ABNORMALLY',
  'SAFETY_VIOLATION',
  'PREFLIGHT_FAILED',
] as const);
export type JobEndReason = (typeof JOB_END_REASONS)[number];

/** ジョブが使う終わり方を、語彙から選ぶ（書いた順の凍結した一覧。スキーマの enum の順と同じにする）。 */
export const jobEndReasonsOf = <const Reasons extends readonly JobEndReason[]>(reasons: Reasons): Readonly<Reasons> =>
  Object.freeze([...reasons]) as unknown as Readonly<Reasons>;

/**
 * 終わり方の種類（Run Status への写し方）。
 * - `DONE`: 終えた（終わった後に残った仕事は、ジョブが渡す数で決まる）。`LIMIT`: 設定の上限で終えた（終えたが、上限に届いた）。
 * - `CUT_SHORT`: 終える前に止まった。`SAFETY`: 違反で止まった。`PREFLIGHT`: 事前の確認の失敗。
 */
type JobEndKind = 'DONE' | 'LIMIT' | 'CUT_SHORT' | 'SAFETY' | 'PREFLIGHT';

const JOB_END_KINDS: { readonly [Reason in JobEndReason]: JobEndKind } = Object.freeze({
  COMPLETED: 'DONE',
  READ: 'DONE',
  LEFT_ALLOWED_ORIGINS: 'DONE',
  READ_FAILED: 'DONE',
  NAVIGATION_FAILED: 'DONE',
  MAX_PAGES_REACHED: 'LIMIT',
  MAX_RUNTIME_REACHED: 'LIMIT',
  STOPPED: 'CUT_SHORT',
  AUTH_SESSION_LOST: 'CUT_SHORT',
  SERVICE_REQUEST_LIMIT_REACHED: 'CUT_SHORT',
  SITE_UNAVAILABLE: 'CUT_SHORT',
  INTERRUPTED_ABNORMALLY: 'CUT_SHORT',
  SAFETY_VIOLATION: 'SAFETY',
  PREFLIGHT_FAILED: 'PREFLIGHT',
});

/** ジョブが渡す数（省略は 0。`limitReached` は終わり方のほかに上限に届いた事実。省略は偽）。 */
export interface JobRunWork {
  /** 読まなかった・確かめなかった仕事（設定どおりに読まなかったものを除く）。 */
  readonly skipped?: number;
  /** 読み込みに失敗した仕事。 */
  readonly failed?: number;
  /** 確かめたが判定できなかった仕事。 */
  readonly notVerified?: number;
  /** 読み切れなかった仕事。 */
  readonly incomplete?: number;
  /** 終わり方のほかに、設定の上限（深さ・書かなかった画面など）に届いた。 */
  readonly limitReached?: boolean;
}

/**
 * ジョブの Run Status（成果物の `runStatus`。ワーカーの終了コードと、ジョブの行の Run の状態になる）。終わり方の種類を Run Status の入力に写し、ジョブの数を
 * 足して、唯一の判定 `deriveRunStatus` に任せる。結果: 違反は `ABORTED_BY_SAFETY`、事前の確認の失敗は `FAILED`、終えて（上限でなく）残った仕事がなければ
 * `COMPLETE`、ほかは `PARTIAL`。
 */
export const jobRunStatusOf = (endReason: JobEndReason, work: JobRunWork = {}): RunStatus => {
  const kind = JOB_END_KINDS[endReason];
  return deriveRunStatus({
    preflightFailed: kind === 'PREFLIGHT',
    safetyInvariantViolations: kind === 'SAFETY' ? 1 : 0,
    safetyLedgerTruncated: false,
    incompleteReasons: [],
    unhandledFailures: 0,
    crawlLimitReached: kind === 'LIMIT' || work.limitReached === true,
    requiredArtifactsValid: true,
    executionComplete: kind === 'DONE' || kind === 'LIMIT',
    skippedRequiredWork: work.skipped ?? 0,
    blockedRequiredWork: 0,
    timedOutRequiredWork: 0,
    notObservedRequiredWork: 0,
    notVerifiedRequiredWork: work.notVerified ?? 0,
    failedRequiredWork: work.failed ?? 0,
    incompleteCollectorCount: work.incomplete ?? 0,
  });
};
