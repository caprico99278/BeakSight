/**
 * 版ごとの組み立て（SWAP-1。設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 2 章）の置き場所と、版を読む側の決まりの唯一の owner。
 * - 置き場所: `<置き場>/builds/<buildId>/{package.json,dist/,build-info.json}`。今の版は `builds/current.json`。`buildId` は、出力の中身の SHA-256（16 進）。
 *   監査の本体はリポジトリの root、管理画面は `apps/local-ui/` の下に、それぞれ `builds/` を持つ。作る側は `tools/build/version-store.ts`。
 * - 版は、今の版（`current.json`）だけから決める。環境変数・起動の引数から版を選ぶ口は作らない（Gate `local-ui-runtime-boundary`）。
 * - 使用中の印: `builds/in-use/<buildId>.<process の ID>`（空のファイル）。片付けは、印の process が動いている版を消さない。印が残っても、process が
 *   終わっていれば片付けが消し、ID が使い回されていれば版が残るだけ（消さない側）。
 * - 読む側の順: 印を置いてから、版があるかを確かめる（片付けは、版の名前を変えてから印を見直すので、どちらの順で重なっても、使う版は消えない）。
 * - 入れ替えの材料（SWAP-2。設計書 7 章）: `current.json` の `swappableFrom`（どの版からの入れ替えに印が付いているか）と、版の `dist/swap-digest.json`
 *   （`tools/build/swap-digest.ts` が求める）。判定は `src/control/job/version-swap.ts`。前の形の `current.json`（欄なし）も読める。
 * - このファイルは、Node の型の除去（管理画面の起動の部品）でも、ビルドの出力の 1 ファイルの写し（`dist/` の入口）でも読めるよう、`node:` のほかを import しない。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 版の置き場の名前。 */
export const BUILDS_DIRECTORY_NAME = 'builds';
/** 今の版を書くファイル（置き場の中）。 */
export const CURRENT_BUILD_FILE_NAME = 'current.json';
/** 版の情報のファイル（版のフォルダの中）。 */
export const BUILD_INFO_FILE_NAME = 'build-info.json';
/** 版の出力のフォルダ（版のフォルダの中）。 */
export const BUILD_OUTPUT_DIRECTORY_NAME = 'dist';
/** 使用中の印のフォルダ（置き場の中）。 */
export const BUILD_USES_DIRECTORY_NAME = 'in-use';
/** 入れ替えの判定の digest のファイル（版の出力の中。`{ digest }`。求められなかった組み立てでは `null`）。 */
export const SWAP_DIGEST_FILE_NAME = 'swap-digest.json';

/** SHA-256 の 16 進（版の ID と、入れ替えの判定の digest）。 */
const SHA_256_HEX = /^[0-9a-f]{64}$/u;
const isSha256Hex = (value: unknown): value is string => typeof value === 'string' && SHA_256_HEX.test(value);
const BUILD_USE = /^([0-9a-f]{64})\.(\d+)$/u;

/** 版の ID の形か（置き場の外を指す名前・空の値を通さない）。 */
export const isBuildId = (value: unknown): value is string => isSha256Hex(value);

/** 版。 */
export interface BuildVersion {
  readonly buildId: string;
  /** 版のフォルダ（`<置き場>/<buildId>`）。 */
  readonly directory: string;
}

/** 今の版のファイル（`current.json`）の中身。 */
export interface CurrentBuild {
  readonly buildId: string;
  /** 「入れ替えてよい」の印が付いている、前の版の ID（新しい順）。欄がない（前の形）・形が違うなら `null`（入れ替えない）。 */
  readonly swappableFrom: readonly string[] | null;
}

/** JSON のファイルの、オブジェクトの欄。読めなければ・オブジェクトでなければ空。 */
const readJsonFields = (path: string): Readonly<Record<string, unknown>> => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof value === 'object' && value !== null ? { ...value } : {};
  } catch {
    return {};
  }
};

/** `{ buildId }` の形の JSON のファイルを読む。読めなければ・形が違えば `null`。 */
export const readBuildIdFile = (path: string): string | null => {
  const { buildId } = readJsonFields(path);
  return isBuildId(buildId) ? buildId : null;
};

/** 今の版（なければ・読めなければ `null`）。 */
export const readCurrentBuild = (buildsDirectory: string): CurrentBuild | null => {
  const { buildId, swappableFrom } = readJsonFields(join(buildsDirectory, CURRENT_BUILD_FILE_NAME));
  return isBuildId(buildId)
    ? Object.freeze({ buildId, swappableFrom: Array.isArray(swappableFrom) && swappableFrom.every(isBuildId) ? Object.freeze([...swappableFrom]) : null })
    : null;
};

/** 今の版の ID（なければ・読めなければ `null`）。 */
export const readCurrentBuildId = (buildsDirectory: string): string | null => readCurrentBuild(buildsDirectory)?.buildId ?? null;

