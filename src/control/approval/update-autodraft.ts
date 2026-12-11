// 更新の書き込みの手順の自動の下書きと、チェックの範囲の承認の唯一の置き場所（OP-2 の修正の 3 回目。設計書 `2026-10-27-beaksight-one-pass-flow-design.md`
// 4.1 の D10、4.1.2 の R1・「チェックの保存」）。前は画面のサーバ（`apps/local-ui/src/server/scenario-autodraft-functions.ts`・`write-screen-functions.ts`）に
// あった中身を、データベースを引数に取る関数にして移した（設計者の判断（案 A）。共通化を優先する）。画面のサーバとジョブの管理は、どちらもここを呼ぶだけ。
// - 推した入れる値の決まりを付ける（`attachInferredRules`）: 規則を推し（`inferRuleSetContent`）、今の 2 段の保存の口（`saveRuleSetAndAttach`）で付ける。
// - 更新の行 1 つ（API の形 `apiUpdateAutoDraftOf`、フォームの形 `formUpdateAutoDraftOf`）: 規則 F で変える欄を決めた計画（`NEW`）から、台帳と型を前もって
//   選ぶ値を求め、`save` のとき、台帳がちょうど 1 つに決まり型があれば、更新の下書きを保存する（検証の指定は台帳から写す `updateVerificationCopyOf`）。
// - 登録に結ぶ更新（`draftUpdateForCreate`）: 既にあれば、その更新。なければ、規則 F で作れて台帳がその登録に決まる更新を作る（ほかの登録の台帳に結ぶ更新は
//   作らない）。
// - チェックの範囲の承認（`approveForCheck`）: 承認が今も有効なものはそのまま。ほかは今の承認の口（`approveScenario`。版・digest・今の事実を確かめ直す）で、
//   副作用の確認を兼ねて（`confirmSideEffects: true`）承認する。承認の有効さの判定は変えない。SPEC-4: 外した規則の画面で人が保存した規則は使わず、推した
//   規則に替えてから承認する（`replaceHumanRules`。判定は `humanRulesAttachedOf`）。
// - 承認・実行の許可は、ここでは出さない（許可の発行は、点検の書き込みの段の前にジョブの管理が行う）。サイトには接続しない。
import { randomUUID } from 'node:crypto';
import { API_SCENARIO_TRANSPORT, FORM_SCENARIO_TRANSPORT, type ScenarioTransport } from '../../core/scenario-transport.js';
import type { ScenarioDraftRejectionReason } from '../../core/scenario-draft-rejection-reasons.js';
import { dateOfCompactUtcTimestamp } from '../../core/utc-timestamp.js';
import { mergedDiscoveryCandidatesOf } from '../discovery-candidate-lookup.js';
import type { DiscoveryDocument } from '../../discovery/discovery-result.js';
import { readListPagePathOfEditTemplate } from '../../discovery/read-check-contracts.js';
import type { DiscoveryCandidate } from '../../discovery/candidate-contracts.js';
import { planRuleSet } from '../data-rules/field-evaluation.js';
import { inferRuleSetContent } from '../data-rules/rule-set-inference.js';
import { readVerificationVaryingRejectionOf } from '../data-rules/varying-values.js';
import { ruleSetHasHumanItems, type FieldRuleProblem, type RuleSetRevision } from '../data-rules/rule-contracts.js';
import {
  defaultRuleSetIdOf,
  readLatestRuleSet,
  readRuleSetRevisions,
  saveRuleSetAndAttach,
  type RuleSetStoreRejectionReason,
} from '../data-rules/rule-store.js';
import { listReadChecks } from '../job/read-check-store.js';
import type { ControlDatabase } from '../store/control-database.js';
import {
  apiUpdateAutoDraftInputOf,
  apiUpdateDraftPresetOf,
  apiUpdatePlansForCreateOf,
  autoDraftScenarioIdOf,
  listShownFieldNamesOf,
  listVerifiedUpdateItemsOf,
  type AutoDraftReadCheckFact,
  type AutoDraftScenarioFact,
  type AutoDraftUpdatePlan,
  type AutoDraftUpdateResultStatus,
} from './api-scenario-autodraft.js';
import { DRAFT_PROBE_LEDGER_SCENARIO_ID, apiScenarioFormOf } from './api-scenario-draft.js';
import { updateNotifyConfirmedByCheckOf, writeScreenMayNotifyOf } from './autodraft-shared.js';
import type { DraftValue } from './draft-value-origin.js';
import {
  formListRowUpdateOf,
  formScenarioProbeDraftOf,
  formTextFieldNamesOf,
  formUpdateDraftPresetOf,
  formUpdatePlansForCreateOf,
  type FormAutoDraftUpdatePlan,
} from './form-scenario-autodraft.js';
import {
  UPDATE_SCENARIO_KIND,
  scenarioTransportOf,
  updateLedgerScenarioIdOf,
  type ScenarioContent,
  type ScenarioReadCheckDefinitionFact,
} from './scenario-contracts.js';
import type { ApprovalExternalFacts, ScenarioView } from './scenario-facts.js';
import { validateScenarioDraft, type ScenarioDraftContext } from './scenario-policy.js';
import { updateVerificationCopyOf } from './update-verification-copy.js';
import {
  approveScenario,
  createScenarioUnlessSameCandidate,
  listScenarios,
  readScenario,
  readScenarioApprovalStatus,
  readScenarioDraftContext,
  readScenarioReadCheckFacts,
  readUpdateVerificationRejections,
  revokeScenarioApproval,
  updateScenario,
  type ScenarioStoreRejectionReason,
} from './scenario-store.js';

/** 保存の日時を作る時計（UTC の 14 桁。`label` は誤りの文に使う日時の名前）。 */
export type AutoDraftClock = (label: string) => string;

