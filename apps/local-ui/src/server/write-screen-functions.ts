/**
 * OP-2（設計書 `2026-10-27-beaksight-one-pass-flow-design.md` 4.1.1 の D7'、4.1.2 の「チェックの保存」、R3）: サイトの画面の「登録・更新を試せる画面」の一覧と、
 * チェックの保存の Server Functions。
 * - 一覧（`writeScreensFn`。GET。読むだけ）: 最後の操作さがしの登録の画面ごとに 1 行（API の形とフォームの形）。行は、画面の名前（やさしい形の 1 行）、チェックの
 *   状態（チェックした・チェックできる・もう一度チェックが要る・チェックできない）、チェックできない理由、前の点検の結果（登録・更新）。
 *   チェックした＝その画面の登録のシナリオ（と、その台帳に結ぶ更新のシナリオ）を承認していて、承認が今も有効。承認が無効になった行は、自動で承認し直さず、
 *   チェックを外した形で「もう一度チェックしてください」（R3）。DEF-356・DEF-357: 最後の操作さがしで確かめられなかっただけ（読まなかった・見つからなかった・押せ
 *   なかった）の承認は、外さずに、行に理由を出す（許可は今までどおり出ない）。更新の承認だけが無効なら、登録のチェックは残す。
 * - チェックの保存（`saveWriteScreenCheckFn`。POST。CSRF は画面のサーバの middleware が確かめる）: チェックを入れたら、1 回で次を行う。
 *   1. 書き込みのモードへの切り替え（まだなら。隔離の参照は内部の「確かめていない」の固定の値。D6）。
 *   2. 書き込みの手順の自動の下書き（その画面の登録と、規則 F で決めた更新。`draftScreenForCheck`）。OP-S: 登録の手順が既にあれば、最後の操作さがしと
 *      今の自動の下書きの決まりで作り直し、中身が違えば新しい版にする（同じなら版を上げない）。
 *   3. 承認（今の承認の記録と digest。`approveScenario`。チェックの保存が承認のダイアログの代わり）。
 *   チェックを外したら、その画面の登録と更新の承認を取り消す（`revokeScenarioApproval`）。書き込みは、次の点検の最後の書き込みの段で、ジョブの管理が許可を発行して
 *   行う（ここでは許可を発行しない。Gate `approval-ssot` の (e)）。
 * - 返す値に、資格情報・Cookie・CSRF のトークン・送る値は入らない。
 */
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start';
import {
  approveForCheck,
  approveUpdateForChain,
  boundUpdatesOf,
  checkedApprovalsOf,
  CREATE_SCENARIO_KIND,
  UPDATE_SCENARIO_KIND,
  listScenarios,
  readScenario,
  readUpdateVerificationRejection,
  updatesToRedraftOf,
  updateNotifyConfirmedByCheckOf,
  VERIFICATION_SPEC_MISSING_ROW_REASON,
  verificationMissingOf,
  writeScreenMayNotifyOf,
  writeScreenRowKeyOf,
  writeScreenRowsOf,
  WRITE_AUDIT_MODE,
  type ApprovalStanding,
  type ScenarioView,
  type WriteScreenRowFacts,
  type WriteScreenRowState,
} from '../../../../src/control/approval-view.js';
import { readWriteResults } from '../../../../src/control/actions/write-result-facts.js';
import { NOT_SENT_SUBMISSION_STATE, PRECHECK_FAILED_BLOCK_REASON } from '../../../../src/control/actions/action-contracts.js';
import { getProfile } from '../../../../src/control/store/profile-store.js';
import { ACTIVE_PROFILE_STATUS } from '../../../../src/control/store/profile-records.js';
import {
  writeScreenNotCheckableKindOf,
  writeScreenSameSendRowsOf,
  writeScreenWordOf,
  type WriteScreenKindResultView,
  type WriteScreenLastResultView,
  type WriteScreenNotCheckableKind,
  type WriteScreenSendShape,
  type WriteScreenUpdateState,
} from '../display/write-screen-values';
import { localUiAuditJobs } from './audit-jobs';
import { localUiStore } from './control-store';
import { requestOf } from './request-validation';
import { LOCAL_UI_JOB_CONSOLE_TEXT } from '../../../../src/presentation/messages.js';
import {
  chainStartFactsOf,
  draftScreenForCheck,
  draftUpdateOnChainStart,
  redraftScreenOnChainStart,
  revokeApprovalOf,
  scenarioAutoDraftScreensOf,
  type ChainStartFacts,
} from './scenario-autodraft-functions';
import { approvalExternalFactsOf } from './scenario-facts';
import { loadTargetContext } from './target-config';
import { nowCompactTimestamp } from './timestamps';
import { localUiWriteModeSwitchDependencies, switchToWriteMode } from './write-mode-switch';
import { writePrecheckDetailOfJob } from './write-results';


