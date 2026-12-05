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
  decision: PageSamenessDecision | null;
}

/**
 * DUP（設計書 `2026-11-18-beaksight-same-structure-pages-design.md` 2 章）: 同じ作りの画面の口の、作業ごとの状態の持ち主。1 回目の表は巡回の記録（checkpoint に残る）。
 * PERF-03 の S10（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 2 章。案 C）: 口の状態は取った作業ごと（取った順に並び、確定で外す）。
 * 決め所の答えは、確定済みの表に、実行中の先行が公開した決めを認められる見込みで足したもの（判定は `expectedSamenessAnswersOf` の 1 か所）。読み直しは前の深さのまま
 * （`samenessAnswersOf`）。先行のない作業（P=1 と、確定のとき）は確定済みの表だけ。
 */
export class PageWorkSamenessBoard {
  readonly #pageReferences: () => readonly PageReferenceRecord[];
  /** 取った順の作業の状態（確定と捨てるときに外す）。 */
  readonly #works: PageWorkSameness[] = [];
  /** レーンごとの、今実行している作業の状態（実行の始めに置く）。 */
  readonly #lanes = new Map<number, PageWorkSameness>();

  constructor(pageReferences: () => readonly PageReferenceRecord[]) {
    this.#pageReferences = pageReferences;
  }

  /** 取った作業の状態を作り、取った順に並べる（読み直しは前の深さのまま。軽い点検は軽い点検のまま）。 */
  claim(previousDepth: PageAuditDepthDecision | null): PageWorkSameness {
    const work: PageWorkSameness = { previousDepth, decision: null };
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
    return {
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
