// D-04（Q39b）: ログインの段の後の、認証の設定の自動の登録の持ち主（ジョブの管理 `../audit-job-manager.ts` から分けた。振る舞いは同じ）。
// - 手動のログインのジョブが終わった後の登録（`registerManualLogin`）。
// - 手動のログインの成功の直後の登録と、自動ログインへの切り替え（`registerRightAfterLogin`）。ワーカーとのやりとり（許しを送る・書いた知らせを待つ・止める・
//   返事を送る）は、ジョブの管理が渡す口（`RightAfterLoginPorts`）を通す。
// - 入口の確かめの後の、認証の設定の案の保存（`saveEntryCheckProposal`）。
// 部品は状態を持たない（持ち主はジョブの管理だけ）。ジョブの値は、ジョブの管理の追っているジョブそのもの（await の後に読み直す欄を含む）を型で絞って受ける。
import { ENTRY_CHECK_ARTIFACT_FILE_NAME } from '../../../core/artifact-layout.js';
import { isOriginInAllowedOrigins } from '../../../core/normalize-url.js';
import { formatCompactUtcTimestamp } from '../../../core/utc-timestamp.js';
import { startUrlPathOf } from '../../../config/target-config-draft.js';
import { FORM_NAVIGATION_TRANSPORT, loginTransportOf, type AuthSetup } from '../../auth/auth-setup-contracts.js';
import { authSetupProposalProfileOf, entryCheckAuthSetupDecisionOf, entryCheckSwitchesToNoLogin, proposedAuthSetupOf } from '../../auth/auth-setup-proposal.js';
import { automatedLoginSwitchOf, writableLoginOriginOf, type AutomatedLoginSelectors } from '../../auth/automated-login-switch.js';
import { isAutomatedLoginProfileAuth } from '../../auth/credential-destination.js';
import { AUTOMATED_LOGIN_AUTH_STRATEGY, NO_LOGIN_AUTH_STRATEGY, type SiteProfile } from '../../contracts.js';
import { CREDENTIAL_PLATFORM } from '../../credentials/credential-platform.js';
import { FIRST_CREDENTIAL_REVISION, type CredentialStore } from '../../credentials/credential-store.js';
import type { EntryCheckDocument } from '../../entry-check.js';
import { loginFieldDraftsOf } from '../../login-observation-draft.js';
import { loginRegistrationAfterLoginOf, manualLoginRegistrationOf } from '../../manual-login-registration.js';
import type { ProfileValidationContext } from '../../profile-policy.js';
import { CURRENT_AUTH_SETUP_FRESHNESS, getAuthSetup, saveAuthSetup } from '../../store/auth-setup-store.js';
import type { ControlDatabase } from '../../store/control-database.js';
import { saveProfileAndAuthSetup } from '../../store/profile-auth-setup-store.js';
import { ACTIVE_PROFILE_STATUS } from '../../store/profile-records.js';
import { getProfile, updateProfile, type StoredProfile } from '../../store/profile-store.js';
import {
  WORKER_PROTOCOL_VERSION,
  type ParentToWorkerMessage,
  type WorkerCredentialSaveFailureCode,
  type WorkerCredentialSavedMessage,
  type WorkerLoginObservation,
  type WorkerLoginStageBlockedRequests,
  type WorkerStartAuthentication,
} from '../../worker-protocol.js';
import { recordCredentialEvent } from '../auto-login-store.js';
import {
  hasActiveJobForProfile,
  readJob,
  readLastFinishedEntryCheckJob,
  recordLoginStageAutoRegistration,
  type AuditJobAutomatedLoginUnavailableReason,
  type AuditJobLoginAutoRegistration,
  type AuditJobLoginAutoRegistrationSkipReason,
} from '../job-store.js';
import { readRunArtifact } from './job-results.js';
import type { ChainRun } from './job-state.js';
import { validationContextOf, type AuditJobContextResolver } from './validation-context.js';

