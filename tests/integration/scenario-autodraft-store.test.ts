// FM2b（手を減らす段 2 の設計書 3A.2。5 章の 2026-10-22 の FM2b の Blocker の判断（案 2））: ボタン 1 回で作る下書きを、今の保存の口で保存したときの
// 結合。管理データは一時のフォルダの本物（`openControlDatabase`）。発見の文書と索引は合成の値（サイトに接続しない）。
// - 作った登録の下書きは `DRAFT` で、副作用の確認の 4 項目はすべて偽。承認は、今の承認の手順（画面が出した版と承認の digest、副作用の確認）でだけ通る:
//   そのままでは `SCENARIO_SIDE_EFFECTS_UNCONFIRMED`、違う digest は `SCENARIO_APPROVAL_DIGEST_MISMATCH`、人が副作用を確かめて版を上げた後の今の digest で
//   だけ承認できる。
// - 変える欄が 0 の更新の下書きは、今の保存の口で保存できない（`SCENARIO_UPDATE_NO_CHANGED_FIELD`。何も書かない）ので、承認に進めない。自動の下書きは更新を
//   保存しない（作成の画面へ案内する）。登録を保存した後は、その登録が台帳の案になる（結び付く登録が 1 つ）。
// - 保存した後に計画をやり直すと、同じ型の行は「既にある」になり、作らない。
// 値は匿名の合成のテストデータだけ。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { approvalExternalFactsOf } from '../../src/control/approval-external-facts.js';
import {
  apiAutoDraftPlanOf,
  apiUpdateDraftPresetOf,
  inferredReadExpectationOf,
  type AutoDraftScenarioFact,
} from '../../src/control/approval/api-scenario-autodraft.js';
import { planRuleSet } from '../../src/control/data-rules/field-evaluation.js';
import { inferRuleSetContent } from '../../src/control/data-rules/rule-set-inference.js';
import { readLatestRuleSet, saveRuleSetAndAttach } from '../../src/control/data-rules/rule-store.js';
import { uniqueEachRunFieldNamesOf, varyingFieldNamesOf } from '../../src/control/data-rules/varying-values.js';
import { apiScenarioDraftInputOf, apiScenarioFormOf } from '../../src/control/approval/api-scenario-draft.js';
import {
  approveScenario,
  createScenario,
  createScenarioUnlessSameCandidate,
  listScenarios,
  readScenario,
  readScenarioApprovalStatus,
  readScenarioDraftContext,
  readUpdateVerificationRejection,
  revokeScenarioApproval,
  updateScenario,
  type ApprovalExternalFacts,
} from '../../src/control/approval/scenario-store.js';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../helpers/auth-setup-samples.js';
import {type AuthSetup } from '../../src/control/auth/auth-setup-contracts.js';
import { MIN_PROFILE_REVISION, type SiteProfile } from '../../src/control/contracts.js';
import {
  apiUpdateAutoDraftOf,
  approveForCheck,
  attachInferredRules,
  autoDraftScenarioFactsOf,
  draftUpdateForCreate,
  updatesToRedraftOf,
} from '../../src/control/approval/update-autodraft.js';
import { discoveryIndexEntryOf, recordDiscoveryCandidates } from '../../src/control/job/discovery-index-store.js';
import { createReadCheck } from '../../src/control/job/read-check-store.js';
import { createStartingJob, recordLoginCheckFinished } from '../../src/control/job/job-store.js';
import { saveAuthSetup } from '../../src/control/store/auth-setup-store.js';
import { closeControlDatabase, openControlDatabase, type ControlDatabase } from '../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../src/control/store/database-path.js';
import { createProfile, getProfile } from '../../src/control/store/profile-store.js';
import { saveProfileAndAuthSetup } from '../../src/control/store/profile-auth-setup-store.js';
import { withWriteTransaction } from '../../src/control/store/transaction.js';
import { apiRequestShapeOf } from '../../src/core/api-request-shape.js';
import { dateOfCompactUtcTimestamp } from '../../src/core/utc-timestamp.js';
import type { DiscoveryCandidate } from '../../src/discovery/candidate-contracts.js';
import { DISCOVERY_ARTIFACT_SCHEMA_VERSION, discoveryCandidatesOf, discoveryReadPagePaths, mergeDiscoveryCandidates, type DiscoveryDocument } from '../../src/discovery/discovery-result.js';
import {
  observedSubmissionProbeOf,
  submissionProbeOpenerOf,
  type SubmissionProbeInputField,
  type SubmissionProbeRecord,
} from '../../src/discovery/submission-probe-contracts.js';
import { ALL_CONFIRMED, candidateOf } from '../unit/approval-samples.js';
import { NO_JS_BINDING, sampleButton } from '../unit/discovery-candidate-samples.js';
import { TEST_ORIGIN, TEST_TARGET_PATH, resolveTestContext, testAuthProfile, testWriteProfile } from './control-profile-fixtures.js';

const PROFILE_ID = 'example-autodraft';
const DISCOVERY_JOB_ID = 'job-autodraft-d1';
const API_ORIGIN = 'https://api.example.invalid';
const NEW_PATH = '/admin/members/new';
const EDIT_PATH = '/admin/members/1/edit';
const CREATE_ID = 'scenario-auto-create';
const DISCOVERED_AT = '20261022000000';
const CREATED_AT = '20261022001000';
const CHANGED_AT = '20261022002000';
const APPROVED_AT = '20261022003000';
const TARGET_CONFIG_TEXT = JSON.stringify({ target: { id: 'example-autodraft' } });
const OTHER_DIGEST = `sha256:${'9'.repeat(64)}`;

const MARKERS = ['bsprobe00000000000a', 'bsprobe00000000000b@example.invalid'];
const INPUT_FIELDS: readonly SubmissionProbeInputField[] = [
  { name: 'name', selector: '#name', type: 'text', marker: 0 },
  { name: 'email', selector: '#member-email', type: 'email', marker: 1 },
];

