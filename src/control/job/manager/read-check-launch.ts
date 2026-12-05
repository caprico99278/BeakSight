// D-04（Q39）: READ の確かめのジョブの `START` に入れる定義と検索の確かめの組の持ち主（ジョブの管理 `../audit-job-manager.ts` から分けた。振る舞いは同じ）。
// 単独の READ の確かめで読む定義、定義の対象の候補の画面（発見の成果物から決める）、検索の確かめの組（最新の操作さがしの成果物から作り、読まない path を除く）。
import type { CandidateLocation } from '../../../discovery/candidate-contracts.js';
import { DISCOVERY_ARTIFACT_FILE_NAME } from '../../../core/artifact-layout.js';
import { deepFreeze } from '../../../core/immutable.js';
import { discoveryCandidatesOf, type DiscoveryDocument } from '../../../discovery/discovery-result.js';
import { isReadCheckPageTemplatePath } from '../../../discovery/read-check-contracts.js';
import { searchCheckPlanOf } from '../../../discovery/search-check-plan.js';
import { readVerificationOnlyReadCheckIds } from '../../approval/scenario-store.js';
import { sessionLostPathPrefixOf } from '../../auth/auth-setup-policy.js';
import { readCheckPagePathRejectionsOf } from '../../read-check-page-path.js';
import type { ControlDatabase } from '../../store/control-database.js';
import type { WorkerStartAuthentication, WorkerStartReadCheck, WorkerStartSearchCheck } from '../../worker-protocol.js';
import { readDiscoveryIndex } from '../discovery-index-store.js';
import { readJob } from '../job-store.js';
import { listReadChecks, type ReadCheckView } from '../read-check-store.js';
import { readRunArtifact } from './job-results.js';

/**
 * PL-6a（設計書 `2026-10-26-beaksight-plain-ui-design.md` 8.1、設計者の判断 (f)）: 単独の READ の確かめのジョブで読む定義（取り消していない定義のうち、
 * シナリオの照合の専用の印（`verificationOnly`）で参照されていないもの。作った順。L4: 全部）。
 */
export const standaloneReadChecksOf = (database: ControlDatabase, profileId: string): readonly ReadCheckView[] => {
  const verificationOnly = new Set(readVerificationOnlyReadCheckIds(database, profileId));
  // L4（COV-7）: 件数で切らない（ジョブは全部の定義を最後まで読む。前は 20 件まで）。
  // RCA-6（検索の確かめの設計書 2.2）: `{id}` の型の画面の path の定義（書き込みの照合のための定義）は、段で読まない（DEF-235 の段の読み込みをやめた）。
  return listReadChecks(database, profileId).filter(({ readCheckId, definition }) => !verificationOnly.has(readCheckId)
    && (definition.targetPagePath === undefined || !isReadCheckPageTemplatePath(definition.targetPagePath)));
};

/**
 * DEF-300: 検索の確かめの組の行き先を確かめる文脈（ターゲット設定の開始の URL と許可 Origin、ワーカーに渡す認証の指定のうち行き先の確かめが読む部分。
 * D-11: 開始の画面は、同じ決め方の `searchCheckAuthenticationOf` で作る）。
 */
export interface SearchCheckDestinationContext {
  readonly startUrl: string | null;
  readonly allowedOrigins: readonly string[];
  readonly authentication: Pick<WorkerStartAuthentication, 'setup' | 'approvedTestOrigins'> | null;
}

/**
 * DEF-300（REV-RCA の判断「読まない URL の組は始める前に除く」）: 検索の確かめの組の行き先の path が、読まないパス・読む範囲の外・ログインの画面・危険な語に
 * 当たるか。判定は画面の path の READ の確かめの唯一の owner（`readCheckPagePathRejectionsOf`。ワーカーの事前の判定と同じ出どころ）に任せる。開始の URL が
 * 分からないときは判定しない（ワーカーの事前の判定と Guard が今どおり止める）。
 */
const searchCheckExcludedPathOf = ({ startUrl, allowedOrigins, authentication }: SearchCheckDestinationContext) => (path: string): boolean => {
  if (startUrl === null) return false;
  const setup = authentication?.setup ?? null;
  const rejections = readCheckPagePathRejectionsOf(path, {
    startUrl,
    allowedOrigins,
    approvedTestOrigins: authentication?.approvedTestOrigins ?? [],
    excludedPathPrefixes: setup?.excludedPaths ?? [],
    auditPathPrefixes: setup?.auditPathPrefixes ?? [],
    sessionLostPathPrefix: setup === null ? null : sessionLostPathPrefixOf(setup),
  });
  return rejections.includes('READ_PAGE_PATH_EXCLUDED') || rejections.includes('READ_PAGE_PATH_DANGEROUS_WORD');
};

