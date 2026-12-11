/**
 * Q37c（A-01）: 主の読み込み（Passive。ビューポートごと）の最後の、フォーカスの確かめの段（AUD-4d・AUD-3・EV-4・FRET・DEF-403）。画面の外の要素の直の focus、
 * スクロールの領域、通常の Tab、窓を開くボタンの戻り先を確かめ、1 つの `focus` の Evidence に残す。Page Auditor の `#collect` から分けた（振る舞いは同じ）。
 */

import { focusCheckOutcomeOf, isHiddenFocusCheckOutcome } from '../../audit/focus-check.js';
import type { EvidencePayloadByType, PageId } from '../../core/contracts.js';
import type { Clock } from '../../core/clock.js';
import { SCROLLABLE_REGION_AXE_RULE_ID, type FocusCheckEvidence, type ScrollPosition } from '../../core/evidence-types.js';
import type { ProgressSignals } from '../../core/progress-watch.js';
import type { ScrollableRegionTarget } from '../../evidence/reveal-and-capture.js';
import { delegatedFocusEvidenceOf, type PageAuditDepthStages } from '../page-audit-plan.js';
import type { AuditView } from './audit-ports.js';
import { stageCaptureOf, type PageScreenshots } from './screenshots.js';
import { signalsOf } from './stage-runner.js';
import type { CollectionState } from './viewport-state.js';

/** フォーカスの確かめの段が使う、Page Auditor の口（今のページの試行の撮影 `shots` を含むので、ビューポートごとに作る）。 */
export interface ViewportFocusContext {
  readonly clock: Clock;
  readonly shots: PageScreenshots;
  /** 画像を撮る設定か（`config.audit.screenshots`）。 */
  readonly screenshots: boolean;
  /** RB-2: 位置の落ち着きの待ちの間隔（観察の窓のスクロールの待ち）。 */
  readonly settleIntervalMs: number;
  /** FRET: 押した窓を開くボタンの鍵の digest の覚え（Run で 1 回。初めてなら記録して真）。 */
  readonly claimDialogFocusKey: (keyDigest: string) => boolean;
}

/** フォーカスの確かめの段の入力（ビューポートの読み込みの状態と、それまでの段の結果）。 */
export interface ViewportFocusInput {
  readonly state: Pick<CollectionState, 'view' | 'pageId' | 'profile' | 'viewportSize' | 'screenshotRetryAttempt' | 'stateId' | 'record' | 'attempt'>;
  /** DUP: 深さの段の表のうち、フォーカスの確かめと窓を開くボタンの確かめ。 */
  readonly stages: Pick<PageAuditDepthStages, 'focusCheck' | 'dialogFocus'>;
  /** DEF-403: フォーカスの確かめを任せた 1 件目のページ（深さの判定の `sameAs`）。 */
  readonly delegatedTo: PageId | null;
  /** DOM の Evidence の位置（読めなければ `null`）。 */
  readonly scrollPosition: ScrollPosition | null;
  /** AUD-2d・EV-4: 1 回目の axe の結果（流さなかったら `null`）。 */
  readonly firstAccessibility: EvidencePayloadByType['accessibility'] | null;
  /** EV-2: そのビューポートで撮った指摘の対象の画像の数（番号を続ける）。 */
  readonly revealCount: { value: number };
}

/** EV-4: axe の `scrollable-region-focusable` の要素（キーボードの実操作を試す領域。axe の要素の順）。axe を流さなかったら空。 */
function scrollableRegionTargetsOf(accessibility: EvidencePayloadByType['accessibility'] | null): readonly ScrollableRegionTarget[] {
  return (accessibility?.violations ?? [])
    .filter(({ ruleId }) => ruleId === SCROLLABLE_REGION_AXE_RULE_ID)
    .flatMap(({ nodes }) => nodes.map(({ targetSelectors }) => ({ targetSelectors })));
}