const buttonOf = (path: string, method: string, url: string): DiscoveryCandidate => ({
  ...candidateOf(sampleButton({ page: { origin: TEST_ORIGIN, path }, submitterText: '保存', jsBinding: { ...NO_JS_BINDING, submitter: ['click'] } })),
  submissionProbe: observedSubmissionProbeOf({
    shapes: [apiRequestShapeOf({
      method, resourceType: 'fetch', url, origin: { kind: 'APPROVED_API', index: 0 },
      headers: { 'content-type': 'application/json', prefer: 'return=representation' },
      body: { kind: 'TEXT', text: JSON.stringify({ name: MARKERS[0], email: MARKERS[1] }) },
    }, { pagePath: path, markers: MARKERS })],
    nonReadRequestCount: 1, readRequestCount: 0, unrecordedShapeCount: 0,
  }, { filledFieldCount: 2, skippedFieldCount: 0 }, INPUT_FIELDS),
});
const CREATE_CANDIDATE = buttonOf(NEW_PATH, 'POST', `${API_ORIGIN}/rest/v1/members?select=*`);
const UPDATE_CANDIDATE = buttonOf(EDIT_PATH, 'PATCH', `${API_ORIGIN}/rest/v1/members?id=eq.1&select=*`);

const pageOf = (candidate: DiscoveryCandidate) => ({
  url: `${TEST_ORIGIN}${candidate.page.path}`,
  state: 'READ',
  record: { location: candidate.page, incompleteReasons: [], candidates: [candidate] },
  blockedRequests: 0,
});
const DISCOVERY = {
  schemaVersion: DISCOVERY_ARTIFACT_SCHEMA_VERSION,
  jobId: DISCOVERY_JOB_ID,
  runId: 'RUN-000001',
  startedAt: DISCOVERED_AT,
  finishedAt: DISCOVERED_AT,
  runStatus: 'COMPLETE',
  endReason: 'COMPLETED',
  maxPages: 10,
  pages: [pageOf(CREATE_CANDIDATE), pageOf(UPDATE_CANDIDATE)],
  omittedUnreadPages: 0,
} as DiscoveryDocument;
const CANDIDATES = mergeDiscoveryCandidates([CREATE_CANDIDATE, UPDATE_CANDIDATE]);

const SETUP: AuthSetup = Object.freeze({
  ...FORM_NAVIGATION_SETUP_ITEMS,
  profileId: PROFILE_ID,
  profileRevision: MIN_PROFILE_REVISION,
  loginStartUrl: `${TEST_ORIGIN}/admin/login`,
  loginPostEndpoints: [{ origin: TEST_ORIGIN, path: '/admin/login' }],
  successCondition: { pathPrefix: '/admin/dashboard', selector: null },
  sessionLostCondition: { pathPrefix: null },
  excludedPaths: ['/admin/logout'],
  auditPathPrefixes: ['/admin/'],
  maxLoginAttempts: 2,
  allowedIdpOrigins: [],
  automatedLogin: null,
});

let workDirectory = '';
let database: ControlDatabase;
let facts: ApprovalExternalFacts;

const contextOf = () => {
  const context = readScenarioDraftContext(database, PROFILE_ID, DISCOVERY_JOB_ID, null);
  if (context === null) {
    throw new Error('the draft context is not available');
  }
  return context;
};
const scenarioFactsOf = (): readonly AutoDraftScenarioFact[] => listScenarios(database, PROFILE_ID).map((scenario) => ({
  scenarioId: scenario.scenarioId,
  kind: scenario.current.kind,
  state: scenario.state,
  candidateIdentityDigest: scenario.current.candidate.identityDigest,
  shapeDigest: scenario.current.api?.shapeDigest ?? null,
}));
const planOf = () => apiAutoDraftPlanOf({ profileId: PROFILE_ID, candidates: CANDIDATES, context: contextOf(), scenarios: scenarioFactsOf() });

beforeEach(async () => {
  workDirectory = mkdtempSync(join(tmpdir(), 'beaksight-scenario-autodraft-'));
  database = openControlDatabase(resolveControlDatabasePath(workDirectory));
  mkdirSync(dirname(join(workDirectory, TEST_TARGET_PATH)), { recursive: true });
  writeFileSync(join(workDirectory, TEST_TARGET_PATH), TARGET_CONFIG_TEXT, 'utf8');
  expect(createProfile(database, { ...testWriteProfile(PROFILE_ID, MIN_PROFILE_REVISION), approvedServiceOrigins: [API_ORIGIN] },
    { resolveContext: resolveTestContext }).ok).toBe(true);
  expect(saveAuthSetup(database, SETUP, { resolveContext: resolveTestContext })).toMatchObject({ ok: true });
  expect(createStartingJob(database, {
    jobId: DISCOVERY_JOB_ID, jobKind: 'DISCOVERY', profileId: PROFILE_ID, profileRevision: MIN_PROFILE_REVISION, startNew: true, createdAt: DISCOVERED_AT,
  }, () => null)).toEqual({ ok: true });
  expect(recordLoginCheckFinished(database, DISCOVERY_JOB_ID, 0, DISCOVERED_AT)).toBe(true);
  recordDiscoveryCandidates(database, {
    profileId: PROFILE_ID, jobId: DISCOVERY_JOB_ID, at: DISCOVERED_AT, entries: CANDIDATES.map(discoveryIndexEntryOf), readPagePaths: discoveryReadPagePaths(DISCOVERY),
  });
  const stored = getProfile(database, PROFILE_ID);
  const external = stored === null ? null : await approvalExternalFactsOf(stored, {
    database, repositoryRoot: workDirectory, credentialStore: { readMetadata: () => Promise.resolve(null) },
  });
  if (external === null) {
    throw new Error('the external facts are not available');
  }
  facts = external;
});

afterEach(() => {
  closeControlDatabase(database);
  rmSync(workDirectory, { recursive: true, force: true });
});

