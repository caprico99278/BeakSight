import { isNonNegativeSafeInteger, isRecord } from '../core/guards.js';
import { retryAfterDelayMsOf } from '../core/retry-after.js';
import { LOAD_PEAK_WINDOW_MS } from './load-meter.js';

/**
 * 1回の `beforeNavigation()` で `sleep` を呼ぶ回数の上限（サイトへの負荷の制御の設計書 4.1、L2-fix-round-1）。
 * タイマーが早く発火した場合の待ち直しは、ふつう1回で足りる（1回目で届かなかった残りを、2回目で待つ）。3 にするのは、待ち直しが
 * もう1回早く終わった場合にも、間隔を守る余裕を残すためである。この回数に達したら、目標の時刻に届いていなくても待ちをやめる。
 * 時計が進まない場合（`now()` が同じ値を返し続ける場合）にも、`beforeNavigation()` が止まらなくなることはない。
 * 1回の `sleep` に渡す時間は `minIntervalMs` 以下なので、1回の呼び出しで待つ時間の合計は `MAX_SLEEPS_PER_NAVIGATION × minIntervalMs`
 * 以下になる（待っている途中で時計が戻った場合も。L2-fix-round-2）。
 */
export const MAX_SLEEPS_PER_NAVIGATION = 3;

/**
 * R12-U1: サイトが 429 の `Retry-After` で示した待ちの上限（ms。1 回の待ちの始まりから数える）。サイトの不調の確かめ直しの最後の待ち
 * （`SITE_UNAVAILABLE_RECHECK_DELAYS_MS` の最後。`src/orchestration/site-availability.ts` がこの値を使う）と同じ 8 分。設定の項目にしない。
 */
export const RETRY_AFTER_MAX_HOLD_MS = 480_000;

/**
 * これまでの読み込みの記録（サイトへの負荷の制御の設計書 4.1、4.5）。`run.json` の負荷の記録と、再開のための保存に使う。
 * - `navigationCount`: `beforeNavigation()` が記録した読み込みの回数。
 * - `totalWaitMs`: 間隔のために待った時間の合計（ms）。
 * - `lastNavigationStartedAtMs`: 最後の読み込みの開始の時刻（エポックからの ms）。まだなければ `null`。
 */
export interface NavigationPacerSnapshot {
  readonly navigationCount: number;
  readonly totalWaitMs: number;
  readonly lastNavigationStartedAtMs: number | null;
}

/**
 * DEF-338（設計書 `2026-11-30-beaksight-def-338-interval-between-pages-design.md` 2 章）: 読み込みの種類（点検の段の Page Auditor と、DEF-340 から、操作さがし・
 * 見るだけの確かめ・書き込みの段の `createScreenNavigationPacers` が渡す）。間隔はレーンごとに数え、ほかのレーンの読み込みと待ちを待たない。
 * - `NEXT_SCREEN`: レーンが次の画面へ移る読み込み。そのレーンの最後の `NEXT_SCREEN` の読み込みの開始・要求・応答の遅い時刻から `minIntervalMs` 以上空ける
 *   （P13。ユーザーの判断 2026-12-06: 間隔は画面の最初の読み込みから数える。そのレーンの最初の読み込みは、引き継いだ記録（再開・前の段）から空ける。なければ待たない）。
 * - `WITHIN_SCREEN`: 同じ画面の中の読み込み（Mobile・幅の走査・ボタンの確かめ。DEF-340: 同じ画面の読み直し・たどり・候補と READ の URL・1 件の書き込みの中）。
 *   間隔を待たない。P13: レーンの起点を残さない（開始・送った時刻をレーンの起点に入れない。Run 全体の起点と記録 `snapshot` には今どおり入れる）。
 * - `SITE_FILE`（P03。ユーザーの判断 2026-12-06）: 起動の robots.txt・sitemap.xml。自分は Run 全体の決まりで待つが、間隔の起点を残さない（この後の読み込みは、
 *   この読み込みを待たない。開始・送った時刻を起点に入れない。記録 `snapshot` には数える）。不調・減速の後（Run 全体の決まりのとき）は、渡さない呼び出しと同じ。
 * 渡さない呼び出し（ログイン・入口の確かめ）と、不調・減速の後（`useRunWideInterval`・`raiseMinimumInterval`）の、種類のある呼び出しは、Run 全体の決まり
 * （前の読み込みから空け、許可は同時に 1 つ）のまま。
 */
export type NavigationLoadKind = 'NEXT_SCREEN' | 'WITHIN_SCREEN' | 'SITE_FILE';

/** レーンの決まりで待つ種類（`SITE_FILE` は Run 全体の決まりで待つ）。 */
type LaneLoadKind = Exclude<NavigationLoadKind, 'SITE_FILE'>;

/** 起点を残さない読み込みの種類（P03・P13。`NEXT_SCREEN` と種類のない読み込みと、不調・減速の後の読み込みは、どの起点も残す）。 */
type OriginFreeLoadKind = Exclude<NavigationLoadKind, 'NEXT_SCREEN'>;

/**
 * ページの読み込みの間隔を守る部品（サイトへの負荷の制御の設計書 3.1、4.1。この意味の owner）。
 * Run Coordinator が Run の初めに1つだけ作り、ページの読み込みを始めるすべての部品に渡す。ほかの部品は、読み込みの直前に
 * `beforeNavigation()` を呼ぶだけで、独自に待たない。
 * DEF-100 fix: 同じ pacer を、Context を作る factory（`BrowserContextFactory` の `navigationPacer`）にも渡す。factory は、すべての Context の
 * Guard に、main frame の文書の要求を送った時刻の記録（`recordDocumentRequestSent`）を渡す。間隔は、読み込みの開始と、サイトに送った時刻の
 * 遅い方から数える（サイトに届く間隔も設定以上にする）。
 */
