/**
 * Q37e（A-01）: DUP の、今のページの点検の深さ（同じ作りの画面の口に聞いて、Desktop の layout の後に決める）と、Desktop の作りの鍵。ページを始めるたびに
 * `nextPage` で新しく作る（P23: ページごとに別の物。レーンの次のページが始まっても、前のページの終わりの段が読む深さは変わらない）。Page Auditor から分けた。
 */

import type { PageId, ViewportProfile } from '../../core/contracts.js';
import type { CollectedDomEvidence, LayoutEvidence } from '../../core/evidence-types.js';
import { auditPageContentDigestOf, auditPageFamilyKeyOf, auditPageTemplateKeyOf, auditPageTemplateMarkOf } from '../audit-page-structure.js';
import {
  pageAuditDepthOf,
  pageAuditStagesOf,
  type PageAuditDepthDecision,
  type PageAuditDepthStages,
  type PageSamenessPort,
} from '../page-audit-plan.js';
import type { AuditView } from './audit-ports.js';
import type { AttemptStage } from './stage-runner.js';

/** DUP: しっかり点検する深さ（ページの初めの値）。 */
const FULL_DEPTH: PageAuditDepthDecision = Object.freeze({ depth: 'FULL', sameAs: null });

/**
 * DUP: Desktop の DOM の後に作る、作りの鍵と、DEF-403 の家族の鍵と、型の印（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.3。`TEMPLATE` の Run
 * だけ。作れなければ `null`）。
 */
export interface PageStructureKeys {
  readonly templateKey: string | null;
  readonly familyKey: string | null;
  readonly templateMark: string | null;
}

const NO_STRUCTURE_KEYS: PageStructureKeys = Object.freeze({ templateKey: null, familyKey: null, templateMark: null });

/** 作りの鍵を作る段の入力（Desktop の Passive の page と、DOM を集めた結果）。 */
export interface PageStructureTarget {
  readonly view: Pick<AuditView, 'discoverInteractionCandidates' | 'readStyleSources' | 'readPageFrame'>;
  readonly url: string;
  readonly attempt: AttemptStage;
  /** 候補を見つける段の、期限を置かない時刻。 */
  readonly openEndedAtMs: () => number;
}

/** DUP: 今のページの点検の深さと、Desktop の作りの鍵。口（`PageSamenessPort`）を渡さなければ、どのページもしっかり点検する。 */
export class PageAuditDepth {
  readonly #sameness: PageSamenessPort | undefined;
  /** 今のページの点検の深さ（ページを始めるたびに `FULL` に戻し、Desktop の layout の後に決める）。 */
  #decision: PageAuditDepthDecision = FULL_DEPTH;
  /** AUD-5: 今のページの Desktop の作りの鍵（作れなければ `null`。ページの結果の `templateKey` に残す）。 */
  #templateKey: string | null = null;
  /**
   * 今のページの型の印と、その元の骨組みの文（D437）。`TEMPLATE` の Run で作れたときだけ。ページの結果の `templateMark` と `templateFrame` に残す。
   */
  #template: { readonly mark: string; readonly frame: string } | null = null;
  /** 今のページの深さを決めたか（型の見本で代表したときは、DOM の後に決める）。 */
  #decided = false;

  constructor(sameness: PageSamenessPort | undefined) {
    this.#sameness = sameness;
  }

  get decision(): PageAuditDepthDecision {
    return this.#decision;
  }

  get templateKey(): string | null {
    return this.#templateKey;
  }

  get template(): { readonly mark: string; readonly frame: string } | null {
    return this.#template;
  }

