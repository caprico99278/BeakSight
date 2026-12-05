// D-04（Q39）: ジョブの開始の「始められない理由」のうち、管理データを読んだ後の値だけで決まる判定（ジョブの管理 `../audit-job-manager.ts` の `#start` から
// 分けた。判定の順と中身は同じ）。入出力のない関数にしてあり、後の D-11（開始の判定の順を 1 つの関数にする）の材料になる。
// Q39b: `START` の認証の指定の組み立て（`workerStartAuthenticationOf`）も、同じく値だけで決まるので、ここに置く。
import type { AuditPageScopeKind } from '../../../core/audit-page-scope.js';
import { deepFreeze } from '../../../core/immutable.js';
import { concurrentSiteKeysOf } from '../../../core/normalize-url.js';
import type { MachineMemory } from '../../../core/machine-resources.js';
import type { AuthSetup } from '../../auth/auth-setup-contracts.js';
import { manualLoginEveryTimeApplies } from '../../auth/automated-login-switch.js';
import { NO_LOGIN_AUTH_STRATEGY, type SiteProfile } from '../../contracts.js';
import {
  AUTH_SETUP_FREE_OPERATIONS,
  AUTH_SETUP_REQUIRED_AUDIT_MODES,
  profileOperationRejectionOf,
  type ProfileOperation,
} from '../../execution-policy.js';
import { ACTIVE_PROFILE_STATUS } from '../../store/profile-records.js';
import type { StoredProfile } from '../../store/profile-store.js';
import {
  workerAuthenticationDigestOf,
  type WorkerChainStageSequence,
  type WorkerStartAuthentication,
  type WorkerStartAutomatedLogin,
  type WorkerWriteJobKind,
} from '../../worker-protocol.js';
import type { AuditJobKind, AuditJobStartRejectionReason } from '../job-records.js';
import type { ActiveJobRow } from '../job-store.js';
import { hasMemoryForAnotherJob } from '../machine-memory.js';
import { chainStagesOf } from '../stage-chain-policy.js';

/** `#start` が始めるジョブの種類（書き込みの段は、まとめて実行の最後の段としてだけ始まる。SLIM W-1）。 */
export type StartJobKind = Exclude<Extract<AuditJobKind, ProfileOperation>, WorkerWriteJobKind>;

/** 開始の 1 の判定の結果（通れば、読んだプロファイル）。 */
export type ProfileStartCheck =
  | { readonly ok: true; readonly stored: StoredProfile }
  | { readonly ok: false; readonly reason: AuditJobStartRejectionReason };

/**
 * 開始の 1: プロファイル、改訂、今実行できるモード（`stored` は開始の直前に読んだプロファイル。なければ `null`）。
 * `chainStages` はまとめて実行の段の並び（まとめて実行でなければ `null`）、`pageScope` は点検の範囲（WSO。サイトの全部の画面は `null`）。
 */
export const profileStartCheckOf = (
  stored: StoredProfile | null,
  expectedRevision: number,
  jobKind: StartJobKind,
  chainStages: WorkerChainStageSequence | null,
  pageScope: AuditPageScopeKind | null,
): ProfileStartCheck => {
  if (stored === null) {
    return { ok: false, reason: 'PROFILE_NOT_FOUND' };
  }
  if (stored.status !== ACTIVE_PROFILE_STATUS) {
    return { ok: false, reason: 'PROFILE_RETIRED' };
  }
  if (stored.profile.revision !== expectedRevision) {
    return { ok: false, reason: 'PROFILE_REVISION_CONFLICT' };
  }
  // T28b: ジョブの種類ごとに許すモードと認証の方式は、`execution-policy.ts` の閉じた一覧だけで決める（T26d-2 のログインの検証は自動ログインの
  // プロファイルだけ、T27d・T27e の発見と READ の確かめは認証の設定のあるモードだけ。MI-5 から、書き込みのモードでも監査を許す。監査のジョブの送信の
  // 扱いは、モードでなくジョブの種類で決まり、読み取りだけのまま）。
  const operationRejection = profileOperationRejectionOf(jobKind, stored.profile.mode, stored.profile.auth);
  if (operationRejection !== null) {
    return { ok: false, reason: operationRejection };
  }
  // FM2d: まとめて実行は、モードの段の並び（`chainStagesOfMode`）と同じ並びで、どの段の操作もそのモードで許されるときだけ始める。
  if (chainStages !== null) {
    const expected = chainStagesOf(stored.profile.mode, pageScope);
    if (expected !== chainStages) {
      return { ok: false, reason: 'MODE_NOT_EXECUTABLE' };
    }
    for (const stageKind of chainStages) {
      const stageRejection = profileOperationRejectionOf(stageKind, stored.profile.mode, stored.profile.auth);
      if (stageRejection !== null) {
        return { ok: false, reason: stageRejection };
      }
    }
  }
  return { ok: true, stored };
};

/** 同時に始める判定に使う、ジョブの管理の事実（読んだ終わっていないジョブの行と、この管理のジョブ）。 */
export interface ConcurrencyFacts {
  /** 管理データの終わっていないジョブの行。 */
  readonly activeJobs: readonly ActiveJobRow[];
  /** この管理のジョブの ID（追っているジョブと、書き込みの段の準備の間のジョブ）。 */
  readonly ownedJobIds: readonly string[];
  /** この管理の動いているジョブ（追っているジョブ）のプロファイルと読むサイト。 */
  readonly running: readonly { readonly profileId: string; readonly siteOrigins: readonly string[] }[];
  /** 端末のメモリを読む関数（2 本目からの開始で、要るときだけ読む）。 */
  readonly readMemory: () => MachineMemory;
}

