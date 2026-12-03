/**
 * 作業の開始（点検・下調べ・入口の確かめ・READ の確かめ）を拒んだ結果と、その判定（D-03。共通の読み方 `settleServerFunction` に渡す）。
 * 開始の Server Function は同じ結果の形（`AuditJobStartView`）を返し、拒否の理由は同じ閉じた一覧（カタログ `AUDIT_JOB_START_REJECTION_DESCRIPTIONS`
 * の鍵）なので、型と判定はここ 1 か所に置く。
 */
import { AUDIT_JOB_START_REJECTION_DESCRIPTIONS } from '../../../../src/presentation/messages.js';
import type { AuditJobStartView } from '../server/audit-job-functions';
import { closedListRejection } from './server-function-outcome';

/** 作業の開始を拒んだ結果（理由のほか、誤りのコード・認証の設定の誤り・次に始められる日時を持つ）。 */
export type AuditJobStartRejection = Extract<AuditJobStartView, { ok: false }>;

/** 作業の開始を拒んだ結果か（理由が閉じた一覧の値）。 */
export const isAuditJobStartRejection = closedListRejection<AuditJobStartRejection['reason'], AuditJobStartRejection>(AUDIT_JOB_START_REJECTION_DESCRIPTIONS);
