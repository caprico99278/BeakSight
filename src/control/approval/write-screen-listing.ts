// Q19b（D-02）: 「登録・更新を試せる画面」の一覧の行のもとと、行のチェックの状態と、一覧でチェックした行が持つ承認を求める唯一の置き場所。画面のサーバの一覧と
// まとめて実行の始めの片付け（承認の取り消し）と、ジョブの管理の書き込みの段の対象が、同じ判定を使う。設計書 `2026-10-27-beaksight-one-pass-flow-design.md`
// 4.1.1 の D7'、`2026-11-30-beaksight-selected-write-guarantee-design.md`。
// - 行のもと（`writeScreenBasesOf`）: 最後の操作さがしの登録の画面ごとに 1 つ（API の形とフォームの形）と、最後の操作さがしの登録の画面にない承認した登録の手順。
// - 行の状態（`writeScreenRowsOf`）: チェックした（`CHECKED`）・チェックできる・もう一度チェックが要る・チェックできない。チェックした＝その画面の登録の手順を
//   承認していて、承認が今も有効（最後の操作さがしで確かめられなかっただけのものを含む。DEF-357）。
// - 一覧でチェックした行が持つ承認（`checkedApprovalsOf`）: `CHECKED` の行の登録と、行が対象にする更新（承認が無効でないもの）。ほかの承認は、一覧で
//   チェックとして出ない（OP-T・DEF-184）。ジョブの管理は、この外の承認を書き込みの段の対象にしない。
// ファイル・画面に依らない（読むのは管理データだけ。発見の文書と承認の判定の事実は、呼ぶ側が読んで渡す）。
import type { ScenarioDraftRejectionReason } from '../../core/scenario-draft-rejection-reasons.js';
import type { DiscoveryCandidate } from '../../discovery/candidate-contracts.js';
import { discoveryPageScreenNameOf, type DiscoveryDocument } from '../../discovery/discovery-result.js';
import { mergedDiscoveryCandidatesOf } from '../discovery-candidate-lookup.js';
import { isProfileOperationAllowed } from '../execution-policy.js';
import type { ControlDatabase } from '../store/control-database.js';
import { ACTIVE_PROFILE_STATUS } from '../store/profile-records.js';
import type { StoredProfile } from '../store/profile-store.js';
import { apiAutoDraftPlanOf, isSameTableApiUpdateOf, type AutoDraftCreatePlan } from './api-scenario-autodraft.js';
import { isUnnamedOpenerUpdateOf } from './api-scenario-draft.js';
import { isApprovalOnlyNotSeen } from './approval-validity.js';
import { writeScreenMayNotifyOf, writeScreenRowKeyOf } from './autodraft-shared.js';
import { formAutoDraftPlanOf, formRecordIdFromUpdateOf, type FormAutoDraftCreatePlan } from './form-scenario-autodraft.js';
import { CREATE_SCENARIO_KIND, DRAFT_SCENARIO_STATE, UPDATE_SCENARIO_KIND, WRITE_AUDIT_MODE, updateLedgerScenarioIdOf } from './scenario-contracts.js';
import type { ApprovalExternalFacts, ScenarioView } from './scenario-facts.js';
import { missingVerificationItemsOf } from './scenario-policy.js';
import {
  listScenarios,
  readScenarioDraftContext,
  readUpdateVerificationRejections,
  scenarioApprovalStatusReader,
  type ScenarioApprovalStatus,
} from './scenario-store.js';
import { autoDraftScenarioFactsOf, humanRulesAttachedOf, updateForCreateStateReader, type AutoDraftClock } from './update-autodraft.js';

/** 行のチェックの状態（閉じた一覧。文言はカタログ `LOCAL_UI_WRITE_SCREENS_TEXT.states`）。 */
export const WRITE_SCREEN_ROW_STATES = Object.freeze(['CHECKED', 'CHECKABLE', 'RECHECK_NEEDED', 'NOT_CHECKABLE'] as const);
export type WriteScreenRowState = (typeof WRITE_SCREEN_ROW_STATES)[number];

