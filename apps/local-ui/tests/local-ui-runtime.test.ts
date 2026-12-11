/**
 * RB-7: 画面のサーバの依存の置き場所（`src/server/local-ui-runtime.ts`）。入れなければ本番の値（リポジトリの root と、そのビルドのワーカー）。テストが入れる
 * 口は、決まる前の 1 回だけで、後から入れ替えられない（fail-closed）。本番のコードが入れないことは Gate `local-ui-runtime-boundary`。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REPO_ROOT } from './helpers/local-server.ts';

type Runtime = typeof import('../src/server/local-ui-runtime');
const freshRuntime = async (): Promise<Runtime> => import('../src/server/local-ui-runtime');

describe('local-ui-runtime', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  // SWAP-1: 本番の値は、起動のときの今の版（`builds/current.json`）のワーカー。後で今の版が変わっても、この process は始めの版を使い続ける。
  it('decides the production values from the current build version once, and refuses an install after that', async () => {
    let current: { readonly buildId: string; readonly directory: string } | null = { buildId: 'a', directory: join(REPO_ROOT, 'builds', 'a') };
    const asked: string[] = [];
    vi.doMock('../../../src/core/build-versions.js', async (importOriginal) => ({
      ...await importOriginal<typeof import('../../../src/core/build-versions.js')>(),
      claimCurrentBuild: (directory: string) => {
        asked.push(directory);
        return current;
      },
    }));
    const runtime = await freshRuntime();
    expect(runtime.localUiRuntimeOptions()).toEqual({ dataRoot: REPO_ROOT, workerPath: join(REPO_ROOT, 'builds', 'a', 'dist', 'worker', 'audit-worker.js') });
    current = { buildId: 'b', directory: join(REPO_ROOT, 'builds', 'b') };
    expect(runtime.localUiRuntimeOptions().workerPath).toBe(join(REPO_ROOT, 'builds', 'a', 'dist', 'worker', 'audit-worker.js'));
    expect(asked).toEqual([join(REPO_ROOT, 'builds')]);
    // 版がないとき（組み立てていない）: ない場所にする（古い `dist/` のワーカーを起こさない。ジョブの管理が、今までどおり起動できないと記録する）。
    current = null;
    vi.resetModules();
    const { workerPath } = (await freshRuntime()).localUiRuntimeOptions();
    expect(existsSync(workerPath)).toBe(false);
    expect(workerPath.startsWith(join(REPO_ROOT, 'builds'))).toBe(true);
    vi.doUnmock('../../../src/core/build-versions.js');
    expect(() => runtime.installLocalUiRuntime({ dataRoot: join(REPO_ROOT, 'other'), workerPath: join(REPO_ROOT, 'other.mjs') })).toThrow();
    expect(runtime.localUiRuntimeOptions().dataRoot).toBe(REPO_ROOT);
  });

  // SWAP-2 束 C1: 版の束から動く画面のサーバだけが、新しい版で始めるための口を作る（開発のサーバとテストは、上のとおり作らない）。
  it('gives the worker version ports only when the local UI runs from a build version', async () => {
    const [started, candidate, ui] = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)] as const;
    const builds = join(REPO_ROOT, 'builds');
    const uiBuilds = join(REPO_ROOT, 'apps', 'local-ui', 'builds');
    let current: { readonly buildId: string; readonly swappableFrom: readonly string[] } | null = { buildId: candidate, swappableFrom: [started] };
    vi.doMock('../../../src/core/build-versions.js', async (importOriginal) => ({
      ...await importOriginal<typeof import('../../../src/core/build-versions.js')>(),
      claimCurrentBuild: () => ({ buildId: started, directory: join(builds, started) }),
      buildLocationOf: () => ({ buildsDirectory: uiBuilds, buildId: ui }),
      readCurrentBuild: (directory: string) => (directory === builds ? current : null),
      readSwapDigest: (directory: string) => `digest of ${directory}`,
      claimBuild: (directory: string, buildId: string) => (buildId === candidate ? { buildId, directory: join(directory, buildId) } : null),
    }));
    const runtime = await freshRuntime();
    vi.doUnmock('../../../src/core/build-versions.js');
    const { workerVersions } = runtime.localUiRuntimeOptions();
    expect(workerVersions).toMatchObject({
      initial: { buildId: started, digest: `digest of ${join(builds, started)}` },
      localUiDigest: `digest of ${join(uiBuilds, ui)}`,
    });
    expect(workerVersions?.readCandidate()).toEqual({ ...current, digest: `digest of ${join(builds, candidate)}` });
    current = null;
    expect(workerVersions?.readCandidate()).toBeNull();
    expect(workerVersions?.claimWorkerPath(candidate)).toBe(join(builds, candidate, 'dist', 'worker', 'audit-worker.js'));
    expect(workerVersions?.claimWorkerPath(started)).toBeNull();
  });

  it('uses the installed values once, and refuses a second install and relative paths', async () => {
    const runtime = await freshRuntime();
    expect(() => runtime.installLocalUiRuntime({ dataRoot: 'relative', workerPath: join(REPO_ROOT, 'w.mjs') })).toThrow();
    runtime.installLocalUiRuntime({ dataRoot: join(REPO_ROOT, 'data'), workerPath: join(REPO_ROOT, 'w.mjs') });
    expect(() => runtime.installLocalUiRuntime({ dataRoot: join(REPO_ROOT, 'again'), workerPath: join(REPO_ROOT, 'w.mjs') })).toThrow();
    expect(runtime.localUiRuntimeOptions()).toEqual({ dataRoot: `${REPO_ROOT}/data`, workerPath: join(REPO_ROOT, 'w.mjs') });
  });
});
