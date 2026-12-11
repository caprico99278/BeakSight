import { createFileRoute } from '@tanstack/react-router';
import { rejectArtifactMethod, serveJobArtifact } from '../../../server/artifact-files';

/**
 * 監査のジョブの成果物の Server Routes（Task 24 の設計書 4.5。T24f）。GET だけで、書き込みはしない。
 * 許可の一覧のファイルだけを、リンクをたどらない読み取りで配る（`src/server/artifact-files.ts`）。URL のパスは、要求の URL から読み直す
 * （Router の引数の解釈に頼らない）。守り（Host、`localAddress`、cookie、応答の header と成果物の CSP）は、要求の守りの部品が先に掛ける。
 */
export const Route = createFileRoute('/artifacts/$jobId/$')({
  server: {
    handlers: {
      GET: ({ request }) => serveJobArtifact(request),
      // GET のほかのメソッドは 405（画面を描かない。成果物を配らない）。
      ANY: () => rejectArtifactMethod(),
    },
  },
});
