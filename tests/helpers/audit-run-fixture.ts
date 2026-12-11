/**
 * 表示のテストが使う、Run の見本（`AuditRunResult`）の組み立て（CC-024、C16b。Task 14〜17 の設計書 6.1.3、6.1.8、6.1.9）。
 * - 表示用モデル、`ArtifactWriter`、HTML レポート、ChatGPT 用バンドル、CLI のテストは、ここから見本を作る。テストのファイルの中に、
 *   見本を組み立てる関数を複製しない。
 * - どの見本も、スキーマ（run、audit、page、finding）に合う形で作る。スキーマに合わない見本が要るテストは、結果を上書きして作る。
 * - スクリーンショットの相対パスは、`screenshotRelativePath`（artifact の配置の owner。設計書 6.1.8）で作る。
 * - 返す値は、呼ぶたびに新しく作り、凍結しない（入力を凍結しないことを確かめるテストがあるため）。
 * - 既定値（Interaction の理由の詳細の `reason <番号>`、`Button <番号>`、`テストの指摘 <番号>`、`TEST_RULE_<番号>` など）は、使っているテストの期待値の前提である。
 *   変える場合は、使っているテストを確かめる。
 */
import { screenshotRelativePath } from '../../src/core/artifact-layout.js';
import { isBlockedByClientFailure } from '../../src/core/blocked-by-client-failures.js';
import type {
  AuditRunResult,
  EvidenceId,
  EvidencePayloadByType,
  EvidenceRecord,
  EvidenceRecordFor,
  EvidenceType,
  Finding,
  FindingCategory,
  IncompleteReason,
  InteractionStatus,
  PageAuditResult,
  PageAuditStatus,
  PageId,
  RunId,
  RunLoad,
  RunSummary,
  Severity,
  ViewportAuditResult,
  ViewportProfile,
} from '../../src/core/contracts.js';
import {
  INTERACTION_REASON_CODES_BY_STATUS,
  PAGE_SCHEMA_VERSION,
  SAFETY_EVENT_KINDS,
  type CssColorEvidence,
  type DomEvidence,
  type InteractionCandidateEvidence,
  type InteractionChangeEvidence,
  type InteractionNotVerifiableKind,
  type InteractionReasonCode,
  type NetworkFailureEvidence,
  type NetworkTimingEvidence,
  type NormalizedHttpUrlEvidence,
  type PageErrorEvidence,
  type RobotsTxtMetadataEvidence,
  type SafetyEventKind,
  type SafetyEventsEvidence,
  type ScreenshotCaptureType,
} from '../../src/core/evidence-types.js';
import { createEvidenceId, createFindingId, createPageId, createRunId, createSha256Fingerprint } from '../../src/core/ids.js';
import { createRunPageStore, runPagesArrayOf, type RunPages, type RunPageStore } from '../../src/core/run-page-store.js';
import type { RunStatusInput } from '../../src/core/status.js';
import { SafetyLedger, safetyEventsEvidenceFromSnapshot } from '../../src/safety/safety-ledger.js';
import { createTestConfig } from './test-config.js';

// ---------------------------------------------------------------------------------------------------------------
// 定数
// ---------------------------------------------------------------------------------------------------------------

/** 見本の Run の許可 Origin（ローカルの fixture サーバと同じ形）。 */
export const FIXTURE_ORIGIN = 'http://127.0.0.1:4173';
/** 見本の Evidence の観測の時刻。 */
export const FIXTURE_OBSERVED_AT = '2026-09-24T00:00:00.000Z';
/** 見本の Run の ID。 */
export const FIXTURE_RUN_ID: RunId = createRunId(20260924000000);

export const PAGE_1: PageId = createPageId(1);
export const PAGE_2: PageId = createPageId(2);
export const PAGE_3: PageId = createPageId(3);

/** HTML とバンドルのエスケープを確かめるための、危険な文字列。 */
export const HOSTILE_STRINGS = Object.freeze({
  scriptTag: '<script>alert("beaksight")</script>',
  attributeBreak: '"onerror=alert(1)',
  javascriptUrl: 'javascript:alert(1)',
} as const);

/** `HOSTILE_STRINGS` のすべてを、空白でつないだ文字列。 */
export const HOSTILE_TEXT = `${HOSTILE_STRINGS.scriptTag} ${HOSTILE_STRINGS.attributeBreak} ${HOSTILE_STRINGS.javascriptUrl}`;

/** リンクにせず、文字として示す URL（`SPECIAL_SCHEME_RECORD_ONLY`。設計書 6.1.6）。 */
export const SPECIAL_SCHEME_URLS = Object.freeze({
  mailto: 'mailto:contact@example.test',
  tel: 'tel:+81-3-0000-0000',
} as const);

/** 日本語の本文。 */
export const JAPANESE_TEXT = 'トップページの本文です。お知らせと製品の一覧があります。';

// ---------------------------------------------------------------------------------------------------------------
// 基本
// ---------------------------------------------------------------------------------------------------------------

/** `FIXTURE_ORIGIN` の下の URL（`path` は `/` から始める）。 */
export const fixtureUrl = (path: string): NormalizedHttpUrlEvidence => `${FIXTURE_ORIGIN}${path}` as NormalizedHttpUrlEvidence;

/** Evidence の ID。 */
export const idOf = (evidence: EvidenceRecord): EvidenceId => evidence.evidenceId;

/** ページの既定のパス（`finding` の既定の `pageUrl` に使う）。 */
const DEFAULT_PAGE_PATHS: Readonly<Record<string, string>> = {
  [PAGE_1]: '/',
  [PAGE_2]: '/second.html',
  [PAGE_3]: '/third.html',
};

const defaultPagePath = (pageId: PageId): string => DEFAULT_PAGE_PATHS[pageId] ?? `/${pageId.toLowerCase()}.html`;

// ---------------------------------------------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------------------------------------------

/** 任意の種類の Evidence（ID は `createEvidenceId(type, sequence)`、観測の時刻は `FIXTURE_OBSERVED_AT`）。 */
export function record<TType extends EvidenceType>(
  type: TType,
  sequence: number,
  pageId: PageId,
  viewport: ViewportProfile | null,
  payload: EvidencePayloadByType[TType],
): EvidenceRecordFor<TType> {
  return { evidenceId: createEvidenceId(type, sequence), type, pageId, viewport, observedAt: FIXTURE_OBSERVED_AT, payload };
}

/**
 * DOM の Evidence。可視テキストは `text`（`BODY_FALLBACK`）。題名は `Page`、言語は `ja`、ほかの一覧は空。
 * `overrides` は payload の項目を浅く上書きする。
 */