/** チェックの保存を拒む理由（閉じた一覧。文言はカタログ `LOCAL_UI_WRITE_SCREENS_TEXT.rejections`）。 */
export const WRITE_SCREEN_CHECK_REJECTIONS = Object.freeze([
  'PROFILE_NOT_FOUND',
  'MODE_SWITCH_FAILED',
  'SCREEN_NOT_DRAFTABLE',
  'SCREEN_NOT_FOUND',
  'FACTS_UNAVAILABLE',
  'APPROVAL_REJECTED',
] as const);
export type WriteScreenCheckRejection = (typeof WRITE_SCREEN_CHECK_REJECTIONS)[number];

/** 前の点検の結果（登録・更新。OP-F: 形は表示の値 `write-screen-values.ts` の 1 か所）。 */
export type { WriteScreenLastResultView };

/** 一覧の行 1 つ。 */
export interface WriteScreenRowView {
  /** 行の鍵（DEF-358: 登録の候補の識別と型の組。`writeScreenRowKeyOf`）。 */
  readonly rowKey: string;
  /** 画面の名前のもと（path の、番号でない最後の区切り。名前が取れないときの、やさしい形の 1 行に使う）。 */
  readonly screenWord: string;
  /** OP-2 の修正の 1 回目（判断 2）: 操作さがしで記録した画面の名前（見出し → 題。取れなければ null で、`screenWord` の形にする）。 */
  readonly screenName: string | null;
  /** 判断 1: メール・SMS などを送ることがある画面（行に 1 行を出す。チェックがその確認を兼ねる）。 */
  readonly mayNotify: boolean;
  /** 行のチェックの状態（閉じた一覧。文言はカタログ `LOCAL_UI_WRITE_SCREENS_TEXT.states`。持ち主は `src/control/approval/write-screen-listing.ts`）。 */
  readonly state: WriteScreenRowState;
  /** チェックできない行の理由の鍵（今の下書きの理由。なければ null）。 */
  readonly notCheckableReason: string | null;
  /** OP-2 の修正の 2 回目（判断 2）: チェックできない行の理由の種類（やさしい 1 行。なければ null）。 */
  readonly notCheckableKind: WriteScreenNotCheckableKind | null;
  /** OP-2 の修正の 2 回目（R1）: 更新の 1 行（更新の書き込みの手順があるか、作れるときは null）。 */
  readonly updateState: WriteScreenUpdateState | null;
  /** DEF-357: チェックした行の登録を、最後の操作さがしで確かめられなかったか（押せなかった・読まなかった。チェックは外さず、確かめられるまで送らない）。 */
  readonly createNotSeen: boolean;
  /**
   * LU-13 fix round 1（D3）: 同じ表の更新の画面が、名前のない開き手（アイコンだけ）から開くものだけか（`AutoDraftScreenView.updateOpenerUnnamedOnly`）。
   * 真なら、更新の 1 行（`NOT_DECIDABLE`）の文を「この画面の更新は自動で扱えません。」にする。
   */
  readonly updateOpenerUnnamedOnly: boolean;
  readonly lastResult: WriteScreenLastResultView | null;
  /** WDEDUP: この行にまとめた、同じ画面の同じ送信の形の行の数（ひとりの行は 1。見せ方だけ。チェックは代表の行の鍵 `rowKey` に行う）。 */
  readonly sameSendCount: number;
  /** WDEDUP: まとめた行のうち、チェック済み（`CHECKED`）の行の数（見せ方だけ）。 */
  readonly sameSendCheckedCount: number;
}

/** 一覧の行の、まとめる前の値（まとめた数は、一覧の値を返すときに添える）。 */
type WriteScreenEntryRow = Omit<WriteScreenRowView, 'sameSendCount' | 'sameSendCheckedCount'>;

/** 一覧の値（出さないサイトは null）。 */
export interface WriteScreensView {
  readonly profileId: string;
  readonly rows: readonly WriteScreenRowView[];
}

/** チェックの保存の結果。 */
export type WriteScreenCheckResultView = { readonly ok: true } | { readonly ok: false; readonly reason: WriteScreenCheckRejection };

interface WriteScreenCheckRequest {
  readonly profileId: string;
  readonly rowKey: string;
  readonly checked: boolean;
  /** OP-F（OP-REV2 の m-1）: 画面が行を描いたときに「知らせを送ることがある」の 1 行を出していたか（省略は出していない）。 */
  readonly mayNotifyShown?: boolean;
}

