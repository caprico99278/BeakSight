// PERF-04（設計書 `doc/design/2026-11-26-beaksight-perf-04-parallel-page-audit-benchmark-design.md` 1 章の 3）: 2 つの Run を ID と時刻を除いて意味で比べる部品。
// PERF-05（設計書 `doc/design/2026-11-26-beaksight-perf-05-page-internal-parallel-design.md` 4 章の S1）: viewport・幅・画像・状態 ID の帰属まで比べる。
import { describe, expect, it } from 'vitest';
import type { PageAuditResult } from '../../src/core/contracts.js';
import { compareRunMeanings, runMeaningDifferences, runMeaningOf, type MeaningRun } from '../helpers/run-meaning.js';

const viewport = { status: 'AUDITED', incompleteReasons: [] };

/** 2 つ目のページの帰属を変える指定（既定は Desktop・幅 320・自分の状態）。 */
interface Attribution {
  readonly viewport?: 'desktop' | 'mobile';
  readonly width?: number;
  readonly stateViewport?: 'desktop' | 'mobile';
}

function runOf(ids: readonly [string, string], secondDepth: 'LIGHT' | 'SAME', attribution: Attribution = {}): MeaningRun {
  const [first, second] = ids;
  const page = (pageId: string, pageUrl: string, sameness?: PageAuditResult['sameness']): PageAuditResult => {
    const profile = attribution.viewport ?? 'desktop';
    const width = attribution.width ?? 320;
    const capture = { stateId: `${pageId}:${attribution.stateViewport ?? profile}:1` };
    return {
      pageId,
      pageUrl,
      status: 'AUDITED',
      incompleteReasons: [],
      viewports: { desktop: viewport, mobile: viewport },
      findings: [{ findingId: `F-${pageId}`, pageId, ruleId: 'IMAGE_ALT', viewport: 'desktop', fingerprint: 'fp', groupingKeys: [] }],
      evidence: [
        { evidenceId: `E-${pageId}`, type: 'dom', viewport: 'desktop', capturedAt: `2026-11-26T00:00:0${pageId.length}Z`, payload: {} },
        { evidenceId: `E-${pageId}-s`, type: 'screenshot', viewport: profile, capture,
          payload: { relativePath: `pages/${pageId}/${profile}/stress-${String(width)}/viewport.png`, stressWidth: width } },
        { evidenceId: `E-${pageId}-l`, type: 'layout', viewport: profile, capture, payload: { stressSweep: [{ width, status: 'COMPLETE' }] } },
        { evidenceId: `E-${pageId}-y`, type: 'safety', viewport: profile, payload: { load: { kind: 'STRESS_WIDTH', width, widths: [width] } } },
      ],
      ...(sameness === undefined ? {} : { sameness }),
    } as unknown as PageAuditResult;
  };
  return {
    result: { run: { incompleteReasons: [] }, findings: [] },
    pages: [page(first, 'http://127.0.0.1/a.html'), page(second, 'http://127.0.0.1/b.html', { depth: secondDepth, sameAs: first } as PageAuditResult['sameness'])],
  };
}

describe('PERF-04: the meaning of a Run without IDs and times', () => {
  it('finds no difference between Runs that differ only in IDs and times, and names the page and item that differ', () => {
    const serial = runMeaningOf(runOf(['P-1', 'P-2'], 'LIGHT'));
    expect(runMeaningDifferences(serial, runMeaningOf(runOf(['P-10', 'P-20'], 'LIGHT')))).toEqual([]);
    expect(runMeaningDifferences(serial, runMeaningOf(runOf(['P-1', 'P-2'], 'SAME')))).toEqual([
      'page http://127.0.0.1/b.html depth: "LIGHT" != "SAME"',
    ]);
  });

  it('PERF-05 S1: finds a difference when only the viewport, the width or the state of the Evidence differs', () => {
    const serial = runMeaningOf(runOf(['P-1', 'P-2'], 'LIGHT'));
    const keysOf = (attribution: Attribution): readonly string[] => [...new Set(runMeaningDifferences(serial, runMeaningOf(runOf(['P-1', 'P-2'], 'LIGHT', attribution)))
      .map((difference) => difference.slice(0, difference.indexOf(': '))))];
    expect(keysOf({ viewport: 'mobile' })).toEqual([
      'page http://127.0.0.1/a.html evidenceCounts', 'page http://127.0.0.1/a.html imagePaths', 'page http://127.0.0.1/a.html stressWidths',
      'page http://127.0.0.1/b.html evidenceCounts', 'page http://127.0.0.1/b.html imagePaths', 'page http://127.0.0.1/b.html stressWidths',
    ]);
    expect(keysOf({ width: 768 })).toEqual(keysOf({ viewport: 'mobile' }));
    expect(keysOf({ stateViewport: 'mobile' })).toEqual(['page http://127.0.0.1/a.html evidenceCounts', 'page http://127.0.0.1/b.html evidenceCounts']);
  });
});

