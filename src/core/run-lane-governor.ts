// ワーカーの中の並列度の自動の上げ下げ `RunLaneGovernor`（PERF-09 G1・G5。設計書 `2026-11-26-beaksight-perf-09-lane-governor-design.md` 3 章・8 章）の唯一の owner。
// - 純粋: 読み取り（端末のメモリ・CPU の使用率・pacer の減速）と時計は注入する。timer を持たない（作業を取るたびに `capacity()` で読む。DEF-414: 枠で止まっている間は、
//   スケジューラが `RUN_LANE_MIN_READ_INTERVAL_MS` ごとにも読み直す）。
// - 段の上限 `Pmax`（適格の関数の結果）と製品の天井の小さい方を超えない。監査の範囲・通信の許可・間隔・認証・削除の前の判定・承認に触れない。
// - 数は G0 の測定（設計書 8 章）で決めた値。名前つきの定数としてこの 1 か所に置く。使用率 70% の線は `machine-resources.ts` の SSOT から作る。
// - 本番の入口（CLI とワーカーの Run の依存 `PRODUCTION_RUN_DEPENDENCIES`）は `PRODUCTION_RUN_LANES`（天井と本物の読み取りの governor）を渡す（G5）。
import { createCpuUsageReader, readMachineMemory, RESERVED_FREE_MEMORY_RATIO, type MachineMemory } from './machine-resources.js';
import { isPositiveSafeInteger } from './guards.js';
import { MINUTE_MS, SECOND_MS } from './time-units.js';
import { SYSTEM_CLOCK } from './clock.js';

/** 製品の天井（設計書 7 章のユーザーの判断。認証付きは系列の数で 2 のまま）。 */
export const RUN_LANE_CEILING = 4;
/**
 * 落ち着いているとみなす CPU の使用率の上限（未満）。DEF-394: メモリは端末全体の使用率（ほかのアプリを含む）では見ず、
 * 上げる・始めの枠とも空きの余裕（`hasRoomForAnotherLane`）で見る。
 */
const CALM_CPU_USAGE_RATIO = 0.6;
/** 1 段下げるメモリの使用率（以上。ジョブの管理の受け入れと同じ線）と CPU の使用率（以上）。 */
const PRESSURE_MEMORY_USAGE_RATIO = 1 - RESERVED_FREE_MEMORY_RATIO;
const PRESSURE_CPU_USAGE_RATIO = 0.85;
/** 1 段下げるまでに続けて見る回数。 */
const PRESSURE_READS_TO_LOWER = 2;
/** すぐ 1 にするメモリの使用率（以上）。 */
const CRITICAL_MEMORY_USAGE_RATIO = 0.8;
/** 上げるのに要る、落ち着いた状態の長さ。 */
export const RUN_LANE_RAISE_CALM_MS = 30 * SECOND_MS;
/** 上げる間の最小（この間に最大 1 段）。 */
export const RUN_LANE_RAISE_INTERVAL_MS = MINUTE_MS;
/** 端末を読む間の最小（設計書 8 章: 外の短い山で要らない下げを起こさない）。 */
export const RUN_LANE_MIN_READ_INTERVAL_MS = 5 * SECOND_MS;
/** 上げるときに空いているべき 1 レーン分のメモリ（bytes。設計書 8 章: 1 レーン約 180〜230 MB の実測の約 2 倍）。 */
const RUN_LANE_MEMORY_BYTES = 400 * 1024 * 1024;
/** 枠が変わった理由の閉じた一覧（DTIME の `LANE_CAP` の `part`）。 */
export const RUN_LANE_CHANGE_REASONS = Object.freeze(['START', 'MEMORY_HIGH', 'CPU_HIGH', 'SLOWDOWN', 'RECOVERED'] as const);
export type RunLaneChangeReason = (typeof RUN_LANE_CHANGE_REASONS)[number];

/** 枠の変化（理由と新しい枠）。 */
export interface RunLaneChange {
  readonly reason: RunLaneChangeReason;
  readonly capacity: number;
}

/** governor が読むもの（すべて注入。本番の入口が端末の読み取りと pacer をつなぐ）。 */
export interface RunLaneReadings {
  readonly memory: () => MachineMemory;
  /** 端末全体の CPU の使用率（0〜1。前の読み取りから）。 */
  readonly cpuUsage: () => number;
  /** pacer の間隔が設定より上がっているか。 */
  readonly decelerated: () => boolean;
  /** 今の時刻（ms）。 */
  readonly now: () => number;
}

export interface RunLaneGovernorOptions {
  /** 段の上限 `Pmax`（適格の関数の結果。正の整数）。 */
  readonly maxParallelism: number;
  readonly readings: RunLaneReadings;
  /** 枠が変わったときだけ呼ぶ（作った時の始めの枠は `START`）。受け手の例外は外に出さない。 */
  readonly onChange?: ((change: RunLaneChange) => void) | undefined;
}

export interface RunLaneGovernor {
  /** 今の実行の枠（1〜上限）。前の読み取りから最小の間が過ぎていれば、端末を読んで決め直す。 */
  readonly capacity: () => number;
}

/**
 * PERF-09 G4: 段が governor を作る口（依存の注入）。段は上限 `Pmax`・減速の読み取り（pacer の間隔が設定より上がっているか）・枠の変化の受け手（DTIME。入のときだけ）を
 * 渡す。端末の読み取りと時計は本番の入口がつなぐ（G5）。省略した段は今と同じ固定の並列度。DEF-340: 間隔はレーンごとなので、間隔の使われ方
 * （DEF-326・334）は見ない。
 */
