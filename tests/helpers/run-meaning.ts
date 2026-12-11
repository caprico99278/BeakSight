// PERF-04（設計書 `doc/design/2026-11-26-beaksight-perf-04-parallel-page-audit-benchmark-design.md` 1 章の 3）: 2 つの Run の成果物を、ID と時刻を除いて
// 意味で比べる部品（PERF-03 の S13 の比べを寄せた。PERF-10 でも使う）。
// - ページは URL で表し、参照先の ID（`sameAs`・理由の `detail` の Page ID）は URL に置き換える。
// - 比べる物: ページの集合・深さと参照先・ビューポートの状態・未完了の理由・指摘の規則と対象の鍵・Evidence の数・ページの外の指摘。
// - PERF-05 の S1（設計書 `doc/design/2026-11-26-beaksight-perf-05-page-internal-parallel-design.md` 4 章）: Evidence の数は種類 × viewport × 幅 × 状態の印
//   （状態 ID が自分のページと viewport の読み込みか）ごと。画像の相対パスの集合と、幅の走査の幅の列（layout と safety の STRESS_WIDTH）も比べる。
// - 並列で受け持つページが変わりうる物（FRET の窓・通知の枠と、初めて見た枠だけの覆い）は、ページを外した集合で比べる。
// - Run Status は比べない（呼ぶ側が外したページの状態で揺れうる。比べるページの状態はページごとに比べる）。
// - DEF-325（DEF-317 の設計書 5 章）: Interaction の候補の結果の行も比べる。片方の Run が使い回し、もう片方が自分で確かめた候補は、開いた状態の Evidence・入れ子・
//   Safety の snapshot の数と画像の path だけを外し、外した数を `compareRunMeanings` が返す（使い回せるかは前の画面の記録が間に合ったかで決まるため）。
import type { EvidenceRecord, Finding, PageAuditResult } from '../../src/core/contracts.js';
import type { InteractionCandidateIdentity } from '../../src/interaction/discover-candidates.js';
import type { StoredAuditRunResult } from '../../src/orchestration/run-coordinator.js';

/** 並列で受け持つページが変わりうる指摘（ページを外した集合で比べる）。 */
export const PAGE_SHIFTING_RULES: ReadonlySet<string> = new Set([
  'DIALOG_FOCUS_NOT_MOVED', 'DIALOG_FOCUS_NOT_RETURNED', 'DIALOG_NOT_CLOSABLE_BY_KEYBOARD',
  'NOTIFICATION_HANDLED_BEFORE_AUDIT', 'NOTIFICATION_NOT_DISMISSIBLE', 'FIXED_ELEMENT_OCCLUSION',
]);

/** 比べる Run（Run の結果と、読み出したページ）。 */
export interface MeaningRun {
  readonly result: Pick<StoredAuditRunResult, 'findings'> & { readonly run: Pick<StoredAuditRunResult['run'], 'incompleteReasons'> };
  readonly pages: readonly PageAuditResult[];
}

/** 比べの指定。`excludesPage` が真のページ（URL）は比べない（サイト自身の移動で結果が揺れる画面など）。 */
export interface MeaningOptions {
  readonly excludesPage?: (pageUrl: string) => boolean;
}

const groupingOf = (finding: Finding): string => JSON.stringify(finding.groupingKeys ?? []);

/** Evidence の幅（幅の走査の画像・フォーカスの `stressWidth`、幅の読み込みの safety の `width`。主の読み込みは `null`）。 */
function widthOf(record: EvidenceRecord): number | null {
  if (record.type === 'screenshot' || record.type === 'focus') {
    return record.payload.stressWidth ?? null;
  }
  return record.type === 'safety' && record.payload.load.kind === 'STRESS_WIDTH' ? record.payload.load.width : null;
}

/** Evidence の状態 ID が、自分のページと viewport の読み込みのものか（`own`・`other`。状態を持たない Evidence は `-`）。 */
function stateMarkOf(pageId: string, record: EvidenceRecord): string {
  if (record.capture === undefined) {
    return '-';
  }
  return record.capture.stateId.startsWith(`${pageId}:${record.viewport ?? '-'}:`) ? 'own' : 'other';
}

