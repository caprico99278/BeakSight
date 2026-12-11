/**
 * PageAuditor の段の順（RB-10。再構築の設計書 2 章 1・3 章）。次の読み込み（ビューポート・幅の走査の幅・Interaction の候補）を始めない条件の順と、閉じる前に
 * 前の画面を見せたまま待つかを、ここだけで決める。ページには触れない。
 * - 違反の確かめ（`violationRecorded`）は、止めたことを記録する。時刻の読み（`runTimeLimitPassed`）とセッションの切れの確かめも、呼ぶ時点に意味がある。
 *   そのため関数で受け、決まった順に呼び、当たったら後のものを呼ばない（前の if の並びと同じ呼び方）。
 * - 始めない条件に当たった読み込みでは、読み込みの間隔の待ち（`beforeNavigation`）を呼ばない（DEF-209）。呼ぶ側は、この関数の答えを見てから待つ。
 */
import {
  VIEWPORT_PROFILES,
  type EvidenceType,
  type IncompleteReason,
  type IncompleteReasonCode,
  type PageAuditResult,
  type PageAuditStage,
  type PageId,
  type ViewportProfile,
} from '../core/contracts.js';
import { derivePageAuditStatus } from '../core/status.js';
import { isRunTimeLimitReason } from './resume-revisit.js';
import { AUTH_SESSION_LOST_SKIP_REASON } from './authenticated-run.js';
import { SITE_UNAVAILABLE_SKIP_REASON } from './site-availability.js';
import type { PageReferenceRecord } from './crawl-frontier.js';
import type { DialogFocusEvidence, FocusCheckEvidence, ScrollPosition } from '../core/evidence-types.js';

/** 違反を検出したため、始めなかったページとビューポートの理由（`detail` は `null`。C18f）。Run Coordinator も使う。 */
export const SAFETY_VIOLATION_ABORT_REASON: IncompleteReason = Object.freeze({ code: 'SAFETY_VIOLATION_ABORT' satisfies IncompleteReasonCode, detail: null });

/** L0: Run の時間の上限を過ぎたため、始めなかったビューポートの理由。 */
export const RUN_TIME_LIMIT_SKIP_REASON: IncompleteReason = Object.freeze({ code: 'MAX_RUNTIME_REACHED' satisfies IncompleteReasonCode, detail: null });

/** DEF-225: 開くとファイルのダウンロードになったビューポートの理由。同じページの次のビューポートも、この理由で始めない（同じ URL を読み直さない）。 */
export const DOWNLOAD_RESPONSE_REASON: IncompleteReason = Object.freeze({ code: 'DOWNLOAD_RESPONSE' satisfies IncompleteReasonCode, detail: null });

/**
 * 次のビューポートを始めない理由（始めるなら `null`）。順は、違反 → 不調 → セッションの切れ → ダウンロード → Run の時間の上限。最初のビューポートの前には、
 * 違反と時間の上限を確かめない（ページを始めるかは Run Coordinator が決める）。
 */
export function viewportSkipReasonOf(facts: {
  readonly earlierViewports: number;
  readonly violationRecorded: () => boolean;
  readonly siteUnavailable: boolean;
  readonly sessionLost: boolean;
  readonly downloadResponse: boolean;
  readonly runTimeLimitPassed: () => boolean;
}): IncompleteReason | null {
  const later = facts.earlierViewports > 0;
  if (later && facts.violationRecorded()) return SAFETY_VIOLATION_ABORT_REASON;
  if (facts.siteUnavailable) return SITE_UNAVAILABLE_SKIP_REASON;
  if (facts.sessionLost) return AUTH_SESSION_LOST_SKIP_REASON;
  if (facts.downloadResponse) return DOWNLOAD_RESPONSE_REASON;
  if (later && facts.runTimeLimitPassed()) return RUN_TIME_LIMIT_SKIP_REASON;
  return null;
}

