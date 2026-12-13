/**
 * 版ごとの組み立ての、作る側と片付けの唯一の owner（SWAP-1。設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 2 章）。置き場所と印の決まりは
 * `src/core/build-versions.ts`。
 * - 作る: 毎回新しい一時の名前のフォルダ（`.staging-<process の ID>-…`）に全部を作り終えてから、名前を変えて版にする。`builds/current.json` は、一時ファイルに
 *   書いてから名前を変える。途中で失敗しても、今の版と前の版は変わらない。
 * - `buildId` は、`package.json` と `dist/` の全部のファイルの、相対のパスと中身の SHA-256（時刻・置き場所は足さない）。同じソースを同じ置き場所で組み立て
 *   れば同じ ID（画面の出力には、TanStack Start がソースの絶対パスを書くので、置き場所が違えば ID も違う）。同じ版が前にあれば、そのまま使う（中身が壊れていれば、
 *   作った方に置き換える。置き換えられなければ元へ戻す）。
 * - 片付け（組み立ての終わり）: 今の版と、動いている process が使っている版を残して消す。消せなければ残す（失敗にしない）。消すのは、`builds` の直下の、版の ID の
 *   名前のフォルダと、終わった組み立ての一時のフォルダだけ（リンクはたどらない。ほかの名前には触れない）。
 * - 片付けの順: 名前を変えて版でなくしてから、今の版と印を見直し、その間に使われ始めていれば名前を戻す（読む側は、印を置いてから版があるかを見る）。
 *   戻せなければそのまま残し、次の片付けが、名前の中の版の ID の印を見て戻す（使われていなければ消す）。
 * - 省略（設計書 `doc/design/2026-11-08-beaksight-root-launcher-design.md` 9 章）: 組み立ての前後の入力の digest（`build-inputs.ts`）が同じときだけ、版の ID と一緒に
 *   `builds/build-inputs.json` に記録する。起動のときの組み立て（`onlyIfChanged`）は、今の入力・記録・今の版・版の中身・仕上げがすべて合うときだけ作らない。
 * - 同時の組み立て: 一時の名前は組み立てごとに違う。作る側も、版を置く前に印を置く（ほかの組み立ての片付けに、今の版にする前の版を消させない）。
 *   印のファイルは版と process ごとに 1 つなので、同じ process の中で同じ版を同時に組み立てるときは、持っている組み立ての数を数え、最後の 1 つが終わったときだけ消す
 *   （先に終わった方が消すと、まだ今の版にしていない方の版を、その片付けが消す）。
 */
import { randomUUID } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import {
  BUILDS_DIRECTORY_NAME,
  BUILD_INFO_FILE_NAME,
  BUILD_OUTPUT_DIRECTORY_NAME,
  BUILD_USES_DIRECTORY_NAME,
  CURRENT_BUILD_FILE_NAME,
  SWAP_DIGEST_FILE_NAME,
  buildUsePathOf,
  hasBuild,
  isBuildId,
  markBuildInUse,
  parseBuildUse,
  readBuildIdFile,
  readCurrentBuild,
  readCurrentBuildId,
} from '../../src/core/build-versions.js';
import { isProcessRunning } from '../../src/core/process-lock.js';
import { renameWithRetry } from '../../src/core/rename-retry.js';
import { contentHashOf, filePathsUnder } from './content-hash.js';

const PACKAGE_JSON = 'package.json';
/** 版を組み立てた入力の記録（置き場の中。`{ buildId, inputsDigest }`。読むのは組み立ての道具だけ）。 */
const BUILD_INPUTS_FILE_NAME = 'build-inputs.json';
/** 組み立ての途中のフォルダ・置き場の JSON のファイルの書きかけの名前。process の ID は、終わった組み立ての残りを見分けるため。 */
const STAGING_NAME = /^\.(?:staging|current)-(\d+)-/u;
/** 版でなくした（消す途中の）フォルダの名前。版の ID を入れ、戻せずに残ったとき、次の片付けが印を見て戻せるようにする。 */
const REMOVING_NAME = /^\.removing-(\d+)-([0-9a-f]{64})-/u;
const removingPathOf = (buildsDirectory: string, buildId: string): string => join(buildsDirectory, `.removing-${process.pid}-${buildId}-${randomUUID()}`);

const renamePath = (from: string, to: string): Promise<void> =>
  renameWithRetry(rename, (delayMs) => new Promise((resolveWait) => setTimeout(resolveWait, delayMs)), from, to);

/** 失敗しても続けてよい操作（片付け）。できたかを返す。 */
const attempt = async (operation: () => void | Promise<void>): Promise<boolean> => {
  try {
    await operation();
    return true;
  } catch {
    return false;
  }
};

