// 認証つきの読み取りの操作の判定と候補（設計書 `doc/design/2026-11-30-beaksight-auth-read-interactions-design.md` 2 章の 6）。ブラウザを使わない。
// - 認証つき（`AUTHENTICATED`）だけ、確定の語と切り替えを押さない。公開（省略）は今のまま押す。
// - 認証つきの判定は、認証つきの発見で作った候補だけを受け取る（印のない候補は押さない）。
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { discoverInteractionCandidates } from '../../src/interaction/discover-candidates.js';
import { classifyInteractionCandidate, type InteractionAdmission, type InteractionCandidate, type InteractionReadScope } from '../../src/safety/interaction-policy.js';
import { adaptFakePage } from '../helpers/interaction-candidate-reads.js';

const factsOf = (name: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  names: name === '' ? [] : [name], methods: [], htmxDelete: false, urls: [], baseUrl: 'http://127.0.0.1/', chosenTexts: [], inRow: false, frame: null,
  confirmText: null, ...overrides,
});
const raw = (name: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  ordinal: 0, tagName: 'button', role: null, accessibleName: name, normalizedText: name, ariaExpanded: null, ariaControls: null, ariaSelected: null,
  controlledVisible: null, controlledHidden: null, controlledText: null, formAssociated: false, formMethod: null, formAction: null, rawHref: null,
  documentUrl: 'http://127.0.0.1/', documentOrigin: 'http://127.0.0.1', download: false, type: 'button', disabled: false, visible: true,
  toggleAction: false, destructiveFacts: factsOf(name), boundingBox: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 }, ...overrides,
});
const candidateOf = async (scope: InteractionReadScope | undefined, name: string, overrides: Record<string, unknown> = {}): Promise<InteractionCandidate> => {
  const page = adaptFakePage({
    evaluate: async () => ({ candidates: [raw(name, overrides)], completeness: 'COMPLETE', domWorkUsed: 1, controlledTexts: [] }),
  } as unknown as Page);
  const [candidate] = (await discoverInteractionCandidates(page, undefined, undefined, scope)).candidates;
  if (candidate === undefined) throw new Error('no candidate');
  return candidate;
};
const authenticated = async (name: string, overrides: Record<string, unknown> = {}): Promise<InteractionAdmission['reason']> =>
  classifyInteractionCandidate(await candidateOf('AUTHENTICATED', name, overrides), 'AUTHENTICATED').reason;

const COMMIT = 'COMMIT_ACTION_SKIPPED';
const DESTRUCTIVE = 'DESTRUCTIVE_ACTION_SKIPPED';
const TOGGLE = 'TOGGLE_ACTION_SKIPPED';
const SAFE = 'MECHANICALLY_SAFE';

