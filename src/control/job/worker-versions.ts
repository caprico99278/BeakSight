/**
 * ジョブの管理が、新しい作業と、引き継ぐ点検の続き（束 C2a）を、どの版のワーカーで始めるか（SWAP-2 束 C1。設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 7 章）の唯一の owner。
 * - 今の版は、始めは起動のときの版。候補（`builds/current.json` の版）へ入れ替えてよい（`decideVersionSwap` が `SWAP`）ときだけ、新しい作業を候補で始め、戻り先を
 *   今の版にする。候補のワーカーの READY を受けて初めて、今の版を候補に進める（動いている別の作業は、自分の版のまま）。
 * - READY の前に倒れた候補は、この process では二度と使わない（もう今の版になっていれば、その戻り先に戻す）。
 * - 候補で始めない・倒れた理由は、候補 1 つにつき 1 回だけ `report` に渡す（利用者の画面には出さない）。
 * - 戻してよいか（止める要求・ロックなど）と、process の起動と終わりは、ジョブの管理（`audit-job-manager.ts`）が決める。
 */
import { decideVersionSwap, type VersionSwapDecision, type VersionSwapFacts } from './version-swap.js';

/** ワーカーの版。 */
export interface WorkerVersion {
  /** 版の ID（版を入れ替えない管理（テスト・開発のサーバ）では `null`）。 */
  readonly buildId: string | null;
  /** ワーカーの入口（絶対パス）。 */
  readonly workerPath: string;
}

/** 起動の値の中の、版の組。 */
export interface WorkerVersionLaunch {
  /** この作業の版。 */
  readonly version: WorkerVersion;
  /** READY の前に倒れたときに 1 回だけ戻る版（戻らないなら `null`）。 */
  readonly fallback: WorkerVersion | null;
}

/** 版を読む口（本番は `apps/local-ui/src/server/local-ui-runtime.ts` だけが作る。渡さなければ、起動のときの版に固定）。 */
export interface AuditWorkerVersions {
  /** 起動のときの版（入口は、ジョブの管理のオプション `workerPath`）。 */
  readonly initial: { readonly buildId: string; readonly digest: string | null };
  /** 動いている操作画面の版の digest。 */
  readonly localUiDigest: string | null;
  /** 今の候補（なければ・読めなければ `null`）。 */
  readonly readCandidate: () => VersionSwapFacts['candidate'];
  /** 版に使用中の印を置いて（この process の終わりまで外さない）、ワーカーの入口を返す。印を置けなければ・版がなければ `null`。 */
  readonly claimWorkerPath: (buildId: string) => string | null;
}

/** 候補で始めない・倒れた理由。 */
type WorkerVersionReason = Exclude<VersionSwapDecision, 'SAME' | 'SWAP'> | 'FELL_BEFORE_READY';

const attempted = <T>(read: () => T | null): T | null => {
  try {
    return read();
  } catch {
    return null;
  }
};

/** 今の版と、使わない版の覚え（メモリの中だけ）。 */
export class WorkerVersionSelector {
  readonly #versions: AuditWorkerVersions | null;
  readonly #report: (error: Error) => void;
  #current: { readonly version: WorkerVersion; readonly digest: string | null };
  /** 候補で始めた版の digest（READY で今の版に進めるとき・戻すときに使う）。 */
  readonly #digests = new Map<string | null, string | null>();
  readonly #fallen = new Set<string | null>();
  readonly #reported = new Set<string | null>();

  constructor(workerPath: string, versions: AuditWorkerVersions | null, report: (error: Error) => void) {
    this.#versions = versions;
    this.#report = report;
    const buildId = versions?.initial.buildId ?? null;
    this.#current = { version: Object.freeze({ buildId, workerPath }), digest: versions?.initial.digest ?? null };
    this.#digests.set(buildId, this.#current.digest);
  }

  /** 新しい作業の版。 */
  next(): WorkerVersionLaunch {
    return this.nextOf(this.#current.version);
  }

  /** SWAP-2 束 C2a: `version` で動いている作業を、今の候補へ引き継ぐときの版（引き継げなければ、`version` のまま）。 */
  nextOf(version: WorkerVersion): WorkerVersionLaunch {
    const digest = this.#digests.get(version.buildId) ?? null;
    const stay: WorkerVersionLaunch = { version, fallback: null };
    const versions = this.#versions;
    if (versions === null || version.buildId === null) {
      return stay;
    }
    const candidate = attempted(() => versions.readCandidate());
    const decision = decideVersionSwap({ running: { buildId: version.buildId, digest }, candidate, localUiDigest: versions.localUiDigest });
    if (decision === 'SAME') {
      return stay;
    }
    if (candidate === null || decision !== 'SWAP') {
      this.#record(candidate?.buildId ?? null, decision === 'SWAP' ? 'UNKNOWN' : decision);
      return stay;
    }
    if (this.#fallen.has(candidate.buildId)) {
      return stay;
    }
    const workerPath = attempted(() => versions.claimWorkerPath(candidate.buildId));
    if (workerPath === null) {
      this.#record(candidate.buildId, 'UNKNOWN');
      return stay;
    }
    this.#digests.set(candidate.buildId, candidate.digest);
    return { version: Object.freeze({ buildId: candidate.buildId, workerPath }), fallback: version };
  }

  /** 候補のワーカーの READY を受けた: 今の版を進める（その間に今の版が変わっていれば・倒れた版なら、進めない）。 */
  adopt({ version, fallback }: WorkerVersionLaunch): void {
    if (fallback !== null && this.#current.version.buildId === fallback.buildId && !this.#fallen.has(version.buildId)) {
      this.#setCurrent(version);
    }
  }

  /** 候補のワーカーが READY の前に倒れた: 使わない版にする。 */
  drop({ version, fallback }: WorkerVersionLaunch): void {
    if (fallback === null) {
      return;
    }
    this.#fallen.add(version.buildId);
    if (this.#current.version.buildId === version.buildId) {
      this.#setCurrent(fallback);
    }
    this.#record(version.buildId, 'FELL_BEFORE_READY');
  }

  #setCurrent(version: WorkerVersion): void {
    this.#current = { version, digest: this.#digests.get(version.buildId) ?? null };
  }

  #record(buildId: string | null, reason: WorkerVersionReason): void {
    if (!this.#reported.has(buildId)) {
      this.#reported.add(buildId);
      this.#report(new Error(`the worker version ${buildId ?? '(none)'} is not used: ${reason}`));
    }
  }
}
