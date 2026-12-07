/**
 * Q37e（A-01）: DUP の、今のページの点検の深さ（同じ作りの画面の口に聞いて、Desktop の layout の後に決める）と、Desktop の作りの鍵。ページを始めるたびに
 * `nextPage` で新しく作る（P23: ページごとに別の物。レーンの次のページが始まっても、前のページの終わりの段が読む深さは変わらない）。Page Auditor から分けた。
 */

import type { PageId, ViewportProfile } from '../../core/contracts.js';
import type { CollectedDomEvidence, LayoutEvidence } from '../../core/evidence-types.js';
import { auditPageContentDigestOf, auditPageFamilyKeyOf, auditPageTemplateKeyOf } from '../audit-page-structure.js';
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

/** DUP: Desktop の DOM の後に作る、作りの鍵と、DEF-403 の家族の鍵（作れなければ `null`）。 */
export interface PageStructureKeys {
  readonly templateKey: string | null;
  readonly familyKey: string | null;
}

const NO_STRUCTURE_KEYS: PageStructureKeys = Object.freeze({ templateKey: null, familyKey: null });

/** 作りの鍵を作る段の入力（Desktop の Passive の page と、DOM を集めた結果）。 */
export interface PageStructureTarget {
  readonly view: Pick<AuditView, 'discoverInteractionCandidates' | 'readStyleSources'>;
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

  constructor(sameness: PageSamenessPort | undefined) {
    this.#sameness = sameness;
  }

  get decision(): PageAuditDepthDecision {
    return this.#decision;
  }

  get templateKey(): string | null {
    return this.#templateKey;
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
    return { templateKey, familyKey };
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
    if (!this.decides(profile) || sameness === undefined) {
      return;
    }
    const { templateKey, familyKey } = keys;
    const contentDigest = dom !== null && layout !== null ? auditPageContentDigestOf(dom, layout.layout) : null;
    const decision = pageAuditDepthOf({
      templateKey, contentDigest, familyKey,
      referenceOf: sameness.referenceOf, sameContentAs: sameness.sameContentAs, familyReferenceOf: sameness.familyReferenceOf,
    });
    this.#decision = decision;
    sameness.decided(Object.freeze({ ...decision, pageId, templateKey, contentDigest, familyKey }));
  }
}
