// DBG-1（設計書 `2026-11-20-beaksight-discovery-skip-and-debug-timing-design.md` 2.2）: デバッグ・測りのための記録（時間の内訳など）の共通部品。測りの記録は、
// この部品だけを通して書く。
// - 入切（2026-11-21 のユーザーの判断で、環境変数から設定ファイルに替えた）: 既定は切。入れるのは、Git の管理の外の設定ファイル `local/debug-settings.json` の
//   `{ "debugTiming": true }` だけ。ファイルを読むのは `debugTimingSwitchOf` の 1 か所で、呼ぶのは起動の入口（CLI の `src/cli/index.ts` とワーカーの
//   `src/worker/audit-worker-process.ts`）が作る口だけ。口は依存の注入で下へ渡し、Run（段）の始めに 1 回呼ぶ（`tests/architecture/debug-timing-switch.test.ts`）。
//   利用者の画面に入切の口は作らない。
// - 切: ファイルの読み書きをしない。時刻の取得も記録の組み立てもしない（`measure` は処理をそのまま待つだけ、`record` は組み立ての関数を呼ばない）。
// - 入: Run のフォルダの 1 つのファイル（`debug-timing.jsonl`）へ、メモリにためた行をまとめて足す（行ごとに開かない。呼ぶ側が段の終わりと Run の終わりに
//   `flush` する。SLIM: 操作さがしは画面 1 枚ごとの保存（`persist`）の先頭、監査の段は 1 ページごとの輪の先頭でも `flush` する）。書けなくても Run を止めない。ChatGPT 用のバンドルと報告には入れない（バンドルは決まったファイルだけを入れる）。
// - 記録に URL・入力した値・秘密を書かない: 画面の印は `pageId`・`stateId`（ID と digest の形の文字だけ。`?`・`=`・`/` などを含む値は捨てる）、区分の名前
//   （`part`。コードの定数）、数（`ms`・`counts`・`phases`）と、DEF-389 の `labels`（コードの定数の語と digest の文字）だけ。
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { monitorEventLoopDelay, type ELDHistogram } from 'node:perf_hooks';

/** 測りの記録のファイルの名前（Run のフォルダの直下）。 */
export const DEBUG_TIMING_FILE_NAME = 'debug-timing.jsonl';

