/**
 * 終わったジョブの画面が、自動の登録の結果を待って読み直しを続けるかの判定（画面のサーバが使う。読み直しの間隔は `display/job-polling.ts`）。
 * Q26b: 画面のサーバ（`audit-job-functions.ts`）が使うので、表示の側（`display/job-polling.ts`）から移した（Gate `directory-layers`）。
 */
import { SECOND_MS } from '../../../../src/core/time-units.js';
import type { AuditJobDetailView } from './audit-job-functions';

/**
 * ML-b-2（設計書 `doc/design/2026-10-19-beaksight-manual-login-pass-through-design.md` の 2.3）: 手動のログインの成功から設定を自動で登録した結果
 * （`loginStage.autoRegistration`）を、終わったジョブの画面が待つ時間の上限（ジョブの終わりの時刻から。ジョブの管理は終わりの直後に背後で書く）。
 */
export const AUDIT_JOB_AUTO_REGISTRATION_WAIT_MS = 30 * SECOND_MS;

/**
 * ML-b-2: 終わったジョブの画面が、自動の登録の結果を待って読み直しを続けるか（T41g-2 の「登録中」の読み直しと同じ考え）。手動のログインで送信を通した
 * （`loginStage.passedRequests` がある）ジョブが終わり、結果がまだ書かれず、終わりの時刻から上限の時間の内のときだけ。動いているジョブは、ふだんの読み直し。
 * PL-3（PL-2 の持ち越し。DEF-179）: 終わりの時刻は、呼び出し側（画面のサーバ）が管理データから読んだ時刻（ミリ秒。読めなければ `null`）で受ける。前は UTC の
 * 14 桁の文字列で受けたので、画面に返す ISO 8601 の `finishedAt` を渡すと、いつも偽になった（文字列の形に依らない入力にした）。
 */
export const awaitsAutoRegistration = (
  job: Pick<AuditJobDetailView, 'active' | 'loginStage'> & { readonly finishedAtMs: number | null },
  nowMs: number,
): boolean => {
  if (job.active || job.loginStage?.passedRequests === undefined || job.loginStage.autoRegistration !== undefined) {
    return false;
  }
  return job.finishedAtMs !== null && nowMs - job.finishedAtMs <= AUDIT_JOB_AUTO_REGISTRATION_WAIT_MS;
};