export function dom(
  sequence: number,
  pageId: PageId,
  viewport: ViewportProfile,
  text: string,
  overrides: Partial<DomEvidence> = {},
): EvidenceRecordFor<'dom'> {
  return record('dom', sequence, pageId, viewport, {
    pageId,
    scrollPosition: { scrollX: 0, scrollY: 0 },
    title: 'Page',
    metaDescription: null,
    canonicalUrl: null,
    lang: 'ja',
    headings: [],
    visibleText: {
      source: 'BODY_FALLBACK',
      text,
      truncated: false,
      nodeLimitReached: false,
      ariaHiddenText: '',
      regions: [],
      omittedRegionCount: 0,
    },
    images: [],
    forms: [],
    unassociatedFields: [],
    duplicateIds: [],
    truncation: {
      documentFields: { title: false, metaDescription: false, canonicalUrl: false, lang: false },
      omittedHeadingCount: 0,
      omittedImageCount: 0,
      omittedFormCount: 0,
      omittedUnassociatedFieldCount: 0,
      omittedDuplicateIdCount: 0,
    },
    ...overrides,
  });
}

/**
 * スクリーンショットの Evidence。相対パスは `screenshotRelativePath(pageId, viewport, captureType, retryAttempt)`。
 * 再試行の前の試行のものは、`retryAttempt` に試行の番号を渡す（`pages/<pageId>/retry-<n>/<ビューポート>/`）。
 */
export function screenshot(
  sequence: number,
  pageId: PageId,
  viewport: ViewportProfile,
  captureType: ScreenshotCaptureType = 'VIEWPORT',
  retryAttempt: number | null = null,
): EvidenceRecordFor<'screenshot'> {
  return record('screenshot', sequence, pageId, viewport, {
    pageId,
    viewport,
    relativePath: screenshotRelativePath(pageId, viewport, captureType, retryAttempt),
    captureType,
    scrollPosition: { scrollX: 0, scrollY: 0 },
  });
}

/** `interaction` の上書きの指定。 */
export interface InteractionOptions {
  /** 既定は `desktop`。 */
  readonly viewport?: ViewportProfile;
  /**
   * `reason` と `work.reason`（理由のコード。C18n）。既定は、status に合うコードの一覧の最初のコード
   * （`INTERACTION_REASON_CODES_BY_STATUS`）。status に合わないコードを渡すと、スキーマに合わない見本になる。
   */
  readonly reason?: InteractionReasonCode;
  /** `reasonDetail` と `work.reasonDetail`（技術的な詳細）。既定は `reason <sequence>`。 */
  readonly reasonDetail?: string | null;
  /** 対象の要素（操作の前の記録）の名前。既定は `Button <sequence>`。 */
  readonly accessibleName?: string;
}

function interactionCandidate(candidateId: string, accessibleName: string): InteractionCandidateEvidence {
  return {
    candidateId,
    ordinal: 0,
    tagName: 'button',
    role: null,
    accessibleName,
    textFingerprint: createSha256Fingerprint(accessibleName),
    ariaExpanded: 'false',
    ariaControls: null,
    ariaSelected: null,
    controlledVisible: null,
    controlledHidden: null,
    formAssociated: false,
    formMethod: null,
    formAction: null,
    href: null,
    hrefKind: 'NONE',
    download: false,
    type: 'button',
    disabled: false,
    visible: true,
    destructiveAction: false,
    boundingBox: { x: 8, y: 8, width: 100, height: 20, top: 8, right: 108, bottom: 28, left: 8 },
  };
}

function interactionChange(candidateId: string, accessibleName: string): InteractionChangeEvidence {
  return {
    before: interactionCandidate(candidateId, accessibleName),
    after: null,
    identityStatus: 'MATCHED',
    changedFields: [],
    changedAttributes: [],
    changedAttributesTruncated: false,
    detailsOpenBefore: null,
    detailsOpenAfter: null,
  };
}

/**
 * Interaction の Evidence。候補の ID は `interaction-candidate:<candidate-<sequence> の SHA-256>`、対象は `button`（role なし）。
 * スキーマは、`status` が `NOT_VERIFIABLE` のときだけ `notVerifiableKind` を非 null にすることを求める。
 */
export function interaction(
  sequence: number,
  pageId: PageId,
  status: InteractionStatus,
  notVerifiableKind: InteractionNotVerifiableKind | null,
  options: InteractionOptions = {},
): EvidenceRecordFor<'interaction'> {
  const candidateId = `interaction-candidate:${createSha256Fingerprint(`candidate-${sequence}`)}`;
  const reason = options.reason ?? INTERACTION_REASON_CODES_BY_STATUS[status][0];
  const reasonDetail = options.reasonDetail === undefined ? `reason ${sequence}` : options.reasonDetail;
  const accessibleName = options.accessibleName ?? `Button ${sequence}`;
  return record('interaction', sequence, pageId, options.viewport ?? 'desktop', {
    candidateId,
    status,
    reason,
    reasonDetail,
    evidence: interactionChange(candidateId, accessibleName),
    work: { status, reason, reasonDetail, evidence: interactionChange(candidateId, accessibleName) },
    lifecycle: { status: 'CLOSED', reason: null, reasonDetail: null },
    notVerifiableKind,
  });
}

/** robots.txt の metadata の Evidence（ビューポートは `null`、取得は `OK`）。sitemap.xml の見本は `record` で作る。 */
export function metadata(
  sequence: number,
  pageId: PageId,
  overrides: Partial<RobotsTxtMetadataEvidence> = {},
): EvidenceRecordFor<'metadata'> {
  return record('metadata', sequence, pageId, null, {
    kind: 'ROBOTS_TXT',
    url: fixtureUrl('/robots.txt'),
    outcome: 'OK',
    httpStatus: 200,
    text: 'User-agent: *',
    textTruncated: false,
    sitemapUrls: null,
    sitemapUrlsTruncated: false,
    ...overrides,
  });
}

/** Safety の Evidence（空の Safety Ledger から作った `PASSIVE` の記録）。`overrides` は payload の項目を浅く上書きする。 */
export function safety(
  sequence: number,
  pageId: PageId,
  viewport: ViewportProfile | null = 'desktop',
  overrides: Partial<SafetyEventsEvidence> = {},
): EvidenceRecordFor<'safety'> {
  // Ledger の結果は深く凍結されているので、複製して凍結しない値にする。
  // LG-4: page-schema/1.1 の印（読み込みの種類）を持つ（前の版は捨てた）。
  const empty = structuredClone(safetyEventsEvidenceFromSnapshot(new SafetyLedger().snapshot(), 'PASSIVE', { kind: 'PAGE_AUDIT' }));
  return record('safety', sequence, pageId, viewport, { ...empty, ...overrides });
}