/**
 * DEF-375（設計書 2 章の 6）: 比べる Evidence か。押下で変わった部分だけを写した画像（`reveal` が全部 `OPENED_STATE`）は、時間で変わる部分（回る表示・遅れて出る帯）で
 * 枚数が揺れるので比べない（状態の画像と、指摘の対象の画像は比べる）。
 */
const isCompared = (record: EvidenceRecord): boolean => {
  const targets = record.type === 'screenshot' ? record.payload.reveal?.targets ?? [] : [];
  return targets.length === 0 || targets.some(({ purpose }) => purpose !== 'OPENED_STATE');
};

/** Evidence の数の鍵（`<種類> <viewport> <幅> <状態の印>`）。 */
const evidenceKeyOf = (pageId: string, record: EvidenceRecord): string =>
  `${record.type} ${record.viewport ?? '-'} ${String(widthOf(record) ?? '-')} ${stateMarkOf(pageId, record)}`;

/** 候補を見分ける文字（候補の ID。DEF-335: 同じ ID の候補が 2 つ以上あれば、その中の順番と数も）。 */
const identityTextOf = ({ candidateId, identityOccurrence }: InteractionCandidateIdentity): string =>
  (identityOccurrence === undefined ? candidateId : `${candidateId}#${String(identityOccurrence.position)}/${String(identityOccurrence.count)}`);

/** Interaction の候補の結果の行（`<viewport> <押した並びの候補の ID> <候補の ID> <状態> <理由>`）。 */
const interactionLineOf = (record: Extract<EvidenceRecord, { type: 'interaction' }>): string => {
  const trail = (record.payload.pressTrail ?? []).map(identityTextOf).join('>');
  return `${record.viewport ?? '-'} ${trail === '' ? '-' : trail} ${identityTextOf(record.payload)} ${record.payload.status} ${record.payload.reason}`;
};

/**
 * DEF-325（DEF-317 の設計書 5 章）: 主の画面の Interaction の候補（鍵 `<viewport> <候補の ID>`）ごとの、使い回しの印と、自分で確かめたときだけできる記録（開いた
 * 状態の Evidence・入れ子の候補・Safety の snapshot）の数と画像の path。同じ鍵の候補が 2 つ以上ある画面は、外す対象にしない（`reused` が `null`）。
 */
function reusePartsOf(page: PageAuditResult): Record<string, ReusePart> {
  type InteractionRecord = Extract<EvidenceRecord, { type: 'interaction' }>;
  const interactions = page.evidence.filter((record): record is InteractionRecord => record.type === 'interaction');
  const mains = new Map<string, InteractionRecord[]>();
  for (const record of interactions.filter(({ payload }) => (payload.pressTrail ?? []).length === 0)) {
    const key = `${record.viewport ?? '-'} ${identityTextOf(record.payload)}`;
    mains.set(key, [...(mains.get(key) ?? []), record]);
  }
  return Object.fromEntries([...mains].map(([key, records]): [string, ReusePart] => {
    const [main] = records;
    if (records.length !== 1 || main === undefined) {
      return [key, { reused: null, evidenceCounts: {}, imagePaths: [], interactions: [] }];
    }
    const nested = interactions.filter(({ viewport, payload: { pressTrail: [first] = [] } }) => (
      viewport === main.viewport && first !== undefined && identityTextOf(first) === identityTextOf(main.payload)));
    // DEF-333: 見た構造（`SAME_STRUCTURE_SEEN`）の `stateId` は主の画面の状態なので、外す部分に入れない。
    const states = new Set([main, ...nested].flatMap(({ payload }) => (
      payload.openedState === undefined || payload.openedState.status === 'SAME_STRUCTURE_SEEN' ? [] : [payload.openedState.stateId])));
    const parts = [...nested, ...page.evidence.filter((record) => record.capture !== undefined && states.has(record.capture.stateId) && isCompared(record))];
    const evidenceCounts: Record<string, number> = {};
    const add = (key: string, count: number): void => {
      evidenceCounts[key] = (evidenceCounts[key] ?? 0) + count;
    };
    for (const record of parts) {
      add(evidenceKeyOf(page.pageId, record), 1);
    }
    // 自分で確かめた候補ごとに Safety の snapshot が 1 つ（主の候補と、使い回さなかった入れ子の候補。snapshot の状態 ID はその viewport の読み込み）。
    const snapshots = [main, ...nested].filter(({ payload }) => payload.reusedFrom === undefined).length;
    if (snapshots > 0) {
      add(`safety ${main.viewport ?? '-'} - own`, snapshots);
    }
    return [key, {
      reused: main.payload.reusedFrom !== undefined,
      evidenceCounts,
      imagePaths: parts.flatMap((record) => (record.type === 'screenshot' ? [record.payload.relativePath.split(page.pageId).join('PAGE')] : [])),
      interactions: nested.map(interactionLineOf),
    }];
  }));
}

