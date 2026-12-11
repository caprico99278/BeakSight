// 組み立ての道具の TypeScript のソース（`.js` の指定子で書く）を、Node の型の除去でそのまま読むための、解決の差し込み（読み込むだけで効く）。
// 解決できない相対の `.js` を、同じ名前の `.ts` に読み替える。`build.mjs` と `list-source-archive.mjs` が、`.ts` を読む前に読み込む。
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (/^\.{1,2}\//u.test(specifier) && specifier.endsWith('.js')) {
        return next(`${specifier.slice(0, -'.js'.length)}.ts`, context);
      }
      throw error;
    }
  },
});
