// PERF-06 の D1（設計書 `doc/design/2026-11-26-beaksight-perf-06-discovery-parallel-design.md` 6 章）: 2 つの操作のさがしの成果物を、ID・時刻・順を除いて意味で
// 比べる部品（`tests/helpers/run-meaning.ts` の操作のさがし版）。
// - URL は成果物の伏せた形のまま比べる（伏せる前の URL は成果物にない）。待ち行列の状態の ID は、状態の中身（種類・URL・frame・開いた枠・観察した構造の鍵）に
//   置き換える。
// - 比べる物: 状態の集合と親子の辺、読まなかった理由ごとの集合（除外 `EXCLUDED` を含む）、閉じた連鎖、候補（digest・分類・押した結果と理由・型の digest）、
//   押した組の鍵、`searchTriggers`（きっかけと読み取りの口の形）、`pagesDiscoveredSplit`、凍結の後に通した読み取りの数、`blockedRequests`。
// - 共通の枠の押下の持ち主（`SHARED_LAYOUT_PRESSED` の候補と、同じ形の押した候補）は、並列で受け持つ画面が変わりうるので、画面を外した集合で比べる。
//   共通の枠の押した識別（checkpoint の `sharedLayoutDigests`）も集合で比べる。
import type { DiscoveryCandidate } from '../../src/discovery/candidate-contracts.js';
import type { CoverageQueueSnapshot, CoverageStateRecord } from '../../src/discovery/coverage-queue.js';
import type { DiscoveryDocument } from '../../src/discovery/discovery-result.js';
import { SHARED_LAYOUT_PRESSED_PROBE_REASON } from '../../src/discovery/submission-probe-contracts.js';

/** 比べる操作のさがし（成果物 `discovery.json` と、最後の checkpoint の待ち行列と共通の枠の押した識別）。 */
export interface DiscoveryMeaningRun {
  readonly document: Pick<DiscoveryDocument, 'pages' | 'pagesDiscoveredSplit'>;
  readonly checkpoint: {
    readonly coverage: CoverageQueueSnapshot;
    readonly sharedLayoutDigests?: readonly string[];
  };
}

/** 1 つの読んだ画面の意味。 */
export interface DiscoveryPageMeaning {
  readonly url: string;
  readonly candidates: readonly string[];
  readonly searchTriggers: readonly string[];
  readonly frozenReadRequests: string;
  readonly blockedRequests: number;
}

/** 操作のさがしの意味。 */
export interface DiscoveryMeaning {
  readonly states: readonly string[];
  readonly edges: readonly string[];
  readonly unread: readonly string[];
  readonly closedChains: readonly string[];
  readonly pressed: readonly string[];
  readonly pages: readonly DiscoveryPageMeaning[];
  readonly sharedLayoutCandidates: readonly string[];
  readonly sharedLayoutDigests: readonly string[];
  readonly pagesDiscoveredSplit: string;
}

const sorted = (values: readonly string[]): readonly string[] => [...values].sort();

/** 状態の中身（ID を使わない見分け）。 */
const stateKeyOf = (state: CoverageStateRecord): string =>
  `${state.kind} ${state.url} ${state.frame ?? '-'} ${state.openedRegion ?? '-'} ${state.observedStructureKey ?? '-'}`;

/** 画面によらない、候補の形の鍵（共通の枠の候補を画面をまたいで見分ける。識別の digest は画面の path を含むので使わない）。 */
const layoutShapeOf = (candidate: DiscoveryCandidate): string =>
  JSON.stringify([candidate.kind, candidate.formMethod, sorted(candidate.submitterWords), candidate.ruleDigest]);

/** 候補の意味（digest・分類・押した結果と理由・型の digest）。 */
const candidateMeaningOf = (candidate: DiscoveryCandidate, withIdentity: boolean): string => {
  const probe = candidate.submissionProbe;
  return [
    withIdentity ? candidate.identityDigest : layoutShapeOf(candidate),
    candidate.ruleDigest,
    candidate.classification,
    candidate.reasonCode,
    probe === undefined ? '-' : `${probe.result} ${probe.reason ?? '-'} ${probe.shapeDigest ?? '-'}`,
  ].join(' ');
};