// DEF-325（DEF-317 の設計書 5 章）: 片方の Run が使い回し（`reusedFrom`）、もう片方が自分で確かめた候補は、開いた状態の Evidence・入れ子・Safety の snapshot の数と
// 画像の path だけを比べから外す（外した数は残す）。主の候補の結果の理由と指摘は比べ続ける。
describe('DEF-325: a candidate reused in one Run and verified in the other', () => {
  const PAGE = 'P-2';
  const STATE = `${PAGE}:desktop:1:state-1`;
  interface Shape {
    readonly reused: boolean;
    readonly reason?: string;
    readonly finding?: string;
    /** DEF-375: 変わった部分の画像（`OPENED_STATE`）の枚数と、指摘の対象の画像の枚数。 */
    readonly changedParts?: number;
    readonly findingTargets?: number;
  }
  const reveals = (purpose: string, count: number) => Array.from({ length: count }, (_shot, index) => ({
    type: 'screenshot', viewport: 'desktop', capture: { stateId: STATE },
    payload: { relativePath: `pages/${PAGE}/desktop/state-1/reveal-${purpose}-${String(index)}/viewport.png`, reveal: { targets: [{ purpose }] } },
  }));
  const interaction =(candidateId: string, extra: Record<string, unknown>, reason = 'OBSERVABLE_STATE_CHANGED') =>
    ({ type: 'interaction', viewport: 'desktop', capture: { stateId: `${PAGE}:desktop:1` }, payload: { candidateId, status: 'VERIFIED', reason, ...extra } });
  const safety = (kind: 'PAGE_AUDIT' | 'INTERACTION') =>
    ({ type: 'safety', viewport: 'desktop', capture: { stateId: `${PAGE}:desktop:1` }, payload: { load: { kind } } });
  const runOfShape = ({ reused, reason, finding = 'fp', changedParts = 0, findingTargets = 0 }: Shape): MeaningRun => {
    const evidence = reused
      ? [safety('PAGE_AUDIT'), interaction('menu', { reusedFrom: { pageId: 'P-1', evidenceId: 'E-1' } }, reason)]
      : [
        safety('PAGE_AUDIT'),
        interaction('menu', { openedState: { stateId: STATE, structureKey: 's', status: 'AUDITED', duplicateFindingCount: 0 } }, reason),
        { type: 'dom', viewport: 'desktop', capture: { stateId: STATE }, payload: {} },
        { type: 'screenshot', viewport: 'desktop', capture: { stateId: STATE }, payload: { relativePath: `pages/${PAGE}/desktop/state-1/viewport.png` } },
        ...reveals('ELEMENT_OVERLAP', findingTargets),
        ...reveals('OPENED_STATE', changedParts),
        interaction('inner', { pressTrail: [{ candidateId: 'menu', ordinal: 4 }] }),
        safety('INTERACTION'),
        safety('INTERACTION'),
      ];
    return {
      result: { run: { incompleteReasons: [] }, findings: [] },
      pages: [{
        pageId: PAGE, pageUrl: 'http://127.0.0.1/b.html', status: 'AUDITED', incompleteReasons: [], viewports: { desktop: viewport, mobile: viewport },
        findings: [{ findingId: 'F-1', pageId: PAGE, ruleId: 'IMAGE_ALT', viewport: 'desktop', fingerprint: finding, groupingKeys: [] }],
        evidence: evidence.map((record, index) => ({ evidenceId: `E-${String(index)}`, ...record })),
      } as unknown as PageAuditResult],
    };
  };
  const compare = (left: Shape, right: Shape) => compareRunMeanings(runMeaningOf(runOfShape(left)), runMeaningOf(runOfShape(right)));

  it('leaves out only the opened state, the nested candidates and the Safety snapshots of the verified side, and counts them', () => {
    expect(compare({ reused: true }, { reused: false })).toEqual({ differences: [], excluded: 5 });
    expect(compare({ reused: false }, { reused: true })).toEqual({ differences: [], excluded: 5 });
    expect(compare({ reused: false }, { reused: false })).toEqual({ differences: [], excluded: 0 });
  });

  // DEF-375（設計書 2 章の 6）: 変わった部分だけの画像の枚数は比べず、状態の画像と指摘の対象の画像は比べる。
  it('DEF-375: leaves out the number of the images of the changed parts only', () => {
    expect(compare({ reused: false, changedParts: 1 }, { reused: false, changedParts: 3 })).toEqual({ differences: [], excluded: 0 });
    expect(compare({ reused: true }, { reused: false, changedParts: 3 })).toEqual({ differences: [], excluded: 5 });
    expect(compare({ reused: false }, { reused: false, findingTargets: 1 }).differences.map((line) => line.slice(0, line.indexOf(': '))))
      .toEqual(['page http://127.0.0.1/b.html evidenceCounts', 'page http://127.0.0.1/b.html imagePaths']);
  });

  it('still finds a different result reason of the candidate and different findings', () => {
    const keysOf = (shape: Shape): readonly string[] => compare({ reused: true }, shape).differences.map((line) => line.slice(0, line.indexOf(': ')));
    expect(keysOf({ reused: false, reason: 'NO_OBSERVABLE_CHANGE' })).toEqual(['page http://127.0.0.1/b.html interactions']);
    expect(keysOf({ reused: false, finding: 'other' })).toEqual(['page http://127.0.0.1/b.html findings']);
  });

  // DEF-331 の I-2（設計書 `2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` の変更履歴）: 並列（右）で同じ構造の開いた状態が、直列（左）より多く監査された分
  // だけを外す（増える側だけ）。右で減った・どこでも監査されていない・左で多い分は、違いのまま。
  it('DEF-331 I-2: leaves out only what the right Run audited once more of a structure the left Run audited', () => {
    type Opened = 'AUDITED' | 'SAME_STRUCTURE_SEEN';
    const runOfPages = (statuses: readonly Opened[], extra: Record<string, unknown> | null = null): MeaningRun => ({
      result: { run: { incompleteReasons: [] }, findings: [] },
      pages: statuses.map((status, index) => {
        const pageId = `P-${String(index)}`;
        const main = `${pageId}:desktop:1`;
        const state = `${main}:state-1`;
        const audited = status === 'AUDITED';
        const last = index === statuses.length - 1;
        return {
          pageId, pageUrl: `http://127.0.0.1/${String(index)}.html`, status: 'AUDITED', incompleteReasons: [], viewports: { desktop: viewport, mobile: viewport },
          findings: audited ? [{ findingId: 'F', pageId, ruleId: 'A11Y_AXE', viewport: 'desktop', fingerprint: `fp-${String(index)}`, groupingKeys: [], evidenceRefs: [`E-${pageId}-d`] }] : [],
          evidence: [
            { evidenceId: `E-${pageId}-m`, type: 'interaction', viewport: 'desktop', capture: { stateId: main },
              payload: { candidateId: 'menu', status: 'VERIFIED', reason: 'OBSERVABLE_STATE_CHANGED', openedState: { stateId: audited ? state : main, structureKey: 'K', status, duplicateFindingCount: 0 } } },
            { evidenceId: `E-${pageId}-s`, type: 'safety', viewport: 'desktop', capture: { stateId: main }, payload: { load: { kind: 'INTERACTION' } } },
            ...(audited ? [
              { evidenceId: `E-${pageId}-d`, type: 'dom', viewport: 'desktop', capture: { stateId: state }, payload: {} },
              { evidenceId: `E-${pageId}-n`, type: 'interaction', viewport: 'desktop', capture: { stateId: main },
                payload: { candidateId: 'inner', status: 'VERIFIED', reason: 'OBSERVABLE_STATE_CHANGED', pressTrail: [{ candidateId: 'menu', ordinal: 0 }] } },
              { evidenceId: `E-${pageId}-t`, type: 'safety', viewport: 'desktop', capture: { stateId: main }, payload: { load: { kind: 'INTERACTION' } } },
            ] : []),
            ...(last && extra !== null ? [extra] : []),
          ],
        } as unknown as PageAuditResult;
      }),
    });
    const compared = (left: MeaningRun, right: MeaningRun) => compareRunMeanings(runMeaningOf(left), runMeaningOf(right));
    const once = runOfPages(['AUDITED', 'SAME_STRUCTURE_SEEN']);
    const twice = runOfPages(['AUDITED', 'AUDITED']);
    const never = runOfPages(['SAME_STRUCTURE_SEEN', 'SAME_STRUCTURE_SEEN']);
    expect(compared(once, twice)).toEqual({ differences: [], excluded: 3 });
    const places = (left: MeaningRun, right: MeaningRun): readonly string[] => compared(left, right).differences.map((line) => line.slice(0, line.indexOf(': ')));
    const all = (index: number) => ['findings', 'evidenceCounts', 'interactions'].map((item) => `page http://127.0.0.1/${String(index)}.html ${item}`);
    expect(places(twice, once)).toEqual(all(1));
    expect(places(once, never)).toEqual(all(0));
    expect(places(never, once)).toEqual(all(0));
    // 入れ替わり（数が同じ）は違いのまま。外した分のほかの違いも残る。
    expect(places(once, runOfPages(['SAME_STRUCTURE_SEEN', 'AUDITED']))).toEqual([...all(0), ...all(1)]);
    const other = { evidenceId: 'E-x', type: 'dom', viewport: 'desktop', capture: { stateId: 'P-1:desktop:1' }, payload: {} };
    expect(places(once, runOfPages(['AUDITED', 'AUDITED'], other))).toEqual(['page http://127.0.0.1/1.html evidenceCounts']);
  });

  // DEF-390 の 5 章（B）の限界（P=2 で同じ鍵に同時に着くと両方が確かめる。増える側）: 左（直列）が入れ子の候補を別のページの結果で使い回し、右（並列）が自分で押した
  // ときだけ、右の押下の Safety の snapshot と、その押下で開いた状態の記録（入れ子・Evidence・画像・指摘）を外す。逆向きと、右で減った分は違いのまま。
  it('DEF-390 B: leaves out only the opened state of a nested candidate the right Run pressed and the left Run reused', () => {
    type Nested = 'REUSED' | 'PRESSED' | 'PRESSED_WITHOUT_STATE';
    const STATE_2 = `${PAGE}:desktop:1:state-2`;
    const runWith = (nested: Nested): MeaningRun => {
      const more = { candidateId: 'more', status: 'VERIFIED', reason: 'OBSERVABLE_STATE_CHANGED', pressTrail: [{ candidateId: 'opener', ordinal: 0 }] };
      const evidence = [
        safety('PAGE_AUDIT'),
        interaction('opener', { openedState: { stateId: STATE, structureKey: 's', status: 'AUDITED', duplicateFindingCount: 0 } }),
        safety('INTERACTION'),
        { type: 'dom', viewport: 'desktop', capture: { stateId: STATE }, payload: {} },
        ...(nested === 'REUSED' ? [{ type: 'interaction', viewport: 'desktop', capture: { stateId: `${PAGE}:desktop:1` }, payload: { ...more, reusedFrom: { pageId: 'P-1', evidenceId: 'E-1' } } }] : [
          { type: 'interaction', viewport: 'desktop', capture: { stateId: `${PAGE}:desktop:1` }, payload: {
            ...more, ...(nested === 'PRESSED' ? { openedState: { stateId: STATE_2, structureKey: 's2', status: 'AUDITED', duplicateFindingCount: 0 } } : {}) } },
          safety('INTERACTION'),
          ...(nested === 'PRESSED' ? [
            { evidenceId: 'E-label', type: 'dom', viewport: 'desktop', capture: { stateId: STATE_2 }, payload: {} },
            { type: 'screenshot', viewport: 'desktop', capture: { stateId: STATE_2 }, payload: { relativePath: `pages/${PAGE}/desktop/state-2/viewport.png` } },
            { type: 'interaction', viewport: 'desktop', capture: { stateId: `${PAGE}:desktop:1` }, payload: {
              candidateId: 'inner', status: 'NOT_VERIFIABLE', reason: 'NO_OBSERVABLE_CHANGE', pressTrail: [{ candidateId: 'opener', ordinal: 0 }, { candidateId: 'more', ordinal: 1 }] } },
            safety('INTERACTION'),
          ] : []),
        ]),
      ];
      const shape = runOfShape({ reused: false });
      return { ...shape, pages: shape.pages.map((page) => ({
        ...page,
        evidence: evidence.map((record, index) => ({ evidenceId: `E-${String(index)}`, ...record })),
        findings: [...page.findings, ...(nested === 'PRESSED' ? [{ findingId: 'F-2', pageId: PAGE, ruleId: 'A11Y_LABEL', viewport: 'desktop', fingerprint: 'label', groupingKeys: [], evidenceRefs: ['E-label'] }] : [])],
      } as unknown as PageAuditResult)) };
    };
    const compared = (left: Nested, right: Nested) => compareRunMeanings(runMeaningOf(runWith(left)), runMeaningOf(runWith(right)));
    const places = (left: Nested, right: Nested): readonly string[] => compared(left, right).differences.map((line) => line.slice(0, line.indexOf(': ')));
    expect(compared('REUSED', 'PRESSED')).toEqual({ differences: [], excluded: 5 });
    expect(compared('REUSED', 'PRESSED_WITHOUT_STATE')).toEqual({ differences: [], excluded: 1 });
    expect(places('PRESSED', 'REUSED')).toEqual(['findings', 'evidenceCounts', 'imagePaths', 'interactions'].map((item) => `page http://127.0.0.1/b.html ${item}`));
    expect(places('PRESSED', 'PRESSED_WITHOUT_STATE')).toEqual(['findings', 'evidenceCounts', 'imagePaths', 'interactions'].map((item) => `page http://127.0.0.1/b.html ${item}`));
  });

  // DEF-333: 見た構造（`SAME_STRUCTURE_SEEN`）の `openedState.stateId` は主の画面の状態なので、主の画面の Evidence は外さない（本物の違いを隠さない）。
  it('DEF-333: keeps comparing the main screen when the verified side opened only a structure already seen', () => {
    const runWith = (reused: boolean, mainDomCount: number): MeaningRun => {
      const shape = runOfShape({ reused });
      const main = (index: number) => ({ evidenceId: `E-main-${String(index)}`, type: 'dom', viewport: 'desktop', capture: { stateId: `${PAGE}:desktop:1` }, payload: {} });
      const menu = interaction('menu', reused
        ? { reusedFrom: { pageId: 'P-1', evidenceId: 'E-1' } }
        : { openedState: { stateId: `${PAGE}:desktop:1`, structureKey: 's', status: 'SAME_STRUCTURE_SEEN', duplicateFindingCount: 0 } });
      const evidence = [...Array.from({ length: mainDomCount }, (_, index) => main(index)), { evidenceId: 'E-menu', ...menu }, safety('PAGE_AUDIT'), ...(reused ? [] : [safety('INTERACTION')])];
      return { ...shape, pages: shape.pages.map((page) => ({ ...page, evidence } as unknown as PageAuditResult)) };
    };
    const compared = (count: number) => compareRunMeanings(runMeaningOf(runWith(true, 1)), runMeaningOf(runWith(false, count)));
    expect(compared(1)).toEqual({ differences: [], excluded: 1 });
    expect(compared(2).differences.map((line) => line.slice(0, line.indexOf(': ')))).toEqual(['page http://127.0.0.1/b.html evidenceCounts']);
  });
});
