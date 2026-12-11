/**
 * RB-10: Page Auditor の段の順を、偽の監査の読み込みの口（`tests/helpers/fake-audit-load-ports.ts`）で確かめる（ブラウザを使わない）。
 * - 間隔の待ち（守り 4）: 読み込み（ビューポート・幅・候補）の前に 1 回ずつ。始めない読み込みでは呼ばない（DEF-209）。
 * - 違反で次を始めない（C18f）と、DEF-191 の順（Desktop の Context を閉じてから幅の走査、その後に Mobile）。
 * - 段の失敗・閉じる失敗・Interaction の止め方の理由。
 * 本物の Chromium での読み込み・collector・Guard は、結合の代表（`tests/integration/page-auditor.test.ts` など）とずれの確かめが受け持つ。
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fullPagePartRelativePath } from '../../src/core/artifact-layout.js';
import type { OpenedChanges } from '../../src/evidence/opened-changes.js';
import { ScreenshotPiecesFailedError, ScreenshotWatchEndedError, type ScreenshotCapturePaths } from '../../src/evidence/screenshot-collector.js';
import { wait } from '../../src/core/deadline.js';
import type { IncompleteReason, PageId } from '../../src/core/contracts.js';
import type { LayoutEvidence, NormalizedHttpUrlEvidence, ScreenshotEvidence } from '../../src/core/evidence-types.js';
import type { PageSamenessDecision, PageSamenessPort } from '../../src/orchestration/page-audit-plan.js';
import { dom } from '../helpers/audit-run-fixture.js';
import { ContextConstructionError } from '../../src/browser/context-factory.js';
import type { WorkContextFactory } from '../../src/browser/work-context-factory.js';
import { createNavigationPacer } from '../../src/crawl/navigation-pacer.js';
import { auditPageOutcomeOf } from '../../src/orchestration/audit-page-structure.js';
import { PageAuditor, type PageAuditorDependencies } from '../../src/orchestration/page-auditor.js';
import type { AuditView } from '../../src/orchestration/page-audit/audit-ports.js';
import type { PageWorkId } from '../../src/orchestration/page-work.js';
import { RunAuditMemory, interactionReuseKeyOf } from '../../src/orchestration/run-audit-memory.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import type { InteractionCandidate } from '../../src/safety/interaction-policy.js';
import { PassiveContextCloseDeadlineError } from '../../src/orchestration/passive-session-close.js';
import { PassiveSessionOpenDeadlineError } from '../../src/orchestration/passive-session-open.js';
import type { TestConfigOverrides } from '../helpers/test-config.js';
import { TabContextOwner } from '../../src/browser/tab-context-owner.js';
import type { ResourceDeliveryRole } from '../../src/safety/resource-delivery.js';
import { tabAuditLoadPortsOf } from '../../src/orchestration/tab-audit-load-ports.js';
import {
  EMPTY_STRESS_LAYOUT,
  FAKE_PAGE,
  createFakeAuditLoadPorts,
  fakeAuditorDependencies,
  fakeTabPageOf,
  verifiedInteraction,
  type FakeTabPage,
  type FakeAuditLoad,
  type FakeAuditScript,
} from '../helpers/fake-audit-load-ports.js';
import { clockOf } from '../helpers/fake-clock.js';

/** 画像・axe・性能を集めず、Interaction もしない設定（段の順だけを見る）。 */
const PLAIN: TestConfigOverrides = { audit: { screenshots: false, accessibility: false, performance: false, interactions: false } };
const NO_STRESS: TestConfigOverrides = { ...PLAIN, viewports: { stressWidths: [] } };
const INTERACTIONS: TestConfigOverrides = { ...NO_STRESS, audit: { ...PLAIN.audit, interactions: true } };
/** 見張りが幅を止める場面の、反応なしの長さ（ms。偽の段は、これより十分に短く終わる）。 */
const QUIET_LIMIT_MS = 100;

const run = async (
  script: FakeAuditScript,
  configOverrides: TestConfigOverrides,
  overrides: (fake: FakeAuditLoad) => Partial<PageAuditorDependencies> = () => ({}),
): Promise<{ readonly fake: FakeAuditLoad; readonly outcome: Awaited<ReturnType<PageAuditor['audit']>> }> => {
  const fake = createFakeAuditLoadPorts(script);
  const auditor = new PageAuditor(fakeAuditorDependencies(fake, overrides(fake), configOverrides));
  const outcome = await auditor.audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, FAKE_PAGE.pageId);
  return { fake, outcome };
};

/** 候補の事実の見本（発見の部品の形。`seed` から ID を作る）。 */
const candidateOf = (seed: string, overrides: Partial<InteractionCandidate>): InteractionCandidate => ({
  candidateId: `interaction-candidate:sha256:${seed.repeat(64)}`, textFingerprint: `sha256:${seed.repeat(64)}`, ordinal: 0, tagName: 'button',
  role: null, accessibleName: seed, ariaExpanded: null, ariaControls: null, ariaSelected: null, controlledVisible: null, controlledHidden: null,
  formAssociated: false, formMethod: null, formAction: null, href: null, hrefKind: 'NONE', download: false, type: 'button', disabled: false,
  visible: true, destructiveAction: false, boundingBox: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 }, ...overrides,
});

const codesOf = (reasons: readonly IncompleteReason[]): readonly string[] => reasons.map(({ code, detail }) => (detail === null ? code : `${code}:${detail}`));
const after = (events: readonly string[], event: string): readonly string[] => events.slice(events.indexOf(event) + 1);
type Outcome = Awaited<ReturnType<PageAuditor['audit']>>;
/** Desktop の layout の Evidence の、幅の走査の幅（結果の順）。 */
const stressWidthsOf = (outcome: Outcome): readonly number[] | null => {
  const layout = outcome.result.evidence.find((record) => record.type === 'layout' && record.viewport === 'desktop');
  return layout?.type === 'layout' ? (layout.payload.stressSweep ?? []).map(({ width }) => width) : null;
};
/** 幅の走査の幅のフォーカスの確かめの Evidence の幅（記録の順）。 */
const focusWidthsOf = (outcome: Outcome): readonly number[] =>
  outcome.result.evidence.flatMap((record) => (record.type === 'focus' && record.payload.stressWidth !== undefined ? [record.payload.stressWidth] : []));
/** 幅の走査の safety の Evidence の読み込みの印（記録の順）。 */
const stressLoadsOf = (outcome: Outcome): readonly unknown[] =>
  outcome.result.evidence.flatMap((record) => (record.type === 'safety' && record.payload.load.kind === 'STRESS_WIDTH' ? [record.payload.load] : []));

describe('FRET: the window button check is the last step of a viewport (the press stop is held to the close)', () => {
  it('neither collects evidence nor loads on that page after the window button check', async () => {
    const { fake } = await run({}, NO_STRESS);
    for (const name of ['desktop', 'mobile']) {
      const calls = fake.calls.filter((call) => call.startsWith(`${name}:`)).map((call) => call.slice(name.length + 1));
      const at = calls.indexOf('checkDialogFocus');
      expect(at, name).toBeGreaterThanOrEqual(0);
      // 段の終わりの URL と位置の読み（`captureLocation`）は、段の記録の印で、証拠を集める段でない。
      expect(calls.slice(at + 1).filter((call) => /^(?:navigate|collect|capture(?!Location)|reveal|check|discover|dismiss|controlledScroll|waitForSettled|read|attach)/u
        .test(call)), name)
        .toEqual([]);
    }
  });
});

// DEF-375（設計書 `doc/design/2026-12-01-beaksight-def-375-opened-state-image-position-design.md` 2 章）: 位置を保つ撮影と、変わった部分の対象。
describe('DEF-375: the position of the images', () => {
  const SHOTS: TestConfigOverrides = { ...NO_STRESS, audit: { ...PLAIN.audit, screenshots: true, interactions: true } };

  it('takes the images before and after the window button check where the page is, and the images of the main screen at the top', async () => {
    const kept: (boolean | undefined)[] = [];
    await run({
      view: (name) => (name !== 'desktop' ? {} : {
        captureViewportScreenshot: async (_path, target) => { kept.push(target.keepPosition); return { captureType: 'VIEWPORT' } as never; },
        checkDialogFocus: async (options) => {
          await options.capture?.();
          await options.capture?.();
          return { status: 'COMPLETE', pressableCount: 0, alreadyCheckedCount: 0, items: [] };
        },
      }),
    }, { ...SHOTS, audit: { ...SHOTS.audit, interactions: false } });
    // 確かめ直し（先頭）と、押す前・閉じた後。
    expect(kept.map((keep) => keep === true)).toEqual([false, true, true]);
  });

  it.each([
    { name: 'the changed parts', changes: { selectors: ['#b', '#p'], complete: true }, targets: ['#b', '#p'], recorded: undefined },
    { name: 'the pressed element only', changes: { selectors: ['#b'], complete: false }, targets: ['#b'], recorded: 'PRESSED_ONLY' },
    { name: 'nothing read', changes: null, targets: [], recorded: 'UNREAD' },
    // REV-375 2 回目の M-5: 画像に残せなかった変わった部分がある。
    { name: 'a changed part that could not be taken', changes: { selectors: ['#b', '#gone'], complete: true }, targets: ['#b', '#gone'], recorded: 'PARTIAL', missing: true },
  ] as readonly {
    readonly name: string; readonly changes: OpenedChanges | null; readonly targets: readonly string[]; readonly recorded: string | undefined; readonly missing?: boolean;
  }[])(
    'marks and reveals the targets of an opened state where it was pressed: $name', async ({ changes, targets, recorded, missing = false }) => {
      const shots: { readonly keep: boolean; readonly marks: readonly string[] | undefined }[] = [];
      const revealed: string[] = [];
      const steps: string[] = [];
      const opened = createFakeAuditLoadPorts({
        view: () => ({
          collectDomEvidence: async () => dom(1, FAKE_PAGE.pageId, 'desktop', '本文').payload,
          collectFocusChecks: async ({ keepPosition }) => { steps.push(keepPosition === true ? 'focus' : 'focus at the top'); return { items: [] } as never; },
          captureViewportScreenshot: async (path, target) => {
            steps.push(path.relativeArtifactPath.replace(/^.*\/state-1\//u, ''));
            shots.push({ keep: target.keepPosition === true, marks: target.markTargets });
            return { captureType: 'VIEWPORT', relativePath: path.relativeArtifactPath } as never;
          },
          revealAndCapture: async (given, options) => {
            revealed.push(...given.filter(({ purpose }) => purpose === 'OPENED_STATE').flatMap(({ selectors }) => selectors));
            if (given.length > 0) await options.capture({ viewportWidth: 1, viewportHeight: 1, targets: [] });
            if (missing) options.onOpenedPartMissing?.();
          },
        }),
      }).tabKit.viewOf(fakeTabPageOf({ width: 1280, height: 800 }, 'PRIMARY'), { ledger: new SafetyLedger(), documentLedgers: () => [], navigationPermitSource: {} });
      const others: (boolean | undefined)[] = [];
      const { outcome } = await run({
        // 主の画面・幅の走査のフォーカスの確かめは、今までどおり先頭で確かめる。
        view: () => ({ collectFocusChecks: async ({ keepPosition, stressWidth }) => { others.push(keepPosition); return { items: [], ...(stressWidth === null ? {} : { stressWidth }) } as never; } }),
        candidates: (name) => (name === 'desktop' ? ['a'] : []),
        interaction: async (input) => {
          await input.afterVerified?.(opened, { loadedControls: new Set(), after: null, changes });
          return { kind: 'AUDITED', result: verifiedInteraction(input.candidate.candidateId) };
        },
      }, SHOTS);
      expect(others.length).toBeGreaterThan(0);
      expect(others.every((keepPosition) => keepPosition === undefined)).toBe(true);
      // 状態の画像・確かめ直しの画像・（対象があれば）変わった部分の画像。
      const [state, rechecked] = shots;
      expect(state?.keep).toBe(true);
      expect(rechecked?.keep).toBe(true);
      expect(targets.every((selector) => state?.marks?.includes(selector) === true)).toBe(true);
      expect(revealed).toEqual(targets);
      // REV-375 の I-3・2 回目の I-2: 変わった部分まで動かすのは、確かめ直しとフォーカスの確かめの後。
      expect(steps).toEqual(['viewport.png', 'recheck/viewport.png', 'focus', ...(targets.length === 0 ? [] : ['reveal-1/viewport.png'])]);
      const records = outcome.result.evidence.flatMap((record) => (record.type === 'interaction' && record.payload.openedState !== undefined ? [record.payload.openedState] : []));
      expect(records.map(({ changedParts }) => changedParts)).toEqual([recorded]);
      const paths = outcome.result.evidence.flatMap((record) => (record.type === 'screenshot' && record.capture?.phase === 'opened-state' ? [record.payload.relativePath] : []));
      expect(paths).toEqual(['pages/PAGE-000001/desktop/state-1/viewport.png', ...(targets.length === 0 ? [] : ['pages/PAGE-000001/desktop/state-1/reveal-1/viewport.png'])]);
    },
  );

  // REV-375 2 回目の M-1: 開いた状態の監査をできなかったことを、黙って消さない（同じ理由は 1 つ）。
  it.each([
    { name: 'the opened page cannot be read', hangs: false, reason: 'COLLECTOR_INCOMPLETE:opened-state:EVALUATION_FAILED' },
    { name: 'the reads after the press do not end', hangs: true, reason: 'STAGE_UNRESPONSIVE:opened-state' },
  ])('leaves one reason when the opened state was not audited: $name', async ({ hangs, reason }) => {
    const unreadable = createFakeAuditLoadPorts({
      view: () => ({ collectDomEvidence: async () => Promise.reject(new Error('not readable')) }),
    }).tabKit.viewOf(fakeTabPageOf({ width: 1280, height: 800 }, 'PRIMARY'), { ledger: new SafetyLedger(), documentLedgers: () => [], navigationPermitSource: {} });
    const { outcome } = await run({
      candidates: (name) => (name === 'desktop' ? ['a', 'b'] : []),
      interaction: async (input) => {
        const verified = { kind: 'AUDITED' as const, result: { ...verifiedInteraction(input.candidate.candidateId), evidence: { changedFields: ['ariaExpanded'] } as never } };
        if (!hangs) {
          await input.afterVerified?.(unreadable, { loadedControls: new Set(), after: null, changes: null });
          return verified;
        }
        // 押した後の読み取りが返らず、見張りの終わりで、開いた状態を渡さずに終える。
        return new Promise((resolve) => { input.progress?.signal.addEventListener('abort', () => { resolve(verified); }); });
      },
    }, SHOTS, () => ({ progressWatchQuietLimitMs: QUIET_LIMIT_MS }));
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons).filter((code) => code.includes('opened-state'))).toEqual([reason]);
  });
});

