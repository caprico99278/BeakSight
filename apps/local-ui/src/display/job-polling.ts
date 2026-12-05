/**
 * 監査のジョブの進み具合を、画面が読み直す間隔（Task 24 の設計書 4.8。T24f）。TanStack Query のポーリングで使う。
 * 読み直しは画面のサーバの管理データを読むだけで、監査の対象のサイトには何も送らない（サイトへの負荷は変わらない）。
 * ジョブが終わったら、読み直しを止める（終わった後に背後で書く結果を待つ間だけは、短く続ける。`awaitsAutoRegistration`。画面のサーバの
 * `server/job-auto-registration-wait.ts`）。
 */
export const AUDIT_JOB_POLL_INTERVAL_MS = 2_000;