/**
 * 一覧の行のもと（最後の操作さがしの登録の画面ごと。API の形とフォームの形）。書き込みのモードに切り替える前のサイトでも出す（切り替えはチェックの保存が行う）。
 * - `scenarioId`: その画面の登録のシナリオ（既にあれば）。
 * - `notCheckableReason`: チェックできない理由（今の下書きの理由の鍵。秘密に見える欄・古い操作さがしなど）。
 * - `updatePossible`: 同じ表の更新の画面が操作さがしにある（なければ、チェックしても登録だけ。更新の画面は登録の後の点検で見つかることがある）。
 * - `screenName`（OP-2 の修正の 1 回目、判断 2）: 操作さがしで記録した、その画面の見出し → 題（なければ null。行の名前に使う）。
 * - `mayNotify`（判断 1）: 送る欄にメール・電話の欄がある（行に「メールなどを送ることがある」の 1 行を出す）。OP-F（M-3）: 登録の画面か、分かっている更新の画面
 *   （候補が分かっているときだけ）のどちらかが当たれば真。
 * - `updateFound`（OP-2 の修正の 2 回目、R1）: 同じ表の更新の画面（候補）が操作さがしにある（下書きを作れるかによらない。`updatePossible` が偽で、これが真なら、
 *   更新する欄を決められない）。
 * - `updateOpenerUnnamedOnly`（LU-13 fix round 1。設計書 `2026-11-02-beaksight-list-row-update-design.md` 4.0 の D3、5.6）: 同じ表の更新の候補があり、どれも
 *   名前のない開き手（アイコンだけ）から開くもの（判定の 1 か所 `isUnnamedOpenerUpdateOf`）。名前のない開き手の更新は扱わない（チェックしても更新の手順は
 *   承認されない）ので、そのときは `updatePossible` を偽にする（行の更新の 1 行は `NOT_DECIDABLE` で、文は「この画面の更新は自動で扱えません。」）。
 */
export interface WriteScreenBasis {
  /** DEF-358: 行の鍵（候補の識別と型の組。`writeScreenRowKeyOf`）。 */
  readonly rowKey: string;
  readonly pagePath: string;
  readonly screenName: string | null;
  readonly mayNotify: boolean;
  readonly scenarioId: string | null;
  readonly notCheckableReason: ScenarioDraftRejectionReason | null;
  readonly updatePossible: boolean;
  readonly updateFound: boolean;
  readonly updateOpenerUnnamedOnly: boolean;
  /**
   * OP-T fix round 2（I-2）: 最後の操作さがしで既にある更新の手順（同じ形の計画の `EXISTING`。計画の順）。行が対象にする更新は、このうち登録の台帳に結ぶ最初の
   * もの（チェックの保存の `draftUpdateForCreate` が既にある更新を選ぶ順と同じ）。
   */
  readonly existingUpdateScenarioIds: readonly string[];
  /** WDEDUP: 送信の形（API の形の登録は probe の型の digest、フォームの形は null）。一覧の見せ方のまとめだけに使う。 */
  readonly sendShapeDigest: string | null;
  /** DEF-351: この画面の登録に結ぶ更新は、確かめる方法がないので試さないか（登録の手順がなければ偽。計画を立て直すので、要る行だけで呼ぶ）。 */
  readonly updateNotVerifiable: () => boolean;
  /**
   * DEF-357: 最後の操作さがしの登録の画面か。偽は、承認した登録の手順はあるが、最後の操作さがしの登録の画面にないもの（押せなかった・読まなかった・形が変わった）。
   * 行にするかは、承認の判定を持つ `writeScreenRowsOf` が決める。
   */
  readonly listed: boolean;
}

/** 行のもとを求める入力（プロファイル、最後の操作さがしの文書。時計は更新の計画の部品に渡す）。 */
export interface WriteScreenBasesInput {
  readonly database: ControlDatabase;
  readonly stored: StoredProfile;
  readonly latest: DiscoveryDocument | null;
  readonly clock: AutoDraftClock;
}