describe('PERF-03 S7: the Run memory shared by the Page Auditors of the lanes', () => {
  it('presses a window button and takes a notification frame as first only once in the Run across two lanes at the same time', async () => {
    const memory = new RunAuditMemory();
    const taken: string[] = [];
    const laneAuditor = (order: number): PageAuditor => {
      const work: PageWorkId = Object.freeze({ pageId: FAKE_PAGE.pageId, order, pass: 1, revisit: null });
      const fake = createFakeAuditLoadPorts({
        view: (name) => ({
          checkDialogFocus: async (options) => {
            if (options.accept('button')) taken.push(`fret:${name}:${order}`);
            return { status: 'COMPLETE', pressableCount: 0, alreadyCheckedCount: 0, items: [] };
          },
          dismissNotificationFrames: async (options) => {
            if (options.claimSeenDigest?.('frame') === true) taken.push(`notification:${name}:${order}`);
            return { readStatus: 'READ', frames: [], pressCount: 0, navigated: false, truncated: false } as never;
          },
        }),
      });
      return new PageAuditor(fakeAuditorDependencies(fake, { auditMemory: memory.claimsFor(() => work) }, NO_STRESS));
    };
    await Promise.all([0, 1].map((order) => laneAuditor(order).audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, FAKE_PAGE.pageId)));
    // FRET の鍵は（偽では）ビューポートによらず 1 つ、通知の枠はビューポートの種類ごと。
    expect(taken.filter((entry) => entry.startsWith('fret:'))).toHaveLength(1);
    expect(taken.filter((entry) => entry.startsWith('notification:')).map((entry) => entry.split(':')[1]).sort()).toEqual(['desktop', 'mobile']);
  });
});

// PERF-03 S6（設計書 4 章の (b)）: 偽の口の読み込みは送信を知らせない（送らずに終わった読み込み）。その許可を Page Auditor が決着させ、ほかのレーンが待ち続けない。
describe('PERF-03 S6: the permit of a load that ended without sending', () => {
  it.each([
    { name: 'a Passive load whose Context was not opened', script: { open: () => 'FAILED' } satisfies FakeAuditScript, config: NO_STRESS },
    { name: 'an interaction candidate load', script: { candidates: () => ['c1'] } satisfies FakeAuditScript, config: INTERACTIONS },
  ])('lets another lane take the permit after $name', async ({ script, config }) => {
    const pacer = createNavigationPacer({ minIntervalMs: 0, now: () => 0, sleep: async () => undefined });
    const fake = createFakeAuditLoadPorts(script);
    const auditor = new PageAuditor(fakeAuditorDependencies(fake, {
      navigationPacer: pacer,
      workContextFactory: () => ({ lane: 1 }) as WorkContextFactory,
    }, config));
    await auditor.audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, FAKE_PAGE.pageId);
    const stillWaiting = new Promise<string>((resolve) => {
      setTimeout(() => resolve('STILL_WAITING'), 0);
    });
    await expect(Promise.race([pacer.beforeNavigation(2).then(() => 'PERMITTED'), stillWaiting])).resolves.toBe('PERMITTED');
  });
});

describe('the audit load ports', () => {
  it('is a TypeError to give the collectors with the audit load ports (they would be ignored)', () => {
    const fake = createFakeAuditLoadPorts({});
    expect(() => new PageAuditor(fakeAuditorDependencies(fake, { collectors: {} }, PLAIN))).toThrow(TypeError);
  });
});