/** この process の組み立てが置いている使用中の印（印のファイルのパス → 持っている組み立ての数）。 */
const heldBuildUses = new Map<string, number>();

/** 版に、この process の使用中の印を置き、持つ数を 1 つ増やす。印のファイルのパスを返す。 */
const holdBuild = (buildsDirectory: string, buildId: string): string => {
  markBuildInUse(buildsDirectory, buildId);
  const path = buildUsePathOf(buildsDirectory, buildId, process.pid);
  heldBuildUses.set(path, (heldBuildUses.get(path) ?? 0) + 1);
  return path;
};

/** 持つ数を 1 つ減らし、0 になったら印を消す（消せなくても失敗にしない）。 */
const releaseBuild = async (path: string): Promise<void> => {
  const remaining = (heldBuildUses.get(path) ?? 1) - 1;
  if (remaining > 0) {
    heldBuildUses.set(path, remaining);
    return;
  }
  heldBuildUses.delete(path);
  await attempt(() => unlinkSync(path));
};

/** 消す・作る前の確かめ: 絶対パスの、`builds` という名前の、リンクでないフォルダだけ（なければ作る）。 */
const prepareBuildsDirectory = (buildsDirectory: string): void => {
  if (!isAbsolute(buildsDirectory) || basename(buildsDirectory) !== BUILDS_DIRECTORY_NAME) {
    throw new Error(`not a builds directory: ${JSON.stringify(buildsDirectory)}`);
  }
  mkdirSync(buildsDirectory, { recursive: true });
  if (!lstatSync(buildsDirectory).isDirectory()) {
    throw new Error(`the builds directory must be a real directory: ${buildsDirectory}`);
  }
};

/** 版の中身（`package.json` と `dist/` の全部のファイル）から、版の ID を求める。 */
const buildIdOf = (directory: string): string => contentHashOf(directory, [PACKAGE_JSON, ...filePathsUnder(directory, BUILD_OUTPUT_DIRECTORY_NAME)]);

/** 版のフォルダが、その名前の版として使えるか（リンクでない、情報のファイルと中身が名前と合う）。 */
const isUsableVersion = (buildsDirectory: string, buildId: string): boolean => {
  const directory = join(buildsDirectory, buildId);
  try {
    return lstatSync(directory).isDirectory() && readBuildIdFile(join(directory, BUILD_INFO_FILE_NAME)) === buildId && buildIdOf(directory) === buildId;
  } catch {
    return false;
  }
};

/** 作り終えた一時のフォルダを、版の名前にする。使える同じ版が前にあれば、それを使う。 */
const placeVersion = async (buildsDirectory: string, staging: string, buildId: string): Promise<void> => {
  if (isUsableVersion(buildsDirectory, buildId)) {
    return;
  }
  const directory = join(buildsDirectory, buildId);
  // 壊れた同じ名前の版（あれば）を、脇へ移す。リンク・ファイルなら触れずに失敗にする。
  const present = lstatSync(directory, { throwIfNoEntry: false });
  const aside = removingPathOf(buildsDirectory, buildId);
  if (present !== undefined) {
    if (!present.isDirectory()) {
      throw new Error(`the build version is not a real directory: ${directory}`);
    }
    await renamePath(directory, aside);
  }
  try {
    await renamePath(staging, directory);
  } catch (error) {
    // 同時の組み立てが先に同じ版を置いたなら、それを使う。なければ、脇へ移した版を元の名前へ戻してから失敗にする。
    if (!isUsableVersion(buildsDirectory, buildId)) {
      if (present !== undefined) {
        await attempt(() => renamePath(aside, directory));
      }
      throw error;
    }
  }
  await attempt(() => rmSync(aside, { recursive: true, force: true }));
};

/**
 * 新しい今の版へ、どの版から入れ替えてよいか。印のない組み立ては、前の一覧を引き継がない（印のない版を挟んだ意味の変化を、黙って含まない）。同じ版の組み直しは、
 * 印があってもなくても、前の一覧のまま。
 */
const nextSwappableFrom = (buildsDirectory: string, buildId: string, swappable: boolean): readonly string[] => {
  const previous = readCurrentBuild(buildsDirectory);
  const previousList = previous?.swappableFrom ?? [];
  if (previous?.buildId === buildId) {
    return previousList;
  }
  return previous === null || !swappable
    ? []
    : [previous.buildId, ...previousList].filter((id) => id !== buildId && hasBuild(buildsDirectory, id));
};