/** DEF-357: 最後の操作さがしの登録の画面にない、承認した登録の手順（行の値は、手順の根拠の候補から作る）。 */
const unlistedApprovedScreensOf = (
  database: ControlDatabase,
  profileId: string,
  latest: DiscoveryDocument,
  listedScenarioIds: ReadonlySet<string | null>,
): readonly WriteScreenBasis[] =>
  listScenarios(database, profileId)
    .filter(({ scenarioId, current, state }) => current.kind === CREATE_SCENARIO_KIND && state === 'APPROVED' && !listedScenarioIds.has(scenarioId))
    .map(({ scenarioId, current, evidence }) => ({
      rowKey: writeScreenRowKeyOf(current.candidate.identityDigest, current.api?.shapeDigest ?? null),
      pagePath: evidence.page.path,
      screenName: discoveryPageScreenNameOf(latest, evidence.page.path),
      mayNotify: writeScreenMayNotifyOf(evidence, []),
      scenarioId,
      notCheckableReason: null,
      updatePossible: false,
      updateFound: false,
      updateOpenerUnnamedOnly: false,
      existingUpdateScenarioIds: [],
      sendShapeDigest: current.api?.shapeDigest ?? null,
      updateNotVerifiable: () => false,
      listed: false,
    }));

/** 一覧の行のもと（書き込みを試せないサイト・操作さがしがないサイトは null）。 */
export const writeScreenBasesOf = ({ database, stored, latest, clock }: WriteScreenBasesInput): readonly WriteScreenBasis[] | null => {
  const { profileId } = stored.profile;
  if (stored.status !== ACTIVE_PROFILE_STATUS || !isProfileOperationAllowed('SCENARIO', WRITE_AUDIT_MODE, stored.profile.auth)) {
    return null;
  }
  const context = latest === null ? null : readScenarioDraftContext(database, profileId, latest.jobId, null);
  if (latest === null || context === null) {
    return null;
  }
  const planInput = { profileId, candidates: mergedDiscoveryCandidatesOf(latest), context, scenarios: autoDraftScenarioFactsOf(database, profileId) };
  const plan = apiAutoDraftPlanOf(planInput);
  const formPlan = formAutoDraftPlanOf(planInput);
  const formUpdates = formPlan.updates.filter(({ status }) => status === 'NEW' || status === 'EXISTING').map(({ row }) => row.candidate);
  const formUpdateCandidates = formPlan.updates.map(({ row }) => row.candidate);
  const existingIdsOf = (updates: readonly { readonly status: string; readonly scenarioId?: string }[]): readonly string[] =>
    updates.flatMap((update) => (update.status === 'EXISTING' && update.scenarioId !== undefined ? [update.scenarioId] : []));
  // REV-WRITE1 の I-3: 管理データの写しは、要る行があるときに 1 回だけ読む。
  let updateStates: ReturnType<typeof updateForCreateStateReader> | null = null;
  const updateStateOf = (createScenarioId: string) => {
    updateStates ??= updateForCreateStateReader({ database, profileId, discovery: latest, clock });
    return updateStates(createScenarioId);
  };
  const formExistingUpdateIds = existingIdsOf(formPlan.updates);
  const screenOf = (
    item: AutoDraftCreatePlan | FormAutoDraftCreatePlan,
    updatePossible: boolean,
    updateFound: boolean,
    updateCandidates: readonly DiscoveryCandidate[],
    existingUpdateScenarioIds: readonly string[],
  ): WriteScreenBasis => {
    const updateOpenerUnnamedOnly = updateCandidates.length > 0 && updateCandidates.every(isUnnamedOpenerUpdateOf);
    const sendShapeDigest = 'shapeDigest' in item.row ? item.row.shapeDigest : null;
    return {
      rowKey: writeScreenRowKeyOf(item.row.candidate.identityDigest, sendShapeDigest),
      pagePath: item.row.candidate.page.path,
      screenName: discoveryPageScreenNameOf(latest, item.row.candidate.page.path),
      // OP-F（M-3）: 登録の画面か、分かっている更新の画面のどちらかが当たれば出す（判定は 1 か所 `writeScreenMayNotifyOf`）。
      mayNotify: writeScreenMayNotifyOf(item.row.candidate, updateCandidates),
      scenarioId: item.status === 'EXISTING' ? item.scenarioId : null,
      notCheckableReason: item.status === 'REJECTED' ? item.reason : null,
      updatePossible: updatePossible && !updateOpenerUnnamedOnly,
      updateFound: updatePossible || updateFound,
      updateOpenerUnnamedOnly,
      existingUpdateScenarioIds,
      sendShapeDigest,
      // REV-WRITE1 の I-2: 同じ表の更新があるのに、台帳に結べない・保存で拒まれるときも、試さない（`NONE` も、更新の候補があれば出す）。
      updateNotVerifiable: () => {
        const updateState = item.status === 'EXISTING' ? updateStateOf(item.scenarioId) : 'READY';
        return updatePossible ? updateState !== 'READY' : updateState === 'NOT_VERIFIABLE';
      },
      listed: true,
    };
  };
  const listed = [
    ...plan.creates.map((item) => {
      // DEF-355: 行の更新の有無・知らせ・名前のない開き手は、同じ表の更新だけで決める。
      const updates = plan.updates.filter(({ row }) => isSameTableApiUpdateOf(item.row.candidate, row.candidate, context));
      return screenOf(
        item, updates.some(({ status }) => status === 'NEW' || status === 'EXISTING'), updates.length > 0, updates.map(({ row }) => row.candidate), existingIdsOf(updates),
      );
    }),
    ...formPlan.creates.map((item) => screenOf(
      // OP-G（E1）: 同じ表の更新の候補かは、更新の候補から推した型だけで決める（データのないときの推しは、更新があることにしない）。
      item, formRecordIdFromUpdateOf(item.row.candidate, formUpdates) !== null, formRecordIdFromUpdateOf(item.row.candidate, formUpdateCandidates) !== null,
      formUpdateCandidates.filter((candidate) => formRecordIdFromUpdateOf(item.row.candidate, [candidate]) !== null), formExistingUpdateIds,
    )),
  ];
  return [...listed, ...unlistedApprovedScreensOf(database, profileId, latest, new Set(listed.map(({ scenarioId }) => scenarioId)))];
};