/**
 * READ の確かめの定義を、`START` の定義の一覧にする（T27e）。対象の候補の画面は、索引で対象の候補を最後に見た発見のジョブの `discovery.json`
 * （出力先の、そのジョブの Run のディレクトリ）から決める。索引にない、ジョブの行や成果物を読めない、成果物に候補がないときは `null`。
 * T37d（Task 37 の設計書 3.5）: 画面の path の定義の対象の画面は、ターゲット設定の開始の URL（`startUrl`）の Origin と定義の path（ワーカーが同じ
 * 組み立てで確かめ直す）。開始の URL を渡さない・読めないときは `null`（ワーカーは読まない。IPC の契約も拒む）。
 * RCA-6（検索の確かめの設計書 2.2）: DEF-235 の番号を埋める所（`recordIds`）は外した（段では `{id}` の型の定義を読まない。`standaloneReadChecksOf`）。
 */
export async function readCheckLaunchesOf(
  database: ControlDatabase,
  profileId: string,
  definitions: readonly ReadCheckView[],
  outputDirectory: string,
  startUrl: string | null,
): Promise<readonly WorkerStartReadCheck[]> {
  let startOrigin: string | null = null;
  try {
    startOrigin = startUrl === null ? null : new URL(startUrl).origin;
  } catch {
    startOrigin = null;
  }
  const index = readDiscoveryIndex(database, profileId);
  const documents = new Map<string, DiscoveryDocument | null>();
  const documentOf = async (jobId: string): Promise<DiscoveryDocument | null> => {
    if (!documents.has(jobId)) {
      const runDirectory = readJob(database, jobId)?.runDirectory ?? null;
      const value = runDirectory === null
        ? null
        : await readRunArtifact(outputDirectory, runDirectory, DISCOVERY_ARTIFACT_FILE_NAME, 'discovery');
      documents.set(jobId, value !== null && (value as DiscoveryDocument).jobId === jobId ? value as DiscoveryDocument : null);
    }
    return documents.get(jobId) ?? null;
  };
  const launches: WorkerStartReadCheck[] = [];
  for (const { readCheckId, revision, definition } of definitions) {
    if (definition.targetPagePath !== undefined) {
      const targetPage: CandidateLocation | null = startOrigin === null ? null : { origin: startOrigin, path: definition.targetPagePath };
      launches.push(deepFreeze({ readCheckId, readCheckRevision: revision, targetPage, definition }));
      continue;
    }
    const entry = index.candidates.find(({ identityDigest }) => identityDigest === definition.targetIdentityDigest);
    const document = entry === undefined ? null : await documentOf(entry.lastSeenJobId);
    const candidate = document === null
      ? undefined
      : discoveryCandidatesOf(document).find(({ identityDigest }) => identityDigest === definition.targetIdentityDigest);
    const targetPage: CandidateLocation | null = candidate === undefined ? null : { origin: candidate.page.origin, path: candidate.page.path };
    launches.push(deepFreeze({ readCheckId, readCheckRevision: revision, targetPage, definition }));
  }
  return Object.freeze(launches);
}

/**
 * RCA-6（検索の確かめの設計書 2.2）: 検索の確かめの組（`search-check-plan.ts` の `searchCheckPlanOf`）を、プロファイルの最新の操作さがしのジョブの成果物
 * `discovery.json` から、始める前に作る（組の数が進み具合の分母）。ジョブがない・Run のディレクトリがない・成果物を読めない・合わないときは空。例外を投げない。
 */
export async function searchChecksOf(database: ControlDatabase, profileId: string, outputDirectory: string, destination: SearchCheckDestinationContext): Promise<readonly WorkerStartSearchCheck[]> {
  return searchCheckCombosOf(await latestDiscoveryDocumentOf(database, profileId, outputDirectory), destination);
}

/** 最新の操作さがしの成果物から作る検索の確かめの組（行き先が読まない path に当たる組は除く。成果物がなければ空。D-11: 開始の画面も、読んだ成果物で呼ぶ）。 */
export const searchCheckCombosOf = (latest: DiscoveryDocument | null, destination: SearchCheckDestinationContext): readonly WorkerStartSearchCheck[] =>
  (latest === null ? [] : searchCheckPlanOf(latest, searchCheckExcludedPathOf(destination)).combos);

/** プロファイルの最新の操作さがしのジョブの成果物 `discovery.json`（ジョブがない・Run のディレクトリがない・読めない・合わないときは null。例外を投げない）。 */
export async function latestDiscoveryDocumentOf(database: ControlDatabase, profileId: string, outputDirectory: string): Promise<DiscoveryDocument | null> {
  const { latestJobId } = readDiscoveryIndex(database, profileId);
  const runDirectory = latestJobId === null ? null : readJob(database, latestJobId)?.runDirectory ?? null;
  if (runDirectory === null) {
    return null;
  }
  const value = await readRunArtifact(outputDirectory, runDirectory, DISCOVERY_ARTIFACT_FILE_NAME, 'discovery');
  return value === null || (value as DiscoveryDocument).jobId !== latestJobId ? null : value as DiscoveryDocument;
}