/** 置き場の中の JSON のファイルを書き換える（一時ファイル＋名前の変更）。 */
const writeStoreFile = async (buildsDirectory: string, name: string, value: object): Promise<void> => {
  const temporary = join(buildsDirectory, `.current-${process.pid}-${randomUUID()}`);
  try {
    writeFileSync(temporary, `${JSON.stringify(value)}\n`);
    await renamePath(temporary, join(buildsDirectory, name));
  } finally {
    rmSync(temporary, { force: true });
  }
};

/** 今の版を書き換える。 */
const writeCurrent = (buildsDirectory: string, buildId: string, swappable: boolean): Promise<void> =>
  writeStoreFile(buildsDirectory, CURRENT_BUILD_FILE_NAME, { buildId, swappableFrom: nextSwappableFrom(buildsDirectory, buildId, swappable) });

/** 今の入力から組み立てた今の版の ID（版の中身と仕上げも正しいもの）。1 つでも確かめられなければ `null`（組み立てる）。 */
const reusableBuildId = (publication: BuildPublication, inputsDigest: string | null): string | null => {
  const { buildsDirectory } = publication;
  try {
    const current = readCurrentBuildId(buildsDirectory);
    const recordPath = join(buildsDirectory, BUILD_INPUTS_FILE_NAME);
    return inputsDigest !== null && current !== null
      && readBuildIdFile(recordPath) === current
      && (JSON.parse(readFileSync(recordPath, 'utf8')) as { readonly inputsDigest?: unknown }).inputsDigest === inputsDigest
      && isUsableVersion(buildsDirectory, current)
      && (publication.isFinished?.(join(buildsDirectory, current)) ?? true)
      ? current
      : null;
  } catch {
    return null;
  }
};

/** 動いている process が使っている版の ID。終わった process の印は消す。 */
const buildIdsInUse = async (buildsDirectory: string): Promise<ReadonlySet<string>> => {
  const uses = join(buildsDirectory, BUILD_USES_DIRECTORY_NAME);
  const ids = new Set<string>();
  for (const name of readdirSync(uses)) {
    const use = parseBuildUse(name);
    if (use === null) {
      continue;
    }
    if (isProcessRunning(use.processId)) {
      ids.add(use.buildId);
    } else {
      await attempt(() => unlinkSync(join(uses, name)));
    }
  }
  return ids;
};

/** 残す版の ID（今の版と、使われている版）。今の版を読めなければ `null`（何も消さない）。 */
const keptBuildIds = async (buildsDirectory: string): Promise<ReadonlySet<string> | null> => {
  const inUse = await buildIdsInUse(buildsDirectory);
  const current = readCurrentBuildId(buildsDirectory);
  return current === null ? null : new Set([...inUse, current]);
};

/** 終わった組み立てが、版でなくしたまま残したフォルダ: 残す版で、元の名前が空いていれば戻す。それ以外は消す。 */
const settleLeftVersion = async (buildsDirectory: string, path: string, buildId: string, kept: ReadonlySet<string>): Promise<void> => {
  const directory = join(buildsDirectory, buildId);
  if (kept.has(buildId) && lstatSync(directory, { throwIfNoEntry: false }) === undefined) {
    await attempt(() => renamePath(path, directory));
  } else {
    await attempt(() => rmSync(path, { recursive: true, force: true }));
  }
};

/** 使われていない版と、終わった組み立ての一時のフォルダを消す。 */
const removeUnusedVersions = async (buildsDirectory: string): Promise<void> => {
  const kept = await keptBuildIds(buildsDirectory);
  if (kept === null) {
    return;
  }
  for (const entry of readdirSync(buildsDirectory, { withFileTypes: true })) {
    const path = join(buildsDirectory, entry.name);
    const staging = STAGING_NAME.exec(entry.name);
    if (staging !== null && !entry.isSymbolicLink() && !isProcessRunning(Number(staging[1]))) {
      await attempt(() => rmSync(path, { recursive: true, force: true }));
    }
    const left = REMOVING_NAME.exec(entry.name);
    if (left?.[2] !== undefined && entry.isDirectory() && !isProcessRunning(Number(left[1]))) {
      await settleLeftVersion(buildsDirectory, path, left[2], kept);
    }
    if (!isBuildId(entry.name) || !entry.isDirectory() || kept.has(entry.name)) {
      continue;
    }
    const removing = removingPathOf(buildsDirectory, entry.name);
    // 名前を変えられない（中のファイルが開かれている、など）版は残す。
    if (!await attempt(() => rename(path, removing))) {
      continue;
    }
    const keptNow = await keptBuildIds(buildsDirectory).catch(() => null);
    if (keptNow === null || keptNow.has(entry.name)) {
      await attempt(() => renamePath(removing, path));
    } else {
      await attempt(() => rmSync(removing, { recursive: true, force: true }));
    }
  }
};

