/**
 * RB-10: axe の読みの手順（スクロール位置 → axe → 要素の事実）を、口の 4 操作（`AccessibilityAxePort`）で確かめる（ブラウザを使わない）。
 * 本物の axe の答え・legacy の方式（別の page を開かない。DEF-001）は、結合とずれの確かめが受け持つ。
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { readAccessibilityAxFacts } from '../../src/evidence/accessibility-ax.js';
import { collectAccessibilityWith, type AccessibilityAxePort } from '../../src/evidence/accessibility-collector.js';
import type { ProgressSignals } from '../../src/core/progress-watch.js';

const SIGNALS: ProgressSignals = { signal: new AbortController().signal, mark: () => undefined, track: async (call) => call };
/** axe が何も見つけなかった答え（違反と要確認だけを読む）。 */
const NO_RESULTS = { violations: [], incomplete: [] } as unknown as Awaited<ReturnType<AccessibilityAxePort['analyze']>>;

/** 口の答え（省略は成功）と、呼ばれた操作の記録。 */
const portOf = (overrides: Partial<AccessibilityAxePort>, calls: string[]): AccessibilityAxePort => ({
  readScrollPosition: async () => { calls.push('scroll'); return { scrollX: 0, scrollY: 40 }; },
  analyze: async () => { calls.push('axe'); return NO_RESULTS; },
  readTargets: async () => { calls.push('targets'); return []; },
  readAxFacts: async () => { calls.push('ax'); return { contrastAxDisabled: [], nameContexts: [] }; },
  ...overrides,
});

describe('collectAccessibilityWith: the steps of the axe read through the port', () => {
  it('does not run axe when the scroll position cannot be read', async () => {
    const calls: string[] = [];
    const evidence = await collectAccessibilityWith(portOf({ readScrollPosition: async () => { throw new Error('closed'); } }, calls), SIGNALS);
    expect(evidence).toMatchObject({ status: 'PARTIAL', reason: 'EVALUATION_FAILED', scrollPosition: null });
    expect(calls).toEqual([]);
  });

  it('keeps the scroll position when axe fails', async () => {
    const calls: string[] = [];
    const evidence = await collectAccessibilityWith(portOf({ analyze: async () => { throw new Error('axe failed'); } }, calls), SIGNALS);
    expect(evidence).toMatchObject({ status: 'PARTIAL', reason: 'EVALUATION_FAILED', scrollPosition: { scrollX: 0, scrollY: 40 } });
    expect(calls).toEqual(['scroll']);
  });

  it('completes without reading the elements when axe finds nothing', async () => {
    const calls: string[] = [];
    const evidence = await collectAccessibilityWith(portOf({}, calls), SIGNALS);
    expect(evidence).toMatchObject({ status: 'COMPLETE', violations: [], incomplete: [] });
    expect(calls).toEqual(['scroll', 'axe']);
  });

  // AUD-6（S-10）: axe が切り詰めた抜粋の印、重複 ID の他の出現の目印（selector だけ）、名前の規則の違反の要素の名前の根拠を残す。
  it('keeps the truncation by axe, the selectors of the related nodes, and the name source of an element without a name', async () => {
    const analyzed = { incomplete: [], violations: [
      { id: 'duplicate-id', impact: 'minor', help: 'h', helpUrl: 'u', tags: [], nodes: [{
        impact: 'minor', target: ['#dup'], html: '<div id="dup" class="card" ...>', failureSummary: null,
        any: [{ id: 'duplicate-id', data: 'dup', relatedNodes: [{ target: ['main > #dup'], html: '<p id="dup">本文</p>' }] }], all: [], none: [],
      }] },
      { id: 'button-name', impact: 'critical', help: 'h', helpUrl: 'u', tags: [], nodes: [{
        impact: 'critical', target: ['#icon'], html: '<button id="icon"></button>', failureSummary: null, any: [], all: [], none: [],
      }] },
    ] } as unknown as Awaited<ReturnType<AccessibilityAxePort['analyze']>>;
    const context = { status: 'READ', axName: null, axRole: 'button', axDisabled: false, nameSource: { type: 'contents', attribute: null }, labelSegments: [] } as const;
    const evidence = await collectAccessibilityWith(portOf({
      analyze: async () => analyzed,
      readAxFacts: async () => ({ contrastAxDisabled: [], nameContexts: [context] }),
    }, []), SIGNALS);
    const [duplicate, button] = evidence.violations.map((rule) => rule.nodes[0]);
    expect(duplicate).toMatchObject({ truncated: true, truncationKind: 'SOURCE_TRUNCATED' });
    expect(JSON.stringify(duplicate?.checks)).toContain('main > #dup');
    expect(JSON.stringify(duplicate?.checks)).not.toContain('本文');
    expect(button).toMatchObject({ truncated: false, nameContext: { nameSource: { type: 'contents' } } });
  });
});

