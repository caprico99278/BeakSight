/**
 * T44d（Task 44 の設計書 P2-1。設計の変更の履歴の T44d の行の案 (a)）: プロファイルの画面の「監査の負荷」（ページの上限・時間の上限・読み込みの間隔）。
 * - 値は、プロファイルが指す設定のファイルの値（`crawl-limits-functions.ts`）。画面から書くのは `local/targets/` の中のファイルだけ（ほかは案内だけ）。
 * - 「変更を確かめる」で、サーバが書くときと同じ確かめを行い（範囲は `validateConfig` と同じ。間隔は今の下限より短くできない）、誤りは欄ごとに出す。
 *   通れば確認のダイアログに、変える前と後の値（変えた項目だけ）、承認が外れるシナリオの数、途中の Run があれば再開されない旨を出す。
 * - 確定すると保存し（画面が見た中身のときだけ置き換える）、画面を読み直す。文言はカタログ。
 * - 欄が空のとき（数でない値。スキーマが数を求めるので送れない）だけは、送らずに欄に出す（値の範囲の確かめは、サーバだけが行う）。
 * - L14（設計書 `2026-11-09-beaksight-remove-limits-design.md` 6.1）: ページの上限と時間の上限は、空なら「指定なし」（上限なし）として送らない
 *   （サーバがファイルから除く）。値は「指定なし」と出す。読み込みの間隔は空にできない（サイトへの負荷の守り）。
 * - S1b（設計書 `2026-12-08-beaksight-sample-pages-design.md` 2.2）: 似た画面の読み方（全部読む・指定した場所の下は 1 件だけ読む）。場所の欄は、
 *   後者を選んだときだけ出す（1 行に 1 つ。読み方は `display/form-lines.ts`）。行は入れたまま送り、path へのそろえ方と確かめはサーバの 1 か所。
 *   誤りは、入れた行を添えて場所の欄に出す。「全部読む」なら読み方を送らない（サーバがファイルから除く）。
 */
import { useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Fragment, useState } from 'react';
import {
  TARGET_CRAWL_LIMIT_FIELDS,
  TARGET_CRAWL_SAMPLING_CHOICES,
  TARGET_CRAWL_SAMPLING_PROBLEMS,
  type TargetCrawlLimitField,
  type TargetCrawlLimitProblemCode,
  type TargetCrawlLimits,
  type TargetCrawlLimitsChangeFailure,
  type TargetCrawlSamplingChoice,
} from '../../../../src/config/target-config-draft.js';
import { formatCount, formatDuration, formatElapsedTime } from '../../../../src/presentation/format.js';
import {
  LOCAL_UI_AUDIT_TEXT,
  LOCAL_UI_CRAWL_LIMITS_TEXT,
  TARGET_CRAWL_LIMIT_PROBLEM_DESCRIPTIONS,
  TARGET_CRAWL_LIMITS_CHANGE_FAILURE_DESCRIPTIONS,
  TARGET_CRAWL_SAMPLING_PROBLEM_DESCRIPTIONS,
  listText,
  specifiedLimitText,
} from '../../../../src/presentation/messages.js';
import { linesOf, textOfLines } from '../display/form-lines';
import { closedListRejection, settleServerFunction, type ServerFunctionOutcome } from '../display/server-function-outcome';
import {
  previewCrawlLimitsFn,
  saveCrawlLimitsFn,
  type CrawlLimitsPanelView,
  type CrawlLimitsPreviewView,
} from '../server/crawl-limits-functions';
import { ConfirmDialog } from './ConfirmDialog';
import { FieldFrame } from './FieldFrame';
import { Notice } from './Notice';

const text = LOCAL_UI_CRAWL_LIMITS_TEXT;

/** 値の書式（ページの数、時間、間隔。開始の画面と同じ書式）。 */
const VALUE_TEXT: Readonly<Record<TargetCrawlLimitField, (value: number) => string>> = Object.freeze({
  maxPages: formatCount,
  maxRuntimeMs: formatElapsedTime,
  minNavigationIntervalMs: formatDuration,
});

