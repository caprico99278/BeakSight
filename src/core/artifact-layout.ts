/**
 * artifact の配置（ディレクトリとファイルの名前、パスの組み立て）の唯一の owner（Task 14〜17 の設計書 6.1.2、6.1.8。CC-023）。
 * - Page Auditor（スクリーンショット）、Run Coordinator（Run のディレクトリ）、`ArtifactWriter`（書き出し）、表示用モデル（Evidence と
 *   ファイルの対応）は、どれもここから取る。ほかの場所で、配置の名前やパスを組み立てない。
 * - Run のディレクトリからの相対パスは、区切りを `/` にする（artifact の中に書く値。環境によらない）。
 *   ファイルのパス（`runArtifactDirectory`、`artifactFilePath`）は、実行している環境の区切りにする（`node:path` の `join`）。
 * - 配置:
 *   - `<出力先>/<runId>/`: `run.json`、`audit.json`、`report.html`、`beaksight-audit-bundle_<プロファイルの名前>_YYYYMMDDHHmmss.zip`
 *     （ChatGPT 用バンドル。画面のジョブはプロファイルの名前の部分つき、CLI は名前の部分なしの `beaksight-audit-bundle_YYYYMMDDHHmmss.zip`。PRE42-BN。
 *     日時は、その Run の最後の実行の終わりの時刻。UTC。Run の ID と同じ書式。名前は `bundleFileName` で作り、`isBundleFileName` で
 *     見分ける。ChatGPT 用バンドルのファイル名の設計書 2.1）
 *   - 書き込みのジョブの `<runId>/`（T32c）: `action-run.json`、`action-evidence.json`、`approval-summary.json`、`action-report.html`、
 *     `beaksight-action-bundle_YYYYMMDDHHmmss.zip`（日時は `action-run.json` の `finishedAt`。`actionBundleFileName`・`isActionBundleFileName`）
 *   - `pages/<pageId>/`: `page.json`、`visible-text.txt`
 *   - `pages/<pageId>/<ビューポート>/`: `viewport.png`、`full-page.png`（Page Auditor が撮る。Task 14 の設計 4.5.5）
 *   - 再試行の前の試行のスクリーンショット: `pages/<pageId>/retry-<n>/<ビューポート>/`（DEF-007）
 * - Run のディレクトリからの相対パスが安全かどうかの検証（`isPortableRelativeArtifactPath`、`isPortableArtifactPathSegment`）も、
 *   ここだけで行う（CC-027）。スクリーンショットの収集、`ArtifactWriter`、ChatGPT 用バンドルは、どれもここを使う。
 * - 中断した Run の再開のための保存（チェックポイント）の配置（中断した Run の再開の設計書 4.1）:
 *   - `checkpoint/`: `state.json`、`state.prev.json`、`frontier.jsonl`（Q41。巡回の記録の、足すだけの journal。設計書 4.3.3）
 *   - `checkpoint/pages/<pageId>.json`: ページの保存
 *   保存のファイルを読み書きし、消すのは `ArtifactWriter` である。ここは、名前とパスだけを持つ。
 * - PREFLIGHT が Run のディレクトリの直下に作る一時ファイルの名前（接頭辞と接尾辞）も、ここに置く（PREFLIGHT が作り、再開のときの
 *   後始末で `ArtifactWriter` が消す。report の層は orchestration を import しないため）。
 * - Run のディレクトリを排他的に作る処理（`createRunArtifactDirectory`。DEF-009）と、Run のディレクトリの一覧の読み取り
 *   （`listRunDirectories` と、それから保存のあるものを選ぶ `listCheckpointRunDirectories`。読むだけ）も、ここに置く。このファイルで
 *   入出力を行うのは、これらだけである。
 */
import { mkdir, readdir, stat } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import type { PageId, RunId, ViewportProfile } from './contracts.js';
import type { ScreenshotCaptureType } from './evidence-types.js';
import { errorCodeOf } from './errors.js';
import { isPositiveSafeInteger } from './guards.js';
import { isPageId, isRunId } from './ids.js';
import {
  compareCodeUnits,
  hasControlCharacter,
  removeBidiControls,
  removeLoneSurrogates,
  replaceControlOrLineSeparators,
} from './text.js';
import {
  COMPACT_UTC_TIMESTAMP_LENGTH,
  formatCompactUtcTimestamp,
  isCompactUtcTimestamp,
  parseCompactUtcTimestamp,
} from './utc-timestamp.js';
import { isWindowsReservedDeviceName } from './windows-reserved-names.js';

/**
 * Run のディレクトリの直下のファイルの名前（ChatGPT 用バンドルを除く。バンドルの名前は日時を含むので、`bundleFileName` で作る）。
 */
export const RUN_ARTIFACT_FILE_NAMES = Object.freeze({
  run: 'run.json',
  audit: 'audit.json',
  report: 'report.html',
} as const);

/**
 * PL-R（設計書 `doc/design/2026-10-26-beaksight-plain-ui-design.md` 14 章、13 章の 13）: 監査の Run のディレクトリの直下の、報告の小さなまとめ
 * （`schemas/report-summary.schema.json`）の名前。報告（`report.html`）を作る時に、同じ表示用モデルから `ArtifactWriter.writePresentation` が書く。画面の作業の
 * 画面は、大きな `audit.json` を読まずに、これだけを読んで問題の数を出す。必ず書く成果物（`RUN_ARTIFACT_FILE_NAMES`）には入れない（前の書き手の Run にはない）。
 */
export const REPORT_SUMMARY_ARTIFACT_FILE_NAME = 'report-summary.json';

/**
 * 発見のジョブ（Task 27。T27d）の Run のディレクトリの直下の成果物の名前。監査の Run の成果物（`RUN_ARTIFACT_FILE_NAMES`）とは別に置く
 * （監査の Run には書かないので、監査の Run のファイルの一覧に入れない）。
 */
export const DISCOVERY_ARTIFACT_FILE_NAME = 'discovery.json';

/**
 * DEF-200（設計書 `2026-11-04-beaksight-login-session-design.md` 3.4 の 9）: 操作さがしの続きのための状態の保存の、Run のディレクトリからの相対パス（区切りは `/`）。
 * 監査の保存と同じ `checkpoint/` に置く（監査の状態の保存とは別のファイル）。
 */
export const DISCOVERY_CHECKPOINT_RELATIVE_PATH = 'checkpoint/discovery-state.json';

/**
 * Q54a（C-12。中断した Run の再開の設計書 4.3.3 と同じ形）: 操作さがしの状態の保存の、足すだけの journal（待ち行列・読んだ画面などの、前の保存から変わった分の行）の、
 * Run のディレクトリからの相対パス。状態の保存（`DISCOVERY_CHECKPOINT_RELATIVE_PATH`）は、この journal の長さと SHA-256 を持つ。
 */
