/**
 * 選んだ範囲の書き込みの設計書（`doc/design/2026-11-30-beaksight-selected-write-guarantee-design.md`）の束 1: 「登録・更新を試せる画面」の一覧の行のもとと、
 * チェックの保存・点検の始めの下書き。管理データは一時のフォルダの本物、操作さがしの文書は合成の値（画面のサーバ・ブラウザは起動しない。サイトに接続しない）。
 * - DEF-355（B5）: 行の更新の有無は、同じ表の更新だけで決める。
 * - DEF-358（B8）: 同じボタンで送信の形が 2 つの行は、行の鍵が違い、チェックした行の形の手順を作る。
 * - DEF-351（B1）: 確かめられない更新は試さないことが行に出る。点検の始めに、承認済みでも確かめられない更新は作り直す。
 * 束 3:
 * - DEF-356（B6）: 操作さがしで一度見つからなかった更新は、承認を取り消さず、次に同じ中身で見つかれば、また有効になる。中身が変わった更新だけを取り消し、登録は残す。
 * - DEF-357（B7）: 操作さがしで押せなかった（型を見ていない）画面は、行を消さずに理由を出し、チェックを外さない。型が変わった画面は、今のとおり取り消す。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalExternalFactsOf } from '../../../src/control/approval-external-facts.js';
import { listScenarios, readScenarioApprovalStatus, readUpdateVerificationRejection } from '../../../src/control/approval/scenario-store.js';
import { discoveryIndexEntryOf, recordDiscoveryCandidates } from '../../../src/control/job/discovery-index-store.js';
import { createStartingJob, recordLoginCheckFinished } from '../../../src/control/job/job-store.js';
import { dropApprovedUpdateVerification } from '../../../tests/helpers/control-data-test-writes.js';
import type { WriteScreensView } from '../src/server/write-screen-functions';
import { MIN_PROFILE_REVISION } from '../../../src/control/contracts.js';
import { saveAuthSetup } from '../../../src/control/store/auth-setup-store.js';
import { closeControlDatabase, openControlDatabase, type ControlDatabase } from '../../../src/control/store/control-database.js';
import { resolveControlDatabasePath } from '../../../src/control/store/database-path.js';
import { createProfile, getProfile } from '../../../src/control/store/profile-store.js';
import { apiRequestShapeOf } from '../../../src/core/api-request-shape.js';
import type { DiscoveryCandidate } from '../../../src/discovery/candidate-contracts.js';
import {
  DISCOVERY_ARTIFACT_SCHEMA_VERSION,
  discoveryReadPagePaths,
  mergeDiscoveryCandidates,
  type DiscoveryDocument,
} from '../../../src/discovery/discovery-result.js';
import { notObservedSubmissionProbeOf, observedSubmissionProbeOf, type SubmissionProbeInputField } from '../../../src/discovery/submission-probe-contracts.js';
import { candidateOf } from '../../../tests/unit/approval-samples.js';
import { FORM_NAVIGATION_SETUP_ITEMS } from '../../../tests/helpers/auth-setup-samples.js';
import { listReadChecks } from '../../../src/control/job/read-check-store.js';
import { NO_CONSTRAINTS, NO_JS_BINDING, sampleButton, sampleField, sampleForm } from '../../../tests/unit/discovery-candidate-samples.js';
import { TEST_ORIGIN, TEST_TARGET_PATH, resolveTestContext, testWriteProfile } from '../../../tests/integration/control-profile-fixtures.js';

const held = vi.hoisted(() => ({ database: null as unknown, discovery: null as unknown, root: '', linkPaths: [] as readonly string[] }));
vi.mock('../src/server/control-store', () => ({ localUiStore: () => held.database }));
vi.mock('../src/server/discovery-documents', async () => {
  const lookup = await import('../../../src/control/discovery-candidate-lookup.js');
  return { mergedCandidatesOf: lookup.mergedDiscoveryCandidatesOf, readDiscoveryDocuments: () => Promise.resolve({ latest: held.discovery }) };
});
vi.mock('../src/server/artifact-files', () => ({ readLatestAuditStageLinkUrls: () => Promise.resolve([]) }));
vi.mock('../src/server/read-check-page-context', () => ({
  readCheckPageContextOf: () => ({
    startUrl: 'https://test.example.invalid/admin', allowedOrigins: ['https://test.example.invalid'], approvedTestOrigins: ['https://test.example.invalid'],
    excludedPathPrefixes: ['/admin/logout'], auditPathPrefixes: [], sessionLostPathPrefix: null,
  }),
  readCheckPagePathsOf: (document: { readonly pages: readonly { readonly record: { readonly location: { readonly path: string } } }[] }) =>
    document.pages.map(({ record }) => record.location.path),
  auditLinkPagePathsOf: () => held.linkPaths,
}));
vi.mock('../src/server/start-check-inputs', () => ({
  readProfileStart: (profileId: string) => Promise.resolve({ stored: getProfile(held.database as ControlDatabase, profileId) }),
}));
vi.mock('../src/server/request-validation', () => ({ requestOf: () => (value: unknown) => value }));
// Server Function は、画面のサーバの経路を通さずに、処理だけを直接呼ぶ。
vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: (fn: unknown) => fn,
  createServerFn: () => ({ validator: () => ({ handler: (fn: unknown) => fn }) }),
}));
vi.mock('../src/server/audit-jobs', () => ({ localUiAuditJobs: () => ({ getAuditJob: () => null }) }));
vi.mock('../src/server/write-results', () => ({ writePrecheckDetailOfJob: () => Promise.resolve(null) }));
vi.mock('../src/server/target-config', () => ({ loadTargetContext: () => Promise.resolve({ context: undefined }) }));
vi.mock('../src/server/write-mode-switch', () => ({ localUiWriteModeSwitchDependencies: () => ({}), switchToWriteMode: () => ({ ok: true }) }));
vi.mock('../src/server/scenario-facts', () => ({
  approvalExternalFactsOf: (stored: NonNullable<ReturnType<typeof getProfile>>) => approvalExternalFactsOf(stored, {
    database: held.database as ControlDatabase, repositoryRoot: held.root, credentialStore: { readMetadata: () => Promise.resolve(null) },
  }),
}));

const { draftScreenForCheck, scenarioAutoDraftScreensOf } = await import('../src/server/scenario-autodraft-functions');
const { redraftCheckedScreensOnChainStart, saveWriteScreenCheckFn, writeScreensFn } = await import('../src/server/write-screen-functions');
type Handler<Request, Result> = (input: { readonly data: Request }) => Promise<Result>;
const saveCheck = saveWriteScreenCheckFn as unknown as Handler<{ profileId: string; rowKey: string; checked: boolean; mayNotifyShown: boolean }, unknown>;
const listScreens = writeScreensFn as unknown as Handler<{ profileId: string }, WriteScreensView | null>;

const PROFILE_ID = 'example-write-rows';
const JOB_ID = 'job-write-rows-d1';
const API_ORIGIN = 'https://api.example.invalid';
const AT = '20261130000000';
const MARKERS = ['bsprobe00000000000a', 'bsprobe00000000000b@example.invalid'];
const FIELDS: readonly SubmissionProbeInputField[] = [
  { name: 'name', selector: '#name', type: 'text', marker: 0 },
  { name: 'email', selector: '#member-email', type: 'email', marker: 1 },
];

/** 保存のボタンの候補（`table` の表へ送る API の形）。 */
const saveOf = (path: string, method: string, table: string, extra: Readonly<Record<string, string>> = {}): DiscoveryCandidate => ({
  ...candidateOf(sampleButton({ page: { origin: TEST_ORIGIN, path }, submitterText: '保存', jsBinding: { ...NO_JS_BINDING, submitter: ['click'] } })),
  submissionProbe: observedSubmissionProbeOf({
    shapes: [apiRequestShapeOf({
      method, resourceType: 'fetch', url: `${API_ORIGIN}/rest/v1/${table}`, origin: { kind: 'APPROVED_API', index: 0 },
      headers: { 'content-type': 'application/json', prefer: 'return=representation' },
      body: { kind: 'TEXT', text: JSON.stringify({ name: MARKERS[0], email: MARKERS[1], ...extra }) },
    }, { pagePath: path, markers: MARKERS })],
    nonReadRequestCount: 1, readRequestCount: 0, unrecordedShapeCount: 0,
  }, { filledFieldCount: FIELDS.length, skippedFieldCount: 0 }, FIELDS),
});
const MEMBER_CREATE = saveOf('/admin/members/new', 'POST', 'members?select=*');
const MEMBER_UPDATE = saveOf('/admin/members/1/edit', 'PATCH', 'members?id=eq.1&select=*');
/** 同じ送信の、送信先を書かない form の候補（`maxlength` は名前の欄の長さの制約）。 */
const formOf = (save: DiscoveryCandidate, maxlength: string | null = null): DiscoveryCandidate => ({
  ...candidateOf(sampleForm({
    page: save.page, submitterText: '保存', formMethod: 'GET', action: { ...save.page, queryNames: [] }, jsBinding: { ...NO_JS_BINDING, form: ['submit'] },
    fields: [sampleField('name', 'text', { constraints: { ...NO_CONSTRAINTS, maxlength } }), sampleField('email', 'email')],
  })),
  ...(save.submissionProbe === undefined ? {} : { submissionProbe: save.submissionProbe }),
});
const GROUP_CREATE = saveOf('/admin/groups/new', 'POST', 'groups?select=*');
const GROUP_UPDATE = saveOf('/admin/groups/1/edit', 'PATCH', 'groups?id=eq.1&select=*');

