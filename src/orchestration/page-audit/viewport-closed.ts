/**
 * Q37e（A-01）: 1 つのビューポートの、Passive の Context を閉じた後の段（Safety の Evidence と Rule の評価より前）。押す期間の移動・点検の範囲の外への移動で
 * 測った Evidence を捨てる段と、Desktop の幅の走査を回して layout の Evidence に包む段。Page Auditor から分けた（振る舞いは同じ）。
 */

import { rm } from 'node:fs/promises';
import type { EvidenceRecord, EvidenceType, IncompleteReason, PageId } from '../../core/contracts.js';
import type { NormalizedHttpUrlEvidence } from '../../core/evidence-types.js';
import type { SessionLossCheckPoint } from '../authenticated-run.js';
import { movedOutsideAuditScopeNavigation, navigationFailureDetail, type PageNavigationResult } from '../page-navigation.js';
import type { AuditView } from './audit-ports.js';
import type { PendingRecheck } from './recheck.js';
import { hiddenFrameCountOf, type RecordEvidence } from './screenshots.js';
import type { ViewportSessionLoss } from './session-loss.js';
import { StageRunner } from './stage-runner.js';
import { sweepStressWidths, type StressScreenshotSink, type StressSweepContext } from './stress-sweep.js';
import {
  layoutPayloadOf,
  NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON,
  type DeferredStressSweep,
  type PendingOpenedState,
  type ViewportNotification,
  type ViewportSafetySources,
  type ViewportSiteUnavailability,
} from './viewport-state.js';

/** fix round 3（設計書 3.2.2 の 4）: 押す期間に移動を止めたビューポートで捨てる、画面を測った Evidence の種類（通信・console・安全の記録は残す）。 */
const MEASURED_EVIDENCE_TYPES: ReadonlySet<EvidenceType> = new Set<EvidenceType>(['dom', 'layout', 'accessibility','performance', 'screenshot', 'scroll', 'focus']);

/** REV-SD の I-1: 点検の範囲の外へ移ったビューポートで捨てる Evidence の種類（読み込みで移ったときと同じく、通信・console・安全の記録・metadata だけを残す）。 */
const OUTSIDE_AUDIT_SCOPE_DISCARDED_EVIDENCE_TYPES: ReadonlySet<EvidenceType> = new Set<EvidenceType>([
  ...MEASURED_EVIDENCE_TYPES, 'link', 'color', 'interaction',
]);

/** fix round 3: 画面を測った Evidence（REV-SD の I-1: または `types`）を、並びから取り除く（並びをその場で変える）。 */
function discardMeasuredEvidence(evidence: EvidenceRecord[], types: ReadonlySet<EvidenceType> = MEASURED_EVIDENCE_TYPES): void {
  for (let index = evidence.length - 1; index >= 0; index -= 1) {
    const record = evidence[index];
    if (record !== undefined && types.has(record.type)) evidence.splice(index, 1);
  }
}

/** Context を閉じた後に、測った Evidence を捨てるかを決める段の入力（並びと控えは、その場で変える）。 */
export interface ClosedViewportDiscardInput {
  readonly url: NormalizedHttpUrlEvidence;
  readonly allowedQueryParameters: ReadonlySet<string>;
  /** 閉じた Passive の page（開けなかったビューポートでは `undefined`）。 */
  readonly closedView: Pick<AuditView, 'pressNavigations'> | undefined;
  /** REV-SD の I-1: 読み込んだ画面が点検の範囲の外へ移った URL（押す期間の数を読んだ後に読む）。 */
  readonly outsideUrl: () => string | null;
  readonly navigation: PageNavigationResult | null;
  readonly evidence: EvidenceRecord[];
  readonly reasons: IncompleteReason[];
  readonly deferredStressSweep: { value: DeferredStressSweep | null };
  readonly recheck: { value: PendingRecheck | null };
  readonly openedStates: PendingOpenedState[];
}

/**
 * fix round 3（設計書 3.2.2 の 1・4）: 押す期間（最初に閉じるか隠した時から Context を閉じるまで）に、Guard が main frame の移動かポップアップを見たビューポートは、
 * 誤りの画面を測ったおそれがあるので、測った Evidence を捨て、幅の走査もしない（PARTIAL と理由。読み込み直しはしない）。Context を閉じた後に数を読む。
 * REV-SD の I-1: 読み込めた画面が、その後に点検の範囲の外へ移ったら、読み込みで移ったときと同じく点検しない（`BLOCKED_EXTERNAL_REDIRECT`。通信・console・
 * 安全の記録のほかの Evidence を捨て、幅の走査もしない）。範囲の外へ移ったときは、移った形に替えた読み込みの結果を返す（ビューポートは FAILED）。ほかは `null`。
 */
export function discardAfterViewportClosed(input: ClosedViewportDiscardInput): PageNavigationResult | null {
  const { evidence, reasons, navigation } = input;
  if (input.closedView !== undefined && input.closedView.pressNavigations() > 0) {
    if (!reasons.some((reason) => reason.code === NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON.code)) {
      reasons.push(NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON);
    }
    discardMeasuredEvidence(evidence);
    input.deferredStressSweep.value = null;
  }
  const outsideUrl = input.outsideUrl();
  if (outsideUrl === null || navigation === null || navigation.navigationOutcome !== 'OK') {
    return null;
  }
  const moved = movedOutsideAuditScopeNavigation(navigation, outsideUrl, input.url, input.allowedQueryParameters);
  reasons.push(Object.freeze({ code: 'NAVIGATION_FAILED', detail: navigationFailureDetail(moved) }));
  discardMeasuredEvidence(evidence, OUTSIDE_AUDIT_SCOPE_DISCARDED_EVIDENCE_TYPES);
  input.deferredStressSweep.value = null;
  input.recheck.value = null;
  input.openedStates.length = 0;
  return moved;
}

