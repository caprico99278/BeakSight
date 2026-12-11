import type { MainFrameLoadObservation } from '../../browser/main-frame-load.js';
import type { NavigationPacer } from '../../crawl/navigation-pacer.js';
import { siteUnavailabilityOf, siteUnavailableDetail, type SiteUnavailabilityStage } from '../site-availability.js';

// A-02: 巡回の robots.txt と sitemap.xml の取得（Run Coordinator の `#collectCrawlSiteMetadata`）に渡す、包んだ間隔の待ちと読み込みの観測の受け口。

/** robots.txt と sitemap.xml の取得の段階（サイトの不調の詳細の `<段階>`。サイトが応答しないときに Run を止める設計書 3.1）。 */
const SITE_METADATA_STAGE: Extract<SiteUnavailabilityStage, 'site-metadata'> = 'site-metadata';

/**
 * サイトの不調を検知したため、robots.txt と sitemap.xml の次のファイルを読み込まなかった（サイトが応答しないときに Run を止める設計書 3.1）。
 * `siteMetadataNavigationHooks` の包んだ間隔の待ちが投げる。`collectSiteMetadata` は、そのファイルを読み込まずに `FAILED` にする。
 */
class SiteMetadataNavigationSkippedError extends Error {
  constructor(unavailableDetail: string) {
    super(`site metadata navigation was not started after the site unavailability: ${unavailableDetail}`);
    this.name = 'SiteMetadataNavigationSkippedError';
  }
}

/**
 * Q11 の候補 11: 止める印が付いたため、robots.txt と sitemap.xml の次のファイルを読み込まなかった。`siteMetadataNavigationHooks` の包んだ間隔の待ちが
 * 投げる。`collectSiteMetadata` は、そのファイルを読み込まずに `FAILED` にする（その結果は Run に残さない）。
 */
class SiteMetadataNavigationStoppedError extends Error {
  constructor() {
    super('site metadata navigation was not started after the stop signal');
    this.name = 'SiteMetadataNavigationStoppedError';
  }
}

/**
 * robots.txt と sitemap.xml の取得（`collectSiteMetadata`）に渡す、包んだ間隔の待ちと、読み込みの観測の受け口（サイトが応答しないときに Run を
 * 止める設計書 3.1）。
 * - 受け口（`afterNavigation`）: 観測を `siteUnavailabilityOf` で判定し、最初の不調の詳細（`siteUnavailableDetail(null, 'site-metadata', <判定>)`。
 *   例: `site-metadata:TIMEOUT`）だけを残す。
 * - 包んだ間隔の待ち（`beforeNavigation`）: 不調を残していれば、待たずに `SiteMetadataNavigationSkippedError` を投げる（次のファイルを
 *   読み込ませない）。残していなければ、Run で1つの pacer の待ちを、起点を残さない種類（`SITE_FILE`。P03）で呼ぶ（サイトへの負荷の制御の設計書 4.1）。
 * - `unavailableDetail()`: 残した不調の詳細。不調を検知していなければ `null`。
 * - Q11 の候補 11: 包んだ間隔の待ちは、待ちの前と後に止める印（`stopRequested`）も確かめ、付いていれば `SiteMetadataNavigationStoppedError` を投げる
 *   （そのファイルを読み込ませない）。待ちは `waitUntilNextNavigationDue`（読み込みとして記録しない）で行い、印がなければ `beforeNavigation` で読み込みを
 *   記録する（印のために読み込まなかったファイルを、読み込みの回数に数えない）。`stoppedBeforeNavigation()` は、印のため読み込まなかったファイルがあったか。
 */
export function siteMetadataNavigationHooks(pacer: NavigationPacer, stopRequested: () => boolean): {
  readonly beforeNavigation: () => Promise<number>;
  readonly afterNavigation: (observation: MainFrameLoadObservation) => void;
  readonly unavailableDetail: () => string | null;
  readonly stoppedBeforeNavigation: () => boolean;
} {
  let detail: string | null = null;
  let stopped = false;
  const throwIfStopRequested = (): void => {
    if (stopRequested()) {
      stopped = true;
      throw new SiteMetadataNavigationStoppedError();
    }
  };
  return {
    beforeNavigation: async () => {
      if (detail !== null) {
        throw new SiteMetadataNavigationSkippedError(detail);
      }
      throwIfStopRequested();
      // 間隔の待ちは、読み込みとして記録しない口で先に待つ。待つ間に印が付いたら、読み込みを記録せずに投げる（印の後に読み込みを数えない）。
      // 残った予約は使われない（印の後は、この実行でページを始めず、metadata の次のファイルもない）。
      // P03: robots.txt・sitemap.xml は間隔の起点を残さない読み込み（`SITE_FILE`）。この後の読み込みは、これらを待たない。
      const dueWaitMs = await pacer.waitUntilNextNavigationDue(undefined, 'SITE_FILE');
      throwIfStopRequested();
      return dueWaitMs + await pacer.beforeNavigation(undefined, 'SITE_FILE');
    },
    afterNavigation: (observation) => {
      if (detail !== null) {
        return;
      }
      const unavailability = siteUnavailabilityOf(observation);
      if (unavailability !== null) {
        detail = siteUnavailableDetail(null, SITE_METADATA_STAGE, unavailability);
      }
    },
    unavailableDetail: () => detail,
    stoppedBeforeNavigation: () => stopped,
  };
}