/** 項目の名前（開始の画面の要点と同じ）。 */
const ITEM_LABEL: Readonly<Record<TargetCrawlLimitField, string>> = Object.freeze({
  maxPages: LOCAL_UI_AUDIT_TEXT.start.maxPages,
  maxRuntimeMs: LOCAL_UI_AUDIT_TEXT.start.maxRuntime,
  minNavigationIntervalMs: LOCAL_UI_AUDIT_TEXT.start.minNavigationInterval,
});

/** 欄が空のとき（送れない）に出す誤り（範囲の確かめはサーバ）。L14: ページの上限と時間の上限は、空なら「指定なし」（誤りにしない）。 */
const EMPTY_FIELD_PROBLEM: Readonly<Partial<Record<TargetCrawlLimitField, TargetCrawlLimitProblemCode>>> = Object.freeze({
  minNavigationIntervalMs: 'NOT_NON_NEGATIVE_INTEGER',
});

/** 値の書式（ないときは「指定なし」）。 */
const valueTextOf = (field: TargetCrawlLimitField, limits: TargetCrawlLimits): string => specifiedLimitText(limits[field], VALUE_TEXT[field]);

/** S1b: 似た画面の読み方（値がなければ「全部読む」）。 */
const samplingChoiceOf = (limits: TargetCrawlLimits): TargetCrawlSamplingChoice => limits.sampling?.mode ?? 'ALL';
/** S1b: 1 件だけ読む場所（`PATHS` のときだけ。ほかは空）。 */
const samplingPathsOf = (limits: TargetCrawlLimits | null): readonly string[] => (limits?.sampling?.mode === 'PATHS' ? limits.sampling.paths : []);
/** S1b: 1 件だけ読む場所の書式（ないときは「なし」）。 */
const samplingPathsTextOf = (limits: TargetCrawlLimits): string => {
  const paths = samplingPathsOf(limits);
  return paths.length === 0 ? text.sampling.noPaths : listText(paths);
};

const isFailure = closedListRejection(TARGET_CRAWL_LIMITS_CHANGE_FAILURE_DESCRIPTIONS);

type FieldValues = Readonly<Record<TargetCrawlLimitField, string>>;
/** 数の欄ごとの誤りと、場所の欄の誤り（入れた行を添えた文）。 */
interface FieldProblems {
  readonly fields: Partial<Record<TargetCrawlLimitField, TargetCrawlLimitProblemCode>>;
  readonly sampling: readonly string[];
}
const NO_PROBLEMS: FieldProblems = Object.freeze({ fields: {}, sampling: [] });
/** 拒まれた（拒否の値全体）か、要求が届かなかった（共通の読み方 `settleServerFunction`）。 */
type Failure = Exclude<ServerFunctionOutcome<unknown, { readonly reason: TargetCrawlLimitsChangeFailure }>, { kind: 'ACCEPTED' }>;
type Preview = Extract<CrawlLimitsPreviewView, { ok: true }>;

const fieldValuesOf = (limits: TargetCrawlLimits): FieldValues => ({
  maxPages: limits.maxPages === undefined ? '' : String(limits.maxPages),
  maxRuntimeMs: limits.maxRuntimeMs === undefined ? '' : String(limits.maxRuntimeMs),
  minNavigationIntervalMs: String(limits.minNavigationIntervalMs),
});