/** 幅の走査の次の幅を始めない理由（始めるなら `null`）。順は、違反 → 不調 → セッションの切れ（確かめ直しを含む）。 */
export function stressWidthAbortOf(facts: {
  readonly violationRecorded: () => boolean;
  readonly siteUnavailable: boolean;
  readonly sessionLost: () => boolean;
}): 'SAFETY_VIOLATION_ABORT' | 'SITE_UNAVAILABLE' | 'AUTH_SESSION_LOST' | null {
  if (facts.violationRecorded()) return 'SAFETY_VIOLATION_ABORT';
  if (facts.siteUnavailable) return 'SITE_UNAVAILABLE';
  if (facts.sessionLost()) return 'AUTH_SESSION_LOST';
  return null;
}

/** Interaction の次の候補の扱い。`END` は理由なしで終える（段が止まった）。`STOP` は、残りの候補の数を付けて理由を残して終える。 */
export type InteractionCandidateStep =
  | { readonly kind: 'AUDIT' }
  | { readonly kind: 'END' }
  | { readonly kind: 'STOP'; readonly reason: 'SAFETY_VIOLATION_ABORT' | 'SITE_UNAVAILABLE' | 'limit' };

/**
 * Interaction の次の候補（主の画面の候補と、開いた状態の中の候補で共通）。順は、段が止まった → 違反 → 不調 → 1 ページの上限（`index` は監査を始めた候補の数）。
 */
export function interactionCandidateStepOf(facts: {
  readonly stopped: boolean;
  readonly violationRecorded: () => boolean;
  readonly siteUnavailable: boolean;
  readonly index: number;
  readonly maxInteractionsPerPage: number | undefined;
}): InteractionCandidateStep {
  if (facts.stopped) return { kind: 'END' };
  if (facts.violationRecorded()) return { kind: 'STOP', reason: 'SAFETY_VIOLATION_ABORT' };
  if (facts.siteUnavailable) return { kind: 'STOP', reason: 'SITE_UNAVAILABLE' };
  if (facts.maxInteractionsPerPage !== undefined && facts.index >= facts.maxInteractionsPerPage) return { kind: 'STOP', reason: 'limit' };
  return { kind: 'AUDIT' };
}

/**
 * DEF-236: 次の読み込みを始めうるか。不調・セッションの切れ・Run の時間の上限・違反（止めたことを記録しない確かめ）の後は、始めない。
 */
export function nextLoadMayStart(facts: {
  readonly siteUnavailable: boolean;
  readonly sessionLost: boolean;
  readonly runTimeLimitPassed: () => boolean;
  readonly violationDetected: () => boolean;
}): boolean {
  return !facts.siteUnavailable && !facts.sessionLost && !facts.runTimeLimitPassed() && !facts.violationDetected();
}

/**
 * DEF-236: ビューポートを閉じる前に、前の画面を見せたまま読み込みの間隔を待つか。開いた page で証拠を集め終え、crash していないときだけ、ダウンロードで
 * ない → 次を始めうる → 後に読み込みが続く、の順に確かめる（後に続くかは Run Coordinator に 1 回だけ聞くので、最後）。
 */
export function waitsWithPageShown(facts: {
  readonly evidenceSettled: boolean;
  readonly crashed: boolean;
  readonly downloadBlocked: () => boolean;
  readonly nextLoadMayStart: () => boolean;
  readonly laterLoadFollows: () => boolean;
}): boolean {
  return facts.evidenceSettled && !facts.crashed
    && !facts.downloadBlocked() && facts.nextLoadMayStart() && facts.laterLoadFollows();
}

