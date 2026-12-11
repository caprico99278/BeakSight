// AUD-6b（整理の文書 `doc/design/2026-11-09-beaksight-audit-precision-triage.md` の AUD-6b）: リンクごとの確かめの状態（`links.json`）。ブラウザを使わない。
// - 状態は 3 つ: 移って確認（行き先のページを読んだ）・静的な候補（外部・http 以外の scheme・受け入れない href）・未検証（内部で、行き先を読んでいない）。
// - 移って確認は、行き先のページの記録（状態の番号・最後の URL）と、行き先のページの main frame の移動の要求（リダイレクトの鎖）から作る。
// - 未検証は、今ある事実から理由を決め、次に要る手順をやさしい文で付ける。未検証の数は、リンク切れ・検証済みと別の欄にする。
// - 今ある事実だけで作る（新しく移らない）。表示用モデルが 1 回だけ作り、バンドルは写すだけ。
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { RUN_ARTIFACT_FILE_NAMES, pageArtifactRelativePath } from '../../src/core/artifact-layout.js';
import type { LinkEvidence, NetworkRequestEvidence, NetworkResponseEvidence } from '../../src/core/evidence-types.js';
import { createEvidenceId, createPageId } from '../../src/core/ids.js';
import { CHATGPT_BUNDLE_GUIDE_TEXT, LINK_CHECK_NEXT_STEP_TEXT, samplingSummaryText } from '../../src/presentation/messages.js';
import { createChatGptBundle } from '../../src/report/chatgpt-bundle.js';
import { LINK_ACCESS_STATES, LINK_CHECK_STATUSES, LINK_UNVERIFIED_REASONS, createLinkChecksCollector } from '../../src/report/link-checks.js';
import { buildReportViewModel } from '../../src/report/view-model.js';
import { evaluateCrossPageRules } from '../../src/audit/cross-page-rules.js';
import { RULE_CATALOG } from '../../src/audit/rule-catalog.js';
import { RuleEngine } from '../../src/audit/rule-engine.js';
import {
  FIXTURE_ORIGIN,
  PAGE_1,
  PAGE_2,
  PAGE_3,
  auditRun,
  fixtureUrl,
  metadata,
  page,
  record,
  runSummary,
  viewportResult,
} from '../helpers/audit-run-fixture.js';

const link = (rawHref: string, admission: LinkEvidence['admission'], normalized: LinkEvidence['normalized']): LinkEvidence => ({
  sourcePageId: PAGE_1, anchorText: rawHref, ariaLabel: null, title: null, rawHref, normalized, admission, truncated: false,
});
const internal = (path: string): LinkEvidence => {
  const url = fixtureUrl(path);
  return link(path, { kind: 'INTERNAL_NAVIGABLE', url }, { ok: true, url });
};

const TIMING = Object.freeze({
  startTime: 0, domainLookupStart: -1, domainLookupEnd: -1, connectStart: -1, secureConnectionStart: -1,
  connectEnd: -1, requestStart: -1, responseStart: -1, responseEnd: -1,
});
const navigationRequest = (requestId: string, path: string, chain: readonly string[], to: string | null): NetworkRequestEvidence => ({
  requestId, url: fixtureUrl(path), method: 'GET', resourceType: 'document', headers: { status: 'OBSERVED', values: {} }, timing: TIMING,
  redirectFromRequestId: chain.at(-1) ?? null, redirectToRequestId: to, redirectChainRequestIds: chain,
  isNavigationRequest: true, isMainFrame: true, truncated: false,
});
const navigationResponse = (requestId: string, path: string, status: number): NetworkResponseEvidence => ({
  requestId, url: fixtureUrl(path), status, statusText: '', headers: { status: 'OBSERVED', values: {} }, contentLengthHeader: null, timing: TIMING,
  transferSize: { status: 'NOT_OBSERVED' }, isNavigationRequest: true, isMainFrame: true, truncated: false,
});

