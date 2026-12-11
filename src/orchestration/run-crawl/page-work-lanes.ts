import type { WorkContextFactory } from '../../browser/work-context-factory.js';
import type { SafetyLedger } from '../../safety/safety-ledger.js';
import type { PageWorkId } from '../page-work.js';

/**
 * PERF-03 の S6・S7（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 3 章）: レーンごとの、今実行している作業と、その作業の帰属
 * （Ledger・401・送った時刻のレーン）と、レーンの Page Auditor の持ち主。Page Auditor はレーンごとに 1 つ（レーンは 1 度に 1 作業。P=1 では 1 つ）。
 * レーン 0 の Page Auditor は作ったときに作り、ほかのレーンは初めて使うときに作る。
 */
export class PageWorkLanes<Auditor> {
  readonly #works = new Map<number, PageWorkId>();
  readonly #factories = new Map<number, WorkContextFactory>();
  /**
   * REV-PARALLEL の I-2: この段の作業の帰属（どの作業にも帰属しない Ledger＝持ち主の Context の Ledger を見分ける）。実行中の作業は帰属のまま持ち、終えた作業は
   * その Ledger だけを弱い集合で覚える（Q54b（C-13）: 足し込んで登録から外した Ledger を、Run の終わりまで持ち続けない）。
   */
  readonly #runningFactories = new Set<WorkContextFactory>();
  readonly #finishedWorkLedgers = new WeakSet<SafetyLedger>();
  readonly #auditors = new Map<number, Auditor>();
  readonly #createAuditor: (lane: number) => Auditor;

  constructor(createAuditor: (lane: number) => Auditor) {
    this.#createAuditor = createAuditor;
    this.#auditors.set(0, createAuditor(0));
  }

  /** レーンで作業を始める（その作業の帰属を置く）。 */
  start(lane: number, work: PageWorkId, factory: WorkContextFactory): void {
    this.#works.set(lane, work);
    this.#factories.set(lane, factory);
    this.#runningFactories.add(factory);
  }

  /** 作業を終える（その作業の Ledger は、作業に帰属するものとして覚え続ける）。終えた後に、その作業の Ledger は増えない。 */
  finish(factory: WorkContextFactory): void {
    for (const ledger of factory.safetyLedgers()) {
      this.#finishedWorkLedgers.add(ledger);
    }
    this.#runningFactories.delete(factory);
  }

  workOf(lane: number): PageWorkId {
    return this.#required(this.#works.get(lane), lane);
  }

  factoryOf(lane: number): WorkContextFactory {
    return this.#required(this.#factories.get(lane), lane);
  }

  auditorOf(lane: number): Auditor {
    let auditor = this.#auditors.get(lane);
    if (auditor === undefined) {
      auditor = this.#createAuditor(lane);
      this.#auditors.set(lane, auditor);
    }
    return auditor;
  }

  /** どれかの作業に帰属する Ledger か。 */
  ownsLedger(ledger: SafetyLedger): boolean {
    return this.#finishedWorkLedgers.has(ledger) || [...this.#runningFactories].some((work) => work.safetyLedgers().includes(ledger));
  }

  #required<T>(value: T | undefined, lane: number): T {
    if (value === undefined) {
      throw new Error(`page audit lane ${lane} has no page work`);
    }
    return value;
  }
}
