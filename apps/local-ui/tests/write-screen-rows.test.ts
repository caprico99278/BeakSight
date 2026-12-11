/**
 * 選んだ範囲の書き込みの設計書（`doc/design/2026-11-30-beaksight-selected-write-guarantee-design.md`）の束 1: 「登録・更新を試せる画面」の一覧の行のもとと、
 * チェックの保存・点検の始めの下書き。画面のサーバの部品は差し替えずに、そのまま呼ぶ。データの根は一時のフォルダ（`installLocalUiRuntime` で入れる）で、管理データ・
 * ターゲット設定・作業の成果物（操作さがしの `discovery.json`、点検の段の `page.json` のリンク）は、そこに書いた本物（中身は合成の値）。Server Function の入力の
 * 確かめの外側は通さない（画面のサーバ・ブラウザは起動しない。サイトに接続しない）。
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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listScenarios, readScenarioApprovalStatus, readUpdateVerificationRejection } from '../../../src/control/approval/scenario-store.js';
import { discoveryIndexEntryOf, recordDiscoveryCandidates } from '../../../src/control/job/discovery-index-store.js';
import { createStartingJob, recordFinished, recordRunStarted } from '../../../src/control/job/job-store.js';
import { dropApprovedUpdateVerification } from '../../../tests/helpers/control-data-test-writes.js';
import { MIN_PROFILE_REVISION } from '../../../src/control/contracts.js';
import { saveAuthSetup } from '../../../src/control/store/auth-setup-store.js';
import type { ControlDatabase } from '../../../src/control/store/control-database.js';
import { createProfile, getProfile } from '../../../src/control/store/profile-store.js';
import { apiRequestShapeOf } from '../../../src/core/api-request-shape.js';
import { DISCOVERY_ARTIFACT_FILE_NAME, pageArtifactRelativePath } from '../../../src/core/artifact-layout.js';
import { createPageId, createRunId } from '../../../src/core/ids.js';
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
import { shutdownLocalUiAuditJobs } from '../src/server/audit-jobs';
import { closeLocalUiStore, localUiStore } from '../src/server/control-store';
import { installLocalUiRuntime } from '../src/server/local-ui-runtime';
import { draftScreenForCheck, scenarioAutoDraftScreensOf } from '../src/server/scenario-autodraft-functions';
import { approvalExternalFactsOf } from '../src/server/scenario-facts';
import { redraftCheckedScreensOnChainStart, saveWriteScreenCheck, writeScreensOf } from '../src/server/write-screen-functions';

const API_ORIGIN = 'https://api.example.invalid';
const AT = '20261130000000';
const MARKERS = ['bsprobe00000000000a', 'bsprobe00000000000b@example.invalid'];
const FIELDS: readonly SubmissionProbeInputField[] = [
  { name: 'name', selector: '#name', type: 'text', marker: 0 },
  { name: 'email', selector: '#member-email', type: 'email', marker: 1 },
];
/** ターゲット設定の出力先（データの根からの相対）。 */
const OUTPUT_DIRECTORY = 'write-rows-output';
/** 監査を待たないジョブの管理の終わり（ワーカーは起動しない）。 */
const NO_SHUTDOWN_WAIT_MS = 0;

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

let root = '';
let database: ControlDatabase;
/** 場面ごとのプロファイル（管理データは、このファイルの場面で 1 つを共有する）。 */
let profileId = '';
let profileCount = 0;
/** 作業と Run の連番（場面をまたいで重ならない）。 */
let sequence = 0;

/** 終わった作業の行と、その Run のディレクトリ（データの根の中）を作る（ワーカーの代わり）。 */
const finishedJob = (jobKind: 'AUDIT' | 'DISCOVERY'): { readonly jobId: string; readonly runDirectory: string } => {
  sequence += 1;
  const jobId = `job-write-rows-${String(sequence)}`;
  const runId = createRunId(sequence);
  expect(createStartingJob(database, { jobId, jobKind, profileId, profileRevision: MIN_PROFILE_REVISION, startNew: true, createdAt: AT }, () => null))
    .toEqual({ ok: true });
  expect(recordRunStarted(database, jobId, { runId, runDirectory: runId, startedAt: AT })).toBe(true);
  expect(recordFinished(database, jobId, { kind: 'RAN', exitCode: 0, runId, runDirectory: runId, runStatus: 'COMPLETE' }, AT)).toBe(true);
  const runDirectory = join(root, OUTPUT_DIRECTORY, runId);
  mkdirSync(runDirectory, { recursive: true });
  return { jobId, runDirectory };
};