/** ID・時刻・順を除いた操作のさがしの意味（比べられる値。`JSON` にできる）。 */
export function discoveryMeaningOf(run: DiscoveryMeaningRun): DiscoveryMeaning {
  const { coverage } = run.checkpoint;
  const keyOfId = new Map(coverage.states.map((state) => [state.stateId, stateKeyOf(state)]));
  const keyOf = (stateId: string): string => keyOfId.get(stateId) ?? '(unknown)';
  const readPages = run.document.pages.flatMap((page) => (page.state === 'READ' ? [page] : []));
  const layoutShapes = new Set(readPages.flatMap(({ record }) => record.candidates
    .filter((candidate) => candidate.submissionProbe?.reason === SHARED_LAYOUT_PRESSED_PROBE_REASON).map(layoutShapeOf)));
  const isLayoutCandidate = (candidate: DiscoveryCandidate): boolean => layoutShapes.has(layoutShapeOf(candidate));
  return {
    states: sorted(coverage.states.map((state) => `${stateKeyOf(state)} ${state.status}`)),
    edges: sorted(coverage.states.flatMap((state) => (state.parentStateId === null ? [] : [`${keyOf(state.parentStateId)} -> ${stateKeyOf(state)}`]))),
    unread: sorted(run.document.pages.flatMap((page) => (page.state === 'NOT_READ' ? [`${page.reason} ${page.url}`] : []))),
    closedChains: sorted(coverage.closedChains.map(({ stateId, kind, reason, droppedEdgeCount }) => `${keyOf(stateId)} ${kind} ${reason} ${String(droppedEdgeCount)}`)),
    pressed: sorted(coverage.pressed.map(({ structureKey, candidateIdentityDigest, ordinal }) => `${structureKey} ${candidateIdentityDigest} ${String(ordinal)}`)),
    pages: [...readPages].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0)).map((page) => ({
      url: page.url,
      candidates: sorted(page.record.candidates.filter((candidate) => !isLayoutCandidate(candidate)).map((candidate) => candidateMeaningOf(candidate, true))),
      searchTriggers: sorted((page.record.searchTriggers ?? []).map((trigger) => JSON.stringify(trigger))),
      frozenReadRequests: JSON.stringify(page.frozenReadRequests ?? null),
      blockedRequests: page.blockedRequests,
    })),
    sharedLayoutCandidates: sorted(readPages.flatMap(({ record }) => record.candidates.filter(isLayoutCandidate)
      .map((candidate) => candidateMeaningOf(candidate, false)))),
    sharedLayoutDigests: sorted(run.checkpoint.sharedLayoutDigests ?? []),
    pagesDiscoveredSplit: JSON.stringify(run.document.pagesDiscoveredSplit ?? null),
  };
}

/**
 * 2 つの意味の違いの一覧（同じなら空）。画面は URL で突き合わせ、片方にしかない画面・項目ごとの違いを 1 行ずつ返す（行の形: `<場所>: <左> != <右>`。
 * `runMeaningDifferences` と同じ形）。
 */
export function discoveryMeaningDifferences(left: DiscoveryMeaning, right: DiscoveryMeaning): readonly string[] {
  const differences: string[] = [];
  const show = (value: unknown): string => JSON.stringify(value);
  const compare = (where: string, a: unknown, b: unknown): void => {
    if (show(a) !== show(b)) {
      differences.push(`${where}: ${show(a)} != ${show(b)}`);
    }
  };
  for (const key of ['states', 'edges', 'unread', 'closedChains', 'pressed'] as const) {
    compare(key, left[key], right[key]);
  }
  const rightPages = new Map(right.pages.map((page) => [page.url, page]));
  const leftUrls = new Set(left.pages.map(({ url }) => url));
  for (const page of left.pages) {
    const other = rightPages.get(page.url);
    if (other === undefined) {
      differences.push(`page ${page.url}: only in the left run`);
      continue;
    }
    for (const key of Object.keys(page) as (keyof DiscoveryPageMeaning)[]) {
      compare(`page ${page.url} ${key}`, page[key], other[key]);
    }
  }
  for (const page of right.pages.filter(({ url }) => !leftUrls.has(url))) {
    differences.push(`page ${page.url}: only in the right run`);
  }
  for (const key of ['sharedLayoutCandidates', 'sharedLayoutDigests', 'pagesDiscoveredSplit'] as const) {
    compare(key, left[key], right[key]);
  }
  return differences;
}