/** 偽の CDP の session が答える要素（selector で引く）。AX の節は CDP の `AXNode` の形で返す。 */
interface FakeAxElement {
  readonly axNodeId: string;
  readonly role: string;
  readonly name: string;
  readonly disabled: boolean;
  readonly children: readonly FakeAxChild[];
}

interface FakeAxChild {
  readonly axNodeId: string;
  readonly role: string;
  readonly name: string;
  readonly children: readonly FakeAxChild[];
}

const axNodeOf = (node: { readonly axNodeId: string; readonly role: string; readonly name: string }, disabled: boolean): Record<string, unknown> => ({
  nodeId: node.axNodeId,
  ignored: false,
  role: { type: 'role', value: node.role },
  name: {
    type: 'computedString',
    value: node.name,
    sources: [{ type: 'attribute', attribute: 'aria-label' }, { type: 'contents', value: { type: 'computedString', value: node.name } }],
  },
  properties: disabled ? [{ name: 'disabled', value: { type: 'boolean', value: true } }] : [],
});

/** 送った命令（method と params）を記録し、`elements` に従って答える偽の session と、それを開く偽の page。 */
function fakeAxPage(
  elements: Readonly<Record<string, FakeAxElement>>,
  failing: { readonly method: string; readonly axNodeId?: string } | null = null,
): { readonly page: Page; readonly sent: { method: string; params: Record<string, unknown> }[]; readonly detached: () => boolean } {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  let detached = false;
  const selectors = Object.keys(elements);
  const domNodeIdOf = (selector: string): number => selectors.indexOf(selector) + 2;
  const childrenById = new Map<string, readonly FakeAxChild[]>();
  const index = (id: string, children: readonly FakeAxChild[]): void => {
    childrenById.set(id, children);
    children.forEach((child) => index(child.axNodeId, child.children));
  };
  Object.values(elements).forEach((element) => index(element.axNodeId, element.children));
  const session = {
    send: async (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
      sent.push({ method, params });
      switch (method) {
        case 'DOM.getDocument':
          return { root: { nodeId: 1 } };
        case 'DOM.querySelector': {
          const selector = String(params['selector']);
          return { nodeId: selector in elements ? domNodeIdOf(selector) : 0 };
        }
        case 'Accessibility.getPartialAXTree': {
          const element = Object.entries(elements).find(([selector]) => domNodeIdOf(selector) === params['nodeId'])?.[1];
          if (element === undefined || (failing?.method === method && failing.axNodeId === element.axNodeId)) {
            throw new Error(`${method} failed`);
          }
          return { nodes: [axNodeOf(element, element.disabled)] };
        }
        case 'Accessibility.getChildAXNodes':
          return { nodes: (childrenById.get(String(params['id'])) ?? []).map((child) => axNodeOf(child, false)) };
        default:
          return {};
      }
    },
    detach: async (): Promise<void> => {
      detached = true;
    },
  };
  const page = { context: () => ({ newCDPSession: async () => session }) } as unknown as Page;
  return { page, sent, detached: () => detached };
}

const countOf = (sent: readonly { readonly method: string }[], method: string): number => sent.filter((call) => call.method === method).length;
const identityTrack = <T>(work: Promise<T>): Promise<T> => work;

const text = (axNodeId: string, name: string, children: readonly FakeAxChild[] = []): FakeAxChild => ({ axNodeId, role: 'StaticText', name, children });
/** 無効のボタン（文字「押せない」）と、有効のボタン（文字「押せる」）。 */
const OFF: FakeAxElement = { axNodeId: 'ax-off', role: 'button', name: '押せない', disabled: true, children: [text('ax-off-text', '押せない')] };
const ON: FakeAxElement = { axNodeId: 'ax-on', role: 'button', name: '押せる', disabled: false, children: [text('ax-on-text', '押せる')] };
/** 子孫の節が入れ子のボタン（ラベルの文字は「保存 」と「3」の 2 かたまり）。 */
const SAVE: FakeAxElement = {
  axNodeId: 'ax-save', role: 'button', name: '保存', disabled: false,
  children: [text('ax-save-text', '保存 '), { axNodeId: 'ax-save-badge', role: 'generic', name: '', children: [text('ax-save-badge-text', '3')] }],
};