/** 点検を 1 回して、その段で `paths` の画面へのリンクを見つけた状態にする（自動の下書きが、照合の一覧の画面を選ぶもと）。 */
const auditLinks = (paths: readonly string[]): void => {
  const { runDirectory } = finishedJob('AUDIT');
  const links = paths.map((path) => ({
    anchorText: path, ariaLabel: null, title: null, normalized: { ok: true, url: `${TEST_ORIGIN}${path}` }, admission: { kind: 'INTERNAL_NAVIGABLE' },
  }));
  const pageJson = join(runDirectory, pageArtifactRelativePath(createPageId(1), 'page'));
  mkdirSync(dirname(pageJson), { recursive: true });
  writeFileSync(pageJson, JSON.stringify({ evidence: [{ type: 'link', viewport: 'desktop', payload: { links } }] }), 'utf8');
};

/** 操作さがしを 1 回した状態にする。 */
const discover = (found: readonly DiscoveryCandidate[]): void => {
  const { jobId, runDirectory } = finishedJob('DISCOVERY');
  const discovery = {
    schemaVersion: DISCOVERY_ARTIFACT_SCHEMA_VERSION, jobId, runId: createRunId(sequence), startedAt: AT, finishedAt: AT, runStatus: 'COMPLETE',
    endReason: 'COMPLETED', maxPages: 10, omittedUnreadPages: 0,
    pages: found.map((candidate) => ({
      url: `${TEST_ORIGIN}${candidate.page.path}`, state: 'READ', blockedRequests: 0,
      record: { location: candidate.page, incompleteReasons: [], candidates: [candidate] },
    })),
  } as unknown as DiscoveryDocument;
  writeFileSync(join(runDirectory, DISCOVERY_ARTIFACT_FILE_NAME), JSON.stringify(discovery), 'utf8');
  recordDiscoveryCandidates(database, {
    profileId, jobId, at: AT, entries: mergeDiscoveryCandidates(found).map(discoveryIndexEntryOf), readPagePaths: discoveryReadPagePaths(discovery),
  });
};
const rows = async () => await scenarioAutoDraftScreensOf(profileId) ?? [];
const saveCheck = (rowKey: string, checked: boolean, mayNotifyShown: boolean) => saveWriteScreenCheck({ profileId, rowKey, checked, mayNotifyShown });
const listScreens = () => writeScreensOf(profileId);
/** 許可の発行と同じ承認の事実（画面のサーバと同じ読み方）。 */
const externalFacts = async () => {
  const stored = getProfile(database, profileId);
  const external = stored === null ? null : await approvalExternalFactsOf(stored);
  if (external === null) {
    throw new Error('the external facts are not available');
  }
  return external;
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'beaksight-write-rows-'));
  installLocalUiRuntime({ dataRoot: root, workerPath: join(root, 'not-started-worker.mjs') });
  database = localUiStore();
  mkdirSync(dirname(join(root, TEST_TARGET_PATH)), { recursive: true });
  writeFileSync(join(root, TEST_TARGET_PATH), JSON.stringify({
    target: { id: 'example-write-rows' },
    site: { startUrl: `${TEST_ORIGIN}/admin`, allowedOrigins: [TEST_ORIGIN] },
    output: { directory: OUTPUT_DIRECTORY },
  }), 'utf8');
});