let workDirectory = '';
let database: ControlDatabase;

/** 操作さがしを 1 回した状態にする。 */
const discover = (found: readonly DiscoveryCandidate[], jobId: string = JOB_ID): void => {
  const discovery = {
    schemaVersion: DISCOVERY_ARTIFACT_SCHEMA_VERSION, jobId, runId: 'RUN-000001', startedAt: AT, finishedAt: AT, runStatus: 'COMPLETE',
    endReason: 'COMPLETED', maxPages: 10, omittedUnreadPages: 0,
    pages: found.map((candidate) => ({
      url: `${TEST_ORIGIN}${candidate.page.path}`, state: 'READ', blockedRequests: 0,
      record: { location: candidate.page, incompleteReasons: [], candidates: [candidate] },
    })),
  } as unknown as DiscoveryDocument;
  expect(createStartingJob(database, { jobId, jobKind: 'DISCOVERY', profileId: PROFILE_ID, profileRevision: MIN_PROFILE_REVISION, startNew: true, createdAt: AT }, () => null))
    .toEqual({ ok: true });
  expect(recordLoginCheckFinished(database, jobId, 0, AT)).toBe(true);
  recordDiscoveryCandidates(database, {
    profileId: PROFILE_ID, jobId, at: AT, entries: mergeDiscoveryCandidates(found).map(discoveryIndexEntryOf), readPagePaths: discoveryReadPagePaths(discovery),
  });
  held.discovery = discovery;
};
const rows = async () => await scenarioAutoDraftScreensOf(PROFILE_ID) ?? [];

