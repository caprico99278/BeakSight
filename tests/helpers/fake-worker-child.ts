// SWAP-2 束 C1・C2a: ジョブの管理のテストの、偽の子の process（fork しない。終わり・メッセージ・kill をテストが決める）。
import { EventEmitter } from 'node:events';
import { WORKER_PROTOCOL_VERSION } from '../../src/control/worker-protocol.js';

export class FakeWorkerChild extends EventEmitter {
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly sent: Record<string, unknown>[] = [];
  kills = 0;
  readonly pid: number | undefined;
  /** kill で終わるか。 */
  diesOnKill = true;

  constructor(pid: number | undefined) {
    super();
    this.pid = pid;
  }

  send(message: Record<string, unknown>): boolean {
    this.sent.push(message);
    return true;
  }

  kill(): boolean {
    this.kills += 1;
    // テストが kill を待つための事象（本物の子にはない）。
    this.emit('killed');
    if (this.diesOnKill) {
      this.exit(1);
    }
    return true;
  }

  /** 子 → 親のメッセージ（契約の版を付ける）。 */
  says(message: Record<string, unknown>): void {
    this.emit('message', { protocol: WORKER_PROTOCOL_VERSION, ...message });
  }

  ready(): void {
    this.says({ type: 'READY' });
  }

  exit(code: number): void {
    if (this.exitCode === null) {
      this.exitCode = code;
      this.connected = false;
      this.emit('exit', code, null);
    }
  }

  get types(): readonly unknown[] {
    return this.sent.map(({ type }) => type);
  }
}