/** 下書きの入力の事実（データベース、プロファイル、下書きに使う発見の文書、時計）。 */
export interface UpdateAutoDraftFacts {
  readonly database: ControlDatabase;
  readonly profileId: string;
  readonly discovery: DiscoveryDocument | null;
  readonly clock: AutoDraftClock;
}

/** 推した入れる値の決まりの結果の要点（値は持たない）。 */
export interface InferredRulesSummary {
  readonly attached: boolean;
  readonly unresolved: readonly FieldRuleProblem[];
  readonly defaultRangeFieldNames: readonly string[];
}

/** 推した入れる値の決まりを付けた結果。 */
export interface InferredRulesAttachment {
  readonly summary: InferredRulesSummary;
  readonly scenario: ScenarioView | null;
  readonly ruleSet: RuleSetRevision | null;
  readonly rejection: RuleSetStoreRejectionReason | ScenarioStoreRejectionReason | 'AUTO_RULES_NOT_INFERRED' | null;
}

/** 更新の行 1 つの結果（行の表示の値は、画面が足す）。 */
export interface UpdateAutoDraftOutcome {
  readonly status: AutoDraftUpdateResultStatus;
  readonly scenarioId: string | null;
  readonly reason: ScenarioDraftRejectionReason | null;
  readonly changedFieldNames: readonly string[];
  readonly ledgerOptionCount: number;
  readonly presetLedger: DraftValue<string> | null;
  readonly presetTemplate: DraftValue<string> | null;
  /** DEF-351: 照合の指定つきの下書きを作れるか（作れなければ、保存しない）。 */
  readonly verifiable: boolean;
}

/** プロファイルのシナリオの事実（自動の下書きの計画の入力）。 */
export const autoDraftScenarioFactsOf = (database: ControlDatabase, profileId: string): readonly AutoDraftScenarioFact[] =>
  listScenarios(database, profileId).map((scenario) => ({
    scenarioId: scenario.scenarioId,
    kind: scenario.current.kind,
    state: scenario.state,
    candidateIdentityDigest: scenario.current.candidate.identityDigest,
    shapeDigest: scenario.current.api?.shapeDigest ?? null,
  }));

/** プロファイルの、取り消していない見るだけの確かめの定義の事実（自動の下書きの答え合わせの選び方の入力）。 */
export const autoDraftReadCheckFactsOf = (database: ControlDatabase, profileId: string): readonly AutoDraftReadCheckFact[] =>
  listReadChecks(database, profileId).map(({ readCheckId, revision, definition }) => ({
    readCheckId, revision, targetPagePath: definition.targetPagePath ?? null,
    // PL-6b: フォームの形の照合の専用の定義を使い回すかの判定に使う（候補の定義の対象と送る値の名前）。
    targetIdentityDigest: definition.targetIdentityDigest ?? null, parameterNames: Object.keys(definition.parameters),
  }));

/** 推した規則の集まりを保存する先（新しく作るなら版は null。人の規則を替えるなら、その規則の集まりの id と最新の版）。 */
interface InferredRulesTarget {
  readonly ruleSetId: string;
  readonly expectedRevision: number | null;
}

/**
 * 推した規則の集まりを作り、シナリオに付ける（今の 2 段の保存の口。承認の前だけ。自動の下書きの、規則がまだない下書きに付ける 1 か所）。
 */
export const attachInferredRules = (
  database: ControlDatabase,
  scenario: ScenarioView,
  clock: AutoDraftClock,
  uniqueTextFieldNames: readonly string[] = [],
): InferredRulesAttachment =>
  saveInferredRulesOf(database, scenario, clock, { ruleSetId: defaultRuleSetIdOf(scenario.scenarioId), expectedRevision: null }, uniqueTextFieldNames);

const saveInferredRulesOf = (
  database: ControlDatabase,
  scenario: ScenarioView,
  clock: AutoDraftClock,
  target: InferredRulesTarget,
  uniqueTextFieldNames: readonly string[],
): InferredRulesAttachment => {
  let inferred: ReturnType<typeof inferRuleSetContent>;
  try {
    inferred = inferRuleSetContent(scenario.current, scenario.evidence, uniqueTextFieldNames);
  } catch (error) {
    if (error instanceof RangeError) {
      return { summary: { attached: false, unresolved: [], defaultRangeFieldNames: [] }, scenario: null, ruleSet: null, rejection: 'AUTO_RULES_NOT_INFERRED' };
    }
    throw error;
  }
  const saved = saveRuleSetAndAttach(database, {
    ruleSetId: target.ruleSetId,
    scenarioId: scenario.scenarioId,
    expectedRevision: target.expectedRevision,
    content: inferred.content,
    expectedScenarioRevision: scenario.revision,
    at: clock('automatic input rule save time'),
  });
  const attached = saved.ruleSet.ok && saved.attachment !== null && saved.attachment.ok;
  const summary = { attached, unresolved: [...inferred.unresolvedFields], defaultRangeFieldNames: [...inferred.defaultRangeFieldNames] };
  if (!saved.ruleSet.ok) {
    return { summary, scenario: null, ruleSet: null, rejection: saved.ruleSet.reason };
  }
  if (saved.attachment === null || !saved.attachment.ok) {
    return { summary, scenario: null, ruleSet: saved.ruleSet.ruleSet, rejection: saved.attachment?.ok === false ? saved.attachment.reason : 'SCENARIO_NOT_FOUND' };
  }
  return { summary, scenario: saved.attachment.scenario, ruleSet: saved.ruleSet.ruleSet, rejection: null };
};