describe('認証つきの読み取りの操作の判定（取りこぼしと誤検出の表）', () => {
  it.each([
    [COMMIT, ['保存', '下書き保存', '公開', '公開する', '非公開', '送信', '承認', '申請', '確定', '提出する', '登録', '更新', '却下', '差し戻し', '公開中にする', '承認済みに変更', '複製',
      '公開日を変更して保存', 'Save', 'Publish', 'Submit', 'Send', 'Approve', 'Confirm', 'Reject', 'Duplicate', 'ｓａｖｅ']],
    [DESTRUCTIVE, ['一括', '一括公開', '無効', '停止', '取消', '削除', 'Bulk actions', 'Disable', 'Delete']],
    ['AI_ACTION_SKIPPED', ['AI で要約']],
    [SAFE, ['追加', '編集', '新規作成', '詳細', '絞り込み', '並べ替え', '次へ', '20件', 'タブ', '開く', 'メニュー', '公開日', '更新日時', '送信先', '承認者', '申請一覧', '公開中', '承認済み',
      '承認待ち', 'Add', 'Edit', 'New', 'Details', 'Filter', 'Sort', 'Next', 'Menu', 'Saved', 'Published', 'Sender', '']],
  ] as const)('%s', async (reason, names) => {
    expect(await Promise.all(names.map(async (name) => [name, await authenticated(name)]))).toEqual(names.map((name) => [name, reason]));
  });

  it('切り替え（スイッチ・押した状態・メニューのチェック）は、名前によらず押さない', async () => {
    expect(await authenticated('通知', { toggleAction: true })).toBe(TOGGLE);
    expect(await authenticated('', { role: 'switch', toggleAction: true })).toBe(TOGGLE);
  });

  it('名前のないアイコンだけのボタンは、アイコンの手がかりが確定・削除の語なら押さず、ほかは押す', async () => {
    const icon = (token: string): Promise<string> => authenticated('', { destructiveFacts: factsOf('', { iconTokens: [token] }) });
    expect(await Promise.all(['lucide lucide-save', 'fa-paper-plane', 'lucide lucide-trash-2', 'bi-bin', 'lucide lucide-ellipsis', 'fa-chevron-down'].map(icon)))
      .toEqual([COMMIT, COMMIT, DESTRUCTIVE, DESTRUCTIVE, SAFE, SAFE]);
    // 名前のあるボタンは、名前だけで決める。
    expect(await authenticated('詳細', { destructiveFacts: factsOf('詳細', { iconTokens: ['lucide-send'] }) })).toBe(SAFE);
  });

  it('確かめの枠の中の「はい」「OK」は押さず、閉じるは押す', async () => {
    const inDialog = (name: string, confirmText: string | null): Promise<string> => authenticated(name, { destructiveFacts: factsOf(name, { confirmText }) });
    expect([await inDialog('はい', '変えますか'), await inDialog('OK', '変えますか'), await inDialog('閉じる', '変えますか'), await inDialog('OK', null)])
      .toEqual([COMMIT, COMMIT, SAFE, SAFE]);
  });

  it('選択の欄とチェックボックスは、自分の名前で決め、並んだ選択肢の文字と今の値では拒まない', async () => {
    const choices = factsOf('停止中 公開 削除', { chosenTexts: ['停止中'] });
    expect(await authenticated('状態', { tagName: 'select', type: 'select-one', destructiveFacts: choices })).toBe(SAFE);
    expect(await authenticated('一括操作', { tagName: 'select', type: 'select-one', destructiveFacts: choices })).toBe(DESTRUCTIVE);
    expect(await authenticated('選択', { tagName: 'input', type: 'checkbox', destructiveFacts: factsOf('on', { chosenTexts: ['停止中'] }) })).toBe(SAFE);
    expect(await authenticated('公開する', { tagName: 'input', type: 'checkbox', destructiveFacts: factsOf('on') })).toBe(COMMIT);
    expect(await authenticated('状態', { tagName: 'select', type: 'select-one', formAssociated: true, formMethod: 'get', formAction: 'http://127.0.0.1/' }))
      .toBe('FORM_ASSOCIATED');
  });

  it('公開の Run は、候補の形も判定も今のまま', async () => {
    const save = await candidateOf(undefined, '保存', { toggleAction: true });
    expect(save).not.toHaveProperty('commitAction');
    expect(save).not.toHaveProperty('toggleAction');
    expect(classifyInteractionCandidate(save).reason).toBe(SAFE);
    expect((await candidateOf('AUTHENTICATED', '保存')).candidateId).toBe(save.candidateId);
  });

  it('印のない候補と形の違う印は、認証つきでは押さない。印のある候補は、公開の判定でも押さない', async () => {
    expect(classifyInteractionCandidate(await candidateOf(undefined, '詳細'), 'AUTHENTICATED').reason).toBe('MALFORMED_CANDIDATE');
    expect(classifyInteractionCandidate(await candidateOf('AUTHENTICATED', '保存')).reason).toBe(COMMIT);
    const marked = await candidateOf('AUTHENTICATED', '詳細');
    expect(classifyInteractionCandidate({ ...marked, toggleAction: 'no' as never }, 'AUTHENTICATED').reason).toBe('MALFORMED_CANDIDATE');
    await expect(candidateOf('AUTHENTICATED', '詳細', { toggleAction: undefined })).rejects.toThrow('Invalid browser interaction boolean');
  });
});