/** 測りの点の閉じた一覧。 */
export const DEBUG_TIMING_POINTS = Object.freeze([
  /** 監査の段の 1 画面の段（`part` は段の名前。読み込み・落ち着き・axe・撮影・開いた状態の確かめなど）。 */
  'AUDIT_STAGE',
  /** 監査の段の 1 つのビューポート（Desktop・Mobile。`stateId` でビューポートが分かる）。 */
  'AUDIT_VIEWPORT',
  /** 監査の段の幅の走査の 1 つの幅（`counts.width`）。DEF-398 の追加: `phases` は段ごとの ms（`STRESS_WIDTH_PHASES`。和が、その行の `ms`）。 */
  'AUDIT_STRESS_WIDTH',
  /** 読み込みの間隔の待ち（段の間の待ち）。 */
  'PACING_WAIT',
  /** 操作さがしの 1 画面の区分（`part` は DTIME の区分。準備の確かめ・見届けの窓・落ち着きなど）。 */
  'DISCOVERY_PART',
  /** 操作さがしの 1 押下（入れて押す 1 回）。 */
  'PRESS',
  /** 操作さがしの状態の作り直し（押下の並びの押し直しの 1 手）。 */
  'STATE_REBUILD',
  /** 操作さがしの候補の読み直し。 */
  'REREAD',
  /** 操作さがしの 1 画面の時間の内訳（DTIME の `timeBreakdown`。`counts` に入れる）。 */
  'DISCOVERY_PAGE',
  /**
   * QUIET-4: 1 画面の見張りが画面を終えた（`part` は `<終わりの理由>:<最後のページの印の種類か NONE>`。`counts` は最後の中身の進みとページの印からの ms）。
   */
  'DISCOVERY_STAGE_END',
  /** QUIET-4: 見張りが画面を終えたときに待っていた 1 手（`part` は `<操作>:<役割>`。`counts` は locator の数と待った ms）。 */
  'DISCOVERY_PENDING_STEP',
  /**
   * PREADY（設計書 `2026-11-25-beaksight-discovery-press-readiness-design.md` 2.3）: 押す前の準備の確かめの 1 回（`part` は `<結果>:<役割>:<道>:<hit>`。
   * `counts` は確かめの ms と、同じ文書の同じ対象の何回目の確かめか）。
   */
  'DISCOVERY_READINESS',
  /**
   * SLIM（設計書 `2026-11-25-beaksight-discovery-input-check-slim-design.md` 2.3）: 押した後の見届けの窓の 1 回（押下 1 回と、打つだけの欄 1 つごと）。`part` は
   * `<最初の反応>:<道>:<組>`。`counts` は最初の反応までの ms・反応ごとの ms・最短の待ち・窓の ms・兄弟の数。
   */
  'DISCOVERY_PRESS_REACTION',
  /** SLIM（設計書 2.3）: 入力の確かめの 1 回（`part` は `TYPE`・`SURVEY`・`CHOOSE`。`counts` は欄・確かめた欄・省いた欄・入れた・選んだ数など）。 */
  'DISCOVERY_INPUT_CHECK',
  /**
   * PERF-03（設計書 `2026-11-25-beaksight-perf-02-03-parallel-page-audit-design.md` 7 章）: 点検の段のページの作業の 1 つ（`pageId`・`lane`。`counts` は
   * `pass`（作業の何回目の試行か）と `commitWaitMs`（実行を終えてから確定を待った ms））。
   * Q14（監査 C-04）: `counts` に、その作業の実行の間の event loop の遅れ（`watchEventLoopDelay`）も入れる。`loopDelaySamples` はサンプルの数で、1 件以上の
   * ときだけ `loopDelayP50Ms`・`loopDelayP99Ms`・`loopDelayMaxMs`（ms）がある。レーンが並ぶと event loop は 1 つなので、同じ遅れが並んだ作業の行に重なって出る。
   */
  'PAGE_WORK',
  /** Q14（監査 C-04）: 点検の段のページの作業の確定の 1 回（`pageId`・`lane`。`counts.pass` は作業の何回目の試行か。`ms` は確定の全体）。 */
  'PAGE_COMMIT',
  /**
   * Q14（監査 C-04）: 再開のための保存（checkpoint）の 1 回（`part` は `STATE`（状態の保存）か `PAGE`（ページの保存。`pageId`・`lane` を付ける））。`ms` は
   * 保存する値を作るところから書き終わり（失敗を含む）まで。
   */
  'CHECKPOINT_SAVE',
  /**
   * PERF-09 G5（設計書 `2026-11-26-beaksight-perf-09-lane-governor-design.md` 4 章）: 段の実行の枠が変わった（`part` は理由の閉じた一覧 `RUN_LANE_CHANGE_REASONS`、
   * `counts.capacity` は新しい枠）。
   */
  'LANE_CAP',
  /**
   * DEF-331（設計書 `2026-11-30-beaksight-def-331-nested-press-once-per-page-design.md` 2.1）: 点検の段の 1 つのビューポートで、主の画面の確かめの繰り返しなので、開いた
   * 状態の中で確かめなかった候補の数（`counts.candidates`）。
   */
  'AUDIT_NESTED_LEFT_OUT',
  /**
   * DEF-389: 点検の段の 1 件の押下（読み込んで確かめた候補。終わるたびに追記する）。`labels` は `viewport`・`candidate`（候補の ID の digest の先頭）・`last`（押した
   * 並びの最後の候補の digest の先頭）・`why`（なぜ押したか）・`main`（主の画面の確かめの繰り返しと言えなかった条件）・`result`・`opened`（開いた状態の扱い）。
   * `counts` は `trail`（並びの長さ）と、同じ ID の候補が複数なら `position`・`count`。DEF-393: `phases` は段ごとの ms（`AUDIT_PRESS_PHASES`。和が、その行の `ms`）。
   * DEF-398: `pageKey` は、同じページで決まった確かめの鍵の部品の digest と、同じ識別の決まった確かめとの違い（`PageDecidedPresses.explain`）。
   */
  'AUDIT_PRESS',
  /** DEF-389: 読み込んで押さなかった候補の数（`counts` は理由ごと。`labels.last` は、その状態の押した並びの最後の候補）。 */
  'AUDIT_PRESS_LEFT_OUT',
  /**
   * Q45（DEF-427）: 点検の Run の終わりの処理の 1 段（`part` は `RUN_FINISH_STAGES` の名前。`ms` は段の始めから終わりまで、`atMs` は段の終わり。
   * `STOP_REQUESTED` だけは止める印が付いた時刻で、`ms` を持たない）。`counts.pages` は、その段が扱ったページの数（あるときだけ）。
   */
  'RUN_FINISH',
] as const);
export type DebugTimingPoint = (typeof DEBUG_TIMING_POINTS)[number];

