import { useState, type ReactNode } from 'react';
import { Link, createFileRoute, notFound, useNavigate, useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
// PRE42-CC 組 UI-K2（CC-113）: 期待の種類の値は、純粋な core の owner から読む（文字列で比べない）。
import { DETAIL_FIELD_EQUALS_EXPECTATION_KIND } from '../../../../../../src/core/read-check-expectation-kinds.js';
import { formatCount, formatDateTime } from '../../../../../../src/presentation/format.js';
import {
  LOCAL_UI_DISCOVERY_TEXT,
  LOCAL_UI_JOB_NEXT_STEPS,
  LOCAL_UI_READ_CHECK_TEXT,
  LOCAL_UI_TEXT,
  LOCAL_UI_WRITE_STAGE_TEXT,
  READ_CHECK_DETAIL_DESCRIPTIONS,
  READ_CHECK_TARGET_KIND_LABELS,
  READ_EXPECTATION_UNDETERMINED_REASON_DESCRIPTIONS,
  READ_ROW_SOURCE_LABELS,
  listText,
} from '../../../../../../src/presentation/messages.js';
import { Notice } from '../../../components/Notice';
import { PageFrame, siteTrail } from '../../../components/PageFrame';
import { RequestFailedNotice } from '../../../components/RequestFailedNotice';
import { AdvancedSettings } from '../../../components/AdvancedSettings';
import { StartReasonDetails } from '../../../components/StartReasonDetails';
import {
  readCheckEndReasonDisplay,
  readCheckResultDisplay,
  toneClass,
} from '../../../display/labels';
import { expectationText, parametersText } from '../../../display/read-checks';
import { closedSearchValueOf, isClosedSearchValue } from '../../../display/search-values';
import { isAuditJobStartRejection, type AuditJobStartRejection } from '../../../display/audit-job-start-rejection';
import { settleServerFunction } from '../../../display/server-function-outcome';
import type { AuditJobStartView } from '../../../server/audit-job-functions';
import {
  readCheckPageFn,
  startReadCheckFn,
  type ReadCheckCandidateView,
  type ReadCheckDefinitionView,
  type ReadCheckPageView,
  type ReadExpectationResultView,
} from '../../../server/read-check-functions';

/** 保存と削除の後に出す知らせ（URL の search で渡す。値は閉じた一覧）。 */
const NOTICES = Object.freeze(['saved', 'removed'] as const);
type ReadCheckNotice = (typeof NOTICES)[number];
const isReadCheckNotice = (value: unknown): value is ReadCheckNotice => isClosedSearchValue(NOTICES, value);

export const Route = createFileRoute('/read-checks/$profileId/')({
  validateSearch: (search: Record<string, unknown>): { notice?: ReadCheckNotice } =>
    (isReadCheckNotice(search['notice']) ? { notice: search['notice'] } : {}),
  loader: async ({ params }) => {
    const page = await readCheckPageFn({ data: { profileId: params.profileId } });
    if (page === null) {
      throw notFound();
    }
    return page;
  },
  component: ReadChecksPage,
});

const text = LOCAL_UI_READ_CHECK_TEXT;

const NOTICE_TEXT: Readonly<Record<ReadCheckNotice, string>> = Object.freeze({ saved: text.saved, removed: text.removed });

/** 候補の画面と送信先の表示（Origin を示すときは、Origin と path）。 */
const pageTextOf = (candidate: ReadCheckCandidateView, showOrigins: boolean): string =>
  `${showOrigins ? candidate.pageOrigin : ''}${candidate.pagePath}`;
const actionTextOf = (candidate: ReadCheckCandidateView, showOrigins: boolean): string =>
  (candidate.actionPath === null ? LOCAL_UI_DISCOVERY_TEXT.noAction : `${showOrigins ? candidate.actionOrigin ?? '' : ''}${candidate.actionPath}`);

/**
 * T37d: 定義の対象の表示（候補を読む定義は候補の画面、画面を読む定義は画面の path。候補が最後の発見の結果にない定義は、その旨）。画面の path の Origin は
 * 開始の URL の Origin なので示さない。
 */
const definitionTargetOf = (definition: ReadCheckDefinitionView, showOrigins: boolean): ReactNode => {
  if (definition.targetPagePath !== null) {
    return <code>{definition.targetPagePath}</code>;
  }
  return definition.candidate === null
    ? <span className={toneClass('caution')}>{text.candidateMissing}</span>
    : <code>{pageTextOf(definition.candidate, showOrigins)}</code>;
};

/** 期待 1 件の結果の要約（照らした項目と取れた値）。 */
const expectationResultText = (view: ReadExpectationResultView): string => {
  const parts = [expectationText(view.expectation), readCheckResultDisplay(view.result).label];
  if (view.observedRowCount !== null) {
    parts.push(text.observedRowCount(formatCount(view.observedRowCount), view.rowSource === null ? '' : READ_ROW_SOURCE_LABELS[view.rowSource]));
  }
  if (view.found !== null) {
    parts.push(view.found ? text.found : text.notFound);
  }
  if (view.expectation.kind === DETAIL_FIELD_EQUALS_EXPECTATION_KIND) {
    parts.push(view.observedValue === null ? text.observedNone : text.observedValue(JSON.stringify(view.observedValue)));
  }
  if (view.undeterminedReason !== null) {
    parts.push(READ_EXPECTATION_UNDETERMINED_REASON_DESCRIPTIONS[view.undeterminedReason]);
  }
  return listText(parts);
};

/** 結果の欄（ジョブごと。定義ごとの結果、詳しい理由、期待ごとの結果の要約、`read-evidence.json` へのリンク）。 */
function Results({ page }: Readonly<{ page: ReadCheckPageView }>) {
  const columns = text.resultColumns;
  return (
    <section data-testid="read-check-results">
      <h3>{text.resultsHeading}</h3>
      {page.results.length === 0 ? <p data-testid="read-check-no-results">{text.noResults}</p> : page.results.map((job) => (
        <section key={job.jobId} data-testid="read-check-job" data-job-id={job.jobId}>
          <h3>
            <Link to="/jobs/$jobId" params={{ jobId: job.jobId }}>{text.resultsJob(formatDateTime(job.recordedAt))}</Link>
          </h3>
          <dl className="facts">
            <dt>{text.recordedAt}</dt>
            <dd>{formatDateTime(job.recordedAt)}</dd>
            {job.endReason === null ? null : (
              <>
                <dt>{text.endReason}</dt>
                {/* DEF-136: 止まった理由と、次にすること（カタログの説明）。 */}
                <dd data-testid="read-check-end-reason" data-reason={job.endReason}>
                  {readCheckEndReasonDisplay(job.endReason).label}
                  {readCheckEndReasonDisplay(job.endReason).description === null ? null : (
                    <p className="muted">{readCheckEndReasonDisplay(job.endReason).description}</p>
                  )}
                  {/* T44e（Task 44 の設計書 P2-7）: 次にできること（カタログ。ジョブの画面と同じ文）。 */}
                  {LOCAL_UI_JOB_NEXT_STEPS.readCheckEndReasons[job.endReason] === null ? null : (
                    <p data-testid="read-check-end-reason-next">{LOCAL_UI_JOB_NEXT_STEPS.readCheckEndReasons[job.endReason]}</p>
                  )}
                </dd>
              </>
            )}
          </dl>
          {job.evidenceHref === null ? <p>{text.evidenceUnavailable}</p> : (
            <p>
              <a href={job.evidenceHref} download data-testid="read-check-evidence">{text.openEvidence}</a>
            </p>
          )}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{columns.definition}</th>
                  <th scope="col">{text.page.targetHeading}</th>
                  <th scope="col">{columns.revision}</th>
                  <th scope="col">{columns.result}</th>
                  <th scope="col">{columns.detail}</th>
                  <th scope="col">{columns.httpStatus}</th>
                  <th scope="col">{columns.expectations}</th>
                </tr>
              </thead>
              <tbody>
                {job.results.map((result) => {
                  const display = readCheckResultDisplay(result.result);
                  const definition = page.definitions.find((view) => view.readCheckId === result.readCheckId);
                  return (
                    <tr
                      key={result.readCheckId}
                      data-testid="read-check-result"
                      data-job-id={job.jobId}
                      data-read-check-id={result.readCheckId}
                      data-result={result.result}
                      data-detail={result.detail ?? ''}
                      data-target-kind={result.targetKind ?? ''}
                    >
                      <th scope="row" className="cell-break">
                        {result.targetPagePath !== null
                          ? <code>{result.targetPagePath}</code>
                          : definition === undefined || definition.candidate === null
                            ? text.definitionRemoved
                            : <code>{pageTextOf(definition.candidate, page.showOrigins)}</code>}
                      </th>
                      <td className="nowrap">{result.targetKind === null ? LOCAL_UI_DISCOVERY_TEXT.noFlags : READ_CHECK_TARGET_KIND_LABELS[result.targetKind]}</td>
                      <td className="nowrap">{LOCAL_UI_TEXT.profileForm.revisionText(result.readCheckRevision)}</td>
                      <td>
                        <span className={toneClass(display.tone)}>{display.label}</span>
                        {display.description === null ? null : <p className="muted">{display.description}</p>}
                      </td>
                      <td>{result.detail === null ? LOCAL_UI_DISCOVERY_TEXT.noFlags : READ_CHECK_DETAIL_DESCRIPTIONS[result.detail]}</td>
                      <td>{result.httpStatus === null ? LOCAL_UI_DISCOVERY_TEXT.noFlags : String(result.httpStatus)}</td>
                      <td>
                        {result.expectations.length === 0 ? LOCAL_UI_DISCOVERY_TEXT.noFlags : (
                          <ul>
                            {result.expectations.map((expectation, index) => (
                              <li key={String(index)} data-result={expectation.result}>{expectationResultText(expectation)}</li>
                            ))}
                          </ul>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {job.notExecuted.length === 0 ? null : (
            <>
              <h4>{text.notExecuted}</h4>
              <ul>
                {job.notExecuted.map((check) => (
                  <li key={check.readCheckId} data-read-check-id={check.readCheckId}>{readCheckEndReasonDisplay(check.reason).label}</li>
                ))}
              </ul>
            </>
          )}
        </section>
      ))}
    </section>
  );
}

/**
 * READ の確かめ（Task 27 の設計書 4.5、4.7。T27f）。プロファイルの詳細から開く。「READ を確かめる」（`READ_CHECK` のジョブ。始められない理由を出し、
 * 始められないときはボタンを出さない）、定義の一覧（送る値と期待。変更と削除は定義の画面）、READ の候補（定義を作る）、結果（定義ごと）。
 */
function ReadChecksPage() {
  const page = Route.useLoaderData();
  const { notice: rawNotice } = Route.useSearch();
  // MI-C2 項目 19: ルータは根の生の search も子へ渡すので、知らせの値は描く前に閉じた一覧でもう一度確かめる（`display/search-values.ts`）。
  const notice = closedSearchValueOf(NOTICES, rawNotice);
  const start = useServerFn(startReadCheckFn);
  const navigate = useNavigate();
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [rejection, setRejection] = useState<AuditJobStartRejection | null>(null);
  const [requestFailed, setRequestFailed] = useState(false);
  const { profile } = page;
  const columns = text.columns;

  return (
    <PageFrame title={text.pages.readChecks} trail={siteTrail(profile.profileId)}>
      {/* PL-5（設計書 3 章の 1、8 章）: 要点のパネル（見るだけの確かめの数、ふだんの流れの外の画面であること、主のボタン「見るだけの確かめを始める」）。 */}
      <section className="panel" data-testid="read-check-summary">
      <h2 className="panel-heading">{LOCAL_UI_WRITE_STAGE_TEXT.summaryHeading}</h2>
      {notice === undefined ? null : (
        <Notice kind="positive">
          <p data-testid="read-check-notice" data-notice={notice}>{NOTICE_TEXT[notice]}</p>
        </Notice>
      )}
      <p data-testid="read-check-count">
        {page.definitions.length === 0 ? LOCAL_UI_WRITE_STAGE_TEXT.readChecks.none : LOCAL_UI_WRITE_STAGE_TEXT.readChecks.count(formatCount(page.definitions.length))}
      </p>
      <p data-testid="read-check-optional">{LOCAL_UI_WRITE_STAGE_TEXT.readChecks.optional}</p>

      {page.eligible ? null : (
        <Notice kind="caution">
          <p data-testid="read-check-not-eligible">{text.notEligible}</p>
        </Notice>
      )}
      {page.eligible && !page.editable ? (
        <Notice kind="caution">
          <p data-testid="read-check-retired">{text.retired}</p>
        </Notice>
      ) : null}

      <div>
        <p data-testid="read-check-guidance">{text.guidance}</p>
        {page.start.blocker === null ? (
          <>
            {rejection === null ? null : (
              <Notice kind="critical" heading={text.rejectedHeading}>
                <StartReasonDetails
                  profileId={profile.profileId}
                  reason={rejection.reason}
                  errorCodes={rejection.errorCodes}
                  configError={null}
                  authSetupErrors={rejection.authSetupErrors}
                  nextAllowedAt={rejection.nextAllowedAt ?? null}
                  showLoginCheckLink
                />
                <div className="button-row">
                  <button type="button" className="button" onClick={() => void router.invalidate().then(() => setRejection(null))}>
                    {LOCAL_UI_TEXT.reload}
                  </button>
                </div>
              </Notice>
            )}
            {requestFailed ? <RequestFailedNotice testId="read-check-start-request-failed" /> : null}
            <form
              className="form-grid"
              onSubmit={(event) => {
                event.preventDefault();
                setSubmitting(true);
                setRequestFailed(false);
                void settleServerFunction<Extract<AuditJobStartView, { ok: true }>, AuditJobStartRejection>(
                  start({ data: { profileId: profile.profileId, expectedRevision: profile.revision } }),
                  isAuditJobStartRejection,
                )
                  .then((outcome) => {
                    setRejection(outcome.kind === 'REJECTED' ? outcome.rejection : null);
                    setRequestFailed(outcome.kind === 'REQUEST_FAILED');
                    return outcome.kind === 'ACCEPTED' ? navigate({ to: '/jobs/$jobId', params: { jobId: outcome.result.jobId } }) : undefined;
                  })
                  .finally(() => setSubmitting(false));
              }}
            >
              <div className="button-row">
                <button type="submit" className="button button--primary" disabled={submitting} data-testid="read-check-start">
                  {submitting ? text.submitting : text.submit}
                </button>
              </div>
            </form>
          </>
        ) : (
          <Notice kind="critical" heading={text.cannotStartHeading}>
            <StartReasonDetails
              profileId={profile.profileId}
              reason={page.start.blocker}
              errorCodes={page.start.errorCodes}
              configError={page.configError}
              authSetupErrors={page.start.authSetupErrors}
              nextAllowedAt={page.start.nextAllowedAt}
              showLoginCheckLink
            />
          </Notice>
        )}
      </div>
      </section>

      {/* 3 章の 1: 詳しい内容 1 つ（定義の一覧、作れる候補、結果）。 */}
      <section className="panel">
      <AdvancedSettings testId="read-check-advanced">
      <section data-testid="read-check-definitions">
        <h3>{text.definitionsHeading}</h3>
        <p className="muted">{text.definitionCount(formatCount(page.definitions.length))}</p>
        <p className="muted">{text.valuesNote}</p>
        {page.editable ? (
          <p>
            <Link
              to="/read-checks/$profileId/new"
              params={{ profileId: profile.profileId }}
              search={{ target: 'PAGE' }}
              className="button"
              data-testid="read-check-create-page"
            >
              {text.page.create}
            </Link>
          </p>
        ) : null}
        {page.definitions.length === 0 ? <p data-testid="read-check-no-definitions">{text.noDefinitions}</p> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{columns.page}</th>
                  <th scope="col">{text.page.targetHeading}</th>
                  <th scope="col">{columns.parameters}</th>
                  <th scope="col">{columns.expectations}</th>
                  <th scope="col">{columns.updatedAt}</th>
                  <th scope="col">{columns.operations}</th>
                </tr>
              </thead>
              <tbody>
                {page.definitions.map((definition) => (
                  <tr
                    key={definition.readCheckId}
                    data-testid="read-check-definition"
                    data-read-check-id={definition.readCheckId}
                    data-target-kind={definition.targetKind}
                  >
                    <th scope="row" className="cell-break">
                      {definitionTargetOf(definition, page.showOrigins)}
                    </th>
                    <td className="nowrap">{READ_CHECK_TARGET_KIND_LABELS[definition.targetKind]}</td>
                    <td className="cell-break" data-testid="read-check-definition-parameters">{parametersText(definition.definition.parameters)}</td>
                    <td className="cell-break">
                      <ul>
                        {definition.definition.expectations.map((expectation, index) => <li key={String(index)}>{expectationText(expectation)}</li>)}
                      </ul>
                    </td>
                    <td className="nowrap">{formatDateTime(definition.updatedAt)}</td>
                    <td className="nowrap">
                      <Link
                        to="/read-checks/$profileId/$readCheckId"
                        params={{ profileId: profile.profileId, readCheckId: definition.readCheckId }}
                        data-testid="read-check-edit"
                      >
                        {page.editable ? text.edit : text.remove}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section data-testid="read-check-candidates">
        <h3>{text.candidatesHeading}</h3>
        <p className="muted">{text.candidatesNote}</p>
        {page.candidates.length === 0 ? <p data-testid="read-check-no-candidates">{text.noCandidates}</p> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{columns.page}</th>
                  <th scope="col">{columns.action}</th>
                  <th scope="col">{columns.submitterWords}</th>
                  <th scope="col">{columns.operations}</th>
                </tr>
              </thead>
              <tbody>
                {page.candidates.map((candidate) => (
                  <tr key={candidate.identityDigest} data-testid="read-check-candidate" data-digest={candidate.identityDigest}>
                    <th scope="row" className="cell-break"><code>{pageTextOf(candidate, page.showOrigins)}</code></th>
                    <td className="cell-break"><code>{actionTextOf(candidate, page.showOrigins)}</code></td>
                    <td>{LOCAL_UI_DISCOVERY_TEXT.submitterWordsValue(candidate.submitterWords)}</td>
                    <td>
                      {page.editable ? (
                        <Link
                          to="/read-checks/$profileId/new"
                          params={{ profileId: profile.profileId }}
                          search={{ candidate: candidate.identityDigest }}
                          data-testid="read-check-create"
                        >
                          {text.create}
                        </Link>
                      ) : LOCAL_UI_DISCOVERY_TEXT.noFlags}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Results page={page} />
      </AdvancedSettings>
      </section>
    </PageFrame>
  );
}