describe('FM2b: the automatic drafts saved through the current store', () => {
  it('saves the create draft as a DRAFT with no side effect confirmed, and approves it only through the current approval steps', () => {
    const [create] = planOf().creates;
    if (create?.status !== 'NEW') {
      throw new Error(`the create is ${create?.status}`);
    }
    const created = createScenario(database, { scenarioId: CREATE_ID, draft: create.draft, discovery: DISCOVERY, at: CREATED_AT });
    if (!created.ok) {
      throw new Error(`the create draft was not saved: ${created.reason} ${JSON.stringify(created.draftErrors)}`);
    }
    expect(created.scenario.state).toBe('DRAFT');
    expect(Object.values(created.scenario.current.sideEffectConfirmations)).toEqual([false, false, false, false]);
    expect(created.scenario.current.api?.recordId).toEqual({ source: 'RESPONSE_BODY_KEY', key: 'id' });

    // そのままでは承認できない（副作用を確かめていない）。違う digest も拒む。
    const first = readScenarioApprovalStatus(database, CREATE_ID, facts, dateOfCompactUtcTimestamp(APPROVED_AT));
    expect(approveScenario(database, {
      scenarioId: CREATE_ID, expectedRevision: 1, expectedApprovalDigest: first?.approvalDigest ?? '', receiptId: 'receipt-1', external: facts, at: APPROVED_AT,
    })).toMatchObject({ ok: false, reason: 'SCENARIO_SIDE_EFFECTS_UNCONFIRMED' });
    expect(approveScenario(database, {
      scenarioId: CREATE_ID, expectedRevision: 1, expectedApprovalDigest: OTHER_DIGEST, receiptId: 'receipt-2', external: facts, at: APPROVED_AT,
    })).toMatchObject({ ok: false, reason: 'SCENARIO_APPROVAL_DIGEST_MISMATCH' });

    // 人が副作用を確かめて版を上げる（今の変更の口）。前の digest では承認できず、今の digest でだけ承認できる。
    expect(updateScenario(database, {
      scenarioId: CREATE_ID, expectedRevision: 1, draft: { ...create.draft, sideEffectConfirmations: ALL_CONFIRMED }, discovery: DISCOVERY, at: CHANGED_AT,
    })).toMatchObject({ ok: true, scenario: { revision: 2, state: 'DRAFT' } });
    expect(approveScenario(database, {
      scenarioId: CREATE_ID, expectedRevision: 2, expectedApprovalDigest: first?.approvalDigest ?? '', receiptId: 'receipt-3', external: facts, at: APPROVED_AT,
    })).toMatchObject({ ok: false, reason: 'SCENARIO_APPROVAL_DIGEST_MISMATCH' });
    const current = readScenarioApprovalStatus(database, CREATE_ID, facts, dateOfCompactUtcTimestamp(APPROVED_AT));
    expect(approveScenario(database, {
      scenarioId: CREATE_ID, expectedRevision: 2, expectedApprovalDigest: current?.approvalDigest ?? '', receiptId: 'receipt-4', external: facts, at: APPROVED_AT,
    })).toMatchObject({ ok: true, scenario: { state: 'APPROVED' } });
  });

  it('cannot save an update draft without a changed key (so it never reaches the approval), and binds the update to the saved create', () => {
    const plan = planOf();
    // OP-2（D10、規則 F）: 計画は変える鍵を決める（保存はしない。保存の口の守りは下で確かめるとおり変えない）。
    expect(plan.updates.map(({ status }) => status)).toEqual(['NEW']);
    const [create] = plan.creates;
    if (create?.status !== 'NEW') {
      throw new Error(`the create is ${create?.status}`);
    }
    expect(createScenario(database, { scenarioId: CREATE_ID, draft: create.draft, discovery: DISCOVERY, at: CREATED_AT })).toMatchObject({ ok: true });
    // 作る順: 登録を保存した後の文脈で、更新の台帳の案は、その登録（結び付く登録が 1 つ）。
    const { form } = apiScenarioFormOf({
      profileId: PROFILE_ID, candidate: UPDATE_CANDIDATE, context: contextOf(),
      scenarios: listScenarios(database, PROFILE_ID).map((scenario) => ({ scenarioId: scenario.scenarioId, kind: scenario.current.kind, pagePath: scenario.evidence.page.path })),
    });
    if (form === null) {
      throw new Error('the update has no form');
    }
    const preset = apiUpdateDraftPresetOf(form);
    expect(preset.ledger).toEqual({ value: CREATE_ID, origin: 'DETERMINED', ground: 'SINGLE_BOUND_LEDGER' });
    // 変える鍵を選ばない（すべて保つ）更新の下書きは、今の保存の口が拒み、何も書かない。
    const probe = UPDATE_CANDIDATE.submissionProbe as SubmissionProbeRecord;
    const base = apiScenarioDraftInputOf(PROFILE_ID, UPDATE_CANDIDATE, probe, { fieldNames: [], pageKeys: [], formPathTemplate: preset.formPathTemplate?.value ?? '' });
    const draft = {
      ...base,
      api: {
        ...(base['api'] as Record<string, unknown>), keptKeys: ['email', 'name'],
        ledger: { targetCreateScenarioId: CREATE_ID, formPathTemplate: preset.formPathTemplate?.value ?? '' },
      },
    };
    const saved = createScenario(database, { scenarioId: 'scenario-auto-update', draft, discovery: DISCOVERY, at: CREATED_AT });
    expect(saved).toMatchObject({ ok: false, reason: 'SCENARIO_DRAFT_INVALID' });
    expect(saved.ok ? [] : saved.draftErrors.map(({ code }) => code)).toEqual(['SCENARIO_UPDATE_NO_CHANGED_FIELD']);
    expect(listScenarios(database, PROFILE_ID).map(({ scenarioId }) => scenarioId)).toEqual([CREATE_ID]);
  });

  it('infers the expectation of the READ from a varying field after the inferred rules are attached', () => {
    const [create] = planOf().creates;
    if (create?.status !== 'NEW') {
      throw new Error(`the create is ${create?.status}`);
    }
    const created = createScenario(database, { scenarioId: CREATE_ID, draft: create.draft, discovery: DISCOVERY, at: CREATED_AT });
    if (!created.ok) {
      throw new Error('the create draft was not saved');
    }
    const inferred = inferRuleSetContent(created.scenario.current, created.scenario.evidence);
    const saved = saveRuleSetAndAttach(database, {
      ruleSetId: `rules-${CREATE_ID}`, scenarioId: CREATE_ID, expectedRevision: null, content: inferred.content,
      expectedScenarioRevision: created.scenario.revision, at: CHANGED_AT,
    });
    if (!saved.ruleSet.ok || saved.attachment === null || !saved.attachment.ok) {
      throw new Error(`the rules were not attached: ${JSON.stringify(saved)}`);
    }
    const { current, evidence } = saved.attachment.scenario;
    const varying = varyingFieldNamesOf(planRuleSet(saved.ruleSet.ruleSet, current, evidence));
    expect(inferredReadExpectationOf(current.fieldNames, varying))
      .toEqual({ value: { kind: 'TEXT_CONTAINS', fieldName: varying.find((name) => current.fieldNames.includes(name)) }, origin: 'INFERRED',
        ground: 'READ_EXPECTATION_FROM_VARYING_FIELD' });
    expect(varying.length).toBeGreaterThan(0);
  });

  it('does not make the drafts again once the rows have scenarios', () => {
    const [create] = planOf().creates;
    if (create?.status !== 'NEW') {
      throw new Error(`the create is ${create?.status}`);
    }
    expect(createScenario(database, { scenarioId: CREATE_ID, draft: create.draft, discovery: DISCOVERY, at: CREATED_AT })).toMatchObject({ ok: true });
    expect(planOf().creates).toEqual([{ status: 'EXISTING', row: expect.objectContaining({ kind: 'CREATE' }), scenarioId: CREATE_ID }]);
  });

  // D-10: 2 つのタブが、どちらも保存の前に計画を読んで押しても、同じ行の登録の下書きは 1 つだけ（後の方は既にあるものを返す）。
  it('makes one create draft when two tabs plan the same row before either saves', () => {
    const [first] = planOf().creates;
    const [second] = planOf().creates;
    if (first?.status !== 'NEW' || second?.status !== 'NEW') {
      throw new Error(`the creates are ${first?.status} and ${second?.status}`);
    }
    expect(createScenarioUnlessSameCandidate(database, { scenarioId: CREATE_ID, draft: first.draft, discovery: DISCOVERY, at: CREATED_AT }))
      .toMatchObject({ ok: true });
    expect(createScenarioUnlessSameCandidate(database, { scenarioId: `${CREATE_ID}-2`, draft: second.draft, discovery: DISCOVERY, at: CREATED_AT }))
      .toEqual({ existingScenarioId: CREATE_ID });
    expect(listScenarios(database, PROFILE_ID).map(({ scenarioId }) => scenarioId)).toEqual([CREATE_ID]);
  });
});