interface ProfileKeyRequest {
  readonly profileId: string;
}


/**
 * シナリオの前の点検の結果（書き込みの記録がなければ null）。OP-F（設計者の判断の 4）: 送らずに締めた回（`NOT_SENT`。準備が通らなかった・止めた）は、前に試した回の
 * 結果を隠さない。最後に試した回の結果と、最後の回が送らずに締めた回ならその理由を返す。LU-13 fix round 1: 送る前の確かめで止めた回は、その回のジョブの記録の
 * 具体的な理由（`writePrecheckDetailOfJob`。読めなければ null）も返す。
 */
const lastResultOf = async (scenarioId: string | null): Promise<WriteScreenKindResultView | null> => {
  if (scenarioId === null) {
    return null;
  }
  const results = readWriteResults(localUiStore(), scenarioId);
  const last = results.at(-1);
  if (last === undefined) {
    return null;
  }
  const tried = [...results].reverse().find(({ submission }) => submission !== NOT_SENT_SUBMISSION_STATE);
  const notSentReason = last.submission === NOT_SENT_SUBMISSION_STATE ? last.blockReason : null;
  const job = notSentReason === PRECHECK_FAILED_BLOCK_REASON ? localUiAuditJobs().getAuditJob(last.jobId) : null;
  return { tried: tried?.result ?? null, notSentReason, notSentDetail: job === null ? null : await writePrecheckDetailOfJob(job) };
};

/**
 * OP-F（安全のレビューの M-3）: 点検の中で見つかった更新を、チェックが知らせを確かめていないため自動で承認しなかった行か（判定は `updateNotifyConfirmedByCheckOf`。
 * チェックのときの行の 1 行は、チェックで承認した登録の版の画面から求める）。
 */
const updateAwaitsNotifyCheckOf = (create: ScenarioView, update: ScenarioView): boolean =>
  create.state === 'APPROVED' && update.state !== 'APPROVED'
  && !updateNotifyConfirmedByCheckOf(writeScreenMayNotifyOf(create.evidence, []), update.evidence);

/** 一覧の行と、その行の登録と更新の手順（OP-T fix round 1・2: 行に結び付く手順を、まとめて実行の始めが知るため。画面には返さない）。 */
interface WriteScreenEntry {
  readonly row: WriteScreenEntryRow;
  /** Q19b（D-02）: 行の判定の事実（一覧でチェックした行が持つ承認 `checkedApprovalsOf` に渡す）。 */
  readonly facts: WriteScreenRowFacts;
  readonly createScenarioId: string | null;
  /** 行が対象にする更新の手順（`WriteScreenRowFacts.update`。なければ null）。 */
  readonly updateScenarioId: string | null;
  /** DEF-356: 行が対象にする更新の承認の今の様子（更新がなければ `INVALID`）。 */
  readonly updateStanding: ApprovalStanding;
  /** WDEDUP: 行の画面と送信の形（一覧の見せ方のまとめだけに使う。画面には返さない）。 */
  readonly sendShape: Omit<WriteScreenSendShape, 'checked'>;
}

/** 一覧の行と手順、行の判定に使った承認の事実（読めなければ null。そのときは、どの承認済みの行も「もう一度チェックが要る」になる）。 */
interface WriteScreenListing {
  readonly entries: readonly WriteScreenEntry[];
  readonly external: Awaited<ReturnType<typeof approvalExternalFactsOf>>;
}

/**
 * 一覧の行と手順を求める（書き込みを試せないサイト・操作さがしがないサイトは null）。Q19b（D-02）: 行の状態の判定は、ジョブの管理の書き込みの段の対象と同じ
 * 1 か所（`writeScreenRowsOf`）。ここは、行の見せ方（更新の 1 行・前の点検の結果）を足すだけ。
 */
