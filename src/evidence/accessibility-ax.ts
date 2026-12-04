/**
 * AUD-4b（整理の文書 `doc/design/2026-11-09-beaksight-audit-precision-triage.md` の AUD-4b）: axe の対象の要素の、AX（ブラウザのアクセシビリティの木）の事実を、CDP の
 * Accessibility から読む唯一の所。
 * - ページの main world で JS を動かさない（`Runtime.evaluate` を使わない。設計者の判断 2026-11-10）。要素は CDP の `DOM.getDocument` と `DOM.querySelector` で引き、
 *   `Accessibility.getPartialAXTree({ nodeId })` と `Accessibility.getChildAXNodes` で読む。サイトへの要求と読み込みは足さない。
 * - session は、ここで開け閉めする（Guard の session とは別）。開いた domain（`DOM`・`Accessibility`）は、閉じる前に disable し、finally で session を切る。
 * - 読むもの: 算出した名前・役割・無効の状態・命名元（使われた命名元。上書きされたものは除く）・見えるラベルの文字のかたまり（要素の下の、無視されない
 *   `StaticText` の名前。木の順。数で切らない。名前の対象だけ。Q21（C-05）: 色差だけの対象は無効の状態だけを読む）。
 * - 読めないもの: iframe の中（`IN_FRAME`）、shadow root の中（`IN_SHADOW`）、見つからない（`NOT_FOUND`）、命令の失敗（`NOT_READ`）。
 */
import type { CDPSession, Page } from 'playwright';
import type { AccessibilityNameContextEvidence, AccessibilityTargetSelector } from '../core/evidence-types.js';
import { isRecord } from '../core/guards.js';

/** 読み取りの失敗（命令の失敗・形の違い）。 */
class AxReadFailure extends Error {}

const send = async (session: CDPSession, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
  const result: unknown = await session.send(method as never, params as never);
  if (!isRecord(result)) {
    throw new AxReadFailure(method);
  }
  return result;
};

/** CDP の `AXValue` の値（文字か真偽か。なければ `null`）。 */
const axValueOf = (value: unknown): unknown => (isRecord(value) ? value['value'] ?? null : null);

/** 使われた命名元（上書きされていない、値のある最初のもの）。 */
const nameSourceOf = (name: unknown): { readonly type: string; readonly attribute: string | null } | null => {
  const sources = isRecord(name) && Array.isArray(name['sources']) ? name['sources'] : [];
  for (const source of sources) {
    if (!isRecord(source) || source['superseded'] === true || !isRecord(source['value']) || typeof source['type'] !== 'string') {
      continue;
    }
    return Object.freeze({ type: source['type'], attribute: typeof source['attribute'] === 'string' ? source['attribute'] : null });
  }
  return null;
};

/** AX の節の `disabled` の性質が真か。 */
const disabledOf = (node: Record<string, unknown>): boolean => {
  const properties = Array.isArray(node['properties']) ? node['properties'] : [];
  return properties.some((property) => isRecord(property) && property['name'] === 'disabled' && axValueOf(property['value']) === true);
};

/**
 * 要素の下の、無視されない `StaticText` の名前（木の順）。S-01a: `display: contents` の入れ物などで同じ AX の節に 2 回届くことがあるので、たどった節を覚えて
 * 同じ節は 2 回数えない（別の節の同じ文字は両方数える）。
 */
async function labelSegmentsOf(session: CDPSession, axNodeId: string): Promise<readonly string[]> {
  const segments: string[] = [];
  const visited = new Set<string>([axNodeId]);
  const visit = async (id: string): Promise<void> => {
    const result = await send(session, 'Accessibility.getChildAXNodes', { id });
    const children = Array.isArray(result['nodes']) ? result['nodes'] : [];
    for (const child of children) {
      if (!isRecord(child) || typeof child['nodeId'] !== 'string' || visited.has(child['nodeId'])) {
        continue;
      }
      visited.add(child['nodeId']);
      const text = axValueOf(child['name']);
      if (axValueOf(child['role']) === 'StaticText' && child['ignored'] !== true && typeof text === 'string') {
        segments.push(text);
      }
      await visit(child['nodeId']);
    }
  };
  await visit(axNodeId);
  return Object.freeze(segments);
}

type UnreadableAxFact = Extract<AccessibilityNameContextEvidence, { readonly status: 'UNREADABLE' }>;

/** 無効の状態だけの AX の事実（色差の対象が使うもの。名前の文脈の `READ` もこの形を満たす）。 */
type DisabledAxFact = UnreadableAxFact | Readonly<{ status: 'READ'; axDisabled: boolean }>;