/**
 * DUP（ユーザーの判断 2026-11-18）: ページの点検の深さの閉じた一覧。
 * - `FULL`: しっかり点検する（今までの全部の段）。
 * - `LIGHT`: 同じ作り（作りの鍵が同じ）の 2 つ目以降で、データだけが違う画面。文字のはみ出しや重なりの確かめに絞る。
 * - `SAME`: 同じ作りで、表示の中身もしっかり点検した画面と同じ。Desktop の layout と links の後の段をしない。
 * - `FAMILY`（DEF-403。設計書 `2026-12-02-beaksight-def-403-same-family-pages-design.md`）: 作りの鍵では `FULL` だが、家族の鍵（同じ親の下の同じ作り）の
 *   しっかり点検した 1 件目がある画面。幅の走査とフォーカスの確かめを 1 件目に任せ、ほかの段（ボタンの確かめを含む）は `FULL` と同じに行う。
 * - `TEMPLATE_REPRESENTED`（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.3）: `crawl.sampling` が `TEMPLATE` の Run で、型の印が同じ見本を記録し
 *   終えた画面。Desktop の DOM と links の後の段（layout を含む）をしない。指摘を作らない。
 */
const PAGE_AUDIT_DEPTHS = Object.freeze(['FULL', 'LIGHT', 'SAME', 'FAMILY', 'TEMPLATE_REPRESENTED'] as const);
export type PageAuditDepth = (typeof PAGE_AUDIT_DEPTHS)[number];

/** DUP: 深さで決まる段（Desktop の主の読み込み・DOM・links は、どの深さでも行う）。設定で止めた段は、設定のとおり行わない。 */
export interface PageAuditDepthStages {
  /** 主の layout（`TEMPLATE_REPRESENTED` だけ行わない）。 */
  readonly layout: boolean;
  /** layout の後の画像・指摘の対象を撮る（reveal）・確かめ直し。 */
  readonly afterLayout: boolean;
  readonly accessibility: boolean;
  readonly performance: boolean;
  /** Desktop の幅の走査。 */
  readonly stressSweep: boolean;
  readonly interactions: boolean;
  /** Tab と直の focus のフォーカスの確かめ（画面の外の要素・スクロールの領域）。 */
  readonly focusCheck: boolean;
  /**
   * DEF-403: 窓を開くボタンの確かめ（FRET。ボタンの確かめに数える）。`focusCheck` が真なら、その中で行う。`focusCheck` が偽で、これが真なら、これだけを行う。
   */
  readonly dialogFocus: boolean;
  /** そのビューポートを始めるか（偽は、理由 `SAME_CONTENT_AS_EARLIER_PAGE` の `SKIPPED`。Desktop は深さを決めるビューポートなので、いつも始める）。 */
  readonly viewport: boolean;
  /** Rule に渡す記録の種類（`null` は全部）。 */
  readonly ruleEvidenceTypes: readonly EvidenceType[] | null;
}

const ALL_STAGES: PageAuditDepthStages = Object.freeze({
  layout: true, afterLayout: true, accessibility: true, performance: true, stressSweep: true, interactions: true, focusCheck: true, dialogFocus: true, viewport: true,
  ruleEvidenceTypes: null,
});
const NO_STAGES: PageAuditDepthStages = Object.freeze({
  layout: true, afterLayout: false, accessibility: false, performance: false, stressSweep: false, interactions: false, focusCheck: false, dialogFocus: false, viewport: true,
  ruleEvidenceTypes: null,
});
/** 軽い点検: layout とその証拠（画像・reveal・確かめ直し）は残す。axe は Desktop だけ（設計者の判断 2026-11-18。安いので）。 */
const LIGHT_STAGES: Readonly<Record<ViewportProfile, PageAuditDepthStages>> = Object.freeze({
  desktop: Object.freeze({ ...NO_STAGES, afterLayout: true, accessibility: true }),
  mobile: Object.freeze({ ...NO_STAGES, afterLayout: true }),
});
/**
 * 点検を省く: Desktop は layout と links まで、Mobile は始めない。Rule には安全・通信・console の記録だけを渡す（同じ中身の画面の指摘と重なる表示の指摘を
 * 作らない。安全・HTTP・資源・JS の指摘は残す。REV-DUP の M-3）。
 */