describe('the order of the loads and the pacing waits (keep 4, DEF-191)', () => {
  // SWR: 幅の走査は、1 つの page を広い幅で 1 回だけ読み込み、広い順に大きさだけを変え、最後に一番狭い幅を読み込み直して照らし合わせる（ふだん 2 回）。
  it('waits before every load, sweeps the stress widths after the Desktop Context is closed with two loads, and then audits Mobile', async () => {
    const { fake, outcome } = await run({}, PLAIN);
    expect(fake.events).toEqual([
      'pacer', 'open:desktop', 'navigate:desktop', 'shown-wait:desktop', 'close:desktop',
      'pacer', 'open:stress-1024', 'resize:stress-1024:768', 'resize:stress-1024:320', 'shown-wait:stress-1024', 'close:stress-1024',
      'pacer', 'open:stress-320', 'shown-wait:stress-320', 'close:stress-320',
      'pacer', 'open:mobile', 'navigate:mobile', 'close:mobile',
    ]);
    expect([outcome.result.viewports.desktop.status, outcome.result.viewports.mobile.status]).toEqual(['AUDITED', 'AUDITED']);
    expect(stressWidthsOf(outcome)).toEqual([1024, 768, 320]);
    // 幅ごとの確かめ（フォーカス）は 1 回ずつ。照らし合わせだけの、大きさを変えた一番狭い幅は残さない。
    expect(focusWidthsOf(outcome)).toEqual([1024, 768, 320]);
    // 大きさを変えた Context の Ledger は 1 つで、大きさを変えて測り、結果を残した幅の一覧を付ける（REV-SWR の M-1。照らし合わせの幅は入れない）。
    // 読み込み直した幅は、今どおり幅ごと。
    expect(stressLoadsOf(outcome)).toEqual([{ kind: 'STRESS_WIDTH', width: 1024, widths: [1024, 768] }, { kind: 'STRESS_WIDTH', width: 320 }]);
  });

  // P02: D の page が離れたら、閉じる前の待ちと重ねて幅の走査を始める。D を閉じ終えるまで、Desktop の結果と Mobile へ進まない。閉じる失敗の理由は重ねないときと同じ。
  it('starts the stress sweep while the Desktop Context waits to close, and waits for that close before Mobile and the page result', async () => {
    const script: FakeAuditScript = {
      closeFailure: (profile) => (profile === 'desktop' ? new Error('close failed') : null),
      stressLayout: (width, mode) => (width === 320 && mode === 'LOADED' ? null : EMPTY_STRESS_LAYOUT),
    };
    let settle: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const fake = createFakeAuditLoadPorts({ ...script, closeSettle: (profile) => (profile === 'desktop' ? settled : null) });
    const auditor = new PageAuditor(fakeAuditorDependencies(fake, {}, PLAIN));
    let audited = false;
    const auditing = auditor.audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, FAKE_PAGE.pageId).then((outcome) => {
      audited = true;
      return outcome;
    });
    await vi.waitFor(() => expect(fake.events).toContain('close:stress-320'));
    await wait(10);
    expect(audited).toBe(false);
    expect(fake.events).not.toContain('open:mobile');
    settle();
    const outcome = await auditing;
    expect(fake.events).toEqual([
      'pacer', 'open:desktop', 'navigate:desktop', 'shown-wait:desktop', 'close:desktop', 'released:desktop',
      'pacer', 'open:stress-1024', 'resize:stress-1024:768', 'resize:stress-1024:320', 'shown-wait:stress-1024', 'close:stress-1024',
      'pacer', 'open:stress-320', 'shown-wait:stress-320', 'close:stress-320',
      'closed:desktop',
      'pacer', 'open:mobile', 'navigate:mobile', 'close:mobile',
    ]);
    const serial = await run(script, PLAIN);
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toEqual(codesOf(serial.outcome.result.viewports.desktop.incompleteReasons));
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)[0]).toBe('UNHANDLED_FAILURE:passive-context-close:close failed');
  });

  // P12: 幅のセッションの page が離れたら、閉じる前の待ちと重ねて次の幅のセッションを始める。幅の走査の段の中で閉じ終えるのを待ち、閉じる失敗の理由は重ねないときと同じ。
  it('starts the next stress session while the previous one waits to close, and waits for that close within the stress stage', async () => {
    const script: FakeAuditScript = {
      closeFailure: (name) => (name === 'stress-1024' ? new Error('close failed') : null),
      stressLayout: (width, mode) => (width === 320 && mode === 'LOADED' ? null : EMPTY_STRESS_LAYOUT),
    };
    let settle: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const fake = createFakeAuditLoadPorts({ ...script, closeSettle: (name) => (name === 'stress-1024' ? settled : null) });
    const auditor = new PageAuditor(fakeAuditorDependencies(fake, {}, PLAIN));
    let audited = false;
    const auditing = auditor.audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, FAKE_PAGE.pageId).then((outcome) => {
      audited = true;
      return outcome;
    });
    await vi.waitFor(() => expect(fake.events).toContain('close:stress-320'));
    await wait(10);
    expect(audited).toBe(false);
    expect(fake.events).not.toContain('open:mobile');
    settle();
    const outcome = await auditing;
    expect(fake.events).toEqual([
      'pacer', 'open:desktop', 'navigate:desktop', 'shown-wait:desktop', 'close:desktop',
      'pacer', 'open:stress-1024', 'resize:stress-1024:768', 'resize:stress-1024:320', 'shown-wait:stress-1024', 'close:stress-1024', 'released:stress-1024',
      'pacer', 'open:stress-320', 'shown-wait:stress-320', 'close:stress-320',
      'closed:stress-1024',
      'pacer', 'open:mobile', 'navigate:mobile', 'close:mobile',
    ]);
    const serial = await run(script, PLAIN);
    expect(serial.fake.events).not.toContain('open:stress-320');
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toEqual(codesOf(serial.outcome.result.viewports.desktop.incompleteReasons));
    expect(stressWidthsOf(outcome)).toEqual(stressWidthsOf(serial.outcome));
  });

  // P23: 最後のビューポート（Mobile）の page が離れたら、閉じる前の待ちの間にレーンを空ける。そのページの結果は、閉じ終えてから、重ねないときと同じ形で返す
  // （同じレーンの次のページが、その間に始まって深さを決めても変わらない）。次のページは、前のページの Context を閉じ終えてから自分の Context を閉じる。
  it('releases the lane while the Mobile Context waits to close, and returns the serial result after the close while the next page runs', async () => {
    const REFERENCE = 'PAGE-000009' as PageId;
    const script: FakeAuditScript = {
      candidates: () => ['a'],
      view: () => ({
        collectDomEvidence: async () => dom(1, FAKE_PAGE.pageId, 'desktop', '本文').payload,
        collectLayoutEvidence: async () => ({ status: 'PARTIAL', reason: 'DEADLINE_EXCEEDED', layout: null }),
      }),
      closeFailure: (name) => (name === 'mobile' ? new Error('close failed') : null),
    };
    let nextPageStarted = false;
    const sameness = (): PageSamenessPort => ({
      referenceOf: () => (nextPageStarted ? REFERENCE : null), sameContentAs: () => null, familyReferenceOf: () => null, decided: () => undefined,
    });
    let settle: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const fake = createFakeAuditLoadPorts({ ...script, closeSettle: (name) => (name === 'mobile' ? settled : null) });
    const auditor = new PageAuditor(fakeAuditorDependencies(fake, { pageSameness: sameness() }, NO_STRESS));
    let nextPage = Promise.resolve<Outcome | null>(null);
    const first = auditor.audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, FAKE_PAGE.pageId, {
      attempt: 1,
      precedesRetry: () => false,
      releaseLane: () => {
        fake.events.push('lane-released');
        nextPageStarted = true;
        // レーンの次のページは、スケジューラが後で始める。
        queueMicrotask(() => {
          nextPage = auditor.audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, FAKE_PAGE.pageId);
        });
      },
    });
    await vi.waitFor(() => expect(fake.events.filter((event) => event === 'navigate:desktop')).toHaveLength(2));
    await wait(10);
    expect(after(fake.events, 'close:mobile')).toEqual(['lane-released', 'released:mobile', 'pacer', 'open:desktop', 'navigate:desktop']);
    settle();
    const outcome = await first;
    expect((await nextPage)?.result.sameness).toEqual({ depth: 'LIGHT', sameAs: REFERENCE });
    expect(fake.events.indexOf('closed:mobile')).toBeLessThan(fake.events.lastIndexOf('close:desktop'));
    nextPageStarted = false;
    const serial = await run(script, NO_STRESS, () => ({ pageSameness: sameness() }));
    expect(outcome.result.sameness).toBeUndefined();
    expect(codesOf(outcome.result.viewports.mobile.incompleteReasons)).toEqual(codesOf(serial.outcome.result.viewports.mobile.incompleteReasons));
    expect(codesOf(outcome.result.viewports.mobile.incompleteReasons)).toContain('UNHANDLED_FAILURE:passive-context-close:close failed');
    expect(outcome.result.evidence.map(({ type, viewport }) => `${viewport}:${type}`)).toEqual(serial.outcome.result.evidence.map(({ type, viewport }) => `${viewport}:${type}`));
  });

  it('goes back to loading each width when the narrowest width differs between the resized and the loaded page', async () => {
    const overflowing = { ...EMPTY_STRESS_LAYOUT, document: { ...EMPTY_STRESS_LAYOUT.document, horizontalOverflowPx: 40 } };
    const { fake, outcome } = await run({ stressLayout: (width, mode) => (width === 320 && mode === 'RESIZED' ? overflowing : EMPTY_STRESS_LAYOUT) }, PLAIN);
    expect(after(fake.events, 'close:stress-320')).toEqual([
      'pacer', 'open:stress-1024', 'shown-wait:stress-1024', 'close:stress-1024',
      'pacer', 'open:stress-768', 'shown-wait:stress-768', 'close:stress-768',
      'pacer', 'open:mobile', 'navigate:mobile', 'close:mobile',
    ]);
    expect(stressWidthsOf(outcome)).toEqual([1024, 768, 320]);
    // 大きさを変えて集めた幅の確かめは捨て、読み込み直した幅の確かめだけを残す。大きさを変えた Context の Ledger は、結果を残した幅を持たない（M-1）。
    expect(focusWidthsOf(outcome)).toEqual([320, 1024, 768]);
    expect(stressLoadsOf(outcome)[0]).toEqual({ kind: 'STRESS_WIDTH', width: 1024, widths: [] });
  });

  // REV-SWR の M-2: 一番狭い幅で見張りが走査を止めたときも、その幅の通知の枠の記録と押す期間の移動の印を残さない（結果のない幅）。
  it('keeps no notification record and no stopped move of the narrowest width when the watch stops the sweep there', async () => {
    let width = 1024;
    let moves = 0;
    const { outcome } = await run({
      afterStressResize: (resized) => { width = resized; },
      view: (name) => (name === 'stress-1024' ? {
        pressNavigations: () => moves,
        dismissNotificationFrames: async () => {
          if (width !== 320) {
            return { readStatus: 'READ', frames: [], pressCount: 0, navigated: false, truncated: false } as never;
          }
          moves += 1;
          return { readStatus: 'READ', frames: [{ digest: 'frame', dismissed: true, hidden: false }], pressCount: 1, navigated: false, truncated: false } as never;
        },
        // 一番狭い幅の照らし合わせの読み取りが、見張りの反応なしの長さより長く返らない。
        collectFocusChecks: async ({ stressWidth }) => {
          if (stressWidth === 320) {
            await wait(QUIET_LIMIT_MS * 4);
          }
          return { items: [], ...(stressWidth === null ? {} : { stressWidth }) } as never;
        },
      } : {}),
    }, PLAIN, () => ({ progressWatchQuietLimitMs: QUIET_LIMIT_MS }));
    expect(stressWidthsOf(outcome)).toEqual([1024, 768]);
    const layout = outcome.result.evidence.find((record) => record.type === 'layout' && record.viewport === 'desktop');
    expect(layout?.type === 'layout' ? (layout.payload.stressNotificationOverlays ?? []).map((row) => row.width) : null).toEqual([]);
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).not.toContain('NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED');
    expect(stressLoadsOf(outcome)).toEqual([{ kind: 'STRESS_WIDTH', width: 1024, widths: [1024, 768] }]);
  });

  // S-03a: 幅の走査で隠した枠の数を、主の読み込みの数と分けて残す。
  it('records the frames hidden in the stress sweep apart from the main load', async () => {
    const { outcome } = await run({
      view: (name) => (name === 'stress-1024' ? {
        dismissNotificationFrames: async () => ({
          readStatus: 'READ', frames: [{ digest: 'frame', dismissed: false, hidden: true, hiddenReason: 'NO_CLOSE_BUTTON' }], pressCount: 0, navigated: false, truncated: false,
        }) as never,
      } : {}),
    }, PLAIN);
    expect(outcome.result.viewports.desktop.notificationHandling).toMatchObject({ hiddenCount: 0, stressHiddenCount: 1 });
  });

  it('goes back to loading each width when a resized width fails', async () => {
    const { fake, outcome } = await run({ stressLayout: (width, mode) => (width === 768 && mode === 'RESIZED' ? null : EMPTY_STRESS_LAYOUT) }, PLAIN);
    expect(fake.events.filter((event) => event.startsWith('open:stress-'))).toEqual(['open:stress-1024', 'open:stress-1024', 'open:stress-768', 'open:stress-320']);
    expect(stressWidthsOf(outcome)).toEqual([1024, 768, 320]);
    expect(focusWidthsOf(outcome)).toEqual([1024, 768, 320]);
  });

  it('waits with the last page shown only when the Run Coordinator says a next page follows', async () => {
    const fake = createFakeAuditLoadPorts({});
    const auditor = new PageAuditor(fakeAuditorDependencies(fake, {}, NO_STRESS));
    await auditor.audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, FAKE_PAGE.pageId, { attempt: 1, precedesRetry: () => false, nextPageFollows: () => true });
    expect(after(fake.events, 'navigate:mobile')).toEqual(['shown-wait:mobile', 'close:mobile']);
  });
});

// PERF-AUTH T7（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 1 章・6 章）: タブ版の監査の読み込みの口。持ち主の Context を作り直さず、
// 読み込みごとに新しいタブ → 閉じる（D → 幅の走査 → M の順は今どおり）。許可は、その読み込みのタブに明示して結ぶ。
describe('PERF-AUTH T7: the tab audit load ports', () => {
  it('audits D, the stress sweep and M in own tabs of one owner Context, binding each permit to its own tab', async () => {
    const fake = createFakeAuditLoadPorts({});
    const pages: FakeTabPage[] = [];
    const owner = await TabContextOwner.open<object, FakeTabPage>({
      factory: {
        createTabOwnerContext: async () => {
          fake.events.push('owner-context');
          return {};
        },
        closePassiveContext: async () => undefined,
        closeOwnTab: async (page) => {
          fake.events.push(`close-tab:${page.name}`);
          return 'CLOSED';
        },
        readTabOwnerSessionKey: async () => 'PRESENT',
      },
      viewport: { width: 1280, height: 800 },
      parallelism: 2,
    });
    const work = {
      openOwnTab: async (_context: object, viewport: { readonly width: number; readonly height: number }, role: ResourceDeliveryRole) => {
        const page = fakeTabPageOf(viewport, role);
        pages.push(page);
        fake.events.push(`open-tab:${page.name}:${role}`);
        return { page, ledger: new SafetyLedger() };
      },
    };
    const pacer = createNavigationPacer({ minIntervalMs: 0, now: () => 0, sleep: async () => undefined });
    const bound: object[] = [];
    const auditor = new PageAuditor(fakeAuditorDependencies(fake, {
      auditLoadPorts: tabAuditLoadPortsOf({ owner, work: () => work, kit: fake.tabKit }),
      navigationPacer: {
        ...pacer,
        bindNavigationPermitExplicitly: (lane: number, source: object) => {
          bound.push(source);
          pacer.bindNavigationPermitExplicitly(lane, source);
        },
      } as typeof pacer,
    }, PLAIN));
    const outcome = await auditor.audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, FAKE_PAGE.pageId);
    expect(fake.events).toEqual([
      'owner-context',
      'open-tab:desktop:PRIMARY', 'navigate:desktop', 'shown-wait:desktop', 'close-tab:desktop',
      'open-tab:stress-1024:REVISIT', 'resize:stress-1024:768', 'resize:stress-1024:320', 'shown-wait:stress-1024', 'close-tab:stress-1024',
      'open-tab:stress-320:REVISIT', 'shown-wait:stress-320', 'close-tab:stress-320',
      'open-tab:mobile:PRIMARY', 'navigate:mobile', 'close-tab:mobile',
    ]);
    expect([outcome.result.viewports.desktop.status, outcome.result.viewports.mobile.status]).toEqual(['AUDITED', 'AUDITED']);
    expect(bound).toEqual(pages);
    expect(bound.every((source, index) => source === pages[index])).toBe(true);
  });

  it('refuses the interaction (the tab owner Context runs no interaction)', async () => {
    const fake = createFakeAuditLoadPorts({});
    const owner = { openTab: async () => { throw new Error('no tab is opened for an interaction'); } };
    const ports = tabAuditLoadPortsOf({ owner, work: () => ({ openOwnTab: async () => { throw new Error('unused'); } }), kit: fake.tabKit });
    await expect(ports.auditInteraction({} as Parameters<typeof ports.auditInteraction>[0], {} as Parameters<typeof ports.auditInteraction>[1], () => 0))
      .rejects.toThrow(/interaction/u);
  });
});