/** 登録が読む管理データと、ターゲット設定の検証の文脈の読み方と、記録の日時の時計（ジョブの管理が呼ぶたびに作る）。 */
export interface LoginRegistrationContext {
  readonly database: ControlDatabase;
  readonly resolveContext: AuditJobContextResolver;
  readonly now: () => Date;
}

/** 登録するジョブの値（ジョブの管理の追っているジョブのうち、登録が読む欄）。 */
export interface LoginRegistrationJob {
  readonly jobId: string;
  readonly profileId: string;
  readonly authentication: WorkerStartAuthentication | null;
}

/** 手動のログインの段の成功の記録（通した送信の一覧と観察。値を持たない）。 */
export interface ManualLoginRecords {
  readonly passedRequests: WorkerLoginStageBlockedRequests;
  readonly observation: WorkerLoginObservation | undefined;
}

/** ログインの直後の登録の材料（ワーカーの `AUTH_STATE` の成功から）。 */
export interface RightAfterLoginRecords {
  readonly passedRequests: WorkerLoginStageBlockedRequests | undefined;
  readonly observation: WorkerLoginObservation | undefined;
  readonly captured: boolean;
  /** OP-F（M-2）: 受け取った値を運んだ、観察した送り先（受け取っていなければ null）。 */
  readonly carriedBy: { readonly origin: string; readonly path: string } | null;
}

/** ログインの直後の登録で保存した設定（ワーカーへの返事 `LOGIN_REGISTERED` の材料。飛ばしたときは `null`）。 */
export interface RegisteredLoginSetup {
  readonly setup: AuthSetup;
  readonly approvedServiceOrigins: readonly string[];
}

/** ログインの直後の登録をするジョブの値。`processExited` は await の後に読み直す。`chain` は保存した改訂へ進める。 */
export interface RightAfterLoginJob extends LoginRegistrationJob {
  readonly outputDirectory: string;
  readonly processExited: boolean;
  readonly exited: Promise<void>;
  readonly chain: Pick<ChainRun, 'profileRevision'> | null;
}

/** ログインの直後の登録が、ワーカーとジョブの管理に触れる口（ジョブの管理が呼ぶたびに作る）。 */
export interface RightAfterLoginPorts extends LoginRegistrationContext {
  readonly credentials: () => CredentialStore;
  /** ワーカーへ送る（`CREDENTIAL_SAVE_ALLOWED`）。 */
  readonly send: (message: ParentToWorkerMessage) => void;
  /** ワーカーの `CREDENTIAL_SAVED` を待つ（待つ上限・ワーカーの終わりなら `null`）。 */
  readonly awaitCredentialSaved: () => Promise<WorkerCredentialSavedMessage | null>;
  /** ワーカーを応答なしで止める（`INTERRUPTED`・`WORKER_UNRESPONSIVE` で終え、kill する）。 */
  readonly stopUnresponsive: () => void;
  /** 管理データへの書き込みの誤りを、背後の誤りの受け手へ渡す。 */
  readonly guarded: (work: () => unknown) => void;
  /** 記録の日時。 */
  readonly timestamp: () => string;
  /** ワーカーへ登録の返事を送る（1 回だけ）。`null` なら飛ばした。 */
  readonly finish: (registered: RegisteredLoginSetup | null) => void;
}

/**
 * OP-F（安全のレビューの M-2）: 受け取った値を運んだ送り先（`carriedBy`）が、切り替えの後の認証の設定の資格情報の送り先に当たるか。送り先は、フォームの送り方なら
 * フォームの送信先（`loginPostEndpoints`）、スクリプトの送り方なら token の送信先（`scriptLogin`）。Origin の比べは URL の意味の owner の部品
 * （`isOriginInAllowedOrigins`）、path は完全一致。受け取っていない（null）なら偽。
 */
const credentialCarriedToLoginDestination = (setup: AuthSetup, carriedBy: { readonly origin: string; readonly path: string } | null): boolean => {
  if (carriedBy === null) {
    return false;
  }
  const destinations = loginTransportOf(setup) === FORM_NAVIGATION_TRANSPORT ? setup.loginPostEndpoints : setup.scriptLogin === null ? [] : [setup.scriptLogin];
  return destinations.some(({ origin, path }) => isOriginInAllowedOrigins([origin], carriedBy.origin) && path === carriedBy.path);
};