export interface NavigationPacer {
  /**
   * 前の読み込みの開始と、最後に main frame の文書の要求を送った時刻（`recordDocumentRequestSent`）の遅い方から、`minIntervalMs` 以上たつまで
   * 待ち、今回の読み込みの開始を記録する（待ちの上限は `createNavigationPacer` を参照）。送った時刻の記録のない読み込み（まだ送っていない、
   * Guard を通らない）は、開始の時刻だけで数える。待った時間（ms。0 以上の整数）を返す。呼び出し側は、待った時間を期限から除く（設計書 4.4）。
   * DEF-338: 種類（`load`）を渡した読み込みは、`NavigationLoadKind` の決まりで待つ。
   */
  beforeNavigation(lane?: number, load?: NavigationLoadKind): Promise<number>;
  /**
   * DEF-236（設計書 `2026-11-09-beaksight-visible-pacing-wait-design.md` 3.1 の 3）: 次の読み込みを始めてよい目標の時刻（`beforeNavigation` と同じ式）まで
   * 待つだけの口。読み込みとして記録しない（回数も開始の時刻も変えない）。待った時間（ms。0 以上の整数）を記録の待った時間の合計（`totalWaitMs`）に
   * 足して返す。呼ぶ側は、前の画面を閉じずに見せたまま待つ（証拠を集め終えた後、閉じる前）。待ちの後の `beforeNavigation()` は、ほぼ待たない
   * （待つ間に送った時刻が記録されたなら、その分だけ待つ）。`beforeNavigation()` と同じ鎖で、呼ばれた順に 1 つずつ処理する。
   * DEF-338: 種類（`load`。この後の読み込みの種類）を渡せば、その決まりで待つ（`WITHIN_SCREEN` は待たない。どちらも予約はしない）。
   */
  waitUntilNextNavigationDue(lane?: number, load?: NavigationLoadKind): Promise<number>;
  /** これまでの読み込みの回数、待った時間の合計、最後の読み込みの開始の時刻（凍結した値）。 */
  snapshot(): NavigationPacerSnapshot;
  /**
   * 最小の間隔を `minIntervalMs` に上げる（サイトが応答しないときに Run を止める設計書 3.6.2。確かめ直しで通った後の減速）。次の
   * `beforeNavigation()` から、新しい間隔で待つ（最後の読み込みの開始から数える）。今の間隔より大きくない値は無視する（下げない）。
   * 0 以上の安全な整数でなければ `RangeError` を投げる（間隔は変えない）。上げた間隔は記録（`snapshot`）に入れない（保存の形を変えない）。
   * DEF-338: 上げたら、種類のある読み込みも Run 全体の決まりに戻す（`useRunWideInterval` と同じ）。
   */
  raiseMinimumInterval(minIntervalMs: number): void;
  /**
   * main frame の文書の要求を、サイトに向けて送った（DEF-100 fix）。今の時刻（`now()`）を、送った時刻として記録する（記録は遅くなる方にだけ
   * 進める）。次の `beforeNavigation()` は、この時刻からも `minIntervalMs` 以上空ける。呼ぶのは Guard（`PassiveRequestGuardOptions` の
   * `onMainFrameDocumentSent`）だけ。Guard は、要求を送った時点（Request の段階で許して進めた直後。書き込みの段の承認の POST は、送り手が要求の
   * bytes を書き始めたとき）と、その応答を受けた時点（要求がサイトに届いた後）の両方で呼ぶ。記録は遅い方に進むので、応答を受けた要求は、
   * 応答を受けた時刻から数える（次の要求が届くのは、前の要求が届いてから間隔以上後になる）。
   * 送った時刻は記録（`snapshot`）に入れない（保存の形を変えない。再開の直後の最初の読み込みは、この実行の開始の時刻からも間隔を空ける）。
   * `now()` が 0 以上の安全な整数を返さなければ `RangeError` を投げる（記録は変えない）。
   */
  recordDocumentRequestSent(lane?: number): void;
}

/**
 * PERF-03 S4（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 4 章）: ページの作業を並べるときの許可の口。
 * - 許可（`beforeNavigation(lane)` が返した後）と予約（`waitUntilNextNavigationDue(lane)` が待ち終えた後）は、同時に 1 つだけ持てる。持つ間は、ほかの
 *   レーンの呼び出しは目標の時刻を計算せずに待つ（呼ばれた順）。持つレーンの次の呼び出しは、待たずに番を受け取る（予約はここで使う。二重に待たない）。
 * - 許可は (a) そのレーンの main frame の読み込みの確定（リダイレクトの最後の応答。`settleNavigationPermit(lane)`。PERF-03 fix round 1 の C-1a: 送信の
 *   `recordDocumentRequestSent` では決着しない）、(b) 送らずに終わった・失敗した・取り消した読み込み、(c) そのレーンの次の呼び出し、(d) レーンの終わり、で
 *   決着する（(b) と (d) は `releaseNavigationPermit(lane)`）。予約は (a) では決着しない（待つ間の画面の自分の読み込み）。
 * - レーンを渡さない呼び出しはレーン 0（今の呼び出し。1 つのレーンだけなら、今とまったく同じ振る舞い）。間隔（`raiseMinimumInterval` を含む）は全体で 1 つ。
 */
export interface LaneNavigationPacer extends NavigationPacer {
  /** そのレーンの許可か予約を決着させる（送らずに終わった・レーンが終わった）。持っていなければ何もしない。 */
  releaseNavigationPermit(lane: number): void;
  /**
   * PERF-03 fix round 1（C-1a）: そのレーンの main frame の読み込みが確定した（リダイレクトの最後の応答を受けた）ので、許可を決着させる。予約は決着させない
   * （待つ間の画面の自分の読み込み）。持っていなければ何もしない。呼ぶのは Guard（`PassiveRequestGuardOptions.onMainFrameLoadSettled`）だけ。
   */
  settleNavigationPermit(lane: number, source?: object): void;
  /**
   * fix round 2（N-1）: そのレーンの許可を、`source`（main frame の文書の要求を送った Context の印）に結ぶ。許可の後に最初に送った Context だけが結ばれ
   * （結んだ後と、許可を持たないときは何もしない）、`settleNavigationPermit` はその Context の確定の知らせだけで決着する（同じレーンで開いたままの画面の
   * 自分の移動では決着しない）。呼ぶのは Guard（`PassiveRequestGuardOptions.onMainFrameRequestContinued`）だけ。
   */
  bindNavigationPermit(lane: number, source: object): void;
  /**
   * PERF-04（PERF-03 の 3 回目のレビューの Minor）: 次にそのレーンに出す許可（この後の `beforeNavigation(lane)`）を、呼ぶ側の明示の結び
   * （`bindNavigationPermitExplicitly`）でだけ結ぶ。その許可は Guard の結び（`bindNavigationPermit`）を受けず、結ぶまでどの確定の知らせでも決着しない
   * （許可から自分の Context が送るまでの間に、同じレーンの開いたままの画面が自分で移っても、その画面に結ばれない）。印は、その呼び出しが受け付けられた
   * ときに使われる。
   */
  expectExplicitNavigationPermitBinding(lane: number): void;
  /** PERF-04: そのレーンの許可を `source`（これから読む Context の印）に結ぶ（前の結びを置き換える）。許可を持たなければ何もしない。 */
  bindNavigationPermitExplicitly(lane: number, source: object): void;
  /**
   * 許可を出すのをやめる（確かめ直しの owner だけが呼ぶ。設計書 6 章）。待っている呼び出しと、`resume()` までの呼び出しは `NavigationPacerHaltedError` で
   * reject する（読み込みとして記録しない）。持たれていた許可・予約は外す（止まった作業は捨てる）。
   */
  halt(): void;
  /** `halt()` をやめる（確かめ直しの owner だけが呼ぶ）。 */
  resume(): void;
  /**
   * DEF-338（設計書 2 章の 4）: サイトの不調（429・503 などの応答・時間切れ・接続の失敗）を見つけた。この後は、種類のある読み込み（画面の中も）も Run 全体の
   * 決まり（全レーン合わせて間隔を空け、許可は同時に 1 つ）で待つ。この実行の間は戻さない。待っている途中の読み込みにも、待ち終えたときに当てる。
   */
  useRunWideInterval(): void;
  /** DEF-340: 今、種類のある読み込みも Run 全体の決まりで待つか（段の終わりに次の段へ持ち越す。`recordRunStageCarry`）。 */
  usesRunWideInterval(): boolean;
  /**
   * R12-U1: サイトが 429 を返し、`Retry-After`（ヘッダの値。なければ `null`）で待ちを示した。読めた長さ（今の時刻から）が過ぎるまで、どの読み込みも始めない
   * （許可・予約・レーンの待ちの初めに待つ。間隔の待ちとは別に、その後に数える）。1 回の待ちは、その始まりから `RETRY_AFTER_MAX_HOLD_MS` まで（待つ間の
   * 429 で延びても超えない）。読めない値・過去の日付は無視する。`halt()` は待ちを打ち切る。呼ぶのは 429 の見張り（`noteSiteRateLimited`）だけ。
   */
  holdForRetryAfter(retryAfter: string | null): void;
}