beforeEach(() => {
  workDirectory = mkdtempSync(join(tmpdir(), 'beaksight-write-rows-'));
  database = openControlDatabase(resolveControlDatabasePath(workDirectory));
  held.database = database;
  held.root = workDirectory;
  held.linkPaths = [];
  mkdirSync(dirname(join(workDirectory, TEST_TARGET_PATH)), { recursive: true });
  writeFileSync(join(workDirectory, TEST_TARGET_PATH), '{}', 'utf8');
  expect(createProfile(database, { ...testWriteProfile(PROFILE_ID, MIN_PROFILE_REVISION), approvedServiceOrigins: [API_ORIGIN] }, { resolveContext: resolveTestContext }).ok).toBe(true);
  expect(saveAuthSetup(database, {
    ...FORM_NAVIGATION_SETUP_ITEMS, profileId: PROFILE_ID, profileRevision: MIN_PROFILE_REVISION, loginStartUrl: `${TEST_ORIGIN}/admin/login`,
    loginPostEndpoints: [{ origin: TEST_ORIGIN, path: '/admin/login' }], successCondition: { pathPrefix: '/admin/dashboard', selector: null },
    sessionLostCondition: { pathPrefix: null }, excludedPaths: ['/admin/logout'], auditPathPrefixes: ['/admin/'], maxLoginAttempts: 2, allowedIdpOrigins: [],
    automatedLogin: null,
  }, { resolveContext: resolveTestContext })).toMatchObject({ ok: true });
});

afterEach(() => {
  closeControlDatabase(database);
  rmSync(workDirectory, { recursive: true, force: true });
});

