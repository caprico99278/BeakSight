// D-04（Q39）: ジョブの開始の「始められない理由」のうち、管理データを読んだ後の値だけで決まる判定（ジョブの管理 `../audit-job-manager.ts` の `#start` から
// 分けた。判定の順と中身は同じ）。入出力のない関数にしてあり、後の D-11（開始の判定の順を 1 つの関数にする）の材料になる。
// Q39b: `START` の認証の指定の組み立て（`workerStartAuthenticationOf`）も、同じく値だけで決まるので、ここに置く。
// D-11（Q34c）: 開始の「始められない理由」の順（`startBlockerOf`）。ジョブの管理の `#start` と、開始の画面の確かめ（`apps/local-ui/src/server/audit-start-check.ts`）が
// 同じ関数を呼ぶ。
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
  type ProfileOperationRejection,
} from '../../execution-policy.js';
import { CURRENT_AUTH_SETUP_FRESHNESS, type StoredAuthSetup } from '../../store/auth-setup-store.js';
import { ACTIVE_PROFILE_STATUS, type ProfileStatus } from '../../store/profile-records.js';
import type { StoredProfile } from '../../store/profile-store.js';
import {
  workerAuthenticationDigestOf,
  type WorkerChainStageSequence,
  type WorkerStartAuthentication,
  type WorkerStartAutomatedLogin,
  type WorkerWriteJobKind,
} from '../../worker-protocol.js';
import type { AutoLoginPreflightRejectionReason } from '../auto-login-preflight.js';
import type { AuditJobKind, AuditJobStartRejectionReason } from '../job-records.js';
import type { ActiveJobRow } from '../job-store.js';
import type { SearchCheckDestinationContext } from './read-check-launch.js';
import { hasMemoryForAnotherJob } from '../machine-memory.js';
import { chainStagesOf } from '../stage-chain-policy.js';

/** PAR-c: 開始の画面の押す前の確かめで出す、サイトごとに同時に 1 つの決まりの理由（ジョブの管理の `startConcurrencyBlockerOf`）。 */
export type AuditStartConcurrencyBlocker = Extract<AuditJobStartRejectionReason, 'SITE_ALREADY_ACTIVE' | 'MACHINE_MEMORY_LOW'>;

/** D-11: 開始の画面とジョブの管理が共有する、始められない理由（ロック・改訂の衝突・書き込みの OK・閉じている最中は、ジョブの管理だけ）。 */
export type StartBlocker =
  | Extract<
    AuditJobStartRejectionReason,
    | 'PROFILE_RETIRED'
    | 'MODE_NOT_EXECUTABLE'
    | 'AUTH_STRATEGY_NOT_EXECUTABLE'
    | 'AUTH_SETUP_MISSING'
    | 'AUTH_SETUP_STALE'
    | 'TARGET_PATH_INVALID'
    | 'TARGET_CONFIG_UNAVAILABLE'
    | 'PROFILE_INVALID'
    | 'AUTH_SETUP_INVALID'
    | 'READ_CHECK_DEFINITIONS_MISSING'
  >
  | AutoLoginPreflightRejectionReason
  | AuditStartConcurrencyBlocker;

/**
 * D-11: 始められない理由を決める事実（読んだ値）。`status` のほかは、読んだ順に足す。省略した事実の所で判定を止める（`null` を返す）ので、
 * ジョブの管理は、読みながら同じ関数を呼び、前の理由で拒んだときは後ろを読まない。開始の画面は、全部を渡す。
 */
export interface StartBlockerFacts {
  readonly status: ProfileStatus;
  /** 今のモードと認証の方式で、その操作を拒む理由（`profileOperationRejectionOf`。まとめて実行は、どの段も）。 */
  readonly operationRejection?: ProfileOperationRejection | null;
  /** 認証の設定が要るか（`operationRequiresAuthSetup`）と、保存してある設定（要らなければ `null`）。 */
  readonly authSetup?: { readonly required: boolean; readonly stored: Pick<StoredAuthSetup, 'freshness'> | null };
  /** ターゲット設定のパスを受けるか（`isAcceptedTargetConfigPath`）。 */
  readonly pathAccepted?: boolean;
  /** ターゲット設定を読めたか。 */
  readonly targetConfigReadable?: boolean;
  /** プロファイルの検証を通ったか（`validateSiteProfile`）。 */
  readonly profileValid?: boolean;
  /** 認証の設定の検証を通ったか（`validateAuthSetup`。認証の設定を使わないときは真）。 */
  readonly authSetupValid?: boolean;
  /** 自動ログインの開始の前の確かめで拒む理由（`checkAutoLoginStart`。当てないときは `null`）。 */
  readonly autoLoginRejection?: AutoLoginPreflightRejectionReason | null;
  /** READ の確かめで読む数（人の定義と検索の確かめの組の合計。READ の確かめでない・数を見ないときは `null`）。 */
  readonly readCheckCount?: number | null;
  /** サイトごとに同時に 1 つの決まりで拒む理由。 */
  readonly concurrencyRejection?: AuditStartConcurrencyBlocker | null;
}

/** 事実の 1 つを確かめる段（事実がなければ `undefined` で、そこで止める）。 */
type StartBlockerStep = (facts: StartBlockerFacts) => StartBlocker | null | undefined;

