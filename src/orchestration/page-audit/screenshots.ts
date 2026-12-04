/**
 * Q37（A-01）: 1 つのページの画像の撮影（主の読み込みの viewport と全体、通知の枠を隠す前、対象まで動かした画像、フォーカスの確かめ、確かめ直し）。
 * Page Auditor から分けた（振る舞いは同じ）。撮れなかった画像は、書きかけのファイルを消し、Evidence を残さない。
 */

import { rm } from 'node:fs/promises';
import { focusCheckOutcomeOf, isHiddenFocusCheckOutcome } from '../../audit/focus-check.js';
import { revealTargetsOfLayout } from '../../audit/overlap-pairs.js';
import { artifactFilePath, beforeHideScreenshotRelativePath, screenshotRelativePath } from '../../core/artifact-layout.js';
import type {
  EvidenceCapture,
  EvidenceId,
  EvidencePayloadByType,
  EvidenceRecord,
  EvidenceType,
  IncompleteReason,
  PageAuditStage,
  PageId,
  EvidenceStateId,
  ViewportProfile,
} from '../../core/contracts.js';
import type { Clock } from '../../core/clock.js';
import type {
  ScreenshotCaptureType,
  ScreenshotEvidence,
  EvidenceStateMark,
  LayoutEvidence,
  NotificationFrameEvidence,
  NotificationOverlayEvidence,
  RevealTargetSpec,
  RevealCaptureEvidence,
} from '../../core/evidence-types.js';
import { collectorIncompleteReason } from '../../core/status.js';
import { stateMarkTargetSelectorsOf } from '../../evidence/state-mark.js';
import type { FocusCheckOptions } from '../../evidence/focus-check-collector.js';
import type { RevealCapturePort } from '../../evidence/reveal-and-capture.js';
import { ScreenshotPiecesFailedError, ScreenshotWatchEndedError, type ScreenshotCapturePaths } from '../../evidence/screenshot-collector.js';
import type { AuditView } from './audit-ports.js';
import { signalsOf, type AttemptStage } from './stage-runner.js';

/** AUD-3d・4d: 段の集めた状態と時刻（ビューポートの読み込みの状態 ID、段、始めた時刻から今まで。URL と位置は読まない）。 */
export function stageCaptureOf(clock: Clock, stateId: EvidenceStateId, phase: PageAuditStage, startedAt: string): EvidenceCapture {
  return Object.freeze({ stateId, phase, startedAt, finishedAt: clock.date().toISOString(), url: null, scrollPosition: null });
}

/** Evidence を包んで残す口（AUD-2a: `capture` を省略すると、直前に終えた段の集めた状態と時刻を付ける）。 */
export type RecordEvidence = <TType extends EvidenceType>(type: TType, payload: EvidencePayloadByType[TType], capture?: EvidenceCapture | null) => EvidenceRecord;

/** AUD-3d・4d: 撮った画像とフォーカスの確かめを、段の集めた状態と時刻つきで Evidence に残す口。 */
export type ShotRecord = <TType extends 'screenshot' | 'focus'>(type: TType, payload: EvidencePayloadByType[TType], capture: EvidenceCapture) => EvidenceRecord;

/** 主の読み込みの画像（viewport と全体）を撮る先（ビューポートの読み込みの状態の一部）。 */
export interface ViewportShotTarget {
  readonly pageId: PageId;
  readonly profile: ViewportProfile;
  readonly view: AuditView;
  /** 再試行の前の試行なら、その試行の番号（画像を `retry-<番号>` に置く。DEF-007）。そうでなければ `null`。 */
  readonly screenshotRetryAttempt: number | null;
  readonly reasons: IncompleteReason[];
  readonly notification: { readonly overlay: NotificationOverlayEvidence | null };
  readonly record: RecordEvidence;
  readonly attempt: AttemptStage;
}

/** AUD-3d の続き: 確かめ直しの画像を撮る先（開いた状態なら、その状態の番号。画像の置き場が、その状態の下になる）。 */
export type RecheckShotTarget = Pick<ViewportShotTarget, 'view' | 'pageId' | 'profile' | 'attempt' | 'record' | 'screenshotRetryAttempt'> & {
  readonly openedStateIndex?: number | null;
};

