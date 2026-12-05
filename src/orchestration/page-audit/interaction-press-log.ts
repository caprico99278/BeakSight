/**
 * Q37f（A-01）: Interaction の段の、押下ごとの測りの記録（DEF-389・DEF-393・DEF-398・DEF-409。測りの記録が入のときだけ使う）。Page Auditor から分けた
 * （振る舞いは同じ）。
 */

import type { Clock } from '../../core/clock.js';
import type { AuditPressPhaseClock, DebugTimingLog, DebugTimingScope } from '../../core/debug-timing.js';
import type { PressChangeNote } from '../../interaction/discover-candidates.js';
import type { InteractionPressStep } from '../../interaction/isolated-auditor.js';
import { LoadWaitRequests } from '../../interaction/load-wait-requests.js';
import type { CoverFacts } from '../../interaction/submission-probe.js';
import { hasAllowedOrigin } from '../../safety/request-policy.js';
import { shortDigestOf } from '../page-decided-presses.js';
import type { InteractionTarget } from './interaction-target.js';
import type { CollectionState } from './viewport-state.js';

/** DEF-389: 1 件の押下の終わり（測りの記録に書く）と、開いた状態の、変わらない候補に入れなかったわけ。DEF-393: 段ごとの時間。 */
export interface PressEnd {
  result: string;
  opened: string;
  readonly changes: PressChangeNote[];
  readonly phases: AuditPressPhaseClock;
  /** DEF-398: 覆われて押さなかったときの、覆った要素の事実（読めなければ `null`）。 */
  cover: CoverFacts | null;
  /** DEF-409: 読み込みの完了の待ちの要求の数え。 */
  readonly loadWait: LoadWaitRequests;
}

/** DEF-409: 要求の数えの先（Origin の別は、読み込む画面と同じか許可した Origin なら `SAME`、ほかは許可の外）。 */
export const loadWaitRequestsOf = (clock: Clock, pageUrl: string, allowedOrigins: readonly string[]): LoadWaitRequests => {
  const same = new Set(allowedOrigins);
  try {
    same.add(new URL(pageUrl).origin);
  } catch {
    // 読めない URL は、許可した Origin だけで分ける。
  }
  return new LoadWaitRequests(() => clock.now(), (url) => hasAllowedOrigin(url, same));
};

/** DEF-389: 候補の ID の digest の先頭 12 文字。 */
const pressDigestOf = (candidateId: string): string => shortDigestOf(candidateId, 12);

/** DEF-389: 押した並びの印（どの開いた状態の中か）。 */
const pressTrailLabelsOf = (trail: readonly InteractionPressStep[]): { readonly last?: string } => {
  const last = trail.at(-1);
  return last === undefined ? {} : { last: pressDigestOf(last.candidateId) };
};

/** DEF-389: 押下の行（`AUDIT_PRESS`）の中身。 */
export const pressScopeOf = (
  { pageId, stateId, profile }: Pick<CollectionState, 'pageId' | 'stateId' | 'profile'>,
  { candidate: { candidateId, identityOccurrence }, trail, trace }: InteractionTarget,
  { result, opened, phases, cover, loadWait }: PressEnd,
): DebugTimingScope => ({
  pageId,
  stateId,
  phases: phases.totals(),
  loadWait: loadWait.totals(),
  labels: {
    viewport: profile,
    candidate: pressDigestOf(candidateId),
    ...pressTrailLabelsOf(trail),
    why: trace?.why ?? 'OTHER',
    ...(trace?.main === undefined ? {} : { main: trace.main }),
    result,
    opened,
    ...(cover === null ? {} : { cover: cover.position, coverFull: cover.fullScreen ? 'FULL' : 'PART' }),
  },
  counts: { trail: trail.length, ...(identityOccurrence === undefined ? {} : { position: identityOccurrence.position, count: identityOccurrence.count }) },
  ...(trace === undefined ? {} : { pageKey: trace.pageKey }),
});

/** DEF-389: 読み込んで押さなかった候補の数（理由ごと。書いたら数え直す。なければ書かない）。 */
export class PressLeftOutTally {
  readonly #log: DebugTimingLog;
  readonly #state: Pick<CollectionState, 'pageId' | 'stateId' | 'profile'>;
  readonly #counts = new Map<string, number>();

  constructor(log: DebugTimingLog, state: Pick<CollectionState, 'pageId' | 'stateId' | 'profile'>) {
    this.#log = log;
    this.#state = state;
  }

  readonly add = (why: string): void => {
    this.#counts.set(why, (this.#counts.get(why) ?? 0) + 1);
  };

  write(trail: readonly InteractionPressStep[]): void {
    if (this.#counts.size === 0) {
      return;
    }
    const { pageId, stateId, profile } = this.#state;
    const counts = { trail: trail.length, ...Object.fromEntries(this.#counts) };
    this.#counts.clear();
    this.#log.record(() => ({ point: 'AUDIT_PRESS_LEFT_OUT', pageId, stateId, labels: { viewport: profile, ...pressTrailLabelsOf(trail) }, counts }));
    void this.#log.flush();
  }
}
