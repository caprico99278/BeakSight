import { LOCAL_UI_AUDIT_TEXT } from '../../../../src/presentation/messages.js';
import { bundlePartLabelOf } from '../display/bundle-part-label';
import type { JobArtifactView } from '../server/artifact-files';
import { DownloadAllArtifacts } from './DownloadAllArtifacts';

/**
 * サイトの画面の要点の、前回の点検の ChatGPT に渡すまとめファイルのリンク（DEF-202。分けたときは全部の部。AUD-1d）。
 * DLALL-2（設計書 `2026-11-24-beaksight-job-artifacts-download-all-design.md` の設計変更履歴 2026-12-04）: 一覧の上に、作業の画面と同じ
 * 「まとめてダウンロードする」を置く（一覧の順。2 つ以上のときだけ出る）。
 */
export function SummaryBundleDownloads({ bundles }: Readonly<{ bundles: readonly Pick<JobArtifactView, 'href' | 'part'>[] }>) {
  return (
    <>
      <DownloadAllArtifacts hrefs={bundles.map(({ href }) => href)} />
      {bundles.map((bundle) => (
        <p key={bundle.href}>
          <a href={bundle.href} download data-testid="profile-bundle-download">
            {bundle.part === undefined ? LOCAL_UI_AUDIT_TEXT.job.downloadBundle : bundlePartLabelOf(bundle.part)}
          </a>
        </p>
      ))}
    </>
  );
}