/** 応答の欄ごとの誤り（形の違う値は捨てる）。場所の行の誤りには、送った行 `sentRows` を添える。 */
const problemsOf = (value: unknown, sentRows: readonly string[]): FieldProblems => {
  if (typeof value !== 'object' || value === null || !Array.isArray((value as { problems?: unknown }).problems)) {
    return NO_PROBLEMS;
  }
  const fields: FieldProblems['fields'] = {};
  const sampling: string[] = [];
  for (const problem of (value as { problems: readonly unknown[] }).problems) {
    const { field, code, index } = (problem ?? {}) as { field?: unknown; code?: unknown; index?: unknown };
    if (TARGET_CRAWL_LIMIT_FIELDS.some((each) => each === field) && typeof code === 'string' && Object.hasOwn(TARGET_CRAWL_LIMIT_PROBLEM_DESCRIPTIONS, code)) {
      fields[field as TargetCrawlLimitField] = code as TargetCrawlLimitProblemCode;
    } else if (field === 'sampling' && TARGET_CRAWL_SAMPLING_PROBLEMS.some((each) => each === code)) {
      const description = TARGET_CRAWL_SAMPLING_PROBLEM_DESCRIPTIONS[code as keyof typeof TARGET_CRAWL_SAMPLING_PROBLEM_DESCRIPTIONS];
      const row = typeof index === 'number' ? sentRows[index] : undefined;
      sampling.push(row === undefined ? description : text.sampling.rowProblem(row, description));
    }
  }
  return { fields, sampling };
};

