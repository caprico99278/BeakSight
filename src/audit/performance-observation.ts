/**
 * AUD-6c（整理の文書 `doc/design/2026-11-09-beaksight-audit-precision-triage.md` の AUD-6c）: 性能の値の境界と、遅い記録の時間の内訳の唯一の決め方（純粋な関数）。
 * - Web Vitals の「poor」の境界（`POOR_WEB_VITAL_THRESHOLDS`）は、ここに置く（性能の Rule と表示用モデルが同じ値を使う。Rule のファイルは表示用モデルから
 *   import できないため。ARCH07）。値は Task 12・13 の設計書 5.2 のまま。
 * - 遅い記録（設計者の判断 2026-11-10）: LCP・FCP・TTFB のどれかが、今の poor の境界を超えた記録。
 * - 時間の内訳（設計者の判断 2026-11-10。Resource Timing だけで決める。要求は増やさない）:
 *   - データの要求が始まるまでの待ち: 最初のデータの要求（資源の分類が `fetch-xhr`）の開始の時刻（文書の読み込みの始まりから）。
 *   - 通信そのものの時間: その要求の開始から、応答の終わりまで。
 * - R12-U5: 区間ごとの時間（Navigation Timing の区間と、web-vitals の TTFB・FCP・LCP の内訳）。記録に写した値だけで決め、取れなかった区間は
 *   `NOT_OBSERVED` で出す（0 にしない）。
 */
import type {
  NavigationTimingEvidence,
  PerformanceEvidenceFacts,
  ResourceTimingEvidence,
  WebVitalsEvidence,
} from '../core/evidence-types.js';

/**
 * Web Vitals の「poor」の境界（Task 12・13 の設計書 5.2）。値がこの境界を超えると、その指標の Rule が WARN を作る。
 * web-vitals の `rating` は保存していないので、しきい値に照らした評価は、ここの値だけで行う。
 * CLS は単位のない値、それ以外はミリ秒。
 */
export const POOR_WEB_VITAL_THRESHOLDS = Object.freeze({
  LCP: 4000,
  FCP: 3000,
  CLS: 0.25,
  TTFB: 1800,
  INP: 500,
} as const satisfies Readonly<Record<keyof WebVitalsEvidence, number>>);

/** 遅い記録とみなす指標（読み込みの速さの指標。この順）。 */
const SLOW_LOAD_METRICS = Object.freeze(['LCP', 'FCP', 'TTFB'] as const satisfies readonly (keyof WebVitalsEvidence)[]);
export type SlowLoadMetric = (typeof SLOW_LOAD_METRICS)[number];

/** データの要求とみなす資源の分類。 */
const DATA_RESOURCE_CATEGORY = 'fetch-xhr';

/**
 * EV-1（設計書 `2026-11-16-beaksight-finding-evidence-design.md` 3.1）: 判定に使う Web Vitals（唯一の決め方）。LCP は、scroll の段の前に読んだ値
 * （`lcpBeforeScroll`）があれば、その値に替える（スクロールで後から描かれた塊を数えない）。性能の Rule と表示用モデルの遅い記録が使う。
 * REV-SD2 の M-4: 前の値が観測できていない（`OBSERVED` でない）ときは替えない（後の値を未観測で消さない）。
 */
export const judgedWebVitalsOf = (payload: Pick<PerformanceEvidenceFacts, 'webVitals' | 'lcpBeforeScroll'>): WebVitalsEvidence | null =>
  (payload.webVitals === null || payload.lcpBeforeScroll?.status !== 'OBSERVED' ? payload.webVitals : { ...payload.webVitals, LCP: payload.lcpBeforeScroll });

/** 観測した値が、poor の境界を超えた読み込みの速さの指標（`SLOW_LOAD_METRICS` の順）。 */
export const slowLoadMetricsOf = (webVitals: WebVitalsEvidence | null): readonly SlowLoadMetric[] =>
  webVitals === null
    ? []
    : SLOW_LOAD_METRICS.filter((metric) => {
      const vital = webVitals[metric];
      return vital.status === 'OBSERVED' && Number.isFinite(vital.value) && vital.value > POOR_WEB_VITAL_THRESHOLDS[metric];
    });

/** R12-U5: 区間を取れたか（`NOT_OBSERVED` は、ブラウザが報告しなかった・前の版の記録にない区間。0 ms や速いという意味ではない）。 */
export type PerformancePhaseStatus = 'OBSERVED' | 'NOT_OBSERVED';

/** R12-U5: 区間の出どころ（Navigation Timing か、web-vitals の指標の内訳）。 */
export type PerformancePhaseSource = 'NAVIGATION' | 'TTFB' | 'FCP' | 'LCP';

/** R12-U5: 時間の内訳の 1 つの区間。 */
export type PerformancePhase = Readonly<{
  readonly source: PerformancePhaseSource;
  readonly name: string;
}> & (
  Readonly<{ readonly status: 'OBSERVED'; readonly durationMs: number }>
  | Readonly<{ readonly status: 'NOT_OBSERVED'; readonly durationMs: null }>
);

/**
 * R12-U5: 最初のデータの要求の状態。`NONE` は資源を観測でき、データの要求がなかったこと。`NOT_OBSERVED` は資源を観測できなかった（データの要求の有無が
 * 分からない）こと。
 */
export type FirstDataRequestStatus = 'OBSERVED' | 'NONE' | 'NOT_OBSERVED';