/** ジョブを始めた時のプロファイルの改訂と認証の設定のままなら、今のプロファイル（変わっていれば `null`）。 */
const unchangedProfileOf = (database: ControlDatabase, profileId: string, setup: AuthSetup): StoredProfile | null => {
  const current = getProfile(database, profileId);
  const stored = getAuthSetup(database, profileId);
  return current === null || current.status !== ACTIVE_PROFILE_STATUS || current.profile.revision !== setup.profileRevision
    || stored === null || stored.freshness !== CURRENT_AUTH_SETUP_FRESHNESS || JSON.stringify(stored.setup) !== JSON.stringify(setup)
    ? null
    : current;
};

/**
 * ML-a（設計書 `2026-10-19-beaksight-manual-login-pass-through-design.md` 2.3）: 手動のログインの成功から、認証の設定の版 3 とプロファイルの承認したサービスの
 * Origin を組み立てて保存し、結果をジョブのログインの段のまとめに 1 回だけ残す。組み立ては `manualLoginRegistrationOf`（今の「登録する」の部品を使う）、保存は
 * プロファイルと認証の設定のまとめて保存（`saveProfileAndAuthSetup`。検証は保存の部品）。ジョブを始めた後にプロファイルか認証の設定が変わっていれば、
 * 利用者の変更を上書きしない（`PROFILE_CHANGED`）。
 */
export async function registerManualLogin(
  context: LoginRegistrationContext,
  job: LoginRegistrationJob,
  records: ManualLoginRecords,
  recordJobId: string,
): Promise<void> {
  const { database } = context;
  const setup = job.authentication?.setup;
  // NL-2: ログインなし（`setup` が null）のジョブは、ログインの段を持たないので登録しない。
  if (setup === undefined || setup === null) {
    return;
  }
  // FM2d: 結果は、ログインの段を行ったジョブ（まとめて実行なら最初の段のジョブ）の行に残す。
  const record = (registration: AuditJobLoginAutoRegistration): void => {
    recordLoginStageAutoRegistration(database, recordJobId, registration);
  };
  const skip = (reason: AuditJobLoginAutoRegistrationSkipReason): void => record({ result: 'SKIPPED', reason });
  const current = unchangedProfileOf(database, job.profileId, setup);
  if (current === null) {
    skip('PROFILE_CHANGED');
    return;
  }
  const revision = setup.profileRevision;
  const services = [...(current.profile.approvedServiceOrigins ?? [])];
  const built = manualLoginRegistrationOf({
    setup,
    profile: { approvedTestOrigins: current.profile.approvedTestOrigins, approvedServiceOrigins: services },
    passedRequests: records.passedRequests,
    observation: records.observation,
    nextProfileRevision: revision + 1,
  });
  if (!built.ok) {
    skip(built.reason);
    return;
  }
  const { targetConfigPath } = current.profile;
  const resolved = await validationContextOf(context.resolveContext, targetConfigPath);
  const result = saveProfileAndAuthSetup(database, {
    profile: { ...current.profile, revision: revision + 1, approvedServiceOrigins: [...services, ...built.addServiceOrigins] },
    expectedRevision: revision,
    setup: built.setup,
  }, {
    resolveContext: (path) => (path === targetConfigPath ? resolved : undefined),
    now: context.now,
  });
  if (result.ok) {
    record({ result: 'SAVED', profileRevision: revision + 1, addedServiceOrigins: [...built.addServiceOrigins] });
    return;
  }
  skip(result.part === 'PROFILE' && result.reason === 'PROFILE_REVISION_CONFLICT' ? 'PROFILE_CHANGED' : 'SAVE_REJECTED');
}