const writeScreenListingOf = async (profileId: string): Promise<WriteScreenListing | null> => {
  const stored = getProfile(localUiStore(), profileId);
  if (stored === null || stored.status !== ACTIVE_PROFILE_STATUS) {
    return null;
  }
  const screens = await scenarioAutoDraftScreensOf(profileId);
  if (screens === null) {
    return null;
  }
  const external = await approvalExternalFactsOf(stored);
  const rows = writeScreenRowsOf({ database: localUiStore(), profileId, screens, external, now: new Date() });
  const rowOf = async (facts: WriteScreenRowFacts): Promise<WriteScreenEntryRow> => {
    const { screen, create, update, createStanding, updateStanding } = facts;
    // DEF-351: チェックした画面の更新を、許可の確かめで必ず拒まれる（確かめる方法がない）ために試さないか。
    const notVerifiable = create?.state === 'APPROVED'
      && (update === null ? screen.updatePossible : facts.updateRejected && updateStanding !== 'NOT_SEEN')
      && screen.updateNotVerifiable();
    const lastResult = create === null ? null : { create: await lastResultOf(create.scenarioId), update: await lastResultOf(update?.scenarioId ?? null) };
    return {
      rowKey: screen.rowKey, screenWord: writeScreenWordOf(screen.pagePath), screenName: screen.screenName, mayNotify: screen.mayNotify,
      updateOpenerUnnamedOnly: screen.updateOpenerUnnamedOnly,
      updateState: (notVerifiable ? 'NOT_VERIFIABLE' : update !== null
        ? create !== null && updateAwaitsNotifyCheckOf(create, update) ? 'MAY_NOTIFY'
          // DEF-356: 登録のチェックは残っているのに更新を試さないときは、理由を出す。
          : createStanding === 'INVALID' || updateStanding === 'VALID' ? null : updateStanding === 'NOT_SEEN' ? 'NOT_SEEN' : 'RECHECK_NEEDED'
        : screen.updatePossible ? null : screen.updateFound ? 'NOT_DECIDABLE' : 'NEXT_INSPECTION') as WriteScreenUpdateState | null,
      createNotSeen: createStanding === 'NOT_SEEN',
      state: facts.state,
      notCheckableReason: facts.notCheckableReason,
      notCheckableKind: facts.notCheckableReason === null ? null
        // OP-G（E2）: 確かめの指定がそろわない行は、答え合わせの理由の 1 行。
        : facts.notCheckableReason === VERIFICATION_SPEC_MISSING_ROW_REASON ? 'ANSWER_CHECK' : writeScreenNotCheckableKindOf(facts.notCheckableReason),
      lastResult,
    };
  };
  const entries = await Promise.all(rows.map(async (facts) => ({
    row: await rowOf(facts),
    facts,
    createScenarioId: facts.screen.scenarioId,
    updateScenarioId: facts.update?.scenarioId ?? null,
    updateStanding: facts.updateStanding,
    sendShape: { screen: facts.screen.pagePath, sendShape: facts.screen.sendShapeDigest },
  })));
  return { entries, external };
};

/**
 * 一覧の値を求める（書き込みを試せないサイト・操作さがしがないサイトは null）。WDEDUP: 同じ画面の同じ送信の形の行は、一覧の順で最初の行にまとめて数を添える
 * （見せ方だけ。まとめる前の行と手順 `writeScreenListingOf` は、まとめて実行の始めの片付けがそのまま使う）。`writeScreensFn` の中身（入力の確かめの後）。
 */
export const writeScreensOf = createServerOnlyFn(async (profileId: string): Promise<WriteScreensView | null> => {
  const listing = await writeScreenListingOf(profileId);
  return listing === null ? null : {
    profileId,
    // 代表は、チェック済みの行を優先する（隠れた側にチェック済みの行が残らないように。承認と書き込みの振る舞いは変えない）。
    rows: writeScreenSameSendRowsOf(listing.entries, ({ row, sendShape }) => ({ ...sendShape, checked: row.state === 'CHECKED' }))
      .map(({ item, count, checkedCount }) => ({ ...item.row, sameSendCount: count, sameSendCheckedCount: checkedCount })),
  };
});

/** 書き込みのモードへ切り替える（まだなら。隔離の参照は内部の固定の値。D6）。切り替えられなければ偽。 */
const ensureWriteMode = async (profileId: string): Promise<boolean> => {
  const stored = getProfile(localUiStore(), profileId);
  if (stored === null) {
    return false;
  }
  if (stored.profile.mode === WRITE_AUDIT_MODE) {
    return true;
  }
  const { targetConfigPath } = stored.profile;
  const { context } = await loadTargetContext(targetConfigPath);
  const switched = switchToWriteMode(localUiWriteModeSwitchDependencies(), { profileId, expectedRevision: stored.profile.revision }, {
    resolveContext: (path) => (path === targetConfigPath ? context : undefined),
  });
  return switched.ok;
};

/** 画面の登録と更新を承認する（承認が今も有効なものは、そのまま）。OP-2 の修正の 3 回目: 中身は共有の部品（`approveForCheck`。ジョブの管理と同じ 1 か所）。 */
const approveScreen = async (profileId: string, scenarioIds: readonly string[]): Promise<WriteScreenCheckResultView> => {
  const stored = getProfile(localUiStore(), profileId);
  const external = stored === null ? null : await approvalExternalFactsOf(stored);
  if (external === null) {
    return { ok: false, reason: 'FACTS_UNAVAILABLE' };
  }
  return approveForCheck(localUiStore(), scenarioIds, external, nowCompactTimestamp);
};