/** SPEC-4: シナリオの今の版に付いた規則の集まりが、人の項目を持つか（外した規則の画面で人が保存したもの。判定は `ruleSetHasHumanItems`）。 */
export const humanRulesAttachedOf = (database: ControlDatabase, scenario: ScenarioView): boolean => {
  const reference = scenario.current.inputRuleReference;
  const attached = reference === null
    ? undefined
    : readRuleSetRevisions(database, scenario.scenarioId)
      .find((stored) => stored.reference.revision === reference.revision && stored.reference.digest === reference.digest);
  return attached !== undefined && ruleSetHasHumanItems(attached.ruleSet);
};

/**
 * SPEC-4（設計書 `2026-11-14-beaksight-slim-and-simplify-design.md` 5.1）: 人が保存した規則（`humanRulesAttachedOf`）を使わず、推した規則に替える（チェックの範囲の
 * 承認の前）。承認していれば、今の撤回の口で取り消してから、推した規則を同じ規則の集まりの新しい版にして付ける。人の規則でなければ何もしない。替えなくてよい・
 * 替えたら真、替えられなければ（推せない・保存の口が拒んだ）偽。
 */
export const replaceHumanRules = (database: ControlDatabase, scenarioId: string, clock: AutoDraftClock): boolean => {
  const scenario = readScenario(database, scenarioId);
  const latest = scenario === null ? null : readLatestRuleSet(database, scenarioId);
  if (scenario === null || latest === null || !humanRulesAttachedOf(database, scenario)) {
    return true;
  }
  let draft = scenario;
  if (scenario.state === 'APPROVED') {
    const revoked = revokeScenarioApproval(database, { scenarioId, expectedRevision: scenario.revision, receiptId: randomUUID(), at: clock('human rules revoke time') });
    if (!revoked.ok) {
      return false;
    }
    draft = revoked.scenario;
  }
  return saveInferredRulesOf(database, draft, clock, { ruleSetId: latest.reference.ruleSetId, expectedRevision: latest.reference.revision },
    uniqueTextFieldNamesOf(draft.current)).scenario !== null;
};

/**
 * DEF-351: 実行のたびに違う値が要る欄（一覧の画面で照合する、一覧の行でない API の更新の変える欄）。ほかは空。一覧の画面の照合は、API の更新の照合の専用の印
 * （`updateVerificationCopyOf` が付ける）で見分ける。
 */
const uniqueTextFieldNamesOf = (current: Pick<ScenarioContent, 'kind' | 'api' | 'fieldNames' | 'verification'>): readonly string[] =>
  (current.kind === UPDATE_SCENARIO_KIND && current.api !== undefined && current.api.ledger?.listRow === undefined
    && current.verification.readVerification?.verificationOnly === true
    ? current.fieldNames
    : []);

/**
 * 規則 F で変える欄を決めた更新の下書きに、台帳の検証の指定を写す（写しの決まり `updateVerificationCopyOf`）。DEF-351: 写せなければ null（照合のない更新は作らない。
 * 次の点検で、もう一度作る）。
 */
const verifiedUpdateDraftOf = (
  snapshot: UpdateSnapshot,
  draft: Readonly<Record<string, unknown>>,
  input: {
    readonly transport: ScenarioTransport;
    readonly ledgerId: string;
    readonly changedFieldNames: readonly string[];
    readonly changedTextFieldNames: readonly string[];
    /** API の更新の一覧の画面の path（`updateVerificationCopyOf` の `listPagePath`）。 */
    readonly listPagePath?: string | null;
  },
): Readonly<Record<string, unknown>> | null => {
  const ledger = snapshot.scenarios.find(({ scenarioId }) => scenarioId === input.ledgerId) ?? null;
  const copy = updateVerificationCopyOf({
    transport: input.transport,
    ledger: ledger?.current.verification ?? null,
    readChecks: snapshot.readChecks,
    changedFieldNames: input.changedFieldNames,
    changedTextFieldNames: input.changedTextFieldNames,
    listPagePath: input.listPagePath ?? null,
  });
  return copy.kind === 'FILLED'
    ? { ...draft, verification: { recordId: copy.recordId, readVerification: copy.readVerification } }
    : null;
};

/**
 * 照合の指定つきの更新の下書きを保存し、推した入れる値の決まりを付ける。DEF-351: `replace`（確かめられない、既にある更新）があれば、その新しい版にする（承認して
 * いれば、今の撤回の口で取り消してから。承認は引き継がない）。保存したシナリオ（拒まれたら null）。D-10: 新しく作るとき、同じ台帳に結ぶ同じ行の更新が既に
 * あれば（計画を読んだ後に別のタブが作った）、作らずにその ID（`existingScenarioId`）。
 */
const saveUpdateDraftOf = (
  facts: UpdateAutoDraftFacts,
  draft: Readonly<Record<string, unknown>>,
  replace: ScenarioView | null,
): { readonly scenario: ScenarioView | null; readonly reason: ScenarioDraftRejectionReason | null } | { readonly existingScenarioId: string } => {
  const { database, clock } = facts;
  let current = replace;
  if (current !== null && current.state === 'APPROVED') {
    const revoked = revokeScenarioApproval(database, {
      scenarioId: current.scenarioId, expectedRevision: current.revision, receiptId: randomUUID(), at: clock('automatic update redraft revoke time'),
    });
    current = revoked.ok ? revoked.scenario : null;
    if (current === null) {
      return { scenario: null, reason: null };
    }
  }
  const saved = current === null
    ? createScenarioUnlessSameCandidate(database, {
      scenarioId: autoDraftScenarioIdOf(randomUUID()), draft, discovery: facts.discovery, at: clock('automatic update scenario creation time'),
    })
    : updateScenario(database, {
      scenarioId: current.scenarioId, expectedRevision: current.revision, draft, discovery: facts.discovery, at: clock('automatic update scenario creation time'),
    });
  if ('existingScenarioId' in saved) {
    return saved;
  }
  if (!saved.ok) {
    return { scenario: null, reason: saved.draftErrors[0]?.code ?? null };
  }
  const { scenario } = saved;
  const latest = current === null ? null : readLatestRuleSet(database, scenario.scenarioId);
  const rules = saveInferredRulesOf(database, scenario, clock, latest === null
    ? { ruleSetId: defaultRuleSetIdOf(scenario.scenarioId), expectedRevision: null }
    : { ruleSetId: latest.reference.ruleSetId, expectedRevision: latest.reference.revision }, uniqueTextFieldNamesOf(scenario.current));
  return { scenario: rules.scenario ?? scenario, reason: null };
};

