/**
 * Q25b（Q25 のレビューの Minor 3）: Interaction の確かめの内部の不調（後片付けの不調の 6 種と handle の破棄の失敗。`SAFETY_RECORD_DISPOSITIONS` の
 * `RECORD_AND_CONTINUE`）は `recordInvariantViolation` に入るので、内部の不調を記録して続ける Ledger（`createAuditRunSafetyLedger`）でなければ違反になり、
 * Run を止める（DEF-417 の振る舞いが戻る）。今は、点検の Run だけが Interaction の確かめを動かすので届かない。その前提を、次のたどりで固定する
 * （判定は `source-scan.ts` の走査だけ。近似）。
 * - (a) Interaction の確かめの入口（`INTERACTION_ENTRY_NAMES`）を `src/interaction/isolated-auditor.ts` から import するのは、監査の読み込みの口
 *   （`AUDIT_LOAD_PORTS`）と、その口の型を持つ Page Auditor（`PAGE_AUDITOR`）だけ。
 * - (b) 口の本物（`playwrightAuditLoadPortsOf`）を呼ぶのは Page Auditor だけ。Page Auditor を作るのは Run Coordinator だけ。
 * - (c) Run Coordinator を作るのは、点検の Run の入口（`AUDIT_RUN`）と、それを包むワーカー（`AUDIT_WORKER_SESSION`。点検の Run の入口が組んだ依存を
 *   そのまま渡す）だけ。点検の Run の入口は、Run Coordinator に `createAuditRunSafetyLedger` を渡す。
 * 新しいジョブが Interaction の確かめを使うときは、そのジョブの Ledger を `createAuditRunSafetyLedger` にしてから、ここの一覧に足す。
 */
import { describe, expect, it } from 'vitest';
import { findCallSites, findNamedImports, loadSourceFiles, sourceFileAt, type SourceFile } from './source-scan.js';

const SOURCE_FILES = loadSourceFiles();

const ISOLATED_AUDITOR = 'src/interaction/isolated-auditor.ts';
const AUDIT_LOAD_PORTS = 'src/browser/playwright/audit-load-ports.ts';
const PAGE_AUDITOR = 'src/orchestration/page-auditor.ts';
const RUN_COORDINATOR = 'src/orchestration/run-coordinator.ts';
const AUDIT_RUN = 'src/orchestration/audit-run.ts';
const AUDIT_WORKER_SESSION = 'src/worker/audit-worker-session.ts';

/** Interaction の確かめの入口（内部の不調を Ledger に記録する口）。 */
const INTERACTION_ENTRY_NAMES: readonly string[] = ['auditInteraction', 'readCoveredCandidates', 'readCoveredCandidatesEach', 'readSameCoverCandidates'];

const importersOf = (files: readonly SourceFile[], target: string, names: readonly string[]): readonly string[] => files
  .filter(({ path }) => path !== target)
  .filter(({ code }) => findNamedImports(code).some(({ specifier, names: imported }) =>
    specifier.endsWith(target.slice(target.lastIndexOf('/') + 1).replace(/\.ts$/u, '.js'))
    && imported.some((name) => names.includes(name.split(/\s+as\s+/u)[0] ?? name))))
  .map(({ path }) => path);

const callersOf = (files: readonly SourceFile[], name: string, owner: string): readonly string[] => files
  .filter(({ path }) => path !== owner)
  .filter(({ bare }) => findCallSites(bare, name).length > 0)
  .map(({ path }) => path);

describe('Q25b: only the audit Run, whose Ledger records internal troubles and continues, runs the Interaction check', () => {
  it('(a) imports the Interaction entries only into the audit load ports and the Page Auditor', () => {
    expect(importersOf(SOURCE_FILES, ISOLATED_AUDITOR, INTERACTION_ENTRY_NAMES)).toEqual([AUDIT_LOAD_PORTS, PAGE_AUDITOR]);
  });

  it('(b) builds the real load ports only in the Page Auditor, and the Page Auditor only in the Run Coordinator', () => {
    expect(callersOf(SOURCE_FILES, 'playwrightAuditLoadPortsOf', AUDIT_LOAD_PORTS)).toEqual([PAGE_AUDITOR]);
    expect(callersOf(SOURCE_FILES, 'PageAuditor', PAGE_AUDITOR)).toEqual([RUN_COORDINATOR]);
  });

  it('(c) builds the Run Coordinator only for the audit Run, which gives it the audit Run Ledger', () => {
    expect(callersOf(SOURCE_FILES, 'RunCoordinator', RUN_COORDINATOR)).toEqual([AUDIT_RUN, AUDIT_WORKER_SESSION]);
    expect(sourceFileAt(SOURCE_FILES, AUDIT_RUN).code).toMatch(/\bcreateSafetyLedger:\s*createAuditRunSafetyLedger\b/u);
  });

  it('detects a new job that imports an Interaction entry or builds the Run Coordinator', () => {
    const job = sourceFileAt(SOURCE_FILES, 'src/worker/discovery-run.ts');
    const withEntry = { ...job, code: `${job.code}\nimport { auditInteraction } from '../interaction/isolated-auditor.js';\n` };
    expect(importersOf([withEntry], ISOLATED_AUDITOR, INTERACTION_ENTRY_NAMES)).toEqual([job.path]);
    const withCoordinator = { ...job, bare: `${job.bare}\nconst coordinator = new RunCoordinator(dependencies);\n` };
    expect(callersOf([withCoordinator], 'RunCoordinator', RUN_COORDINATOR)).toEqual([job.path]);
  });
});
