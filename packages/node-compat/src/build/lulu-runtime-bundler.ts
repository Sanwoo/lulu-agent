import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "esbuild";

/**
 * 把 `@lulu/runtime` 及其显式导出的子路径直接指向包内 TypeScript 源码。
 *
 * 移动端 bundle 与 node-compat 的验证脚本都要在未构建 `dist` 的情况下解析同一份源码，
 * 因此两边共用这一个插件，避免导出表解析规则出现分歧。
 */
export function luluRuntimeSourcePlugin(runtimePackageRoot: string): Plugin {
  const runtimeExports = JSON.parse(
    readFileSync(resolve(runtimePackageRoot, "package.json"), "utf8"),
  ).exports as Record<string, { import?: string }>;
  return {
    name: "lulu-runtime-source",
    setup(builder) {
      builder.onResolve({ filter: /^@lulu\/runtime(\/.*)?$/ }, (args) => {
        const subpath =
          args.path === "@lulu/runtime"
            ? "."
            : `./${args.path.slice("@lulu/runtime/".length)}`;
        const target = runtimeExports[subpath]?.import;
        if (!target) {
          throw new Error(`Unexported @lulu/runtime subpath: ${args.path}`);
        }
        return {
          path: resolve(
            runtimePackageRoot,
            "src",
            target.replace(/^\.\/dist\//, "").replace(/\.js$/, ".ts"),
          ),
        };
      });
    },
  };
}
