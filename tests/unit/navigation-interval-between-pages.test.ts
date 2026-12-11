// DEF-338（設計書 `2026-11-30-beaksight-def-338-interval-between-pages-design.md`。ユーザーの 2 回目の判断）: 点検の段の読み込みの間隔は、レーンが次の画面へ移る
// ときだけ、そのレーンの前の読み込みから空ける。同じ画面の中の読み込みと、ほかのレーンの読み込みでは待たない。減速の後は、全レーン合わせて画面の中も空ける。
// 種類を渡さない呼び出し（ログイン）は、今の決まり（Run 全体）のまま。時刻と待ちは偽の時計で進める。
// P13（ユーザーの判断 2026-12-06）: 次の画面の間隔は、そのレーンの画面の最初の読み込み（`NEXT_SCREEN`）から数える。画面の中の読み込みは起点を残さない。
// DEF-340（同 5 章）: 操作さがし・見るだけの確かめ・書き込みの段は、レーンと画面で種類を決める（`createScreenNavigationPacers`）。
import { describe, expect, it } from 'vitest';
import type { NormalizedHttpUrlEvidence } from '../../src/core/evidence-types.js';
import {
  createNavigationPacer,
  createScreenNavigationPacers,
  NavigationPacerHaltedError,
  navigationPacerForLane,
  noteSiteUnavailable,
  withAdditionalNavigationWait,
  withTokenRefreshGate,
  type LaneNavigationPacer,
  type NavigationLoadKind,
  type NavigationPacer,
  type NavigationPacerSnapshot,
} from '../../src/crawl/navigation-pacer.js';
import { intervalTrackingNavigationPacer, nextStageNavigationPacerOf, recordRunStageCarry, type RunStageCarried } from '../../src/orchestration/audit-stage-run.js';
import { PageAuditor } from '../../src/orchestration/page-auditor.js';
import { PageWorkHalt } from '../../src/orchestration/page-work-halt.js';
import { createFakeAuditLoadPorts, fakeAuditorDependencies, FAKE_PAGE, recordingPacer } from '../helpers/fake-audit-load-ports.js';

const START_MS = 1_000_000;
const INTERVAL_MS = 10_000;
/** 次の画面へ移る読み込みと、同じ画面の中の読み込みの種類。 */
const NEXT_SCREEN = 'NEXT_SCREEN';
const WITHIN_SCREEN = 'WITHIN_SCREEN';

type Permit = (pacer: NavigationPacer, lane: number) => Promise<number>;
const nextScreen: Permit = (pacer, lane) => pacer.beforeNavigation(lane, NEXT_SCREEN);
const withinScreen: Permit = (pacer, lane) => pacer.beforeNavigation(lane, WITHIN_SCREEN);
/** 種類を渡さない呼び出し（今の決まり）。 */
const runWide: Permit = (pacer, lane) => pacer.beforeNavigation(lane);

interface Seen {
  /** 許可を受けた時刻（開始からの ms。まだなら `null`）。 */
  atMs: number | null;
  waitedMs: number | null;
  error: unknown;
}

/** 偽の時計（`passed` は、時刻を進めて、その間に終わる待ちを順に終わらせる）。 */
class FakeTime {
  nowMs = START_MS;
  readonly #timers: { readonly atMs: number; readonly resolve: () => void }[] = [];

  readonly now = (): number => this.nowMs;