/** `halt()` の後に許可を求めた（PERF-03 S4）。 */
export class NavigationPacerHaltedError extends Error {
  constructor() {
    super('NavigationPacer is halted');
    this.name = 'NavigationPacerHaltedError';
  }
}

/** レーンを渡さない呼び出しのレーン。 */
const DEFAULT_LANE = 0;

/** 間隔の起点（最後の読み込みの開始と、最後に main frame の文書の要求を送った時刻。まだなければ `null`）。 */
interface NavigationOrigins {
  readonly startedAtMs: number | null;
  readonly sentAtMs: number | null;
}

/** 起点なし（待たない）。 */
const NO_ORIGINS: NavigationOrigins = Object.freeze({ startedAtMs: null, sentAtMs: null });

/** `createNavigationPacer` の入力。 */
export interface NavigationPacerOptions {
  /** 読み込みの開始の最小の間隔（ms。0 以上の安全な整数。0 なら待たない）。設定の `crawl.minNavigationIntervalMs`。 */
  readonly minIntervalMs: number;
  /** 現在の時刻（エポックからの ms。0 以上の安全な整数）。本番では `Date.now()` と同じ基準の時刻。 */
  readonly now: () => number;
  /** `ms` ミリ秒待つ関数。本番では `src/core/deadline.ts` の `wait`。 */
  readonly sleep: (ms: number) => Promise<void>;
  /**
   * 再開のときに、前の回の記録を引き継ぐ（再開の設計書 4.9）。省略すると 0 から始める。
   * 再開の直後の最初の読み込みも、`lastNavigationStartedAtMs` から最小の間隔以上空ける。
   */
  readonly initial?: NavigationPacerSnapshot;
  /** DEF-338: 始めから Run 全体の決まりで待つか（前の段が上げた間隔を持ち越した段。`nextStageNavigationPacerOf`）。省略は偽。 */
  readonly runWideInterval?: boolean;
}

/**
 * `NavigationPacer` を作る（サイトへの負荷の制御の設計書 4.1）。
 *
 * - 1回目（最後の開始の時刻も、送った時刻もない）は待たない。
 * - 間隔の起点は、最後の開始の時刻と、最後に送った時刻（`recordDocumentRequestSent`。DEF-100 fix）の遅い方とする。
 * - 待ちの目標の時刻は、`min(起点 + minIntervalMs, max(呼ばれた時刻, 最後に送った時刻) + minIntervalMs)` とする。時計が後ろに戻っても、
 *   1回の呼び出しで待つのは、呼ばれた時刻（待っている途中で送った時刻が記録されたなら、その時刻）から数えて `minIntervalMs` までである。
 *   目標は、待ち直しのたびに、その時点の記録で数え直す（待っている途中で、前の読み込みの要求を送った時刻が記録された場合も、間隔を空ける）。
 * - 呼ばれた時刻が目標より前なら、その差だけ `sleep` で待つ。待ちが早く終わり、まだ目標に届かない場合は、残りを待ち直す（タイマーが
 *   早く発火しても、間隔を下回らない）。1回の `sleep` に渡す時間は `minIntervalMs` 以下に切り詰める（待っている途中で時計が戻っても、
 *   1回の待ちが間隔より長くならない）。`sleep` を呼ぶのは `MAX_SLEEPS_PER_NAVIGATION` 回までとし、達したら目標に届いて
 *   いなくても待ちをやめる。待った後の `now()` を、今回の開始の時刻として記録する。待った時間は `max(0, 開始の時刻 − 呼ばれた時刻)`。
 * - `minIntervalMs` が 0 なら、`sleep` を呼ばない。
 * - 重ねて呼ばれた場合も、呼ばれた順に1つずつ処理する（前の呼び出しの完了を待つ）。レーンを使うときは、持たれている許可・予約の決着も待つ
 *   （`LaneNavigationPacer`。PERF-03 S4）。
 * - 待ちが失敗した（`sleep` が reject した）呼び出しは、読み込みとして記録しない。その失敗は、その呼び出しの reject になる。
 *
 * 不正な入力: `minIntervalMs` と `initial` の値が 0 以上の安全な整数でない（`lastNavigationStartedAtMs` は `null` も可）なら
 * `RangeError`、`now` と `sleep` が関数でない、`initial` がオブジェクトでないなら `TypeError` を投げる。
 * `now()` が 0 以上の安全な整数を返さない場合は、その呼び出しが `RangeError` で reject する（記録は変えない）。
 */