describe('no next load after a safety violation (C18f)', () => {
  it('starts no stress width and no Mobile, without pacing waits, after a violation in Desktop', async () => {
    const { fake, outcome } = await run({}, PLAIN, (current) => ({ safetyViolationRecorded: () => current.events.includes('close:desktop') }));
    expect(after(fake.events, 'close:desktop')).toEqual([]);
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toContain('COLLECTOR_INCOMPLETE:stress-layout:SAFETY_VIOLATION_ABORT');
    expect(outcome.result.viewports.mobile).toMatchObject({ status: 'SKIPPED', incompleteReasons: [{ code: 'SAFETY_VIOLATION_ABORT', detail: null }] });
  });

  it('does not start the next stress width, resized or loaded, after a violation in a stress session', async () => {
    let violated = false;
    const { fake, outcome } = await run({ afterStressOpen: () => { violated = true; } }, PLAIN, () => ({ safetyViolationRecorded: () => violated }));
    expect(after(fake.events, 'open:stress-1024')).toEqual(['close:stress-1024']);
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toContain('COLLECTOR_INCOMPLETE:stress-layout:SAFETY_VIOLATION_ABORT');
    expect(outcome.result.viewports.mobile.status).toBe('SKIPPED');
  });
});

describe('the conditions not to start the next viewport', () => {
  it('marks Desktop FAILED on site unavailability, does not collect, and skips Mobile without a pacing wait', async () => {
    let collected = 0;
    const { fake, outcome } = await run({
      load: () => ({ navigationOutcome: 'OK', httpStatus: 503, failureDetail: null }),
      view: () => ({ collectDomEvidence: async () => { collected += 1; return {} as never; } }),
    }, PLAIN);
    expect(collected).toBe(0);
    expect(outcome.result.viewports.desktop.status).toBe('FAILED');
    expect(outcome.result.viewports.mobile).toMatchObject({ status: 'SKIPPED', incompleteReasons: [{ code: 'SITE_UNAVAILABLE' }] });
    expect(fake.events.filter((event) => event === 'pacer')).toHaveLength(1);
    expect(outcome.siteUnavailableDetail).toMatch(/^desktop:passive:/u);
  });

  it('starts no next stress width and no Mobile after a 503 of the first stress width', async () => {
    const { fake, outcome } = await run({ stressLoad: () => ({ navigationOutcome: 'OK', httpStatus: 503, failureDetail: null }) }, PLAIN);
    expect(after(fake.events, 'close:stress-1024')).toEqual([]);
    expect(fake.events.some((event) => event.startsWith('resize:'))).toBe(false);
    expect(outcome.result.viewports.mobile).toMatchObject({ status: 'SKIPPED', incompleteReasons: [{ code: 'SITE_UNAVAILABLE' }] });
    expect(outcome.siteUnavailableDetail).toMatch(/^desktop:stress-layout:/u);
  });

  it('starts no next interaction candidate and no Mobile after a 503 of the first candidate load', async () => {
    const { fake, outcome } = await run({
      candidates: (name) => (name === 'desktop' ? ['a', 'b'] : []),
      interaction: (input) => {
        input.afterTargetLoad?.({ navigationOutcome: 'OK', httpStatus: 503, failureDetail: null });
        return { kind: 'AUDITED', result: { candidateId: input.candidate.candidateId, status: 'VERIFIED', safety: new SafetyLedger().snapshot() } as never };
      },
    }, INTERACTIONS);
    expect(fake.events.filter((event) => event.startsWith('interaction:'))).toEqual(['interaction:a']);
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toContain('COLLECTOR_INCOMPLETE:interaction:SITE_UNAVAILABLE:remaining=1');
    expect(outcome.result.viewports.mobile.status).toBe('SKIPPED');
  });

  it('audits Desktop with a 200 and marks Mobile FAILED for a 503, with the Mobile detail', async () => {
    const { outcome } = await run({ load: (profile) => ({ navigationOutcome: 'OK', httpStatus: profile === 'mobile' ? 503 : 200, failureDetail: null }) }, NO_STRESS);
    expect([outcome.result.viewports.desktop.status, outcome.result.viewports.mobile.status]).toEqual(['AUDITED', 'FAILED']);
    expect(outcome.siteUnavailableDetail).toMatch(/^mobile:passive:/u);
  });

  it('skips Mobile with MAX_RUNTIME_REACHED after the run time limit', async () => {
    const { outcome } = await run({}, NO_STRESS, (fake) => ({ runDeadlineAtMs: 10, clock: clockOf(() => new Date(0), () => (fake.events.includes('close:desktop') ? 20 : 0)) }));
    expect(outcome.result.viewports.mobile).toMatchObject({ status: 'SKIPPED', incompleteReasons: [{ code: 'MAX_RUNTIME_REACHED' }] });
  });
});

