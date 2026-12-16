import { build, type BuildOptions } from "esbuild";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { PI_BUILTIN_PROVIDER_IDS } from "../../../packages/lulu-runtime/src/agent/llm-providers.js";
import { nodeCompatPlugin } from "../../../packages/node-compat/src/build/bundler.js";
import { codemodePlugin } from "../../../packages/node-compat/src/build/codemode-bundler.js";
import { luluRuntimeSourcePlugin } from "../../../packages/node-compat/src/build/lulu-runtime-bundler.js";
import { piCodingToolsPlugin } from "../../../packages/node-compat/src/build/pi-coding-bundler.js";
import { piCatalogPlugin } from "../../../packages/node-compat/src/build/pi-catalog-bundler.js";
import { piSdkPlugin } from "../../../packages/node-compat/src/build/pi-sdk-bundler.js";
import { zodLocalesPlugin } from "../../../packages/node-compat/src/build/zod-bundler.js";
import { loadRuntimeVariables } from "./build-env.mjs";
import { writeGenerated } from "./write-generated.mjs";

export type RuntimeBuildOptions = NonNullable<Parameters<typeof loadRuntimeVariables>[0]>;

/** Both mobile hosts bundle the same business modules and compatibility shims. */
export function runtimeBundleSettings(
  entry: { contents: string } | { path: string },
  outfile: string,
  options: RuntimeBuildOptions = {},
): BuildOptions {
  const root = resolve(import.meta.dirname, "..");
  const runtimePackageRoot = resolve(root, "../../packages/lulu-runtime");
  const variables = loadRuntimeVariables(options);
  return {
    write: false,
    ...("contents" in entry
      ? { stdin: { resolveDir: root, contents: entry.contents } }
      : { entryPoints: [entry.path] }),
    tsconfig: resolve(root, "../../packages/node-compat/tsconfig.json"),
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    loader: { ".pcm": "binary" },
    minify: true,
    keepNames: false,
    define: {
      "import.meta.url": JSON.stringify("file:///app/lulu-runtime.mjs"),
      ...Object.fromEntries(Object.entries(variables).map(([key, value]) => [`process.env.${key}`, JSON.stringify(value)])),
    },
    plugins: [
      luluRuntimeSourcePlugin(runtimePackageRoot),
      {
        name: "lulu-portable-source",
        setup(builder) {
          builder.onResolve({ filter: /^@lulu\/contracts$/ }, () => ({
            path: resolve(root, "../../packages/contracts/src/index.ts"),
          }));
          builder.onResolve({ filter: /^@lulu\/home-assistant$/ }, () => ({
            path: resolve(root, "../../packages/home-assistant/src/index.ts"),
          }));
          builder.onResolve({ filter: /^@lulu\/home-devices$/ }, () => ({
            path: resolve(root, "../../packages/home-devices/src/index.ts"),
          }));
        },
      },
      piSdkPlugin(),
      piCatalogPlugin(PI_BUILTIN_PROVIDER_IDS),
      codemodePlugin(),
      piCodingToolsPlugin(),
      zodLocalesPlugin(),
      nodeCompatPlugin(),
      {
        name: "write-runtime-output",
        setup(builder) {
          builder.onEnd(async result => {
            for (const output of result.outputFiles || []) await writeGenerated(output.path, output.contents);
          });
        },
      },
    ],
    outfile,
  };
}

export async function buildBusinessBundle(
  entry: string,
  outfile: string,
  options: RuntimeBuildOptions = {},
): Promise<void> {
  await mkdir(resolve(outfile, ".."), { recursive: true });
  await build(runtimeBundleSettings({ path: entry }, outfile, options));
}
