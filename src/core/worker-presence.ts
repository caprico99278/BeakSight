/**
 * Q24（D-08）: 監査のワーカーの生存の印の唯一の owner。ワーカーは起動のときに、自分の process の ID の名前の排他（`run-exclusion.ts` と同じ、OS が
 * process の終わりと同時に放すパイプ・socket）に listen し、終わるまで持つ。画面のサーバは、前の画面のサーバのワーカーが残っているかを、この印で
 * 決める（`audit-job-manager.ts` の残ったワーカーの判定）。合図の記録は親（画面のサーバ）だけが書くので、親が落ちた後も動くワーカーを、記録の古さで
 * 終わったと見なさないため。
 * - 印を持つか: process の ID が使い回されても、その process が印を持たなければ、前のワーカーは終わっている。
 * - 印を取れない（ほかが同じ名前を listen している、など）ときは何もしない（判定は今の合図の記録の新しさに戻る）。
 */
import { createServer } from 'node:net';
import { isOsExclusionListening, osExclusionAddressOf } from './run-exclusion.js';

/** 生存の印の名前の接頭辞。 */
const WORKER_PRESENCE_NAME_PREFIX = 'beaksight-worker-';

const workerPresenceNameOf = (processId: number): string => `${WORKER_PRESENCE_NAME_PREFIX}${String(processId)}`;

/** process の ID（`processId`）のワーカーの生存の印の listen する所（テストが偽の印を置くのにも使う）。 */
export const workerPresenceAddressOf = (processId: number): string => osExclusionAddressOf(workerPresenceNameOf(processId));

/** 今の process（ワーカー）の生存の印を持つ（process が終わるまで。process を生かし続けない）。取れなくても誤りにしない。 */
export function holdWorkerPresence(): void {
  const server = createServer((socket) => {
    socket.destroy();
  });
  server.on('error', () => undefined);
  server.listen(workerPresenceAddressOf(process.pid));
  server.unref();
}

/** process の ID（`processId`）のワーカーが、生存の印を持っているか（同期。読むだけ）。 */
export const isWorkerPresent = (processId: number): boolean => isOsExclusionListening(workerPresenceNameOf(processId));