describe('stage failures, crashes, rules and the Context close', () => {
  it('records a collector that throws as <stage>:<reason> and a PARTIAL collector, and goes on to the next stages', async () => {
    let linksRead = false;
    const { outcome } = await run({
      view: (): Partial<AuditView> => ({
        collectDomEvidence: async () => { throw new Error('dom failed'); },
        collectLayoutEvidence: async () => ({ status: 'PARTIAL', reason: 'DEADLINE_EXCEEDED' }) as never,
        discoverLinks: async () => { linksRead = true; return { links: [] } as never; },
      }),
    }, NO_STRESS);
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toEqual(expect.arrayContaining([
      'COLLECTOR_INCOMPLETE:dom:EVALUATION_FAILED',
      'COLLECTOR_INCOMPLETE:layout:DEADLINE_EXCEEDED',
    ]));
    expect(outcome.result.viewports.desktop.status).toBe('PARTIAL');
    expect(linksRead).toBe(true);
  });

  // DEF-376（設計書 `doc/design/2026-12-01-beaksight-def-376-tall-full-page-image-design.md` 1 章の 4）: 縦に長いページの全体の画像の途中の失敗と見放し。
  describe('DEF-376: the pieces of a full-page image', () => {
    const SHOTS: TestConfigOverrides = { ...NO_STRESS, audit: { ...PLAIN.audit, screenshots: true } };
    const withRoot = async (work: (root: string) => Promise<void>): Promise<void> => {
      const root = await mkdtemp(join(tmpdir(), 'beaksight-pieces-'));
      try {
        await work(root);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    };
    /** 1 枚目と 2 枚目のファイルを書き、撮り終えた Evidence を返す（Desktop の全体の画像だけ）。 */
    const writeTwoPieces = async (paths: ScreenshotCapturePaths): Promise<readonly ScreenshotEvidence[]> => {
      const shots = [1, 2].map((part): ScreenshotEvidence => ({
        pageId: paths.pageId, viewport: paths.viewport, relativePath: fullPagePartRelativePath(paths.fullPageCapture.relativeArtifactPath, part), captureType: 'FULL_PAGE',
        scrollPosition: { scrollX: 0, scrollY: 0 }, piece: { index: part - 1, count: 3, y: (part - 1) * 16_384, height: 16_384, documentHeight: 40_000 },
      }));
      for (const part of [1, 2]) {
        const path = fullPagePartRelativePath(paths.fullPageCapture.outputPath.replaceAll('\\', '/'), part);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, 'x');
      }
      return shots;
    };
    const filesOf = async (root: string): Promise<readonly string[]> => (await readdir(root, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1).replaceAll('\\', '/')).sort();

    it('keeps the pieces taken before a failure, and says once that the stage is not whole', async () => {
      await withRoot(async (root) => {
        const { outcome } = await run({
          view: (name) => ({
            captureScreenshots: async (paths, options) => {
              if (name !== 'desktop' || options?.parts !== 'FULL_PAGE') return [];
              throw new ScreenshotPiecesFailedError(await writeTwoPieces(paths), new Error('the third piece failed'));
            },
          }),
        }, SHOTS, () => ({ screenshotRootDirectory: root }));
        const pieces = outcome.result.evidence.flatMap((record) => (record.type === 'screenshot' && record.payload.piece !== undefined ? [record.payload.relativePath] : []));
        expect(pieces).toEqual(['pages/PAGE-000001/desktop/full-page.png', 'pages/PAGE-000001/desktop/part-2/full-page.png']);
        expect(await filesOf(root)).toEqual(pieces);
        expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toEqual(['COLLECTOR_INCOMPLETE:screenshot:EVALUATION_FAILED']);
        expect(outcome.result.viewports.desktop.status).toBe('PARTIAL');
      });
    });

    it.each(['returned', 'failed', 'ended'] as const)('leaves no file without a record when the stage was given up and the capture %s later', async (late) => {
      await withRoot(async (root) => {
        let finish: () => void = () => undefined;
        const givenUp = new Promise<void>((resolve) => { finish = resolve; });
        let done: Promise<unknown> = Promise.resolve();
        const { outcome } = await run({
          view: (name, emit) => ({
            captureScreenshots: (paths, options) => {
              if (name !== 'desktop' || options?.parts !== 'FULL_PAGE') return Promise.resolve([]);
              const capture = (async () => {
                const shots = await writeTwoPieces(paths);
                emit.crash();
                await givenUp;
                if (late === 'failed') throw new ScreenshotPiecesFailedError(shots, new Error('closed'));
                if (late === 'ended') throw new ScreenshotWatchEndedError('STAGE_UNRESPONSIVE', shots);
                return shots;
              })();
              done = capture.catch(() => undefined);
              return capture;
            },
          }),
        }, SHOTS, () => ({ screenshotRootDirectory: root }));
        finish();
        await done;
        await vi.waitFor(async () => expect(await filesOf(root)).toEqual([]));
        expect(outcome.result.evidence.some((record) => record.type === 'screenshot' && record.payload.piece !== undefined)).toBe(false);
        expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toEqual(['COLLECTOR_INCOMPLETE:screenshot:PAGE_CRASHED']);
      });
    });
  });

  it('does not run the stages that the settings disable', async () => {
    const called: string[] = [];
    await run({
      view: () => ({
        collectAccessibilityEvidence: async () => { called.push('accessibility'); return {} as never; },
        collectPerformance: async () => { called.push('performance'); return {} as never; },
        captureScreenshots: async () => { called.push('screenshot'); return []; },
        discoverInteractionCandidates: async () => { called.push('interaction'); return { candidates: [], completeness: 'COMPLETE', domWorkUsed: 0 }; },
      }),
    }, NO_STRESS);
    expect(called).toEqual([]);
  });

  it('marks the viewport FAILED with <stage>:PAGE_CRASHED and runs no later stage after a crash', async () => {
    let linksRead = false;
    const { outcome } = await run({
      view: (_name, emit) => ({
        collectDomEvidence: async () => { emit.crash(); return new Promise<never>(() => undefined); },
        discoverLinks: async () => { linksRead = true; return { links: [] } as never; },
      }),
    }, NO_STRESS);
    expect(outcome.result.viewports.desktop.status).toBe('FAILED');
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toContain('COLLECTOR_INCOMPLETE:dom:PAGE_CRASHED');
    expect(linksRead).toBe(false);
  });

  it('marks the viewport PARTIAL with RULE_EVALUATION_FAILED when the rules throw', async () => {
    const { outcome } = await run({}, NO_STRESS, () => ({ createRuleEngine: () => ({ evaluate: () => { throw new Error('rule failed'); } }) }));
    expect(outcome.result.viewports.desktop).toMatchObject({ status: 'PARTIAL', incompleteReasons: [{ code: 'RULE_EVALUATION_FAILED' }] });
  });

  it('records a failure to close the Passive Context, and a Context that is not created before the deadline', async () => {
    const closed = await run({ closeFailure: (profile) => (profile === 'desktop' ? new Error('close failed') : null) }, NO_STRESS);
    expect(codesOf(closed.outcome.result.viewports.desktop.incompleteReasons)).toEqual(['UNHANDLED_FAILURE:passive-context-close:close failed']);
    const late = await run({ open: () => 'DEADLINE_EXCEEDED' }, NO_STRESS);
    expect(late.outcome.result.viewports.desktop).toMatchObject({ status: 'FAILED', incompleteReasons: [{ code: 'DEADLINE_EXCEEDED', detail: 'passive-context' }] });
  });

  it('keeps the Ledger of a Context that failed to be built, and writes the whole cause in the detail', async () => {
    const violating = new SafetyLedger();
    violating.recordInvariantViolation({ code: 'TEST_CONSTRUCTION_VIOLATION', message: 'injected' });
    const cause = `long-cause-${'x'.repeat(2_049)}`;
    const { outcome } = await run({
      open: (profile) => (profile === 'desktop' ? 'FAILED' : 'OPENED'),
      openFailure: () => ({ error: new ContextConstructionError({} as never, violating, new Error(cause)), ledger: violating }),
    }, NO_STRESS);
    const [reason] = outcome.result.viewports.desktop.incompleteReasons;
    expect(reason?.code).toBe('UNHANDLED_FAILURE');
    expect(reason?.detail?.startsWith('passive-context:')).toBe(true);
    expect(reason?.detail).toContain(cause);
    expect(outcome.safety.invariantViolationCount).toBe(1);
    expect(outcome.result.evidence.filter((record) => record.type === 'safety' && record.viewport === 'desktop')).toHaveLength(1);
    expect(outcome.result.viewports.mobile.status).toBe('AUDITED');
  });

  it.each([
    ['a close deadline', new PassiveContextCloseDeadlineError(), 'stress-layout:CLOSE_DEADLINE_EXCEEDED'],
    ['a close deadline inside nested AggregateErrors', new AggregateError(
      [new Error('work failed'), new AggregateError([new Error('page close failed'), new PassiveContextCloseDeadlineError()])], 'both failed',
    ), 'stress-layout:CLOSE_DEADLINE_EXCEEDED'],
    ['other failures', new AggregateError([new Error('work failed'), new Error('close failed')], 'both failed'), 'stress-layout:EVALUATION_FAILED'],
    ['an open deadline', new PassiveSessionOpenDeadlineError('context'), 'stress-layout:EVALUATION_FAILED'],
  ])('records the stress sweep that throws %s as %s', async (_label, error, detail) => {
    const { outcome } = await run({ stressLayoutError: () => error }, PLAIN);
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons).filter((code) => code.includes('stress-layout:')))
      .toEqual([`COLLECTOR_INCOMPLETE:${detail}`]);
  });

  it('passes the collectors the stage watch and no page deadline', async () => {
    const received: unknown[] = [];
    await run({
      view: () => ({ collectAccessibilityEvidence: async (options) => { received.push(options?.watch?.progress !== undefined); return { status: 'COMPLETE', violations: [] } as never; } }),
    }, { ...NO_STRESS, audit: { ...PLAIN.audit, accessibility: true } });
    expect(received.length).toBeGreaterThan(0);
    expect(received.every((hasProgress) => hasProgress === true)).toBe(true);
  });

  it('keeps the Ledger of a Context whose page is not created before the deadline in the safety Evidence', async () => {
    const { outcome } = await run({ open: () => 'PAGE_DEADLINE_EXCEEDED' }, NO_STRESS);
    expect(outcome.result.evidence.filter((record) => record.type === 'safety').map((record) => record.viewport)).toEqual(['desktop', 'mobile']);
  });
});

describe('the notification frames and the end of the session (wiring of the Page Auditor)', () => {
  it('does not scroll or measure a viewport whose close press tried to move the page, and marks it PARTIAL', async () => {
    const called: string[] = [];
    const { outcome } = await run({
      view: () => ({
        dismissNotificationFrames: async () => ({
          readStatus: 'READ', frames: [{ digest: 'frame', dismissed: true, hidden: false }], pressCount: 1, navigated: true, truncated: false,
        }) as never,
        controlledScroll: async () => { called.push('scroll'); return {} as never; },
        collectDomEvidence: async () => { called.push('dom'); return {} as never; },
      }),
    }, NO_STRESS);
    expect(called).toEqual([]);
    expect(outcome.result.viewports.desktop).toMatchObject({ status: 'PARTIAL', incompleteReasons: [{ code: 'NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED' }] });
  });

  it('drops the measured Evidence and the stress sweep of a viewport whose press period had a stopped move', async () => {
    const { fake, outcome } = await run({ view: (name) => (name === 'desktop' ? { pressNavigations: () => 1 } : {}) }, PLAIN);
    expect(fake.events.some((event) => event.startsWith('open:stress-'))).toBe(false);
    expect(outcome.result.evidence.filter((record) => record.viewport === 'desktop').map((record) => record.type)).not.toContain('dom');
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toContain('NOTIFICATION_DISMISSAL_NAVIGATION_BLOCKED');
  });

  // SWR: 大きさを変えて回す page では、幅ごとに押す期間の移動の数の差を控えて、その幅だけを捨てる。
  it('keeps no result of a stress width whose press period had a stopped move, counted per width on the resized page', async () => {
    let moves = 0;
    const { outcome } = await run({
      afterStressResize: (width) => { moves += width === 768 ? 1 : 0; },
      view: (name) => (name === 'stress-1024' ? { pressNavigations: () => moves } : {}),
    }, PLAIN);
    expect(stressWidthsOf(outcome)).toEqual([1024, 320]);
    expect(focusWidthsOf(outcome)).toEqual([1024, 320]);
  });

  it('marks the viewport FAILED with AUTH_SESSION_LOST when the page lands on the login path, and skips Mobile', async () => {
    const { outcome } = await run({ view: () => ({ url: () => 'https://site.test/login' }) }, NO_STRESS, () => ({ sessionLostPathPrefix: '/login' }));
    expect(outcome.result.viewports.desktop).toMatchObject({ status: 'FAILED', incompleteReasons: [{ code: 'AUTH_SESSION_LOST' }] });
    expect(outcome.result.viewports.mobile).toMatchObject({ status: 'SKIPPED', incompleteReasons: [{ code: 'AUTH_SESSION_LOST' }] });
    expect(outcome.authSessionLostDetail).toBe('desktop:passive');
  });
});

