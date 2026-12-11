// Q32b（F-05）: snapshot の一覧から、run.json の Safety の要約を作る、テストの補助。本番と同じ足し込み（`RunSafetyTotals`）に、一覧の順に足す。
import type { AuditSendPolicyName } from '../../src/core/audit-send-policy.js';
import type { RunSafetySummary } from '../../src/core/contracts.js';
import { RunSafetyTotals } from '../../src/orchestration/run-aggregation.js';
import type { SafetyLedgerSnapshot } from '../../src/safety/safety-ledger.js';

export const summarizeRunSafety = (input: {
  readonly guardEnabled: boolean;
  readonly snapshots: readonly SafetyLedgerSnapshot[];
  readonly auditSendPolicy: AuditSendPolicyName;
}): RunSafetySummary => new RunSafetyTotals().summary(input, input.snapshots);