/**
 * REV-WRITE1 の I-3: 更新の下書きを求めるときの管理データの写し（たくさんの登録を見るときも、1 回だけ読む。保存した後は読み直す）。
 */
interface UpdateSnapshot {
  readonly context: ScenarioDraftContext;
  readonly candidates: readonly DiscoveryCandidate[];
  readonly scenarios: readonly ScenarioView[];
  readonly readChecks: readonly AutoDraftReadCheckFact[];
  readonly readCheckFacts: readonly ScenarioReadCheckDefinitionFact[];
}

const updateSnapshotOf = (facts: UpdateAutoDraftFacts, context: ScenarioDraftContext): UpdateSnapshot => ({
  context,
  candidates: mergedDiscoveryCandidatesOf(facts.discovery),
  scenarios: listScenarios(facts.database, facts.profileId),
  readChecks: autoDraftReadCheckFactsOf(facts.database, facts.profileId),
  readCheckFacts: readScenarioReadCheckFacts(facts.database, facts.profileId),
});

/** 台帳にできる登録（`createScenarioId` があれば、その登録だけ。DEF-352: なければ、取り消していない登録）。 */
const ledgerCandidatesOf = (snapshot: UpdateSnapshot, createScenarioId: string | null): readonly ScenarioView[] =>
  snapshot.scenarios
    .filter(({ scenarioId, state }) => (createScenarioId === null ? state !== 'REVOKED' : scenarioId === createScenarioId));

/** DEF-351・DEF-352: 更新の行を作るときの指定。 */
export interface UpdateAutoDraftTarget {
  /** 更新を結ぶ登録（今作る登録。なければ、結び付く登録がちょうど 1 つのときだけ）。 */
  readonly createScenarioId?: string;
  /** 新しい版にする、既にある更新（確かめられないもの）。なければ新しく作る。 */
  readonly replace?: ScenarioView;
  /** 管理データの写し（省けば読む）。 */
  readonly snapshot?: UpdateSnapshot;
}

/**
 * REV-WRITE1 の I-2: 照合の指定つきの更新の下書きが、保存の確かめ（`validateScenarioDraft`）と、許可の発行の入れる値・毎回違う値の確かめを通るか（保存しない。
 * 通らない下書きを保存すると、確かめられない更新が残る）。入れる値の決まりは、保存のときに付ける推しと同じ。
 */
const draftPasses = (
  snapshot: UpdateSnapshot,
  draft: Readonly<Record<string, unknown>>,
  candidate: DiscoveryCandidate,
  replace: ScenarioView | null,
): boolean => {
  const scenarioId = replace?.scenarioId ?? DRAFT_PROBE_LEDGER_SCENARIO_ID;
  const validation = validateScenarioDraft(draft, candidate, snapshot.readCheckFacts, { ...snapshot.context, scenarioId: replace?.scenarioId ?? null });
  if (!validation.ok) {
    return false;
  }
  const scenario = { ...validation.content, scenarioId };
  const rules = { scenarioId, ...inferRuleSetContent(scenario, candidate, uniqueTextFieldNamesOf(scenario)).content };
  const readCheckId = scenario.verification.readVerification?.readCheckId;
  const ledgerId = scenario.api?.ledger?.listRow === undefined ? null : scenario.api.ledger.targetCreateScenarioId;
  return planRuleSet(rules, scenario, candidate).evaluation.executable && readVerificationVaryingRejectionOf(
    rules, scenario, candidate,
    snapshot.readCheckFacts.find((fact) => fact.readCheckId === readCheckId)?.pagePath ?? null,
    snapshot.context.scenarios.find((fact) => fact.scenarioId === ledgerId)?.uniqueEachRunFieldNames ?? null,
  ) === null;
};

/**
 * 保存した更新の行の結果（拒まれたら `NOT_SAVED`）。D-10: 計画を読んだ後に別のタブが同じ更新を作っていたら、計画の「既にある」と同じ `EXISTING`。
 */
const savedOutcomeOf = (
  view: UpdateAutoDraftOutcome,
  saved: ReturnType<typeof saveUpdateDraftOf>,
  changedFieldNames: readonly string[],
): UpdateAutoDraftOutcome => {
  if ('existingScenarioId' in saved) {
    return { ...view, status: 'EXISTING', scenarioId: saved.existingScenarioId, changedFieldNames: [] };
  }
  return saved.scenario === null
    ? { ...view, status: 'NOT_SAVED', reason: saved.reason, verifiable: true }
    : { ...view, status: 'CREATED', scenarioId: saved.scenario.scenarioId, changedFieldNames: [...changedFieldNames], verifiable: true };
};

/** 計画の状態から作る、行の結果の土台。 */
const outcomeBaseOf = (item: AutoDraftUpdatePlan | FormAutoDraftUpdatePlan): UpdateAutoDraftOutcome => ({
  status: item.status as AutoDraftUpdateResultStatus,
  scenarioId: item.status === 'EXISTING' ? item.scenarioId : null,
  reason: item.status === 'REJECTED' ? item.reason : null,
  changedFieldNames: item.status === 'NEW' ? [...item.changedFieldNames] : [],
  ledgerOptionCount: 0,
  presetLedger: null,
  presetTemplate: null,
  verifiable: false,
});