describe('the interaction candidates', () => {
  const pacedCandidates = (events: readonly string[]): number => events.filter((event, index) => event === 'pacer' && events[index + 1]?.startsWith('interaction:')).length;

  it('audits up to maxInteractionsPerPage candidates, without pacing waits for the rest', async () => {
    const { fake, outcome } = await run({ candidates: (name) => (name === 'desktop' ? ['a', 'b', 'c'] : []) }, { ...INTERACTIONS, crawl: { maxInteractionsPerPage: 1 } });
    expect(fake.events.filter((event) => event.startsWith('interaction:'))).toEqual(['interaction:a']);
    expect(pacedCandidates(fake.events)).toBe(1);
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toContain('COLLECTOR_INCOMPLETE:interaction:limit:remaining=2');
  });

  it('stops before the next candidate after a violation, with the remaining count', async () => {
    const { fake, outcome } = await run(
      { candidates: (name) => (name === 'desktop' ? ['a', 'b', 'c'] : []) },
      INTERACTIONS,
      (current) => ({ safetyViolationRecorded: () => current.events.includes('interaction:a') }),
    );
    expect(fake.events.filter((event) => event.startsWith('interaction:'))).toEqual(['interaction:a']);
    expect(codesOf(outcome.result.viewports.desktop.incompleteReasons)).toContain('COLLECTOR_INCOMPLETE:interaction:SAFETY_VIOLATION_ABORT:remaining=2');
  });

  it('records the cleanup failure with its snapshot and the construction failure with the Ledger of its Context', async () => {
    const violating = new SafetyLedger();
    const cleanup = await run({
      candidates: (name) => (name === 'desktop' ? ['a', 'b'] : []),
      interaction: () => ({ kind: 'CLEANUP_FAILED', safety: violating.snapshot(), abandoned: { isClosed: () => true, retryClose: async () => undefined } }),
    }, INTERACTIONS);
    expect(codesOf(cleanup.outcome.result.viewports.desktop.incompleteReasons)).toContain('COLLECTOR_INCOMPLETE:interaction:cleanup:remaining=1');
    expect(cleanup.fake.events.filter((event) => event.startsWith('interaction:'))).toEqual(['interaction:a']);
    const construction = await run({
      candidates: (name) => (name === 'desktop' ? ['a'] : []),
      interaction: () => ({
        kind: 'CONSTRUCTION_FAILED',
        error: new ContextConstructionError({} as never, violating, new Error('guard failed')),
        closeFailures: [{ step: 'context', error: new Error('close failed') }],
        safety: violating.snapshot(),
      }),
    }, INTERACTIONS);
    expect(codesOf(construction.outcome.result.viewports.desktop.incompleteReasons)).toEqual(expect.arrayContaining([
      'UNHANDLED_FAILURE:interaction-context-close:close failed',
      'COLLECTOR_INCOMPLETE:interaction:EVALUATION_FAILED',
    ]));
    expect(construction.outcome.result.evidence.filter((record) => record.type === 'safety')).toHaveLength(3);
  });

  it('presses on Mobile only the candidates that Desktop did not have', async () => {
    const { fake } = await run({ candidates: (name) => (name === 'desktop' ? ['a'] : ['a', 'm']) }, INTERACTIONS);
    expect(fake.events.filter((event) => event.startsWith('interaction:'))).toEqual(['interaction:a', 'interaction:m']);
  });

  // DEF-314: Passive の記録で押さないと決まる候補（見えない・送信のボタン・削除の操作と、候補の ID に入る属性で決まる理由）は、読み込み直さず
  // （隔離の Context も pacer の許可もなく）に決める。読み込み直した後に変わりうる理由（無効・AI の操作）と、普通のボタンは今までどおり読み込み直す。
  it('decides the rejections fixed by the Passive record without a load, and loads the others', async () => {
    const candidate = candidateOf;
    const zeroBox = { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 };
    const hidden = candidate('a', { visible: false, boundingBox: zeroBox });
    const submit = candidate('b', { type: 'submit' });
    const destructive = candidate('c', { destructiveAction: true });
    const plain = candidate('d', {});
    const mobileHidden = candidate('e', { visible: false, boundingBox: zeroBox });
    const reset = candidate('f', { type: 'reset' });
    const formAssociated = candidate('1', { formAssociated: true });
    const download = candidate('2', { tagName: 'a', href: 'https://site.test/file', hrefKind: 'SAME_ORIGIN_HTTP', download: true, type: null });
    const external = candidate('3', { tagName: 'a', href: 'https://other.test/', hrefKind: 'EXTERNAL_ORIGIN_HTTP', type: null });
    const navigation = candidate('4', { tagName: 'a', href: 'https://site.test/next', hrefKind: 'SAME_ORIGIN_HTTP', type: null });
    const disabled = candidate('5', { disabled: true });
    const ai = candidate('6', { aiAction: true });
    const decided = [hidden, submit, destructive, reset, formAssociated, download, external, navigation];
    const loaded = [disabled, ai, plain];
    const baseline = await run({}, INTERACTIONS);
    const { fake, outcome } = await run({ candidates: (name) => (name === 'desktop' ? [...decided, ...loaded] : [mobileHidden]) }, INTERACTIONS);
    expect(fake.events.filter((event) => event.startsWith('interaction:'))).toEqual(loaded.map(({ candidateId }) => `interaction:${candidateId}`));
    expect(fake.events.filter((event) => event === 'pacer')).toHaveLength(baseline.fake.events.filter((event) => event === 'pacer').length + loaded.length);
    const interactions = outcome.result.evidence.flatMap((record) => (record.type === 'interaction' ? [record.payload] : []));
    expect(interactions.map(({ candidateId, status, reason, evidence }) => [candidateId, status, reason, evidence?.after ?? null])).toEqual([
      [hidden.candidateId, 'REJECTED_UNSAFE', 'NOT_VISIBLE', null],
      [submit.candidateId, 'REJECTED_UNSAFE', 'SUBMISSION_CONTROL', null],
      [destructive.candidateId, 'REJECTED_UNSAFE', 'DESTRUCTIVE_ACTION_SKIPPED', null],
      [reset.candidateId, 'REJECTED_UNSAFE', 'RESET_CONTROL', null],
      [formAssociated.candidateId, 'REJECTED_UNSAFE', 'FORM_ASSOCIATED', null],
      [download.candidateId, 'REJECTED_UNSAFE', 'DOWNLOAD', null],
      [external.candidateId, 'REJECTED_UNSAFE', 'EXTERNAL_ACTION', null],
      [navigation.candidateId, 'REJECTED_UNSAFE', 'NAVIGATION_HREF', null],
      ...loaded.map(({ candidateId }) => [candidateId, 'VERIFIED', 'OBSERVABLE_STATE_CHANGED', null]),
      [mobileHidden.candidateId, 'REJECTED_UNSAFE', 'NOT_VISIBLE', null],
    ]);
    const safety = outcome.result.evidence.flatMap((record) => (record.type === 'safety' ? [record.payload] : []));
    expect(safety.flatMap(({ excludedInteractionCandidates }) => excludedInteractionCandidates.map(({ reason }) => reason)))
      .toEqual(['SUBMISSION_CONTROL', 'DESTRUCTIVE_ACTION_SKIPPED', 'RESET_CONTROL', 'FORM_ASSOCIATED', 'NAVIGATION_HREF']);
    expect(safety.flatMap(({ blockedExternalActions }) => blockedExternalActions.map(({ reason }) => reason))).toEqual(['DOWNLOAD', 'EXTERNAL_ACTION']);
  });
});