export const DISCOVERY_CHECKPOINT_JOURNAL_RELATIVE_PATH = 'checkpoint/discovery-state.jsonl';

/**
 * READ の確かめのジョブ（Task 27。T27e）の Run のディレクトリの直下の成果物の名前。発見のジョブと同じく、監査の Run の成果物とは別に置く。
 */
export const READ_EVIDENCE_ARTIFACT_FILE_NAME = 'read-evidence.json';

/**
 * 入口の確かめのジョブ（Task 43。T43c）の Run のディレクトリの直下の成果物の名前（`schemas/entry-check.schema.json`）。発見のジョブと同じく、監査の
 * Run の成果物とは別に置く。
 */
export const ENTRY_CHECK_ARTIFACT_FILE_NAME = 'entry-check.json';

/**
 * 書き込みのジョブ（Task 30。T30e）の Run のディレクトリの直下の成果物の名前（`schemas/action-run.schema.json`。ワーカーが書き、親が読む）。
 * T30f（CC-084）: `src/control/job/write-job-start.ts` から、成果物の名前の owner のここに移した。
 */
export const ACTION_RUN_ARTIFACT_FILE_NAME = 'action-run.json';

/**
 * 書き込みのジョブの報告（Task 32 の設計書 4.1。T32c）の Run のディレクトリの直下の成果物の名前。書き込みの報告の証拠
 * （`schemas/action-evidence.schema.json`）、承認の要約（`schemas/approval-summary.schema.json`）、HTML の報告。どれもワーカーが Run の終わりに
 * ArtifactWriter で書く。書き込みのバンドルの名前は日時を含むので、`actionBundleFileName` で作る。
 */
export const ACTION_EVIDENCE_ARTIFACT_FILE_NAME = 'action-evidence.json';
export const APPROVAL_SUMMARY_ARTIFACT_FILE_NAME = 'approval-summary.json';
export const ACTION_REPORT_ARTIFACT_FILE_NAME = 'action-report.html';

/**
 * ChatGPT 用バンドルのファイル名の部品（`<語幹><区切り>[<名前の部分><区切り>]<YYYYMMDDHHmmss><拡張子>`。ChatGPT 用バンドルのファイル名の設計書 2.1。
 * 名前の部分は PRE42-BN）。
 */
const BUNDLE_FILE_NAME_STEM = 'beaksight-audit-bundle';
const BUNDLE_FILE_NAME_TIME_SEPARATOR = '_';
const BUNDLE_FILE_NAME_EXTENSION = '.zip';
/** 新しい形のバンドルの名前の、日時の前の部分（`beaksight-audit-bundle_`）。 */
const BUNDLE_FILE_NAME_PREFIX = `${BUNDLE_FILE_NAME_STEM}${BUNDLE_FILE_NAME_TIME_SEPARATOR}`;
/** `bundleFileName` の誤りの文で、時刻の名前として示す語。 */
const BUNDLE_TIME_SUBJECT = 'end time of the last execution for the bundle name';
/** 書き込みのバンドルの名前の語幹（`beaksight-action-bundle_YYYYMMDDHHmmss.zip`。T32c。区切りと拡張子は監査のバンドルと同じ）。 */
const ACTION_BUNDLE_FILE_NAME_STEM = 'beaksight-action-bundle';
/** 書き込みのバンドルの名前の、日時の前の部分（`beaksight-action-bundle_`）。 */
const ACTION_BUNDLE_FILE_NAME_PREFIX = `${ACTION_BUNDLE_FILE_NAME_STEM}${BUNDLE_FILE_NAME_TIME_SEPARATOR}`;
/** `actionBundleFileName` の誤りの文で、時刻の名前として示す語。 */
const ACTION_BUNDLE_TIME_SUBJECT = 'finish time of action-run.json for the write bundle name';

/** 日時つきのバンドルの名前（`<日時の前の部分><YYYYMMDDHHmmss><拡張子>`。監査と書き込みのバンドルで共通）。 */
const timestampedBundleFileName = (prefix: string, compactTimestamp: string): string =>
  `${prefix}${compactTimestamp}${BUNDLE_FILE_NAME_EXTENSION}`;

/** 日時つきのバンドルの名前（`prefix` と、ASCII の数字14桁と、`.zip`）か（監査と書き込みのバンドルで共通）。 */
const isTimestampedBundleFileName = (prefix: string, name: string): boolean =>
  name.startsWith(prefix)
  && name.endsWith(BUNDLE_FILE_NAME_EXTENSION)
  && isCompactUtcTimestamp(name.slice(prefix.length, name.length - BUNDLE_FILE_NAME_EXTENSION.length));

/**
 * ChatGPT 用バンドルの名前の、プロファイルの名前の部分の長さの上限（コードポイントの数。PRE42-BN）。名前の全体は
 * `beaksight-audit-bundle_<名前の部分>_YYYYMMDDHHmmss.zip`（固定の部分は 43 文字）で、書き出しの一時ファイル（`.<名前>.<UUID>.tmp`）は、さらに
 * 42 文字長い。名前の部分がすべて BMP の外の文字（UTF-16 で 2 単位）でも、一時ファイルの名前は 213 単位で、Windows の 1 区切りの上限（255）に
 * 収まる。BMP の文字なら、一時ファイルの名前は 149 文字までで、Run のディレクトリのパスが 100 文字程度でも、パス全体が 260 文字に収まる。
 * プロファイルの名前（profileId）の上限（63 文字）を切らない値にする。
 */
export const MAX_BUNDLE_FILE_NAME_LABEL_LENGTH = 64;