export function createNavigationPacer(options: NavigationPacerOptions): LaneNavigationPacer {
  if (!isRecord(options)) {
    throw new TypeError('NavigationPacer options must be an object');
  }
  const { now, sleep, initial } = options;
  // 最小の間隔。`raiseMinimumInterval` で上がることがある（下がらない）。
  let minIntervalMs = options.minIntervalMs;
  if (!isNonNegativeSafeInteger(minIntervalMs)) {
    throw new RangeError('NavigationPacer minimum interval must be a non-negative safe integer of milliseconds');
  }
  if (typeof now !== 'function' || typeof sleep !== 'function') {
    throw new TypeError('NavigationPacer requires a current time function and a sleep function');
  }
  let state: NavigationPacerSnapshot = Object.freeze({ ...validatedInitial(initial) });
  // 最後に main frame の文書の要求を送った時刻（DEF-100 fix）。まだなければ `null`。記録（`state`）には入れない。
  let lastRequestSentAtMs: number | null = null;
  // DEF-338: レーンごとの最後の読み込みの開始と、最後に送った時刻（種類のある読み込みが読む。記録のないレーンは、引き継いだ記録）と、種類のある読み込みも
  // Run 全体の決まりで待つか。
  const initialOrigins: NavigationOrigins = { startedAtMs: state.lastNavigationStartedAtMs, sentAtMs: null };
  const originsByLane = new Map<number, NavigationOrigins>();
  const laneOriginsOf = (lane: number): NavigationOrigins => originsByLane.get(lane) ?? initialOrigins;
  // P03: Run 全体の起点の開始の時刻（起点を残さない読み込み `SITE_FILE` は進めない。記録の `lastNavigationStartedAtMs` とは別）。
  let runStartedAtMs = state.lastNavigationStartedAtMs;
  const runOrigins = (): NavigationOrigins => ({ startedAtMs: runStartedAtMs, sentAtMs: lastRequestSentAtMs });
  // P03・P13: 起点を残さない読み込み（`SITE_FILE` は Run 全体とレーンの起点、`WITHIN_SCREEN` はレーンの起点だけを残さない）の許可を受けてから、そのレーンの
  // 次の呼び出しまでの間のレーンと、その種類（その間にそのレーンが送った時刻を、その起点に入れない）。
  const originFreeLoadByLane = new Map<number, OriginFreeLoadKind>();
  let runWideInterval = options.runWideInterval === true;
  // PERF-03 S4: 持たれている許可か予約（同時に 1 つ）。決着するまで、ほかのレーンの呼び出しは始めない。
  // fix round 2（N-1）: `source` は、許可の後にそのレーンで最初に送った Context の印（まだなければ `undefined`）。
  let holder: { readonly lane: number; readonly kind: 'PERMIT' | 'RESERVATION'; source?: object } | null = null;
  // PERF-04: 明示の結びを待つ許可を求めたレーン（`expectExplicitNavigationPermitBinding`。次の `beforeNavigation(lane)` の受け付けで使う）。
  const explicitBindingLanes = new Set<number>();
  // 処理中の呼び出しがあるか（呼び出しは 1 つずつ処理する）。
  let running = false;
  // `halt()` の間か。`haltCount` は、処理中の呼び出しが待つ間に `halt()` があったかを見分ける。
  let halted = false;
  let haltCount = 0;
  // R12-U1: `Retry-After` の待ちの終わりの時刻と、その待ちの始まり（まだなければ `null`）。待つ間の呼び出しの起こし手（`halt()` が待ちを打ち切る）。
  let holdUntilMs: number | null = null;
  let holdStartedAtMs = 0;
  const holdWakers = new Set<() => void>();
  // 番を待つ呼び出し（呼ばれた順）。
  const waiting: {
    readonly lane: number;
    readonly kind: 'PERMIT' | 'RESERVATION';
    /** PERF-04: 明示の結びを待つ許可か。 */
    readonly explicit: boolean;
    readonly step: () => Promise<number>;
    readonly resolve: (value: number) => void;
    readonly reject: (error: unknown) => void;
  }[] = [];

  const currentTimeMs = (): number => {
    const value = now();
    if (!isNonNegativeSafeInteger(value)) {
      throw new RangeError('NavigationPacer current time must be a non-negative safe integer of milliseconds');
    }
    return value;
  };

  /**
   * 今の記録での、待ちの目標の時刻（`createNavigationPacer` の説明の式）。起点がなければ（1回目）、`null`。
   * 時計が後ろに戻って、呼ばれた時刻が起点より前になっても、呼ばれた時刻（と送った時刻の遅い方）から `minIntervalMs` を超えて待たない。
   * DEF-338: 起点（`origins`）は、Run 全体かそのレーンのもの。
   */
  const targetStartAtMsOf = (calledAtMs: number, { startedAtMs, sentAtMs }: NavigationOrigins): number | null => {
    const origins = [startedAtMs, sentAtMs].filter((value): value is number => value !== null);
    if (origins.length === 0) {
      return null;
    }
    const capAtMs = Math.max(calledAtMs, sentAtMs ?? calledAtMs) + minIntervalMs;
    return Math.min(Math.max(...origins) + minIntervalMs, capAtMs);
  };

  /**
   * R12-U1: `Retry-After` の待ちの終わりまで待ち、待ち終えた時刻を返す（`fromMs` は今の時刻）。待つ間に延びたら待ち直す（`MAX_SLEEPS_PER_NAVIGATION` 回まで）。
   * `halt()` で打ち切る（呼ぶ側が `throwIfHaltedSince` で断る）。
   */
  const sleepUntilHoldEnds = async (fromMs: number): Promise<number> => {
    let nowMs = fromMs;
    for (let sleepCount = 0; sleepCount < MAX_SLEEPS_PER_NAVIGATION && !halted; sleepCount += 1) {
      const remainingMs = holdUntilMs === null ? 0 : holdUntilMs - nowMs;
      if (remainingMs <= 0) {
        break;
      }
      await new Promise<void>((resolve, reject) => {
        holdWakers.add(resolve);
        sleep(remainingMs).then(resolve, reject).finally(() => holdWakers.delete(resolve)).catch(() => undefined);
      });
      nowMs = currentTimeMs();
    }
    return nowMs;
  };

  /** 目標の時刻まで待ち、呼ばれた時刻と待ち終えた時刻を返す（すべての待ちが共有する。記録は変えない）。起点は待ち直しのたびに読む。 */
  const sleepUntilDue = async (originsOf: () => NavigationOrigins): Promise<{ readonly calledAtMs: number; readonly endedAtMs: number }> => {
    const calledAtMs = currentTimeMs();
    // R12-U1: `Retry-After` の待ちの中なら、先にその終わりまで待つ（間隔の待ちは、その後に今の記録で数える）。
    let endedAtMs = holdUntilMs !== null && calledAtMs < holdUntilMs ? await sleepUntilHoldEnds(calledAtMs) : calledAtMs;
    // 止めた後は、間隔を待たない（呼ぶ側が `throwIfHaltedSince` で断る）。
    if (minIntervalMs > 0 && !halted) {
      for (let sleepCount = 0; sleepCount < MAX_SLEEPS_PER_NAVIGATION; sleepCount += 1) {
        const targetStartAtMs = targetStartAtMsOf(calledAtMs, originsOf());
        if (targetStartAtMs === null || endedAtMs >= targetStartAtMs) {
          break;
        }
        // 待っている途中で時計が戻ると、残りが `minIntervalMs` より長くなる。1回の待ちは `minIntervalMs` 以下に切り詰める
        // （L2-fix-round-2）。時計が戻らなければ、残りは `minIntervalMs` 以下なので、切り詰めは働かない。
        await sleep(Math.min(targetStartAtMs - endedAtMs, minIntervalMs));
        endedAtMs = currentTimeMs();
      }
    }
    return { calledAtMs, endedAtMs };
  };

  /** 待つ間に `halt()` があったら、記録せずに reject する。 */
  const throwIfHaltedSince = (haltCountAtStart: number): void => {
    if (halted || haltCount !== haltCountAtStart) {
      throw new NavigationPacerHaltedError();
    }
  };

  /**
   * 読み込みの開始を記録する（Run 全体とレーン）。P03・P13: 起点を残さない読み込み（`originFree`）は、記録に数え、残さない起点を進めない
   * （`SITE_FILE` は Run 全体とレーン、`WITHIN_SCREEN` はレーンだけ）。
   */
  const recordStart = (lane: number, startedAtMs: number, waitedMs: number, originFree?: OriginFreeLoadKind): void => {
    state = Object.freeze({
      navigationCount: state.navigationCount + 1,
      totalWaitMs: state.totalWaitMs + waitedMs,
      lastNavigationStartedAtMs: startedAtMs,
    });
    if (originFree === undefined) originFreeLoadByLane.delete(lane);
    else originFreeLoadByLane.set(lane, originFree);
    if (originFree !== 'SITE_FILE') runStartedAtMs = startedAtMs;
    if (originFree === undefined) originsByLane.set(lane, { ...laneOriginsOf(lane), startedAtMs });
  };

  const pace = async (lane: number, load?: 'SITE_FILE'): Promise<number> => {
    const haltCountAtStart = haltCount;
    const { calledAtMs, endedAtMs: startedAtMs } = await sleepUntilDue(runOrigins);
    throwIfHaltedSince(haltCountAtStart);
    const waitedMs = Math.max(0, startedAtMs - calledAtMs);
    // 不調・減速の後（Run 全体の決まり）は、起点を残す（今の決まりのまま）。
    recordStart(lane, startedAtMs, waitedMs, load === 'SITE_FILE' && !runWideInterval ? 'SITE_FILE' : undefined);
    return waitedMs;
  };

  /** 待った時間だけを合計に足す（読み込みとして記録しない）。 */
  const addWait = (waitedMs: number): void => {
    state = Object.freeze({ ...state, totalWaitMs: state.totalWaitMs + waitedMs });
  };

  // DEF-236: 目標の時刻まで待つだけ（読み込みとして記録しない。待った時間だけを合計に足す）。
  const waitUntilDue = async (): Promise<number> => {
    const haltCountAtStart = haltCount;
    const { calledAtMs, endedAtMs } = await sleepUntilDue(runOrigins);
    throwIfHaltedSince(haltCountAtStart);
    const waitedMs = Math.max(0, endedAtMs - calledAtMs);
    addWait(waitedMs);
    return waitedMs;
  };

  /** DEF-338: 種類のある読み込みの、そのレーンの待ち（`WITHIN_SCREEN` は待たない）。許可の列に並ばず、許可・予約を持たない。 */
  const waitInLane = async (lane: number, load: LaneLoadKind): Promise<{ readonly endedAtMs: number; readonly waitedMs: number }> => {
    const haltCountAtStart = haltCount;
    // 同じレーンの前の許可・予約（種類を渡さない呼び出しのもの）は、そのレーンの次の呼び出しで決着する（(c)）。
    releasePermitOf(lane);
    const { calledAtMs, endedAtMs } = await sleepUntilDue(load === 'WITHIN_SCREEN' ? () => NO_ORIGINS : () => laneOriginsOf(lane));
    throwIfHaltedSince(haltCountAtStart);
    return { endedAtMs, waitedMs: Math.max(0, endedAtMs - calledAtMs) };
  };

  const paceInLane = async (lane: number, load: LaneLoadKind): Promise<number> => {
    const explicit = explicitBindingLanes.delete(lane);
    const { endedAtMs, waitedMs } = await waitInLane(lane, load);
    if (runWideInterval) {
      // 待つ間に不調が見つかった: Run 全体の決まりで待ち直す。
      addWait(waitedMs);
      return waitedMs + await enqueue(lane, 'PERMIT', () => pace(lane), explicit);
    }
    // P13: 画面の中の読み込みは、レーンの起点を残さない（次の画面の読み込みは、そのレーンの最後の次の画面の読み込みから数える）。
    recordStart(lane, endedAtMs, waitedMs, load === 'WITHIN_SCREEN' ? 'WITHIN_SCREEN' : undefined);
    return waitedMs;
  };

  const waitUntilDueInLane = async (lane: number, load: LaneLoadKind): Promise<number> => {
    const { waitedMs } = await waitInLane(lane, load);
    addWait(waitedMs);
    return waitedMs;
  };

  /**
   * 次の呼び出しを始める（処理中がなく、止めていないとき）。許可か予約が持たれていれば、そのレーンの呼び出しだけを始める（(c) の決着）。
   * 1 つのレーンだけなら、いつも先頭を始める（今の、呼ばれた順の鎖と同じ）。
   */
  const pump = (): void => {
    if (running || halted) return;
    const held = holder;
    const index = held === null ? 0 : waiting.findIndex((call) => call.lane === held.lane);
    const next = index < 0 ? undefined : waiting.splice(index, 1)[0];
    if (next === undefined) return;
    running = true;
    holder = null;
    next.step().then(
      (value) => {
        running = false;
        // PERF-04: 明示の結びを待つ許可は、どの Context にも結ばれていない印を置く（Guard の結びを受けず、結ぶまで決着しない）。
        holder = next.explicit ? { lane: next.lane, kind: next.kind, source: EXPLICIT_BINDING_PENDING } : { lane: next.lane, kind: next.kind };
        next.resolve(value);
        pump();
      },
      (error: unknown) => {
        running = false;
        next.reject(error);
        pump();
      },
    );
  };

  /** そのレーンの許可か予約を決着させる（持っていなければ何もしない）。 */
  const releasePermitOf = (lane: number): void => {
    if (holder?.lane === lane) {
      holder = null;
      pump();
    }
  };

  // PERF-04: 明示の結びの印は、そのレーンの次の許可の呼び出しで使う（断られても外す）。
  const enqueue = (
    lane: number,
    kind: 'PERMIT' | 'RESERVATION',
    step: () => Promise<number>,
    explicit: boolean = kind === 'PERMIT' && explicitBindingLanes.delete(lane),
  ): Promise<number> => {
    if (halted) {
      return Promise.reject(new NavigationPacerHaltedError());
    }
    return new Promise<number>((resolve, reject) => {
      waiting.push({ lane, kind, explicit, step, resolve, reject });
      pump();
    });
  };

  return Object.freeze<LaneNavigationPacer>({
    beforeNavigation(lane: number = DEFAULT_LANE, load?: NavigationLoadKind): Promise<number> {
      if (load === 'SITE_FILE') return enqueue(lane, 'PERMIT', () => pace(lane, load));
      originFreeLoadByLane.delete(lane);
      return load === undefined || runWideInterval ? enqueue(lane, 'PERMIT', () => pace(lane)) : paceInLane(lane, load);
    },
    waitUntilNextNavigationDue(lane: number = DEFAULT_LANE, load?: NavigationLoadKind): Promise<number> {
      if (load !== 'SITE_FILE') originFreeLoadByLane.delete(lane);
      return load === undefined || load === 'SITE_FILE' || runWideInterval ? enqueue(lane, 'RESERVATION', waitUntilDue) : waitUntilDueInLane(lane, load);
    },
    releaseNavigationPermit(lane: number): void {
      releasePermitOf(lane);
    },
    useRunWideInterval(): void {
      runWideInterval = true;
    },
    usesRunWideInterval(): boolean {
      return runWideInterval;
    },
    holdForRetryAfter(retryAfter: string | null): void {
      if (retryAfter === null) {
        return;
      }
      const nowMs = currentTimeMs();
      const delayMs = retryAfterDelayMsOf(retryAfter, nowMs);
      if (delayMs === null || delayMs <= 0) {
        return;
      }
      // 待ちの中でなければ、新しい待ちを始める。待ちの中なら、その始まりからの上限までだけ延ばす（縮めない）。
      if (holdUntilMs === null || nowMs >= holdUntilMs) {
        holdStartedAtMs = nowMs;
      }
      holdUntilMs = Math.max(holdUntilMs ?? nowMs, Math.min(nowMs + delayMs, holdStartedAtMs + RETRY_AFTER_MAX_HOLD_MS));
    },
    halt(): void {
      halted = true;
      haltCount += 1;
      holder = null;
      for (const wake of holdWakers) {
        wake();
      }
      for (const call of waiting.splice(0)) {
        call.reject(new NavigationPacerHaltedError());
      }
    },
    resume(): void {
      halted = false;
      pump();
    },
    snapshot(): NavigationPacerSnapshot {
      return state;
    },
    raiseMinimumInterval(raisedMinIntervalMs: number): void {
      if (!isNonNegativeSafeInteger(raisedMinIntervalMs)) {
        throw new RangeError('NavigationPacer raised minimum interval must be a non-negative safe integer of milliseconds');
      }
      if (raisedMinIntervalMs > minIntervalMs) {
        minIntervalMs = raisedMinIntervalMs;
        runWideInterval = true;
      }
    },
    // PERF-03 fix round 1（C-1a）: 送信（リダイレクトの各歩を含む）では許可を決着させない（間隔の起点だけを進める。DEF-338: Run 全体とレーンの起点）。
    recordDocumentRequestSent(lane: number = DEFAULT_LANE): void {
      const sentAtMs = currentTimeMs();
      // P03・P13: 起点を残さない読み込みの送信は、残さない起点に入れない（`SITE_FILE` は Run 全体とレーン、`WITHIN_SCREEN` はレーンだけ）。
      const originFree = originFreeLoadByLane.get(lane);
      if (originFree === 'SITE_FILE') return;
      lastRequestSentAtMs = lastRequestSentAtMs === null ? sentAtMs : Math.max(lastRequestSentAtMs, sentAtMs);
      if (originFree === 'WITHIN_SCREEN') return;
      const origins = laneOriginsOf(lane);
      originsByLane.set(lane, { ...origins, sentAtMs: Math.max(origins.sentAtMs ?? sentAtMs, sentAtMs) });
    },
    // (a) の決着: main frame の読み込みの確定。許可だけ（予約は、待つ間の画面の自分の読み込みでは決着しない）。
    // fix round 2（N-1）: 結んだ Context（結ぶ前は印なし）の確定の知らせだけで決着する。
    settleNavigationPermit(lane: number, source?: object): void {
      if (holder?.lane === lane && holder.kind === 'PERMIT' && holder.source === source) {
        holder = null;
        pump();
      }
    },
    bindNavigationPermit(lane: number, source: object): void {
      if (holder?.lane === lane && holder.kind === 'PERMIT' && holder.source === undefined) {
        holder.source = source;
      }
    },
    expectExplicitNavigationPermitBinding(lane: number): void {
      explicitBindingLanes.add(lane);
    },
    bindNavigationPermitExplicitly(lane: number, source: object): void {
      if (holder?.lane === lane && holder.kind === 'PERMIT') {
        holder.source = source;
      }
    },
  });
}