/**
 * DEF-331 の I-2: ページの開いた状態（操作の記録）ごとの、構造の鍵・監査したか・監査したときだけできる記録（開いた状態の Evidence・入れ子の候補とその Safety の
 * snapshot・その状態の指摘）。同じ押した並びの同じ候補が 2 つ以上あれば、見分けられないので入れない。
 */
function openedPartsOf(page: PageAuditResult): Record<string, OpenedPart> {
  type InteractionRecord = Extract<EvidenceRecord, { type: 'interaction' }>;
  const interactions = page.evidence.filter((record): record is InteractionRecord => record.type === 'interaction');
  const pathOf = ({ payload }: InteractionRecord): readonly string[] => [...(payload.pressTrail ?? []).map(identityTextOf), identityTextOf(payload)];
  const keyOf = (record: InteractionRecord): string => JSON.stringify([record.viewport, ...pathOf(record)]);
  return Object.fromEntries(interactions.flatMap((record): readonly [string, OpenedPart][] => {
    const { openedState, reusedFrom } = record.payload;
    const path = pathOf(record);
    if (interactions.filter((other) => keyOf(other) === keyOf(record)).length !== 1) {
      return [];
    }
    // DEF-390 の 5 章（B）: 別のページの結果を使い回した入れ子の候補は、開いた状態を持たない。開いた状態のない入れ子の候補は、使い回したか自分で押したかの印だけを残す
    // （比べで、左が使い回し右が自分で押した所の Safety の snapshot を外す相手）。
    if (openedState === undefined) {
      return path.length > 1
        ? [[keyOf(record), { structureKey: '', audited: false, reused: reusedFrom !== undefined, evidenceCounts: {}, imagePaths: [], interactions: [], findings: [] }]]
        : [];
    }
    const nested = interactions.filter((other) => other.viewport === record.viewport && pathOf(other).length > path.length && path.every((id, index) => pathOf(other)[index] === id));
    const states = new Set([record, ...nested].flatMap(({ payload }) => (
      payload.openedState === undefined || payload.openedState.status === 'SAME_STRUCTURE_SEEN' ? [] : [payload.openedState.stateId])));
    const own = page.evidence.filter((other) => other.capture !== undefined && states.has(other.capture.stateId) && isCompared(other));
    const ids = new Set<string>(own.map(({ evidenceId }) => evidenceId));
    const evidenceCounts: Record<string, number> = {};
    for (const other of [...nested, ...own]) {
      evidenceCounts[evidenceKeyOf(page.pageId, other)] = (evidenceCounts[evidenceKeyOf(page.pageId, other)] ?? 0) + 1;
    }
    const snapshots = nested.filter(({ payload }) => payload.reusedFrom === undefined).length;
    if (snapshots > 0) {
      const safetyKey = `safety ${record.viewport ?? '-'} - own`;
      evidenceCounts[safetyKey] = (evidenceCounts[safetyKey] ?? 0) + snapshots;
    }
    return [[keyOf(record), {
      structureKey: openedState.structureKey,
      audited: openedState.status !== 'SAME_STRUCTURE_SEEN',
      reused: reusedFrom !== undefined,
      evidenceCounts,
      imagePaths: own.flatMap((other) => (other.type === 'screenshot' ? [other.payload.relativePath.split(page.pageId).join('PAGE')] : [])),
      interactions: nested.map(interactionLineOf),
      findings: page.findings.filter(({ ruleId, evidenceRefs }) => !PAGE_SHIFTING_RULES.has(ruleId) && (evidenceRefs ?? []).some((id) => ids.has(id))).map(findingLineOf),
    }]];
  }));
}

