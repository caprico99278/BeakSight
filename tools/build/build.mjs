// 組み立ての入口（SWAP-1。`npm run build` は `product`、`npm run build:ui` は `ui`。`npm run ui` は、両方を `--if-changed` で流す）。中身は `build-targets.ts`。
// TypeScript のソースは、`resolve-ts-sources.mjs` の差し込みで、Node の型の除去でそのまま読む。
import './resolve-ts-sources.mjs';
import { fileURLToPath } from 'node:url';

const { buildProductVersion, buildUiVersion, parseBuildArguments } = await import('./build-targets.ts');
const builders = { product: buildProductVersion, ui: buildUiVersion };
const build = parseBuildArguments(process.argv.slice(2));
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/u, '');
try {
  if (build === null) {
    throw new Error('usage: node tools/build/build.mjs <product [--swappable|--if-changed]|ui [--if-changed]>');
  }
  await builders[build.target]({ sourceRoot: root, outputRoot: root }, build);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