  readonly sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => {
    this.#timers.push({ atMs: this.nowMs + ms, resolve });
  });

  async passed(ms: number): Promise<void> {
    const untilMs = this.nowMs + ms;
    for (;;) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      this.#timers.sort((left, right) => left.atMs - right.atMs);
      const next = this.#timers[0];
      if (next === undefined || next.atMs > untilMs) {
        break;
      }
      this.#timers.shift();
      this.nowMs = next.atMs;
      next.resolve();
    }
    this.nowMs = untilMs;
  }

  pacer(initial?: NavigationPacerSnapshot): LaneNavigationPacer {
    return createNavigationPacer({ minIntervalMs: INTERVAL_MS, now: this.now, sleep: this.sleep, ...(initial === undefined ? {} : { initial }) });
  }

  watch(permit: Promise<number>): Seen {
    const seen: Seen = { atMs: null, waitedMs: null, error: null };
    permit.then((waitedMs) => {
      seen.atMs = this.nowMs - START_MS;
      seen.waitedMs = waitedMs;
    }, (error: unknown) => {
      seen.error = error;
    });
    return seen;
  }

  /** 1 回の読み込み（許可 → 文書の要求の記録 → 許可を返す）。待った時間を返す。 */
  async load(pacer: LaneNavigationPacer, permit: Permit, lane: number): Promise<number | null> {
    const seen = this.watch(permit(pacer, lane));
    await this.passed(0);
    while (seen.atMs === null && this.#timers.length > 0) await this.passed(1_000);
    pacer.recordDocumentRequestSent(lane);
    pacer.releaseNavigationPermit(lane);
    return seen.waitedMs;
  }
}