/**
 * 更新の行 1 つ（API の形）。登録を保存した後の文脈で、台帳と画面の型を前もって選ぶ値を求める。規則 F で変える鍵を決めた行（`NEW`）は、`save` のとき、台帳が
 * ちょうど 1 つに決まり型があり、照合の指定を写せれば、変える鍵だけを送る更新の下書きを保存する（`CREATED`。決まらない・写せない・拒まれたら `NOT_SAVED`）。
 */
export const apiUpdateAutoDraftOf = (
  facts: UpdateAutoDraftFacts,
  item: AutoDraftUpdatePlan,
  context: ScenarioDraftContext | null,
  save: boolean,
  target: UpdateAutoDraftTarget = {},
): UpdateAutoDraftOutcome => {
  const base = outcomeBaseOf(item);
  if (item.status !== 'NEW' || context === null) {
    return base;
  }
  const { profileId } = facts;
  const snapshot = target.snapshot ?? updateSnapshotOf(facts, context);
  const scenarios = ledgerCandidatesOf(snapshot, target.createScenarioId ?? null);
  const { readChecks } = snapshot;
  const { form } = apiScenarioFormOf({
    profileId,
    candidate: item.row.candidate,
    context,
    // MI-7: 作成の画面と同じく、台帳の照合の READ と定義を渡す（台帳の選択肢の判定は変わらない）。
    scenarios: scenarios.map((scenario) => ({
      scenarioId: scenario.scenarioId,
      kind: scenario.current.kind,
      pagePath: scenario.evidence.page.path,
      readVerification: scenario.current.verification.readVerification,
    })),
    readChecks,
    // LU-7 fix round 1: 一覧の行の更新の型の案は、自動の下書きだけが受ける（作成の画面は受けない）。
    listRowUpdate: true,
  });
  if (form === null) {
    return save ? { ...base, status: 'NOT_SAVED' } : base;
  }
  const preset = apiUpdateDraftPresetOf(form);
  const view = { ...base, ledgerOptionCount: preset.ledgerOptionCount, presetLedger: preset.ledger, presetTemplate: preset.formPathTemplate };
  const notSaved = save ? { ...view, status: 'NOT_SAVED' as const } : view;
  if (preset.ledger === null || preset.formPathTemplate === null || item.row.candidate.submissionProbe === undefined) {
    return notSaved;
  }
  // LU-7（一覧の行の更新の設計書 5.4 の 4）: 下書きの組み立ては純粋な部品の 1 か所（一覧の行の更新は、台帳の事実から行を選ぶ欄を選ぶ。選べなければ作らない）。
  const ledgerId = preset.ledger.value;
  const formPathTemplate = preset.formPathTemplate.value;
  const ledgerRead = scenarios.find(({ scenarioId }) => scenarioId === ledgerId)?.current.verification.readVerification ?? null;
  // DEF-351: 別の編集の画面の更新は、登録と同じ一覧の画面で照合するとき（台帳の照合の READ が、その編集の画面の一覧の画面）、変える鍵を、毎回違う値を作れる
  // 鍵から選び直す。
  const editListPagePath = readListPagePathOfEditTemplate(formPathTemplate);
  const listVerified = editListPagePath !== null
    && readChecks.some(({ readCheckId, targetPagePath }) => readCheckId === ledgerRead?.readCheckId && targetPagePath === editListPagePath);
  const items = listVerified ? listVerifiedUpdateItemsOf(item, listShownFieldNamesOf(ledgerRead, readChecks, editListPagePath)) : [item];
  // 変える鍵の候補の順に、照合の指定つきの下書きを作り、保存と許可の確かめを通る最初のものを使う。
  let chosen: { readonly verified: Readonly<Record<string, unknown>>; readonly changedFieldNames: readonly string[] } | null = null;
  for (const tried of items) {
    const draft = apiUpdateAutoDraftInputOf({
      profileId, item: tried, form, ledgerScenarioId: ledgerId, formPathTemplate,
      ledgerFact: context.scenarios.find(({ scenarioId }) => scenarioId === ledgerId),
      listShownFieldNames: listShownFieldNamesOf(ledgerRead, readChecks, formPathTemplate),
    });
    if (draft === null) {
      continue;
    }
    // LU-11 fix round 2: 一覧の行の更新では、変える鍵は行を選ぶ鍵を除いて選び直した値（下書きの送る鍵）。
    const changedFieldNames = (draft['fieldNames'] as readonly string[] | undefined) ?? tried.changedFieldNames;
    const verified = verifiedUpdateDraftOf(snapshot, draft, {
      transport: API_SCENARIO_TRANSPORT, ledgerId, changedFieldNames, changedTextFieldNames: [],
      listPagePath: (draft['api'] as { readonly ledger?: { readonly listRow?: { readonly listPagePath: string } } }).ledger?.listRow?.listPagePath ?? editListPagePath,
    });
    if (verified !== null && draftPasses(snapshot, verified, item.row.candidate, target.replace ?? null)) {
      chosen = { verified, changedFieldNames };
      break;
    }
  }
  if (!save || chosen === null) {
    return { ...notSaved, verifiable: chosen !== null };
  }
  const { verified, changedFieldNames } = chosen;
  return savedOutcomeOf(view, saveUpdateDraftOf(facts, verified, target.replace ?? null), changedFieldNames);
};