/** 1 つの版の組み立て。 */
export interface BuildPublication {
  /** 版の置き場（絶対パス。名前は `builds`）。 */
  readonly buildsDirectory: string;
  /** 版に入れる `package.json`（絶対パス）。 */
  readonly packageJsonPath: string;
  /** 出力を、渡した（まだない）フォルダに作る。失敗したら投げる。 */
  readonly produce: (distDirectory: string) => void | Promise<void>;
  /** 入れ替えの判定の digest（求められなければ `null`）。出力を作る前後の 2 回求め、違えば（途中でソースが変わった）`null` にして、版の中に置く。 */
  readonly swapDigest: () => string | null;
  /** 前の版から「入れ替えてよい」の印（開発者が組み立ての引数で付ける）。 */
  readonly swappable: boolean;
  /** 今の版にした後の仕上げ（版のフォルダを渡す。この間は、ほかの組み立ての片付けに消されない）。 */
  readonly finish?: (versionDirectory: string) => Promise<void>;
  /** 仕上げの結果が、その版のもので正しいか（省くかの確かめ）。 */
  readonly isFinished?: (versionDirectory: string) => boolean;
  /** 組み立ての入力の digest（求められなければ `null`）。組み立ての前後の 2 回求め、同じときだけ記録する。渡さなければ記録しない。 */
  readonly inputsDigest?: () => string | null;
  /** 今の入力から組み立てた今の版があれば、組み立てずに、その版の ID を返す（起動のときだけ）。 */
  readonly onlyIfChanged?: boolean;
}

/**
 * 版を作り、今の版にして、仕上げ（`finish`）をしてから、使われていない版を片付ける。版の ID を返す。今の版を書き換えるまでの失敗では、今の版を変えずに投げる。
 * 仕上げの失敗では、今の版は新しい版のまま（完成している）で、片付けをせずに投げる。片付けの失敗では投げない。
 */
export const publishBuild = async (publication: BuildPublication): Promise<string> => {
  const { buildsDirectory } = publication;
  prepareBuildsDirectory(buildsDirectory);
  const inputsDigest = publication.inputsDigest?.() ?? null;
  const reusable = publication.onlyIfChanged === true ? reusableBuildId(publication, inputsDigest) : null;
  if (reusable !== null) {
    return reusable;
  }
  const staging = mkdtempSync(join(buildsDirectory, `.staging-${process.pid}-`));
  let buildId: string;
  let heldUse: string | null = null;
  try {
    const digest = publication.swapDigest();
    await publication.produce(join(staging, BUILD_OUTPUT_DIRECTORY_NAME));
    const swapDigestPath = join(staging, BUILD_OUTPUT_DIRECTORY_NAME, SWAP_DIGEST_FILE_NAME);
    writeFileSync(swapDigestPath, `${JSON.stringify({ digest: publication.swapDigest() === digest ? digest : null })}\n`);
    copyFileSync(publication.packageJsonPath, join(staging, PACKAGE_JSON));
    buildId = buildIdOf(staging);
    writeFileSync(join(staging, BUILD_INFO_FILE_NAME), `${JSON.stringify({ buildId })}\n`);
    heldUse = holdBuild(buildsDirectory, buildId);
    await placeVersion(buildsDirectory, staging, buildId);
    await writeCurrent(buildsDirectory, buildId, publication.swappable);
    await publication.finish?.(join(buildsDirectory, buildId));
    if (inputsDigest !== null && publication.inputsDigest?.() === inputsDigest) {
      // 記録できなくても、組み立ては失敗にしない（次の起動でも組み立てる）。
      await attempt(() => writeStoreFile(buildsDirectory, BUILD_INPUTS_FILE_NAME, { buildId, inputsDigest }));
    }
  } finally {
    await attempt(() => rmSync(staging, { recursive: true, force: true }));
    if (heldUse !== null) {
      await releaseBuild(heldUse);
    }
  }
  await attempt(() => removeUnusedVersions(buildsDirectory));
  return buildId;
};

/** ふつうのファイルで、中身が `bytes` か。 */
export const hasFileContent = (path: string, bytes: Uint8Array): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isFile() === true && readFileSync(path).equals(bytes);

/** ファイルの中身が `bytes` でなければ、一時ファイル＋名前の変更で書き換える（読んでいる process に、書きかけを見せない）。 */
export const replaceFile = async (path: string, bytes: Uint8Array): Promise<void> => {
  if (hasFileContent(path, bytes)) {
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, bytes);
    await renamePath(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
};