/** 遅い記録の時間の内訳。 */
export interface PerformanceBreakdown {
  /** 最初のデータの要求が始まるまでの待ち（ms。文書の読み込みの始まりから）。データの要求がない・取れていなければ `null`（`firstDataRequestStatus` で分ける）。 */
  readonly waitUntilFirstDataRequestMs: number | null;
  /** 最初のデータの要求と、その通信の時間（ms。開始から応答の終わりまで）。データの要求がない・取れていなければ `null`。 */
  readonly firstDataRequest: { readonly url: string; readonly communicationMs: number } | null;
  /** R12-U5: 最初のデータの要求の状態（`null` の意味を分ける）。 */
  readonly firstDataRequestStatus: FirstDataRequestStatus;
  /** R12-U5: 区間ごとの時間（`PERFORMANCE_PHASES` の順。取れなかった区間も `NOT_OBSERVED` で並べる）。 */
  readonly phases: readonly PerformancePhase[];
}

type NavigationTimestamp = Exclude<
  keyof NavigationTimingEvidence,
  'url' | 'navigationType' | 'serverTiming' | 'transferSize' | 'encodedBodySize' | 'decodedBodySize' | 'duration'
>;

/** R12-U5: Navigation Timing の区間（始まりと終わりの時刻の欄）。 */
const NAVIGATION_PHASES = Object.freeze([
  { name: 'redirect', start: 'redirectStart', end: 'redirectEnd' },
  { name: 'dns', start: 'domainLookupStart', end: 'domainLookupEnd' },
  { name: 'connect', start: 'connectStart', end: 'connectEnd' },
  { name: 'waiting', start: 'requestStart', end: 'responseStart' },
  { name: 'download', start: 'responseStart', end: 'responseEnd' },
] as const satisfies readonly { readonly name: string; readonly start: NavigationTimestamp; readonly end: NavigationTimestamp }[]);

/** R12-U5: web-vitals の指標の内訳の区間（attribution の欄の名前）。 */
const WEB_VITAL_PHASES = Object.freeze({
  TTFB: ['waitingDuration', 'cacheDuration', 'dnsDuration', 'connectionDuration', 'requestDuration'],
  FCP: ['timeToFirstByte', 'firstByteToFCP'],
  LCP: ['timeToFirstByte', 'resourceLoadDelay', 'resourceLoadDuration', 'elementRenderDelay'],
} as const);

const observedPhase = (source: PerformancePhaseSource, name: string, durationMs: number): PerformancePhase =>
  ({ source, name, status: 'OBSERVED', durationMs });
const unobservedPhase = (source: PerformancePhaseSource, name: string): PerformancePhase =>
  ({ source, name, status: 'NOT_OBSERVED', durationMs: null });

/**
 * R12-U5: 区間ごとの時間（純粋な関数。記録に写した値だけで決め、測り直さない）。
 * - Navigation Timing: 始まりの時刻が 0 より大きく、終わりが始まりより前でない区間だけを取れたとする（0 はブラウザが報告しなかった区間。リダイレクトが
 *   なかったときと、別 Origin のリダイレクトで伏せられたときを区別できないので、どちらも `NOT_OBSERVED`）。
 * - web-vitals の内訳: 指標を観測し、内訳の欄があるときだけ取れたとする（LCP は判定に使う値 `judgedWebVitalsOf` の内訳）。
 */
export function performancePhasesOf(
  navigationTiming: NavigationTimingEvidence | null,
  webVitals: WebVitalsEvidence | null,
): readonly PerformancePhase[] {
  const phases: PerformancePhase[] = NAVIGATION_PHASES.map(({ name, start, end }) => {
    const startMs = navigationTiming?.[start];
    const endMs = navigationTiming?.[end];
    return typeof startMs === 'number' && typeof endMs === 'number' && startMs > 0 && endMs >= startMs
      ? observedPhase('NAVIGATION', name, endMs - startMs)
      : unobservedPhase('NAVIGATION', name);
  });
  for (const metric of ['TTFB', 'FCP', 'LCP'] as const) {
    const vital = webVitals?.[metric];
    const attribution: Readonly<Record<string, unknown>> | null = vital?.status === 'OBSERVED' ? vital.attribution : null;
    for (const name of WEB_VITAL_PHASES[metric]) {
      const value = attribution?.[name];
      phases.push(typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? observedPhase(metric, name, value)
        : unobservedPhase(metric, name));
    }
  }
  return phases;
}

/**
 * 記録から、時間の内訳を作る（最初のデータの要求は、開始の時刻がいちばん早いもの。同じなら記録の順）。R12-U5: 資源を観測できなかった記録
 * （`resourceCoverage` が `null`）でデータの要求が見つからないときは、`NONE` でなく `NOT_OBSERVED` にする。
 */
export function performanceBreakdownOf(
  payload: Pick<PerformanceEvidenceFacts, 'resources' | 'resourceCoverage' | 'navigationTiming' | 'webVitals' | 'lcpBeforeScroll'>,
): PerformanceBreakdown {
  const phases = performancePhasesOf(payload.navigationTiming, judgedWebVitalsOf(payload));
  let first: ResourceTimingEvidence | null = null;
  for (const resource of payload.resources) {
    // 資源の分類（Resource Timing の種類。指摘の category ではない）。
    const { category: resourceCategory } = resource;
    if (resourceCategory === DATA_RESOURCE_CATEGORY && (first === null || resource.startTime < first.startTime)) {
      first = resource;
    }
  }
  if (first === null) {
    return {
      waitUntilFirstDataRequestMs: null,
      firstDataRequest: null,
      firstDataRequestStatus: payload.resourceCoverage === null ? 'NOT_OBSERVED' : 'NONE',
      phases,
    };
  }
  return {
    waitUntilFirstDataRequestMs: first.startTime,
    firstDataRequest: { url: first.url, communicationMs: Math.max(0, first.responseEnd - first.startTime) },
    firstDataRequestStatus: 'OBSERVED',
    phases,
  };
}