export function CrawlLimitsPanel({ view }: Readonly<{ view: CrawlLimitsPanelView }>) {
  const preview = useServerFn(previewCrawlLimitsFn);
  const save = useServerFn(saveCrawlLimitsFn);
  const router = useRouter();
  const [values, setValues] = useState<FieldValues>(view.limits === null ? { maxPages: '', maxRuntimeMs: '', minNavigationIntervalMs: '' } : fieldValuesOf(view.limits));
  const [samplingChoice, setSamplingChoice] = useState<TargetCrawlSamplingChoice>(view.limits === null ? 'ALL' : samplingChoiceOf(view.limits));
  const [samplingRows, setSamplingRows] = useState(textOfLines(samplingPathsOf(view.limits)));
  const [problems, setProblems] = useState<FieldProblems>(NO_PROBLEMS);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pending, setPending] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const { limits, minNavigationIntervalFloorMs: floorMs, targetConfigDigest } = view;

  if (view.state !== 'EDITABLE' || limits === null || floorMs === null || targetConfigDigest === null) {
    return (
      <section className="panel" data-testid="profile-crawl-limits">
        <h2 className="panel-heading">{text.heading}</h2>
        <dl className="facts">
          <dt>{text.targetConfigPath}</dt>
          <dd><code>{view.targetConfigPath}</code></dd>
          {limits === null ? null : TARGET_CRAWL_LIMIT_FIELDS.map((field) => (
            <Fragment key={field}>
              <dt>{ITEM_LABEL[field]}</dt>
              <dd>{valueTextOf(field, limits)}</dd>
            </Fragment>
          ))}
          {limits === null ? null : (
            <>
              <dt>{text.sampling.label}</dt>
              <dd>{text.sampling.choices[samplingChoiceOf(limits)]}</dd>
              {limits.sampling?.mode !== 'PATHS' ? null : (
                <>
                  <dt>{text.sampling.pathsItem}</dt>
                  <dd>{samplingPathsTextOf(limits)}</dd>
                </>
              )}
            </>
          )}
        </dl>
        {view.state === 'UNREADABLE'
          ? <p className="muted" data-testid="crawl-limits-unreadable">{text.unreadable}</p>
          : <p className="muted" data-testid="crawl-limits-not-editable">{text.notEditable}</p>}
      </section>
    );
  }

  const request = (entered: TargetCrawlLimits) => ({ data: { profileId: view.profileId, expectedTargetConfigDigest: targetConfigDigest, limits: entered } });

  /** 欄の値を確かめ、通ればダイアログを開く。 */
  const review = (): void => {
    setSaved(false);
    setFailure(null);
    const empty: FieldProblems['fields'] = {};
    for (const field of TARGET_CRAWL_LIMIT_FIELDS) {
      const value = values[field].trim();
      const problem = EMPTY_FIELD_PROBLEM[field];
      if (problem !== undefined && (value === '' || !Number.isFinite(Number(value)))) {
        empty[field] = problem;
      }
    }
    if (Object.keys(empty).length > 0) {
      setProblems({ fields: empty, sampling: [] });
      return;
    }
    const sentRows = linesOf(samplingRows);
    /** L14: 空の欄（ページの上限と時間の上限）は送らない（指定なし）。 */
    const optional = (field: 'maxPages' | 'maxRuntimeMs'): Partial<Record<typeof field, number>> =>
      (values[field].trim() === '' ? {} : { [field]: Number(values[field].trim()) });
    const entered: TargetCrawlLimits = {
      ...optional('maxPages'),
      ...optional('maxRuntimeMs'),
      minNavigationIntervalMs: Number(values.minNavigationIntervalMs.trim()),
      ...(samplingChoice === 'PATHS' ? { sampling: { mode: 'PATHS', paths: sentRows } } : {}),
      ...(samplingChoice === 'TEMPLATE' ? { sampling: { mode: 'TEMPLATE' } } : {}),
    };
    setBusy(true);
    void settleServerFunction<Preview, { readonly reason: TargetCrawlLimitsChangeFailure }>(preview(request(entered)), isFailure)
      .then((outcome) => {
        if (outcome.kind === 'ACCEPTED') {
          setProblems(NO_PROBLEMS);
          setPending(outcome.result);
          return;
        }
        if (outcome.kind === 'REJECTED') {
          setProblems(problemsOf(outcome.rejection, sentRows));
        }
        setFailure(outcome);
      })
      .finally(() => setBusy(false));
  };

  const hintOf = (field: TargetCrawlLimitField): string => {
    const current = text.currentValue(valueTextOf(field, limits));
    if (field !== 'minNavigationIntervalMs') {
      return `${current} ${text.emptyMeansNoLimit}`;
    }
    return floorMs > 0 ? `${current} ${text.intervalFloor(formatDuration(floorMs))}` : current;
  };

  return (
    <section className="panel" data-testid="profile-crawl-limits">
      <h2 className="panel-heading">{text.heading}</h2>
      <p className="muted">{text.body}</p>
      <dl className="facts">
        <dt>{text.targetConfigPath}</dt>
        <dd><code>{view.targetConfigPath}</code></dd>
      </dl>
      {failure === null ? null : (
        <Notice kind="critical" heading={text.rejectedHeading}>
          {failure.kind === 'REJECTED' ? (
            <div data-testid="crawl-limits-rejection" data-reason={failure.rejection.reason}>
              <p>{TARGET_CRAWL_LIMITS_CHANGE_FAILURE_DESCRIPTIONS[failure.rejection.reason].description}</p>
              <p>{TARGET_CRAWL_LIMITS_CHANGE_FAILURE_DESCRIPTIONS[failure.rejection.reason].action}</p>
            </div>
          ) : <p data-testid="crawl-limits-request-failed">{text.requestFailed}</p>}
        </Notice>
      )}
      {saved ? <Notice kind="positive"><p data-testid="crawl-limits-saved">{text.saved}</p></Notice> : null}
      <form
        className="form-grid"
        onSubmit={(event) => {
          event.preventDefault();
          review();
        }}
      >
        {TARGET_CRAWL_LIMIT_FIELDS.map((field) => {
          const problem = problems.fields[field];
          return (
            <FieldFrame key={field} label={text.fields[field]} hint={hintOf(field)} errors={problem === undefined ? [] : [TARGET_CRAWL_LIMIT_PROBLEM_DESCRIPTIONS[problem]]}>
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  className="input"
                  name={field}
                  type="number"
                  inputMode="numeric"
                  value={values[field]}
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                  onChange={(event) => setValues({ ...values, [field]: event.target.value })}
                />
              )}
            </FieldFrame>
          );
        })}
        <fieldset className="field-group" data-testid="crawl-limits-sampling">
          <legend className="field-group-heading">{text.sampling.label}</legend>
          {TARGET_CRAWL_SAMPLING_CHOICES.map((choice) => (
            <label key={choice} className="choice">
              <input type="radio" name="sampling" value={choice} checked={samplingChoice === choice} onChange={() => setSamplingChoice(choice)} />
              <span>{text.sampling.choices[choice]}</span>
            </label>
          ))}
        </fieldset>
        {samplingChoice === 'TEMPLATE' ? <p className="muted" data-testid="crawl-limits-template-hint">{text.sampling.templateHint}</p> : null}
        {samplingChoice === 'PATHS' ? (
          <FieldFrame label={text.sampling.paths} hint={text.sampling.pathsHint} errors={problems.sampling}>
            {({ id, describedBy, invalid }) => (
              <textarea
                id={id}
                className="input"
                name="samplingPaths"
                value={samplingRows}
                spellCheck={false}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                onChange={(event) => setSamplingRows(event.target.value)}
              />
            )}
          </FieldFrame>
        ) : null}
        <div className="button-row">
          <button type="submit" className="button" disabled={busy}>{busy && pending === null ? text.reviewing : text.review}</button>
        </div>
      </form>
      <ConfirmDialog
        open={pending !== null}
        title={text.dialog.title}
        body={text.dialog.body}
        confirmLabel={text.dialog.confirm}
        cancelLabel={text.dialog.cancel}
        confirmTone="primary"
        busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending === null) {
            return;
          }
          setBusy(true);
          void settleServerFunction(save(request(pending.after)), isFailure)
            .then((outcome) => {
              setPending(null);
              if (outcome.kind === 'ACCEPTED') {
                setSaved(true);
                return router.invalidate();
              }
              setFailure(outcome);
              return undefined;
            })
            .finally(() => setBusy(false));
        }}
      >
        {pending === null ? null : (
          <>
            <table data-testid="crawl-limits-changes">
              <thead>
                <tr>
                  <th scope="col">{text.dialog.item}</th>
                  <th scope="col">{text.dialog.before}</th>
                  <th scope="col">{text.dialog.after}</th>
                </tr>
              </thead>
              <tbody>
                {TARGET_CRAWL_LIMIT_FIELDS.filter((field) => pending.before[field] !== pending.after[field]).map((field) => (
                  <tr key={field} data-testid="crawl-limits-change-row" data-field={field}>
                    <th scope="row">{ITEM_LABEL[field]}</th>
                    <td>{valueTextOf(field, pending.before)}</td>
                    <td>{valueTextOf(field, pending.after)}</td>
                  </tr>
                ))}
                {samplingChoiceOf(pending.before) === samplingChoiceOf(pending.after) ? null : (
                  <tr data-testid="crawl-limits-change-row" data-field="sampling">
                    <th scope="row">{text.sampling.label}</th>
                    <td>{text.sampling.choices[samplingChoiceOf(pending.before)]}</td>
                    <td>{text.sampling.choices[samplingChoiceOf(pending.after)]}</td>
                  </tr>
                )}
                {samplingPathsTextOf(pending.before) === samplingPathsTextOf(pending.after) ? null : (
                  <tr data-testid="crawl-limits-change-row" data-field="samplingPaths">
                    <th scope="row">{text.sampling.pathsItem}</th>
                    <td>{samplingPathsTextOf(pending.before)}</td>
                    <td>{samplingPathsTextOf(pending.after)}</td>
                  </tr>
                )}
              </tbody>
            </table>
            {pending.approvedScenarioCount === 0 ? null : (
              <Notice kind="caution">
                <p data-testid="crawl-limits-approval">{text.approvalNotice(formatCount(pending.approvedScenarioCount))}</p>
              </Notice>
            )}
            <Notice kind="caution">
              <p data-testid="crawl-limits-resume">{text.resumeNotice}</p>
            </Notice>
          </>
        )}
      </ConfirmDialog>
    </section>
  );
}