const run = () => auditRun({
  run: runSummary({ crawlLimits: { maxPagesReached: true, maxDepthReached: false, maxRuntimeReached: false } }),
  pages: [
    page(PAGE_1, '/', 'AUDITED', [
      metadata(1, PAGE_1),
      record('link', 20, PAGE_1, 'desktop', {
        links: [
          internal('/second.html'),
          internal('/third.html'),
          internal('/not-read.html'),
          link('https://example.invalid/', { kind: 'EXTERNAL_RECORD_ONLY', url: 'https://example.invalid/' }, { ok: true, url: 'https://example.invalid/' as never }),
          link('tel:0120000000', { kind: 'SPECIAL_SCHEME_RECORD_ONLY', rawUrl: 'tel:0120000000', scheme: 'tel' }, { ok: false, rawUrl: 'tel:0120000000', reason: 'UNSUPPORTED_SCHEME' }),
          internal('/second.html'),
        ],
        omittedLinkCount: 0,
      }),
    ]),
    // 移って確認: リダイレクトの鎖（/second.html 301 → /moved.html 200）。
    page(PAGE_2, '/second.html', 'AUDITED', [
      record('network', 30, PAGE_2, 'desktop', {
        requests: [navigationRequest('REQ-1', '/second.html', [], 'REQ-2'), navigationRequest('REQ-2', '/moved.html', ['REQ-1'], null)],
        responses: [navigationResponse('REQ-1', '/second.html', 301), navigationResponse('REQ-2', '/moved.html', 200)],
        failures: [], omittedRequestCount: 0, omittedResponseCount: 0, omittedFailureCount: 0,
      }),
    ], [], {
      viewports: {
        desktop: viewportResult(fixtureUrl('/second.html'), 'AUDITED', { finalUrl: fixtureUrl('/moved.html') }),
        mobile: viewportResult(fixtureUrl('/second.html'), 'AUDITED', { finalUrl: fixtureUrl('/moved.html') }),
      },
    }),
    // リンク切れ（移って確認の 404）。
    page(PAGE_3, '/third.html', 'AUDITED', [], [], {
      viewports: {
        desktop: viewportResult(fixtureUrl('/third.html'), 'AUDITED', { httpStatus: 404 }),
        mobile: viewportResult(fixtureUrl('/third.html'), 'AUDITED', { httpStatus: 404 }),
      },
    }),
  ],
});