/**
 * 更新の行 1 つ（フォームの形）。台帳と型を前もって選ぶ値（台帳は同じプロファイルのフォームの形の登録のシナリオから、型は共通の部品）を、今の管理データから
 * 求める。規則 F で変える欄を決めた行（`NEW`）は、`save` のとき、台帳がちょうど 1 つに決まり型があり、照合の指定を写せれば、更新の下書きを保存する（`CREATED`。
 * 決まらない・写せない・拒まれたら `NOT_SAVED`）。
 */
export const formUpdateAutoDraftOf = (
  facts: UpdateAutoDraftFacts,
  item: FormAutoDraftUpdatePlan,
  save: boolean,
  target: UpdateAutoDraftTarget = {},
): UpdateAutoDraftOutcome => {
  const base = outcomeBaseOf(item);
  const { database, profileId, discovery } = facts;
  const context = item.status !== 'NEW' || target.snapshot !== undefined || discovery === null ? null : readScenarioDraftContext(database, profileId, discovery.jobId, null);
  const snapshot = target.snapshot ?? (context === null ? null : updateSnapshotOf(facts, context));
  if (item.status !== 'NEW' || snapshot === null) {
    return base;
  }
  const preset = formUpdateDraftPresetOf(item.row.candidate, ledgerCandidatesOf(snapshot, target.createScenarioId ?? null)
    .filter(({ current }) => scenarioTransportOf(current) === FORM_SCENARIO_TRANSPORT)
    .map(({ scenarioId, current }) => ({ scenarioId, kind: current.kind, recordId: current.verification.recordId })));
  const template = preset.templates === null
    ? null
    : { value: preset.templates.value.formPathTemplate, origin: preset.templates.origin, ground: preset.templates.ground };
  const view = { ...base, ledgerOptionCount: preset.ledgerOptionCount, presetLedger: preset.ledger, presetTemplate: template };
  const notSaved = save ? { ...view, status: 'NOT_SAVED' as const } : view;
  if (preset.ledger === null || preset.templates === null) {
    return notSaved;
  }
  // LU-11（一覧の行の更新の設計書 5.4 の 4、D5）: 行の下に広がるフォーム（同じ行の開き手 `rowOpener`）は、行の選び方を足す（組み立ては純粋な部品
  // `formListRowUpdateOf`。行を選ぶ欄を台帳の事実から API の形と同じ決め方で先に決め、変える欄はそれを除いて選び直す。決められなければ作らない）。
  const ledgerId = preset.ledger.value;
  const { formPathTemplate, actionPathTemplate } = preset.templates.value;
  let listRowUpdate: ReturnType<typeof formListRowUpdateOf> = null;
  if (item.row.candidate.rowOpener !== undefined) {
    const ledgerRead = snapshot.scenarios.find(({ scenarioId }) => scenarioId === ledgerId)?.current.verification.readVerification ?? null;
    listRowUpdate = formListRowUpdateOf({
      update: item.row.candidate,
      formPathTemplate,
      facts: item.changedFieldFacts,
      ledgerFact: snapshot.context.scenarios.find(({ scenarioId }) => scenarioId === ledgerId),
      listShownFieldNames: listShownFieldNamesOf(ledgerRead, snapshot.readChecks, formPathTemplate),
    });
    if (listRowUpdate === null) {
      return notSaved;
    }
  }
  const changedFieldNames = listRowUpdate?.changedFieldNames ?? item.changedFieldNames;
  const keepFieldNames = listRowUpdate?.keepFieldNames ?? item.keepFieldNames;
  const draft = {
    ...formScenarioProbeDraftOf(profileId, item.row.candidate, changedFieldNames, keepFieldNames),
    update: {
      targetCreateScenarioId: ledgerId,
      formPathTemplate,
      actionPathTemplate,
      keepFieldNames: [...keepFieldNames],
      ...(listRowUpdate === null ? {} : { listRow: { ...listRowUpdate.listRow } }),
    },
  };
  const copied = verifiedUpdateDraftOf(snapshot, draft, {
    transport: FORM_SCENARIO_TRANSPORT, ledgerId: preset.ledger.value, changedFieldNames,
    changedTextFieldNames: formTextFieldNamesOf(item.row.candidate, changedFieldNames),
  });
  const verified = copied !== null && draftPasses(snapshot, copied, item.row.candidate, target.replace ?? null) ? copied : null;
  if (!save || verified === null) {
    return { ...notSaved, verifiable: verified !== null };
  }
  return savedOutcomeOf(view, saveUpdateDraftOf(facts, verified, target.replace ?? null), changedFieldNames);
};

/** 更新の台帳（登録のシナリオ。なければ null）。 */
const ledgerOf = (database: ControlDatabase, profileId: string, scenarioId: string | null): string | null => {
  const scenario = scenarioId === null ? null : listScenarios(database, profileId).find((item) => item.scenarioId === scenarioId) ?? null;
  return scenario === null ? null : updateLedgerScenarioIdOf(scenario.current);
};

/**
 * 登録のシナリオに結ぶ更新のシナリオ（なければ null）。既にある更新（この台帳に結ぶもの）か、`facts.discovery` の候補で規則 F で作れて、台帳がこの登録に
 * 決まる更新を作る（ほかの登録の台帳に結ぶ更新は作らない）。発見の文書がない・文脈がない（古い発見など）ときは作らない。
 * - DEF-352: 同じ表に登録がいくつあっても（取り消した・下書きの登録も）、今の登録に結ぶ更新を決める（ほかの登録に結ぶ更新は、ないものとして扱う）。
 * - DEF-351: 既にある更新を確かめられなければ（`readUpdateVerificationRejection`）、その更新を新しい版に作り直す。作り直せなければ、ほかの候補を試す。照合の
 *   指定のない更新は作らない。
 */
