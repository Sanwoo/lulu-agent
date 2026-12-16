import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
// 插件实现直接从 `src/` 取：手机宿主就是按 `src/` 打包的，如果这里走包名（`dist/`），
// 只改 `src/` 的 rules 而未 build 时，`source resolution` 会拿着旧的插件逻辑验一遍，
// 结果是假绿。`package` 那条仍然按包名解析，验的是发布形状本身。
import { getNodeCompatAliases, nodeCompatPlugin } from "../src/build/bundler.js";
import { piCodingToolsPlugin } from "../src/build/pi-coding-bundler.js";
import { piSdkPlugin } from "../src/build/pi-sdk-bundler.js";
import { codemodePlugin } from "../src/build/codemode-bundler.js";
import { build } from "esbuild";
const root = resolve(import.meta.dirname, "..");

// 这些模块在运行期依赖原生宿主注入的 `__lulu_native/*`，Node 无法直接加载。
// 因此用 esbuild 打包探针：缺少导出名、别名解析失败或原生导入未被插件接住都会在此报错。
const probe = `
import { installNodeCompatGlobals } from "@lulu/node-compat";
import { piCodingToolsPlugin } from "@lulu/node-compat/pi-coding-bundler";
import { PiExecutionEnv } from "@lulu/node-compat/adapters/pi-durable-env";
import { SqliteDatabase } from "@lulu/node-compat/adapters/chord-sqlite";
import { piSdkPlugin } from "@lulu/node-compat/pi-sdk-bundler";
import { createCodemodeSandbox } from "@lulu/node-compat/adapters/codemode";
import { installNativeCompat } from "@lulu/node-compat/native-host";
import { processImage } from "@lulu/node-compat/shims/headless-coding";
for (const value of [installNodeCompatGlobals, piCodingToolsPlugin, PiExecutionEnv,
  SqliteDatabase, piSdkPlugin, createCodemodeSandbox, installNativeCompat, processImage])
  if (typeof value !== "function") throw new Error("Missing public export");
`;

/** 探针有两条解析路径，都要验：手机宿主按 `src/` 打包，外部消费者按 `package.json#exports`
 *  拿 `dist/`。只验一条会漏掉另一条的问题（`dist/` 落后时能报出一个已修过的旧结果）。
 *  `./shims/*` 是通配条目，没有一一对应的源文件路径，不参与映射。 */
const entryPoints = {
  package: undefined,
  source: Object.fromEntries(
    Object.entries(
      JSON.parse(await readFile(resolve(root, "package.json"), "utf8")).exports as Record<
        string,
        string
      >,
    )
      .filter(([specifier]) => !specifier.includes("*"))
      .map(([specifier, target]) => [
        specifier === "." ? "@lulu/node-compat" : `@lulu/node-compat/${specifier.slice(2)}`,
        resolve(root, "src", target.replace(/^\.\/dist\//, "").replace(/\.js$/, ".ts")),
      ]),
  ),
};

await Promise.all(
  Object.values(getNodeCompatAliases()).map((path) => access(path)),
);
for (const [label, alias] of Object.entries(entryPoints)) {
  await build({
    stdin: { contents: probe, resolveDir: import.meta.dirname },
    bundle: true,
    tsconfig: resolve(root, "tsconfig.json"),
    platform: "browser",
    format: "esm",
    write: false,
    ...(alias ? { alias } : {}),
    plugins: [codemodePlugin(), piCodingToolsPlugin(), piSdkPlugin(), nodeCompatPlugin()],
  });
  console.log(`PASS ${label} resolution`);
}
console.log("PASS public exports, alias files and native-module bundling");