/** 名前の部分で、Windows のファイル名に使えない文字（`<>:"/\|?*`。制御文字は `replaceControlOrLineSeparators` で置き換える）。 */
const BUNDLE_LABEL_FORBIDDEN_CHARACTERS = /[<>:"/\\|?*]/gu;
/** 名前の部分の、使えない文字を置き換える文字。 */
const BUNDLE_LABEL_REPLACEMENT = '_';
/** 名前の部分の、先頭の空白。 */
const BUNDLE_LABEL_LEADING_SPACES = /^\s+/u;
/** 名前の部分の、末尾の空白と `.`。 */
const BUNDLE_LABEL_TRAILING_SPACES_AND_DOTS = /[\s.]+$/u;
/** 予約の名前を避けるために、名前の部分の前に付ける文字。 */
const BUNDLE_LABEL_RESERVED_NAME_ESCAPE = '_';

/** 先頭の空白と、末尾の空白と `.` を外す。 */
const trimBundleLabel = (label: string): string =>
  label.replace(BUNDLE_LABEL_LEADING_SPACES, '').replace(BUNDLE_LABEL_TRAILING_SPACES_AND_DOTS, '');

/** コードポイントの数で `maxLength` までに切り（サロゲートの対を分けない）、切った後の末尾の空白と `.` を外す。 */
const truncateBundleLabel = (label: string, maxLength: number): string => {
  const codePoints = [...label];
  return codePoints.length <= maxLength ? label : trimBundleLabel(codePoints.slice(0, maxLength).join(''));
};

/**
 * プロファイルの名前から、ChatGPT 用バンドルの名前に入れる部分を作る（PRE42-BN。純粋な関数。名前の部分を作るのは、ここだけである）。
 * 1. 表示の向きを変える文字と、対のないサロゲートを除く（ファイル名の見た目を偽らない。URL に符号化できない値を作らない）。
 * 2. Windows で使えない文字（`<>:"/\|?*`）と、制御文字（Cc）と、行と段落の区切り（U+2028、U+2029）を `_` にする。
 * 3. 先頭の空白と、末尾の空白と `.` を外す。
 * 4. コードポイントの数で `MAX_BUNDLE_FILE_NAME_LABEL_LENGTH` までに切り、切った後の末尾の空白と `.` を外す。
 * 5. Windows の予約の名前（最初の `.` より前の部分で判定。`isWindowsReservedDeviceSegment`）なら、前に `_` を付ける（上限を超えたら、もう一度切る）。
 * 日本語などの文字は、そのまま使う。結果が空なら、空の文字列を返す（名前の部分を省く）。結果をもう一度渡すと、同じ値を返す（`isBundleFileName` が、
 * この性質で名前の部分を確かめる）。文字列でない値は、`RangeError` を投げる。
 */
export function bundleFileNameLabelOf(profileName: string): string {
  const given: unknown = profileName;
  if (typeof given !== 'string') {
    throw new RangeError('profile name for the bundle name must be a string');
  }
  const replaced = replaceControlOrLineSeparators(removeLoneSurrogates(removeBidiControls(given)), BUNDLE_LABEL_REPLACEMENT)
    .replace(BUNDLE_LABEL_FORBIDDEN_CHARACTERS, () => BUNDLE_LABEL_REPLACEMENT);
  const label = truncateBundleLabel(trimBundleLabel(replaced), MAX_BUNDLE_FILE_NAME_LABEL_LENGTH);
  if (label.length === 0 || !isWindowsReservedDeviceSegment(label)) {
    return label;
  }
  return truncateBundleLabel(`${BUNDLE_LABEL_RESERVED_NAME_ESCAPE}${label}`, MAX_BUNDLE_FILE_NAME_LABEL_LENGTH);
}

/**
 * ChatGPT 用バンドルのファイル名（ChatGPT 用バンドルのファイル名の設計書 2.1。PRE42-BN）。名前を作るのは、ここだけである。
 * - `profileName` があり、名前の部分（`bundleFileNameLabelOf`）が空でなければ、`beaksight-audit-bundle_<名前の部分>_YYYYMMDDHHmmss.zip`
 *   （画面のジョブ。プロファイルの名前は、ファイル名だけに使う）。
 * - `profileName` がない（CLI の実行）か、名前の部分が空なら、`beaksight-audit-bundle_YYYYMMDDHHmmss.zip`（今の形）。
 * - AUD-1d: `part` の部の数が 2 以上なら、日時の後に `_part<番号>` を付ける（例: `beaksight-audit-bundle_YYYYMMDDHHmmss_part1.zip`）。1 部のときと省略は
 *   今の名前。番号が 1 から部の数までの整数でなければ `RangeError`。
 * `finishedAt` は、その Run の最後の実行の終わりの時刻（`RunSummary.executions` の最後の `finishedAt`。ISO 8601）。
 * 日時は UTC で、Run の ID と同じ書式（`formatCompactUtcTimestamp`）にする。同じ Run の結果とプロファイルの名前からは、同じ名前になる
 * （書き出しの時刻は使わない）。文字列でない値、時刻として読めない文字列、UTC の年が4桁でない時刻、文字列でないプロファイルの名前は、
 * `RangeError` を投げる。
 */
export function bundleFileName(finishedAt: string, profileName?: string, part?: BundleFilePart): string {
  const given: unknown = finishedAt;
  if (typeof given !== 'string') {
    throw new RangeError(`${BUNDLE_TIME_SUBJECT} must be an ISO 8601 string`);
  }
  if (part !== undefined && !(isPositiveSafeInteger(part.partNumber) && isPositiveSafeInteger(part.partCount) && part.partNumber <= part.partCount)) {
    throw new RangeError(`bundle part must be 1 to the part count: ${String(part.partNumber)} of ${String(part.partCount)}`);
  }
  const label = profileName === undefined ? '' : bundleFileNameLabelOf(profileName);
  const prefix = label.length === 0 ? BUNDLE_FILE_NAME_PREFIX : `${BUNDLE_FILE_NAME_PREFIX}${label}${BUNDLE_FILE_NAME_TIME_SEPARATOR}`;
  const name = timestampedBundleFileName(prefix, formatCompactUtcTimestamp(new Date(given), BUNDLE_TIME_SUBJECT));
  // AUD-1d: 2 部以上のときだけ、日時の後に `_part<番号>` を付ける（1 部のときは今の名前）。
  return part === undefined || part.partCount === 1
    ? name
    : `${name.slice(0, -BUNDLE_FILE_NAME_EXTENSION.length)}${BUNDLE_FILE_NAME_PART_SEPARATOR}${part.partNumber}${BUNDLE_FILE_NAME_EXTENSION}`;
}

/** AUD-1d: バンドルの部の番号と数（`bundleFileName` の第 3 引数。1 から）。 */
export interface BundleFilePart {
  readonly partNumber: number;
  readonly partCount: number;
}

/** AUD-1d: 部の名前の、日時の後の印（`_part<番号>`）。 */
const BUNDLE_FILE_NAME_PART_SEPARATOR = '_part';
/** 部の名前の末尾（`_part` と、0 で始まらない数字）。 */
const BUNDLE_FILE_NAME_PART_SUFFIX = /_part([1-9][0-9]*)$/u;

/** バンドルの名前の、接頭辞と拡張子を除いた中身から、部の印を分ける（部の印がなければ番号は `null`）。 */
const splitBundlePart = (body: string): { readonly body: string; readonly partNumber: number | null } => {
  const match = BUNDLE_FILE_NAME_PART_SUFFIX.exec(body);
  const partNumber = match === null ? null : Number(match[1]);
  return match === null || partNumber === null || !isPositiveSafeInteger(partNumber)
    ? { body, partNumber: null }
    : { body: body.slice(0, match.index), partNumber };
};

/**
 * AUD-1d: ChatGPT 用バンドルの名前の、部の番号（`_part<番号>` の形。1 部だけの名前は `null`）と、部の印を除いた名前（同じ組の部に共通。組の鍵に使う）。
 * バンドルの名前でなければ `null`。
 */
export function bundleFilePartOf(name: string): { readonly setName: string; readonly partNumber: number | null } | null {
  if (!isBundleFileName(name)) {
    return null;
  }
  const body = name.slice(BUNDLE_FILE_NAME_PREFIX.length, name.length - BUNDLE_FILE_NAME_EXTENSION.length);
  const { body: setBody, partNumber } = splitBundlePart(body);
  return { setName: `${BUNDLE_FILE_NAME_PREFIX}${setBody}${BUNDLE_FILE_NAME_EXTENSION}`, partNumber };
}

/**
 * AUD-1d: 名前の一覧のうち、いちばん新しいバンドルの組（日時の新しい組。日時が同じなら、部の印を除いた名前のコード単位の大きい組）の、全部の部の名前（部の番号の順。
 * 1 部だけの名前は、その 1 つ）。バンドルの名前でないものは見ない。なければ空。画面が配るバンドルを選ぶのに使う。
 */
export function newestBundleFileSetOf(names: readonly string[]): readonly string[] {
  const parts = names.flatMap((name) => {
    const part = bundleFilePartOf(name);
    const timestamp = bundleFileNameTimestampOf(name);
    return part === null || timestamp === null ? [] : [{ name, timestamp, ...part }];
  });
  const newest = parts.reduce<(typeof parts)[number] | null>((best, candidate) => {
    if (best === null) {
      return candidate;
    }
    // 日時は同じ長さの ASCII の数字なので、コード単位の比べがそのまま新しさの比べになる。
    return candidate.timestamp > best.timestamp || (candidate.timestamp === best.timestamp && candidate.setName > best.setName) ? candidate : best;
  }, null);
  return newest === null
    ? []
    : parts
        .filter(({ setName }) => setName === newest.setName)
        .sort((left, right) => (left.partNumber ?? 0) - (right.partNumber ?? 0))
        .map(({ name }) => name);
}

/**
 * ChatGPT 用バンドルの名前の日時（ASCII の数字14桁）。名前の部分つきの形（`beaksight-audit-bundle_<名前の部分>_<14桁>.zip`）と、名前の部分のない形
 * （`beaksight-audit-bundle_<14桁>.zip`）の、末尾の 14 桁を返す。日時は末尾の固定の長さで読むので、名前の部分に `_` や数字があっても取り違えない。
 * AUD-1d: 部の名前（日時の後に `_part<番号>`）も受ける。
 * 名前の部分は、`bundleFileNameLabelOf` が同じ値を返すもの（作り直しても変わらないもの）だけを受ける。日時のない名前と、バンドルの名前でない
 * ものは `null`。
 */
export function bundleFileNameTimestampOf(name: string): string | null {
  if (!name.startsWith(BUNDLE_FILE_NAME_PREFIX) || !name.endsWith(BUNDLE_FILE_NAME_EXTENSION)) {
    return null;
  }
  const { body } = splitBundlePart(name.slice(BUNDLE_FILE_NAME_PREFIX.length, name.length - BUNDLE_FILE_NAME_EXTENSION.length));
  if (isCompactUtcTimestamp(body)) {
    return body;
  }
  const timestamp = body.slice(-COMPACT_UTC_TIMESTAMP_LENGTH);
  const separatorIndex = body.length - COMPACT_UTC_TIMESTAMP_LENGTH - BUNDLE_FILE_NAME_TIME_SEPARATOR.length;
  if (separatorIndex <= 0 || !isCompactUtcTimestamp(timestamp) || !body.startsWith(BUNDLE_FILE_NAME_TIME_SEPARATOR, separatorIndex)) {
    return null;
  }
  const label = body.slice(0, separatorIndex);
  return bundleFileNameLabelOf(label) === label ? timestamp : null;
}

/**
 * ChatGPT 用バンドルの名前か。次の2つの形を真にする（PRE42-BN）。
 * - 名前の部分つきの形（`beaksight-audit-bundle_<名前の部分>_<ASCII の数字14桁>.zip`。名前の部分は `bundleFileNameLabelOf` が作る形のもの）
 * - 名前の部分のない形（`beaksight-audit-bundle_<ASCII の数字14桁>.zip`。CLI の今の形）
 * 似た名前（拡張子の違い、桁の違い、前後に文字があるもの、大文字と小文字の違い、作り直すと変わる名前の部分、空の名前の部分）は偽にする。
 * LG-4（テストの組の設計書 3.7.5）: 日時のない前の形（`beaksight-audit-bundle.zip`）は、もう見分けない（画面は配らず、書き手は片付けない）。
 * `ArtifactWriter.writePresentation` が、Run のディレクトリの直下の古いバンドルを見分けるために使う（プロファイルの名前が変わった後の、前の名前の
 * バンドルも見分ける）。
 */
export function isBundleFileName(name: string): boolean {
  return bundleFileNameTimestampOf(name) !== null;
}

/**
 * 書き込みのバンドルのファイル名（`beaksight-action-bundle_YYYYMMDDHHmmss.zip`。Task 32 の設計書 4.1。T32c）。名前を作るのは、ここだけである。
 * `finishedAt` は、同じ Run の `action-run.json` の `finishedAt`（UTC の 14 桁）で、そのまま名前に使う（同じ Run の記録からは、同じ名前になる。
 * 書き出しの時刻は使わない）。監査のバンドル（`bundleFileName`）が受ける時刻は ISO 8601 だが、書き込みのジョブの記録の日時は 14 桁なので、
 * 14 桁を受ける。文字列でない値、14 桁の数字でない値、ありえない日時（`parseCompactUtcTimestamp` が読めない値）は、`RangeError` を投げる。
 */
export function actionBundleFileName(finishedAt: string): string {
  const given: unknown = finishedAt;
  if (typeof given !== 'string' || parseCompactUtcTimestamp(given) === null) {
    throw new RangeError(`${ACTION_BUNDLE_TIME_SUBJECT} must be a 14-digit UTC timestamp`);
  }
  return timestampedBundleFileName(ACTION_BUNDLE_FILE_NAME_PREFIX, given);
}

/**
 * 書き込みのバンドルの名前か（`beaksight-action-bundle_` と、ASCII の数字14桁と、`.zip`。T32c）。前の形の名前はない。似た名前（拡張子の違い、
 * 桁の違い、前後に文字があるもの、大文字と小文字の違い）と、監査のバンドルの名前は偽にする（監査のバンドルの判定 `isBundleFileName` も、
 * 書き込みのバンドルの名前を偽にする）。
 */
export function isActionBundleFileName(name: string): boolean {
  return isTimestampedBundleFileName(ACTION_BUNDLE_FILE_NAME_PREFIX, name);
}

/** `pages/<pageId>/` の中のファイルの名前。 */
export const PAGE_ARTIFACT_FILE_NAMES = Object.freeze({
  page: 'page.json',
  visibleText: 'visible-text.txt',
} as const);
export type PageArtifactFile = keyof typeof PAGE_ARTIFACT_FILE_NAMES;

/** ページごとのディレクトリ（`<この名前>/<pageId>/`）を置く、Run のディレクトリの直下のディレクトリの名前。 */
export const PAGES_ARTIFACT_DIRECTORY = 'pages';

/** 再試行の前の試行のスクリーンショットを置くディレクトリの名前の接頭辞（`retry-<試行の番号>`。DEF-007）。 */
export const RETRY_ARTIFACT_DIRECTORY_PREFIX = 'retry-';

/**
 * EV-5（設計者の判断 2026-11-16）: 時間切れの後の再開で読み直したページのスクリーンショットを置くディレクトリの名前の接頭辞（`pages/<pageId>/revisit-<番号>/`。
 * 番号は、そのページの読み直しの順。前の結果の画像を上書きしないため。読み直しを採ったときだけ、そのページの結果がここを指す）。
 */
const REVISIT_ARTIFACT_DIRECTORY_PREFIX = 'revisit-';

/** EV-5: 番号つきのディレクトリの名前（`<接頭辞><正の整数>`）の番号（違えば `null`）。 */
const numberedDirectoryIndexOf = (name: string, prefix: string): number | null => {
  if (!name.startsWith(prefix)) {
    return null;
  }
  const digits = name.slice(prefix.length);
  return /^[1-9][0-9]*$/u.test(digits) && isPositiveSafeInteger(Number(digits)) ? Number(digits) : null;
};

/** EV-5: 画像の相対パス（`screenshotRelativePath`）の、読み直しの番号（`pages/<pageId>/revisit-<番号>/…`。読み直しでない画像は `null`）。 */
export const revisitIndexOfScreenshotPath = (relativePath: string): number | null => {
  const [directory, , segment] = relativePath.split('/');
  return directory === PAGES_ARTIFACT_DIRECTORY && segment !== undefined ? numberedDirectoryIndexOf(segment, REVISIT_ARTIFACT_DIRECTORY_PREFIX) : null;
};

/**
 * AUD-3d: 幅の走査の幅ごとの viewport の画像を置くディレクトリの名前の接頭辞（`<ビューポート>/stress-<幅>/viewport.png`）。
 */
export const STRESS_WIDTH_SCREENSHOT_DIRECTORY_PREFIX = 'stress-';

/** AUD-3d の続き: 落ち着いた後の確かめ直しの段の viewport の画像を置くディレクトリの名前（`<ビューポート>/recheck/viewport.png`）。 */
export const RECHECK_SCREENSHOT_DIRECTORY = 'recheck';

/**
 * AUD-4d: フォーカスしても隠れたままの要素で撮った、フォーカスを当てたままの viewport の画像のディレクトリの名前の接頭辞（`focus-<その時点の確かめの中の番号>`。
 * 幅の走査の幅では `stress-<幅>/focus-<番号>`）。
 */
export const FOCUS_CHECK_SCREENSHOT_DIRECTORY_PREFIX = 'focus-';
/**
 * EV-2: 対象まで動かして撮った viewport の画像のディレクトリの名前の接頭辞（`reveal-<その時点の中の番号>`。幅の走査の幅では `stress-<幅>/reveal-<番号>`）。
 */
export const REVEAL_SCREENSHOT_DIRECTORY_PREFIX = 'reveal-';
/**
 * AUD-2（設計書 `2026-11-19-beaksight-audit-result-review-fixes-design.md` 5.2）: 通知の枠を隠す前に撮った viewport の画像のディレクトリの名前
 * （`<ビューポート>/before-hide/viewport.png`。幅の走査の幅では `stress-<幅>/before-hide/viewport.png`）。
 */
export const BEFORE_HIDE_SCREENSHOT_DIRECTORY = 'before-hide';
/** COV-4 の区切り 3: 見るだけの点検の操作で開いた状態の画像のディレクトリの名前の頭（`state-<番号>`。番号は 1 から）。 */
export const OPENED_STATE_SCREENSHOT_DIRECTORY_PREFIX = 'state-';

/** DEF-375 の M-9: 画像の相対パス（`screenshotRelativePath`）の、開いた状態の番号（開いた状態の画像でなければ `null`）。 */
export const openedStateIndexOfScreenshotPath = (relativePath: string): number | null =>
  relativePath.split('/').map((segment) => numberedDirectoryIndexOf(segment, OPENED_STATE_SCREENSHOT_DIRECTORY_PREFIX)).find((index) => index !== null) ?? null;

/** スクリーンショットのファイルの名前（撮り方ごと）。 */
export const SCREENSHOT_FILE_NAMES = Object.freeze({
  VIEWPORT: 'viewport.png',
  FULL_PAGE: 'full-page.png',
} as const satisfies Record<ScreenshotCaptureType, string>);

/** 再開のための保存（チェックポイント）を置く、Run のディレクトリの直下のディレクトリの名前（中断した Run の再開の設計書 4.1）。 */
export const CHECKPOINT_ARTIFACT_DIRECTORY = 'checkpoint';

/** `checkpoint/` の中のファイルの名前（状態の保存、1つ前の状態の保存、Q41 の巡回の記録の journal。設計書 4.1、4.3、4.3.3）。 */
export const CHECKPOINT_ARTIFACT_FILE_NAMES = Object.freeze({
  state: 'state.json',
  previousState: 'state.prev.json',
  frontierJournal: 'frontier.jsonl',
} as const);
export type CheckpointArtifactFile = keyof typeof CHECKPOINT_ARTIFACT_FILE_NAMES;

/** ページの保存（`<pageId>.json`）を置くディレクトリの、Run のディレクトリからの相対パス（区切りは `/`。`checkpoint/pages`）。 */
export const CHECKPOINT_PAGES_ARTIFACT_DIRECTORY = `${CHECKPOINT_ARTIFACT_DIRECTORY}/${PAGES_ARTIFACT_DIRECTORY}`;

/** ページの保存のファイルの名前の接尾辞（`<pageId>.json`）。 */
const CHECKPOINT_PAGE_FILE_SUFFIX = '.json';

/** PREFLIGHT が出力先を確かめるために、Run のディレクトリの直下に作って消す一時ファイルの名前の接頭辞（`<接頭辞><UUID><接尾辞>`）。 */
export const PREFLIGHT_TEMPORARY_FILE_PREFIX = '.beaksight-preflight-';
/** PREFLIGHT の一時ファイルの名前の接尾辞。 */
export const PREFLIGHT_TEMPORARY_FILE_SUFFIX = '.tmp';

/** Run の artifact を置くディレクトリ（`<出力先の根>/<runId>`。区切りは実行している環境のもの）。 */
export function runArtifactDirectory(outputDirectory: string, runId: RunId): string {
  return join(outputDirectory, runId);
}

/** ページのファイルの、Run のディレクトリからの相対パス（区切りは `/`。例: `pages/PAGE-000001/page.json`）。 */
export const pageArtifactRelativePath = (pageId: PageId, file: PageArtifactFile): string =>
  `${PAGES_ARTIFACT_DIRECTORY}/${pageId}/${PAGE_ARTIFACT_FILE_NAMES[file]}`;

/** `checkpoint/` の中のファイルの、Run のディレクトリからの相対パス（区切りは `/`。例: `checkpoint/state.json`）。 */
export const checkpointArtifactRelativePath = (file: CheckpointArtifactFile): string =>
  `${CHECKPOINT_ARTIFACT_DIRECTORY}/${CHECKPOINT_ARTIFACT_FILE_NAMES[file]}`;

/** ページの保存の、Run のディレクトリからの相対パス（区切りは `/`。例: `checkpoint/pages/PAGE-000001.json`）。 */
export const checkpointPageArtifactRelativePath = (pageId: PageId): string =>
  `${CHECKPOINT_PAGES_ARTIFACT_DIRECTORY}/${pageId}${CHECKPOINT_PAGE_FILE_SUFFIX}`;

/**
 * `checkpoint/pages/` の中のファイルの名前が、ページの保存の名前（`<pageId>.json`。ページの ID は `isPageId` の形）なら、その
 * ページの ID を返す。そうでなければ `null`（再開のときの後始末で、ページの保存だけを見分けるために使う）。
 */
export function checkpointPageIdOfFileName(fileName: string): PageId | null {
  if (!fileName.endsWith(CHECKPOINT_PAGE_FILE_SUFFIX)) {
    return null;
  }
  const pageId = fileName.slice(0, -CHECKPOINT_PAGE_FILE_SUFFIX.length);
  return isPageId(pageId) ? pageId : null;
}

/** PREFLIGHT の一時ファイルの名前（接頭辞と接尾辞の間に1文字以上ある）か。 */
export const isPreflightTemporaryFileName = (fileName: string): boolean =>
  fileName.length > PREFLIGHT_TEMPORARY_FILE_PREFIX.length + PREFLIGHT_TEMPORARY_FILE_SUFFIX.length
  && fileName.startsWith(PREFLIGHT_TEMPORARY_FILE_PREFIX)
  && fileName.endsWith(PREFLIGHT_TEMPORARY_FILE_SUFFIX);

/**
 * スクリーンショットの、Run のディレクトリからの相対パス（区切りは `/`）。
 * 最終の試行（`retryAttempt` が `null`）は `pages/<pageId>/<ビューポート>/<ファイル名>`、再試行の前の試行は
 * `pages/<pageId>/retry-<retryAttempt>/<ビューポート>/<ファイル名>`（DEF-007）。
 * `retryAttempt` が正の安全な整数でも `null` でもない場合は、`RangeError` を投げる。
 * AUD-3d: 幅の走査の幅の viewport の画像（`stressWidth` が正の安全な整数）は、ビューポートの下の `stress-<幅>/` に置く。落ち着いた後の確かめ直しの段の
 * viewport の画像（`recheck` が真）は、ビューポートの下の `recheck/` に置く。どちらも `VIEWPORT` だけで、両方は指定できない。
 * EV-2: 対象まで動かして撮った画像（`revealIndex`）は、`reveal-<番号>/` に置く（`VIEWPORT` だけ。確かめ直しとフォーカスの画像とは重ねない）。
 * EV-5: 時間切れの後の再開で読み直したページの画像（`revisitIndex`）は、ページの下の `revisit-<番号>/` に置く（前の結果の画像を上書きしない）。
 */
export function screenshotRelativePath(
  pageId: PageId,
  viewport: ViewportProfile,
  captureType: ScreenshotCaptureType,
  retryAttempt: number | null,
  stressWidth: number | null = null,
  recheck = false,
  focusIndex: number | null = null,
  openedStateIndex: number | null = null,
  revealIndex: number | null = null,
  revisitIndex: number | null = null,
): string {
  if (revisitIndex !== null && !isPositiveSafeInteger(revisitIndex)) {
    throw new RangeError(`revisit index must be a positive safe integer: ${String(revisitIndex)}`);
  }
  if (revealIndex !== null && (!isPositiveSafeInteger(revealIndex) || captureType !== 'VIEWPORT' || recheck || focusIndex !== null)) {
    throw new RangeError(`a reveal screenshot must be a VIEWPORT capture of a positive safe integer index: ${String(revealIndex)}`);
  }
  if (openedStateIndex !== null && (!isPositiveSafeInteger(openedStateIndex) || captureType !== 'VIEWPORT' || stressWidth !== null)) {
    throw new RangeError(`an opened state screenshot must be a VIEWPORT capture of a positive safe integer index: ${String(openedStateIndex)}`);
  }
  if (retryAttempt !== null && !isPositiveSafeInteger(retryAttempt)) {
    throw new RangeError(`retry attempt must be a positive safe integer: ${String(retryAttempt)}`);
  }
  if (stressWidth !== null && (!isPositiveSafeInteger(stressWidth) || captureType !== 'VIEWPORT' || recheck)) {
    throw new RangeError(`a stress width screenshot must be a VIEWPORT capture of a positive safe integer width: ${String(stressWidth)}`);
  }
  if (recheck && (captureType !== 'VIEWPORT' || focusIndex !== null)) {
    throw new RangeError('a recheck screenshot must be a VIEWPORT capture');
  }
  if (focusIndex !== null && (!isPositiveSafeInteger(focusIndex) || captureType !== 'VIEWPORT')) {
    throw new RangeError(`a focus check screenshot must be a VIEWPORT capture of a positive safe integer index: ${String(focusIndex)}`);
  }
  const retryDirectory = retryAttempt === null ? [] : [`${RETRY_ARTIFACT_DIRECTORY_PREFIX}${retryAttempt}`];
  const stressDirectory = stressWidth === null ? [] : [`${STRESS_WIDTH_SCREENSHOT_DIRECTORY_PREFIX}${stressWidth}`];
  const stageDirectory = recheck
    ? [RECHECK_SCREENSHOT_DIRECTORY]
    : focusIndex !== null
      ? [`${FOCUS_CHECK_SCREENSHOT_DIRECTORY_PREFIX}${focusIndex}`]
      : revealIndex === null ? [] : [`${REVEAL_SCREENSHOT_DIRECTORY_PREFIX}${revealIndex}`];
  // COV-4 の区切り 3: 見るだけの点検の操作で開いた状態の画像（`state-<番号>`。その状態の確かめ直し・フォーカスの確かめの画像は、その下の `recheck`・`focus-<番号>`）。
  const openedStateDirectory = openedStateIndex === null ? [] : [`${OPENED_STATE_SCREENSHOT_DIRECTORY_PREFIX}${openedStateIndex}`];
  // EV-5: 読み直しの画像は、ページの下の `revisit-<番号>/`（その下は、ふだんと同じ並び）。
  const revisitDirectory = revisitIndex === null ? [] : [`${REVISIT_ARTIFACT_DIRECTORY_PREFIX}${revisitIndex}`];
  return [
    PAGES_ARTIFACT_DIRECTORY, pageId, ...revisitDirectory, ...retryDirectory, viewport, ...stressDirectory, ...openedStateDirectory, ...stageDirectory, SCREENSHOT_FILE_NAMES[captureType],
  ].join('/');
}

/** DEF-376: 縦に長いページの全体の画像を分けた、2 枚目からの画像を置くディレクトリの名前の接頭辞（`part-<何枚目か>`。1 枚目は今までの所）。 */
const FULL_PAGE_PART_DIRECTORY_PREFIX = 'part-';

/** DEF-376: 全体の画像のパス `path`（区切りは `/`）の、`part` 枚目（1 から）の画像のパス。1 枚目は `path` のまま、2 枚目からはファイルの前に `part-<n>/` を置く。 */
export function fullPagePartRelativePath(path: string, part: number): string {
  if (!isPositiveSafeInteger(part)) {
    throw new RangeError(`full-page part must be a positive safe integer: ${String(part)}`);
  }
  if (part === 1) {
    return path;
  }
  const fileAt = path.lastIndexOf('/') + 1;
  return `${path.slice(0, fileAt)}${FULL_PAGE_PART_DIRECTORY_PREFIX}${String(part)}/${path.slice(fileAt)}`;
}

/** DEF-376: `part-<n>`（2 以上）のディレクトリの名前か。 */
export const isFullPagePartDirectoryName = (name: string): boolean => (numberedDirectoryIndexOf(name, FULL_PAGE_PART_DIRECTORY_PREFIX) ?? 0) >= 2;

/**
 * AUD-2（5.2）: 通知の枠を隠す前に撮った viewport の画像の、Run のディレクトリからの相対パス（主の画像・幅の画像と同じ並びで、ファイルの前に
 * `before-hide/` を置く）。
 */
export function beforeHideScreenshotRelativePath(
  pageId: PageId,
  viewport: ViewportProfile,
  retryAttempt: number | null,
  stressWidth: number | null,
  revisitIndex: number | null,
): string {
  const base = screenshotRelativePath(pageId, viewport, 'VIEWPORT', retryAttempt, stressWidth, false, null, null, null, revisitIndex);
  const fileAt = base.lastIndexOf('/');
  return `${base.slice(0, fileAt)}/${BEFORE_HIDE_SCREENSHOT_DIRECTORY}${base.slice(fileAt)}`;
}

/**
 * `createRunArtifactDirectory` の結果。
 * - `ok` が真: Run のディレクトリを、この呼び出しで新しく作った。
 * - `ok` が偽: 作れなかった。`alreadyExists` は、Run のディレクトリ（同じ名前のもの）がすでにあった（`EEXIST`）場合だけ真。
 *   出力先を作れなかった場合などは偽。`error` は、失敗した `mkdir` が投げた値そのもの。
 */
export type RunArtifactDirectoryCreation =
  | { readonly ok: true; readonly runDirectory: string }
  | { readonly ok: false; readonly runDirectory: string; readonly alreadyExists: boolean; readonly error: unknown };

/**
 * Run のディレクトリ（`runArtifactDirectory(outputDirectory, runId)`）を、排他的に作る（DEF-009。Task 18 の前の整理の設計書 第6章）。
 * Run Coordinator が、Run の開始の時点（PREFLIGHT の前）で呼ぶ。同じ `runId` の2つの Run が、同じディレクトリに書かないためである。
 * - 親のディレクトリ（出力先）は、`recursive` で作る（すでにあってよい）。
 * - Run のディレクトリそのものは、`recursive` なしで作る。すでにあれば（ディレクトリでもファイルでも）失敗にする。
 * - 失敗は、例外にせず、結果（`ok` が偽）で返す。何を消すことも、書き換えることもしない。
 * 例外を投げる（reject する）のは、`runId` がパスの区切り1つとして安全でない場合（`RangeError`）だけで、そのときは何も作らない。
 */
export async function createRunArtifactDirectory(outputDirectory: string, runId: RunId): Promise<RunArtifactDirectoryCreation> {
  if (!isPortableArtifactPathSegment(runId)) {
    throw new RangeError(`run ID is not a portable path segment: ${JSON.stringify(runId)}`);
  }
  const runDirectory = runArtifactDirectory(outputDirectory, runId);
  try {
    await mkdir(outputDirectory, { recursive: true });
  } catch (error) {
    return Object.freeze({ ok: false, runDirectory, alreadyExists: false, error });
  }
  try {
    await mkdir(runDirectory);
  } catch (error) {
    return Object.freeze({ ok: false, runDirectory, alreadyExists: errorCodeOf(error) === 'EEXIST', error });
  }
  return Object.freeze({ ok: true, runDirectory });
}

/** DEF-281: 同じ秒の Run の ID に足す連番の数（01〜99。2 桁）。 */
const SAME_SECOND_RUN_ID_SUFFIXES = 99;
/** DEF-281: 連番の桁の数。 */
const SAME_SECOND_RUN_ID_SUFFIX_WIDTH = 2;

/** `createRunArtifactDirectoryForStart` の結果（作った、または最後に試した Run の ID つき）。 */
export type RunArtifactDirectoryStart = RunArtifactDirectoryCreation & { readonly runId: RunId };

/**
 * 新しい Run のディレクトリを、排他的に作る（DEF-009）。DEF-281: 開始の秒から作った `baseRunId` の名前がすでにあれば（同じ出力先で同じ秒に
 * 始めた Run）、その後ろに 2 桁の連番（01〜99）を足した名前を順に試す（`RUN-` と数字だけなので `isRunId` とスキーマの pattern に合い、名前の順は
 * 時刻の順のまま）。すでにある名前のほかの失敗は、そこで返す。99 まですべてあれば、最後に試した名前の失敗（`alreadyExists`）を返す。
 * 作る処理そのものは `createRunArtifactDirectory`（排他。何も消さず、書き換えない）。
 */
export async function createRunArtifactDirectoryForStart(outputDirectory: string, baseRunId: RunId): Promise<RunArtifactDirectoryStart> {
  let runId = baseRunId;
  let created = await createRunArtifactDirectory(outputDirectory, runId);
  for (let suffix = 1; !created.ok && created.alreadyExists && suffix <= SAME_SECOND_RUN_ID_SUFFIXES; suffix += 1) {
    runId = `${baseRunId}${String(suffix).padStart(SAME_SECOND_RUN_ID_SUFFIX_WIDTH, '0')}` as RunId;
    created = await createRunArtifactDirectory(outputDirectory, runId);
  }
  return Object.freeze({ ...created, runId });
}

/** `listRunDirectories` の1件（Run の ID と、Run のディレクトリ）。 */
export interface RunArtifactDirectoryEntry {
  readonly runId: RunId;
  readonly runDirectory: string;
}

/** `listCheckpointRunDirectories` の1件（Run の ID と、Run のディレクトリ）。 */
export type CheckpointRunDirectory = RunArtifactDirectoryEntry;

/** 出力先がない（出力先そのものか、途中の区切りがない、またはディレクトリでない）ことを表す、読み取りの失敗の `code`。 */
const MISSING_OUTPUT_DIRECTORY_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR']);

/**
 * 出力先（`outputDirectory`）の直下の、名前が Run の ID の形（`isRunId`、`isPortableArtifactPathSegment`）のディレクトリの一覧を、名前の順
 * （コード単位の順）に返す（中断した Run の再開の設計書 4.7.1 の「実行中の Run の確かめ」。読むだけ）。保存の有無は問わない。
 * - 出力先がない場合（途中の区切りがファイルの場合を含む）は、空の一覧を返す（作らない）。出力先を読めないほかの失敗は、その例外で reject する。
 * - リンク（symlink、junction）は、たどらない（ディレクトリとして数えない）。
 */
export async function listRunDirectories(outputDirectory: string): Promise<readonly RunArtifactDirectoryEntry[]> {
  let entries;
  try {
    entries = await readdir(outputDirectory, { withFileTypes: true });
  } catch (error) {
    const code = errorCodeOf(error);
    if (code !== null && MISSING_OUTPUT_DIRECTORY_CODES.has(code)) {
      return Object.freeze([]);
    }
    throw error;
  }
  const runIds: RunId[] = [];
  for (const entry of entries) {
    const { name } = entry;
    if (entry.isDirectory() && isRunId(name) && isPortableArtifactPathSegment(name)) {
      runIds.push(name);
    }
  }
  return Object.freeze(runIds.sort(compareCodeUnits).map((runId) => Object.freeze({
    runId,
    runDirectory: runArtifactDirectory(outputDirectory, runId),
  })));
}

/** `path` が、ファイルとしてあるか（ないか、ファイルでないか、調べられない場合は偽）。 */
const isExistingFile = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
};