/**
 * 登録の手順と、その台帳に結ぶ承認済みの更新の手順の、すべての承認を取り消す（OP-T fix round 2 の I-2。承認していないものは、そのまま。取り消しの部品は
 * 作り直しと同じ `revokeApprovalOf`）。すべて取り消せたか（取り消しの口が拒んだものがあれば偽）を返す。
 */
const revokeCreateAndUpdates = (scenarios: readonly ScenarioView[], create: ScenarioView): boolean =>
  [create, ...boundUpdatesOf(scenarios, create.scenarioId)]
    .map((scenario) => revokeApprovalOf(scenario, 'write screen uncheck time') !== null)
    .every((revoked) => revoked);

/** 画面の登録と、その台帳の更新の承認を取り消す（承認していないものは、そのまま）。 */
const revokeScreen = (profileId: string, rowKey: string): WriteScreenCheckResultView => {
  const scenarios = listScenarios(localUiStore(), profileId);
  // DEF-358: 行の鍵は、候補の識別と型の組（同じボタンの別の型の手順は取り消さない）。
  const creates = scenarios.filter(({ current }) => current.kind === CREATE_SCENARIO_KIND
    && writeScreenRowKeyOf(current.candidate.identityDigest, current.api?.shapeDigest ?? null) === rowKey);
  for (const create of creates) {
    revokeCreateAndUpdates(scenarios, create);
  }
  // REV-WRITE1 の M-2: 鍵に当たる手順がない（古い画面の鍵など）ときは、外したことにしない。
  return creates.length === 0 ? { ok: false, reason: 'SCREEN_NOT_FOUND' } : { ok: true };
};

/** OP-T: まとめて実行の始めの作り直しが、誤りで止まったときにログに残す理由のコード（値・URL は残さない）。 */
const CHAIN_START_REDRAFT_FAILED_CODE = 'CHECKED_SCREEN_REDRAFT_FAILED';
/** OP-T fix round 1: 一覧にチェックとして出ない承認済みの手順の承認を取り消したときに、ログに残す理由のコード。 */
const UNLISTED_APPROVAL_REVOKED_CODE = 'UNLISTED_APPROVAL_REVOKED';
/** OP-T fix round 2（I-1・Minor 2）: 取り消しの守りを終えられなかった（開始を拒む）ときに、ログに残す理由のコード。 */
const UNLISTED_APPROVAL_GUARD_FAILED_CODE = 'UNLISTED_APPROVAL_GUARD_FAILED';
/** OP-T fix round 2（Minor 6）: 作り直しの後に承認し直せず、その画面の承認を取り消したときに、ログに残す理由のコード。 */
const CHECKED_SCREEN_REAPPROVAL_FAILED_CODE = 'CHECKED_SCREEN_REAPPROVAL_FAILED';

/** 理由のコードだけをログに残す（値・URL は残さない）。 */
const logReasonCode = (code: string): void => {
  console.error(LOCAL_UI_JOB_CONSOLE_TEXT.backgroundError, code);
};

/**
 * DEF-199: 意図した取り消し（一覧でチェックしていない画面の承認）を、誤りでない知らせとして残す（誤りの文と標準エラーは使わない）。理由のコードだけを添える
 * （値・URL は残さない）。
 */
const logUncheckedApprovalRevoked = (): void => {
  console.info(LOCAL_UI_JOB_CONSOLE_TEXT.uncheckedApprovalRevoked, UNLISTED_APPROVAL_REVOKED_CODE);
};

/** OP-T fix round 2（Minor 6）: 承認し直せなかった画面の、登録と台帳に結ぶ更新の承認を取り消す（理由のコードを残す）。 */
const revokeAfterReapprovalFailed = (profileId: string, createScenarioId: string): void => {
  const scenarios = listScenarios(localUiStore(), profileId);
  const create = scenarios.find(({ scenarioId }) => scenarioId === createScenarioId);
  if (create !== undefined) {
    revokeCreateAndUpdates(scenarios, create);
  }
  logReasonCode(CHECKED_SCREEN_REAPPROVAL_FAILED_CODE);
};