/**
 * Q45（DEF-427）: 点検の Run の終わりの処理の段（`RUN_FINISH` の `part`。起きる順）。
 * - `STOP_REQUESTED`: 止める印が付いた（時刻だけ）。`PAGE_WORKS`: ページの作業の並びが終わった（途中のページの終わりと確定を待つ）。
 * - `TAB_STAGE_CLOSE`: 段の持ち主を閉じる。`CRAWL_END_CONTENT`: 巡回の終わりの保存の中身を作る。`BROWSER_CLOSE`: Browser を閉じる。`FINALIZE`: 集計（確定した Run）。
 * - `WRITE_RUN`: page.json・run.json・audit.json を書く。`VIEW_MODEL`: 表示用モデル。
 * - `BUNDLE_PREPARE`: バンドルの部の割り当てと manifest（参照のファイルの大きさと sha256）。`REPORT_HTML`: report.html を描いて書く。`BUNDLE_PARTS`: バンドルの部を作って書く。
 * - `CHECKPOINT_FINISH`: 最後の状態の保存。`CHECKPOINT_CLEANUP`: 使わない保存の片付け。
 */
export const RUN_FINISH_STAGES = Object.freeze([
  'STOP_REQUESTED', 'PAGE_WORKS', 'TAB_STAGE_CLOSE', 'CRAWL_END_CONTENT', 'BROWSER_CLOSE', 'FINALIZE',
  'WRITE_RUN', 'VIEW_MODEL', 'BUNDLE_PREPARE', 'REPORT_HTML', 'BUNDLE_PARTS', 'CHECKPOINT_FINISH', 'CHECKPOINT_CLEANUP',
] as const);
export type RunFinishStage = (typeof RUN_FINISH_STAGES)[number];

/** DEF-393: 点検の段の 1 件の押下の段（`REPLAY_` は押し直しの並び（押下の分の和）、`OPENED_` は開いた状態の監査、`OTHER` はどの段でもない残り）。 */
export const AUDIT_PRESS_PHASES = Object.freeze([
  'OTHER',
  /**
   * 隔離した Context の作成・読み込み（DEF-398 の追加: `LOAD` は main frame の文書の応答（転送の応答は除く）まで、`LOAD_EVENT` はそこから load の事象まで、`RENDER` は
   * 最初の描画の待ち）・発見・下準備（scroll・hover・覆い・画面の外）・凍結。
   */
  'CONTEXT', 'LOAD', 'LOAD_EVENT', 'RENDER', 'DISCOVER', 'PREPARE', 'FREEZE',
  /** 押し直し: 発見・下準備・押下・落ち着きの待ち・押した結果の照合・画面全体の照合。 */
  'REPLAY_DISCOVER', 'REPLAY_PREPARE', 'REPLAY_PRESS', 'REPLAY_SETTLE', 'REPLAY_OBSERVE', 'REPLAY_VERIFY',
  /** 再発見と押下（押す直前の読み取りを含む）・落ち着きの待ち・押した後の観測（開いた状態のための読み取りを含む）。 */
  'PRESS', 'SETTLE', 'OBSERVE',
  /** 開いた状態の監査: DOM と候補の読み取り・layout・axe・画像・reveal・確かめ直し・フォーカス・覆いの読み。 */
  'OPENED_DOM', 'OPENED_LAYOUT', 'OPENED_AXE', 'OPENED_IMAGE', 'OPENED_REVEAL', 'OPENED_RECHECK', 'OPENED_FOCUS', 'OPENED_COVERED',
  /** 後片付け（owner を閉じる）。 */
  'CLEANUP',
] as const);
export type AuditPressPhase = (typeof AUDIT_PRESS_PHASES)[number];

