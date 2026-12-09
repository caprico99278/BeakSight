// 管理画面の経路の型のファイル（`apps/local-ui/src/routeTree.gen.ts`。Git の外）だけを作る（`npm run typecheck:ui` の最初の段）。
// 画面の組み立て（`npm run build:ui`）はしない。Vite の設定を解決するだけで、TanStack Start の経路の生成（`configResolved` で動く）が
// `npm run build:ui` と同じ中身を書く（中身が同じなら書き直さない）。
import { fileURLToPath } from 'node:url';
import { resolveConfig } from 'vite';

const UI_ROOT = fileURLToPath(new URL('../../apps/local-ui/', import.meta.url));

await resolveConfig({ root: UI_ROOT, logLevel: 'warn' }, 'build');