describe('DEF-355 (B5): the update line of a row looks only at the updates of the same table', () => {
  it('finds no update for a create when only another table has one', async () => {
    discover([MEMBER_CREATE, GROUP_CREATE, GROUP_UPDATE]);
    expect((await rows()).map(({ pagePath, updatePossible, updateFound }) => [pagePath, updatePossible, updateFound])).toEqual([
      ['/admin/members/new', false, false], ['/admin/groups/new', true, true],
    ]);
  });
});

describe('DEF-358 (B8): the rows of one button with two request shapes', () => {
  it('has a key for each row, and drafts the create of the checked row', async () => {
    const other = { ...MEMBER_CREATE, submissionProbe: saveOf('/admin/members/new', 'POST', 'member_requests?select=*').submissionProbe } as DiscoveryCandidate;
    discover([MEMBER_CREATE, other]);
    const listed = await rows();
    expect(new Set(listed.map(({ rowKey }) => rowKey)).size).toBe(2);
    const second = listed[1];
    const drafted = await draftScreenForCheck(PROFILE_ID, second?.rowKey ?? '');
    expect(listScenarios(database, PROFILE_ID).map(({ scenarioId, current }) => [scenarioId, current.api?.shapeDigest]))
      .toEqual([[drafted.createScenarioId, second?.sendShapeDigest]]);
  });
});

describe('DEF-351 (B1): the row and the start of an inspection with an update that cannot be verified', () => {
  const MEMBER_LIST_PATH = '/admin/members';
  /** 一覧のチェックの保存（画面が描いた行の値で）。 */
  const checkMembers = async (): Promise<void> => {
    const [row] = await rows();
    expect(await saveCheck({ data: { profileId: PROFILE_ID, rowKey: row?.rowKey ?? '', checked: true, mayNotifyShown: row?.mayNotify ?? false } })).toEqual({ ok: true });
  };
  const listed = async () => (await listScreens({ data: { profileId: PROFILE_ID } }))?.rows.map(({ state, updateState }) => [state, updateState]);
  const scenarioStates = () => listScenarios(database, PROFILE_ID).map(({ current, state }) => [current.kind, state]).sort();

  it('approves the create only, and tells on the row that the update is not tried, when the edit page is not below the list page', async () => {
    held.linkPaths = [MEMBER_LIST_PATH];
    discover([MEMBER_CREATE, saveOf('/admin/people/1/edit', 'PATCH', 'members?id=eq.1&select=*')]);
    await checkMembers();
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED']]);
    expect(await listed()).toEqual([['CHECKED', 'NOT_VERIFIABLE']]);
  });

  it('keeps verifying the create on the list page after the edit page was read and drafted for its update (REV-WRITE1 I-1)', async () => {
    held.linkPaths = [MEMBER_LIST_PATH];
    discover([MEMBER_CREATE], 'job-write-rows-d0');
    await checkMembers();
    const readPaths = () => listScenarios(database, PROFILE_ID).map(({ current }) => [current.kind,
      listReadChecks(database, PROFILE_ID).find(({ readCheckId }) => readCheckId === current.verification.readVerification?.readCheckId)?.definition.targetPagePath]).sort();
    expect(readPaths()).toEqual([['CREATE', MEMBER_LIST_PATH]]);
    discover([MEMBER_CREATE, saveOf('/admin/members/1', 'PATCH', 'members?id=eq.1&select=*')]);
    expect(await redraftCheckedScreensOnChainStart(PROFILE_ID)).toBe(true);
    await checkMembers();
    expect(await redraftCheckedScreensOnChainStart(PROFILE_ID)).toBe(true);
    expect(readPaths()).toEqual([['CREATE', MEMBER_LIST_PATH], ['UPDATE', MEMBER_LIST_PATH]]);
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
  });

  it('drafts no update that the grant would reject, and tells it on the row (REV-WRITE1 I-2)', async () => {
    held.linkPaths = [MEMBER_LIST_PATH];
    discover([formOf(MEMBER_CREATE, '10'), formOf(MEMBER_UPDATE, '10')]);
    await checkMembers();
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED']]);
    expect(await listed()).toEqual([['CHECKED', 'NOT_VERIFIABLE']]);
  });

  it('drafts the update of an edit page wrapped in a form without an action (DEF-367)', async () => {
    held.linkPaths = [MEMBER_LIST_PATH];
    discover([formOf(MEMBER_CREATE), formOf(MEMBER_UPDATE)]);
    await checkMembers();
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
  });

  it('does not say that a check was taken off with a key that no screen has (REV-WRITE1 M-2)', async () => {
    discover([MEMBER_CREATE]);
    expect(await saveCheck({ data: { profileId: PROFILE_ID, rowKey: MEMBER_CREATE.identityDigest, checked: false, mayNotifyShown: false } }))
      .toEqual({ ok: false, reason: 'SCREEN_NOT_FOUND' });
  });

  it('drafts an approved update without a verification again at the start, and approves it within the check', async () => {
    held.linkPaths = [MEMBER_LIST_PATH];
    discover([MEMBER_CREATE, MEMBER_UPDATE]);
    await checkMembers();
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
    const updateId = listScenarios(database, PROFILE_ID).find(({ current }) => current.kind === 'UPDATE')?.scenarioId ?? '';
    const stored = getProfile(database, PROFILE_ID);
    if (stored === null) {
      throw new Error('the profile is missing');
    }
    const external = await approvalExternalFactsOf(stored, { database, repositoryRoot: workDirectory, credentialStore: { readMetadata: () => Promise.resolve(null) } });
    if (external === null) {
      throw new Error('the external facts are not available');
    }
    dropApprovedUpdateVerification(database, updateId, () => readScenarioApprovalStatus(database, updateId, external, new Date())?.approvalDigest ?? '');
    expect(readScenarioApprovalStatus(database, updateId, external, new Date())?.validity.approved).toBe(true);
    expect(readUpdateVerificationRejection(database, updateId)).toBe('VERIFICATION_SPEC_MISSING');

    expect(await redraftCheckedScreensOnChainStart(PROFILE_ID)).toBe(true);
    expect(readUpdateVerificationRejection(database, updateId)).toBeNull();
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
    expect(await listed()).toEqual([['CHECKED', null]]);
  });
});

