/**
 * 開始の画面に出す、開始できない理由の確かめ（Task 24 の設計書 4.8 の T24f で `audit-job-functions.ts` の中に作り、T25e で認証の設定の確かめを
 * 足して、入出力を持たない部品に切り出した）。
 * - D-11（Q34c）: 理由の順は、ジョブの管理の開始（`#start`）と同じ 1 つの関数 `src/control/job/manager/start-checks.ts` の `startBlockerOf` が決める。
 *   ここは、読んだ値から事実を作って渡すだけ。一つひとつの判定は、それぞれの owner（`execution-policy.ts`、`isAcceptedTargetConfigPath` は呼び出し側、
 *   `validateSiteProfile`、`validateAuthSetup`、`checkAutoLoginStart`）を呼ぶ。ロック・改訂の衝突・書き込みの OK・閉じている最中・トランザクションの中の
 *   確かめ直しは、ジョブの管理だけが確かめる。
 * - 画面の表示の確かめは補助だけ。開始を受けるかどうかは、ジョブの管理が開始の直前に決める（I08）。
 * - 管理データもファイルも読まない（呼び出し側が、読んだ値を渡す）。
 * - T25e round 1: ジョブの管理の開始の拒否（`AuditJobStartResult`）を、画面に返す値にする部品（`startRejectionViewOf`）も置く。
 *   `AUTH_SETUP_INVALID` のときは、ジョブの管理が返した認証の設定の検証の誤りを、コードと項目と行にする（英語の詳細は返さない）。
 * - T26e: 自動ログインのプロファイルでは、認証の設定の検証の後に、ジョブの管理と同じ開始の前の確かめ（資格情報のメタデータ、暗号化が使えるか、上限）を
 *   行う（上限の判定 `decideAutoLoginStart` の結果は呼び出し側が読んで渡す）。上限で止めるときは、次に始められる日時（ISO 8601）も返す。
 * - T27f・D-11: READ の確かめ（`READ_CHECK`）は、ジョブの管理と同じく、単独の定義（`standaloneReadChecksOf`）の数と、最新の操作さがしの成果物から
 *   作る検索の確かめの組（`searchCheckCombosOf`）の数の合計が 0 なら、自動ログインの確かめの後に `READ_CHECK_DEFINITIONS_MISSING` で止める
 *   （定義の数と成果物は呼び出し側が読んで渡す）。
 * - T28b: モードと認証の方式の確かめは、ジョブの管理と同じ 1 つの判定（`execution-policy.ts` の `profileOperationRejectionOf`）。
 * - PAR-c: 開始の画面では、最後に、サイトごとに同時に 1 つの決まりの理由も当てる（呼び出し側がジョブの管理から読んで渡す）。
 */
import { validateAuthSetup } from '../../../../src/control/auth/auth-setup-policy.js';
import type { ProfileValidationErrorCode, SiteProfile } from '../../../../src/control/contracts.js';
import type { CredentialMetadata, CredentialProtectionState } from '../../../../src/control/credentials/credential-store.js';
import { operationRequiresAuthSetup, profileOperationRejectionOf, type ProfileOperation } from '../../../../src/control/execution-policy.js';
import type { AuditJobStartResult } from '../../../../src/control/job/audit-job-manager.js';
import type { AutoLoginLimitDecision } from '../../../../src/control/job/auto-login-limits.js';
import { checkAutoLoginStart } from '../../../../src/control/job/auto-login-preflight.js';
import { searchCheckCombosOf } from '../../../../src/control/job/manager/read-check-launch.js';
import {
  searchCheckAuthenticationOf,
  startBlockerOf,
  type AuditStartConcurrencyBlocker,
  type StartBlocker,
} from '../../../../src/control/job/manager/start-checks.js';
import { manualLoginEveryTimeApplies } from '../../../../src/control/auth/automated-login-switch.js';
import type { AuditJobKind, AuditJobStartRejectionReason } from '../../../../src/control/job/job-records.js';
import { WORKER_AUDIT_JOB_KIND, WORKER_READ_CHECK_JOB_KIND } from '../../../../src/control/worker-protocol.js';
import { validateSiteProfile, type ProfileValidationContext } from '../../../../src/control/profile-policy.js';
// PRE42-CC 組 UI-K2（CC-113）: 認証の設定の新しさは、owner の名前つきの定数と比べる（文字列で比べない）。
import { CURRENT_AUTH_SETUP_FRESHNESS, type StoredAuthSetup } from '../../../../src/control/store/auth-setup-store.js';
import type { ProfileStatus } from '../../../../src/control/store/profile-records.js';
import type { DiscoveryDocument } from '../../../../src/control/discovery-view.js';
import { authSetupErrorViewsOf, type AuthSetupErrorView } from './auth-setup-errors';
import { isoTimestampOrNull } from './timestamps';