/** 包んだ pacer の `beforeNavigation` を、渡されたレーンと種類のまま呼ぶ（渡さなければ、今どおり引数なし）。 */
export const beforeNavigationOf = (pacer: NavigationPacer, lane: number | undefined, load: NavigationLoadKind | undefined): Promise<number> => {
  if (load !== undefined) return pacer.beforeNavigation(lane, load);
  return lane === undefined ? pacer.beforeNavigation() : pacer.beforeNavigation(lane);
};

/** 包んだ pacer の `waitUntilNextNavigationDue` を、渡されたレーンと種類のまま呼ぶ（渡さなければ、今どおり引数なし）。 */
const waitUntilNextNavigationDueOf = (pacer: NavigationPacer, lane: number | undefined, load: NavigationLoadKind | undefined): Promise<number> => {
  if (load !== undefined) return pacer.waitUntilNextNavigationDue(lane, load);
  return lane === undefined ? pacer.waitUntilNextNavigationDue() : pacer.waitUntilNextNavigationDue(lane);
};

/** PERF-04: 明示の結びを待つ許可の印（どの Context の印とも一致しない）。 */
const EXPLICIT_BINDING_PENDING: object = Object.freeze({});

/**
 * 1 回の読み込みの前に、間隔とは別に待つ時間の上限（ms。DEF-141）。承認したサービスの Origin への要求の 1 分あたりの上限の窓
 * （`LOAD_PEAK_WINDOW_MS`）と同じ。待つ時間の口がこれを超える値を返したら、誤りとして読み込みを始めない（待ちが止まらなくなることはない）。
 */