export const draftUpdateForCreate = (facts: UpdateAutoDraftFacts, createScenarioId: string): string | null => {
  const { database, profileId } = facts;
  const snapshot = snapshotOfFacts(facts);
  if (snapshot === null) {
    return null;
  }
  const rows = updateRowsForCreate(facts, snapshot, updatesToRedraftOf(database, profileId, snapshot), createScenarioId);
  const existing = rows.find(({ scenarioId }) => scenarioId !== null);
  if (existing !== undefined && existing.scenarioId !== null) {
    return existing.scenarioId;
  }
  for (const { draft } of rows) {
    const saved = draft(true);
    // D-10: 読んだ後に別の口が同じ更新を作っていれば（`EXISTING`）、その更新。
    if ((saved.status === 'CREATED' || saved.status === 'EXISTING') && ledgerOf(database, profileId, saved.scenarioId) === createScenarioId) {
      return saved.scenarioId;
    }
  }
  return null;
};

/** 発見の文書がない・文脈がない（古い発見など）ときは null。 */
const snapshotOfFacts = (facts: UpdateAutoDraftFacts): UpdateSnapshot | null => {
  const context = facts.discovery === null ? null : readScenarioDraftContext(facts.database, facts.profileId, facts.discovery.jobId, null);
  return context === null ? null : updateSnapshotOf(facts, context);
};

/**
 * 作り直す更新の id: 確かめられないもの（`readUpdateVerificationRejections`）と、REV-WRITE1 の I-1: 照合の READ が、その更新の編集の画面のまま古くなったもの（登録の
 * 照合は、ほかの画面に替わった。編集の画面は値を入力の欄に入れるので、「本文が含む」の照合が一致しない）。
 */
export const updatesToRedraftOf = (
  database: ControlDatabase,
  profileId: string,
  { scenarios, readChecks }: Pick<UpdateSnapshot, 'scenarios' | 'readChecks'> = {
    scenarios: listScenarios(database, profileId), readChecks: autoDraftReadCheckFactsOf(database, profileId),
  },
): ReadonlySet<string> => {
  const pathOf = new Map(readChecks.map(({ readCheckId, targetPagePath }) => [readCheckId, targetPagePath]));
  const readIdOf = new Map(scenarios.map(({ scenarioId, current }) => [scenarioId, current.verification.readVerification?.readCheckId ?? null]));
  const onEditPage = scenarios.flatMap(({ scenarioId, current }) => {
    const ledger = current.kind === UPDATE_SCENARIO_KIND ? current.api?.ledger ?? null : null;
    const readCheckId = readIdOf.get(scenarioId) ?? null;
    return ledger !== null && ledger.listRow === undefined && readCheckId !== null && pathOf.get(readCheckId) === ledger.formPathTemplate
      && readIdOf.get(ledger.targetCreateScenarioId) !== readCheckId ? [scenarioId] : [];
  });
  return new Set([...readUpdateVerificationRejections(database, profileId).keys(), ...onEditPage]);
};

/** DEF-351: 登録に結ぶ更新の今の様子（`READY`: 確かめられる更新があるか、作れる。`NOT_VERIFIABLE`: 更新の候補はあるが、確かめる方法がない。`NONE`: 候補がない）。 */
export type UpdateForCreateState = 'READY' | 'NOT_VERIFIABLE' | 'NONE';

/**
 * DEF-351: 登録に結ぶ更新の今の様子を求める口（保存しない。`draftUpdateForCreate` と同じ決め方）。REV-WRITE1 の I-3: 管理データの写しは 1 回だけ読み、行ごとに
 * 使い回す（行ごとに見るのは、その登録に結べる更新の候補だけ）。
 */
export const updateForCreateStateReader = (facts: UpdateAutoDraftFacts): ((createScenarioId: string) => UpdateForCreateState) => {
  const snapshot = snapshotOfFacts(facts);
  const redraft = snapshot === null ? new Set<string>() : updatesToRedraftOf(facts.database, facts.profileId, snapshot);
  return (createScenarioId) => {
    const rows = snapshot === null ? [] : updateRowsForCreate(facts, snapshot, redraft, createScenarioId);
    if (rows.some(({ scenarioId, draft }) => scenarioId !== null || draft(false).verifiable)) {
      return 'READY';
    }
    return rows.length === 0 ? 'NONE' : 'NOT_VERIFIABLE';
  };
};

/** 登録に結ぶ更新の行（既にある確かめられる更新は `scenarioId`、ほかは規則 F で変える欄を決めた、この登録に結ぶ下書き）。 */
interface UpdateRowForCreate {
  readonly scenarioId: string | null;
  readonly draft: (save: boolean) => UpdateAutoDraftOutcome;
}