/** 手順の承認の今の様子（`NOT_SEEN`: 最後の操作さがしで確かめられなかったことだけで無効。`INVALID`: 承認していない・読めない・そのほかの理由で無効）。 */
export type ApprovalStanding = 'VALID' | 'NOT_SEEN' | 'INVALID';

/** OP-G（E2）: 確かめの指定がそろわない行の理由の鍵（許可の発行が拒む理由と同じ名前）。 */
export const VERIFICATION_SPEC_MISSING_ROW_REASON = 'VERIFICATION_SPEC_MISSING' as const;

/** OP-G（E2）: 登録の手順の確かめの指定（番号の取り方・答え合わせ）がそろわないか（判定は許可の発行と同じ `missingVerificationItemsOf`）。 */
export const verificationMissingOf = (scenario: ScenarioView): boolean => missingVerificationItemsOf(scenario.current.verification, scenario.current).length > 0;

/**
 * 承認の今の様子。SPEC-4: 外した規則の画面で人が保存した規則を付けた手順は無効（その規則は使わない。行は「もう一度チェックが要る」になり、まとめて実行の始めに
 * 承認を取り消す。チェックし直すと、推した規則に替えて承認する `approveForCheck`）。
 */
const approvalStandingOf = (database: ControlDatabase, status: ScenarioApprovalStatus | null): ApprovalStanding => {
  if (status === null || status.scenario.state !== 'APPROVED' || humanRulesAttachedOf(database, status.scenario)) {
    return 'INVALID';
  }
  return status.validity.approved ? 'VALID' : isApprovalOnlyNotSeen(status.validity) ? 'NOT_SEEN' : 'INVALID';
};

/** 登録の台帳に結ぶ更新のシナリオ（すべて。一覧の順。チェックを外したときに取り消す更新も、これで決める）。 */
export const boundUpdatesOf = (scenarios: readonly ScenarioView[], createScenarioId: string): readonly ScenarioView[] =>
  scenarios.filter((scenario) => scenario.current.kind === UPDATE_SCENARIO_KIND && updateLedgerScenarioIdOf(scenario.current) === createScenarioId);