afterAll(async () => {
  await shutdownLocalUiAuditJobs(NO_SHUTDOWN_WAIT_MS);
  closeLocalUiStore();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  profileCount += 1;
  profileId = `example-write-rows-${String(profileCount)}`;
  expect(createProfile(database, { ...testWriteProfile(profileId, MIN_PROFILE_REVISION), approvedServiceOrigins: [API_ORIGIN] }, { resolveContext: resolveTestContext }).ok).toBe(true);
  expect(saveAuthSetup(database, {
    ...FORM_NAVIGATION_SETUP_ITEMS, profileId, profileRevision: MIN_PROFILE_REVISION, loginStartUrl: `${TEST_ORIGIN}/admin/login`,
    loginPostEndpoints: [{ origin: TEST_ORIGIN, path: '/admin/login' }], successCondition: { pathPrefix: '/admin/dashboard', selector: null },
    sessionLostCondition: { pathPrefix: null }, excludedPaths: ['/admin/logout'], auditPathPrefixes: ['/admin/'], maxLoginAttempts: 2, allowedIdpOrigins: [],
    automatedLogin: null,
  }, { resolveContext: resolveTestContext })).toMatchObject({ ok: true });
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
    const drafted = await draftScreenForCheck(profileId, second?.rowKey ?? '');
    expect(listScenarios(database, profileId).map(({ scenarioId, current }) => [scenarioId, current.api?.shapeDigest]))
      .toEqual([[drafted.createScenarioId, second?.sendShapeDigest]]);
  });
});

describe('WDEDUP2: the check of one screen row saves every row of the screen that can be tried', () => {
  it('approves the creates of both ways of sending, and takes them all off', async () => {
    const other = { ...MEMBER_CREATE, submissionProbe: saveOf('/admin/members/new', 'POST', 'member_requests?select=*').submissionProbe } as DiscoveryCandidate;
    discover([MEMBER_CREATE, other]);
    const checkAll = async (checked: boolean) => {
      const [row, ...rest] = (await listScreens())?.rows ?? [];
      expect(rest).toEqual([]);
      expect(row?.checkTargets).toHaveLength(2);
      for (const target of row?.checkTargets ?? []) {
        expect(await saveCheck(target.rowKey, checked, target.mayNotifyShown)).toEqual({ ok: true });
      }
    };
    const states = async () => [(await listScreens())?.rows.map(({ state }) => state), listScenarios(database, profileId).map(({ state }) => state)];
    await checkAll(true);
    expect(await states()).toEqual([['CHECKED'], ['APPROVED', 'APPROVED']]);
    await checkAll(false);
    expect((await states())[0]).toEqual(['CHECKABLE']);
    expect(listScenarios(database, profileId).some(({ state }) => state === 'APPROVED')).toBe(false);
  });
});