const SAME_STAGES: Readonly<Record<ViewportProfile, PageAuditDepthStages>> = Object.freeze({
  desktop: Object.freeze({ ...NO_STAGES, ruleEvidenceTypes: Object.freeze(['safety', 'network', 'console'] as const) }),
  mobile: Object.freeze({ ...NO_STAGES, viewport: false }),
});

/**
 * 同じ型の画面は 1 件だけ詳しく点検する（設計書 2.3）: 見本で代表した画面は、Desktop の DOM と links まで（layout もしない）。Rule には何も渡さない（指摘を
 * 作らない）。Mobile は始めない。
 */
const TEMPLATE_REPRESENTED_STAGES: Readonly<Record<ViewportProfile, PageAuditDepthStages>> = Object.freeze({
  desktop: Object.freeze({ ...NO_STAGES, layout: false, ruleEvidenceTypes: Object.freeze([]) }),
  mobile: Object.freeze({ ...NO_STAGES, layout: false, viewport: false }),
});

/**
 * DEF-403: 同じ家族の 2 件目から。幅の走査と Tab のフォーカスの確かめだけを 1 件目に任せる（どちらのビューポートも）。窓を開くボタンの確かめ
 * （`dialogFocus`）はボタンの確かめとして行う。
 */
const FAMILY_STAGES: PageAuditDepthStages = Object.freeze({ ...ALL_STAGES, stressSweep: false, focusCheck: false });

/**
 * DEF-403: フォーカスの確かめを家族の 1 件目（`delegatedTo`）に任せた画面の、窓を開くボタンの確かめだけの記録。フォーカスの項目は確かめていないので空にし、
 * 任せた印（`tabCheck: 'DELEGATED'`）を付ける（空の項目を「問題なし」と読ませない）。押す物がなければ記録しない（`null`）。
 */
export function delegatedFocusEvidenceOf(facts: {
  readonly viewportSize: { readonly width: number; readonly height: number };
  readonly scrollPosition: ScrollPosition | null;
  readonly delegatedTo: PageId;
  readonly dialogFocus: DialogFocusEvidence;
}): FocusCheckEvidence | null {
  if (facts.dialogFocus.pressableCount === 0) {
    return null;
  }
  return Object.freeze({
    status: 'COMPLETE',
    viewportWidth: facts.viewportSize.width,
    viewportHeight: facts.viewportSize.height,
    scrollPosition: facts.scrollPosition ?? Object.freeze({ scrollX: 0, scrollY: 0 }),
    items: Object.freeze([]),
    tabCheck: 'DELEGATED',
    delegatedTo: facts.delegatedTo,
    dialogFocus: facts.dialogFocus,
  });
}

/** DUP: 深さとビューポートの段の表（段の唯一の決め所。REV-DUP の M-6）。 */
export function pageAuditStagesOf(depth: PageAuditDepth, profile: ViewportProfile): PageAuditDepthStages {
  switch (depth) {
    case 'FULL':
      return ALL_STAGES;
    case 'LIGHT':
      return LIGHT_STAGES[profile];
    case 'SAME':
      return SAME_STAGES[profile];
    case 'FAMILY':
      return FAMILY_STAGES;
    case 'TEMPLATE_REPRESENTED':
      return TEMPLATE_REPRESENTED_STAGES[profile];
  }
}

/** DUP: 段の表の項目と、その段の名前（`COLLECTOR_INCOMPLETE` の `detail` の段など。1 回目の認め方が使う）。 */
const STAGE_NAMES_OF_ITEM: Readonly<Record<'accessibility' | 'performance' | 'stressSweep' | 'interactions' | 'focusCheck', readonly PageAuditStage[]>> =
  Object.freeze({
    accessibility: ['accessibility'],
    performance: ['performance'],
    stressSweep: ['stress-layout'],
    interactions: ['interaction-discovery', 'interaction', 'opened-state'],
    focusCheck: ['focus-check'],
  });