/** `draftUpdateForCreate` の行（計画の順。API の形とフォームの形は、登録の送り方で決まる）。 */
const updateRowsForCreate = (
  facts: UpdateAutoDraftFacts,
  snapshot: UpdateSnapshot,
  redraft: ReadonlySet<string>,
  createScenarioId: string,
): readonly UpdateRowForCreate[] => {
  const create = snapshot.scenarios.find(({ scenarioId }) => scenarioId === createScenarioId);
  if (create === undefined) {
    return [];
  }
  // DEF-352: ほかの登録に結ぶ更新は見ない。DEF-351: 作り直す更新は、新しく作る行（`replace`）にする。
  const bound = snapshot.scenarios.filter(({ current }) => current.kind === UPDATE_SCENARIO_KIND && updateLedgerScenarioIdOf(current) === createScenarioId);
  // 台帳の事実は、この登録だけにする（ほかの登録の事実は、この更新に関わらない）。
  const context = { ...snapshot.context, scenarios: snapshot.context.scenarios.filter(({ scenarioId }) => scenarioId === createScenarioId) };
  const own: UpdateSnapshot = { ...snapshot, context };
  const input = { profileId: facts.profileId, candidates: snapshot.candidates, context };
  const rowOf = (
    item: AutoDraftUpdatePlan | FormAutoDraftUpdatePlan,
    draft: (save: boolean, target: UpdateAutoDraftTarget) => UpdateAutoDraftOutcome,
  ): readonly UpdateRowForCreate[] => {
    const shapeDigest = 'shapeDigest' in item.row ? item.row.shapeDigest : null;
    const same = bound.filter(({ current }) => current.candidate.identityDigest === item.row.candidate.identityDigest && (current.api?.shapeDigest ?? null) === shapeDigest);
    const usable = same.find(({ scenarioId }) => !redraft.has(scenarioId));
    if (usable !== undefined) {
      return [{ scenarioId: usable.scenarioId, draft: () => outcomeBaseOf(item) }];
    }
    const [replace] = same;
    const target: UpdateAutoDraftTarget = { createScenarioId, snapshot: own, ...(replace === undefined ? {} : { replace }) };
    return item.status === 'NEW' ? [{ scenarioId: null, draft: (save) => draft(save, target) }] : [];
  };
  return scenarioTransportOf(create.current) === API_SCENARIO_TRANSPORT
    ? apiUpdatePlansForCreateOf(input, create.current)
      .flatMap((item) => rowOf(item, (save, target) => apiUpdateAutoDraftOf(facts, item, context, save, target)))
    : formUpdatePlansForCreateOf(input, { evidence: create.evidence, fieldNames: create.current.fieldNames, recordId: create.current.verification.recordId })
      .flatMap((item) => rowOf(item, (save, target) => formUpdateAutoDraftOf(facts, item, save, target)));
};

/**
 * OP-F（安全のレビューの M-3。設計者の判断（案 b））: 点検の中で見つかった更新の、チェックの範囲の自動の承認（ジョブの管理が書き込みの段の前に呼ぶ）。更新の画面が
 * 知らせを送ることがあり、チェックしたときの行（チェックで承認した登録の版の画面）にその 1 行が出ていなかったときは、承認しない（`UPDATE_MAY_NOTIFY`。判定は
 * `updateNotifyConfirmedByCheckOf`）。ほかは `approveForCheck`。
 */
export const approveUpdateForChain = (
  database: ControlDatabase,
  createScenarioId: string,
  updateScenarioId: string,
  external: ApprovalExternalFacts,
  clock: AutoDraftClock,
): { readonly ok: true } | { readonly ok: false; readonly reason: CheckApprovalRejection | 'UPDATE_MAY_NOTIFY' } => {
  const create = readScenario(database, createScenarioId);
  const update = readScenario(database, updateScenarioId);
  if (create === null || update === null) {
    return { ok: false, reason: 'APPROVAL_REJECTED' };
  }
  if (!updateNotifyConfirmedByCheckOf(writeScreenMayNotifyOf(create.evidence, []), update.evidence)) {
    return { ok: false, reason: 'UPDATE_MAY_NOTIFY' };
  }
  return approveForCheck(database, [updateScenarioId], external, clock);
};

/** チェックの範囲の承認を拒んだ理由。 */
export type CheckApprovalRejection = 'APPROVAL_REJECTED';

/**
 * チェックの範囲の承認: シナリオごとに、承認が今も有効ならそのまま。ほかは今の承認の口（`approveScenario`。版・digest・今の事実を同じトランザクションで確かめ
 * 直す）で承認する。チェックが副作用の確認を兼ねる（`confirmSideEffects: true`）。承認の有効さの判定は変えない。どれかを承認できなければ、そこで止める。
 * OP-F（安全のレビューの M-4）: 止めたときは、この呼び出しで行った承認を取り消す（今の撤回の口 `revokeScenarioApproval`）。チェックの意味は「その画面で登録と
 * 更新を試す」なので、更新を承認できなければ、登録も承認しない形に戻す。前から有効だった承認は、そのまま。
 */
export const approveForCheck = (
  database: ControlDatabase,
  scenarioIds: readonly string[],
  external: ApprovalExternalFacts,
  clock: AutoDraftClock,
): { readonly ok: true } | { readonly ok: false; readonly reason: CheckApprovalRejection } => {
  const approvedHere: ScenarioView[] = [];
  const rejectedTakingBack = (): { readonly ok: false; readonly reason: CheckApprovalRejection } => {
    for (const scenario of approvedHere.reverse()) {
      revokeScenarioApproval(database, {
        scenarioId: scenario.scenarioId, expectedRevision: scenario.revision, receiptId: randomUUID(), at: clock('write screen check time'),
      });
    }
    return { ok: false, reason: 'APPROVAL_REJECTED' };
  };
  for (const scenarioId of scenarioIds) {
    // SPEC-4: 人が保存した規則は使わない（推した規則に替えてから承認する）。
    if (!replaceHumanRules(database, scenarioId, clock)) {
      return rejectedTakingBack();
    }
    const at = clock('write screen check time');
    const status = readScenarioApprovalStatus(database, scenarioId, external, dateOfCompactUtcTimestamp(at));
    if (status === null) {
      return rejectedTakingBack();
    }
    if (status.scenario.state === 'APPROVED' && status.validity.approved) {
      continue;
    }
    const approved = approveScenario(database, {
      scenarioId,
      expectedRevision: status.scenario.revision,
      expectedApprovalDigest: status.approvalDigest,
      receiptId: randomUUID(),
      external,
      at,
      confirmSideEffects: true,
    });
    if (!approved.ok) {
      return rejectedTakingBack();
    }
    approvedHere.push(approved.scenario);
  }
  return { ok: true };
};