describe('AUD-6b: the check state of each link', () => {
  it('splits the links into navigated, static candidates and unverified, with the facts of each', () => {
    const { linkChecks } = buildReportViewModel(run());
    expect(linkChecks.counts).toEqual({ total: 5, navigated: 2, navigatedBroken: 1, staticCandidate: 2, unverified: 1, outsideReadScope: 0, representedBySample: 0 });
    const byHref = new Map(linkChecks.links.map((entry) => [entry.href, entry]));
    const linkEvidenceId = createEvidenceId('link', 20);
    expect(byHref.get('/second.html')).toEqual({
      sourcePageId: PAGE_1,
      href: '/second.html',
      // R12-U4: アンカーの文字と、同じ href の置き場所の全部（このページの 2 か所）。
      anchorText: '/second.html',
      occurrences: [
        { sourcePageId: PAGE_1, evidenceId: linkEvidenceId, anchorText: '/second.html' },
        { sourcePageId: PAGE_1, evidenceId: linkEvidenceId, anchorText: '/second.html' },
      ],
      resolvedUrl: fixtureUrl('/second.html'),
      admission: 'INTERNAL_NAVIGABLE',
      // Q49: 行き先の画面（ページの URL が行き先の URL に当たるページ）。
      targetPageId: PAGE_2,
      status: 'NAVIGATED',
      unverified: null,
      navigation: [
        {
          viewport: 'desktop', navigationOutcome: 'OK', httpStatus: 200, finalUrl: fixtureUrl('/moved.html'),
          redirectChain: [{ url: fixtureUrl('/second.html'), status: 301 }, { url: fixtureUrl('/moved.html'), status: 200 }],
        },
        { viewport: 'mobile', navigationOutcome: 'OK', httpStatus: 200, finalUrl: fixtureUrl('/moved.html'), redirectChain: [] },
      ],
      access: 'OPEN',
    });
    expect(byHref.get('/third.html')).toMatchObject({ targetPageId: PAGE_3, status: 'NAVIGATED', navigation: [{ httpStatus: 404 }, { httpStatus: 404 }] });
    expect(byHref.get('/not-read.html')).toMatchObject({
      targetPageId: null,
      status: 'UNVERIFIED',
      navigation: [],
      access: null,
      unverified: { reason: 'TARGET_NOT_AUDITED', crawlLimitsReached: ['maxPages'], nextStep: LINK_CHECK_NEXT_STEP_TEXT.TARGET_NOT_AUDITED },
    });
    expect(byHref.get('https://example.invalid/')).toMatchObject({ targetPageId: null, status: 'STATIC_CANDIDATE', admission: 'EXTERNAL_RECORD_ONLY', unverified: null });
    expect(byHref.get('tel:0120000000')).toMatchObject({ status: 'STATIC_CANDIDATE', resolvedUrl: null, admission: 'SPECIAL_SCHEME_RECORD_ONLY' });
  });

  // DEF-296: 巡回の候補から外した行き先（読む範囲の外・読まないパス・危険な語）は、別の理由にし、確かめていないリンクの数に入れない。
  it('gives the links to a target outside the read scope their own reason, out of the unverified count', () => {
    const { linkChecks } = buildReportViewModel(run(), { isOutsideReadScope: (url) => url === fixtureUrl('/not-read.html') });
    expect(linkChecks.links.find((entry) => entry.href === '/not-read.html')).toMatchObject({
      status: 'UNVERIFIED',
      unverified: { reason: 'OUTSIDE_READ_SCOPE', nextStep: LINK_CHECK_NEXT_STEP_TEXT.OUTSIDE_READ_SCOPE },
    });
    expect(linkChecks.counts).toMatchObject({ total: 5, unverified: 0, outsideReadScope: 1 });
  });

  // 似た画面を見本だけ読む（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.2）: 見本で代表した行き先は別の理由にし、確かめていないリンクの数に入れない。
  // 報告の要点に、読んでいない数を場所ごとに出す。
  it('gives the links to a page represented by a sample their own reason, and notes the pages not read by place', () => {
    const base = run();
    const sampled = { ...base, run: { ...base.run, pagesRepresentedBySample: [{ path: '/', urls: [fixtureUrl('/not-read.html')] }] } };
    const { linkChecks, summary } = buildReportViewModel(sampled);
    expect(linkChecks.links.find((entry) => entry.href === '/not-read.html')).toMatchObject({
      status: 'UNVERIFIED',
      unverified: { reason: 'REPRESENTED_BY_SAMPLE', nextStep: LINK_CHECK_NEXT_STEP_TEXT.REPRESENTED_BY_SAMPLE },
    });
    expect(linkChecks.counts).toMatchObject({ total: 5, unverified: 0, representedBySample: 1 });
    expect(summary.samplingNote).toBe(samplingSummaryText([{ path: '/', count: 1 }], String));
    expect(buildReportViewModel(base).summary.samplingNote).toBeNull();
  });

  // E-09: 集める部品を直に使う。行き先のページは、リンクの後に足しても照らす。止めた移動は権限の応答より先に、401 と 403 は権限がない、とする。
  it('reaches every listed state, reason and access from the facts, also for a target page added after the link', () => {
    const paths = ['/blocked.html', '/denied.html', '/open.html', '/skipped.html', '/outside.html', '/articles/b.html', '/missing.html'];
    const telLink = link('tel:0120000000', { kind: 'SPECIAL_SCHEME_RECORD_ONLY', rawUrl: 'tel:0120000000', scheme: 'tel' }, { ok: false, rawUrl: 'tel:0120000000', reason: 'UNSUPPORTED_SCHEME' });
    const collector = createLinkChecksCollector(runSummary({ pagesRepresentedBySample: [{ path: '/articles/', urls: [fixtureUrl('/articles/b.html')] }] }));
    collector.addPage(page(PAGE_1, '/', 'AUDITED', [record('link', 20, PAGE_1, 'desktop', { links: [...paths.map(internal), telLink], omittedLinkCount: 0 })]));
    const target = (number: number, path: string, desktop: Parameters<typeof viewportResult>[2], mobile: Parameters<typeof viewportResult>[2]) => page(
      createPageId(number), path, 'AUDITED', [], [],
      { viewports: { desktop: viewportResult(fixtureUrl(path), 'AUDITED', desktop), mobile: viewportResult(fixtureUrl(path), 'AUDITED', mobile) } },
    );
    collector.addPage(target(2, '/blocked.html', { navigationOutcome: 'BLOCKED_EXTERNAL_REDIRECT' }, { httpStatus: 403 }));
    collector.addPage(target(3, '/denied.html', {}, { httpStatus: 401 }));
    collector.addPage(target(4, '/open.html', {}, {}));
    collector.addPage(page(createPageId(5), '/skipped.html', 'SKIPPED'));
    const { counts, links } = collector.result((url) => url === fixtureUrl('/outside.html'));
    expect(links.map(({ href, status, access, unverified }) => [href, status, access, unverified?.reason ?? null])).toEqual([
      ['/blocked.html', 'NAVIGATED', 'BLOCKED', null],
      ['/denied.html', 'NAVIGATED', 'NO_PERMISSION', null],
      ['/open.html', 'NAVIGATED', 'OPEN', null],
      ['/skipped.html', 'UNVERIFIED', null, 'TARGET_NOT_NAVIGATED'],
      ['/outside.html', 'UNVERIFIED', null, 'OUTSIDE_READ_SCOPE'],
      ['/articles/b.html', 'UNVERIFIED', null, 'REPRESENTED_BY_SAMPLE'],
      ['/missing.html', 'UNVERIFIED', null, 'TARGET_NOT_AUDITED'],
      ['tel:0120000000', 'STATIC_CANDIDATE', null, null],
    ]);
    expect(new Set(links.map(({ status }) => status))).toEqual(new Set(LINK_CHECK_STATUSES));
    expect(new Set(links.flatMap(({ access }) => (access === null ? [] : [access])))).toEqual(new Set(LINK_ACCESS_STATES));
    expect(new Set(links.flatMap(({ unverified }) => (unverified === null ? [] : [unverified.reason])))).toEqual(new Set(LINK_UNVERIFIED_REASONS));
    expect(counts).toEqual({ total: 8, navigated: 3, navigatedBroken: 2, staticCandidate: 1, unverified: 2, outsideReadScope: 1, representedBySample: 1 });
  });

  it('writes links.json to the bundle as the copy of the report model, with the reading note', async () => {
    const result = run();
    const model = buildReportViewModel(result);
    const encoder = new TextEncoder();
    const files = new Map<string, Uint8Array>([[RUN_ARTIFACT_FILE_NAMES.run, encoder.encode(JSON.stringify(result.run))]]);
    for (const value of result.pages) {
      files.set(pageArtifactRelativePath(value.pageId, 'page'), encoder.encode(JSON.stringify(value)));
    }
    const entries = unzipSync(await createChatGptBundle(model, result, async (path) => files.get(path) ?? null));
    expect(JSON.parse(new TextDecoder().decode(entries['links.json']))).toEqual(JSON.parse(JSON.stringify(model.linkChecks)));
    expect(new TextDecoder().decode(entries['README.md'])).toContain(CHATGPT_BUNDLE_GUIDE_TEXT.linkChecksNote);
  });
});