/** DUP: そのビューポートで、しっかり点検では行い、軽い点検では省く段の名前（段の表から導く）。 */
const stagesLightSkips = (profile: ViewportProfile): ReadonlySet<PageAuditStage> => {
  const full = pageAuditStagesOf('FULL', profile);
  const light = pageAuditStagesOf('LIGHT', profile);
  return new Set((Object.keys(STAGE_NAMES_OF_ITEM) as (keyof typeof STAGE_NAMES_OF_ITEM)[])
    .filter((item) => full[item] && !light[item])
    .flatMap((item) => STAGE_NAMES_OF_ITEM[item]));
};

/** DUP: 理由が、その段の理由か（`detail` が段の名前か、`<段>:` で始まる）。 */
const isReasonOfStages = (reason: IncompleteReason, stages: ReadonlySet<PageAuditStage>): boolean =>
  reason.detail !== null && [...stages].some((stage) => reason.detail === stage || reason.detail?.startsWith(`${stage}:`) === true);

/**
 * DUP: 決めた深さ。`sameAs` は、`LIGHT` なら同じ作りのしっかり点検した 1 回目、`SAME` なら表示の中身が同じ点検した画面、`FAMILY` なら同じ家族のしっかり
 * 点検した 1 件目、`TEMPLATE_REPRESENTED` なら同じ型の見本（`FULL` は `null`）。
 */
export interface PageAuditDepthDecision {
  readonly depth: PageAuditDepth;
  readonly sameAs: PageId | null;
}

/** DUP: 1 回目の表に聞く口（作りの鍵の 1 回目と、表示の中身が同じ点検した画面）。 */
export interface PageSamenessAnswers {
  readonly referenceOf: (templateKey: string) => PageId | null;
  readonly sameContentAs: (templateKey: string, contentDigest: string) => PageId | null;
  /** DEF-403: 家族の鍵のしっかり点検した 1 件目（ない口は、家族を使わない）。 */
  readonly familyReferenceOf?: (familyKey: string) => PageId | null;
}

/**
 * DUP: ページの深さ。作りの鍵が分からない・しっかり点検した 1 回目がない → `FULL`。1 回目がある → 中身の要約が同じ点検した画面があれば `SAME`、なければ（中身の
 * 要約が分からないときも）`LIGHT`。中身は 1 回目があるときだけ比べる。DEF-403: `FULL` になる画面で、家族の鍵のしっかり点検した 1 件目があれば `FAMILY`。
 */
export function pageAuditDepthOf(facts: PageSamenessAnswers & {
  readonly templateKey: string | null;
  readonly contentDigest: string | null;
  /** DEF-403: 家族の鍵（作れなければ `null`。渡さなければ家族を使わない）。 */
  readonly familyKey?: string | null;
}): PageAuditDepthDecision {
  const { templateKey, contentDigest } = facts;
  const reference = templateKey === null ? null : facts.referenceOf(templateKey);
  if (templateKey === null || reference === null) {
    const familyKey = facts.familyKey ?? null;
    const familyReference = familyKey === null ? null : facts.familyReferenceOf?.(familyKey) ?? null;
    return Object.freeze(familyReference === null ? { depth: 'FULL', sameAs: null } : { depth: 'FAMILY', sameAs: familyReference });
  }
  const sameAs = contentDigest === null ? null : facts.sameContentAs(templateKey, contentDigest);
  return Object.freeze(sameAs === null ? { depth: 'LIGHT', sameAs: reference } : { depth: 'SAME', sameAs });
}

/**
 * DUP: しっかり点検した 1 回目と認める結果か（設計書 2 章、REV-DUP の I-1）。2 つ目以降の軽い点検は、省く段（幅の走査・Interaction・フォーカスの確かめ・性能・
 * Mobile の axe）を 1 回目に任せるので、1 回目でその段を最後まで終えたときだけ認める。
 * - `AUDITED` か `PARTIAL` で、Mobile が `FAILED` でも `SKIPPED` でもない。
 * - 軽い点検で省く段（段の表 `pageAuditStagesOf` から導く）に、未完了の理由（失敗・反応なし・静まらない・時間切れ・crash など、段の名前を持つ理由）がない。
 * - 途中で止まった理由（`SAMENESS_REFERENCE_STOP_CODES` と時間切れ `isRunTimeLimitReason`）がない。
 * 認めなければ、次の同じ作りの画面をしっかり点検する。
 */