/** Desktop の Context を閉じた後に回す幅の走査の入力（ビューポートの値は、その場で書き足す）。 */
export interface DeferredStressSweepInput {
  readonly url: NormalizedHttpUrlEvidence;
  readonly pageId: PageId;
  readonly screenshotRetryAttempt: number | null;
  /** 閉じた Desktop の page（Guard の事実と、走査の段の失敗の理由を読む）。 */
  readonly closedView: AuditView;
  readonly pending: DeferredStressSweep;
  /** DEF-250 の c: 点検の途中で page を使うのをやめた（crash・文書の消失）ビューポートか。 */
  readonly pageStopped: boolean;
  /** DF-3: 走査の後にセッションの切れを確かめ直す時機。 */
  readonly checkPoint: SessionLossCheckPoint;
  readonly evidence: EvidenceRecord[];
  readonly reasons: IncompleteReason[];
  readonly safety: ViewportSafetySources;
  readonly siteUnavailability: ViewportSiteUnavailability;
  readonly sessionLoss: ViewportSessionLoss;
  readonly nextLoadMayStart: () => boolean;
  readonly notification: ViewportNotification;
  readonly record: RecordEvidence;
}

/**
 * DEF-191（設計書 `2026-11-04-beaksight-login-session-design.md` 3.1 の 1）: Desktop の幅の走査は、D の Context を閉じた後に回す（Mobile の前）。D と幅の
 * 走査の Context が同時に生きないので、同じ更新の鍵で更新を 2 回送らない。D の page が crash したビューポートは、前の順と同じく走査しない。layout の Evidence は
 * 走査の後に記録する（主の形は D で測ったもの）。走査で読み込んだ page も、ビューポートの終わりの時機で確かめ直す（前の順と同じ確かめの範囲）。
 */
export async function sweepDeferredStressWidths(context: StressSweepContext, input: DeferredStressSweepInput): Promise<void> {
  const { evidence, reasons, notification, pending, closedView, sessionLoss } = input;
  // AUD-3d・SWR: 幅の画像とフォーカスの確かめの Evidence を除き、画像のファイルを消す（結果を残さない幅と、大きさを変えて集めて捨てた幅の共通）。
  const dropStressWidthEvidence = async (widths: ReadonlySet<number>): Promise<void> => {
    for (let index = evidence.length - 1; index >= 0; index -= 1) {
      const created = evidence[index];
      if (created?.type === 'screenshot' && created.payload.stressWidth !== undefined && widths.has(created.payload.stressWidth)) {
        evidence.splice(index, 1);
        await rm(context.shots.fileOf(created.payload.relativePath), { force: true }).catch(() => undefined);
      } else if (created?.type === 'focus' && created.payload.stressWidth !== undefined && widths.has(created.payload.stressWidth)) {
        // AUD-4d: その幅のフォーカスの確かめも残さない（その幅の画像は、上で消す）。
        evidence.splice(index, 1);
      }
    }
  };
  // AUD-3d・4d: 幅の走査の各幅の、viewport の画像（画像を撮る設定のときだけ）とフォーカスの確かめを残す口（状態 ID は Desktop の読み込みのもの）。
  const stressScreenshots: StressScreenshotSink = {
    pageId: input.pageId,
    retryAttempt: input.screenshotRetryAttempt,
    screenshots: context.config.audit.screenshots,
    record: (type, payload, capture) => input.record(type, payload, capture),
    discardWidths: dropStressWidthEvidence,
    hiddenFrameCountOf: (width) => hiddenFrameCountOf(notification.stress.find((entry) => entry.width === width)?.overlay),
  };
  // fix round 3・SWR の 4: 押す期間に移動かポップアップを止めた幅（幅ごとに、その幅の間に増えた数で決める）。
  const pressBlockedWidths = new Set<number>();
  const sweepState = {
    reasons,
    safety: input.safety,
    siteUnavailability: input.siteUnavailability,
    sessionLoss,
    nextLoadMayStart: input.nextLoadMayStart,
    notification,
    stressScreenshots,
    pressBlockedWidths,
  };
  // DEF-250 の c: 点検の途中で page を使うのをやめたビューポートは、幅の走査も始めない（そのビューポートを終えた）。
  // DUP: 幅の走査をしない深さのページも、始めない（`DeferredStressSweep.sweep`）。
  const stressSweep = input.pageStopped || !pending.sweep
    ? null
    : await sweepStressWidths(context, input.url, pending, new StageRunner(closedView, reasons, (work, kinds) => context.watch.onPage(closedView, work, kinds)), sweepState);
  sessionLoss.disposeRoutes();
  sessionLoss.detect(input.checkPoint);
  // fix round 3（設計書 3.2.2 の 1・4）: 幅の走査の各幅も、その幅の押す期間に移動かポップアップを止めたら、その幅の結果を残さない（理由を残す）。
  if (pressBlockedWidths.size > 0 && !reasons.some((reason) => reason.code === NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON.code)) {
    reasons.push(NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED_REASON);
  }
  const keptSweep = stressSweep === null ? null : stressSweep.filter((result) => !pressBlockedWidths.has(result.width));
  // AUD-3d: 結果を残さない幅は、その幅の画像も残さない（Evidence を除き、ファイルを消す。誤りの画面の画像を残さない）。
  await dropStressWidthEvidence(pressBlockedWidths);
  // AUD-2a: 幅の走査の後に包んでも、主の形を測った時刻と状態（`primaryCapture`）を残す。
  input.record('layout', layoutPayloadOf(pending.primary, keptSweep, notification), pending.primaryCapture);
}
