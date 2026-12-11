/**
 * DEF-146（FM-3 の `outcomeOf` と、ジョブの画面の止める・「ログインを終えた」を 1 つにまとめた読み方）: Server Function の呼び出しの結果を、受け付けた・
 * 拒まれた・要求が届かなかった（例外、結果の形でない値）の 3 つに読む部品（`apps/local-ui/src/display/server-function-outcome.ts`）を
 * 確かめる。呼び出しが例外で終わっても、読み方は例外を投げない。
 * D-03（画面の呼び出しを全部この部品に移した）: 拒まれた結果は、理由だけでなく拒否の値全体（`field`・`errorCodes`・`codes` など）を持つ。拒否かどうかは、
 * 呼び出し側が拒否の値全体を受ける判定で決める（閉じた一覧の `reason` の判定は `closedListRejection`。`reason` の鍵がない拒否も読める）。
 */
import { describe, expect, it } from 'vitest';
import { closedListRejection, serverFunctionOutcomeOf, settleServerFunction } from '../src/display/server-function-outcome';

const REASONS = Object.freeze({ JOB_NOT_FOUND: 'x', JOB_NOT_ACTIVE: 'y' });
const isRejection = closedListRejection(REASONS);

describe('DEF-146: reading the result of a Server Function call', () => {
  it('reads the accepted result, the rejection with a reason of the closed list, and any other value as a request failure', () => {
    expect(serverFunctionOutcomeOf({ ok: true, job: 1 }, isRejection)).toEqual({ kind: 'ACCEPTED', result: { ok: true, job: 1 } });
    expect(serverFunctionOutcomeOf({ ok: false, reason: 'JOB_NOT_ACTIVE' }, isRejection))
      .toEqual({ kind: 'REJECTED', rejection: { ok: false, reason: 'JOB_NOT_ACTIVE' } });
    for (const value of [
      null, undefined, 'x', 1, [], {}, { ok: 'true' }, { ok: false }, { ok: false, reason: 'NOT_IN_THE_LIST' }, { ok: false, reason: 'toString' },
      { ok: false, reason: 1 },
    ]) {
      expect(serverFunctionOutcomeOf(value, isRejection), JSON.stringify(value)).toEqual({ kind: 'REQUEST_FAILED' });
    }
  });

  it('asks the caller whether an accepted result has the expected shape', () => {
    const hasSettings = (value: Readonly<Record<string, unknown>>): boolean => 'settings' in value;
    expect(serverFunctionOutcomeOf({ ok: true, settings: {} }, isRejection, hasSettings)).toEqual({ kind: 'ACCEPTED', result: { ok: true, settings: {} } });
    expect(serverFunctionOutcomeOf({ ok: true }, isRejection, hasSettings)).toEqual({ kind: 'REQUEST_FAILED' });
  });

  it('settles a call that throws as a request failure, without throwing', async () => {
    await expect(settleServerFunction(Promise.reject(new TypeError('Failed to fetch')), isRejection)).resolves.toEqual({ kind: 'REQUEST_FAILED' });
    await expect(settleServerFunction(Promise.resolve({ ok: false, reason: 'JOB_NOT_FOUND' }), isRejection))
      .resolves.toEqual({ kind: 'REJECTED', rejection: { ok: false, reason: 'JOB_NOT_FOUND' } });
    await expect(settleServerFunction(Promise.resolve({ ok: true }), isRejection)).resolves.toEqual({ kind: 'ACCEPTED', result: { ok: true } });
  });
});

describe('D-03: a rejection keeps the whole rejected value', () => {
  it('keeps the other items of the rejection (the field, the error codes), not only the reason', () => {
    const rejected = { ok: false, reason: 'JOB_NOT_FOUND', field: 'password', errorCodes: ['A_CODE'], nextAllowedAt: null };
    expect(serverFunctionOutcomeOf(rejected, isRejection)).toEqual({ kind: 'REJECTED', rejection: rejected });
  });

  it('reads a rejection without a reason key by the judgement of the caller, and a value the judgement refuses as a request failure', () => {
    const BLOCKERS = Object.freeze({ NO_LOGIN_OBSERVED: 'x' });
    const isBlocked = (value: Readonly<Record<string, unknown>>): value is { readonly ok: false; readonly blocker: keyof typeof BLOCKERS } =>
      typeof value['blocker'] === 'string' && Object.hasOwn(BLOCKERS, value['blocker']);
    expect(serverFunctionOutcomeOf({ ok: false, blocker: 'NO_LOGIN_OBSERVED' }, isBlocked))
      .toEqual({ kind: 'REJECTED', rejection: { ok: false, blocker: 'NO_LOGIN_OBSERVED' } });
    for (const value of [{ ok: false, blocker: 'NOT_IN_THE_LIST' }, { ok: false, reason: 'NO_LOGIN_OBSERVED' }, { ok: false }]) {
      expect(serverFunctionOutcomeOf(value, isBlocked), JSON.stringify(value)).toEqual({ kind: 'REQUEST_FAILED' });
    }
  });

  it('asks the rejection judgement only about a value with ok: false', () => {
    const asked: unknown[] = [];
    const recordingJudgement = (value: Readonly<Record<string, unknown>>): value is { readonly ok: false } => {
      asked.push(value);
      return true;
    };
    expect(serverFunctionOutcomeOf({ ok: true }, recordingJudgement)).toEqual({ kind: 'ACCEPTED', result: { ok: true } });
    expect(serverFunctionOutcomeOf({ ok: 'false' }, recordingJudgement)).toEqual({ kind: 'REQUEST_FAILED' });
    expect(asked).toEqual([]);
  });
});