export const MAX_ADDITIONAL_NAVIGATION_WAIT_MS = LOAD_PEAK_WINDOW_MS;

/** DEF-141: 次の読み込みの前に、間隔とは別に待つ時間の口（`ServiceRequestBudget.waitBeforeNextLoadMs`）。 */
export interface NavigationWaitSource {
  /** 次の読み込みを始める前に待つ時間（ms。0 以上 `MAX_ADDITIONAL_NAVIGATION_WAIT_MS` 以下の整数。待たなくてよければ 0）。 */
  waitBeforeNextLoadMs(): number;
}

/** `withAdditionalNavigationWait` の入力。 */
export interface AdditionalNavigationWaitOptions {
  readonly source: NavigationWaitSource;
  /** `ms` ミリ秒待つ関数（間隔の部品と同じ。本番では `src/core/deadline.ts` の `wait`）。 */
  readonly sleep: (ms: number) => Promise<void>;
  /** 待つと決めたときに、待つ前に呼ぶ（記録と進みの知らせ。待つ時間を渡す）。 */
  readonly onWait: (waitMs: number) => void;
}

/**
 * 読み込みの間隔の部品に、次の読み込みの前の別の待ちを重ねる（DEF-141。設計書 `2026-10-20-beaksight-service-request-pacing-design.md` 2.2、2.4。
 * Run Coordinator・発見・READ の確かめが共用する唯一の部品。承認したサービスの Origin への要求の 1 分あたりの上限で待つ）。
 * - `beforeNavigation()`: 口（`source.waitBeforeNextLoadMs()`）が返す時間が 0 より大きければ、`onWait` を呼んでから、その時間だけ `sleep` で待つ。
 *   その後、包んだ部品の `beforeNavigation()` に進む（包んだ部品は、待った後の時刻から間隔を数えるので、待ちは重なる。長い方を待つ）。待った時間の
 *   合計（口の待ちと、包んだ部品の待ち）を返す（呼び出し側は、今どおり期限から除く）。
 * - 口が 0 以上 `MAX_ADDITIONAL_NAVIGATION_WAIT_MS` 以下の整数を返さなければ、その呼び出しが `RangeError` で reject する（読み込みとして記録しない）。
 * - 重ねて呼ばれた場合も、呼ばれた順に 1 つずつ処理する（前の呼び出しの完了を待つ鎖にする）。
 * - 記録（`snapshot`）、間隔の上げ方（`raiseMinimumInterval`）、送った時刻の記録（`recordDocumentRequestSent`）は、包んだ部品のまま（保存の形を変えない。
 *   口の待ちは、包んだ部品の待ちの記録に入らない。回数と時間は、呼ぶ側が `onWait` で記録する）。
 */
export function withAdditionalNavigationWait(pacer: LaneNavigationPacer, options: AdditionalNavigationWaitOptions): LaneNavigationPacer;
export function withAdditionalNavigationWait(pacer: NavigationPacer, options: AdditionalNavigationWaitOptions): NavigationPacer;
/**
 * PERF-03 S4: 鎖はレーンごと（ほかのレーンの許可の決着を待つのは包んだ部品。1 本の鎖にすると、予約を持つレーンの呼び出しが、その決着を待つほかのレーンの
 * 後ろに並んで進まなくなる）。レーンを渡さない呼び出しはレーン 0 の鎖（今と同じ）。レーンの口（`releaseNavigationPermit`・`halt`・`resume`）は、包んだ部品が
 * 持つときだけ渡す。
 */
export function withAdditionalNavigationWait(pacer: NavigationPacer, options: AdditionalNavigationWaitOptions): NavigationPacer {
  const { source, sleep, onWait } = options;
  const previousByLane = new Map<number, Promise<unknown>>();
  // レーンは渡されたまま包んだ部品へ渡す（渡さない呼び出しは、今どおり引数なし）。
  const pace = async (lane: number | undefined, load: NavigationLoadKind | undefined): Promise<number> => {
    const waitMs = source.waitBeforeNextLoadMs();
    if (!isNonNegativeSafeInteger(waitMs) || waitMs > MAX_ADDITIONAL_NAVIGATION_WAIT_MS) {
      throw new RangeError('the additional wait before a navigation must be an integer of milliseconds within one minute');
    }
    if (waitMs > 0) {
      onWait(waitMs);
      await sleep(waitMs);
    }
    return waitMs + await beforeNavigationOf(pacer, lane, load);
  };
  // DEF-236: 見せたままの待ちは、包んだ部品の間隔だけ（口の待ちは、今どおり次の `beforeNavigation()` で待つ）。
  return wrapNavigationPacer(pacer, {
    beforeNavigation(lane?: number, load?: NavigationLoadKind): Promise<number> {
      const key = lane ?? DEFAULT_LANE;
      const current = (previousByLane.get(key) ?? Promise.resolve()).then(() => pace(lane, load));
      previousByLane.set(key, current.catch(() => undefined));
      return current;
    },
  });
}