/** 指摘の行（`<規則> <viewport> <fingerprint>`）。 */
const findingLineOf = (finding: Finding): string => `${finding.ruleId} ${finding.viewport ?? '-'} ${finding.fingerprint}`;

/** ID と時刻を除いた Run の意味（比べられる値。`JSON` にできる）。 */
export function runMeaningOf(run: MeaningRun, options: MeaningOptions = {}): RunMeaning {
  const urlOfId = new Map(run.pages.map((page) => [page.pageId as string, page.pageUrl as string]));
  const reasonsOf = (reasons: readonly { readonly code: string; readonly detail: string | null }[]): readonly string[] =>
    reasons.map(({ code, detail }) => `${code} ${detail === null ? '' : urlOfId.get(detail) ?? detail}`).sort();
  const compared = run.pages.filter(({ pageUrl }) => options.excludesPage?.(pageUrl) !== true);
  const sortedPages = [...compared].sort((a, b) => (a.pageUrl < b.pageUrl ? -1 : 1));
  const pages = sortedPages.map((page): PageMeaning => {
    const evidenceCounts: Record<string, number> = {};
    const imagePaths: string[] = [];
    const stressWidths: string[] = [];
    const interactions: string[] = [];
    for (const record of page.evidence.filter(isCompared)) {
      const key = evidenceKeyOf(page.pageId, record);
      evidenceCounts[key] = (evidenceCounts[key] ?? 0) + 1;
      if (record.type === 'interaction') {
        interactions.push(interactionLineOf(record));
      }
      if (record.type === 'screenshot') {
        imagePaths.push(record.payload.relativePath.split(page.pageId).join('PAGE'));
      } else if (record.type === 'layout' && record.payload.stressSweep !== null) {
        stressWidths.push(`layout ${record.viewport ?? '-'} ${record.payload.stressSweep.map(({ width, status }) => `${String(width)}:${status}`).join(',')}`);
      } else if (record.type === 'safety' && record.payload.load.kind === 'STRESS_WIDTH') {
        stressWidths.push(`safety ${record.viewport ?? '-'} ${String(record.payload.load.width)} [${record.payload.load.widths?.join(',') ?? '-'}]`);
      }
    }
    return {
      url: page.pageUrl,
      status: page.status,
      depth: page.sameness?.depth ?? 'FULL',
      sameAs: page.sameness === undefined ? null : urlOfId.get(page.sameness.sameAs) ?? '(unknown)',
      incompleteReasons: reasonsOf(page.incompleteReasons),
      viewports: Object.fromEntries(Object.entries(page.viewports).map(([profile, viewport]) =>
        [profile, { status: viewport.status, incompleteReasons: reasonsOf(viewport.incompleteReasons) }])),
      findings: page.findings.filter(({ ruleId }) => !PAGE_SHIFTING_RULES.has(ruleId))
        .map(findingLineOf).sort(),
      evidenceCounts: Object.fromEntries(Object.entries(evidenceCounts).sort()),
      imagePaths: imagePaths.sort(),
      stressWidths: stressWidths.sort(),
      interactions: interactions.sort(),
    };
  });
  const pageFindings = compared.flatMap((page) => page.findings);
  return {
    runIncompleteReasons: reasonsOf(run.result.run.incompleteReasons),
    pages,
    reuseParts: Object.fromEntries(sortedPages.map((page) => [page.pageUrl, reusePartsOf(page)])),
    openedParts: Object.fromEntries(sortedPages.map((page) => [page.pageUrl, openedPartsOf(page)])),
    shiftingFindings: pageFindings.filter(({ ruleId }) => PAGE_SHIFTING_RULES.has(ruleId))
      .map((finding) => `${finding.ruleId} ${finding.viewport ?? '-'} ${groupingOf(finding)}`).sort(),
    dialogFocusItems: compared.flatMap((page) => page.evidence.flatMap((record) => (record.type === 'focus'
      ? (record.payload.dialogFocus?.items ?? []).map(({ selector, outcome, focusAfterClose }) =>
        `${record.viewport ?? '-'} ${String(record.payload.stressWidth ?? '')} ${selector} ${outcome} ${String(focusAfterClose)}`)
      : []))).sort(),
    runFindings: run.result.findings.filter(({ pageId }) => pageId === null).map((finding) => `${finding.ruleId} ${groupingOf(finding)}`).sort(),
  };
}