// R12-U4: 404 の指摘から、リンク元・アンカーの文字・リダイレクトの列・最後の応答を持つ links.json の行へたどれる。サイトへの要求は増やさない（今ある記録だけ）。
describe('R12-U4: the findings of a broken link lead to the rows of links.json', () => {
  const anchored = (sourcePageId: typeof PAGE_1, anchorText: string): LinkEvidence => ({ ...internal('/gone.html'), sourcePageId, anchorText });
  const goneUrl = fixtureUrl('/gone.html');
  const pages = [
    page(PAGE_1, '/', 'AUDITED', [
      record('link', 40, PAGE_1, 'desktop', { links: [anchored(PAGE_1, 'お知らせ'), anchored(PAGE_1, '詳しく')], omittedLinkCount: 0 }),
    ]),
    page(PAGE_2, '/second.html', 'AUDITED', [
      record('link', 41, PAGE_2, 'desktop', { links: [anchored(PAGE_2, '一覧へ')], omittedLinkCount: 0 }),
    ]),
    page(PAGE_3, '/gone.html', 'AUDITED', [
      record('network', 42, PAGE_3, 'desktop', {
        requests: [navigationRequest('REQ-1', '/gone.html', [], null)],
        responses: [navigationResponse('REQ-1', '/gone.html', 404)],
        failures: [], omittedRequestCount: 0, omittedResponseCount: 0, omittedFailureCount: 0,
      }),
    ], [], {
      viewports: {
        desktop: viewportResult(goneUrl, 'AUDITED', { httpStatus: 404 }),
        mobile: viewportResult(goneUrl, 'AUDITED', { httpStatus: 404 }),
      },
    }),
  ];
  // 指摘は、本物の Rule（行き先のページの応答の HTTP_4XX と、ページをまたぐ BROKEN_INTERNAL_LINK）から作る。
  const httpRule = RULE_CATALOG.filter(({ ruleId }) => ruleId === 'HTTP_4XX');
  const target = pages[2]!;
  const pageFindings = new RuleEngine({ targetId: 'link-target', firstFindingSequence: 1, catalog: httpRule })
    .evaluate({ pageId: target.pageId, pageUrl: target.pageUrl, viewport: 'desktop', evidence: target.evidence });
  const crossFindings = evaluateCrossPageRules({
    targetId: 'link-target', firstFindingSequence: pageFindings.nextFindingSequence, allowedOrigins: [FIXTURE_ORIGIN], allowedQueryParameters: [], pages,
  }).findings.filter(({ ruleId }) => ruleId === 'BROKEN_INTERNAL_LINK');
  const result = auditRun({ pages, findings: [...pageFindings.findings, ...crossFindings] });

  it('keeps every placement with its anchor text, and points each finding at its rows, the two rules joined by the same key', async () => {
    const model = buildReportViewModel(result);
    const rows = model.linkChecks.links;
    expect(rows.map(({ sourcePageId, anchorText, occurrences }) => [sourcePageId, anchorText, occurrences.map((entry) => entry.anchorText)])).toEqual([
      [PAGE_1, 'お知らせ', ['お知らせ', '詳しく']],
      [PAGE_2, '一覧へ', ['一覧へ']],
    ]);
    expect(rows.every(({ status, targetPageId, navigation }) => status === 'NAVIGATED' && targetPageId === PAGE_3 && navigation[0]?.httpStatus === 404)).toBe(true);
    expect(rows[0]?.navigation[0]?.redirectChain).toEqual([{ url: goneUrl, status: 404 }]);

    const rowsOf = (ruleId: string) => model.findings.filter(({ finding }) => finding.ruleId === ruleId).map(({ finding, linkRows }) => [finding.pageId, linkRows]);
    expect(rowsOf('HTTP_4XX')).toEqual([[PAGE_3, [0, 1]]]);
    expect(rowsOf('BROKEN_INTERNAL_LINK')).toEqual(expect.arrayContaining([[PAGE_1, [0]], [PAGE_2, [1]]]));
    expect(rowsOf('BROKEN_INTERNAL_LINK')).toHaveLength(2);
    const linkTargets = model.findings.map(({ finding }) => JSON.stringify(finding.groupingKeys?.filter(({ name }) => name === 'linkTarget')));
    expect(new Set(linkTargets).size).toBe(1);

    // バンドルの指摘から、links.json の行へ JSON Pointer でたどれる。
    const files = new Map<string, Uint8Array>([[RUN_ARTIFACT_FILE_NAMES.run, new TextEncoder().encode(JSON.stringify(result.run))]]);
    const entries = unzipSync(await createChatGptBundle(model, result, async (path) => files.get(path) ?? null));
    const json = (name: string): any => JSON.parse(new TextDecoder().decode(entries[name]));
    const [notFound] = json(`pages/${PAGE_3}/findings.json`).main;
    expect(notFound.links).toEqual([{ path: 'links.json', pointer: '/links/0' }, { path: 'links.json', pointer: '/links/1' }]);
    const linksJson = json('links.json');
    expect(notFound.links.map(({ pointer }: { pointer: string }) => linksJson.links[Number(pointer.split('/')[2])].sourcePageId)).toEqual([PAGE_1, PAGE_2]);
  });

  it('still builds the rows and the findings of a finding without the link key (an earlier writer)', () => {
    const earlier = { ...result, findings: result.findings.map(({ groupingKeys: _keys, ...finding }) => ({ ...finding, schemaVersion: 'finding-schema/1.0' as const })) };
    const model = buildReportViewModel(earlier);
    expect(model.linkChecks.links).toHaveLength(2);
    expect(model.findings.every(({ linkRows }) => linkRows.length === 0)).toBe(true);
  });
});

