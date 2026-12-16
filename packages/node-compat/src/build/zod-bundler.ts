import type { Plugin } from "esbuild";
import { readFileSync } from "node:fs";

/** zod 的 `v4/classic/external.js` 与 `v4/core/index.js` 都用
 *  `export * as locales from "../locales/index.js"` 把 64 份语言文案挂到命名空间上。
 *  `export * as` 会让打包器必须保留整个模块图，于是 App 只用 schema 构造器
 *  也要带上 264 KB 的 locale 表。这里只删这两条再导出；需要语言文案时
 *  仍可直接 `import * as locales from "zod/v4/locales"`。 */
const RE_EXPORT = 'export * as locales from "../locales/index.js";';
export function zodLocalesPlugin(): Plugin {
  return {
    name: "lulu-zod-locales",
    setup(build) {
      build.onLoad(
        { filter: /\/zod\/v4\/(?:classic\/external|core\/index)\.js$/ },
        (args) => {
          const original = readFileSync(args.path, "utf8");
          if (!original.includes(RE_EXPORT)) {
            throw new Error(`zod locales re-export changed in ${args.path}`);
          }
          return { contents: original.replace(RE_EXPORT, ""), loader: "js" };
        },
      );
    },
  };
}