/** 開始の画面に出す、開始できない理由（開始の直前のジョブの管理の判断と同じ理由の値。D-11: `startBlockerOf` の理由）。 */
export type AuditStartBlocker = StartBlocker;


/** 自動ログインの開始の前の確かめに要る、呼び出し側が読んだ値（T26e。値を含まない）。 */
export interface AutoLoginStartInputs {
  /** 資格情報のメタデータ（ないか、読めなければ `null`。ジョブの管理と同じ扱い）。 */
  readonly credential: CredentialMetadata | null;
  readonly protection: CredentialProtectionState;
  readonly limit: AutoLoginLimitDecision;
}

/** 確かめの入力（呼び出し側が読んだ値）。 */
export interface AuditStartCheckInput {
  readonly status: ProfileStatus;
  readonly profile: SiteProfile;
  /** ターゲット設定のパスを受けるか（`isAcceptedTargetConfigPath`）。 */
  readonly pathAccepted: boolean;
  /** 読めたターゲット設定の文脈（読めなければ `undefined`）。 */
  readonly context: ProfileValidationContext | undefined;
  /** 保存してある認証の設定（認証の設定が要るモードでなければ、渡しても使わない）。 */
  readonly storedSetup: StoredAuthSetup | null;
  /** 確かめるジョブの種類（T26e。省略は監査。T30e: 書き込みのジョブも、操作の行で確かめる。Q55: 操作の行のある、始められる種類だけ）。 */
  readonly jobKind?: Extract<AuditJobKind, ProfileOperation>;
  /** 自動ログインの開始の前の確かめの値（T26e。自動ログインの設定のときだけ使う。`null` か省略なら、この確かめをしない）。 */
  readonly autoLogin?: AutoLoginStartInputs | null;
  /** 単独の READ の確かめで読む定義の数（T27f・D-11。`standaloneReadChecksOf`。`READ_CHECK` の確かめだけで使う。省略は 0）。 */
  readonly readCheckDefinitionCount?: number;
  /** D-11: プロファイルの最新の操作さがしの成果物（検索の確かめの組を作る。`READ_CHECK` の確かめだけで使う。省略か `null` なら組は 0）。 */
  readonly latestDiscovery?: DiscoveryDocument | null;
  /**
   * FM2R の I-1: READ の確かめの定義が要るか（省略は要る）。まとめて実行の READ の段は偽（0 件は「行わなかった」で、止める理由にしない。ジョブの管理も、
   * 連鎖の READ の段では件数を開始の確かめに入れない）。
   */
  readonly readCheckDefinitionsRequired?: boolean;
  /**
   * PAR-c: サイトごとに同時に 1 つの決まりで、今始めると拒む理由（ジョブの管理の `startConcurrencyBlockerOf` を呼び出し側が読んで渡す。開始の画面だけ。
   * 省略か `null` なら、この確かめをしない）。ジョブの管理と同じく、ほかの確かめの後に当てる。
   */
  readonly concurrencyBlocker?: AuditStartConcurrencyBlocker | null;
}

/** 確かめの結果。 */
export interface AuditStartCheck {
  /** 開始できない理由（なければ `null`）。 */
  readonly blocker: AuditStartBlocker | null;
  /** プロファイルの検証の誤り（`PROFILE_INVALID` のときだけ。ほかは空）。 */
  readonly errorCodes: readonly ProfileValidationErrorCode[];
  /** 認証の設定が要るモードか。 */
  readonly authRequired: boolean;
  /** 認証の設定の検証の誤り（`AUTH_SETUP_INVALID` のときだけ。ほかは空）。 */
  readonly authSetupErrors: readonly AuthSetupErrorView[];
  /** 次に始められる日時（ISO 8601。`AUTO_LOGIN_RATE_LIMITED` のときだけ。ほかは `null`。T26e）。 */
  readonly nextAllowedAt: string | null;
}

