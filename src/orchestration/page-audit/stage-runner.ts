/**
 * Q37（A-01）: 1 つのビューポートの Passive の page に対する段の実行（`StageRunner`）と、段の結果の型。Page Auditor から分けた（振る舞いは同じ）。
 */

import type { IncompleteReason, IncompleteReasonCode, PageAuditStage } from '../../core/contracts.js';
import {
  progressWatchEndReason,
  type ProgressSignalKind,
  type ProgressSignals,
  type ProgressWatchEnd,
  type WatchedOutcome,
} from '../../core/progress-watch.js';
import { PAGE_SETTLING_PACING } from '../../core/limits.js';
import { collectorIncompleteReason } from '../../core/status.js';
import type { AuditDocumentLeftCause } from '../stress-width-end.js';
import type { AuditView } from './audit-ports.js';

/**
 * 段階の結果。L1b: 見張りが段階を終えても、collector が途中の記録を返した場合は、`ok` で、終えた理由（`watchEnded`）を付ける（理由は見張りが記録
 * 済みなので、呼ぶ側は collector の PARTIAL の理由を重ねて記録しない）。
 */
export type StageAttempt<T> = { readonly ok: true; readonly value: T; readonly watchEnded?: ProgressWatchEnd } | { readonly ok: false };

export const STAGE_NOT_COMPLETED: StageAttempt<never> = Object.freeze({ ok: false });

/** crash した段階の理由（`COLLECTOR_INCOMPLETE` の `detail` の `<段階>:PAGE_CRASHED`。設計書 4.5.4）。 */
const PAGE_CRASHED_REASON: Extract<IncompleteReasonCode, 'PAGE_CRASHED'> = 'PAGE_CRASHED';

/**
 * 段階の例外から、`COLLECTOR_INCOMPLETE` の `detail` の `<理由>` を決める関数（`StageRunner.attempt`）。
 * `null` を返した場合は、既定の `pageFailureReason(page)` を使う。
 */
export type StageFailureReason = (error: unknown) => string | null;

/**
 * 段階を実行する口（ビューポートの読み込みの状態の `attempt`）。L1: `watched` が真（既定）なら、Passive の page の進みの見張り（`StageRunner.attempt`）で包む
 * （`work` に進みの印の口を渡す）。偽なら見放さない（自分の Context で行う段階）。`failureReason` は、例外から理由を決める関数（`StageRunner.attempt`）。
 */
export type AttemptStage = <T>(
  stage: PageAuditStage,
  work: (signals: ProgressSignals | null) => Promise<T>,
  watched?: boolean,
  failureReason?: StageFailureReason,
  keepOnWatchEnd?: boolean,
) => Promise<StageAttempt<T>>;

/** REV-SD の I-1: 点検の範囲の外へ移ったことで、残りの段を始めない原因（`StageRunner.watchDocument`。理由は残さない）。 */
export const OUTSIDE_AUDIT_SCOPE_CAUSE = 'OUTSIDE_AUDIT_SCOPE';

/**
 * L1: page の進みの見張り（`PageAuditor.#watchOnPage` を page に結んだもの）。`work` に進みの印の口を渡し、ページの自発の変化の印も付ける。
 * `contentKinds` は、中身の進みに数える印（省略は既定。読み込みの段は全部）。
 */
export type PageWatch = <T>(
  work: (signals: ProgressSignals) => Promise<T>,
  contentKinds?: readonly ProgressSignalKind[],
) => Promise<WatchedOutcome<T>>;

/**
 * 1つのビューポートの Passive の page に対する段階の実行と、それを止める事象（描画プロセスの crash と、進みの見張り）を扱う。
 *
 * - crash した page への操作は、終わらないことがある（例: `locator.evaluateAll`）。メインスレッドが止まったページへの操作も、
 *   終わらない（R14 の I1）。そのため、Passive の page に対する段階は、crash と競わせ、L1（設計書 `2026-11-09-beaksight-remove-limits-design.md` 6 の L1）
 *   からは期限ではなく進みの見張り（`watchProgress`）で待つ。進みがある間は何分でも待ち、反応なしの長さの間に進みがなければ見放す。見放した処理の、遅れて返る
 *   結果や reject は封じ込める。見放した処理は、Context を閉じると終わる。
 * - crash を見つけた場合は、crash したときに処理中だった段階（なければ、見つけた時点の段階）を `<段階>:PAGE_CRASHED` として
 *   1回だけ記録する（設計書 4.5.4）。それより後の段階は、実行も記録もしない。
 * - 見張りが段階を終えた場合は、閉じた一覧の理由（`STAGE_UNRESPONSIVE`・`STAGE_NEVER_QUIET`。Run の時間の上限は `<段階>:MAX_RUNTIME_REACHED`）を記録する
 *   （`progressWatchEndReason`）。ページが応答しない（`STAGE_UNRESPONSIVE`）か Run の時間の上限なら、それより後の段階は実行しない（止まったページで段階ごとに
 *   待たない）。静まらない（`STAGE_NEVER_QUIET`。ページは動いている）なら、次の段階へ進む。それまでの段階の記録は、どの場合も残る。
 */