/**
 * OP-1（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の D4、4.1.3 の 1）: 手動のログインの成功の直後（点検と操作さがしの前）に、手動のログインの後の
 * 自動の登録（送信先・承認したサービスの Origin・観察した成功の画面の path）と、受け取った値があれば自動ログインへの切り替えを、1 回の保存で行う。書く順:
 * 1. 登録を組み立て（`loginRegistrationAfterLoginOf`）、受け取った値があり、3 つのセレクタ（観察の `loginFields`）がそろうときだけ、切り替えも組み立てて検証に通し
 *    （`automatedLoginSwitchOf`）、資格情報を書く前の確かめ（`writableLoginOriginOf`。動いているジョブは、このジョブだけ）を通す。
 * 2. 通れば、ワーカーに許し（`CREDENTIAL_SAVE_ALLOWED`）を送り、書いた知らせ（`CREDENTIAL_SAVED`）を待つ。書いた資格情報のファイルの改訂とログインの Origin が
 *    合うときだけ切り替える（合わなければ、このジョブが書いたファイルを消す）。
 * 3. 登録と切り替えを `saveProfileAndAuthSetup` の 1 回で書く（改訂の照合と検証は保存の部品）。失敗したら、書いた資格情報のファイルを消す。
 * 4. 切り替えたら資格情報の変更の記録（`CREATED`）を書き、連鎖の基準の改訂を、保存した改訂に進める。結果を最初の段のジョブの記録に残し、新しい設定を送る。
 * 何も変わらないとき、プロファイルか認証の設定が変わっていたとき、保存が拒まれたときは、今の設定のまま点検を続ける（`LOGIN_REGISTRATION_SKIPPED`）。
 * 値は扱わない（ワーカーが書く）。
 */