/**
 * PAR-b・PAR-c: 新しいジョブを始めてよいか（拒む理由、受けるときは `null`。開始の画面の押す前の確かめと共用）。
 * 1. そのプロファイルに終わっていないジョブがある → `JOB_ALREADY_ACTIVE`（`createStartingJob` と一意の部分索引も同じ決まり）。
 * 2. この管理が知らない終わっていない行（前の画面のサーバのワーカーがまだ動いている）がある → 今どおり `JOB_ALREADY_ACTIVE`（そのサイトが分からない）。
 * 3. この管理の動いているジョブのうち、ほかのプロファイルのもので、許可 Origin のどれかが重なる（比べるのは同時に始める判定の鍵
 *    `concurrentSiteKeysOf`。正規の形にし、`www.` の有無を同じとみなす。REV-PAR の I-1・m-2）→ `SITE_ALREADY_ACTIVE`。
 * 4. 動いているジョブが 1 つ以上あり、端末の空きメモリが足りない（`hasMemoryForAnotherJob`）→ `MACHINE_MEMORY_LOW`。`checkMachineMemory` が偽なら
 *    確かめない（下調べの後に続けて始める点検。REV-PAR の m-4）。
 */
export const concurrencyRejectionOf = (
  facts: ConcurrencyFacts,
  profileId: string,
  siteOrigins: readonly string[],
  checkMachineMemory: boolean,
): AuditJobStartRejectionReason | null => {
  const { activeJobs, running } = facts;
  if (activeJobs.some((active) => active.profileId === profileId)) {
    return 'JOB_ALREADY_ACTIVE';
  }
  const owned = new Set(facts.ownedJobIds);
  if (activeJobs.some(({ jobId }) => !owned.has(jobId))) {
    return 'JOB_ALREADY_ACTIVE';
  }
  const siteKeys = concurrentSiteKeysOf(siteOrigins);
  if (running.some((job) => job.profileId !== profileId && [...concurrentSiteKeysOf(job.siteOrigins)].some((key) => siteKeys.has(key)))) {
    return 'SITE_ALREADY_ACTIVE';
  }
  if (checkMachineMemory && (running.length > 0 || activeJobs.length > 0) && !hasMemoryForAnotherJob(facts.readMemory())) {
    return 'MACHINE_MEMORY_LOW';
  }
  return null;
};

/**
 * NL-2（設計書 `2026-11-06-beaksight-no-login-test-site-design.md` 3.2 の 2）: その操作のジョブに、ログインなしの認証の指定（`setup` が null）を渡すか。
 * 認証の方式が `NONE` で、ふだんは認証の設定が要るモード（テストの 2 つのモード。`AUTH_SETUP_REQUIRED_AUDIT_MODES`）で、認証の設定が要らない操作
 * （入口の確かめ。`AUTH_SETUP_FREE_OPERATIONS`。認証の指定を持たない）でないときだけ真。公開の監査（`PUBLIC_PASSIVE` × `NONE`）は今のまま偽（認証の指定なし）。
 */
export const usesNoLoginAuthentication = (operation: ProfileOperation, profile: Pick<SiteProfile, 'mode' | 'auth'>): boolean =>
  profile.auth === NO_LOGIN_AUTH_STRATEGY
  && AUTH_SETUP_REQUIRED_AUDIT_MODES.includes(profile.mode)
  && !(AUTH_SETUP_FREE_OPERATIONS as readonly ProfileOperation[]).includes(operation);

/**
 * OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.3 の 2）: 「毎回手でログインする」（`MANUAL_EVERY_TIME`）のプロファイルは、自動ログインの
 * 設定があっても手でログインする（自動ログインのセレクタを外した設定を渡す。ログインの検証のジョブは自動ログインだけの操作なので、今どおり）。
 */
export const startAuthSetupOf = (checked: AuthSetup, profile: SiteProfile, jobKind: StartJobKind): AuthSetup =>
  (manualLoginEveryTimeApplies(profile, jobKind) && checked.automatedLogin !== null ? { ...checked, automatedLogin: null } : checked);

/**
 * T25d: `START` で渡す認証の指定。検証を通った認証の設定の写し（ログインなしは `null`。NL-2）と、プロファイルの許可 Origin と、その SHA-256（ワーカーは
 * 管理データを読まない。受けた値から SHA-256 を求め直して比べる）。T34a・T34c: プロファイルの承認したサービスの Origin は、あるときだけ渡し、SHA-256 にも入れる。
 * T26d-2: 自動ログインの指定、OP-1: ログインの直後の登録の指定は、あるときだけ入れる。
 */
export const workerStartAuthenticationOf = (input: {
  readonly setup: AuthSetup | null;
  readonly profile: SiteProfile;
  readonly jobKind: StartJobKind;
  readonly automatedLogin: WorkerStartAutomatedLogin | null;
  readonly loginRegistration: { readonly credentialRoot: string | null } | null;
}): WorkerStartAuthentication => {
  const { setup, profile, jobKind, automatedLogin, loginRegistration } = input;
  const approvedTestOrigins = [...profile.approvedTestOrigins];
  const approvedServiceOrigins = [...(profile.approvedServiceOrigins ?? [])];
  return deepFreeze({
    setup,
    approvedTestOrigins,
    ...(approvedServiceOrigins.length === 0 ? {} : { approvedServiceOrigins }),
    authenticationSha256: workerAuthenticationDigestOf(setup, approvedTestOrigins, { jobKind, automatedLogin, approvedServiceOrigins }),
    ...(automatedLogin === null ? {} : { automatedLogin }),
    ...(loginRegistration === null ? {} : { loginRegistration }),
  });
};