/**
 * 出力先（`outputDirectory`）の直下の Run のディレクトリ（`listRunDirectories` の一覧）のうち、`checkpoint/state.json` か
 * `checkpoint/state.prev.json` があるものの一覧を、名前の順（コード単位の順）に返す（中断した Run の再開の設計書 4.7。読むだけ）。
 * - 出力先がない場合は、空の一覧を返す（作らない）。出力先を読めないほかの失敗は、その例外で reject する。
 * - リンク（symlink、junction）は、たどらない（ディレクトリとして数えない）。名前とリンクの判定は、`listRunDirectories` の1か所で行う。
 * - 保存が使えるかどうか（JSON、スキーマ、整合）は確かめない。読んで確かめるのは `ArtifactWriter.readCheckpoint` である。
 */
export async function listCheckpointRunDirectories(outputDirectory: string): Promise<readonly CheckpointRunDirectory[]> {
  const listed: CheckpointRunDirectory[] = [];
  for (const run of await listRunDirectories(outputDirectory)) {
    const hasCheckpoint = await isExistingFile(artifactFilePath(run.runDirectory, checkpointArtifactRelativePath('state')))
      || await isExistingFile(artifactFilePath(run.runDirectory, checkpointArtifactRelativePath('previousState')));
    if (hasCheckpoint) {
      listed.push(run);
    }
  }
  return Object.freeze(listed);
}

