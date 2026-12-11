import { useEffect, useRef, useState } from 'react';
import { formatInteger } from '../../../../src/presentation/format.js';
import { LOCAL_UI_AUDIT_TEXT } from '../../../../src/presentation/messages.js';
import { clickDownloadLinksInOrder } from '../display/download-all';

/** 作った非表示の iframe を、画面から外す。 */
const removeFrames = (frames: HTMLIFrameElement[]): void => {
  for (const frame of frames.splice(0)) {
    frame.remove();
  }
};

/**
 * DLALL（設計書 `2026-11-24-beaksight-job-artifacts-download-all-design.md` 2 章と設計変更履歴）: 「できたファイル」の一覧の全部を、一覧の順に
 * 1 つずつ別のファイルとしてダウンロードするボタン。一覧に 2 つ以上あるときだけ出す。押した後は、始めた数の 1 行を出す。
 * DEF-406（設計変更履歴 2026-12-04）: 各ファイルは、今のリンクと同じ `href` を `src` にした、ファイルごとの非表示の iframe で取り出す（1 つのフレームで
 * 続けて始められるダウンロードの上限に当たらない）。前に作った iframe は、次に押したときと、部品が画面から外れるときに片づける。
 */
export function DownloadAllArtifacts({ hrefs }: Readonly<{ hrefs: readonly string[] }>) {
  const [startedCount, setStartedCount] = useState<number | null>(null);
  const frames = useRef<HTMLIFrameElement[]>([]);
  useEffect(() => {
    const created = frames.current;
    return () => removeFrames(created);
  }, []);
  if (hrefs.length < 2) {
    return null;
  }
  const text = LOCAL_UI_AUDIT_TEXT.job;
  const onClick = (): void => {
    removeFrames(frames.current);
    clickDownloadLinksInOrder(hrefs, (href) => {
      const frame = document.createElement('iframe');
      frame.hidden = true;
      frame.src = href;
      document.body.append(frame);
      frames.current.push(frame);
    });
    setStartedCount(hrefs.length);
  };
  return (
    <>
      <p>
        <button type="button" className="button" data-testid="job-artifacts-download-all" onClick={onClick}>
          {text.downloadAll}
        </button>
      </p>
      {startedCount === null ? null : <p className="muted" role="status">{text.downloadAllStarted(formatInteger(startedCount))}</p>}
    </>
  );
}
