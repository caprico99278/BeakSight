/**
 * 使われない値の Architecture Gate（Q44。Q32c で `export` を外した後、どこからも使われない関数が残った。再監査の発見）。
 * - 見る所: 本番のソース（`src/` と `apps/local-ui/src/`）。
 * - 見るもの: ファイルの一番外（行の始まり）の、公開しない宣言（`const`・`let`・`function`・`class`・`type`・`interface`・`enum`）と、import で
 *   受け取った名前（既定・名前つき・`* as`）。その名前が、ファイルの本文（コメントと文字列の中身を除く）に 1 度しか現れなければ、使われないとする。
 * - tsc の `noUnusedLocals` を全体に入れないのは、今の版で 56 件が出て、テストのファイルも含むため（Q44 で測った）。この Gate は、関数の中の宣言と、
 *   同じ名前のプロパティがある名前を見ない（近似。今の版で tsc の本番の 38 件のうち 32 件を見つけ、見つけた名前はどれも tsc も出す）。
 * - 例外は閉じた一覧（`<ファイル>: <名前>` → 理由と行き先）。使われなくなった例外も誤りにする。新しい使われない値は止める。
 * - 判定は、`fs`、正規表現、文字列の走査だけ（`source-scan.ts` の読み込みと参照の取り出しを共用する）。読み込みは 1 回だけ。
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_GATE_MS,
  findModuleReferences,
  loadLocalUiSourceFiles,
  loadSourceFiles,
  scanSource,
  startCpuStopwatch,
  unusedExclusionsOf,
  type SourceFile,
} from './source-scan.js';

/** ファイルの一番外の、公開しない宣言の名前。 */
const TOP_LEVEL_DECLARATION = /^(?:declare\s+)?(?:const|let|var|(?:async\s+)?function\s*\*?|(?:abstract\s+)?class|type|interface|(?:const\s+)?enum)\s+([A-Za-z_$][\w$]*)/gmu;
/** 識別子。 */
const IDENTIFIER = /[A-Za-z_$][\w$]*/gu;
/** `* as X` の `X`。 */
const NAMESPACE_BINDING = /^\*\s*as\s+([A-Za-z_$][\w$]*)/u;

/** import で受け取った名前（既定・名前つきの受け取る側の名前・`* as`）。 */
const importedNamesOf = (code: string): readonly string[] =>
  findModuleReferences(code)
    .filter((reference) => reference.form === 'static' && reference.statement?.keyword === 'import')
    .flatMap((reference) => [
      ...(reference.defaultBinding === null ? [] : [reference.defaultBinding]),
      ...(NAMESPACE_BINDING.exec(reference.statement?.clause ?? '')?.slice(1, 2) ?? []),
      ...reference.namedBindings.map((item) => item.split(/\s+as\s+/u).at(-1)?.trim() ?? ''),
    ]);

/** 1 ファイルの、使われない値の名前（宣言と import の 1 度しか現れない名前。書いた順）。 */
const unusedValuesOf = (file: Pick<SourceFile, 'code' | 'bare'>): readonly string[] => {
  const occurrences = new Map<string, number>();
  for (const [identifier] of file.bare.matchAll(IDENTIFIER)) {
    occurrences.set(identifier, (occurrences.get(identifier) ?? 0) + 1);
  }
  const names = [...[...file.bare.matchAll(TOP_LEVEL_DECLARATION)].map((match) => match[1] ?? ''), ...importedNamesOf(file.code)];
  return names.filter((name) => (occurrences.get(name) ?? 0) <= 1);
};

const UNUSED_IMPORT = '使われない import。行き先: import から消す（後続。振る舞いは変わらない）';
const UNUSED_TYPE_IMPORT = '使われない型の import。行き先: import から消す（後続。振る舞いは変わらない）';
const UNUSED_CONSTANT = '使われない定数（使う所がなくなった）。行き先: 消す（後続。振る舞いは変わらない）';
const UNUSED_FUNCTION = '使われない関数（使う所がなくなった）。行き先: 消す（後続。振る舞いは変わらない）';
const UNUSED_TYPE = '使われない型の宣言。行き先: 消す（後続。型の一致の確かめなら、使う形に直す）';