/**
 * OP-T fix round 2（I-2）: 行が対象にする更新のシナリオ（1 つ）。最後の操作さがしで既にある更新のうち、台帳に結ぶ最初のもの（チェックの保存が既にある更新を
 * 選ぶ順と同じ）。なければ、台帳に結ぶ承認済みの最初のもの（書き込みの段の対象の選び方 `chainWriteTargetsOf` と同じ）、なければ最初のもの。DEF-351: 確かめ
 * られる更新があれば、その中から選ぶ（確かめられない更新には許可が出ない）。
 */
const rowUpdateOf = (
  scenarios: readonly ScenarioView[],
  rejections: ReadonlyMap<string, unknown>,
  createScenarioId: string,
  existingUpdateScenarioIds: readonly string[],
): ScenarioView | null => {
  const all = boundUpdatesOf(scenarios, createScenarioId);
  const verifiable = all.filter(({ scenarioId }) => !rejections.has(scenarioId));
  const bound = verifiable.length > 0 ? verifiable : all;
  return existingUpdateScenarioIds.map((id) => bound.find(({ scenarioId }) => scenarioId === id)).find((scenario) => scenario !== undefined)
    ?? bound.find(({ state }) => state === 'APPROVED') ?? bound[0] ?? null;
};

/** 一覧の行 1 つの事実（行のもと、その行の登録と更新の手順と承認の様子、チェックの状態）。 */
export interface WriteScreenRowFacts {
  readonly screen: WriteScreenBasis;
  readonly create: ScenarioView | null;
  /** 行が対象にする更新の手順（`rowUpdateOf`。なければ null）。 */
  readonly update: ScenarioView | null;
  readonly createStanding: ApprovalStanding;
  /** DEF-356: 行が対象にする更新の承認の今の様子（更新がなければ `INVALID`）。 */
  readonly updateStanding: ApprovalStanding;
  /** DEF-351: 行が対象にする更新が、許可の確かめで必ず拒まれる（確かめる方法がない）か。 */
  readonly updateRejected: boolean;
  readonly state: WriteScreenRowState;
  /** チェックできない行の理由の鍵（確かめの指定がそろわない `VERIFICATION_SPEC_MISSING_ROW_REASON` か、今の下書きの理由。なければ null）。 */
  readonly notCheckableReason: ScenarioDraftRejectionReason | typeof VERIFICATION_SPEC_MISSING_ROW_REASON | null;
}

/** 行の状態を求める入力（承認の判定の事実が読めなければ null。そのときは、どの承認済みの行も「もう一度チェックが要る」になる）。 */
export interface WriteScreenRowsInput {
  readonly database: ControlDatabase;
  readonly profileId: string;
  readonly screens: readonly WriteScreenBasis[];
  readonly external: ApprovalExternalFacts | null;
  readonly now: Date;
}

/** 行のチェックの状態（行に出す順の決まり）。 */
const rowStateOf = (screen: WriteScreenBasis, create: ScenarioView | null, createStanding: ApprovalStanding): Pick<WriteScreenRowFacts, 'state' | 'notCheckableReason'> => {
  // OP-G（設計書 4.1.4 の E2）: 作ったデータの番号の取り方か答え合わせのしかたを決められなかった画面は、送らない（許可が出ない）ので、チェックできない行にする。
  if (create !== null && verificationMissingOf(create)) {
    return { state: 'NOT_CHECKABLE', notCheckableReason: VERIFICATION_SPEC_MISSING_ROW_REASON };
  }
  if (screen.notCheckableReason !== null) {
    return { state: 'NOT_CHECKABLE', notCheckableReason: screen.notCheckableReason };
  }
  // OP-T（DEF-184）: 承認した後に、承認していない新しい版になった手順（まとめて実行の始めの作り直しで、送る中身が変わった）は、もう一度チェックを求める
  // （自動で承認し直さない。R3 と同じ表示）。
  if (create !== null && create.state === DRAFT_SCENARIO_STATE && create.lastApprovalReceiptId !== null) {
    return { state: 'RECHECK_NEEDED', notCheckableReason: null };
  }
  if (create === null || create.state !== 'APPROVED') {
    return { state: 'CHECKABLE', notCheckableReason: null };
  }
  // R3: 登録の承認が無効になった行は、自動で承認し直さない（チェックを外した形で、もう一度チェックを求める）。DEF-356: 更新だけが無効なら、登録は残す。
  return { state: createStanding === 'INVALID' ? 'RECHECK_NEEDED' : 'CHECKED', notCheckableReason: null };
};