export function acceptsAsSamenessReference(result: Pick<PageAuditResult, 'status' | 'incompleteReasons' | 'viewports'>): boolean {
  if ((result.status !== 'AUDITED' && result.status !== 'PARTIAL') || result.viewports.mobile.status === 'FAILED' || result.viewports.mobile.status === 'SKIPPED') {
    return false;
  }
  return !result.incompleteReasons.some(stoppedOnTheWay)
    && !(Object.keys(result.viewports) as ViewportProfile[]).some((profile) => result.viewports[profile].incompleteReasons
      .some((reason) => stoppedOnTheWay(reason) || isReasonOfStages(reason, stagesLightSkips(profile))));
}

/** DUP: 途中で止まった理由か（`SAMENESS_REFERENCE_STOP_CODES` と時間切れ）。 */
const stoppedOnTheWay = (reason: IncompleteReason): boolean => SAMENESS_REFERENCE_STOP_CODES.has(reason.code) || isRunTimeLimitReason(reason);

/**
 * 同じ型の画面は 1 件だけ詳しく点検する（設計書 2.3）: 型の印 `mark` の見本（なければ `null`）。見本は、記録したページ（`pages`。記録した順）のうち、その印の
 * 最初の、代表していない（詳しく点検した）ページで、点検を終えたもの（`AUDITED` か `PARTIAL` で、途中で止まった理由がない）。見本が失敗したら、次の同じ印の
 * ページが見本になる。表は持たず、ページの記録から決める（再開でも同じ答え）。
 */
export function templateSampleAmong(
  pages: readonly Pick<PageAuditResult, 'pageId' | 'status' | 'incompleteReasons' | 'viewports' | 'sameness' | 'templateMark'>[],
  mark: string,
): PageId | null {
  const sample = pages.find((page) => page.templateMark === mark
    && page.sameness?.depth !== 'TEMPLATE_REPRESENTED'
    && (page.status === 'AUDITED' || page.status === 'PARTIAL')
    && !page.incompleteReasons.some(stoppedOnTheWay)
    && !VIEWPORT_PROFILES.some((profile) => page.viewports[profile].incompleteReasons.some(stoppedOnTheWay)));
  return sample?.pageId ?? null;
}

/** DUP: 1 回目と認めない、途中で止まった理由のコード（時間切れは `isRunTimeLimitReason`）。 */
const SAMENESS_REFERENCE_STOP_CODES: ReadonlySet<IncompleteReasonCode> = new Set<IncompleteReasonCode>([
  'SITE_UNAVAILABLE',
  'AUTH_SESSION_LOST',
  'SAFETY_VIOLATION_ABORT',
  'RUN_INTERRUPTED',
  'NAVIGATION_FAILED',
  'DOCUMENT_LEFT_DURING_AUDIT',
  'PAGE_CRASHED',
]);

/**
 * DUP（設計書 2 章の再開）: 読み直すページは、前の深さのままにする（`LIGHT` の読み直しは `LIGHT`、`FULL` は `FULL`）。`previous` は前の結果の深さ（`null` は
 * 読み直しでない。1 回目の表のとおり）。`LIGHT`・`SAME` の 1 回目は、表になければ前の記録の画面にする。
 */