describe('bundle 3: a checked screen that the last discovery did not confirm', () => {
  const SECOND_JOB = 'job-write-rows-d2';
  const THIRD_JOB = 'job-write-rows-d3';
  const NOT_PRESSED_CREATE: DiscoveryCandidate = { ...MEMBER_CREATE, submissionProbe: notObservedSubmissionProbeOf('SAME_STATE_PRESSED') };
  const checkRow = async (checked: boolean): Promise<void> => {
    const row = (await listScreens({ data: { profileId: PROFILE_ID } }))?.rows.find(({ screenWord }) => screenWord === 'members');
    expect(await saveCheck({ data: { profileId: PROFILE_ID, rowKey: row?.rowKey ?? '', checked, mayNotifyShown: row?.mayNotify ?? false } })).toEqual({ ok: true });
  };
  const listed = async () => (await listScreens({ data: { profileId: PROFILE_ID } }))?.rows
    .filter(({ screenWord }) => screenWord === 'members').map(({ state, createNotSeen, updateState }) => [state, createNotSeen, updateState]);
  /** 種類ごとの状態と、許可の発行と同じ承認の判定（有効なら空）。 */
  const approvals = async () => {
    const stored = getProfile(database, PROFILE_ID);
    const external = stored === null ? null : await approvalExternalFactsOf(stored, {
      database, repositoryRoot: workDirectory, credentialStore: { readMetadata: () => Promise.resolve(null) },
    });
    if (external === null) {
      throw new Error('the external facts are not available');
    }
    return listScenarios(database, PROFILE_ID).map(({ scenarioId, current, state }) => {
      const validity = readScenarioApprovalStatus(database, scenarioId, external, new Date())?.validity;
      return [current.kind, state, validity?.approved === true ? [] : validity?.reasons];
    }).sort((left, right) => String(left[0]).localeCompare(String(right[0])));
  };
  const VALID = [['CREATE', 'APPROVED', []], ['UPDATE', 'APPROVED', []]];

  beforeEach(async () => {
    held.linkPaths = ['/admin/members'];
    discover([MEMBER_CREATE, MEMBER_UPDATE]);
    await checkRow(true);
    expect(await approvals()).toEqual(VALID);
  });

  it('DEF-356: keeps the update that one discovery did not find, and uses it again when the same update is found', async () => {
    discover([MEMBER_CREATE], SECOND_JOB);
    expect(await listed()).toEqual([['CHECKED', false, 'NOT_SEEN']]);
    expect(await redraftCheckedScreensOnChainStart(PROFILE_ID)).toBe(true);
    // 許可は出ない（登録だけを送る）が、承認は残る。
    expect(await approvals()).toEqual([['CREATE', 'APPROVED', []], ['UPDATE', 'APPROVED', ['CANDIDATE_MISSING']]]);
    discover([MEMBER_CREATE, MEMBER_UPDATE], THIRD_JOB);
    expect(await approvals()).toEqual(VALID);
    expect(await listed()).toEqual([['CHECKED', false, null]]);
  });

  it('DEF-356: does not bring back the update that the user took off while it was not found', async () => {
    discover([MEMBER_CREATE], SECOND_JOB);
    await checkRow(false);
    discover([MEMBER_CREATE, MEMBER_UPDATE], THIRD_JOB);
    expect(await redraftCheckedScreensOnChainStart(PROFILE_ID)).toBe(true);
    expect((await approvals()).map(([kind, state]) => [kind, state])).toEqual([['CREATE', 'REVOKED'], ['UPDATE', 'REVOKED']]);
  });

  it('DEF-356: takes back only the update whose shape changed, keeps the create, and tells it on the row', async () => {
    discover([MEMBER_CREATE, saveOf(MEMBER_UPDATE.page.path, 'PATCH', 'members?id=eq.1&select=*', { plan: 'basic' })], SECOND_JOB);
    expect(await listed()).toEqual([['CHECKED', false, 'RECHECK_NEEDED']]);
    expect(await redraftCheckedScreensOnChainStart(PROFILE_ID)).toBe(true);
    expect((await approvals()).filter(([, state]) => state === 'APPROVED').map(([kind]) => kind)).toEqual(['CREATE']);
    expect(await listed()).toEqual([['CHECKED', false, 'RECHECK_NEEDED']]);
  });

  it.each<readonly [string, readonly DiscoveryCandidate[], readonly string[]]>([
    ['did not press it', [NOT_PRESSED_CREATE, MEMBER_UPDATE], ['CANDIDATE_SHAPES_UNAVAILABLE']],
    ['did not read its page', [GROUP_CREATE, MEMBER_UPDATE], ['CANDIDATE_MISSING']],
  ])('DEF-357: keeps the checked row with the reason when the discovery %s', async (_label, found, reasons) => {
    discover(found, SECOND_JOB);
    expect(await listed()).toEqual([['CHECKED', true, null]]);
    expect(await redraftCheckedScreensOnChainStart(PROFILE_ID)).toBe(true);
    // 許可は出ない（前の型では送らない）が、承認と行は残る。
    expect(await approvals()).toEqual([['CREATE', 'APPROVED', reasons], ['UPDATE', 'APPROVED', []]]);
    expect(await listed()).toEqual([['CHECKED', true, null]]);
    discover([MEMBER_CREATE, MEMBER_UPDATE], THIRD_JOB);
    expect(await approvals()).toEqual(VALID);
    expect(await listed()).toEqual([['CHECKED', false, null]]);
  });

  it('DEF-357: takes off the kept row when the user takes the check off', async () => {
    discover([NOT_PRESSED_CREATE, MEMBER_UPDATE], SECOND_JOB);
    await checkRow(false);
    expect((await approvals()).map(([kind, state]) => [kind, state])).toEqual([['CREATE', 'REVOKED'], ['UPDATE', 'REVOKED']]);
    expect(await listed()).toEqual([]);
  });

  it('DEF-357: still takes back the approval when the pressed shape changed', async () => {
    discover([saveOf(MEMBER_CREATE.page.path, 'POST', 'members?select=*', { plan: 'basic' }), MEMBER_UPDATE], SECOND_JOB);
    expect(await listed()).toEqual([['CHECKABLE', false, null]]);
    expect(await redraftCheckedScreensOnChainStart(PROFILE_ID)).toBe(true);
    expect((await approvals()).map(([kind, state]) => [kind, state])).toEqual([['CREATE', 'REVOKED'], ['UPDATE', 'REVOKED']]);
  });
});
