// PERF-04（設計書 `doc/design/2026-11-26-beaksight-perf-04-parallel-page-audit-benchmark-design.md` 1 章の 2。PERF-01 の報告 9 章の仕様）: 200 画面の fixture の
// サイトの生成器。固定の seed から、ファイルを置かずにサーバの中で作る（`fixtures/server.ts` が `/perf200/` の下を、この生成器の応答で返す）。
// - 群 A 異なる作り 60、B 同じ作り 80（10 × 8。FULL・LIGHT・SAME。先頭の FULL が不完全な群を含む）、C 幅の走査 20（一致 10・読み直し 10）、D SPA・query だけの
//   変化 15、E 兄弟ボタン・遅れる反応・作り直される要素 15、F 検索の FORM・SCRIPT 5、G 重複の経路・リダイレクト・範囲の外・削除の語 5。
// - 作りの鍵（見出しの段の並び）は、作りごとに番号 `u` から決める（同じ作りの群だけが同じ並び）。中身の文は seed の乱数で選ぶ。
// - 故意の指摘（alt のない画像・横のはみ出し・名前のないボタン）を、決まったページに置く。
// - 期待の集合（点検されるページ・B 群の深さと参照先）は、この一覧から作る（`expectedPerf200Pages`）。
// - 外の Origin へは読み込まない（範囲の外のリンクは `.invalid` で、点検の対象にならない）。読み取りでない送信を持たない（検索の FORM は GET）。

/** 生成の seed（固定）。 */
export const PERF200_SEED = 20_261_126;
/** サイトの入口。 */
export const PERF200_START_PATH = '/perf200/index.html';
/** サーバがこの生成器で返す path の頭。 */
export const PERF200_PREFIX = '/perf200/';
/** G 群のリダイレクトが、受けてから 302 を返すまでの待ち（ms。テストの最小の間隔 400 ms より長い）。 */
export const PERF200_REDIRECT_DELAY_MS = 450;
/** B 群の先頭の FULL が不完全な群で、Mobile の幅のときだけ、画面が自分で移る先（サイト自身の移動。BeakSight の間隔の確かめから外す）。 */
export const PERF200_SELF_MOVE_TARGET_PATH = '/perf200/b/gone.html';
/** 画面が自分で移るまでの待ち（ms。Mobile の読み込みの後、点検の途中）。 */
const SELF_MOVE_DELAY_MS = 1_000;

export type Perf200Group = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';

/** 点検の深さ（DUP）。 */
export type Perf200Depth = 'FULL' | 'LIGHT' | 'SAME';

/**
 * 生成した 1 画面。
 * - `role`: `PAGE` は群の 200 画面、`HUB` は入口と群の一覧、`DERIVED` は点検の中で見つかる派生の画面（`required` が偽なら、見つかるかは BeakSight の判断）。
 * - `depth`・`sameAsPath`: 期待の深さと参照先（B 群のほかは FULL）。
 * - `intendedFindings`: 故意に置いた指摘の種類。
 */
export interface Perf200Page {
  readonly path: string;
  readonly group: Perf200Group | null;
  readonly role: 'PAGE' | 'HUB' | 'DERIVED';
  readonly required: boolean;
  readonly depth: Perf200Depth;
  readonly sameAsPath: string | null;
  readonly intendedFindings: readonly Perf200IntendedFinding[];
}

/** 故意の指摘の種類。 */
export type Perf200IntendedFinding = 'IMAGE_WITHOUT_ALT' | 'HORIZONTAL_OVERFLOW' | 'BUTTON_WITHOUT_NAME';

/** 生成器の応答（`fixtures/server.ts` が返す）。 */
export type Perf200Response =
  | { readonly kind: 'HTML'; readonly body: string }
  | { readonly kind: 'REDIRECT'; readonly location: string; readonly delayMs: number };

/** 生成したサイト。 */
export interface Perf200Site {
  readonly seed: number;
  readonly pages: readonly Perf200Page[];
  /** path（query なし）の応答（なければ `null`。サーバは 404 にする）。 */
  responseOf(pathname: string): Perf200Response | null;
}

