import type { Plugin } from "esbuild";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
/** Select the programmatic SDK surface rather than the package's CLI/TUI
 * barrel. Every selected export still comes from the real upstream SDK. */
export function piSdkPlugin(): Plugin {
  const root = dirname(
    fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")),
  );
  const exports = [
    [
      "createAgentSession,createAgentSessionFromServices,createAgentSessionRuntime,createAgentSessionServices,createReadTool,createWriteTool,createEditTool,createBashTool,createGrepTool,createFindTool,createLsTool",
      "core/sdk.js",
    ],
    ["AgentSession", "core/agent-session.js"],
    ["SessionManager", "core/session-manager.js"],
    ["SettingsManager", "core/settings-manager.js"],
    ["ModelRuntime", "core/model-runtime.js"],
    ["DefaultResourceLoader", "core/resource-loader.js"],
    ["defineTool,isToolCallEventType,isBashToolResult,isEditToolResult,isFindToolResult,isGrepToolResult,isLsToolResult,isPowerShellToolResult,isReadToolResult,isWriteToolResult", "core/extensions/types.js"],
    ["createCodemodeExtension", "extensions/codemode/index.js"],
    ["createMcpExtension", "extensions/mcp/index.js"],
    ["createToolSearchExtension", "extensions/tool-search/index.js"],
    ["loadSkills,loadSkillsFromDir,formatSkillsForPrompt", "core/skills.js"],
  ];
  return {
    name: "lulu-pi-sdk-1.8.0",
    setup(build) {
      // Select Pi's official embedded-module loader; mobile extensions are precompiled.
      build.initialOptions.define = { ...build.initialOptions.define, PI_BUNDLED_NODE: "true" };
      const shim = (name: string, dir = "vendor") =>
        fileURLToPath(
          new URL(
            `../${dir}/${name}.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
            import.meta.url,
          ),
        );
      build.onResolve(
        { filter: /core\/http-dispatcher\.js$|^\.\/http-dispatcher\.js$/ },
        (args) =>
          args.importer.startsWith(root)
            ? { path: shim("pi-http-settings") }
            : undefined,
      );
      build.onResolve({ filter: /^@earendil-works\/pi-codemode$/ }, () => ({
        path: shim("pi-codemode-native"),
      }));
      build.onResolve({ filter: /^\.\.\/\.\.\/config\.js$/ }, (args) =>
        args.importer === join(root, "extensions/codemode/execute.js")
          ? { path: join(root, "config.js"), namespace: "lulu-native-codemode-config" }
          : undefined,
      );
      build.onLoad({ filter: /.*/, namespace: "lulu-native-codemode-config" }, (args) => ({
        contents: `export * from ${JSON.stringify(args.path)}; export function getQuickJSWasmPath(){return "lulu-native:codemode";} export function getCodemodeWorkerSpecifier(){return undefined;}`,
        loader: "js",
        resolveDir: root,
      }));
      build.onResolve({ filter: /image-resize\.js$|photon\.js$/ }, (args) =>
        args.importer.startsWith(root)
          ? { path: shim("pi-images") }
          : undefined,
      );
      // App 只有「+ 兼容 API」通道，Gemini 由兼容端点接入。
      // 这两份实现只为 pi-ai 的协议注册表而存在，保留会把整份 @google/genai 打进包。
      build.onResolve(
        { filter: /google-(?:generative-ai|vertex)\.js$/ },
        (args) =>
          args.importer.includes("/pi-ai/dist/api/")
            ? { path: shim("pi-google") }
            : undefined,
      );
      build.onResolve({ filter: /^\.\/callback\.js$/ }, (args) =>
        args.importer.includes("/pi-mcp/dist/oauth/")
          ? { path: shim("mobile-oauth") }
          : undefined,
      );
      build.onResolve({ filter: /^jiti(?:\/static)?$/ }, () => ({
        path: shim("precompiled-jiti"),
      }));
      build.onResolve({ filter: /^graceful-fs$/ }, () => ({
        path: shim("fs", "node"),
      }));
      build.onResolve({ filter: /index\.js$/ }, (args) =>
        args.importer.startsWith(root) &&
        resolve(dirname(args.importer), args.path) === join(root, "index.js")
          ? { path: "pi-sdk", namespace: "lulu-pi-sdk" }
          : undefined,
      );
      build.onResolve({ filter: /^@earendil-works\/pi-coding-agent$/ }, () => ({
        path: "pi-sdk",
        namespace: "lulu-pi-sdk",
      }));
      build.onLoad({ filter: /.*/, namespace: "lulu-pi-sdk" }, () => ({
        contents: exports
          .map(
            ([names, path]) =>
              `export {${names}} from ${JSON.stringify(join(root, path))};`,
          )
          .join("\n"),
        loader: "js",
        resolveDir: root,
      }));
    },
  };
}