/**
 * DEF-398 の追加: 監査の段の幅の走査の 1 つの幅（`AUDIT_STRESS_WIDTH`）の段（`PACING` は読み込みの間隔の待ち、`LOAD` は幅のセッションの作成と読み込み、`SETTLE` は
 * 落ち着きの待ち、`NOTIFICATION` は通知の枠の始末、`LAYOUT` は形の読み、`IMAGE` は幅の画像、`REVEAL` は指摘の対象まで動かして撮る、`FOCUS` はフォーカスの確かめ、
 * `OTHER` は残り）。
 */
export const STRESS_WIDTH_PHASES = Object.freeze(['OTHER', 'PACING', 'LOAD', 'SETTLE', 'NOTIFICATION', 'LAYOUT', 'IMAGE', 'REVEAL', 'FOCUS'] as const);
export type StressWidthPhase = (typeof STRESS_WIDTH_PHASES)[number];

/** DEF-393: 段に入ったことを知らせる口（測りの記録が入のときだけ渡す。前の段は、ここで終わる）。 */
export type NoteAuditPressPhase = (phase: AuditPressPhase) => void;

/** DEF-393・DEF-398: 段ごとの時間（作った時から、どの時間も 1 つの段だけに数える。最初の段は `OTHER`。測りの記録が入のときだけ作る）。 */
export class PhaseClock<P extends string> {
  readonly #now: () => number;
  readonly #totals = new Map<P | 'OTHER', number>();
  #phase: P | 'OTHER' = 'OTHER';
  #enteredAtMs: number;

  constructor(now: () => number) {
    this.#now = now;
    this.#enteredAtMs = now();
  }

  readonly enter = (phase: P | 'OTHER'): void => {
    const now = this.#now();
    this.#totals.set(this.#phase, (this.#totals.get(this.#phase) ?? 0) + (now - this.#enteredAtMs));
    this.#phase = phase;
    this.#enteredAtMs = now;
  };