/** 1 ページの意味。 */
export interface PageMeaning {
  readonly url: string;
  readonly status: string;
  readonly depth: string;
  readonly sameAs: string | null;
  readonly incompleteReasons: readonly string[];
  readonly viewports: Readonly<Record<string, { readonly status: string; readonly incompleteReasons: readonly string[] }>>;
  readonly findings: readonly string[];
  /** Evidence の数（鍵: `<種類> <viewport> <幅> <状態の印>`。状態の印は `stateMarkOf`）。 */
  readonly evidenceCounts: Readonly<Record<string, number>>;
  /** 画像の相対パスの集合（ページ ID は `PAGE` に置き換える。Origin は含まない）。 */
  readonly imagePaths: readonly string[];
  /** 幅の走査の幅の列（layout の `stressSweep` の幅と状態、幅の読み込みの safety の `width` と `widths`）。 */
  readonly stressWidths: readonly string[];
  /** DEF-325: Interaction の候補の結果の行（`interactionLineOf`。使い回しの印は含まない）。 */
  readonly interactions: readonly string[];
}

/** DEF-325: 主の画面の Interaction の候補の、使い回しの印と、自分で確かめたときだけできる記録（`reusePartsOf`）。 */
export interface ReusePart {
  readonly reused: boolean | null;
  readonly evidenceCounts: Readonly<Record<string, number>>;
  readonly imagePaths: readonly string[];
  readonly interactions: readonly string[];
}

/** DEF-331 の I-2: 開いた状態 1 つの、監査したときだけできる記録（`openedPartsOf`）。 */
export interface OpenedPart {
  readonly structureKey: string;
  readonly audited: boolean;
  /** DEF-390 の 5 章（B）: 別のページの結果を使い回した記録か。 */
  readonly reused: boolean;
  readonly evidenceCounts: Readonly<Record<string, number>>;
  readonly imagePaths: readonly string[];
  readonly interactions: readonly string[];
  readonly findings: readonly string[];
}

/** Run の意味。 */
export interface RunMeaning {
  /** DEF-331 の I-2: ページ（URL）ごと、開いた状態（押した並びの鍵）ごとの `OpenedPart`（それ自体は比べない）。 */
  readonly openedParts: Readonly<Record<string, Readonly<Record<string, OpenedPart>>>>;
  readonly runIncompleteReasons: readonly string[];
  readonly pages: readonly PageMeaning[];
  /** DEF-325: ページ（URL）ごと、主の画面の候補（`<viewport> <候補の ID>`）ごとの `ReusePart`（それ自体は比べない）。 */
  readonly reuseParts: Readonly<Record<string, Readonly<Record<string, ReusePart>>>>;
  readonly shiftingFindings: readonly string[];
  readonly dialogFocusItems: readonly string[];
  readonly runFindings: readonly string[];
}

/** 2 つの意味の比べの結果（違いの一覧と、DEF-325 の狭い例外で比べから外した Evidence の数）。 */
export interface RunMeaningComparison {
  readonly differences: readonly string[];
  readonly excluded: number;
}

