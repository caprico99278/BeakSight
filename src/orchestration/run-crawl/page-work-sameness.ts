import type { PageId } from '../../core/contracts.js';
import type { PageReferenceRecord } from '../crawl-frontier.js';
import {
  expectedSamenessAnswersOf,
  samenessAnswersOf,
  type PageAuditDepthDecision,
  type PageSamenessAnswers,
  type PageSamenessDecision,
  type PageSamenessPort,
} from '../page-audit-plan.js';

/**
 * PERF-03 の S10（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 2 章）: 1 つの作業の DUP の口の状態。`decision` は Page Auditor が知らせた
 * 決め（ほかの作業の見込みに公開する。まだ決めていなければ `null`）。
 */
export interface PageWorkSameness {
  /** 読み直しなら前の結果の深さ（ほかは `null`）。 */
  readonly previousDepth: PageAuditDepthDecision | null;
  /** 設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.3: 型の見本で代表してよいか（開始の URL は代表しない）。 */
  readonly representable: boolean;
  decision: PageSamenessDecision | null;
}

/**
 * 設計書 2.3: 作業の、型の印の見本。開始の URL は代表しない。読み直しは前の深さのまま（代表したページは、見本が表になくても前の見本で代表したまま。詳しく
 * 点検したページは詳しく点検したまま）。
 */
const templateSampleFor = (work: PageWorkSameness, templateSamples: (mark: string) => PageId | null, mark: string): PageId | null => {
  const previous = work.previousDepth;
  if (!work.representable || (previous !== null && previous.depth !== 'TEMPLATE_REPRESENTED')) {
    return null;
  }
  return templateSamples(mark) ?? previous?.sameAs ?? null;
};

/**
 * DUP（設計書 `2026-11-18-beaksight-same-structure-pages-design.md` 2 章）: 同じ作りの画面の口の、作業ごとの状態の持ち主。1 回目の表は巡回の記録（checkpoint に残る）。
 * PERF-03 の S10（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 2 章。案 C）: 口の状態は取った作業ごと（取った順に並び、確定で外す）。
 * 決め所の答えは、確定済みの表に、実行中の先行が公開した決めを認められる見込みで足したもの（判定は `expectedSamenessAnswersOf` の 1 か所）。読み直しは前の深さのまま
 * （`samenessAnswersOf`）。先行のない作業（P=1 と、確定のとき）は確定済みの表だけ。
 */
export class PageWorkSamenessBoard {
  readonly #pageReferences: () => readonly PageReferenceRecord[];
  /** 設計書 2.3: 型の印の、記録済みの見本（`TEMPLATE` の Run だけ。ほかは `null`）。 */
  readonly #templateSamples: ((mark: string) => PageId | null) | null;
  /** 取った順の作業の状態（確定と捨てるときに外す）。 */
  readonly #works: PageWorkSameness[] = [];
  /** レーンごとの、今実行している作業の状態（実行の始めに置く）。 */
  readonly #lanes = new Map<number, PageWorkSameness>();

  /**
   * `templateSamples` は、同じ型の画面は 1 件だけ詳しく点検する Run（設計書 2.3）の、型の印の記録済みの見本（記録したページから決める。見込みは使わないので、
   * 並列で見本を記録する前に読んだ同じ型のページは詳しく点検する）。
   */
  constructor(pageReferences: () => readonly PageReferenceRecord[], templateSamples: ((mark: string) => PageId | null) | null = null) {
    this.#pageReferences = pageReferences;
    this.#templateSamples = templateSamples;
  }

  /**
   * 取った作業の状態を作り、取った順に並べる（読み直しは前の深さのまま。軽い点検は軽い点検のまま）。`representable` が偽の作業（開始の URL）は、型の見本で
   * 代表しない。
   */
  claim(previousDepth: PageAuditDepthDecision | null, representable = true): PageWorkSameness {
    const work: PageWorkSameness = { previousDepth, representable, decision: null };
    this.#works.push(work);
    return work;
  }

  answersFor(work: PageWorkSameness): PageSamenessAnswers {
    const index = this.#works.indexOf(work);
    const predecessors = (index < 0 ? [] : this.#works.slice(0, index)).map(({ decision }) => decision);
    return samenessAnswersOf(expectedSamenessAnswersOf(this.#pageReferences(), predecessors), work.previousDepth);
  }

  /** レーンで作業を始める（作り直しの試行は、決めを戻してから始める）。 */
  startLane(lane: number, work: PageWorkSameness): void {
    work.decision = null;
    this.#lanes.set(lane, work);
  }

  /** レーンの Page Auditor に渡す DUP の口（そのレーンの今の作業の状態に聞く）。 */
  port(lane: number): PageSamenessPort {
    const templateSamples = this.#templateSamples;
    return {
      ...(templateSamples === null ? {} : { templateSampleOf: (mark: string) => templateSampleFor(this.#laneWork(lane), templateSamples, mark) }),
      referenceOf: (templateKey) => this.answersFor(this.#laneWork(lane)).referenceOf(templateKey),
      sameContentAs: (templateKey, contentDigest) => this.answersFor(this.#laneWork(lane)).sameContentAs(templateKey, contentDigest),
      // DEF-403: 家族の 1 件目（同じ表と見込みから聞く）。
      familyReferenceOf: (familyKey) => this.answersFor(this.#laneWork(lane)).familyReferenceOf?.(familyKey) ?? null,
      decided: (decision) => {
        this.#laneWork(lane).decision = decision;
      },
    };
  }

  /** 捨てた作業を外す（取った作業は必ず並びにある）。 */
  drop(work: PageWorkSameness): void {
    this.#works.splice(this.#works.indexOf(work), 1);
  }

  /** 確定した作業を外す（すでに外していれば何もしない）。 */
  leave(work: PageWorkSameness): void {
    const index = this.#works.indexOf(work);
    if (index >= 0) {
      this.#works.splice(index, 1);
    }
  }

  #laneWork(lane: number): PageWorkSameness {
    const work = this.#lanes.get(lane);
    if (work === undefined) {
      throw new Error(`page audit lane ${lane} has no page work`);
    }
    return work;
  }
}