/** Run のディレクトリからの相対パス（区切りは `/`）を、Run のディレクトリの下のファイルのパス（環境の区切り）にする。 */
export const artifactFilePath = (runDirectory: string, relativePath: string): string =>
  join(runDirectory, ...relativePath.split('/'));

/**
 * パスのどこにも含めない `:`（DEF-056）。NTFS の代替データストリーム（`run.json:stream`）、Windows のドライブ（`C:`）、URL のスキーム
 * （`file:`）を、まとめて拒む。
 */
const STREAM_DRIVE_OR_SCHEME_SEPARATOR = ':';
/** 区切りの末尾に置かない文字（DEF-056。Windows は、区切りの末尾の `.` と空白を落として開くので、別のファイルを指す）。 */
const TRAILING_DOT_OR_SPACE = /[. ]$/u;
/** 区切りの、拡張子の始まり（デバイス名は、最初の `.` より前の部分で判定する）。 */
const EXTENSION_SEPARATOR = '.';

/** 区切り1つ（`/` を含まない）の、最初の `.` より前の部分（末尾の空白を除く）が、Windows のデバイス名か（DEF-056）。 */
const isWindowsReservedDeviceSegment = (segment: string): boolean => {
  const extensionStart = segment.indexOf(EXTENSION_SEPARATOR);
  const stem = (extensionStart < 0 ? segment : segment.slice(0, extensionStart)).trimEnd();
  return isWindowsReservedDeviceName(stem);
};