// PL-U の修正の 1 回目（設計書 `doc/design/2026-10-26-beaksight-plain-ui-design.md` 14.1 の U5 と判断）: 操作さがしの結果の古さは、
// `discovery-profile-freshness.ts` の 1 か所で決める。「書き込みも試す」の切り替え（モードを書き込みのモードにし、隔離の参照を変え、認証の設定を次の改訂に
// 結びつけ直す）だけで進んだ改訂は、保存した改訂の記録で確かめられれば、同じ改訂とみなす。ほかの変更が挟まれば、今どおり古い。書き込みの OK と今の改訂を
// 比べる判定（`PROFILE_REVISION_CHANGED`）は変えない。
describe('PL-U: the discovery result stays usable after the write mode switch only', () => {
  const SWITCH_PROFILE = 'example-switch';
  const SWITCH_JOB = 'job-switch-d1';
  const SWITCH_CREATE = 'scenario-switch-create';
  const SWITCH_DISCOVERY = { ...DISCOVERY, jobId: SWITCH_JOB } as DiscoveryDocument;
  const SWITCHED_REF = 'isolation-unverified-20261027';
  const SWITCHED_AT = new Date('2026-10-22T00:05:00Z');

  /** 読み取りのモードのサイトで操作さがしを 1 回した状態（改訂 1）。 */
  const setUpPassiveSite = (): void => {
    expect(createProfile(database, { ...testAuthProfile(SWITCH_PROFILE, MIN_PROFILE_REVISION), approvedServiceOrigins: [API_ORIGIN] },
      { resolveContext: resolveTestContext }).ok).toBe(true);
    expect(saveAuthSetup(database, { ...SETUP, profileId: SWITCH_PROFILE }, { resolveContext: resolveTestContext })).toMatchObject({ ok: true });
    expect(createStartingJob(database, {
      jobId: SWITCH_JOB, jobKind: 'DISCOVERY', profileId: SWITCH_PROFILE, profileRevision: MIN_PROFILE_REVISION, startNew: true, createdAt: DISCOVERED_AT,
    }, () => null)).toEqual({ ok: true });
    expect(recordLoginCheckFinished(database, SWITCH_JOB, 0, DISCOVERED_AT)).toBe(true);
    recordDiscoveryCandidates(database, {
      profileId: SWITCH_PROFILE, jobId: SWITCH_JOB, at: DISCOVERED_AT, entries: CANDIDATES.map(discoveryIndexEntryOf), readPagePaths: discoveryReadPagePaths(SWITCH_DISCOVERY),
    });
  };

  /** 次の改訂を、プロファイルと認証の設定の保存の部品で書く（「書き込みも試す」の切り替えと同じ書き方。`changes` は、その改訂の変更）。 */
  const saveNextRevision = (changes: Partial<SiteProfile>): void => {
    const stored = getProfile(database, SWITCH_PROFILE);
    if (stored === null) {
      throw new Error('the profile is missing');
    }
    const next = stored.profile.revision + 1;
    expect(saveProfileAndAuthSetup(database, {
      profile: { ...stored.profile, revision: next, ...changes },
      expectedRevision: stored.profile.revision,
      setup: { ...SETUP, profileId: SWITCH_PROFILE, profileRevision: next },
    }, { resolveContext: resolveTestContext, now: () => SWITCHED_AT })).toMatchObject({ ok: true });
  };
  const switchToWrite = (changes: Partial<SiteProfile> = {}): void =>
    saveNextRevision({ mode: 'TEST_APPROVED_WRITE', environmentEvidenceRef: SWITCHED_REF, ...changes });

  const switchedPlanOf = () => {
    const context = readScenarioDraftContext(database, SWITCH_PROFILE, SWITCH_JOB, null);
    if (context === null) {
      throw new Error('the draft context is not available');
    }
    return apiAutoDraftPlanOf({ profileId: SWITCH_PROFILE, candidates: CANDIDATES, context, scenarios: [] });
  };
  const switchedFactsOf = async (): Promise<ApprovalExternalFacts> => {
    const stored = getProfile(database, SWITCH_PROFILE);
    const external = stored === null ? null : await approvalExternalFactsOf(stored, {
      database, repositoryRoot: workDirectory, credentialStore: { readMetadata: () => Promise.resolve(null) },
    });
    if (external === null) {
      throw new Error('the external facts are not available');
    }
    return external;
  };
  /** 切り替えの後に、操作さがしをやり直さずに、下書きを保存し、副作用を確かめて OK を出す。 */
  const draftAndApprove = async (): Promise<void> => {
    const [create] = switchedPlanOf().creates;
    if (create?.status !== 'NEW') {
      throw new Error(`the create is ${create?.status ?? 'missing'}`);
    }
    const created = createScenario(database, { scenarioId: SWITCH_CREATE, draft: create.draft, discovery: SWITCH_DISCOVERY, at: CREATED_AT });
    if (!created.ok) {
      throw new Error(`the create draft was not saved: ${created.reason} ${JSON.stringify(created.draftErrors)}`);
    }
    expect(updateScenario(database, {
      scenarioId: SWITCH_CREATE, expectedRevision: 1, draft: { ...create.draft, sideEffectConfirmations: ALL_CONFIRMED }, discovery: SWITCH_DISCOVERY, at: CHANGED_AT,
    })).toMatchObject({ ok: true });
    const external = await switchedFactsOf();
    const status = readScenarioApprovalStatus(database, SWITCH_CREATE, external, dateOfCompactUtcTimestamp(APPROVED_AT));
    expect(status?.validity.approved === false ? status.validity.reasons : []).not.toContain('API_DISCOVERY_PROFILE_STALE');
    expect(approveScenario(database, {
      scenarioId: SWITCH_CREATE, expectedRevision: 2, expectedApprovalDigest: status?.approvalDigest ?? '', receiptId: 'receipt-switch', external, at: APPROVED_AT,
    })).toMatchObject({ ok: true, scenario: { state: 'APPROVED' } });
  };

  it('drafts, saves and approves from the discovery before the switch, without a new discovery', async () => {
    setUpPassiveSite();
    switchToWrite();
    await draftAndApprove();
    const approved = readScenarioApprovalStatus(database, SWITCH_CREATE, await switchedFactsOf(), dateOfCompactUtcTimestamp(APPROVED_AT));
    expect(approved?.validity).toMatchObject({ approved: true });
  });

  it('still treats the discovery as stale when another change comes with the switch', () => {
    setUpPassiveSite();
    // 承認したサービスのアドレスの一覧を変えた切り替え（型の Origin は一覧の番号なので、同じとみなさない）。
    switchToWrite({ approvedServiceOrigins: [API_ORIGIN, 'https://other-api.example.invalid'] });
    expect(switchedPlanOf().creates.map(({ status }) => status)).toEqual(['REJECTED']);
  });

  it('still treats the discovery as stale when the revision moved on after the switch for another reason', () => {
    setUpPassiveSite();
    switchToWrite();
    // 切り替えの後の、切り替えでない改訂（隔離の参照だけを変えた編集も、切り替えではない）。
    saveNextRevision({ environmentEvidenceRef: 'evidence/example-test-env/isolation-check-2' });
    expect(switchedPlanOf().creates.map(({ status }) => status)).toEqual(['REJECTED']);
  });

  it('makes the OK invalid as before when the revision moves on after the OK', async () => {
    setUpPassiveSite();
    switchToWrite();
    await draftAndApprove();
    saveNextRevision({});
    const status = readScenarioApprovalStatus(database, SWITCH_CREATE, await switchedFactsOf(), dateOfCompactUtcTimestamp(APPROVED_AT));
    expect(status?.validity).toMatchObject({ approved: false });
    expect(status?.validity.approved === false ? status.validity.reasons : [])
      .toEqual(expect.arrayContaining(['PROFILE_REVISION_CHANGED', 'API_DISCOVERY_PROFILE_STALE']));
  });

  // PL-F（安全のレビュー PL-REV の Minor 4）: レビューの実験で安全の側だった場面を固定する（今のコードで最初から PASS する、今の守りを固定するテスト）。
  it('treats the discovery as stale after a switch, a switch back and another switch', () => {
    setUpPassiveSite();
    switchToWrite();
    saveNextRevision({ mode: 'TEST_AUTH_PASSIVE' });
    switchToWrite();
    expect(getProfile(database, SWITCH_PROFILE)?.profile.revision).toBe(MIN_PROFILE_REVISION + 3);
    expect(switchedPlanOf().creates.map(({ status }) => status)).toEqual(['REJECTED']);
  });

  it('treats the discovery as stale when the record of a revision between the discovery and now is missing', () => {
    setUpPassiveSite();
    switchToWrite();
    expect(switchedPlanOf().creates.map(({ status }) => status)).toEqual(['NEW']);
    // 操作さがしのときの改訂の記録が欠けると、切り替えだけかを確かめられない（fail-closed）。
    withWriteTransaction(database, (connection) => {
      connection.prepare('DELETE FROM profile_revisions WHERE profile_id = ? AND revision = ?').run(SWITCH_PROFILE, MIN_PROFILE_REVISION);
    });
    expect(switchedPlanOf().creates.map(({ status }) => status)).toEqual(['REJECTED']);
  });

  it('treats the discovery as stale when only the isolation reference was changed before the switch', () => {
    setUpPassiveSite();
    // 切り替えの前の、隔離の参照だけを変えた改訂（切り替えではない）。
    saveNextRevision({ environmentEvidenceRef: 'evidence/example-test-env/isolation-check-9' });
    switchToWrite();
    expect(switchedPlanOf().creates.map(({ status }) => status)).toEqual(['REJECTED']);
  });

  it('makes the OK invalid when the site is switched back and switched again after the OK', async () => {
    setUpPassiveSite();
    switchToWrite();
    await draftAndApprove();
    saveNextRevision({ mode: 'TEST_AUTH_PASSIVE' });
    switchToWrite();
    const status = readScenarioApprovalStatus(database, SWITCH_CREATE, await switchedFactsOf(), dateOfCompactUtcTimestamp(APPROVED_AT));
    expect(status?.validity).toMatchObject({ approved: false });
    expect(status?.validity.approved === false ? status.validity.reasons : [])
      .toEqual(expect.arrayContaining(['PROFILE_REVISION_CHANGED', 'API_DISCOVERY_PROFILE_STALE']));
  });
});

