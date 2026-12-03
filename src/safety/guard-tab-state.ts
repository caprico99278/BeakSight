import type { NotificationPressMode } from './request-policy.js';

/**
 * PERF-AUTH T1（設計書 `2026-11-26-beaksight-perf-auth-tab-parallel-design.md` 2 章）: 1 つの Guard の Context の中の、タブごとの押下と hold の状態と、その判定
 * （純粋な関数。Playwright を知らない。タブの鍵は呼ぶ側が決める。Guard は page）。
 * - 押下（通知の枠・キー・窓）と hold の持ち主はタブ。効き目は Context の全タブの和（`contextPressEffectOf`）。
 * - 外すのは持ち主のタブだけ（`updateTabPress`・`releaseHoldBy` は、渡したタブの行のほかを変えない）。
 * - ポップアップは、opener が分かればそのタブの状態、分からなければ和（`popupPressEffectOf`）。
 * Context に page が 1 つのときは、和はそのタブの状態そのもの（今の振る舞いと同じ）。
 */

/** 1 つのタブの押下と hold の状態（Guard の今の項目と同じ意味。`passive-request-guard.ts` の `GuardState` の説明を見る）。 */
export interface TabPressState {
  /** 通知の枠の閉じる押下の期間の扱い（押す期間でなければ `null`）。 */
  readonly notificationPress: NotificationPressMode | null;
  /** 横にスクロールする領域のキーの押下の期間か。 */
  readonly scrollKeyPress: boolean;
  /** キーの押下の期間の中の、窓を開くボタンの押す期間か（キーの押下の期間でなければ偽）。 */
  readonly dialogPress: boolean;
  /** 窓を開くボタンを押した後の止めの続き（hold）。持ち主のタブ自身の次の読み込みか離れる手順で外す。 */
  readonly dialogPressHold: boolean;
}

/** 何も押していないタブの状態。 */
export const IDLE_TAB_PRESS_STATE: TabPressState = Object.freeze({
  notificationPress: null,
  scrollKeyPress: false,
  dialogPress: false,
  dialogPressHold: false,
});

/** 押下も hold もないか（表から行を外してよいか）。 */
export const isTabPressIdle = (state: TabPressState): boolean =>
  state.notificationPress === null && !state.scrollKeyPress && !state.dialogPress && !state.dialogPressHold;

/** Context の効き目（判定の口に渡す印と、数え分けに使う真偽）。 */
export interface PressEffect {
  /** 通知の枠の押下の扱い。和は厳しい側（`DISCOVERY` があれば `DISCOVERY`、なければ `AUDIT` があれば `AUDIT`）。 */
  readonly notificationPress: NotificationPressMode | null;
  /** キーの押下の印。窓の押す期間か hold があれば `DIALOG_PRESS`、なければキーの押下があれば `true`。 */
  readonly scrollKeyPress: true | 'DIALOG_PRESS' | null;
  /** どれかのタブが窓の押す期間か。 */
  readonly dialogPress: boolean;
  /** どれかのタブが hold か。 */
  readonly dialogPressHold: boolean;
}

/** 押下のどれかの期間か hold があるか（ポップアップを止める条件。通知・キー・hold）。 */
export const isPressEffectActive = (effect: PressEffect): boolean =>
  effect.notificationPress !== null || effect.scrollKeyPress !== null;

/** 和の規則: どれかのタブの押下・hold が Context 全体に効く。モードは厳しい側を採る。 */
export function contextPressEffectOf(states: Iterable<TabPressState>): PressEffect {
  let audit = false;
  let discovery = false;
  let scrollKeyPress = false;
  let dialogPress = false;
  let dialogPressHold = false;
  for (const state of states) {
    audit ||= state.notificationPress === 'AUDIT';
    discovery ||= state.notificationPress === 'DISCOVERY';
    scrollKeyPress ||= state.scrollKeyPress;
    dialogPress ||= state.dialogPress;
    dialogPressHold ||= state.dialogPressHold;
  }
  return {
    notificationPress: discovery ? 'DISCOVERY' : audit ? 'AUDIT' : null,
    scrollKeyPress: dialogPress || dialogPressHold ? 'DIALOG_PRESS' : scrollKeyPress ? true : null,
    dialogPress,
    dialogPressHold,
  };
}

/** タブの押下の表（押下も hold もないタブの行は持たない）。 */
export type TabPressTable<K> = ReadonlyMap<K, TabPressState>;

/** 表のタブの状態（行がなければ何も押していない）。 */
export const tabPressStateOf = <K>(table: TabPressTable<K>, tab: K): TabPressState => table.get(tab) ?? IDLE_TAB_PRESS_STATE;

/**
 * 持ち主のタブの行だけを変えた新しい表を返す（ほかのタブの行は変えない。押下も hold もなくなった行は外す）。押下を始める・終える・hold を外すのは、
 * どれも持ち主のタブを渡してこれを通す。
 */
export function updateTabPress<K>(table: TabPressTable<K>, owner: K, change: (state: TabPressState) => TabPressState): Map<K, TabPressState> {
  const next = new Map(table);
  const changed = Object.freeze({ ...change(tabPressStateOf(table, owner)) });
  if (isTabPressIdle(changed)) {
    next.delete(owner);
  } else {
    next.set(owner, changed);
  }
  return next;
}

/**
 * 持ち主のタブ自身の読み込みか離れる手順で、そのタブの hold を外す（ほかのタブの hold は外さない）。`released` は、そのタブに hold があったか
 * （離れる手順の記録の印に使う）。
 */
export function releaseHoldBy<K>(table: TabPressTable<K>, owner: K): { readonly table: Map<K, TabPressState>; readonly released: boolean } {
  return {
    table: updateTabPress(table, owner, (state) => ({ ...state, dialogPressHold: false })),
    released: tabPressStateOf(table, owner).dialogPressHold,
  };
}

/**
 * DEF-319: 離れる移動が確定したタブと閉じたタブの、押下と hold の行をすべて外した新しい表を返す（ほかのタブの行は変えない）。`released` は行があったか。
 */
export function releaseAllPressesOf<K>(table: TabPressTable<K>, owner: K): { readonly table: Map<K, TabPressState>; readonly released: boolean } {
  const next = new Map(table);
  return { table: next, released: next.delete(owner) };
}

/**
 * PERF-AUTH T3: 押下の期間の数（止めた移動・ポップアップ・要求、数えた移動）を足すタブ（押したタブの持ち物）。要求のタブが分かれば、そのタブが押下か hold の
 * 間だけそのタブ（ほかのタブの押下の和で止めた要求は、どのタブにも足さない）。分からなければ（`null`）、押下か hold の間のすべてのタブ（厳しい側）。
 */
export function pressCountOwnersOf<K>(table: TabPressTable<K>, tab: K | null): K[] {
  if (tab !== null) {
    return isTabPressIdle(tabPressStateOf(table, tab)) ? [] : [tab];
  }
  return [...table].filter(([, state]) => !isTabPressIdle(state)).map(([key]) => key);
}

/**
 * ポップアップに効く状態: opener のタブが分かれば（`opener` が表の鍵）そのタブの状態、分からなければ（`null`）Context の和。
 */
export function popupPressEffectOf<K>(table: TabPressTable<K>, opener: K | null): PressEffect {
  return contextPressEffectOf(opener === null ? table.values() : [tabPressStateOf(table, opener)]);
}