export class StageRunner {
  readonly #view: Pick<AuditView, 'failureReason'>;
  readonly #reasons: IncompleteReason[];
  readonly #watch: PageWatch;
  #crashed = false;
  #crashRecorded = false;
  #stopped = false;
  #currentStage: PageAuditStage | null = null;
  #crashedDuringStage: PageAuditStage | null = null;
  /** AUD-2a: 直前の段を見張りが終えた理由。 */
  #lastWatchEnd: ProgressWatchEnd | null = null;
  /** DEF-250 の c: page を使うのをやめる原因を読む口（`watchDocument` で付ける。付けなければ見ない）と、その理由を記録したか。 */
  #documentLeftCause: (() => AuditDocumentLeftCause | typeof OUTSIDE_AUDIT_SCOPE_CAUSE | null) | null = null;
  #documentLeftRecorded = false;
  #resolveCrashSignal: () => void = () => undefined;
  /** crash したときに解決する。 */
  readonly #crashSignal: Promise<void> = new Promise<void>((resolve) => {
    this.#resolveCrashSignal = resolve;
  });

  constructor(view: Pick<AuditView, 'failureReason'>, reasons: IncompleteReason[], watch: PageWatch) {
    this.#view = view;
    this.#reasons = reasons;
    this.#watch = watch;
  }

  /** page の `crash` の事象の listener。 */
  readonly onCrash = (): void => {
    if (!this.#crashed) {
      this.#crashed = true;
      this.#crashedDuringStage = this.#currentStage;
    }
    this.#resolveCrashSignal();
  };

  get crashed(): boolean {
    return this.#crashed;
  }

  /** crash か、応答しない・Run の時間の上限（L1。進みの見張り）を記録した後は、残りの段階を実行しない。 */
  get stopped(): boolean {
    return this.#stopped;
  }

  /** AUD-2a: 直前の段（`attempt`）を見張りが終えた理由（終えなければ `null`）。 */
  get lastWatchEnd(): ProgressWatchEnd | null {
    return this.#lastWatchEnd;
  }

  /** `work` の間、`stage` を処理中の段階とする（crash の段階を記すため）。 */
  async during<T>(stage: PageAuditStage, work: () => Promise<T>): Promise<T> {
    this.#currentStage = stage;
    try {
      return await work();
    } finally {
      if (this.#currentStage === stage) {
        this.#currentStage = null;
      }
    }
  }

  /**
   * 1つの段階を実行する。例外を投げた場合は、`COLLECTOR_INCOMPLETE`（`<段階>:<pageFailureReason(page)>`）を記録し、
   * Evidence を記録しない（設計書 4.5.5）。
   * `watched` が真なら、crash と競わせ、進みの見張り（L1）で待つ（`work` に進みの印の口を渡す）。偽なら、見放さずに終わりを待つ（Passive の page ではなく、
   * 別の Context で行う段階。幅の走査と、Interaction の候補。`work` には `null` を渡す）。その場合も、終わった時点で crash していれば記録する。
   * `failureReason` を渡した場合は、例外のときの `<理由>` を、まずその関数で決める（`null` を返せば `pageFailureReason(page)`）。
   */
  async attempt<T>(
    stage: PageAuditStage,
    work: (signals: ProgressSignals | null) => Promise<T>,
    watched: boolean,
    failureReason?: StageFailureReason,
    keepOnWatchEnd = false,
  ): Promise<StageAttempt<T>> {
    this.#lastWatchEnd = null;
    if (this.#stopped) {
      return STAGE_NOT_COMPLETED;
    }
    if (this.#crashed) {
      this.#recordCrash(stage);
      return STAGE_NOT_COMPLETED;
    }
    // DEF-250 の c: page を使うのをやめていれば、この段を始めない。
    if (this.#stopIfDocumentLeft(stage)) {
      return STAGE_NOT_COMPLETED;
    }
    let failure: { readonly error: unknown } | undefined;
    const run = (signals: ProgressSignals | null): Promise<StageAttempt<T>> => this.during(stage, () => work(signals)).then(
      (value): StageAttempt<T> => ({ ok: true, value }),
      (error: unknown): StageAttempt<T> => {
        failure = { error };
        return STAGE_NOT_COMPLETED;
      },
    );
    let settled: StageAttempt<T> | { readonly end: ProgressWatchEnd };
    // L1b: 見張りの中で実行した段階の処理（見張りが終えた後に、途中の記録を受け取るため）。
    let running: Promise<StageAttempt<T>> | undefined;
    if (!watched) {
      settled = await run(null);
    } else {
      // DEF-250 の c: 段を待つ間に page を使うのをやめたら、その段の待ちをやめる（段の処理は見放し、ビューポートの後片付けで Context と一緒に終わる）。
      const documentLeft = this.#documentLeftSignal();
      try {
        const watchedOutcome = await this.#watch((signals) => {
          running = run(signals);
          return Promise.race([
            running,
            this.#crashSignal.then((): StageAttempt<T> => STAGE_NOT_COMPLETED),
            documentLeft.left.then((): StageAttempt<T> => STAGE_NOT_COMPLETED),
          ]);
        });
        settled = watchedOutcome.status === 'FULFILLED'
          ? watchedOutcome.value
          : watchedOutcome.status === 'ENDED' ? { end: watchedOutcome.end } : STAGE_NOT_COMPLETED;
      } finally {
        documentLeft.stop();
      }
    }
    // DEF-250 の c: 段の間に page を使うのをやめていたら、その段は終わらなかったものとし、理由は 1 つ（`DOCUMENT_LEFT_DURING_AUDIT`）だけにする。
    if (!this.#crashed && this.#stopIfDocumentLeft(stage)) {
      return 'ok' in settled && settled.ok ? settled : STAGE_NOT_COMPLETED;
    }
    if (this.#crashed) {
      // 見放さない段階は、crash の後も、別の Context での結果を得る。その結果は記録する。
      this.#recordCrash(stage);
      return 'ok' in settled && settled.ok ? settled : STAGE_NOT_COMPLETED;
    }
    if ('end' in settled) {
      this.#recordWatchEnd(stage, settled.end);
      // L1b: 見張りの口だけを使う collector は、口の abort で、待たずに（同じ回りのうちに）それまでの記録を返す。その記録を Evidence に残す。返らない
      // 処理（口を使わない処理）は待たない。
      if (keepOnWatchEnd && running !== undefined) {
        const kept = await settledInThisTurn(running);
        if (kept !== null && kept.ok) {
          return { ok: true, value: kept.value, watchEnded: settled.end };
        }
      }
      return STAGE_NOT_COMPLETED;
    }
    if (settled.ok) {
      return settled;
    }
    const reason = failure === undefined || failureReason === undefined ? null : failureReason(failure.error);
    this.#reasons.push(collectorIncompleteReason(stage, reason ?? this.#view.failureReason()));
    return STAGE_NOT_COMPLETED;
  }

  /**
   * 段階の外（全部の段階を終えた後など）で crash を見つけていて、まだ理由を記録していなければ、記録する（R14 の m1）。
   * 段階は、crash したときに処理中だった段階とし、なければ `stage`（`safety` か `rules`）とする。
   */
  recordPendingCrash(stage: PageAuditStage): void {
    if (this.#crashed) {
      this.#recordCrash(stage);
    }
  }

  #recordCrash(stage: PageAuditStage): void {
    if (!this.#crashRecorded) {
      this.#crashRecorded = true;
      this.#reasons.push(collectorIncompleteReason(this.#crashedDuringStage ?? stage, PAGE_CRASHED_REASON));
    }
    this.#stopped = true;
  }

  /**
   * L1: 見張りが段階を終えた理由を記録する。応答しない・Run の時間の上限なら、それより後の段階を実行しない（静まらないなら続ける）。読み込みの段階
   * （`#auditViewport` が見張る）も、同じ決まりで記録するために使う。
   */
  recordWatchEnd(stage: PageAuditStage, end: ProgressWatchEnd): void {
    this.#recordWatchEnd(stage, end);
  }

  #recordWatchEnd(stage: PageAuditStage, end: ProgressWatchEnd): void {
    this.#lastWatchEnd = end;
    this.#reasons.push(progressWatchEndReason(stage, end));
    if (end !== 'STAGE_NEVER_QUIET') {
      this.#stopped = true;
    }
  }

  /**
   * DEF-250 の c: page を使うのをやめる原因を読む口を付ける（`auditDocumentLeftCause`。main frame の外部スキームへの移動の記録・文書の消失）。付けた後は、
   * 段を始める前と、段を待つ間（確かめの間隔ごと）に見て、原因があれば、残りの段を始めずにビューポートを終える（理由 `DOCUMENT_LEFT_DURING_AUDIT`。
   * それまでの段の記録は残る）。REV-SD の I-1: 原因が点検の範囲の外への移動（`OUTSIDE_AUDIT_SCOPE_CAUSE`）なら、残りの段を止めるだけで、理由は残さない
   * （ビューポートの終わりに、読み込みの失敗 `BLOCKED_EXTERNAL_REDIRECT` として残す）。
   */
  watchDocument(cause: () => AuditDocumentLeftCause | typeof OUTSIDE_AUDIT_SCOPE_CAUSE | null): void {
    this.#documentLeftCause = cause;
  }

  /** DEF-250 の c: 文書を使うのをやめたことで、ビューポートを終えたか。 */
  get documentLeft(): boolean {
    return this.#documentLeftRecorded;
  }

  /** DEF-250 の c: 原因があれば、理由を 1 回だけ記録し、残りの段を止めて、真を返す。 */
  #stopIfDocumentLeft(stage: PageAuditStage): boolean {
    const cause = this.#documentLeftCause?.() ?? null;
    if (cause === null) {
      return false;
    }
    if (cause !== OUTSIDE_AUDIT_SCOPE_CAUSE && !this.#documentLeftRecorded) {
      this.#documentLeftRecorded = true;
      this.#reasons.push(Object.freeze({ code: DOCUMENT_LEFT_DURING_AUDIT_CODE, detail: `${stage}:${cause}` }));
    }
    this.#stopped = true;
    return true;
  }

  /**
   * DEF-327 の M-1: page を使う段の外の待ち `work` を、crash・page を使うのをやめる原因・`unusable`（確かめの間隔ごとに見る。今の `PAGE_SETTLING_PACING`）の
   * どれかがあれば終える（理由は残さない。次の候補の前の確かめと段が残す）。
   */
  async waitWhileUsable(work: Promise<unknown>, unusable: () => boolean): Promise<void> {
    const documentLeft = this.#documentLeftSignal(unusable);
    try {
      await Promise.race([work, this.#crashSignal, documentLeft.left]);
    } finally {
      documentLeft.stop();
    }
  }

  /**
   * DEF-250 の c: 段を待つ間、確かめの間隔ごとに原因（と、渡せば `unusable`）を見て、あれば解決する約束と、見るのをやめる口。口がなければ解決しない。
   */
  #documentLeftSignal(unusable?: () => boolean): { readonly left: Promise<void>; readonly stop: () => void } {
    const read = this.#documentLeftCause;
    if (read === null && unusable === undefined) {
      return { left: new Promise<void>(() => undefined), stop: () => undefined };
    }
    let timer: ReturnType<typeof setInterval> | undefined;
    const left = new Promise<void>((resolve) => {
      timer = setInterval(() => {
        if ((read?.() ?? null) !== null || unusable?.() === true) {
          resolve();
        }
      }, PAGE_SETTLING_PACING.pollIntervalMs);
    });
    return { left, stop: () => clearInterval(timer) };
  }
}

/** DEF-250 の c: 点検の途中で page を使うのをやめた理由のコード。 */
const DOCUMENT_LEFT_DURING_AUDIT_CODE: Extract<IncompleteReasonCode, 'DOCUMENT_LEFT_DURING_AUDIT'> = 'DOCUMENT_LEFT_DURING_AUDIT';

/**
 * L1b: `work` が、今の回り（Node の待ちの行列の 1 回り。`setImmediate` の前）のうちに終わっていれば、その結果を返す。終わっていなければ `null`（待たない）。
 * 時間の期限ではなく、abort の後に同期の続きで返る collector の記録を受け取るための確かめ。
 */
async function settledInThisTurn<R>(work: Promise<R>): Promise<R | null> {
  return Promise.race([work, new Promise<null>((resolve) => {
    setImmediate(() => resolve(null));
  })]);
}

export function signalsOf(signals: ProgressSignals | null): ProgressSignals {
  if (signals === null) {
    throw new TypeError('a watched stage needs the progress signals');
  }
  return signals;
}