  /** 今までの段ごとの ms（入った順。今の段は、今まで）。 */
  totals(): Readonly<Partial<Record<P | 'OTHER', number>>> {
    this.enter(this.#phase);
    return Object.fromEntries(this.#totals) as Partial<Record<P | 'OTHER', number>>;
  }
}

/** DEF-393: 押下 1 件の段ごとの時間。 */
export class AuditPressPhaseClock extends PhaseClock<AuditPressPhase> {}

/**
 * 記録の 1 行（`point` のほかは任意）。
 * - `lane`（PERF-03 7 章）: ページの作業を並べたときのレーン（0 以上の整数）。省略した行は今の行と同じ（レーンを持たない）。
 * - ファイルの行には、口が `atMs`（記録した時刻の、口を作った時刻（Run の開始）からの ms。`measure` は測った処理の終わり）を足す。呼ぶ側は渡さない。
 */
export interface DebugTimingEntry {
  readonly point: DebugTimingPoint;
  readonly pageId?: string;
  readonly stateId?: string;
  readonly part?: string;
  readonly ms?: number;
  readonly counts?: Readonly<Record<string, number>>;
  readonly labels?: Readonly<Record<string, string>>;
  readonly phases?: Readonly<Partial<Record<AuditPressPhase | StressWidthPhase, number>>>;
  /** DEF-398: 押下の行の、鍵の部品と違い（`labels` と同じく、コードの定数の語と digest の文字だけ）。 */
  readonly pageKey?: Readonly<Record<string, string>>;
  /**
   * DEF-409: 押下の行の、読み込みの完了の待ち（`LOAD_EVENT`）の要求の数え（`LoadWaitRequests.totals`。鍵は要求の種類と Origin の別（`SAME`・`OUTSIDE`）
   * だけで、URL・Origin の名前は書かない）。
   */
  readonly loadWait?: Readonly<Record<string, number>>;
  readonly lane?: number;
}

/** 測りの点の、行の残り（`point` と `ms` のほか）。 */
export type DebugTimingScope = Omit<DebugTimingEntry, 'point' | 'ms'>;

/** 測りの記録の口。 */
export interface DebugTimingLog {
  readonly enabled: boolean;
  /** `work` を測り、1 行を足す（値と例外はそのまま返す）。切なら `work` をそのまま待つ（`scope` を呼ばない）。 */
  measure<T>(point: DebugTimingPoint, scope: () => DebugTimingScope, work: () => PromiseLike<T>): Promise<T>;
  /** 1 行を足す。切なら `build` を呼ばない。 */
  record(build: () => DebugTimingEntry): void;
  /** ためた行を、ファイルにまとめて足す（ためた行がなければ書かない。書けなくても例外を投げない）。 */
  flush(): Promise<void>;
}

/** 切の口（何もしない）。 */
export const DEBUG_TIMING_OFF: DebugTimingLog = Object.freeze<DebugTimingLog>({
  enabled: false,
  measure: <T>(_point: DebugTimingPoint, _scope: () => DebugTimingScope, work: () => PromiseLike<T>): Promise<T> => Promise.resolve(work()),
  record: () => undefined,
  flush: async () => undefined,
});

/** Q45: 終わりの処理の 1 段を測る（切なら `work` をそのまま待つ）。 */
export const measureRunFinish = <T>(
  log: DebugTimingLog,
  stage: RunFinishStage,
  work: () => PromiseLike<T>,
  counts?: () => Readonly<Record<string, number>>,
): Promise<T> => log.measure('RUN_FINISH', () => ({ part: stage, ...(counts === undefined ? {} : { counts: counts() }) }), work);

/**
 * Q45: 断片の並びを読み終えるまでを、終わりの処理の 1 段として測る（最初の断片を求めた時から、読み終えたか、やめた時まで。読む側が断片ごとに書くなら、書く時間も
 * 含む。切なら、そのまま返す）。
 */
export function measuredRunFinishChunks<T>(log: DebugTimingLog, stage: RunFinishStage, chunks: Iterable<T>): Iterable<T>;
export function measuredRunFinishChunks<T>(log: DebugTimingLog, stage: RunFinishStage, chunks: AsyncIterable<T>): AsyncIterable<T>;
export function measuredRunFinishChunks<T>(log: DebugTimingLog, stage: RunFinishStage, chunks: Iterable<T> | AsyncIterable<T>): Iterable<T> | AsyncIterable<T> {
  if (!log.enabled) {
    return chunks;
  }
  // 測りを始める（`measure` は `finish` で終えた時に 1 行を足す。待つものは解決しかしないので、例外を投げない）。
  const begin = (): { readonly finish: () => void; readonly measured: Promise<void> } => {
    let finish = (): void => undefined;
    const measured = log.measure('RUN_FINISH', () => ({ part: stage }), () => new Promise<void>((resolve) => {
      finish = resolve;
    }));
    return { finish, measured };
  };
  if (Symbol.asyncIterator in chunks) {
    return {
      async *[Symbol.asyncIterator]() {
        const { finish, measured } = begin();
        try {
          yield* chunks;
        } finally {
          finish();
          await measured;
        }
      },
    };
  }
  return {
    *[Symbol.iterator]() {
      const { finish } = begin();
      try {
        yield* chunks;
      } finally {
        finish();
      }
    },
  };
}

/** Q14: event loop の遅れのヒストグラムのうち、測りに使う所（node の `monitorEventLoopDelay` が返す `ELDHistogram`。値は ns）。 */
type EventLoopDelayHistogram = Pick<ELDHistogram, 'enable' | 'disable' | 'count' | 'percentile' | 'max'>;

/** Q14: 1 つの作業の event loop の遅れの測り。`end` で止め、`PAGE_WORK` の `counts` に足す値を返す（切なら `undefined`）。2 回目からは同じ値を返す。 */
interface EventLoopDelayWatch {
  end(): Readonly<Record<string, number>> | undefined;
}

const EVENT_LOOP_DELAY_OFF: EventLoopDelayWatch = Object.freeze<EventLoopDelayWatch>({ end: () => undefined });

const NANOSECONDS_PER_MS = 1_000_000;

/**
 * Q14（監査 C-04）: 作業の始めに呼び、その作業の間の event loop の遅れ（`perf_hooks.monitorEventLoopDelay`）を測る。切ならヒストグラムを作らない。
 * resolution は node の既定のまま（秒の値を足さない）。`monitor` はテストだけの口（偽のヒストグラムを渡す）。
 */
export function watchEventLoopDelay(log: DebugTimingLog, monitor: () => EventLoopDelayHistogram = monitorEventLoopDelay): EventLoopDelayWatch {
  if (!log.enabled) {
    return EVENT_LOOP_DELAY_OFF;
  }
  const histogram = monitor();
  histogram.enable();
  let values: Readonly<Record<string, number>> | undefined;
  return Object.freeze<EventLoopDelayWatch>({
    end: () => {
      if (values === undefined) {
        histogram.disable();
        const samples = histogram.count;
        // サンプルがなければ、空のヒストグラムの値（p50 が 511ns 程度など）を遅れとして書かない。
        values = samples === 0
          ? { loopDelaySamples: 0 }
          : {
            loopDelaySamples: samples,
            loopDelayP50Ms: histogram.percentile(50) / NANOSECONDS_PER_MS,
            loopDelayP99Ms: histogram.percentile(99) / NANOSECONDS_PER_MS,
            loopDelayMaxMs: histogram.max / NANOSECONDS_PER_MS,
          };
      }
      return values;
    },
  });
}

/** 入切の設定ファイルの、リポジトリの根からの置き場（Git の管理の外の `local/`。名前を書くのはここだけ）。 */
const DEBUG_SETTINGS_RELATIVE_PATH = ['local', 'debug-settings.json'] as const;

/** 入切の設定ファイルの場所（`repositoryRoot` は、起動の入口の今の決め方のリポジトリの根。CLI もワーカーも作業のフォルダ）。 */
export const debugSettingsPathOf = (repositoryRoot: string): string => join(repositoryRoot, ...DEBUG_SETTINGS_RELATIVE_PATH);

/** 入切を読む口（起動の入口が作って依存の注入で渡し、Run（段）の始めに 1 回呼ぶ）。 */
export type DebugTimingSwitch = () => Promise<boolean>;

/**
 * 起動の入口が作る口から、Run（段）の始めに 1 回呼ぶ: 設定ファイル（`{ "debugTiming": true }`）で測りの記録が入か。ファイルがない・JSON として読めない・
 * `debugTiming` が `true` でないときは切（例外を投げない）。
 */
export async function debugTimingSwitchOf(settingsPath: string): Promise<boolean> {
  try {
    const parsed: unknown = JSON.parse(await readFile(settingsPath, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && (parsed as Record<string, unknown>)['debugTiming'] === true;
  } catch {
    return false;
  }
}

/** 記録してよい印の形（ID と digest の文字だけ。URL・query・値を運べない）。 */
const SAFE_LABEL = /^[A-Za-z0-9:_.-]{1,200}$/u;

/** 行を、書いてよい項目だけにする（形の違う印・数は捨てる）。 */
const sanitizedEntryOf = (entry: DebugTimingEntry): DebugTimingEntry => {
  const label = (value: string | undefined): string | undefined => (value !== undefined && SAFE_LABEL.test(value) ? value : undefined);
  const numbers = (given: Readonly<Record<string, number>> | undefined): Readonly<Record<string, number>> | undefined => (given === undefined
    ? undefined
    : Object.fromEntries(Object.entries(given).filter(([name, value]) => SAFE_LABEL.test(name) && Number.isFinite(value))));
  const counts = numbers(entry.counts);
  const phases = numbers(entry.phases);
  const loadWait = numbers(entry.loadWait);
  const pageId = label(entry.pageId);
  const stateId = label(entry.stateId);
  const part = label(entry.part);
  const words = (given: Readonly<Record<string, string>> | undefined): Readonly<Record<string, string>> | undefined => (given === undefined
    ? undefined
    : Object.fromEntries(Object.entries(given).filter(([name, value]) => SAFE_LABEL.test(name) && SAFE_LABEL.test(value))));
  const labels = words(entry.labels);
  const pageKey = words(entry.pageKey);
  const lane = entry.lane;
  return {
    point: entry.point,
    ...(pageId === undefined ? {} : { pageId }),
    ...(stateId === undefined ? {} : { stateId }),
    ...(part === undefined ? {} : { part }),
    ...(entry.ms === undefined || !Number.isFinite(entry.ms) ? {} : { ms: Math.max(0, entry.ms) }),
    ...(counts === undefined ? {} : { counts }),
    ...(labels === undefined ? {} : { labels }),
    ...(phases === undefined ? {} : { phases }),
    ...(pageKey === undefined ? {} : { pageKey }),
    ...(loadWait === undefined ? {} : { loadWait }),
    ...(lane !== undefined && Number.isSafeInteger(lane) && lane >= 0 ? { lane } : {}),
  };
};

/** 測りの記録の口の作り方の指定。 */
export interface DebugTimingLogOptions {
  /** 入切（起動の入口が `debugTimingSwitchOf` で決めた値）。 */
  readonly enabled: boolean;
  /** 書く先の Run のフォルダ。 */
  readonly directory: string;
  /** 差し込める時計（ms）。 */
  readonly now: () => number;
  /** テストだけの口: ファイルに足す関数（省略は `appendFile`）。 */
  readonly append?: (path: string, text: string) => Promise<void>;
}

/** 測りの記録の口を作る（切なら `DEBUG_TIMING_OFF`）。 */
export function createDebugTimingLog(options: DebugTimingLogOptions): DebugTimingLog {
  if (!options.enabled) {
    return DEBUG_TIMING_OFF;
  }
  const { now } = options;
  const append = options.append ?? ((path: string, text: string) => appendFile(path, text, 'utf8'));
  const path = join(options.directory, DEBUG_TIMING_FILE_NAME);
  // `atMs` の起点（口を作った時刻。口は Run（段）の始めに作る）。
  const startedAtMs = now();
  let lines: string[] = [];
  // PERF-03 7 章: 書き込みの鎖（重なった `flush` も、呼ばれた順にファイルへ足す）。
  let writing: Promise<void> = Promise.resolve();
  const record = (build: () => DebugTimingEntry): void => {
    try {
      const entry = sanitizedEntryOf(build());
      const atMs = now() - startedAtMs;
      lines.push(JSON.stringify(Number.isFinite(atMs) ? { ...entry, atMs: Math.max(0, atMs) } : entry));
    } catch {
      // 測りの記録は Run を止めない。
    }
  };
  return Object.freeze<DebugTimingLog>({
    enabled: true,
    async measure<T>(point: DebugTimingPoint, scope: () => DebugTimingScope, work: () => PromiseLike<T>): Promise<T> {
      const startedAt = now();
      try {
        return await work();
      } finally {
        record(() => ({ ...scope(), point, ms: now() - startedAt }));
      }
    },
    record,
    flush(): Promise<void> {
      if (lines.length === 0) return writing;
      const text = `${lines.join('\n')}\n`;
      lines = [];
      writing = writing.then(async () => {
        try {
          await append(path, text);
        } catch {
          // 書けなくても Run を止めない。
        }
      });
      return writing;
    },
  });
}