/** 要素の AX の節（読めなければ理由）。 */
async function axNodeOf(
  session: CDPSession,
  rootNodeId: number,
  target: readonly AccessibilityTargetSelector[],
): Promise<UnreadableAxFact | Readonly<{ status: 'FOUND'; node: Record<string, unknown> & { readonly nodeId: string } }>> {
  const [step] = target;
  if (target.length !== 1 || step === undefined) {
    return Object.freeze({ status: 'UNREADABLE', reason: 'IN_FRAME' });
  }
  if (typeof step !== 'string') {
    return Object.freeze({ status: 'UNREADABLE', reason: 'IN_SHADOW' });
  }
  let nodeId: unknown;
  try {
    nodeId = (await send(session, 'DOM.querySelector', { nodeId: rootNodeId, selector: step }))['nodeId'];
  } catch {
    return Object.freeze({ status: 'UNREADABLE', reason: 'NOT_FOUND' });
  }
  if (typeof nodeId !== 'number' || nodeId === 0) {
    return Object.freeze({ status: 'UNREADABLE', reason: 'NOT_FOUND' });
  }
  const tree = await send(session, 'Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  const node = Array.isArray(tree['nodes']) ? tree['nodes'][0] : undefined;
  if (!isRecord(node) || typeof node['nodeId'] !== 'string') {
    throw new AxReadFailure('getPartialAXTree');
  }
  return Object.freeze({ status: 'FOUND', node: node as Record<string, unknown> & { readonly nodeId: string } });
}

/** Q21（C-05）: 色差だけの対象の AX の事実（無効の状態だけ。ラベルの文字は読まない）。 */
async function readDisabledFact(session: CDPSession, rootNodeId: number, target: readonly AccessibilityTargetSelector[]): Promise<DisabledAxFact> {
  const found = await axNodeOf(session, rootNodeId, target);
  return found.status === 'FOUND' ? Object.freeze({ status: 'READ', axDisabled: disabledOf(found.node) }) : found;
}

/** 名前の対象の AX の事実（名前の文脈。ラベルの文字のかたまりを含む）。 */
async function readNameContext(
  session: CDPSession,
  rootNodeId: number,
  target: readonly AccessibilityTargetSelector[],
): Promise<AccessibilityNameContextEvidence> {
  const found = await axNodeOf(session, rootNodeId, target);
  if (found.status !== 'FOUND') {
    return found;
  }
  const { node } = found;
  const name = axValueOf(node['name']);
  const role = axValueOf(node['role']);
  return Object.freeze({
    status: 'READ',
    axName: typeof name === 'string' ? name : null,
    axRole: typeof role === 'string' ? role : null,
    axDisabled: disabledOf(node),
    nameSource: nameSourceOf(node['name']),
    labelSegments: await labelSegmentsOf(session, node.nodeId),
  });
}

/** AX の事実を読む対象（色差の対象は無効の状態だけ、名前の対象は名前の文脈を使う）。 */
export interface AccessibilityAxTargets {
  readonly disabledTargets: readonly (readonly AccessibilityTargetSelector[])[];
  readonly nameContextTargets: readonly (readonly AccessibilityTargetSelector[])[];
}

/** 読んだ AX の事実（`axDisabled` は `disabledTargets` の順で、読めなければ `null`。`nameContexts` は `nameContextTargets` の順）。 */
export interface AccessibilityAxFacts {
  readonly axDisabled: readonly (boolean | null)[];
  readonly nameContexts: readonly AccessibilityNameContextEvidence[];
}

/**
 * axe の対象（target の並び）ごとに、AX の事実を読む（例外を投げない。読めなければ理由）。`track` は、進みの見張りの口（命令が返るたびに印を付ける）。
 * Q21（C-05）: 同じ target（段の形も同じ）は 1 回だけ読み、ラベルの文字は名前の対象に含まれる要素だけで読む。
 */
export async function readAccessibilityAxFacts(
  page: Page,
  targets: AccessibilityAxTargets,
  track: <T>(work: Promise<T>) => Promise<T>,
): Promise<AccessibilityAxFacts> {
  const notRead: UnreadableAxFact = Object.freeze({ status: 'UNREADABLE', reason: 'NOT_READ' });
  const axDisabledOf = (fact: DisabledAxFact): boolean | null => (fact.status === 'READ' ? fact.axDisabled : null);
  const allNotRead = (): AccessibilityAxFacts => Object.freeze({
    axDisabled: Object.freeze(targets.disabledTargets.map(() => null)),
    nameContexts: Object.freeze(targets.nameContextTargets.map(() => notRead)),
  });
  if (targets.disabledTargets.length === 0 && targets.nameContextTargets.length === 0) {
    return allNotRead();
  }
  let session: CDPSession;
  try {
    session = await track(page.context().newCDPSession(page));
  } catch {
    return allNotRead();
  }
  const enabled: string[] = [];
  try {
    for (const domain of ['DOM', 'Accessibility']) {
      await track(send(session, `${domain}.enable`));
      enabled.push(domain);
    }
    const document = await track(send(session, 'DOM.getDocument', { depth: 0 }));
    const root = isRecord(document['root']) ? document['root']['nodeId'] : undefined;
    if (typeof root !== 'number') {
      return allNotRead();
    }
    // 鍵は target 全体（段の形を含む）。名前の対象を先に読み、同じ要素の色差の対象はその結果を使う。
    const nameContextReads = new Map<string, AccessibilityNameContextEvidence>();
    const nameContexts: AccessibilityNameContextEvidence[] = [];
    for (const target of targets.nameContextTargets) {
      const key = JSON.stringify(target);
      const fact = nameContextReads.get(key) ?? await track(readNameContext(session, root, target)).catch(() => notRead);
      nameContextReads.set(key, fact);
      nameContexts.push(fact);
    }
    const disabledReads = new Map<string, DisabledAxFact>(nameContextReads);
    const axDisabled: (boolean | null)[] = [];
    for (const target of targets.disabledTargets) {
      const key = JSON.stringify(target);
      const fact = disabledReads.get(key) ?? await track(readDisabledFact(session, root, target)).catch(() => notRead);
      disabledReads.set(key, fact);
      axDisabled.push(axDisabledOf(fact));
    }
    return Object.freeze({ axDisabled: Object.freeze(axDisabled), nameContexts: Object.freeze(nameContexts) });
  } catch {
    return allNotRead();
  } finally {
    // 開いた domain を、開いた逆の順に disable してから、session を切る（失敗しても続ける）。
    for (const domain of [...enabled].reverse()) {
      await send(session, `${domain}.disable`).catch(() => undefined);
    }
    await session.detach().catch(() => undefined);
  }
}