/** seed の乱数（mulberry32）。 */
function randomOf(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const WORDS: readonly string[] = Object.freeze([
  '青い', '赤い', '大きな', '小さな', '新しい', '古い', '静かな', '明るい', '長い', '短い',
  '山', '川', '海', '町', '本', '花', '道', '駅', '窓', '庭',
  '見る', '読む', '歩く', '作る', '待つ', '選ぶ', '話す', '聞く', '書く', '休む',
]);

const pad = (value: number): string => String(value).padStart(2, '0');

/** 作りの番号 `u` から、見出しの段の並び（h1 の後の 5 つ。3 進の各桁を h2〜h4 にする。違う `u` は違う並び）。 */
const headingLevelsOf = (u: number): readonly number[] => Array.from({ length: 5 }, (_, index) => (Math.floor(u / 3 ** index) % 3) + 2);

interface PageBody {
  readonly title: string;
  readonly hub: string;
  readonly u: number;
  /** 中身の文の版（同じ版は同じ文）。 */
  readonly sentences: readonly string[];
  readonly extraMain?: string;
  readonly script?: string;
}

const escapeHtml = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/**
 * 作りの番号 `u` の欄の名前（英字だけ。作りの鍵は見出しの段と候補の形を集合で数えるので、見出しの並びだけでは作りが分かれない。欄の名前は鍵に入る。
 * 数字はデータとして抜かれうるので使わない）。
 */
const templateFieldNameOf = (u: number): string => `memo-${Array.from({ length: 3 }, (_, index) => String.fromCharCode(97 + (Math.floor(u / 26 ** index) % 26))).join('')}`;

function documentOf(body: PageBody): string {
  const sections = headingLevelsOf(body.u).map((level, index) => (
    `<section><h${String(level)}>区切り ${String(index + 1)}</h${String(level)}><p>${escapeHtml(body.sentences[index % body.sentences.length] ?? '')}</p></section>`
  )).join('\n') + `\n<p><label>メモ <input type="text" name="${templateFieldNameOf(body.u)}"></label></p>`;
  return [
    '<!doctype html>',
    '<html lang="ja">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<link rel="icon" href="data:,">',
    `<title>${escapeHtml(body.title)}</title>`,
    '<style>body { margin: 0; font: 16px/1.5 sans-serif; } main { padding: 16px; } .wide { width: 1600px; height: 40px; background: #fcc; }'
      + ' .cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; } @media (max-width: 600px) { .cards { grid-template-columns: 1fr; } }</style>',
    '</head>',
    '<body>',
    `<header><nav><a href="${PERF200_START_PATH}">トップ</a> <a href="${body.hub}">一覧</a></nav></header>`,
    '<main>',
    `<h1>${escapeHtml(body.title)}</h1>`,
    sections,
    body.extraMain ?? '',
    '</main>',
    body.script === undefined ? '' : `<script>${body.script}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

function hubDocumentOf(title: string, u: number, links: readonly { readonly href: string; readonly text: string }[]): string {
  return documentOf({
    title,
    hub: PERF200_START_PATH,
    u,
    sentences: ['この一覧から、各画面へ移れます。'],
    extraMain: `<ul>\n${links.map(({ href, text }) => `<li><a href="${href}">${escapeHtml(text)}</a></li>`).join('\n')}\n</ul>`,
  });
}

const IMAGE_WITHOUT_ALT = '<p><img src="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2740%27 height=%2740%27/%3E" width="40" height="40"></p>';
const WIDE_BAND = '<div class="wide">とても幅の広い帯</div>';

/** 開閉のボタン（兄弟ボタン・遅れる反応・作り直される要素）。送信はしない。 */
const disclosureScriptOf = (mode: 'SIBLING' | 'DELAYED' | 'RECREATED'): string => {
  switch (mode) {
    case 'SIBLING':
      return 'document.querySelectorAll("button[data-panel]").forEach((button) => button.addEventListener("click", () => {'
        + ' const panel = document.getElementById(button.dataset.panel); panel.hidden = !panel.hidden; button.setAttribute("aria-expanded", String(!panel.hidden)); }));';
    case 'DELAYED':
      return 'document.querySelectorAll("button[data-panel]").forEach((button) => button.addEventListener("click", () => { setTimeout(() => {'
        + ' const panel = document.getElementById(button.dataset.panel); panel.hidden = !panel.hidden; button.setAttribute("aria-expanded", String(!panel.hidden)); }, 700); }));';
    case 'RECREATED':
      return 'const bind = (button) => button.addEventListener("click", () => { const panel = document.getElementById(button.dataset.panel);'
        + ' panel.hidden = !panel.hidden; const next = button.cloneNode(true); next.setAttribute("aria-expanded", String(!panel.hidden));'
        + ' button.replaceWith(next); bind(next); });'
        + ' document.querySelectorAll("button[data-panel]").forEach(bind);';
  }
};

const disclosureButtonsOf = (count: number, prefix: string): string => Array.from({ length: count }, (_, index) => {
  const id = `${prefix}-${String(index + 1)}`;
  return `<button type="button" data-panel="${id}" aria-expanded="false" aria-controls="${id}">続き ${String(index + 1)}</button>`
    + `<div id="${id}" hidden><p>続きの文 ${String(index + 1)} です。</p></div>`;
}).join('\n');

/** 200 画面のサイトを作る（同じ seed なら同じサイト）。 */
export function generatePerf200Site(seed: number = PERF200_SEED): Perf200Site {
  const random = randomOf(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const sentence = (): string => `${pick(WORDS)}${pick(WORDS)}を${pick(WORDS)}、${pick(WORDS)}${pick(WORDS)}の文です。`;
  const sentencesOf = (): readonly string[] => [sentence(), sentence(), sentence()];
  const pages: Perf200Page[] = [];
  const documents = new Map<string, Perf200Response>();
  let nextU = 0;
  const takeU = (): number => {
    const u = nextU;
    nextU += 1;
    return u;
  };
  const addPage = (page: Omit<Perf200Page, 'depth' | 'sameAsPath' | 'intendedFindings' | 'required'> & Partial<Perf200Page>, response: Perf200Response | null): void => {
    pages.push(Object.freeze({
      required: true,
      depth: 'FULL',
      sameAsPath: null,
      intendedFindings: Object.freeze([]),
      ...page,
    }));
    if (response !== null) {
      documents.set(page.path.split('?', 1)[0] ?? page.path, response);
    }
  };
  const hubPathOf = (group: Perf200Group): string => `/perf200/${group.toLowerCase()}/index.html`;
  const hubLinks = new Map<Perf200Group, { href: string; text: string }[]>();
  const link = (group: Perf200Group, href: string, text: string): void => {
    const links = hubLinks.get(group) ?? [];
    links.push({ href, text });
    hubLinks.set(group, links);
  };

  // A: 異なる作り 60（10 枚目ごとに alt のない画像、15 枚目ごとに横のはみ出し）。
  for (let index = 1; index <= 60; index += 1) {
    const path = `/perf200/a/page-${pad(index)}.html`;
    const findings: Perf200IntendedFinding[] = [];
    let extraMain = '';
    if (index % 10 === 3) {
      findings.push('IMAGE_WITHOUT_ALT');
      extraMain += IMAGE_WITHOUT_ALT;
    }
    if (index % 15 === 7) {
      findings.push('HORIZONTAL_OVERFLOW');
      extraMain += WIDE_BAND;
    }
    addPage({ path, group: 'A', role: 'PAGE', intendedFindings: findings }, {
      kind: 'HTML', body: documentOf({ title: `作りの違う画面 ${pad(index)}`, hub: hubPathOf('A'), u: takeU(), sentences: sentencesOf(), extraMain }),
    });
    link('A', path, `作りの違う画面 ${pad(index)}`);
  }

  // B: 同じ作り 10 群 × 8。各群の 1 枚目の中身を版 0 とし、2〜8 枚目は seed で版 0〜4 を選ぶ（同じ版は同じ文 = SAME、違う版 = LIGHT）。群 9・10 は、1 枚目が
  // Mobile の幅のときに自分で移って不完全になる（1 回目と認められず、2 枚目がしっかり点検の 1 回目になる）。
  for (let group = 1; group <= 10; group += 1) {
    const u = takeU();
    const variants = Array.from({ length: 5 }, () => sentencesOf());
    const incompleteFirst = group >= 9;
    const chosen = [0, ...Array.from({ length: 7 }, () => Math.floor(random() * 5))];
    // 群ごとに SAME と LIGHT が少なくとも 1 つずつ現れるようにする（決まった直し: 4 枚目を 1 枚目と同じ版、5 枚目を違う版にする。不完全な群は 2 枚目を基準にする）。
    const base = incompleteFirst ? 1 : 0;
    chosen[3] = chosen[base] ?? 0;
    if (chosen[4] === chosen[base]) {
      chosen[4] = ((chosen[base] ?? 0) + 1) % 5;
    }
    // 期待の深さ（DUP の表の決め方: 1 回目は最初に認められた FULL、SAME の相手は同じ版で最初に表に入った FULL か LIGHT。SAME は表に入らない）。
    const records: { readonly path: string; readonly variant: number }[] = [];
    let reference: string | null = null;
    for (let member = 1; member <= 8; member += 1) {
      const path = `/perf200/b/g${pad(group)}-p${pad(member)}.html`;
      const variant = chosen[member - 1] ?? 0;
      const failsAsReference = incompleteFirst && member === 1;
      let depth: Perf200Depth = 'FULL';
      let sameAsPath: string | null = null;
      if (reference !== null) {
        const same = records.find((record) => record.variant === variant);
        depth = same === undefined ? 'LIGHT' : 'SAME';
        sameAsPath = same === undefined ? reference : same.path;
      }
      if (!failsAsReference && depth !== 'SAME') {
        records.push({ path, variant });
        reference ??= path;
      }
      const script = failsAsReference
        ? `if (window.innerWidth > 330 && window.innerWidth < 500) { setTimeout(() => { location.href = '${PERF200_SELF_MOVE_TARGET_PATH}'; }, ${String(SELF_MOVE_DELAY_MS)}); }`
        : undefined;
      addPage({ path, group: 'B', role: 'PAGE', depth, sameAsPath }, {
        kind: 'HTML',
        body: documentOf({
          title: `同じ作りの画面 ${pad(group)}`,
          hub: hubPathOf('B'),
          u,
          sentences: variants[variant] ?? [],
          extraMain: disclosureButtonsOf(1, 'more'),
          script: script === undefined ? disclosureScriptOf('SIBLING') : `${disclosureScriptOf('SIBLING')} ${script}`,
        }),
      });
      link('B', path, `同じ作りの画面 ${pad(group)}-${pad(member)}`);
    }
  }
  addPage({ path: PERF200_SELF_MOVE_TARGET_PATH, group: 'B', role: 'DERIVED', required: false }, {
    kind: 'HTML', body: documentOf({ title: '移った先', hub: hubPathOf('B'), u: takeU(), sentences: ['自分で移った先の画面です。'] }),
  });

  // C: 幅の走査 20（1〜10 は CSS だけで組み替える = 一致、11〜20 は読み込みの時だけ幅を読む = 読み直し）。
  for (let index = 1; index <= 20; index += 1) {
    const path = `/perf200/c/stress-${pad(index)}.html`;
    const rereads = index > 10;
    addPage({ path, group: 'C', role: 'PAGE' }, {
      kind: 'HTML',
      body: documentOf({
        title: `幅の画面 ${pad(index)}`,
        hub: hubPathOf('C'),
        u: takeU(),
        sentences: sentencesOf(),
        extraMain: rereads
          ? '<div id="slider" style="height: 80px; background: #cde;">スライダー</div>'
          : '<div class="cards"><div>一つ目の札</div><div>二つ目の札</div><div>三つ目の札</div></div>',
        ...(rereads ? { script: 'document.getElementById("slider").style.width = `${window.innerWidth - 32}px`;' } : {}),
      }),
    });
    link('C', path, `幅の画面 ${pad(index)}`);
  }

  // D: SPA・query だけの変化 15（1〜8 は押すと query だけを変える、9〜15 は押すと SPA の経路へ移る）。移った先は派生の画面（見つかるかは BeakSight の判断）。
  for (let index = 1; index <= 15; index += 1) {
    const path = `/perf200/d/view-${pad(index)}.html`;
    const queryOnly = index <= 8;
    const target = queryOnly ? `${path}?view=2` : `/perf200/d/route-${pad(index)}.html`;
    const u = takeU();
    const sentences = sentencesOf();
    const script = 'document.getElementById("switch").addEventListener("click", () => {'
      + ` history.pushState({}, "", "${target}"); document.getElementById("view").textContent = "切り替えた表示です。"; });`;
    const body = documentOf({
      title: `切り替える画面 ${pad(index)}`,
      hub: hubPathOf('D'),
      u,
      sentences,
      extraMain: '<button type="button" id="switch">表示を切り替える</button><p id="view">はじめの表示です。</p>',
      script,
    });
    addPage({ path, group: 'D', role: 'PAGE' }, { kind: 'HTML', body });
    link('D', path, `切り替える画面 ${pad(index)}`);
    if (queryOnly) {
      addPage({ path: target, group: 'D', role: 'DERIVED', required: false }, null);
    } else {
      addPage({ path: target, group: 'D', role: 'DERIVED', required: false }, { kind: 'HTML', body });
    }
  }

  // E: 兄弟ボタン 5・遅れる反応 5・作り直される要素 5（作り直される画面の 1 つに、名前のないボタン）。
  const modes: readonly ('SIBLING' | 'DELAYED' | 'RECREATED')[] = ['SIBLING', 'DELAYED', 'RECREATED'];
  for (let index = 1; index <= 15; index += 1) {
    const mode = modes[Math.floor((index - 1) / 5)] ?? 'SIBLING';
    const path = `/perf200/e/press-${pad(index)}.html`;
    const unnamed = index === 13;
    addPage({ path, group: 'E', role: 'PAGE', intendedFindings: unnamed ? ['BUTTON_WITHOUT_NAME'] : [] }, {
      kind: 'HTML',
      body: documentOf({
        title: `押す画面 ${pad(index)}`,
        hub: hubPathOf('E'),
        u: takeU(),
        sentences: sentencesOf(),
        extraMain: disclosureButtonsOf(mode === 'SIBLING' ? 3 : 1, 'panel') + (unnamed ? '<button type="button" class="icon"></button>' : ''),
        script: disclosureScriptOf(mode),
      }),
    });
    link('E', path, `押す画面 ${pad(index)}`);
  }

  // F: 検索の FORM 3（GET）・SCRIPT 2（画面の中で絞り込む）。
  for (let index = 1; index <= 5; index += 1) {
    const path = `/perf200/f/search-${pad(index)}.html`;
    const form = index <= 3;
    addPage({ path, group: 'F', role: 'PAGE' }, {
      kind: 'HTML',
      body: documentOf({
        title: `さがす画面 ${pad(index)}`,
        hub: hubPathOf('F'),
        u: takeU(),
        sentences: sentencesOf(),
        extraMain: form
          ? '<form method="get" action="/perf200/f/results.html" role="search"><label>ことば <input type="search" name="q"></label> <button type="submit">さがす</button></form>'
          : '<div role="search"><label>ことば <input type="search" id="filter"></label> <button type="button" id="go">しぼる</button></div><ul id="list"><li>山</li><li>川</li><li>海</li></ul>',
        ...(form ? {} : {
          script: 'document.getElementById("go").addEventListener("click", () => { const word = document.getElementById("filter").value;'
            + ' document.querySelectorAll("#list li").forEach((item) => { item.hidden = word !== "" && !item.textContent.includes(word); }); });',
        }),
      }),
    });
    link('F', path, `さがす画面 ${pad(index)}`);
  }
  addPage({ path: '/perf200/f/results.html', group: 'F', role: 'DERIVED', required: false }, {
    kind: 'HTML', body: documentOf({ title: 'さがした結果', hub: hubPathOf('F'), u: takeU(), sentences: ['さがした結果の画面です。'] }),
  });

  // G: 重複の経路・リダイレクト・範囲の外・削除の語・自分への経路 5。
  const gU = (): number => takeU();
  addPage({ path: '/perf200/g/dup.html', group: 'G', role: 'PAGE' }, {
    kind: 'HTML', body: documentOf({ title: '二つの経路の画面', hub: hubPathOf('G'), u: gU(), sentences: sentencesOf() }),
  });
  link('G', '/perf200/g/dup.html', '二つの経路の画面');
  link('G', '/perf200/g/dup.html#part', '二つの経路の画面（部分）');
  addPage({ path: `/perf200/g/redirect-${String(PERF200_REDIRECT_DELAY_MS)}`, group: 'G', role: 'PAGE' }, {
    kind: 'REDIRECT', location: `/perf200/g/landing-${String(PERF200_REDIRECT_DELAY_MS)}.html`, delayMs: PERF200_REDIRECT_DELAY_MS,
  });
  link('G', `/perf200/g/redirect-${String(PERF200_REDIRECT_DELAY_MS)}`, '移る画面');
  addPage({ path: `/perf200/g/landing-${String(PERF200_REDIRECT_DELAY_MS)}.html`, group: 'G', role: 'DERIVED', required: false }, {
    kind: 'HTML', body: documentOf({ title: '移った先の画面', hub: hubPathOf('G'), u: gU(), sentences: sentencesOf() }),
  });
  addPage({ path: '/perf200/g/outside.html', group: 'G', role: 'PAGE' }, {
    kind: 'HTML',
    body: documentOf({ title: '外へのリンクの画面', hub: hubPathOf('G'), u: gU(), sentences: sentencesOf(), extraMain: '<p><a href="https://example.invalid/perf200">外のサイト</a></p>' }),
  });
  link('G', '/perf200/g/outside.html', '外へのリンクの画面');
  addPage({ path: '/perf200/g/delete.html', group: 'G', role: 'PAGE' }, {
    kind: 'HTML',
    body: documentOf({ title: '削除の語の画面', hub: hubPathOf('G'), u: gU(), sentences: sentencesOf(), extraMain: '<p><a href="/perf200/g/delete-item.html">この項目を削除する</a></p>' }),
  });
  // 一覧のリンクの文には削除の語を入れない（入れると、この画面自体へ移らない）。
  link('G', '/perf200/g/delete.html', '語の画面');
  addPage({ path: '/perf200/g/self.html', group: 'G', role: 'PAGE' }, {
    kind: 'HTML',
    body: documentOf({ title: '自分への経路の画面', hub: hubPathOf('G'), u: gU(), sentences: sentencesOf(), extraMain: '<p><a href="self.html">この画面</a> <a href="./self.html#top">先頭</a></p>' }),
  });
  link('G', '/perf200/g/self.html', '自分への経路の画面');

  // 入口と群の一覧。
  const groups: readonly Perf200Group[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  addPage({ path: PERF200_START_PATH, group: null, role: 'HUB' }, {
    kind: 'HTML', body: hubDocumentOf('200 画面の入口', takeU(), groups.map((group) => ({ href: hubPathOf(group), text: `群 ${group} の一覧` }))),
  });
  for (const group of groups) {
    addPage({ path: hubPathOf(group), group, role: 'HUB' }, {
      kind: 'HTML', body: hubDocumentOf(`群 ${group} の一覧`, takeU(), hubLinks.get(group) ?? []),
    });
  }
  if (nextU > 3 ** 5) {
    throw new Error('the perf200 site has more templates than the heading patterns can tell apart');
  }
  const frozenPages = Object.freeze([...pages]);
  return Object.freeze({
    seed,
    pages: frozenPages,
    responseOf: (pathname: string): Perf200Response | null => documents.get(pathname) ?? null,
  });
}

/** 群の 200 画面（`role: 'PAGE'`）。 */
export const perf200GroupPagesOf = (site: Perf200Site): readonly Perf200Page[] => site.pages.filter(({ role }) => role === 'PAGE');

/** 期待の集合: 点検されるべき画面（必須）と、見つかってよい派生の画面。 */
export function expectedPerf200Pages(site: Perf200Site): { readonly required: readonly Perf200Page[]; readonly optional: readonly Perf200Page[] } {
  return {
    required: site.pages.filter(({ required }) => required),
    optional: site.pages.filter(({ required }) => !required),
  };
}
