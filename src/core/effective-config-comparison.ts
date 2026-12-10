/**
 * 実効の設定の比べの唯一の owner（RS1 で `src/orchestration/run-checkpoint.ts` から移した。中断した Run の再開の設計書 4.7）。点検の Run を再開するかの選び方
 * （`selectRunToResume`）と、止まった連なりの点検の段を飛ばすかの判定（ジョブの管理。`src/control/` は orchestration を読み込めない）が使う。
 * - `effectiveConfigDifferences`: JSON の値としての深い比べ。`resumeConfigDifferences`: 比べない項目（`RESUME_CONFIG_IGNORED_PATHS`）を除いた違い。
 * - `authenticatedRunConfig`: 認証つきの Run の有効な設定（`audit.interactions: false`。`src/orchestration/authenticated-run.ts` が同じ名前で公開し直す）。
 * - `chainAuditEffectiveConfigOf`: 画面のサーバから起動したまとめて実行の点検の段が記録する実効の設定（ワーカーの上書き `withAuditSendPolicyOverride` の送信の扱いと、
 *   認証つきの Run の有効な設定。表示と出力先は比べない項目）。
 * 入出力を持たない純粋な関数だけ。
 */
import type { AuditSendPolicyName } from './audit-send-policy.js';
import type { EffectiveAuditConfig } from './evidence-types.js';
import { isRecord } from './guards.js';

/** JSON の値としての項目の一覧（値が `undefined` の項目は、JSON にないものとして除く）。 */
const jsonKeys = (value: Readonly<Record<string, unknown>>): string[] =>
  Object.keys(value).filter((key) => value[key] !== undefined);

/** 2つの値が、JSON の値として同じか（配列は順を含めて比べる）。 */
const sameJsonValue = (left: unknown, right: unknown): boolean => {
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((item, index) => sameJsonValue(item, right[index]));
  }
  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) {
      return false;
    }
    const leftKeys = jsonKeys(left);
    const rightKeys = new Set(jsonKeys(right));
    return leftKeys.length === rightKeys.size
      && leftKeys.every((key) => rightKeys.has(key) && sameJsonValue(left[key], right[key]));
  }
  return left === right;
};

/** `saved` と `current` の違う項目のパス（`.` でつなぐ）を `differences` に加える。オブジェクトの中だけを項目ごとにたどる。 */
const collectJsonDifferences = (saved: unknown, current: unknown, path: string, differences: string[]): void => {
  if (!isRecord(saved) || !isRecord(current)) {
    if (!sameJsonValue(saved, current)) {
      differences.push(path);
    }
    return;
  }
  const savedKeys = jsonKeys(saved);
  const currentKeys = jsonKeys(current);
  const keys = [...savedKeys, ...currentKeys.filter((key) => !savedKeys.includes(key))];
  for (const key of keys) {
    const childPath = path === '' ? key : `${path}.${key}`;
    if (!savedKeys.includes(key) || !currentKeys.includes(key)) {
      differences.push(childPath);
    } else {
      collectJsonDifferences(saved[key], current[key], childPath, differences);
    }
  }
};

/**
 * 保存した実効の設定と、今回の実効の設定が、完全に同じかを確かめる（設計書 4.7）。違う項目のパス（例: `crawl.maxPages`）を返し、
 * 同じなら空の配列を返す。比べ方は、JSON の値としての深い比較である（配列は順を含めて比べ、違えば配列の項目のパスを返す）。
 * パスは、保存した設定の項目の順に並べ、今回の設定にだけある項目を最後に加える。
 * AS-b（設計書 `2026-10-19-beaksight-audit-send-policy-design.md` 2.1）: 監査の段の送信の扱い（`audit.sendPolicy`）も比べる（比べない項目にしない）。
 * LG-4（テストの組の設計書 3.7.3、3.7.5）: 項目を持たない設定（AS-b の前の保存）を `READ_ONLY` と読み替えずに比べる（項目のない保存は「設定が違う」になり、
 * 黙って前の方針で再開しない）。
 */
export function effectiveConfigDifferences(saved: EffectiveAuditConfig, current: EffectiveAuditConfig): readonly string[] {
  const differences: string[] = [];
  collectJsonDifferences(saved, current, '', differences);
  return Object.freeze(differences);
}

/**
 * 再開する Run を選ぶときに比べない、実効の設定の項目のパスの閉じた一覧（設計書 4.7。R5-fix-round-1）。パスの書き方は、
 * `effectiveConfigDifferences` が返すパスと同じ。`selectRunToResume` は、違う項目から、これらのパスを除いてから、設定が違うかを決める。
 * - `output.directory`（`--output` の上書きを含む）: 出力先は、途中の Run を探す場所そのものである。書き方が違っても（例: 相対のパスと、
 *   同じ場所の絶対のパス）、同じ出力先の途中の Run を再開できるようにする（R5b の報告）。
 * - `browser.headed`（画面の表示の設定と、`--headed`・`--headless` の上書きを含む）: 表示は、承認に結ばれるプロファイルの改訂の外にある
 *   （FM-2 fix round 1。設計書 `2026-10-19-beaksight-fewer-manual-steps-design.md` 2.2）。表示を切り替えただけで、中断した Run が再開できなく
 *   ならないようにする。Guard・Context・上限は表示で変わらない。
 * 並びは、`effectiveConfigDifferences` が返す順（保存の実効の設定の項目の順）である。
 */
export const RESUME_CONFIG_IGNORED_PATHS = Object.freeze(['browser.headed', 'output.directory'] as const);

const RESUME_CONFIG_IGNORED_PATH_SET: ReadonlySet<string> = new Set(RESUME_CONFIG_IGNORED_PATHS);

/** 再開のときに比べる違い（`effectiveConfigDifferences` から、比べない項目 `RESUME_CONFIG_IGNORED_PATHS` を除いたもの。並びは同じ）。 */
export const resumeConfigDifferences = (saved: EffectiveAuditConfig, current: EffectiveAuditConfig): readonly string[] =>
  Object.freeze(effectiveConfigDifferences(saved, current).filter((path) => !RESUME_CONFIG_IGNORED_PATH_SET.has(path)));

/**
 * 認証つきの Run の有効な設定（Task 25 の設計書 4.7 と、変更履歴の 2026-10-10 の Blocker の行の (1)）。Interaction（クリックによる操作の
 * 確かめ）を行わないことを、`audit.interactions: false` で記録する（`run.json` の `effectiveConfig`。ページの結果を PARTIAL にしない）。
 * ほかの項目（速さの上限を含む）は変えない。入力は変えない。
 */
export function authenticatedRunConfig(config: EffectiveAuditConfig): EffectiveAuditConfig {
  return { ...config, audit: { ...config.audit, interactions: false } };
}

/**
 * RS1: 読み込んだターゲット設定（上書きなし）から、画面のサーバから起動したまとめて実行の点検の段が記録する実効の設定を作る（送信の扱いはプロファイルの表示の
 * 設定の値。まとめて実行はいつも認証つきの Run）。表示（`browser.headed`）と出力先は、比べない項目なので当てない。
 */
export const chainAuditEffectiveConfigOf = (config: EffectiveAuditConfig, sendPolicy: AuditSendPolicyName): EffectiveAuditConfig =>
  authenticatedRunConfig({ ...config, audit: { ...config.audit, sendPolicy } });
