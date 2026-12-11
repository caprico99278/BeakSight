// D-04（Q39b）: ターゲット設定のパスから検証の文脈を読む口の型と、読めないときを `undefined` にする読み方の持ち主（ジョブの管理 `../audit-job-manager.ts` の
// 開始とログインの登録で同じ書き方が 3 か所にあったものを 1 つにした。振る舞いは同じ）。
import type { ProfileValidationContext } from '../../profile-policy.js';

/** ターゲット JSON のパスから、検証の文脈を返す（読めなければ `undefined`）。画面のサーバは、`loadConfig` で読む。 */
export type AuditJobContextResolver = (
  targetConfigPath: string,
) => Promise<ProfileValidationContext | undefined> | ProfileValidationContext | undefined;

/** 検証の文脈を読む。読む口が投げたときも `undefined`（読めない）。 */
export async function validationContextOf(resolveContext: AuditJobContextResolver, targetConfigPath: string): Promise<ProfileValidationContext | undefined> {
  try {
    return await resolveContext(targetConfigPath);
  } catch {
    return undefined;
  }
}