/**
 * OP-T（DEF-184）: チェックした画面 1 つの作り直しを確かめる（作り直しの口は OP-S の 1 か所 `redraftScreenOnChainStart`。チェックの保存と同じ部品）。
 * 1. 今の版と同じ: 何もしない。
 * 2. 照合の READ だけが違う: 新しい版を承認する（チェックの承認の範囲。承認の口は `approveForCheck`。行が対象にしていた承認済みの更新も、その範囲で承認し直す）。
 * 3. 送る中身が違う: 自動で承認しない。画面の承認を取り消す（新しい版は承認していない版のまま。行は「もう一度チェックが要る」）。
 * 4. 作り直せない: 今の版のまま（作り直しの途中で取り消した承認は、チェックの保存と同じ口で今の版に戻す）。
 * 2・4 で承認し直せなかったら、その画面の登録と更新の承認を取り消す（Minor 6）。取り消しを終えられなかったものは、続く `revokeUnlistedApprovals` が扱う。
 * 管理データを変えたかもしれないか（1 だけが偽）を返す（REV-WRITE1 の I-3: 真なら、呼ぶ側が使い回す事実を読み直す）。
 */
const redraftCheckedScreen = async (profileId: string, entry: WriteScreenEntry, createScenarioId: string, facts: ChainStartFacts | null): Promise<boolean> => {
  const before = readScenario(localUiStore(), createScenarioId);
  if (before === null) {
    return false;
  }
  const update = entry.updateScenarioId === null ? null : readScenario(localUiStore(), entry.updateScenarioId);
  const outcome = redraftScreenOnChainStart(facts, entry.row.rowKey);
  switch (outcome) {
    case 'SAME':
      return false;
    case 'READ_CHANGED': {
      // DEF-356: 始める前に無効だった更新は、ここで承認し直さない（承認できずに登録の承認まで戻さない）。
      const withUpdate = update !== null && entry.updateStanding === 'VALID' && readUpdateVerificationRejection(localUiStore(), update.scenarioId) === null;
      const approved = await approveScreen(profileId, [before.scenarioId, ...(withUpdate ? [update.scenarioId] : [])]);
      if (!approved.ok) {
        revokeAfterReapprovalFailed(profileId, before.scenarioId);
      }
      return true;
    }
    case 'SENT_CHANGED': {
      const after = readScenario(localUiStore(), before.scenarioId);
      revokeCreateAndUpdates(listScenarios(localUiStore(), profileId), after ?? before);
      return true;
    }
    case 'NOT_REDRAFTED': {
      const after = readScenario(localUiStore(), before.scenarioId);
      if (after !== null && after.revision === before.revision && after.state !== 'APPROVED' && !(await approveScreen(profileId, [before.scenarioId])).ok) {
        revokeAfterReapprovalFailed(profileId, before.scenarioId);
      }
      return true;
    }
  }
};

/**
 * DEF-351（設計書 `2026-11-30-beaksight-selected-write-guarantee-design.md` の束 1）: チェックした画面の、承認済みだが確かめられない更新（前に照合のないまま承認した
 * もの。許可は毎回拒まれ、一度も送っていない）を作り直し、チェックの範囲で承認する（点検の中で見つかった更新と同じ口 `approveUpdateForChain`。知らせの確かめを含む）。
 * 作り直せない・承認できないときは、その更新の承認だけを取り消す（登録は続ける。行に更新は試さないことが出る）。
 */
const redraftUnverifiableUpdate = async (
  profileId: string,
  entry: WriteScreenEntry,
  createScenarioId: string,
  toRedraft: ReadonlySet<string>,
): Promise<boolean> => {
  // DEF-356: 最後の操作さがしで確かめられなかった更新は、今は作り直せないので、取り消さずに残す（確かめられた点検の始めに作り直す）。
  // REV-WRITE1 の I-1: 照合が編集の画面のまま古くなった更新も作り直す（`toRedraft` は `updatesToRedraftOf`）。
  if (entry.updateScenarioId === null || entry.updateStanding === 'NOT_SEEN' || !toRedraft.has(entry.updateScenarioId)) {
    return false;
  }
  const update = readScenario(localUiStore(), entry.updateScenarioId);
  const stored = getProfile(localUiStore(), profileId);
  const external = stored === null ? null : await approvalExternalFactsOf(stored);
  if (update === null || update.state !== 'APPROVED' || external === null) {
    return false;
  }
  const redrafted = await draftUpdateOnChainStart(profileId, createScenarioId);
  if (redrafted !== null && approveUpdateForChain(localUiStore(), createScenarioId, redrafted, external, nowCompactTimestamp).ok && redrafted === update.scenarioId) {
    return true;
  }
  const after = readScenario(localUiStore(), update.scenarioId);
  if (after !== null) {
    revokeApprovalOf(after, 'unverifiable update revoke time');
  }
  return true;
};