  /** 次のページの深さ（同じ口。深さは、そのページの Desktop の layout の後に決める。決めるまでは、しっかり点検する）。 */
  nextPage(): PageAuditDepth {
    return new PageAuditDepth(this.#sameness);
  }

  /** 今の深さの、そのビューポートの段の表。 */
  stagesOf(profile: ViewportProfile): PageAuditDepthStages {
    return pageAuditStagesOf(this.#decision.depth, profile);
  }

  /** 口があって、深さを決めるビューポート（Desktop）か。 */
  decides(profile: ViewportProfile): boolean {
    return profile === 'desktop' && this.#sameness !== undefined;
  }

  /**
   * DUP: Desktop の DOM の後に、作りの鍵を作る（候補の形を読む。読み込みは足さない）。作りの鍵は、作ったらすぐ今のページの鍵として覚える。CSS と script の
   * 出どころは文書の中を読むだけ（読めなければ家族にしない）。深さを決めないビューポート・DOM を集めなかったときは、どちらも `null`。
   */
  async readStructureKeys(profile: ViewportProfile, dom: CollectedDomEvidence | null, target: PageStructureTarget): Promise<PageStructureKeys> {
    if (!this.decides(profile) || dom === null) {
      return NO_STRUCTURE_KEYS;
    }
    const { view, url, attempt } = target;
    const found = await attempt('interaction-discovery', () => view.discoverInteractionCandidates(undefined, target.openEndedAtMs()));
    const templateKey = found.ok ? auditPageTemplateKeyOf(dom, url, found.value.candidates) : null;
    this.#templateKey = templateKey;
    const styles = found.ok ? await attempt('interaction-discovery', () => view.readStyleSources()) : null;
    const familyKey = found.ok && styles !== null && styles.ok ? auditPageFamilyKeyOf(dom, url, found.value.candidates, styles.value) : null;
    // 設計書 2.3: 型の印は `TEMPLATE` の Run（口が型の見本を聞ける）だけで作る。骨組みと CSS・script の出どころが読めなければ作らない（詳しく点検する）。
    const sources = styles?.ok === true ? styles.value : null;
    const frame = this.#sameness?.templateSampleOf !== undefined && sources !== null
      ? await attempt('interaction-discovery', () => view.readPageFrame())
      : null;
    const frameText = frame?.ok === true ? frame.value : null;
    this.#template = sources !== null && frameText !== null ? { mark: auditPageTemplateMarkOf(frameText, url, sources), frame: frameText } : null;
    return { templateKey, familyKey, templateMark: this.#template?.mark ?? null };
  }

  /**
   * 設計書 2.3: Desktop の DOM の後に、型の印の見本が記録済みなら、見本で代表する深さに決めて、口に知らせる（layout から後の段をしない）。代表しなければ何も
   * しない（深さは layout の後に `decide` で決める）。
   */
  decideByTemplate(profile: ViewportProfile, pageId: PageId, keys: PageStructureKeys): void {
    const sameness = this.#sameness;
    const sample = this.decides(profile) && keys.templateMark !== null ? sameness?.templateSampleOf?.(keys.templateMark) ?? null : null;
    if (sameness === undefined || sample === null) {
      return;
    }
    this.#decide(sameness, { depth: 'TEMPLATE_REPRESENTED', sameAs: sample }, pageId, keys, null);
  }

  /** DUP: Desktop の layout の後に、ページの点検の深さを決めて、口に知らせる（Mobile は、決めた深さに従う）。 */
  decide(
    profile: ViewportProfile,
    pageId: PageId,
    keys: PageStructureKeys,
    dom: CollectedDomEvidence | null,
    layout: { readonly layout: LayoutEvidence | null } | null,
  ): void {
    const sameness = this.#sameness;
    if (!this.decides(profile) || sameness === undefined || this.#decided) {
      return;
    }
    const { templateKey, familyKey } = keys;
    const contentDigest = dom !== null && layout !== null ? auditPageContentDigestOf(dom, layout.layout) : null;
    const decision = pageAuditDepthOf({
      templateKey, contentDigest, familyKey,
      referenceOf: sameness.referenceOf, sameContentAs: sameness.sameContentAs, familyReferenceOf: sameness.familyReferenceOf,
    });
    this.#decide(sameness, decision, pageId, keys, contentDigest);
  }

  #decide(sameness: PageSamenessPort, decision: PageAuditDepthDecision, pageId: PageId, keys: PageStructureKeys, contentDigest: string | null): void {
    const { templateKey, familyKey, templateMark } = keys;
    this.#decision = decision;
    this.#decided = true;
    sameness.decided(Object.freeze({ ...decision, pageId, templateKey, contentDigest, familyKey, templateMark }));
  }
}