describe('DEF-351 (B1): the row and the start of an inspection with an update that cannot be verified', () => {
  const MEMBER_LIST_PATH = '/admin/members';
  /** 一覧のチェックの保存（画面が描いた行の値で）。 */
  const checkMembers = async (): Promise<void> => {
    const [row] = await rows();
    expect(await saveCheck(row?.rowKey ?? '', true, row?.mayNotify ?? false)).toEqual({ ok: true });
  };
  const listed = async () => (await listScreens())?.rows.map(({ state, updateState }) => [state, updateState]);
  const scenarioStates = () => listScenarios(database, profileId).map(({ current, state }) => [current.kind, state]).sort();

  it('approves the create only, and tells on the row that the update is not tried, when the edit page is not below the list page', async () => {
    auditLinks([MEMBER_LIST_PATH]);
    discover([MEMBER_CREATE, saveOf('/admin/people/1/edit', 'PATCH', 'members?id=eq.1&select=*')]);
    await checkMembers();
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED']]);
    expect(await listed()).toEqual([['CHECKED', 'NOT_VERIFIABLE']]);
  });

  it('keeps verifying the create on the list page after the edit page was read and drafted for its update (REV-WRITE1 I-1)', async () => {
    auditLinks([MEMBER_LIST_PATH]);
    discover([MEMBER_CREATE]);
    await checkMembers();
    const readPaths = () => listScenarios(database, profileId).map(({ current }) => [current.kind,
      listReadChecks(database, profileId).find(({ readCheckId }) => readCheckId === current.verification.readVerification?.readCheckId)?.definition.targetPagePath]).sort();
    expect(readPaths()).toEqual([['CREATE', MEMBER_LIST_PATH]]);
    discover([MEMBER_CREATE, saveOf('/admin/members/1', 'PATCH', 'members?id=eq.1&select=*')]);
    expect(await redraftCheckedScreensOnChainStart(profileId)).toBe(true);
    await checkMembers();
    expect(await redraftCheckedScreensOnChainStart(profileId)).toBe(true);
    expect(readPaths()).toEqual([['CREATE', MEMBER_LIST_PATH], ['UPDATE', MEMBER_LIST_PATH]]);
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
  });

  it('drafts no update that the grant would reject, and tells it on the row (REV-WRITE1 I-2)', async () => {
    auditLinks([MEMBER_LIST_PATH]);
    discover([formOf(MEMBER_CREATE, '10'), formOf(MEMBER_UPDATE, '10')]);
    await checkMembers();
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED']]);
    expect(await listed()).toEqual([['CHECKED', 'NOT_VERIFIABLE']]);
  });

  it('drafts the update of an edit page wrapped in a form without an action (DEF-367)', async () => {
    auditLinks([MEMBER_LIST_PATH]);
    discover([formOf(MEMBER_CREATE), formOf(MEMBER_UPDATE)]);
    await checkMembers();
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
  });

  it('does not say that a check was taken off with a key that no screen has (REV-WRITE1 M-2)', async () => {
    discover([MEMBER_CREATE]);
    expect(await saveCheck(MEMBER_CREATE.identityDigest, false, false))
      .toEqual({ ok: false, reason: 'SCREEN_NOT_FOUND' });
  });

  it('drafts an approved update without a verification again at the start, and approves it within the check', async () => {
    auditLinks([MEMBER_LIST_PATH]);
    discover([MEMBER_CREATE, MEMBER_UPDATE]);
    await checkMembers();
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
    const updateId = listScenarios(database, profileId).find(({ current }) => current.kind === 'UPDATE')?.scenarioId ?? '';
    const external = await externalFacts();
    dropApprovedUpdateVerification(database, updateId, () => readScenarioApprovalStatus(database, updateId, external, new Date())?.approvalDigest ?? '');
    expect(readScenarioApprovalStatus(database, updateId, external, new Date())?.validity.approved).toBe(true);
    expect(readUpdateVerificationRejection(database, updateId)).toBe('VERIFICATION_SPEC_MISSING');

    expect(await redraftCheckedScreensOnChainStart(profileId)).toBe(true);
    expect(readUpdateVerificationRejection(database, updateId)).toBeNull();
    expect(scenarioStates()).toEqual([['CREATE', 'APPROVED'], ['UPDATE', 'APPROVED']]);
    expect(await listed()).toEqual([['CHECKED', null]]);
  });
});