/**
 * OP-T fix round 1・2: 一覧にチェックとして出ない承認済みの手順の承認を取り消す（一覧でチェックした行が持つ承認 `checkedApprovalsOf` の外のもの）。
 * Q19b（D-02）: 「一覧でチェックした画面だけに書き込む」守りは、ジョブの管理が書き込みの段の対象を決めるときに、同じ `checkedApprovalsOf` で行う（どの開始の
 * 口も通る）。ここは、管理データの承認を一覧の見え方にそろえる片付けだけ（判定は持たない）。
 * - 登録: どの `CHECKED` の行にも結び付かないもの（送る中身の形が変わって別の画面の扱いになった古い手順・手で作った手順など）。
 * - 更新（I-2）: `CHECKED` の行が対象にする更新でないもの（同じ登録に結ぶ、ほかの承認済みの更新も含む）。
 *   DEF-356: 行が対象にする更新でも、中身が変わったなどで無効なものは取り消す（登録は残す）。最後の操作さがしで確かめられなかっただけのものは残す。
 * 取り消したら、理由のコードだけをログに残す。すべて取り消せたかを返す（取り消しの口が拒んだら偽）。行は今の決まりのとおりに出る（`CHECKABLE` か
 * `RECHECK_NEEDED`）。
 */
const revokeUnlistedApprovals = (profileId: string, entries: readonly WriteScreenEntry[]): boolean => {
  const checked = checkedApprovalsOf(entries.map(({ facts }) => facts));
  let allRevoked = true;
  for (const scenario of listScenarios(localUiStore(), profileId)) {
    const { kind } = scenario.current;
    const unlisted = kind === CREATE_SCENARIO_KIND
      ? !checked.createScenarioIds.has(scenario.scenarioId)
      : kind === UPDATE_SCENARIO_KIND && !checked.updateScenarioIds.has(scenario.scenarioId);
    if (scenario.state !== 'APPROVED' || !unlisted) {
      continue;
    }
    if (revokeApprovalOf(scenario, 'unlisted approval revoke time') === null) {
      allRevoked = false;
      continue;
    }
    logUncheckedApprovalRevoked();
  }
  return allRevoked;
};

/** 承認の判定の事実を読めた一覧の行（読めなければ null。一覧を出さないサイトは、行のない一覧）。 */
const entriesWithFactsOf = async (profileId: string): Promise<readonly WriteScreenEntry[] | null> => {
  const listing = await writeScreenListingOf(profileId);
  if (listing === null) {
    return [];
  }
  return listing.external === null ? null : listing.entries;
};

/** 作り直しと取り消しの片付けの中身（片付けを終えたか）。 */
const guardCheckedScreens = async (profileId: string): Promise<boolean> => {
  const stored = getProfile(localUiStore(), profileId);
  // 書き込みの段がない（書き込みのモードでない・使えるサイトでない）か、承認済みの手順がなければ、守るものはない（開始の判断はジョブの管理に任せる）。
  if (stored === null || stored.status !== ACTIVE_PROFILE_STATUS || stored.profile.mode !== WRITE_AUDIT_MODE
    || !listScenarios(localUiStore(), profileId).some(({ state }) => state === 'APPROVED')) {
    return true;
  }
  // Minor 2: 承認の判定の事実を読めないときは、作り直しも取り消しもしない（チェックを消さない）。開始を拒む。
  if (await approvalExternalFactsOf(stored) === null) {
    return false;
  }
  const entries = await entriesWithFactsOf(profileId);
  if (entries === null) {
    return false;
  }
  // REV-WRITE1 の I-3: 作り直しに使う事実は、画面ごとに読み直さない（手順を変えたかもしれないときだけ読み直す）。
  const readFacts = async () => ({ facts: await chainStartFactsOf(profileId), toRedraft: updatesToRedraftOf(localUiStore(), profileId) });
  let shared: Awaited<ReturnType<typeof readFacts>> | null = null;
  for (const entry of entries) {
    if (entry.row.state !== 'CHECKED' || entry.createScenarioId === null) {
      continue;
    }
    try {
      shared ??= await readFacts();
      if (await redraftCheckedScreen(profileId, entry, entry.createScenarioId, shared.facts)) {
        shared = await readFacts();
      }
      if (await redraftUnverifiableUpdate(profileId, entry, entry.createScenarioId, shared.toRedraft)) {
        shared = null;
      }
    } catch {
      // 作り直しの誤りは、その画面を今の版のままにして進む（続く取り消しが、一覧に出ない承認を扱う）。
      shared = null;
      logReasonCode(CHAIN_START_REDRAFT_FAILED_CODE);
    }
  }
  const after = await entriesWithFactsOf(profileId);
  return after !== null && revokeUnlistedApprovals(profileId, after);
};