// R12-U6: リンクのページの中の置き場所を links.json の置き場所に写し、リンク切れの指摘と候補群に置き場所を足す（指摘の数と群は変えない）。
describe('R12-U6: the places of the links in the page', () => {
  const placed = (sourcePageId: typeof PAGE_1, place: NonNullable<LinkEvidence['place']>): LinkEvidence => ({ ...internal('/gone.html'), sourcePageId, place });
  const goneUrl = fixtureUrl('/gone.html');
  const pages = [
    page(PAGE_1, '/', 'AUDITED', [record('link', 40, PAGE_1, 'desktop', { links: [placed(PAGE_1, 'HEADER'), placed(PAGE_1, 'MAIN')], omittedLinkCount: 0 })]),
    page(PAGE_2, '/second.html', 'AUDITED', [record('link', 41, PAGE_2, 'desktop', { links: [placed(PAGE_2, 'HEADER')], omittedLinkCount: 0 })]),
    page(PAGE_3, '/gone.html', 'AUDITED', [], [], {
      viewports: { desktop: viewportResult(goneUrl, 'AUDITED', { httpStatus: 404 }), mobile: viewportResult(goneUrl, 'AUDITED', { httpStatus: 404 }) },
    }),
  ];
  const findings = evaluateCrossPageRules({
    targetId: 'link-place', firstFindingSequence: 1, allowedOrigins: [FIXTURE_ORIGIN], allowedQueryParameters: [], pages,
  }).findings.filter(({ ruleId }) => ruleId === 'BROKEN_INTERNAL_LINK');

  it('copies the place of each placement, and keeps the places on the findings and their group', async () => {
    const model = buildReportViewModel(auditRun({ pages, findings }));
    expect(model.linkChecks.links.map(({ occurrences }) => occurrences.map(({ place }) => place))).toEqual([['HEADER', 'MAIN'], ['HEADER']]);
    const placesOf = (pageId: string) => model.findings.find(({ finding }) => finding.pageId === pageId)?.finding.groupingKeys
      ?.filter(({ name }) => name === 'pagePlace').map(({ value }) => value);
    expect(findings).toHaveLength(2);
    expect(placesOf(PAGE_1)).toEqual(['HEADER', 'MAIN']);
    expect(placesOf(PAGE_2)).toEqual(['HEADER']);
    // 群の分け方は変えない（この Rule は群の鍵がなく、指摘ごとの群）。群は、指摘の置き場所をまとめて持つ。
    expect(model.findingGroups.filter(({ ruleId }) => ruleId === 'BROKEN_INTERNAL_LINK').map(({ pagePlaces }) => pagePlaces))
      .toEqual(expect.arrayContaining([['HEADER', 'MAIN'], ['HEADER']]));
  });
});