/** 開始できない理由を確かめる（流れはファイルの先頭）。 */
export const auditStartCheckOf = (input: AuditStartCheckInput): AuditStartCheck => {
  const { status, profile, pathAccepted, context } = input;
  // 確かめるジョブの種類の省略の値は監査（T44g の CC-105: 値は IPC の契約の名前つきの定数から読む）。
  const jobKind = input.jobKind ?? WORKER_AUDIT_JOB_KIND;
  // T28b: 認証の設定が要るかは、その操作をそのモードで受けるときだけ（判定は `execution-policy.ts`。MI-5 から、書き込みのモードの監査も、認証つきの
  // 読み取りの監査と同じく要る）。
  const authRequired = operationRequiresAuthSetup(jobKind, profile.mode, profile.auth);
  const storedSetup = authRequired ? input.storedSetup : null;
  const validation = context === undefined ? null : validateSiteProfile(profile, context);
  const setupCheck = storedSetup !== null && storedSetup.freshness === CURRENT_AUTH_SETUP_FRESHNESS && validation !== null && validation.ok && context !== undefined
    ? validateAuthSetup(storedSetup.setup, validation.profile, context)
    : null;
  // T26e: 自動ログインの設定なら、ジョブの管理と同じ開始の前の確かめ（認証の設定の検証を通ったときだけ）。
  const autoLogin = input.autoLogin ?? null;
  // OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.3 の 2）: 「毎回手でログインする」が効くジョブは、手でログインするので当てない（判定はジョブの管理と同じ 1 か所）。
  const preflight = setupCheck !== null && setupCheck.ok && setupCheck.setup.automatedLogin !== null && validation !== null && validation.ok
    && autoLogin !== null && !manualLoginEveryTimeApplies(validation.profile)
    ? checkAutoLoginStart({ profile: validation.profile, authSetup: setupCheck.setup, ...autoLogin })
    : null;
  // T27f・D-11: READ の確かめは、単独の定義と検索の確かめの組を合わせて数える（ジョブの管理と同じ）。組の行き先の確かめは、検証を通った認証の設定で行う。
  const readCheck = jobKind === WORKER_READ_CHECK_JOB_KIND && input.readCheckDefinitionsRequired !== false;
  const searchChecks = readCheck && context !== undefined && validation !== null && validation.ok && (storedSetup === null || (setupCheck !== null && setupCheck.ok))
    ? searchCheckCombosOf(input.latestDiscovery ?? null, {
      startUrl: context.targetConfig.site.startUrl,
      allowedOrigins: context.targetConfig.site.allowedOrigins,
      authentication: searchCheckAuthenticationOf(setupCheck !== null && setupCheck.ok ? setupCheck.setup : null, validation.profile, WORKER_READ_CHECK_JOB_KIND),
    })
    : [];
  const blocker = startBlockerOf({
    status,
    // T28b: ジョブの種類ごとに許すモードと認証の方式は、ジョブの管理と同じ判定（`execution-policy.ts` の `profileOperationRejectionOf`）だけで決める。
    operationRejection: profileOperationRejectionOf(jobKind, profile.mode, profile.auth),
    authSetup: { required: authRequired, stored: storedSetup },
    pathAccepted,
    targetConfigReadable: context !== undefined,
    profileValid: validation === null || validation.ok,
    authSetupValid: setupCheck === null || setupCheck.ok,
    autoLoginRejection: preflight === null || preflight.ok ? null : preflight.reason,
    readCheckCount: readCheck ? (input.readCheckDefinitionCount ?? 0) + searchChecks.length : null,
    concurrencyRejection: input.concurrencyBlocker ?? null,
  });
  return {
    blocker,
    errorCodes: validation !== null && !validation.ok ? validation.errors.map((error) => error.code) : [],
    authRequired,
    authSetupErrors: blocker === 'AUTH_SETUP_INVALID' && setupCheck !== null && !setupCheck.ok ? authSetupErrorViewsOf(setupCheck.errors) : [],
    nextAllowedAt: preflight !== null && !preflight.ok && blocker === preflight.reason ? isoTimestampOrNull(preflight.nextAllowedAt) : null,
  };
};

/** 画面に返す、開始の拒否の値（`ok` を除く）。 */
export interface AuditJobStartRejectionView {
  readonly reason: AuditJobStartRejectionReason;
  /** プロファイルの検証の誤りのコード（`PROFILE_INVALID` のときだけ。ほかは空）。 */
  readonly errorCodes: readonly ProfileValidationErrorCode[];
  /** 認証の設定の検証の誤り（`AUTH_SETUP_INVALID` のときだけ。ほかは空）。 */
  readonly authSetupErrors: readonly AuthSetupErrorView[];
  /**
   * 次に始められる日時（ISO 8601。T26e）。ジョブの管理が自動ログインの上限で拒んだとき（`AUTO_LOGIN_HELD`・`AUTO_LOGIN_RATE_LIMITED`）だけ持つ
   * （止めているときは `null`）。
   */
  readonly nextAllowedAt?: string | null;
}

/** ジョブの管理の開始の拒否を、画面に返す値にする。 */
export const startRejectionViewOf = (result: Extract<AuditJobStartResult, { ok: false }>): AuditJobStartRejectionView => ({
  reason: result.reason,
  errorCodes: result.errors.map((error) => error.code),
  authSetupErrors: result.reason === 'AUTH_SETUP_INVALID' ? authSetupErrorViewsOf(result.authSetupErrors ?? []) : [],
  ...(result.nextAllowedAt === undefined ? {} : { nextAllowedAt: isoTimestampOrNull(result.nextAllowedAt) }),
});
