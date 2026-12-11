// PERF-09 G2（設計書 `doc/design/2026-11-26-beaksight-perf-09-lane-governor-design.md` 3 章・5 章）: 端末の CPU の使用率を、2 つの読み取りの時間の差から出す。
import type { CpuInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { createCpuUsageReader } from '../../src/core/machine-resources.js';

const cpu = (busy: number, idle: number): CpuInfo => ({
  model: 'fake',
  speed: 1,
  times: { user: busy, nice: 0, sys: 0, idle, irq: 0 },
});

describe('machine resources (PERF-09 G2)', () => {
  it('reads the CPU usage as the busy share of the time between two readings of all cores', () => {
    const readings: CpuInfo[][] = [
      [cpu(100, 900), cpu(200, 800)],
      // 差: 忙しい 300 + 100、全体 400 + 400 → 0.5。
      [cpu(400, 1_000), cpu(300, 1_100)],
      // 差が 0（時間が進んでいない）→ 0。
      [cpu(400, 1_000), cpu(300, 1_100)],
    ];
    const readUsage = createCpuUsageReader(() => readings.shift() ?? []);
    expect(readUsage()).toBe(0.5);
    expect(readUsage()).toBe(0);
  });
});
