import { useState } from 'react';
import { createFileRoute, notFound, useNavigate, useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { formatDateTime } from '../../../../../../src/presentation/format.js';
import {
  LOCAL_UI_READ_CHECK_TEXT,
  LOCAL_UI_TEXT,
  READ_CHECK_DEFINITION_REJECTION_DESCRIPTIONS,
  READ_CHECK_TARGET_KIND_LABELS,
} from '../../../../../../src/presentation/messages.js';
import { AdvancedSettings } from '../../../components/AdvancedSettings';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { Notice } from '../../../components/Notice';
import { PageFrame, readChecksTrail } from '../../../components/PageFrame';
import { RequestFailedNotice } from '../../../components/RequestFailedNotice';
import { ReadCheckForm } from '../../../components/ReadCheckForm';
import { expectationText, parametersText } from '../../../display/read-checks';
import { closedListRejection, settleServerFunction } from '../../../display/server-function-outcome';
import {
  cancelReadCheckFn,
  readCheckPageFn,
  updateReadCheckFn,
  type ReadCheckCancelView,
} from '../../../server/read-check-functions';

/** READ の確かめの削除を拒んだ結果。読み方は共通の部品（`settleServerFunction`。D-03）。 */
type CancelRejection = Extract<ReadCheckCancelView, { ok: false }>;
const isCancelRejection = closedListRejection<CancelRejection['reason'], CancelRejection>(READ_CHECK_DEFINITION_REJECTION_DESCRIPTIONS);

export const Route = createFileRoute('/read-checks/$profileId/$readCheckId')({
  loader: async ({ params }) => {
    const page = await readCheckPageFn({ data: { profileId: params.profileId } });
    const definition = page?.definitions.find((view) => view.readCheckId === params.readCheckId) ?? null;
    if (page === null || definition === null) {
      throw notFound();
    }
    return { page, definition };
  },
  component: EditReadCheckPage,
});

const text = LOCAL_UI_READ_CHECK_TEXT;

/**
 * READ の確かめの定義を変える・削除する（Task 27 の設計書 4.5、4.7。T27f）。変更は、画面が読んだ版と保存されている版が同じときだけ（違えば
 * `READ_CHECK_REVISION_CONFLICT` を出す）。対象の候補が最後の発見の結果になければ、変えられない（削除はできる）。削除は確かめのダイアログの後。
 */
function EditReadCheckPage() {
  const { page, definition } = Route.useLoaderData();
  const update = useServerFn(updateReadCheckFn);
  const cancel = useServerFn(cancelReadCheckFn);
  const navigate = useNavigate();
  const router = useRouter();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeRejection, setRemoveRejection] = useState<CancelRejection | null>(null);
  const [removeRequestFailed, setRemoveRequestFailed] = useState(false);
  const { profile } = page;
  const backToList = (notice: 'saved' | 'removed'): void => {
    void router.invalidate().then(() =>
      navigate({ to: '/read-checks/$profileId', params: { profileId: profile.profileId }, search: { notice } }));
  };

  return (
    <PageFrame title={text.pages.editReadCheck} trail={readChecksTrail(profile.profileId)}>
      {/* PL-5 の修正の 1 回目（設計書 3 章の 1）: 要点のパネル（直す欄と、主のボタン「保存」1 つ）。 */}
      <section className="panel" data-testid="read-check-edit-summary">
        <h2 className="panel-heading">{text.formHeading}</h2>
        {!page.editable ? (
          <Notice kind="caution">
            <p data-testid="read-check-retired">{page.eligible ? text.retired : text.notEligible}</p>
          </Notice>
        ) : definition.targetKind === 'CANDIDATE' && definition.candidate === null ? (
          <Notice kind="caution">
            <p data-testid="read-check-candidate-missing">{text.candidateMissing}</p>
          </Notice>
        ) : (
          <ReadCheckForm
            target={definition.candidate === null
              ? { kind: 'PAGE', pagePaths: page.pagePaths, initialPath: definition.targetPagePath ?? '' }
              : { kind: 'CANDIDATE', candidate: definition.candidate }}
            form={page.form}
            initial={{ parameters: definition.definition.parameters, expectations: definition.definition.expectations }}
            onSave={(changed) => update({ data: { readCheckId: definition.readCheckId, expectedRevision: definition.revision, definition: changed } })}
            onSaved={() => backToList('saved')}
            onReload={() => {
              void router.invalidate();
            }}
          />
        )}
      </section>
      {/* 3 章の 1: 詳しい内容 1 つ（今の定義と、削除。何回目の変更かは出さない）。 */}
      <section className="panel">
        <AdvancedSettings testId="read-check-advanced" openRequested={removeRejection !== null || removeRequestFailed}>
        <dl className="facts" data-testid="read-check-current" data-revision={String(definition.revision)}>
          <dt>{text.page.target}</dt>
          <dd data-testid="read-check-current-target" data-target-kind={definition.targetKind}>
            {READ_CHECK_TARGET_KIND_LABELS[definition.targetKind]}
            {definition.targetPagePath === null ? null : <>{' '}<code>{definition.targetPagePath}</code></>}
          </dd>
          <dt>{text.columns.updatedAt}</dt>
          <dd>{formatDateTime(definition.updatedAt)}</dd>
          <dt>{text.columns.parameters}</dt>
          <dd>{parametersText(definition.definition.parameters)}</dd>
          <dt>{text.columns.expectations}</dt>
          <dd>
            <ul>
              {definition.definition.expectations.map((expectation, index) => <li key={String(index)}>{expectationText(expectation)}</li>)}
            </ul>
          </dd>
        </dl>
        {removeRejection === null ? null : (
          <Notice kind="critical" heading={text.removeRejectedHeading}>
            <p data-testid="read-check-remove-rejection" data-reason={removeRejection.reason}>
              {READ_CHECK_DEFINITION_REJECTION_DESCRIPTIONS[removeRejection.reason].description}
            </p>
            <p>{READ_CHECK_DEFINITION_REJECTION_DESCRIPTIONS[removeRejection.reason].action}</p>
          </Notice>
        )}
        {removeRequestFailed ? <RequestFailedNotice testId="read-check-remove-request-failed" /> : null}
        <button type="button" className="button button--danger" data-testid="read-check-remove" onClick={() => setDialogOpen(true)}>
          {text.remove}
        </button>
        </AdvancedSettings>
        <ConfirmDialog
          open={dialogOpen}
          title={text.removeDialog.title}
          body={text.removeDialog.body}
          confirmLabel={text.removeDialog.confirm}
          cancelLabel={text.removeDialog.cancel}
          confirmTone="danger"
          busy={removing}
          onCancel={() => setDialogOpen(false)}
          onConfirm={() => {
            setRemoving(true);
            void settleServerFunction<Extract<ReadCheckCancelView, { ok: true }>, CancelRejection>(
              cancel({ data: { readCheckId: definition.readCheckId, expectedRevision: definition.revision } }),
              isCancelRejection,
            )
              .then((outcome) => {
                setDialogOpen(false);
                setRemoveRejection(outcome.kind === 'REJECTED' ? outcome.rejection : null);
                setRemoveRequestFailed(outcome.kind === 'REQUEST_FAILED');
                if (outcome.kind === 'ACCEPTED') {
                  backToList('removed');
                }
              })
              .finally(() => setRemoving(false));
          }}
        />
      </section>
    </PageFrame>
  );
}
