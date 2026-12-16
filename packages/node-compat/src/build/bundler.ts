import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { Plugin } from "esbuild";
const shimNames: Record<string, string> = {
  http: "http",
  url: "url",
  crypto: "crypto",
  buffer: "buffer",
  "timers/promises": "timers-promises",
  perf_hooks: "perf_hooks",
  util: "util",
  assert: "assert",
  "assert/strict": "assert",
  tty: "tty",
  "stream/web": "stream-web",
  module: "module",
  zlib: "zlib",
  path: "path",
  fs: "fs",
  "fs/promises": "fs-promises",
  sqlite: "sqlite",
  child_process: "child_process",
  os: "os",
  process: "process",
  events: "events",
  stream: "stream",
  "stream/promises": "stream-promises",
  string_decoder: "string_decoder",
  readline: "readline",
  "readline/promises": "readline",
};
const builtins = new Set([
  "assert",
  "assert/strict",
  "async_hooks",
  "cluster",
  "console",
  "constants",
  "dgram",
  "diagnostics_channel",
  "dns",
  "domain",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "perf_hooks",
  "punycode",
  "querystring",
  "repl",
  "stream/promises",
  "stream/web",
  "timers",
  "timers/promises",
  "tls",
  "tty",
  "util",
  "util/types",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
]);
export function getNodeCompatAliases(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(shimNames).flatMap(([name, file]) => {
      const path = fileURLToPath(
        new URL(
          `../node/${file}.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
          import.meta.url,
        ),
      );
      return [
        [name, path],
        [`node:${name}`, path],
      ];
    }),
  );
}
/** Unknown Node modules fail the build. No blanket empty stubs and no desktop
 * native SDK/TUI substitution: unsupported reachable imports stay reviewable. */
export function nodeCompatPlugin(): Plugin {
  const agentsRunShim = fileURLToPath(
    new URL(
      `../vendor/agents-run.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
      import.meta.url,
    ),
  );
  return {
    name: "node-compat",
    setup(build) {
      const aliases = getNodeCompatAliases();
      // Only the Agents SDK needs its React Native emitter in the QuickJS host.
      // Preserve browser conditions for all other dependencies.
      build.onResolve({ filter: /^@openai\/agents-core\/_shims$/ }, (args) => ({
        path: resolve(dirname(createRequire(args.importer).resolve(args.path)), "shims-react-native.mjs"),
      }));
      // 文本 Runner 只被 `Agent.asTool()` 用来跑嵌套 agent 工具；App 的语音链路
      // 只用 RealtimeSession，没有该入口。保留实现会把 runner 子树与 sandbox 运行时
      // 一起带进包（约 450 KB）。
      build.onResolve({ filter: /^\.\/run\.mjs$/ }, (args) =>
        /\/@openai\/agents-core\/dist\/(?:index|agent)\.mjs$/.test(args.importer)
          ? { path: agentsRunShim }
          : undefined,
      );
      build.onResolve({ filter: /^__lulu_native\// }, (args) => ({
        path: args.path.slice("__lulu_native/".length),
        external: true,
      }));
      build.onResolve({ filter: /^(node:)?[a-z_]+(?:\/[a-z_]+)?$/ }, (args) => {
        const name = args.path.replace(/^node:/, "");
        if (aliases[args.path]) return { path: aliases[args.path] };
        if (args.path.startsWith("node:") || builtins.has(name))
          return {
            errors: [
              {
                text: `Lulu sandbox has no implementation for ${args.path} (imported by ${args.importer})`,
              },
            ],
          };
        return undefined;
      });
    },
  };
}