/** 今の版の使われない値（`<ファイル>: <名前>` → 理由と行き先）。Q44 で tsc の `noUnusedLocals` でも出ることを確かめた。 */
const UNUSED_VALUE_EXCEPTIONS: Readonly<Record<string, string>> = Object.freeze({
  'src/browser/context-factory.ts: writeStageEgressBudget': UNUSED_FUNCTION,
  'src/browser/write-form-submitter.ts: wait': UNUSED_IMPORT,
  'src/control/approval/form-scenario-autodraft.ts: ScenarioDraftContext': UNUSED_TYPE_IMPORT,
  'src/control/approval/scenario-policy.ts: APPROVAL_TTL_DAYS': UNUSED_IMPORT,
  'src/control/approval/scenario-policy.ts: DEFAULT_MAX_CUMULATIVE_CREATES': UNUSED_IMPORT,
  'src/control/approval/scenario-store.ts: ScenarioVerificationRecordId': UNUSED_TYPE_IMPORT,
  'src/control/read-check-policy.ts: deepFreeze': UNUSED_IMPORT,
  'src/core/evidence-types.ts: SafetyEventKindsMatchEvidence': UNUSED_TYPE,
  'src/core/evidence-types.ts: PartialFailureReason': UNUSED_TYPE_IMPORT,
  'src/interaction/notification-overlay.ts: NotificationFrameEvidence': UNUSED_TYPE_IMPORT,
  'src/interaction/submission-probe.ts: probePageCandidates': UNUSED_IMPORT,
  'src/interaction/submission-probe.ts: PageProbeOutcome': UNUSED_TYPE_IMPORT,
  'src/orchestration/passive-session-close.ts: Page': UNUSED_TYPE_IMPORT,
  'src/orchestration/run-coordinator.ts: RunSummary': UNUSED_TYPE_IMPORT,
  'src/orchestration/run-coordinator.ts: auditPageOutcomeOf': UNUSED_IMPORT,
  'src/orchestration/run-coordinator.ts: RunSafetyTotals': UNUSED_TYPE_IMPORT,
  'src/safety/passive-request-guard.ts: MAX_GUARD_OOPIF_SESSIONS': UNUSED_CONSTANT,
  'src/safety/passive-request-guard.ts: PREFLIGHT_INITIATOR_RETENTION_MS': UNUSED_CONSTANT,
  'src/safety/passive-request-guard.ts: MAX_PREFLIGHT_INITIATORS': UNUSED_CONSTANT,
  'src/safety/passive-request-guard.ts: SCRIPT_INITIATOR_RETENTION_MS': UNUSED_CONSTANT,
  'src/safety/passive-request-guard.ts: MAX_SCRIPT_INITIATORS': UNUSED_CONSTANT,
  'src/safety/passive-request-guard.ts: MAX_FROZEN_FRAME_DOCUMENTS': UNUSED_CONSTANT,
  'src/safety/write-payload-policy.ts: BASE64_BYTES_PER_QUAD': UNUSED_CONSTANT,
  'src/worker/discovery-run.ts: AuthenticatedStorageState': UNUSED_TYPE_IMPORT,
  'src/worker/discovery-run.ts: hasViolation': UNUSED_IMPORT,
  'apps/local-ui/src/components/ReadCheckForm.tsx: formatCount': UNUSED_IMPORT,
  'apps/local-ui/src/display/catalog-coverage.ts: AuthSetupStoreRejectionReason': UNUSED_TYPE_IMPORT,
  'apps/local-ui/src/display/next-steps.ts: usesScenarios': UNUSED_IMPORT,
  'apps/local-ui/src/routes/profiles/$profileId.tsx: useId': UNUSED_IMPORT,
  'apps/local-ui/src/routes/profiles/$profileId.tsx: formatCount': UNUSED_IMPORT,
  'apps/local-ui/src/routes/read-checks/$profileId/$readCheckId.tsx: LOCAL_UI_TEXT': UNUSED_IMPORT,
  'apps/local-ui/src/server/credential-service.ts: ACTIVE_PROFILE_STATUS': UNUSED_IMPORT,
});

describe('unused value detector', () => {
  it('finds top-level declarations and imports that appear only once, and keeps exports and used names (control)', () => {
    const file = (code: string): Pick<SourceFile, 'code' | 'bare'> => scanSource(code);
    expect(unusedValuesOf(file([
      "import { a, b as c, d } from './x.js';",
      "import type { T } from './t.js';",
      "import * as ns from './n.js';",
      'const unusedValue = 1;',
      'function unusedFunction(): void {}',
      'type UnusedType = string;',
      'export const shown = d;',
      '// a, c, unusedValue in a comment',
      "const used = 'ns unusedValue';",
      'export const other = used;',
    ].join('\n')))).toEqual(['unusedValue', 'unusedFunction', 'UnusedType', 'a', 'c', 'T', 'ns']);
  });
});

describe('unused values in production code (Q44)', () => {
  const files = [...loadSourceFiles(), ...loadLocalUiSourceFiles()];

  it('src/ and apps/local-ui/src/ have no unused top-level value or import, except the closed list', () => {
    const stopwatch = startCpuStopwatch();
    const found = files.flatMap((file) => unusedValuesOf(file).map((name) => `${file.path}: ${name}`));
    expect({
      unused: found.filter((entry) => UNUSED_VALUE_EXCEPTIONS[entry] === undefined),
      unusedExceptions: unusedExclusionsOf(Object.keys(UNUSED_VALUE_EXCEPTIONS), found),
    }).toEqual({ unused: [], unusedExceptions: [] });
    expect(stopwatch.elapsedMs()).toBeLessThan(MAX_GATE_MS);
  });
});