/**
 * DEF-325（DEF-317 の設計書 5 章）: 片方の Run が使い回し、もう片方が自分で確かめた候補について、確かめた側のページから、開いた状態の Evidence・入れ子の候補・
 * Safety の snapshot の数と画像の path を除く（主の候補の結果の行と指摘は残す）。除いた Evidence の数を返す。
 */
function withoutReuseDivergence(page: PageMeaning, own: Readonly<Record<string, ReusePart>>, other: Readonly<Record<string, ReusePart>>): { page: PageMeaning; excluded: number } {
  const evidenceCounts: Record<string, number> = { ...page.evidenceCounts };
  const images = [...page.imagePaths];
  const interactions = [...page.interactions];
  let excluded = 0;
  const removeOne = (list: string[], value: string): void => {
    const index = list.indexOf(value);
    if (index >= 0) {
      list.splice(index, 1);
    }
  };
  for (const [key, part] of Object.entries(own)) {
    if (part.reused !== false || other[key]?.reused !== true) {
      continue;
    }
    for (const [countKey, count] of Object.entries(part.evidenceCounts)) {
      const left = (evidenceCounts[countKey] ?? 0) - count;
      excluded += count;
      if (left > 0) {
        evidenceCounts[countKey] = left;
      } else {
        delete evidenceCounts[countKey];
      }
    }
    part.imagePaths.forEach((path) => removeOne(images, path));
    part.interactions.forEach((line) => removeOne(interactions, line));
  }
  return { page: { ...page, evidenceCounts, imagePaths: images, interactions }, excluded };
}

/** Run で監査した構造の鍵ごとの回数。 */
const auditedStructuresOf = (meaning: RunMeaning): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const { structureKey, audited } of Object.values(meaning.openedParts).flatMap((parts) => Object.values(parts))) {
    if (audited) counts.set(structureKey, (counts.get(structureKey) ?? 0) + 1);
  }
  return counts;
};

/**
 * DEF-331 の I-2（設計書 `2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` の変更履歴）: 左の Run が監査した構造を、右の Run（並列）が余分に監査した分
 * （左の同じ所は `SAME_STRUCTURE_SEEN`。余分の数 `extras` まで）の記録と指摘を、右のページから除く。増える側だけ。除いたページの画像は、状態の番号がずれるので番号を除く。
 * DEF-390 の 5 章（B）の限界（P=2 で同じ鍵に同時に着くと両方が確かめる）: 左が入れ子の候補を別のページの結果で使い回し、右が同じ所を自分で押した
 * ときも、右の押下の Safety の snapshot と、開いた状態を監査したならその記録と指摘を除く（押下の結果の行は残す。左だけにある記録は除かない）。
 */
function withoutExtraOpened(
  page: PageMeaning,
  own: Readonly<Record<string, OpenedPart>>,
  other: Readonly<Record<string, OpenedPart>>,
  extras: Map<string, number>,
): { page: PageMeaning; excluded: number } {
  const evidenceCounts: Record<string, number> = { ...page.evidenceCounts };
  const lists = { imagePaths: [...page.imagePaths], interactions: [...page.interactions], findings: [...page.findings] };
  const removed: string[][] = [];
  let excluded = 0;
  for (const [key, part] of Object.entries(own)) {
    const path = JSON.parse(key) as string[];
    const left = other[key];
    const extra = extras.get(part.structureKey) ?? 0;
    const reusedOnLeft = !part.reused && left?.reused === true && path.length > 2;
    if (left === undefined || (!reusedOnLeft && (!part.audited || left.audited || left.structureKey !== part.structureKey || extra <= 0))
      || removed.some((outer) => outer.every((id, index) => path[index] === id))) {
      continue;
    }
    if (reusedOnLeft) {
      const safetyKey = `safety ${String(path[0])} - own`;
      const rest = (evidenceCounts[safetyKey] ?? 0) - 1;
      excluded += 1;
      if (rest > 0) {
        evidenceCounts[safetyKey] = rest;
      } else {
        delete evidenceCounts[safetyKey];
      }
    } else {
      extras.set(part.structureKey, extra - 1);
    }
    removed.push(path);
    for (const [countKey, count] of Object.entries(part.evidenceCounts)) {
      const rest = (evidenceCounts[countKey] ?? 0) - count;
      excluded += count;
      if (rest > 0) {
        evidenceCounts[countKey] = rest;
      } else {
        delete evidenceCounts[countKey];
      }
    }
    for (const name of ['imagePaths', 'interactions', 'findings'] as const) {
      for (const line of part[name]) {
        const index = lists[name].indexOf(line);
        if (index >= 0) lists[name].splice(index, 1);
      }
    }
  }
  return { page: { ...page, evidenceCounts, ...lists }, excluded };
}