/** 区切り1つ（`/` を含まない）として安全か（空・`.`・`..` でなく、末尾が `.` か空白でなく、Windows のデバイス名でない）。 */
const isPortableSegmentText = (segment: string): boolean =>
  segment.length > 0
  && segment !== '.'
  && segment !== '..'
  && !TRAILING_DOT_OR_SPACE.test(segment)
  && !isWindowsReservedDeviceSegment(segment);

/**
 * Run のディレクトリからの相対パス（区切りは `/`）として安全か（CC-027。検証の唯一の owner）。
 * 区切りは `/` で、空・`.`・`..` の区切りがなく（先頭と末尾の `/` も認めない）、絶対パス・バックスラッシュ・制御文字（Cc のすべて）・
 * `:`（ドライブ、URL のスキーム、NTFS の代替データストリーム）を含まず、どの区切りも、末尾が `.` か空白でなく、Windows のデバイス名
 * （`WINDOWS_RESERVED_DEVICE_NAMES`。大文字と小文字を問わず、拡張子つきも）でないとき、真を返す（DEF-056）。日本語などの文字は、
 * そのまま認める。文字列でない値は、偽を返す。不正な場合に、どの例外を投げるかは、呼び出す側が決める。
 */
export function isPortableRelativeArtifactPath(path: unknown): path is string {
  return (
    typeof path === 'string'
    && path.length > 0
    && !path.includes('\\')
    && !path.includes(STREAM_DRIVE_OR_SCHEME_SEPARATOR)
    && !hasControlCharacter(path)
    && !posix.isAbsolute(path)
    && !win32.isAbsolute(path)
    && path.split('/').every(isPortableSegmentText)
  );
}

/**
 * Run のディレクトリからの相対パスの、区切り1つとして安全か（`runId`、`pageId` など。CC-027）。
 * `isPortableRelativeArtifactPath` の規則に合い、`/` を含まないとき、真を返す。
 */
export const isPortableArtifactPathSegment = (segment: unknown): segment is string =>
  isPortableRelativeArtifactPath(segment) && !segment.includes('/');