export async function registerRightAfterLogin(ports: RightAfterLoginPorts, job: RightAfterLoginJob, records: RightAfterLoginRecords): Promise<void> {
  const { database } = ports;
  const setup = job.authentication?.setup;
  // NL-2: ログインなし（`setup` が null）のジョブは、ログインの直後の登録を持たない（契約で起きない。fail-closed）。
  if (setup === undefined || setup === null) {
    ports.finish(null);
    return;
  }
  const record = (registration: AuditJobLoginAutoRegistration): void => {
    recordLoginStageAutoRegistration(database, job.jobId, registration);
  };
  // OP-K（K3）: 受け取った値があるのに切り替えられなかったときの理由（判定の順に、最初に当たったもの。保存の段の失敗は `REGISTRATION_NOT_SAVED`）。
  let unavailable: AuditJobAutomatedLoginUnavailableReason = 'REGISTRATION_NOT_SAVED';
  // OP-L（L2）: ワーカーが書けなかったと知らせた理由のコード（値を含まない。`CREDENTIAL_NOT_SAVED` の詳しい内容として残す）。
  let saveFailure: WorkerCredentialSaveFailureCode | null = null;
  const notAvailable = (): Pick<AuditJobLoginAutoRegistration, 'automatedLogin' | 'automatedLoginReason' | 'automatedLoginSaveFailure'> => {
    if (!records.captured) {
      return {};
    }
    return unavailable === 'CREDENTIAL_NOT_SAVED' && saveFailure !== null
      ? { automatedLogin: 'NOT_AVAILABLE', automatedLoginReason: unavailable, automatedLoginSaveFailure: saveFailure }
      : { automatedLogin: 'NOT_AVAILABLE', automatedLoginReason: unavailable };
  };
  const skip = (reason: AuditJobLoginAutoRegistrationSkipReason): void => {
    record({ result: 'SKIPPED', reason, ...notAvailable() });
    ports.finish(null);
  };
  const revision = setup.profileRevision;
  const current = unchangedProfileOf(database, job.profileId, setup);
  if (current === null) {
    skip('PROFILE_CHANGED');
    return;
  }
  const services = [...(current.profile.approvedServiceOrigins ?? [])];
  const nextRevision = revision + 1;
  const built = loginRegistrationAfterLoginOf({
    setup,
    profile: { approvedTestOrigins: current.profile.approvedTestOrigins, approvedServiceOrigins: services },
    passedRequests: records.passedRequests,
    observation: records.observation,
    nextProfileRevision: nextRevision,
  });
  const { targetConfigPath } = current.profile;
  const context = await validationContextOf(ports.resolveContext, targetConfigPath);
  const registeredProfile: SiteProfile = { ...current.profile, revision: nextRevision, approvedServiceOrigins: [...services, ...built.addServiceOrigins] };
  // 1. 切り替えの組み立て（受け取った値があり、3 つのセレクタがそろうときだけ）。OP-K（K3）: セレクタは、手でのログインの観察（`loginFields`）→ 最後の下調べの案の
  //    順に取る（SPA のログインの画面は、開いた直後に欄がなく、観察に入らないことがある。下調べの案は、同じ検出の部品が読んだもの。資格情報の照らしは変えない）。
  const selectors = records.captured ? await loginFieldSelectorsOf(database, job, records.observation) : null;
  // DEF-182: token の送信先を登録できない（テスト環境と同じ Origin）ときは、自動ログインへ切り替えない（受け取った値は、許しを送らないのでワーカーが捨てる）。
  const builtSwitch = records.captured && selectors !== null && context !== undefined && built.automatedLoginBlocked === null
    ? automatedLoginSwitchOf(registeredProfile, built.setup, nextRevision, context, selectors)
    : null;
  // OP-F（安全のレビューの M-2）: 受け取った値を運んだ送り先が、切り替えの後の資格情報の送り先（フォームの送信先か token の送信先）のどれかに当たるときだけ
  // 切り替える。当たらないときは許しを送らない（値はワーカーが捨てる）。要点は、今の「使えない」の 1 行。
  const carriedToDestination = builtSwitch?.ok === true && credentialCarriedToLoginDestination(builtSwitch.nextSetup, records.carriedBy);
  const switchPlan = builtSwitch?.ok === true && !carriedToDestination ? null : builtSwitch;
  if (built.automatedLoginBlocked !== null) {
    unavailable = 'TOKEN_TARGET_ON_TEST_ORIGIN';
  } else if (selectors === null) {
    unavailable = 'LOGIN_FIELDS_MISSING';
  } else if (builtSwitch !== null && !builtSwitch.ok) {
    unavailable = 'SWITCH_INVALID';
  } else if (builtSwitch !== null && !carriedToDestination) {
    unavailable = 'DESTINATION_MISMATCH';
  }
  const writable = switchPlan?.ok === true
    ? writableLoginOriginOf({
      database,
      // PAR-b: このジョブ（自分）を除いて、同じプロファイルに終わっていないジョブがあれば拒む（ジョブはプロファイルごとに同時に 1 つなので、ふつうは通る）。
      // ログインの段の口から書くときの、ジョブの確かめの 1 つの口。
      checkCredentialChange: () => (hasActiveJobForProfile(database, job.profileId, job.jobId)
        ? Object.freeze({ ok: false, reason: 'CREDENTIAL_IN_USE' })
        : Object.freeze({ ok: true })),
      platformSupported: () => process.platform === CREDENTIAL_PLATFORM,
    }, job.profileId, { auth: AUTOMATED_LOGIN_AUTH_STRATEGY, loginStartUrl: switchPlan.nextSetup.loginStartUrl })
    : null;
  // 2. 許しを送り、書いた知らせを待つ。
  let switched: { readonly profile: SiteProfile; readonly setup: AuthSetup; readonly credentialRevision: number } | null = null;
  // OP-F（OP-REV2 の m-3）: 許しを送った時刻（壁の時計。資格情報のファイルの部品が書く作った日時と同じ時計。秒の精度）。消すのは、この後に書かれた形のファイルだけ。
  let allowedAt: string | null = null;
  const removeWrittenAfterAllowance = async (): Promise<void> => {
    const written = await ports.credentials().readMetadata(job.profileId).catch(() => null);
    // このジョブの許しの後に書かれた形（改訂 1、作った日時が許しの後）でなければ消さない（資格情報の画面がほかの時に書いたファイルを消さない）。
    if (allowedAt !== null && written !== null && written.credentialRevision === FIRST_CREDENTIAL_REVISION && written.createdAt >= allowedAt) {
      await ports.credentials().remove(job.profileId).catch(() => false);
    }
  };
  if (switchPlan?.ok === true && (writable === null || !('loginOrigin' in writable))) {
    unavailable = 'CREDENTIAL_NOT_WRITABLE';
  }
  if (switchPlan?.ok === true && writable !== null && 'loginOrigin' in writable) {
    unavailable = 'CREDENTIAL_NOT_SAVED';
    allowedAt = formatCompactUtcTimestamp(new Date(), 'credential save allowance time');
    ports.send({ protocol: WORKER_PROTOCOL_VERSION, type: 'CREDENTIAL_SAVE_ALLOWED', loginOrigin: writable.loginOrigin });
    const saved = await ports.awaitCredentialSaved();
    if (saved === null) {
      // OP-F（安全のレビューの I-1）: 許しの後に、知らせの前にワーカーが終わった（落ちた）か、待つ上限を過ぎた。書いたかが分からないので、まだ動いていれば
      // 止め（この後に書かせない。遅れて届く知らせも受けない）、終わりを待ってから確かめる。
      if (!job.processExited) {
        ports.stopUnresponsive();
      }
      await job.exited;
    }
    if (saved !== null && !saved.saved) {
      saveFailure = saved.failureCode;
    }
    const metadata = saved?.saved === true ? await ports.credentials().readMetadata(job.profileId).catch(() => null) : null;
    if (saved?.saved === true && metadata !== null && metadata.credentialRevision === saved.credentialRevision && metadata.loginOrigin === writable.loginOrigin) {
      switched = { profile: switchPlan.nextProfile, setup: switchPlan.nextSetup, credentialRevision: metadata.credentialRevision };
      // ここから後の失敗は、設定の保存の失敗（書いたファイルは消す）。
      unavailable = 'REGISTRATION_NOT_SAVED';
    } else {
      // 合わないファイルと、知らせのない（書けなかったと知らせた・知らせの前に終わった・上限を過ぎた）ときのファイルは、このジョブが書いたもの（始めたときは
      // ファイルがなかった。受け取りを許すのはファイルがないときだけ）なので、あれば消す（このジョブの許しの後に書かれた形のときだけ）。
      await removeWrittenAfterAllowance();
    }
  }
  if (!built.changed && switched === null) {
    skip(built.automatedLoginBlocked ?? 'NOTHING_NEW');
    return;
  }
  // 3. 1 回の保存（待つ間に変わっていないかを、保存の直前にもう一度確かめる。ここから保存まで await を挟まない）。
  const removeWritten = async (): Promise<void> => {
    if (switched !== null) {
      await removeWrittenAfterAllowance();
    }
  };
  if (unchangedProfileOf(database, job.profileId, setup) === null || context === undefined) {
    await removeWritten();
    skip(context === undefined ? 'SAVE_REJECTED' : 'PROFILE_CHANGED');
    return;
  }
  const resolved = context;
  const profileToSave = switched?.profile ?? registeredProfile;
  const setupToSave = switched?.setup ?? built.setup;
  let result: ReturnType<typeof saveProfileAndAuthSetup> | null;
  try {
    result = saveProfileAndAuthSetup(database, { profile: profileToSave, expectedRevision: revision, setup: setupToSave }, {
      resolveContext: (path) => (path === targetConfigPath ? resolved : undefined),
      now: ports.now,
    });
  } catch {
    result = null;
  }
  if (result === null || !result.ok) {
    await removeWritten();
    skip(result !== null && result.part === 'PROFILE' && result.reason === 'PROFILE_REVISION_CONFLICT' ? 'PROFILE_CHANGED' : 'SAVE_REJECTED');
    return;
  }
  // 4. 記録と連鎖の基準の改訂。
  if (switched !== null) {
    ports.guarded(() => recordCredentialEvent(database, {
      profileId: job.profileId, kind: 'CREATED', at: ports.timestamp(), credentialRevision: switched.credentialRevision,
    }));
  }
  if (job.chain !== null && job.chain.profileRevision === revision) {
    job.chain.profileRevision = nextRevision;
  }
  record({
    result: 'SAVED',
    profileRevision: nextRevision,
    addedServiceOrigins: [...built.addServiceOrigins],
    ...(switched === null ? notAvailable() : { automatedLogin: 'SWITCHED' as const }),
  });
  ports.finish({ setup: setupToSave, approvedServiceOrigins: profileToSave.approvedServiceOrigins ?? [] });
}