/** BN-c: 観測しなかった時間の内訳（network の Evidence の見本の `timing`）。 */
const UNOBSERVED_TIMING: NetworkTimingEvidence = Object.freeze({
  startTime: -1,
  domainLookupStart: -1,
  domainLookupEnd: -1,
  connectStart: -1,
  secureConnectionStart: -1,
  connectEnd: -1,
  requestStart: -1,
  responseStart: -1,
  responseEnd: -1,
});

/**
 * BN-c: network の Evidence の失敗の 1 行（GET、文書でない要求、main frame、`requestId` は URL と種類から作る）。`overrides` は項目を上書きする。
 * LG-4: page-schema/1.1 の印を必ず持つ（BeakSight の遮断かは書き手と同じ判定 `isBlockedByClientFailure`、時点は `LOAD`）。
 */
export function networkFailure(
  url: string,
  resourceType: string,
  errorText: string,
  overrides: Partial<NetworkFailureEvidence> = {},
): NetworkFailureEvidence {
  return {
    requestId: `request-${resourceType}-${url}`,
    url,
    method: 'GET',
    resourceType,
    errorText,
    timing: { ...UNOBSERVED_TIMING },
    truncated: false,
    isNavigationRequest: false,
    isMainFrame: true,
    blockedByBeakSight: isBlockedByClientFailure(errorText),
    phase: 'LOAD',
    ...overrides,
  };
}

/** BN-c: network の Evidence（要求と応答は空、失敗は `failures`）。 */
export function network(
  sequence: number,
  pageId: PageId,
  viewport: ViewportProfile,
  failures: readonly NetworkFailureEvidence[] = [],
): EvidenceRecordFor<'network'> {
  return record('network', sequence, pageId, viewport, {
    requests: [],
    responses: [],
    failures,
    omittedRequestCount: 0,
    omittedResponseCount: 0,
    omittedFailureCount: 0,
  });
}

/** BN-c: console の Evidence（console の文は空、捕捉されない例外は `pageErrors`）。 */
export function consoleEvidence(
  sequence: number,
  pageId: PageId,
  viewport: ViewportProfile,
  pageErrors: readonly PageErrorEvidence[] = [],
): EvidenceRecordFor<'console'> {
  return record('console', sequence, pageId, viewport, {
    consoleMessages: [],
    pageErrors,
    omittedConsoleMessageCount: 0,
    omittedPageErrorCount: 0,
  });
}

/**
 * Safety の Evidence の、事象の一覧の項目の名前（`SafetyEventsEvidence` の項目の順）。値の一覧の owner は core の
 * `SAFETY_EVENT_KINDS` なので、それをそのまま返す（同じ一覧を、ここで作り直さない。C16e）。core の一覧と、空の Safety Ledger から
 * 作った記録の項目が一致することは、`tests/unit/core-contracts.test.ts` で確かめる。
 */
export const safetyEventListNames = (): readonly SafetyEventKind[] => SAFETY_EVENT_KINDS;

/** 事象の一覧の項目だけを持つ、Safety の Evidence の上書き。 */
export type SafetyEventLists = Pick<SafetyEventsEvidence, SafetyEventKind>;

/**
 * Safety の事象の見本（C16d。設計書 6.1.10）。すべての事象の一覧に1件以上の記録があり、スキーマに合う。`safety(…, overrides)` に渡す。
 * - `blockedExternalActions` は3件（`mailto:`、`tel:`、URL なし）。ほかは1件ずつ（`externalSchemeNavigations` は独自のスキーム。C18a）。
 * - 危険な文字列: `blockedNavigations` の URL（クエリに `<script>`）と、`blockedPopups` の URL（`javascript:`）。
 * - メソッドがあるのは、`blockedRequests`（POST）、`blockedNavigations`（GET）、`blockedInteractionRequests`（PUT）、
 *   `blockedInteractionNavigations`（GET）。候補の ID があるのは、`blockedExternalActions` と `excludedInteractionCandidates`。
 */
export function safetyEventSamples(): SafetyEventLists {
  return {
    blockedRequests: [{ method: 'POST', url: fixtureUrl('/api/submit'), reason: 'NON_READ_METHOD', resourceType: 'fetch', phase: 'LOAD' }],
    blockedNavigations: [
      { method: 'GET', url: `https://external.test/?q=${HOSTILE_STRINGS.scriptTag}`, reason: 'EXTERNAL_MAIN_FRAME_NAVIGATION', phase: 'LOAD' },
    ],
    blockedWebSockets: [{ url: 'ws://127.0.0.1:4173/socket', reason: 'PASSIVE_WEBSOCKET', phase: 'LOAD' }],
    blockedExternalActions: [
      { candidateId: 'candidate-mailto', url: SPECIAL_SCHEME_URLS.mailto, reason: 'EXTERNAL_ACTION' },
      { candidateId: 'candidate-tel', url: SPECIAL_SCHEME_URLS.tel, reason: 'EXTERNAL_ACTION' },
      { candidateId: 'candidate-download', url: null, reason: 'DOWNLOAD' },
    ],
    excludedInteractionCandidates: [{ candidateId: 'candidate-submit', reason: 'SUBMISSION_CONTROL' }],
    blockedInteractionRequests: [{ method: 'PUT', url: fixtureUrl('/api/update'), reason: 'INTERACTION_FROZEN' }],
    blockedInteractionNavigations: [{ method: 'GET', url: fixtureUrl('/next.html'), reason: 'INTERACTION_FROZEN' }],
    blockedPopups: [{ url: HOSTILE_STRINGS.javascriptUrl, reason: 'INTERACTION_FROZEN' }],
    blockedDownloads: [{ url: fixtureUrl('/file.pdf'), suggestedFilename: 'file.pdf', reason: 'PASSIVE_DOWNLOAD' }],
    blockedInteractionWebSockets: [{ url: 'wss://external.test/live', reason: 'INTERACTION_FROZEN' }],
    externalSchemeNavigations: [{
      url: 'beaksight-test-app:probe',
      scheme: 'beaksight-test-app',
      frame: 'MAIN',
      phase: 'PASSIVE',
      reason: 'EXTERNAL_SCHEME_NAVIGATION',
    }],
  };
}

/** `httpSafetyEventSamples` が記録を持つ、事象の一覧の項目。 */
export type HttpSafetyEventKind = 'blockedRequests' | 'blockedExternalActions' | 'blockedDownloads' | 'blockedPopups';

