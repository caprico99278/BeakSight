// 認証つきの読み取りの操作の候補の選び方（設計書 `doc/design/2026-11-30-beaksight-auth-read-interactions-design.md` 2 章の 6）。本物の Chromium で、押さずに数えるだけ。
// - 認証つきだけ、選択の欄・チェックボックス・並べ替えの見出し・ページ送り・行のメニューが候補になり、公開の候補は変わらない。
// - 発見・解決・読み取りの順番が、認証つきの選び方で一致する。
import type { Browser } from 'playwright';
import { describe, expect, it } from 'vitest';
import { discoverInteractionCandidates, inspectInteractionCandidateHandle, resolveInteractionCandidateHandle } from '../../src/interaction/discover-candidates.js';
import { classifyInteractionCandidate } from '../../src/safety/interaction-policy.js';
import { useHeadlessChromium } from '../helpers/chromium.js';

const BODY = `<main>
<button type="button">保存</button>
<label>状態 <select><option>全部</option><option>停止中</option><option>公開</option></select></label>
<label>件数 <select><option>20</option></select></label>
<form action="/search"><label>検索の状態 <select name="q"><option>全部</option></select></label><label><input type="checkbox" name="c">検索の印</label></form>
<label><input type="checkbox"> 行を選択</label>
<table><thead><tr><th aria-sort="none">氏名</th><th>並べない</th><th aria-sort="none"><button type="button">更新日</button></th></tr></thead></table>
<div role="table"><div role="row"><span role="columnheader">金額</span></div></div>
<nav aria-label="ページ"><a>次へ</a><a href="/list?page=2">2</a></nav>
<div aria-haspopup="menu" tabindex="0">行のメニュー</div>
<div role="menu"><div role="menuitem">詳細を見る</div><div role="menuitemcheckbox" aria-checked="false">列</div></div>
<div role="switch" aria-checked="false" aria-label="通知">通知</div>
<button type="button" aria-pressed="false">お気に入り</button>
<button type="button" role="switch checkbox" aria-checked="false"><span>自動</span></button>
<button type="button"><svg class="lucide lucide-ellipsis" width="10" height="10"></svg></button>
</main>`;

describe('認証つきの読み取りの操作の候補', () => {
  let browser: Browser;
  useHeadlessChromium((launched) => { browser = launched; });

  it('認証つきだけ候補を足し、form の中・確定・切り替えは拒み、順番は発見・解決・読み取りで一致する', async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(BODY);
      const open = (await discoverInteractionCandidates(page)).candidates;
      expect(open.map(({ accessibleName }) => accessibleName)).toEqual(['保存', '更新日', 'お気に入り', '自動', '']);
      expect(open.every((candidate) => classifyInteractionCandidate(candidate).action === 'ALLOW')).toBe(true);

      const found = (await discoverInteractionCandidates(page, undefined, undefined, 'AUTHENTICATED')).candidates;
      const admissions = found.map((candidate) => [candidate.accessibleName, classifyInteractionCandidate(candidate, 'AUTHENTICATED').reason]);
      expect(admissions).toEqual([
        ['保存', 'COMMIT_ACTION_SKIPPED'], ['状態', 'MECHANICALLY_SAFE'], ['件数', 'MECHANICALLY_SAFE'], ['検索の状態', 'FORM_ASSOCIATED'], ['検索の印', 'FORM_ASSOCIATED'],
        ['行を選択', 'MECHANICALLY_SAFE'], ['氏名', 'MECHANICALLY_SAFE'], ['更新日', 'MECHANICALLY_SAFE'], ['金額', 'MECHANICALLY_SAFE'], ['次へ', 'MECHANICALLY_SAFE'],
        ['行のメニュー', 'MECHANICALLY_SAFE'], ['詳細を見る', 'MECHANICALLY_SAFE'], ['列', 'TOGGLE_ACTION_SKIPPED'], ['通知', 'TOGGLE_ACTION_SKIPPED'],
        ['お気に入り', 'TOGGLE_ACTION_SKIPPED'], ['自動', 'TOGGLE_ACTION_SKIPPED'], ['', 'MECHANICALLY_SAFE'],
      ]);
      for (const candidate of found) {
        const resolution = await resolveInteractionCandidateHandle(page, candidate.ordinal, undefined, undefined, 'AUTHENTICATED');
        if (resolution.status !== 'FOUND') throw new Error(resolution.status);
        const snapshot = await inspectInteractionCandidateHandle(resolution.reference, candidate.ordinal, undefined, undefined, 'AUTHENTICATED');
        await resolution.reference.handle.dispose();
        expect(snapshot.status === 'CONNECTED' ? [snapshot.candidate.candidateId, snapshot.candidate.ordinal] : snapshot.status).toEqual([candidate.candidateId, candidate.ordinal]);
      }
    } finally {
      await page.close();
    }
  });
});