/**
 * OP-K（K3）: 自動ログインへの切り替えの 3 つのセレクタ。手でのログインの観察の案（`loginFields`）が 3 つともそろえば、それを使う。そろわなければ、そのプロファイルの
 * 最後の終わった下調べ（入口の確かめ）の案（成果物 `entry-check.json` の `proposal.selectors`。資格情報の画面の切り替えの案と同じ順・同じもの）を使う。案への写しは
 * 画面の案と同じ部品（`loginFieldDraftsOf`。認証の設定として受ける形だけ）。どちらにもそろわなければ `null`。値は扱わない。例外を投げない。
 */
async function loginFieldSelectorsOf(
  database: ControlDatabase,
  job: Pick<RightAfterLoginJob, 'profileId' | 'outputDirectory'>,
  observation: WorkerLoginObservation | undefined,
): Promise<AutomatedLoginSelectors | null> {
  const selectorsOf = (fields: WorkerLoginObservation['loginFields']): AutomatedLoginSelectors | null => {
    const drafts = loginFieldDraftsOf(fields === undefined ? undefined : { loginFields: fields });
    return drafts === null || drafts.username === null || drafts.password === null || drafts.submit === null
      ? null
      : { usernameSelector: drafts.username.value, passwordSelector: drafts.password.value, submitSelector: drafts.submit.value };
  };
  const observed = selectorsOf(observation?.loginFields);
  if (observed !== null) {
    return observed;
  }
  const entryCheck = readLastFinishedEntryCheckJob(database, job.profileId);
  if (entryCheck === null || entryCheck.runDirectory === null) {
    return null;
  }
  const value = await readRunArtifact(job.outputDirectory, entryCheck.runDirectory, ENTRY_CHECK_ARTIFACT_FILE_NAME, 'entry-check');
  const document = value === null ? null : value as EntryCheckDocument;
  return document === null || document.jobId !== entryCheck.jobId || document.proposal === null ? null : selectorsOf(document.proposal.selectors);
}