/** 一覧の行の事実（行のもとの順）。 */
export const writeScreenRowsOf = ({ database, profileId, screens, external, now }: WriteScreenRowsInput): readonly WriteScreenRowFacts[] => {
  const scenarios = listScenarios(database, profileId);
  // REV-WRITE1 の I-3: 確かめられない更新と、承認の判定の読み出しを 1 回だけ用意する（承認の様子は、シナリオごとに 1 回だけ求める）。
  const rejections = readUpdateVerificationRejections(database, profileId);
  const statusOf = external === null ? () => null : scenarioApprovalStatusReader(database, profileId, external, now);
  const standings = new Map<string, ApprovalStanding>();
  const standingOf = (scenarioId: string | null): ApprovalStanding => {
    if (scenarioId === null) {
      return 'INVALID';
    }
    const known = standings.get(scenarioId) ?? approvalStandingOf(database, statusOf(scenarioId));
    standings.set(scenarioId, known);
    return known;
  };
  // DEF-357: 最後の操作さがしの登録の画面にない承認した手順は、確かめられなかっただけのときだけ行に残す（形が変わったものなどは、行に出ない）。
  return screens.filter(({ listed, scenarioId }) => listed || standingOf(scenarioId) === 'NOT_SEEN').map((screen) => {
    const create = screen.scenarioId === null ? null : scenarios.find(({ scenarioId }) => scenarioId === screen.scenarioId) ?? null;
    const update = screen.scenarioId === null ? null : rowUpdateOf(scenarios, rejections, screen.scenarioId, screen.existingUpdateScenarioIds);
    const createStanding = standingOf(create?.scenarioId ?? null);
    return {
      screen, create, update, createStanding,
      updateStanding: standingOf(update?.scenarioId ?? null),
      updateRejected: update !== null && rejections.has(update.scenarioId),
      ...rowStateOf(screen, create, createStanding),
    };
  });
};

/** 一覧でチェックした行が持つ承認（登録と更新のシナリオの ID）。 */
export interface CheckedApprovals {
  readonly createScenarioIds: ReadonlySet<string>;
  readonly updateScenarioIds: ReadonlySet<string>;
}

/** 一覧でチェックした行がない（どの承認も、チェックとして出ない）。 */
export const NO_CHECKED_APPROVALS: CheckedApprovals = Object.freeze({ createScenarioIds: new Set<string>(), updateScenarioIds: new Set<string>() });

/**
 * OP-T fix round 1・2（DEF-184）: 一覧でチェックした行（`CHECKED`）が持つ承認。登録は `CHECKED` の行の登録の手順。更新（I-2）は `CHECKED` の行が対象にする
 * 更新（`rowUpdateOf`）のうち、承認が無効でないもの（DEF-356: 最後の操作さがしで確かめられなかっただけのものは含む）。ほかの承認（どの `CHECKED` の行にも
 * 結び付かない登録・同じ登録に結ぶ、ほかの更新）は、一覧でチェックとして出ない。
 */
export const checkedApprovalsOf = (rows: readonly WriteScreenRowFacts[]): CheckedApprovals => {
  const checked = rows.filter(({ state }) => state === 'CHECKED');
  return Object.freeze({
    createScenarioIds: new Set(checked.flatMap(({ create }) => (create === null ? [] : [create.scenarioId]))),
    updateScenarioIds: new Set(checked.flatMap(({ update, updateStanding }) => (update === null || updateStanding === 'INVALID' ? [] : [update.scenarioId]))),
  });
};