describe('DEF-338: the interval is only before the next screen of the same lane', () => {
  it('does not wait within the screen, and waits before the next screen from the first load of the screen in the lane', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    expect(await time.load(pacer, nextScreen, 1)).toBe(0);
    // 画面の最初の読み込みの応答が、許可より 500 ms 遅い。そこから空ける。
    await time.passed(500);
    pacer.recordDocumentRequestSent(1);
    await time.passed(1_000);
    expect(await time.load(pacer, withinScreen, 1)).toBe(0);
    await time.passed(1_000);
    expect(await time.load(pacer, withinScreen, 1)).toBe(0);
    // 画面の中の読み込みの開始と応答は、起点に入れない。
    await time.passed(500);
    pacer.recordDocumentRequestSent(1);
    await time.passed(2_500);
    expect(await time.load(pacer, nextScreen, 1)).toBe(500 + INTERVAL_MS - 5_500);
    expect(pacer.snapshot()).toMatchObject({ navigationCount: 4, totalWaitMs: 500 + INTERVAL_MS - 5_500 });
  });

  it('keeps the request of the next screen of another lane that arrives while a lane loads within its screen', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    await time.load(pacer, nextScreen, 1);
    await time.load(pacer, nextScreen, 2);
    await time.load(pacer, withinScreen, 1);
    await time.passed(2_000);
    pacer.recordDocumentRequestSent(2);
    await time.passed(1_000);
    expect(await time.load(pacer, nextScreen, 2)).toBe(2_000 + INTERVAL_MS - 3_000);
  });

  it('waits for no other lane: neither for its load in progress, nor for its wait, nor for the time of its requests', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    expect(await time.load(pacer, nextScreen, 1)).toBe(0);
    await time.passed(1_000);
    const waiting = time.watch(nextScreen(pacer, 1));
    // レーン 2 の読み込みは終わっていない（許可を返していない）。
    const inProgress = time.watch(nextScreen(pacer, 2));
    await time.passed(0);
    const third = time.watch(nextScreen(pacer, 3));
    const within = time.watch(withinScreen(pacer, 3));
    await time.passed(0);
    expect([inProgress.waitedMs, third.waitedMs, within.waitedMs]).toEqual([0, 0, 0]);
    await time.passed(5_000);
    pacer.recordDocumentRequestSent(2);
    await time.passed(INTERVAL_MS);
    expect(waiting).toMatchObject({ atMs: INTERVAL_MS, waitedMs: INTERVAL_MS - 1_000 });
  });

  it('keeps the Run-wide interval of the calls that name no kind', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    expect(await time.load(pacer, runWide, 1)).toBe(0);
    expect(await time.load(pacer, runWide, 2)).toBe(INTERVAL_MS);
    // 種類のある読み込みの後も、Run 全体の最後の読み込みから空ける。
    expect(await time.load(pacer, withinScreen, 3)).toBe(0);
    expect(await time.load(pacer, runWide, 1)).toBe(INTERVAL_MS);
  });

  it('waits before the first screen of every lane of a resumed Run, and from a request sent before it in the first lane', async () => {
    const time = new FakeTime();
    const resumed = time.pacer({ navigationCount: 7, totalWaitMs: 0, lastNavigationStartedAtMs: START_MS });
    const lanes = [0, 1].map((lane) => time.watch(nextScreen(resumed, lane)));
    await time.passed(INTERVAL_MS);
    expect(lanes.map(({ waitedMs }) => waitedMs)).toEqual([INTERVAL_MS, INTERVAL_MS]);
    expect(await time.load(resumed, withinScreen, 0)).toBe(0);

    const started = time.pacer();
    started.recordDocumentRequestSent();
    expect(await time.load(started, nextScreen, 0)).toBe(INTERVAL_MS);
  });

  it('keeps the Run-wide raised interval, also within the screen, after the slowdown and in the next stage that carries it', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    expect(await time.load(pacer, nextScreen, 1)).toBe(0);
    expect(await time.load(pacer, withinScreen, 1)).toBe(0);
    pacer.raiseMinimumInterval(INTERVAL_MS * 2);
    expect(await time.load(pacer, withinScreen, 1)).toBe(INTERVAL_MS * 2);
    expect(await time.load(pacer, nextScreen, 2)).toBe(INTERVAL_MS * 2);
    expect(await time.load(pacer, withinScreen, 1)).toBe(INTERVAL_MS * 2);
    // 読み込みの間は、ほかのレーンを始めない（今の許可の決まりに戻る）。
    const held = time.watch(withinScreen(pacer, 1));
    const other = time.watch(withinScreen(pacer, 2));
    await time.passed(INTERVAL_MS * 10);
    expect([held.waitedMs, other.waitedMs]).toEqual([INTERVAL_MS * 2, null]);

    const waits: (number | null)[] = [];
    for (const minIntervalMs of [INTERVAL_MS * 2, INTERVAL_MS]) {
      const carried = nextStageNavigationPacerOf(
        { lastNavigationStartedAtMs: time.nowMs, stageEndedAtMs: time.nowMs, minIntervalMs }, INTERVAL_MS, time.now, time.sleep,
      ) as LaneNavigationPacer;
      waits.push(await time.load(carried, nextScreen, 1), await time.load(carried, withinScreen, 1));
    }
    expect(waits).toEqual([INTERVAL_MS * 2, INTERVAL_MS * 2, INTERVAL_MS, 0]);
  });

  it('gives no permit to any lane after halt, and keeps none after resume', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    await time.load(pacer, nextScreen, 1);
    const inProgress = time.watch(withinScreen(pacer, 1));
    const waiting = time.watch(nextScreen(pacer, 1));
    await time.passed(0);
    expect(inProgress.waitedMs).toBe(0);
    pacer.halt();
    const refused = [time.watch(withinScreen(pacer, 1)), time.watch(nextScreen(pacer, 2))];
    await time.passed(INTERVAL_MS);
    for (const call of [waiting, ...refused]) expect(call.error).toBeInstanceOf(NavigationPacerHaltedError);
    expect(pacer.snapshot().navigationCount).toBe(2);
    pacer.resume();
    expect(await time.load(pacer, nextScreen, 2)).toBe(0);
    // 止めたときに読み込み中だったレーンの許可は残らない（減速の後の、Run 全体の許可も出る）。
    pacer.raiseMinimumInterval(INTERVAL_MS * 2);
    expect(await time.load(pacer, nextScreen, 3)).toBe(INTERVAL_MS * 2);
  });

  it('counts the next screen of a lane whose work was dropped from the first load of its screen, and lets a stopped or failed lane hold no one back', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    // 違反・不調で捨てた作業（画面の中の読み込みまで送った）のレーンと、読み込みの途中で終わった（許可を返さない）レーン。
    await time.load(pacer, nextScreen, 1);
    await time.passed(3_000);
    await withinScreen(pacer, 1);
    await nextScreen(pacer, 2);
    pacer.halt();
    await time.passed(1_000);
    pacer.resume();
    const again = time.watch(nextScreen(pacer, 1));
    expect(await time.load(pacer, nextScreen, 3)).toBe(0);
    await time.passed(INTERVAL_MS);
    // 捨てた作業の画面の中の読み込み（3 秒）は起点を残さない。
    expect(again).toMatchObject({ atMs: INTERVAL_MS });
    // 読み込みの途中で終わったレーンは、種類のない呼び出し（次の段の読み込み）も止めない。
    const runWidePermit = time.watch(runWide(pacer, 0));
    await time.passed(INTERVAL_MS * 2);
    expect(runWidePermit.atMs).not.toBeNull();
  });

  it('does not carry the explicit binding of a permit that was not held over to a Run-wide permit', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    pacer.expectExplicitNavigationPermitBinding(1);
    await time.load(pacer, withinScreen, 1);
    pacer.raiseMinimumInterval(INTERVAL_MS * 2);
    const source = {};
    const held = time.watch(runWide(pacer, 1));
    await time.passed(INTERVAL_MS * 2);
    expect(held.waitedMs).toBe(INTERVAL_MS * 2);
    pacer.bindNavigationPermit(1, source);
    pacer.settleNavigationPermit(1, source);
    // 決着したので、ほかのレーンは間隔だけを待つ（決着しなければ、許可は出ない）。
    expect(await time.load(pacer, runWide, 2)).toBe(INTERVAL_MS * 2);
  });

  it('goes back to the Run-wide interval as soon as a site unavailability is seen, also for a lane that is waiting', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    await time.load(pacer, nextScreen, 1);
    const waiting = time.watch(nextScreen(pacer, 1));
    await time.passed(4_000);
    await time.load(pacer, withinScreen, 2);
    pacer.useRunWideInterval();
    const within = time.watch(withinScreen(pacer, 2));
    await time.passed(INTERVAL_MS);
    expect([waiting.atMs, within.atMs]).toEqual([null, 4_000 + INTERVAL_MS]);
    pacer.releaseNavigationPermit(2);
    await time.passed(INTERVAL_MS);
    expect(waiting).toMatchObject({ atMs: 4_000 + INTERVAL_MS * 2 });
  });

  it('waits with the page shown only before the next screen, and holds no other lane back meanwhile', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    await time.load(pacer, nextScreen, 1);
    const shown = (load: NavigationLoadKind): Seen => time.watch(pacer.waitUntilNextNavigationDue(1, load));
    const within = shown(WITHIN_SCREEN);
    await time.passed(0);
    expect(within.waitedMs).toBe(0);
    const next = shown(NEXT_SCREEN);
    expect(await time.load(pacer, nextScreen, 2)).toBe(0);
    await time.passed(INTERVAL_MS);
    expect(next.waitedMs).toBe(INTERVAL_MS);
    // 待った後の次の画面は、二重に待たない。
    expect(await time.load(pacer, nextScreen, 1)).toBe(0);
  });

  it.each<readonly [string, (pacer: LaneNavigationPacer, time: FakeTime) => NavigationPacer]>([
    ['the interval tracking of the stage', (pacer) => intervalTrackingNavigationPacer(pacer, INTERVAL_MS).pacer],
    ['the wait for the service requests', (pacer, time) => withAdditionalNavigationWait(pacer, {
      source: { waitBeforeNextLoadMs: () => 0 }, sleep: time.sleep, onWait: () => undefined,
    })],
    ['the token refresh gate of the tab owner', (pacer) => withTokenRefreshGate(pacer, { whenIdle: () => Promise.resolve() })],
    ['the halt of the parallel works', (pacer) => new PageWorkHalt<string>(2, pacer).trackingPacer(pacer)],
    ['a lane', (pacer) => {
      return { ...pacer, beforeNavigation: (_lane, load) => navigationPacerForLane(pacer, () => 1, load).beforeNavigation() };
    }],
  ])('tells the kinds apart through %s', async (_label, wrap) => {
    const time = new FakeTime();
    const pacer = time.pacer();
    const wrapped = wrap(pacer, time);
    await time.load(pacer, nextScreen, 1);
    const within = time.watch(withinScreen(wrapped, 1));
    await time.passed(0);
    expect(within.waitedMs).toBe(0);
    const next = time.watch(nextScreen(wrapped, 1));
    await time.passed(INTERVAL_MS - 1);
    expect(next.atMs).toBeNull();
    await time.passed(1);
    expect(next.atMs).toBe(INTERVAL_MS);
  });
});