describe('bundle 3: a checked screen that the last discovery did not confirm', () => {
  const NOT_PRESSED_CREATE: DiscoveryCandidate = { ...MEMBER_CREATE, submissionProbe: notObservedSubmissionProbeOf('SAME_STATE_PRESSED') };
  const checkRow = async (checked: boolean): Promise<void> => {
    const row = (await listScreens())?.rows.find(({ screenWord }) => screenWord === 'members');
    expect(await saveCheck(row?.rowKey ?? '', checked, row?.mayNotify ?? false)).toEqual({ ok: true });
  };
  const listed = async () => (await listScreens())?.rows
    .filter(({ screenWord }) => screenWord === 'members').map(({ state, createNotSeen, updateState }) => [state, createNotSeen, updateState]);
  /** 種類ごとの状態と、許可の発行と同じ承認の判定（有効なら空）。 */
  const approvals = async () => {
    const external = await externalFacts();
    return listScenarios(database, profileId).map(({ scenarioId, current, state }) => {
      const validity = readScenarioApprovalStatus(database, scenarioId, external, new Date())?.validity;
      return [current.kind, state, validity?.approved === true ? [] : validity?.reasons];
    }).sort((left, right) => String(left[0]).localeCompare(String(right[0])));
  };
  const VALID = [['CREATE', 'APPROVED', []], ['UPDATE', 'APPROVED', []]];

  beforeEach(async () => {
    auditLinks(['/admin/members']);
    discover([MEMBER_CREATE, MEMBER_UPDATE]);
    await checkRow(true);
    expect(await approvals()).toEqual(VALID);
  });

  it('DEF-356: keeps the update that one discovery did not find, and uses it again when the same update is found', async () => {
    discover([MEMBER_CREATE]);
    expect(await listed()).toEqual([['CHECKED', false, 'NOT_SEEN']]);
    expect(await redraftCheckedScreensOnChainStart(profileId)).toBe(true);
    // 許可は出ない（登録だけを送る）が、承認は残る。
    expect(await approvals()).toEqual([['CREATE', 'APPROVED', []], ['UPDATE', 'APPROVED', ['CANDIDATE_MISSING']]]);
    discover([MEMBER_CREATE, MEMBER_UPDATE]);
    expect(await approvals()).toEqual(VALID);
    expect(await listed()).toEqual([['CHECKED', false, null]]);
  });

  it('DEF-356: does not bring back the update that the user took off while it was not found', async () => {
    discover([MEMBER_CREATE]);
    await checkRow(false);
    discover([MEMBER_CREATE, MEMBER_UPDATE]);
    expect(await redraftCheckedScreensOnChainStart(profileId)).toBe(true);
    expect((await approvals()).map(([kind, state]) => [kind, state])).toEqual([['CREATE', 'REVOKED'], ['UPDATE', 'REVOKED']]);
  });

  it('DEF-356: takes back only the update whose shape changed, keeps the create, and tells it on the row', async () => {
    discover([MEMBER_CREATE, saveOf(MEMBER_UPDATE.page.path, 'PATCH', 'members?id=eq.1&select=*', { plan: 'basic' })]);
    expect(await listed()).toEqual([['CHECKED', false, 'RECHECK_NEEDED']]);
    expect(await redraftCheckedScreensOnChainStart(profileId)).toBe(true);
    expect((await approvals()).filter(([, state]) => state === 'APPROVED').map(([kind]) => kind)).toEqual(['CREATE']);
    expect(await listed()).toEqual([['CHECKED', false, 'RECHECK_NEEDED']]);
  });

  it.each<readonly [string, readonly DiscoveryCandidate[], readonly string[]]>([
    ['did not press it', [NOT_PRESSED_CREATE, MEMBER_UPDATE], ['CANDIDATE_SHAPES_UNAVAILABLE']],
    ['did not read its page', [GROUP_CREATE, MEMBER_UPDATE], ['CANDIDATE_MISSING']],
  ])('DEF-357: keeps the checked row with the reason when the discovery %s', async (_label, found, reasons) => {
    discover(found);
    expect(await listed()).toEqual([['CHECKED', true, null]]);
    expect(await redraftCheckedScreensOnChainStart(profileId)).toBe(true);
    // 許可は出ない（前の型では送らない）が、承認と行は残る。
    expect(await approvals()).toEqual([['CREATE', 'APPROVED', reasons], ['UPDATE', 'APPROVED', []]]);
    expect(await listed()).toEqual([['CHECKED', true, null]]);
    discover([MEMBER_CREATE, MEMBER_UPDATE]);
    expect(await approvals()).toEqual(VALID);
    expect(await listed()).toEqual([['CHECKED', false, null]]);
  });

  it('DEF-357: takes off the kept row when the user takes the check off', async () => {
    discover([NOT_PRESSED_CREATE, MEMBER_UPDATE]);
    await checkRow(false);
    expect((await approvals()).map(([kind, state]) => [kind, state])).toEqual([['CREATE', 'REVOKED'], ['UPDATE', 'REVOKED']]);
    expect(await listed()).toEqual([]);
  });

  it('DEF-357: still takes back the approval when the pressed shape changed', async () => {
    discover([saveOf(MEMBER_CREATE.page.path, 'POST', 'members?select=*', { plan: 'basic' }), MEMBER_UPDATE]);
    expect(await listed()).toEqual([['CHECKABLE', false, null]]);
    expect(await redraftCheckedScreensOnChainStart(profileId)).toBe(true);
    expect((await approvals()).map(([kind, state]) => [kind, state])).toEqual([['CREATE', 'REVOKED'], ['UPDATE', 'REVOKED']]);
  });
});
