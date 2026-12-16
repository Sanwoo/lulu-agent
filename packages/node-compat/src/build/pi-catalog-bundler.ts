import type { Plugin } from "esbuild";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** Pi 的 `providers/all` 静态导入 42 家 provider 的模型目录 JSON（861 KB），
 *  `compat.js` 又把它们汇总成图片模型表。App 只发布其中 12 家：
 *  其余目录换成空对象后，provider 工厂照常可构造，只是不再携带用不到的模型表。 */
export function piCatalogPlugin(providerIds: readonly string[]): Plugin {
  const root = dirname(
    fileURLToPath(import.meta.resolve("@earendil-works/pi-ai/providers/all")),
  );
  const keep = new Set(providerIds);
  return {
    name: "lulu-pi-catalog",
    setup(build) {
      build.onResolve({ filter: /(?:^|\/)data\/[a-z0-9-]+\.json$/ }, (args) => {
        if (!args.importer.startsWith(root)) return undefined;
        const name = args.path.slice(
          args.path.lastIndexOf("/") + 1,
          -".json".length,
        );
        return keep.has(name)
          ? undefined
          : { path: args.path, namespace: "lulu-pi-empty-catalog" };
      });
      build.onLoad(
        { filter: /.*/, namespace: "lulu-pi-empty-catalog" },
        () => ({ contents: "export default {};", loader: "js" }),
      );
    },
  };
}