/**
 * AUD-3（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 6.2 の 4）: 通常の Tab の確かめ。直の focus で隠れたままの項目（`focusCheckOutcomeOf`
 * の判定。Rule と同じ 1 か所）がある記録だけ、その項目を候補にして確かめる（候補がなければ Tab を押さない）。確かめられなければ、記録を変えずに返す。
 * REV-AUD3 の後の判断: 主の読み込み（ビューポートごと）だけで呼ぶ。期限は、この段の見張り（`signals`）。
 */
async function sequentialTab(view: AuditView, checks: FocusCheckEvidence, signals: ProgressSignals, settleIntervalMs: number): Promise<FocusCheckEvidence> {
  const viewport = { width: checks.viewportWidth, height: checks.viewportHeight };
  const candidates = checks.items.flatMap((item, index) => (isHiddenFocusCheckOutcome(focusCheckOutcomeOf(item, viewport)) ? [index] : []));
  // AUDR2: 走らなかった・確かめられなかった理由を、記録に残す。
  if (candidates.length === 0) {
    return Object.freeze({ ...checks, sequentialTabOutcome: 'NO_CANDIDATES' });
  }
  return view.checkSequentialTab(checks, {
    candidates, settleIntervalMs, track: (work) => signals.track(work), signal: signals.signal,
  }).catch(() => Object.freeze({ ...checks, sequentialTabOutcome: 'READ_FAILED' as const }));
}

/**
 * そのビューポートの点検の最後の、フォーカスの確かめ（ほかの証拠を集め終えた後。フォーカスでページの JS が状態を変えても、後の証拠を汚さないため）。
 * 結果は `focus` の Evidence に残す（段は `focus-check`）。
 */