/** PERF-AUTH T6: 飛んでいるサイトの token の更新が 0 になる事象の口（`TokenRefreshGate`）。 */
export interface TokenRefreshIdleSource {
  /** 飛んでいる更新が 0 になったら解決する（今 0 ならすぐ）。reject しない。 */
  whenIdle(): Promise<void>;
}

/**
 * PERF-AUTH T6（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 3 章。`withAdditionalNavigationWait` と同じ形）: 許可（包んだ部品の
 * `beforeNavigation`）を受けた後、BeakSight 自身の文書の要求を送る前に、飛んでいるサイトの token の更新が 0 になる事象（`gate.whenIdle()`）を待つ。
 * - 待つ間に `halt()` があれば `NavigationPacerHaltedError` で reject する（`halt` はこの包みを通して呼ぶ。包んだ部品の許可は、その `halt` で外れる）。
 * - 待ちの長さは足さない（上限は今の L0 の見張り。届かなければ今のサイトの不調の道）。返す待った時間は包んだ部品の値のまま。
 * - ほかの口（予約・記録・レーンの口）は包んだ部品のまま（`wrapNavigationPacer`）。
 */
export function withTokenRefreshGate(pacer: LaneNavigationPacer, gate: TokenRefreshIdleSource): LaneNavigationPacer {
  let haltCount = 0;
  let halted = false;
  const haltWaiters = new Set<() => void>();
  const permit = async (lane: number | undefined, load: NavigationLoadKind | undefined): Promise<number> => {
    const waited = await beforeNavigationOf(pacer, lane, load);
    const haltCountAtPermit = haltCount;
    let wake: (() => void) | undefined;
    const haltSignal = new Promise<void>((resolve) => {
      wake = resolve;
      haltWaiters.add(resolve);
    });
    try {
      if (!halted) await Promise.race([gate.whenIdle(), haltSignal]);
    } finally {
      if (wake !== undefined) haltWaiters.delete(wake);
    }
    if (halted || haltCount !== haltCountAtPermit) {
      throw new NavigationPacerHaltedError();
    }
    return waited;
  };
  return wrapNavigationPacer(pacer, {
    beforeNavigation: (lane?: number, load?: NavigationLoadKind): Promise<number> => permit(lane, load),
    halt: (): void => {
      halted = true;
      haltCount += 1;
      pacer.halt();
      const waiters = [...haltWaiters];
      haltWaiters.clear();
      for (const wakeWaiter of waiters) wakeWaiter();
    },
    resume: (): void => {
      halted = false;
      pacer.resume();
    },
  });
}

/** レーンの口を持つ pacer か。 */
export const isLaneNavigationPacer = (pacer: NavigationPacer): pacer is LaneNavigationPacer => {
  const candidate = pacer as Partial<LaneNavigationPacer>;
  return typeof candidate.releaseNavigationPermit === 'function' && typeof candidate.settleNavigationPermit === 'function'
    && typeof candidate.bindNavigationPermit === 'function'
    && typeof candidate.expectExplicitNavigationPermitBinding === 'function' && typeof candidate.bindNavigationPermitExplicitly === 'function'
    && typeof candidate.halt === 'function' && typeof candidate.resume === 'function'
    && typeof candidate.useRunWideInterval === 'function' && typeof candidate.usesRunWideInterval === 'function';
};

/**
 * DEF-340（設計書 2 章の 4・5 章）: 読み込みの応答がサイトの不調（429・503 など・時間切れ・接続の失敗）だった。この後は、種類のある読み込みも Run 全体の決まりで待つ
 * （レーンの口を持たない pacer は、もともと種類を見ないので何もしない）。
 */
export const noteSiteUnavailable = (pacer: NavigationPacer): void => {
  if (isLaneNavigationPacer(pacer)) {
    pacer.useRunWideInterval();
  }
};

/**
 * R12-U1: サイト（許可した Origin）の要求が 429 を受けた（BeakSight が自分で読み込む画面も、サイトの JS が送る背景の通信も。見張りは
 * `BrowserContextFactory` の 1 か所）。この後は、種類のある読み込みも Run 全体の決まりで待ち（`noteSiteUnavailable` と同じ）、`Retry-After`（ヘッダの値。
 * なければ `null`）が読めればその長さを待つ（`holdForRetryAfter`）。渡されるのは factory が持つ部分の型なので、口を持つかを見て呼ぶ（持たなければ何もしない）。
 */
export const noteSiteRateLimited = (pacer: object, retryAfter: string | null): void => {
  const candidate = pacer as Partial<Pick<LaneNavigationPacer, 'useRunWideInterval' | 'holdForRetryAfter'>>;
  if (typeof candidate.useRunWideInterval === 'function') {
    candidate.useRunWideInterval();
  }
  if (typeof candidate.holdForRetryAfter === 'function') {
    candidate.holdForRetryAfter(retryAfter);
  }
};

/** 1 つの Context の Guard に渡す、許可の結びと決着の口（`navigationPermitHooksOf`）。 */
export interface NavigationPermitHooks {
  /** Guard の `onMainFrameRequestContinued`（この Context が main frame の文書の要求を送った）。 */
  readonly bind: () => void;
  /** Guard の `onMainFrameLoadSettled`（この Context の main frame の読み込みが確定した）。 */
  readonly settle: () => void;
}

/**
 * PERF-03 fix round 1（C-1a）・fix round 2（N-1）: 1 つの Context の Guard に渡す口。`pacer` がレーンの口（`bindNavigationPermit`・`settleNavigationPermit`）を
 * 持てば、`lane`（`undefined` はレーン 0）の許可を、この Context の印 `source` で結び・決着させる口を、持たなければ `undefined` を返す。Context ごとに 1 回呼ぶ。
 * PERF-04: 印は Context そのもの（許可を受ける側が、読む Context を明示して結ぶ `LaneBoundNavigationPacer.bindNavigationPermit` と同じ印）。
 */
export function navigationPermitHooksOf(
  pacer: Pick<NavigationPacer, 'recordDocumentRequestSent'>,
  lane: number | undefined,
  source: object,
): NavigationPermitHooks | undefined {
  const candidate = pacer as Partial<Pick<LaneNavigationPacer, 'bindNavigationPermit' | 'settleNavigationPermit'>>;
  const { bindNavigationPermit: bind, settleNavigationPermit: settle } = candidate;
  if (typeof bind !== 'function' || typeof settle !== 'function') {
    return undefined;
  }
  const laneOf = lane ?? DEFAULT_LANE;
  return Object.freeze({
    bind: (): void => bind.call(pacer, laneOf, source),
    settle: (): void => settle.call(pacer, laneOf, source),
  });
}

/**
 * PERF-03 S6: pacer を包む部品（`withAdditionalNavigationWait`・`intervalTrackingNavigationPacer`・`runScopedNavigationPacer`）の共通の形。`overrides` に
 * 挙げた口のほかは、包んだ部品へそのまま渡す（レーンは渡されたまま。渡さない呼び出しは、今どおり引数なし）。レーンの口（`releaseNavigationPermit`・
 * `halt`・`resume`）は、包んだ部品が持つときだけ渡す（包みでレーンの決着が消えないため）。
 */