/** 版のフォルダの、入れ替えの判定の digest（なければ・読めなければ・求められなかった版なら `null`）。 */
export const readSwapDigest = (versionDirectory: string): string | null => {
  const { digest } = readJsonFields(join(versionDirectory, BUILD_OUTPUT_DIRECTORY_NAME, SWAP_DIGEST_FILE_NAME));
  return isSha256Hex(digest) ? digest : null;
};

/** 版が置き場にあるか（片付けの途中の名前のものは、ない）。 */
export const hasBuild = (buildsDirectory: string, buildId: string): boolean => existsSync(join(buildsDirectory, buildId, BUILD_INFO_FILE_NAME));

/** 使用中の印のファイル。 */
export const buildUsePathOf = (buildsDirectory: string, buildId: string, processId: number): string =>
  join(buildsDirectory, BUILD_USES_DIRECTORY_NAME, `${buildId}.${processId}`);

/** 使用中の印の名前を読む（形が違えば `null`）。 */
export const parseBuildUse = (name: string): { readonly buildId: string; readonly processId: number } | null => {
  const match = BUILD_USE.exec(name);
  return match?.[1] === undefined ? null : { buildId: match[1], processId: Number(match[2]) };
};

/** この process が版を使っている印を置く（同じ印は 1 つ）。置けなければ投げる（作る側と `claimBuild` が使う。起動の読む側は `tryMarkBuildInUse`）。 */
export const markBuildInUse = (buildsDirectory: string, buildId: string): void => {
  mkdirSync(join(buildsDirectory, BUILD_USES_DIRECTORY_NAME), { recursive: true });
  writeFileSync(buildUsePathOf(buildsDirectory, buildId, process.pid), '');
};

/**
 * 読む側の印。置けなくても（置き場に書けない権限、ディスクの空きがない、など）、起動も監査も止めない。印のない版は、動いている間の組み立てが今の版を替えると、
 * 片付けに消されうる（後から読む部品・schemas が読めず、その監査が失敗する）。ふつうは、その置き場に書けない利用者のほかに組み立てる人がいるときだけ起きる。
 */
const tryMarkBuildInUse = (buildsDirectory: string, buildId: string): void => {
  try {
    markBuildInUse(buildsDirectory, buildId);
  } catch {
    // 上の説明のとおり、印なしで続ける。
  }
};

const buildVersionOf = (buildsDirectory: string, buildId: string): BuildVersion => Object.freeze({ buildId, directory: join(buildsDirectory, buildId) });

/** 今の版を、使用中の印を置いて取る。今の版がない・版のフォルダがなければ `null`（組み立てていない）。 */
export const claimCurrentBuild = (buildsDirectory: string): BuildVersion | null => {
  let previous: string | null = null;
  for (;;) {
    const buildId = readCurrentBuildId(buildsDirectory);
    // 同じ版を 2 回見てもなければ、ない（違う版になっていれば、その間の組み立てで入れ替わったので、読み直す）。
    if (buildId === null || buildId === previous) {
      return null;
    }
    tryMarkBuildInUse(buildsDirectory, buildId);
    if (hasBuild(buildsDirectory, buildId)) {
      return buildVersionOf(buildsDirectory, buildId);
    }
    previous = buildId;
  }
};

/** 決まった版を、使用中の印を置いて取る（入れ替え先）。印を置けなければ（片付けに消されうる）・版がなければ `null`（入れ替えない）。 */
export const claimBuild = (buildsDirectory: string, buildId: string): BuildVersion | null => {
  if (!isBuildId(buildId)) {
    return null;
  }
  try {
    markBuildInUse(buildsDirectory, buildId);
  } catch {
    return null;
  }
  return hasBuild(buildsDirectory, buildId) ? buildVersionOf(buildsDirectory, buildId) : null;
};

/** モジュールの場所（URL）から、その版を求める（`<置き場>/builds/<buildId>/dist/…`）。版の中のモジュールでなければ `null`。 */
export const buildLocationOf = (moduleUrl: string): { readonly buildsDirectory: string; readonly buildId: string } | null => {
  const path = fileURLToPath(moduleUrl);
  for (let directory = dirname(path); dirname(directory) !== directory; directory = dirname(directory)) {
    const versionDirectory = dirname(directory);
    const buildsDirectory = dirname(versionDirectory);
    const buildId = basename(versionDirectory);
    if (basename(directory) === BUILD_OUTPUT_DIRECTORY_NAME && isBuildId(buildId) && basename(buildsDirectory) === BUILDS_DIRECTORY_NAME) {
      return { buildsDirectory, buildId };
    }
  }
  return null;
};

/** 自分のモジュールの版に、この process の使用中の印を置く（版の中のモジュールでなければ何もしない。置けなくても止めない）。 */
export const markOwnBuildInUse = (moduleUrl: string): void => {
  const location = buildLocationOf(moduleUrl);
  if (location !== null) {
    tryMarkBuildInUse(location.buildsDirectory, location.buildId);
  }
};