/** 撮影の設定（Run の間は変わらない）。 */
export interface PageScreenshotSettings {
  readonly clock: Clock;
  /** 画像の置き場の根。 */
  readonly rootDirectory: string;
  /** 画像を撮る設定か（`audit.screenshots`）。 */
  readonly enabled: boolean;
  /** 動かした後の落ち着きの待ち（観察の窓の `scroll.stepWaitMs`）。 */
  readonly scrollStepWaitMs: number;
}

/** 1 つのページ（の試行）の撮影。EV-5: 読み直しの番号（`revisit`）ごとに作る（画像のパスを作る所は、どれもこの値を渡す）。 */
export class PageScreenshots {
  readonly #settings: PageScreenshotSettings;
  /** EV-5: このページの試行の読み直しの番号（`PageAuditAttempt.revisit`。読み直しでなければ `null`）。 */
  readonly revisit: number | null;

  constructor(settings: PageScreenshotSettings, revisit: number | null) {
    this.#settings = settings;
    this.revisit = revisit;
  }

  /** 画像を撮る設定か（`audit.screenshots`）。 */
  get enabled(): boolean {
    return this.#settings.enabled;
  }

  /** 同じ設定で、別のページの試行（読み直しの番号）を撮る。 */
  forRevisit(revisit: number | null): PageScreenshots {
    return new PageScreenshots(this.#settings, revisit);
  }

  /** 画像の相対の path の、ファイルの path。 */
  fileOf(relativeArtifactPath: string): string {
    return artifactFilePath(this.#settings.rootDirectory, relativeArtifactPath);
  }

  /**
   * AUD-2（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 5.2）: 通知の枠を隠す前の画面の画像。`capture` は最初に隠す直前に呼ばれ（読み込みは
   * しない。撮影は今の部品）、`commit` は閉じる処理の後に呼ぶ（実際に隠した枠があるときだけ Evidence に残し、なければファイルを消す）。画像を撮る設定でないときは
   * 撮らない。撮れなくても、隠す処理と点検は続ける。
   */
  beforeHide(target: {
    readonly view: Pick<AuditView, 'captureViewportScreenshot'>;
    readonly pageId: PageId;
    readonly profile: ViewportProfile;
    readonly retryAttempt: number | null;
    readonly stressWidth: number | null;
  }): {
    readonly capture: () => Promise<void>;
    readonly commit: (frames: readonly NotificationFrameEvidence[], record: (shot: ScreenshotEvidence) => void) => Promise<void>;
  } {
    const relativeArtifactPath = beforeHideScreenshotRelativePath(target.pageId, target.profile, target.retryAttempt, target.stressWidth, this.revisit);
    const outputPath = this.fileOf(relativeArtifactPath);
    let shot: ScreenshotEvidence | null = null;
    return {
      capture: async () => {
        if (!this.#settings.enabled || shot !== null) return;
        try {
          const captured = await target.view.captureViewportScreenshot(
            { outputPath, relativeArtifactPath }, { pageId: target.pageId, viewport: target.profile, stressWidth: target.stressWidth },
          );
          shot = Object.freeze({ ...captured, beforeNotificationHide: true as const });
        } catch {
          await rm(outputPath, { force: true }).catch(() => undefined);
        }
      },
      commit: async (frames, record) => {
        if (shot === null) return;
        if (frames.some((frame) => frame.hidden)) {
          record(shot);
        } else {
          await rm(outputPath, { force: true }).catch(() => undefined);
        }
      },
    };
  }

  /**
   * AUD-2c: 画像の撮影（viewport の画像と全体の画像を、別の時機に撮る）。各回は段 `screenshot` で、撮った画像の Evidence を残す。
   * - 失敗した回は、その回の書きかけのファイルを消す（消す処理の失敗は、元の失敗を隠さないように無視する）。見放した撮影が後で終わった場合も、Evidence のない
   *   ファイルを残さない。
   * - L1b: 見張りが撮影の途中で段を終えたら、撮り終えた分を、待たずに（ファイルを消さずに）返す。撮り終えなかった画像のファイル（書きかけ）は消す。
   * - DEF-376: 縦に長いページの全体の画像は、撮影の部品が分けて撮る（1 枚 1 件）。途中で失敗・終わっても、撮り終えた枚は残す。
   */
  viewportAndFullPage(state: ViewportShotTarget): {
    readonly capture: (part: 'VIEWPORT' | 'FULL_PAGE', markTargets?: readonly string[]) => Promise<void>;
  } {
    const { pageId, profile, view, record, attempt, reasons } = state;
    const paths = screenshotCapturePaths(this.#settings.rootDirectory, pageId, profile, state.screenshotRetryAttempt, this.revisit);
    // AUD-4: `markTargets` は、直前の主の layout の対象（viewport の画像の状態の印に、対象の矩形を読み直して記録する）。
    const capture = async (part: 'VIEWPORT' | 'FULL_PAGE', markTargets?: readonly string[]): Promise<void> => {
      const outputPath = part === 'VIEWPORT' ? paths.viewportCapture.outputPath : paths.fullPageCapture.outputPath;
      const removeFile = async (): Promise<void> => {
        await rm(outputPath, { force: true }).catch(() => undefined);
      };
      // DEF-376: 見放した撮影が後で返した分は、分けて撮った 2 枚目からのファイルも消す（Evidence のないファイルを残さない）。
      const removeCaptured = async (captured: readonly ScreenshotEvidence[]): Promise<void> => {
        await removeFile();
        for (const { relativePath } of captured) {
          await rm(this.fileOf(relativePath), { force: true }).catch(() => undefined);
        }
      };
      let abandoned = false;
      let piecesFailed = false;
      const reasonCount = reasons.length;
      const screenshots = await attempt('screenshot', async (signals) => {
        try {
          const captured = await view.captureScreenshots(paths, { watch: { progress: signalsOf(signals) }, parts: part, markTargets });
          if (abandoned) {
            await removeCaptured(captured);
          }
          return captured;
        } catch (error) {
          if (error instanceof ScreenshotWatchEndedError || error instanceof ScreenshotPiecesFailedError) {
            if (abandoned) {
              await removeCaptured(error.captured);
            }
            piecesFailed = error instanceof ScreenshotPiecesFailedError;
            return error.captured;
          }
          await removeFile();
          throw error;
        }
      }, true, undefined, true);
      if (!screenshots.ok) {
        abandoned = true;
        await removeFile();
        return;
      }
      for (const screenshot of screenshots.value) {
        record('screenshot', withHiddenFrameCount(screenshot, hiddenFrameCountOf(state.notification.overlay)));
      }
      // DEF-376: 分けて撮る途中で失敗したら、撮り終えた枚を残し、段が終わらなかったことを、段の失敗と同じ理由で残す（段がほかの理由を残していれば、重ねない）。
      if (piecesFailed && reasons.length === reasonCount) {
        reasons.push(collectorIncompleteReason('screenshot', view.failureReason()));
      }
      if (screenshots.watchEnded !== undefined && !screenshots.value.some((screenshot) => screenshot.captureType === part)) {
        await removeFile();
      }
    };
    return { capture };
  }

  /**
   * EV-2（設計書 `2026-11-16-beaksight-finding-evidence-design.md` 3.2）: 1 つの layout（主の layout か幅の layout）の、重なりと覆いの指摘の対象
   * （`revealTargetsOf`）まで動かして測り直し、撮る（その page を閉じる前）。撮った画像の Evidence は、段 `phase`・その読み込みの状態 ID で残す
   * （`reveal-<番号>`）。画像を撮らない設定・対象がないときは何もしない。撮れなかった画像は、書きかけのファイルを消す。例外は投げない（後の段の証拠に影響させない）。
   * 動かした後の落ち着きの待ちは、今のスクロールの待ちの値。読み込みは足さない。
   */
  async revealTargets(target: {
    readonly view: AuditView;
    readonly targets: readonly RevealTargetSpec[];
    readonly pageId: PageId;
    readonly retryAttempt: number | null;
    readonly screenshots: boolean;
    readonly stateId: EvidenceStateId;
    readonly viewport: ViewportProfile;
    readonly stressWidth: number | null;
    readonly phase: PageAuditStage;
    readonly record: ShotRecord;
    readonly track?: (<T>(work: Promise<T>) => Promise<T>) | undefined;
    /** EV-4: 同じ読み込みの中の `reveal-<番号>` の番号（同じ読み込みの横にスクロールする領域の画像と重ねない）。省くと 1 から。 */
    readonly revealCount?: { value: number };
    readonly openedStateIndex?: number;
    readonly pressedSelector?: string | undefined;
    readonly onOpenedPartMissing?: () => void;
  }): Promise<void> {
    if (!target.screenshots || target.targets.length === 0) {
      return;
    }
    try {
      await target.view.revealAndCapture(target.targets, {
        settleMs: this.#settings.scrollStepWaitMs,
        track: target.track,
        capture: this.revealCapture(target, target.revealCount ?? { value: 0 }),
        pressedSelector: target.pressedSelector,
        onOpenedPartMissing: target.onOpenedPartMissing,
      });
    } catch {
      // 対象まで動かして撮れなかった指摘は、画像の参照の側で保留の理由になる（ここでは段を失敗にしない）。
    }
  }

  /**
   * EV-2: 対象まで動かして測り直した viewport の画像を撮って、Evidence に残す口（段 `phase`・その読み込みの状態 ID。`reveal-<番号>`。番号は `count` で数える）。
   * 撮れなかったら、書きかけのファイルを消して `null`。
   */
  revealCapture(target: NumberedCaptureTarget, count: { value: number }): RevealCapturePort<EvidenceId> {
    return (reveal) => this.#numberedCapture(target, count, reveal);
  }

  /**
   * FRET: 窓を開くボタンの確かめの、押す前と閉じた後の viewport の画像を撮る口（番号は、同じ読み込みの `reveal-<番号>` と共有して数える。測り直しの記録はない）。
   */
  dialogFocusCapture(target: NumberedCaptureTarget, count: { value: number }): () => Promise<EvidenceId | null> {
    return () => this.#numberedCapture(target, count, undefined);
  }

  /** EV-2・FRET: `reveal-<番号>` の viewport の画像を撮って、Evidence に残す（撮れなかったら、書きかけのファイルを消して `null`）。 */
  async #numberedCapture(target: NumberedCaptureTarget, count: { value: number }, reveal: RevealCaptureEvidence | undefined): Promise<EvidenceId | null> {
    count.value += 1;
    const startedAt = this.#settings.clock.date().toISOString();
    const relativeArtifactPath = screenshotRelativePath(
      target.pageId, target.viewport, 'VIEWPORT', target.retryAttempt, target.stressWidth, false, null, target.openedStateIndex ?? null, count.value, this.revisit,
    );
    const outputPath = this.fileOf(relativeArtifactPath);
    try {
      const screenshot = await target.view.captureViewportScreenshot(
        { outputPath, relativeArtifactPath },
        // DEF-375: 測り直しの記録のない画像（FRET）も、確かめている今の位置のまま撮る。
        { pageId: target.pageId, viewport: target.viewport, stressWidth: target.stressWidth, ...(reveal === undefined ? { keepPosition: true } : { reveal }) },
      );
      return target.record('screenshot', screenshot, stageCaptureOf(this.#settings.clock, target.stateId, target.phase, startedAt)).evidenceId;
    } catch {
      await rm(outputPath, { force: true }).catch(() => undefined);
      return null;
    }
  }

  /**
   * AUD-4d: フォーカスの確かめの口（フォーカスを当てたままの間に呼ばれる）。フォーカスしても隠れたままの要素（`focusCheckOutcomeOf` の判定。Rule と同じ 1 か所）
   * だけ、フォーカスを当てたままの viewport の画像を撮り、Evidence に残して ID を返す（段 `focus-check`）。正しく現れる要素・画像を撮らない設定・撮れなかったときは
   * `null`（書きかけのファイルは消す）。
   */
  focused(target: {
    readonly view: AuditView;
    readonly pageId: PageId;
    readonly retryAttempt: number | null;
    readonly screenshots: boolean;
    readonly stateId: EvidenceStateId;
    readonly viewport: ViewportProfile;
    readonly stressWidth: number | null;
    readonly record: ShotRecord;
    /** COV-4 の区切り 3: 開いた状態のフォーカスの確かめなら、その状態の番号（画像は `state-<番号>/focus-<番号>`）。 */
    readonly openedStateIndex?: number | null;
  }): NonNullable<FocusCheckOptions['onFocused']> {
    return async (item, viewport, index) => {
      if (!target.screenshots || !isHiddenFocusCheckOutcome(focusCheckOutcomeOf(item, viewport))) {
        return null;
      }
      const startedAt = this.#settings.clock.date().toISOString();
      const relativeArtifactPath = screenshotRelativePath(
        target.pageId, target.viewport, 'VIEWPORT', target.retryAttempt, target.stressWidth, false, index, target.openedStateIndex ?? null, null,
        this.revisit,
      );
      const outputPath = this.fileOf(relativeArtifactPath);
      try {
        // EV-2: 先頭へ戻さずに、フォーカスの後の位置のまま（フォーカスは当てたまま）、対象を測り直して撮る。
        const scroll = item.scroll ?? { document: { before: { scrollX: 0, scrollY: 0 }, after: { scrollX: 0, scrollY: 0 } }, ancestors: [] };
        const captured = await target.view.captureAsIs({ purpose: 'FOCUS', selectors: [item.selector] }, scroll, async (reveal) => {
          const screenshot = await target.view.captureViewportScreenshot(
            { outputPath, relativeArtifactPath },
            { pageId: target.pageId, viewport: target.viewport, stressWidth: target.stressWidth, reveal },
          );
          return target.record('screenshot', screenshot, stageCaptureOf(this.#settings.clock, target.stateId, 'focus-check', startedAt)).evidenceId;
        });
        if (captured === null) {
          await rm(outputPath, { force: true }).catch(() => undefined);
        }
        return captured;
      } catch {
        await rm(outputPath, { force: true }).catch(() => undefined);
        return null;
      }
    };
  }

  /**
   * AUD-3d の続き: 落ち着いた後の確かめ直しの段の viewport の画像を撮り、Evidence に残す（段 `recheck`。直前に集め直した layout と同じ状態と時刻の範囲）。
   * 撮れなければ、書きかけのファイルを消し、Evidence を残さない（例外を投げない）。
   */
  async recheck(state: RecheckShotTarget, layout: LayoutEvidence | null): Promise<void> {
    const { view, pageId, profile, attempt } = state;
    // COV-4 の区切り 3: 開いた状態の確かめ直しの画像は、その状態の `state-<番号>/recheck/viewport.png`。
    const relativeArtifactPath = screenshotRelativePath(
      pageId, profile, 'VIEWPORT', state.screenshotRetryAttempt, null, true, null, state.openedStateIndex ?? null, null, this.revisit,
    );
    const outputPath = this.fileOf(relativeArtifactPath);
    const shot = await attempt('recheck', async () => {
      // DEF-375: 開いた状態の確かめ直しは、その状態を測った位置のまま撮る（主の画面は先頭）。
      return view.captureViewportScreenshot({ outputPath, relativeArtifactPath }, {
        pageId, viewport: profile, stressWidth: null, markTargets: markTargetsOf(layout), ...((state.openedStateIndex ?? null) === null ? {} : { keepPosition: true }),
      });
    });
    if (!shot.ok) {
      await rm(outputPath, { force: true }).catch(() => undefined);
      return;
    }
    state.record('screenshot', shot.value);
  }
}

/** EV-2・FRET: `reveal-<番号>` の画像を撮る先（読み込みの page・ページ・試行の番号・状態 ID・ビューポート・幅・段・Evidence を残す関数）。 */
export interface NumberedCaptureTarget {
  readonly view: AuditView;
  readonly pageId: PageId;
  readonly retryAttempt: number | null;
  readonly stateId: EvidenceStateId;
  readonly viewport: ViewportProfile;
  readonly stressWidth: number | null;
  readonly phase: PageAuditStage;
  readonly record: ShotRecord;
  /** DEF-375: 開いた状態の画像なら、その状態の番号（`state-<番号>/reveal-<番号>`）。 */
  readonly openedStateIndex?: number;
}

/** AUD-4: 状態の画像の印で矩形を読み直す、直前の layout の対象（layout がなければ `undefined`。読み直さない）。 */
export const markTargetsOf = (layout: LayoutEvidence | null | undefined): readonly string[] | undefined =>
  (layout === null || layout === undefined ? undefined : stateMarkTargetSelectorsOf(layout));

/** AUD-4: 通知の枠の事実の、隠した枠の数（事実がなければ 0）。 */
export const hiddenFrameCountOf = (overlay: NotificationOverlayEvidence | null | undefined): number => overlay?.frames.filter((frame) => frame.hidden).length ?? 0;

/**
 * AUD-4（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 7.2 の 1）: 状態の印に、今の記録の隠した通知の枠の数を足す（印がなければそのまま）。
 * layout と状態の画像の Evidence が使う。
 */
export function withHiddenFrameCount<T extends { readonly stateMark?: EvidenceStateMark }>(value: T, count: number): T {
  return value.stateMark === undefined ? value : Object.freeze({ ...value, stateMark: Object.freeze({ ...value.stateMark, hiddenNotificationFrameCount: count }) });
}

/**
 * スクリーンショットの置き場所。パス（`pages/<pageId>/<ビューポート>/<ファイル名>`、再試行の前の試行は
 * `pages/<pageId>/retry-<retryAttempt>/<ビューポート>/<ファイル名>`。DEF-007）は、配置の owner（`src/core/artifact-layout.ts`。
 * 設計書 6.1.8、CC-023）の関数で組み立てる。ここでは、撮影の関数に渡す形にまとめるだけである。
 */
export function screenshotCapturePaths(
  rootDirectory: string,
  pageId: PageId,
  profile: ViewportProfile,
  retryAttempt: number | null,
  revisitIndex: number | null,
): ScreenshotCapturePaths {
  const capture = (captureType: ScreenshotCaptureType): ScreenshotCapturePaths['viewportCapture'] => {
    const relativeArtifactPath = screenshotRelativePath(pageId, profile, captureType, retryAttempt, null, false, null, null, null, revisitIndex);
    return { outputPath: artifactFilePath(rootDirectory, relativeArtifactPath), relativeArtifactPath };
  };
  return {
    pageId,
    viewport: profile,
    viewportCapture: capture('VIEWPORT'),
    fullPageCapture: capture('FULL_PAGE'),
  };
}

/**
 * EV-2: layout の事実から、対象まで動かして撮る対象（判定は `revealTargetsOfLayout` の 1 か所）。layout がない・事実の形が壊れていて選べないときは、空（動かさない。
 * 撮れなかった指摘は、画像の参照の側で保留の理由になる）。
 */
export function revealTargetsOf(layout: LayoutEvidence | null, primary: boolean): readonly RevealTargetSpec[] {
  if (layout === null) {
    return [];
  }
  try {
    return revealTargetsOfLayout(layout, primary);
  } catch {
    return [];
  }
}

/** AUD-4: layout の収集の結果（幅の結果を含む）の layout の状態の印に、隠した通知の枠の数を足す（layout か印がなければそのまま）。 */
export function layoutResultWithHiddenFrameCount<T extends { readonly layout: LayoutEvidence | null }>(result: T, count: number): T {
  const { layout } = result;
  return layout?.stateMark === undefined ? result : Object.freeze({ ...result, layout: withHiddenFrameCount(layout, count) });
}