/**
 * http(s) の URL を持つ Safety の事象の見本（R16f。設計書 6.1.11）。`safety(…, overrides)` に渡す。
 * - 遮断した POST、外部への作用、ダウンロード、ポップアップの4種類に、許可 Origin の中の URL と外部の URL を1件ずつ持つ
 *   （`classifyUrl` なら、`INTERNAL_NAVIGABLE` と `EXTERNAL_RECORD_ONLY` になり、リンクにされ得る URL）。
 * - 事象の表の URL が、種類と `classifyUrl` の結果によらず、リンクにならないことを確かめるために使う。
 */
export function httpSafetyEventSamples(): Pick<SafetyEventLists, HttpSafetyEventKind> {
  return {
    blockedRequests: [
      { method: 'POST', url: fixtureUrl('/api/contact'), reason: 'NON_READ_METHOD', resourceType: 'fetch', phase: 'LOAD' },
      { method: 'POST', url: 'https://external.test/api/collect', reason: 'NON_READ_METHOD', resourceType: 'fetch', phase: 'LOAD' },
    ],
    blockedExternalActions: [
      { candidateId: 'candidate-internal-action', url: fixtureUrl('/action.html'), reason: 'EXTERNAL_ACTION' },
      { candidateId: 'candidate-share', url: 'https://external.test/share?u=1', reason: 'EXTERNAL_ACTION' },
    ],
    blockedDownloads: [
      { url: fixtureUrl('/catalog.pdf'), suggestedFilename: 'catalog.pdf', reason: 'PASSIVE_DOWNLOAD' },
      { url: 'https://external.test/file.zip', suggestedFilename: 'file.zip', reason: 'PASSIVE_DOWNLOAD' },
    ],
    blockedPopups: [
      { url: fixtureUrl('/popup.html'), reason: 'INTERACTION_FROZEN' },
      { url: 'https://external.test/popup', reason: 'INTERACTION_FROZEN' },
    ],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Finding とページ
// ---------------------------------------------------------------------------------------------------------------

/**
 * Finding。`ruleId` は `TEST_RULE_<sequence>`、`message` は `テストの指摘 <sequence>`、fingerprint は `finding-<sequence>` の SHA-256。
 * `pageUrl` は、ページがあればその既定のパス（PAGE-000001 は `/`、PAGE-000002 は `/second.html`、PAGE-000003 は `/third.html`）の URL、
 * なければ `null`。`viewport` は、ページがあれば `desktop`、なければ `null`。`overrides` は項目を上書きする。
 */
export function finding(
  sequence: number,
  severity: Severity,
  category: FindingCategory,
  pageId: PageId | null,
  evidenceRefs: readonly EvidenceId[],
  overrides: Partial<Finding> = {},
): Finding {
  return {
    schemaVersion: 'finding-schema/1.0',
    findingId: createFindingId(sequence),
    fingerprint: createSha256Fingerprint(`finding-${sequence}`),
    ruleId: `TEST_RULE_${sequence}`,
    ruleVersion: 1,
    category,
    severity,
    pageId,
    pageUrl: pageId === null ? null : fixtureUrl(defaultPagePath(pageId)),
    viewport: pageId === null ? null : 'desktop',
    message: `テストの指摘 ${sequence}`,
    evidenceRefs,
    ...overrides,
  };
}

const skippedReasons = (): IncompleteReason[] => [{ code: 'MAX_PAGES_REACHED', detail: null }];

/**
 * ビューポートの結果。`SKIPPED` は、最終 URL・HTTP ステータス・ナビゲーションの結果が `null`、理由が `MAX_PAGES_REACHED`。
 * ほかの状態は、最終 URL が `pageUrl`、HTTP ステータスが 200、理由なし、ナビゲーションの結果が `OK`（`overrides` で変える）。
 */
export function viewportResult(
  pageUrl: NormalizedHttpUrlEvidence,
  status: PageAuditStatus,
  overrides: Partial<ViewportAuditResult> = {},
): ViewportAuditResult {
  const skipped = status === 'SKIPPED';
  return {
    requestedUrl: pageUrl,
    finalUrl: skipped ? null : pageUrl,
    httpStatus: skipped ? null : 200,
    status,
    incompleteReasons: skipped ? skippedReasons() : [],
    navigationOutcome: skipped ? null : 'OK',
    ...overrides,
  };
}

/**
 * ページの結果。URL は `fixtureUrl(path)`、Desktop と Mobile の結果は `viewportResult(URL, status)`。
 * 理由は、`SKIPPED` なら `MAX_PAGES_REACHED`、ほかは空。`overrides` は項目を上書きする。
 */
export function page(
  pageId: PageId,
  path: string,
  status: PageAuditStatus = 'AUDITED',
  evidence: readonly EvidenceRecord[] = [],
  findings: readonly Finding[] = [],
  overrides: Partial<PageAuditResult> = {},
): PageAuditResult {
  const pageUrl = fixtureUrl(path);
  return {
    schemaVersion: PAGE_SCHEMA_VERSION,
    pageId,
    pageUrl,
    status,
    viewports: { desktop: viewportResult(pageUrl, status), mobile: viewportResult(pageUrl, status) },
    evidence,
    findings,
    incompleteReasons: status === 'SKIPPED' ? skippedReasons() : [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------------------------------

/** `RunSummary.retries` の1件。 */
export type RetryRecord = RunSummary['retries'][number];

/** 再試行の記録。既定は `TIMEOUT`（`detail` も `TIMEOUT`）。`evidenceIds` は、再試行の前の試行の Evidence の ID。 */
export function retry(
  url: NormalizedHttpUrlEvidence,
  attempt: number,
  evidence: readonly EvidenceRecord[],
  overrides: Partial<RetryRecord> = {},
): RetryRecord {
  return { url, attempt, navigationOutcome: 'TIMEOUT', detail: 'TIMEOUT', evidenceIds: evidence.map(idOf), ...overrides };
}

/** Run Status の入力。既定は、`deriveRunStatus` が `COMPLETE` を返すもの（すべて偽か 0、理由なし、検証済み、実行を終えた）。 */
export function runStatusInput(overrides: Partial<RunStatusInput> = {}): RunStatusInput {
  return {
    preflightFailed: false,
    safetyInvariantViolations: 0,
    safetyLedgerTruncated: false,
    incompleteReasons: [],
    unhandledFailures: 0,
    crawlLimitReached: false,
    requiredArtifactsValid: true,
    executionComplete: true,
    skippedRequiredWork: 0,
    blockedRequiredWork: 0,
    timedOutRequiredWork: 0,
    notObservedRequiredWork: 0,
    notVerifiedRequiredWork: 0,
    failedRequiredWork: 0,
    incompleteCollectorCount: 0,
    ...overrides,
  };
}

/**
 * Run の要約。既定は、`auditRun()` の既定の結果（監査した1ページ、`COMPLETE`、再試行なし、Safety の事象なし）に合う値。
 * 設定は `createTestConfig(FIXTURE_ORIGIN)`。`overrides` は項目を浅く上書きする（件数などを、ページに合わせて直すことはしない）。
 */
export function runSummary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    schemaVersion: 'run-schema/1.0',
    runId: FIXTURE_RUN_ID,
    toolVersion: '0.1.0',
    target: { id: 'test-target' },
    startUrl: fixtureUrl('/'),
    allowedOrigins: [FIXTURE_ORIGIN],
    runStatus: 'COMPLETE',
    startedAt: '2026-09-24T00:00:00.000Z',
    finishedAt: '2026-09-24T00:01:00.000Z',
    executions: [{ startedAt: '2026-09-24T00:00:00.000Z', finishedAt: '2026-09-24T00:01:00.000Z', endReason: 'COMPLETED' }],
    discoveredPageCount: 1,
    auditedPageCount: 1,
    partialPageCount: 0,
    failedPageCount: 0,
    skippedPageCount: 0,
    viewportPageCounts: {
      desktop: { audited: 1, partial: 0, failed: 0, skipped: 0 },
      mobile: { audited: 1, partial: 0, failed: 0, skipped: 0 },
    },
    environment: {
      nodeVersion: 'v24.0.0',
      platform: 'test',
      osRelease: 'test',
      arch: 'x64',
      playwrightVersion: '1.0.0',
      chromiumVersion: '140.0.0.0',
      userAgents: { desktop: 'agent-desktop', mobile: 'agent-mobile' },
    },
    effectiveConfig: createTestConfig(FIXTURE_ORIGIN),
    safety: {
      guardEnabled: true,
      blockedRequestsByMethod: {},
      blockedActions: { requests: 0, navigations: 0, externalActions: 0, popups: 0, downloads: 0, webSockets: 0 },
      excludedInteractionCandidateCount: 0,
      invariantViolationCount: 0,
      invariantViolations: [],
      recordTruncated: false,
    },
    unverifiedInteractionCount: 0,
    unverifiedInternalLinkCount: 0,
    retries: [],
    crawlLimits: { maxPagesReached: false, maxDepthReached: false, maxRuntimeReached: false },
    incompleteReasons: [],
    load: {
      minNavigationIntervalMs: createTestConfig(FIXTURE_ORIGIN).crawl.minNavigationIntervalMs,
      // L14: 1 ページの操作の上限は、指定したときだけ書く（テストの設定は指定しない）。
      navigationCount: 0,
      pacingWaitMs: 0,
      requests: {
        allowedOrigins: { count: 0, peakPerMinute: 0 },
        otherOrigins: { count: 0, peakPerMinute: 0 },
        servedFromCache: 0,
        withheldOtherOrigins: 0,
      },
    },
    ...overrides,
  };
}

/**
 * 表示のテストのための、サイトへの負荷の記録（`RunSummary.load`）の見本（L6。サイトへの負荷の制御の設計書 4.5）。
 * 項目ごとに異なる値にして、どの項目の値が表示のどこに出たかを見分けられるようにする。`runSummary({ load: loadDisplaySample() })`
 * のように渡す。実効の設定（`effectiveConfig.crawl` の間隔と候補の上限）には合わせない（表示は `load` の値だけを使うため）。
 */
export function loadDisplaySample(): RunLoad {
  return {
    minNavigationIntervalMs: 2500,
    maxInteractionsPerPage: 12,
    navigationCount: 1234,
    pacingWaitMs: 98_765,
    requests: {
      allowedOrigins: { count: 3400, peakPerMinute: 210 },
      otherOrigins: { count: 56, peakPerMinute: 7 },
      servedFromCache: 1500,
      withheldOtherOrigins: 89,
    },
  };
}

/**
 * 表示のテストのための、3回の実行（起動）の記録（`RunSummary.executions`）の見本（R6。中断した Run の再開の設計書 4.8）。
 * 1回目は実行時間の上限で止まり、2回目はプロセスが途中で終わり、3回目で最後の処理まで行った（再開は2回）。終わり方と時刻を
 * 実行ごとに変えて、どの実行の値が表示のどこに出たかを見分けられるようにする。`runSummary({ executions: executionsDisplaySample() })`
 * のように渡す。`startedAt` と `finishedAt`（Run の最初の開始と最後の終わり）には合わせない（表示は `executions` の値だけを使うため）。
 */
export function executionsDisplaySample(): RunSummary['executions'] {
  return [
    { startedAt: '2026-10-01T00:00:00.000Z', finishedAt: '2026-10-01T01:00:00.000Z', endReason: 'STOPPED_BY_RUNTIME_LIMIT' },
    { startedAt: '2026-10-02T00:00:00.000Z', finishedAt: '2026-10-02T00:30:15.000Z', endReason: 'INTERRUPTED_ABNORMALLY' },
    { startedAt: '2026-10-02T09:00:00.000Z', finishedAt: '2026-10-02T09:40:30.000Z', endReason: 'COMPLETED' },
  ];
}

/** `auditRun` の上書きの指定。 */
export interface AuditRunOptions {
  /** `runSummary(run)` に渡す。 */
  readonly run?: Partial<RunSummary>;
  /** 渡すと、既定のページの代わりに、そのまま使う。 */
  readonly pages?: readonly PageAuditResult[];
  /** 渡さない場合は、各ページの `findings` を、ページの順につないだもの。 */
  readonly findings?: readonly Finding[];
  /** `runStatusInput(statusInput)` に渡す（既定の `COMPLETE` の入力の、一部を上書きする）。 */
  readonly statusInput?: Partial<RunStatusInput>;
}

/** `auditRun()` の既定のページ: 監査した PAGE-000001（`/`）。Evidence は、次の順。 */
function defaultPages(): PageAuditResult[] {
  const desktopDom = dom(2, PAGE_1, 'desktop', JAPANESE_TEXT);
  const evidence = [
    metadata(1, PAGE_1),
    desktopDom,
    screenshot(3, PAGE_1, 'desktop', 'VIEWPORT'),
    screenshot(4, PAGE_1, 'desktop', 'FULL_PAGE'),
    dom(5, PAGE_1, 'mobile', JAPANESE_TEXT),
    screenshot(6, PAGE_1, 'mobile', 'VIEWPORT'),
    interaction(7, PAGE_1, 'VERIFIED', null),
    safety(8, PAGE_1, 'desktop'),
  ];
  return [page(PAGE_1, '/', 'AUDITED', evidence, [finding(1, 'WARN', 'LAYOUT', PAGE_1, [idOf(desktopDom)])])];
}

/**
 * Run の見本（`AuditRunResult`）。既定は、スキーマに合い、`deriveRunStatus(statusInput)` が `runStatus`（`COMPLETE`）と一致する。
 * - ページ: PAGE-000001（`/`、AUDITED）。Evidence は、metadata（robots.txt）、Desktop の DOM（日本語）、Desktop の VIEWPORT と FULL_PAGE の
 *   スクリーンショット、Mobile の DOM、Mobile の VIEWPORT のスクリーンショット、Desktop の Interaction（VERIFIED）、Desktop の Safety。
 * - Finding: WARN・LAYOUT の1件（Desktop の DOM を参照）。
 * 上書きしても、件数や Run Status を、ほかの項目に合わせて直すことはしない（`runStatus` と `statusInput` の一致は、呼ぶ側が保つ）。
 */
export function auditRun(options: AuditRunOptions = {}): AuditRunResult {
  const pages = options.pages ?? defaultPages();
  return {
    run: runSummary(options.run),
    pages,
    findings: options.findings ?? pages.flatMap((value) => value.findings),
    statusInput: runStatusInput(options.statusInput),
  };
}

/** COV-6: `collectedInPartsAuditRun` の件数（今までの件数の上限を超える数）。 */
export const COLLECTED_IN_PARTS_SAMPLE_COUNTS = Object.freeze({ links: 3_000, axeNodes: 150, colorSamples: 1_500, headings: 600 });

/**
 * COV-6: 件数の上限で打ち切らずに分けて集めた、新しい形の記録の見本。既定の Run の PAGE-000001 に、`collectedInParts` を持つリンク・色・DOM の
 * Evidence と、要素 150 件の axe の Evidence（`omittedNodeCount` 0）を足し、axe の要素ごとの Finding（ACCESSIBILITY）を付ける。
 */
export function collectedInPartsAuditRun(): AuditRunResult {
  const counts = COLLECTED_IN_PARTS_SAMPLE_COUNTS;
  const links = record('link', 20, PAGE_1, 'desktop', {
    links: Array.from({ length: counts.links }, (_value, index) => {
      const url = fixtureUrl(`/items/${index}`);
      return {
        sourcePageId: PAGE_1,
        anchorText: `Item ${index}`,
        ariaLabel: null,
        title: null,
        rawHref: `/items/${index}`,
        normalized: { ok: true as const, url },
        admission: { kind: 'INTERNAL_NAVIGABLE' as const, url },
        truncated: false,
      };
    }),
    omittedLinkCount: 0,
    collectedInParts: 2,
  });
  const axe = record('accessibility', 21, PAGE_1, 'desktop', {
    status: 'COMPLETE',
    frameScope: 'SAME_ORIGIN_ONLY',
    scrollPosition: { scrollX: 0, scrollY: 0 },
    violations: [{
      ruleId: 'image-alt',
      impact: 'critical',
      help: 'Images must have alternate text',
      helpUrl: 'https://dequeuniversity.invalid/rules/image-alt',
      tags: ['wcag2a'],
      nodes: Array.from({ length: counts.axeNodes }, (_value, index) => ({
        impact: 'critical' as const,
        targetSelectors: [`#image-${index}`],
        failureSummary: 'Fix any of the following: ...',
        htmlSnippet: `<img id="image-${index}">`,
        truncated: false,
      })),
      omittedNodeCount: 0,
    }],
    incomplete: [],
  });
  const red: CssColorEvidence = { css: 'rgba(200, 0, 0, 1)', red: 200, green: 0, blue: 0, alpha: 1 };
  const white: CssColorEvidence = { css: 'rgba(255, 255, 255, 1)', red: 255, green: 255, blue: 255, alpha: 1 };
  const color = record('color', 22, PAGE_1, 'desktop', {
    scrollPosition: { scrollX: 0, scrollY: 0 },
    textSamples: Array.from({ length: counts.colorSamples }, (_value, index) => ({
      selector: `#text-${index}`,
      text: `Text ${index}`,
      foreground: { status: 'OBSERVED' as const, color: red },
      background: { status: 'OBSERVED' as const, color: white },
      contrast: { status: 'OBSERVED' as const, ratio: 4.5, effectiveForeground: red },
      boundingArea: 10,
      visibleArea: 10,
      truncated: false,
    })),
    textSamplesTruncated: false,
    foregroundDistribution: [{ color: red, area: counts.colorSamples * 10, proportion: 1, sampleCount: counts.colorSamples }],
    omittedDistributionEntryCount: 0,
    observedArea: counts.colorSamples * 10,
    collectedInParts: 2,
  });
  const desktopDom = dom(23, PAGE_1, 'desktop', JAPANESE_TEXT.repeat(4_000), {
    headings: Array.from({ length: counts.headings }, (_value, index) => ({ level: 2, text: `見出し ${index}`, truncated: false })),
    collectedInParts: 2,
  });
  const axeFindings = Array.from({ length: counts.axeNodes }, (_value, index) => finding(100 + index, 'ERROR', 'ACCESSIBILITY', PAGE_1, [idOf(axe)], {
    ruleId: 'A11Y_IMAGE_ALT',
    message: `axe のルール「image-alt」の違反を検出しました（impact: critical、対象: #image-${index}）。`,
  }));
  const evidence = [metadata(1, PAGE_1), desktopDom, links, axe, color, screenshot(3, PAGE_1, 'desktop', 'VIEWPORT'), safety(8, PAGE_1, 'desktop')];
  return auditRun({ pages: [page(PAGE_1, '/', 'AUDITED', evidence, axeFindings)] });
}

/** BN-c・BN-d: `beaksightBlockAuditRun` の止めた script の URL と、止めた要求の失敗の理由。 */
export const BLOCK_SAMPLE_SCRIPT_URL = fixtureUrl('/assets/app.js');
export const BLOCK_SAMPLE_BLOCKED_TEXT = 'net::ERR_BLOCKED_BY_CLIENT.Inspector';

/**
 * BN-c・BN-d（設計書 `2026-10-23-beaksight-bundle-beaksight-block-noise-design.md` 3.3・3.5）: BeakSight の遮断と指摘の関係の 3 つの区分と SAFETY を持つ Run の見本。
 * スキーマに合い、Run Status は `COMPLETE`。表示用モデル・HTML・バンドルのテストが使う。
 * - PAGE-000001（desktop）: 読み込みの最中に BeakSight が止めた script（network の失敗）と、ページを離れた後に止めた DELETE（時点 `CLOSING`）。Finding は、
 *   止めた script の `SCRIPT_LOAD_FAILED`（`CAUSED`。ERROR）、`MISSING_TITLE`（`POSSIBLE`。WARN）、`HTTP_4XX`（`NONE`。敏感でない。ERROR）、SAFETY の 1 件
 *   （閉じる途中の DELETE）。
 * - PAGE-000002（desktop）: 遮断なし。Finding は `MISSING_TITLE`（`NONE`。WARN）。
 * - Finding の並び（ID の 1〜5）: CAUSED、POSSIBLE、NONE、NONE、SAFETY。
 */
export function beaksightBlockAuditRun(): AuditRunResult {
  const p1Dom = dom(1, PAGE_1, 'desktop', 'p1', { title: null });
  const p1Network = network(2, PAGE_1, 'desktop', [
    networkFailure(BLOCK_SAMPLE_SCRIPT_URL, 'script', BLOCK_SAMPLE_BLOCKED_TEXT, { blockedByBeakSight: true, phase: 'LOAD' }),
  ]);
  // ページを離れた後に止めた DELETE（閉じる途中の遮断。SAFETY の Finding の事象。BN-R0 の M-3）。
  const p1Safety = safety(3, PAGE_1, 'desktop', {
    load: { kind: 'PAGE_AUDIT' },
    blockedRequestsByMethod: { DELETE: 1 },
    blockedRequests: [{ method: 'DELETE', url: fixtureUrl('/api/session'), reason: 'NON_READ_METHOD', resourceType: 'xhr', phase: 'CLOSING' }],
  });
  const p2Dom = dom(4, PAGE_2, 'desktop', 'p2', { title: null });
  const p2Safety = safety(5, PAGE_2, 'desktop', { load: { kind: 'PAGE_AUDIT' } });
  const findings = [
    finding(1, 'ERROR', 'RESOURCE', PAGE_1, [idOf(p1Network)], {
      ruleId: 'SCRIPT_LOAD_FAILED',
      message: `script の読み込みに失敗しました（URL: ${BLOCK_SAMPLE_SCRIPT_URL}、エラー: ${BLOCK_SAMPLE_BLOCKED_TEXT}）。`,
    }),
    finding(2, 'WARN', 'DOM', PAGE_1, [idOf(p1Dom)], { ruleId: 'MISSING_TITLE', message: '<title> 要素がありません。' }),
    finding(3, 'ERROR', 'HTTP', PAGE_1, [idOf(p1Network)], { ruleId: 'HTTP_4XX', message: 'ページのナビゲーションの応答が HTTP ステータス 404 でした。' }),
    finding(4, 'WARN', 'DOM', PAGE_2, [idOf(p2Dom)], { ruleId: 'MISSING_TITLE', message: '<title> 要素がありません。' }),
    finding(5, 'SAFETY', 'SAFETY', PAGE_1, [idOf(p1Safety)], { ruleId: 'SAFETY_NON_READ_REQUEST_BLOCKED' }),
  ] as const;
  return auditRun({
    run: {
      discoveredPageCount: 2,
      auditedPageCount: 2,
      viewportPageCounts: {
        desktop: { audited: 2, partial: 0, failed: 0, skipped: 0 },
        mobile: { audited: 2, partial: 0, failed: 0, skipped: 0 },
      },
    },
    pages: [
      // BN-a の印（`load`・`blockedByBeakSight`・`phase`）を持つので、page.json の今の版にする。
      page(PAGE_1, '/', 'AUDITED', [p1Dom, p1Network, p1Safety], [findings[0], findings[1], findings[2], findings[4]], { schemaVersion: PAGE_SCHEMA_VERSION }),
      page(PAGE_2, '/second.html', 'AUDITED', [p2Dom, p2Safety], [findings[3]], { schemaVersion: PAGE_SCHEMA_VERSION }),
    ],
    findings: [...findings],
  });
}

/**
 * HTML とバンドルのテストのための Run の見本。スキーマに合い、Run Status は `PARTIAL`（`deriveRunStatus` と一致）。
 * - 危険な文字列（`HOSTILE_STRINGS`）: Finding の文言、DOM の題名と可視テキスト、Interaction の対象の名前と理由の詳細、Run の理由の `detail`、
 *   PAGE-000002 の URL（クエリ）、Finding の `pageUrl`（`javascript:`）。
 * - `mailto:` と `tel:` の URL（`SPECIAL_SCHEME_URLS`）: Cross-page の Finding の `pageUrl`。
 * - 日本語: DOM の可視テキスト（`JAPANESE_TEXT`）と Finding の文言。
 * - 再試行したページ: PAGE-000001 の1回目の試行（TIMEOUT）の Desktop の DOM と、`retry-1` のスクリーンショット。
 * - Finding: ERROR、WARN、INFO、SAFETY のすべて。Cross-page の Finding と、スクリーンショットを直接参照する Finding を含む。
 */
export function edgeCaseAuditRun(): AuditRunResult {
  // PAGE-000001: 再試行の前の試行（1〜2）と、最終の試行（3〜9）。
  const retryDom = dom(1, PAGE_1, 'desktop', '再試行の前の本文');
  const retryShot = screenshot(2, PAGE_1, 'desktop', 'VIEWPORT', 1);
  const finalDom = dom(3, PAGE_1, 'desktop', `${JAPANESE_TEXT}\n${HOSTILE_TEXT}`, { title: `日本語の題名 ${HOSTILE_STRINGS.scriptTag}` });
  const interactionEvidence = interaction(8, PAGE_1, 'NOT_VERIFIABLE', 'CHECK_NOT_COMPLETED', {
    accessibleName: `メニュー ${HOSTILE_STRINGS.attributeBreak}`,
    reason: 'CANDIDATE_IDENTITY_NOT_REDISCOVERED',
    reasonDetail: HOSTILE_TEXT,
  });
  const safetyEvidence = safety(9, PAGE_1, 'desktop');
  const startEvidence = [
    retryDom,
    retryShot,
    finalDom,
    screenshot(4, PAGE_1, 'desktop', 'VIEWPORT'),
    screenshot(5, PAGE_1, 'desktop', 'FULL_PAGE'),
    dom(6, PAGE_1, 'mobile', JAPANESE_TEXT),
    screenshot(7, PAGE_1, 'mobile', 'VIEWPORT'),
    interactionEvidence,
    safetyEvidence,
  ];
  // PAGE-000002: URL のクエリに危険な文字列がある。
  const secondPath = `/search.html?q=${HOSTILE_STRINGS.scriptTag}`;
  const secondDom = dom(10, PAGE_2, 'desktop', '2ページ目の本文');
  const secondShot = screenshot(11, PAGE_2, 'desktop', 'VIEWPORT');

  const findings = [
    finding(1, 'ERROR', 'JAVASCRIPT', PAGE_1, [idOf(finalDom)], { message: `日本語の指摘: ${HOSTILE_TEXT}` }),
    finding(2, 'WARN', 'CROSS_PAGE', null, [idOf(finalDom)], { pageUrl: SPECIAL_SCHEME_URLS.mailto }),
    finding(3, 'INFO', 'CROSS_PAGE', null, [idOf(finalDom)], { pageUrl: SPECIAL_SCHEME_URLS.tel }),
    finding(4, 'INFO', 'CROSS_PAGE', null, [idOf(secondDom)], { pageUrl: HOSTILE_STRINGS.javascriptUrl }),
    finding(5, 'WARN', 'LAYOUT', PAGE_2, [idOf(secondShot)], { pageUrl: fixtureUrl(secondPath) }),
    finding(6, 'SAFETY', 'SAFETY', PAGE_1, [idOf(safetyEvidence)]),
  ] as const;
  const incompleteReasons: IncompleteReason[] = [{ code: 'REQUIRED_WORK_NOT_VERIFIED', detail: HOSTILE_TEXT }];

  return {
    run: runSummary({
      runStatus: 'PARTIAL',
      discoveredPageCount: 2,
      auditedPageCount: 2,
      viewportPageCounts: {
        desktop: { audited: 2, partial: 0, failed: 0, skipped: 0 },
        mobile: { audited: 2, partial: 0, failed: 0, skipped: 0 },
      },
      unverifiedInteractionCount: 1,
      retries: [retry(fixtureUrl('/'), 1, [retryDom, retryShot])],
      incompleteReasons,
    }),
    pages: [
      page(PAGE_1, '/', 'AUDITED', startEvidence, [findings[0], findings[5]]),
      page(PAGE_2, secondPath, 'AUDITED', [secondDom, secondShot], [findings[4]]),
    ],
    findings: [...findings],
    statusInput: runStatusInput({ incompleteReasons: structuredClone(incompleteReasons), notVerifiedRequiredWork: 1 }),
  };
}

/**
 * 監査したサイトが持っていた、ページの成果物のパスと同じ形の文字列（合成。この Run にないページ `PAGE-000777` の、配置の owner が作る名前の形を一通り）。
 * 先頭は page.json の形、2 番目は再試行の前の画像の形。
 */
export const SITE_STRINGS_SHAPED_LIKE_REFERENCES = Object.freeze([
  'pages/PAGE-000777/page.json',
  'pages/PAGE-000777/retry-1/desktop/viewport.png',
  'pages/PAGE-000777/visible-text.txt',
  'pages/PAGE-000777/desktop/viewport.png',
  'pages/PAGE-000777/mobile/full-page.png',
  'pages/PAGE-000777/revisit-1/desktop/viewport.png',
  'pages/PAGE-000777/desktop/stress-320/viewport.png',
  'pages/PAGE-000777/desktop/state-1/viewport.png',
  'pages/PAGE-000777/desktop/recheck/viewport.png',
  'pages/PAGE-000777/desktop/focus-1/viewport.png',
  'pages/PAGE-000777/desktop/reveal-1/viewport.png',
  'pages/PAGE-000777/desktop/part-2/full-page.png',
] as const);

/**
 * `edgeCaseAuditRun` に、サイト由来の値として `SITE_STRINGS_SHAPED_LIKE_REFERENCES` を持たせた Run の見本。BeakSight が書く参照の欄（スクリーンショットの
 * `relativePath` など）は変えない。
 * - PAGE-000001 の最終の Desktop の DOM: 題名が先頭の文字列、画像の `src` が 2 番目の文字列。
 * - PAGE-000001 の link の Evidence（足す）: 文字列ごとに 1 つのリンク（`rawHref`・`anchorText`・`title` がその文字列）。
 * - Finding の 1 件目（PAGE-000001 の JAVASCRIPT）: 文言が先頭の文字列。
 */
export function siteStringsShapedLikeReferencesAuditRun(): AuditRunResult {
  const base = edgeCaseAuditRun();
  const [pageJsonShaped, retryShaped] = SITE_STRINGS_SHAPED_LIKE_REFERENCES;
  const finalDomId = createEvidenceId('dom', 3);
  const messageFindingId = createFindingId(1);
  const links = record('link', 30, PAGE_1, 'desktop', {
    links: SITE_STRINGS_SHAPED_LIKE_REFERENCES.map((value) => ({
      sourcePageId: PAGE_1,
      anchorText: value,
      ariaLabel: null,
      title: value,
      rawHref: value,
      normalized: { ok: true as const, url: fixtureUrl(`/${value}`) },
      admission: { kind: 'INTERNAL_NAVIGABLE' as const, url: fixtureUrl(`/${value}`) },
      truncated: false,
    })),
    omittedLinkCount: 0,
  });
  const withSiteStrings = (value: EvidenceRecord): EvidenceRecord =>
    (value.evidenceId === finalDomId && value.type === 'dom'
      ? {
        ...value,
        payload: {
          ...value.payload,
          title: pageJsonShaped,
          images: [{ src: retryShaped, resolvedUrl: fixtureUrl(`/${retryShaped}`), alt: 'image', complete: true, naturalWidth: 1, naturalHeight: 1, truncated: false }],
        },
      }
      : value);
  const withMessage = (value: Finding): Finding => (value.findingId === messageFindingId ? { ...value, message: pageJsonShaped } : value);
  return {
    ...base,
    pages: base.pages.map((value) => (value.pageId === PAGE_1
      ? { ...value, evidence: [...value.evidence.map(withSiteStrings), links], findings: value.findings.map(withMessage) }
      : value)),
    findings: base.findings.map(withMessage),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// MEM-3: ページの結果の置き場所（`src/core/run-page-store.ts`）
// ---------------------------------------------------------------------------------------------------------------

/** ページの並びを、置き場所に入れたもの（要約は `summaryOf` で作る。省略は `null`）。 */
export async function storeOf<TSummary = null>(
  pages: readonly PageAuditResult[],
  summaryOf: (page: PageAuditResult) => TSummary = () => null as TSummary,
): Promise<RunPageStore<TSummary>> {
  const store = createRunPageStore<TSummary>();
  for (const value of pages) {
    await store.add(value, summaryOf(value));
  }
  return store;
}

/** ページの並び（配列か置き場所）の、全部のページ（テストで中身を確かめるため。全部を戻す）。 */
export const pagesArrayOf = async (pages: RunPages): Promise<readonly PageAuditResult[]> => runPagesArrayOf(pages);

/** 確定した Run の、ページを配列に戻したもの（Run Coordinator が返す置き場所の Run を、今の形で確かめるため）。 */
export async function auditRunArrayOf(result: AuditRunResult<RunPages>): Promise<AuditRunResult> {
  return { ...result, pages: await runPagesArrayOf(result.pages) };
}
