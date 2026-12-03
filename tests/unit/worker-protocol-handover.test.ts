// SWAP-2 B2（設計書 `doc/design/2026-11-30-beaksight-live-version-swap-design.md` 7 章）: 画面の区切りでの引き継ぎの契約（版 12）。
// - 親 → 子の `HANDOVER { jobId }`。`START.resumeRunId`（点検・`startNew: false` だけ）。`FINISHED.handedOver`（真だけ。`RAN` で理由に `RUN_INTERRUPTED`）。
import { describe, expect, it } from 'vitest';
import {
  WORKER_PROTOCOL_VERSION,
  nextStageWriteStartOf,
  validateParentToWorkerMessage,
  validateWorkerToParentMessage,
  type WorkerNextStageMessage,
  type WorkerStartMessage,
} from '../../src/control/worker-protocol.js';
import { sampleStartWrite } from './worker-write-samples.js';

const RUN_ID = 'RUN-20261130010000';
const START = Object.freeze({
  protocol: WORKER_PROTOCOL_VERSION,
  type: 'START',
  jobId: 'job-1',
  jobKind: 'AUDIT',
  targetConfigPath: 'config/targets/example.json',
  startNew: false,
  targetConfigSha256: 'a'.repeat(64),
});
const HANDOVER = Object.freeze({ protocol: WORKER_PROTOCOL_VERSION, type: 'HANDOVER', jobId: 'job-1' });
const FINISHED = Object.freeze({
  protocol: WORKER_PROTOCOL_VERSION,
  type: 'FINISHED',
  outcome: { kind: 'RAN', exitCode: 2, runId: RUN_ID, runDirectory: RUN_ID, runStatus: 'PARTIAL' },
  incompleteReasonCodes: ['MAX_PAGES_REACHED', 'RUN_INTERRUPTED'],
  handedOver: true,
});

type Validation = ReturnType<typeof validateParentToWorkerMessage> | ReturnType<typeof validateWorkerToParentMessage>;
const errorsOf = (result: Validation): readonly string[] => (result.ok ? [] : result.errors);

describe('SWAP-2 B2: HANDOVER', () => {
  it('accepts the job id only, from the parent only', () => {
    expect(validateParentToWorkerMessage(HANDOVER)).toEqual({ ok: true, message: HANDOVER });
    expect(validateWorkerToParentMessage(HANDOVER).ok).toBe(false);
    for (const jobId of [undefined, '', 'Job_1', 1]) {
      expect(validateParentToWorkerMessage({ ...HANDOVER, jobId }).ok, String(jobId)).toBe(false);
    }
    expect(validateParentToWorkerMessage({ ...HANDOVER, force: true }).ok).toBe(false);
  });
});

describe('SWAP-2 B2: START.resumeRunId', () => {
  it('accepts the run id of an audit that does not start a new Run', () => {
    expect(validateParentToWorkerMessage({ ...START, resumeRunId: RUN_ID }).ok).toBe(true);
  });

  // 続きから始めた連鎖の書き込みの段も、`START` と同じ確かめを通る（続ける Run の指定は点検の段だけのもの）。
  it('is not carried to the write stage of the chained run', () => {
    const start = { ...START, resumeRunId: RUN_ID } as unknown as WorkerStartMessage;
    const next = {
      protocol: WORKER_PROTOCOL_VERSION, type: 'NEXT_STAGE', jobId: 'job-write', jobKind: 'WRITE_CREATE', write: sampleStartWrite('http://127.0.0.1:4173'),
    } as unknown as WorkerNextStageMessage;
    expect(nextStageWriteStartOf(start, next)).not.toHaveProperty('resumeRunId');
  });

  it('rejects another job kind and startNew by the rules, and another shape by the schema', () => {
    expect(errorsOf(validateParentToWorkerMessage({ ...START, startNew: true, resumeRunId: RUN_ID })))
      .toEqual(['/resumeRunId is allowed only for AUDIT without /startNew']);
    expect(errorsOf(validateParentToWorkerMessage({ ...START, jobKind: 'ENTRY_CHECK', resumeRunId: RUN_ID })))
      .toEqual(['/resumeRunId is allowed only for AUDIT without /startNew']);
    for (const resumeRunId of [null, '', 1, 'RUN-1', `../${RUN_ID}`]) {
      expect(validateParentToWorkerMessage({ ...START, resumeRunId }).ok, String(resumeRunId)).toBe(false);
    }
  });
});

describe('SWAP-2 B2: FINISHED.handedOver', () => {
  it('accepts the mark of a Run that was interrupted', () => {
    expect(validateWorkerToParentMessage(FINISHED).ok).toBe(true);
  });

  it('rejects the mark without the reason or the Run by the rules, and a mark that is not true by the schema', () => {
    const error = '/handedOver is allowed only for the outcome kind RAN with the reason RUN_INTERRUPTED';
    const { incompleteReasonCodes: _codes, ...withoutCodes } = FINISHED;
    expect(errorsOf(validateWorkerToParentMessage(withoutCodes))).toEqual([error]);
    expect(errorsOf(validateWorkerToParentMessage({ ...FINISHED, incompleteReasonCodes: ['MAX_PAGES_REACHED'] }))).toEqual([error]);
    expect(errorsOf(validateWorkerToParentMessage({
      ...withoutCodes, outcome: { kind: 'RESUME_UNAVAILABLE', exitCode: 4, runId: RUN_ID, runDirectory: RUN_ID, runStatus: null },
    }))).toEqual([error]);
    for (const handedOver of [false, null, 1]) {
      expect(validateWorkerToParentMessage({ ...FINISHED, handedOver }).ok, String(handedOver)).toBe(false);
    }
  });
});