/**
 * MI-3（設計書 `doc/design/2026-10-26-beaksight-minimal-input-ux-design.md` 4.3）: 入口の確かめの後に、認証の設定を案で保存する。判定は
 * `entryCheckAuthSetupDecisionOf`（認証の設定を使うプロファイルで、設定がまだなく、「読んだ」で終わり、ログインの画面に見えたときだけ）、組み立ては
 * `proposedAuthSetupOf`（認証の設定の画面の案と同じ 1 か所）、保存は今の認証の設定の保存の部品（`saveAuthSetup`。検証 `validateAuthSetup` と改訂の照合）。
 * プロファイルの改訂は進めない。ジョブを始めた後にプロファイルの改訂が進んだ、設定ができた、対象の設定を読めない、検証を通らないときは保存しない。保存
 * しなかった理由は記録しない（設計者の判断。画面は成果物と今の認証の設定から状態を求める）。すでにある設定は上書きしない（確かめと保存の間に await を
 * 挟まない）。
 * NL-3（設計書 `2026-11-06-beaksight-no-login-test-site-design.md` 3.3 の 2）: 判定が `NOT_LOGIN_PAGE` の手動のログインのプロファイル
 * （`entryCheckSwitchesToNoLogin`）は、認証の設定の代わりに、プロファイルの次の改訂をログインなし（`NONE`）で保存しようとする（今のプロファイルの保存の部品
 * `updateProfile`。改訂の照合と検証）。`approvedTestOrigins` が loopback でなければ、保存の部品の検証（`PROFILE_NO_LOGIN_REQUIRES_LOOPBACK`）が拒むので、
 * 今のとおり何も保存しない（画面は「ログインの設定を作る」へ進める）。続けて始める点検（ジョブの管理の `#startAfterEntryCheck`）は、保存の後の改訂を読む。
 */