// LU-7（設計書 `2026-11-02-beaksight-list-row-update-design.md` 5.4 の 4、`2026-10-27-beaksight-one-pass-flow-design.md` 4.1 の R1）: 一覧の行の「編集」から開いた
// 窓の保存（probe の記録に名前のある開き手）の更新を、登録を保存した後に、チェックの保存と同じ部品（`draftUpdateForCreate`）で自動の下書きにし、今の保存の口で
// 保存して、チェックの範囲の承認（`approveForCheck`）まで通す。A_FILTER（`?id=eq.N`）と A_PATH（`/members/N`）の両方。
describe('LU-7: the automatic draft of a list row update saved and approved through the current store', () => {
  const LIST_PROFILE = 'example-list-autodraft';
  const LIST_JOB = 'job-list-auto-d1';
  const LIST_PATH = '/admin/members';
  const LIST_CREATE_ID = 'scenario-list-auto-create';
  const READ_CHECK_ID = 'rc-list-auto';
  const OPENER_DIGEST = `sha256:${'1'.repeat(64)}`;
  const clock = (): string => CREATED_AT;

  /** 一覧の画面の、行の開き手を押した後の窓の保存（probe の記録に開き手）。 */
  const listUpdateOf = (url: string, hasName = true): DiscoveryCandidate => ({
    ...candidateOf(sampleButton({ page: { origin: TEST_ORIGIN, path: LIST_PATH }, submitterText: '保存', jsBinding: { ...NO_JS_BINDING, submitter: ['click'] } })),
    submissionProbe: observedSubmissionProbeOf({
      shapes: [apiRequestShapeOf({
        method: 'PATCH', resourceType: 'fetch', url, origin: { kind: 'APPROVED_API', index: 0 },
        headers: { 'content-type': 'application/json', prefer: 'return=representation' },
        body: { kind: 'TEXT', text: JSON.stringify({ name: MARKERS[0], email: MARKERS[1] }) },
      }, { pagePath: LIST_PATH, markers: MARKERS })],
      nonReadRequestCount: 1, readRequestCount: 0, unrecordedShapeCount: 0,
    }, { filledFieldCount: 2, skippedFieldCount: 0 }, INPUT_FIELDS, ['保存'], submissionProbeOpenerOf(OPENER_DIGEST, hasName, ['編集'])),
  });

  /** 一覧の行の更新のあるサイトで、操作さがしを 1 回した状態。登録の下書きを保存し、照合の READ（`{id}` の画面）を結び、推した入れる値の決まりを付ける。 */
  /** 台帳の照合の READ の定義の画面（`{id}` の型の画面か、LU-7 fix round 2: 一覧の画面だけ）。 */
  const TEMPLATE_READ_PATH = '/admin/members/{id}';
  /** 登録の候補の下書きを保存し、照合の READ（メールアドレス）を結び、推した入れる値の決まりを付ける。 */
  const saveListCreate = (discovery: DiscoveryDocument, candidate: DiscoveryCandidate, scenarioId: string): void => {
    const context = readScenarioDraftContext(database, LIST_PROFILE, LIST_JOB, null);
    if (context === null) {
      throw new Error('the draft context is not available');
    }
    const candidates = mergeDiscoveryCandidates(discoveryCandidatesOf(discovery));
    const create = apiAutoDraftPlanOf({ profileId: LIST_PROFILE, candidates, context, scenarios: [] }).creates
      .find(({ row }) => row.candidate.identityDigest === candidate.identityDigest);
    if (create?.status !== 'NEW') {
      throw new Error(`the create is ${create?.status ?? 'missing'}`);
    }
    const created = createScenario(database, {
      scenarioId, discovery, at: CREATED_AT, draft: {
        ...create.draft,
        verification: {
          resultJudgement: null, recordId: null,
          readVerification: { readCheckId: READ_CHECK_ID, revision: 1, bindings: [], expectations: [{ kind: 'TEXT_CONTAINS', fieldName: 'email' }] },
        },
      },
    });
    if (!created.ok) {
      throw new Error(`the create draft was not saved: ${created.reason} ${JSON.stringify(created.draftErrors)}`);
    }
    expect(attachInferredRules(database, created.scenario, clock).rejection).toBeNull();
  };
  const setUpListSite = async (
    update: DiscoveryCandidate,
    readPagePath = TEMPLATE_READ_PATH,
    others: readonly DiscoveryCandidate[] = [],
  ): Promise<{ readonly discovery: DiscoveryDocument; readonly external: ApprovalExternalFacts }> => {
    const candidates = mergeDiscoveryCandidates([CREATE_CANDIDATE, ...others, update]);
    const discovery = { ...DISCOVERY, jobId: LIST_JOB, pages: [CREATE_CANDIDATE, ...others, update].map(pageOf) } as DiscoveryDocument;
    expect(createProfile(database, { ...testWriteProfile(LIST_PROFILE, MIN_PROFILE_REVISION), approvedServiceOrigins: [API_ORIGIN] },
      { resolveContext: resolveTestContext }).ok).toBe(true);
    expect(saveAuthSetup(database, { ...SETUP, profileId: LIST_PROFILE }, { resolveContext: resolveTestContext })).toMatchObject({ ok: true });
    expect(createStartingJob(database, {
      jobId: LIST_JOB, jobKind: 'DISCOVERY', profileId: LIST_PROFILE, profileRevision: MIN_PROFILE_REVISION, startNew: true, createdAt: DISCOVERED_AT,
    }, () => null)).toEqual({ ok: true });
    expect(recordLoginCheckFinished(database, LIST_JOB, 0, DISCOVERED_AT)).toBe(true);
    recordDiscoveryCandidates(database, {
      profileId: LIST_PROFILE, jobId: LIST_JOB, at: DISCOVERED_AT, entries: candidates.map(discoveryIndexEntryOf), readPagePaths: discoveryReadPagePaths(discovery),
    });
    expect(createReadCheck(database, {
      readCheckId: READ_CHECK_ID, profileId: LIST_PROFILE,
      definition: { targetPagePath: readPagePath, parameters: {}, expectations: [{ kind: 'ROW_COUNT_AT_LEAST', count: 1 }] }, at: DISCOVERED_AT,
    })).toMatchObject({ ok: true });
    saveListCreate(discovery, CREATE_CANDIDATE, LIST_CREATE_ID);
    const stored = getProfile(database, LIST_PROFILE);
    const external = stored === null ? null : await approvalExternalFactsOf(stored, {
      database, repositoryRoot: workDirectory, credentialStore: { readMetadata: () => Promise.resolve(null) },
    });
    if (external === null) {
      throw new Error('the external facts are not available');
    }
    return { discovery, external };
  };

  for (const [form, url, filterName, readPagePath] of [
    ['A_FILTER', `${API_ORIGIN}/rest/v1/members?id=eq.4&select=*`, 'id', TEMPLATE_READ_PATH],
    ['A_PATH', `${API_ORIGIN}/rest/v1/members/4`, null, TEMPLATE_READ_PATH],
    // LU-7 fix round 2: 台帳の照合の READ が一覧の画面の定義だけ（一覧しかないサイト）。
    ['A_FILTER, the list page READ only', `${API_ORIGIN}/rest/v1/members?id=eq.4&select=*`, 'id', LIST_PATH],
    ['A_PATH, the list page READ only', `${API_ORIGIN}/rest/v1/members/4`, null, LIST_PATH],
  ] as const) {
    it(`drafts the list row update for the saved create, saves it and approves it within the check (${form})`, async () => {
      const update = listUpdateOf(url);
      const { discovery, external } = await setUpListSite(update, readPagePath);
      // 点検の連鎖と同じ順: チェックの保存が登録を承認した（副作用の確認を兼ねる）後に、その台帳に結ぶ更新を作る。
      expect(approveForCheck(database, [LIST_CREATE_ID], external, clock)).toEqual({ ok: true });
      const updateId = draftUpdateForCreate({ database, profileId: LIST_PROFILE, discovery, clock }, LIST_CREATE_ID);
      if (updateId === null) {
        throw new Error('the list row update was not drafted');
      }
      const saved = readScenario(database, updateId);
      expect(saved?.current).toMatchObject({ kind: 'UPDATE', fieldNames: ['name'] });
      expect(saved?.current.api).toMatchObject({
        filterName,
        ledger: { targetCreateScenarioId: LIST_CREATE_ID, formPathTemplate: LIST_PATH, listRow: { listPagePath: LIST_PATH, openerIdentityDigest: OPENER_DIGEST, rowKeyField: 'email' } },
      });
      expect(saved?.current.api?.keptKeys?.map(({ key }) => key)).toEqual(['email']);
      expect(saved?.current.api?.templatedIdentityDigest).toBeUndefined();
      // 照合の READ は台帳の定義の写し（一覧の画面なら照合の専用の印つき）。期待は変える欄の「本文が含む」。
      expect(saved?.current.verification.readVerification).toEqual({
        readCheckId: READ_CHECK_ID, revision: 1, bindings: [], expectations: [{ kind: 'TEXT_CONTAINS', fieldName: 'name' }],
        ...(readPagePath === LIST_PATH ? { verificationOnly: true } : {}),
      });
      expect(approveForCheck(database, [LIST_CREATE_ID, updateId], external, clock)).toEqual({ ok: true });
      expect(readScenario(database, LIST_CREATE_ID)?.state).toBe('APPROVED');
      expect(readScenario(database, updateId)?.state).toBe('APPROVED');
    });
  }

  // 選んだ範囲の書き込みの設計書（`doc/design/2026-11-30-beaksight-selected-write-guarantee-design.md`）の束 1。
  const draftFacts = (discovery: DiscoveryDocument) => ({ database, profileId: LIST_PROFILE, discovery, clock });

  describe('DEF-351 (B1): the update of a separate edit page whose create is verified on the list page', () => {
    it('verifies the update on the same list page with a value that differs each run, and approves it', async () => {
      const { discovery, external } = await setUpListSite(UPDATE_CANDIDATE, LIST_PATH);
      const updateId = draftUpdateForCreate(draftFacts(discovery), LIST_CREATE_ID) ?? '';
      const saved = readScenario(database, updateId);
      expect(saved?.current.api?.ledger).toEqual({ targetCreateScenarioId: LIST_CREATE_ID, formPathTemplate: '/admin/members/{id}/edit' });
      expect(saved?.current.verification.readVerification).toEqual({
        readCheckId: READ_CHECK_ID, revision: 1, bindings: [], expectations: [{ kind: 'TEXT_CONTAINS', fieldName: 'name' }], verificationOnly: true,
      });
      // 一覧には前の登録が並ぶので、変える欄の値は毎回違う（許可の発行と同じ判定を通る）。
      const rules = readLatestRuleSet(database, updateId);
      if (saved === null || rules === null) {
        throw new Error('the update or its rules are missing');
      }
      expect(uniqueEachRunFieldNamesOf(planRuleSet(rules.ruleSet, saved.current, saved.evidence))).toEqual(['name']);
      expect(approveForCheck(database, [LIST_CREATE_ID, updateId], external, clock)).toEqual({ ok: true });
      expect(readUpdateVerificationRejection(database, updateId)).toBeNull();
    });

    it('does not approve an update without a verification, and drafts the existing one again', async () => {
      const { discovery, external } = await setUpListSite(UPDATE_CANDIDATE, LIST_PATH);
      const updateId = draftUpdateForCreate(draftFacts(discovery), LIST_CREATE_ID) ?? '';
      const good = readScenario(database, updateId);
      // 前に作った、照合のない更新。
      const probe = UPDATE_CANDIDATE.submissionProbe as SubmissionProbeRecord;
      const base = apiScenarioDraftInputOf(LIST_PROFILE, UPDATE_CANDIDATE, probe, { fieldNames: ['name'], pageKeys: [], formPathTemplate: '/admin/members/{id}/edit' });
      const emptied = updateScenario(database, {
        scenarioId: updateId, expectedRevision: good?.revision ?? 0, discovery, at: CREATED_AT,
        draft: {
          ...base,
          api: { ...(base['api'] as Record<string, unknown>), keptKeys: ['email'], ledger: { targetCreateScenarioId: LIST_CREATE_ID, formPathTemplate: '/admin/members/{id}/edit' } },
        },
      });
      expect(emptied).toMatchObject({ ok: true });
      expect(approveForCheck(database, [updateId], external, clock)).toEqual({ ok: false, reason: 'APPROVAL_REJECTED' });
      expect(readUpdateVerificationRejection(database, updateId)).toBe('VERIFICATION_SPEC_MISSING');
      expect(readScenario(database, updateId)?.state).toBe('DRAFT');

      expect(draftUpdateForCreate(draftFacts(discovery), LIST_CREATE_ID)).toBe(updateId);
      expect(readUpdateVerificationRejection(database, updateId)).toBeNull();
      expect(approveForCheck(database, [LIST_CREATE_ID, updateId], external, clock)).toEqual({ ok: true });
    });

    it('drafts again an update still verified on its own edit page after the create moved to the list page (REV-WRITE1 I-1)', async () => {
      const { discovery } = await setUpListSite(buttonOf('/admin/members/1', 'PATCH', `${API_ORIGIN}/rest/v1/members?id=eq.1&select=*`), TEMPLATE_READ_PATH);
      const updateId = draftUpdateForCreate(draftFacts(discovery), LIST_CREATE_ID) ?? '';
      const readOf = (scenarioId: string) => readScenario(database, scenarioId)?.current.verification.readVerification;
      expect(readOf(updateId)?.readCheckId).toBe(READ_CHECK_ID);
      expect(updatesToRedraftOf(database, LIST_PROFILE).size).toBe(0);
      expect(createReadCheck(database, {
        readCheckId: 'rc-list-page', profileId: LIST_PROFILE, at: CREATED_AT,
        definition: { targetPagePath: LIST_PATH, parameters: {}, expectations: [{ kind: 'ROW_COUNT_AT_LEAST', count: 1 }] },
      })).toMatchObject({ ok: true });
      const create = readScenario(database, LIST_CREATE_ID);
      const context = readScenarioDraftContext(database, LIST_PROFILE, LIST_JOB, null);
      const plan = context === null ? undefined
        : apiAutoDraftPlanOf({ profileId: LIST_PROFILE, candidates: mergeDiscoveryCandidates(discoveryCandidatesOf(discovery)), context, scenarios: [] }).creates[0];
      expect(updateScenario(database, {
        scenarioId: LIST_CREATE_ID, expectedRevision: create?.revision ?? 0, discovery, at: CREATED_AT,
        draft: {
          ...(plan?.status === 'NEW' ? plan.draft : {}),
          verification: {
            resultJudgement: null, recordId: null,
            readVerification: { readCheckId: 'rc-list-page', revision: 1, bindings: [], expectations: [{ kind: 'TEXT_CONTAINS', fieldName: 'email' }], verificationOnly: true },
          },
        },
      })).toMatchObject({ ok: true });
      expect([...updatesToRedraftOf(database, LIST_PROFILE)]).toEqual([updateId]);
      expect(draftUpdateForCreate(draftFacts(discovery), LIST_CREATE_ID)).toBe(updateId);
      expect(readOf(updateId)).toMatchObject({ readCheckId: 'rc-list-page', verificationOnly: true });
      expect(updatesToRedraftOf(database, LIST_PROFILE).size).toBe(0);
    });

    // D-10: 2 つのタブが、どちらも保存の前に計画を読んで押しても、同じ台帳に結ぶ同じ行の更新の下書きは 1 つだけ（後の方は既にあるものを返す）。
    it('makes one update draft when two tabs plan the same row before either saves', async () => {
      const { discovery } = await setUpListSite(UPDATE_CANDIDATE, LIST_PATH);
      const context = readScenarioDraftContext(database, LIST_PROFILE, LIST_JOB, null);
      if (context === null) {
        throw new Error('the draft context is not available');
      }
      const updatePlanOf = () => apiAutoDraftPlanOf({
        profileId: LIST_PROFILE, candidates: mergeDiscoveryCandidates(discoveryCandidatesOf(discovery)), context,
        scenarios: autoDraftScenarioFactsOf(database, LIST_PROFILE),
      }).updates[0];
      const [first, second] = [updatePlanOf(), updatePlanOf()];
      if (first?.status !== 'NEW' || second?.status !== 'NEW') {
        throw new Error(`the updates are ${first?.status} and ${second?.status}`);
      }
      const made = apiUpdateAutoDraftOf(draftFacts(discovery), first, context, true);
      expect(made.status).toBe('CREATED');
      expect(apiUpdateAutoDraftOf(draftFacts(discovery), second, context, true)).toMatchObject({ status: 'EXISTING', scenarioId: made.scenarioId });
      expect(listScenarios(database, LIST_PROFILE).map(({ scenarioId }) => scenarioId).sort()).toEqual([LIST_CREATE_ID, made.scenarioId].sort());
    });

    it('drafts no update that cannot be verified', async () => {
      // 編集の画面が、登録を確かめる一覧の画面の下にない。
      const { discovery } = await setUpListSite(buttonOf('/admin/people/1/edit', 'PATCH', `${API_ORIGIN}/rest/v1/members?id=eq.1&select=*`), LIST_PATH);
      expect(draftUpdateForCreate(draftFacts(discovery), LIST_CREATE_ID)).toBeNull();
      expect(listScenarios(database, LIST_PROFILE).map(({ scenarioId }) => scenarioId)).toEqual([LIST_CREATE_ID]);
    });
  });

  describe('DEF-352 (B2): the update is bound to the create being made', () => {
    const SECOND_CREATE = buttonOf('/admin/members/quick-new', 'POST', `${API_ORIGIN}/rest/v1/members?select=*`);
    const SECOND_ID = 'scenario-list-auto-create-2';

    it.each(['DRAFT', 'APPROVED', 'REVOKED'] as const)('drafts one update for each create of the same table when another create is %s', async (state) => {
      const { discovery, external } = await setUpListSite(UPDATE_CANDIDATE, TEMPLATE_READ_PATH, [SECOND_CREATE]);
      saveListCreate(discovery, SECOND_CREATE, SECOND_ID);
      if (state !== 'DRAFT') {
        expect(approveForCheck(database, [SECOND_ID], external, clock)).toEqual({ ok: true });
      }
      if (state === 'REVOKED') {
        const approved = readScenario(database, SECOND_ID);
        expect(revokeScenarioApproval(database, { scenarioId: SECOND_ID, expectedRevision: approved?.revision ?? 0, receiptId: 'receipt-second', at: CREATED_AT }).ok).toBe(true);
      }
      const ledgerOf = (updateId: string | null) => readScenario(database, updateId ?? '')?.current.api?.ledger?.targetCreateScenarioId;
      const first = draftUpdateForCreate(draftFacts(discovery), LIST_CREATE_ID);
      const second = draftUpdateForCreate(draftFacts(discovery), SECOND_ID);
      expect([ledgerOf(first), ledgerOf(second)]).toEqual([LIST_CREATE_ID, SECOND_ID]);
      expect(draftUpdateForCreate(draftFacts(discovery), LIST_CREATE_ID)).toBe(first);
    });
  });

  it('does not draft the update from an opener without a name (D3)', async () => {
    const { discovery, external } = await setUpListSite(listUpdateOf(`${API_ORIGIN}/rest/v1/members?id=eq.4&select=*`, false));
    expect(approveForCheck(database, [LIST_CREATE_ID], external, clock)).toEqual({ ok: true });
    expect(draftUpdateForCreate({ database, profileId: LIST_PROFILE, discovery, clock }, LIST_CREATE_ID)).toBeNull();
    expect(listScenarios(database, LIST_PROFILE).map(({ scenarioId }) => scenarioId)).toEqual([LIST_CREATE_ID]);
  });
});
