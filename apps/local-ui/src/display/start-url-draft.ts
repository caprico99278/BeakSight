/**
 * 開始の URL から、作成の画面が埋める案（Task 43 の設計書 4.2。区分 a。T43b。認証の設定の案は MI-3 で `src/control/auth/auth-setup-proposal.ts` へ移した）。純粋な関数だけ（ブラウザ側とサーバの両方が使う）。
 * - 埋めた値は、保存されていない案（設計書 3 章）。利用者が変えられ、保存したものだけが通る。
 * - 開始の URL の判定（受けるか、Origin、ホスト名、path）は `src/config/target-config-draft.ts` の部品を使う（写さない）。
 * - プロファイルの ID の案（`profileIdSuggestionOf`）と、作るファイルの場所（`generatedTargetConfigPathOf`）は、Q26 で `src/control/profile-id-draft.ts` へ
 *   移した（画面のサーバも使うため。サーバは表示の部品を読まない）。
 */
import { startUrlOriginOf } from '../../../../src/config/target-config-draft.js';
import { profileIdSuggestionOf } from '../../../../src/control/profile-id-draft.js';

/** 作成の画面の案（プロファイルの ID と許可 Origin）。 */
export interface ProfileDraft {
  readonly profileId: string;
  readonly allowedOrigins: readonly string[];
}

/** 開始の URL から、作成の画面の案を作る。受けない開始の URL では、どちらも空。 */
export const profileDraftOf = (startUrl: string): ProfileDraft => {
  const origin = startUrlOriginOf(startUrl);
  return { profileId: profileIdSuggestionOf(startUrl), allowedOrigins: origin === undefined ? [] : [origin] };
};

// MI-3: 認証の設定の画面の案（監査の path と成功の画面の path。`authSetupDraftOf`）の作り方は、ジョブの管理と同じ 1 か所
// （`src/control/auth/auth-setup-proposal.ts`）へ移した。