const blockedUnless = (passed: boolean | undefined, blocker: StartBlocker): StartBlocker | null | undefined =>
  (passed === undefined ? undefined : passed ? null : blocker);

/** D-11: 始められない理由の順（ここだけに書く）。 */
const START_BLOCKER_STEPS: readonly StartBlockerStep[] = [
  ({ status }) => blockedUnless(status === ACTIVE_PROFILE_STATUS, 'PROFILE_RETIRED'),
  ({ operationRejection }) => operationRejection,
  ({ authSetup }) => authSetup && (authSetup.required && authSetup.stored === null
    ? 'AUTH_SETUP_MISSING'
    : blockedUnless(authSetup.stored === null || authSetup.stored.freshness === CURRENT_AUTH_SETUP_FRESHNESS, 'AUTH_SETUP_STALE')),
  ({ pathAccepted }) => blockedUnless(pathAccepted, 'TARGET_PATH_INVALID'),
  ({ targetConfigReadable }) => blockedUnless(targetConfigReadable, 'TARGET_CONFIG_UNAVAILABLE'),
  ({ profileValid }) => blockedUnless(profileValid, 'PROFILE_INVALID'),
  ({ authSetupValid }) => blockedUnless(authSetupValid, 'AUTH_SETUP_INVALID'),
  ({ autoLoginRejection }) => autoLoginRejection,
  ({ readCheckCount }) => (readCheckCount === undefined || readCheckCount === null ? readCheckCount : blockedUnless(readCheckCount > 0, 'READ_CHECK_DEFINITIONS_MISSING')),
  ({ concurrencyRejection }) => concurrencyRejection,
];

/**
 * D-11: 最初の始められない理由（なければ `null`）。順は、取り消し → モードと方式 → 認証の設定がない・古い → パス → 読めない → プロファイルの検証 →
 * 認証の設定の検証 → 自動ログインの開始の前の確かめ → READ の確かめで読むものがない → 同時に 1 つ。省略した事実の所で止める（`StartBlockerFacts`）。
 */
export const startBlockerOf = (facts: StartBlockerFacts): StartBlocker | null => {
  for (const step of START_BLOCKER_STEPS) {
    const blocker = step(facts);
    if (blocker === undefined) {
      return null;
    }
    if (blocker !== null) {
      return blocker;
    }
  }
  return null;
};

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
  const retired = startBlockerOf({ status: stored.status });
  if (retired !== null) {
    return { ok: false, reason: retired };
  }
  if (stored.profile.revision !== expectedRevision) {
    return { ok: false, reason: 'PROFILE_REVISION_CONFLICT' };
  }
  const operationRejection = operationRejectionOf(stored.profile, jobKind, chainStages, pageScope);
  const blocker = startBlockerOf({ status: stored.status, operationRejection });
  return blocker === null ? { ok: true, stored } : { ok: false, reason: blocker };
};

/** 開始の 1 のうち、今のモードと認証の方式でその操作（まとめて実行は、どの段も）を拒む理由（受けるときは `null`）。 */
const operationRejectionOf = (
  profile: SiteProfile,
  jobKind: StartJobKind,
  chainStages: WorkerChainStageSequence | null,
  pageScope: AuditPageScopeKind | null,
): ProfileOperationRejection | null => {
  // T28b: ジョブの種類ごとに許すモードと認証の方式は、`execution-policy.ts` の閉じた一覧だけで決める（T26d-2 のログインの検証は自動ログインの
  // プロファイルだけ、T27d・T27e の発見と READ の確かめは認証の設定のあるモードだけ。MI-5 から、書き込みのモードでも監査を許す。監査のジョブの送信の
  // 扱いは、モードでなくジョブの種類で決まり、読み取りだけのまま）。
  const operationRejection = profileOperationRejectionOf(jobKind, profile.mode, profile.auth);
  if (operationRejection !== null || chainStages === null) {
    return operationRejection;
  }
  // FM2d: まとめて実行は、モードの段の並び（`chainStagesOfMode`）と同じ並びで、どの段の操作もそのモードで許されるときだけ始める。
  if (chainStagesOf(profile.mode, pageScope) !== chainStages) {
    return 'MODE_NOT_EXECUTABLE';
  }
  for (const stageKind of chainStages) {
    const stageRejection = profileOperationRejectionOf(stageKind, profile.mode, profile.auth);
    if (stageRejection !== null) {
      return stageRejection;
    }
  }
  return null;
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
 * D-11: 検索の確かめの組の行き先の確かめに渡す認証の指定（`START` の認証の指定のうち、行き先の確かめが読む部分）。ジョブの管理は `START` の指定
 * そのもの（`#startAuthenticationOf`）を渡す。開始の画面は、同じ決め方のここで作る（検証を通った認証の設定。ないときは `null`）。
 */
export const searchCheckAuthenticationOf = (
  checked: AuthSetup | null,
  profile: SiteProfile,
  jobKind: StartJobKind,
): SearchCheckDestinationContext['authentication'] => {
  if (checked === null && !usesNoLoginAuthentication(jobKind, profile)) {
    return null;
  }
  return { setup: checked === null ? null : startAuthSetupOf(checked, profile, jobKind), approvedTestOrigins: [...profile.approvedTestOrigins] };
};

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