// DEF-317（設計書 `doc/design/2026-11-26-beaksight-def-317-interaction-once-per-run-design.md`）: 同じ Run・同じビューポートで前の画面が確かめ、結果の決まった
// 候補は、読み込み直さず（pacer の許可も取らず）、最初の画面の Evidence を参照する印つきで記録する。Safety の記録は残さない（指摘を二重に作らない）。
describe('DEF-317: a candidate an earlier page of the Run decided is not loaded again', () => {
  const pageOf = (order: number): { readonly url: NormalizedHttpUrlEvidence; readonly pageId: PageId } => ({
    url: `https://site.test/p${String(order)}` as NormalizedHttpUrlEvidence, pageId: `PAGE-00000${String(order + 1)}` as PageId,
  });
  const notVerifiable = (candidateId: string, reason: string, kind: string) => ({
    kind: 'AUDITED', result: { ...verifiedInteraction(candidateId), status: 'NOT_VERIFIABLE', reason, notVerifiableKind: kind },
  }) as never;
  /** `b` は確かめを終えられない（一時的な理由）、`c` は変化なしで決まる、ほかは VERIFIED。 */
  const RESULTS: FakeAuditScript['interaction'] = ({ candidate }) => (candidate.candidateId === 'b'
    ? notVerifiable('b', 'CLICK_TIMED_OUT', 'CHECK_NOT_COMPLETED')
    : candidate.candidateId === 'c' ? notVerifiable('c', 'NO_OBSERVABLE_CHANGE', 'OBSERVED_NO_CHANGE') : { kind: 'AUDITED', result: verifiedInteraction(candidate.candidateId) });
  const auditPage = async (
    memory: RunAuditMemory, order: number, script: FakeAuditScript = {}, config: TestConfigOverrides = INTERACTIONS, overrides: Partial<PageAuditorDependencies> = {},
  ) => {
    const { url, pageId } = pageOf(order);
    const work: PageWorkId = Object.freeze({ pageId, order, pass: 1, revisit: null });
    const fake = createFakeAuditLoadPorts({ candidates: (name) => (name === 'desktop' ? ['a', 'b', 'c'] : []), interaction: RESULTS, ...script });
    const outcome = await new PageAuditor(fakeAuditorDependencies(fake, { auditMemory: memory.claimsFor(() => work), ...overrides }, config)).audit(url, pageId);
    return { fake, outcome };
  };
  const interactionsOf = (outcome: Outcome) => outcome.result.evidence.flatMap((record) => (record.type === 'interaction' ? [record] : []));
  const interactionSafetyOf = (outcome: Outcome) => outcome.result.evidence.filter((record) => record.type === 'safety' && record.payload.load.kind === 'INTERACTION');
  const loadedOf = (fake: FakeAuditLoad): readonly string[] => fake.events.filter((event) => event.startsWith('interaction:'));

  it('reuses the decided results of the earlier page without a load or a permit, and loads again the one not completed', async () => {
    const memory = new RunAuditMemory();
    const first = await auditPage(memory, 0);
    memory.confirm({ pageId: pageOf(0).pageId, order: 0, pass: 1, revisit: null });
    const second = await auditPage(memory, 1);
    expect(loadedOf(first.fake)).toEqual(['interaction:a', 'interaction:b', 'interaction:c']);
    expect(loadedOf(second.fake)).toEqual(['interaction:b']);
    expect(second.fake.events.filter((event) => event === 'pacer')).toHaveLength(first.fake.events.filter((event) => event === 'pacer').length - 2);
    const firstIds = new Map(interactionsOf(first.outcome).map((record) => [record.payload.candidateId, record.evidenceId]));
    expect(interactionsOf(second.outcome).map(({ payload }) => [payload.candidateId, payload.status, payload.reusedFrom ?? null])).toEqual([
      ['a', 'VERIFIED', { pageId: pageOf(0).pageId, evidenceId: firstIds.get('a') }],
      ['b', 'NOT_VERIFIABLE', null],
      ['c', 'NOT_VERIFIABLE', { pageId: pageOf(0).pageId, evidenceId: firstIds.get('c') }],
    ]);
    // 使い回した候補の Safety の記録は残さない（Rule が同じ事実で 2 回指摘を作らない）。
    expect(interactionSafetyOf(first.outcome)).toHaveLength(3);
    expect(interactionSafetyOf(second.outcome)).toHaveLength(1);
  });

  // DEF-327（設計書 `doc/design/2026-11-30-beaksight-perf-09-pacing-bound-lanes-design.md` 2.2）: 前の作業が確かめている最中の候補 `a` は、ほかの候補の後に回し、
  // 前の作業の結果を待つ。決まった結果なら使い回し、決まらなければ（と、Run の時間の上限で待ちを終えたら）自分で確かめる。記録の順は候補の順のまま。
  // 先に取った前の作業は待たない。1 ページの上限は、候補の順で数える。
  it.each([
    { name: 'decided', aOfEarly: 'VERIFIED', loads: ['b', 'c'], reused: true, reasons: [] },
    { name: 'not decided', aOfEarly: 'CLICK_TIMED_OUT', loads: ['b', 'c', 'a'], reused: false, reasons: [] },
    { name: 'not decided, with a limit of two', aOfEarly: 'CLICK_TIMED_OUT', limit: 2, loads: ['b', 'a'], reused: false, reasons: ['COLLECTOR_INCOMPLETE:interaction:limit:remaining=1'] },
    { name: 'still checked at the run time limit', aOfEarly: 'VERIFIED', runTimeLimit: true, loads: ['b', 'c', 'a'], reused: false, reasons: ['COLLECTOR_INCOMPLETE:focus-check:MAX_RUNTIME_REACHED'] },
  ] as readonly {
    readonly name: string; readonly aOfEarly: string; readonly loads: readonly string[]; readonly reused: boolean; readonly reasons: readonly string[];
    readonly limit?: number; readonly runTimeLimit?: boolean;
  }[])('leaves a candidate an earlier work is checking to the end: $name', async ({ aOfEarly, loads, reused, reasons, limit, runTimeLimit }) => {
    const memory = new RunAuditMemory();
    let open = (): void => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    let checking = (): void => undefined;
    const earlyChecking = new Promise<void>((resolve) => {
      checking = resolve;
    });
    const lateLoads: string[] = [];
    // 前の画面にあるのは `a` だけ（`b`・`c` は後の画面だけのボタン）。
    const early = auditPage(memory, 0, {
      candidates: (name) => (name === 'desktop' ? ['a'] : []),
      interaction: async (input) => {
        if (input.candidate.candidateId !== 'a') return RESULTS(input);
        checking();
        await opened;
        return aOfEarly === 'VERIFIED' ? RESULTS(input) : notVerifiable('a', aOfEarly, 'CHECK_NOT_COMPLETED');
      },
    });
    await earlyChecking;
    const lastBeforeWait = limit === 2 ? 'b' : 'c';
    // Run の時間の上限の場面は、偽の時計で、待ち始めた事象の後にだけ時刻を進める（端末の速さで、待つ前に上限が来ない）。
    let waiting = (): void => undefined;
    const lateWaiting = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const claims = memory.claimsFor(() => ({ pageId: pageOf(1).pageId, order: 1, pass: 1, revisit: null }));
    if (runTimeLimit === true) vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const lateAudit = auditPage(memory, 1, {
      interaction: async (input) => {
        lateLoads.push(input.candidate.candidateId);
        // 後に回した候補だけが残った後に、前の作業の確かめを終える。
        if (input.candidate.candidateId === lastBeforeWait && runTimeLimit !== true) setTimeout(open, 0);
        return input.candidate.candidateId === 'a' ? notVerifiable('a', 'CLICK_TIMED_OUT', 'CHECK_NOT_COMPLETED') : RESULTS(input);
      },
    }, limit === undefined ? INTERACTIONS : { ...INTERACTIONS, crawl: { maxInteractionsPerPage: limit } }, runTimeLimit !== true ? {} : {
      runDeadlineAtMs: Date.now() + 1,
      auditMemory: {
        ...claims,
        earlierInteractionChecksSettled: (key) => {
          waiting();
          return claims.earlierInteractionChecksSettled(key);
        },
      },
    });
    if (runTimeLimit === true) {
      try {
        await lateWaiting;
        let ended = false;
        void lateAudit.finally(() => {
          ended = true;
        });
        while (!ended) await vi.advanceTimersByTimeAsync(1);
      } finally {
        vi.useRealTimers();
      }
    }
    const late = await lateAudit;
    open();
    const first = await early;
    expect(lateLoads).toEqual(loads);
    const expected = limit === 2 ? ['a', 'b'] : ['a', 'b', 'c'];
    const records = interactionsOf(late.outcome);
    expect(records.map(({ payload }) => payload.candidateId)).toEqual(expected);
    expect(records.map(({ payload }) => payload.reusedFrom?.evidenceId ?? null)).toEqual(
      expected.map((id) => (reused && id === 'a' ? interactionsOf(first.outcome).find(({ payload }) => payload.candidateId === 'a')?.evidenceId : null)),
    );
    expect(interactionSafetyOf(late.outcome).flatMap((record) => (record.type === 'safety' && record.payload.load.kind === 'INTERACTION' ? [record.payload.load.candidateIndex] : [])))
      .toEqual(expected.map((_, index) => index).slice(reused ? 1 : 0));
    expect(codesOf(late.outcome.result.viewports.desktop.incompleteReasons)).toEqual(reasons);
    expect(loadedOf(first.fake)).toEqual(['interaction:a']);
  });

  // I-1（同じ設計書 4 章）: 候補を見つけた時点で、これから確かめる候補すべてに印を置くので、同時に始めた画面でも、共通のボタンは 1 回ずつしか読み込まない。
  it.each([2, 4])('loads each shared button once when %i lanes start together', async (lanes) => {
    const memory = new RunAuditMemory();
    const ids = Array.from({ length: 12 }, (_, index) => `s${String(index)}`);
    const pages = await Promise.all(Array.from({ length: lanes }, (_, order) => auditPage(memory, order, {
      candidates: (name) => (name === 'desktop' ? ids : []),
      interaction: async ({ candidate }) => {
        await wait(1);
        return { kind: 'AUDITED', result: verifiedInteraction(candidate.candidateId) };
      },
    })));
    expect(pages.flatMap(({ fake }) => loadedOf(fake))).toEqual(ids.map((id) => `interaction:${id}`));
    expect(pages.map(({ outcome }) => interactionsOf(outcome).map(({ payload }) => payload.candidateId))).toEqual(pages.map(() => ids));
  });

  // I-3: Run に残らない Evidence の記録は使い回さない（不調で捨てた同じ画面の確かめ直しと、範囲の外へ移って Evidence を捨てた画面の後）。残る試行が自分で確かめる。
  it.each(['dropped', 'moved outside the audit scope'])('checks again when the earlier record does not stay in the Run: %s', async (name) => {
    const memory = new RunAuditMemory();
    const moves = name !== 'dropped';
    let checked = false;
    const first = await auditPage(memory, 0, {
      candidates: (view) => (view === 'desktop' ? ['a'] : []),
      interaction: ({ candidate }) => {
        checked = true;
        return { kind: 'AUDITED', result: verifiedInteraction(candidate.candidateId) };
      },
      view: () => ({ watchAuditScope: () => ({ outsideUrl: () => (moves && checked ? 'https://other.test/' : null), dispose: () => undefined }) }),
    });
    const kept = new Set(first.outcome.result.evidence.map(({ evidenceId }) => evidenceId));
    const firstWork: PageWorkId = { pageId: pageOf(0).pageId, order: 0, pass: 1, revisit: null };
    memory.confirm(firstWork, (evidenceId) => kept.has(evidenceId));
    if (!moves) memory.forgetInteractions(firstWork);
    const second = await auditPage(memory, 1, { candidates: (view) => (view === 'desktop' ? ['a'] : []) });
    expect(loadedOf(second.fake)).toEqual(['interaction:a']);
    expect(interactionsOf(second.outcome).map(({ payload }) => payload.reusedFrom)).toEqual([undefined]);
    expect(interactionSafetyOf(second.outcome)).toHaveLength(1);
  });

  // M-1: 待つ間に、自分の画面で違反・crash・範囲の外への移動があれば、前の作業を待たずに終える。
  it.each(['violation', 'crash', 'outside'])('ends the wait on its own %s', async (event) => {
    const memory = new RunAuditMemory();
    const earlier: PageWorkId = { pageId: pageOf(0).pageId, order: 0, pass: 1, revisit: null };
    let left = false;
    let crash = (): void => undefined;
    const key = interactionReuseKeyOf('desktop', { candidateId: 'a' }, []);
    memory.startInteractionCheck(key, earlier);
    let violated = false;
    const late = auditPage(memory, 1, {
      candidates: (view) => (view === 'desktop' ? ['a'] : []),
      view: (_name, page) => {
        crash = page.crash;
        return {
          collectDomEvidence: async () => dom(1, FAKE_PAGE.pageId, 'desktop', '本文').payload,
          watchAuditScope: () => ({ outsideUrl: () => (left ? 'https://other.test/' : null), dispose: () => undefined }),
          discoverLinks: async () => { setTimeout(happen, 5); return { links: [] } as never; },
        };
      },
    }, INTERACTIONS, { safetyViolationRecorded: () => violated });
    const happen = (): void => {
      if (event === 'violation') violated = true;
      else if (event === 'crash') crash();
      else left = true;
    };
    expect(loadedOf((await late).fake)).toEqual([]);
  });

  // DEF-324: 読み込みで別の URL へ移った画面（302 の先など）の移った先の辺は、Passive の読み込みの最終の URL から 1 本作る（Interaction の記録に依らない）。
  // そのため、移った画面でも前の画面の記録を使い回し、候補が全部 Passive の記録で決まる画面でも移った先を落とさない。
  const LANDED = 'https://site.test/landed';
  /** 移った先へ読み込む見本（辺を作る `auditPageOutcomeOf` の構造の鍵が読む DOM の記録を持たせる）。 */
  const landing: FakeAuditScript = { landedUrl: () => LANDED, view: () => ({ collectDomEvidence: async () => dom(1, FAKE_PAGE.pageId, 'desktop', '本文').payload }) };
  it('reuses the decided results on a page whose load moved it to another URL, and keeps the edge to where it moved', async () => {
    const memory = new RunAuditMemory();
    await auditPage(memory, 0);
    memory.confirm({ pageId: pageOf(0).pageId, order: 0, pass: 1, revisit: null });
    const moved = await auditPage(memory, 1, landing);
    expect(loadedOf(moved.fake)).toEqual(['interaction:b']);
    expect(auditPageOutcomeOf(moved.outcome.result).edges).toEqual([{ kind: 'SPA_ROUTE', url: LANDED }]);
  });

  it('keeps the edge to where the load moved even when every candidate is decided by the Passive record', async () => {
    const submit = candidateOf('7', { type: 'submit' });
    const moved = await auditPage(new RunAuditMemory(), 0, { ...landing, candidates: (name) => (name === 'desktop' ? [submit] : []) });
    expect(loadedOf(moved.fake)).toEqual([]);
    expect(auditPageOutcomeOf(moved.outcome.result).edges).toEqual([{ kind: 'SPA_ROUTE', url: LANDED }]);
  });

  // DEF-331（設計書 `doc/design/2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` 2.1）: 開いた状態の中の候補は、この画面の主の画面で確かめた
  // 候補で、状態の事実が同じなら確かめない。
  interface OpenedPage {
    /** 主の画面の候補。 */
    readonly main: readonly InteractionCandidate[];
    /** 押した並び（候補の名前を `>` で結ぶ）から、開いた状態の候補。 */
    readonly opens: Readonly<Record<string, readonly InteractionCandidate[]>>;
    readonly interaction?: (trail: string) => void;
    readonly overrides?: Partial<PageAuditorDependencies>;
    readonly limit?: number;
  }
  const named = (name: string, overrides: Partial<InteractionCandidate> = {}): InteractionCandidate => candidateOf('0', { candidateId: name, accessibleName: name, ...overrides });
  /** 開いた状態の page の口（候補の違いだけが構造の違いになる）。 */
  const openedViewOf = (candidates: readonly InteractionCandidate[]): AuditView => createFakeAuditLoadPorts({
    candidates: () => candidates,
    view: () => ({ collectDomEvidence: async () => dom(1, FAKE_PAGE.pageId, 'desktop', '本文').payload }),
  }).tabKit.viewOf(fakeTabPageOf({ width: 1280, height: 800 }, 'PRIMARY'), { ledger: new SafetyLedger(), documentLedgers: () => [], navigationPermitSource: {} });
  /** 読み込んで確かめた候補（押した並び `a>b` の形）と、その画面の結果。 */
  const auditOpened = async (memory: RunAuditMemory, order: number, { main, opens, interaction, overrides, limit }: OpenedPage, results: FakeAuditScript['interaction'] = RESULTS) => {
    const pressed: string[] = [];
    const { outcome } = await auditPage(memory, order, {
      candidates: (name) => (name === 'desktop' ? main : []),
      interaction: async (input) => {
        const trail = [...(input.pressTrail ?? []).map(({ candidateId }) => candidateId), input.candidate.candidateId].join('>');
        pressed.push(trail);
        interaction?.(trail);
        if (opens[trail] !== undefined) await input.afterVerified?.(openedViewOf(opens[trail]), { loadedControls: new Set(), after: null });
        return results(input);
      },
    }, limit === undefined ? INTERACTIONS : { ...INTERACTIONS, crawl: { maxInteractionsPerPage: limit } }, overrides);
    return { pressed, outcome };
  };
  const X_EXPANDED = named('x', { ariaExpanded: 'true', ariaControls: 'p', controlledVisible: true, controlledHidden: false });

  it.each([
    { name: 'checked by this page itself', opens: { a: [named('x')] }, pressed: ['a', 'x'] },
    // I-3（設計書の変更履歴）: 結果の決まっていない確かめは、開いた先で押す（前の期待は、結果を問わずに省いていた）。
    { name: 'checked by this page itself without a decided result', main: [named('a'), named('b')], opens: { a: [named('b')] }, pressed: ['a', 'b', 'a>b'] },
    { name: 'covered on the main screen', main: [named('a'), named('covered')], opens: { a: [named('covered')] }, pressed: ['a', 'covered', 'a>covered'] },
    { name: 'reused as VERIFIED, in the first opened state', reused: named('x'), opens: { a: [named('x')] }, pressed: ['a', 'a>x'] },
    { name: 'reused as VERIFIED, in the second opened state', reused: named('x'), opens: { a: [named('y')], 'a>y': [named('x')] }, pressed: ['a', 'a>y'] },
    { name: 'reused, not VERIFIED', main: [named('a'), named('c')], reused: named('c'), opens: { a: [named('c')] }, pressed: ['a'] },
    { name: 'in another state', opens: { a: [X_EXPANDED] }, pressed: ['a', 'x', 'a>x'] },
    { name: 'in the press trail', opens: { a: [named('a')] }, pressed: ['a', 'x', 'a>a'] },
    { name: 'not on the main screen', opens: { a: [named('z')] }, pressed: ['a', 'x', 'a>z'] },
  ] as readonly {
    readonly name: string; readonly opens: OpenedPage['opens']; readonly pressed: readonly string[]; readonly main?: readonly InteractionCandidate[];
    readonly reused?: InteractionCandidate;
  }[])('DEF-331: does not press again in the opened state a candidate the main screen checked: $name', async ({ main, opens, reused, pressed }) => {
    const memory = new RunAuditMemory();
    if (reused !== undefined) {
      await auditOpened(memory, 0, { main: [reused], opens: {} });
      memory.confirm({ pageId: pageOf(0).pageId, order: 0, pass: 1, revisit: null });
    }
    const page = await auditOpened(memory, 1, { main: main ?? [named('a'), named('x')], opens }, (input) => (input.candidate.candidateId === 'covered'
      ? notVerifiable('covered', 'TARGET_COVERED_BY_OTHER', 'CHECK_NOT_COMPLETED')
      : RESULTS(input)));
    expect(page.pressed).toEqual(pressed);
  });

  it('DEF-331: takes no press reservation, no check mark and no place of the page limit for a candidate left out, and counts it', async () => {
    const memory = new RunAuditMemory();
    const accepted: string[] = [];
    const rows: unknown[] = [];
    const laterMayCheck: boolean[] = [];
    const later: PageWorkId = { pageId: pageOf(2).pageId, order: 2, pass: 1, revisit: null };
    const page = await auditOpened(memory, 1, {
      main: [named('a'), named('x')],
      opens: { a: [named('x'), named('z')] },
      limit: 3,
      interaction: (trail) => {
        if (trail === 'a>z') laterMayCheck.push(memory.startInteractionCheck(interactionReuseKeyOf('desktop', { candidateId: 'x' }, [{ candidateId: 'a', ordinal: 0 }]), later));
      },
      overrides: {
        acceptOpenedPress: ({ candidateId }) => accepted.push(candidateId) > 0,
        debugTiming: {
          enabled: true, flush: async () => undefined, measure: async (_point, _scope, work) => work(), record: (build) => { rows.push(build()); },
        },
      },
    });
    expect(page.pressed).toEqual(['a', 'x', 'a>z']);
    expect(accepted).toEqual(['z']);
    expect(laterMayCheck).toEqual([true]);
    expect(codesOf(page.outcome.result.viewports.desktop.incompleteReasons)).toEqual([]);
    expect(rows.filter((row) => (row as { readonly point: string }).point === 'AUDIT_NESTED_LEFT_OUT'))
      .toEqual([1, 0].map((candidates) => expect.objectContaining({ pageId: pageOf(1).pageId, counts: { candidates } })));
    expect(interactionsOf(page.outcome).map(({ payload }) => payload.candidateId)).toEqual(['a', 'x', 'z']);
  });

  // M-3: 押下の確かめが例外・後始末の失敗・開いた状態の記録なしで終わったとき、その確かめで受け付けた構造の鍵を外す（後の画面が受け付けられる）。記録が残れば外さない。
  it.each([
    { name: 'an exception', end: (): never => { throw new Error('the check failed'); }, releases: true },
    { name: 'a failed cleanup', end: () => ({ kind: 'CLEANUP_FAILED', safety: new SafetyLedger().snapshot(), abandoned: { isClosed: () => true, retryClose: async () => undefined } }) as never, releases: true },
    { name: 'a record', end: () => ({ kind: 'AUDITED', result: verifiedInteraction('a') }) as never, releases: false },
  ])('M-3: gives up the structure accepted by a check that ended with $name', async ({ end, releases }) => {
    const accepted: string[] = [];
    const released: string[] = [];
    await auditOpened(new RunAuditMemory(), 0, {
      main: [named('a')],
      opens: { a: [named('y')] },
      overrides: { acceptOpenedStructure: (key) => accepted.push(key) > 0, releaseOpenedStructure: (key) => { released.push(key); }, acceptOpenedPress: () => false },
    }, end);
    expect(accepted).toHaveLength(1);
    expect(released).toEqual(releases ? accepted : []);
  });

  // 設計書 2.1 の「並列」: 後の画面は共通の `x` を使い回す（論理の順）ので、開いた先の `x` は P=1 でも 2 つを同時に始めても同じだけ押す。
  it('DEF-331: presses the same candidates in the opened states one page after another and at the same time', async () => {
    const pages = [0, 1].map((order): OpenedPage => ({
      main: [named(`a${String(order)}`), named('x')],
      opens: { [`a${String(order)}`]: [named('x'), named('y')], [`a${String(order)}>y`]: [named('x')] },
    }));
    const pressedOf = async (start: (memory: RunAuditMemory) => Promise<readonly { readonly pressed: readonly string[] }[]>) =>
      (await start(new RunAuditMemory())).map(({ pressed }) => [...pressed].sort());
    const serial = await pressedOf(async (memory) => {
      const first = await auditOpened(memory, 0, pages[0] as OpenedPage);
      memory.confirm({ pageId: pageOf(0).pageId, order: 0, pass: 1, revisit: null });
      return [first, await auditOpened(memory, 1, pages[1] as OpenedPage)];
    });
    expect(serial).toEqual([['a0', 'a0>y', 'x'], ['a1', 'a1>x', 'a1>y']]);
    expect(await pressedOf((memory) => Promise.all(pages.map((page, order) => auditOpened(memory, order, page, async (input) => {
      await wait(1);
      return RESULTS(input);
    }))))).toEqual(serial);
  });

  it('loads again a candidate whose earlier page was released for the redo', async () => {
    const memory = new RunAuditMemory();
    await auditPage(memory, 0);
    memory.release({ pageId: pageOf(0).pageId, order: 0, pass: 1, revisit: null });
    const second = await auditPage(memory, 1);
    expect(loadedOf(second.fake)).toEqual(['interaction:a', 'interaction:b', 'interaction:c']);
  });
});