// P03（ユーザーの判断 2026-12-06）: 起動の robots.txt・sitemap.xml（`SITE_FILE`）の後は待たない。入口の後・画面から画面へ・不調と減速の後は今どおり。
describe('P03: robots.txt and sitemap.xml leave no interval behind them', () => {
  const siteFile: Permit = (pacer, lane) => pacer.beforeNavigation(lane, 'SITE_FILE');

  it('does not wait after robots.txt nor sitemap.xml, and still waits after the first screen and between screens', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    expect(await time.load(pacer, siteFile, 0)).toBe(0);
    const due = time.watch(pacer.waitUntilNextNavigationDue(0, 'SITE_FILE'));
    await time.passed(0);
    expect(due.waitedMs).toBe(0);
    expect(await time.load(pacer, siteFile, 0)).toBe(0);
    expect(await time.load(pacer, nextScreen, 0)).toBe(0);
    expect(await time.load(pacer, nextScreen, 0)).toBe(INTERVAL_MS);
    expect(await time.load(pacer, runWide, 0)).toBe(INTERVAL_MS);
    expect(pacer.snapshot()).toMatchObject({ navigationCount: 5, totalWaitMs: INTERVAL_MS * 2 });

    const named = time.pacer();
    expect(await time.load(named, siteFile, 0)).toBe(0);
    expect(await time.load(named, runWide, 0)).toBe(0);
    expect(await time.load(named, runWide, 0)).toBe(INTERVAL_MS);
  });

  it('still waits before robots.txt from the last load of a resumed Run, and keeps the interval after the slowdown and the stop', async () => {
    const time = new FakeTime();
    const resumed = time.pacer({ navigationCount: 7, totalWaitMs: 0, lastNavigationStartedAtMs: START_MS });
    expect(await time.load(resumed, siteFile, 0)).toBe(INTERVAL_MS);
    expect(await time.load(resumed, siteFile, 0)).toBe(0);
    expect(await time.load(resumed, nextScreen, 0)).toBe(0);

    const faulted = time.pacer();
    faulted.useRunWideInterval();
    expect(await time.load(faulted, siteFile, 0)).toBe(0);
    expect(await time.load(faulted, siteFile, 0)).toBe(INTERVAL_MS);
    expect(await time.load(faulted, nextScreen, 0)).toBe(INTERVAL_MS);
    const slowed = time.pacer();
    slowed.raiseMinimumInterval(INTERVAL_MS * 2);
    expect(await time.load(slowed, siteFile, 0)).toBe(0);
    expect(await time.load(slowed, siteFile, 0)).toBe(INTERVAL_MS * 2);
    expect(await time.load(slowed, nextScreen, 0)).toBe(INTERVAL_MS * 2);

    const halted = time.pacer();
    halted.halt();
    await expect(siteFile(halted, 0)).rejects.toBeInstanceOf(NavigationPacerHaltedError);
  });
});