export async function saveEntryCheckProposal(
  context: LoginRegistrationContext,
  job: Pick<LoginRegistrationJob, 'jobId' | 'profileId'>,
  document: EntryCheckDocument,
): Promise<void> {
  const { database } = context;
  const revision = readJob(database, job.jobId)?.profileRevision;
  const proposable = (): { readonly kind: 'PROPOSE' | 'NO_LOGIN'; readonly targetConfigPath: string; readonly profile: SiteProfile } | null => {
    const current = getProfile(database, job.profileId);
    if (current === null || current.status !== ACTIVE_PROFILE_STATUS || current.profile.revision !== revision) {
      return null;
    }
    // MI-F1（設計書 4.3。MI-R の Minor 3）: 案で保存するのは手動のログインのプロファイルだけ（自動ログインのプロファイルは、資格情報の送信先（フォームの
    // 送信先、セレクタ）を人の確かめなしに保存しない）。
    if (isAutomatedLoginProfileAuth(current.profile.auth)) {
      return null;
    }
    const { usesAuthSetup } = authSetupProposalProfileOf(current.profile.mode, current.profile.auth);
    const decision = entryCheckAuthSetupDecisionOf({
      usesAuthSetup,
      hasAuthSetup: getAuthSetup(database, job.profileId) !== null,
      entryCheck: document,
    });
    const { targetConfigPath } = current.profile;
    if (decision === 'PROPOSE') {
      return { kind: 'PROPOSE', targetConfigPath, profile: current.profile };
    }
    return entryCheckSwitchesToNoLogin(current.profile.auth, decision) ? { kind: 'NO_LOGIN', targetConfigPath, profile: current.profile } : null;
  };
  const before = proposable();
  if (before === null || revision === undefined) {
    return;
  }
  const resolvedContext: ProfileValidationContext | undefined = await validationContextOf(context.resolveContext, before.targetConfigPath);
  // 待つ間に変わっていないかを、保存の直前にもう一度確かめる（ここから保存まで await を挟まない）。
  const now = proposable();
  if (resolvedContext === undefined || now === null || now.kind !== before.kind || now.targetConfigPath !== before.targetConfigPath) {
    return;
  }
  const resolved = resolvedContext;
  if (now.kind === 'NO_LOGIN') {
    // NL-3: ログインの好み（毎回手でログインする）は、ログインしないプロファイルでは意味がないので外す（作成と編集の画面と同じ。`ProfileForm.tsx`）。
    const { loginPreference: _loginPreference, ...rest } = now.profile;
    updateProfile(database, {
      profile: { ...rest, revision: revision + 1, auth: NO_LOGIN_AUTH_STRATEGY },
      expectedRevision: revision,
    }, {
      resolveContext: (path) => (path === now.targetConfigPath ? resolved : undefined),
      now: context.now,
    });
    return;
  }
  const setup = proposedAuthSetupOf({
    profileId: job.profileId,
    profileRevision: revision,
    // MI-F3（MI-F1 の報告の片付け）: 上で自動ログインのプロファイルを除くので、案はいつも手動のログインの形（自動ログインのセレクタを作らない）。
    // 案の部品の `automated: true` の分岐は、認証の設定の画面の案（`AuthSetupForm.tsx`）と入口の確かめの状態（`entry-check-functions.ts`）が使う。
    automated: false,
    startUrlPath: startUrlPathOf(resolved.targetConfig.site.startUrl) ?? null,
    entryProposal: document.proposal,
  });
  // MI-F1（設計書 4.3。MI-R の Minor 4）: 「設定がないときだけ保存する」の確かめは、保存のトランザクションの中で行う（`onlyWhenAbsent`）。
  saveAuthSetup(database, setup, {
    resolveContext: (path) => (path === now.targetConfigPath ? resolved : undefined),
    now: context.now,
    onlyWhenAbsent: true,
  });
}