/**
 * OP-T（DEF-184）: まとめて実行を始める前に、そのサイトの一覧でチェックした画面（`CHECKED`）の手順の作り直しを確かめる（一覧を開く GET では行わない。GET で
 * 承認を変えないため）。チェックの保存（`saveWriteScreenCheckFn`）の振る舞いは変えない。作り直しの誤りで始める処理を止めない（その画面は今の版のまま。理由の
 * コードだけをログに残す）。OP-T fix round 1: その後に、一覧にチェックとして出ない承認済みの手順の承認を取り消す（`revokeUnlistedApprovals`）。
 * OP-T fix round 2（I-1・Minor 2）: 取り消しを終えられなかったとき（承認の判定の事実を読めない、一覧の読み出しや取り消しの誤り、取り消しの口が拒んだ）は、
 * 偽を返す（呼ぶ側が開始を拒む。fail-closed）。理由のコードだけをログに残す。Q19b（D-02）: 書き込みの段の対象の守りはジョブの管理にある（ここは片付け）。
 * 開始を拒むのは、今までの画面の振る舞い（一覧の見え方と管理データの承認がそろわないまま始めない）を変えないため。
 */
export const redraftCheckedScreensOnChainStart = createServerOnlyFn(async (profileId: string): Promise<boolean> => {
  try {
    if (await guardCheckedScreens(profileId)) {
      return true;
    }
  } catch {
    // 下で、守りを終えられなかった理由のコードを残す。
  }
  logReasonCode(UNLISTED_APPROVAL_GUARD_FAILED_CODE);
  return false;
});

/** 一覧の値（読むだけ）。出さないサイトは null。 */
export const writeScreensFn = createServerFn({ method: 'GET' })
  .validator(requestOf<ProfileKeyRequest>('ui-profile-key'))
  .handler(({ data }): Promise<WriteScreensView | null> => writeScreensOf(data.profileId));

/** チェックの保存。入れたら、切り替え・下書き・承認を 1 回で。外したら、承認の取り消し。`saveWriteScreenCheckFn` の中身（入力の確かめの後）。 */
export const saveWriteScreenCheck = createServerOnlyFn(async (data: WriteScreenCheckRequest): Promise<WriteScreenCheckResultView> => {
  if (getProfile(localUiStore(), data.profileId) === null) {
    return { ok: false, reason: 'PROFILE_NOT_FOUND' };
  }
  if (!data.checked) {
    return revokeScreen(data.profileId, data.rowKey);
  }
  if (!await ensureWriteMode(data.profileId)) {
    return { ok: false, reason: 'MODE_SWITCH_FAILED' };
  }
  // OP-F（M-3）: 行に出していた「知らせを送ることがある」の 1 行（チェックがその確かめを兼ねる）。下書きの前の行の値で決める。OP-REV2 の m-1: 画面が描いたときの値
  // （要求の `mayNotifyShown`）がサーバの今の値と違えば（古い画面から保存した）、利用者が見ていない 1 行を根拠にしないので、更新は承認しない。
  const serverLine = (await scenarioAutoDraftScreensOf(data.profileId))?.find(({ rowKey }) => rowKey === data.rowKey)?.mayNotify ?? false;
  const sameLine = (data.mayNotifyShown ?? false) === serverLine;
  const drafted = await draftScreenForCheck(data.profileId, data.rowKey);
  if (!drafted.ok || drafted.createScenarioId === null) {
    return { ok: false, reason: 'SCREEN_NOT_DRAFTABLE' };
  }
  // OP-G（E2）: 確かめの指定がそろわない画面は、承認しない（送らない画面をチェックした形にしない）。
  const created = readScenario(localUiStore(), drafted.createScenarioId);
  if (created === null || verificationMissingOf(created)) {
    return { ok: false, reason: 'SCREEN_NOT_DRAFTABLE' };
  }
  const update = drafted.updateScenarioId === null ? null : readScenario(localUiStore(), drafted.updateScenarioId);
  // 更新の画面の知らせを、行の 1 行が示していなければ、登録だけを承認する（行に「もう一度チェックすると、更新も試します」の 1 行が出る）。
  // DEF-351: 確かめられない更新は承認しない（登録だけを承認し、行に更新は試さないことを出す）。
  const withUpdate = update !== null && sameLine && updateNotifyConfirmedByCheckOf(serverLine, update.evidence)
    && readUpdateVerificationRejection(localUiStore(), update.scenarioId) === null;
  return approveScreen(data.profileId, [drafted.createScenarioId, ...(withUpdate && drafted.updateScenarioId !== null ? [drafted.updateScenarioId] : [])]);
});

/** チェックの保存（POST だけ）。 */
export const saveWriteScreenCheckFn = createServerFn({ method: 'POST' })
  .validator(requestOf<WriteScreenCheckRequest>('ui-write-screen-check'))
  .handler(({ data }): Promise<WriteScreenCheckResultView> => saveWriteScreenCheck(data));