export function samenessAnswersOf(table: PageSamenessAnswers, previous: PageAuditDepthDecision | null): PageSamenessAnswers {
  // 設計書 2.3: 代表した画面の読み直しは、型の見本の口が代表したままにする（DUP の答えは表のまま）。
  if (previous === null || previous.depth === 'TEMPLATE_REPRESENTED') {
    return table;
  }
  if (previous.depth === 'FULL' || previous.sameAs === null) {
    return Object.freeze({ referenceOf: () => null, sameContentAs: () => null });
  }
  const { sameAs } = previous;
  if (previous.depth === 'FAMILY') {
    // DEF-403: FAMILY の読み直しは FAMILY のまま（1 件目は、表になければ前の記録の画面）。
    return Object.freeze({
      referenceOf: () => null,
      sameContentAs: () => null,
      familyReferenceOf: (familyKey: string) => table.familyReferenceOf?.(familyKey) ?? sameAs,
    });
  }
  return Object.freeze({
    referenceOf: (templateKey: string) => table.referenceOf(templateKey) ?? sameAs,
    sameContentAs: () => (previous.depth === 'SAME' ? sameAs : null),
  });
}

/** DUP: Page Auditor に知らせた深さと鍵（Run Coordinator が、しっかり点検した 1 回目の表に使う）。 */
export interface PageSamenessDecision extends PageAuditDepthDecision {
  /** 同じ型の画面は 1 件だけ詳しく点検する（設計書 2.3）: 型の印（`TEMPLATE` の Run で作れたときだけ）。 */
  readonly templateMark?: string | null;
  readonly pageId: PageId;
  /** 作りの鍵（読めなければ `null`）。 */
  readonly templateKey: string | null;
  /** 中身の要約（layout がなければ `null`）。 */
  readonly contentDigest: string | null;
  /** DEF-403: 家族の鍵（作れなければ `null`。前の形の決めにはない）。 */
  readonly familyKey?: string | null;
}

/**
 * DUP: 同じ作りの表（受け付けた順の記録）に聞く口（判定の唯一の決め所。表の持ち主は `CrawlFrontier`）。作りの鍵の 1 回目は、その鍵で最初に受け付けた `FULL` の
 * 画面。中身が同じ画面は、同じ鍵・同じ中身の要約で最初に受け付けた画面（`FULL` か `LIGHT`）。
 */
export function samenessAnswersAmong(records: readonly PageReferenceRecord[]): PageSamenessAnswers {
  return Object.freeze({
    referenceOf: (templateKey: string) =>
      records.find((record) => record.templateKey === templateKey && record.depth === 'FULL')?.pageId ?? null,
    sameContentAs: (templateKey: string, contentDigest: string) =>
      records.find((record) => record.templateKey === templateKey && record.contentDigest === contentDigest)?.pageId ?? null,
    // DEF-403: 家族の 1 件目は、その家族の鍵で最初に受け付けた `FULL` の画面。
    familyReferenceOf: (familyKey: string) =>
      records.find((record) => record.familyKey === familyKey && record.depth === 'FULL')?.pageId ?? null,
  });
}

/**
 * DUP: 確定のときに同じ作りの表へ入れる記録（作りの鍵がなく、または省いた画面（`SAME`）なら `null`）。表に入れるのは、このほかに結果が 1 回目と認められる
 * （`acceptsAsSamenessReference`）ときだけ。DEF-403: `FAMILY` の画面は、幅とフォーカスを確かめていないので入れない（作りの 1 回目にも家族の 1 件目にも
 * ならない）。`FULL` の記録には家族の鍵を添える。
 */
export function pageReferenceRecordOf(decision: PageSamenessDecision): PageReferenceRecord | null {
  const { templateKey, depth, pageId, contentDigest, familyKey } = decision;
  if (templateKey === null || depth === 'SAME' || depth === 'FAMILY' || depth === 'TEMPLATE_REPRESENTED') {
    return null;
  }
  return Object.freeze({ templateKey, pageId, depth, contentDigest, ...(familyKey === undefined || familyKey === null ? {} : { familyKey }) });
}