// DUP（ユーザーの判断 2026-11-18）: 同じ作りの 2 つ目以降は軽い点検（幅の走査・Interaction・性能・フォーカスの確かめ・Mobile の axe を省く）、中身も同じなら
// Desktop の layout と links の後の段をしない。決めた深さと鍵は、Run Coordinator の口に知らせる。
describe('DUP: the depth of the audit of a page of a known template', () => {
  const AXE_AND_INTERACTIONS: TestConfigOverrides = { audit: { screenshots: false, accessibility: true, performance: false, interactions: true } };
  const REFERENCE = 'PAGE-000009' as PageId;
  /**
   * Rule の見本: 渡された記録の種類ごとに 1 件の指摘を作る（`dom` は WARN、`network` は ERROR、`safety` は SAFETY。SAME のページでは、安全・通信・console の
   * 記録だけを渡す）。
   */
  const ruleFindings = (): NonNullable<PageAuditorDependencies['createRuleEngine']> => () => ({
    evaluate: ({ evidence }) => ({
      findings: [
        ...(evidence.some(({ type }) => type === 'dom') ? [{ severity: 'WARN', evidenceRefs: [] }] : []),
        ...(evidence.some(({ type }) => type === 'network') ? [{ severity: 'ERROR', evidenceRefs: [] }] : []),
        ...(evidence.some(({ type }) => type === 'safety') ? [{ severity: 'SAFETY', evidenceRefs: [] }] : []),
      ] as never,
      failures: [],
      nextFindingSequence: 1,
    }),
  });
  const runWithSameness = async (sameAs: PageId | null, layout: LayoutEvidence | null) => {
    const called: string[] = [];
    const decisions: PageSamenessDecision[] = [];
    const sameness: PageSamenessPort = {
      referenceOf: () => REFERENCE, sameContentAs: () => sameAs, familyReferenceOf: () => null, decided: (decision) => decisions.push(decision),
    };
    const { fake, outcome } = await run({
      candidates: (name) => (name === 'desktop' ? ['a'] : ['a', 'm']),
      view: (name) => ({
        collectDomEvidence: async () => dom(1, FAKE_PAGE.pageId, 'desktop', '本文').payload,
        collectLayoutEvidence: async () => (layout === null ? { status: 'PARTIAL', reason: 'DEADLINE_EXCEEDED', layout: null } : { status: 'COMPLETE', layout }),
        collectAccessibilityEvidence: async () => { called.push(`axe:${name}`); return { status: 'COMPLETE', violations: [] } as never; },
        collectFocusChecks: async () => { called.push(`focus:${name}`); return { items: [] } as never; },
        discoverLinks: async () => { called.push(`links:${name}`); return { links: [] } as never; },
      }),
    }, AXE_AND_INTERACTIONS, () => ({ pageSameness: sameness, createRuleEngine: ruleFindings() }));
    return { events: fake.events, called, decisions, result: outcome.result };
  };

  it('audits lightly: no stress width, no interaction, no focus check and no Mobile axe, and records the first page of the template', async () => {
    const { events, called, decisions, result } = await runWithSameness(null, null);
    expect(events.filter((event) => event.startsWith('open:') || event.startsWith('interaction:'))).toEqual(['open:desktop', 'open:mobile']);
    expect([...new Set(called)]).toEqual(['axe:desktop', 'links:desktop', 'links:mobile']);
    expect(decisions).toEqual([expect.objectContaining({ pageId: FAKE_PAGE.pageId, depth: 'LIGHT', sameAs: REFERENCE, contentDigest: null })]);
    expect(result.sameness).toEqual({ depth: 'LIGHT', sameAs: REFERENCE });
  });

  it('stops after the Desktop layout and the links of a page whose content is the same, without Mobile, findings or a partial status', async () => {
    const same = 'PAGE-000008' as PageId;
    const { events, called, decisions, result } = await runWithSameness(same, EMPTY_STRESS_LAYOUT);
    expect(events.filter((event) => event.startsWith('open:') || event.startsWith('interaction:'))).toEqual(['open:desktop']);
    expect(called).toEqual(['links:desktop']);
    expect(decisions).toEqual([expect.objectContaining({ depth: 'SAME', sameAs: same })]);
    expect(result.sameness).toEqual({ depth: 'SAME', sameAs: same });
    expect(result.status).toBe('AUDITED');
    expect(result.incompleteReasons).toEqual([]);
    expect(result.viewports.mobile.status).toBe('SKIPPED');
    expect(codesOf(result.viewports.mobile.incompleteReasons)).toEqual([`SAME_CONTENT_AS_EARLIER_PAGE:${same}`]);
    expect(result.findings.map(({ severity }) => severity)).toEqual(['ERROR', 'SAFETY']);
  });
});
