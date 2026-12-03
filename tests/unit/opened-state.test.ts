// COV-4 の区切り 3（網羅の設計書 3.2 の 6。設計者の判断 2026-11-10）: 見るだけの点検の操作で開いた状態の監査の、ブラウザを使わない部品。
// - 開いた状態の状態 ID（`<読み込みの状態 ID>:state-<番号>`）と、画像の置き場（`…/<viewport>/state-<番号>/viewport.png`）。
// - 開いた状態の構造の鍵（ページの構造の鍵の入力に、開いた窓・区画と、押した候補の識別を足したもの）。同じ構造の鍵の状態は、Run の全体で 1 回だけ監査する。
//   見た鍵の集合は checkpoint（frontier の書き出し）に残す。前の版の checkpoint は空の集合として読む。
// - 開いた状態の記録だけで評価した指摘のうち、開く前の画面と fingerprint が同じものは除き、除いた数を数える。
// - 操作で文書が替わらずに URL が変わったら、path が変われば SPA_ROUTE、query だけなら QUERY_CHANGE の辺にする。
// - 表示用モデルが、開いた状態の数（監査した・同じ構造で監査しなかった）と、除いた指摘の数を数え、バンドルの summary に出す。
import { describe, expect, it } from 'vitest';
import { screenshotRelativePath } from '../../src/core/artifact-layout.js';
import { EVIDENCE_STATE_ID_PATTERN, evidenceStateIdOf, type Finding } from '../../src/core/contracts.js';
import { INTERACTION_NOT_VERIFIABLE_REASON_CODES, type InteractionEvidence } from '../../src/core/evidence-types.js';
import { INTERACTION_REASON_DESCRIPTIONS } from '../../src/presentation/messages.js';
import { createPageId, createSha256Fingerprint } from '../../src/core/ids.js';
import { auditPageOutcomeOf, auditPageStructureKeyOf, openedCandidateKeyOf, openedStateShapeOf, openedStateStructureKeyOf } from '../../src/orchestration/audit-page-structure.js';
import { CrawlFrontier, type StoredCrawlFrontierSnapshot } from '../../src/orchestration/crawl-frontier.js';
import { IdAllocator } from '../../src/orchestration/id-allocator.js';
import { findingsNotInBase, nestedCheckRepeatsMainScreen, openedPressExpandKeyOf, openedStateRepeatsOwnTrail } from '../../src/orchestration/opened-state.js';
import { buildReportViewModel } from '../../src/report/view-model.js';
import type { InteractionCandidate } from '../../src/safety/interaction-policy.js';
import { PAGE_1, auditRun, dom, finding, fixtureUrl, interaction as interactionRecord, page, record } from '../helpers/audit-run-fixture.js';

/** 操作の記録（見本の `interaction` に、区切り 3 の欄を足したもの）。 */
const interaction = (overrides: Partial<InteractionEvidence>, sequence = 90): InteractionEvidence => ({
  ...interactionRecord(sequence, PAGE_1, 'VERIFIED', null).payload,
  ...overrides,
});

