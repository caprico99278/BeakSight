// R15d（Task 14〜17 の設計書 5.6、実装計画 Task 15 の Step 1）: Run Coordinator の BFS、上限、再試行、Run Status の入力。
// 偽の Page Auditor、偽の PREFLIGHT、偽の環境の事実、偽の metadata の取得を使い、Browser は起動しない。
// Run のディレクトリは、Run Coordinator が実際に作る（DEF-009）。出力先は、ハーネスごとに、一時ディレクトリの下の別の場所にする。
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { evaluateCrossPageRules } from '../../src/audit/cross-page-rules.js';
import type { BrowserContextFactory, ContextWorkAttribution, SafetyLedgerFactory } from '../../src/browser/context-factory.js';
import type { MainFrameLoadObservation } from '../../src/browser/main-frame-load.js';
import { ResourceCache } from '../../src/safety/resource-delivery.js';
import type { TabContextOwnerOptions } from '../../src/browser/tab-context-owner.js';
import type { RunAuthentication } from '../../src/orchestration/authenticated-run.js';
import type { AuditConfig } from '../../src/config/types.js';
import { runArtifactDirectory } from '../../src/core/artifact-layout.js';
import { RUN_LANE_CEILING } from '../../src/core/run-lane-governor.js';
import { concurrencyMeter, fakeRunLaneGovernor } from '../helpers/fake-run-lane-governor.js';
import {
  VIEWPORT_PROFILES,
  evidenceStateIdOf,
  type AuditRunResult,
  type EvidenceRecord,
  type EvidenceRecordFor,
  type Finding,
  type IncompleteReason,
  type PageAuditOutcome,
  type PageAuditResult,
  type PageId,
  type RunEnvironment,
  type RunProgressReport,
  type ViewportAuditResult,
  type ViewportProfile,
} from '../../src/core/contracts.js';
import {
  INTERACTION_REASON_CODES_BY_STATUS,
  PAGE_SCHEMA_VERSION,
  type InteractionCandidateEvidence,
  type InteractionChangeEvidence,
  type InteractionEvidence,
  type InteractionNotVerifiableKind,
  type LinkEvidence,
  type NavigationOutcomeKind,
  type NormalizedHttpUrlEvidence,
  type SiteMetadataKind,
} from '../../src/core/evidence-types.js';
import { createEvidenceId, createFindingId, createSha256Fingerprint } from '../../src/core/ids.js';
import { BROWSER_CLOSE_TIMEOUT_MS, CONTEXT_CLOSE_TIMEOUT_MS } from '../../src/core/limits.js';
import { validateArtifact } from '../../src/core/schema-validator.js';
import { derivePageAuditStatus, deriveRunStatus } from '../../src/core/status.js';
import { classifyUrl } from '../../src/core/admission-policy.js';
import { LOAD_PEAK_WINDOW_MS, type LoadMeter } from '../../src/crawl/load-meter.js';
import { createNavigationPacer, NavigationPacerHaltedError, type NavigationPacer } from '../../src/crawl/navigation-pacer.js';
import { wait } from '../../src/core/deadline.js';
import { normalizeUrl } from '../../src/core/normalize-url.js';
import type { collectSiteMetadata, SiteMetadataResult } from '../../src/orchestration/site-metadata.js';
import { sitemapEvidenceFromMetadata } from '../../src/crawl/sitemap-evidence.js';
import type { collectRunEnvironment } from '../../src/orchestration/environment.js';
import { createEvidenceRecord } from '../../src/orchestration/evidence-builder.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';
import { CrawlFrontier } from '../../src/orchestration/crawl-frontier.js';
import type { PageAuditAttempt, PageAuditorDependencies } from '../../src/orchestration/page-auditor.js';
import {
  PASSIVE_CONTEXT_CLOSE_DEADLINE_MESSAGE,
  PassiveContextCloseDeadlineError,
  type PassiveSessionCloseFailure,
} from '../../src/orchestration/passive-session-close.js';
import type { PassiveSessionDeadlineOptions } from '../../src/orchestration/passive-session-open.js';
import {
  BROWSER_CLOSE_DEADLINE_MESSAGE,
  type PreflightFailure,
  type PreflightResult,
  type runPreflight,
} from '../../src/orchestration/preflight.js';
import {
  RETRYABLE_NAVIGATION_FAILURE_DETAILS,
  RunCoordinator,
  RunDirectoryUnavailableError,
  RunNotResumableError,
  RunResumeUnavailableError,
  type RunCoordinatorCheckpointConclusion,
  type RunCoordinatorDependencies,
  type RunCoordinatorResumeInput,
  type RunNotice,
  type RunPageAuditor,
  type StoredAuditRunResult,
} from '../../src/orchestration/run-coordinator.js';
import {
  checkRunCheckpointConsistency,
  checkRunCheckpointPageConsistency,
  createRunCheckpoint,
  decideRunResumption,
  RUN_CHECKPOINT_PAGE_SCHEMA_VERSION,
  RUN_CHECKPOINT_SCHEMA_VERSION,
  type RunCheckpoint,
  type RunCheckpointInput,
  type RunCheckpointPage,
} from '../../src/orchestration/run-checkpoint.js';
import { createRunIdFromTime } from '../../src/orchestration/run-id.js';
import type {
  RunCheckpointSessionStart,
  RunCheckpointSessionStartOptions,
} from '../../src/orchestration/run-checkpoint-session.js';
import {
  SITE_UNAVAILABLE_RECHECK_DELAYS_MS,
  SITE_UNAVAILABLE_SKIP_REASON,
  SITE_UNAVAILABLE_SLOWDOWN_FACTOR,
  SITE_UNAVAILABLE_SLOWDOWN_MAX_FACTOR,
} from '../../src/orchestration/site-availability.js';
import { safetyEventsEvidenceFromSnapshot, SafetyLedger, summarizePageSafety } from '../../src/safety/safety-ledger.js';
import { runPageCountOf, type RunPages } from '../../src/core/run-page-store.js';
import { isRecordedRequestUrlRedactionMaterial } from '../../src/safety/redact.js';
import {
  countInteractionOutcomes,
  countPagesByIncompleteReason,
  countPagesByStatus,
  countPartialViewports,
  countViewportPages,
} from '../../src/orchestration/run-aggregation.js';
import { ArtifactWriter, earlierAttemptEvidenceIds } from '../../src/report/artifact-writer.js';
import { interactionReuseKeyOf } from '../../src/orchestration/run-audit-memory.js';
import { auditRunArrayOf, dom, interaction } from '../helpers/audit-run-fixture.js';
import { EMPTY_STRESS_LAYOUT, NO_RULES, createFakeAuditLoadPorts } from '../helpers/fake-audit-load-ports.js';
import { PageAuditor } from '../../src/orchestration/page-auditor.js';
import { pageAuditDepthOf, type PageAuditDepth } from '../../src/orchestration/page-audit-plan.js';
import { DEBUG_TIMING_FILE_NAME } from '../../src/core/debug-timing.js';
import { createTestConfig, type TestConfigOverrides } from '../helpers/test-config.js';
import { clockOf } from '../helpers/fake-clock.js';

// Cross-page rule の失敗と例外を再現するため、評価の関数だけを差し替えられるようにする（既定は本物の関数）。Run Coordinator には Rule の評価を
// 差し込む口がなく、正しい Rule は評価の失敗を返さないので、Run の入力からは起こせない（Q28b）。
vi.mock(import('../../src/audit/cross-page-rules.js'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, evaluateCrossPageRules: vi.fn(actual.evaluateCrossPageRules) };
});

const ORIGIN = 'http://127.0.0.1:4173';
const START_PATH = '/index.html';
const STARTED_AT = new Date('2026-09-24T01:02:03.000Z');
/** Browser を閉じる期限のテストで注入する、短い期限（実際の時間を待つのは、これだけにする。R15r-4）。 */
const SHORT_BROWSER_CLOSE_TIMEOUT_MS = 100;

/** ハーネスの出力先を置く一時ディレクトリ（テストの後に消す）。 */
let workDirectory: string;
let harnessCount = 0;

beforeAll(async () => {
  workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-run-coordinator-'));
});

afterAll(async () => {
  await rm(workDirectory, { recursive: true, force: true });
});
/** 偽のページの監査1回で進む時間（既定）。 */
const DEFAULT_AUDIT_DURATION_MS = 10;
/** 待たない待ちの関数（ハーネスの既定の `sleep`。確かめ直しの前の待ち（SU5、SU6）を、実際に待たないため）。 */
const NO_WAIT = async (_ms: number): Promise<void> => undefined;

// ---------------------------------------------------------------------------------------------------------------
// 偽のサイトと、偽の Page Auditor
// ---------------------------------------------------------------------------------------------------------------

/** 1回の試行のナビゲーション。省略すると `OK`（HTTP 200）。 */
interface AttemptSpec {
  readonly outcome: NavigationOutcomeKind;
  /** `OK` の場合の HTTP ステータス。 */
  readonly httpStatus?: number;
  /** `OK` 以外の場合の、`NAVIGATION_FAILED` の detail。 */
  readonly detail?: string;
  /**
   * その試行の結果に付ける、サイトの不調の印（`PageAuditOutcome.siteUnavailableDetail`。SU3a）。省略すると `null`（不調を検知しない）。
   * ビューポートの結果は、この印によらず、上の `outcome` と `detail` から作る。
   */
  readonly siteUnavailableDetail?: string;
}

interface InteractionSpec {
  readonly status: InteractionEvidence['status'];
  readonly notVerifiableKind?: InteractionNotVerifiableKind;
  /** DEF-330: 操作で開いた状態（構造の鍵と状態）。試行の時点で読む。 */
  readonly opened?: (deps: PageAuditorDependencies) => Promise<{ readonly structureKey: string; readonly status: 'AUDITED' | 'SAME_STRUCTURE_SEEN' } | null>;
  /** DEF-330: 使い回せる結果として、この鍵で Run の覚えに記録する（`opened` が `null` なら候補を確かめない）。使い回せる前の結果があれば、確かめずに参照を記録する。 */
  readonly decidedKey?: string;
}

interface FakePageSpec {
  /** 文書の順のリンク（パスか、絶対 URL か、`mailto:` など）。 */
  readonly links?: readonly string[];
  /** 試行ごとのナビゲーション。足りない試行は `OK`。 */
  readonly attempts?: readonly AttemptSpec[];
  readonly interactions?: readonly InteractionSpec[];
  /** Page の Ledger に記録する、不変条件の違反の数。 */
  readonly violations?: number;
  /**
   * Page の最後の Ledger（Mobile）に記録する、不変条件の違反の数（R4a2b-fix-round-1）。偽の Page Auditor は、ページの中の違反の確かめを
   * Desktop の後にだけ行うので、この違反は、ページの中の確かめでは見つからない（本物の Page Auditor で、ページの最後の Context の Ledger に
   * 記録された違反と同じ）。
   */
  readonly violationsAfterLastCheck?: number;
  /** DEF-320: 結果を返す前に、どの作業の Ledger でもない Run の登録の Ledger（段の持ち主の Context の Ledger と同じ）に記録する違反の数。 */
  readonly contextViolations?: number;
  /** Page の Ledger に記録する、遮断した POST の数。 */
  readonly blockedPosts?: number;
  /** Desktop のビューポートを PARTIAL にする。 */
  readonly partial?: boolean;
  /** ページの Finding を1つ作る。 */
  readonly finding?: boolean;
  /** 監査の呼び出しで例外を投げる（Desktop の Ledger に `violations` と `blockedPosts` を記録してから投げる）。 */
  readonly throws?: boolean;
  /** 2回目以降の試行（再試行）で、例外を投げる。 */
  readonly throwsOnRetry?: boolean;
  /** ページの結果に、スキーマにない項目を加える（page のスキーマに合わない結果にする）。 */
  readonly schemaInvalid?: boolean;
  /** 結果に付ける、セッションの切れの場所（省略すると切れなし）。 */
  readonly authSessionLostDetail?: string;
  /** 監査1回で進む時間。 */
  readonly durationMs?: number;
  /** 監査の呼び出しのたびに（試行ごとに）、監査の途中で呼ぶ（R4b2。監査の途中で止める印を付けるため）。 */
  readonly duringAudit?: (deps: PageAuditorDependencies) => void;
  /** PERF-02 の S8: 結果を返す前に待つ（並列の作業の終わる順を決めるため）。 */
  readonly beforeReturn?: () => Promise<void>;
  /**
   * PERF-03 の S10: Desktop で、作りの鍵と中身の要約（名前の digest）から DUP の深さを決めて口に知らせる（口がなければ何もしない）。`before` は決める前に待ち、
   * `after` は決めた後に呼ぶ（並列の作業の決める順を決めるため）。
   */
  readonly template?: {
    readonly key: string;
    readonly content: string;
    readonly before?: () => Promise<void>;
    readonly after?: () => void;
  };
  /**
   * Desktop の `link` の Evidence の Link の一覧を、配列でない値にする（R4b2。`markFinished` の後、Link の取り出しで、巡回が予期しない
   * 例外で止まる形を作るため。page のスキーマにも合わない）。
   */
  readonly malformedLinks?: boolean;
}

type FakeSite = Readonly<Record<string, FakePageSpec>>;

const urlOf = (path: string): NormalizedHttpUrlEvidence => {
  const normalized = normalizeUrl(path, `${ORIGIN}/`, new Set());
  if (!normalized.ok) {
    throw new Error(`test URL must be normalizable: ${path}`);
  }
  return normalized.url;
};

const pathOf = (url: string): string => new URL(url).pathname;

const linkEvidence = (pageId: PageId, pageUrl: string, href: string): LinkEvidence => {
  const normalized = normalizeUrl(href, pageUrl, new Set());
  return {
    sourcePageId: pageId,
    anchorText: href,
    ariaLabel: null,
    title: null,
    rawHref: href,
    normalized,
    admission: normalized.ok
      ? classifyUrl(new URL(normalized.url), { allowedOrigins: new Set([ORIGIN]) })
      : { kind: 'SPECIAL_SCHEME_RECORD_ONLY', rawUrl: href, scheme: href.split(':', 1)[0] ?? '' },
    truncated: false,
  };
};

const interactionCandidate = {
  candidateId: `interaction-candidate:${createSha256Fingerprint('toggle')}`,
  ordinal: 0,
  tagName: 'button',
  role: null,
  accessibleName: 'Toggle details',
  textFingerprint: createSha256Fingerprint('Toggle details'),
  ariaExpanded: 'false',
  ariaControls: 'accordion-panel',
  ariaSelected: null,
  controlledVisible: false,
  controlledHidden: true,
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
} satisfies InteractionCandidateEvidence;

const unchangedInteraction = {
  before: interactionCandidate,
  after: interactionCandidate,
  identityStatus: 'MATCHED',
  changedFields: [],
  changedAttributes: [],
  changedAttributesTruncated: false,
  detailsOpenBefore: null,
  detailsOpenAfter: null,
} satisfies InteractionChangeEvidence;

// C18n: 理由は status に合うコード（一覧の最初のコード）、詳細は `test <status>`。
const interactionPayload = (spec: InteractionSpec): InteractionEvidence => ({
  candidateId: interactionCandidate.candidateId,
  status: spec.status,
  reason: INTERACTION_REASON_CODES_BY_STATUS[spec.status][0],
  reasonDetail: `test ${spec.status}`,
  evidence: unchangedInteraction,
  work: {
    status: spec.status,
    reason: INTERACTION_REASON_CODES_BY_STATUS[spec.status][0],
    reasonDetail: `test ${spec.status}`,
    evidence: unchangedInteraction,
  },
  lifecycle: { status: 'CLOSED', reason: null, reasonDetail: null },
  notVerifiableKind: spec.status === 'NOT_VERIFIABLE' ? spec.notVerifiableKind ?? 'OBSERVED_NO_CHANGE' : null,
});

interface AuditCall {
  readonly url: NormalizedHttpUrlEvidence;
  readonly pageId: PageId;
  /** Run Coordinator が渡した、再試行を区別する情報（DEF-007）。 */
  readonly attempt: PageAuditAttempt | undefined;
}

interface FakeWorld {
  nowMs: number;
  readonly auditCalls: AuditCall[];
  readonly createdAuditors: PageAuditorDependencies[];
  /** 偽の Page Auditor が返した結果（呼び出しの順）。 */
  readonly auditOutcomes: PageAuditOutcome[];
  /**
   * Coordinator が PREFLIGHT に渡した Ledger の factory。本番では、Context の factory がこれで Ledger を作るので、偽の環境の事実、
   * 偽の metadata の取得、偽の Page Auditor も、これで Ledger を作る。
   */
  createSafetyLedger: SafetyLedgerFactory | null;
  /** 偽の PREFLIGHT が呼ばれた時点で、渡された Run のディレクトリがあったか（呼ばれていなければ `null`。DEF-009）。 */
  runDirectoryExistedAtPreflight: boolean | null;
  /**
   * 偽の Page Auditor が、Desktop の Ledger に記録した後に、注入された違反の確かめ（`safetyViolationRecorded`）を呼んだ結果
   * （呼び出しの順。C18f）。本物の Page Auditor が、次のビューポートの前に確かめるのと同じ時点である。
   */
  readonly safetyChecks: boolean[];
  /**
   * 偽の Page Auditor が、Mobile の Ledger に記録した後に、記録しない違反の確かめ（`safetyViolationDetected`）を呼んだ結果（呼び出しの順。DEF-236 の修正）。
   * 本物の Page Auditor が、ビューポートの終わりに、次の読み込みの前に見せたまま待つかを決める時点と同じである。
   */
  readonly lateSafetyChecks: boolean[];
  /**
   * 偽の Page Auditor が、注入された `navigationPacer` の待ちを終えて読み込みを始めた時刻（`nowMs`。読み込みの順。`paceNavigations` が
   * 真のときだけ記録する。R7b。再開の直後の最初の読み込みの開始を確かめるため）。
   */
  readonly navigationStartedAtMs: number[];
  /**
   * 観測を渡す偽の metadata の取得（`metadataObservations`。SU3b）が、間隔の待ちを終えて読み込みを始めた（受け口に観測を渡した）ファイル
   * （読み込みの順）。
   */
  readonly metadataNavigations: SiteMetadataKind[];
  /** 観測を渡す偽の metadata の取得で、間隔の待ち（Run Coordinator が渡した `beforeNavigation`）が投げた例外（呼び出しの順。SU3b）。 */
  readonly metadataWaitErrors: unknown[];
  /** PERF-03 の S10: 偽の Page Auditor が口に知らせた DUP の決め（知らせた順。作り直しの試行も足す）。 */
  readonly samenessDecisions: { readonly path: string; readonly depth: PageAuditDepth; readonly sameAs: PageId | null }[];
}

/** Coordinator が PREFLIGHT に渡した factory で、Ledger を作る（本番の Context の factory と同じ経路）。 */
function ledgerFrom(world: FakeWorld): SafetyLedger {
  if (world.createSafetyLedger === null) {
    throw new Error('the fake PREFLIGHT has not received the Safety Ledger factory');
  }
  return world.createSafetyLedger();
}

/**
 * PERF-03 の S6: 偽の Context の factory。本物と同じく、作業の包み（`WorkContextFactory`）の中の作成は、Ledger をその作業に帰属させる（Ledger は Run の登録の
 * factory で作る）。作った Context の代わりに Ledger を返す（偽の Page Auditor だけが使う）。
 */
function fakeContextFactory(world: FakeWorld, ledgerSettled: (ledger: SafetyLedger) => boolean): BrowserContextFactory {
  let issuing: ContextWorkAttribution | null = null;
  return {
    safetyLedgerSettled: ledgerSettled,
    useStageLaneLimit: () => undefined,
    attributeToWork: <T>(attribution: ContextWorkAttribution, create: () => Promise<T>): Promise<T> => {
      issuing = attribution;
      try {
        return create();
      } finally {
        issuing = null;
      }
    },
    createPassiveContext: async () => {
      const ledger = ledgerFrom(world);
      issuing?.onLedgerIssued(ledger);
      return ledger;
    },
  } as unknown as BrowserContextFactory;
}

/** 偽の Page Auditor が、本物と同じく、今の作業の帰属で Ledger を作る（帰属を持たない factory では Run の登録の factory で作る）。 */
async function pageLedgerFrom(deps: PageAuditorDependencies, world: FakeWorld): Promise<SafetyLedger> {
  const work = deps.workContextFactory;
  if (work === undefined || typeof (deps.contextFactory as Partial<BrowserContextFactory> | undefined)?.attributeToWork !== 'function') {
    return ledgerFrom(world);
  }
  return await work().createPassiveContext({ width: 1280, height: 800 }) as unknown as SafetyLedger;
}

const recordViolations = (ledger: SafetyLedger, count: number, code: string): void => {
  for (let index = 0; index < count; index += 1) {
    ledger.recordInvariantViolation({ code, message: `${code} ${index}` });
  }
};

const recordBlockedPosts = (ledger: SafetyLedger, count: number, url: string): void => {
  for (let index = 0; index < count; index += 1) {
    // BN-a: 本物の Guard と同じく、要求の種類と時点も記録する（page.json の `page-schema/1.1` の形）。
    ledger.recordBlockedRequest({ method: 'POST', url, reason: 'NON_READ_METHOD', resourceType: 'fetch', phase: 'LOAD' });
  }
};

/**
 * 偽の Page Auditor。Evidence と Finding の ID は、注入された採番器で採番する（本物の Page Auditor と同じ）。
 * `paceNavigations` が真なら、本物と同じく、ビューポートごとに、注入された `navigationPacer` の待ちを呼ぶ（L2）。
 */
function fakePageAuditorFactory(
  site: FakeSite,
  world: FakeWorld,
  paceNavigations = false,
): (deps: PageAuditorDependencies) => RunPageAuditor {
  // PERF-03 の S11: 試行の数は URL ごとに数える（レーンごとの Page Auditor をまたいで、取り直した作業も次の試行にする）。
  const attemptsByUrl = new Map<string, number>();
  return (deps) => {
    world.createdAuditors.push(deps);
    return {
      audit: async (url, pageId, auditAttempt) => {
        world.auditCalls.push({ url, pageId, attempt: auditAttempt });
        const spec = site[pathOf(url)] ?? {};
        spec.duringAudit?.(deps);
        world.nowMs += spec.durationMs ?? DEFAULT_AUDIT_DURATION_MS;
        const attempt = attemptsByUrl.get(url) ?? 0;
        attemptsByUrl.set(url, attempt + 1);
        if (spec.throws === true || (spec.throwsOnRetry === true && attempt > 0)) {
          // 本物の Page Auditor と同じく、Context の Ledger に記録した後で例外が起きる場合（その Ledger は結果として返らない）。
          const ledger = await pageLedgerFrom(deps, world);
          recordViolations(ledger, spec.violations ?? 0, 'TEST_VIOLATION');
          recordBlockedPosts(ledger, spec.blockedPosts ?? 0, url);
          throw new Error(`fake audit failure for ${url}`);
        }
        const navigation: AttemptSpec = spec.attempts?.[attempt] ?? { outcome: 'OK' };
        const context = { allocator: deps.allocator, clock: () => deps.clock.date() };
        const evidence: EvidenceRecord[] = [];
        const record = <T extends EvidenceRecord>(created: T): T => {
          evidence.push(created);
          return created;
        };
        const ledgers: SafetyLedger[] = [];
        const viewports = {} as Record<ViewportProfile, ViewportAuditResult>;
        for (const profile of VIEWPORT_PROFILES) {
          if (paceNavigations) {
            // DEF-338: 本物の Page Auditor と同じ種類（Desktop は次の画面、Mobile は同じ画面の中）。
            await deps.navigationPacer.beforeNavigation(undefined, profile === 'desktop' ? 'NEXT_SCREEN' : 'WITHIN_SCREEN');
            world.navigationStartedAtMs.push(world.nowMs);
          }
          const reasons: IncompleteReason[] = [];
          if (navigation.outcome === 'OK' && profile === 'desktop') {
            record(createEvidenceRecord({
              type: 'link',
              pageId,
              viewport: profile,
              payload: {
                links: spec.malformedLinks === true
                  ? null as unknown as LinkEvidence[]
                  : (spec.links ?? []).map((href) => linkEvidence(pageId, url, href)),
                omittedLinkCount: 0,
              },
            }, context));
            for (const interaction of spec.interactions ?? []) {
              const reused = interaction.decidedKey === undefined || interaction.opened === undefined ? null : deps.auditMemory?.decidedInteraction(interaction.decidedKey) ?? null;
              if (reused !== null) {
                record(createEvidenceRecord({
                  type: 'interaction', pageId, viewport: profile, payload: { ...interactionPayload(interaction), reusedFrom: { pageId: reused.pageId, evidenceId: reused.evidenceId } },
                }, context));
                continue;
              }
              const opened = await interaction.opened?.(deps);
              if (opened === null) continue;
              const payload: InteractionEvidence = {
                ...interactionPayload(interaction),
                ...(opened === undefined ? {} : { openedState: { ...opened, stateId: evidenceStateIdOf(pageId, profile, 1, 1), duplicateFindingCount: 0 } }),
              };
              const { evidenceId } = record(createEvidenceRecord({ type: 'interaction', pageId, viewport: profile, payload }, context));
              if (interaction.decidedKey !== undefined) {
                deps.auditMemory?.recordDecidedInteraction(interaction.decidedKey, { pageId, evidenceId, payload });
              }
            }
            if (spec.partial === true) {
              reasons.push({ code: 'COLLECTOR_INCOMPLETE', detail: 'dom:EVALUATION_FAILED' });
            }
          }
          if (navigation.outcome !== 'OK') {
            reasons.push({ code: 'NAVIGATION_FAILED', detail: navigation.detail ?? navigation.outcome });
          }
          const sameness = deps.pageSameness;
          if (profile === 'desktop' && spec.template !== undefined && sameness !== undefined) {
            const { key, content, before, after } = spec.template;
            await before?.();
            const templateKey = createSha256Fingerprint(`template:${key}`);
            const contentDigest = createSha256Fingerprint(`content:${content}`);
            const decision = pageAuditDepthOf({ templateKey, contentDigest, referenceOf: sameness.referenceOf, sameContentAs: sameness.sameContentAs });
            sameness.decided({ ...decision, pageId, templateKey, contentDigest });
            world.samenessDecisions.push({ path: pathOf(url), ...decision });
            after?.();
          }
          const ledger = await pageLedgerFrom(deps, world);
          if (profile === 'desktop') {
            recordViolations(ledger, spec.violations ?? 0, 'TEST_VIOLATION');
            recordBlockedPosts(ledger, spec.blockedPosts ?? 0, url);
            world.safetyChecks.push(deps.safetyViolationRecorded());
          }
          if (profile === 'mobile') {
            recordViolations(ledger, spec.violationsAfterLastCheck ?? 0, 'TEST_VIOLATION');
            if (deps.safetyViolationDetected === undefined) {
              throw new Error('the Run Coordinator must pass the safety check that does not record the stop');
            }
            world.lateSafetyChecks.push(deps.safetyViolationDetected());
          }
          ledgers.push(ledger);
          record(createEvidenceRecord({
            type: 'safety',
            pageId,
            viewport: profile,
            // BN-a: 本物の Page Auditor と同じく、読み込みの印を付ける。
            payload: safetyEventsEvidenceFromSnapshot(ledger.snapshot(), 'PASSIVE', { kind: 'PAGE_AUDIT' }),
          }, context));
          viewports[profile] = {
            requestedUrl: url,
            finalUrl: navigation.outcome === 'OK' ? url : null,
            httpStatus: navigation.outcome === 'OK' ? navigation.httpStatus ?? 200 : null,
            status: navigation.outcome !== 'OK' ? 'FAILED' : reasons.length > 0 ? 'PARTIAL' : 'AUDITED',
            incompleteReasons: reasons,
            navigationOutcome: navigation.outcome,
          };
        }
        const findings: Finding[] = [];
        // Finding は、その試行の最初の Evidence を参照する（ナビゲーションが失敗した試行でも作る）。
        const [firstEvidence] = evidence;
        if (spec.finding === true && firstEvidence !== undefined) {
          const sequence = deps.allocator.nextFindingSequence;
          findings.push({
            schemaVersion: 'finding-schema/1.0',
            findingId: createFindingId(sequence),
            fingerprint: createSha256Fingerprint(`finding:${url}`),
            ruleId: 'TEST_PAGE_RULE',
            ruleVersion: 1,
            category: 'HTTP',
            severity: 'ERROR',
            pageId,
            pageUrl: url,
            viewport: 'desktop',
            message: 'テストの Finding',
            evidenceRefs: [firstEvidence.evidenceId],
          });
          deps.allocator.advanceFindingSequence(sequence + 1);
        }
        const reasonKeys = new Set<string>();
        const result: PageAuditResult & { readonly unexpectedField?: true } = {
          schemaVersion: PAGE_SCHEMA_VERSION,
          pageId,
          pageUrl: url,
          status: derivePageAuditStatus(VIEWPORT_PROFILES.map((profile) => viewports[profile].status)),
          viewports,
          evidence,
          findings,
          incompleteReasons: VIEWPORT_PROFILES.flatMap((profile) => viewports[profile].incompleteReasons).filter((reason) => {
            const key = JSON.stringify([reason.code, reason.detail]);
            return reasonKeys.has(key) ? false : (reasonKeys.add(key), true);
          }),
          ...(spec.schemaInvalid === true ? { unexpectedField: true } : {}),
        };
        const outcome: PageAuditOutcome = {
          result,
          safety: summarizePageSafety(ledgers.map((ledger) => ledger.snapshot())),
          siteUnavailableDetail: navigation.siteUnavailableDetail ?? null,
          ...(spec.authSessionLostDetail === undefined ? {} : { authSessionLostDetail: spec.authSessionLostDetail }),
        };
        // DEF-320: どの作業の Ledger でもない、Run の登録の Ledger（段の持ち主の Context の Ledger と同じ）に違反を記録する。
        if (spec.contextViolations !== undefined) {
          recordViolations(ledgerFrom(world), spec.contextViolations, 'TEST_CONTEXT_VIOLATION');
        }
        await spec.beforeReturn?.();
        world.auditOutcomes.push(outcome);
        return outcome;
      },
    };
  };
}

// ---------------------------------------------------------------------------------------------------------------
// 偽の PREFLIGHT、環境の事実、metadata の取得
// ---------------------------------------------------------------------------------------------------------------

const ENVIRONMENT: RunEnvironment = Object.freeze({
  nodeVersion: 'v24.0.0',
  platform: 'test',
  osRelease: 'test',
  arch: 'x64',
  playwrightVersion: '1.0.0',
  chromiumVersion: '140.0.0.0',
  userAgents: Object.freeze({ desktop: 'test-agent-desktop', mobile: 'test-agent-mobile' }),
});

interface HarnessOptions {
  readonly site: FakeSite;
  readonly config?: TestConfigOverrides;
  readonly preflightOk?: boolean;
  /** PREFLIGHT が失敗する場合の、失敗した項目（既定は `BROWSER_LAUNCH`）。 */
  readonly preflightFailedCheck?: PreflightFailure['failedCheck'];
  /** PREFLIGHT の Ledger に記録する、不変条件の違反の数。 */
  readonly preflightViolations?: number;
  /** PREFLIGHT の Ledger に記録する、遮断した POST の数。 */
  readonly preflightBlockedPosts?: number;
  /** 環境の事実の Ledger（Desktop の User-Agent の読み取りの Context）に記録する、不変条件の違反の数。 */
  readonly environmentViolations?: number;
  /** metadata の取得の Ledger に記録する、不変条件の違反の数。 */
  readonly metadataViolations?: number;
  /** metadata の取得に使った Context を閉じる処理が失敗する（page は個別に閉じない。DEF-038。CCX-23 で page から Context に変えた）。 */
  readonly metadataContextCloseFails?: boolean;
  readonly browserCloseFails?: boolean;
  /** Browser を閉じる処理が終わらない（R15 の Minor-2）。 */
  readonly browserCloseHangs?: boolean;
  readonly sitemapUrls?: readonly string[];
  /** 出力先の根。省略すると、ハーネスごとに、一時ディレクトリの下の新しい場所にする（まだ作らない）。 */
  readonly outputDirectory?: string;
  /** Run Coordinator に注入する、Browser を閉じる期限（ms）。省略すると既定値（`BROWSER_CLOSE_TIMEOUT_MS`）。 */
  readonly browserCloseTimeoutMs?: number;
  /** 偽の環境の事実の収集が、`onCloseFailure` に渡す、閉じる処理の失敗（RP18 の指摘1）。 */
  readonly environmentCloseFailures?: readonly PassiveSessionCloseFailure[];
  /** Run Coordinator に注入する、Context と page の作成・終了の期限（RP18 の指摘2）。省略すると既定値。 */
  readonly deadlines?: PassiveSessionDeadlineOptions;
  /**
   * 真なら、偽の metadata の取得と偽の Page Auditor が、本物と同じく、読み込みの前に間隔の待ちを呼ぶ（L2。サイトへの負荷の制御の
   * 設計書 4.1）。metadata は robots.txt と sitemap.xml の前に1回ずつ、Page Auditor はビューポートごとに1回呼ぶ。
   */
  readonly paceNavigations?: boolean;
  /**
   * Run Coordinator に注入する、待ちの関数（ページの読み込みの間隔の待ち（L2）と、確かめ直しの前の待ち（SU5、SU6））。省略すると、待たない
   * 関数（`NO_WAIT`）を渡す（テストの設定の間隔は 0 なので、間隔の待ちは起きない。確かめ直しの前の 60 秒〜8 分の待ちを、実際に待たないため）。
   */
  readonly sleep?: (ms: number) => Promise<void>;
  /** DEF-245: Run Coordinator に注入する、進みの見張りの反応なしの長さ（テスト用）。省略すると、渡さない。 */
  readonly progressWatchQuietLimitMs?: number;
  /** Run Coordinator に注入する、進み具合の受け手（L7）。省略すると、渡さない。 */
  readonly onProgress?: RunCoordinatorDependencies['onProgress'];
  /** L0: Run Coordinator に注入する、ページを始めた知らせの受け手。省略すると、渡さない。 */
  readonly onPageStarted?: RunCoordinatorDependencies['onPageStarted'];
  /** Run Coordinator に注入する、知らせの受け手（SU5。設計書 3.5.4）。省略すると、渡さない。 */
  readonly onNotice?: RunCoordinatorDependencies['onNotice'];
  /** Run Coordinator に注入する、再開のための保存のセッション（R4a）。省略すると、渡さない。 */
  readonly checkpointSession?: RunCoordinatorDependencies['checkpointSession'];
  /** Run Coordinator に注入する、保存からの再開の入力（R4a2b）。省略すると、渡さない（新しい Run）。 */
  readonly resumeFrom?: RunCoordinatorDependencies['resumeFrom'];
  /** Run Coordinator に注入する時計（R4b1。保存の時刻を確かめるため）。省略すると、いつも `STARTED_AT` を返す。 */
  readonly clock?: () => Date;
  /** Run Coordinator に注入する止める印（R4b2。設計書 4.6.1）。省略すると、渡さない。 */
  readonly stopSignal?: RunCoordinatorDependencies['stopSignal'];
  /** SWAP-2 B1: Run Coordinator に注入する引き継ぎの口。省略すると、渡さない。 */
  readonly handover?: RunCoordinatorDependencies['handover'];
  /** 真なら、偽の環境の事実の収集が、予期しない例外を投げる（R4b2。`run()` が予期しない例外で reject する形を作るため）。 */
  readonly environmentThrows?: boolean;
  /**
   * 指定すると、偽の PREFLIGHT がこの Context の factory を返し、環境の事実は本物の `collectRunEnvironment` で集める
   * （RP18 の指摘1・2。作成か終了が終わらない偽の factory で、Run 全体が期限の中で確定することを確かめる）。
   */
  readonly realEnvironmentFactory?: BrowserContextFactory;
  /**
   * 偽の metadata の取得が、robots.txt と sitemap.xml の読み込みの観測として、受け口（`afterNavigation`）に渡すもの（この順。SU3b）。
   * 指定すると、偽の取得は、本物と同じく、各ファイルの前に Run Coordinator が渡した間隔の待ち（`beforeNavigation`）を呼ぶ。待ちが例外を
   * 投げたら、そのファイルを読み込まずに FAILED にし、受け口を呼ばない。待ちが返ったら、観測を受け口に渡し、観測から記録を作る
   * （`observedSiteMetadataRecords`）。省略すると、今の偽の取得（受け口を呼ばない）。
   */
  readonly metadataObservations?: readonly [MainFrameLoadObservation, MainFrameLoadObservation];
  /** P03: 偽の取得（`metadataObservations`）が、読み込んだファイルの観測を受け口に渡した後に呼ぶ（取得の途中に止める印を付ける）。 */
  readonly afterMetadataNavigation?: (kind: SiteMetadataKind) => void;
  /** Run Coordinator に注入する、外から渡す pacer（CCX-22）。省略すると、渡さない（Run Coordinator が自分で作る）。 */
  readonly navigationPacer?: RunCoordinatorDependencies['navigationPacer'];
  /** RB-6（DEF-200）: ログインし直して始めた実行の印と回数。省略すると、渡さない。 */
  readonly automaticRelogin?: RunCoordinatorDependencies['automaticRelogin'];
  /** SWAP-3: 動いている版の ID。省略すると、渡さない（版の中のモジュールではないので、なし）。 */
  readonly buildId?: RunCoordinatorDependencies['buildId'];
  /** WSO: チェックした画面だけを読む範囲（URL）。省略すると、渡さない（全部の画面）。 */
  readonly pageScope?: RunCoordinatorDependencies['pageScope'];
  /** DUP: Page Auditor を作る関数（本物の Page Auditor に偽の読み込みの口を渡すとき）。省略すると、偽の Page Auditor（`site` で決める）。 */
  readonly createPageAuditor?: RunCoordinatorDependencies['createPageAuditor'];
  /** PERF-02 の S8: 点検の段のページの作業の並列度。省略すると、渡さない（直列）。 */
  readonly pageWorkParallelism?: RunCoordinatorDependencies['pageWorkParallelism'];
  /** PERF-09 G4: 点検の段の governor を作る口。省略すると、渡さない（固定）。 */
  readonly runLaneGovernor?: RunCoordinatorDependencies['runLaneGovernor'];
  /** PERF-09 G5: まとめて実行の段の持ち越し。省略すると、渡さない。 */
  readonly stageCarry?: RunCoordinatorDependencies['stageCarry'];
  /** PERF-03 の S10: 真なら、測りの記録（DTIME）を入にする。 */
  readonly debugTiming?: boolean;
  /** PERF-AUTH T8: 認証つきの Run の指定と、点検の段の持ち主を作る口。省略すると、渡さない。 */
  readonly authentication?: RunCoordinatorDependencies['authentication'];
  readonly openTabContextOwner?: RunCoordinatorDependencies['openTabContextOwner'];
  /** Q54b: 偽の Context の factory が、Ledger の Context を閉じ終えたと答えるか。省略すると、どれも閉じ終えた（本物の Page Auditor は、ページの Context を閉じて返る）。 */
  readonly ledgerSettled?: (ledger: SafetyLedger) => boolean;
}

/**
 * MEM-3b: Run Coordinator の確定した Run のページは、圧縮した置き場所（`RunPageStore`）にある。このファイルの場面は、ページを配列に戻した Run で確かめる
 * （戻した中身は、置き場所に入れる前の形と同じ）。置き場所そのものは、`storedRun` で受け取れる。
 */
interface ArrayResultCoordinator {
  run(): Promise<AuditRunResult>;
  storedRun(): Promise<StoredAuditRunResult>;
  checkpointConclusion(): ReturnType<RunCoordinator['checkpointConclusion']>;
}

const arrayResultCoordinator = (coordinator: RunCoordinator): ArrayResultCoordinator => ({
  run: async () => auditRunArrayOf(await coordinator.run()),
  storedRun: async () => coordinator.run(),
  checkpointConclusion: () => coordinator.checkpointConclusion(),
});

interface Harness {
  readonly coordinator: ArrayResultCoordinator;
  readonly config: AuditConfig;
  readonly world: FakeWorld;
  /** 出力先の根。 */
  readonly outputDirectory: string;
  readonly launchBrowser: ReturnType<typeof vi.fn>;
  readonly browserClose: ReturnType<typeof vi.fn>;
  readonly preflight: ReturnType<typeof vi.fn>;
  readonly environment: ReturnType<typeof vi.fn>;
  readonly metadata: ReturnType<typeof vi.fn>;
}

function createHarness(options: HarnessOptions): Harness {
  const config = createTestConfig(ORIGIN, START_PATH, options.config);
  const world: FakeWorld = {
    nowMs: 1_000_000,
    auditCalls: [],
    createdAuditors: [],
    auditOutcomes: [],
    createSafetyLedger: null,
    runDirectoryExistedAtPreflight: null,
    safetyChecks: [],
    lateSafetyChecks: [],
    navigationStartedAtMs: [],
    metadataNavigations: [],
    metadataWaitErrors: [],
    samenessDecisions: [],
  };
  harnessCount += 1;
  const outputDirectory = options.outputDirectory ?? join(workDirectory, `harness-${String(harnessCount)}`);
  const browserClose = vi.fn(async () => {
    if (options.browserCloseHangs === true) {
      await new Promise<never>(() => undefined);
    }
    if (options.browserCloseFails === true) {
      throw new Error('browser close failed');
    }
  });
  const browser = { close: browserClose, version: () => ENVIRONMENT.chromiumVersion } as unknown as Browser;
  const launchBrowser = vi.fn(async () => browser);
  const preflight = vi.fn(async (preflightOptions: Parameters<typeof runPreflight>[0]): Promise<PreflightResult> => {
    world.runDirectoryExistedAtPreflight = existsSync(preflightOptions.outputDirectory);
    // 本番の PREFLIGHT は、渡された factory で Context の factory を作る。以後の Ledger は、すべてこの factory で作る。
    world.createSafetyLedger = preflightOptions.createSafetyLedger;
    const ledger = ledgerFrom(world);
    recordViolations(ledger, options.preflightViolations ?? 0, 'PREFLIGHT_VIOLATION');
    recordBlockedPosts(ledger, options.preflightBlockedPosts ?? 0, `${ORIGIN}/preflight`);
    if (options.preflightOk === false) {
      const failedCheck = options.preflightFailedCheck ?? 'BROWSER_LAUNCH';
      return {
        ok: false,
        failedCheck,
        message: `${failedCheck} failed`,
        reason: { code: 'PREFLIGHT_FAILED', detail: failedCheck },
        safetyLedgers: [ledger],
      };
    }
    return { ok: true, browser, factory: options.realEnvironmentFactory ?? fakeContextFactory(world, options.ledgerSettled ?? (() => true)), safetyLedgers: [ledger] };
  });
  const environment = vi.fn(async (environmentOptions: Parameters<typeof collectRunEnvironment>[0]): Promise<RunEnvironment> => {
    if (options.environmentThrows === true) {
      throw new Error('fake environment failure');
    }
    // 本番と同じく、Browser がある場合だけ、ビューポートごとに Context を作って User-Agent を読む。
    if (environmentOptions.browser !== null) {
      for (const profile of VIEWPORT_PROFILES) {
        const ledger = ledgerFrom(world);
        recordViolations(ledger, profile === 'desktop' ? options.environmentViolations ?? 0 : 0, 'ENVIRONMENT_VIOLATION');
        environmentOptions.onSafetyLedger(ledger);
      }
      // 本番と同じく、閉じる処理の失敗は、受け取る口に渡す（RP18 の指摘1）。
      for (const failure of options.environmentCloseFailures ?? []) {
        environmentOptions.onCloseFailure(failure);
      }
    }
    return ENVIRONMENT;
  });
  const metadata = vi.fn(async (metadataOptions: Parameters<typeof collectSiteMetadata>[0]): Promise<SiteMetadataResult> => {
    if (options.metadataObservations !== undefined) {
      // 観測を渡す偽の取得（SU3b）。各ファイルの前に間隔の待ちを呼び、読み込みを始めたファイルの観測を、受け口に渡す。
      const records = await observedSiteMetadataRecords(metadataOptions, options.metadataObservations, world, options.afterMetadataNavigation);
      const ledger = ledgerFrom(world);
      recordViolations(ledger, options.metadataViolations ?? 0, 'METADATA_VIOLATION');
      return {
        records,
        sitemap: sitemapEvidenceFromMetadata(records[1]),
        unnormalizableSitemapUrlCount: 0,
        failures: [],
        ledgerSnapshot: ledger.snapshot(),
        closeFailures: options.metadataContextCloseFails === true ? [{ step: 'context', error: new Error('metadata Context close failed') }] : [],
      };
    }
    if (options.paceNavigations === true) {
      // robots.txt と sitemap.xml の、それぞれの読み込みの前。
      for (let file = 0; file < 2; file += 1) {
        if (metadataOptions.beforeNavigation === undefined) {
          throw new Error('the site metadata must receive the navigation pacing');
        }
        await metadataOptions.beforeNavigation();
      }
    }
    const ledger = ledgerFrom(world);
    recordViolations(ledger, options.metadataViolations ?? 0, 'METADATA_VIOLATION');
    const context = { allocator: metadataOptions.allocator, clock: metadataOptions.clock };
    const robots = createEvidenceRecord({
      type: 'metadata',
      pageId: metadataOptions.pageId,
      viewport: null,
      payload: {
        kind: 'ROBOTS_TXT',
        url: `${metadataOptions.origin}/robots.txt`,
        outcome: 'NOT_FOUND',
        httpStatus: 404,
        text: null,
        textTruncated: false,
        sitemapUrls: null,
        sitemapUrlsTruncated: false,
      },
    }, context);
    const sitemapUrls = options.sitemapUrls?.map(urlOf) ?? null;
    const sitemap = createEvidenceRecord({
      type: 'metadata',
      pageId: metadataOptions.pageId,
      viewport: null,
      payload: {
        kind: 'SITEMAP_XML',
        url: `${metadataOptions.origin}/sitemap.xml`,
        outcome: sitemapUrls === null ? 'NOT_FOUND' : 'OK',
        httpStatus: sitemapUrls === null ? 404 : 200,
        text: sitemapUrls === null ? null : '<urlset></urlset>',
        textTruncated: false,
        sitemapUrls,
        sitemapUrlsTruncated: false,
      },
    }, context);
    return {
      records: [robots, sitemap],
      sitemap: sitemapUrls === null ? null : { evidenceId: sitemap.evidenceId, urls: sitemapUrls, truncated: false },
      unnormalizableSitemapUrlCount: 0,
      failures: [],
      ledgerSnapshot: ledger.snapshot(),
      closeFailures: options.metadataContextCloseFails === true ? [{ step: 'context', error: new Error('metadata Context close failed') }] : [],
    };
  });
  const dependencies: RunCoordinatorDependencies = {
    config,
    launchBrowser,
    createSafetyLedger: () => new SafetyLedger(),
    clock: clockOf(options.clock ?? (() => STARTED_AT), () => world.nowMs),
    outputDirectory,
    createPageAuditor: options.createPageAuditor ?? fakePageAuditorFactory(options.site, world, options.paceNavigations === true),
    collectSiteMetadata: metadata as unknown as typeof collectSiteMetadata,
    runPreflight: preflight as unknown as typeof runPreflight,
    ...(options.realEnvironmentFactory === undefined
      ? { collectRunEnvironment: environment as unknown as typeof collectRunEnvironment }
      : {}),
    readToolVersion: async () => '0.1.0-test',
    ...(options.browserCloseTimeoutMs === undefined ? {} : { browserCloseTimeoutMs: options.browserCloseTimeoutMs }),
    ...(options.deadlines === undefined ? {} : { deadlines: options.deadlines }),
    sleep: options.sleep ?? NO_WAIT,
    ...(options.progressWatchQuietLimitMs === undefined ? {} : { progressWatchQuietLimitMs: options.progressWatchQuietLimitMs }),
    ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
    ...(options.onPageStarted === undefined ? {} : { onPageStarted: options.onPageStarted }),
    ...(options.onNotice === undefined ? {} : { onNotice: options.onNotice }),
    ...(options.checkpointSession === undefined ? {} : { checkpointSession: options.checkpointSession }),
    ...(options.automaticRelogin === undefined ? {} : { automaticRelogin: options.automaticRelogin }),
    ...(options.buildId === undefined ? {} : { buildId: options.buildId }),
    ...(options.pageScope === undefined ? {} : { pageScope: options.pageScope }),
    ...(options.resumeFrom === undefined ? {} : { resumeFrom: options.resumeFrom }),
    ...(options.stopSignal === undefined ? {} : { stopSignal: options.stopSignal }),
    ...(options.handover === undefined ? {} : { handover: options.handover }),
    ...(options.navigationPacer === undefined ? {} : { navigationPacer: options.navigationPacer }),
    ...(options.pageWorkParallelism === undefined ? {} : { pageWorkParallelism: options.pageWorkParallelism }),
    ...(options.runLaneGovernor === undefined ? {} : { runLaneGovernor: options.runLaneGovernor }),
    ...(options.stageCarry === undefined ? {} : { stageCarry: options.stageCarry }),
    ...(options.debugTiming === true ? { debugTimingSwitch: async () => true } : {}),
    ...(options.authentication === undefined ? {} : { authentication: options.authentication }),
    ...(options.openTabContextOwner === undefined ? {} : { openTabContextOwner: options.openTabContextOwner }),
  };
  return {
    coordinator: arrayResultCoordinator(new RunCoordinator(dependencies)),
    config,
    world,
    outputDirectory,
    launchBrowser,
    browserClose,
    preflight,
    environment,
    metadata,
  };
}

/** 観測を渡す偽の metadata の取得が、取得するファイルの種類（この順）。 */
const OBSERVED_METADATA_KINDS = Object.freeze(['ROBOTS_TXT', 'SITEMAP_XML'] as const satisfies readonly SiteMetadataKind[]);

/**
 * 観測を渡す偽の metadata の取得の本体（SU3b）。本物の `collectSiteMetadata` と同じく、robots.txt、sitemap.xml の順に、各ファイルの前に
 * Run Coordinator が渡した間隔の待ち（`beforeNavigation`）を呼ぶ。
 * - 待ちが例外を投げたら、そのファイルを読み込まずに FAILED（`httpStatus` は `null`）にし、受け口を呼ばない（例外は `world` に記録する）。
 * - 待ちが返ったら、読み込みを始めたものとして `world` に記録し、そのファイルの観測を受け口（`afterNavigation`）に渡す。記録は、観測が
 *   `OK` で status が 200 なら `OK`、404 なら `NOT_FOUND`、ほかの `OK` は FAILED（その status）、`OK` でなければ FAILED（`httpStatus` は `null`）。
 * 判定はしない（判定は、受け口を渡した Run Coordinator が行う）。
 */
async function observedSiteMetadataRecords(
  metadataOptions: Parameters<typeof collectSiteMetadata>[0],
  observations: readonly [MainFrameLoadObservation, MainFrameLoadObservation],
  world: FakeWorld,
  afterNavigation?: (kind: SiteMetadataKind) => void,
): Promise<SiteMetadataResult['records']> {
  const context = { allocator: metadataOptions.allocator, clock: metadataOptions.clock };
  const records: EvidenceRecordFor<'metadata'>[] = [];
  for (const [index, kind] of OBSERVED_METADATA_KINDS.entries()) {
    let started = true;
    try {
      await metadataOptions.beforeNavigation();
    } catch (error) {
      started = false;
      world.metadataWaitErrors.push(error);
    }
    const observation = observations[index];
    if (started && observation !== undefined) {
      world.metadataNavigations.push(kind);
      metadataOptions.afterNavigation?.(observation);
      afterNavigation?.(kind);
    }
    const httpStatus = started && observation?.navigationOutcome === 'OK' ? observation.httpStatus : null;
    const outcome = httpStatus === 200 ? 'OK' : httpStatus === 404 ? 'NOT_FOUND' : 'FAILED';
    const base = {
      url: `${metadataOptions.origin}/${kind === 'ROBOTS_TXT' ? 'robots.txt' : 'sitemap.xml'}`,
      outcome,
      httpStatus,
      textTruncated: false,
      sitemapUrlsTruncated: false,
    } as const;
    records.push(createEvidenceRecord({
      type: 'metadata',
      pageId: metadataOptions.pageId,
      viewport: null,
      payload: kind === 'ROBOTS_TXT'
        ? { kind, ...base, text: outcome === 'OK' ? 'User-agent: *\n' : null, sitemapUrls: null }
        : { kind, ...base, text: outcome === 'OK' ? '<urlset></urlset>' : null, sitemapUrls: outcome === 'OK' ? [] : null },
    }, context));
  }
  const [robots, sitemap] = records;
  if (robots === undefined || sitemap === undefined) {
    throw new Error('the fake site metadata did not create both records');
  }
  return [robots, sitemap];
}

/** `count` 個のページ（開始のページと、そこからリンクする `count - 1` 個のページ）。どのページも Finding を1つ持つ。 */
function starSite(count: number, extra: FakePageSpec = {}): FakeSite {
  const leaves = Array.from({ length: count - 1 }, (_, index) => `/page-${String(index + 1).padStart(3, '0')}.html`);
  return Object.fromEntries([
    [START_PATH, { links: leaves, finding: true, ...extra }],
    ...leaves.map((path) => [path, { links: [START_PATH], finding: true, ...extra }]),
  ]);
}

const codesOf = (reasons: readonly IncompleteReason[]): string[] => reasons.map(({ code }) => code);

async function expectValidRun(result: AuditRunResult): Promise<void> {
  await expect(validateArtifact('run', result.run)).resolves.toEqual({ ok: true });
  for (const page of result.pages) {
    await expect(validateArtifact('page', page)).resolves.toEqual({ ok: true });
  }
  for (const finding of result.findings) {
    await expect(validateArtifact('finding', finding)).resolves.toEqual({ ok: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// テスト
// ---------------------------------------------------------------------------------------------------------------

describe('RunCoordinator: crawl budgets (Task 15 Step 1)', () => {
  it('stops at the page limit with PARTIAL and MAX_PAGES_REACHED, and keeps the skipped URLs as SKIPPED pages', async () => {
    const harness = createHarness({ site: starSite(4), config: { crawl: { maxPages: 2 } } });
    const result = await harness.coordinator.run();

    expect(result.run.runStatus).toBe('PARTIAL');
    expect(codesOf(result.run.incompleteReasons)).toContain('MAX_PAGES_REACHED');
    expect(result.run.crawlLimits).toEqual({ maxPagesReached: true, maxDepthReached: false, maxRuntimeReached: false });
    expect(harness.world.auditCalls).toHaveLength(2);
    expect(result.run.discoveredPageCount).toBe(4);
    expect(result.pages.map((page) => page.status)).toEqual(['AUDITED', 'AUDITED', 'SKIPPED', 'SKIPPED']);
    expect(result.pages.slice(2).map((page) => page.incompleteReasons)).toEqual([
      [{ code: 'MAX_PAGES_REACHED', detail: null }],
      [{ code: 'MAX_PAGES_REACHED', detail: null }],
    ]);
    expect(result.run).toMatchObject({ auditedPageCount: 2, skippedPageCount: 2, partialPageCount: 0, failedPageCount: 0 });
    await expectValidRun(result);
  });

  it('does not queue URLs deeper than maxDepth, and records them as SKIPPED with MAX_DEPTH_REACHED', async () => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/level-1.html'] },
      '/level-1.html': { links: ['/level-2.html'] },
      '/level-2.html': { links: ['/level-3.html'] },
      '/level-3.html': { links: [] },
    };
    const harness = createHarness({ site, config: { crawl: { maxDepth: 2 } } });
    const result = await harness.coordinator.run();

    expect(result.run.runStatus).toBe('PARTIAL');
    expect(codesOf(result.run.incompleteReasons)).toContain('MAX_DEPTH_REACHED');
    expect(result.run.crawlLimits).toEqual({ maxPagesReached: false, maxDepthReached: true, maxRuntimeReached: false });
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/level-1.html', '/level-2.html']);
    const deepest = result.pages.find((page) => pathOf(page.pageUrl) === '/level-3.html');
    expect(deepest?.status).toBe('SKIPPED');
    expect(deepest?.incompleteReasons).toEqual([{ code: 'MAX_DEPTH_REACHED', detail: null }]);
    await expectValidRun(result);
  });

  it('audits every page within maxDepth (depth 0 is the start URL)', async () => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/level-1.html'] },
      '/level-1.html': { links: ['/level-2.html'] },
      '/level-2.html': { links: [] },
    };
    const result = await createHarness({ site, config: { crawl: { maxDepth: 2 } } }).coordinator.run();
    expect(result.run.runStatus).toBe('COMPLETE');
    expect(result.run.crawlLimits.maxDepthReached).toBe(false);
  });

  it('stops at the runtime limit with PARTIAL and MAX_RUNTIME_REACHED, checking before each page', async () => {
    const harness = createHarness({
      site: starSite(5, { durationMs: 1_000 }),
      config: { crawl: { maxRuntimeMs: 2_500 } },
    });
    const result = await harness.coordinator.run();

    // 0 ms、1000 ms、2000 ms に始めた3ページを監査し、3000 ms の時点で残りを SKIPPED にする（ページとページの間でだけ確かめる）。
    expect(harness.world.auditCalls).toHaveLength(3);
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(codesOf(result.run.incompleteReasons)).toContain('MAX_RUNTIME_REACHED');
    expect(result.run.crawlLimits).toEqual({ maxPagesReached: false, maxDepthReached: false, maxRuntimeReached: true });
    expect(result.pages.filter((page) => page.status === 'SKIPPED').map((page) => page.incompleteReasons)).toEqual([
      [{ code: 'MAX_RUNTIME_REACHED', detail: null }],
      [{ code: 'MAX_RUNTIME_REACHED', detail: null }],
    ]);
  });

  it('records maxRuntimeReached without a Run reason when the last page runs past the limit and no URL is left (5.6.3)', async () => {
    const harness = createHarness({
      site: starSite(3, { durationMs: 1_000 }),
      config: { crawl: { maxRuntimeMs: 2_500 } },
    });
    const result = await harness.coordinator.run();

    // 0 ms、1000 ms、2000 ms に始めた3ページで、すべての URL を監査した。最後のページの後は 3000 ms で、上限を超えている。
    expect(harness.world.auditCalls).toHaveLength(3);
    expect(result.run.crawlLimits).toEqual({ maxPagesReached: false, maxDepthReached: false, maxRuntimeReached: true });
    expect(result.run.incompleteReasons).toEqual([]);
    expect(result.run.skippedPageCount).toBe(0);
    expect(result.run.runStatus).toBe('COMPLETE');
    await expectValidRun(result);
  });

  it('does not record maxRuntimeReached when the last page finishes within the limit', async () => {
    const harness = createHarness({
      site: starSite(3, { durationMs: 1_000 }),
      config: { crawl: { maxRuntimeMs: 3_001 } },
    });
    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toHaveLength(3);
    expect(result.run.crawlLimits.maxRuntimeReached).toBe(false);
    expect(result.run.runStatus).toBe('COMPLETE');
  });

  it('can be COMPLETE when all 50 of 50 pages are audited, even with Findings', async () => {
    const harness = createHarness({ site: starSite(50), config: { crawl: { maxPages: 50 } } });
    const result = await harness.coordinator.run();

    expect(result.run.runStatus).toBe('COMPLETE');
    expect(result.run.incompleteReasons).toEqual([]);
    expect(result.run).toMatchObject({ discoveredPageCount: 50, auditedPageCount: 50, skippedPageCount: 0 });
    expect(result.findings.filter((finding) => finding.ruleId === 'TEST_PAGE_RULE')).toHaveLength(50);
    await expectValidRun(result);
  });

  it('is never COMPLETE when only 49 of 50 pages are audited (one page is SKIPPED)', async () => {
    const harness = createHarness({ site: starSite(50), config: { crawl: { maxPages: 49 } } });
    const result = await harness.coordinator.run();

    expect(result.run.runStatus).not.toBe('COMPLETE');
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run).toMatchObject({ discoveredPageCount: 50, auditedPageCount: 49, skippedPageCount: 1 });
    expect(result.pages).toHaveLength(50);
    expect(codesOf(result.run.incompleteReasons)).toContain('MAX_PAGES_REACHED');
  });
});

describe('RunCoordinator: retry of transient navigation failures (design 5.2, 5.6.4)', () => {
  it('defines the retryable details with navigationFailureDetail', () => {
    expect(RETRYABLE_NAVIGATION_FAILURE_DETAILS).toEqual([
      'TIMEOUT',
      'FAILED:net::ERR_CONNECTION_RESET',
      'FAILED:net::ERR_CONNECTION_CLOSED',
      'FAILED:net::ERR_EMPTY_RESPONSE',
      'FAILED:net::ERR_NETWORK_CHANGED',
    ]);
  });

  it.each([
    ['TIMEOUT', 'TIMEOUT'],
    ['FAILED', 'FAILED:net::ERR_CONNECTION_RESET'],
    ['FAILED', 'FAILED:net::ERR_CONNECTION_CLOSED'],
    ['FAILED', 'FAILED:net::ERR_EMPTY_RESPONSE'],
    ['FAILED', 'FAILED:net::ERR_NETWORK_CHANGED'],
  ] as const)('retries %s (%s) once with the same pageId and records the first attempt', async (outcome, detail) => {
    const harness = createHarness({ site: { [START_PATH]: { attempts: [{ outcome, detail }] } } });
    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toHaveLength(2);
    expect(harness.world.auditCalls[0]?.pageId).toBe(harness.world.auditCalls[1]?.pageId);
    const firstAttemptEvidenceIds = harness.world.auditOutcomes[0]?.result.evidence.map(({ evidenceId }) => evidenceId);
    expect(result.run.retries).toEqual([
      { url: urlOf(START_PATH), attempt: 1, navigationOutcome: outcome, detail, evidenceIds: firstAttemptEvidenceIds },
    ]);
    // 最終の試行の結果を、pages に入れる（最初の試行の Evidence も残す）。
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]?.status).toBe('AUDITED');
    expect(result.run.runStatus).toBe('COMPLETE');
    await expectValidRun(result);
  });

  // DEF-007: Page Auditor には、試行の番号と、Coordinator の再試行の判断を渡す（再試行の前の試行のスクリーンショットの置き場所を分けるため）。
  it('passes the attempt number and the retry decision of the Coordinator to the Page Auditor', async () => {
    const harness = createHarness({
      site: { [START_PATH]: { attempts: [{ outcome: 'TIMEOUT', detail: 'TIMEOUT' }], links: ['/stable.html'] }, '/stable.html': {} },
    });
    await harness.coordinator.run();
    const [firstCall, retryCall, stableCall] = harness.world.auditCalls;
    const [firstOutcome, retryOutcome, stableOutcome] = harness.world.auditOutcomes;
    const desktopOf = (outcome: PageAuditOutcome | undefined): ViewportAuditResult => outcome?.result.viewports.desktop as ViewportAuditResult;

    expect([firstCall?.attempt?.attempt, retryCall?.attempt?.attempt, stableCall?.attempt?.attempt]).toEqual([1, 2, 1]);
    // 最初の試行は、再試行の前の試行である。最後の試行の後には、同じ失敗でも再試行しない。
    expect(firstCall?.attempt?.precedesRetry(desktopOf(firstOutcome))).toBe(true);
    expect(retryCall?.attempt?.precedesRetry(desktopOf(firstOutcome))).toBe(false);
    expect(retryCall?.attempt?.precedesRetry(desktopOf(retryOutcome))).toBe(false);
    expect(stableCall?.attempt?.precedesRetry(desktopOf(stableOutcome))).toBe(false);
  });

  it('keeps the Evidence of the first attempt on the final page, points to it from retries, and drops its Findings (5.6.4)', async () => {
    const harness = createHarness({
      site: { [START_PATH]: { attempts: [{ outcome: 'TIMEOUT', detail: 'TIMEOUT' }], finding: true } },
    });
    const result = await harness.coordinator.run();
    const [first, final] = harness.world.auditOutcomes;
    const firstIds = first?.result.evidence.map(({ evidenceId }) => evidenceId) ?? [];
    const finalIds = final?.result.evidence.map(({ evidenceId }) => evidenceId) ?? [];
    const page = result.pages[0];

    expect(firstIds.length).toBeGreaterThan(0);
    expect(result.run.retries.map(({ evidenceIds }) => evidenceIds)).toEqual([firstIds]);
    // 開始の URL のページなので、metadata の Evidence が先頭にある。その次に最初の試行、最後に最終の試行の Evidence を置く。
    expect(page?.evidence.filter(({ type }) => type !== 'metadata').map(({ evidenceId }) => evidenceId))
      .toEqual([...firstIds, ...finalIds]);
    expect(page?.evidence.filter(({ evidenceId }) => firstIds.includes(evidenceId))).toEqual(first?.result.evidence);
    // 最初の試行の Finding は残さない（Rule は、最終の試行の Evidence で評価する）。
    const pageFindings = result.findings.filter((finding) => finding.ruleId === 'TEST_PAGE_RULE');
    expect(pageFindings).toEqual(final?.result.findings);
    expect(page?.findings).toEqual(final?.result.findings);
    expect(pageFindings.flatMap(({ evidenceRefs }) => evidenceRefs).some((id) => firstIds.includes(id))).toBe(false);
    await expectValidRun(result);
  });

  it('keeps the Evidence of the first attempt on the page even when the retry throws', async () => {
    const harness = createHarness({
      site: { [START_PATH]: { links: ['/flaky.html'] }, '/flaky.html': { attempts: [{ outcome: 'TIMEOUT', detail: 'TIMEOUT' }], throwsOnRetry: true } },
    });
    const result = await harness.coordinator.run();
    const firstIds = harness.world.auditOutcomes[1]?.result.evidence.map(({ evidenceId }) => evidenceId) ?? [];
    const flaky = result.pages[1];

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/flaky.html', '/flaky.html']);
    expect(firstIds.length).toBeGreaterThan(0);
    expect(result.run.retries.map(({ evidenceIds }) => evidenceIds)).toEqual([firstIds]);
    expect(flaky?.status).toBe('SKIPPED');
    expect(flaky?.incompleteReasons).toEqual([{ code: 'EXECUTION_INCOMPLETE', detail: null }]);
    expect(flaky?.evidence.map(({ evidenceId }) => evidenceId)).toEqual(firstIds);
    expect(result.run.incompleteReasons).toContainEqual({
      code: 'UNHANDLED_FAILURE',
      detail: expect.stringMatching(/^run-crawl:.*fake audit failure/u),
    });
    await expectValidRun(result);
  });

  it('retries only once (two attempts in total), and keeps the failed final attempt', async () => {
    const harness = createHarness({
      site: { [START_PATH]: { attempts: [{ outcome: 'TIMEOUT' }, { outcome: 'TIMEOUT' }, { outcome: 'OK' }] } },
    });
    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toHaveLength(2);
    expect(result.run.retries).toHaveLength(1);
    expect(result.pages[0]?.status).toBe('FAILED');
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.failedPageCount).toBe(1);
  });

  it.each([
    ['a refused connection', { outcome: 'FAILED', detail: 'FAILED:net::ERR_CONNECTION_REFUSED' }],
    ['a failure without a Chromium code', { outcome: 'FAILED', detail: 'FAILED' }],
    ['a safety block of an external redirect', { outcome: 'BLOCKED_EXTERNAL_REDIRECT', detail: 'BLOCKED_EXTERNAL_REDIRECT' }],
    ['an HTTP 503 response', { outcome: 'OK', httpStatus: 503 }],
    ['an HTTP 404 response', { outcome: 'OK', httpStatus: 404 }],
  ] as const)('does not retry %s', async (_label, attempt: AttemptSpec) => {
    const harness = createHarness({ site: { [START_PATH]: { attempts: [attempt, { outcome: 'OK' }] } } });
    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toHaveLength(1);
    expect(result.run.retries).toEqual([]);
  });
});

describe('RunCoordinator: PREFLIGHT and Run Status inputs (design 5.6.6)', () => {
  it('does not call the Page Auditor or the metadata collection when PREFLIGHT fails, and finishes FAILED', async () => {
    const harness = createHarness({ site: starSite(3), preflightOk: false });
    const result = await harness.coordinator.run();

    expect(result.run.runStatus).toBe('FAILED');
    expect(harness.world.createdAuditors).toHaveLength(0);
    expect(harness.world.auditCalls).toHaveLength(0);
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(harness.browserClose).not.toHaveBeenCalled();
    expect(result.pages).toEqual([]);
    expect(result.run.incompleteReasons).toContainEqual({ code: 'PREFLIGHT_FAILED', detail: 'BROWSER_LAUNCH' });
    expect(result.run.safety.guardEnabled).toBe(false);
    // 環境の事実は、Browser なしでも集める。
    expect(harness.environment).toHaveBeenCalledWith(expect.objectContaining({ browser: null, factory: null }));
    expect(result.run.environment).toEqual(ENVIRONMENT);
    await expectValidRun(result);
  });

  it('passes the run directory under the output root to PREFLIGHT and the Page Auditor', async () => {
    const harness = createHarness({ site: { [START_PATH]: {} } });
    const result = await harness.coordinator.run();
    const runDirectory = runArtifactDirectory(harness.outputDirectory, result.run.runId);

    expect(result.run.runId).toBe('RUN-20260924010203');
    expect(harness.preflight).toHaveBeenCalledWith(expect.objectContaining({ outputDirectory: runDirectory }));
    expect(harness.world.createdAuditors[0]?.screenshotRootDirectory).toBe(runDirectory);
    expect(harness.browserClose).toHaveBeenCalledTimes(1);
    expect(result.run.safety.guardEnabled).toBe(true);
  });

  it('is ABORTED_BY_SAFETY when a page Ledger records an invariant violation', async () => {
    const result = await createHarness({ site: { [START_PATH]: { violations: 2 } } }).coordinator.run();
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(result.run.safety.invariantViolationCount).toBe(2);
    expect(result.run.safety.invariantViolations).toHaveLength(2);
  });

  it('is ABORTED_BY_SAFETY when a Ledger the Coordinator created (PREFLIGHT) records an invariant violation', async () => {
    const result = await createHarness({ site: { [START_PATH]: {} }, preflightViolations: 1 }).coordinator.run();
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(result.run.safety.invariantViolationCount).toBe(1);
  });

  it('is ABORTED_BY_SAFETY, not FAILED, when a PREFLIGHT Guard failure records an invariant violation (5.6.7)', async () => {
    const harness = createHarness({
      site: starSite(3),
      preflightOk: false,
      preflightFailedCheck: 'PASSIVE_GUARD',
      preflightViolations: 1,
    });
    const result = await harness.coordinator.run();

    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(result.run.safety.invariantViolationCount).toBe(1);
    expect(result.run.incompleteReasons).toContainEqual({ code: 'PREFLIGHT_FAILED', detail: 'PASSIVE_GUARD' });
    // 対象のサイトにはアクセスしない。
    expect(harness.world.auditCalls).toHaveLength(0);
    expect(harness.metadata).not.toHaveBeenCalled();
    await expectValidRun(result);
  });

  it('stays FAILED when PREFLIGHT fails without an invariant violation', async () => {
    const result = await createHarness({ site: starSite(3), preflightOk: false, preflightFailedCheck: 'PASSIVE_GUARD' })
      .coordinator.run();
    expect(result.run.runStatus).toBe('FAILED');
    expect(result.run.safety.invariantViolationCount).toBe(0);
  });

  it('is ABORTED_BY_SAFETY when the Page Auditor records a violation in a Ledger and then throws (5.6.5)', async () => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/boom.html'] },
      '/boom.html': { throws: true, violations: 1, blockedPosts: 1 },
    };
    const result = await createHarness({ site }).coordinator.run();

    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(result.run.safety.invariantViolationCount).toBe(1);
    expect(result.run.safety.invariantViolations).toEqual([{ code: 'TEST_VIOLATION', message: 'TEST_VIOLATION 0' }]);
    // 例外を投げた試行の Ledger の遮断も、件数に入る。
    expect(result.run.safety.blockedRequestsByMethod).toEqual({ POST: 1 });
    expect(result.run.safety.blockedActions.requests).toBe(1);
    await expectValidRun(result);
  });

  it('is ABORTED_BY_SAFETY when a Ledger of the environment facts records an invariant violation', async () => {
    const result = await createHarness({ site: { [START_PATH]: {} }, environmentViolations: 1 }).coordinator.run();
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(result.run.safety.invariantViolations).toEqual([{ code: 'ENVIRONMENT_VIOLATION', message: 'ENVIRONMENT_VIOLATION 0' }]);
  });

  it('is ABORTED_BY_SAFETY when the Ledger of the metadata collection records an invariant violation', async () => {
    const result = await createHarness({ site: { [START_PATH]: {} }, metadataViolations: 1 }).coordinator.run();
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(result.run.safety.invariantViolations).toEqual([{ code: 'METADATA_VIOLATION', message: 'METADATA_VIOLATION 0' }]);
  });

  it('counts the blocked requests of the attempt before a retry', async () => {
    const site: FakeSite = { [START_PATH]: { attempts: [{ outcome: 'TIMEOUT', detail: 'TIMEOUT' }], blockedPosts: 1 } };
    const result = await createHarness({ site }).coordinator.run();
    // 偽の Page Auditor は、試行のたびに1件の POST を遮断する。最初の試行の分も数える。
    expect(result.run.retries).toHaveLength(1);
    expect(result.run.safety.blockedRequestsByMethod).toEqual({ POST: 2 });
    expect(result.run.safety.blockedActions.requests).toBe(2);
    expect(result.run.runStatus).toBe('COMPLETE');
  });

  // Q51b（DEF-427）: ページのスキーマは、書く中身で ArtifactWriter が確かめる（Run の終わりに全ページを戻して確かめ直さない）。書いた Run で確かめる。
  it('adds REQUIRED_ARTIFACT_INVALID and is not COMPLETE when a page does not match the page schema', async () => {
    const site: FakeSite = { [START_PATH]: { links: ['/invalid.html'] }, '/invalid.html': { schemaInvalid: true } };
    const harness = createHarness({ site });
    const { result: written } = await new ArtifactWriter().writeRun(await harness.coordinator.run(), { outputDirectory: harness.outputDirectory });

    expect(written.run.runStatus).not.toBe('COMPLETE');
    expect(written.run.runStatus).toBe('PARTIAL');
    expect(written.run.incompleteReasons).toEqual([
      { code: 'REQUIRED_ARTIFACT_INVALID', detail: expect.stringMatching(/^page:PAGE-000002:/u) },
    ]);
  });

  it('adds the Cross-page rule failures to the Run reasons and is not COMPLETE', async () => {
    const evaluate = vi.mocked(evaluateCrossPageRules);
    evaluate.mockImplementationOnce((input) => ({
      findings: [],
      failures: [{ code: 'RULE_EVALUATION_FAILED', ruleId: 'BROKEN_INTERNAL_LINK', message: 'test rule failure' }],
      nextFindingSequence: input.firstFindingSequence,
      unverifiedInternalLinkCount: 0,
    }));
    const result = await createHarness({ site: { [START_PATH]: {} } }).coordinator.run();

    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.incompleteReasons).toEqual([
      { code: 'RULE_EVALUATION_FAILED', detail: 'BROKEN_INTERNAL_LINK:test rule failure' },
    ]);
  });

  it('counts an exception of the Cross-page rule evaluation as an unhandled failure', async () => {
    vi.mocked(evaluateCrossPageRules).mockImplementationOnce(() => {
      throw new Error('cross-page exploded');
    });
    const result = await createHarness({ site: { [START_PATH]: {} } }).coordinator.run();

    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.incompleteReasons).toEqual([
      { code: 'UNHANDLED_FAILURE', detail: expect.stringMatching(/^run-cross-page:.*cross-page exploded/u) },
    ]);
  });

  it('adds a failure to close the metadata Context to the Run reasons', async () => {
    const result = await createHarness({ site: { [START_PATH]: {} }, metadataContextCloseFails: true }).coordinator.run();
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.incompleteReasons).toEqual([
      { code: 'UNHANDLED_FAILURE', detail: expect.stringMatching(/^site-metadata-context-close:.*metadata Context close failed/u) },
    ]);
  });

  // C18f（Task 19 の前の整理の設計書 4.5。設計者の判断で期待値を変えた）: 再試行も、対象のサイトへの新しい監査である。違反を検出した
  // 後は、再試行を始めない。最初の試行の違反は、今までどおり数える（捨てた試行の違反も数える、という意図は変えない）。
  it('counts the violation of the first attempt and does not start the retry after it', async () => {
    const site: FakeSite = { [START_PATH]: { attempts: [{ outcome: 'TIMEOUT' }], violations: 1 } };
    const harness = createHarness({ site });
    const result = await harness.coordinator.run();
    // 偽の Page Auditor は、試行のたびに1件の違反を記録する。最初の試行の分を数え、再試行はしない。
    expect(result.run.safety.invariantViolationCount).toBe(1);
    expect(harness.world.auditCalls).toHaveLength(1);
    expect(result.run.retries).toEqual([]);
    // 最初の試行の結果（Desktop のナビゲーションの失敗）を、そのまま最終の結果にする。
    expect(result.pages[0]?.viewports.desktop.incompleteReasons).toEqual([{ code: 'NAVIGATION_FAILED', detail: 'TIMEOUT' }]);
    // Page Auditor には、再試行の前の試行ではないと答える（スクリーンショットを retry-<n> に置かない）。
    const [firstCall] = harness.world.auditCalls;
    const desktop = result.pages[0]?.viewports.desktop;
    expect(desktop === undefined ? null : firstCall?.attempt?.precedesRetry(desktop)).toBe(false);
    // 止めたことは、Run の理由に残す。Run Status は ABORTED_BY_SAFETY。
    expect(result.run.incompleteReasons).toContainEqual({ code: 'SAFETY_VIOLATION_ABORT', detail: null });
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    await expectValidRun(result);
  });

  it('sums the blocked requests of every safety Evidence and of the Coordinator Ledgers', async () => {
    const site: FakeSite = { [START_PATH]: { links: ['/a.html'], blockedPosts: 2 }, '/a.html': { blockedPosts: 1 } };
    const result = await createHarness({ site, preflightBlockedPosts: 1 }).coordinator.run();
    expect(result.run.safety.blockedRequestsByMethod).toEqual({ POST: 4 });
    expect(result.run.safety.blockedActions).toEqual({
      requests: 4,
      navigations: 0,
      externalActions: 0,
      popups: 0,
      downloads: 0,
      webSockets: 0,
    });
    // 遮断は、Guard が正しく働いた証拠で、Run の失敗ではない。
    expect(result.run.runStatus).toBe('COMPLETE');
  });

  it('is PARTIAL when an Interaction is NOT_VERIFIABLE with CHECK_NOT_COMPLETED', async () => {
    const site: FakeSite = {
      [START_PATH]: { interactions: [{ status: 'NOT_VERIFIABLE', notVerifiableKind: 'CHECK_NOT_COMPLETED' }] },
    };
    const result = await createHarness({ site }).coordinator.run();
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.unverifiedInteractionCount).toBe(1);
    await expectValidRun(result);
  });

  it('stays COMPLETE when the only unverified Interactions are OBSERVED_NO_CHANGE, and still counts them', async () => {
    const site: FakeSite = {
      [START_PATH]: {
        interactions: [
          { status: 'NOT_VERIFIABLE', notVerifiableKind: 'OBSERVED_NO_CHANGE' },
          { status: 'VERIFIED' },
        ],
      },
    };
    const result = await createHarness({ site }).coordinator.run();
    expect(result.run.runStatus).toBe('COMPLETE');
    expect(result.run.unverifiedInteractionCount).toBe(1);
    await expectValidRun(result);
  });

  it('is PARTIAL when an Interaction is EXECUTION_FAILED', async () => {
    const site: FakeSite = { [START_PATH]: { interactions: [{ status: 'EXECUTION_FAILED' }] } };
    const result = await createHarness({ site }).coordinator.run();
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.unverifiedInteractionCount).toBe(1);
  });

  it('is PARTIAL when a viewport is PARTIAL, and counts the page as partial', async () => {
    const result = await createHarness({ site: { [START_PATH]: { partial: true } } }).coordinator.run();
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.partialPageCount).toBe(1);
    expect(result.run.viewportPageCounts).toEqual({
      desktop: { audited: 0, partial: 1, failed: 0, skipped: 0 },
      mobile: { audited: 1, partial: 0, failed: 0, skipped: 0 },
    });
  });

  // T44c（Task 44 の設計書 P1-4。設計者の判断）: ページの未完了の理由ごとのページ数（`run.json` の任意の項目。SKIPPED のページは数えない）。
  it('records the number of the audited pages for each incomplete reason of the pages, and none when no page has a reason (T44c)', async () => {
    const site: FakeSite = { [START_PATH]: { partial: true, links: ['/second.html', '/third.html'] }, '/second.html': { partial: true }, '/third.html': {} };
    const result = await createHarness({ site }).coordinator.run();
    // PIR: 理由ごとに、そのページのアドレスを全部持つ。
    expect(result.run.pageIncompleteReasonCounts).toEqual([
      { code: 'COLLECTOR_INCOMPLETE', pages: 2, pageUrls: [`${ORIGIN}${START_PATH}`, `${ORIGIN}/second.html`] },
    ]);
    const validation = await validateArtifact('run', JSON.parse(JSON.stringify(result.run)));
    expect(validation.ok ? [] : validation.errors).toEqual([]);
    const broken = await validateArtifact('run', JSON.parse(JSON.stringify({ ...result.run, pageIncompleteReasonCounts: [{ code: 'NOT_A_CODE', pages: 1 }] })));
    expect(broken.ok).toBe(false);
    // PIR: 点検の範囲の外へ移ったページは、ほかの読み込みの失敗と分けて数える（detail が鍵）。
    const navigation = await createHarness({
      site: {
        [START_PATH]: { links: ['/away.html', '/slow.html'] },
        '/away.html': { attempts: [{ outcome: 'BLOCKED_EXTERNAL_REDIRECT', detail: 'BLOCKED_EXTERNAL_REDIRECT' }] },
        '/slow.html': { attempts: [{ outcome: 'TIMEOUT' }, { outcome: 'TIMEOUT' }] },
      },
    }).coordinator.run();
    expect(navigation.run.pageIncompleteReasonCounts).toEqual([
      { code: 'NAVIGATION_FAILED', pages: 1, pageUrls: [`${ORIGIN}/slow.html`] },
      { code: 'NAVIGATION_FAILED', detail: 'BLOCKED_EXTERNAL_REDIRECT', pages: 1, pageUrls: [`${ORIGIN}/away.html`] },
    ]);
    const navigationValidation = await validateArtifact('run', JSON.parse(JSON.stringify(navigation.run)));
    expect(navigationValidation.ok ? [] : navigationValidation.errors).toEqual([]);
    const complete = await createHarness({ site: { [START_PATH]: {} } }).coordinator.run();
    expect(complete.run).not.toHaveProperty('pageIncompleteReasonCounts');
    // 上限で監査しなかった（SKIPPED の）ページの理由は、Run の理由にあるので数えない。
    const limited = await createHarness({ site: { [START_PATH]: { links: ['/a.html', '/b.html'] }, '/a.html': {}, '/b.html': {} }, config: { crawl: { maxPages: 1 } } })
      .coordinator.run();
    expect(limited.run).not.toHaveProperty('pageIncompleteReasonCounts');
  });

  it('counts an unexpected exception as an unhandled failure, finishes the Run, and closes the browser', async () => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/boom.html', '/later.html'] },
      '/boom.html': { throws: true },
      '/later.html': {},
    };
    const harness = createHarness({ site });
    const result = await harness.coordinator.run();

    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.incompleteReasons).toContainEqual({
      code: 'UNHANDLED_FAILURE',
      detail: expect.stringMatching(/^run-crawl:.*fake audit failure/u),
    });
    expect(harness.browserClose).toHaveBeenCalledTimes(1);
    // 監査を終えられなかった URL も、隠さずに SKIPPED の結果にする。
    expect(result.pages.map((page) => [pathOf(page.pageUrl), page.status])).toEqual([
      [START_PATH, 'AUDITED'],
      ['/boom.html', 'SKIPPED'],
      ['/later.html', 'SKIPPED'],
    ]);
    expect(result.pages[1]?.incompleteReasons).toEqual([{ code: 'EXECUTION_INCOMPLETE', detail: null }]);
    await expectValidRun(result);
  });

  it('records a browser close failure as a Run reason', async () => {
    const result = await createHarness({ site: { [START_PATH]: {} }, browserCloseFails: true }).coordinator.run();
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.incompleteReasons).toContainEqual({
      code: 'UNHANDLED_FAILURE',
      detail: expect.stringMatching(/^browser-close:.*browser close failed/u),
    });
  });
});

// C18f（Task 19 の前の整理の設計書 4.5、RC18a の指摘2）: 違反を検出した後は、新しいページを始めない。残りのページは、理由付きの
// SKIPPED にする。Run Status は、`deriveRunStatus` が `ABORTED_BY_SAFETY` と導く。
describe('RunCoordinator: no new audit after a safety invariant violation (C18f, design 4.5)', () => {
  const SAFETY_VIOLATION_ABORT: IncompleteReason = { code: 'SAFETY_VIOLATION_ABORT', detail: null };

  it('does not start the pages after the page with a violation and marks them SKIPPED with SAFETY_VIOLATION_ABORT', async () => {
    // 違反を起こすページが3つあるサイト。最初の1つの後は、どのページも始めない。
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      '/a.html': { violations: 1, links: ['/d.html'] },
      '/b.html': { violations: 1 },
      '/c.html': { violations: 1 },
    };
    const harness = createHarness({ site });
    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html']);
    expect(result.run.safety.invariantViolationCount).toBe(1);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(deriveRunStatus(result.statusInput)).toBe('ABORTED_BY_SAFETY');
    // 違反のページのリンク（/d.html）も、発見の順に、SKIPPED の結果にする。
    expect(result.pages.map((page) => [pathOf(page.pageUrl), page.status])).toEqual([
      [START_PATH, 'AUDITED'],
      ['/a.html', 'AUDITED'],
      ['/b.html', 'SKIPPED'],
      ['/c.html', 'SKIPPED'],
      ['/d.html', 'SKIPPED'],
    ]);
    for (const page of result.pages.filter(({ status }) => status === 'SKIPPED')) {
      expect(page.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT]);
      for (const profile of VIEWPORT_PROFILES) {
        expect(page.viewports[profile]).toMatchObject({ status: 'SKIPPED', incompleteReasons: [SAFETY_VIOLATION_ABORT], navigationOutcome: null });
      }
    }
    expect(result.run.skippedPageCount).toBe(3);
    // 止めたことは、Run の理由にも残す。上限の理由ではない。
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT]);
    expect(result.run.crawlLimits).toEqual({ maxPagesReached: false, maxDepthReached: false, maxRuntimeReached: false });
    // Browser は、今までどおり閉じる。
    expect(harness.browserClose).toHaveBeenCalledTimes(1);
    await expectValidRun(result);
  });

  it('does not start the metadata collection or any page when a Ledger of the environment facts has recorded a violation', async () => {
    const harness = createHarness({ site: { [START_PATH]: { links: ['/a.html'] } }, environmentViolations: 1 });
    const result = await harness.coordinator.run();

    // robots.txt と sitemap.xml の取得も、対象のサイトへの新しいアクセスなので、始めない（設計者の判断）。
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(harness.world.auditCalls).toEqual([]);
    expect(result.pages.map((page) => [pathOf(page.pageUrl), page.status, page.incompleteReasons])).toEqual([
      [START_PATH, 'SKIPPED', [SAFETY_VIOLATION_ABORT]],
    ]);
    // 取得しなかったので、metadata の Evidence はない（観測していないものを記録しない）。
    expect(result.pages[0]?.evidence.filter((record) => record.type === 'metadata')).toEqual([]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    // 止めたこと（`detail` は null）と、metadata の取得を始めなかったこと（`detail` は `site-metadata`）を、Run の理由に残す。
    expect(result.run.incompleteReasons).toEqual([
      SAFETY_VIOLATION_ABORT,
      { code: 'SAFETY_VIOLATION_ABORT', detail: 'site-metadata' },
    ]);
    expect(harness.browserClose).toHaveBeenCalledTimes(1);
    await expectValidRun(result);
  });

  it('gives the Page Auditor a check that answers from the Ledgers of the Run, for the next viewport and candidate', async () => {
    const site: FakeSite = { [START_PATH]: { links: ['/a.html'] }, '/a.html': { violations: 1 } };
    const harness = createHarness({ site });
    const result = await harness.coordinator.run();

    // 開始のページの Desktop の後は、違反がない。/a.html の Desktop の Ledger に記録した後は、違反がある。
    expect(harness.world.safetyChecks).toEqual([false, true]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    // Page Auditor の中で止めた場合も、Run の理由に残す。
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT]);
  });

  it('adds no reason and starts every page when no violation is recorded', async () => {
    const harness = createHarness({ site: starSite(3) });
    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toHaveLength(3);
    expect(harness.world.safetyChecks).toEqual([false, false, false]);
    expect(result.run.incompleteReasons).toEqual([]);
    expect(result.run.runStatus).toBe('COMPLETE');
  });
});

describe('RunCoordinator: browser close deadline (R15 Minor-2)', () => {
  // R15r-4: 期限は、短い値を注入して確かめる（既定の `BROWSER_CLOSE_TIMEOUT_MS` の実際の時間は待たない）。
  it('records the missed browser close deadline as a Run reason and still returns the Run', async () => {
    const harness = createHarness({
      site: { [START_PATH]: {} },
      browserCloseHangs: true,
      browserCloseTimeoutMs: SHORT_BROWSER_CLOSE_TIMEOUT_MS,
    });

    const startedAt = performance.now();
    const result = await harness.coordinator.run();
    const elapsedMs = performance.now() - startedAt;

    expect(harness.browserClose).toHaveBeenCalledTimes(1);
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.incompleteReasons).toContainEqual({
      code: 'UNHANDLED_FAILURE',
      detail: `browser-close:${BROWSER_CLOSE_DEADLINE_MESSAGE}`,
    });
    // 注入した期限まで待ち、既定の期限（`BROWSER_CLOSE_TIMEOUT_MS`）より前に返る。
    expect(elapsedMs).toBeGreaterThanOrEqual(SHORT_BROWSER_CLOSE_TIMEOUT_MS / 2);
    expect(elapsedMs).toBeLessThan(SHORT_BROWSER_CLOSE_TIMEOUT_MS + 5_000);
    expect(elapsedMs).toBeLessThan(BROWSER_CLOSE_TIMEOUT_MS);
    await expectValidRun(result);
  });

  it('rejects a browser close timeout that is not a positive safe integer when it is constructed', () => {
    for (const browserCloseTimeoutMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createHarness({ site: { [START_PATH]: {} }, browserCloseTimeoutMs }), String(browserCloseTimeoutMs))
        .toThrow(RangeError);
    }
  });
});

/** User-Agent を読む Context を閉じる処理が終わらない、偽の Context の factory（RP18 の指摘1・2）。Browser は起動しない。 */
function hangingEnvironmentContextCloseFactory(): { readonly factory: BrowserContextFactory; readonly events: string[] } {
  const events: string[] = [];
  const ledgers = new Map<unknown, SafetyLedger>();
  let sequence = 0;
  const factory = {
    useStageLaneLimit: () => undefined,
    createPassiveContext: async () => {
      sequence += 1;
      const context = { name: `environment-context-${String(sequence)}` } as unknown as BrowserContext;
      ledgers.set(context, new SafetyLedger());
      events.push('createContext');
      return context;
    },
    getSafetyLedger: (context: BrowserContext) => {
      const ledger = ledgers.get(context);
      if (ledger === undefined) throw new Error('BrowserContext is not owned by this factory');
      return ledger;
    },
    createPassivePage: async () => {
      events.push('createPage');
      return { goto: async () => null, evaluate: async () => 'fake-user-agent' } as unknown as Page;
    },
    closePassivePage: async () => {
      events.push('closePage');
    },
    closePassiveContext: async () => {
      events.push('closeContext');
      await new Promise<never>(() => undefined);
    },
  };
  return { factory: factory as unknown as BrowserContextFactory, events };
}

/** Run 全体の期限のテストで注入する、短い期限（ms。実際の `CONTEXT_CLOSE_TIMEOUT_MS` を待たない）。 */
const SHORT_CONTEXT_CLOSE_TIMEOUT_MS = 100;
/** 期限を過ぎてから、Run が確定して返るまでの余裕。 */
const RUN_RETURN_MARGIN_MS = 2_000;
/** タイマーが少し早く発火する場合の許容。 */
const TIMER_TOLERANCE_MS = 20;

// RP18 の指摘1: 環境の読み取りの、閉じる処理の失敗（期限切れを含む）は、捨てずに Run の理由にする（Run は COMPLETE にならない）。
// RP18 の指摘2: Run Coordinator は、期限の注入口（`deadlines`）を、PREFLIGHT、環境、サイトの metadata、Page Auditor へ渡す。
describe('RunCoordinator: close failures of the environment and the injected deadlines (RP18 findings 1 and 2)', () => {
  // CCX-23: page は個別に閉じない（DEF-038）ので、閉じる処理の失敗は Context のものだけ。page の失敗の代わりに、期限切れでない Context の失敗を
  // 渡す。
  it('adds the environment Context close failures to the Run reasons, so the Run is not COMPLETE', async () => {
    const result = await createHarness({
      site: { [START_PATH]: {} },
      environmentCloseFailures: [
        { step: 'context', error: new Error('environment Context close failed') },
        { step: 'context', error: new PassiveContextCloseDeadlineError() },
      ],
    }).coordinator.run();

    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.incompleteReasons).toEqual([
      { code: 'UNHANDLED_FAILURE', detail: 'environment-context-close:environment Context close failed' },
      { code: 'UNHANDLED_FAILURE', detail: `environment-context-close:${PASSIVE_CONTEXT_CLOSE_DEADLINE_MESSAGE}` },
    ]);
    expect(deriveRunStatus(result.statusInput)).toBe(result.run.runStatus);
    await expectValidRun(result);
  });

  // 期限は run.json に出ないので、Run Coordinator が外の口（注入した PREFLIGHT・環境・metadata・Page Auditor）に渡す値で確かめる（Q28b）。
  it('passes the injected deadlines down to PREFLIGHT, the environment, the site metadata and the Page Auditor', async () => {
    const deadlines = {
      sessionOpenTimeoutMs: 1_234,
      contextCloseTimeoutMs: 3_456,
    } as const satisfies PassiveSessionDeadlineOptions;
    const harness = createHarness({ site: { [START_PATH]: {} }, deadlines, browserCloseTimeoutMs: 4_567 });

    const result = await harness.coordinator.run();

    expect(result.run.runStatus).toBe('COMPLETE');
    expect(harness.preflight).toHaveBeenCalledWith(expect.objectContaining({
      deadlines: expect.objectContaining({ ...deadlines, browserCloseTimeoutMs: 4_567 }),
    }));
    expect(harness.environment).toHaveBeenCalledWith(expect.objectContaining({ deadlines: expect.objectContaining(deadlines) }));
    expect(harness.metadata).toHaveBeenCalledWith(expect.objectContaining({ deadlines: expect.objectContaining(deadlines) }));
    expect(harness.world.createdAuditors).toHaveLength(1);
    expect(harness.world.createdAuditors[0]?.deadlines).toMatchObject(deadlines);
  });

  it('rejects invalid injected deadlines when it is constructed', () => {
    expect(() => createHarness({ site: { [START_PATH]: {} }, deadlines: { contextCloseTimeoutMs: 0 } })).toThrow(RangeError);
    expect(() => createHarness({ site: { [START_PATH]: {} }, deadlines: { sessionOpenTimeoutMs: 1.5 } })).toThrow(RangeError);
    expect(() => createHarness({ site: { [START_PATH]: {} }, deadlines: null as never })).toThrow(TypeError);
  });

  // 作成か終了が終わらない偽の Browser（Context の factory）で、Run 全体が期限の中で確定して返る。環境の読み取りの Context の終了だけが
  // 止まる場合である（RP18 の指摘1の再発を防ぐ）。実際の期限（`CONTEXT_CLOSE_TIMEOUT_MS`）は待たない。
  it('settles the Run within the injected deadline, not COMPLETE, when only closing the environment Contexts does not finish', async () => {
    const hanging = hangingEnvironmentContextCloseFactory();
    const harness = createHarness({
      site: { [START_PATH]: {} },
      realEnvironmentFactory: hanging.factory,
      deadlines: { contextCloseTimeoutMs: SHORT_CONTEXT_CLOSE_TIMEOUT_MS },
    });

    const startedAt = performance.now();
    const result = await harness.coordinator.run();
    const elapsedMs = performance.now() - startedAt;

    // Desktop と Mobile の Context を、それぞれ期限まで待ってから見切る。
    expect(hanging.events.filter((event) => event === 'closeContext')).toHaveLength(2);
    expect(elapsedMs).toBeGreaterThanOrEqual(2 * (SHORT_CONTEXT_CLOSE_TIMEOUT_MS - TIMER_TOLERANCE_MS));
    expect(elapsedMs).toBeLessThan(2 * SHORT_CONTEXT_CLOSE_TIMEOUT_MS + RUN_RETURN_MARGIN_MS);
    expect(elapsedMs).toBeLessThan(CONTEXT_CLOSE_TIMEOUT_MS);
    // User-Agent は読めた（閉じる処理の失敗は、値を変えない）。Browser は閉じた。
    expect(result.run.environment.userAgents).toEqual({ desktop: 'fake-user-agent', mobile: 'fake-user-agent' });
    expect(harness.browserClose).toHaveBeenCalledTimes(1);
    expect(result.run.runStatus).not.toBe('COMPLETE');
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.incompleteReasons).toEqual([
      { code: 'UNHANDLED_FAILURE', detail: `environment-context-close:${PASSIVE_CONTEXT_CLOSE_DEADLINE_MESSAGE}` },
      { code: 'UNHANDLED_FAILURE', detail: `environment-context-close:${PASSIVE_CONTEXT_CLOSE_DEADLINE_MESSAGE}` },
    ]);
    await expectValidRun(result);
  }, 2 * SHORT_CONTEXT_CLOSE_TIMEOUT_MS + RUN_RETURN_MARGIN_MS + 1_000);
});

// P18d（DEF-009。Task 18 の前の整理の設計書 第6章）: Run のディレクトリは、Run の開始の時点（PREFLIGHT の前）で、排他的に作る。
// 作れなかった Run は、対象のサイトにアクセスせず、Browser も起動せずに FAILED で確定し、専用の例外（`RunDirectoryUnavailableError`）で
// 返す。artifact を書かせないためである（書く場所が、別の Run のディレクトリだから）。
describe('RunCoordinator: the run directory is created exclusively at the start of the Run (DEF-009)', () => {
  /** ディレクトリの下のすべてのファイルの、相対パスと中身（並べ替え済み）。 */
  const snapshotFiles = async (directory: string): Promise<readonly (readonly [string, string])[]> => {
    const entries = await readdir(directory, { recursive: true, withFileTypes: true });
    const files = await Promise.all(entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const path = join(entry.parentPath, entry.name);
        return [path.slice(directory.length), await readFile(path, 'utf8')] as const;
      }));
    return files.sort(([left], [right]) => left.localeCompare(right));
  };

  const runRejection = async (harness: Harness): Promise<RunDirectoryUnavailableError> => {
    const outcome = await harness.coordinator.run().then(
      () => new Error('the Run was expected to reject with RunDirectoryUnavailableError'),
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(RunDirectoryUnavailableError);
    return outcome as RunDirectoryUnavailableError;
  };

  it('creates the run directory before PREFLIGHT', async () => {
    const harness = createHarness({ site: { [START_PATH]: {} } });
    const result = await harness.coordinator.run();

    expect(harness.world.runDirectoryExistedAtPreflight).toBe(true);
    expect(await readdir(harness.outputDirectory)).toEqual([result.run.runId]);
    expect(result.run.runStatus).toBe('COMPLETE');
  });

  // DEF-281: 同じ時計（同じ秒）の 2 つ目の Run は、2 桁の連番を足した Run の ID で始まり、1 つ目の Run のディレクトリを変えない。
  it('starts a second Run with the same clock under the run ID with a two-digit suffix, and leaves the first run directory unchanged', async () => {
    const outputDirectory = join(workDirectory, 'same-second');
    const first = await createHarness({ site: starSite(2), outputDirectory }).coordinator.run();
    const runDirectory = runArtifactDirectory(outputDirectory, first.run.runId);
    await writeFile(join(runDirectory, 'run.json'), JSON.stringify(first.run), 'utf8');
    const before = await snapshotFiles(runDirectory);

    const second = await createHarness({ site: starSite(2), outputDirectory }).coordinator.run();

    expect(second.run.runId).toBe(`${first.run.runId}01`);
    expect(second.run.runStatus).toBe('COMPLETE');
    expect(await snapshotFiles(runDirectory)).toEqual(before);
    expect(await readdir(outputDirectory)).toEqual([first.run.runId, second.run.runId]);
  });

  it('fails a Run whose run ID and every suffixed run ID are taken, without PREFLIGHT, the browser or the site, and leaves the first run directory unchanged', async () => {
    const outputDirectory = join(workDirectory, 'same-run-id');
    const first = await createHarness({ site: starSite(2), outputDirectory }).coordinator.run();
    const runDirectory = runArtifactDirectory(outputDirectory, first.run.runId);
    // 1つ目の Run の artifact の代わり。
    await writeFile(join(runDirectory, 'run.json'), JSON.stringify(first.run), 'utf8');
    const before = await snapshotFiles(runDirectory);
    // 同じ秒の連番（01〜99）も、すべて使われている。
    const suffixed = Array.from({ length: 99 }, (_unused, index) => `${first.run.runId}${String(index + 1).padStart(2, '0')}`);
    await Promise.all(suffixed.map((runId) => mkdir(join(outputDirectory, runId))));

    const second = createHarness({ site: starSite(2), outputDirectory });
    const error = await runRejection(second);

    // 同じ時計なので、同じ秒の名前を順に試し、最後の連番でも作れない。
    expect(error.result.run.runId).toBe(suffixed.at(-1));
    expect(error.alreadyExists).toBe(true);
    // 対象のサイトにアクセスせず、Browser も起動しない。
    expect(second.preflight).not.toHaveBeenCalled();
    expect(second.launchBrowser).not.toHaveBeenCalled();
    expect(second.metadata).not.toHaveBeenCalled();
    expect(second.world.createdAuditors).toEqual([]);
    expect(second.world.auditCalls).toEqual([]);
    expect(second.browserClose).not.toHaveBeenCalled();
    // PREFLIGHT の失敗と同じく、FAILED で確定する（環境の事実は、Browser なしで集める）。
    expect(error.result.run.runStatus).toBe('FAILED');
    expect(error.result.statusInput.preflightFailed).toBe(true);
    expect(deriveRunStatus(error.result.statusInput)).toBe('FAILED');
    expect(error.result.run.incompleteReasons).toEqual([
      { code: 'RUN_DIRECTORY_UNAVAILABLE', detail: expect.stringContaining('EEXIST') },
    ]);
    expect(error.result.run.safety.guardEnabled).toBe(false);
    expect(runPageCountOf(error.result.pages)).toBe(0);
    expect(second.environment).toHaveBeenCalledWith(expect.objectContaining({ browser: null, factory: null }));
    await expectValidRun(await auditRunArrayOf(error.result));
    // 1つ目の Run のディレクトリの中身は、変わらない。
    expect(await snapshotFiles(runDirectory)).toEqual(before);
    expect(await readdir(outputDirectory)).toEqual([first.run.runId, ...suffixed]);
  });

  it('fails without alreadyExists when the output directory cannot be created, without PREFLIGHT', async () => {
    const blockingFile = join(workDirectory, 'blocking-file');
    await writeFile(blockingFile, 'a file where the output directory should be', 'utf8');
    const harness = createHarness({ site: { [START_PATH]: {} }, outputDirectory: join(blockingFile, 'output') });

    const error = await runRejection(harness);

    expect(error.alreadyExists).toBe(false);
    expect(error.runDirectory).toBe(runArtifactDirectory(join(blockingFile, 'output'), error.result.run.runId));
    expect(harness.preflight).not.toHaveBeenCalled();
    expect(harness.launchBrowser).not.toHaveBeenCalled();
    expect(error.result.run.runStatus).toBe('FAILED');
    expect(codesOf(error.result.run.incompleteReasons)).toEqual(['RUN_DIRECTORY_UNAVAILABLE']);
    expect(await readFile(blockingFile, 'utf8')).toBe('a file where the output directory should be');
  });
});

// P18d（R15r-3。Task 18 の前の整理の設計書 第7章）: 例外でクロールが止まった経路でも、実行時間の上限を過ぎていれば、
// `crawlLimits.maxRuntimeReached` を真にする。記録の規則は 5.6.3 と同じ（監査していない URL に MAX_RUNTIME_REACHED を付けていなければ、
// Run の理由は付けない）。Run Status の決め方は変えない。
describe('RunCoordinator: the runtime limit on the exception path (R15r-3)', () => {
  const site: FakeSite = {
    [START_PATH]: { links: ['/boom.html', '/later.html'], durationMs: 1_000 },
    // 1000 ms に始め（上限の前）、3000 ms に例外で終わる（上限の後）。
    '/boom.html': { throws: true, durationMs: 2_000 },
    '/later.html': {},
  };

  it('records maxRuntimeReached without a Run reason when the crawl stops on an exception after the runtime limit', async () => {
    const harness = createHarness({ site, config: { crawl: { maxRuntimeMs: 2_500 } } });
    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/boom.html']);
    expect(result.run.crawlLimits).toEqual({ maxPagesReached: false, maxDepthReached: false, maxRuntimeReached: true });
    expect(codesOf(result.run.incompleteReasons)).not.toContain('MAX_RUNTIME_REACHED');
    expect(codesOf(result.run.incompleteReasons)).toContain('UNHANDLED_FAILURE');
    expect(result.pages.slice(1).map((page) => page.incompleteReasons)).toEqual([
      [{ code: 'EXECUTION_INCOMPLETE', detail: null }],
      [{ code: 'EXECUTION_INCOMPLETE', detail: null }],
    ]);
    // Run Status の決め方は変えない（上限の理由がないので、crawlLimitReached は偽のまま）。
    expect(result.statusInput.crawlLimitReached).toBe(false);
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(deriveRunStatus(result.statusInput)).toBe(result.run.runStatus);
    await expectValidRun(result);
  });

  it('does not record maxRuntimeReached when the crawl stops on an exception within the runtime limit', async () => {
    const harness = createHarness({ site, config: { crawl: { maxRuntimeMs: 10_000 } } });
    const result = await harness.coordinator.run();

    expect(result.run.crawlLimits.maxRuntimeReached).toBe(false);
    expect(result.run.runStatus).toBe('PARTIAL');
  });
});

describe('RunCoordinator: discovery order, IDs, metadata and Cross-page rules', () => {
  const site: FakeSite = {
    [START_PATH]: {
      links: ['/b.html', '/a.html', '/b.html', 'https://external.example.test/', 'mailto:someone@example.test'],
    },
    '/a.html': { links: ['/c.html', START_PATH] },
    '/b.html': { links: ['/a.html'] },
    '/c.html': {},
  };

  it('discovers URLs in BFS and document order, allocates page IDs in that order, and follows only internal links', async () => {
    const first = await createHarness({ site }).coordinator.run();
    const second = await createHarness({ site }).coordinator.run();

    expect(first.pages.map((page) => [page.pageId, pathOf(page.pageUrl)])).toEqual([
      ['PAGE-000001', START_PATH],
      ['PAGE-000002', '/b.html'],
      ['PAGE-000003', '/a.html'],
      ['PAGE-000004', '/c.html'],
    ]);
    expect(second.pages).toEqual(first.pages);
    expect(second.findings).toEqual(first.findings);
    expect(first.run.discoveredPageCount).toBe(4);
  });

  it('puts the robots.txt and sitemap.xml Evidence on the start page with a null viewport', async () => {
    const harness = createHarness({ site });
    const result = await harness.coordinator.run();
    const start = result.pages[0];
    expect(harness.metadata).toHaveBeenCalledWith(expect.objectContaining({ origin: ORIGIN, pageId: 'PAGE-000001' }));
    expect(start?.evidence.filter((record) => record.type === 'metadata').map((record) => [record.viewport, record.pageId]))
      .toEqual([[null, 'PAGE-000001'], [null, 'PAGE-000001']]);
    await expectValidRun(result);
  });

  it('evaluates Cross-page rules after the crawl with the sitemap, and numbers their Findings after the page Findings', async () => {
    const harness = createHarness({
      site: { [START_PATH]: { finding: true } },
      sitemapUrls: [START_PATH, '/sitemap-only.html'],
    });
    const result = await harness.coordinator.run();
    const crossPage = result.findings.filter((finding) => finding.ruleId === 'SITEMAP_URL_NOT_DISCOVERED');
    expect(crossPage).toHaveLength(1);
    expect(crossPage[0]?.findingId).toBe('FIND-000002');
    expect(result.findings[0]?.findingId).toBe('FIND-000001');
    await expectValidRun(result);
  });

  it('counts internal links whose target was not audited as unverified internal links', async () => {
    const harness = createHarness({ site: starSite(3), config: { crawl: { maxPages: 1 } } });
    const result = await harness.coordinator.run();
    expect(result.run.unverifiedInternalLinkCount).toBe(2);
  });
});

// U16b（Task 14〜17 の設計書 6.1.1）: 確定した Run は、`deriveRunStatus` に渡した入力（`statusInput`）を、メモリの上だけで持つ。
describe('RunCoordinator: the Run Status input kept on the confirmed Run (design 6.1.1)', () => {
  it('keeps the same input that derived the Run Status, with the Run reasons', async () => {
    const result = await createHarness({ site: starSite(4), config: { crawl: { maxPages: 2 } } }).coordinator.run();

    expect(result.statusInput).toBeDefined();
    expect(deriveRunStatus(result.statusInput)).toBe(result.run.runStatus);
    expect(result.statusInput.incompleteReasons).toEqual(result.run.incompleteReasons);
    expect(result.statusInput).toMatchObject({
      preflightFailed: false,
      crawlLimitReached: true,
      requiredArtifactsValid: true,
      executionComplete: true,
      skippedRequiredWork: 2,
      failedRequiredWork: 0,
    });
    expect(Object.isFrozen(result.statusInput)).toBe(true);
    expect(Object.isFrozen(result.statusInput.incompleteReasons)).toBe(true);
  });

  it('records a false requiredArtifactsValid when a page does not match the page schema', async () => {
    const site: FakeSite = { [START_PATH]: { links: ['/invalid.html'] }, '/invalid.html': { schemaInvalid: true } };
    const harness = createHarness({ site });
    const { result: written } = await new ArtifactWriter().writeRun(await harness.coordinator.run(), { outputDirectory: harness.outputDirectory });

    expect(written.statusInput.requiredArtifactsValid).toBe(false);
    expect(deriveRunStatus(written.statusInput)).toBe(written.run.runStatus);
  });

  it('keeps the input of a failed PREFLIGHT too', async () => {
    const result = await createHarness({ site: starSite(1), preflightOk: false }).coordinator.run();

    expect(result.statusInput.preflightFailed).toBe(true);
    expect(deriveRunStatus(result.statusInput)).toBe(result.run.runStatus);
    expect(result.run.runStatus).toBe('FAILED');
  });

  it('does not put the input into the run summary (it is not written to run.json)', async () => {
    const result = await createHarness({ site: starSite(1) }).coordinator.run();
    expect(Object.keys(result.run)).not.toContain('statusInput');
    expect(Object.keys(result).sort()).toEqual(['findings', 'pages', 'run', 'statusInput']);
  });
});

// L2（サイトへの負荷の制御の設計書 4.1）: Run Coordinator は、Run の初めにページの読み込みの間隔を守る部品（`NavigationPacer`）を
// 1つだけ作り、robots.txt と sitemap.xml の取得と、Page Auditor に、同じものを渡す。間隔は設定の `crawl.minNavigationIntervalMs`、
// 時刻は注入した `now`、待ちは注入した `sleep`（省略すると本番の待ち）である。
describe('RunCoordinator: one navigation pacer for the whole Run (load control design 4.1)', () => {
  const INTERVAL_MS = 5_000;

  it('paces the metadata and every page navigation with one pacer made from the setting, the clock and the injected sleep', async () => {
    const sleeps: number[] = [];
    let harness: Harness | undefined;
    harness = createHarness({
      site: { [START_PATH]: {} },
      config: { crawl: { minNavigationIntervalMs: INTERVAL_MS } },
      paceNavigations: true,
      sleep: async (ms) => {
        sleeps.push(ms);
        if (harness !== undefined) {
          harness.world.nowMs += ms;
        }
      },
    });
    const startedAtMs = harness.world.nowMs;
    const result = await harness.coordinator.run();

    // robots.txt（待たない）、sitemap.xml と Desktop（P03: robots.txt・sitemap.xml の後は待たない）、Mobile（DEF-338: 同じ画面の中なので待たない）。
    // Page Auditor の pacer の記録が metadata の 2 回を数えるので、metadata と Page Auditor は、同じ pacer を使っている。
    expect(sleeps).toEqual([]);
    expect(harness.world.createdAuditors).toHaveLength(1);
    expect(harness.world.createdAuditors[0]?.navigationPacer.snapshot()).toEqual({
      navigationCount: 4,
      totalWaitMs: 0,
      lastNavigationStartedAtMs: startedAtMs + DEFAULT_AUDIT_DURATION_MS,
    });
    expect(result.run.runStatus).toBe('COMPLETE');
    await expectValidRun(result);
  });

  it('does not sleep when the interval setting is 0', async () => {
    const sleeps: number[] = [];
    const harness = createHarness({
      site: { [START_PATH]: {} },
      paceNavigations: true,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await harness.coordinator.run();

    expect(sleeps).toEqual([]);
    expect(harness.world.createdAuditors[0]?.navigationPacer.snapshot()).toMatchObject({ navigationCount: 4, totalWaitMs: 0 });
  });

  it('rejects an injected sleep that is not a function with TypeError', () => {
    expect(() => createHarness({ site: { [START_PATH]: {} }, sleep: 'sleep' as unknown as (ms: number) => Promise<void> }))
      .toThrow(TypeError);
  });

  it('rejects the Run with RangeError before PREFLIGHT when the interval setting is not a non-negative safe integer', async () => {
    const harness = createHarness({ site: { [START_PATH]: {} }, config: { crawl: { minNavigationIntervalMs: -1 } } });

    await expect(harness.coordinator.run()).rejects.toThrow(RangeError);
    expect(harness.preflight).not.toHaveBeenCalled();
    expect(harness.launchBrowser).not.toHaveBeenCalled();
    expect(existsSync(harness.outputDirectory)).toBe(false);
  });
});

// L4（サイトへの負荷の制御の設計書 4.5）: Run Coordinator は、Run の初めに要求の実績を数える部品（`LoadMeter`）を1つだけ作り、
// PREFLIGHT に `contextFactoryOptions: { loadMeter }` で渡す（PREFLIGHT が、それを factory に渡す）。Run の結果の `load` は、
// Browser を閉じた後に、設定、pacer、meter の値から組み立てる。Run が早く終わった場合も、`load` は必ず入れる。
describe('RunCoordinator: the load record of the Run (load control design 4.5)', () => {
  const INTERVAL_MS = 5_000;
  /** 許可 Origin の外の URL（偽の要求の終わりの事象に使う）。 */
  const OTHER_URL = 'http://127.0.0.2:4173/tag.js';

  /** PREFLIGHT が受け取った `contextFactoryOptions` の meter。 */
  const meterOf = (options: Parameters<typeof runPreflight>[0]): LoadMeter => {
    const loadMeter = options.contextFactoryOptions?.loadMeter;
    if (loadMeter === undefined) {
      throw new Error('PREFLIGHT did not receive the load meter');
    }
    return loadMeter;
  };

  /**
   * 偽の PREFLIGHT を包み、受け取った meter を `received` に記録し、PREFLIGHT の Context の要求の終わりの事象を `onPreflight` で
   * 起こしてから、元の偽の PREFLIGHT を呼ぶ。
   */
  const wrapPreflight = (
    harness: Harness,
    onPreflight: (loadMeter: LoadMeter) => void,
  ): { readonly received: Parameters<typeof runPreflight>[0][] } => {
    const original = harness.preflight.getMockImplementation() as (options: Parameters<typeof runPreflight>[0]) => Promise<PreflightResult>;
    const received: Parameters<typeof runPreflight>[0][] = [];
    harness.preflight.mockImplementation(async (options: Parameters<typeof runPreflight>[0]) => {
      received.push(options);
      onPreflight(meterOf(options));
      return await original(options);
    });
    return { received };
  };

  it('passes one load meter to PREFLIGHT and records load from the setting, the pacer and the meter after the Browser is closed', async () => {
    let harness: Harness | undefined;
    harness = createHarness({
      site: { [START_PATH]: {} },
      config: { crawl: { minNavigationIntervalMs: INTERVAL_MS } },
      paceNavigations: true,
      sleep: async (ms) => {
        if (harness !== undefined) {
          harness.world.nowMs += ms;
        }
      },
    });
    const current = harness;
    const { received } = wrapPreflight(current, (loadMeter) => {
      loadMeter.recordRequestFinished({}, `${ORIGIN}/preflight-a.css`);
      loadMeter.recordRequestFinished({}, `${ORIGIN}/preflight-b.js`);
      loadMeter.recordRequestFailed({}, OTHER_URL, 'net::ERR_CONNECTION_REFUSED');
    });
    // Browser を閉じる間に届いた事象も、記録に入る（Browser を閉じた後の値で組み立てる）。1分より後に届けて、meter の時刻が
    // 注入した `now` であることも確かめる（直近の1分から、先の2件が外れる）。
    current.browserClose.mockImplementation(async () => {
      current.world.nowMs += LOAD_PEAK_WINDOW_MS;
      meterOf(received[0]!).recordRequestFinished({}, `${ORIGIN}/late.png`);
    });

    const result = await current.coordinator.run();

    expect(received).toHaveLength(1);
    // L5b: Run 全体のキャッシュも、同じ経路で渡す（`run cache` の describe で確かめる）。
    // DEF-100 fix: Run の pacer も、同じ経路で factory に渡す（Guard が送った時刻を記録する）。Page Auditor に渡すものと同じ部品である。
    expect(Object.keys(received[0]?.contextFactoryOptions ?? {})).toEqual(['pageAuditRun', 'loadMeter', 'resourceCache', 'navigationPacer']);
    expect(received[0]?.contextFactoryOptions?.navigationPacer).toBe(current.world.createdAuditors[0]?.navigationPacer);
    const pacer = current.world.createdAuditors[0]?.navigationPacer.snapshot();
    expect(result.run.load).toEqual({
      minNavigationIntervalMs: INTERVAL_MS,
      maxInteractionsPerPage: current.config.crawl.maxInteractionsPerPage,
      navigationCount: pacer?.navigationCount,
      pacingWaitMs: pacer?.totalWaitMs,
      requests: {
        allowedOrigins: { count: 3, peakPerMinute: 2 },
        otherOrigins: { count: 1, peakPerMinute: 1 },
        servedFromCache: 0,
        withheldOtherOrigins: 0,
      },
    });
    expect(result.run.load.navigationCount).toBe(4);
    // P03: robots.txt・sitemap.xml の後は待たず、開始のページの Mobile は同じ画面の中なので、1 画面の Run は待たない。
    expect(result.run.load.pacingWaitMs).toBe(0);
    expect(Object.isFrozen(result.run.load.requests.allowedOrigins)).toBe(true);
    await expectValidRun(result);
  });

  it('records load with the requests counted so far when PREFLIGHT fails', async () => {
    const harness = createHarness({ site: { [START_PATH]: {} }, preflightOk: false });
    wrapPreflight(harness, (loadMeter) => {
      loadMeter.recordRequestFinished({}, `${ORIGIN}/preflight.css`);
    });

    const result = await harness.coordinator.run();

    expect(result.run.runStatus).toBe('FAILED');
    expect(result.run.load).toEqual({
      minNavigationIntervalMs: harness.config.crawl.minNavigationIntervalMs,
      maxInteractionsPerPage: harness.config.crawl.maxInteractionsPerPage,
      navigationCount: 0,
      pacingWaitMs: 0,
      requests: {
        allowedOrigins: { count: 1, peakPerMinute: 1 },
        otherOrigins: { count: 0, peakPerMinute: 0 },
        servedFromCache: 0,
        withheldOtherOrigins: 0,
      },
    });
    await expectValidRun(result);
  });

  // L5b（サイトへの負荷の制御の設計書 4.6）: Run 全体のキャッシュも、Run の初めに1つだけ作り、PREFLIGHT に `contextFactoryOptions`
  // で渡す（PREFLIGHT が factory に渡す）。Run ごとに新しく、空から始める（ファイルには書かない）。
  it('creates one empty Run cache per Run and passes it to PREFLIGHT with the load meter (L5b)', async () => {
    const caches: unknown[] = [];
    for (let run = 0; run < 2; run += 1) {
      const harness = createHarness({ site: { [START_PATH]: {} } });
      const { received } = wrapPreflight(harness, () => undefined);

      await harness.coordinator.run();

      expect(received).toHaveLength(1);
      const resourceCache = received[0]?.contextFactoryOptions?.resourceCache;
      expect(resourceCache).toBeInstanceOf(ResourceCache);
      expect(resourceCache?.stats()).toEqual({ entryCount: 0, totalBytes: 0 });
      caches.push(resourceCache);
    }
    expect(caches[0]).not.toBe(caches[1]);
  });

  it('records an empty load when the run directory cannot be created (PREFLIGHT does not run)', async () => {
    const outputDirectory = join(workDirectory, 'load-output-is-a-file');
    await writeFile(outputDirectory, 'not a directory', 'utf8');
    const harness = createHarness({ site: { [START_PATH]: {} }, outputDirectory });

    const error = await harness.coordinator.run().then(
      () => new Error('the Run was expected to reject with RunDirectoryUnavailableError'),
      (rejection: unknown) => rejection,
    );

    expect(error).toBeInstanceOf(RunDirectoryUnavailableError);
    const { run } = (error as RunDirectoryUnavailableError).result;
    expect(harness.preflight).not.toHaveBeenCalled();
    expect(run.load).toEqual({
      minNavigationIntervalMs: harness.config.crawl.minNavigationIntervalMs,
      maxInteractionsPerPage: harness.config.crawl.maxInteractionsPerPage,
      navigationCount: 0,
      pacingWaitMs: 0,
      requests: {
        allowedOrigins: { count: 0, peakPerMinute: 0 },
        otherOrigins: { count: 0, peakPerMinute: 0 },
        servedFromCache: 0,
        withheldOtherOrigins: 0,
      },
    });
    await expect(validateArtifact('run', run)).resolves.toEqual({ ok: true });
  });
});

// L7（サイトへの負荷の制御の設計書 4.8）: Run Coordinator は、ページの監査が1つ終わるたびに（`frontier.markFinished` と Link からの
// 発見の後に）、進み具合の事実を、注入された受け手（`onProgress`）に渡す。受け手がなければ何もしない。受け手の例外は、Run を止めず、
// Run の理由にもしない（表示の失敗で監査を止めないため）。
describe('RunCoordinator: the progress report after every audited page (load control design 4.8)', () => {
  const INTERVAL_MS = 5_000;
  /** 許可 Origin の外の URL（偽の要求の終わりの事象に使う）。 */
  const OTHER_URL = 'http://127.0.0.2:4173/tag.js';
  /** 3つのページ（開始のページが、2つのページにリンクする）。2つ目に監査するページは、監査に1分かかる。 */
  const progressSite: FakeSite = {
    [START_PATH]: { links: ['/a.html', '/b.html'] },
    '/a.html': { durationMs: LOAD_PEAK_WINDOW_MS },
    '/b.html': {},
  };

  /** PREFLIGHT の Context の要求の終わりの事象を、PREFLIGHT が受け取った meter に起こす（許可 Origin への2件と、外への1件）。 */
  const recordPreflightRequests = (harness: Harness): void => {
    const original = harness.preflight.getMockImplementation() as (options: Parameters<typeof runPreflight>[0]) => Promise<PreflightResult>;
    harness.preflight.mockImplementation(async (options: Parameters<typeof runPreflight>[0]) => {
      const loadMeter = options.contextFactoryOptions?.loadMeter;
      if (loadMeter === undefined) {
        throw new Error('PREFLIGHT did not receive the load meter');
      }
      loadMeter.recordRequestFinished({}, `${ORIGIN}/preflight-a.css`);
      loadMeter.recordRequestFinished({}, `${ORIGIN}/preflight-b.js`);
      loadMeter.recordRequestFinished({}, OTHER_URL);
      return await original(options);
    });
  };

  const expectDeeplyFrozen = (value: unknown, path: string): void => {
    if (typeof value !== 'object' || value === null) {
      return;
    }
    expect(Object.isFrozen(value), `${path} is frozen`).toBe(true);
    for (const [key, child] of Object.entries(value)) {
      expectDeeplyFrozen(child, `${path}.${key}`);
    }
  };

  it('calls the receiver once after every audited page, after its links are discovered, with the facts of that moment', async () => {
    const reports: RunProgressReport[] = [];
    const auditCallsAtReport: number[] = [];
    let harness: Harness | undefined;
    harness = createHarness({
      site: progressSite,
      onProgress: (report) => {
        reports.push(report);
        auditCallsAtReport.push(harness?.world.auditCalls.length ?? -1);
      },
    });
    recordPreflightRequests(harness);

    await harness.coordinator.run();

    // 次のページの監査を始める前に、毎回呼ぶ。
    expect(auditCallsAtReport).toEqual([1, 2, 3]);
    const requests = {
      allowedOrigins: { count: 2, peakPerMinute: 2 },
      otherOrigins: { count: 1, peakPerMinute: 1 },
      servedFromCache: 0,
      withheldOtherOrigins: 0,
    };
    // 1つ目のページの Link からの発見の後なので、発見したページは、最初の報告から3つ。偽の監査は、ページの読み込みの待ちを呼ばない。
    const common = { pagesDiscovered: 3, maxPages: harness.config.crawl.maxPages, navigationCount: 0, pacingWaitMs: 0, requests };
    expect(reports).toEqual([
      // PREFLIGHT の要求は、1つ目のページの後（10ms 後）には、直近の1分に入る。
      // DEF-332: 画面の作業の時間の合計と数（P=1 では、確定のときに読んでいる途中の画面はない）。
      {
        ...common,
        pagesFinished: 1,
        elapsedMs: DEFAULT_AUDIT_DURATION_MS,
        recentPerMinute: { allowedOrigins: 2, otherOrigins: 1 },
        pageWork: { finishedWorkMs: DEFAULT_AUDIT_DURATION_MS, finishedPages: 1, inProgressMs: [] },
      },
      // 2つ目のページの監査に1分かかったので、直近の1分から外れる（1分あたりの最大は変わらない）。
      {
        ...common,
        pagesFinished: 2,
        elapsedMs: DEFAULT_AUDIT_DURATION_MS + LOAD_PEAK_WINDOW_MS,
        recentPerMinute: { allowedOrigins: 0, otherOrigins: 0 },
        pageWork: { finishedWorkMs: DEFAULT_AUDIT_DURATION_MS + LOAD_PEAK_WINDOW_MS, finishedPages: 2, inProgressMs: [] },
      },
      {
        ...common,
        pagesFinished: 3,
        elapsedMs: 2 * DEFAULT_AUDIT_DURATION_MS + LOAD_PEAK_WINDOW_MS,
        recentPerMinute: { allowedOrigins: 0, otherOrigins: 0 },
        pageWork: { finishedWorkMs: 2 * DEFAULT_AUDIT_DURATION_MS + LOAD_PEAK_WINDOW_MS, finishedPages: 3, inProgressMs: [] },
      },
    ]);
    for (const [index, report] of reports.entries()) {
      expectDeeplyFrozen(report, `report ${String(index)}`);
      expect(JSON.parse(JSON.stringify(report))).toEqual(report);
    }
  });

  it('DEF-332: in parallel, does not count the wait for the commit in the work time of a page', async () => {
    const reports: RunProgressReport[] = [];
    let bFinished = (): void => undefined;
    const bDone = new Promise<void>((resolve) => {
      bFinished = resolve;
    });
    const advance = (ms: number): void => {
      harness.world.nowMs += ms;
    };
    const harness: Harness = createHarness({
      site: {
        [START_PATH]: { links: ['/a.html', '/b.html'] },
        '/a.html': {
          durationMs: 0,
          beforeReturn: async () => {
            await bDone;
            // b は確定を待つ（作業は終わっている）。
            await new Promise((resolve) => setImmediate(resolve));
            advance(30);
          },
        },
        '/b.html': {
          durationMs: 0,
          beforeReturn: async () => {
            advance(50);
            bFinished();
          },
        },
      },
      pageWorkParallelism: 2,
      onProgress: (report) => reports.push(report),
    });

    await harness.coordinator.run();

    const first = DEFAULT_AUDIT_DURATION_MS;
    expect(reports.map(({ pageWork }) => pageWork)).toEqual([
      { finishedWorkMs: first, finishedPages: 1, inProgressMs: [] },
      { finishedWorkMs: first + 80, finishedPages: 2, inProgressMs: [50] },
      { finishedWorkMs: first + 80 + 50, finishedPages: 3, inProgressMs: [] },
    ]);
  });

  it('L0: reports the URL of the page it starts, before auditing it, only to the page-start receiver', async () => {
    const started: RunProgressReport[] = [];
    const finished: RunProgressReport[] = [];
    const auditCallsAtStart: number[] = [];
    let harness: Harness | undefined;
    harness = createHarness({
      site: progressSite,
      onProgress: (report) => finished.push(report),
      onPageStarted: (report) => {
        started.push(report);
        auditCallsAtStart.push(harness?.world.auditCalls.length ?? -1);
      },
    });

    await harness.coordinator.run();

    // ページを始める前（監査を呼ぶ前）に、そのページの URL を渡す。
    expect(auditCallsAtStart).toEqual([0, 1, 2]);
    expect(started.map(({ currentPageUrl }) => currentPageUrl)).toEqual(harness.world.auditCalls.map(({ url }) => url));
    expect(started.map(({ pagesFinished }) => pagesFinished)).toEqual([0, 1, 2]);
    for (const report of started) {
      expect(Object.isFrozen(report)).toBe(true);
      expect(JSON.parse(JSON.stringify(report))).toEqual(report);
    }
    // ページを終えた後の進み具合（CLI の 1 行）は、今のまま（URL を持たない）。
    expect(finished).toHaveLength(3);
    expect(finished.every((report) => !('currentPageUrl' in report))).toBe(true);
  });

  it('L0: gives the Page Auditor the run time limit (maxRuntimeMs from the start of this execution), so that it applies inside a page', async () => {
    const harness = createHarness({ site: progressSite, config: { crawl: { maxRuntimeMs: 123_456 } } });
    const startedAtMs = harness.world.nowMs;

    await harness.coordinator.run();

    expect(harness.world.createdAuditors[0]?.runDeadlineAtMs).toBe(startedAtMs + 123_456);
  });

  it('takes the navigation count and the pacing wait from the pacer of the Run, and the elapsed time from the injected clock', async () => {
    const reports: RunProgressReport[] = [];
    const pacerAtReport: { readonly navigationCount: number; readonly pacingWaitMs: number }[] = [];
    const nowAtReport: number[] = [];
    let harness: Harness | undefined;
    harness = createHarness({
      site: progressSite,
      config: { crawl: { minNavigationIntervalMs: INTERVAL_MS } },
      paceNavigations: true,
      sleep: async (ms) => {
        if (harness !== undefined) {
          harness.world.nowMs += ms;
        }
      },
      onProgress: (report) => {
        reports.push(report);
        const pacer = harness?.world.createdAuditors[0]?.navigationPacer.snapshot();
        pacerAtReport.push({ navigationCount: pacer?.navigationCount ?? -1, pacingWaitMs: pacer?.totalWaitMs ?? -1 });
        nowAtReport.push(harness?.world.nowMs ?? -1);
      },
    });
    const startedAtMs = harness.world.nowMs;

    await harness.coordinator.run();

    // robots.txt と sitemap.xml の2回と、ページごとに Desktop と Mobile の2回。
    expect(reports.map(({ navigationCount }) => navigationCount)).toEqual([4, 6, 8]);
    expect(reports.map(({ navigationCount, pacingWaitMs }) => ({ navigationCount, pacingWaitMs }))).toEqual(pacerAtReport);
    // P03: robots.txt・sitemap.xml の後は待たないので、開始のページまでは待たない。/a.html は監査の時間（1 分）が間隔より長く、/b.html の前で待つ。
    expect(reports.map(({ pacingWaitMs }) => pacingWaitMs > 0)).toEqual([false, false, true]);
    expect(reports.map(({ elapsedMs }) => elapsedMs)).toEqual(nowAtReport.map((nowMs) => nowMs - startedAtMs));
  });

  it('does not call the receiver for pages that were not audited (limits) or when PREFLIGHT fails', async () => {
    const limited: RunProgressReport[] = [];
    await createHarness({ site: progressSite, config: { crawl: { maxPages: 2 } }, onProgress: (report) => limited.push(report) })
      .coordinator.run();
    expect(limited.map(({ pagesFinished, pagesDiscovered, maxPages }) => ({ pagesFinished, pagesDiscovered, maxPages }))).toEqual([
      { pagesFinished: 1, pagesDiscovered: 3, maxPages: 2 },
      { pagesFinished: 2, pagesDiscovered: 3, maxPages: 2 },
    ]);

    const failed: RunProgressReport[] = [];
    const result = await createHarness({ site: progressSite, preflightOk: false, onProgress: (report) => failed.push(report) })
      .coordinator.run();
    expect(result.run.runStatus).toBe('FAILED');
    expect(failed).toEqual([]);
  });

  it('keeps the Run going without a new reason when the receiver throws: the Run is the same as without a receiver', async () => {
    const withoutReceiver = await createHarness({ site: progressSite }).coordinator.run();
    let calls = 0;
    const harness = createHarness({
      site: progressSite,
      onProgress: () => {
        calls += 1;
        throw new Error('progress display failed');
      },
    });

    const result = await harness.coordinator.run();

    expect(calls).toBe(3);
    expect(harness.world.auditCalls).toHaveLength(3);
    expect(result).toEqual(withoutReceiver);
    expect(result.statusInput.unhandledFailures).toBe(0);
    await expectValidRun(result);
  });

  it('keeps the Run going when the receiver returns a rejected promise', async () => {
    const withoutReceiver = await createHarness({ site: progressSite }).coordinator.run();
    let calls = 0;
    const harness = createHarness({
      site: progressSite,
      onProgress: async () => {
        calls += 1;
        throw new Error('asynchronous progress display failed');
      },
    });

    const result = await harness.coordinator.run();

    expect(calls).toBe(3);
    expect(result).toEqual(withoutReceiver);
  });

  it('rejects a receiver that is not a function with TypeError', () => {
    expect(() => createHarness({ site: progressSite, onProgress: 'print' as unknown as RunCoordinatorDependencies['onProgress'] }))
      .toThrow(TypeError);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// R4a（中断した Run の再開の設計書 4.1、4.3、4.3.1）: 新しい Run の間の、再開のための保存（チェックポイント）の時期と中身と、
// 保存に失敗した場合の扱い。偽の保存のセッションで、Run Coordinator が頼んだ保存を記録する。
// ---------------------------------------------------------------------------------------------------------------

/** 偽の保存のセッションが受けた依頼の1件（`auditCalls` は、その時点で偽の Page Auditor が呼ばれた回数）。 */
type CheckpointCall =
  | {
    readonly kind: 'start';
    readonly runDirectory: string;
    readonly mode: string;
    readonly auditCalls: number;
    /** 依頼を受けた時点で、Run のディレクトリがあったか。 */
    readonly directoryExisted: boolean;
  }
  | { readonly kind: 'page'; readonly page: RunCheckpointPage; readonly auditCalls: number }
  | { readonly kind: 'state'; readonly state: RunCheckpoint; readonly auditCalls: number };

interface CheckpointRecorderOptions {
  /** 始める依頼の結果。省略すると `{ ok: true }`。 */
  readonly start?: () => Promise<RunCheckpointSessionStart>;
  /** この回数目（1から）のページの保存を、失敗させる。 */
  readonly failPageAt?: number;
  /** この回数目（1から）の状態の保存を、失敗させる。 */
  readonly failStateAt?: number;
}

const PAGE_CHECKPOINT_FAILURE_MESSAGE = 'page checkpoint write failed';
const STATE_CHECKPOINT_FAILURE_MESSAGE = 'state checkpoint write failed';

/** 偽の保存のセッション。受けた依頼を、受けた順に `calls` に記録する。`watch` で、記録に使うハーネスを結びつける。 */
function checkpointRecorder(options: CheckpointRecorderOptions = {}) {
  const calls: CheckpointCall[] = [];
  let world: FakeWorld | null = null;
  const auditCalls = (): number => world?.auditCalls.length ?? -1;
  let pageSaves = 0;
  let stateSaves = 0;
  const session = {
    start: vi.fn(async (runDirectory: string, startOptions: RunCheckpointSessionStartOptions): Promise<RunCheckpointSessionStart> => {
      calls.push({ kind: 'start', runDirectory, mode: startOptions.mode, auditCalls: auditCalls(), directoryExisted: existsSync(runDirectory) });
      return options.start === undefined ? { ok: true } : await options.start();
    }),
    savePage: vi.fn(async (page: RunCheckpointPage): Promise<void> => {
      pageSaves += 1;
      calls.push({ kind: 'page', page, auditCalls: auditCalls() });
      if (pageSaves === options.failPageAt) {
        throw new Error(PAGE_CHECKPOINT_FAILURE_MESSAGE);
      }
    }),
    saveState: vi.fn(async (state: RunCheckpoint): Promise<void> => {
      stateSaves += 1;
      calls.push({ kind: 'state', state, auditCalls: auditCalls() });
      if (stateSaves === options.failStateAt) {
        throw new Error(STATE_CHECKPOINT_FAILURE_MESSAGE);
      }
    }),
    // 最後の状態の書き出しと、やめることは、CLI が呼ぶ（Run Coordinator は呼ばない。設計書 4.3.1）。
    finish: vi.fn(async (): Promise<void> => undefined),
    abandon: vi.fn(async (): Promise<void> => undefined),
  };
  return {
    session,
    calls,
    watch: (harness: Harness): void => {
      world = harness.world;
    },
    states: (): RunCheckpoint[] => calls.flatMap((call) => (call.kind === 'state' ? [call.state] : [])),
    pages: (): RunCheckpointPage[] => calls.flatMap((call) => (call.kind === 'page' ? [call.page] : [])),
  };
}

/** 偽の保存のセッションを渡したハーネス。 */
function checkpointHarness(
  options: Omit<HarnessOptions, 'checkpointSession'>,
  recorderOptions: CheckpointRecorderOptions = {},
): { readonly harness: Harness; readonly recorder: ReturnType<typeof checkpointRecorder> } {
  const recorder = checkpointRecorder(recorderOptions);
  const harness = createHarness({ ...options, checkpointSession: recorder.session });
  recorder.watch(harness);
  return { harness, recorder };
}

/** 3つのページ（開始のページが、2つのページにリンクする）。 */
const CHECKPOINT_SITE: FakeSite = {
  [START_PATH]: { links: ['/a.html', '/b.html'] },
  '/a.html': {},
  '/b.html': {},
};

const CHECKPOINT_WRITE_FAILED_SKIP: IncompleteReason = { code: 'CHECKPOINT_WRITE_FAILED', detail: null };

const pageStates = (result: AuditRunResult) =>
  result.pages.map((page) => [pathOf(page.pageUrl), page.status, page.incompleteReasons] as const);

describe('RunCoordinator: checkpoints of a new Run (resumable run design 4.3, R4a)', () => {
  it('starts the session with NEW_RUN right after the run directory is created, before PREFLIGHT', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE });

    const result = await harness.coordinator.run();

    expect(recorder.session.start).toHaveBeenCalledOnce();
    expect(recorder.calls[0]).toEqual({
      kind: 'start',
      runDirectory: runArtifactDirectory(harness.outputDirectory, result.run.runId),
      mode: 'NEW_RUN',
      auditCalls: 0,
      directoryExisted: true,
    });
    expect(recorder.session.start.mock.invocationCallOrder[0]).toBeLessThan(harness.preflight.mock.invocationCallOrder[0] ?? 0);
  });

  it('saves the state once after robots.txt and sitemap.xml, and then the page and the state after every audited page', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE });

    const result = await harness.coordinator.run();

    expect(recorder.calls.map(({ kind, auditCalls }) => [kind, auditCalls])).toEqual([
      ['start', 0],
      ['state', 0],
      ['page', 1],
      ['state', 1],
      ['page', 2],
      ['state', 2],
      ['page', 3],
      ['state', 3],
    ]);
    expect(harness.metadata.mock.invocationCallOrder[0]).toBeLessThan(recorder.session.saveState.mock.invocationCallOrder[0] ?? 0);
    const pageIds = result.pages.map(({ pageId }) => pageId);
    expect(recorder.pages().map(({ pageId }) => pageId)).toEqual(pageIds);
    const states = recorder.states();
    expect(states.map(({ completedPageIds }) => completedPageIds)).toEqual([[], pageIds.slice(0, 1), pageIds.slice(0, 2), pageIds]);
    expect(states.map(({ progress }) => progress.pagesStarted)).toEqual([0, 1, 2, 3]);
    // 同じ状態の保存の中で、`markFinished` と `completedPageIds` が合い、Link から発見した URL が待ち行列にある。
    expect(states.map(({ frontier }) => frontier.entries.map(({ state }) => state))).toEqual([
      ['QUEUED'],
      ['AUDITED', 'QUEUED', 'QUEUED'],
      ['AUDITED', 'AUDITED', 'QUEUED'],
      ['AUDITED', 'AUDITED', 'AUDITED'],
    ]);
    // Run Coordinator は、最後の状態を書かず、セッションを終えもやめもしない（設計書 4.3.1）。
    expect(states.every(({ state }) => state === 'IN_PROGRESS')).toBe(true);
    expect(recorder.session.finish).not.toHaveBeenCalled();
    expect(recorder.session.abandon).not.toHaveBeenCalled();
  });

  it('saves values that match the checkpoint schemas and the R2 consistency checks', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE });
    await harness.coordinator.run();

    expect(recorder.calls.length).toBeGreaterThan(1);
    let following: RunCheckpoint | undefined;
    for (const call of [...recorder.calls].reverse()) {
      if (call.kind === 'state') {
        await expect(validateArtifact('checkpoint', JSON.parse(JSON.stringify(call.state)))).resolves.toEqual({ ok: true });
        expect(checkRunCheckpointConsistency(call.state)).toEqual({ ok: true });
        following = call.state;
      } else if (call.kind === 'page') {
        await expect(validateArtifact('checkpoint-page', JSON.parse(JSON.stringify(call.page)))).resolves.toEqual({ ok: true });
        // ページの保存は、その後の状態の保存に載る。
        expect(following === undefined ? null : checkRunCheckpointPageConsistency(call.page, following)).toEqual({ ok: true });
      }
    }
  });

  it('keeps the identity, the execution, the setting, the progress, robots.txt and sitemap.xml, and the load of the Run', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE });

    const result = await harness.coordinator.run();

    const states = recorder.states();
    expect(states).toHaveLength(4);
    const last = states.at(-1) as RunCheckpoint;
    const startedAt = STARTED_AT.toISOString();
    const metadataRecords = result.pages[0]?.evidence.filter(({ type }) => type === 'metadata');
    expect(metadataRecords).toHaveLength(2);
    for (const state of states) {
      expect(state).toMatchObject({
        schemaVersion: RUN_CHECKPOINT_SCHEMA_VERSION,
        state: 'IN_PROGRESS',
        runId: result.run.runId,
        toolVersion: '0.1.0-test',
        startedAt,
        executions: [{ startedAt, finishedAt: null, endReason: null, environment: ENVIRONMENT }],
        siteMetadata: { records: metadataRecords },
      });
      expect(state.effectiveConfig).toEqual(harness.config);
    }
    expect(last.progress).toEqual({
      reasons: [],
      retries: [],
      safetyViolationDetected: false,
      stoppedBySafetyViolation: false,
      unhandledFailures: 0,
      guardEnabled: true,
      preflightFailed: false,
      pagesStarted: 3,
    });
    // 採番器は、保存の時点の次の連番（Evidence は、出力のすべての Evidence の次）。
    const evidenceCount = result.pages.reduce((count, page) => count + page.evidence.length, 0);
    expect(last.allocator).toEqual({ nextPageSequence: 4, nextEvidenceSequence: evidenceCount + 1, nextFindingSequence: 1 });
    expect(last.load).toEqual({
      pacer: { navigationCount: result.run.load.navigationCount, totalWaitMs: result.run.load.pacingWaitMs, lastNavigationStartedAtMs: null },
      meter: result.run.load.requests,
    });
  });

  // DEF-200（前の auth-jobs-fork の場面。RB-6）: ログインし直して始めた実行は、保存の実行の記録に印と回数を持つ（ワーカーが渡すことは
  // `audit-worker-session-automated-login.test.ts`）。
  it('marks the execution started after signing in again, with the count, in the saved state', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE, automaticRelogin: { count: 2 } });

    await harness.coordinator.run();

    expect(recorder.states().map(({ executions }) => executions.map(({ automaticRelogin }) => automaticRelogin))).toEqual([
      [{ count: 2 }], [{ count: 2 }], [{ count: 2 }], [{ count: 2 }],
    ]);
  });

  it('puts the Ledgers outside the pages in the state, and the Ledgers made in each page (with its retry) in its page checkpoint', async () => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { attempts: [{ outcome: 'TIMEOUT' }] },
      '/b.html': { blockedPosts: 2 },
    };
    const { harness, recorder } = checkpointHarness({ site });

    await harness.coordinator.run();

    // ページの外: PREFLIGHT の1つ、環境の事実の2つ（Desktop と Mobile）、robots.txt と sitemap.xml の取得の1つ。
    expect(recorder.states().map(({ safetyLedgerSnapshots }) => safetyLedgerSnapshots.length)).toEqual([4, 4, 4, 4]);
    // ページの中: 1回の試行で、Desktop と Mobile の2つ。/a.html は再試行したので、2回の試行の4つ。
    const pages = recorder.pages();
    expect(pages.map(({ safetyLedgerSnapshots }) => safetyLedgerSnapshots.length)).toEqual([2, 4, 2]);
    expect(pages[2]?.safetyLedgerSnapshots.map(({ blockedRequests }) => blockedRequests.length)).toEqual([2, 0]);
    // 再試行したページは、最終の試行の結果と、再試行の前の試行の Evidence を持つ。
    const [, firstAttempt, finalAttempt] = harness.world.auditOutcomes;
    expect(pages[1]).toEqual({
      schemaVersion: RUN_CHECKPOINT_PAGE_SCHEMA_VERSION,
      pageId: finalAttempt?.result.pageId,
      url: finalAttempt?.result.pageUrl,
      // SWAP-3（意図して足した期待）: 結果を作った実行の番号。
      result: { ...finalAttempt?.result, executionIndex: 0 },
      retryEvidence: firstAttempt?.result.evidence,
      safetyLedgerSnapshots: expect.any(Array),
    });
    expect(recorder.states()[2]?.progress.retries).toHaveLength(1);
  });

  it('puts the time of the injected clock when each state value is made into savedAt (R4b1, resumable run design 4.1)', async () => {
    const MINUTE_MS = 60_000;
    let world: FakeWorld | undefined;
    // 時計は、それまでに監査を始めたページの数だけ、1分ずつ進む（実行の開始の時刻のままでは、保存の時刻にならない）。
    const clock = (): Date => new Date(STARTED_AT.getTime() + (world?.auditCalls.length ?? 0) * MINUTE_MS);
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE, clock });
    world = harness.world;

    await harness.coordinator.run();

    const states = recorder.states();
    expect(states.map(({ savedAt }) => savedAt)).toEqual(
      [0, 1, 2, 3].map((pages) => new Date(STARTED_AT.getTime() + pages * MINUTE_MS).toISOString()),
    );
    expect(states.every(({ executions }) => executions[0].startedAt === STARTED_AT.toISOString())).toBe(true);
  });

  it('returns the same Run as without a session when every save succeeds', async () => {
    const withoutSession = await createHarness({ site: CHECKPOINT_SITE }).coordinator.run();
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE });

    const result = await harness.coordinator.run();

    expect(recorder.calls).toHaveLength(8);
    expect(result).toEqual(withoutSession);
  });

  it('saves the state with no metadata and the violation flags when a violation stopped the metadata collection', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE, environmentViolations: 1 });

    const result = await harness.coordinator.run();

    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state']);
    const [state] = recorder.states();
    expect(state?.siteMetadata).toBeNull();
    expect(state?.progress).toMatchObject({ safetyViolationDetected: true, stoppedBySafetyViolation: true });
    expect(state === undefined ? null : decideRunResumption(state)).toBe('FINALIZE_ONLY');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Q14（監査 C-04）: 測りの記録（DTIME）が入のとき、ページの作業（`PAGE_WORK`）の行に event loop の遅れ（サンプル数・p50・p99・最大）を足し、
// checkpoint の保存（`CHECKPOINT_SAVE`。`part` は `STATE`・`PAGE`）とページの確定（`PAGE_COMMIT`）を測る。切のときはファイルを書かない。
// 入でも、Run の結果と保存の依頼は切と同じ（読み取り・記録だけ）。
// ---------------------------------------------------------------------------------------------------------------

/** 測りの記録の 1 行（テストが読む項目だけ）。 */
interface TimingRow {
  readonly point: string;
  readonly pageId?: string;
  readonly part?: string;
  readonly ms?: number;
  readonly lane?: number;
  readonly counts?: Readonly<Record<string, number>>;
}

const timingRowsOf = async (harness: Harness, result: AuditRunResult): Promise<TimingRow[]> => {
  const text = await readFile(join(runArtifactDirectory(harness.outputDirectory, result.run.runId), DEBUG_TIMING_FILE_NAME), 'utf8');
  return text.trim().split('\n').map((line) => JSON.parse(line) as TimingRow);
};

const LOOP_DELAY_VALUE_KEYS = ['loopDelayP50Ms', 'loopDelayP99Ms', 'loopDelayMaxMs'] as const;

describe('RunCoordinator: the event loop delay and the checkpoint timing in the debug timing (Q14)', () => {
  it('adds the event loop delay of the work to every PAGE_WORK row when the debug timing is on', async () => {
    const { harness } = checkpointHarness({ site: CHECKPOINT_SITE, debugTiming: true });

    const result = await harness.coordinator.run();

    const pageWorks = (await timingRowsOf(harness, result)).filter(({ point }) => point === 'PAGE_WORK');
    expect(pageWorks.map(({ pageId }) => pageId)).toEqual(result.pages.map(({ pageId }) => pageId));
    for (const { counts } of pageWorks) {
      const samples = counts?.['loopDelaySamples'];
      expect(Number.isSafeInteger(samples) && (samples ?? -1) >= 0, `samples ${String(samples)}`).toBe(true);
      const values = LOOP_DELAY_VALUE_KEYS.map((key) => counts?.[key]);
      if (samples === 0) {
        // サンプルがなければ、作った値（0 など）を書かない。
        expect(values).toEqual([undefined, undefined, undefined]);
      } else {
        const [p50 = Number.NaN, p99 = Number.NaN, max = Number.NaN] = values;
        expect(values.every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0), String(values)).toBe(true);
        expect(p50 <= p99 && p99 <= max, String(values)).toBe(true);
      }
    }
  });

  it('measures every state save and page save of the checkpoint, and every commit of a page work, when the debug timing is on', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE, debugTiming: true });

    const result = await harness.coordinator.run();

    const rows = await timingRowsOf(harness, result);
    const saves = rows.filter(({ point }) => point === 'CHECKPOINT_SAVE');
    expect(saves.filter(({ part }) => part === 'STATE')).toHaveLength(recorder.states().length);
    expect(saves.filter(({ part }) => part === 'PAGE').map(({ pageId }) => pageId)).toEqual(recorder.pages().map(({ pageId }) => pageId));
    expect(saves.every(({ part }) => part === 'STATE' || part === 'PAGE')).toBe(true);
    const commits = rows.filter(({ point }) => point === 'PAGE_COMMIT');
    expect(commits.map(({ pageId, counts }) => [pageId, counts?.['pass']])).toEqual(result.pages.map(({ pageId }) => [pageId, 1]));
    expect([...saves, ...commits].every(({ ms }) => typeof ms === 'number' && ms >= 0)).toBe(true);
    expect(commits.every(({ lane }) => Number.isSafeInteger(lane))).toBe(true);
  });

  it('keeps the result and the checkpoint requests of a Run whose page checkpoint fails, and still writes the failed save', async () => {
    const off = checkpointHarness({ site: CHECKPOINT_SITE }, { failPageAt: 1 });
    const offResult = await off.harness.coordinator.run();
    const on = checkpointHarness({ site: CHECKPOINT_SITE, debugTiming: true }, { failPageAt: 1 });
    const onResult = await on.harness.coordinator.run();

    expect(pageStates(onResult)).toEqual(pageStates(offResult));
    expect(onResult.run.incompleteReasons).toEqual(offResult.run.incompleteReasons);
    expect(onResult.run.runStatus).toBe(offResult.run.runStatus);
    expect(on.recorder.calls.map(({ kind, auditCalls }) => [kind, auditCalls])).toEqual(off.recorder.calls.map(({ kind, auditCalls }) => [kind, auditCalls]));
    const saves = (await timingRowsOf(on.harness, onResult)).filter(({ point }) => point === 'CHECKPOINT_SAVE');
    expect(saves.map(({ part, pageId }) => [part, pageId])).toEqual([
      ['STATE', undefined],
      ['PAGE', on.recorder.pages()[0]?.pageId],
    ]);
  });

  it('Q45: measures the finish stages of the Run in their order when the debug timing is on', async () => {
    const { harness } = checkpointHarness({ site: CHECKPOINT_SITE, debugTiming: true });

    const result = await harness.coordinator.run();

    const finish = (await timingRowsOf(harness, result)).filter(({ point }) => point === 'RUN_FINISH');
    expect(finish.map(({ part }) => part)).toEqual(['PAGE_WORKS', 'TAB_STAGE_CLOSE', 'CRAWL_END_CONTENT', 'BROWSER_CLOSE', 'FINALIZE']);
    expect(finish.every(({ ms }) => typeof ms === 'number' && ms >= 0)).toBe(true);
  });

  it('writes no debug timing file when the debug timing is off', async () => {
    const { harness } = checkpointHarness({ site: CHECKPOINT_SITE });

    const result = await harness.coordinator.run();

    expect(await readdir(runArtifactDirectory(harness.outputDirectory, result.run.runId))).not.toContain(DEBUG_TIMING_FILE_NAME);
  });
});

describe('RunCoordinator: a checkpoint that cannot be written (resumable run design 4.3, R4a)', () => {
  it('starts no new page after a page checkpoint fails, skips the rest with CHECKPOINT_WRITE_FAILED, and is PARTIAL', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE }, { failPageAt: 1 });

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toHaveLength(1);
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state', 'page']);
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'SKIPPED', [CHECKPOINT_WRITE_FAILED_SKIP]],
      ['/b.html', 'SKIPPED', [CHECKPOINT_WRITE_FAILED_SKIP]],
    ]);
    expect(result.run.incompleteReasons).toEqual([{ code: 'CHECKPOINT_WRITE_FAILED', detail: PAGE_CHECKPOINT_FAILURE_MESSAGE }]);
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(deriveRunStatus(result.statusInput)).toBe('PARTIAL');
    expect(result.run.crawlLimits).toEqual({ maxPagesReached: false, maxDepthReached: false, maxRuntimeReached: false });
    expect(recorder.session.finish).not.toHaveBeenCalled();
    expect(recorder.session.abandon).not.toHaveBeenCalled();
    await expectValidRun(result);
  });

  it('starts no page when the state after robots.txt and sitemap.xml cannot be saved', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE }, { failStateAt: 1 });

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toEqual([]);
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state']);
    expect(pageStates(result)).toEqual([[START_PATH, 'SKIPPED', [CHECKPOINT_WRITE_FAILED_SKIP]]]);
    expect(result.run.incompleteReasons).toEqual([{ code: 'CHECKPOINT_WRITE_FAILED', detail: STATE_CHECKPOINT_FAILURE_MESSAGE }]);
    expect(result.run.runStatus).toBe('PARTIAL');
    await expectValidRun(result);
  });

  it('starts no new page when the state after a page cannot be saved', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE }, { failStateAt: 2 });

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toHaveLength(1);
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state', 'page', 'state']);
    expect(pageStates(result).map(([path, status]) => [path, status])).toEqual([
      [START_PATH, 'AUDITED'],
      ['/a.html', 'SKIPPED'],
      ['/b.html', 'SKIPPED'],
    ]);
    expect(codesOf(result.run.incompleteReasons)).toEqual(['CHECKPOINT_WRITE_FAILED']);
    expect(result.run.runStatus).toBe('PARTIAL');
  });

  it('adds the Run reason and is PARTIAL even when no URL is left after the failed save', async () => {
    const { harness } = checkpointHarness({ site: { [START_PATH]: {} } }, { failPageAt: 1 });

    const result = await harness.coordinator.run();

    expect(pageStates(result)).toEqual([[START_PATH, 'AUDITED', []]]);
    expect(codesOf(result.run.incompleteReasons)).toEqual(['CHECKPOINT_WRITE_FAILED']);
    expect(result.run.runStatus).toBe('PARTIAL');
  });

  it('checks a violation before the failed save, and the failed save before the page limit', async () => {
    const violation = await checkpointHarness(
      { site: { ...CHECKPOINT_SITE, [START_PATH]: { links: ['/a.html', '/b.html'], violations: 1 } } },
      { failPageAt: 1 },
    ).harness.coordinator.run();
    expect(pageStates(violation).slice(1).map(([, , reasons]) => codesOf(reasons))).toEqual([
      ['SAFETY_VIOLATION_ABORT'],
      ['SAFETY_VIOLATION_ABORT'],
    ]);
    expect(codesOf(violation.run.incompleteReasons)).toEqual(['SAFETY_VIOLATION_ABORT', 'CHECKPOINT_WRITE_FAILED']);
    expect(violation.run.runStatus).toBe('ABORTED_BY_SAFETY');

    const limited = await checkpointHarness({ site: CHECKPOINT_SITE, config: { crawl: { maxPages: 1 } } }, { failPageAt: 1 })
      .harness.coordinator.run();
    expect(pageStates(limited).slice(1).map(([, , reasons]) => reasons)).toEqual([
      [CHECKPOINT_WRITE_FAILED_SKIP],
      [CHECKPOINT_WRITE_FAILED_SKIP],
    ]);
    expect(limited.run.crawlLimits.maxPagesReached).toBe(false);
    expect(codesOf(limited.run.incompleteReasons)).toEqual(['CHECKPOINT_WRITE_FAILED']);
  });

  it('finishes FAILED without PREFLIGHT, the browser, or the site when the session cannot start (the output lock could not be made)', async () => {
    const start = async (): Promise<RunCheckpointSessionStart> => Promise.reject(new Error('lock write failed'));
    const detail = 'lock write failed';
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE }, { start });

    const result = await harness.coordinator.run();

    expect(harness.preflight).not.toHaveBeenCalled();
    expect(harness.launchBrowser).not.toHaveBeenCalled();
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(harness.world.createdAuditors).toEqual([]);
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start']);
    // Run のディレクトリを作れなかった場合と同じく、Run Status の入力 `preflightFailed` で `FAILED` になる（ARCH05）。
    expect(result.run.runStatus).toBe('FAILED');
    expect(result.statusInput.preflightFailed).toBe(true);
    expect(deriveRunStatus(result.statusInput)).toBe('FAILED');
    expect(result.run.incompleteReasons).toEqual([{ code: 'CHECKPOINT_WRITE_FAILED', detail }]);
    expect(result.run.safety.guardEnabled).toBe(false);
    expect(result.pages).toEqual([]);
    expect(harness.environment).toHaveBeenCalledWith(expect.objectContaining({ browser: null, factory: null }));
    await expectValidRun(result);
  });

  it('rejects a session that does not have the start, savePage and saveState functions with TypeError', () => {
    for (const session of ['session', { start: async () => ({ ok: true }) }, { ...checkpointRecorder().session, saveState: undefined }]) {
      expect(() => createHarness({
        site: CHECKPOINT_SITE,
        checkpointSession: session as unknown as RunCoordinatorDependencies['checkpointSession'],
      })).toThrow(TypeError);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// R4a2b（中断した Run の再開の設計書 3.1、3.2、4.1、4.4、4.9）: 保存からの再開。偽の保存のセッションで記録した新しい Run の保存
// （状態の保存と、ページの保存）を再開の入力（`resumeFrom`）にして、新しい Run Coordinator（新しいプロセスを模す）で続きを監査する。
// 記録した Run は、すべての保存に成功した、中断しなかった Run でもある（保存のない Run と同じ結果になる。R4a）。偽の Page Auditor、
// 偽の PREFLIGHT、偽の環境の事実は、同じ入力に同じ結果を返し、時計も同じなので、再開した Run の結果は、中断しなかった Run と全く同じになる。
// ---------------------------------------------------------------------------------------------------------------

/**
 * Run の結果から、実行の記録（`run.executions`）を除いたもの（R4b2。中断した Run の再開の設計書 4.8）。再開した Run は、前の回の実行の
 * 記録も持つので、中断しなかった Run と比べるときは、実行の記録を除いて比べる（実行の記録は、R4b2 のテストで別に確かめる）。
 * SWAP-3: ページの、結果を作った実行の番号も同じ理由で除く（番号は SWAP-3 のテストで確かめる）。
 */
function withoutExecutions(result: AuditRunResult): unknown {
  const { executions: _executions, ...run } = result.run;
  return { ...result, run, pages: result.pages.map(({ executionIndex: _executionIndex, ...page }) => page) };
}

/**
 * `withoutExecutions` から、さらに `run.load` を除いたもの（`doc/spec/resume.md` の 42・43 行目: 再開した Run は中断しなかった場合と同じ。ただし負荷の記録は
 * 実際の要求の累計なので、止める前に送った要求の分だけ違ってよい）。
 */
function withoutExecutionsAndLoad(result: AuditRunResult): unknown {
  const { executions: _executions, load: _load, ...run } = result.run;
  return { ...result, run, pages: result.pages.map(({ executionIndex: _executionIndex, ...page }) => page) };
}

/** 開始のページ（Run の結果の最初のページ）の、robots.txt と sitemap.xml の記録の Evidence ID（この順）。 */
const metadataEvidenceIdsOf = (result: AuditRunResult): string[] =>
  (result.pages[0]?.evidence ?? []).flatMap((record) => (record.type === 'metadata' ? [record.evidenceId] : []));

/** 偽の保存のセッションが、再開の始め方（`RESUME`）に返す結果（始められた。後始末で消したものはない）。 */
const RESUME_STARTED = async (): Promise<RunCheckpointSessionStart> => ({ ok: true, removedPaths: [] });

const SAFETY_VIOLATION_ABORT_SKIP: IncompleteReason = { code: 'SAFETY_VIOLATION_ABORT', detail: null };

/** 偽の保存のセッションを渡した新しい Run を行い、その結果と、記録した保存を返す（再開の入力の元で、中断しなかった Run でもある）。 */
async function recordedRun(options: Omit<HarnessOptions, 'checkpointSession' | 'resumeFrom'>) {
  const { harness, recorder } = checkpointHarness(options);
  const result = await harness.coordinator.run();
  return { harness, recorder, result };
}

type RecordedRun = Awaited<ReturnType<typeof recordedRun>>;

/** 記録した Run の、終わったページがちょうど `completed` の最初の状態の保存。 */
function savedStateAfter(recorded: RecordedRun, completed: number): RunCheckpoint {
  const state = recorded.recorder.states().find(({ completedPageIds }) => completedPageIds.length === completed);
  if (state === undefined) {
    throw new Error(`no checkpoint state after ${String(completed)} page(s)`);
  }
  return state;
}

/**
 * 記録した Run の、`completed` ページを終えた時点の保存から、再開の入力を作る（その時点でプロセスが終わったことを模す）。ページの保存は、
 * その状態の保存に載ったもの（終わった順）。`changes` を渡すと、状態の保存のその項目を置き換える（`createRunCheckpoint` で作り直す）。
 */
function resumeInputAfter(
  recorded: RecordedRun,
  completed: number,
  changes: Partial<RunCheckpointInput> = {},
): RunCoordinatorResumeInput {
  const { schemaVersion: _schemaVersion, ...input } = savedStateAfter(recorded, completed);
  return resumeInputFrom(recorded, createRunCheckpoint({ ...input, ...changes }));
}

/**
 * 記録した Run の Run のディレクトリと、状態の保存 `checkpoint` から、再開の入力を作る。ページの保存は、`checkpoint` に載ったもの（終わった順）を、
 * 記録した Run のページの保存から取る（R4b2 では、最後の状態の保存 `checkpointConclusion()` の値を渡す）。
 */
function resumeInputFrom(recorded: RecordedRun, checkpoint: RunCheckpoint): RunCoordinatorResumeInput {
  const pages = recorded.recorder.pages();
  return {
    runDirectory: runArtifactDirectory(recorded.harness.outputDirectory, recorded.result.run.runId),
    checkpoint,
    pages: checkpoint.completedPageIds.map((pageId) => {
      const page = pages.find((saved) => saved.pageId === pageId);
      if (page === undefined) {
        throw new Error(`no page checkpoint of ${pageId}`);
      }
      return page;
    }),
  };
}

/** 再開の入力と、偽の保存のセッション（始め方の結果は `start`。既定は、始められる）を渡したハーネス。 */
function resumedHarness(
  options: Omit<HarnessOptions, 'checkpointSession' | 'resumeFrom'>,
  resumeFrom: RunCoordinatorResumeInput,
  start: () => Promise<RunCheckpointSessionStart> = RESUME_STARTED,
): ReturnType<typeof checkpointHarness> {
  return checkpointHarness({ ...options, resumeFrom }, { start });
}

describe('RunCoordinator: resuming a Run from its checkpoint (resumable run design 3.1, 3.2, 4.1, R4a2b)', () => {
  it('audits only the rest with the same IDs, does not collect robots.txt and sitemap.xml again, and returns the same Run as without the interruption', async () => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'], finding: true },
      '/a.html': { links: ['/c.html'], finding: true },
      '/b.html': { blockedPosts: 1, finding: true },
      '/c.html': {},
    };
    const options = { site, sitemapUrls: [START_PATH, '/a.html', '/orphan.html'] };
    const uninterrupted = await recordedRun(options);
    const resumeFrom = resumeInputAfter(uninterrupted, 2);
    const { harness, recorder } = resumedHarness(options, resumeFrom);

    const result = await harness.coordinator.run();

    // 終わったページ（開始のページと /a.html）は監査し直さず、残りのページを、中断しなかった Run と同じページの ID で監査する。
    const audited = (calls: readonly AuditCall[]): (string | PageId)[][] => calls.map(({ url, pageId }) => [pathOf(url), pageId]);
    expect(audited(harness.world.auditCalls)).toEqual(audited(uninterrupted.harness.world.auditCalls.slice(2)));
    // robots.txt と sitemap.xml は取得し直さない。sitemap は、保存の Evidence から作り直す（sitemap の Finding も同じになる）。
    expect(harness.metadata).not.toHaveBeenCalled();
    const [, sitemapRecord] = uninterrupted.result.pages[0]?.evidence.filter(({ type }) => type === 'metadata') ?? [];
    expect(sitemapRecord).toBeDefined();
    expect(uninterrupted.result.findings.filter(({ evidenceRefs }) =>
      sitemapRecord !== undefined && evidenceRefs.includes(sitemapRecord.evidenceId)).length).toBeGreaterThan(0);
    // ページ、Evidence、Finding の ID、Run Status、Safety の集計（再開の前のページの遮断を含む）、Run Status の入力が、中断しなかった
    // Run と同じ（時計も同じなので、時刻も同じになる）。
    expect(result.run.safety.blockedActions.requests).toBe(1);
    expect(withoutExecutions(result)).toEqual(withoutExecutions(uninterrupted.result));
    await expectValidRun(result);
    // 保存のセッションは、前の回の Run のディレクトリで、再開の始め方（終わったページの ID）で始める。PREFLIGHT の前である。
    expect(recorder.calls[0]).toEqual({ kind: 'start', runDirectory: resumeFrom.runDirectory, mode: 'RESUME', auditCalls: 0, directoryExisted: true });
    expect(recorder.session.start).toHaveBeenCalledWith(resumeFrom.runDirectory, {
      mode: 'RESUME',
      completedPageIds: resumeFrom.checkpoint.completedPageIds,
      // Q41: 保存の巡回の記録と、その journal の位置（この保存は journal を持たない）も渡す（次の保存が、変わった分だけを足すため）。
      frontier: resumeFrom.checkpoint.frontier,
      frontierJournal: null,
    });
    expect(recorder.session.start.mock.invocationCallOrder[0]).toBeLessThan(harness.preflight.mock.invocationCallOrder[0] ?? 0);
    // Run のディレクトリは作らない（前の回のものを使う）。PREFLIGHT は、そのディレクトリで行う。
    expect(existsSync(harness.outputDirectory)).toBe(false);
    expect(harness.preflight).toHaveBeenCalledWith(expect.objectContaining({ outputDirectory: resumeFrom.runDirectory }));
  });

  // SWAP-3（設計書 `2026-11-30-beaksight-live-version-swap-design.md` 3 章）: 2 回の実行で読んだ画面が、それぞれの版に結び付く（直列と並列）。
  it.each([1, 2])('SWAP-3: ties each page to the execution (and its build) that read it, and leaves a skipped page without it (%i lane)', async (pageWorkParallelism) => {
    const [earlierBuild, laterBuild] = ['a'.repeat(64), 'b'.repeat(64)] as const;
    const options = { site: CHECKPOINT_SITE, config: { crawl: { maxPages: 2 } }, pageWorkParallelism };
    const uninterrupted = await recordedRun({ ...options, buildId: earlierBuild });
    const resumeFrom = resumeInputAfter(uninterrupted, 1);
    const { harness, recorder } = resumedHarness({ ...options, buildId: laterBuild }, resumeFrom);

    const result = await harness.coordinator.run();

    expect(uninterrupted.result.run.executions.map(({ buildId }) => buildId)).toEqual([earlierBuild]);
    expect(resumeFrom.checkpoint.executions.map(({ buildId }) => buildId)).toEqual([earlierBuild]);
    expect(recorder.states().at(-1)?.executions.map(({ buildId }) => buildId)).toEqual([earlierBuild, laterBuild]);
    expect(result.run.executions.map(({ buildId }) => buildId)).toEqual([earlierBuild, laterBuild]);
    expect(result.pages.map(({ status, executionIndex }) => [status, executionIndex])).toEqual([['AUDITED', 0], ['AUDITED', 1], ['SKIPPED', undefined]]);
    expect(recorder.pages().map(({ result: saved }) => saved.executionIndex)).toEqual([1]);
    expect(harness.coordinator.checkpointConclusion()).toMatchObject({ checkpoint: { executions: [{ buildId: earlierBuild }, { buildId: laterBuild }] } });
    await expectValidRun(result);
  });

  it('SWAP-3: resumes a checkpoint of an earlier writer (no build, no execution index) and leaves its pages without the index', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    expect('buildId' in uninterrupted.result.run.executions[0]).toBe(false);
    const resumeFrom = resumeInputAfter(uninterrupted, 1);
    const pages = (resumeFrom.pages as readonly RunCheckpointPage[]).map(({ result: { executionIndex: _executionIndex, ...result }, ...page }) => ({ ...page, result }));
    const { harness } = resumedHarness({ site: CHECKPOINT_SITE, buildId: 'b'.repeat(64) }, { ...resumeFrom, pages });

    const result = await harness.coordinator.run();

    expect(result.run.executions.map(({ buildId }) => buildId)).toEqual([undefined, 'b'.repeat(64)]);
    expect(result.pages.map(({ executionIndex }) => executionIndex)).toEqual([undefined, 1, 1]);
  });

  // EV-5 の読み直し: 採った読み直しは新しい実行の番号、捨てた読み直しは前の結果の番号のまま。
  it.each([
    { name: 'taken', attempts: () => [], expected: 1 },
    { name: 'dropped', attempts: () => [UNAVAILABLE_ATTEMPT], expected: 0 },
  ] as readonly { readonly name: string; readonly attempts: () => readonly AttemptSpec[]; readonly expected: number }[])('SWAP-3: follows a page read again after the time limit: $name', async ({ attempts, expected }) => {
    const recorded = await recordedRun({ site: CHECKPOINT_SITE });
    const saved = savedStateAfter(recorded, 2);
    const resumeFrom = resumeInputAfter(recorded, 2, {
      executions: [{ ...saved.executions[0], finishedAt: saved.savedAt, endReason: 'STOPPED_BY_RUNTIME_LIMIT' }],
    });
    const cut = { code: 'MAX_RUNTIME_REACHED', detail: null } as const;
    const pages = (resumeFrom.pages as readonly RunCheckpointPage[]).map((page) => (pathOf(page.url) === '/a.html'
      ? { ...page, result: { ...page.result, incompleteReasons: [...page.result.incompleteReasons, cut] } }
      : page));
    const { harness } = resumedHarness({ site: { ...CHECKPOINT_SITE, '/a.html': { attempts: attempts() } }, sleep: async () => undefined }, { ...resumeFrom, pages });

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toContain('/a.html');
    expect(result.pages.map(({ executionIndex }) => executionIndex).slice(0, 2)).toEqual([0, expected]);
  });

  it('keeps saving from the saved progress: the earlier pages, the Ledgers outside the pages, the executions and the start of the Run stay', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    const resumeFrom = resumeInputAfter(uninterrupted, 1);
    const saved = resumeFrom.checkpoint;
    const { harness, recorder } = resumedHarness({ site: CHECKPOINT_SITE }, resumeFrom);

    await harness.coordinator.run();

    const pageIds = uninterrupted.result.pages.map(({ pageId }) => pageId);
    // 再開の後も、robots.txt と sitemap.xml の段階の後に状態の保存を1回行い、各ページの後にページと状態を保存する。
    expect(recorder.calls.map(({ kind, auditCalls }) => [kind, auditCalls])).toEqual([
      ['start', 0],
      ['state', 0],
      ['page', 1],
      ['state', 1],
      ['page', 2],
      ['state', 2],
    ]);
    // ページの保存は、この実行で終えたページだけ。終わったページの ID は、前の回の分に続ける（消えない）。
    expect(recorder.pages().map(({ pageId }) => pageId)).toEqual(pageIds.slice(1));
    const states = recorder.states();
    expect(states.map(({ completedPageIds }) => completedPageIds)).toEqual([pageIds.slice(0, 1), pageIds.slice(0, 2), pageIds]);
    expect(states.map(({ progress }) => progress.pagesStarted)).toEqual([1, 2, 3]);
    for (const state of states) {
      // Run の ID、版、最初の実行の開始の時刻は、保存のまま。実行の記録は、保存のもの（前の回の途中で終わった実行は、R4b1 で
      // `INTERRUPTED_ABNORMALLY` に閉じる。設計書 4.8）に、この実行の分を1件加える。
      expect(state).toMatchObject({ state: 'IN_PROGRESS', runId: saved.runId, toolVersion: saved.toolVersion, startedAt: saved.startedAt });
      expect(state.executions).toEqual([
        ...saved.executions.map((execution) => ({ ...execution, finishedAt: saved.savedAt, endReason: 'INTERRUPTED_ABNORMALLY' })),
        { startedAt: STARTED_AT.toISOString(), finishedAt: null, endReason: null, environment: ENVIRONMENT },
      ]);
      // ページの外の Ledger: 前の回の4つ（PREFLIGHT、環境の事実の2つ、robots.txt と sitemap.xml）に続けて、この実行の3つ（PREFLIGHT、
      // 環境の事実の2つ）。
      expect(state.safetyLedgerSnapshots.slice(0, saved.safetyLedgerSnapshots.length)).toEqual(saved.safetyLedgerSnapshots);
      expect(state.safetyLedgerSnapshots).toHaveLength(saved.safetyLedgerSnapshots.length + 3);
      expect(state.siteMetadata).toEqual(saved.siteMetadata);
      await expect(validateArtifact('checkpoint', JSON.parse(JSON.stringify(state)))).resolves.toEqual({ ok: true });
      expect(checkRunCheckpointConsistency(state)).toEqual({ ok: true });
    }
    // 最後の状態の保存の巡回の記録、採番器、進み具合は、中断しなかった Run の最後のものと同じ。
    const last = states.at(-1);
    const uninterruptedLast = uninterrupted.recorder.states().at(-1);
    expect(last?.frontier).toEqual(uninterruptedLast?.frontier);
    expect(last?.allocator).toEqual(uninterruptedLast?.allocator);
    expect(last?.progress).toEqual(uninterruptedLast?.progress);
  });

  it('uses the Run ID, the start and the environment of the first execution, and counts the runtime limit from the start of this execution', async () => {
    const options = {
      site: { ...CHECKPOINT_SITE, [START_PATH]: { links: ['/a.html', '/b.html'], durationMs: 1_000 }, '/a.html': { durationMs: 1_000 } },
      config: { crawl: { maxRuntimeMs: 1_500 } },
    };
    const uninterrupted = await recordedRun(options);
    // 中断しなかった Run は、/b.html の前に実行時間の上限に達する。
    expect(pageStates(uninterrupted.result).map(([path, status]) => [path, status])).toEqual([
      [START_PATH, 'AUDITED'],
      ['/a.html', 'AUDITED'],
      ['/b.html', 'SKIPPED'],
    ]);
    const firstStartedAt = '2026-09-20T00:00:00.000Z';
    const firstEnvironment: RunEnvironment = { ...ENVIRONMENT, nodeVersion: 'v24.0.0-first' };
    const saved = savedStateAfter(uninterrupted, 1);
    const resumeFrom = resumeInputAfter(uninterrupted, 1, {
      runId: createRunIdFromTime(new Date(firstStartedAt)),
      startedAt: firstStartedAt,
      executions: [{ ...saved.executions[0], startedAt: firstStartedAt, environment: firstEnvironment }],
    });
    const { harness } = resumedHarness(options, resumeFrom);

    const result = await harness.coordinator.run();

    expect(result.run.runId).toBe(resumeFrom.checkpoint.runId);
    expect(result.run.startedAt).toBe(firstStartedAt);
    expect(result.run.finishedAt).toBe(STARTED_AT.toISOString());
    // `run.json` の環境は、最初の実行のもの（設計書 4.8）。
    expect(result.run.environment).toEqual(firstEnvironment);
    // この実行の開始から数えるので、/a.html と /b.html を監査できる。
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/a.html', '/b.html']);
    expect(result.run.runStatus).toBe('COMPLETE');
  });

  it('restores the Run reasons, the page limit and the failure count from the saved progress', async () => {
    const options = { site: CHECKPOINT_SITE, metadataContextCloseFails: true, config: { crawl: { maxPages: 2 } } };
    const uninterrupted = await recordedRun(options);
    expect(codesOf(uninterrupted.result.run.incompleteReasons)).toEqual(['MAX_PAGES_REACHED', 'UNHANDLED_FAILURE']);
    const { harness } = resumedHarness({ ...options, metadataContextCloseFails: false }, resumeInputAfter(uninterrupted, 1));

    const result = await harness.coordinator.run();

    // 監査を始めたページの数は、保存の値から続ける（ページ数の上限で /b.html を始めない）。metadata の閉じる処理の失敗の理由は、
    // 保存の理由から引き継ぐ（1件だけ）。
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/a.html']);
    expect(withoutExecutions(result)).toEqual(withoutExecutions(uninterrupted.result));

    // 未処理の失敗の件数も、保存の値から続ける（中断しなかった Run は COMPLETE だが、前の回の未処理の失敗があれば PARTIAL になる）。
    const complete = await recordedRun({ site: CHECKPOINT_SITE });
    expect(complete.result.run.runStatus).toBe('COMPLETE');
    const saved = savedStateAfter(complete, 1);
    const failed = await resumedHarness(
      { site: CHECKPOINT_SITE },
      resumeInputAfter(complete, 1, { progress: { ...saved.progress, unhandledFailures: 1 } }),
    ).harness.coordinator.run();
    expect(failed.statusInput.unhandledFailures).toBe(1);
    expect(failed.run.runStatus).toBe(deriveRunStatus(failed.statusInput));
    expect(failed.run.runStatus).toBe('PARTIAL');
  });

  it('keeps the earlier attempt of a retried page and its retry record from the saved page', async () => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { attempts: [{ outcome: 'TIMEOUT' }] },
      '/b.html': {},
    };
    const uninterrupted = await recordedRun({ site });
    const { harness } = resumedHarness({ site }, resumeInputAfter(uninterrupted, 2));

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/b.html']);
    expect(result.run.retries).toHaveLength(1);
    expect(result.pages[1]?.evidence.map(({ evidenceId }) => evidenceId)).toEqual(
      expect.arrayContaining([...(result.run.retries[0]?.evidenceIds ?? [])]),
    );
    expect(withoutExecutions(result)).toEqual(withoutExecutions(uninterrupted.result));
  });

  it.each([
    ['its runtime limit', 'MAX_RUNTIME_REACHED', 'STOPPED_BY_RUNTIME_LIMIT'],
    ['a stop signal (R4b1)', 'RUN_INTERRUPTED', 'STOPPED_BY_SIGNAL'],
  ] as const)('audits again the URLs that a stopped execution skipped at %s (RESUME_REQUEUE_SKIP_REASON_CODES)', async (_name, code, endReason) => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    const saved = savedStateAfter(uninterrupted, 1);
    const frontier = {
      entries: saved.frontier.entries.map((entry) => (entry.state === 'QUEUED'
        ? { ...entry, state: 'SKIPPED' as const, skipReason: { code, detail: null } }
        : entry)),
    };
    // STOPPED の保存の最後の実行の記録は、終わり方と終わりの時刻を持つ（R4b1 の整合。設計書 4.8）。
    const stoppedExecution = { ...saved.executions[0], finishedAt: saved.savedAt, endReason };
    const resumeFrom = resumeInputAfter(uninterrupted, 1, { state: 'STOPPED', frontier, executions: [stoppedExecution] });
    expect(checkRunCheckpointConsistency(resumeFrom.checkpoint)).toEqual({ ok: true });
    expect(decideRunResumption(resumeFrom.checkpoint)).toBe('RESUME');
    const { harness, recorder } = resumedHarness({ site: CHECKPOINT_SITE }, resumeFrom);

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/a.html', '/b.html']);
    expect(withoutExecutions(result)).toEqual(withoutExecutions(uninterrupted.result));
    // 終わり方を持つ実行の記録は、閉じ直さない（そのまま残し、この実行の分を加える）。
    for (const state of recorder.states()) {
      expect(state.executions).toEqual([
        stoppedExecution,
        { startedAt: STARTED_AT.toISOString(), finishedAt: null, endReason: null, environment: ENVIRONMENT },
      ]);
      expect(checkRunCheckpointConsistency(state)).toEqual({ ok: true });
    }
  });

  it.each([
    ['the first execution was interrupted', 1],
    ['an earlier execution is already closed and the second one was interrupted', 2],
  ] as const)(
    'closes the execution that the previous process left unfinished, with INTERRUPTED_ABNORMALLY at the time of its last save, when %s (R4b1)',
    async (_name, executionCount) => {
      const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
      const saved = savedStateAfter(uninterrupted, 1);
      const [first] = saved.executions;
      // 前の回の最後の保存の時刻（この実行の開始の時刻とは違う時刻にして、どちらを使ったかを区別する）。
      const previousSavedAt = '2026-09-30T23:30:00.000Z';
      const closedEarlier = { ...first, startedAt: '2026-09-30T22:00:00.000Z', finishedAt: '2026-09-30T22:10:00.000Z', endReason: 'INTERRUPTED_ABNORMALLY' as const };
      const unfinished = { ...first, startedAt: '2026-09-30T23:00:00.000Z' };
      const executions: RunCheckpoint['executions'] = executionCount === 1 ? [unfinished] : [closedEarlier, unfinished];
      const resumeFrom = resumeInputAfter(uninterrupted, 1, { savedAt: previousSavedAt, executions });
      expect(resumeFrom.checkpoint.state).toBe('IN_PROGRESS');
      expect(checkRunCheckpointConsistency(resumeFrom.checkpoint)).toEqual({ ok: true });
      const { harness, recorder } = resumedHarness({ site: CHECKPOINT_SITE }, resumeFrom);

      await harness.coordinator.run();

      const states = recorder.states();
      expect(states).toHaveLength(3);
      for (const state of states) {
        expect(state.executions).toEqual([
          ...(executionCount === 1 ? [] : [closedEarlier]),
          { ...unfinished, finishedAt: previousSavedAt, endReason: 'INTERRUPTED_ABNORMALLY' },
          { startedAt: STARTED_AT.toISOString(), finishedAt: null, endReason: null, environment: ENVIRONMENT },
        ]);
        // この実行の保存の時刻は、この実行の時計の値。
        expect(state.savedAt).toBe(STARTED_AT.toISOString());
        await expect(validateArtifact('checkpoint', JSON.parse(JSON.stringify(state)))).resolves.toEqual({ ok: true });
        expect(checkRunCheckpointConsistency(state)).toEqual({ ok: true });
      }
      // 再開の入力の保存は変えない。
      expect(resumeFrom.checkpoint.executions.at(-1)).toEqual(unfinished);
    },
  );

  it('counts the pages finished before the interruption in the progress report', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    const reports: RunProgressReport[] = [];
    const { harness } = resumedHarness(
      { site: CHECKPOINT_SITE, onProgress: (report) => reports.push(report) },
      resumeInputAfter(uninterrupted, 1),
    );

    await harness.coordinator.run();

    expect(reports.map(({ pagesFinished, pagesDiscovered }) => [pagesFinished, pagesDiscovered])).toEqual([[2, 3], [3, 3]]);
    // DEF-332: 画面の作業の時間は、この実行で読み終えた画面だけ。
    expect(reports.map(({ pageWork }) => pageWork?.finishedPages)).toEqual([1, 2]);
  });

  it('continues the navigation pacing and the load record from the saved load (load control design 4.1, resumable run design 4.9)', async () => {
    const INTERVAL_MS = 5_000;
    /** 前の回の最後の読み込みの開始から、再開した実行の開始までの時間。 */
    const SINCE_LAST_NAVIGATION_MS = 1_000;
    const config = { crawl: { minNavigationIntervalMs: INTERVAL_MS } };
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE, config });
    expect(savedStateAfter(uninterrupted, 1).load.pacer.lastNavigationStartedAtMs).toBeNull();
    // 前の回の最後の読み込みの開始は、前の回の時計の最後の時刻とする。
    const lastNavigationStartedAtMs = uninterrupted.harness.world.nowMs;
    const load = {
      pacer: { navigationCount: 7, totalWaitMs: 1_200, lastNavigationStartedAtMs },
      meter: {
        allowedOrigins: { count: 40, peakPerMinute: 12 },
        otherOrigins: { count: 3, peakPerMinute: 2 },
        servedFromCache: 5,
        withheldOtherOrigins: 1,
      },
    };
    const sleeps: number[] = [];
    let harness: Harness | undefined;
    harness = resumedHarness(
      {
        site: CHECKPOINT_SITE,
        config,
        paceNavigations: true,
        sleep: async (ms) => {
          sleeps.push(ms);
          if (harness !== undefined) {
            harness.world.nowMs += ms;
          }
        },
      },
      resumeInputAfter(uninterrupted, 1, { load }),
    ).harness;
    // 再開した実行は、前の回の最後の読み込みの開始の1秒後に始まる。
    harness.world.nowMs = lastNavigationStartedAtMs + SINCE_LAST_NAVIGATION_MS;

    const result = await harness.coordinator.run();

    // 再開の直後の最初の読み込み（/a.html の Desktop。偽の監査の 10ms の後）は、この実行の開始から、間隔の全体を空ける（前の回の最後の
    // 読み込みの開始は、この実行の開始より前なので、そこからも間隔以上空く）。
    // R7b（設計書 4.9 の最後の項目。RR の Minor-1）で決まりが変わったので、期待する値を直した（前は「間隔 − 前の回の最後の読み込みからの
    // 時間 − 偽の監査の時間」）。最後の読み込みの開始の時刻を、保存の値と、この実行の開始の時刻の遅い方にする決まりで、待ちは前より長く
    // なる（条件を弱めた直しではない）。
    expect(sleeps[0]).toBe(INTERVAL_MS - DEFAULT_AUDIT_DURATION_MS);
    expect(sleeps[0]).toBeGreaterThan(INTERVAL_MS - SINCE_LAST_NAVIGATION_MS - DEFAULT_AUDIT_DURATION_MS);
    // 読み込みは、/a.html と /b.html の、Desktop と Mobile の4回（DEF-338: 待つのは Desktop だけ）。回数と待ちの合計は、保存の値から続ける。
    expect(sleeps).toHaveLength(2);
    expect(result.run.load.navigationCount).toBe(load.pacer.navigationCount + 4);
    expect(result.run.load.pacingWaitMs).toBe(load.pacer.totalWaitMs + sleeps.reduce((sum, ms) => sum + ms, 0));
    // 要求の実績も、保存の値から続ける（偽の Run は、要求の事象を起こさない）。PREFLIGHT に渡した meter も、保存の値から始まる。
    expect(result.run.load.requests).toEqual(load.meter);
    const preflightOptions = harness.preflight.mock.calls[0]?.[0] as Parameters<typeof runPreflight>[0] | undefined;
    expect(preflightOptions?.contextFactoryOptions?.loadMeter?.snapshot()).toEqual(load.meter);
  });

  // R7b（中断した Run の再開の設計書 4.9 の最後の項目。RR の Minor-1）: 監査の途中のページの読み込みは保存に入らないので、保存の「最後の
  // 読み込みの開始の時刻」は、前の回の実際の最後の読み込みより前になりうる（2回目の Ctrl+C で、そのページの保存の前に終わった場合など）。
  // 再開した実行の最初の読み込みは、この実行の開始から最小の間隔の後に始まるので、実際の最後の読み込みからも、最小の間隔以上空く。
  it('starts the first navigation of a resumed execution the minimum interval after the start of the execution, so also after the unsaved last navigation (RR Minor-1)', async () => {
    const INTERVAL_MS = 5_000;
    const config = { crawl: { minNavigationIntervalMs: INTERVAL_MS } };
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE, config });
    // 前の回の、保存に入った最後の読み込みの開始。
    const savedLastNavigationStartedAtMs = uninterrupted.harness.world.nowMs;
    // 前の回は、その後に監査の途中のページの読み込みを始め、そのページの保存の前に終わった（この読み込みは、保存に入らない）。
    const unsavedLastNavigationStartedAtMs = savedLastNavigationStartedAtMs + 3_000;
    // 再開した実行は、その直後（実際の最後の読み込みから、最小の間隔がたつ前）に始まる。
    const executionStartedAtMs = unsavedLastNavigationStartedAtMs + 500;
    const saved = savedStateAfter(uninterrupted, 1);
    const load = { ...saved.load, pacer: { ...saved.load.pacer, lastNavigationStartedAtMs: savedLastNavigationStartedAtMs } };
    let harness: Harness | undefined;
    harness = resumedHarness(
      {
        site: CHECKPOINT_SITE,
        config,
        paceNavigations: true,
        sleep: async (ms) => {
          if (harness !== undefined) {
            harness.world.nowMs += ms;
          }
        },
      },
      resumeInputAfter(uninterrupted, 1, { load }),
    ).harness;
    harness.world.nowMs = executionStartedAtMs;

    await harness.coordinator.run();

    const [firstNavigationStartedAtMs] = harness.world.navigationStartedAtMs;
    expect(firstNavigationStartedAtMs).toBe(executionStartedAtMs + INTERVAL_MS);
    expect((firstNavigationStartedAtMs ?? 0) - unsavedLastNavigationStartedAtMs).toBeGreaterThanOrEqual(INTERVAL_MS);
  });

  it('continues the pacing of a resumed execution from the later of the saved last navigation start and the start of the execution, keeping the saved count and wait (resumable run design 4.9)', async () => {
    const config = { crawl: { minNavigationIntervalMs: 5_000 } };
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE, config });
    const saved = savedStateAfter(uninterrupted, 1);
    const executionStartedAtMs = uninterrupted.harness.world.nowMs + 60_000;
    // [名前, 保存の最後の読み込みの開始の時刻, 再開した実行の pacer の最後の読み込みの開始の時刻]。保存の値がこの実行の開始より後になるのは、
    // 時計が戻った場合である。
    const cases: readonly (readonly [string, number | null, number])[] = [
      ['earlier than the start of the execution', executionStartedAtMs - 1_000, executionStartedAtMs],
      ['null', null, executionStartedAtMs],
      ['later than the start of the execution (the clock went back)', executionStartedAtMs + 1_000, executionStartedAtMs + 1_000],
    ];
    for (const [name, savedLastNavigationStartedAtMs, expected] of cases) {
      const pacer = { navigationCount: 7, totalWaitMs: 1_200, lastNavigationStartedAtMs: savedLastNavigationStartedAtMs };
      const { harness, recorder } = resumedHarness(
        { site: CHECKPOINT_SITE, config },
        resumeInputAfter(uninterrupted, 1, { load: { ...saved.load, pacer } }),
      );
      harness.world.nowMs = executionStartedAtMs;

      await harness.coordinator.run();

      // 再開の後の最初の状態の保存（robots.txt と sitemap.xml の段階の後。読み込みの前）の pacer の値は、pacer の `initial` の値である。
      // 回数と待ちの合計は、保存の値のまま。
      expect(recorder.states()[0]?.load.pacer, name).toEqual({ navigationCount: 7, totalWaitMs: 1_200, lastNavigationStartedAtMs: expected });
    }
  });
});

describe('RunCoordinator: resuming after a safety invariant violation (resumable run design 3.2, R4a2b)', () => {
  const VIOLATION_SITE: FakeSite = {
    [START_PATH]: { links: ['/a.html', '/b.html'] },
    '/a.html': { violations: 1 },
    '/b.html': {},
  };

  it.each([
    ['the saved violation flags', false],
    ['only a saved Ledger snapshot, with the saved flags rewritten to false (the guard of R4a2b)', true],
  ] as const)('starts no new page after a violation found in %s, and is ABORTED_BY_SAFETY as without the interruption', async (_name, clearFlags) => {
    const uninterrupted = await recordedRun({ site: VIOLATION_SITE });
    expect(uninterrupted.result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    const saved = savedStateAfter(uninterrupted, 2);
    expect(saved.progress).toMatchObject({ safetyViolationDetected: true, stoppedBySafetyViolation: true });
    // フラグを消した保存は、保存のフラグが偽で、保存した snapshot に違反がある場合を模す（R4a2b の守り）。Run Coordinator は、各ページの
    // 保存の前に、そのページの Ledger を調べてフラグを立てる（R4a2b-fix-round-1）ので、この形の保存は、保存の値を書き換えたときにだけできる。
    const resumeFrom = resumeInputAfter(uninterrupted, 2, clearFlags
      ? { progress: { ...saved.progress, safetyViolationDetected: false, stoppedBySafetyViolation: false } }
      : {});
    expect(decideRunResumption(resumeFrom.checkpoint)).toBe(clearFlags ? 'RESUME' : 'FINALIZE_ONLY');
    const { harness, recorder } = resumedHarness({ site: VIOLATION_SITE }, resumeFrom);

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toEqual([]);
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'SKIPPED', [SAFETY_VIOLATION_ABORT_SKIP]],
    ]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(deriveRunStatus(result.statusInput)).toBe('ABORTED_BY_SAFETY');
    expect(result.run.safety.invariantViolationCount).toBe(1);
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT_SKIP]);
    expect(withoutExecutions(result)).toEqual(withoutExecutions(uninterrupted.result));
    // 新しいページを始めないので、ページの保存はない。
    expect(recorder.pages()).toEqual([]);
  });

  it('does not collect robots.txt and sitemap.xml again or repeat its reason when a violation stopped them before the interruption', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE, environmentViolations: 1 });
    const resumeFrom = resumeInputAfter(uninterrupted, 0);
    expect(resumeFrom.checkpoint.siteMetadata).toBeNull();
    expect(decideRunResumption(resumeFrom.checkpoint)).toBe('FINALIZE_ONLY');
    // この実行の環境の事実には、違反がない（違反は、保存の snapshot にだけある）。
    const { harness } = resumedHarness({ site: CHECKPOINT_SITE }, resumeFrom);

    const result = await harness.coordinator.run();

    expect(harness.metadata).not.toHaveBeenCalled();
    expect(harness.world.auditCalls).toEqual([]);
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT_SKIP, { code: 'SAFETY_VIOLATION_ABORT', detail: 'site-metadata' }]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(withoutExecutions(result)).toEqual(withoutExecutions(uninterrupted.result));
  });
});

// R4a2b-fix-round-1（中断した Run の再開の設計書 4.2 の最後の項目、5章）: 保存の「違反の検出」のフラグは、各ページの保存の前に、そのページの
// Ledger を調べてから書く。ページの中の最後の確かめの後に記録された違反（ページの最後の Ledger の違反）も、そのページの保存のフラグに入る。
// 「止めた」ことの記録（`stoppedBySafetyViolation`）は、実際に監査を始めなかったときだけに行う（今の決まりのまま）。Run の結果は変わらない。
// DEF-245 の A: 進みの見張りの反応なしの長さ（本番は 180 秒）を、テストが Run の全体で短くできる（Page Auditor と robots.txt・sitemap.xml の取得へ渡す）。
describe('RunCoordinator: the quiet limit of the progress watch for tests (DEF-245)', () => {
  it('passes the given quiet limit to the Page Auditor and the site metadata, and nothing when not given', async () => {
    const given = createHarness({ site: { [START_PATH]: {} }, progressWatchQuietLimitMs: 5_000 });
    await given.coordinator.run();
    expect(given.world.createdAuditors[0]?.progressWatchQuietLimitMs).toBe(5_000);
    expect(given.metadata.mock.calls[0]?.[0].quietLimitMs).toBe(5_000);

    const omitted = createHarness({ site: { [START_PATH]: {} } });
    await omitted.coordinator.run();
    expect(omitted.world.createdAuditors[0]?.progressWatchQuietLimitMs).toBeUndefined();
    expect(omitted.metadata.mock.calls[0]?.[0].quietLimitMs).toBeUndefined();
  });
});

describe('RunCoordinator: the violation flag of the checkpoint saved after each page (resumable run design 4.2, R4a2b-fix-round-1)', () => {
  /** /a.html の最後の Ledger（Mobile）に、ページの中の確かめの後で、違反を記録するサイト。 */
  const LATE_VIOLATION_SITE: FakeSite = {
    [START_PATH]: { links: ['/a.html', '/b.html'] },
    '/a.html': { violationsAfterLastCheck: 1 },
    '/b.html': {},
  };
  const flagsOf = ({ progress }: RunCheckpoint): readonly [boolean, boolean] =>
    [progress.safetyViolationDetected, progress.stoppedBySafetyViolation];

  it('sets the detection flag of the state saved after the page with the violation, without the stop flag before the rest is stopped', async () => {
    const { harness, recorder } = checkpointHarness({ site: LATE_VIOLATION_SITE });

    const result = await harness.coordinator.run();

    // ページの中の確かめ（Desktop の後）では、違反は見つからない。
    expect(harness.world.safetyChecks).toEqual([false, false]);
    // DEF-236 の修正: Mobile の後の確かめ（次の読み込みの前に見せたまま待つか）は、違反を見つけるが、止めたことを記録しない（下の止めたフラグは偽のまま）。
    expect(harness.world.lateSafetyChecks).toEqual([false, true]);
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state', 'page', 'state', 'page', 'state']);
    // 違反のページの保存は、違反を記録した Ledger の snapshot を持つ。その後の状態の保存は、検出のフラグが真で、止めたフラグは偽のまま
    // （残りの URL を止めるのは、次のページを始める前の確かめ）。
    expect(recorder.pages()[1]?.safetyLedgerSnapshots.map(({ invariantViolationCount }) => invariantViolationCount)).toEqual([0, 1]);
    const states = recorder.states();
    expect(states.map(flagsOf)).toEqual([[false, false], [false, false], [true, false]]);
    expect(decideRunResumption(states[2] as RunCheckpoint)).toBe('FINALIZE_ONLY');
    // Run の結果は、今と同じ（違反の後のページは始めず、SKIPPED にする。保存のセッションがない Run とも同じ）。
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html']);
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'SKIPPED', [SAFETY_VIOLATION_ABORT_SKIP]],
    ]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(deriveRunStatus(result.statusInput)).toBe('ABORTED_BY_SAFETY');
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT_SKIP]);
    expect(result).toEqual(await createHarness({ site: LATE_VIOLATION_SITE }).coordinator.run());
  });

  it('adds no SAFETY_VIOLATION_ABORT to the Run reasons when the violation is on the last page and no URL is left', async () => {
    const site: FakeSite = { [START_PATH]: { violationsAfterLastCheck: 1 } };
    const { harness, recorder } = checkpointHarness({ site });

    const concluded = await concludedRun(harness);

    const result = concluded.result;
    if (result === null) {
      throw new Error('the Run did not return a result');
    }
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(deriveRunStatus(result.statusInput)).toBe('ABORTED_BY_SAFETY');
    expect(result.run.safety.invariantViolationCount).toBe(1);
    // 監査を始めなかったものはないので、止めたことの理由は付けない（今の振る舞い）。
    expect(pageStates(result)).toEqual([[START_PATH, 'AUDITED', []]]);
    expect(result.run.incompleteReasons).toEqual([]);
    // そのページの後の状態の保存と、最後の状態の保存は、検出のフラグが真で、止めたフラグは偽。
    expect(recorder.states().map(flagsOf)).toEqual([[false, false], [true, false]]);
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(flagsOf(checkpoint)).toEqual([true, false]);
    expect(checkpoint.executions.at(-1)?.endReason).toBe('STOPPED_BY_SAFETY_VIOLATION');
    expect(result).toEqual(await createHarness({ site }).coordinator.run());
  });

  it('only finalizes the Run resumed from the state saved after the page with the violation, as without the interruption', async () => {
    const uninterrupted = await recordedRun({ site: LATE_VIOLATION_SITE });
    const resumeFrom = resumeInputAfter(uninterrupted, 2);
    expect(flagsOf(resumeFrom.checkpoint)).toEqual([true, false]);
    expect(decideRunResumption(resumeFrom.checkpoint)).toBe('FINALIZE_ONLY');
    const { harness, recorder } = resumedHarness({ site: LATE_VIOLATION_SITE }, resumeFrom);

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toEqual([]);
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(recorder.pages()).toEqual([]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT_SKIP]);
    expect(withoutExecutions(result)).toEqual(withoutExecutions(uninterrupted.result));
  });

  // R4a2b-fix-round-2: robots.txt と sitemap.xml の取得の後の状態の保存も、各ページの保存と同じく、Ledger を調べてからフラグを書く
  // （調べる範囲は、取得で作った Ledger を含む、Run の初めからのすべての Ledger。R5-fix-round-1）。
  it('sets the detection flag of the state saved after robots.txt and sitemap.xml when their Ledger records a violation, without the stop flag', async () => {
    const options = { site: CHECKPOINT_SITE, metadataViolations: 1 };
    const { harness, recorder } = checkpointHarness(options);

    const result = await harness.coordinator.run();

    expect(harness.metadata).toHaveBeenCalledOnce();
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state']);
    // 取得の後の状態の保存（最初の状態の保存）は、検出のフラグが真で、止めたフラグは偽のまま（最初のページを止めるのは、ページを
    // 始める前の確かめ）。その保存の後にプロセスが終わった場合の再開の判定は、違反で止まる実際の動きと合う。
    const [afterMetadata] = recorder.states();
    if (afterMetadata === undefined) {
      throw new Error('the state after robots.txt and sitemap.xml was not saved');
    }
    expect(flagsOf(afterMetadata)).toEqual([true, false]);
    expect(decideRunResumption(afterMetadata)).toBe('FINALIZE_ONLY');
    // Run の結果は、今と同じ（違反の後のページは始めず、SKIPPED にする。保存のセッションがない Run とも同じ）。
    expect(harness.world.auditCalls).toEqual([]);
    expect(pageStates(result)).toEqual([[START_PATH, 'SKIPPED', [SAFETY_VIOLATION_ABORT_SKIP]]]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(deriveRunStatus(result.statusInput)).toBe('ABORTED_BY_SAFETY');
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT_SKIP]);
    expect(result.run.safety.invariantViolations).toEqual([{ code: 'METADATA_VIOLATION', message: 'METADATA_VIOLATION 0' }]);
    expect(result).toEqual(await createHarness(options).coordinator.run());
  });

  // R5-fix-round-1（設計書 4.2 の最後の項目）: robots.txt と sitemap.xml の取得の後の状態の保存の前は、Run の初めからのすべての Ledger
  // （この実行の PREFLIGHT と環境の記録のものと、保存した snapshot を含む。どれも閉じている）を調べる。再開した実行で、robots.txt と
  // sitemap.xml を保存から作り直した場合も、この実行の PREFLIGHT の Ledger の違反が、その保存のフラグに入る。
  it('sets the detection flag of the state saved after robots.txt and sitemap.xml restored from the checkpoint, when the PREFLIGHT Ledger of the resumed execution records a violation', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    const resumeFrom = resumeInputAfter(uninterrupted, 1);
    expect(resumeFrom.checkpoint.siteMetadata).not.toBeNull();
    expect(flagsOf(resumeFrom.checkpoint)).toEqual([false, false]);
    expect(decideRunResumption(resumeFrom.checkpoint)).toBe('RESUME');
    const { harness, recorder } = resumedHarness({ site: CHECKPOINT_SITE, preflightViolations: 1 }, resumeFrom);

    const result = await harness.coordinator.run();

    // robots.txt と sitemap.xml は、保存から作り直す（取得し直さない）。
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state']);
    // Run の結果は、今と同じ（違反の後のページは始めず、SKIPPED にする。止めたことの理由は1件）。
    expect(harness.world.auditCalls).toEqual([]);
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'SKIPPED', [SAFETY_VIOLATION_ABORT_SKIP]],
      ['/b.html', 'SKIPPED', [SAFETY_VIOLATION_ABORT_SKIP]],
    ]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(deriveRunStatus(result.statusInput)).toBe('ABORTED_BY_SAFETY');
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT_SKIP]);
    expect(result.run.safety.invariantViolations).toEqual([{ code: 'PREFLIGHT_VIOLATION', message: 'PREFLIGHT_VIOLATION 0' }]);
    // 取得の後の状態の保存は、検出のフラグが真で、止めたフラグは偽のまま（最初のページを止めるのは、ページを始める前の確かめ）。
    // その保存の後にプロセスが終わった場合の再開の判定は、違反で止まる実際の動きと合う。
    const [afterMetadata] = recorder.states();
    if (afterMetadata === undefined) {
      throw new Error('the state after robots.txt and sitemap.xml was not saved');
    }
    expect(afterMetadata.siteMetadata).toEqual(resumeFrom.checkpoint.siteMetadata);
    expect(flagsOf(afterMetadata)).toEqual([true, false]);
    expect(decideRunResumption(afterMetadata)).toBe('FINALIZE_ONLY');
  });
});

describe('RunCoordinator: a resume that cannot start (resumable run design 4.4, R4a2b)', () => {
  it('rejects with RunNotResumableError and does nothing when the checkpoint is not resumable', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    const resumeFrom = resumeInputAfter(uninterrupted, 3, { state: 'FINISHED' });
    expect(decideRunResumption(resumeFrom.checkpoint)).toBe('NOT_RESUMABLE');
    const { harness, recorder } = resumedHarness({ site: CHECKPOINT_SITE }, resumeFrom);

    const rejection = harness.coordinator.run();

    await expect(rejection).rejects.toBeInstanceOf(RunNotResumableError);
    await expect(rejection).rejects.toMatchObject({
      runId: resumeFrom.checkpoint.runId,
      runDirectory: resumeFrom.runDirectory,
      checkpointState: 'FINISHED',
    });
    expect(recorder.calls).toEqual([]);
    expect(harness.preflight).not.toHaveBeenCalled();
    expect(harness.launchBrowser).not.toHaveBeenCalled();
    expect(harness.environment).not.toHaveBeenCalled();
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(existsSync(harness.outputDirectory)).toBe(false);
  });

  it('rejects with RunResumeUnavailableError without PREFLIGHT, the browser, or a Run when the session cannot start', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    const resumeFrom = resumeInputAfter(uninterrupted, 1);
    const start = async (): Promise<RunCheckpointSessionStart> => Promise.reject(new Error('lock write failed'));
    const { harness, recorder } = resumedHarness({ site: CHECKPOINT_SITE }, resumeFrom, start);

    const rejection = harness.coordinator.run();

    await expect(rejection).rejects.toBeInstanceOf(RunResumeUnavailableError);
    await expect(rejection).rejects.toMatchObject({
      runId: resumeFrom.checkpoint.runId,
      runDirectory: resumeFrom.runDirectory,
      reason: 'CHECKPOINT_STORE_FAILED',
      cause: expect.objectContaining({ message: 'lock write failed' }),
    });
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start']);
    expect(harness.preflight).not.toHaveBeenCalled();
    expect(harness.launchBrowser).not.toHaveBeenCalled();
    expect(harness.environment).not.toHaveBeenCalled();
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(harness.world.createdAuditors).toEqual([]);
  });

  it('rejects a resume input without a checkpoint session, or with a broken shape, with TypeError', async () => {
    const resumeFrom = resumeInputAfter(await recordedRun({ site: CHECKPOINT_SITE }), 1);

    expect(() => createHarness({ site: CHECKPOINT_SITE, resumeFrom })).toThrow(TypeError);
    for (const broken of [
      null,
      'resume',
      { ...resumeFrom, runDirectory: '' },
      { ...resumeFrom, checkpoint: null },
      { ...resumeFrom, pages: 'pages' },
    ]) {
      expect(() => checkpointHarness({
        site: CHECKPOINT_SITE,
        resumeFrom: broken as unknown as RunCoordinatorResumeInput,
      })).toThrow(TypeError);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// R4b2（中断した Run の再開の設計書 3.2、4.3.2、4.6、4.6.1、4.8）: 止める印、`run.json` の実行の記録、Run の後の保存の終わり方
// （`checkpointConclusion()`）と、最後の状態の保存の中身（巡回の終わりの値）。
// ---------------------------------------------------------------------------------------------------------------

const RUN_INTERRUPTED_SKIP: IncompleteReason = { code: 'RUN_INTERRUPTED', detail: null };
const NO_CRAWL_LIMITS = Object.freeze({ maxPagesReached: false, maxDepthReached: false, maxRuntimeReached: false });

/** 開始のページ（その監査の途中で、止める印を付ける）と、そこからリンクする2つのページ。 */
function stoppingSite(controller: AbortController, startSpec: FakePageSpec = {}): FakeSite {
  return {
    ...CHECKPOINT_SITE,
    [START_PATH]: { links: ['/a.html', '/b.html'], ...startSpec, duringAudit: () => controller.abort() },
  };
}

/** Run の結果（reject した場合は `null` と、その値）と、その後の保存の終わり方。 */
interface ConcludedRun {
  readonly result: AuditRunResult | null;
  readonly error: unknown;
  readonly conclusion: RunCoordinatorCheckpointConclusion;
}

/** Run を行い（reject も受け取る）、その後に保存の終わり方を読む（CLI と同じ順）。 */
async function concludedRun(harness: Harness): Promise<ConcludedRun> {
  let result: AuditRunResult | null = null;
  let error: unknown = null;
  try {
    result = await harness.coordinator.run();
  } catch (caught) {
    error = caught;
  }
  return { result, error, conclusion: harness.coordinator.checkpointConclusion() };
}

/** 保存の終わり方が `FINISH` なら、その最後の状態の保存を返す（ほかの終わり方なら、テストを失敗させる）。 */
function finishCheckpointOf(conclusion: RunCoordinatorCheckpointConclusion): RunCheckpoint {
  if (conclusion.action !== 'FINISH') {
    throw new Error(`the checkpoint conclusion is ${conclusion.action}, not FINISH`);
  }
  return conclusion.checkpoint;
}

/**
 * 保存の終わり方が `FINISH` で、最後の状態の保存の状態が `state` であることを確かめ、その保存を返す（設計書 4.3.2、4.8）。
 * - 保存の時刻と、この実行の記録の終わりの時刻は、`run.json` の `finishedAt` と同じ。
 * - 実行の記録は、`run.json` の実行の記録に、各実行の環境を加えたもの（この実行の環境は、この実行のもの）。
 * - スキーマ（`checkpoint`）と、R2 の整合の確かめを通る。凍結している。
 * - 出力の書き出しに失敗しても `finish` を行うか（`finishEvenIfOutputFails`）は、Run Status が `ABORTED_BY_SAFETY` のときだけ真（R7c）。
 */
async function expectFinishCheckpoint(concluded: ConcludedRun, state: 'FINISHED' | 'STOPPED'): Promise<RunCheckpoint> {
  const { result, conclusion } = concluded;
  expect(conclusion.action).toBe('FINISH');
  const checkpoint = finishCheckpointOf(conclusion);
  if (result === null) {
    throw new Error('the Run did not return a result');
  }
  // R7c（設計書 4.10）: 出力の書き出しに失敗しても `finish` を行うのは、違反を検出した Run だけ（判定の値を写す）。
  expect(conclusion).toMatchObject({ finishEvenIfOutputFails: result.run.runStatus === 'ABORTED_BY_SAFETY' });
  expect(checkpoint.state).toBe(state);
  expect(checkpoint.runId).toBe(result.run.runId);
  expect(checkpoint.startedAt).toBe(result.run.startedAt);
  expect(checkpoint.savedAt).toBe(result.run.finishedAt);
  expect(checkpoint.executions.at(-1)).toEqual({ ...result.run.executions.at(-1), environment: ENVIRONMENT });
  expect(checkpoint.executions.map(({ environment: _environment, ...execution }) => execution)).toEqual(result.run.executions);
  await expect(validateArtifact('checkpoint', JSON.parse(JSON.stringify(checkpoint)))).resolves.toEqual({ ok: true });
  expect(checkRunCheckpointConsistency(checkpoint)).toEqual({ ok: true });
  expect(Object.isFrozen(conclusion)).toBe(true);
  expect(Object.isFrozen(checkpoint)).toBe(true);
  return checkpoint;
}

/** 状態の保存から、状態、保存の時刻、実行の記録を除いたもの（最後の状態の保存の中身を、ほかの保存と比べるため）。 */
const checkpointContent = ({ state: _state, savedAt: _savedAt, executions: _executions, ...content }: RunCheckpoint): unknown => content;

describe('RunCoordinator: the stop signal (resumable run design 4.6.1, R4b2)', () => {
  it('finishes the page being audited with its retry, skips the rest with RUN_INTERRUPTED, and is PARTIAL', async () => {
    const controller = new AbortController();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      // /a.html の最初の試行の途中で印を付ける。最初の試行は一時的な失敗なので、再試行まで行う。
      '/a.html': { attempts: [{ outcome: 'TIMEOUT' }], duringAudit: () => controller.abort() },
      '/b.html': {},
      '/c.html': {},
    };
    const harness = createHarness({ site, stopSignal: controller.signal });

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url, attempt }) => [pathOf(url), attempt?.attempt])).toEqual([
      [START_PATH, 1],
      ['/a.html', 1],
      ['/a.html', 2],
    ]);
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'SKIPPED', [RUN_INTERRUPTED_SKIP]],
      ['/c.html', 'SKIPPED', [RUN_INTERRUPTED_SKIP]],
    ]);
    expect(result.run.retries).toHaveLength(1);
    // Run の理由に1件だけ残す。上限ではない（`crawlLimits` も `crawlLimitReached` も偽）。SKIPPED のページがあるので PARTIAL。
    expect(result.run.incompleteReasons).toEqual([RUN_INTERRUPTED_SKIP]);
    expect(Object.isFrozen(result.run.incompleteReasons[0])).toBe(true);
    expect(result.run.crawlLimits).toEqual(NO_CRAWL_LIMITS);
    expect(result.statusInput.crawlLimitReached).toBe(false);
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(deriveRunStatus(result.statusInput)).toBe('PARTIAL');
    await expectValidRun(result);
  });

  // Q11 の候補 11: 止める印の後は、ページでないサイトへの要求（robots.txt・sitemap.xml）も出さない。
  it('audits no page and does not collect robots.txt and sitemap.xml when the signal is set before run()', async () => {
    const controller = new AbortController();
    controller.abort();
    const harness = createHarness({ site: CHECKPOINT_SITE, stopSignal: controller.signal });

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls).toEqual([]);
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(result.pages[0]?.evidence.filter(({ type }) => type === 'metadata')).toEqual([]);
    expect(pageStates(result)).toEqual([[START_PATH, 'SKIPPED', [RUN_INTERRUPTED_SKIP]]]);
    expect(result.run.incompleteReasons).toEqual([RUN_INTERRUPTED_SKIP]);
    expect(result.run.runStatus).toBe('PARTIAL');
    await expectValidRun(result);
  });

  it('is the same Run as without the signal (COMPLETE) when no URL is left after the signal', async () => {
    const controller = new AbortController();
    const site: FakeSite = { [START_PATH]: { links: ['/a.html'] }, '/a.html': {} };
    const withoutSignal = await createHarness({ site }).coordinator.run();

    // 最後の URL（/a.html）の監査の途中で印を付ける。
    const result = await createHarness({
      site: { ...site, '/a.html': { duringAudit: () => controller.abort() } },
      stopSignal: controller.signal,
    }).coordinator.run();

    expect(controller.signal.aborted).toBe(true);
    expect(result.run.runStatus).toBe('COMPLETE');
    expect(result.run.incompleteReasons).toEqual([]);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['COMPLETED']);
    expect(result).toEqual(withoutSignal);
  });

  it.each([
    ['a violation', { violations: 1 }, {}, {}, 'SAFETY_VIOLATION_ABORT'],
    ['a failed save', {}, {}, { failPageAt: 1 }, 'CHECKPOINT_WRITE_FAILED'],
    ['the page limit', {}, { config: { crawl: { maxPages: 1 } } }, {}, 'MAX_PAGES_REACHED'],
    ['the runtime limit', { durationMs: 2_000 }, { config: { crawl: { maxRuntimeMs: 1_500 } } }, {}, 'MAX_RUNTIME_REACHED'],
  ] as const)('checks the signal last: %s reached at the same time gives its own reason', async (_name, startSpec, options, recorderOptions, code) => {
    // 対照: 同じ止める印だけなら、残りの URL は RUN_INTERRUPTED の SKIPPED になる。
    const signalOnly = new AbortController();
    const signalOnlyResult = await checkpointHarness({ site: stoppingSite(signalOnly), stopSignal: signalOnly.signal })
      .harness.coordinator.run();
    expect(signalOnlyResult.pages.slice(1).map(({ incompleteReasons }) => codesOf(incompleteReasons)))
      .toEqual([['RUN_INTERRUPTED'], ['RUN_INTERRUPTED']]);
    const controller = new AbortController();
    const { harness } = checkpointHarness(
      { site: stoppingSite(controller, startSpec), ...options, stopSignal: controller.signal },
      recorderOptions,
    );

    const result = await harness.coordinator.run();

    expect(controller.signal.aborted).toBe(true);
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH]);
    expect(result.pages.slice(1).map(({ incompleteReasons }) => codesOf(incompleteReasons))).toEqual([[code], [code]]);
    expect(codesOf(result.run.incompleteReasons)).not.toContain('RUN_INTERRUPTED');
  });

  it('puts RUN_INTERRUPTED after the limit reasons and before the reasons kept during the Run', async () => {
    const controller = new AbortController();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      // /a.html から、深さの上限より深い URL を発見する（MAX_DEPTH_REACHED の SKIPPED）。
      '/a.html': { links: ['/deep.html'], duringAudit: () => controller.abort() },
      '/b.html': {},
    };
    const harness = createHarness({ site, config: { crawl: { maxDepth: 1 } }, metadataContextCloseFails: true, stopSignal: controller.signal });

    const result = await harness.coordinator.run();

    expect(pageStates(result).map(([path, status, reasons]) => [path, status, codesOf(reasons)])).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'SKIPPED', ['RUN_INTERRUPTED']],
      ['/deep.html', 'SKIPPED', ['MAX_DEPTH_REACHED']],
    ]);
    expect(codesOf(result.run.incompleteReasons)).toEqual(['MAX_DEPTH_REACHED', 'RUN_INTERRUPTED', 'UNHANDLED_FAILURE']);
    expect(result.run.crawlLimits).toEqual({ ...NO_CRAWL_LIMITS, maxDepthReached: true });
    await expectValidRun(result);
  });

  it('rejects a stop signal that is not an AbortSignal with TypeError', () => {
    for (const stopSignal of ['signal', { aborted: true }, new AbortController(), null]) {
      expect(() => createHarness({
        site: CHECKPOINT_SITE,
        stopSignal: stopSignal as unknown as AbortSignal,
      }), String(stopSignal)).toThrow(TypeError);
    }
    expect(() => createHarness({ site: CHECKPOINT_SITE, stopSignal: new AbortController().signal })).not.toThrow();
  });
});

describe('RunCoordinator: the executions of run.json (resumable run design 4.8, R4b2)', () => {
  it('has one COMPLETED execution without a session, from the start of the Run to the same finishedAt as run.json', async () => {
    const SECOND_MS = 1_000;
    let clockReads = 0;
    // 時計は、読むたびに1秒進む（終わりの時刻を、`run.json` の `finishedAt` と同じ1回の読み取りで決めることを確かめる）。
    const clock = (): Date => {
      clockReads += 1;
      return new Date(STARTED_AT.getTime() + (clockReads - 1) * SECOND_MS);
    };
    const result = await createHarness({ site: CHECKPOINT_SITE, clock }).coordinator.run();

    expect(result.run.startedAt).toBe(STARTED_AT.toISOString());
    expect(result.run.finishedAt).not.toBe(result.run.startedAt);
    expect(result.run.executions).toEqual([{ startedAt: result.run.startedAt, finishedAt: result.run.finishedAt, endReason: 'COMPLETED' }]);
    await expectValidRun(result);
  });

  it.each([
    ['the stop signal', 'STOPPED_BY_SIGNAL', (controller: AbortController): Omit<HarnessOptions, 'site'> => ({ stopSignal: controller.signal })],
    ['the runtime limit', 'STOPPED_BY_RUNTIME_LIMIT', (): Omit<HarnessOptions, 'site'> => ({ config: { crawl: { maxRuntimeMs: 5 } } })],
    ['a violation', 'STOPPED_BY_SAFETY_VIOLATION', (): Omit<HarnessOptions, 'site'> => ({ environmentViolations: 1 })],
    ['the page limit (not a stop)', 'COMPLETED', (): Omit<HarnessOptions, 'site'> => ({ config: { crawl: { maxPages: 1 } } })],
  ] as const)('ends the execution by %s with %s', async (_name, endReason, options) => {
    const controller = new AbortController();
    const result = await createHarness({ site: stoppingSite(controller), ...options(controller) }).coordinator.run();

    expect(result.run.executions).toEqual([{ startedAt: result.run.startedAt, finishedAt: result.run.finishedAt, endReason }]);
    await expectValidRun(result);
  });

  it('closes the execution that the previous process left unfinished, puts this execution last, and leaves out the environments', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    const saved = savedStateAfter(uninterrupted, 1);
    const firstStartedAt = '2026-09-30T23:00:00.000Z';
    const previousSavedAt = '2026-09-30T23:30:00.000Z';
    const resumeFrom = resumeInputAfter(uninterrupted, 1, {
      startedAt: firstStartedAt,
      savedAt: previousSavedAt,
      executions: [{ ...saved.executions[0], startedAt: firstStartedAt }],
    });

    const result = await resumedHarness({ site: CHECKPOINT_SITE }, resumeFrom).harness.coordinator.run();

    expect(result.run.startedAt).toBe(firstStartedAt);
    expect(result.run.executions).toEqual([
      { startedAt: firstStartedAt, finishedAt: previousSavedAt, endReason: 'INTERRUPTED_ABNORMALLY' },
      { startedAt: STARTED_AT.toISOString(), finishedAt: result.run.finishedAt, endReason: 'COMPLETED' },
    ]);
    expect(result.run.executions.map((execution) => Object.keys(execution))).toEqual([
      ['startedAt', 'finishedAt', 'endReason'],
      ['startedAt', 'finishedAt', 'endReason'],
    ]);
    await expectValidRun(result);
  });
});

describe('RunCoordinator: the checkpoint conclusion after the Run (resumable run design 4.3.2, R4b2)', () => {
  it('throws Error when it is asked before run() has finished', async () => {
    const { harness } = checkpointHarness({ site: CHECKPOINT_SITE });
    expect(() => harness.coordinator.checkpointConclusion()).toThrow(Error);

    const running = harness.coordinator.run();
    expect(() => harness.coordinator.checkpointConclusion()).toThrow(Error);
    await running;

    expect(harness.coordinator.checkpointConclusion().action).toBe('FINISH');
  });

  it('is NONE without a session', async () => {
    const concluded = await concludedRun(createHarness({ site: CHECKPOINT_SITE }));

    expect(concluded.result?.run.runStatus).toBe('COMPLETE');
    expect(concluded.conclusion).toEqual({ action: 'NONE' });
    expect(Object.isFrozen(concluded.conclusion)).toBe(true);
  });

  it('is NONE when the run directory cannot be created (the session does not start)', async () => {
    // DEF-281: 同じ Run の ID は連番で避けるので、出力先をファイルにして作れなくする。
    const blockingFile = join(workDirectory, 'conclusion-blocking-file');
    await writeFile(blockingFile, 'a file where the output directory should be', 'utf8');
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE, outputDirectory: join(blockingFile, 'output') });

    const concluded = await concludedRun(harness);

    expect(concluded.error).toBeInstanceOf(RunDirectoryUnavailableError);
    expect(recorder.session.start).not.toHaveBeenCalled();
    expect(concluded.conclusion).toEqual({ action: 'NONE' });
  });

  it('is NONE when the session does not start', async () => {
    const { harness } = checkpointHarness(
      { site: CHECKPOINT_SITE },
      { start: async (): Promise<RunCheckpointSessionStart> => Promise.reject(new Error('lock write failed')) },
    );

    const concluded = await concludedRun(harness);

    expect(concluded.result?.run.runStatus).toBe('FAILED');
    expect(concluded.conclusion).toEqual({ action: 'NONE' });
  });

  it('is NONE when a resume cannot start (RunResumeUnavailableError) or the checkpoint is not resumable (RunNotResumableError)', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    const held = await concludedRun(resumedHarness(
      { site: CHECKPOINT_SITE },
      resumeInputAfter(uninterrupted, 1),
      async (): Promise<RunCheckpointSessionStart> => Promise.reject(new Error('lock write failed')),
    ).harness);
    const finished = await concludedRun(resumedHarness({ site: CHECKPOINT_SITE }, resumeInputAfter(uninterrupted, 3, { state: 'FINISHED' })).harness);

    expect(held.error).toBeInstanceOf(RunResumeUnavailableError);
    expect(held.conclusion).toEqual({ action: 'NONE' });
    expect(finished.error).toBeInstanceOf(RunNotResumableError);
    expect(finished.conclusion).toEqual({ action: 'NONE' });
  });

  it('is FINISH with FINISHED from the end of the crawl after a violation', async () => {
    const site: FakeSite = { [START_PATH]: { links: ['/a.html', '/b.html'] }, '/a.html': { violations: 1 }, '/b.html': {} };
    const { harness, recorder } = checkpointHarness({ site });

    const concluded = await concludedRun(harness);

    expect(concluded.result?.run.runStatus).toBe('ABORTED_BY_SAFETY');
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(checkpoint.executions.at(-1)?.endReason).toBe('STOPPED_BY_SAFETY_VIOLATION');
    // 巡回の終わりの値: 違反の後の URL は SKIPPED（最後に書いた状態の保存の後に変わった値）。
    expect(checkpoint.frontier.entries.map(({ state, skipReason }) => [state, skipReason])).toEqual([
      ['AUDITED', null],
      ['AUDITED', null],
      ['SKIPPED', SAFETY_VIOLATION_ABORT_SKIP],
    ]);
    expect(checkpoint.completedPageIds).toEqual(recorder.states().at(-1)?.completedPageIds);
    expect(checkpoint.progress).toMatchObject({ safetyViolationDetected: true, stoppedBySafetyViolation: true, pagesStarted: 2 });
    expect(decideRunResumption(checkpoint)).toBe('NOT_RESUMABLE');
  });

  it('is FINISH with FINISHED from the last written checkpoint after a violation and a failed save', async () => {
    const site: FakeSite = { [START_PATH]: { links: ['/a.html', '/b.html'] }, '/a.html': { violations: 1 }, '/b.html': {} };
    // /a.html のページの保存に失敗する（最後に書けた保存は、開始のページの後の状態の保存）。
    const { harness, recorder } = checkpointHarness({ site }, { failPageAt: 2 });

    const concluded = await concludedRun(harness);

    expect(concluded.result?.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(codesOf(concluded.result?.run.incompleteReasons ?? [])).toEqual(['SAFETY_VIOLATION_ABORT', 'CHECKPOINT_WRITE_FAILED']);
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    const lastWritten = recorder.states().at(-1) as RunCheckpoint;
    expect(lastWritten.completedPageIds).toHaveLength(1);
    expect(checkpointContent(checkpoint)).toEqual(checkpointContent(lastWritten));
    expect(decideRunResumption(checkpoint)).toBe('NOT_RESUMABLE');
  });

  it('is ABANDON after a violation and a failed save when no checkpoint was written', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE, environmentViolations: 1 }, { failStateAt: 1 });

    const concluded = await concludedRun(harness);

    expect(concluded.result?.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state']);
    expect(concluded.conclusion).toEqual({ action: 'ABANDON' });
    expect(Object.isFrozen(concluded.conclusion)).toBe(true);
  });

  it.each([
    ['a page checkpoint', { failPageAt: 1 }],
    ['a state checkpoint', { failStateAt: 2 }],
  ] as const)('is ABANDON when %s failed in this execution (the saved state stays as it was)', async (_name, recorderOptions) => {
    const concluded = await concludedRun(checkpointHarness({ site: CHECKPOINT_SITE }, recorderOptions).harness);

    expect(concluded.result?.run.runStatus).toBe('PARTIAL');
    expect(concluded.conclusion).toEqual({ action: 'ABANDON' });
  });

  it('is ABANDON when PREFLIGHT fails in a resumed execution (the saved state stays as it was)', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });

    const concluded = await concludedRun(resumedHarness({ site: CHECKPOINT_SITE, preflightOk: false }, resumeInputAfter(uninterrupted, 1)).harness);

    expect(concluded.result?.run.runStatus).toBe('FAILED');
    expect(concluded.conclusion).toEqual({ action: 'ABANDON' });
  });

  it('is FINISH with FINISHED and an empty crawl record when PREFLIGHT fails in a new Run', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE, preflightOk: false });

    const concluded = await concludedRun(harness);

    expect(concluded.result?.run.runStatus).toBe('FAILED');
    expect(recorder.states()).toEqual([]);
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    // COV-4: 巡回の記録は、待ち行列の書き出し（空）も持つ。
    // COV-4 の区切り 3: 監査した開いた状態の構造の鍵（空）も持つ。
    expect(checkpoint.frontier).toEqual(new CrawlFrontier(undefined, new IdAllocator()).snapshot());
    expect(checkpoint.allocator).toEqual(new IdAllocator().snapshot());
    expect(checkpoint.completedPageIds).toEqual([]);
    expect(checkpoint.siteMetadata).toBeNull();
    // ページの外の Ledger は、この実行のすべての Ledger（PREFLIGHT の1つ。Browser がないので、環境の事実の Ledger はない）。
    expect(checkpoint.safetyLedgerSnapshots).toHaveLength(1);
    expect(checkpoint.progress).toEqual({
      reasons: [{ code: 'PREFLIGHT_FAILED', detail: 'BROWSER_LAUNCH' }],
      retries: [],
      safetyViolationDetected: false,
      stoppedBySafetyViolation: false,
      unhandledFailures: 0,
      guardEnabled: false,
      preflightFailed: true,
      pagesStarted: 0,
    });
    expect(decideRunResumption(checkpoint)).toBe('NOT_RESUMABLE');
  });

  it.each([
    ['the runtime limit', 'STOPPED_BY_RUNTIME_LIMIT', (): Omit<HarnessOptions, 'site'> => ({ config: { crawl: { maxRuntimeMs: 5 } } })],
    ['the stop signal', 'STOPPED_BY_SIGNAL', (controller: AbortController): Omit<HarnessOptions, 'site'> => ({ stopSignal: controller.signal })],
  ] as const)('is FINISH with STOPPED when the execution stopped at %s (%s), and the checkpoint is resumable', async (_name, endReason, options) => {
    const controller = new AbortController();
    const { harness } = checkpointHarness({ site: stoppingSite(controller), ...options(controller) });

    const concluded = await concludedRun(harness);

    expect(concluded.result?.run.runStatus).toBe('PARTIAL');
    const checkpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    expect(checkpoint.executions.at(-1)?.endReason).toBe(endReason);
    expect(decideRunResumption(checkpoint)).toBe('RESUME');
  });

  it.each([
    ['COMPLETE', {}],
    ['PARTIAL', { config: { crawl: { maxPages: 2 } } }],
  ] as const)('is FINISH with FINISHED otherwise (a %s Run)', async (runStatus, options) => {
    const concluded = await concludedRun(checkpointHarness({ site: CHECKPOINT_SITE, ...options }).harness);

    expect(concluded.result?.run.runStatus).toBe(runStatus);
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(checkpoint.executions.at(-1)?.endReason).toBe('COMPLETED');
    expect(decideRunResumption(checkpoint)).toBe('NOT_RESUMABLE');
  });

  it('is ABANDON when run() rejects with an unexpected exception after the session started, and NONE before it started', async () => {
    const started = checkpointHarness({ site: CHECKPOINT_SITE, environmentThrows: true });
    const afterStart = await concludedRun(started.harness);
    const beforeStart = await concludedRun(checkpointHarness({ site: CHECKPOINT_SITE, clock: () => new Date(Number.NaN) }).harness);
    const withoutSession = await concludedRun(createHarness({ site: CHECKPOINT_SITE, environmentThrows: true }));

    expect(afterStart.error).toBeInstanceOf(Error);
    expect(started.recorder.session.start).toHaveBeenCalledOnce();
    expect(afterStart.conclusion).toEqual({ action: 'ABANDON' });
    expect(beforeStart.error).toBeInstanceOf(Error);
    expect(beforeStart.conclusion).toEqual({ action: 'NONE' });
    expect(withoutSession.error).toBeInstanceOf(Error);
    expect(withoutSession.conclusion).toEqual({ action: 'NONE' });
  });

  // R7c（中断した Run の再開の設計書 4.10 の Important-1 の (b)）: `FINISH` の「出力の書き出しに失敗しても `finish` を行う」かどうかは、
  // `decideRunCheckpointConclusion` の判定の値を、そのまま写す（Run Coordinator は決めない）。判定は、Run Status が `ABORTED_BY_SAFETY` の
  // ときだけ真（巡回の終わりの値でも、最後に書けた保存の値でも）。
  it.each([
    ['a violation (the end of the crawl)', true, (): ReturnType<typeof checkpointHarness> => checkpointHarness({
      site: { [START_PATH]: { links: ['/a.html', '/b.html'] }, '/a.html': { violations: 1 }, '/b.html': {} },
    })],
    ['a violation and a failed save (the last written checkpoint)', true, (): ReturnType<typeof checkpointHarness> => checkpointHarness(
      { site: { [START_PATH]: { links: ['/a.html', '/b.html'] }, '/a.html': { violations: 1 }, '/b.html': {} } },
      { failPageAt: 2 },
    )],
    ['a complete Run', false, (): ReturnType<typeof checkpointHarness> => checkpointHarness({ site: CHECKPOINT_SITE })],
    ['the page limit', false, (): ReturnType<typeof checkpointHarness> => checkpointHarness({
      site: CHECKPOINT_SITE,
      config: { crawl: { maxPages: 2 } },
    })],
    ['a new Run whose PREFLIGHT failed', false, (): ReturnType<typeof checkpointHarness> => checkpointHarness({
      site: CHECKPOINT_SITE,
      preflightOk: false,
    })],
    ['the runtime limit (STOPPED)', false, (): ReturnType<typeof checkpointHarness> => checkpointHarness({
      site: stoppingSite(new AbortController()),
      config: { crawl: { maxRuntimeMs: 5 } },
    })],
  ] as const)('copies finishEvenIfOutputFails of the decision to FINISH: %s gives %s', async (_name, expected, harnessOf) => {
    const concluded = await concludedRun(harnessOf().harness);

    expect(concluded.conclusion.action).toBe('FINISH');
    if (concluded.conclusion.action !== 'FINISH') {
      return;
    }
    expect(concluded.conclusion.finishEvenIfOutputFails).toBe(expected);
    expect(concluded.conclusion.finishEvenIfOutputFails).toBe(concluded.result?.run.runStatus === 'ABORTED_BY_SAFETY');
    expect(Object.isFrozen(concluded.conclusion)).toBe(true);
  });

  it('copies finishEvenIfOutputFails for the stop signal (STOPPED) as false', async () => {
    const controller = new AbortController();
    const concluded = await concludedRun(checkpointHarness({ site: stoppingSite(controller), stopSignal: controller.signal }).harness);

    expect(concluded.conclusion).toMatchObject({ action: 'FINISH', finishEvenIfOutputFails: false });
    expect(finishCheckpointOf(concluded.conclusion).state).toBe('STOPPED');
  });

  it('uses the last written checkpoint when the one from the end of the crawl is not consistent (an exception after a page was finished)', async () => {
    // /a.html の監査を終えた（`markFinished` の）後、Link の取り出しで例外が起き、/a.html のページの保存を書かずに巡回が止まる。
    const site: FakeSite = { [START_PATH]: { links: ['/a.html', '/b.html'] }, '/a.html': { malformedLinks: true }, '/b.html': {} };
    const { harness, recorder } = checkpointHarness({ site });

    const concluded = await concludedRun(harness);

    expect(concluded.result?.run.incompleteReasons).toContainEqual({ code: 'UNHANDLED_FAILURE', detail: expect.stringContaining('run-crawl') });
    expect(concluded.result?.pages.map(({ status }) => status)).toEqual(['AUDITED', 'AUDITED', 'SKIPPED']);
    expect(recorder.pages()).toHaveLength(1);
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(checkpointContent(checkpoint)).toEqual(checkpointContent(recorder.states().at(-1) as RunCheckpoint));
  });
});

// R7b（中断した Run の再開の設計書 4.10 の DEF-022、4.3.2）: 再開した実行で PREFLIGHT に失敗した場合。巡回の記録と採番器は、PREFLIGHT の前に
// 保存から作り直すので、巡回を行わなくても、その実行の出力には、前の回までに終わったページの結果が入り、残りの URL（待ち行列のもの。保存の
// 時点で待ち行列に戻したものを含む）は、理由 `PREFLIGHT_FAILED`（`detail` は `null`）の SKIPPED になる。Run の理由の `PREFLIGHT_FAILED`
// （この実行の PREFLIGHT の失敗。`detail` は失敗した項目）は1件。違反がなければ、保存の終わり方は `ABANDON`（保存の状態を変えない）。違反が
// あれば `FINISH`・`FINISHED` で、最後の状態の保存の巡回の記録と終わったページの ID にも、前の回までのページが入る。
describe('RunCoordinator: a resumed execution whose PREFLIGHT fails keeps the pages finished before it (resumable run design 4.10 DEF-022, R7b)', () => {
  const PREFLIGHT_FAILED_SKIP: IncompleteReason = { code: 'PREFLIGHT_FAILED', detail: null };
  /** 偽の PREFLIGHT の失敗の Run の理由（失敗した項目は、既定の `BROWSER_LAUNCH`）。 */
  const PREFLIGHT_FAILED_RUN_REASON: IncompleteReason = { code: 'PREFLIGHT_FAILED', detail: 'BROWSER_LAUNCH' };
  /** 開始のページと /a.html（再試行したページ）を終えた後に中断するサイト。どちらのページも Finding を持つ。 */
  const SITE: FakeSite = {
    [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'], finding: true },
    '/a.html': { attempts: [{ outcome: 'TIMEOUT' }], finding: true },
    '/b.html': {},
    '/c.html': {},
  };
  /** 中断する前に終えたページの数（開始のページと /a.html）。 */
  const FINISHED_PAGES = 2;

  it.each([
    ['the state saved before the process ended (the rest is QUEUED)', false],
    ['the final state of an execution stopped by the signal (the rest is SKIPPED with RUN_INTERRUPTED, and goes back to the queue)', true],
  ] as const)('puts the finished pages and the rest SKIPPED with PREFLIGHT_FAILED into the Run, is FAILED and ABANDON, resumed from %s', async (_name, stopped) => {
    const uninterrupted = await recordedRun({ site: SITE });
    const saved = savedStateAfter(uninterrupted, FINISHED_PAGES);
    const frontier = {
      entries: saved.frontier.entries.map((entry) => (stopped && entry.state === 'QUEUED'
        ? { ...entry, state: 'SKIPPED' as const, skipReason: RUN_INTERRUPTED_SKIP }
        : entry)),
    };
    const stoppedExecution = { ...saved.executions[0], finishedAt: saved.savedAt, endReason: 'STOPPED_BY_SIGNAL' as const };
    const resumeFrom = resumeInputAfter(uninterrupted, FINISHED_PAGES, stopped
      ? { state: 'STOPPED', frontier, executions: [stoppedExecution] }
      : {});
    expect(checkRunCheckpointConsistency(resumeFrom.checkpoint)).toEqual({ ok: true });
    expect(decideRunResumption(resumeFrom.checkpoint)).toBe('RESUME');
    const { harness, recorder } = resumedHarness({ site: SITE, preflightOk: false }, resumeFrom);

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    // 巡回は行わない（Page Auditor を作らず、robots.txt と sitemap.xml も取得しない）。保存もしない。
    expect(harness.world.createdAuditors).toEqual([]);
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start']);
    // 前の回までに終わったページの結果（開始のページの robots.txt と sitemap.xml の Evidence と、/a.html の再試行の前の試行の Evidence を
    // 含む）は、中断しなかった Run と同じ。残りの URL は、中断しなかった Run と同じページの ID で、理由 PREFLIGHT_FAILED の SKIPPED。
    expect(result.pages.map(({ pageId }) => pageId)).toEqual(uninterrupted.result.pages.map(({ pageId }) => pageId));
    expect(result.pages.slice(0, FINISHED_PAGES)).toEqual(uninterrupted.result.pages.slice(0, FINISHED_PAGES));
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'SKIPPED', [PREFLIGHT_FAILED_SKIP]],
      ['/c.html', 'SKIPPED', [PREFLIGHT_FAILED_SKIP]],
    ]);
    expect(result.findings).toEqual(uninterrupted.result.pages.slice(0, FINISHED_PAGES).flatMap(({ findings }) => findings));
    expect(result.findings).toHaveLength(FINISHED_PAGES);
    expect(result.run.retries).toEqual(uninterrupted.result.run.retries);
    expect(result.run.retries).toHaveLength(1);
    expect(result.run).toMatchObject({ discoveredPageCount: 4, auditedPageCount: FINISHED_PAGES, skippedPageCount: 2 });
    // Run の理由の PREFLIGHT_FAILED は、この実行の PREFLIGHT の失敗の1件だけ（RUN_INTERRUPTED も残らない）。Run Status は、`preflightFailed`
    // から `deriveRunStatus` が FAILED と導く。
    expect(result.run.incompleteReasons).toEqual([PREFLIGHT_FAILED_RUN_REASON]);
    expect(result.statusInput.preflightFailed).toBe(true);
    expect(result.run.runStatus).toBe('FAILED');
    expect(deriveRunStatus(result.statusInput)).toBe('FAILED');
    expect(result.run.safety.guardEnabled).toBe(false);
    await expectValidRun(result);
    // 違反はないので、保存の状態を変えない（次の起動で、もう一度再開できる）。
    expect(concluded.conclusion).toEqual({ action: 'ABANDON' });
  });

  it.each([
    ['a saved Ledger snapshot (the resume only finalizes the Run)', 'saved'],
    ['the PREFLIGHT Ledger of the resumed execution', 'preflight'],
  ] as const)('is FINISH with FINISHED from the end of the crawl that keeps the finished pages, after a violation in %s', async (_name, violationIn) => {
    const site: FakeSite = violationIn === 'saved' ? { ...SITE, '/a.html': { violations: 1, finding: true } } : SITE;
    const uninterrupted = await recordedRun({ site });
    const resumeFrom = resumeInputAfter(uninterrupted, FINISHED_PAGES);
    const saved = resumeFrom.checkpoint;
    expect(decideRunResumption(saved)).toBe(violationIn === 'saved' ? 'FINALIZE_ONLY' : 'RESUME');
    const { harness, recorder } = resumedHarness(
      { site, preflightOk: false, preflightViolations: violationIn === 'preflight' ? 1 : 0 },
      resumeFrom,
    );

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    expect(harness.world.createdAuditors).toEqual([]);
    expect(recorder.states()).toEqual([]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(deriveRunStatus(result.statusInput)).toBe('ABORTED_BY_SAFETY');
    expect(result.run.safety.invariantViolationCount).toBe(1);
    expect(result.pages.slice(0, FINISHED_PAGES)).toEqual(uninterrupted.result.pages.slice(0, FINISHED_PAGES));
    expect(pageStates(result).slice(FINISHED_PAGES)).toEqual([
      ['/b.html', 'SKIPPED', [PREFLIGHT_FAILED_SKIP]],
      ['/c.html', 'SKIPPED', [PREFLIGHT_FAILED_SKIP]],
    ]);
    // 最後の状態の保存（巡回の終わりの値）は、作り直した巡回の記録（残りを SKIPPED にした後）、採番器、保存の監査を始めたページの数と
    // 終わったページの ID、ページの外の Ledger の snapshot（保存のものと、この実行の PREFLIGHT のもの）、保存の robots.txt と sitemap.xml の
    // Evidence、負荷の記録で作る。スキーマと整合の確かめを通る（`expectFinishCheckpoint`）。
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(checkpoint.completedPageIds).toEqual(saved.completedPageIds);
    expect(checkpoint.completedPageIds).toHaveLength(FINISHED_PAGES);
    expect(checkpoint.frontier.entries.map(({ pageId, state, skipReason }) => [pageId, state, skipReason])).toEqual(
      saved.frontier.entries.map(({ pageId, state }) => (state === 'QUEUED'
        ? [pageId, 'SKIPPED', PREFLIGHT_FAILED_SKIP]
        : [pageId, state, null])),
    );
    expect(checkpoint.frontier.entries.filter(({ state }) => state === 'AUDITED')).toHaveLength(FINISHED_PAGES);
    expect(checkpoint.allocator).toEqual(saved.allocator);
    expect(checkpoint.progress).toMatchObject({ pagesStarted: saved.progress.pagesStarted, preflightFailed: true, guardEnabled: false });
    expect(checkpoint.siteMetadata).toEqual(saved.siteMetadata);
    expect(checkpoint.siteMetadata).not.toBeNull();
    expect(checkpoint.safetyLedgerSnapshots.slice(0, saved.safetyLedgerSnapshots.length)).toEqual(saved.safetyLedgerSnapshots);
    expect(checkpoint.safetyLedgerSnapshots).toHaveLength(saved.safetyLedgerSnapshots.length + 1);
    expect(checkpoint.load).toMatchObject({
      pacer: { navigationCount: saved.load.pacer.navigationCount, totalWaitMs: saved.load.pacer.totalWaitMs },
      meter: saved.load.meter,
    });
    expect(decideRunResumption(checkpoint)).toBe('NOT_RESUMABLE');
  });

  // R8（設計書 4.10 の DEF-022 の、まれな場合。RR2 の指摘4）: 巡回の記録と採番器は、保存のセッションを始める前に作り直す。作り直せない保存
  // （CLI は、R8 の整合の確かめで、壊れた保存として扱うので渡さない）を渡されたら、ロック、後始末（どちらも保存のセッションの `start` が
  // 行う）、PREFLIGHT のどれも行わずに、作り直しの例外で reject し、保存の終わり方は `NONE`（保存を変えない）。
  it.each([
    [
      // L14: 深さの上限は指定したときだけ効き、この Run の設定は指定しないので、作り直せない記録は、負の深さで作る。
      'the crawl frontier (a URL with a negative depth)',
      (saved: RunCheckpoint): Partial<RunCheckpointInput> => ({
        frontier: {
          entries: saved.frontier.entries.map((entry) => (entry.state === 'QUEUED'
            ? { ...entry, depth: -1 }
            : entry)),
        },
      }),
    ],
    [
      'the ID allocator (a sequence beyond the safe integers)',
      (saved: RunCheckpoint): Partial<RunCheckpointInput> => ({
        allocator: { ...saved.allocator, nextPageSequence: Number.MAX_SAFE_INTEGER + 1 },
      }),
    ],
  ] as const)('rejects before the checkpoint session starts, without the lock, the cleanup or PREFLIGHT, and is NONE, when %s cannot be restored', async (_name, change) => {
    const uninterrupted = await recordedRun({ site: SITE });
    const resumeFrom = resumeInputAfter(uninterrupted, FINISHED_PAGES, change(savedStateAfter(uninterrupted, FINISHED_PAGES)));
    expect(decideRunResumption(resumeFrom.checkpoint)).toBe('RESUME');
    const { harness, recorder } = resumedHarness({ site: SITE }, resumeFrom);

    const concluded = await concludedRun(harness);

    expect(concluded.result).toBeNull();
    expect(concluded.error).toBeInstanceOf(RangeError);
    // 保存のセッションを始めない（ロックも後始末もしない）。PREFLIGHT、Browser の起動、環境の記録、robots.txt と sitemap.xml の取得、監査も
    // 行わない。
    expect(recorder.calls).toEqual([]);
    expect(recorder.session.start).not.toHaveBeenCalled();
    expect(harness.preflight).not.toHaveBeenCalled();
    expect(harness.launchBrowser).not.toHaveBeenCalled();
    expect(harness.environment).not.toHaveBeenCalled();
    expect(harness.metadata).not.toHaveBeenCalled();
    expect(harness.world.createdAuditors).toEqual([]);
    expect(concluded.conclusion).toEqual({ action: 'NONE' });
  });
});

describe('RunCoordinator: the final checkpoint holds the values at the end of the crawl (resumable run design 4.3.2, R4b2)', () => {
  it('does not contain the Run reason of a browser close failure', async () => {
    const { harness, recorder } = checkpointHarness({ site: CHECKPOINT_SITE, browserCloseFails: true });

    const concluded = await concludedRun(harness);

    expect(concluded.result?.run.incompleteReasons).toEqual([
      { code: 'UNHANDLED_FAILURE', detail: expect.stringContaining('browser-close') },
    ]);
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(checkpoint.progress.reasons).toEqual([]);
    // 最後のページの後には、巡回の値は変わらない（最後のページの後の状態の保存と、同じ中身）。
    expect(checkpointContent(checkpoint)).toEqual(checkpointContent(recorder.states().at(-1) as RunCheckpoint));
  });

  it('keeps the Finding sequence from before the Cross-page rules, which number their Findings after it', async () => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'], finding: true },
      '/a.html': { finding: true },
      '/b.html': {},
    };
    const { harness, recorder } = checkpointHarness({ site, sitemapUrls: [START_PATH, '/orphan.html'] });

    const concluded = await concludedRun(harness);

    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    const findings = concluded.result?.findings ?? [];
    const pageFindings = findings.filter(({ ruleId }) => ruleId === 'TEST_PAGE_RULE');
    const crossPageFindings = findings.filter(({ ruleId }) => ruleId !== 'TEST_PAGE_RULE');
    expect(pageFindings).toHaveLength(2);
    expect(crossPageFindings.length).toBeGreaterThan(0);
    expect(checkpoint.allocator.nextFindingSequence).toBe(pageFindings.length + 1);
    expect(crossPageFindings[0]?.findingId).toBe(createFindingId(checkpoint.allocator.nextFindingSequence));
    expect(checkpointContent(checkpoint)).toEqual(checkpointContent(recorder.states().at(-1) as RunCheckpoint));
  });
});

describe('RunCoordinator: resuming from the final checkpoint of a stopped execution (resumable run design 3.2, 4.6, R4b2)', () => {
  it('resumes a Run stopped by the signal and gives the same Run as without the stop, with the executions of both', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    const controller = new AbortController();
    const stopped = await recordedRun({ site: stoppingSite(controller), stopSignal: controller.signal });
    const checkpoint = finishCheckpointOf(stopped.harness.coordinator.checkpointConclusion());
    expect(checkpoint.state).toBe('STOPPED');
    expect(decideRunResumption(checkpoint)).toBe('RESUME');
    const { harness } = resumedHarness({ site: CHECKPOINT_SITE }, resumeInputFrom(stopped, checkpoint));

    const concluded = await concludedRun(harness);

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/a.html', '/b.html']);
    const result = concluded.result as AuditRunResult;
    expect(withoutExecutions(result)).toEqual(withoutExecutions(uninterrupted.result));
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SIGNAL', 'COMPLETED']);
    expect(result.run.executions[0]).toEqual(stopped.result.run.executions[0]);
    await expectFinishCheckpoint(concluded, 'FINISHED');
  });

  // Q11 の候補 11: 印のために取得しなかった robots.txt・sitemap.xml は保存に残さず、再開した実行が取得する。
  it('saves no site metadata for a Run stopped before run(), and the resumed execution collects it and gives the same Run as without the stop', async () => {
    const uninterrupted = await recordedRun({ site: CHECKPOINT_SITE });
    const controller = new AbortController();
    controller.abort();
    const stopped = await recordedRun({ site: CHECKPOINT_SITE, stopSignal: controller.signal });
    expect(stopped.harness.metadata).not.toHaveBeenCalled();
    expect(stopped.result.run.runStatus).toBe('PARTIAL');
    const checkpoint = await expectFinishCheckpoint(
      { result: stopped.result, error: null, conclusion: stopped.harness.coordinator.checkpointConclusion() },
      'STOPPED',
    );
    expect(checkpoint.siteMetadata).toBeNull();
    expect(decideRunResumption(checkpoint)).toBe('RESUME');
    const { harness } = resumedHarness({ site: CHECKPOINT_SITE }, resumeInputFrom(stopped, checkpoint));

    const concluded = await concludedRun(harness);

    expect(harness.metadata).toHaveBeenCalledOnce();
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', '/b.html']);
    const result = concluded.result as AuditRunResult;
    expect(withoutExecutions(result)).toEqual(withoutExecutions(uninterrupted.result));
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SIGNAL', 'COMPLETED']);
    await expectFinishCheckpoint(concluded, 'FINISHED');
  });

  // Q11 の候補 11: robots.txt を読み込んだ後、sitemap.xml の前に止める印が付く（取得の途中の止め。P03: sitemap.xml の前は待たない）。読み込まなかったファイルのある取得の結果は
  // 残さず、再開した実行が取得し直す。偽の取得（`metadataObservations`）は、本番と同じく、待ちが投げたファイルを読み込まずに FAILED にする。
  const SITE_METADATA_STOP_OPTIONS = {
    site: CHECKPOINT_SITE,
    config: { crawl: { minNavigationIntervalMs: 1_000 } },
    metadataObservations: [OK_200, OK_200] as const,
  };
  async function stoppedDuringSiteMetadata() {
    const controller = new AbortController();
    const stopped = await recordedRun({
      ...SITE_METADATA_STOP_OPTIONS,
      stopSignal: controller.signal,
      // robots.txt を読み込んだ後に印を付ける。
      afterMetadataNavigation: (kind) => {
        if (kind === 'ROBOTS_TXT') controller.abort();
      },
    });
    const checkpoint = await expectFinishCheckpoint(
      { result: stopped.result, error: null, conclusion: stopped.harness.coordinator.checkpointConclusion() },
      'STOPPED',
    );
    return { stopped, checkpoint };
  }

  it('does not load sitemap.xml after the signal set during the robots.txt and sitemap.xml fetch, and saves no site metadata', async () => {
    const { stopped, checkpoint } = await stoppedDuringSiteMetadata();
    const { harness, result } = stopped;

    expect(harness.world.metadataNavigations).toEqual(['ROBOTS_TXT']);
    expect(harness.world.metadataWaitErrors).toHaveLength(1);
    expect(harness.world.auditCalls).toEqual([]);
    expect(pageStates(result)).toEqual([[START_PATH, 'SKIPPED', [RUN_INTERRUPTED_SKIP]]]);
    expect(result.pages[0]?.evidence.filter(({ type }) => type === 'metadata')).toEqual([]);
    expect(result.run.incompleteReasons).toEqual([RUN_INTERRUPTED_SKIP]);
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(checkpoint.siteMetadata).toBeNull();
    expect(decideRunResumption(checkpoint)).toBe('RESUME');
    await expectValidRun(result);
  });

  it('counts only robots.txt as a load of the Run stopped during that fetch', async () => {
    const { stopped, checkpoint } = await stoppedDuringSiteMetadata();

    // sitemap.xml の前に止めたので、読み込みは robots.txt の 1 回だけ（読み込まなかったファイルを数えない）。
    expect(stopped.result.run.load.navigationCount).toBe(1);
    expect(checkpoint.load.pacer.navigationCount).toBe(1);
  });

  it('saves the Evidence sequence of before the fetch when the fetch stopped during it was discarded', async () => {
    const { checkpoint } = await stoppedDuringSiteMetadata();

    // 捨てた取得が使った番号（robots.txt と sitemap.xml の 2 つ）を、保存の採番器に残さない。
    expect(checkpoint.allocator.nextEvidenceSequence).toBe(1);
  });

  it('collects robots.txt and sitemap.xml again when resuming a Run stopped during that fetch, and gives the same Run as without the stop', async () => {
    const uninterrupted = await recordedRun(SITE_METADATA_STOP_OPTIONS);
    const { stopped, checkpoint } = await stoppedDuringSiteMetadata();
    const { harness } = resumedHarness(SITE_METADATA_STOP_OPTIONS, resumeInputFrom(stopped, checkpoint));

    const concluded = await concludedRun(harness);

    expect(harness.metadata).toHaveBeenCalledOnce();
    expect(harness.world.metadataNavigations).toEqual(['ROBOTS_TXT', 'SITEMAP_XML']);
    const result = concluded.result as AuditRunResult;
    expect(metadataEvidenceIdsOf(result)).toEqual(['EV-META-000001', 'EV-META-000002']);
    expect(withoutExecutionsAndLoad(result)).toEqual(withoutExecutionsAndLoad(uninterrupted.result));
    // 読み込みの記録は実際の要求の累計（止めた実行の robots.txt の 1 回を含む）。
    expect(result.run.load.navigationCount).toBe(uninterrupted.result.run.load.navigationCount + 1);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SIGNAL', 'COMPLETED']);
    const finished = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(finished.siteMetadata?.records.map(({ payload }) => payload.outcome)).toEqual(['OK', 'OK']);
    await expectValidRun(result);
  });

  it('reports maxRuntimeReached of the last execution only: false when the resumed execution finished every page', async () => {
    const options = { site: starSite(3, { durationMs: 1_000 }), config: { crawl: { maxRuntimeMs: 1_500 } } };
    const stopped = await recordedRun(options);
    expect(stopped.result.run.crawlLimits.maxRuntimeReached).toBe(true);
    const checkpoint = finishCheckpointOf(stopped.harness.coordinator.checkpointConclusion());
    expect(checkpoint.state).toBe('STOPPED');
    const { harness } = resumedHarness(options, resumeInputFrom(stopped, checkpoint));

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    expect(harness.world.auditCalls).toHaveLength(1);
    expect(result.run.runStatus).toBe('COMPLETE');
    expect(result.run.crawlLimits).toEqual(NO_CRAWL_LIMITS);
    expect(result.run.incompleteReasons).toEqual([]);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_RUNTIME_LIMIT', 'COMPLETED']);
    await expectFinishCheckpoint(concluded, 'FINISHED');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// SU3a（サイトが応答しないときに Run を止める設計書 3.2、3.2.1、3.3）: Run Coordinator は、ページの結果のサイトの不調の印
// （`PageAuditOutcome.siteUnavailableDetail`）を受けて、Run を再開できる状態で止める。不調のページは保存せずに、理由 `SITE_UNAVAILABLE`
// （`detail` は不調の詳細）の SKIPPED にし、再開で監査し直す。残りの URL は、理由 `SITE_UNAVAILABLE`（`detail` は `null`）の SKIPPED にする。
// 前の実行で止まるきっかけになったページが、また不調の印を返したら、普通の結果として保存して止める（同じページで止まり続けないため）。
// ---------------------------------------------------------------------------------------------------------------

/** 5つのページ（開始のページが、4つのページにリンクする）。監査の順は、開始のページ、/a.html、/b.html、/c.html、/d.html。 */
const UNAVAILABILITY_SITE: FakeSite = {
  [START_PATH]: { links: ['/a.html', '/b.html', '/c.html', '/d.html'] },
  '/a.html': {},
  '/b.html': {},
  '/c.html': {},
  '/d.html': {},
};

/** 偽の Page Auditor が返す、サイトの不調の詳細（Desktop の Passive の読み込みの、応答のない時間切れ。形は `siteUnavailableDetail` のもの）。 */
const DESKTOP_PASSIVE_TIMEOUT = 'desktop:passive:TIMEOUT';

/** Desktop の読み込みが時間切れ（`NAVIGATION_FAILED:TIMEOUT`。不調の印がなければ、再試行の対象）で、サイトの不調の印を返す試行。 */
const UNAVAILABLE_ATTEMPT: AttemptSpec = { outcome: 'TIMEOUT', detail: 'TIMEOUT', siteUnavailableDetail: DESKTOP_PASSIVE_TIMEOUT };

/** 読み込みの時間切れの理由（偽の Page Auditor が、時間切れの試行のビューポートに付ける理由）。 */
const NAVIGATION_TIMEOUT_REASON: IncompleteReason = { code: 'NAVIGATION_FAILED', detail: 'TIMEOUT' };

/** 1 ページにつき確かめ直す回数の上限（待ちの段階の数。SU6。設計書 3.6.2）。 */
const MAX_RECHECKS = SITE_UNAVAILABLE_RECHECK_DELAYS_MS.length;

/** `value` を `count` 個並べた配列。 */
const repeated = <T>(value: T, count: number): T[] => Array.from({ length: count }, () => value);

/** 1 回目と、最大の回数の確かめ直しのすべてで、サイトの不調の印を返す試行の並び（「不調で止まる」場面）。 */
const ALWAYS_UNAVAILABLE_ATTEMPTS: readonly AttemptSpec[] = repeated(UNAVAILABLE_ATTEMPT, MAX_RECHECKS + 1);

/**
 * `UNAVAILABILITY_SITE` のうち、`path` のページだけを `spec` にしたサイト。既定は、1 回目と最大の回数の確かめ直しのすべてで、サイトの不調の
 * 印を返すページ（SU6 で、捨てたページを最大 4 回確かめ直すようになったので、「不調で止まる」場面は、5 回とも不調のページで作る。
 * 設計書 3.6.2）。
 */
function unavailableAt(path: string, spec: FakePageSpec = { attempts: ALWAYS_UNAVAILABLE_ATTEMPTS }): FakeSite {
  return { ...UNAVAILABILITY_SITE, [path]: spec };
}

/** 1 回目と、最大の回数の確かめ直しの、すべての試行の番号（1〜5）。 */
const ALL_ATTEMPTS: readonly number[] = Array.from({ length: MAX_RECHECKS + 1 }, (_, index) => 1 + index);

/** 止まるきっかけのページの理由（`SITE_UNAVAILABLE`。`detail` は、ページの結果の不調の詳細）。Run の理由も、同じ形である。 */
const siteUnavailableTrigger = (detail: string): IncompleteReason => ({ code: SITE_UNAVAILABLE_SKIP_REASON.code, detail });

/** 状態の保存の巡回の記録の、URL ごとの状態と理由（発見の順）。 */
const frontierStates = (checkpoint: RunCheckpoint) =>
  checkpoint.frontier.entries.map(({ url, state, skipReason }) => [pathOf(url), state, skipReason] as const);

describe('RunCoordinator: stopping the Run on site unavailability (site unavailability design 3.2, 3.3, SU3a)', () => {
  it('skips the unavailable page with its detail without saving it, saves the state, skips the rest, and stops resumable', async () => {
    const reports: RunProgressReport[] = [];
    // 5 回の試行とも不調（最大の回数の確かめ直し（SU6）でも不調で、止まる場面）。
    const site = unavailableAt('/b.html', { attempts: ALWAYS_UNAVAILABLE_ATTEMPTS, blockedPosts: 2 });
    const { harness, recorder } = checkpointHarness({ site, onProgress: (report) => reports.push(report) });

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    // /b.html（3ページ目）で不調を検知した後は、最大 4 回確かめ直し（SU6）、また不調なら新しいページを始めない。
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', ...repeated('/b.html', MAX_RECHECKS + 1)]);
    // 不調のページは、ページの結果を捨てて（Evidence も残さない）、理由 SITE_UNAVAILABLE（detail は不調の詳細）の SKIPPED にする。
    // 残りは、理由 SITE_UNAVAILABLE（detail は null）の SKIPPED。
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]],
      ['/c.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
      ['/d.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
    ]);
    expect(result.pages[2]?.evidence).toEqual([]);
    // Run の理由は SITE_UNAVAILABLE の1件（detail は不調の詳細）。上限ではない。SKIPPED のページがあるので PARTIAL。
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    expect(Object.isFrozen(result.run.incompleteReasons[0])).toBe(true);
    expect(result.run.crawlLimits).toEqual(NO_CRAWL_LIMITS);
    expect(result.statusInput.crawlLimitReached).toBe(false);
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(deriveRunStatus(result.statusInput)).toBe('PARTIAL');
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE']);
    // 不調のページの保存はせず、その後に状態を保存する（捨てた試行ごとに。SU5、SU6）。
    expect(recorder.calls.map(({ kind, auditCalls }) => [kind, auditCalls])).toEqual([
      ['start', 0],
      ['state', 0],
      ['page', 1],
      ['state', 1],
      ['page', 2],
      ['state', 2],
      ...ALL_ATTEMPTS.map((attempt) => ['state', 2 + attempt]),
    ]);
    const pageIds = result.pages.map(({ pageId }) => pageId);
    expect(recorder.pages().map(({ pageId }) => pageId)).toEqual(pageIds.slice(0, 2));
    const states = recorder.states();
    expect(states).toHaveLength(3 + MAX_RECHECKS + 1);
    const beforeDiscard = states[2] as RunCheckpoint;
    const afterDiscards = states.slice(3) as RunCheckpoint[];
    const afterFirstDiscard = afterDiscards[0] as RunCheckpoint;
    const afterDiscard = afterDiscards.at(-1) as RunCheckpoint;
    // 捨てた後の状態の保存（1 回目の後も、各確かめ直しの後も）: 終わったページは2つ、監査を始めたページの数は2（不調のページを数えない）、
    // 保存の理由は空。巡回の記録では、不調のページは理由 SITE_UNAVAILABLE（detail あり）の SKIPPED（待っている間に止まっても残る）。
    expect(afterDiscards).toHaveLength(MAX_RECHECKS + 1);
    for (const state of afterDiscards) {
      expect(state.completedPageIds).toEqual(pageIds.slice(0, 2));
      expect(state.progress).toMatchObject({ pagesStarted: 2, reasons: [] });
      expect(frontierStates(state)).toEqual([
        [START_PATH, 'AUDITED', null],
        ['/a.html', 'AUDITED', null],
        ['/b.html', 'SKIPPED', siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)],
        ['/c.html', 'QUEUED', null],
        ['/d.html', 'QUEUED', null],
      ]);
      await expect(validateArtifact('checkpoint', JSON.parse(JSON.stringify(state)))).resolves.toEqual({ ok: true });
      expect(checkRunCheckpointConsistency(state)).toEqual({ ok: true });
    }
    // 不調のページの Ledger（試行ごとに Desktop と Mobile の2つ。Desktop は、遮断した POST を2件記録した）は、ページの外の Ledger の
    // snapshot として状態の保存に入り、Run の Safety の集計にも入る。
    const outsideBefore = beforeDiscard.safetyLedgerSnapshots;
    expect(afterFirstDiscard.safetyLedgerSnapshots.slice(0, outsideBefore.length)).toEqual(outsideBefore);
    expect(afterFirstDiscard.safetyLedgerSnapshots.slice(outsideBefore.length).map(({ blockedRequests }) => blockedRequests.length))
      .toEqual([2, 0]);
    expect(afterDiscard.safetyLedgerSnapshots.slice(0, outsideBefore.length)).toEqual(outsideBefore);
    expect(afterDiscard.safetyLedgerSnapshots.slice(outsideBefore.length).map(({ blockedRequests }) => blockedRequests.length))
      .toEqual(repeated([2, 0], MAX_RECHECKS + 1).flat());
    expect(result.run.safety.blockedActions.requests).toBe(2 * (MAX_RECHECKS + 1));
    // 進み具合は、監査を終えたページ（開始のページと /a.html）の後だけ伝える（不調のページは数えない）。
    expect(reports.map(({ pagesFinished, pagesDiscovered }) => [pagesFinished, pagesDiscovered])).toEqual([[1, 5], [2, 5]]);
    // 最後の状態の保存は STOPPED（再開できる）。終わり方は STOPPED_BY_SITE_UNAVAILABLE。保存の理由には SITE_UNAVAILABLE を入れない。
    const checkpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    expect(checkpoint.executions.at(-1)?.endReason).toBe('STOPPED_BY_SITE_UNAVAILABLE');
    expect(checkpoint.progress).toMatchObject({ pagesStarted: 2, reasons: [] });
    expect(checkpoint.completedPageIds).toEqual(pageIds.slice(0, 2));
    expect(frontierStates(checkpoint).slice(2)).toEqual([
      ['/b.html', 'SKIPPED', siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)],
      ['/c.html', 'SKIPPED', SITE_UNAVAILABLE_SKIP_REASON],
      ['/d.html', 'SKIPPED', SITE_UNAVAILABLE_SKIP_REASON],
    ]);
    expect(decideRunResumption(checkpoint)).toBe('RESUME');
    await expectValidRun(result);
  });

  it('does not discover the links of the discarded page, even when its Desktop collected them before the unavailability', async () => {
    const DESKTOP_INTERACTION_TIMEOUT = 'desktop:interaction:TIMEOUT';
    // 対照: 不調の印がなければ、/b.html の Link（/from-b.html）を発見して監査する。
    const available = await createHarness({ site: unavailableAt('/b.html', { links: ['/from-b.html'] }) }).coordinator.run();
    expect(available.pages.map(({ pageUrl }) => pathOf(pageUrl))).toContain('/from-b.html');
    const harness = createHarness({
      site: unavailableAt('/b.html', {
        links: ['/from-b.html'],
        attempts: repeated({ outcome: 'OK', siteUnavailableDetail: DESKTOP_INTERACTION_TIMEOUT }, MAX_RECHECKS + 1),
      }),
    });

    const result = await harness.coordinator.run();

    // 偽の Page Auditor は、/b.html の Desktop の Link の Evidence を返した（Interaction で不調を検知した形）。
    expect(harness.world.auditOutcomes[2]?.result.evidence.filter(({ type }) => type === 'link')).toHaveLength(1);
    expect(result.pages.map(({ pageUrl }) => pathOf(pageUrl))).toEqual([START_PATH, '/a.html', '/b.html', '/c.html', '/d.html']);
    expect(result.run.discoveredPageCount).toBe(5);
    expect(pageStates(result)[2]).toEqual(['/b.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_INTERACTION_TIMEOUT)]]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_INTERACTION_TIMEOUT)]);
  });

  it('does not retry a page with the unavailability mark, even when its Desktop is a retryable NAVIGATION_FAILED:TIMEOUT (3.3)', async () => {
    // SU5 の後: 不調の印のある試行の後は、再試行（試行 2）ではなく、待ってからの確かめ直し（また試行 1）になる。
    const sleeps: number[] = [];
    const harness = createHarness({
      site: unavailableAt('/b.html', { attempts: [UNAVAILABLE_ATTEMPT, { outcome: 'OK' }] }),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    const result = await harness.coordinator.run();

    expect(harness.world.auditOutcomes[2]?.result.viewports.desktop.incompleteReasons).toEqual([NAVIGATION_TIMEOUT_REASON]);
    expect(RETRYABLE_NAVIGATION_FAILURE_DETAILS).toContain(NAVIGATION_TIMEOUT_REASON.detail);
    expect(harness.world.auditCalls.map(({ url, attempt }) => [pathOf(url), attempt?.attempt])).toEqual([
      [START_PATH, 1],
      ['/a.html', 1],
      ['/b.html', 1],
      ['/b.html', 1],
      ['/c.html', 1],
      ['/d.html', 1],
    ]);
    expect(sleeps).toEqual(SITE_UNAVAILABLE_RECHECK_DELAYS_MS.slice(0, 1));
    expect(result.run.retries).toEqual([]);
    expect(pageStates(result)[2]).toEqual(['/b.html', 'AUDITED', []]);

    // 対照: 不調の印がなければ、同じ時間切れ（応答を受けた後の時間切れ）は、今のとおり1回だけ再試行する。
    const retried = createHarness({ site: unavailableAt('/b.html', { attempts: [{ outcome: 'TIMEOUT', detail: 'TIMEOUT' }, { outcome: 'OK' }] }) });
    const retriedResult = await retried.coordinator.run();
    expect(retried.world.auditCalls.filter(({ url }) => pathOf(url) === '/b.html').map(({ attempt }) => attempt?.attempt)).toEqual([1, 2]);
    expect(retriedResult.run.retries).toHaveLength(1);
    expect(retriedResult.run.runStatus).toBe('COMPLETE');
  });

  it('drops the retry record and the Evidence of the earlier attempt when the retry returns the unavailability mark', async () => {
    const SECOND_ATTEMPT_DETAIL = 'mobile:passive:HTTP 503';
    const unavailable503: AttemptSpec = { outcome: 'OK', httpStatus: 503, siteUnavailableDetail: SECOND_ATTEMPT_DETAIL };
    // 3 回目からの監査は、確かめ直し（SU5、SU6）。最大の回数まで不調なので、止まる。
    const site = unavailableAt('/b.html', { attempts: [{ outcome: 'TIMEOUT', detail: 'TIMEOUT' }, ...repeated(unavailable503, MAX_RECHECKS + 1)] });
    const { harness, recorder } = checkpointHarness({ site });

    const result = await harness.coordinator.run();

    // 1回目の試行は、不調の印のない時間切れなので、今のとおり再試行する。2回目の試行が、不調の印を返す。各確かめ直し（試行 1）も不調。
    expect(harness.world.auditCalls.filter(({ url }) => pathOf(url) === '/b.html').map(({ attempt }) => attempt?.attempt))
      .toEqual([1, 2, ...repeated(1, MAX_RECHECKS)]);
    const [, , firstAttempt, secondAttempt] = harness.world.auditOutcomes;
    const discardedIds = [...(firstAttempt?.result.evidence ?? []), ...(secondAttempt?.result.evidence ?? [])]
      .map(({ evidenceId }) => evidenceId);
    expect(discardedIds.length).toBeGreaterThan(0);
    // ページは、2回目の試行の不調の詳細の SKIPPED。再試行の記録と、再試行の前の試行の Evidence は、Run にも状態の保存にも残らない。
    expect(pageStates(result)[2]).toEqual(['/b.html', 'SKIPPED', [siteUnavailableTrigger(SECOND_ATTEMPT_DETAIL)]]);
    expect(result.run.retries).toEqual([]);
    expect(result.pages.flatMap(({ evidence }) => evidence).filter(({ evidenceId }) => discardedIds.includes(evidenceId))).toEqual([]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(SECOND_ATTEMPT_DETAIL)]);
    expect(recorder.states().at(-1)?.progress.retries).toEqual([]);
    await expectValidRun(result);
  });

  it('saves the unavailable page as an ordinary result and stops for the violation when the page also recorded a violation (the violation comes first)', async () => {
    const { harness, recorder } = checkpointHarness({ site: unavailableAt('/b.html', { attempts: [UNAVAILABLE_ATTEMPT], violations: 1 }) });

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'FAILED', [NAVIGATION_TIMEOUT_REASON]],
      ['/c.html', 'SKIPPED', [SAFETY_VIOLATION_ABORT_SKIP]],
      ['/d.html', 'SKIPPED', [SAFETY_VIOLATION_ABORT_SKIP]],
    ]);
    // 不調のページは捨てずに、普通の結果として保存する（違反の Evidence をページに残す）。監査を始めたページにも数える。
    expect(result.pages[2]).toEqual({ ...harness.world.auditOutcomes[2]?.result, executionIndex: 0 });
    const pageIds = result.pages.map(({ pageId }) => pageId);
    expect(recorder.pages().map(({ pageId }) => pageId)).toEqual(pageIds.slice(0, 3));
    expect(recorder.states().at(-1)?.progress).toMatchObject({ pagesStarted: 3, safetyViolationDetected: true });
    // 今のとおり違反で止める（再開しない）。サイトの不調の理由と終わり方にはしない。
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT_SKIP]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(checkpoint.executions.at(-1)?.endReason).toBe('STOPPED_BY_SAFETY_VIOLATION');
    expect(decideRunResumption(checkpoint)).toBe('NOT_RESUMABLE');
  });

  it('checks the failed save before the site unavailability: the rest is CHECKPOINT_WRITE_FAILED when the state after the discarded page cannot be saved', async () => {
    // 4回目の状態の保存は、/b.html を捨てた後のもの（robots.txt と sitemap.xml の後、開始のページの後、/a.html の後に続く）。
    const { harness, recorder } = checkpointHarness({ site: unavailableAt('/b.html') }, { failStateAt: 4 });

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state', 'page', 'state', 'page', 'state', 'state']);
    expect(pageStates(result).slice(2)).toEqual([
      ['/b.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]],
      ['/c.html', 'SKIPPED', [CHECKPOINT_WRITE_FAILED_SKIP]],
      ['/d.html', 'SKIPPED', [CHECKPOINT_WRITE_FAILED_SKIP]],
    ]);
    expect(result.run.incompleteReasons).toEqual([
      siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT),
      { code: 'CHECKPOINT_WRITE_FAILED', detail: STATE_CHECKPOINT_FAILURE_MESSAGE },
    ]);
    expect(result.run.runStatus).toBe('PARTIAL');
    // この実行で保存に失敗したので、保存の状態は変えない。
    expect(concluded.conclusion).toEqual({ action: 'ABANDON' });
  });

  it.each([
    ['the runtime limit', (): Omit<HarnessOptions, 'site'> => ({ config: { crawl: { maxRuntimeMs: 1_500 } } }), { durationMs: 2_000 }],
    ['the stop signal', (controller: AbortController): Omit<HarnessOptions, 'site'> => ({ stopSignal: controller.signal }), {}],
  ] as const)('checks the site unavailability before %s reached at the same time', async (_name, options, spec) => {
    const controller = new AbortController();
    const site = unavailableAt('/b.html', { attempts: [UNAVAILABLE_ATTEMPT], ...spec, duringAudit: () => controller.abort() });

    const result = await createHarness({ site, ...options(controller) }).coordinator.run();

    expect(pageStates(result).slice(2)).toEqual([
      ['/b.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]],
      ['/c.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
      ['/d.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
    ]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE']);
  });

  it('does not count the discarded page toward the page limit: the Run stops there without MAX_PAGES_REACHED, and the resume audits it within the limit', async () => {
    const config = { crawl: { maxPages: 3 } };
    const stopped = await recordedRun({ site: unavailableAt('/a.html'), config });

    expect(pageStates(stopped.result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]],
      ['/b.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
      ['/c.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
      ['/d.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
    ]);
    expect(stopped.result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    expect(stopped.result.run.crawlLimits).toEqual(NO_CRAWL_LIMITS);
    // 捨てた後の状態の保存（1 回目と、各確かめ直しの後）のどれも、不調のページを数えない。
    expect(stopped.recorder.states().map(({ progress }) => progress.pagesStarted)).toEqual([0, 1, ...repeated(1, MAX_RECHECKS + 1)]);
    const checkpoint = finishCheckpointOf(stopped.harness.coordinator.checkpointConclusion());
    expect(checkpoint.progress.pagesStarted).toBe(1);

    // 再開すると、捨てたページ（/a.html）を数えずに続けるので、上限の3ページ（開始のページ、/a.html、/b.html）まで監査する。
    const { harness } = resumedHarness({ site: UNAVAILABILITY_SITE, config }, resumeInputFrom(stopped, checkpoint));
    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/a.html', '/b.html']);
    expect(pageStates(result).map(([path, status, reasons]) => [path, status, codesOf(reasons)])).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'AUDITED', []],
      ['/c.html', 'SKIPPED', ['MAX_PAGES_REACHED']],
      ['/d.html', 'SKIPPED', ['MAX_PAGES_REACHED']],
    ]);
    expect(codesOf(result.run.incompleteReasons)).toEqual(['MAX_PAGES_REACHED']);
  });
});

describe('RunCoordinator: resuming a Run stopped by site unavailability (site unavailability design 3.2, 3.2.1, SU3a)', () => {
  /** /b.html（3ページ目）が不調で止まった Run と、その最後の状態の保存（STOPPED）と、そこからの再開の入力。 */
  async function stoppedAtB() {
    const stopped = await recordedRun({ site: unavailableAt('/b.html') });
    const checkpoint = finishCheckpointOf(stopped.harness.coordinator.checkpointConclusion());
    expect(checkpoint.state).toBe('STOPPED');
    expect(decideRunResumption(checkpoint)).toBe('RESUME');
    return { stopped, checkpoint, resumeFrom: resumeInputFrom(stopped, checkpoint) };
  }

  it('audits the unavailable page again with the same page ID and finishes, with the pages and states of the Run without the stop', async () => {
    const uninterrupted = await recordedRun({ site: UNAVAILABILITY_SITE });
    const { stopped, resumeFrom } = await stoppedAtB();
    const { harness } = resumedHarness({ site: UNAVAILABILITY_SITE }, resumeFrom);

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    const audited = (calls: readonly AuditCall[]): (string | PageId)[][] => calls.map(({ url, pageId }) => [pathOf(url), pageId]);
    // /b.html から、中断しなかった Run と同じページの ID で監査し直す（/b.html のページの ID は、止まった実行のものと同じ）。
    expect(audited(harness.world.auditCalls)).toEqual(audited(uninterrupted.harness.world.auditCalls.slice(2)));
    expect(harness.world.auditCalls[0]?.pageId).toBe(stopped.harness.world.auditCalls[2]?.pageId);
    expect(pageStates(result)).toEqual(pageStates(uninterrupted.result));
    expect(result.pages.map(({ pageId }) => pageId)).toEqual(uninterrupted.result.pages.map(({ pageId }) => pageId));
    // この実行では不調を検知しなかったので、Run の理由に SITE_UNAVAILABLE は残らない。
    expect(result.run.incompleteReasons).toEqual([]);
    expect(result.run.runStatus).toBe('COMPLETE');
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE', 'COMPLETED']);
    await expectFinishCheckpoint(concluded, 'FINISHED');
    await expectValidRun(result);
  });

  it('saves the trigger page of the previous execution as an ordinary result when it is unavailable again, stops, and the next resume goes on from the next page (3.2.1)', async () => {
    const { stopped, checkpoint: firstCheckpoint, resumeFrom } = await stoppedAtB();
    const again = resumedHarness({ site: unavailableAt('/b.html') }, resumeFrom);

    const concluded = await concludedRun(again.harness);

    const result = concluded.result as AuditRunResult;
    expect(again.harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/b.html']);
    // /b.html は、また不調の印を返したので、普通の結果（FAILED）として保存し、監査を始めたページに数える。残りは SKIPPED（detail は null）。
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'FAILED', [NAVIGATION_TIMEOUT_REASON]],
      ['/c.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
      ['/d.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
    ]);
    const pageIdOfB = result.pages[2]?.pageId;
    expect(again.recorder.pages().map(({ pageId }) => pageId)).toEqual([pageIdOfB]);
    expect(again.recorder.states().at(-1)).toMatchObject({
      progress: { pagesStarted: 3 },
      completedPageIds: [...firstCheckpoint.completedPageIds, pageIdOfB],
    });
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE', 'STOPPED_BY_SITE_UNAVAILABLE']);
    const secondCheckpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    expect(decideRunResumption(secondCheckpoint)).toBe('RESUME');

    // 次の再開では、/b.html を監査し直さずに、/c.html から続ける。
    const savedPages = [...stopped.recorder.pages(), ...again.recorder.pages()];
    const next = resumedHarness({ site: UNAVAILABILITY_SITE }, {
      runDirectory: resumeFrom.runDirectory,
      checkpoint: secondCheckpoint,
      pages: secondCheckpoint.completedPageIds.map((pageId) => savedPages.find((page) => page.pageId === pageId) as RunCheckpointPage),
    });
    const finalResult = await next.harness.coordinator.run();

    expect(next.harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/c.html', '/d.html']);
    expect(pageStates(finalResult).map(([path, status]) => [path, status])).toEqual([
      [START_PATH, 'AUDITED'],
      ['/a.html', 'AUDITED'],
      ['/b.html', 'FAILED'],
      ['/c.html', 'AUDITED'],
      ['/d.html', 'AUDITED'],
    ]);
    expect(finalResult.run.incompleteReasons).toEqual([]);
    expect(finalResult.run.executions.map(({ endReason }) => endReason)).toEqual([
      'STOPPED_BY_SITE_UNAVAILABLE',
      'STOPPED_BY_SITE_UNAVAILABLE',
      'COMPLETED',
    ]);
  });

  it('discards another page that becomes unavailable in the resumed execution, as it is not the trigger page of the previous execution', async () => {
    const { resumeFrom } = await stoppedAtB();
    const { harness, recorder } = resumedHarness({ site: unavailableAt('/c.html') }, resumeFrom);

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    // /c.html は、前の実行のきっかけのページではないので、最大の回数まで確かめ直してから（SU5、SU6）捨てる。
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/b.html', ...repeated('/c.html', MAX_RECHECKS + 1)]);
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'AUDITED', []],
      ['/c.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]],
      ['/d.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
    ]);
    expect(recorder.pages().map(({ pageId }) => pageId)).toEqual([result.pages[2]?.pageId]);
    expect(recorder.states().at(-1)?.progress.pagesStarted).toBe(3);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    const checkpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    expect(checkpoint.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE', 'STOPPED_BY_SITE_UNAVAILABLE']);
  });

  it('checks the site unavailability before the page limit when the trigger page saved again reaches the limit', async () => {
    const config = { crawl: { maxPages: 3 } };
    const stopped = await recordedRun({ site: unavailableAt('/b.html'), config });
    const checkpoint = finishCheckpointOf(stopped.harness.coordinator.checkpointConclusion());
    const { harness } = resumedHarness({ site: unavailableAt('/b.html'), config }, resumeInputFrom(stopped, checkpoint));

    const result = await harness.coordinator.run();

    // /b.html を数えて、監査を始めたページの数は上限の3に達したが、サイトの不調を先に確かめる。
    expect(pageStates(result).slice(2)).toEqual([
      ['/b.html', 'FAILED', [NAVIGATION_TIMEOUT_REASON]],
      ['/c.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
      ['/d.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
    ]);
    expect(result.run.crawlLimits.maxPagesReached).toBe(false);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// SU3b（サイトが応答しないときに Run を止める設計書 3.1、3.2、3.2.1 の最後の項目）: robots.txt と sitemap.xml の取得の観測で、サイトの不調を
// 検知したら、sitemap.xml を読み込まず（包んだ間隔の待ちが例外を投げる）、ページの監査も始めずに、Run を再開できる状態で止める。取得の結果は
// 保存せず、再開のときに取得し直す。前の実行がこの段階で止まっていて、また不調なら、取得の結果（FAILED の記録）を保存して止め、次の再開では
// 取得し直さない。
// ---------------------------------------------------------------------------------------------------------------

/** 応答（ヘッダ）を1つも受けていない、読み込みの時間切れの観測（サイトの不調。判定の詳細は `TIMEOUT`）。 */
const NO_RESPONSE_TIMEOUT: MainFrameLoadObservation = Object.freeze({
  navigationOutcome: 'TIMEOUT',
  httpStatus: null,
  failureDetail: 'page.goto: Timeout 30000ms exceeded.',
});
/** 200 の応答で終わった読み込みの観測。 */
const OK_200: MainFrameLoadObservation = Object.freeze({ navigationOutcome: 'OK', httpStatus: 200, failureDetail: null });
/** 503 の応答で終わった読み込みの観測（サイトの不調。判定の詳細は `HTTP 503`）。 */
const OK_503: MainFrameLoadObservation = Object.freeze({ navigationOutcome: 'OK', httpStatus: 503, failureDetail: null });

/** robots.txt が応答しない（時間切れ）ときの、Run の理由の `detail`（`siteUnavailableDetail(null, 'site-metadata', <判定>)` の形）。 */
const SITE_METADATA_TIMEOUT = 'site-metadata:TIMEOUT';
/** sitemap.xml が 503 を返したときの、Run の理由の `detail`。 */
const SITE_METADATA_HTTP_503 = 'site-metadata:HTTP 503';

/** 開始のページ（Run の結果の最初のページ）の、robots.txt と sitemap.xml の記録の結果（この順）。 */
const startMetadataOutcomes = (result: AuditRunResult): string[] =>
  (result.pages[0]?.evidence ?? []).flatMap((record) => (record.type === 'metadata' ? [record.payload.outcome] : []));

describe('RunCoordinator: stopping the Run on site unavailability in robots.txt and sitemap.xml (site unavailability design 3.1, 3.2, SU3b)', () => {
  /** robots.txt が応答しない（時間切れ）で止まった Run と、その最後の状態の保存（STOPPED）と、そこからの再開の入力。 */
  async function stoppedAtRobots() {
    const { harness, recorder } = checkpointHarness({ site: UNAVAILABILITY_SITE, metadataObservations: [NO_RESPONSE_TIMEOUT, OK_200] });
    const concluded = await concludedRun(harness);
    const result = concluded.result as AuditRunResult;
    const checkpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    return { stopped: { harness, recorder, result }, concluded, checkpoint, resumeFrom: resumeInputFrom({ harness, recorder, result }, checkpoint) };
  }

  it('does not load sitemap.xml nor start any page when robots.txt does not respond, and stops resumable without saving the metadata', async () => {
    const { stopped, checkpoint } = await stoppedAtRobots();
    const { harness, recorder, result } = stopped;

    // robots.txt の観測で不調を検知した後、sitemap.xml の前の待ちが例外を投げ、sitemap.xml を読み込まない（pacer の読み込みは1回だけ）。
    expect(harness.metadata).toHaveBeenCalledTimes(1);
    expect(harness.world.metadataNavigations).toEqual(['ROBOTS_TXT']);
    expect(harness.world.metadataWaitErrors).toHaveLength(1);
    expect(harness.world.metadataWaitErrors[0]).toBeInstanceOf(Error);
    expect(result.run.load.navigationCount).toBe(1);
    // ページの監査を1つも始めない。開始の URL は、理由 SITE_UNAVAILABLE（detail は null）の SKIPPED。
    expect(harness.world.auditCalls).toEqual([]);
    expect(pageStates(result)).toEqual([[START_PATH, 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]]]);
    // 取得の結果を残さないので、開始のページに metadata の Evidence はない。
    expect(result.pages[0]?.evidence).toEqual([]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(SITE_METADATA_TIMEOUT)]);
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE']);
    // 取得の後の状態の保存（5a）は、今のとおり行う。取得の結果は保存しない（再開のときに取得し直す）。
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state']);
    expect(recorder.states()[0]?.siteMetadata).toBeNull();
    expect(checkpoint.siteMetadata).toBeNull();
    expect(checkpoint.progress.reasons).toEqual([]);
    expect(frontierStates(checkpoint)).toEqual([[START_PATH, 'SKIPPED', SITE_UNAVAILABLE_SKIP_REASON]]);
    expect(decideRunResumption(checkpoint)).toBe('RESUME');
    await expectValidRun(result);
  });

  it('collects robots.txt and sitemap.xml again on the resume, and audits every page to the end when they are available', async () => {
    const { resumeFrom } = await stoppedAtRobots();
    const { harness } = resumedHarness({ site: UNAVAILABILITY_SITE, metadataObservations: [OK_200, OK_200] }, resumeFrom);

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    expect(harness.metadata).toHaveBeenCalledTimes(1);
    expect(harness.world.metadataNavigations).toEqual(['ROBOTS_TXT', 'SITEMAP_XML']);
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', '/b.html', '/c.html', '/d.html']);
    expect(startMetadataOutcomes(result)).toEqual(['OK', 'OK']);
    expect(result.pages.map(({ status }) => status)).toEqual(['AUDITED', 'AUDITED', 'AUDITED', 'AUDITED', 'AUDITED']);
    expect(result.run.incompleteReasons).toEqual([]);
    expect(result.run.runStatus).toBe('COMPLETE');
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE', 'COMPLETED']);
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(checkpoint.siteMetadata?.records.map(({ payload }) => payload.outcome)).toEqual(['OK', 'OK']);
    await expectValidRun(result);
  });

  // Q11 の候補 11（同じ原因）: 不調のため捨てた取得が使った Evidence の番号を、保存に残さない。再開した Run は、最初から応じたサイトの中断しなかった Run と同じ。
  it('gives the same Run as the site available from the start when resuming a Run whose metadata was discarded on site unavailability', async () => {
    const uninterrupted = await recordedRun({ site: UNAVAILABILITY_SITE, metadataObservations: [OK_200, OK_200] });
    const { checkpoint, resumeFrom } = await stoppedAtRobots();
    expect(checkpoint.allocator.nextEvidenceSequence).toBe(1);
    const { harness } = resumedHarness({ site: UNAVAILABILITY_SITE, metadataObservations: [OK_200, OK_200] }, resumeFrom);

    const result = (await concludedRun(harness)).result as AuditRunResult;

    expect(metadataEvidenceIdsOf(result)).toEqual(['EV-META-000001', 'EV-META-000002']);
    expect(withoutExecutionsAndLoad(result)).toEqual(withoutExecutionsAndLoad(uninterrupted.result));
  });

  it('saves the FAILED metadata and stops when the resume finds the site unavailable again at this stage, and the next resume does not collect it again (3.2.1)', async () => {
    const { stopped, resumeFrom } = await stoppedAtRobots();
    const again = resumedHarness({ site: UNAVAILABILITY_SITE, metadataObservations: [NO_RESPONSE_TIMEOUT, OK_200] }, resumeFrom);

    const concluded = await concludedRun(again.harness);

    const result = concluded.result as AuditRunResult;
    // 前の実行がこの段階で止まっていたので、取り直した結果（FAILED の記録）を保存して、ページの監査を始めずに止める。
    expect(again.harness.metadata).toHaveBeenCalledTimes(1);
    expect(again.harness.world.metadataNavigations).toEqual(['ROBOTS_TXT']);
    expect(again.harness.world.auditCalls).toEqual([]);
    expect(pageStates(result)).toEqual([[START_PATH, 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]]]);
    expect(startMetadataOutcomes(result)).toEqual(['FAILED', 'FAILED']);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(SITE_METADATA_TIMEOUT)]);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE', 'STOPPED_BY_SITE_UNAVAILABLE']);
    expect(again.recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state']);
    expect(again.recorder.states()[0]?.siteMetadata?.records.map(({ payload }) => payload.outcome)).toEqual(['FAILED', 'FAILED']);
    const secondCheckpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    expect(secondCheckpoint.siteMetadata).toEqual(again.recorder.states()[0]?.siteMetadata);
    // 取得の結果を残すので、保存の採番器は、残した Evidence の番号の後から続ける（戻さない。重ならない）。
    const keptSequences = metadataEvidenceIdsOf(result).map((evidenceId) => Number(evidenceId.slice(-6)));
    expect(secondCheckpoint.allocator.nextEvidenceSequence).toBe(Math.max(...keptSequences) + 1);
    expect(decideRunResumption(secondCheckpoint)).toBe('RESUME');

    // 次の再開では、取得し直さずに（観測は、また不調のものを渡すが、取得そのものを呼ばない）、ページの監査へ進む。
    const next = resumedHarness({ site: UNAVAILABILITY_SITE, metadataObservations: [NO_RESPONSE_TIMEOUT, OK_200] }, {
      runDirectory: resumeFrom.runDirectory,
      checkpoint: secondCheckpoint,
      pages: [],
    });
    const finalResult = await next.harness.coordinator.run();

    expect(next.harness.metadata).not.toHaveBeenCalled();
    expect(next.harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', '/b.html', '/c.html', '/d.html']);
    expect(startMetadataOutcomes(finalResult)).toEqual(['FAILED', 'FAILED']);
    expect(finalResult.pages.map(({ status }) => status)).toEqual(['AUDITED', 'AUDITED', 'AUDITED', 'AUDITED', 'AUDITED']);
    expect(finalResult.run.incompleteReasons).toEqual([]);
    expect(finalResult.run.executions.map(({ endReason }) => endReason)).toEqual([
      'STOPPED_BY_SITE_UNAVAILABLE',
      'STOPPED_BY_SITE_UNAVAILABLE',
      'COMPLETED',
    ]);
    expect(stopped.result.run.runId).toBe(finalResult.run.runId);
    await expectValidRun(finalResult);
  });

  it('stops for the violation as before, without SITE_UNAVAILABLE, when the collection of robots.txt records a violation and finds the site unavailable', async () => {
    const { harness } = checkpointHarness({
      site: UNAVAILABILITY_SITE,
      metadataObservations: [NO_RESPONSE_TIMEOUT, OK_200],
      metadataViolations: 1,
    });

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    // 不調を検知したので、sitemap.xml は読み込まない。
    expect(harness.world.metadataNavigations).toEqual(['ROBOTS_TXT']);
    expect(harness.world.auditCalls).toEqual([]);
    // 今のとおり違反で止める。取得の結果は今のとおり残し、Run の理由に SITE_UNAVAILABLE は入れない。
    expect(pageStates(result)).toEqual([[START_PATH, 'SKIPPED', [SAFETY_VIOLATION_ABORT_SKIP]]]);
    expect(startMetadataOutcomes(result)).toEqual(['FAILED', 'FAILED']);
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT_SKIP]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SAFETY_VIOLATION']);
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(checkpoint.siteMetadata?.records.map(({ payload }) => payload.outcome)).toEqual(['FAILED', 'FAILED']);
    expect(decideRunResumption(checkpoint)).toBe('NOT_RESUMABLE');
  });

  it('stops in the same way when robots.txt is available and sitemap.xml returns 503, keeping the reason of the failure to close the Context', async () => {
    const { harness, recorder } = checkpointHarness({
      site: UNAVAILABILITY_SITE,
      metadataObservations: [OK_200, OK_503],
      metadataContextCloseFails: true,
    });

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    expect(harness.world.metadataNavigations).toEqual(['ROBOTS_TXT', 'SITEMAP_XML']);
    expect(harness.world.metadataWaitErrors).toEqual([]);
    expect(result.run.load.navigationCount).toBe(2);
    expect(harness.world.auditCalls).toEqual([]);
    expect(pageStates(result)).toEqual([[START_PATH, 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]]]);
    expect(result.pages[0]?.evidence).toEqual([]);
    // 閉じる処理の失敗の理由は、今のとおり記録する（保存の理由にも入る）。
    const closeFailure = { code: 'UNHANDLED_FAILURE', detail: expect.stringMatching(/^site-metadata-context-close:.*metadata Context close failed/u) };
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(SITE_METADATA_HTTP_503), closeFailure]);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE']);
    expect(recorder.states()[0]?.siteMetadata).toBeNull();
    const checkpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    expect(checkpoint.siteMetadata).toBeNull();
    expect(checkpoint.progress.reasons).toEqual([closeFailure]);
    expect(decideRunResumption(checkpoint)).toBe('RESUME');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// SU6（サイトが応答しないときに Run を止める設計書 3.6。SU5 の 3.5 を広げた）: サイトの不調でページを捨てるたびに、次の段階の待ち
// （`SITE_UNAVAILABLE_RECHECK_DELAYS_MS`: 60 秒、2 分、4 分、8 分。止める印で打ち切る）で待って、同じページ（同じ `pageId`）を監査し直す。
// 1 ページにつき最大 4 回。確かめ直しで通れば通常どおり保存して進み、Run で 1 つの pacer の最小の間隔を 2 倍（上限は設定の 8 倍。設定が 0 なら
// 0 のまま）にして続ける。最後の確かめ直しも不調なら、今までどおり止める。前の実行のきっかけのページ（3.2.1）は確かめ直さない。
// 知らせは、`onProgress` とは別の口（`onNotice`）に、事実（確かめ直し: 種類、URL、待つ時間、何回目か、最大の回数。減速: 種類、新しい間隔）
// で渡す（3.6.2）。
// ---------------------------------------------------------------------------------------------------------------

/** 確かめ直しの前の待ちの長さか（`SITE_UNAVAILABLE_RECHECK_DELAYS_MS` のどれか）。 */
const isRecheckDelay = (ms: number): boolean => SITE_UNAVAILABLE_RECHECK_DELAYS_MS.includes(ms);

/**
 * 待ちの記録（実際には待たない）。確かめ直しの前の待ちのときに `onRecheckWait` を呼ぶ（待っている間の事実を確かめるため。引数は、その待ちの
 * 長さと、この Run で何回目の確かめ直しの待ちか（0 から））。
 */
function recordedSleep(onRecheckWait?: (delayMs: number, index: number) => void | Promise<void>) {
  const sleeps: number[] = [];
  let recheckWaits = 0;
  const sleep = vi.fn(async (ms: number): Promise<void> => {
    sleeps.push(ms);
    if (isRecheckDelay(ms)) {
      const index = recheckWaits;
      recheckWaits += 1;
      await onRecheckWait?.(ms, index);
    }
  });
  return { sleeps, sleep };
}

/** 知らせの記録。 */
function recordedNotices() {
  const notices: RunNotice[] = [];
  const onNotice = vi.fn((notice: RunNotice): void => {
    notices.push(notice);
  });
  return { notices, onNotice };
}

/** `path` のページの、`attempt` 回目（1 から）の確かめ直しの知らせ（待つ時間は、その回の段階の待ち）。 */
const recheckNotice = (path: string, attempt: number): RunNotice => ({
  kind: 'SITE_UNAVAILABLE_RECHECK',
  url: urlOf(path),
  delayMs: SITE_UNAVAILABLE_RECHECK_DELAYS_MS[attempt - 1] as number,
  attempt,
  maxAttempts: MAX_RECHECKS,
});

/** 減速の知らせ（新しい最小の間隔）。 */
const slowdownNotice = (minIntervalMs: number): RunNotice => ({ kind: 'SITE_UNAVAILABLE_SLOWDOWN', minIntervalMs });

/** 1 回目は不調で、1 回目の確かめ直しで通るページ。 */
const RECOVERING_PAGE: FakePageSpec = { attempts: [UNAVAILABLE_ATTEMPT, { outcome: 'OK' }] };
/** 1 回目と 1 回目の確かめ直しは不調で、2 回目の確かめ直しで通るページ。 */
const RECOVERING_AT_SECOND_RECHECK: FakePageSpec = { attempts: [UNAVAILABLE_ATTEMPT, UNAVAILABLE_ATTEMPT, { outcome: 'OK' }] };

/** 間隔のあるテストの、設定の最小の間隔（ms）。減速の上限は、この 8 倍。 */
const SLOWDOWN_BASE_INTERVAL_MS = 5_000;

/** 間隔 `intervalMs` の pacer で、次の画面へ移る Desktop の待ち。前の読み込みの開始から監査の時間（`DEFAULT_AUDIT_DURATION_MS`）だけ過ぎている。 */
const nextScreenWait = (intervalMs: number): number => intervalMs - DEFAULT_AUDIT_DURATION_MS;

/** 不調を見つけた後（Run 全体の決まり）の、1 ページの待ち。Mobile も、Desktop の開始（時計は進まない）から間隔の全体を待つ。 */
const pageWaits = (intervalMs: number): number[] => [nextScreenWait(intervalMs), intervalMs];

/** 待ちの記録（注入した時計を、待った長さだけ進める。間隔の待ちも、確かめ直しの前の待ちも。L2 の pacer のテストと同じ）。 */
function clockAdvancingSleep(current: () => Harness | null, onRecheckWait?: () => void) {
  const sleeps: number[] = [];
  const sleep = vi.fn(async (ms: number): Promise<void> => {
    sleeps.push(ms);
    if (isRecheckDelay(ms)) {
      onRecheckWait?.();
    }
    const harness = current();
    if (harness !== null) {
      harness.world.nowMs += ms;
    }
  });
  return { sleeps, sleep };
}

describe('RunCoordinator: checking an unavailable page again in stages, and slowing down after it passes (site unavailability design 3.6, SU6)', () => {
  it('fixes the waits (60 s, 2 min, 4 min, 8 min), the slowdown factor (2) and its maximum (8 times the setting) as frozen constants', () => {
    expect(SITE_UNAVAILABLE_RECHECK_DELAYS_MS).toEqual([60_000, 120_000, 240_000, 480_000]);
    expect(Object.isFrozen(SITE_UNAVAILABLE_RECHECK_DELAYS_MS)).toBe(true);
    expect(SITE_UNAVAILABLE_SLOWDOWN_FACTOR).toBe(2);
    expect(SITE_UNAVAILABLE_SLOWDOWN_MAX_FACTOR).toBe(8);
  });

  it('1. passes at the second recheck: waits 60 s then 2 min, audits the same page ID three times, keeps the result, and doubles the pacer interval', async () => {
    const auditCallsAtWait: number[] = [];
    const sleepCountAtNotice: number[] = [];
    const reports: RunProgressReport[] = [];
    const notices: RunNotice[] = [];
    let harness: Harness | null = null;
    const { sleeps, sleep } = clockAdvancingSleep(() => harness, () => {
      auditCallsAtWait.push(harness?.world.auditCalls.length ?? -1);
    });
    const onNotice = vi.fn((notice: RunNotice): void => {
      notices.push(notice);
      sleepCountAtNotice.push(sleeps.length);
    });
    const site = unavailableAt('/b.html', { ...RECOVERING_AT_SECOND_RECHECK, links: ['/from-b.html'] });
    const made = checkpointHarness({
      site,
      config: { crawl: { minNavigationIntervalMs: SLOWDOWN_BASE_INTERVAL_MS } },
      paceNavigations: true,
      sleep,
      onNotice,
      onProgress: (report) => reports.push(report),
    });
    harness = made.harness;
    const { recorder } = made;

    const concluded = await concludedRun(made.harness);

    const result = concluded.result as AuditRunResult;
    const pageIdOf = (path: string): PageId | undefined => result.pages.find(({ pageUrl }) => pathOf(pageUrl) === path)?.pageId;
    // 同じ pageId で、3 回監査する（どれも試行 1。再試行ではない）。待ちは 2 回（60 秒、2 分）。その間、Page Auditor を呼ばない。
    expect(made.harness.world.auditCalls.map(({ url, pageId, attempt }) => [pathOf(url), pageId, attempt?.attempt])).toEqual([
      [START_PATH, pageIdOf(START_PATH), 1],
      ['/a.html', pageIdOf('/a.html'), 1],
      ['/b.html', pageIdOf('/b.html'), 1],
      ['/b.html', pageIdOf('/b.html'), 1],
      ['/b.html', pageIdOf('/b.html'), 1],
      ['/c.html', pageIdOf('/c.html'), 1],
      ['/d.html', pageIdOf('/d.html'), 1],
      ['/from-b.html', pageIdOf('/from-b.html'), 1],
    ]);
    expect(sleeps.filter(isRecheckDelay)).toEqual(SITE_UNAVAILABLE_RECHECK_DELAYS_MS.slice(0, 2));
    expect(auditCallsAtWait).toEqual([3, 4]);
    expect(result.run.retries).toEqual([]);
    // 知らせは、確かめ直し 2 回（1/4、2/4。それぞれの段階の待ち）と、減速 1 回（設定の 2 倍）。確かめ直しの知らせは、捨てた試行の後、
    // 待ちの前。減速の知らせは、通った試行の後、次のページの前。
    expect(notices).toEqual([
      recheckNotice('/b.html', 1),
      recheckNotice('/b.html', 2),
      slowdownNotice(SLOWDOWN_BASE_INTERVAL_MS * SITE_UNAVAILABLE_SLOWDOWN_FACTOR),
    ]);
    expect(notices.every((notice) => Object.isFrozen(notice))).toBe(true);
    // pacer の待ち（`now` と `sleep` の記録）: /a.html、/b.html の 1 回目は設定の間隔（5 秒。P03: sitemap.xml と開始のページの前は待たない）。待った後の確かめ直しは
    // Desktop を待たず、Mobile は 5 秒。減速の後の /c.html、/d.html、/from-b.html は、10 秒の間隔。
    const [firstDelayMs, secondDelayMs] = SITE_UNAVAILABLE_RECHECK_DELAYS_MS;
    const base = SLOWDOWN_BASE_INTERVAL_MS;
    const slowed = SLOWDOWN_BASE_INTERVAL_MS * SITE_UNAVAILABLE_SLOWDOWN_FACTOR;
    // DEF-338: 不調を見つけるまでは、次の画面へ移る Desktop だけ待つ。見つけた後は、Mobile も待つ。
    expect(sleeps).toEqual([
      nextScreenWait(base),
      nextScreenWait(base),
      firstDelayMs,
      base,
      secondDelayMs,
      base,
      ...pageWaits(slowed),
      ...pageWaits(slowed),
      ...pageWaits(slowed),
    ]);
    // 減速の知らせの後の待ちは、すべて 10 秒の間隔のもの。
    expect(sleeps.slice(sleepCountAtNotice[2])).toEqual([...pageWaits(slowed), ...pageWaits(slowed), ...pageWaits(slowed)]);
    // 設定の間隔（`load.minNavigationIntervalMs`）は変えない。実際の待ちは `pacingWaitMs` に表れる。
    expect(result.run.load.minNavigationIntervalMs).toBe(SLOWDOWN_BASE_INTERVAL_MS);
    expect(result.run.load.pacingWaitMs).toBe(sleeps.filter((ms) => !isRecheckDelay(ms)).reduce((sum, ms) => sum + ms, 0));
    // 3 回目は通常の結果（AUDITED）として残り、その Link（/from-b.html）も拾う。Run の理由に SITE_UNAVAILABLE は残らない。
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'AUDITED', []],
      ['/c.html', 'AUDITED', []],
      ['/d.html', 'AUDITED', []],
      ['/from-b.html', 'AUDITED', []],
    ]);
    expect(result.pages[2]).toEqual({ ...made.harness.world.auditOutcomes[4]?.result, executionIndex: 0 });
    expect(result.run.incompleteReasons).toEqual([]);
    expect(result.run.runStatus).toBe('COMPLETE');
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['COMPLETED']);
    // 保存: 捨てるたびに状態を保存し（待っている間に止まっても、理由 SITE_UNAVAILABLE（detail あり）の SKIPPED が残る）、確かめ直しで通った
    // 後は通常どおりページと状態を保存する（ページの保存は 1 回。終わったページに 1 回だけ入る）。
    expect(recorder.calls.map(({ kind, auditCalls }) => [kind, auditCalls]).slice(0, 11)).toEqual([
      ['start', 0],
      ['state', 0],
      ['page', 1],
      ['state', 1],
      ['page', 2],
      ['state', 2],
      ['state', 3],
      ['state', 4],
      ['page', 5],
      ['state', 5],
      ['page', 6],
    ]);
    const states = recorder.states();
    for (const state of [states[3], states[4]] as RunCheckpoint[]) {
      expect(frontierStates(state)[2]).toEqual(['/b.html', 'SKIPPED', siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
      expect(state.progress.pagesStarted).toBe(2);
      // 減速は保存しない（保存の負荷の記録の形を変えない）。
      expect(Object.keys(state.load.pacer).sort()).toEqual(['lastNavigationStartedAtMs', 'navigationCount', 'totalWaitMs']);
    }
    expect(frontierStates(states[5] as RunCheckpoint)[2]).toEqual(['/b.html', 'AUDITED', null]);
    expect((states[5] as RunCheckpoint).progress.pagesStarted).toBe(3);
    expect(recorder.pages().map(({ pageId }) => pageId)).toEqual(result.pages.map(({ pageId }) => pageId));
    const checkpoint = await expectFinishCheckpoint(concluded, 'FINISHED');
    expect(checkpoint.completedPageIds).toEqual(result.pages.map(({ pageId }) => pageId));
    expect(checkpoint.progress.pagesStarted).toBe(6);
    // 進み具合は、監査を終えたページの後だけ（捨てた試行の後には伝えない）。
    expect(reports.map(({ pagesFinished }) => pagesFinished)).toEqual([1, 2, 3, 4, 5, 6]);
    // DEF-332: 捨てた試行は、読んでいる途中の画面にも、読み終えた画面にも残さない。
    expect(reports.map(({ pageWork }) => [pageWork?.finishedPages, pageWork?.inProgressMs.length])).toEqual([[1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0]]);
    await expectValidRun(result);
  });

  it('2. stops as before when every recheck is unavailable too: waits 60 s, 2 min, 4 min and 8 min, and stops after the fifth attempt of the same page with its detail', async () => {
    const LAST_DETAIL = 'mobile:passive:HTTP 503';
    const lastAttempt: AttemptSpec = { outcome: 'OK', httpStatus: 503, siteUnavailableDetail: LAST_DETAIL };
    const { sleeps, sleep } = recordedSleep();
    const { notices, onNotice } = recordedNotices();
    const { harness, recorder } = checkpointHarness({
      site: unavailableAt('/b.html', { attempts: [...repeated(UNAVAILABLE_ATTEMPT, MAX_RECHECKS), lastAttempt] }),
      sleep,
      onNotice,
    });

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    expect(harness.world.auditCalls.map(({ url, attempt }) => [pathOf(url), attempt?.attempt])).toEqual([
      [START_PATH, 1],
      ['/a.html', 1],
      ...repeated(['/b.html', 1], MAX_RECHECKS + 1),
    ]);
    expect(sleeps).toEqual([...SITE_UNAVAILABLE_RECHECK_DELAYS_MS]);
    expect(notices).toEqual(SITE_UNAVAILABLE_RECHECK_DELAYS_MS.map((_, index) => recheckNotice('/b.html', index + 1)));
    // 5 回目（最後の確かめ直し）の不調の詳細で止める。残りも SKIPPED。
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'SKIPPED', [siteUnavailableTrigger(LAST_DETAIL)]],
      ['/c.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
      ['/d.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
    ]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(LAST_DETAIL)]);
    expect(result.run.runStatus).toBe('PARTIAL');
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE']);
    const checkpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    expect(frontierStates(checkpoint)[2]).toEqual(['/b.html', 'SKIPPED', siteUnavailableTrigger(LAST_DETAIL)]);
    expect(checkpoint.progress.pagesStarted).toBe(2);
    expect(recorder.pages().map(({ pageId }) => pageId)).toEqual(result.pages.slice(0, 2).map(({ pageId }) => pageId));
    // 5 回の監査は、どれも同じページ（同じ pageId）。
    expect(new Set(harness.world.auditCalls.slice(2).map(({ pageId }) => pageId))).toEqual(new Set([result.pages[2]?.pageId]));
  });

  it('3. doubles the interval each time a recheck passes, up to 8 times the setting: 10 s, 20 s, 40 s, then 40 s', async () => {
    let harness: Harness | null = null;
    const { sleeps, sleep } = clockAdvancingSleep(() => harness);
    const { notices, onNotice } = recordedNotices();
    // 4 つのページが、順に 1 回ずつ不調になり、どれも 1 回目の確かめ直しで通る。最後のページ（/e.html）は不調にならない。
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html', '/d.html', '/e.html'] },
      '/a.html': RECOVERING_PAGE,
      '/b.html': RECOVERING_PAGE,
      '/c.html': RECOVERING_PAGE,
      '/d.html': RECOVERING_PAGE,
      '/e.html': {},
    };
    harness = createHarness({ site, config: { crawl: { minNavigationIntervalMs: SLOWDOWN_BASE_INTERVAL_MS } }, paceNavigations: true, sleep, onNotice });

    const result = await harness.coordinator.run();

    const base = SLOWDOWN_BASE_INTERVAL_MS;
    const [firstDelayMs] = SITE_UNAVAILABLE_RECHECK_DELAYS_MS;
    const maximum = base * SITE_UNAVAILABLE_SLOWDOWN_MAX_FACTOR;
    // 通るたびに 2 倍（10 秒、20 秒、40 秒）。4 回目は、すでに上限（40 秒）なので上げず、知らせも出さない。
    expect(notices).toEqual([
      recheckNotice('/a.html', 1),
      slowdownNotice(base * SITE_UNAVAILABLE_SLOWDOWN_FACTOR),
      recheckNotice('/b.html', 1),
      slowdownNotice(base * SITE_UNAVAILABLE_SLOWDOWN_FACTOR ** 2),
      recheckNotice('/c.html', 1),
      slowdownNotice(maximum),
      recheckNotice('/d.html', 1),
    ]);
    expect(base * SITE_UNAVAILABLE_SLOWDOWN_FACTOR ** 3).toBe(maximum);
    // pacer の待ち: 各ページの 1 回目はその時点の間隔（P03: sitemap.xml と開始のページの前は待たない）、待った後の確かめ直しは Desktop を待たず Mobile は
    // 間隔の全体。/e.html は上限の 40 秒。
    expect(sleeps).toEqual([
      nextScreenWait(base),
      firstDelayMs,
      base,
      ...pageWaits(base * 2),
      firstDelayMs,
      base * 2,
      ...pageWaits(base * 4),
      firstDelayMs,
      base * 4,
      ...pageWaits(maximum),
      firstDelayMs,
      maximum,
      ...pageWaits(maximum),
    ]);
    expect(result.run.load.minNavigationIntervalMs).toBe(SLOWDOWN_BASE_INTERVAL_MS);
    expect(pageStates(result).map(([path, status]) => [path, status])).toEqual([
      [START_PATH, 'AUDITED'],
      ['/a.html', 'AUDITED'],
      ['/b.html', 'AUDITED'],
      ['/c.html', 'AUDITED'],
      ['/d.html', 'AUDITED'],
      ['/e.html', 'AUDITED'],
    ]);
    expect(result.run.runStatus).toBe('COMPLETE');
  });

  it('4. keeps the interval 0 (no slowdown and no slowdown notice) when the setting is 0', async () => {
    const { sleeps, sleep } = recordedSleep();
    const { notices, onNotice } = recordedNotices();
    const site: FakeSite = { ...UNAVAILABILITY_SITE, '/b.html': RECOVERING_PAGE, '/d.html': RECOVERING_PAGE };
    const harness = createHarness({ site, paceNavigations: true, sleep, onNotice });

    const result = await harness.coordinator.run();

    expect(harness.config.crawl.minNavigationIntervalMs).toBe(0);
    expect(sleeps).toEqual([SITE_UNAVAILABLE_RECHECK_DELAYS_MS[0], SITE_UNAVAILABLE_RECHECK_DELAYS_MS[0]]);
    expect(notices).toEqual([recheckNotice('/b.html', 1), recheckNotice('/d.html', 1)]);
    expect(result.run.load.minNavigationIntervalMs).toBe(0);
    expect(result.run.load.pacingWaitMs).toBe(0);
    expect(result.run.runStatus).toBe('COMPLETE');
  });

  it('5. does not keep the slowed interval across executions: after a stop by the stop signal (Ctrl+C), the resumed execution starts from the setting again', async () => {
    let harness: Harness | null = null;
    const { sleeps, sleep } = clockAdvancingSleep(() => harness);
    const { notices, onNotice } = recordedNotices();
    const controller = new AbortController();
    const config = { crawl: { minNavigationIntervalMs: SLOWDOWN_BASE_INTERVAL_MS } };
    // /a.html は確かめ直しで通る（減速）。/b.html の監査の途中で止める印（Ctrl+C）を付け、/b.html を終えてから止める。
    const site: FakeSite = { ...UNAVAILABILITY_SITE, '/a.html': RECOVERING_PAGE, '/b.html': { duringAudit: () => controller.abort() } };
    const stoppedMade = checkpointHarness({ site, config, paceNavigations: true, sleep, onNotice, stopSignal: controller.signal });
    harness = stoppedMade.harness;
    const stoppedConcluded = await concludedRun(stoppedMade.harness);
    const stopped = { harness: stoppedMade.harness, recorder: stoppedMade.recorder, result: stoppedConcluded.result as AuditRunResult };
    const checkpoint = await expectFinishCheckpoint(stoppedConcluded, 'STOPPED');
    const slowed = SLOWDOWN_BASE_INTERVAL_MS * SITE_UNAVAILABLE_SLOWDOWN_FACTOR;
    expect(notices).toEqual([recheckNotice('/a.html', 1), slowdownNotice(slowed)]);
    expect(pageStates(stopped.result).map(([path, status]) => [path, status])).toEqual([
      [START_PATH, 'AUDITED'],
      ['/a.html', 'AUDITED'],
      ['/b.html', 'AUDITED'],
      ['/c.html', 'SKIPPED'],
      ['/d.html', 'SKIPPED'],
    ]);
    expect(stopped.result.run.incompleteReasons).toEqual([RUN_INTERRUPTED_SKIP]);
    expect(checkpoint.executions.at(-1)?.endReason).toBe('STOPPED_BY_SIGNAL');
    // 減速の後の /b.html の読み込みは、10 秒の間隔。減速の値は保存に入れない（保存の負荷の記録の形を変えない）。
    expect(sleeps.slice(-2)).toEqual(pageWaits(slowed));
    expect(Object.keys(checkpoint.load.pacer).sort()).toEqual(['lastNavigationStartedAtMs', 'navigationCount', 'totalWaitMs']);
    expect(stopped.result.run.load.minNavigationIntervalMs).toBe(SLOWDOWN_BASE_INTERVAL_MS);
    sleeps.length = 0;

    // 同じコマンドでの再開（同じ設定。止める印はない）。
    const resumed = resumedHarness({ site: UNAVAILABILITY_SITE, config, paceNavigations: true, sleep }, resumeInputFrom(stopped, checkpoint));
    harness = resumed.harness;
    // 時計は、止めた実行から続ける（再開の実行の開始は、前の回の最後の読み込みの開始より後）。
    resumed.harness.world.nowMs = stopped.harness.world.nowMs;
    const result = await resumed.harness.coordinator.run();

    // 再開した実行の読み込みの間隔は、設定の値（5 秒。減速した 10 秒ではない）。再開の直後の最初の読み込みも、この実行の開始（前の回の最後の
    // 読み込みの開始より後）から、設定の間隔以上空ける。
    expect(resumed.harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/c.html', '/d.html']);
    expect(sleeps).toEqual([nextScreenWait(SLOWDOWN_BASE_INTERVAL_MS), nextScreenWait(SLOWDOWN_BASE_INTERVAL_MS)]);
    expect(result.run.load.minNavigationIntervalMs).toBe(SLOWDOWN_BASE_INTERVAL_MS);
    expect(result.run.runStatus).toBe('COMPLETE');
  });

  it('5b. starts the resumed execution with the slowed Run-wide interval when the previous execution ended by site unavailability (DEF-338 M-6)', async () => {
    let harness: Harness | null = null;
    const { sleeps, sleep } = clockAdvancingSleep(() => harness);
    const config = { crawl: { minNavigationIntervalMs: SLOWDOWN_BASE_INTERVAL_MS } };
    const made = checkpointHarness({ site: unavailableAt('/b.html'), config, paceNavigations: true, sleep });
    harness = made.harness;
    const concluded = await concludedRun(made.harness);
    const stopped = { harness: made.harness, recorder: made.recorder, result: concluded.result as AuditRunResult };
    const checkpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    expect(checkpoint.executions.at(-1)?.endReason).toBe('STOPPED_BY_SITE_UNAVAILABLE');
    sleeps.length = 0;

    const { notices, onNotice } = recordedNotices();
    const governor = fakeRunLaneGovernor([1]);
    // /c.html は確かめ直しで通る（もう 1 段、減速する）。
    const resumed = resumedHarness({
      site: { ...UNAVAILABILITY_SITE, '/c.html': RECOVERING_PAGE }, config, paceNavigations: true, sleep, onNotice, runLaneGovernor: governor.factory,
    }, resumeInputFrom(stopped, checkpoint));
    harness = resumed.harness;
    resumed.harness.world.nowMs = stopped.harness.world.nowMs;
    const result = await resumed.harness.coordinator.run();

    // 始めから、設定の 2 倍の間隔を、画面の中（Mobile）も含めて空ける。通ったら、そこからさらに 2 倍。並びは 1（減速として見る）。
    const slowed = SLOWDOWN_BASE_INTERVAL_MS * SITE_UNAVAILABLE_SLOWDOWN_FACTOR;
    expect(sleeps).toEqual([
      ...pageWaits(slowed), nextScreenWait(slowed), slowed, SITE_UNAVAILABLE_RECHECK_DELAYS_MS[0], slowed, ...pageWaits(slowed * 2),
    ]);
    expect(notices).toEqual([recheckNotice('/c.html', 1), slowdownNotice(slowed * 2)]);
    expect(governor.slowedAtStart).toEqual([true]);
    // 保存と設定の値の形は変えない。
    expect(result.run.load.minNavigationIntervalMs).toBe(SLOWDOWN_BASE_INTERVAL_MS);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE', 'COMPLETED']);
  });

  it('6. cuts the wait short and does not check again when the stop signal is set during a wait:the Run stops with the detail of the last attempt', async () => {
    const controller = new AbortController();
    const [, secondDelayMs] = SITE_UNAVAILABLE_RECHECK_DELAYS_MS;
    // 2 回目の待ちは決して終わらない（止める印で打ち切られることを確かめる）。
    const sleep = vi.fn((ms: number): Promise<void> => {
      if (ms === secondDelayMs) {
        queueMicrotask(() => controller.abort());
        return new Promise<void>(() => undefined);
      }
      return Promise.resolve();
    });
    const { notices, onNotice } = recordedNotices();
    const { harness, recorder } = checkpointHarness({
      site: unavailableAt('/b.html', RECOVERING_AT_SECOND_RECHECK),
      sleep,
      onNotice,
      stopSignal: controller.signal,
    });

    const concluded = await concludedRun(harness);

    const result = concluded.result as AuditRunResult;
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', '/b.html', '/b.html']);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual(SITE_UNAVAILABLE_RECHECK_DELAYS_MS.slice(0, 2));
    expect(notices).toEqual([recheckNotice('/b.html', 1), recheckNotice('/b.html', 2)]);
    // 残りは、止める印（RUN_INTERRUPTED）ではなく、サイトの不調の SKIPPED（確かめの順）。最後の試行（2 回目）の不調の詳細で止める。
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]],
      ['/c.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
      ['/d.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
    ]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE']);
    const checkpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    expect(frontierStates(checkpoint)[2]).toEqual(['/b.html', 'SKIPPED', siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    expect(recorder.states().at(-1)?.progress.pagesStarted).toBe(2);
  });

  it('6a. does not wait at all when the stop signal is already set when the page is discarded', async () => {
    const controller = new AbortController();
    const { sleeps, sleep } = recordedSleep();
    const { notices, onNotice } = recordedNotices();
    const site = unavailableAt('/b.html', { ...RECOVERING_PAGE, duringAudit: () => controller.abort() });

    const result = await createHarness({ site, sleep, onNotice, stopSignal: controller.signal }).coordinator.run();

    expect(sleeps).toEqual([]);
    expect(notices).toEqual([]);
    expect(pageStates(result)[2]).toEqual(['/b.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
  });

  it.each([
    ['the first', 0],
    ['the second', 1],
  ] as const)('7. does not check again when the runtime limit is reached after %s wait (the waits count toward the limit): the Run stops with the detail of the last attempt', async (_name, waitIndex) => {
    const MAX_RUNTIME_MS = 1_500;
    let harness: Harness | null = null;
    // その待ちで、注入した時計を上限の先まで進める。
    const { sleeps, sleep } = recordedSleep((_ms, index) => {
      if (harness !== null && index === waitIndex) {
        harness.world.nowMs += MAX_RUNTIME_MS;
      }
    });
    const { notices, onNotice } = recordedNotices();
    const made = checkpointHarness({
      site: unavailableAt('/b.html', RECOVERING_AT_SECOND_RECHECK),
      config: { crawl: { maxRuntimeMs: MAX_RUNTIME_MS } },
      sleep,
      onNotice,
    });
    harness = made.harness;

    const concluded = await concludedRun(made.harness);

    const result = concluded.result as AuditRunResult;
    expect(made.harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', ...repeated('/b.html', waitIndex + 1)]);
    expect(sleeps).toEqual(SITE_UNAVAILABLE_RECHECK_DELAYS_MS.slice(0, waitIndex + 1));
    expect(notices).toEqual(SITE_UNAVAILABLE_RECHECK_DELAYS_MS.slice(0, waitIndex + 1).map((_, index) => recheckNotice('/b.html', index + 1)));
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]],
      ['/c.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
      ['/d.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
    ]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE']);
    await expectFinishCheckpoint(concluded, 'STOPPED');
  });

  it('7a. does not wait at all when the runtime limit is already reached when the page is discarded', async () => {
    const { sleeps, sleep } = recordedSleep();
    const { notices, onNotice } = recordedNotices();
    const site = unavailableAt('/b.html', { ...RECOVERING_PAGE, durationMs: 2_000 });

    const result = await createHarness({ site, config: { crawl: { maxRuntimeMs: 1_500 } }, sleep, onNotice }).coordinator.run();

    expect(sleeps).toEqual([]);
    expect(notices).toEqual([]);
    expect(pageStates(result)[2]).toEqual(['/b.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE']);
  });

  it('8. does not check again nor slow down when the page also recorded a violation: the violation stops the Run as before', async () => {
    const { sleeps, sleep } = recordedSleep();
    const { notices, onNotice } = recordedNotices();
    const harness = createHarness({
      site: unavailableAt('/b.html', { ...RECOVERING_PAGE, violations: 1 }),
      config: { crawl: { minNavigationIntervalMs: SLOWDOWN_BASE_INTERVAL_MS } },
      sleep,
      onNotice,
    });

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', '/b.html']);
    expect(sleeps).toEqual([]);
    expect(notices).toEqual([]);
    expect(pageStates(result)[2]).toEqual(['/b.html', 'FAILED', [NAVIGATION_TIMEOUT_REASON]]);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(result.run.incompleteReasons).toEqual([SAFETY_VIOLATION_ABORT_SKIP]);
  });

  it('9. does not check the trigger page of the previous execution again: it is saved as an ordinary result and the Run stops (3.2.1)', async () => {
    const stopped = await recordedRun({ site: unavailableAt('/b.html') });
    const checkpoint = finishCheckpointOf(stopped.harness.coordinator.checkpointConclusion());
    const { sleeps, sleep } = recordedSleep();
    const { notices, onNotice } = recordedNotices();
    const { harness, recorder } = resumedHarness(
      { site: unavailableAt('/b.html', RECOVERING_PAGE), sleep, onNotice },
      resumeInputFrom(stopped, checkpoint),
    );

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/b.html']);
    expect(sleeps).toEqual([]);
    expect(notices).toEqual([]);
    expect(pageStates(result)[2]).toEqual(['/b.html', 'FAILED', [NAVIGATION_TIMEOUT_REASON]]);
    expect(recorder.pages().map(({ pageId }) => pageId)).toEqual([result.pages[2]?.pageId]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    expect(result.run.executions.map(({ endReason }) => endReason)).toEqual(['STOPPED_BY_SITE_UNAVAILABLE', 'STOPPED_BY_SITE_UNAVAILABLE']);
  });

  it('10. starts the stages again from the first wait for another page that becomes unavailable after a page that passed the recheck', async () => {
    const { sleeps, sleep } = recordedSleep();
    const { notices, onNotice } = recordedNotices();
    const site: FakeSite = { ...UNAVAILABILITY_SITE, '/b.html': RECOVERING_PAGE, '/d.html': RECOVERING_AT_SECOND_RECHECK };
    const harness = createHarness({ site, sleep, onNotice });

    const result = await harness.coordinator.run();

    const [firstDelayMs, secondDelayMs] = SITE_UNAVAILABLE_RECHECK_DELAYS_MS;
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', '/b.html', '/b.html', '/c.html', '/d.html', '/d.html', '/d.html']);
    expect(sleeps).toEqual([firstDelayMs, firstDelayMs, secondDelayMs]);
    expect(notices).toEqual([recheckNotice('/b.html', 1), recheckNotice('/d.html', 1), recheckNotice('/d.html', 2)]);
    expect(pageStates(result).map(([path, status]) => [path, status])).toEqual([
      [START_PATH, 'AUDITED'],
      ['/a.html', 'AUDITED'],
      ['/b.html', 'AUDITED'],
      ['/c.html', 'AUDITED'],
      ['/d.html', 'AUDITED'],
    ]);
    expect(result.run.incompleteReasons).toEqual([]);
    expect(result.run.runStatus).toBe('COMPLETE');

    // 対照: 後のページが 5 回とも不調なら、そのページで止まる（5 回監査する）。
    const stopping = createHarness({
      site: { ...UNAVAILABILITY_SITE, '/b.html': RECOVERING_PAGE, '/d.html': { attempts: repeated(UNAVAILABLE_ATTEMPT, MAX_RECHECKS + 1) } },
    });
    const stoppedResult = await stopping.coordinator.run();
    expect(stopping.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', '/b.html', '/b.html', '/c.html', ...repeated('/d.html', MAX_RECHECKS + 1)]);
    expect(pageStates(stoppedResult)[4]).toEqual(['/d.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]]);
    expect(stoppedResult.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
  });

  it('does not wait or check again when the state after the discard could not be saved (the failed save stops the Run first)', async () => {
    const { sleeps, sleep } = recordedSleep();
    const { notices, onNotice } = recordedNotices();
    // 4回目の状態の保存は、/b.html を捨てた後のもの。
    const { harness } = checkpointHarness({ site: unavailableAt('/b.html', RECOVERING_PAGE), sleep, onNotice }, { failStateAt: 4 });

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', '/b.html']);
    expect(sleeps).toEqual([]);
    expect(notices).toEqual([]);
    expect(pageStates(result).slice(2)).toEqual([
      ['/b.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]],
      ['/c.html', 'SKIPPED', [CHECKPOINT_WRITE_FAILED_SKIP]],
      ['/d.html', 'SKIPPED', [CHECKPOINT_WRITE_FAILED_SKIP]],
    ]);
  });

  it('keeps the Run going, the same as without a receiver, when the notice receiver throws or returns a rejected promise (for both kinds of notice)', async () => {
    const { sleep } = recordedSleep();
    const config = { crawl: { minNavigationIntervalMs: SLOWDOWN_BASE_INTERVAL_MS } };
    const expected = await createHarness({ site: unavailableAt('/b.html', RECOVERING_PAGE), config, sleep }).coordinator.run();
    for (const onNotice of [
      (): void => {
        throw new Error('notice failed');
      },
      (): Promise<void> => Promise.reject(new Error('notice rejected')),
    ] as const) {
      const spy = vi.fn(onNotice as (notice: RunNotice) => void);
      const harness = createHarness({ site: unavailableAt('/b.html', RECOVERING_PAGE), config, sleep, onNotice: spy });

      const result = await harness.coordinator.run();

      expect(spy.mock.calls.map(([notice]) => notice.kind)).toEqual(['SITE_UNAVAILABLE_RECHECK', 'SITE_UNAVAILABLE_SLOWDOWN']);
      expect(result.run.runStatus).toBe('COMPLETE');
      expect(result.statusInput.unhandledFailures).toBe(0);
      expect(pageStates(result)).toEqual(pageStates(expected));
      expect(result.run.incompleteReasons).toEqual(expected.run.incompleteReasons);
    }
  });

  it('rejects a notice receiver that is not a function with TypeError', () => {
    expect(() => createHarness({ site: UNAVAILABILITY_SITE, onNotice: 'notice' as unknown as RunCoordinatorDependencies['onNotice'] }))
      .toThrow(TypeError);
  });
});

// CCX-22（CC-085。DEF-102 の続き）: 外から渡す pacer。新しい Run はその pacer で待ち（記録は、`run()` を始めた時点からの差だけを数える）、再開の
// ときは使わずに、保存の記録から自分で作る。CLI（渡さない）は、今と同じ。
describe('RunCoordinator: the navigation pacer given from outside (CCX-22)', () => {
  const INTERVAL_MS = 5_000;
  /** 偽の時計の時刻を、`sleep` の分だけ進める pacer（`createHarness` の後に `bind` で時計をつなぐ）。 */
  const externalPacer = (): { readonly pacer: NavigationPacer; bind(world: FakeWorld): void } => {
    let bound: FakeWorld | null = null;
    let nowMs = 1_000_000;
    const pacer = createNavigationPacer({
      minIntervalMs: INTERVAL_MS,
      now: () => bound?.nowMs ?? nowMs,
      sleep: async (ms) => {
        if (bound === null) {
          nowMs += ms;
        } else {
          bound.nowMs += ms;
        }
      },
    });
    return { pacer, bind: (world) => { bound = world; } };
  };

  it('waits through the given pacer in a new Run, and records only the navigations of the Run', async () => {
    const external = externalPacer();
    // 呼ぶ側が先に行った読み込み（ログインの段）を 1 回、送った時刻の記録を 1 回。
    await external.pacer.beforeNavigation();
    external.pacer.recordDocumentRequestSent();
    let harness: Harness | undefined;
    harness = createHarness({
      site: { [START_PATH]: {} },
      config: { crawl: { minNavigationIntervalMs: INTERVAL_MS } },
      paceNavigations: true,
      navigationPacer: external.pacer,
      sleep: async (ms) => {
        if (harness !== undefined) {
          harness.world.nowMs += ms;
        }
      },
    });
    external.bind(harness.world);

    const result = await harness.coordinator.run();

    // robots.txt、sitemap.xml、Desktop、Mobile の 4 回。Run の記録には、呼ぶ側の 1 回を入れない。
    expect(result.run.load.navigationCount).toBe(4);
    expect(external.pacer.snapshot().navigationCount).toBe(5);
    // Run の最初の読み込み（robots.txt）も、呼ぶ側の読み込みから間隔を空けたので、待ちがある。
    expect(result.run.load.pacingWaitMs).toBe(external.pacer.snapshot().totalWaitMs);
    expect(result.run.load.pacingWaitMs).toBeGreaterThanOrEqual(INTERVAL_MS);
    // Page Auditor と factory に渡す pacer は、同じ部品（Run の記録だけを返す包み）。
    expect(harness.world.createdAuditors[0]?.navigationPacer.snapshot().navigationCount).toBe(4);
    await expectValidRun(result);
  });

  it('does not use the given pacer when it resumes a Run (the resumed record of its own pacer keeps the interval)', async () => {
    const options = { site: { [START_PATH]: { links: ['/a.html'] }, '/a.html': {} } };
    const uninterrupted = await recordedRun(options);
    const external = externalPacer();
    const { harness } = resumedHarness({ ...options, navigationPacer: external.pacer }, resumeInputAfter(uninterrupted, 1));
    external.bind(harness.world);

    const result = await harness.coordinator.run();

    expect(result.pages.map((page) => page.status)).toEqual(['AUDITED', 'AUDITED']);
    expect(external.pacer.snapshot().navigationCount).toBe(0);
  });

  it('rejects a given pacer without the operations with TypeError', () => {
    const { beforeNavigation, snapshot, raiseMinimumInterval } = externalPacer().pacer;
    expect(() => createHarness({
      site: { [START_PATH]: {} },
      navigationPacer: { beforeNavigation, snapshot, raiseMinimumInterval } as unknown as NavigationPacer,
    })).toThrow(TypeError);
  });
});

// MEM-3b（DEF-266）: Run Coordinator はページの本体を圧縮した置き場所に持ち、Run の終わりの集計を要約から作る。置き場所から戻したページの配列で、前の作り方
// （全ページの配列からの Cross-page rule と数え上げ）をやり直しても、同じ Finding・数・理由になる。
describe('MEM-3b: the Run finished with the page store is the same as the Run made from the page array', () => {
  it('gives the same pages, Findings, Cross-page Findings, counts and reasons as the arrays of the pages', async () => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/missing.html', '/b.html'], finding: true, interactions: [{ status: 'NOT_VERIFIABLE', notVerifiableKind: 'CHECK_NOT_COMPLETED' }] },
      '/a.html': { attempts: [{ outcome: 'TIMEOUT' }], finding: true, partial: true },
      '/missing.html': { attempts: [{ outcome: 'OK', httpStatus: 404 }] },
      '/b.html': {},
    };
    const harness = createHarness({ site, config: { crawl: { maxPages: 3 } } });
    const stored = await harness.coordinator.storedRun();
    const result = await auditRunArrayOf(stored);
    const crossPageInput = vi.mocked(evaluateCrossPageRules).mock.calls.at(-1)?.[0];
    if (crossPageInput === undefined) {
      throw new Error('the Cross-page rules were not evaluated');
    }

    // 前の作り方: 出力のページから、再試行の前の試行の Evidence を除いた形（評価の形）の配列。
    const evaluated = result.pages.map((page) => {
      const earlier = earlierAttemptEvidenceIds(result.run, page);
      return { ...page, evidence: page.evidence.filter(({ evidenceId }) => !earlier.has(evidenceId)) };
    });
    const pageFindings = evaluated.flatMap(({ findings }) => findings);
    const crossPage = evaluateCrossPageRules({ ...crossPageInput, pages: evaluated });
    expect(result.findings).toEqual([...pageFindings, ...crossPage.findings]);
    expect(crossPage.findings.length).toBeGreaterThan(0);
    expect(stored.pages.summaries().map(({ pageId }) => pageId)).toEqual(result.pages.map(({ pageId }) => pageId));
    expect(result.pages[0]?.evidence[0]?.type).toBe('metadata');
    expect(result.pages.find(({ pageUrl }) => pageUrl.endsWith('/a.html'))?.evidence.some(({ evidenceId }) =>
      earlierAttemptEvidenceIds(result.run, { pageUrl: urlOf('/a.html') }).has(evidenceId))).toBe(true);
    const pageCounts = countPagesByStatus(evaluated);
    expect(result.run).toMatchObject({
      auditedPageCount: pageCounts.audited,
      partialPageCount: pageCounts.partial,
      failedPageCount: pageCounts.failed,
      skippedPageCount: pageCounts.skipped,
      viewportPageCounts: countViewportPages(evaluated),
      unverifiedInteractionCount: countInteractionOutcomes(evaluated).unverified,
      unverifiedInternalLinkCount: crossPage.unverifiedInternalLinkCount,
      pageIncompleteReasonCounts: countPagesByIncompleteReason(evaluated),
    });
    expect(pageCounts.skipped).toBeGreaterThan(0);
    expect(result.statusInput.incompleteCollectorCount).toBe(countPartialViewports(evaluated));
    expect(codesOf(result.run.incompleteReasons)).toContain('MAX_PAGES_REACHED');
    await expectValidRun(result);
  });
});

// DUP（設計書 `2026-11-18-beaksight-same-structure-pages-design.md`）: 本物の Page Auditor に偽の読み込みの口を渡し、同じ作りの 2 つ目以降を軽い点検に、中身も
// 同じ画面を省く（Mobile を始めない）。チェックした画面だけの点検（WSO）では使わない。
describe('RunCoordinator: the pages of the same template (DUP)', () => {
  const CUSTOMERS = ['/customers/1', '/customers/2', '/c/3?returnTo=%2Fa', '/c/3?returnTo=%2Fb'];
  const sameTemplateHarness = (pageScope?: readonly string[]) => {
    const fake = createFakeAuditLoadPorts({
      view: (_name, { url }) => ({
        // 本文は path だけで決まる（戻り先の query だけが違う画面は、同じ中身）。
        collectDomEvidence: async (pageId) => dom(1, pageId, 'desktop', `本文 ${new URL(url()).pathname}`).payload,
        collectLayoutEvidence: async () => ({ status: 'COMPLETE', layout: EMPTY_STRESS_LAYOUT }),
        discoverLinks: async (pageId) => ({
          links: new URL(url()).pathname === START_PATH ? CUSTOMERS.map((href) => linkEvidence(pageId, url(), href)) : [],
          omittedLinkCount: 0,
        }),
      }),
    });
    const harness = createHarness({
      site: {},
      // 幅の走査はしない（偽の口の幅の走査は、見本の layout で照らし合わせに落ちる。1 回目と認めるには、軽い点検で省く段を終えている必要がある）。
      config: { audit: { screenshots: false, accessibility: false, performance: false, interactions: false }, viewports: { stressWidths: [] } },
      ...(pageScope === undefined ? {} : { pageScope }),
      createPageAuditor: ({ contextFactory: _contextFactory, ...dependencies }) =>
        new PageAuditor({ ...dependencies, auditLoadPorts: fake.ports, createRuleEngine: NO_RULES }),
    });
    return { harness, fake };
  };
  const pageOf = (result: AuditRunResult, path: string): PageAuditResult | undefined => result.pages.find(({ pageUrl }) => pageUrl === `${ORIGIN}${path}`);

  it('audits lightly the second page of a template, skips Mobile of a page of the same content, and counts them in run.json', async () => {
    const { harness, fake } = sameTemplateHarness();
    const result = await harness.coordinator.run();
    expect(pageOf(result, '/customers/1')?.sameness).toBeUndefined();
    expect(pageOf(result, '/customers/2')?.sameness).toEqual({ depth: 'LIGHT', sameAs: pageOf(result, '/customers/1')?.pageId });
    expect(pageOf(result, '/c/3?returnTo=%2Fb')?.sameness).toEqual({ depth: 'SAME', sameAs: pageOf(result, '/c/3?returnTo=%2Fa')?.pageId });
    expect(pageOf(result, '/c/3?returnTo=%2Fb')?.status).toBe('AUDITED');
    expect(fake.events.filter((event) => event === 'open:mobile')).toHaveLength(4);
    expect(result.run.pageSamenessCounts).toEqual({ lightPages: 1, samePages: 1 });
    // 省いた画面の Mobile は、途中で止まった理由として数えない。
    expect((result.run.pageIncompleteReasonCounts ?? []).map(({ code }) => code)).not.toContain('SAME_CONTENT_AS_EARLIER_PAGE');
    // REV-DUP の M-9: まだ見ていない Mobile の数にも入れない。
    expect(result.run.viewportPageCounts.mobile.skipped).toBe(0);
  });

  it('audits fully every checked screen of the inspection of the checked screens only (WSO)', async () => {
    const { harness } = sameTemplateHarness(['/customers/1', '/customers/2'].map((path) => `${ORIGIN}${path}`));
    const result = await harness.coordinator.run();
    expect(result.pages.map(({ sameness }) => sameness)).toEqual([undefined, undefined]);
    expect(result.run.pageSamenessCounts).toBeUndefined();
  });
});

// WSO: 「チェックした画面だけ」の点検は、渡された画面だけを読み、リンク先へ広げない。削除の語の画面は読まない（守りは変えない）。範囲は run.json と保存に残る。
describe('RunCoordinator: the inspection of the checked screens only (WSO)', () => {
  const SCOPED_SITE: FakeSite = {
    [START_PATH]: { links: ['/items', '/other.html'] },
    '/items': { links: ['/items/new', '/other.html', '/items/1/delete'] },
    '/items/new': { links: ['/items', '/other.html'] },
    '/other.html': {},
    '/items/1/delete': {},
  };
  const scope = ['/items/new', '/items', '/items/1/delete'].map((path) => `${ORIGIN}${path}`);

  it('reads only the given screens in the given order, and records the scope in run.json and in the saved state', async () => {
    const { harness, recorder } = checkpointHarness({ site: SCOPED_SITE, pageScope: scope });
    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/items/new', '/items']);
    // REV-WSO の M-1: 数は、読めた画面の数（削除の語の画面は数えない）。
    expect(result.run.pageScope).toEqual({ kind: 'CHECKED_WRITE_SCREENS', pageCount: 2 });
    expect(recorder.states().every((state) => state.pageScope?.kind === 'CHECKED_WRITE_SCREENS')).toBe(true);
    await expectValidRun(result);
  });

  // REV-WSO の I-2: 範囲つきの Run は sitemap.xml を取りに行かず、サイトの全部を巡回した前提の「sitemap にあるのに発見されませんでした」を出さない。
  it('does not fetch the sitemap nor say that the URLs of the sitemap were not discovered', async () => {
    const harness = createHarness({ site: SCOPED_SITE, sitemapUrls: [START_PATH, '/other.html', '/items'], pageScope: scope });
    const result = await harness.coordinator.run();
    expect(harness.metadata.mock.calls.map(([options]) => options.skipSitemap)).toEqual([true]);
    expect(result.findings.filter(({ ruleId }) => ruleId === 'SITEMAP_URL_NOT_DISCOVERED')).toEqual([]);
    const whole = await createHarness({ site: SCOPED_SITE, sitemapUrls: [START_PATH, '/other.html', '/items', '/never.html'] }).coordinator.run();
    expect(whole.findings.filter(({ ruleId }) => ruleId === 'SITEMAP_URL_NOT_DISCOVERED').length).toBeGreaterThan(0);
  });

  it('keeps the whole site crawl without the scope', async () => {
    const harness = createHarness({ site: SCOPED_SITE });
    const result = await harness.coordinator.run();
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toContain('/other.html');
    expect(result.run.pageScope).toBeUndefined();
  });
});

// PERF-02 の S8（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 1 章・5 章）: 点検の段の輪は、取得・実行・確定に分かれ、確定は取った順（論理の順）。
describe('RunCoordinator: the page works are committed in the logical order (PERF-02 S8)', () => {
  it('commits the pages in the claimed order with the same page IDs as the serial Run, even when they finish in reverse with two lanes', async () => {
    const finished: string[] = [];
    let bFinished = (): void => undefined;
    const bDone = new Promise<void>((resolve) => {
      bFinished = resolve;
    });
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      // a は b が終わるまで返らない（後に取った b が先に終わる）。
      '/a.html': { links: ['/c.html'], beforeReturn: async () => {
        await bDone;
        finished.push('/a.html');
      } },
      '/b.html': { links: ['/d.html'], beforeReturn: async () => {
        finished.push('/b.html');
        bFinished();
      } },
      '/c.html': {},
      '/d.html': {},
    };
    // 直列の比べ（終わる順を決める待ちを外す。直列では a が b を待つと進まない）。
    const serialSite: FakeSite = Object.fromEntries(Object.entries(site).map(([path, { beforeReturn: _wait, ...spec }]) => [path, spec]));
    const serial = await createHarness({ site: serialSite }).coordinator.run();
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2 });
    const result = await harness.coordinator.run();

    expect(finished).toEqual(['/b.html', '/a.html']);
    const idsByPath = (pages: readonly PageAuditResult[]) => pages.map((page) => [pathOf(page.pageUrl), page.pageId]);
    expect(idsByPath(result.pages)).toEqual(idsByPath(serial.pages));
    const pageIdOf = (path: string) => result.pages.find((page) => pathOf(page.pageUrl) === path)?.pageId;
    expect(recorder.states().at(-1)?.completedPageIds).toEqual([START_PATH, '/a.html', '/b.html', '/c.html', '/d.html'].map(pageIdOf));
  });

  // PERF-03 の S7（設計書 3 章）: Page Auditor はレーンごとに 1 つで、FRET・通知の覚えと開いた状態の受け付けは、レーンをまたいで Run で 1 回。保存には確定したものだけ。
  it('makes one Page Auditor per lane that share the Run memory and the opened states, and saves the committed reservations', async () => {
    const opened = createSha256Fingerprint('opened-state');
    const openedByB = createSha256Fingerprint('opened-state-of-b');
    const taken: string[] = [];
    const take = (path: string) => (deps: PageAuditorDependencies): void => {
      if (deps.auditMemory?.claim('fret') === true) taken.push(`memory:${path}`);
      if (deps.acceptOpenedStructure?.(opened) === true) taken.push(`opened:${path}`);
      if (path === '/b.html') deps.acceptOpenedStructure?.(openedByB);
    };
    let bFinished = (): void => undefined;
    const bDone = new Promise<void>((resolve) => {
      bFinished = resolve;
    });
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      // a と b を同時に動かす（a は b が終わるまで返らない）。先に取った a が受け付ける。
      '/a.html': { duringAudit: take('/a.html'), beforeReturn: () => bDone },
      '/b.html': { duringAudit: take('/b.html'), beforeReturn: async () => bFinished() },
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2 });
    await harness.coordinator.run();

    expect(harness.world.createdAuditors).toHaveLength(2);
    expect(taken).toEqual(['memory:/a.html', 'opened:/a.html']);
    // b は a より先に終わるが、a の確定の保存には、まだ確定していない b の予約を書かない。
    const keysByCompleted = recorder.states().map((state) => [state.completedPageIds.length, state.frontier.openedStructureKeys]);
    expect(keysByCompleted.filter(([completed]) => completed === 2)).toEqual([[2, [opened]]]);
    expect(keysByCompleted.at(-1)).toEqual([3, [opened, openedByB]]);
  });

  // PERF-03 の S6（設計書 0 章・3 章・4 章）: レーンの作業の終わりに許可を決着させ、ページの Ledger は作業の帰属から読み、P=2 では見せたまま待たない。
  it('settles the permit of a lane at the end of its work, reads the page Ledgers of each work, and does not keep the last page shown (P=2)', async () => {
    const depsOf = new Map<string, PageAuditorDependencies>();
    const keep = (path: string) => (deps: PageAuditorDependencies): void => {
      depsOf.set(path, deps);
    };
    const permitOf = (path: string): Promise<number> => {
      const deps = depsOf.get(path);
      const lane = deps?.workContextFactory?.().lane;
      if (deps === undefined || lane === undefined) throw new Error(`no lane for ${path}`);
      return deps.navigationPacer.beforeNavigation(lane);
    };
    let aPermitTaken = (): void => undefined;
    const aTook = new Promise<void>((resolve) => {
      aPermitTaken = resolve;
    });
    const follows: (boolean | undefined)[] = [];
    let calls: readonly AuditCall[] = [];
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      // a は許可を取ったまま送らずに終える。b は、その後に許可を求める（a のレーンの終わりで決着しなければ待ち続ける）。a の間は c が待ち行列にある。
      '/a.html': {
        duringAudit: keep('/a.html'),
        beforeReturn: async () => {
          follows.push(calls.find(({ url }) => pathOf(url) === '/a.html')?.attempt?.nextPageFollows?.([]));
          await permitOf('/a.html');
          aPermitTaken();
        },
      },
      '/b.html': { duringAudit: keep('/b.html'), beforeReturn: async () => { await aTook; await permitOf('/b.html'); } },
      '/c.html': {},
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2 });
    calls = harness.world.auditCalls;

    await harness.coordinator.run();

    // a と b を重ねても、各ページの保存の Ledger は、その作業の Desktop と Mobile の 2 つだけ。
    expect(recorder.pages().map(({ safetyLedgerSnapshots }) => safetyLedgerSnapshots.length)).toEqual([2, 2, 2, 2]);
    // 待ち行列に c があっても、P=2 では最後の画面を見せたまま待たない（次の作業は、ほかのレーンが自分で待つ）。
    expect(follows).toEqual([false]);
  });
});

// PERF-09 G4（設計書 `2026-11-26-beaksight-perf-09-lane-governor-design.md` 5 章）: 点検の段は governor の枠で並べる。
describe('RunCoordinator: the lane governor of the page works (PERF-09 G4)', () => {
  const meteredSite = (meter: ReturnType<typeof concurrencyMeter>): FakeSite => {
    const spec = { duringAudit: meter.enter, beforeReturn: meter.leave };
    return {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html', '/d.html'], ...spec },
      '/a.html': spec, '/b.html': spec, '/c.html': spec, '/d.html': spec,
    };
  };
  const idsByPath = (pages: readonly PageAuditResult[]) => pages.map((page) => [pathOf(page.pageUrl), page.pageId]);

  it('runs one work at a time with a capacity of one, and keeps the serial meaning when the capacity moves 2, 1, 2', async () => {
    const fixed = concurrencyMeter();
    await createHarness({ site: meteredSite(fixed), pageWorkParallelism: 2 }).coordinator.run();
    expect(fixed.max()).toBe(2);
    const one = concurrencyMeter();
    const governor = fakeRunLaneGovernor([1]);
    await createHarness({ site: meteredSite(one), pageWorkParallelism: 8, runLaneGovernor: governor.factory }).coordinator.run();
    expect(one.max()).toBe(1);
    expect(governor.limits).toEqual([RUN_LANE_CEILING]);

    const serial = await createHarness({ site: meteredSite(concurrencyMeter()) }).coordinator.run();
    const moving = concurrencyMeter();
    const result = await createHarness({
      site: meteredSite(moving), pageWorkParallelism: 2, runLaneGovernor: fakeRunLaneGovernor([2, 2, 1, 1, 1, 2]).factory,
    }).coordinator.run();
    expect(moving.max()).toBe(2);
    expect(idsByPath(result.pages)).toEqual(idsByPath(serial.pages));
    expect(result.pages.map(({ status }) => status)).toEqual(serial.pages.map(({ status }) => status));
  });

  // PERF-09 G5: 前の段で上げた間隔（持ち越し）は、始めから減速として見る（前の段の持ち越しから作った外の pacer を使う新しい Run）。
  it('sees an interval raised by the previous stage as a slowdown from the start', async () => {
    const slowedWith = async (carriedMinIntervalMs: number): Promise<readonly boolean[]> => {
      const governor = fakeRunLaneGovernor([1]);
      const config = { crawl: { minNavigationIntervalMs: 1_000 } };
      const navigationPacer = createNavigationPacer({ minIntervalMs: carriedMinIntervalMs, now: () => 0, sleep: async () => undefined });
      await createHarness({
        site: meteredSite(concurrencyMeter()), config, pageWorkParallelism: 2, runLaneGovernor: governor.factory, navigationPacer,
        stageCarry: { serviceRequestWindowMs: [], record: () => undefined, carriedMinIntervalMs },
      }).coordinator.run();
      return governor.slowedAtStart;
    };
    expect(await slowedWith(2_000)).toEqual([true]);
    expect(await slowedWith(1_000)).toEqual([false]);
  });

});

// PERF-03 の S10（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 2 章。案 C）: DUP の決め所は、確定済みの表と実行中の先行が公開した決めで見込み、
// 確定のときに本物の表で照らす。違えば 1 回だけ作り直す（答えは直列と同じ）。
describe('RunCoordinator: the expected sameness of the page works and the check at the commit (PERF-03 S10)', () => {
  const gate = () => {
    let open = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open: () => open() };
  };
  // 直列の比べ（決める順と終わる順の待ちを外す）。
  const withoutWaits = (site: FakeSite): FakeSite => Object.fromEntries(Object.entries(site).map(([path, { beforeReturn: _wait, template, ...spec }]) => [
    path,
    { ...spec, ...(template === undefined ? {} : { template: { key: template.key, content: template.content } }) },
  ]));
  /** 画面ごとの最後の決め（`深さ:同じとした画面の path`）。 */
  const finalDecisionsOf = (harness: Harness, result: AuditRunResult): Record<string, string> => {
    const pathOfId = new Map(result.pages.map((page) => [page.pageId, pathOf(page.pageUrl)]));
    return Object.fromEntries(harness.world.samenessDecisions.map(({ path, depth, sameAs }) => [path, `${depth}:${sameAs === null ? '-' : pathOfId.get(sameAs)}`]));
  };
  const decisionsOf = (harness: Harness, path: string): string[] =>
    harness.world.samenessDecisions.filter((decision) => decision.path === path).map(({ depth }) => depth);
  const runWith = async (site: FakeSite, options: Partial<HarnessOptions> = {}) => {
    const harness = createHarness({ site, pageWorkParallelism: 2, ...options });
    const result = await harness.coordinator.run();
    return { harness, result, decisions: finalDecisionsOf(harness, result) };
  };
  const FAILED_LOAD: AttemptSpec = { outcome: 'FAILED', detail: 'net::ERR_ABORTED' };

  it('lets a later work of the same template take the published decision of the earlier one without a redo', async () => {
    const aDecided = gate();
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { template: { key: 't', content: 'a', after: aDecided.open }, beforeReturn: () => bDone.promise },
      '/b.html': { template: { key: 't', content: 'b', before: () => aDecided.promise }, beforeReturn: async () => bDone.open() },
    };
    const serial = await runWith(withoutWaits(site), { pageWorkParallelism: 1 });
    const parallel = await runWith(site);
    expect(parallel.decisions).toEqual(serial.decisions);
    expect(parallel.decisions['/b.html']).toBe('LIGHT:/a.html');
    expect(decisionsOf(parallel.harness, '/b.html')).toEqual(['LIGHT']);
  });

  it('expects a different template of an earlier work that has not decided yet, and redoes the later work once at the commit', async () => {
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { template: { key: 't', content: 'a', before: () => bDone.promise } },
      '/b.html': { template: { key: 't', content: 'b' }, beforeReturn: async () => bDone.open() },
    };
    const serial = await runWith(withoutWaits(site), { pageWorkParallelism: 1 });
    const parallel = await runWith(site);
    expect(parallel.decisions).toEqual(serial.decisions);
    expect(decisionsOf(parallel.harness, '/b.html')).toEqual(['FULL', 'LIGHT']);
  });

  /** DEF-410: 画面の `PAGE_WORK` の行の、試行の番号と、確定のときに成り立たなかった照らしの条件と、外れた使い回しの数。 */
  const pageWorkRowsOf = async ({ harness, result }: Awaited<ReturnType<typeof runWith>>, path: string) => {
    const text = await readFile(join(runArtifactDirectory(harness.outputDirectory, result.run.runId), DEBUG_TIMING_FILE_NAME), 'utf8');
    const pageId = result.pages.find((page) => pathOf(page.pageUrl) === path)?.pageId;
    return text.trim().split('\n')
      .map((line) => JSON.parse(line) as { point: string; pageId?: string; counts?: Record<string, number>; labels?: Record<string, string> })
      .filter(({ point, pageId: own }) => point === 'PAGE_WORK' && own === pageId)
      .map(({ counts, labels }) => [counts?.['pass'], labels?.['redoBy'], counts?.['reuseBroken']]);
  };

  // DEF-325（DEF-317 の設計書 5 章）: 後の作業は、論理の順で前の作業のまだ確定していない Interaction の記録を使い回す。その前の作業が作り直されたら、
  // 使い回した作業も確定のときの照らしで作り直し、作り直しでは確定した記録を使う（答えは直列と同じ）。
  it('lets a later work use an unconfirmed interaction result of an earlier work, and redoes it when that earlier work is redone', async () => {
    const bDone = gate();
    const bRecorded = gate();
    const recorded: string[] = [];
    const used: (string | null)[] = [];
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      '/a.html': { template: { key: 't', content: 'a', before: () => bDone.promise } },
      '/b.html': {
        duringAudit: (deps) => {
          // 記録する Evidence は、この試行の結果に残るもの（偽の Page Auditor は、この後 link、interaction の順に採番する）。
          const evidenceId = createEvidenceId('interaction', deps.allocator.snapshot().nextEvidenceSequence + 1);
          recorded.push(evidenceId);
          deps.auditMemory?.recordDecidedInteraction('k', { pageId: 'PAGE-000003' as never, evidenceId, payload: {} as never });
          bRecorded.open();
        },
        interactions: [{ status: 'VERIFIED' }],
        template: { key: 't', content: 'b' },
        beforeReturn: async () => bDone.open(),
      },
      '/c.html': {
        duringAudit: (deps) => {
          void bRecorded.promise.then(() => used.push(deps.auditMemory?.decidedInteraction('k')?.evidenceId ?? null));
        },
      },
    };
    const parallel = await runWith(site, { pageWorkParallelism: 3, debugTiming: true });
    expect(decisionsOf(parallel.harness, '/b.html')).toEqual(['FULL', 'LIGHT']);
    expect(parallel.harness.world.auditCalls.filter(({ url }) => pathOf(url) === '/c.html')).toHaveLength(2);
    expect(recorded).toHaveLength(2);
    expect(used).toEqual(recorded);
    // DEF-410: c の作り直しは、外れた使い回し 1 件のため。b は DUP の決めのため。作り直しの試行は照らしが合う。
    expect(await pageWorkRowsOf(parallel, '/c.html')).toEqual([[1, 'INTERACTION_REUSE', 1], [2, undefined, undefined]]);
    expect(await pageWorkRowsOf(parallel, '/b.html')).toEqual([[1, 'DUP_DECISION', undefined], [2, undefined, undefined]]);
  });

  // DEF-327（設計書 `2026-11-30-beaksight-perf-09-pacing-bound-lanes-design.md` 2.2）: 後の作業 b が、前の作業 a の確かめている候補を待つ間に、a の終わり・捨て・例外、
  // 別の作業 c の不調・違反・切れ（halt）で、待ちが必ず解ける（解けなければ Run が終わらず、時間切れで落ちる）。時間の上限は Page Auditor が待ちを終える。M-3:
  // 利用者の停止では、自分で確かめずに待ちを続け、a の終わりで解ける。a・b・c の順に取り、halt の場面の a は b の待ちが解けるまで返らない（a の終わりでは解けない）。
  it.each([
    { name: 'the earlier work ends without ending its check' },
    // DUP の照らし違いの作り直し（REDO）と、止める印の後の捨て（DROP）でも、待つ作業は残らない。
    { name: 'the earlier work is redone', a: { redone: true }, aRuns: 2 },
    { name: 'the earlier work is dropped after the stop', a: { redone: true, stop: true } },
    { name: 'the earlier work throws', a: { throws: true } },
    { name: 'another lane finds the unavailability', c: { attempts: [UNAVAILABLE_ATTEMPT] } },
    { name: 'another lane finds a violation', c: { violations: 1 } },
    { name: 'another lane loses the session', c: { authSessionLostDetail: 'desktop:navigation' } },
    { name: 'the user stops the Run', c: {}, stop: true },
  ] as readonly {
    readonly name: string; readonly aRuns?: number; readonly stop?: boolean; readonly c?: FakePageSpec;
    readonly a?: { readonly throws?: boolean; readonly redone?: boolean; readonly stop?: boolean };
  }[])('wakes a later work waiting for the check of an earlier work when $name', async ({ a, c, stop, aRuns }) => {
    const aStarted = gate();
    const bWaiting = gate();
    const bWoken = gate();
    let woken = false;
    let wokenBeforeEnd = false;
    const controller = new AbortController();
    const started: (boolean | undefined)[] = [];
    let bDeps: PageAuditorDependencies | undefined;
    const bMemory = (): NonNullable<PageAuditorDependencies['auditMemory']> => {
      const memory = bDeps?.auditMemory;
      if (memory === undefined) throw new Error('no audit memory');
      return memory;
    };
    const aSpec: FakePageSpec = {
      duringAudit: (deps) => {
        started.push(deps.auditMemory?.startInteractionCheck('k', true));
        aStarted.open();
      },
      beforeReturn: async () => {
        await bWaiting.promise;
        if (stop === true) {
          await wait(5);
          wokenBeforeEnd = woken;
        } else if (c !== undefined) {
          await bWoken.promise;
        }
        if (a?.throws === true) throw new Error('the earlier work failed');
      },
    };
    const site: FakeSite = {
      [START_PATH]: { links: a?.redone === true ? ['/r.html', '/a.html', '/b.html'] : c === undefined ? ['/a.html', '/b.html'] : ['/a.html', '/b.html', '/c.html'] },
      // r は a より後に決め、同じ作りなので、a（先に決めた FULL）は照らしが違い、作り直すか捨てる。
      '/r.html': { template: { key: 't', content: 'r', before: () => bWaiting.promise } },
      '/a.html': { ...aSpec, ...(a?.redone === true ? { template: { key: 't', content: 'a' } } : {}) },
      '/b.html': {
        duringAudit: (deps) => {
          bDeps = deps;
        },
        beforeReturn: async () => {
          await aStarted.promise;
          started.push(bMemory().startInteractionCheck('k', true));
          if (a?.stop === true) controller.abort();
          const waiting = bMemory().earlierInteractionChecksSettled('k');
          bWaiting.open();
          await waiting;
          woken = true;
          bWoken.open();
        },
      },
      '/c.html': {
        ...c,
        beforeReturn: async () => {
          await bWaiting.promise;
          if (stop === true) controller.abort();
        },
      },
    };
    const harness = createHarness({ site, pageWorkParallelism: 3, stopSignal: controller.signal, sleep: async () => undefined });
    await harness.coordinator.run();
    // 先に取った a は確かめ、後の b は最中と知る（待ちは解けた）。
    expect(started.slice(0, 2)).toEqual([true, false]);
    expect([woken, wokenBeforeEnd]).toEqual([true, false]);
    expect(harness.world.auditCalls.filter(({ url }) => pathOf(url) === '/a.html')).toHaveLength(aRuns ?? 1);
  });

  // I-3（同じ設計書 4 章）: 不調で捨てた試行（a）と、Evidence を捨てた画面（b。範囲の外への移動など）の Interaction の記録は、確定の後に使い回さない。P=2 で
  // 見込みで使った作業は、確定のときの照らしで作り直す。どちらも最後の試行は使い回さない。FRET の鍵は今のまま残る。
  it.each([1, 2])('does not reuse an interaction record whose evidence does not stay in the Run (%i lanes)', async (pageWorkParallelism) => {
    const used: Record<string, (string | null)[]> = { '/a.html': [], '/c.html': [], '/d.html': [] };
    const claimed: (boolean | undefined)[] = [];
    const bRecorded = gate();
    const use = (path: string, key: string) => (deps: PageAuditorDependencies): void => {
      used[path]?.push(deps.auditMemory?.decidedInteraction(key)?.evidenceId ?? null);
    };
    const record = (deps: PageAuditorDependencies, key: string, page: number): void => deps.auditMemory?.recordDecidedInteraction(key, {
      pageId: `PAGE-00000${String(page)}` as never, evidenceId: `EV-INTERACTION-90000${String(page)}` as never, payload: {} as never,
    });
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html', '/d.html'] },
      '/a.html': {
        attempts: [UNAVAILABLE_ATTEMPT],
        duringAudit: (deps) => {
          use('/a.html', 'ka')(deps);
          claimed.push(deps.auditMemory?.claim('fret'));
          record(deps, 'ka', 2);
        },
      },
      '/b.html': {
        duringAudit: (deps) => {
          record(deps, 'kb', 3);
          bRecorded.open();
        },
      },
      '/c.html': { duringAudit: (deps) => { if (pageWorkParallelism === 1) use('/c.html', 'kb')(deps); else void bRecorded.promise.then(() => use('/c.html', 'kb')(deps)); } },
      '/d.html': { duringAudit: use('/d.html', 'ka') },
    };
    await runWith(site, { pageWorkParallelism, sleep: async () => undefined });
    expect(used['/a.html']?.slice(0, 2)).toEqual([null, null]);
    expect(claimed.slice(0, 2)).toEqual([true, false]);
    expect([used['/c.html']?.at(-1), used['/d.html']?.at(-1)]).toEqual([null, null]);
  });

  // 設計書 `2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` 2.3 の m-4: 待つ間に何度も呼ぶ違反の確かめは、Ledger の写しを作らずに数だけを読む。
  it('reads only the violation count for the check called again and again during a wait', async () => {
    const snapshot = vi.spyOn(SafetyLedger.prototype, 'snapshot');
    const read: { readonly detected: boolean | undefined; readonly copies: number }[] = [];
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html'] },
      '/a.html': { beforeReturn: async () => {
        const before = snapshot.mock.calls.length;
        read.push({ detected: lastDeps?.safetyViolationDetected?.(), copies: snapshot.mock.calls.length - before });
      }, duringAudit: (deps) => { lastDeps = deps; } },
    };
    let lastDeps: PageAuditorDependencies | null = null;
    try {
      await runWith(site, { pageWorkParallelism: 1 });
    } finally {
      snapshot.mockRestore();
    }
    expect(read).toEqual([{ detected: false, copies: 0 }]);
    const ledger = new SafetyLedger();
    recordViolations(ledger, 2, 'TEST_VIOLATION');
    expect(ledger.invariantViolationCount).toBe(ledger.snapshot().invariantViolationCount);
  });

  // DEF-330（設計書 `2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` 2.2）: 不調で捨てた試行の、開いた状態の予約（構造と組）は外し、確かめ直しが
  // もう一度受け付ける。P=2 で、捨てた試行の構造を「見た」と記録した後の画面（b）の結果は使い回さない（使い回すと、開いた状態の証拠が Run のどこにも残らない）。
  it.each([
    { name: 'one lane', pageWorkParallelism: 1 },
    { name: 'two lanes', pageWorkParallelism: 2 },
    { name: 'two lanes, the seen structure recorded after the drop', pageWorkParallelism: 2, recordedAfterDrop: true },
  ])('DEF-330: accepts the opened states again when a page dropped as unavailable is rechecked: $name', async ({ pageWorkParallelism, recordedAfterDrop }) => {
    const aDropped = gate();
    const K = createSha256Fingerprint('opened by the dropped attempt');
    const accepted: (boolean | undefined)[] = [];
    const reused: unknown[] = [];
    const seenByB: (boolean | undefined)[] = [];
    const aStarted = gate();
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': {
        attempts: [UNAVAILABLE_ATTEMPT],
        duringAudit: (deps) => {
          reused.push(deps.auditMemory?.decidedInteraction('menu') ?? null);
          accepted.push(deps.acceptOpenedStructure?.(K), deps.acceptOpenedPress?.({ structureKey: K, candidateId: 'x', ordinal: 0 }));
          aStarted.open();
        },
        beforeReturn: async () => { if (pageWorkParallelism === 2 && recordedAfterDrop !== true) await bDone.promise; },
      },
      '/b.html': {
        template: { key: 'b', content: 'b', before: () => aStarted.promise },
        interactions: [{
          status: 'VERIFIED',
          decidedKey: 'menu',
          opened: async () => {
            if (recordedAfterDrop === true) await aDropped.promise;
            return { structureKey: K, status: 'SAME_STRUCTURE_SEEN' };
          },
        }],
        duringAudit: (deps) => {
          if (pageWorkParallelism === 2) void aStarted.promise.then(() => seenByB.push(deps.acceptOpenedStructure?.(K)));
        },
        beforeReturn: async () => bDone.open(),
      },
    };
    // 確かめ直しの待ち（捨てた後）。
    await runWith(site, { pageWorkParallelism, sleep: async () => aDropped.open() });
    // I-2: 捨てた a の予約を見た b も捨てて、確かめ直した a の後に取り直す（前の期待は 1 回。b の「見た」は確かめ直した a の構造になる）。
    expect(seenByB).toEqual(pageWorkParallelism === 2 ? [false, false] : []);
    expect(accepted).toEqual([true, true, true, true]);
    expect(reused).toEqual([null, null]);
  });

  // DEF-330: 再開では、開いた状態の鍵の持ち主を保存済みの画面の記録から作り直す。読み直す画面は自分の鍵を受け付け直し、証拠がどの画面にも残っていない鍵は
  // （前の版が不調で捨てた試行の分など）だれでも受け付け直す。ほかの画面の鍵は受け付けない。
  it.each([
    { name: 'replaced', attempts: [], later: true },
    { name: 'dropped', attempts: [UNAVAILABLE_ATTEMPT], later: false },
  ] as readonly { readonly name: string; readonly attempts: readonly AttemptSpec[]; readonly later: boolean }[])('DEF-330: accepts the opened states of a page again when it is read again after a resume: $name', async ({ attempts, later }) => {
    const [own, others, lost, notAgain] = ['own', 'others', 'lost', 'notAgain'].map((name) => createSha256Fingerprint(name)) as [string, string, string, string];
    const press = { structureKey: own, candidateId: 'x', ordinal: 0 };
    const opened = (structureKey: string): InteractionSpec => ({ status: 'VERIFIED', opened: async () => ({ structureKey, status: 'AUDITED' }) });
    const take = (keys: readonly string[]) => (deps: PageAuditorDependencies): void => {
      keys.forEach((key) => deps.acceptOpenedStructure?.(key));
      deps.acceptOpenedPress?.(press);
    };
    const links = [START_PATH, '/a.html', '/b.html', '/c.html'];
    const recorded = await recordedRun({ site: {
      [START_PATH]: { links, interactions: [opened(others)], duringAudit: take([others, lost]) },
      '/a.html': { interactions: [opened(own), opened(notAgain)], duringAudit: take([own, notAgain]) },
      '/b.html': {},
      '/c.html': {},
    } });
    const saved = savedStateAfter(recorded, 2);
    const resumeFrom = resumeInputAfter(recorded, 2, {
      executions: [{ ...saved.executions[0], finishedAt: saved.savedAt, endReason: 'STOPPED_BY_RUNTIME_LIMIT' }],
    });
    const cut = { code: 'MAX_RUNTIME_REACHED', detail: null } as const;
    const pages = (resumeFrom.pages as readonly RunCheckpointPage[]).map((page) => (pathOf(page.url) === '/a.html'
      ? { ...page, result: { ...page.result, incompleteReasons: [...page.result.incompleteReasons, cut] } }
      : page));
    const accepted: Record<string, readonly (boolean | undefined)[]> = {};
    const tryAll = (path: string) => (deps: PageAuditorDependencies): void => {
      const keys = path === '/a.html' ? [own, others, lost] : [own, others, lost, notAgain];
      accepted[path] = [...keys.map((key) => deps.acceptOpenedStructure?.(key)), deps.acceptOpenedPress?.(press)];
    };
    const { recorder, harness } = resumedHarness({ site: {
      [START_PATH]: { links },
      '/a.html': { attempts, duringAudit: tryAll('/a.html') },
      '/b.html': { duringAudit: tryAll('/b.html') },
      '/c.html': {},
    }, sleep: async () => undefined }, { ...resumeFrom, pages });
    await harness.coordinator.run();
    // 読み直す a: 自分の鍵と組、失われた鍵を受け付け、ほかの画面（開始の URL）の鍵は受け付けない。
    expect(accepted['/a.html']).toEqual([true, false, true, true]);
    if (later) {
      // 置き換えた後: 受け付け直した鍵は a のもの。受け付け直さなかった鍵（証拠が置き換わって残っていない）は、後の画面が受け付ける。
      expect(accepted['/b.html']).toEqual([false, false, false, true, false]);
    } else {
      // 捨てた後: 前の結果のままなので、自分の鍵と組を失わない（失われた鍵は、また受け付けられる）。
      expect([...recorder.states().at(-1)?.frontier.openedStructureKeys ?? []].sort()).toEqual([own, others, notAgain].sort());
      expect(recorder.states().at(-1)?.frontier.openedPresses).toEqual([press]);
    }
  });

  /** 画面の結果に残る、監査した開いた状態の構造の鍵と、残っていない記録を指す使い回しの数。 */
  const openedIn = (pages: readonly Pick<PageAuditResult, 'evidence'>[]) => {
    const records = pages.flatMap(({ evidence }) => evidence);
    const interactions = records.flatMap((record) => (record.type === 'interaction' ? [record] : []));
    const ids = new Set(records.map(({ evidenceId }) => evidenceId));
    return {
      audited: interactions.flatMap(({ payload }) => (payload.openedState?.status === 'AUDITED' ? [payload.openedState.structureKey] : [])),
      dangling: interactions.filter(({ payload }) => payload.reusedFrom !== undefined && !ids.has(payload.reusedFrom.evidenceId)).length,
    };
  };
  /** 共通のメニューを開く候補（構造 `K` を受け付ければ監査し、見た構造なら監査しない）。 */
  const menuOpening = (structureKey: string, extra: Partial<{ before: () => Promise<void>; after: () => void; skips: () => boolean }> = {}): InteractionSpec => ({
    status: 'VERIFIED',
    decidedKey: 'menu',
    opened: async (deps) => {
      await extra.before?.();
      if (extra.skips?.() === true) return null;
      const status = deps.acceptOpenedStructure?.(structureKey) === true ? 'AUDITED' : 'SAME_STRUCTURE_SEEN';
      extra.after?.();
      return { structureKey, status };
    },
  });

  // 独立レビュー I-1（設計書 2.2 の変更履歴）: 同じ構造を開く 3 画面のうち、監査した画面（持ち主）と読み直す画面のどの組でも、構造の証拠が Run に残る。
  it.each(['/a.html', '/b.html', '/c.html'].flatMap((owner) => [1, 2, 3, 4, 5, 6, 7].map((mask) => ({
    owner, reread: ['/a.html', '/b.html', '/c.html'].filter((_, index) => (mask & (1 << index)) !== 0),
  }))))('DEF-330 I-1: keeps the evidence of an opened structure when $reread are read again and $owner audited it', async ({ owner, reread }) => {
    const K = createSha256Fingerprint('shared structure');
    const paths = ['/a.html', '/b.html', '/c.html'];
    const links = paths;
    const recorded = await recordedRun({ site: {
      [START_PATH]: { links },
      ...Object.fromEntries(paths.map((path): [string, FakePageSpec] => [path, {
        duringAudit: (deps) => { if (path === owner) deps.acceptOpenedStructure?.(K); },
        interactions: [{ status: 'VERIFIED', opened: async () => ({ structureKey: K, status: path === owner ? 'AUDITED' : 'SAME_STRUCTURE_SEEN' }) }],
      }])),
    } });
    const saved = savedStateAfter(recorded, 4);
    const resumeFrom = resumeInputAfter(recorded, 4, { executions: [{ ...saved.executions[0], finishedAt: saved.savedAt, endReason: 'STOPPED_BY_RUNTIME_LIMIT' }] });
    const cut = { code: 'MAX_RUNTIME_REACHED', detail: null } as const;
    const pages = (resumeFrom.pages as readonly RunCheckpointPage[]).map((page) => (reread.includes(pathOf(page.url))
      ? { ...page, result: { ...page.result, incompleteReasons: [...page.result.incompleteReasons, cut] } }
      : page));
    const { harness } = resumedHarness({ site: {
      [START_PATH]: { links },
      ...Object.fromEntries(paths.map((path): [string, FakePageSpec] => [path, { interactions: [menuOpening(K)] }])),
    } }, { ...resumeFrom, pages });
    const result = await harness.coordinator.run();
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(reread);
    expect(openedIn(result.pages)).toEqual({ audited: [K], dangling: 0 });
  });

  // 独立レビュー I-2: 予約は論理の順を見る。後の画面が先に受け付けた構造も、前の画面が受け付けられる。後の画面が軽い点検に作り直されても・捨てられても、前の画面の
  // 証拠が残る。前の画面が受け付けた構造を「見た」とした後の画面は、前の画面が軽い点検に作り直されたら、自分で受け付け直す。
  it.each([
    { name: 'the later work is redone LIGHT (two lanes)', lanes: 2 },
    { name: 'the later work is redone LIGHT (three lanes)', lanes: 3 },
  ])('DEF-331 I-2: keeps the evidence of an opened structure: $name', async ({ lanes }) => {
    const K = createSha256Fingerprint('shared structure');
    const bOpened = gate();
    let bRuns = 0;
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      '/a.html': { interactions: [menuOpening(K, { before: () => bOpened.promise })], template: { key: 't', content: 'a' } },
      '/b.html': {
        duringAudit: () => { bRuns += 1; },
        interactions: [menuOpening(K, { skips: () => bRuns > 1 })],
        template: { key: 't', content: 'b', after: bOpened.open },
      },
      // 3 本の場面では、b の構造を見た別の作りの画面も並ぶ。
      '/c.html': lanes === 2 ? {} : { interactions: [menuOpening(K, { before: () => bOpened.promise })] },
    };
    const { harness, result } = await runWith(site, { pageWorkParallelism: lanes });
    expect(harness.world.auditCalls.filter(({ url }) => pathOf(url) === '/b.html')).toHaveLength(2);
    expect(openedIn(result.pages)).toEqual({ audited: [K], dangling: 0 });
  });

  it('DEF-331 I-2: keeps the evidence of an opened structure when the earlier work that audited it is redone LIGHT', async () => {
    const K = createSha256Fingerprint('shared structure');
    const aOpened = gate();
    const cOpened = gate();
    let aRuns = 0;
    const site: FakeSite = {
      [START_PATH]: { links: ['/r.html', '/a.html', '/c.html'] },
      // r は a より後に決めるので、先に FULL と決めた a は LIGHT に作り直される。c は a の構造を見た後。
      '/r.html': { template: { key: 't', content: 'r', before: () => cOpened.promise } },
      '/a.html': {
        duringAudit: () => { aRuns += 1; },
        interactions: [menuOpening(K, { skips: () => aRuns > 1 })],
        template: { key: 't', content: 'a', after: aOpened.open },
      },
      '/c.html': { interactions: [{ ...menuOpening(K, { before: () => aOpened.promise, after: cOpened.open }), decidedKey: 'other menu' }] },
    };
    const { result } = await runWith(site, { pageWorkParallelism: 3 });
    expect(aRuns).toBe(2);
    expect(openedIn(result.pages)).toEqual({ audited: [K], dangling: 0 });
  });

  it('DEF-331 I-2: saves no opened structure whose evidence is not in a saved page when the Run stops', async () => {
    const K = createSha256Fingerprint('shared structure');
    const bOpened = gate();
    const controller = new AbortController();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      // b の照らしが違う（a が FULL）が、止める印があるので捨てる（DROP）。
      '/a.html': { interactions: [menuOpening(K, { before: () => bOpened.promise })], template: { key: 't', content: 'a' }, beforeReturn: async () => controller.abort() },
      '/b.html': { interactions: [menuOpening(K)], template: { key: 't', content: 'b', after: bOpened.open } },
      '/c.html': {},
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2, stopSignal: controller.signal });
    const result = await harness.coordinator.run();
    expect(openedIn(result.pages)).toEqual({ audited: [K], dangling: 0 });
    expect(recorder.states().at(-1)?.frontier.openedStructureKeys).toEqual(openedIn(recorder.pages().map((page) => page.result)).audited);
  });

  // 作り直しの試行（pass 2）は先頭の作業なので見込みがなく、照らしは必ず合う（3 回目の試行はない）。
  it('redoes a later work fully when the earlier FULL page is not accepted, holds at the second pass, and expects nothing with one lane', async () => {
    const aDecided = gate();
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { template: { key: 't', content: 'a', after: aDecided.open }, attempts: [FAILED_LOAD], beforeReturn: () => bDone.promise },
      '/b.html': { template: { key: 't', content: 'b', before: () => aDecided.promise }, beforeReturn: async () => bDone.open() },
    };
    const passesOf = async ({ harness, result }: Awaited<ReturnType<typeof runWith>>): Promise<number[]> => {
      const text = await readFile(join(runArtifactDirectory(harness.outputDirectory, result.run.runId), DEBUG_TIMING_FILE_NAME), 'utf8');
      const bId = result.pages.find((page) => pathOf(page.pageUrl) === '/b.html')?.pageId;
      return text.trim().split('\n').map((line) => JSON.parse(line) as { point: string; pageId?: string; counts?: { pass?: number } })
        .filter(({ point, pageId }) => point === 'PAGE_WORK' && pageId === bId).map(({ counts }) => counts?.pass ?? 0);
    };
    const serial = await runWith(withoutWaits(site), { pageWorkParallelism: 1, debugTiming: true });
    const parallel = await runWith(site, { debugTiming: true });
    expect(parallel.decisions).toEqual(serial.decisions);
    expect(decisionsOf(parallel.harness, '/b.html')).toEqual(['LIGHT', 'FULL']);
    expect(await passesOf(parallel)).toEqual([1, 2]);
    // P=1 では見込みは起きない（作り直しなし）。
    expect(decisionsOf(serial.harness, '/b.html')).toEqual(['FULL']);
    expect(await passesOf(serial)).toEqual([1]);
  });

  // fix round 1（M-1）: 確定の途中（結果の置き場所の圧縮を待つ間）に後の作業が決めても、先行の決めは表に入るまで見込みに残る（不要な作り直しを起こさない）。
  // 後の作業は、先行が返った後に microtask だけを重ねて決める（圧縮の終わりは macrotask なので、確定の途中に当たる）。
  it('keeps the decision of a committing work in the expectation until its reference is accepted', async () => {
    const aReturned = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { template: { key: 't', content: 'a' }, beforeReturn: async () => aReturned.open() },
      '/b.html': {
        template: {
          key: 't',
          content: 'b',
          before: async () => {
            await aReturned.promise;
            for (let index = 0; index < 200; index += 1) {
              await Promise.resolve();
            }
          },
        },
      },
    };
    const parallel = await runWith(site);
    expect(parallel.decisions['/b.html']).toBe('LIGHT:/a.html');
    expect(decisionsOf(parallel.harness, '/b.html')).toEqual(['LIGHT']);
  });

  it('keeps the SAME and LIGHT references to committed accepted pages (P=3)', async () => {
    const aDecided = gate();
    const bDecided = gate();
    const cDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      '/a.html': { template: { key: 't', content: 'x', after: aDecided.open }, beforeReturn: () => cDone.promise },
      // b は c の見込みの相手（中身が同じ）だが、読み込みに失敗して 1 回目と認められない。
      '/b.html': { template: { key: 't', content: 'y', before: () => aDecided.promise, after: bDecided.open }, attempts: [FAILED_LOAD], beforeReturn: () => cDone.promise },
      '/c.html': { template: { key: 't', content: 'y', before: () => bDecided.promise }, beforeReturn: async () => cDone.open() },
    };
    const serial = await runWith(withoutWaits(site), { pageWorkParallelism: 1 });
    const parallel = await runWith(site, { pageWorkParallelism: 3 });
    expect(parallel.decisions).toEqual(serial.decisions);
    expect(parallel.decisions['/c.html']).toBe('LIGHT:/a.html');
    expect(parallel.harness.world.samenessDecisions.filter(({ path }) => path === '/c.html').map(({ depth }) => depth)).toEqual(['SAME', 'LIGHT']);
  });

  // fix round 1: 照らしが違い、Run が止まるので作り直せない作業は、確定せずに捨てる（失敗したページを参照する LIGHT を残さない。frontier は `AUDITING` のまま
  // 残り、再開で読み直す）。
  it('drops a later work whose check differs when the stop signal is set, and leaves it AUDITING for the resume', async () => {
    const aDecided = gate();
    const bDone = gate();
    const controller = new AbortController();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { template: { key: 't', content: 'a', after: aDecided.open }, attempts: [FAILED_LOAD], beforeReturn: () => bDone.promise },
      '/b.html': {
        template: { key: 't', content: 'b', before: () => aDecided.promise },
        beforeReturn: async () => {
          controller.abort();
          bDone.open();
        },
      },
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2, stopSignal: controller.signal });
    const result = await harness.coordinator.run();
    const bPage = result.pages.find((page) => pathOf(page.pageUrl) === '/b.html');
    expect(decisionsOf(harness, '/b.html')).toEqual(['LIGHT']);
    expect(bPage?.status).toBe('SKIPPED');
    expect(recorder.states().at(-1)?.completedPageIds).not.toContain(bPage?.pageId);
    expect(recorder.states().at(-1)?.frontier.entries.find(({ pageId }) => pageId === bPage?.pageId)?.state).toBe('AUDITING');
  });

  // 設計者の判断（案 B）: 違反のある試行は、照らしが違っても確定して証拠と指摘を残し、PARTIAL にして後のページの参照にしない。
  it('commits a work with a violation whose check differs as partial, keeps its findings, and does not take it as a reference', async () => {
    const aDecided = gate();
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { template: { key: 't', content: 'a', after: aDecided.open }, attempts: [FAILED_LOAD], beforeReturn: () => bDone.promise },
      '/b.html': {
        template: { key: 't', content: 'b', before: () => aDecided.promise },
        violations: 1,
        finding: true,
        beforeReturn: async () => bDone.open(),
      },
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2 });
    const result = await harness.coordinator.run();
    const bPage = result.pages.find((page) => pathOf(page.pageUrl) === '/b.html');
    expect(decisionsOf(harness, '/b.html')).toEqual(['LIGHT']);
    expect(bPage?.status).toBe('PARTIAL');
    expect(bPage?.incompleteReasons).toContainEqual({ code: 'SAFETY_VIOLATION_ABORT', detail: null });
    expect(bPage?.viewports.desktop.incompleteReasons).toContainEqual({ code: 'SAFETY_VIOLATION_ABORT', detail: null });
    expect(result.findings.filter(({ pageId }) => pageId === bPage?.pageId)).toHaveLength(1);
    expect(result.run.safety.invariantViolationCount).toBe(1);
    expect(recorder.states().at(-1)?.frontier.pageReferences?.map(({ pageId }) => pageId)).not.toContain(bPage?.pageId);
    await expectValidRun(result);
  });

  it('does not use the sameness in the inspection of the checked screens only (WSO) with two lanes', async () => {
    const site: FakeSite = {
      '/a.html': { template: { key: 't', content: 'a' } },
      '/b.html': { template: { key: 't', content: 'b' } },
    };
    const { harness } = await runWith(site, { pageScope: ['/a.html', '/b.html'].map((path) => `${ORIGIN}${path}`) });
    expect(harness.world.samenessDecisions).toEqual([]);
    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/a.html', '/b.html']);
  });
});

// PERF-03 の S11（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 6 章）: 不調・違反を見つけた作業があれば pacer を止め、止まった作業は捨てる。
// 確かめ直しはきっかけのページだけ 1 回。利用者の停止では実行中の作業を最後まで進めて確定する。
describe('RunCoordinator: the halt, the recheck and the stop of the page works (PERF-03 S11)', () => {
  const gate = () => {
    let open = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open: () => open() };
  };
  const callsOf = (harness: Harness, path: string): number => harness.world.auditCalls.filter(({ url }) => pathOf(url) === path).length;
  /** `done` の作業が終わった後に、このページの作業のレーンで 1 回だけ読み込みの許可を求める（断られたら投げる）。送った数（許可の数の差）と誤りを残す。 */
  const askPermitAfter = (done: Promise<void>) => {
    const log = { errors: [] as unknown[], sent: [] as number[] };
    let deps: PageAuditorDependencies | undefined;
    const spec: FakePageSpec = {
      duringAudit: (given) => {
        deps = given;
      },
      beforeReturn: async () => {
        const asking = deps;
        deps = undefined;
        if (asking === undefined || log.sent.length > 0) return;
        await done;
        // 終わった作業の後始末（halt を含む）を済ませる。
        await wait(0);
        const lane = asking.workContextFactory?.().lane;
        const before = asking.navigationPacer.snapshot().navigationCount;
        try {
          await asking.navigationPacer.beforeNavigation(lane);
        } catch (error) {
          log.errors.push(error);
          throw error;
        } finally {
          log.sent.push(asking.navigationPacer.snapshot().navigationCount - before);
        }
      },
    };
    return { spec, log };
  };
  const runWith = async (site: FakeSite, options: Partial<HarnessOptions> = {}) => {
    const sleeps: number[] = [];
    const notices: string[] = [];
    const harness = createHarness({
      site,
      pageWorkParallelism: 2,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      onNotice: (notice) => notices.push(notice.kind),
      ...options,
    });
    const result = await harness.coordinator.run();
    return { harness, result, sleeps, notices };
  };
  const FIRST_RECHECK_DELAY = SITE_UNAVAILABLE_RECHECK_DELAYS_MS.slice(0, 1);

  it('halts the pacer when a lane finds the unavailability, sends nothing more, drops the halted work and audits it again after the recheck', async () => {
    const bDone = gate();
    const a = askPermitAfter(bDone.promise);
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      '/a.html': a.spec,
      '/b.html': { attempts: [UNAVAILABLE_ATTEMPT], beforeReturn: async () => bDone.open() },
      '/c.html': {},
    };
    const { harness, result, sleeps, notices } = await runWith(site);
    expect(a.log.errors).toHaveLength(1);
    expect(a.log.errors[0]).toBeInstanceOf(NavigationPacerHaltedError);
    expect(a.log.sent).toEqual([0]);
    expect(sleeps).toEqual(FIRST_RECHECK_DELAY);
    expect(notices.filter((kind) => kind === 'SITE_UNAVAILABLE_RECHECK')).toHaveLength(1);
    expect([callsOf(harness, '/a.html'), callsOf(harness, '/b.html'), callsOf(harness, '/c.html')]).toEqual([2, 2, 1]);
    expect(pageStates(result).map(([path, status, reasons]) => [path, status, reasons.length])).toEqual(
      [START_PATH, '/a.html', '/b.html', '/c.html'].map((path) => [path, 'AUDITED', 0]),
    );
    expect(result.run.incompleteReasons).toEqual([]);
  });

  it('rechecks once when two lanes find the unavailability at the same time (AT-06)', async () => {
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { attempts: [UNAVAILABLE_ATTEMPT], beforeReturn: () => bDone.promise },
      '/b.html': { attempts: [UNAVAILABLE_ATTEMPT], beforeReturn: async () => bDone.open() },
    };
    const { harness, result, sleeps, notices } = await runWith(site);
    expect(sleeps).toEqual(FIRST_RECHECK_DELAY);
    expect(notices.filter((kind) => kind === 'SITE_UNAVAILABLE_RECHECK')).toHaveLength(1);
    expect([callsOf(harness, '/a.html'), callsOf(harness, '/b.html')]).toEqual([2, 2]);
    expect(result.pages.map(({ status }) => status)).toEqual(['AUDITED', 'AUDITED', 'AUDITED']);
  });

  // S10 の「試行の不調で捨てる」も、この確かめ直しの道に乗る（照らしが違っても、不調の試行は捨てて確かめ直す）。
  it('rechecks a later work whose own attempt is unavailable even when its sameness check differs', async () => {
    const aDecided = gate();
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { template: { key: 't', content: 'a', after: aDecided.open }, attempts: [{ outcome: 'FAILED', detail: 'net::ERR_ABORTED' }], beforeReturn: () => bDone.promise },
      '/b.html': {
        template: { key: 't', content: 'b', before: () => aDecided.promise },
        attempts: [UNAVAILABLE_ATTEMPT],
        beforeReturn: async () => bDone.open(),
      },
    };
    const { harness, result, sleeps } = await runWith(site);
    expect(sleeps).toEqual(FIRST_RECHECK_DELAY);
    expect(harness.world.samenessDecisions.filter(({ path }) => path === '/b.html').map(({ depth }) => depth)).toEqual(['LIGHT', 'FULL']);
    expect(result.pages.find((page) => pathOf(page.pageUrl) === '/b.html')?.status).toBe('AUDITED');
  });

  it('halts on a violation found by a lane, keeps the evidence of the violation and does not audit the halted work again', async () => {
    const bDone = gate();
    const a = askPermitAfter(bDone.promise);
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      '/a.html': a.spec,
      '/b.html': { violations: 1, finding: true, beforeReturn: async () => bDone.open() },
      '/c.html': {},
    };
    const { harness, result, sleeps } = await runWith(site);
    expect(a.log.errors[0]).toBeInstanceOf(NavigationPacerHaltedError);
    expect(a.log.sent).toEqual([0]);
    expect(sleeps).toEqual([]);
    const bPage = result.pages.find((page) => pathOf(page.pageUrl) === '/b.html');
    expect(result.findings.filter(({ pageId }) => pageId === bPage?.pageId)).toHaveLength(1);
    expect(result.run.safety.invariantViolationCount).toBe(1);
    expect(callsOf(harness, '/a.html')).toBe(1);
    // fix round 1（I-1）: 取り直さずに終えた作業の理由は、直列と同じ（違反の後の SKIPPED）。
    const violationSkip = { code: 'SAFETY_VIOLATION_ABORT', detail: null };
    expect(pageStates(result).filter(([path]) => path !== '/b.html')).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'SKIPPED', [violationSkip]],
      ['/c.html', 'SKIPPED', [violationSkip]],
    ]);
  });

  // fix round 1（I-1）: 不調で捨てた作業が Run の終わりまで取り直されないときは、直列と同じ理由（SITE_UNAVAILABLE の SKIPPED）にする。保存の上は `AUDITING`
  // （再開で読み直す）のまま。
  it('gives a halted work that is not audited again the reason of the serial Run, and keeps it AUDITING for the resume', async () => {
    const bDone = gate();
    const a = askPermitAfter(bDone.promise);
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      '/a.html': a.spec,
      '/b.html': { attempts: ALWAYS_UNAVAILABLE_ATTEMPTS, beforeReturn: async () => bDone.open() },
      '/c.html': {},
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2, sleep: async () => undefined });
    const result = await harness.coordinator.run();
    expect(a.log.errors[0]).toBeInstanceOf(NavigationPacerHaltedError);
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
      ['/b.html', 'SKIPPED', [siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]],
      ['/c.html', 'SKIPPED', [SITE_UNAVAILABLE_SKIP_REASON]],
    ]);
    expect(result.run.incompleteReasons).toEqual([siteUnavailableTrigger(DESKTOP_PASSIVE_TIMEOUT)]);
    const saved = recorder.states().at(-1);
    expect(saved === undefined ? [] : frontierStates(saved).filter(([path]) => path === '/a.html').map(([, state]) => state)).toEqual(['AUDITING']);
  });

  it('lets the running works finish and commits them on the stop signal, without halting the pacer', async () => {
    const bDone = gate();
    const controller = new AbortController();
    const a = askPermitAfter(bDone.promise);
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      '/a.html': a.spec,
      '/b.html': { duringAudit: () => controller.abort(), beforeReturn: async () => bDone.open() },
      '/c.html': {},
    };
    const { result } = await runWith(site, { stopSignal: controller.signal });
    expect(a.log).toEqual({ errors: [], sent: [1] });
    expect(pageStates(result)).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'AUDITED', []],
      ['/b.html', 'AUDITED', []],
      ['/c.html', 'SKIPPED', [RUN_INTERRUPTED_SKIP]],
    ]);
  });
});

// PERF-03 の S12・S9（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 5 章・6 章）: 確定していない作業は `AUDITING` のまま保存され、再開で取った順に
// 読み直す。保存の失敗の後は新しく取らない。同時に動く作業の採番は衝突しない。
describe('RunCoordinator: the checkpoint and the IDs of the page works (PERF-03 S12, S9)', () => {
  const gate = () => {
    let open = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open: () => open() };
  };
  const auditingPathsOf = (checkpoint: RunCheckpoint): string[] =>
    checkpoint.frontier.entries.filter(({ state }) => state === 'AUDITING').map(({ url }) => pathOf(url));
  const statusesOf = (result: AuditRunResult) => pageStates(result).map(([path, status]) => [path, status]);
  const PLAIN_SITE: FakeSite = { [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] }, '/a.html': {}, '/b.html': {}, '/c.html': {} };
  const ALL_AUDITED = [START_PATH, '/a.html', '/b.html', '/c.html'].map((path) => [path, 'AUDITED']);

  it('saves the awaiting and the running works as AUDITING, and the resume audits them again in the claimed order (AT-08)', async () => {
    const cStarted = gate();
    let saved = (): boolean => false;
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      // a は c が始まるまで返らない（b は先に終えて確定を待つ）。c は a の確定の保存の後まで返らない（実行中）。
      '/a.html': { beforeReturn: () => cStarted.promise },
      '/b.html': {},
      '/c.html': {
        duringAudit: () => cStarted.open(),
        beforeReturn: async () => {
          while (!saved()) await wait(0);
        },
      },
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2 });
    saved = () => recorder.states().some(({ completedPageIds }) => completedPageIds.length === 2);
    const recorded = { harness, recorder, result: await harness.coordinator.run() };
    // a の確定の保存で、確定待ちの b と実行中の c は `AUDITING`（ここで落ちたことを模す）。
    const checkpoint = savedStateAfter(recorded, 2);
    expect(auditingPathsOf(checkpoint)).toEqual(['/b.html', '/c.html']);
    expect(checkRunCheckpointConsistency(checkpoint)).toEqual({ ok: true });
    const resumeFrom = resumeInputFrom(recorded, checkpoint);
    const resumed = resumedHarness({ site: PLAIN_SITE, pageWorkParallelism: 2 }, resumeFrom);

    const result = await resumed.harness.coordinator.run();

    const audited = (calls: readonly AuditCall[]) => calls.map(({ url, pageId }) => [pathOf(url), pageId]);
    expect(audited(resumed.harness.world.auditCalls)).toEqual(audited(harness.world.auditCalls.slice(2)));
    // 確定していない作業のページのディレクトリ（画像）は、終わったページの ID にないので、再開の始めの後始末で消える。
    expect(resumed.recorder.session.start).toHaveBeenCalledWith(resumeFrom.runDirectory, {
      mode: 'RESUME', completedPageIds: checkpoint.completedPageIds, frontier: checkpoint.frontier, frontierJournal: null,
    });
    expect(statusesOf(result)).toEqual(ALL_AUDITED);
    expect(resumed.recorder.states().at(-1)?.completedPageIds).toEqual(recorded.result.pages.map(({ pageId }) => pageId));
    await expectValidRun(result);
  });

  // Q11 の候補 5: 6 ページのサイトを上限 6・並列度 2 で巡回し、2 ページを終えた保存（確定待ちの b と実行中の c が `AUDITING`）を記録する。
  const SIX_PAGE_LEAVES = ['/a.html', '/b.html', '/c.html', '/d.html', '/e.html'];
  const SIX_PAGE_OPTIONS = { config: { crawl: { maxPages: 6 } }, pageWorkParallelism: 2 };
  const SIX_PAGES_AUDITED = [START_PATH, ...SIX_PAGE_LEAVES].map((path) => [path, 'AUDITED']);
  async function sixPageRunSavedWithTwoAuditingWorks() {
    const cStarted = gate();
    let saved = (): boolean => false;
    const site: FakeSite = {
      [START_PATH]: { links: SIX_PAGE_LEAVES },
      // a は c が始まるまで返らない（b は先に終えて確定を待つ）。c は a の確定の保存の後まで返らない（実行中）。
      '/a.html': { beforeReturn: () => cStarted.promise },
      '/b.html': {},
      '/c.html': {
        duringAudit: () => cStarted.open(),
        beforeReturn: async () => {
          while (!saved()) await wait(0);
        },
      },
      '/d.html': {},
      '/e.html': {},
    };
    const { harness, recorder } = checkpointHarness({ site, ...SIX_PAGE_OPTIONS });
    saved = () => recorder.states().some(({ completedPageIds }) => completedPageIds.length === 2);
    const recorded = { harness, recorder, result: await harness.coordinator.run() };
    expect(statusesOf(recorded.result)).toEqual(SIX_PAGES_AUDITED);
    const checkpoint = savedStateAfter(recorded, 2);
    expect(auditingPathsOf(checkpoint)).toEqual(['/b.html', '/c.html']);
    return { recorded, checkpoint };
  }

  it('saves the count of the started pages without the works saved as AUDITING, which the resume counts again', async () => {
    const { checkpoint } = await sixPageRunSavedWithTwoAuditingWorks();

    expect(checkpoint.progress.pagesStarted).toBe(checkpoint.completedPageIds.length);
  });

  it('resumes a parallel Run from a checkpoint with AUDITING works and audits the same pages as the Run without the interruption', async () => {
    const { recorded, checkpoint } = await sixPageRunSavedWithTwoAuditingWorks();
    const plainSite: FakeSite = Object.fromEntries([[START_PATH, { links: SIX_PAGE_LEAVES }], ...SIX_PAGE_LEAVES.map((path) => [path, {}])]);
    const resumed = resumedHarness({ site: plainSite, ...SIX_PAGE_OPTIONS }, resumeInputFrom(recorded, checkpoint));

    const result = await resumed.harness.coordinator.run();

    const audited = (calls: readonly AuditCall[]) => calls.map(({ url, pageId }) => [pathOf(url), pageId]);
    expect(audited(resumed.harness.world.auditCalls)).toEqual(audited(recorded.harness.world.auditCalls.slice(2)));
    expect(pageStates(result).filter(([, , reasons]) => codesOf(reasons).includes('MAX_PAGES_REACHED'))).toEqual([]);
    expect(statusesOf(result)).toEqual(SIX_PAGES_AUDITED);
    expect(result.run.crawlLimits.maxPagesReached).toBe(false);
    await expectValidRun(result);
  });

  // DEF-328（設計書 `2026-11-30-beaksight-perf-09-pacing-bound-lanes-design.md` 2.3）: 再開の覚えは、保存済みの確定した画面の Interaction の記録から作り直す。
  it('gives the decided interaction results of the saved pages to the works of the resumed Run', async () => {
    const recorded = await recordedRun({ site: PLAIN_SITE });
    const resumeFrom = resumeInputAfter(recorded, 2);
    const [first] = resumeFrom.pages as readonly RunCheckpointPage[];
    if (first === undefined) throw new Error('no saved page');
    const sample = interaction(900, first.pageId, 'VERIFIED', null);
    const saved = { ...sample, payload: { ...sample.payload, frozenReadRequests: 0 } };
    const pages = (resumeFrom.pages as readonly RunCheckpointPage[]).map((page) => (page === first
      ? { ...page, result: { ...page.result, evidence: [...page.result.evidence, saved] } }
      : page));
    const used: unknown[] = [];
    const site: FakeSite = {
      ...PLAIN_SITE,
      '/b.html': { duringAudit: (deps) => { used.push(deps.auditMemory?.decidedInteraction(interactionReuseKeyOf('desktop', saved.payload, []))); } },
    };
    await resumedHarness({ site }, { ...resumeFrom, pages }).harness.coordinator.run();
    expect(used).toEqual([{ pageId: first.pageId, evidenceId: saved.evidenceId, payload: saved.payload }]);
  });

  it('keeps a dropped work AUDITING in the final checkpoint, and the resume audits it again before the rest', async () => {
    const aDecided = gate();
    const bDone = gate();
    const controller = new AbortController();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      // b は a の決めを見込んだ LIGHT で、a が 1 回目と認められず照らしが違う。止める印があるので作り直さず捨てる（S10）。
      '/a.html': { template: { key: 't', content: 'a', after: aDecided.open }, attempts: [{ outcome: 'FAILED', detail: 'net::ERR_ABORTED' }], beforeReturn: () => bDone.promise },
      '/b.html': {
        template: { key: 't', content: 'b', before: () => aDecided.promise },
        beforeReturn: async () => {
          controller.abort();
          bDone.open();
        },
      },
      '/c.html': {},
    };
    const stopped = await recordedRun({ site, pageWorkParallelism: 2, stopSignal: controller.signal });
    const checkpoint = finishCheckpointOf(stopped.harness.coordinator.checkpointConclusion());
    expect(auditingPathsOf(checkpoint)).toEqual(['/b.html']);
    expect(decideRunResumption(checkpoint)).toBe('RESUME');
    const { harness } = resumedHarness({ site: PLAIN_SITE, pageWorkParallelism: 2 }, resumeInputFrom(stopped, checkpoint));

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual(['/b.html', '/c.html']);
    expect(statusesOf(result)).toEqual([[START_PATH, 'AUDITED'], ['/a.html', 'FAILED'], ['/b.html', 'AUDITED'], ['/c.html', 'AUDITED']]);
  });

  it('claims no new work after a failed save, and commits the running works to the Run but not to the checkpoint', async () => {
    const cStarted = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html', '/d.html'] },
      '/a.html': { beforeReturn: () => cStarted.promise },
      '/b.html': {},
      '/c.html': { duringAudit: () => cStarted.open() },
      '/d.html': {},
    };
    // 状態の保存の 3 回目（a の確定）が失敗する。そのとき b は確定待ち、c は始めている。
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2 }, { failStateAt: 3 });

    const result = await harness.coordinator.run();

    expect(harness.world.auditCalls.map(({ url }) => pathOf(url))).toEqual([START_PATH, '/a.html', '/b.html', '/c.html']);
    expect(pageStates(result)).toEqual([
      ...ALL_AUDITED.map(([path, status]) => [path, status, []]),
      ['/d.html', 'SKIPPED', [CHECKPOINT_WRITE_FAILED_SKIP]],
    ]);
    expect(recorder.calls.map(({ kind }) => kind)).toEqual(['start', 'state', 'page', 'state', 'page', 'state']);
    expect(codesOf(result.run.incompleteReasons)).toEqual(['CHECKPOINT_WRITE_FAILED']);
    await expectValidRun(result);
  });

  it('gives unique page, Evidence and Finding IDs with consistent references to two works numbered at the same time (S9, AT-09)', async () => {
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'], finding: true },
      '/a.html': { links: ['/c.html'], finding: true, beforeReturn: () => bDone.promise },
      '/b.html': { links: ['/d.html'], finding: true, beforeReturn: async () => bDone.open() },
      '/c.html': {},
      '/d.html': {},
    };
    const result = await createHarness({ site, pageWorkParallelism: 2 }).coordinator.run();

    const pageIds = result.pages.map(({ pageId }) => pageId);
    const evidenceIds = result.pages.flatMap(({ evidence }) => evidence.map(({ evidenceId }) => evidenceId));
    const findingIds = result.findings.map(({ findingId }) => findingId);
    for (const ids of [pageIds, evidenceIds, findingIds] as readonly (readonly string[])[]) {
      expect(new Set(ids).size).toBe(ids.length);
    }
    for (const page of result.pages) {
      const own = new Set(page.evidence.map(({ evidenceId }) => evidenceId));
      expect(page.evidence.every((evidence) => evidence.pageId === page.pageId)).toBe(true);
      expect(page.findings.every((finding) => finding.pageId === page.pageId && finding.evidenceRefs.every((ref) => own.has(ref)))).toBe(true);
    }
    // a と b の Evidence の採番は交互に進んだ（2 つの作業が同時に採番した）。
    const sequencesOf = (path: string): number[] => (result.pages.find((page) => pathOf(page.pageUrl) === path)?.evidence ?? [])
      .map(({ evidenceId }) => Number(evidenceId.split('-').at(-1)));
    expect(Math.min(...sequencesOf('/b.html'))).toBeLessThan(Math.max(...sequencesOf('/a.html')));
    expect(result.findings.filter(({ pageId }) => pageId !== null && pageIds.slice(1, 3).includes(pageId))).toHaveLength(2);
    await expectValidRun(result);
  });
});

// PERF-AUTH T8（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 2 章・4 章・5 章）: 認証つきの P≥2 の点検の段は、段の持ち主（1 つの認証の Context）の
// タブで読む。持ち主は段の始めに開き（refresh のゲートを付ける）、halt と段の終わりに閉じる。違反のときは、確定していない作業をすべて捨てる。
describe('RunCoordinator: the tab owner of the authenticated parallel page works (PERF-AUTH T8)', () => {
  const gate = () => {
    let open = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open: () => open() };
  };
  const AUTHENTICATION: RunAuthentication = Object.freeze<RunAuthentication>({
    initialState: { cookies: [], origins: [] },
    approvedTestOrigins: [ORIGIN],
    auditExclusions: { excludedPathPrefixes: [], auditPathPrefixes: [], dangerousTerms: [] },
    sessionLostPathPrefix: '/login',
    filterState: (state) => state,
    auditStage: { approvedServiceOrigins: [], auditReadRequests: [], scriptLogin: { origin: ORIGIN, path: '/api/token', requiredQuery: [] } },
    automatedRelogin: true,
  });
  /** 偽の持ち主（偽の Page Auditor はタブを開かない）。開いた・閉じた順と、ゲートが見始めた Context の事象を残す。 */
  const fakeOwner = () => {
    const log: string[] = [];
    const attached: string[] = [];
    const open = vi.fn(async (options: TabContextOwnerOptions<BrowserContext, Page>) => {
      log.push('open');
      options.onContextOpened?.({ on: (event: string) => attached.push(event) } as unknown as BrowserContext);
      return {
        openTab: async (): Promise<never> => {
          throw new Error('the fake Page Auditor opens no tab');
        },
        readSessionKey: async () => 'PRESENT' as const,
        close: async () => {
          log.push('close');
        },
      };
    });
    return { open, log, attached };
  };

  // R12-U7（ユーザーの判断 2026-12-11）: 見るだけの GET の form のボタンを押すのは、公開の Run だけ（ログインの Run は今のまま押さない）。
  it('lets only a public Run press the buttons of read-only GET forms', async () => {
    const site: FakeSite = { [START_PATH]: {} };
    const publicRun = createHarness({ site });
    await publicRun.coordinator.run();
    const authenticatedRun = createHarness({ site, authentication: AUTHENTICATION });
    await authenticatedRun.coordinator.run();
    expect([publicRun, authenticatedRun].map(({ world }) => world.createdAuditors[0]?.pressReadOnlyForms)).toEqual([true, false]);
  });

  it('opens the owner with the refresh gate at the start of the stage, gives it to every lane, and closes it at the end', async () => {
    const owner = fakeOwner();
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { beforeReturn: () => bDone.promise },
      '/b.html': { beforeReturn: async () => bDone.open() },
    };
    const harness = createHarness({ site, pageWorkParallelism: 2, authentication: AUTHENTICATION, openTabContextOwner: owner.open });
    const result = await harness.coordinator.run();
    expect(owner.log).toEqual(['open', 'close']);
    expect(owner.attached).toEqual(expect.arrayContaining(['request', 'requestfinished', 'requestfailed', 'close']));
    expect(harness.world.createdAuditors).toHaveLength(2);
    expect(harness.world.createdAuditors.every(({ tabContextOwner }) => tabContextOwner !== undefined)).toBe(true);
    expect(result.pages.map(({ status }) => status)).toEqual(['AUDITED', 'AUDITED', 'AUDITED']);
  });

  it('closes the owner at the halt of a violation and drops every work not committed yet, keeping the violation', async () => {
    const owner = fakeOwner();
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      // a は b の違反の後に、読み込みを断られずに終える（Context ごとの道の P=2 なら確定される作業）。
      '/a.html': { beforeReturn: async () => {
        await bDone.promise;
        await wait(0);
        owner.log.push('a-returned');
      } },
      '/b.html': { violations: 1, finding: true, beforeReturn: async () => bDone.open() },
      '/c.html': {},
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2, authentication: AUTHENTICATION, openTabContextOwner: owner.open });
    const result = await harness.coordinator.run();
    expect(owner.log).toEqual(['open', 'close', 'a-returned']);
    const violationSkip = { code: 'SAFETY_VIOLATION_ABORT', detail: null };
    expect(pageStates(result).filter(([path]) => path !== '/b.html')).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'SKIPPED', [violationSkip]],
      ['/c.html', 'SKIPPED', [violationSkip]],
    ]);
    const aPage = result.pages.find((page) => pathOf(page.pageUrl) === '/a.html');
    expect(recorder.states().at(-1)?.frontier.entries.find(({ pageId }) => pageId === aPage?.pageId)?.state).toBe('AUDITING');
    const bPage = result.pages.find((page) => pathOf(page.pageUrl) === '/b.html');
    expect(result.findings.filter(({ pageId }) => pageId === bPage?.pageId)).toHaveLength(1);
    expect(result.run.safety.invariantViolationCount).toBe(1);
  });

  // DEF-320: 違反がどの作業の Ledger にもない（持ち主の Context の Ledger）ときも、止めの中で最初に止めた作業のほかは、確定せずに捨てる（P=1 と同じ SKIPPED）。
  it('drops every other work at a violation in the owner Context Ledger, committing the first work that halts', async () => {
    const owner = fakeOwner();
    const bDone = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] },
      '/a.html': { beforeReturn: async () => {
        await bDone.promise;
        await wait(0);
      } },
      '/b.html': { contextViolations: 1, beforeReturn: async () => bDone.open() },
      '/c.html': {},
    };
    // 違反で Guard が持ち主の Context を無効にしたので、持ち主を閉じる処理は無効化の誤りで断られる（それでも巡回を止めない）。
    const openInvalidated: typeof owner.open = vi.fn(async (options) => ({
      ...(await owner.open(options)),
      close: async () => {
        throw new Error('Passive request guard context was invalidated');
      },
    }));
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2, authentication: AUTHENTICATION, openTabContextOwner: openInvalidated });
    const result = await harness.coordinator.run();
    const violationSkip = { code: 'SAFETY_VIOLATION_ABORT', detail: null };
    expect(pageStates(result).filter(([path]) => path !== '/b.html')).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'SKIPPED', [violationSkip]],
      ['/c.html', 'SKIPPED', [violationSkip]],
    ]);
    const aPage = result.pages.find((page) => pathOf(page.pageUrl) === '/a.html');
    expect(recorder.states().at(-1)?.frontier.entries.find(({ pageId }) => pageId === aPage?.pageId)?.state).toBe('AUDITING');
    expect(result.pages.find((page) => pathOf(page.pageUrl) === '/b.html')?.status).toBe('AUDITED');
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
    expect(result.run.incompleteReasons.map(({ code }) => code)).not.toContain('UNHANDLED_FAILURE');
  });

  // REV-PARALLEL の I-2: ほかの作業のタブの Ledger の違反は、持ち主の Context の違反に数えない（論理の順で後の a が先に返っても a は止めのきっかけにならず、
  // 違反の作業 b が確定し、確定を待っていた a は捨てる）。
  it('does not let another work halt on the violation in the tab Ledger of a work still running', async () => {
    const owner = fakeOwner();
    const bViolated = gate();
    const aReturned = gate();
    const site: FakeSite = {
      [START_PATH]: { links: ['/b.html', '/a.html', '/c.html'] },
      '/a.html': { beforeReturn: async () => {
        await bViolated.promise;
        aReturned.open();
      } },
      '/b.html': { violations: 1, finding: true, beforeReturn: async () => {
        bViolated.open();
        await aReturned.promise;
        await wait(0);
      } },
      '/c.html': {},
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2, authentication: AUTHENTICATION, openTabContextOwner: owner.open });
    const result = await harness.coordinator.run();
    const violationSkip = { code: 'SAFETY_VIOLATION_ABORT', detail: null };
    expect(pageStates(result).filter(([path]) => path !== '/b.html')).toEqual([
      [START_PATH, 'AUDITED', []],
      ['/a.html', 'SKIPPED', [violationSkip]],
      ['/c.html', 'SKIPPED', [violationSkip]],
    ]);
    const aPage = result.pages.find((page) => pathOf(page.pageUrl) === '/a.html');
    expect(recorder.states().at(-1)?.frontier.entries.find(({ pageId }) => pageId === aPage?.pageId)?.state).toBe('AUDITING');
    const bPage = result.pages.find((page) => pathOf(page.pageUrl) === '/b.html');
    expect(result.findings.filter(({ pageId }) => pageId === bPage?.pageId)).toHaveLength(1);
    expect(result.run.runStatus).toBe('ABORTED_BY_SAFETY');
  });

  it('keeps one lane without the owner after a relogin in the stage, or without the automated relogin', async () => {
    for (const options of [
      { automaticRelogin: { count: 1 } },
      { authentication: { ...AUTHENTICATION, automatedRelogin: false } },
    ] satisfies Partial<HarnessOptions>[]) {
      const owner = fakeOwner();
      const harness = createHarness({ site: CHECKPOINT_SITE, pageWorkParallelism: 2, authentication: AUTHENTICATION, openTabContextOwner: owner.open, ...options });
      await harness.coordinator.run();
      expect(owner.open).not.toHaveBeenCalled();
      expect(harness.world.createdAuditors.map(({ tabContextOwner }) => tabContextOwner)).toEqual([undefined]);
    }
  });
});

// SWAP-2 B1（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 7 章）: 引き継ぎの口。条件をすべて満たす画面の区切りでだけ、実行中の作業を確定させてから止める。
describe('RunCoordinator: the handover at a page boundary (SWAP-2 B1)', () => {
  const gate = () => {
    let open = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open: () => open() };
  };
  /** 引き継ぎの口（`ask` の後、求めている）。 */
  const handoverPort = (asking = false) => {
    const port = { asking, taken: 0, requested: () => port.asking, onTaken: (): void => undefined };
    return {
      port,
      ask: () => {
        port.asking = true;
      },
      handover: {
        requested: () => port.asking,
        taken: () => {
          port.taken += 1;
          port.onTaken();
        },
      },
    };
  };
  const callsOf = (harness: Harness): string[] => harness.world.auditCalls.map(({ url }) => pathOf(url));
  const SITE: FakeSite = { [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'] }, '/a.html': {}, '/b.html': {}, '/c.html': {} };
  const ABC = [START_PATH, '/a.html', '/b.html', '/c.html'];

  it.each([1, 2])('commits the running works, starts no other page, and ends resumable with one taken call (P=%i)', async (pageWorkParallelism) => {
    const { port, ask, handover } = handoverPort();
    let saved = (): number => 0;
    const site: FakeSite = {
      ...SITE,
      '/a.html': { duringAudit: ask },
      // P=2 では、a の確定の後（取得の口が新しく取らないと決めた後）まで b が実行中。
      '/b.html': { beforeReturn: async () => {
        while (saved() < 2) await wait(0);
        await wait(0);
      } },
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism, handover });
    saved = () => recorder.states().at(-1)?.completedPageIds.length ?? 0;
    const savedAtTaken: number[] = [];
    port.onTaken = () => savedAtTaken.push(saved());

    const concluded = await concludedRun(harness);

    const read = ABC.slice(0, pageWorkParallelism + 1);
    expect(callsOf(harness)).toEqual(read);
    expect(port.taken).toBe(1);
    expect(savedAtTaken).toEqual([read.length]);
    expect(pageStates(concluded.result as AuditRunResult)).toEqual(ABC.map((path) => (
      read.includes(path) ? [path, 'AUDITED', []] : [path, 'SKIPPED', [RUN_INTERRUPTED_SKIP]])));
    const checkpoint = await expectFinishCheckpoint(concluded, 'STOPPED');
    expect(decideRunResumption(checkpoint)).toBe('RESUME');
  });

  it.each([1, 2])('is the same Run as without the port when it is never requested (P=%i)', async (pageWorkParallelism) => {
    const { port, handover } = handoverPort();
    const without = await recordedRun({ site: SITE, pageWorkParallelism });
    const { harness } = checkpointHarness({ site: SITE, pageWorkParallelism, handover });

    expect(await harness.coordinator.run()).toEqual(without.result);
    expect(port.taken).toBe(0);
  });

  // 止まる理由がほかにあれば、その理由で終える（引き継がない）。
  it.each([1, 2].flatMap((pageWorkParallelism) => ([
    ['a violation', { violations: 1 }, {}, {}, 'SAFETY_VIOLATION_ABORT'],
    ['a failed save', {}, {}, { failPageAt: 2 }, 'CHECKPOINT_WRITE_FAILED'],
    ['the page limit', {}, { config: { crawl: { maxPages: 3 } } }, {}, 'MAX_PAGES_REACHED'],
    ['the runtime limit', { durationMs: 2_000 }, { config: { crawl: { maxRuntimeMs: 1_500 } } }, {}, 'MAX_RUNTIME_REACHED'],
    ['the lost session', { authSessionLostDetail: 'desktop:navigation' }, {}, {}, 'AUTH_SESSION_LOST'],
    ['the unavailable site', { attempts: ALWAYS_UNAVAILABLE_ATTEMPTS }, {}, {}, 'SITE_UNAVAILABLE'],
  ] as const).map((condition) => [pageWorkParallelism, ...condition] as const)))('is not taken with another reason to stop (P=%i): %s', async (
    pageWorkParallelism, _name, spec, options, recorderOptions, code,
  ) => {
    const { port, ask, handover } = handoverPort();
    const site: FakeSite = { ...SITE, '/a.html': { ...spec, duringAudit: code === 'MAX_PAGES_REACHED' ? undefined : ask } as FakePageSpec, '/b.html': { duringAudit: ask } };
    const { harness } = checkpointHarness({ site, pageWorkParallelism, handover, ...options }, recorderOptions);

    const result = await harness.coordinator.run();

    expect(port.taken).toBe(0);
    expect(codesOf(result.pages.at(-1)?.incompleteReasons ?? [])).toEqual([code]);
    expect(codesOf(result.run.incompleteReasons)).not.toContain('RUN_INTERRUPTED');
  });

  it.each([1, 2])('leaves the stop signal to its own path (P=%i)', async (pageWorkParallelism) => {
    const { port, ask, handover } = handoverPort();
    const controller = new AbortController();
    const site: FakeSite = { ...SITE, '/a.html': { duringAudit: () => { ask(); controller.abort(); } } };
    const { harness } = checkpointHarness({ site, pageWorkParallelism, handover, stopSignal: controller.signal });

    const result = await harness.coordinator.run();

    expect(port.taken).toBe(0);
    expect(codesOf(result.run.incompleteReasons)).toEqual(['RUN_INTERRUPTED']);
  });

  it.each([1, 2])('waits until this execution has committed a page, and then stops (P=%i)', async (pageWorkParallelism) => {
    const { port, handover } = handoverPort(true);
    const { harness } = checkpointHarness({ site: SITE, pageWorkParallelism, handover });
    await harness.coordinator.run();
    expect([callsOf(harness), port.taken]).toEqual([[START_PATH], 1]);
  });

  it('does not stop while no page is waiting, and stops when a running work brings one (P=2)', async () => {
    const { port, ask, handover } = handoverPort();
    let saved = (): number => 0;
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'] },
      '/a.html': { duringAudit: ask },
      '/b.html': { links: ['/c.html'], beforeReturn: async () => { while (saved() < 2) await wait(0); } },
      '/c.html': {},
    };
    const { harness, recorder } = checkpointHarness({ site, pageWorkParallelism: 2, handover });
    saved = () => recorder.states().at(-1)?.completedPageIds.length ?? 0;
    await harness.coordinator.run();
    expect([callsOf(harness), port.taken]).toEqual([[START_PATH, '/a.html', '/b.html'], 1]);
  });

  it.each([1, 2])('is not taken at the last page: the Run completes as without the port (P=%i)', async (pageWorkParallelism) => {
    const { port, ask, handover } = handoverPort();
    const without = await recordedRun({ site: SITE, pageWorkParallelism });
    const { harness } = checkpointHarness({ site: { ...SITE, '/c.html': { duringAudit: ask } }, pageWorkParallelism, handover });

    expect(await harness.coordinator.run()).toEqual(without.result);
    expect([port.asking, port.taken]).toEqual([true, 0]);
  });

  it.each([1, 2])('rechecks an unavailable page as today, never stops an execution that was slowed down, and stops one that was not (P=%i)', async (pageWorkParallelism) => {
    for (const minNavigationIntervalMs of [SLOWDOWN_BASE_INTERVAL_MS, 0]) {
      const { port, ask, handover } = handoverPort();
      const { sleeps, sleep } = recordedSleep();
      // P=2 では、a が実行中に求められ、c を取らずに b を待つ間に b の不調が見つかる。
      const site: FakeSite = { ...SITE, '/b.html': { attempts: [UNAVAILABLE_ATTEMPT], duringAudit: ask } };
      const { harness } = checkpointHarness({ site, pageWorkParallelism, handover, sleep, config: { crawl: { minNavigationIntervalMs } } });

      const result = await harness.coordinator.run();

      expect(sleeps).toEqual(SITE_UNAVAILABLE_RECHECK_DELAYS_MS.slice(0, 1));
      expect(callsOf(harness).filter((path) => path === '/b.html')).toHaveLength(2);
      const slowed = minNavigationIntervalMs > 0;
      expect(port.taken).toBe(slowed ? 0 : 1);
      expect(pageStates(result)).toEqual(ABC.map((path) => (
        path === '/c.html' && !slowed ? [path, 'SKIPPED', [RUN_INTERRUPTED_SKIP]] : [path, 'AUDITED', []])));
    }
  });

  it('audits the works dropped by the halt again before it stops (P=2)', async () => {
    const bDone = gate();
    const { port, ask, handover } = handoverPort();
    let deps: PageAuditorDependencies | undefined;
    let refused = 0;
    const site: FakeSite = {
      ...SITE,
      '/a.html': {
        duringAudit: (given) => {
          deps = given;
        },
        beforeReturn: async () => {
          if (refused > 0) return;
          await bDone.promise;
          await wait(0);
          refused += 1;
          await deps?.navigationPacer.beforeNavigation(deps.workContextFactory?.().lane);
        },
      },
      '/b.html': { attempts: [UNAVAILABLE_ATTEMPT], duringAudit: ask, beforeReturn: async () => bDone.open() },
    };
    const { harness } = checkpointHarness({ site, pageWorkParallelism: 2, handover });

    const result = await harness.coordinator.run();

    expect(callsOf(harness)).toEqual([START_PATH, '/a.html', '/b.html', '/b.html', '/a.html']);
    expect(port.taken).toBe(1);
    expect(pageStates(result).map(([path, status]) => [path, status])).toEqual(ABC.map((path) => [path, path === '/c.html' ? 'SKIPPED' : 'AUDITED']));
  });

  it.each([1, 2])('gives the same screens, edges, counts and numbers through the handovers as the Run that was not stopped (P=%i)', async (pageWorkParallelism) => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'], finding: true, template: { key: 'top', content: 'top' } },
      '/a.html': { links: ['/d.html', START_PATH], finding: true, template: { key: 't', content: 'a' } },
      '/b.html': { links: ['/e.html', '/a.html'], template: { key: 't', content: 'b' } },
      '/c.html': { finding: true, blockedPosts: 1 },
      '/d.html': { template: { key: 't', content: 'a' } },
      '/e.html': { attempts: [{ outcome: 'FAILED', detail: 'net::ERR_ABORTED' }] },
    };
    const uninterrupted = await recordedRun({ site, pageWorkParallelism });
    const whole = finishCheckpointOf(uninterrupted.harness.coordinator.checkpointConclusion());
    const calls: string[] = [];
    const pages: RunCheckpointPage[] = [];
    let taken = 0;
    let current = checkpointHarness({ site, pageWorkParallelism, handover: handoverPort(true).handover });
    let result = await current.harness.coordinator.run();
    for (;;) {
      calls.push(...callsOf(current.harness));
      pages.push(...current.recorder.pages());
      const checkpoint = finishCheckpointOf(current.harness.coordinator.checkpointConclusion());
      if (checkpoint.state === 'FINISHED') {
        break;
      }
      taken += 1;
      const resumeFrom = resumeInputFrom({ ...current, recorder: { ...current.recorder, pages: () => pages }, result }, checkpoint);
      current = resumedHarness({ site, pageWorkParallelism, outputDirectory: current.harness.outputDirectory, handover: handoverPort(true).handover }, resumeFrom);
      result = await current.harness.coordinator.run();
    }

    expect(taken).toBeGreaterThanOrEqual(2);
    // 画面の読み直し 0（同じ順に 1 回ずつ）。
    expect(calls).toEqual(callsOf(uninterrupted.harness));
    const end = finishCheckpointOf(current.harness.coordinator.checkpointConclusion());
    // 画面・辺・採番・同じ作りの表（巡回の記録のすべて）と、終えた順・始めた数。
    expect(end.frontier).toEqual(whole.frontier);
    expect(end.completedPageIds).toEqual(whole.completedPageIds);
    expect(end.progress.pagesStarted).toBe(whole.progress.pagesStarted);
    expect(checkRunCheckpointConsistency(end)).toEqual({ ok: true });
    const countsOf = ({ pages: auditedPages, findings, run: { executions: _executions, ...run } }: AuditRunResult) => ({
      pages: auditedPages.map(({ pageId, pageUrl, status, findings: own, evidence }) => ({ pageId, pageUrl, status, findings: own.length, evidence: evidence.map(({ type }) => type) })),
      findings: findings.length,
      run,
    });
    expect(countsOf(result)).toEqual(countsOf(uninterrupted.result));
    if (pageWorkParallelism === 1) {
      // 直列なら、Evidence・Finding の番号まで同じ（既知の違いは実行の記録と、画面の実行の番号だけ）。
      expect(withoutExecutions(result)).toEqual(withoutExecutions(uninterrupted.result));
    }
  });

  it('rejects a port without its functions, or without a checkpoint session, with TypeError', () => {
    const { handover } = handoverPort();
    for (const invalid of ['handover', null, {}, { requested: () => true }, { ...handover, taken: 1 }]) {
      expect(() => checkpointHarness({ site: SITE, handover: invalid as unknown as RunCoordinatorDependencies['handover'] }), String(invalid)).toThrow(TypeError);
    }
    expect(() => createHarness({ site: SITE, handover })).toThrow(TypeError);
  });
});

// Q51b（DEF-427）: Run のページの置き場所は、どの経路で入れたページにも、伏せ字の表の材料（注記）を持つ（新しい Run と再開。再試行の前の試行の Evidence・
// metadata の Evidence・SKIPPED・発見の順への並べ直し）。Run の終わりの writeRun は、全ページを戻さずに表を作る。
describe('Q51b: the redaction material of every page in the Run page store', () => {
  const site: FakeSite = {
    [START_PATH]: { links: ['/a.html', '/b.html', '/c.html'], attempts: [{ outcome: 'TIMEOUT', detail: 'TIMEOUT' }] },
    '/a.html': {},
    '/b.html': { attempts: [{ outcome: 'TIMEOUT', detail: 'TIMEOUT' }] },
    '/c.html': {},
  };
  const options = { site, config: { crawl: { maxPages: 3 } } };
  const materialsOf = (pages: RunPages): readonly boolean[] => {
    if (Array.isArray(pages)) {
      throw new Error('the Run Coordinator returns the page store');
    }
    const store = pages as Exclude<RunPages, readonly PageAuditResult[]>;
    return Array.from({ length: store.length }, (_unused, index) => isRecordedRequestUrlRedactionMaterial(store.annotation(index)));
  };

  it('keeps it for each page of a new Run and of a resumed Run', async () => {
    const fresh = await checkpointHarness(options).harness.coordinator.storedRun();
    const uninterrupted = await recordedRun(options);
    const resumed = await resumedHarness(options, resumeInputAfter(uninterrupted, 1)).harness.coordinator.storedRun();

    expect(materialsOf(fresh.pages)).toEqual([true, true, true, true]);
    expect(materialsOf(resumed.pages)).toEqual([true, true, true, true]);
    expect((await auditRunArrayOf(fresh)).pages.map(({ status }) => status)).toEqual(['AUDITED', 'AUDITED', 'AUDITED', 'SKIPPED']);
  });
});

describe('RunCoordinator: the settled page Ledgers added up at the page end (Q54b, C-13)', () => {
  /** Run の終わりの Safety の要約と、Run の状態と、ページの状態（比べる値）。 */
  const safetyFactsOf = (result: AuditRunResult) => ({ safety: result.run.safety, status: result.run.runStatus, pages: pageStates(result) });
  const HOLD_EVERY_LEDGER = (): boolean => false;

  it.each([
    ['COMPLETE', {
      [START_PATH]: { links: ['/a.html', '/b.html'], blockedPosts: 2 },
      '/a.html': { blockedPosts: 1 },
      '/b.html': { blockedPosts: 3 },
    }],
    // 違反はページの中の最後の確かめの後に記録され、ページの保存の前の確かめで見つかる（次のページを始めない）。
    ['ABORTED_BY_SAFETY', {
      [START_PATH]: { links: ['/a.html', '/b.html'], blockedPosts: 2 },
      '/a.html': { blockedPosts: 1, violationsAfterLastCheck: 1 },
      '/b.html': { blockedPosts: 3 },
    }],
  ] as const satisfies readonly (readonly [string, FakeSite])[])('keeps the Run safety, the pages and the status %s', async (status, site) => {
    const added = await recordedRun({ site });
    const held = await recordedRun({ site, ledgerSettled: HOLD_EVERY_LEDGER });

    expect(safetyFactsOf(added.result)).toEqual(safetyFactsOf(held.result));
    expect(added.result.run.runStatus).toBe(status);
  });

  it('keeps the Run safety of a resumed Run with saved snapshots', async () => {
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html', '/b.html'], blockedPosts: 2 },
      '/a.html': { links: ['/c.html'], blockedPosts: 1 },
      '/b.html': { blockedPosts: 3 },
      '/c.html': { blockedPosts: 4 },
    };
    const uninterrupted = await recordedRun({ site });
    const resumeFrom = resumeInputAfter(uninterrupted, 2);
    const added = await resumedHarness({ site }, resumeFrom).harness.coordinator.run();
    const held = await resumedHarness({ site, ledgerSettled: HOLD_EVERY_LEDGER }, resumeFrom).harness.coordinator.run();

    expect(safetyFactsOf(added)).toEqual(safetyFactsOf(held));
    expect(added.run.safety).toEqual(uninterrupted.result.run.safety);
  });

  it('keeps the Ledger of a Context not closed yet, and adds a record that arrives after its page', async () => {
    let unclosed: SafetyLedger | null = null;
    const ledgerSettled = (ledger: SafetyLedger): boolean => {
      unclosed ??= ledger;
      return ledger !== unclosed;
    };
    const site: FakeSite = {
      [START_PATH]: { links: ['/a.html'], blockedPosts: 1 },
      '/a.html': {
        duringAudit: () => {
          if (unclosed === null) throw new Error('the start page has not been committed');
          recordBlockedPosts(unclosed, 2, `${ORIGIN}/late`);
        },
      },
    };
    const { result } = await recordedRun({ site, ledgerSettled });

    expect(result.run.safety.blockedRequestsByMethod).toEqual({ POST: 3 });
  });
});