export function wrapNavigationPacer(pacer: LaneNavigationPacer, overrides: Partial<LaneNavigationPacer>): LaneNavigationPacer;
export function wrapNavigationPacer(pacer: NavigationPacer, overrides: Partial<NavigationPacer>): NavigationPacer;
export function wrapNavigationPacer(pacer: NavigationPacer, overrides: Partial<LaneNavigationPacer>): NavigationPacer {
  const base: NavigationPacer = {
    beforeNavigation: (lane?: number, load?: NavigationLoadKind): Promise<number> => beforeNavigationOf(pacer, lane, load),
    waitUntilNextNavigationDue: (lane?: number, load?: NavigationLoadKind): Promise<number> => waitUntilNextNavigationDueOf(pacer, lane, load),
    snapshot: (): NavigationPacerSnapshot => pacer.snapshot(),
    raiseMinimumInterval: (minIntervalMs: number): void => pacer.raiseMinimumInterval(minIntervalMs),
    recordDocumentRequestSent: (lane?: number): void => (
      lane === undefined ? pacer.recordDocumentRequestSent() : pacer.recordDocumentRequestSent(lane)
    ),
    ...overrides,
  };
  if (!isLaneNavigationPacer(pacer)) {
    return Object.freeze(base);
  }
  return Object.freeze<LaneNavigationPacer>({
    ...base,
    releaseNavigationPermit: (lane: number): void => pacer.releaseNavigationPermit(lane),
    settleNavigationPermit: (lane: number, source?: object): void => pacer.settleNavigationPermit(lane, source),
    bindNavigationPermit: (lane: number, source: object): void => pacer.bindNavigationPermit(lane, source),
    expectExplicitNavigationPermitBinding: (lane: number): void => pacer.expectExplicitNavigationPermitBinding(lane),
    bindNavigationPermitExplicitly: (lane: number, source: object): void => pacer.bindNavigationPermitExplicitly(lane, source),
    halt: (): void => pacer.halt(),
    resume: (): void => pacer.resume(),
    useRunWideInterval: (): void => pacer.useRunWideInterval(),
    usesRunWideInterval: (): boolean => pacer.usesRunWideInterval(),
    holdForRetryAfter: (retryAfter: string | null): void => pacer.holdForRetryAfter(retryAfter),
    // PERF-AUTH T6: レーンの口の上書き（`withTokenRefreshGate` の `halt`・`resume`）。
    ...overrides,
  });
}

/**
 * PERF-03 S6: 1 つのレーンに結んだ pacer の口（Page Auditor が使う）。`lane()` が `undefined` なら、今の呼び出し（レーンを渡さない）。
 * - `releaseNavigationPermit()`: そのレーン（`undefined` はレーン 0）の許可・予約を決着させる。レーンの口を持たない pacer では何もしない。
 * - PERF-04: `beforeNavigation()` の許可は、`bindNavigationPermit(source)`（これから読む Context の印）で明示して結ぶ（Guard の結びを受けない）。結ぶまで、
 *   確定の知らせでは決着しない（送らずに終えた読み込みは今どおり `releaseNavigationPermit()`）。
 */
export interface LaneBoundNavigationPacer {
  readonly beforeNavigation: () => Promise<number>;
  readonly waitUntilNextNavigationDue: () => Promise<number>;
  readonly releaseNavigationPermit: () => void;
  readonly bindNavigationPermit: (source: object) => void;
}

/**
 * PERF-03 S6: `pacer` を、呼ぶたびに `lane()` で読むレーンに結ぶ（`LaneBoundNavigationPacer`）。DEF-338: 読み込みの種類（`load`）にも結ぶ（省略は種類なし。許可の
 * 結びと決着は、どの種類で結んだ口からでも同じ）。
 */
export function navigationPacerForLane(pacer: NavigationPacer, lane: () => number | undefined, load?: NavigationLoadKind): LaneBoundNavigationPacer {
  return Object.freeze({
    beforeNavigation: (): Promise<number> => {
      const current = lane();
      // PERF-04: 許可は呼ぶ側が明示して結ぶ（レーンの口を持つ pacer だけ）。
      if (isLaneNavigationPacer(pacer)) {
        pacer.expectExplicitNavigationPermitBinding(current ?? DEFAULT_LANE);
      }
      return beforeNavigationOf(pacer, current, load);
    },
    bindNavigationPermit: (source: object): void => {
      if (isLaneNavigationPacer(pacer)) {
        pacer.bindNavigationPermitExplicitly(lane() ?? DEFAULT_LANE, source);
      }
    },
    waitUntilNextNavigationDue: (): Promise<number> => waitUntilNextNavigationDueOf(pacer, lane(), load),
    releaseNavigationPermit: (): void => {
      if (isLaneNavigationPacer(pacer)) {
        pacer.releaseNavigationPermit(lane() ?? DEFAULT_LANE);
      }
    },
  });
}

/**
 * DEF-340（設計書 5 章。操作さがし・見るだけの確かめ・書き込みの段が共用する、読み込みの種類の唯一の決め方）: 作業のレーンと画面の印から、その作業の読み込みの口を作る
 * 部品。レーンが最後に読み込んだ画面の印と同じなら `WITHIN_SCREEN`、違えば（最初も）`NEXT_SCREEN`（許可を受けた読み込みだけを数える）。見せたままの待ち
 * （`waitUntilNextNavigationDue`）は、次の画面の前だけ呼ぶ（`NEXT_SCREEN`）。レーン `undefined` は、レーンを渡さない呼び出し（P=1）。
 */
export function createScreenNavigationPacers(pacer: NavigationPacer): (lane: number | undefined, screen: unknown) => LaneBoundNavigationPacer {
  const lastScreenByLane = new Map<number, unknown>();
  return (lane, screen) => {
    const key = lane ?? DEFAULT_LANE;
    const next = navigationPacerForLane(pacer, () => lane, 'NEXT_SCREEN');
    const within = navigationPacerForLane(pacer, () => lane, 'WITHIN_SCREEN');
    return Object.freeze({
      ...next,
      beforeNavigation: async (): Promise<number> => {
        const sameScreen = lastScreenByLane.has(key) && lastScreenByLane.get(key) === screen;
        const waitedMs = await (sameScreen ? within : next).beforeNavigation();
        lastScreenByLane.set(key, screen);
        return waitedMs;
      },
    });
  };
}

/** 引き継ぐ記録を確かめる。省略した場合は、0 から始める記録を返す。 */
function validatedInitial(initial: NavigationPacerSnapshot | undefined): NavigationPacerSnapshot {
  if (initial === undefined) {
    return { navigationCount: 0, totalWaitMs: 0, lastNavigationStartedAtMs: null };
  }
  if (!isRecord(initial)) {
    throw new TypeError('NavigationPacer initial record must be an object');
  }
  const { navigationCount, totalWaitMs, lastNavigationStartedAtMs } = initial;
  if (
    !isNonNegativeSafeInteger(navigationCount)
    || !isNonNegativeSafeInteger(totalWaitMs)
    || (lastNavigationStartedAtMs !== null && !isNonNegativeSafeInteger(lastNavigationStartedAtMs))
  ) {
    throw new RangeError('NavigationPacer initial record values must be non-negative safe integers (the last start may be null)');
  }
  return { navigationCount, totalWaitMs, lastNavigationStartedAtMs };
}