describe('DEF-340: the loads of the works of a stage, by lane and screen', () => {
  it('waits only before another screen of the same lane, and shows the page only for that wait', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    const screens = createScreenNavigationPacers(pacer);
    const waitedBy = async (lane: number | undefined, screen: string): Promise<number | null> => {
      const seen = time.watch(screens(lane, screen).beforeNavigation());
      await time.passed(0);
      if (seen.atMs === null) await time.passed(INTERVAL_MS);
      pacer.recordDocumentRequestSent(lane);
      return seen.waitedMs;
    };
    // レーンを渡さない作業（P=1）と、レーン 1 の作業。
    expect(await waitedBy(undefined, '/a')).toBe(0);
    expect(await waitedBy(undefined, '/a')).toBe(0);
    expect(await waitedBy(1, '/a')).toBe(0);
    expect(await waitedBy(1, '/a')).toBe(0);
    expect(await waitedBy(1, '/b')).toBe(INTERVAL_MS);
    // レーン 1 の待ちの間に、レーンを渡さない作業の間隔は明けている。同じ画面へ戻っても、別の画面の後なら画面の移り。
    expect(await waitedBy(undefined, '/b')).toBe(0);
    expect(await waitedBy(undefined, '/a')).toBe(INTERVAL_MS);
    const shown = time.watch(screens(undefined, '/a').waitUntilNextNavigationDue());
    await time.passed(INTERVAL_MS);
    expect(shown.waitedMs).toBe(INTERVAL_MS);
  });

  it('moves to the screen only when a load of it was permitted', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    const screens = createScreenNavigationPacers(pacer);
    await time.load(pacer, nextScreen, 0);
    const refused = time.watch(screens(undefined, '/a').beforeNavigation());
    await time.passed(1_000);
    pacer.halt();
    await time.passed(INTERVAL_MS);
    expect(refused.error).toBeInstanceOf(NavigationPacerHaltedError);
    pacer.resume();
    await time.load(pacer, nextScreen, 0);
    const again = time.watch(screens(undefined, '/a').beforeNavigation());
    await time.passed(INTERVAL_MS);
    expect(again.waitedMs).toBe(INTERVAL_MS);
  });

  it('keeps the Run-wide interval after a site unavailability, also in the next stage that carries it', async () => {
    const time = new FakeTime();
    const pacer = time.pacer();
    const screens = createScreenNavigationPacers(pacer);
    expect(await time.load(pacer, () => screens(0, '/a').beforeNavigation(), 0)).toBe(0);
    noteSiteUnavailable(pacer);
    expect(await time.load(pacer, () => screens(0, '/a').beforeNavigation(), 0)).toBe(INTERVAL_MS);
    expect(await time.load(pacer, () => screens(1, '/b').beforeNavigation(), 1)).toBe(INTERVAL_MS);

    const carried: RunStageCarried[] = [];
    recordRunStageCarry({ serviceRequestWindowMs: [], record: (value) => carried.push(value) }, null, null, { pacer, minIntervalMs: INTERVAL_MS, now: time.now });
    const navigation = carried[0]?.navigation;
    if (navigation === undefined) throw new Error('the stage carried nothing');
    const next = nextStageNavigationPacerOf(navigation, INTERVAL_MS, time.now, time.sleep) as LaneNavigationPacer;
    expect(await time.load(next, nextScreen, 0)).toBe(INTERVAL_MS);
    expect(await time.load(next, withinScreen, 0)).toBe(INTERVAL_MS);
    expect(next.usesRunWideInterval()).toBe(true);
  });
});