describe('COV-4 part 3: the opened states', () => {
  it('names the opened state and its screenshot place', () => {
    const stateId = evidenceStateIdOf(PAGE_1, 'desktop', 1, 2);
    expect(stateId).toBe(`${PAGE_1}:desktop:1:state-2`);
    expect(EVIDENCE_STATE_ID_PATTERN.test(stateId)).toBe(true);
    expect(EVIDENCE_STATE_ID_PATTERN.test(evidenceStateIdOf(PAGE_1, 'mobile', 1))).toBe(true);
    expect(screenshotRelativePath(PAGE_1, 'desktop', 'VIEWPORT', null, null, false, null, 2)).toBe(`pages/${PAGE_1}/desktop/state-2/viewport.png`);
  });

  it('keys the opened state by its structure, the opened region and the pressed candidates, not by its text', () => {
    const base = dom(1, PAGE_1, 'desktop', '本文', { headings: [{ level: 1, text: '見出し', truncated: false } as never] });
    const otherText = dom(2, PAGE_1, 'desktop', '別の本文', { headings: [{ level: 1, text: '別の見出し', truncated: false } as never] });
    const url = fixtureUrl('/');
    const opened = openedStateStructureKeyOf(base.payload, url, ['IC-tab']);
    expect(opened).toBe(openedStateStructureKeyOf(otherText.payload, url, ['IC-tab']));
    expect(opened).not.toBe(openedStateStructureKeyOf(base.payload, url, ['IC-menu']));
    expect(opened).not.toBe(auditPageStructureKeyOf(page(PAGE_1, '/', 'AUDITED', [base])));
  });

  it('drops the opened-state findings that the screen before opening already had, and counts them', () => {
    const before = [finding(1, 'ERROR', 'ACCESSIBILITY', PAGE_1, [], { fingerprint: createSha256Fingerprint('same') })];
    const opened: Finding[] = [
      finding(2, 'ERROR', 'ACCESSIBILITY', PAGE_1, [], { fingerprint: createSha256Fingerprint('same') }),
      finding(3, 'ERROR', 'ACCESSIBILITY', PAGE_1, [], { fingerprint: createSha256Fingerprint('new') }),
    ];
    const result = findingsNotInBase(before, opened);
    expect(result.kept.map(({ findingId }) => findingId)).toEqual([opened[1]?.findingId]);
    expect(result.droppedCount).toBe(1);
  });

  it('accepts each opened structure once in the Run, keeps the seen keys in the checkpoint, and reads an earlier checkpoint as empty', () => {
    const frontier = new CrawlFrontier(undefined, new IdAllocator());
    const key = createSha256Fingerprint('opened-structure');
    expect(frontier.acceptOpenedStructure(key)).toBe(true);
    expect(frontier.acceptOpenedStructure(key)).toBe(false);
    const stored = JSON.parse(JSON.stringify(frontier.snapshot())) as StoredCrawlFrontierSnapshot;
    expect(stored.openedStructureKeys).toEqual([key]);
    const options = { maxDepth: undefined, allocator: new IdAllocator(), allowedQueryParameters: new Set<string>(), requeueSkipReasonCodes: new Set<never>() };
    expect(CrawlFrontier.restore(stored, options).acceptOpenedStructure(key)).toBe(false);
    const { openedStructureKeys: _keys, ...earlier } = stored;
    expect(CrawlFrontier.restore(earlier, options).acceptOpenedStructure(key)).toBe(true);
  });

  it('makes SPA_ROUTE and QUERY_CHANGE edges from the URL after an interaction', () => {
    const result = page(PAGE_1, '/list', 'AUDITED', [
      record('interaction', 1, PAGE_1, 'desktop', interaction({ postInteractionUrl: fixtureUrl('/list/detail') })),
      record('interaction', 2, PAGE_1, 'desktop', interaction({ postInteractionUrl: fixtureUrl('/list?tab=2') })),
      record('interaction', 3, PAGE_1, 'desktop', interaction({ postInteractionUrl: fixtureUrl('/list') })),
    ]);
    expect(auditPageOutcomeOf(result).edges).toEqual([
      { kind: 'SPA_ROUTE', url: fixtureUrl('/list/detail') },
      { kind: 'QUERY_CHANGE', url: fixtureUrl('/list?tab=2') },
    ]);
  });

  // 入れ子の開いた状態（設計者の判断 2026-11-10）: 開いた状態の中の候補は、（その状態の構造の鍵、候補の ID、順番）がまだ見ていない組だけを押す。押した組は
  // checkpoint に残し、前の版の checkpoint は空として読む。押し直しが再現しなければ `TRAIL_NOT_REPRODUCED`。
  it('accepts each press of an opened state once, keeps the pressed pairs in the checkpoint, and reads an earlier checkpoint as empty', () => {
    const frontier = new CrawlFrontier(undefined, new IdAllocator());
    const press = { structureKey: createSha256Fingerprint('state'), candidateId: 'IC-tab', ordinal: 0 };
    expect(frontier.acceptOpenedPress(press)).toBe(true);
    expect(frontier.acceptOpenedPress(press)).toBe(false);
    expect(frontier.acceptOpenedPress({ ...press, ordinal: 1 })).toBe(true);
    const stored = JSON.parse(JSON.stringify(frontier.snapshot())) as StoredCrawlFrontierSnapshot;
    expect(stored.openedPresses).toEqual([press, { ...press, ordinal: 1 }]);
    const options = { maxDepth: undefined, allocator: new IdAllocator(), allowedQueryParameters: new Set<string>(), requeueSkipReasonCodes: new Set<never>() };
    expect(CrawlFrontier.restore(stored, options).acceptOpenedPress(press)).toBe(false);
    const { openedPresses: _presses, ...earlier } = stored;
    expect(CrawlFrontier.restore(earlier, options).acceptOpenedPress(press)).toBe(true);
  });

  // DEF-331（設計書 2.1 の 3）: 開いた状態で変わったとみなす状態の事実は 5 つ。同じ ID の候補が主の画面に 2 つ以上あれば、すべてが同じときだけ同じとみなす。
  it.each(['ariaExpanded', 'ariaSelected', 'visible', 'disabled', 'controlledVisible'] as const)('DEF-331: a different %s in the opened state is another state', (field) => {
    const main = { candidateId: 'x', ariaExpanded: null, ariaSelected: null, visible: true, disabled: false, controlledVisible: null, boundingBox: 1 } as never as InteractionCandidate;
    const changed = { ...main, [field]: field === 'visible' ? false : field.startsWith('aria') ? 'true' : true } as InteractionCandidate;
    const check = interaction({ candidateId: 'x' });
    const repeats = (candidate: InteractionCandidate, mainCandidates: readonly InteractionCandidate[], mainChecks: readonly InteractionEvidence[]): boolean =>
      nestedCheckRepeatsMainScreen({ candidate, trail: [{ candidateId: 'a', ordinal: 0 }], mainCandidates, mainChecks });
    expect(repeats({ ...main, boundingBox: 2 } as never, [main], [check])).toBe(true);
    expect(repeats(changed, [main], [check])).toBe(false);
    expect(repeats(main, [main, changed], [check, check])).toBe(false);
    expect(repeats(main, [main, main], [check])).toBe(false);
  });

  // DEF-335 の I-1: 開く中身（制御先の文の digest）が違えば別の候補。中身が分からない（`null`）候補は、読み込んだときからあった要素のときだけ繰り返しとみなす。
  it('DEF-335 I-1: never repeats a candidate with another content, or an unknown content that appeared after the press', () => {
    const of = (controlledContentDigest: string | null | undefined, ariaControls: string) => ({
      candidateId: 'x', ariaExpanded: null, ariaSelected: null, visible: true, disabled: false, controlledVisible: null, ariaControls,
      ...(controlledContentDigest === undefined ? {} : { controlledContentDigest }),
    }) as never as InteractionCandidate;
    const repeats = (candidate: InteractionCandidate, main: InteractionCandidate, loadedControls: ReadonlySet<string> = new Set()): boolean => nestedCheckRepeatsMainScreen({
      candidate, trail: [{ candidateId: 'a', ordinal: 0 }], mainCandidates: [main], mainChecks: [interaction({ candidateId: 'x' })], loadedControls,
    });
    expect(repeats(of('A', ':r7:'), of('A', ':r1:'))).toBe(true);
    expect(repeats(of('B', ':r7:'), of('A', ':r1:'))).toBe(false);
    expect(repeats(of(undefined, 'p'), of(undefined, 'p'))).toBe(true);
    expect(repeats(of(null, ':r7:'), of(null, ':r1:'))).toBe(false);
    expect(repeats(of(null, ':r7:'), of(null, ':r1:'), new Set([':r7:']))).toBe(true);
    expect(repeats(of(null, ':r7:'), of('A', ':r1:'), new Set([':r7:']))).toBe(false);
    expect(openedCandidateKeyOf(of('A', ':r1:'))).not.toBe(openedCandidateKeyOf(of('B', ':r1:')));
    expect(openedCandidateKeyOf(of(undefined, 'p'))).toBe('x');
  });

  // REV-338 2 回目の I-1: 採番の id を持つ候補（中身の分からないものを含む）の押す組は、最後に押した候補と画面（query の値を含む URL）でも見分ける。ほかの候補は今のまま。
  it('REV-338 I-1: tells the press of a candidate with a generated id apart by the last press and the URL of the screen', () => {
    const replayKey = createSha256Fingerprint('replay');
    const keyOf = (ariaControls: string | null, last: string, query: string, position?: number) => openedPressExpandKeyOf({
      replayKey, candidate: { ariaControls }, url: fixtureUrl(`/p?id=${query}`),
      trail: [{ candidateId: 'x', ordinal: 0 }, { candidateId: last, ordinal: 1, ...(position === undefined ? {} : { identityOccurrence: { position, count: 2 } }) }],
    });
    const generated = [['B', '1'], ['C', '1'], ['B', '2']].map(([last, query]) => keyOf('radix-:r1:', last ?? '', query ?? ''));
    expect(new Set([replayKey, ...generated, keyOf('radix-:r1:', 'B', '1', 2)]).size).toBe(5);
    expect(keyOf('radix-:r9:', 'B', '1')).toBe(generated[0]);
    for (const ariaControls of [null, 'panel']) {
      expect([keyOf(ariaControls, 'B', '1'), keyOf(ariaControls, 'C', '2')]).toEqual([replayKey, replayKey]);
    }
  });

  // DEF-341: 自分の押した並びの中で、同じボタンを押して前の開いた状態と同じ形になったら、それ以上は広げない。違うボタンで開いた状態（入れ子のメニュー）は広げる。
  it('DEF-341: ends at the state of the same shape that the same button opened again on its own way', () => {
    const named = (accessibleName: string, ariaControls: string | null = null) => ({ candidateId: accessibleName, accessibleName, tagName: 'button', role: null, ariaControls, type: 'button' }) as never as InteractionCandidate;
    const step = (shape: string, pressed: string, after: string | null = pressed) => ({ shape, pressed: named(pressed), after: after === null ? null : named(after) });
    const add = step('X', '増やす');
    expect(openedStateRepeatsOwnTrail([], add)).toBe(false);
    expect(openedStateRepeatsOwnTrail([add], step('X', '増やす'))).toBe(true);
    expect(openedStateRepeatsOwnTrail([add, step('Y', '増やす')], step('Y', '増やす'))).toBe(true);
    // 押したボタン自身の名前が変わる（押した後の名前・数字の型）。
    expect(openedStateRepeatsOwnTrail([step('X', '赤', '青')], step('X', '青', '黄'))).toBe(true);
    expect(openedStateRepeatsOwnTrail([step('X', '残り 9 件')], step('X', '残り 8 件'))).toBe(true);
    // 形が違う・違うボタン・名前のほかの見分けが違うなら広げる。
    expect(openedStateRepeatsOwnTrail([add], step('Y', '増やす'))).toBe(false);
    expect(openedStateRepeatsOwnTrail([step('X', 'メニュー')], step('X', '衣類'))).toBe(false);
    expect(openedStateRepeatsOwnTrail([add], { ...add, pressed: named('増やす', 'panel') })).toBe(false);
  });

  it('DEF-341: makes the shape of an opened state without the names, the counts and the numbers of the candidates and headings', () => {
    const domOf = (...texts: readonly string[]) => dom(1, PAGE_1, 'desktop', '本文', { headings: texts.map((text) => ({ level: 2, text, truncated: false }) as never) }).payload;
    const candidateOf = (name: string, overrides: Partial<InteractionCandidate> = {}) => ({
      candidateId: name, accessibleName: name, tagName: 'button', role: null, type: 'button', href: null, hrefKind: 'NONE', formAssociated: false, formMethod: null, formAction: null,
      download: false, destructiveAction: false, disabled: false, visible: true, ...overrides,
    }) as InteractionCandidate;
    const shapeOf = (headings: readonly string[], ...candidates: readonly InteractionCandidate[]): string => openedStateShapeOf(domOf(...headings), fixtureUrl('/'), candidates);
    const base = shapeOf(['結果 3 件'], candidateOf('行 1'));
    expect(shapeOf(['結果 12 件', '結果 4 件'], candidateOf('別'), candidateOf('行 2', { ariaControls: 'p2', controlledContentDigest: 'B' }))).toBe(base);
    expect(shapeOf(['手続き'], candidateOf('行 1'))).not.toBe(base);
    expect(shapeOf(['結果 3 件'], candidateOf('行 1'), candidateOf('行 2', { visible: false }))).not.toBe(base);
  });

  // REV-338 の I-1: 押す組は広げる鍵で受け付け、持ち主は開いた状態の構造の鍵で見る（文が変わる画面の読み直しでは、受け付けたときの構造の持ち主なら押し直せる）。
  it('REV-338 I-1: accepts a press once for the expansion key, and lets the owner of the structure press again at its reread', () => {
    const frontier = new CrawlFrontier(undefined, new IdAllocator());
    const workOf = (order: number, revisit: number | null = null) => ({ pageId: PAGE_1, order, pass: 1, revisit });
    const [expandKey, before, after] = ['expand', 'before', 'after'].map((name) => createSha256Fingerprint(name)) as [string, string, string];
    const press = (structureKey: string) => ({ structureKey, expandKey, candidateId: 'IC-tab', ordinal: 0 });
    frontier.acceptOpenedStructure(before, workOf(0));
    frontier.acceptOpenedStructure(after, workOf(0));
    expect([frontier.acceptOpenedPress(press(before), workOf(0)), frontier.acceptOpenedPress(press(after), workOf(0))]).toEqual([true, false]);
    frontier.confirmOpenedReservations(workOf(0));
    expect([frontier.acceptOpenedPress(press(after), { pageId: createPageId(9), order: 1, pass: 1, revisit: null }), frontier.snapshot().openedPresses]).toEqual([false, [press(before)]]);
    const stored = JSON.parse(JSON.stringify(frontier.snapshot())) as StoredCrawlFrontierSnapshot;
    const restored = CrawlFrontier.restore(stored, { maxDepth: undefined, allocator: new IdAllocator(), allowedQueryParameters: new Set<string>(), requeueSkipReasonCodes: new Set<never>() });
    expect(restored.acceptOpenedPress(press(after))).toBe(false);
    // 読み直し: 文が変わって別の構造になっても、前に受け付けた構造の持ち主なので押し直せる。受け付け直した組は残る。
    const changed = createSha256Fingerprint('changed');
    frontier.acceptOpenedStructure(changed, workOf(2, 1));
    expect([frontier.acceptOpenedPress(press(changed), workOf(2, 1)), frontier.acceptOpenedPress(press(changed), workOf(2, 1))]).toEqual([true, false]);
    frontier.confirmOpenedReservations(workOf(2, 1));
    expect(frontier.snapshot().openedPresses).toEqual([press(changed)]);
    expect(frontier.snapshot().openedStructureKeys).toEqual([changed]);
  });

  // DEF-335: 同じ ID の候補は、順番と数で見分ける（数が違えば、開いた先で増えた物かもしれないので確かめる。押した並びは同じ順番の候補だけ）。
  it('DEF-335: tells the candidates of the same ID apart by their position and count', () => {
    const mainOf = (position?: number, count = 2) => ({
      candidateId: 'x', ariaExpanded: null, ariaSelected: null, visible: true, disabled: false, controlledVisible: null,
      ...(position === undefined ? {} : { identityOccurrence: { position, count } }),
    }) as never as InteractionCandidate;
    const checkOf = (position?: number) => interaction({ candidateId: 'x', ...(position === undefined ? {} : { identityOccurrence: { position, count: 2 } }) });
    const repeats = (candidate: InteractionCandidate, mainCandidates: readonly InteractionCandidate[], mainChecks: readonly InteractionEvidence[], pressed = 'a', pressedAt = 1): boolean =>
      nestedCheckRepeatsMainScreen({
        candidate, trail: [{ candidateId: pressed, ordinal: 0, identityOccurrence: { position: pressedAt, count: 2 } }], mainCandidates, mainChecks,
      });
    const [mains, checks] = [[mainOf(1), mainOf(2)], [checkOf(1), checkOf(2)]];
    expect(repeats(mainOf(2), mains, checks)).toBe(true);
    expect(repeats(mainOf(2), mains, checks, 'x', 1)).toBe(true);
    expect(repeats(mainOf(2), mains, checks, 'x', 2)).toBe(false);
    expect(repeats(mainOf(2, 3), mains, checks)).toBe(false);
    expect(repeats(mainOf(2), [mainOf()], [checkOf()])).toBe(false);
    expect(repeats(mainOf(), mains, checks)).toBe(false);
    // Mobile で確かめた同じ ID の候補が一部だけなら、同じ順番の候補がなければ確かめる。
    expect(repeats(mainOf(2), [mainOf(1)], [checkOf(1)])).toBe(false);
  });

  // PERF-03 の S7: 作業の予約は、ほかの作業に同じ鍵・組を渡さないが、保存には確定したものだけ。外した（作り直しの）予約は後の作業が取れる。
  it('PERF-03 S7: reserves opened structures and presses per work, saves only the confirmed ones, and frees released ones', () => {
    const frontier = new CrawlFrontier(undefined, new IdAllocator());
    const workOf = (order: number) => ({ pageId: PAGE_1, order, pass: 1, revisit: null });
    const kept = createSha256Fingerprint('kept');
    const redone = createSha256Fingerprint('redone');
    const press = { structureKey: kept, candidateId: 'IC-tab', ordinal: 0 };
    expect(frontier.acceptOpenedStructure(kept, workOf(0))).toBe(true);
    expect(frontier.acceptOpenedPress(press, workOf(0))).toBe(true);
    expect(frontier.acceptOpenedStructure(redone, workOf(1))).toBe(true);
    expect(frontier.acceptOpenedStructure(kept, workOf(1))).toBe(false);
    expect(frontier.acceptOpenedPress(press, workOf(1))).toBe(false);
    expect(frontier.snapshot()).toMatchObject({ openedStructureKeys: [], openedPresses: [] });
    frontier.confirmOpenedReservations(workOf(0));
    frontier.releaseOpenedReservations(workOf(1));
    expect(frontier.snapshot()).toMatchObject({ openedStructureKeys: [kept], openedPresses: [press] });
    expect(frontier.acceptOpenedStructure(redone, workOf(2))).toBe(true);
    expect(frontier.acceptOpenedStructure(kept, workOf(2))).toBe(false);
  });

  // I-2（設計書 `2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` の変更履歴）: 前の作業は、後の作業の予約があっても受け付ける（後の作業は、前の作業の
  // 予約を今どおり受け付けない）。二重に持った鍵は、片方の確定・解放で失われず、二人とも持ち主になる。受け付けなかった後の作業は、前の作業が外せば照らしが合わない。
  it('I-2: lets an earlier work take what a later work reserved, and keeps a doubly held key until both give it up', () => {
    const frontier = new CrawlFrontier(undefined, new IdAllocator());
    const workOf = (order: number, revisit: number | null = null, page = order) => ({ pageId: createPageId(page + 1), order, pass: 1, revisit });
    const [both, refused] = ['both', 'refused'].map((name) => createSha256Fingerprint(name)) as [string, string];
    const press = { structureKey: both, candidateId: 'IC-tab', ordinal: 0 };
    expect([frontier.acceptOpenedStructure(both, workOf(2)), frontier.acceptOpenedPress(press, workOf(2))]).toEqual([true, true]);
    expect([frontier.acceptOpenedStructure(both, workOf(1)), frontier.acceptOpenedPress(press, workOf(1))]).toEqual([true, true]);
    expect([frontier.acceptOpenedStructure(both, workOf(1)), frontier.acceptOpenedPress(press, workOf(1))]).toEqual([false, false]);
    expect([frontier.acceptOpenedStructure(both, workOf(3)), frontier.acceptOpenedPress(press, workOf(3))]).toEqual([false, false]);
    frontier.acceptOpenedStructure(refused, workOf(1));
    expect(frontier.acceptOpenedStructure(refused, workOf(4))).toBe(false);
    frontier.confirmOpenedReservations(workOf(1));
    expect(frontier.openedRefusalsHold(workOf(4))).toBe(true);
    expect([...frontier.releaseOpenedReservations(workOf(2))]).toEqual([]);
    expect(frontier.openedRefusalsHold(workOf(3))).toBe(true);
    // 片方が外れても、もう片方の予約が残る。両方が外れれば鍵は残らず、受け付けなかった作業の照らしは合わない。
    const lost = createSha256Fingerprint('lost');
    for (const order of [6, 5]) frontier.acceptOpenedStructure(lost, workOf(order));
    expect(frontier.acceptOpenedStructure(lost, workOf(7))).toBe(false);
    expect([...frontier.releaseOpenedReservations(workOf(5))]).toEqual([]);
    expect([...frontier.releaseOpenedReservations(workOf(6))]).toEqual([lost]);
    expect([frontier.openedRefusalsHold(workOf(7)), frontier.acceptOpenedStructure(lost, workOf(7))]).toEqual([false, true]);
    // 二人とも持ち主なら、片方の読み直しが受け付け直さなくても、もう片方の証拠があるので鍵は残る。
    const shared = createSha256Fingerprint('shared');
    for (const order of [9, 8]) frontier.acceptOpenedStructure(shared, workOf(order));
    for (const order of [8, 9]) frontier.confirmOpenedReservations(workOf(order));
    expect(frontier.openedStructureOwners(shared)).toEqual(new Set([createPageId(9), createPageId(10)]));
    frontier.confirmOpenedReservations(workOf(10, 1, 8));
    expect(frontier.openedStructureOwners(shared)).toEqual(new Set([createPageId(10)]));
    expect([...frontier.confirmOpenedReservations(workOf(11, 1, 9))]).toEqual([shared]);
  });

  // M-3: 開いた状態の確かめが記録を残さずに終わったとき、その確かめで受け付けた鍵だけを外す。
  it('M-3: gives up one reserved structure, and says whether nobody holds it any more', () => {
    const frontier = new CrawlFrontier(undefined, new IdAllocator());
    const workOf = (order: number) => ({ pageId: createPageId(order + 1), order, pass: 1, revisit: null });
    const key = createSha256Fingerprint('given up');
    frontier.acceptOpenedStructure(key, workOf(1));
    frontier.acceptOpenedStructure(key, workOf(0));
    expect([frontier.releaseOpenedStructure(key, workOf(2)), frontier.releaseOpenedStructure(key, workOf(0)), frontier.releaseOpenedStructure(key, workOf(1))])
      .toEqual([false, false, true]);
    expect(frontier.acceptOpenedStructure(key, workOf(2))).toBe(true);
  });

  it('has the reason for a press trail that could not be reproduced, with a plain description', () => {
    expect(INTERACTION_NOT_VERIFIABLE_REASON_CODES).toContain('TRAIL_NOT_REPRODUCED');
    expect(INTERACTION_REASON_DESCRIPTIONS.TRAIL_NOT_REPRODUCED).toBe('前の操作を再現できなかったので、確かめられませんでした。');
  });

  it('keys an opened state by the candidates it shows, so that the same tabs opened one by one are one structure', () => {
    const state = dom(1, PAGE_1, 'desktop', '本文');
    const url = fixtureUrl('/');
    expect(openedStateStructureKeyOf(state.payload, url, ['IC-t1', 'IC-t2'])).toBe(openedStateStructureKeyOf(state.payload, url, ['IC-t2', 'IC-t1']));
  });

  it('keys an opened state by the fields it shows, so that a nested region that shows a hidden field is another structure', () => {
    const field = (visible: boolean) => ({
      type: 'text', name: 'q', required: false, visible, labels: [], hasAriaLabel: false, hasAriaLabelledby: false, hasTitle: false, truncated: false,
    });
    const hidden = dom(1, PAGE_1, 'desktop', '本文', { unassociatedFields: [field(false)] } as never);
    const shown = dom(2, PAGE_1, 'desktop', '本文', { unassociatedFields: [field(true)] } as never);
    const none = dom(3, PAGE_1, 'desktop', '本文');
    const url = fixtureUrl('/');
    expect(openedStateStructureKeyOf(hidden.payload, url, ['IC-more'])).not.toBe(openedStateStructureKeyOf(shown.payload, url, ['IC-more']));
    expect(openedStateStructureKeyOf(hidden.payload, url, ['IC-more'])).toBe(openedStateStructureKeyOf(none.payload, url, ['IC-more']));
  });

  it('reads the recheck mark of an opened-state finding from the recheck table of the opened state', () => {
    const fingerprint = createSha256Fingerprint('opened-finding');
    const stateId = evidenceStateIdOf(PAGE_1, 'desktop', 1, 1);
    const opened = interaction({
      openedState: {
        stateId, structureKey: createSha256Fingerprint('b'), status: 'AUDITED', duplicateFindingCount: 0,
        recheck: {
          status: 'RECHECKED', reason: null, stateId, startedAt: '2026-09-24T00:00:00.000Z', finishedAt: '2026-09-24T00:00:01.000Z', settling: null,
          axeRuleIds: ['button-name'], findings: [{ fingerprint, ruleId: 'A11Y_AXE', state: 'INITIAL_ONLY' }], headings: [],
        },
      },
    });
    const run = auditRun({
      pages: [page(PAGE_1, '/', 'AUDITED', [record('interaction', 1, PAGE_1, 'desktop', opened)], [
        finding(5, 'ERROR', 'ACCESSIBILITY', PAGE_1, [], { fingerprint }),
      ])],
    });
    expect(buildReportViewModel(run).findings[0]?.verification.recheck).toBe('INITIAL_ONLY');
  });

  it('counts the opened states and the dropped findings for the bundle summary', () => {
    const run = auditRun({
      pages: [page(PAGE_1, '/', 'AUDITED', [
        record('interaction', 1, PAGE_1, 'desktop', interaction({
          openedState: { stateId: evidenceStateIdOf(PAGE_1, 'desktop', 1, 1), structureKey: createSha256Fingerprint('a'), status: 'AUDITED', duplicateFindingCount: 2 },
        })),
        record('interaction', 2, PAGE_1, 'desktop', interaction({
          openedState: { stateId: evidenceStateIdOf(PAGE_1, 'desktop', 1, 2), structureKey: createSha256Fingerprint('a'), status: 'SAME_STRUCTURE_SEEN', duplicateFindingCount: 0 },
        })),
      ])],
    });
    expect(buildReportViewModel(run).summary.openedStates).toEqual({ audited: 1, sameStructureSeen: 1, partial: 0, duplicateFindingsDropped: 2 });
  });
});