/** 画像の path から、開いた状態の番号を除く（`withoutExtraOpened` で除いたページだけ）。 */
const withoutStateNumbers = (page: PageMeaning): PageMeaning => ({ ...page, imagePaths: page.imagePaths.map((path) => path.replace(/\/state-\d+\//u, '/state/')).sort() });

/**
 * 2 つの意味の違いの一覧（同じなら空）。ページは URL で突き合わせ、片方にしかないページ・項目ごとの違いを 1 行ずつ返す（行の形: `<場所>: <左> != <右>`）。
 * DEF-325 の狭い例外（`withoutReuseDivergence`）を当て、外した数は `compareRunMeanings` が返す。
 */
export function runMeaningDifferences(left: RunMeaning, right: RunMeaning): readonly string[] {
  return compareRunMeanings(left, right).differences;
}

/** `runMeaningDifferences` と同じ比べで、DEF-325 の狭い例外と DEF-331 の I-2 の余分な監査（左が直列、右が並列）で外した Evidence の数も返す。 */
export function compareRunMeanings(left: RunMeaning, right: RunMeaning): RunMeaningComparison {
  let excluded = 0;
  const differences: string[] = [];
  const show = (value: unknown): string => JSON.stringify(value);
  const compare = (where: string, a: unknown, b: unknown): void => {
    if (show(a) !== show(b)) {
      differences.push(`${where}: ${show(a)} != ${show(b)}`);
    }
  };
  compare('runIncompleteReasons', left.runIncompleteReasons, right.runIncompleteReasons);
  // 左も監査した構造のうち、右が余分に監査した回数（左が監査していない構造・右が少ない構造は 0）。
  const leftAudited = auditedStructuresOf(left);
  const extras = new Map([...auditedStructuresOf(right)].map(([key, count]): [string, number] => [key, leftAudited.has(key) ? count - (leftAudited.get(key) ?? 0) : 0]));
  const rightPages = new Map(right.pages.map((page) => [page.url, page]));
  const leftUrls = new Set(left.pages.map(({ url }) => url));
  for (const page of left.pages) {
    const other = rightPages.get(page.url);
    if (other === undefined) {
      differences.push(`page ${page.url}: only in the left Run`);
      continue;
    }
    const leftParts = left.reuseParts[page.url] ?? {};
    const rightParts = right.reuseParts[page.url] ?? {};
    const a = withoutReuseDivergence(page, leftParts, rightParts);
    const b = withoutReuseDivergence(other, rightParts, leftParts);
    const extra = withoutExtraOpened(b.page, right.openedParts[page.url] ?? {}, left.openedParts[page.url] ?? {}, extras);
    excluded += a.excluded + b.excluded + extra.excluded;
    const [leftPage, rightPage] = extra.excluded > 0 ? [withoutStateNumbers(a.page), withoutStateNumbers(extra.page)] : [a.page, extra.page];
    for (const key of Object.keys(leftPage) as (keyof PageMeaning)[]) {
      compare(`page ${page.url} ${key}`, leftPage[key], rightPage[key]);
    }
  }
  for (const page of right.pages.filter(({ url }) => !leftUrls.has(url))) {
    differences.push(`page ${page.url}: only in the right Run`);
  }
  compare('shiftingFindings', left.shiftingFindings, right.shiftingFindings);
  compare('dialogFocusItems', left.dialogFocusItems, right.dialogFocusItems);
  compare('runFindings', left.runFindings, right.runFindings);
  return { differences, excluded };
}
