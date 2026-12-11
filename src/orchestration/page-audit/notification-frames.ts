/**
 * Q37d（A-01）: 主の読み込みの通知の枠（DEF-210）。枠を閉じる・隠す段、見た枠の digest の覚え、点検の範囲の確かめ、ビューポートの記録に残す扱いの数を
 * 1 つに持つ。Passive の主の読み込みの部品（Interaction の部品とは共通にしない）。Page Auditor から分けた（振る舞いは同じ）。
 */

import type { Viewport } from '../../config/types.js';
import type { PageId, ViewportNotificationHandlingRecord, ViewportProfile } from '../../core/contracts.js';
import type { NotificationOverlayEvidence, ScreenshotEvidence, StressNotificationOverlayEvidence } from '../../core/evidence-types.js';
import type { ProgressSignals } from '../../core/progress-watch.js';
import type { NotificationDismissalProgress } from '../../interaction/notification-overlay.js';
import { auditScopeLeftUrl } from '../../safety/audit-scope-watch.js';
import type { AuditMemoryClaims } from '../run-audit-memory.js';
import type { AuditView } from './audit-ports.js';
import type { PageScreenshots } from './screenshots.js';
import { hasNotificationFacts, notificationOverlayAfterTimeout, type ViewportNotification } from './viewport-state.js';

/** DEF-210: 見た通知の枠の digest の覚えの口（`scope` はビューポートの種類か幅の走査。初めてなら記録して真）。 */
export const claimSeenNotificationDigestOf = (claims: Pick<AuditMemoryClaims, 'claim'>, scope: string) =>
  (digest: string): boolean => claims.claim(JSON.stringify(['NOTIFICATION', scope, digest]));

/** REV-SD の I-1: `view`（`requestedUrl` を読み込んだ）の main frame の今の URL が、点検の範囲の中か（判定は `auditScopeLeftUrl`。範囲の判定がなければ中）。 */
export const inAuditScope = (
  isOutsideAuditScope: ((url: string) => boolean) | undefined,
  view: Pick<AuditView, 'url'>,
  requestedUrl: string,
): boolean => isOutsideAuditScope === undefined || auditScopeLeftUrl(view.url(), isOutsideAuditScope, requestedUrl) === null;

/** 主の読み込みの通知の枠の段が使う口（Page Auditor が呼ぶたびに作る）。 */
export interface NotificationFramesContext {
  readonly shots: PageScreenshots;
  /** 進みの見張りだけで待つ段の期限（Run の時間の上限か、切らない値）。 */
  readonly openEndedAtMs: () => number;
  readonly claims: Pick<AuditMemoryClaims, 'claim'>;
}

/** 通知の枠を扱う主の読み込み（ビューポートの読み込みの状態の一部）。 */
export interface NotificationFramesTarget {
  readonly view: AuditView;
  readonly pageId: PageId;
  readonly profile: ViewportProfile;
  readonly viewportSize: Viewport;
  readonly retryAttempt: number | null;
  /** 結果を書く先（`overlay` と `beforeDismissal`）。 */
  readonly notification: ViewportNotification;
  /** REV-SD の I-1: 押す・隠す直前に、範囲の外へ移っていないかを見る。 */
  readonly inAuditScope: () => boolean;
  /** AUD-2（5.2）: 隠す前の画面の画像を残す。 */
  readonly recordShot: (shot: ScreenshotEvidence) => void;
}

/**
 * DEF-210（設計書 3.2・3.3）: 主の読み込みで、通知の枠を閉じる（閉じられない枠は隠す）。この Run のこのビューポートの種類で初めての枠があるときだけ、閉じる前の
 * layout を測って `notification.beforeDismissal` に残す。結果は `notification.overlay` に残す（読めて枠がなければ残さない）。例外を投げない。
 * L1: 予算（`NOTIFICATION_HANDLING_BUDGET_MS`）とページの期限は撤廃し、段の見張り（`signals`）で待つ。見張りが段を終えたら（abort）、その時点の途中の結果
 * （押した数と押した枠）を打ち切りの印つきで、すぐに残す（段を見放しても、それまでの記録を残す。fix round 2。設計書 3.2.1 の 6）。
 */
export async function handleNotificationFrames(
  context: NotificationFramesContext,
  target: NotificationFramesTarget,
  signals: ProgressSignals,
): Promise<void> {
  const { view, pageId, profile, viewportSize, retryAttempt, notification } = target;
  const progress: NotificationDismissalProgress = { current: null };
  const keep = (overlay: NotificationOverlayEvidence): void => {
    if (hasNotificationFacts(overlay)) {
      notification.overlay = overlay;
    }
  };
  const keepPartial = (): void => keep(notificationOverlayAfterTimeout(progress));
  // AUD-2（5.2）: 隠す前の画面の画像（隠したときだけ残す）。
  const beforeHide = context.shots.beforeHide({ view, pageId, profile, retryAttempt, stressWidth: null });
  signals.signal.addEventListener('abort', keepPartial, { once: true });
  try {
    keep(await view.dismissNotificationFrames({
      deadlineAtMs: context.openEndedAtMs(),
      pressMode: 'AUDIT',
      claimSeenDigest: claimSeenNotificationDigestOf(context.claims, profile),
      progress,
      // REV-SD の I-1: 押す・隠す直前に、範囲の外へ移っていないかを見る。
      inAuditScope: target.inAuditScope,
      beforeFirstDismissal: async () => {
        notification.beforeDismissal = await view.collectLayoutEvidence(viewportSize);
      },
      beforeFirstHide: beforeHide.capture,
    }));
  } finally {
    signals.signal.removeEventListener('abort', keepPartial);
    await beforeHide.commit(notification.overlay?.frames ?? [], target.recordShot);
  }
}

/** AUD-2a: 主の読み込みの通知の枠の事実から、扱いの記録を作る（枠がなければ 0 と空）。 */
export function notificationHandlingRecordOf(overlay: NotificationOverlayEvidence | null): ViewportNotificationHandlingRecord {
  const frames = overlay?.frames ?? [];
  return Object.freeze({
    dismissedCount: frames.filter((frame) => frame.dismissed).length,
    hiddenCount: frames.filter((frame) => frame.hidden).length,
    digests: Object.freeze(frames.map((frame) => frame.digest)),
  });
}

/** S-03a: 幅の走査で隠した枠の数（digest で数える）を、主の読み込みの数と分けて足す（幅の走査で枠を見なければ足さない）。 */
export function withStressHiddenCount(
  record: ViewportNotificationHandlingRecord,
  stress: readonly StressNotificationOverlayEvidence[],
): ViewportNotificationHandlingRecord {
  if (stress.length === 0) {
    return record;
  }
  const hidden = new Set(stress.flatMap(({ overlay }) => overlay.frames.filter((frame) => frame.hidden).map((frame) => frame.digest)));
  return Object.freeze({ ...record, stressHiddenCount: hidden.size });
}
