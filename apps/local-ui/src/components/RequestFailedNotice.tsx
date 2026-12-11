/**
 * D-03: 画面の操作の Server Function の呼び出しが届かなかった（共通の読み方 `settleServerFunction` の `REQUEST_FAILED`）ときの 1 行。
 * `testId` は操作ごと（`<操作>-request-failed`）。文はカタログ（`LOCAL_UI_TEXT.requestFailed`）。
 */
import { LOCAL_UI_TEXT } from '../../../../src/presentation/messages.js';
import { Notice } from './Notice';

export function RequestFailedNotice({ testId }: Readonly<{ testId: string }>) {
  return (
    <Notice kind="critical">
      <p data-testid={testId} data-reason="REQUEST_FAILED">{LOCAL_UI_TEXT.requestFailed}</p>
    </Notice>
  );
}
