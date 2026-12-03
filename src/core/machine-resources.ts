// 端末の資源（メモリ・CPU）の読み取りと線の唯一の owner（PERF-09 G2。設計書 `2026-11-26-beaksight-perf-09-lane-governor-design.md` 3 章の「端末全体」）。
// - 空けておく割合（使用率 70% の線）は、ジョブの管理の受け入れ（`src/control/job/machine-memory.ts`）とワーカーの中の並列度の governor
//   （`src/core/run-lane-governor.ts`）の両方が使う。
// - 読み取りは本番の入口の既定。テストは依存の注入で値を差し込む（端末の値を待たない）。依存を足さない（`node:os` だけ）。
import { cpus, freemem, totalmem, type CpuInfo } from 'node:os';

/** 空けておく割合（全体に対して。使用率 70% の線）。 */
export const RESERVED_FREE_MEMORY_RATIO = 0.3;

/** 端末のメモリ（bytes）。 */
export interface MachineMemory {
  readonly freeBytes: number;
  readonly totalBytes: number;
}

/** 端末の今の空きと全体（本番の入口の既定）。 */
export const readMachineMemory = (): MachineMemory => Object.freeze({ freeBytes: freemem(), totalBytes: totalmem() });

interface CpuTimes {
  readonly busy: number;
  readonly total: number;
}

const cpuTimesOf = (cores: readonly CpuInfo[]): CpuTimes => {
  let busy = 0;
  let total = 0;
  for (const { times } of cores) {
    const coreBusy = times.user + times.nice + times.sys + times.irq;
    busy += coreBusy;
    total += coreBusy + times.idle;
  }
  return { busy, total };
};

/**
 * 端末全体の CPU の使用率（0〜1）を読む関数を作る。作った時と前の読み取りからの、全コアの時間（`os.cpus()`）の差の忙しい割合。
 * 時間が進んでいなければ 0。`readCpus` はテストが差し込む（既定は `os.cpus`）。
 */
export const createCpuUsageReader = (readCpus: () => readonly CpuInfo[] = cpus): (() => number) => {
  let previous = cpuTimesOf(readCpus());
  return () => {
    const current = cpuTimesOf(readCpus());
    const busy = current.busy - previous.busy;
    const total = current.total - previous.total;
    previous = current;
    return total > 0 ? Math.min(1, Math.max(0, busy / total)) : 0;
  };
};
