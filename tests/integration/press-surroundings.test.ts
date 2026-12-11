// DEF-374（設計書 `doc/design/2026-12-01-beaksight-def-374-expand-only-what-press-changed-design.md` 6 章）: 本物の Chromium のページで、押下の前後の候補の読み取り
// （置かれた所の変化）を見る。M-2 は、押す前の読み取りが終わらない 1 場面だけ、操作の部品を通す（127.0.0.1 の 1 画面）。
import type { Browser, Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import {
  discoverInteractionCandidates,
  ISOLATED_INTERACTION_CANDIDATE_READS,
  readInteractionCandidateElements,
  resolveInteractionCandidateHandle,
  unchangedCandidatesOf,
  withInteractionCandidateReads,
  type PressedSurroundings,
  type UnchangedInteractionCandidate,
} from '../../src/interaction/discover-candidates.js';
import { auditInteraction } from '../../src/interaction/isolated-auditor.js';
import { SafetyLedger } from '../../src/safety/safety-ledger.js';
import { useHeadlessChromium } from '../helpers/chromium.js';
import { startLoopbackHttpServer } from '../helpers/loopback-server.js';

/** `name` の候補を押し、押下が変えなかった候補の、名前と置かれた所の変化を返す。 */
async function pressAndRead(page: Page, name: string): Promise<readonly (readonly [string, Pick<PressedSurroundings, 'text' | 'chosen' | 'pressedClasses'> | null])[]> {
  const before = await readInteractionCandidateElements(page, null);
  const target = before?.candidates.find(({ accessibleName }) => accessibleName === name);
  if (before === null || target === undefined) throw new Error('not found');
  const resolution = await resolveInteractionCandidateHandle(page, target.ordinal);
  if (resolution.status !== 'FOUND') throw new Error(resolution.status);
  await resolution.reference.handle.click();
  const after = await readInteractionCandidateElements(page, resolution.reference.backendNodeId);
  await resolution.reference.handle.dispose();
  if (after === null) throw new Error('not read');
  return unchangedCandidatesOf(before, after, after.pressedElementId ?? null).map(({ after: { accessibleName }, surroundings }) => [
    accessibleName, surroundings === undefined ? null : { text: surroundings.text, chosen: surroundings.chosen, pressedClasses: surroundings.pressedClasses },
  ] as const);
}

const CHOICES = '<button type="button" class="c" onclick="this.textContent+=\'済\'">甲</button><button type="button" class="c">乙</button><button type="button" id="go">次へ</button>';

describe('DEF-374: the surroundings a press changes, on a real page', () => {
  let browser: Browser;
  useHeadlessChromium((launched) => { browser = launched; });
  const on = async (body: string, name: string) => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<main>${body}</main>`);
      return await pressAndRead(page, name);
    } finally {
      await page.close();
    }
  };

  it('names the choosing press in the frame around its own frame, also when candidates appear that the press did not open', async () => {
    const choose = (act: string): string => `<button type="button" class="c" onclick="this.textContent+='済';${act}">甲</button>`;
    const next = async (body: string) => (await on(body, '甲')).find(([name]) => name === '次へ')?.[1]?.chosen ?? false;
    const add = "document.getElementById('x').innerHTML='<button type=button>外す</button>'";
    const go = '<button type="button">次へ</button>';
    expect(await next(`<div role="dialog"><div role="radiogroup">${choose('')}</div>${go}</div>`)).toBe(true);
    expect(await next(`<div role="dialog">${choose('')}<div role="group">${go}</div></div>`)).toBe(true);
    expect(await next(`<div role="dialog"><fieldset>${choose('')}</fieldset><fieldset>${go}</fieldset></div>`)).toBe(false);
    expect(await next(`<div role="dialog">${choose(add)}${go}<p id="x"></p></div>`)).toBe(true);
    expect(await next(`<div role="dialog">${choose(add)}${go}</div><p id="x"></p>`)).toBe(true);
  });

  it('names no choosing press for what the press opens: aria-expanded, aria-controls, details and an inner window', async () => {
    const next = async (pressed: string, rest: string) => (await on(`<div role="dialog">${pressed}${rest}<button type="button">次へ</button></div>`, '甲')).find(([name]) => name === '次へ')?.[1]?.chosen ?? false;
    const show = "document.getElementById('x').hidden=false";
    const panel = (attributes = ''): string => `<div id="x" hidden ${attributes}><button type="button">中</button></div>`;
    expect(await next(`<button type="button" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true');${show}">甲</button>`, panel())).toBe(false);
    expect(await next(`<button type="button" aria-controls="x" onclick="this.className='on';this.title='甲';this.textContent='甲済';${show}">甲</button>`, panel())).toBe(false);
    expect(await next(`<button type="button" onclick="this.textContent='甲済';${show}">甲</button>`, panel('role="dialog"'))).toBe(false);
    expect(await next('<details><summary onclick="this.textContent=\'甲済\'">甲</summary><button type="button">中</button></details>', '')).toBe(false);
  });

  it('names the choosing press in its window, and neither a press outside a window nor one that opens candidates', async () => {
    expect(await on(`<div role="dialog">${CHOICES}</div><button type="button">外</button>`, '甲')).toEqual([
      ['乙', { text: false, chosen: true, pressedClasses: true }], ['次へ', { text: false, chosen: true, pressedClasses: false }], ['外', null],
    ]);
    expect(await on(CHOICES, '甲')).toEqual([['乙', null], ['次へ', null]]);
    const grows = '<button type="button" aria-expanded="false" onclick="this.setAttribute(\'aria-expanded\',\'true\');this.nextElementSibling.hidden=false">甲</button><p hidden><button type="button">中</button></p><button type="button">次へ</button>';
    expect((await on(`<div role="dialog">${grows}</div>`, '甲')).find(([name]) => name === '次へ')).toEqual(['次へ', null]);
  });

  it('names the choice of the frame: a field value and an aria state, also when the pressed element itself does not change', async () => {
    const field = (change: string, state: string): string => `<fieldset><button type="button" class="c" onclick="${change}">選ぶ</button>${state}<button type="button">適用</button></fieldset>`;
    const chosen = ['適用', { text: false, chosen: true, pressedClasses: false }];
    expect(await on(field("this.nextElementSibling.value='2'", '<input value="1">'), '選ぶ')).toEqual([chosen]);
    expect(await on(field("this.nextElementSibling.setAttribute('aria-selected','true')", '<span role="option" aria-selected="false">一</span>'), '選ぶ')).toEqual([chosen]);
    expect(await on(field('', '<input value="1">'), '選ぶ')).toEqual([['適用', null]]);
  });

  it('names a replaced text, and not a text that a disclosure only adds or shows', async () => {
    const textOf = (entries: Awaited<ReturnType<typeof on>>) => entries.map(([name, surroundings]) => [name, surroundings?.text ?? false]);
    const paged = '<p>品 1</p><button type="button">詳細</button><p>品 2</p><button type="button">申込</button>'
      + '<button type="button" onclick="document.querySelectorAll(\'p\').forEach((p,i)=>{p.textContent=\'品 \'+(i+3)})">次の頁</button>';
    expect(textOf(await on(paged, '次の頁'))).toEqual([['詳細', true], ['申込', true]]);
    const rows = '<ul><li><span>一</span><button type="button">詳細</button></li><li><span>二</span><button type="button">申込</button></li></ul>'
      + '<button type="button" onclick="document.querySelector(\'span\').textContent=\'三\'">替える</button>';
    expect(textOf(await on(rows, '替える'))).toEqual([['詳細', true], ['申込', false]]);
    // 開閉: 中身を足す・見せる・行の中で開く。ページ全体を包む 1 つの article は行でない。
    const inserts = '<article><p>本文 1</p><button type="button" onclick="this.textContent=\'閉じる\';this.nextElementSibling.innerHTML=\'中身\'">続き</button><div></div>'
      + '<p>本文 2</p><button type="button">別の続き</button><p>本文 3</p><button type="button">拡大</button></article>';
    expect(textOf(await on(inserts, '続き'))).toEqual([['別の続き', false], ['拡大', false]]);
    const shows = '<ul><li><button type="button" onclick="this.nextElementSibling.hidden=false;this.nextElementSibling.append(\'足す\')">続き</button><p hidden>中身</p><button type="button">別</button></li><li>二</li></ul>';
    expect(textOf(await on(shows, '続き'))).toEqual([['別', false]]);
  });

  it('does not call a rebuilt element the same, and reads nothing after the document is replaced', async () => {
    expect(await on('<button type="button" onclick="const b=document.getElementById(\'x\');b.replaceWith(b.cloneNode(true))">作り直す</button><button type="button" id="x">別</button>', '作り直す')).toEqual([]);
    const page = await browser.newPage();
    try {
      await page.setContent('<button type="button">一</button>');
      const before = await readInteractionCandidateElements(page, null);
      expect(before?.elementIds).toEqual([0]);
      expect(await readInteractionCandidateElements(page, -1)).toBeNull();
      await page.goto('about:blank');
      await page.setContent('<button type="button" id="y">一</button>');
      const resolution = await resolveInteractionCandidateHandle(page, 0);
      expect(resolution.status === 'FOUND' ? await readInteractionCandidateElements(page, resolution.reference.backendNodeId) : 'MISSING').toBeNull();
    } finally {
      await page.close();
    }
  });

  it('still presses a pressable candidate when the read before the press does not end (REV-374 M-2)', async () => {
    const server = await startLoopbackHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end('<!doctype html><link rel="icon" href="data:,"><button type="button" aria-expanded="false" onclick="this.setAttribute(\'aria-expanded\',\'true\')">開く</button>');
    });
    const page = await browser.newPage();
    try {
      await page.goto(server.origin);
      const [candidate] = (await discoverInteractionCandidates(page)).candidates;
      if (candidate === undefined) throw new Error('not found');
      let reads = 0;
      withInteractionCandidateReads(page, {
        ...ISOLATED_INTERACTION_CANDIDATE_READS,
        discoverAroundPress: () => {
          reads += 1;
          return new Promise(() => undefined);
        },
      });
      const opened: (readonly UnchangedInteractionCandidate[] | undefined)[] = [];
      // REV-375 の M-9: 押す直前に見えていた要素への参照を、開いた状態を渡す前に放す。
      const handles: string[] = [];
      const evaluateHandle = page.evaluateHandle.bind(page) as (read: never, argument: never) => Promise<{ dispose(): Promise<void> }>;
      page.evaluateHandle = (async (read: never, argument: never) => {
        const handle = await evaluateHandle(read, argument);
        const dispose = handle.dispose.bind(handle);
        handles.push('kept');
        handle.dispose = async () => { handles.push('disposed'); await dispose(); };
        return handle;
      }) as never;
      const result = await auditInteraction({
        sessionFactory: async () => ({
          page, ledger: new SafetyLedger(), isClosed: () => page.isClosed(), activateInteractionFreeze: async () => undefined, close: () => page.close(),
        }),
        targetUrl: `${server.origin}/`, candidate, viewport: { width: 800, height: 600 }, navigationTimeoutMs: 10_000, timeoutMs: 3_000, cleanupTimeoutMs: 10_000,
        deadlineAtMs: Date.now() + 10_000,
        afterVerified: async (_page, { unchanged }) => { opened.push(unchanged); handles.push('opened'); },
      });
      expect(handles).toEqual(['kept', 'disposed', 'opened']);
      expect([result.status, result.reason, reads]).toEqual(['VERIFIED', 'OBSERVABLE_STATE_CHANGED', 1]);
      expect(opened).toEqual([[]]);
    } finally {
      await page.close();
      await server.close();
    }
  });

  it('ends at the end of the progress watch when the read after the press does not end (REV-375 I-4)', async () => {
    const server = await startLoopbackHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end('<!doctype html><link rel="icon" href="data:,"><button type="button" aria-expanded="false" onclick="this.setAttribute(\'aria-expanded\',\'true\')">開く</button>');
    });
    const page = await browser.newPage();
    try {
      await page.goto(server.origin);
      const [candidate] = (await discoverInteractionCandidates(page)).candidates;
      if (candidate === undefined) throw new Error('not found');
      const watch = new AbortController();
      withInteractionCandidateReads(page, {
        ...ISOLATED_INTERACTION_CANDIDATE_READS,
        discoverAroundPress: (target, input, elements, deadlineAtMs) => {
          if (elements.length === 0) return ISOLATED_INTERACTION_CANDIDATE_READS.discoverAroundPress?.(target, input, elements, deadlineAtMs) ?? Promise.resolve({ status: 'FAILED' });
          watch.abort('STAGE_UNRESPONSIVE');
          return new Promise(() => undefined);
        },
      });
      let opened = 0;
      let closes = 0;
      const ledger = new SafetyLedger();
      const audit = auditInteraction({
        sessionFactory: async () => ({
          page, ledger, isClosed: () => page.isClosed(), activateInteractionFreeze: async () => undefined,
          close: async () => {
            closes += 1;
            await page.close();
          },
        }),
        targetUrl: `${server.origin}/`, candidate, viewport: { width: 800, height: 600 }, navigationTimeoutMs: 10_000, timeoutMs: 60_000, cleanupTimeoutMs: 10_000,
        deadlineAtMs: Date.now() + 60_000,
        progress: { signal: watch.signal, mark: () => undefined, track: async (call) => call },
        afterVerified: async () => { opened += 1; },
      });
      // 期限（60 秒）より前に、見張りの終わりで終わる（テストの時間の上限で落ちる）。
      const result = await audit;
      expect([result.status, opened, closes]).toEqual(['VERIFIED', 0, 1]);
      expect(result.safety.invariantViolations).toEqual([]);
    } finally {
      await page.close();
      await server.close();
    }
  });

  it('reads many candidates by one comparison in the page', async () => {
    const count = 500;
    const pressed = await on(`<button type="button">押す</button>${'<button type="button">b</button>'.repeat(count)}`, '押す');
    expect(pressed.length).toBe(count);
  });
});