describe('readAccessibilityAxFacts: the CDP commands for the contrast targets and the name targets', () => {
  it('reads only the disabled state of the contrast-only targets, without reading their label text', async () => {
    const { page, sent, detached } = fakeAxPage({ '#off': OFF, '#on': ON });

    const facts = await readAccessibilityAxFacts(page, { disabledTargets: [['#off'], ['#on']], nameContextTargets: [] }, identityTrack);

    expect(facts).toEqual({ axDisabled: [true, false], nameContexts: [] });
    expect(countOf(sent, 'Accessibility.getChildAXNodes')).toBe(0);
    expect(sent.map((call) => call.method)).toEqual([
      'DOM.enable', 'Accessibility.enable', 'DOM.getDocument',
      'DOM.querySelector', 'Accessibility.getPartialAXTree',
      'DOM.querySelector', 'Accessibility.getPartialAXTree',
      'Accessibility.disable', 'DOM.disable',
    ]);
    expect(detached()).toBe(true);
  });

  it('keeps reading every label piece of the name targets, in tree order', async () => {
    const { page, sent } = fakeAxPage({ '#save': SAVE });

    const facts = await readAccessibilityAxFacts(page, { disabledTargets: [], nameContextTargets: [['#save']] }, identityTrack);

    expect(facts).toEqual({
      axDisabled: [],
      nameContexts: [{
        status: 'READ', axName: '保存', axRole: 'button', axDisabled: false,
        nameSource: { type: 'contents', attribute: null }, labelSegments: ['保存 ', '3'],
      }],
    });
    // 要素の節と、その子孫の節（3 つ）ごとに 1 回。
    expect(countOf(sent, 'Accessibility.getChildAXNodes')).toBe(4);
  });

  it('reads an element that is both a contrast target and a name target only once, and gives both the same facts', async () => {
    const { page, sent } = fakeAxPage({ '#off': OFF });

    const facts = await readAccessibilityAxFacts(page, { disabledTargets: [['#off']], nameContextTargets: [['#off']] }, identityTrack);

    expect(facts).toEqual({
      axDisabled: [true],
      nameContexts: [{
        status: 'READ', axName: '押せない', axRole: 'button', axDisabled: true,
        nameSource: { type: 'contents', attribute: null }, labelSegments: ['押せない'],
      }],
    });
    expect([countOf(sent, 'DOM.querySelector'), countOf(sent, 'Accessibility.getPartialAXTree'), countOf(sent, 'Accessibility.getChildAXNodes')])
      .toEqual([1, 1, 2]);
  });

  it('does not merge a document-level target with a shadow-root target that ends in the same selector', async () => {
    const { page, sent } = fakeAxPage({ '#on': ON });

    const facts = await readAccessibilityAxFacts(page, { disabledTargets: [['#on']], nameContextTargets: [[['#host', '#on']]] }, identityTrack);

    expect(facts).toEqual({ axDisabled: [false], nameContexts: [{ status: 'UNREADABLE', reason: 'IN_SHADOW' }] });
    expect(sent.filter((call) => call.method === 'DOM.querySelector').map((call) => call.params['selector'])).toEqual(['#on']);
    expect(countOf(sent, 'Accessibility.getChildAXNodes')).toBe(0);
  });

  it('returns the facts in the order of each list when the lists share elements and contain an element that is not found', async () => {
    const { page, sent } = fakeAxPage({ '#off': OFF, '#on': ON });

    const facts = await readAccessibilityAxFacts(page, {
      disabledTargets: [['#off'], ['#missing'], ['#on']],
      nameContextTargets: [['#on'], ['#off']],
    }, identityTrack);

    expect(facts.axDisabled).toEqual([true, null, false]);
    expect(facts.nameContexts).toEqual([
      expect.objectContaining({ status: 'READ', axName: '押せる', axDisabled: false, labelSegments: ['押せる'] }),
      expect.objectContaining({ status: 'READ', axName: '押せない', axDisabled: true, labelSegments: ['押せない'] }),
    ]);
    expect(countOf(sent, 'DOM.querySelector')).toBe(3);
    expect(countOf(sent, 'Accessibility.getPartialAXTree')).toBe(2);
  });

  it('gives both lists the not-read fact when the read of a shared element fails, and still closes the session', async () => {
    const { page, sent, detached } = fakeAxPage({ '#on': ON }, { method: 'Accessibility.getPartialAXTree', axNodeId: 'ax-on' });

    const facts = await readAccessibilityAxFacts(page, { disabledTargets: [['#on']], nameContextTargets: [['#on']] }, identityTrack);

    expect(facts).toEqual({ axDisabled: [null], nameContexts: [{ status: 'UNREADABLE', reason: 'NOT_READ' }] });
    expect(sent.slice(-2).map((call) => call.method)).toEqual(['Accessibility.disable', 'DOM.disable']);
    expect(detached()).toBe(true);
  });
});