export async function checkViewportFocus(context: ViewportFocusContext, input: ViewportFocusInput): Promise<void> {
  const { state, stages, revealCount } = input;
  const { view, pageId, profile, record, attempt } = state;
  // FRET（設計書 `2026-11-24-beaksight-dialog-focus-return-design.md` 1.2）: そのビューポートの点検の最後に、窓を開くボタンを押して、窓を閉じた後のフォーカスの
  // 戻り先を確かめる（窓を開けた状態が、ほかの証拠に混ざらないため）。同じ物は Run で 1 回。結果は、フォーカスの確かめの記録に足す。
  const checkDialogFocusOfView = () => attempt('focus-check', (signals) => view.checkDialogFocus({
    keyScope: profile,
    accept: context.claimDialogFocusKey,
    settleIntervalMs: context.settleIntervalMs,
    track: (work) => signalsOf(signals).track(work),
    signal: signalsOf(signals).signal,
    capture: context.screenshots ? context.shots.dialogFocusCapture({
      view, pageId, retryAttempt: state.screenshotRetryAttempt, stateId: state.stateId, viewport: profile, stressWidth: null, phase: 'focus-check',
      record: (type, payload, capture) => record(type, payload, capture),
    }, revealCount) : undefined,
  }));
  if (!stages.focusCheck) {
    // DEF-403（設計書の変更履歴）: Tab のフォーカスの確かめを 1 件目に任せる深さ（FAMILY）でも、窓を開くボタンの確かめはボタンの確かめとして行う（段の表の
    // `dialogFocus`）。フォーカスの確かめは 1 件目に任せた印（`tabCheck`・`delegatedTo`）を付け、項目は空にする。押す物があったときだけ記録する。
    const { delegatedTo } = input;
    if (stages.dialogFocus && delegatedTo !== null) {
      const focusStartedAt = context.clock.date().toISOString();
      const dialog = await checkDialogFocusOfView();
      const delegated = dialog.ok ? delegatedFocusEvidenceOf({
        viewportSize: state.viewportSize, scrollPosition: input.scrollPosition, delegatedTo, dialogFocus: dialog.value,
      }) : null;
      if (delegated !== null) {
        record('focus', delegated, stageCaptureOf(context.clock, state.stateId, 'focus-check', focusStartedAt));
      }
    }
    return;
  }

  // AUD-4d（整理の文書 `2026-11-09-beaksight-audit-precision-triage.md` の AUD-4d）: そのビューポートの最後に、画面の外の、フォーカスできる要素のフォーカスの
  // 確かめを読む（ほかの証拠を集め終えた後。フォーカスでページの JS が状態を変えても、後の証拠を汚さないため。設計者の判断 2026-11-10）。段は `focus-check`。
  const focusStartedAt = context.clock.date().toISOString();
  const checks = await attempt('focus-check', (signals) => view.collectFocusChecks({
    stressWidth: null,
    settleIntervalMs: context.settleIntervalMs,
    track: (work) => signalsOf(signals).track(work),
    // REV-AUD3 の M-4: 位置の落ち着きの待ちは、この段の期限で終える。
    signal: signalsOf(signals).signal,
    onFocused: context.shots.focused({
      view,
      pageId,
      retryAttempt: state.screenshotRetryAttempt,
      screenshots: context.screenshots,
      stateId: state.stateId,
      viewport: profile,
      stressWidth: null,
      record: (type, payload, capture) => record(type, payload, capture),
    }),
    // REV-AUD3 の 2 回目の I-A: 見張りが段を終えたら、collector は途中の記録（落ち着かなかった項目を含む）を同じ回りのうちに返す。その記録を残す。
  }), true, undefined, true);
  // EV-4（設計書 `2026-11-16-beaksight-finding-evidence-design.md` 3.4）: axe の `scrollable-region-focusable` の要素ごとに、領域まで動かして撮り、Tab で
  // 届くか・矢印のキーで動くかを試す（フォーカスの確かめの後。値は変えず、位置とフォーカスを元へ戻す）。結果は、このフォーカスの確かめの記録に足す。
  const regionTargets = scrollableRegionTargetsOf(input.firstAccessibility);
  const regions = regionTargets.length === 0 ? null : await attempt('focus-check', (signals) => view.checkScrollableRegions(regionTargets, {
    settleMs: context.settleIntervalMs,
    track: (work) => signalsOf(signals).track(work),
    capture: context.screenshots
      ? context.shots.revealCapture({
        view, pageId, retryAttempt: state.screenshotRetryAttempt, stateId: state.stateId, viewport: profile, stressWidth: null, phase: 'focus-check',
        record: (type, payload, capture) => record(type, payload, capture),
      }, revealCount)
      : undefined,
  }));
  // AUD-3（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 6.2 の 4）: ほかの証拠を集め終えた後に、直の focus で隠れたままの項目がある画面
  // だけ、文書の先頭からの通常の Tab の確かめをする（元のフォーカスと位置に戻す）。結果は、このフォーカスの確かめの記録の項目に足す。
  if (checks.ok) {
    // REV-AUD3 の 3 回目の M-1: 直の focus の確かめが見張りで終わった（落ち着かなかった）ビューポートでは、Tab の確かめを始めない（反応なしの待ちを
    // 重ねず、直の focus の戻す処理と重ならない）。
    const directEnded = checks.watchEnded !== undefined || checks.value.items.some((item) => item.unsettled === true);
    const tabbed = directEnded
      ? { ok: false as const }
      : await attempt('focus-check', (signals) => sequentialTab(view, checks.value, signalsOf(signals), context.settleIntervalMs));
    // AUDR2: 走らなかった（見張りで終わった）・Tab の確かめの段が見張りで終わった（期限）ことを、記録に残す。
    const focus: FocusCheckEvidence = tabbed.ok
      ? tabbed.value
      : Object.freeze({ ...checks.value, sequentialTabOutcome: directEnded ? 'WATCH_ENDED' : 'DEADLINE' });
    const dialog = await checkDialogFocusOfView();
    const withRegions = regions?.ok === true ? Object.freeze({ ...focus, scrollableRegions: regions.value }) : focus;
    const payload = dialog.ok ? Object.freeze({ ...withRegions, dialogFocus: dialog.value }) : withRegions;
    record('focus', payload, stageCaptureOf(context.clock, state.stateId, 'focus-check', focusStartedAt));
  }
}