describe('DEF-338: which loads of a page move to the next screen', () => {
  it('is only the first load of the page, and only the last wait with the page shown', async () => {
    const loads: (string | undefined)[] = [];
    const shown: (string | undefined)[] = [];
    const fake = createFakeAuditLoadPorts({
      candidates: () => ['c1', 'c2'],
      view: () => ({
        waitWithPageShown: async (options) => {
          await options.pacer.waitUntilNextNavigationDue();
          return null;
        },
      }),
    });
    const navigationPacer: NavigationPacer = {
      ...recordingPacer(fake.events),
      beforeNavigation: async (_lane?: number, load?: string) => {
        loads.push(load);
        return 0;
      },
      waitUntilNextNavigationDue: async (_lane?: number, load?: string) => {
        shown.push(load);
        return 0;
      },
    };
    const auditor = new PageAuditor(fakeAuditorDependencies(fake, { navigationPacer }, {
      audit: { screenshots: false, accessibility: false, performance: false, interactions: true }, viewports: { stressWidths: [1024, 768, 320] },
    }));
    // 2 つ目の画面（EV-5 の読み直しも）の最初の読み込みは、また画面の移り。
    for (const revisit of [null, 1]) {
      loads.length = 0;
      shown.length = 0;
      await auditor.audit(FAKE_PAGE.url as NormalizedHttpUrlEvidence, FAKE_PAGE.pageId, {
        attempt: 1, precedesRetry: () => false, nextPageFollows: () => true, ...(revisit === null ? {} : { revisit }),
      });
      // Desktop、確かめた候補、幅の走査の 2 回、Mobile。
      expect(loads.length).toBeGreaterThan(4);
      expect(loads[0]).toBe(NEXT_SCREEN);
      expect(new Set(loads.slice(1))).toEqual(new Set([WITHIN_SCREEN]));
      expect(shown.length).toBeGreaterThan(1);
      expect(shown.at(-1)).toBe(NEXT_SCREEN);
      expect(new Set(shown.slice(0, -1))).toEqual(new Set([WITHIN_SCREEN]));
    }
  });
});