/**
 * PERF-03 の S10（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 2 章。案 C）: 作業の決め所の答え。確定済みの表（`table`）の後に、
 * 実行中の先行（論理の順）が公開した決めを、表に認められる見込みで足す。まだ決めていない先行（`null`）は、違う鍵と見込む（足さない）。先行がなければ
 * （P=1 と、確定のとき）、確定済みの表だけの答え（直列と同じ）。
 */
export function expectedSamenessAnswersOf(
  table: readonly PageReferenceRecord[],
  predecessors: readonly (PageSamenessDecision | null)[],
): PageSamenessAnswers {
  const expected = predecessors.flatMap((decision) => {
    const record = decision === null ? null : pageReferenceRecordOf(decision);
    return record === null ? [] : [record];
  });
  return samenessAnswersAmong(expected.length === 0 ? table : [...table, ...expected]);
}

/**
 * PERF-03 の S10（設計者の判断 2026-11-25 の案 B）: 違反があり、確定のときの照らしが違った試行のページの結果。違反の証拠と指摘を残すため確定し、作り直しを
 * 違反で始めなかったので、ページと Desktop のビューポートに `SAFETY_VIOLATION_ABORT`（`detail` は `null`）を足して、`AUDITED` なら `PARTIAL` にする（1 回目とも
 * 認めない。`acceptsAsSamenessReference`）。
 */
export function violationAbortedSamenessResultOf<T extends Pick<PageAuditResult, 'status' | 'incompleteReasons' | 'viewports'>>(result: T): T {
  const withAbort = (reasons: readonly IncompleteReason[]): readonly IncompleteReason[] =>
    reasons.some(({ code }) => code === SAFETY_VIOLATION_ABORT_REASON.code) ? reasons : [...reasons, SAFETY_VIOLATION_ABORT_REASON];
  const { desktop } = result.viewports;
  const viewports = {
    ...result.viewports,
    desktop: { ...desktop, status: desktop.status === 'AUDITED' ? 'PARTIAL' : desktop.status, incompleteReasons: withAbort(desktop.incompleteReasons) },
  };
  return {
    ...result,
    status: derivePageAuditStatus(VIEWPORT_PROFILES.map((profile) => viewports[profile].status)),
    incompleteReasons: withAbort(result.incompleteReasons),
    viewports,
  };
}

/**
 * PERF-03 の S10: 確定のときの照らし。本物の表の答え（`answers`）で決め直して、深さと `sameAs` が、作業の決めと同じか。`TEMPLATE_REPRESENTED` は、記録済みの見本
 * だけで決める（見込みを使わない。見本の記録は消えない）ので、いつも同じ。
 */
export function samenessDecisionHolds(decision: PageSamenessDecision, answers: PageSamenessAnswers): boolean {
  if (decision.depth === 'TEMPLATE_REPRESENTED') {
    return true;
  }
  const again = pageAuditDepthOf({ ...answers, templateKey: decision.templateKey, contentDigest: decision.contentDigest, familyKey: decision.familyKey ?? null });
  return again.depth === decision.depth && again.sameAs === decision.sameAs;
}

/**
 * DUP: 同じ作りの画面の口（Run Coordinator が渡す。渡さなければ、どのページもしっかり点検する）。`referenceOf` と `sameContentAs` は、Desktop の layout を
 * 読んだ後に聞く。`decided` は、Desktop で深さを決めたときに 1 回だけ呼ぶ。
 */
export interface PageSamenessPort extends PageSamenessAnswers {
  /** DEF-403: 家族の 1 件目（口は必ず答える）。 */
  readonly familyReferenceOf: (familyKey: string) => PageId | null;
  /**
   * 同じ型の画面は 1 件だけ詳しく点検する（設計書 2.3）: 型の印の、記録済みの見本（なければ `null`）。`crawl.sampling` が `TEMPLATE` の Run だけが持つ（ない口は、
   * 型の印を作らない）。Desktop の DOM の後に聞く。
   */
  readonly templateSampleOf?: (mark: string) => PageId | null;
  readonly decided: (decision: PageSamenessDecision) => void;
}