export type RunLaneGovernorFactory = (stage: {
  readonly maxParallelism: number;
  readonly decelerated: () => boolean;
  readonly onChange?: ((change: RunLaneChange) => void) | undefined;
}) => RunLaneGovernor;

/** PERF-09 G5: 段の並列度の求め（求める並列度と governor を作る口）。Run の依存が段へ渡す。 */
export interface RunLanes {
  readonly parallelism: number;
  readonly governor: RunLaneGovernorFactory;
}

/** PERF-09 G4: 段の上限 `Pmax`。governor があれば、適格の関数の結果と製品の天井の小さい方。なければ適格の関数の結果のまま（今と同じ）。 */
export const runLaneLimitOf = (eligible: number, governor: RunLaneGovernorFactory | undefined): number =>
  (governor === undefined ? eligible : Math.min(eligible, RUN_LANE_CEILING));

const memoryUsageOf = (memory: MachineMemory): number =>
  (memory.totalBytes > 0 ? 1 - memory.freeBytes / memory.totalBytes : 1);

const hasRoomForAnotherLane = (memory: MachineMemory): boolean =>
  memory.freeBytes >= memory.totalBytes * RESERVED_FREE_MEMORY_RATIO + RUN_LANE_MEMORY_BYTES;

/** governor を作り、始めの枠を決める（作った時に 1 回読む）。`maxParallelism` が正の整数でなければ `RangeError`。 */
export const createRunLaneGovernor = ({ maxParallelism, readings, onChange }: RunLaneGovernorOptions): RunLaneGovernor => {
  if (!isPositiveSafeInteger(maxParallelism)) {
    throw new RangeError('run lane max parallelism must be a positive safe integer');
  }
  const limit = Math.min(maxParallelism, RUN_LANE_CEILING);
  const tell = (reason: RunLaneChangeReason, capacity: number): void => {
    try {
      onChange?.(Object.freeze({ reason, capacity }));
    } catch {
      // 受け手（測りの記録）は Run を止めない。
    }
  };
  let lastReadAt = readings.now();
  /** 減速を見た後は、その Run の残りを 1 にする。 */
  let slowed = readings.decelerated();
  // P03（ユーザーの判断 2026-12-06）: 落ち着いているときの始めの枠は上限（段の上限 `Pmax` と製品の天井の小さい方）。上げる段は、下げた後の上げ直しに使う。
  let lanes = !slowed && hasRoomForAnotherLane(readings.memory()) ? limit : 1;
  tell('START', lanes);
  let pressureReads = 0;
  let calmSince: number | null = null;
  let lastRaiseAt: number | null = null;

  /** 次の枠と、変わるならその理由（変わらなければ理由は使わない）。 */
  const decide = (now: number): { readonly lanes: number; readonly reason: RunLaneChangeReason } => {
    slowed = slowed || readings.decelerated();
    if (slowed) {
      return { lanes: 1, reason: 'SLOWDOWN' };
    }
    const memory = readings.memory();
    const memoryUsage = memoryUsageOf(memory);
    const cpuUsage = readings.cpuUsage();
    if (memoryUsage >= CRITICAL_MEMORY_USAGE_RATIO) {
      pressureReads = 0;
      calmSince = null;
      return { lanes: 1, reason: 'MEMORY_HIGH' };
    }
    const memoryHigh = memoryUsage >= PRESSURE_MEMORY_USAGE_RATIO;
    if (memoryHigh || cpuUsage >= PRESSURE_CPU_USAGE_RATIO) {
      pressureReads += 1;
      calmSince = null;
      if (pressureReads < PRESSURE_READS_TO_LOWER) {
        return { lanes, reason: 'START' };
      }
      pressureReads = 0;
      return { lanes: Math.max(1, lanes - 1), reason: memoryHigh ? 'MEMORY_HIGH' : 'CPU_HIGH' };
    }
    pressureReads = 0;
    if (cpuUsage >= CALM_CPU_USAGE_RATIO) {
      calmSince = null;
      return { lanes, reason: 'START' };
    }
    calmSince ??= now;
    if (lanes < limit && now - calmSince >= RUN_LANE_RAISE_CALM_MS && hasRoomForAnotherLane(memory)
      && (lastRaiseAt === null || now - lastRaiseAt >= RUN_LANE_RAISE_INTERVAL_MS)) {
      lastRaiseAt = now;
      return { lanes: lanes + 1, reason: 'RECOVERED' };
    }
    return { lanes, reason: 'START' };
  };

  return Object.freeze({
    capacity: () => {
      const now = readings.now();
      if (now - lastReadAt >= RUN_LANE_MIN_READ_INTERVAL_MS) {
        lastReadAt = now;
        const next = decide(now);
        if (next.lanes !== lanes) {
          lanes = next.lanes;
          tell(next.reason, lanes);
        }
      }
      return lanes;
    },
  });
};

/** PERF-09 G5: 本番の governor（端末の今のメモリと CPU の使用率、本物の時計。CPU は段ごとに読み取りの起点を作る）。 */
export const PRODUCTION_RUN_LANE_GOVERNOR: RunLaneGovernorFactory = ({ maxParallelism, decelerated, onChange }) => createRunLaneGovernor({
  maxParallelism,
  readings: { memory: readMachineMemory, cpuUsage: createCpuUsageReader(), decelerated, now: () => SYSTEM_CLOCK.now() },
  onChange,
});

/** PERF-09 G5: 本番の段の並列度の求め（製品の天井まで。適格の関数が認証付きなどを今どおり絞る）。 */
export const PRODUCTION_RUN_LANES: RunLanes = Object.freeze({ parallelism: RUN_LANE_CEILING, governor: PRODUCTION_RUN_LANE_GOVERNOR });
