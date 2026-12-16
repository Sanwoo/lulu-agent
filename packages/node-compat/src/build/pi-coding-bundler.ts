import type { Plugin } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/** Opt-in, pinned 1.8.0 headless source entries. This is intentionally separate
 * from transparent Node aliases: it does not make createAgentSession portable.
 * Only TUI renderers, image processing and binary downloads are excluded. */
export function piCodingToolsPlugin(): Plugin {
  const entry = fileURLToPath(
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  );
  const packageRoot = dirname(entry);
  const stub = fileURLToPath(
    new URL(
      `../vendor/headless-coding.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
      import.meta.url,
    ),
  );
  const syntaxStub = fileURLToPath(
    new URL(
      `../vendor/headless-syntax.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
      import.meta.url,
    ),
  );
  const yamlStub = fileURLToPath(
    new URL(
      `../vendor/yaml.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
      import.meta.url,
    ),
  );
  // pi-tui 的 `index.js` 是聚合导出，pi 里任意一个具名导入都会把 editor / latex /
  // markdown(marked) / alt-screen 这些终端组件一起拉进包（1.8 实测 46 个文件 252 KB）。
  // App 从不渲染终端，pi 真正用到的只有下面这些名字，逐条改成从子模块再导出；
  // `CURSOR_MARKER` 当前没有导入方，但 `VIRTUAL_MODULES` 把整个模块交给扩展，
  // 留着不会增加体积（同属 tui.js）。名单缺失时 esbuild 报 “No matching export”，
  // 因此升级 Pi 后的遗漏会在构建期暴露，而不是运行时变成 undefined。
  const tuiNames: Record<string, string> = {
    Container: "tui.js",
    CURSOR_MARKER: "tui.js",
    Text: "components/text.js",
    Spacer: "components/spacer.js",
    Input: "components/input.js",
    SelectList: "components/select-list.js",
    getKeybindings: "keybindings.js",
    getNativeClipboard: "native-platform.js",
    getCapabilities: "terminal-image.js",
    getImageDimensions: "terminal-image.js",
    hyperlink: "terminal-image.js",
    imageFallback: "terminal-image.js",
    detectCapabilities: "terminal-image.js",
    getTerminalColorMode: "terminal-image.js",
    setImageTranscoder: "components/image.js",
    backgroundAnsi: "colors.js",
    colorToHex: "colors.js",
    colorToOkhsl: "colors.js",
    colorToOklch: "colors.js",
    colorToRgb: "colors.js",
    foregroundAnsi: "colors.js",
    indexedColor: "colors.js",
    mixColors: "colors.js",
    okhslColor: "colors.js",
    oklchColor: "colors.js",
    parseColor: "colors.js",
    rgbColor: "colors.js",
    styleTextWithAnsi: "colors.js",
    oklabToOkhslLightness: "oklab.js",
    truncateToWidth: "utils.js",
    visibleWidth: "utils.js",
  };
  // pi-tui 与 pi-coding-agent 在 node_modules 下是同级的兄弟包。
  const tuiDist = join(dirname(dirname(packageRoot)), "pi-tui", "dist");
  const allowed = new Set([
    "session-manager",
    "tools/read",
    "tools/write",
    "tools/edit",
    "tools/ls",
    "tools/find",
    "tools/grep",
    "tools/bash",
  ]);
  return {
    name: "lulu-pi-coding-tools-1.8.0",
    setup(build) {
      // The desktop SDK prepends its host tool-cache bin directory and, with
      // an empty process.env, replaces guest PATH with that directory alone.
      // Pass only explicit overrides; ShellRunner owns the Alpine defaults.
      build.onResolve({ filter: /utils\/shell\.js$/ }, (args) => {
        if (!args.importer.startsWith(packageRoot) || args.namespace === "lulu-pi-shell-env") return undefined;
        return {path:join(packageRoot,"utils/shell.js"),namespace:"lulu-pi-shell-env"};
      });
      build.onLoad({filter:/.*/,namespace:"lulu-pi-shell-env"},args=>({
        contents:`export * from ${JSON.stringify(args.path)}; import process from "node:process"; export function getShellEnv(){return {...process.env};}`,
        loader:"js",resolveDir:packageRoot,
      }));
      build.onResolve({ filter: /^pi-coding-headless\// }, (args) => {
        const path = args.path.slice("pi-coding-headless/".length);
        if (!allowed.has(path))
          return {
            errors: [{ text: `Unsupported headless Pi entry: ${path}` }],
          };
        return { path: join(packageRoot, "core", `${path}.js`) };
      });
      build.onResolve(
        {
          filter:
            /(?:renderers\/[^/]+|utils\/(?:image-process|tools-manager))\.js$/,
        },
        (args) => {
          if (!args.importer.startsWith(packageRoot)) return undefined;
          return { path: stub };
        },
      );
      // `utils/tool-result-images.js` 用同级相对路径引 `./image-process.js`，上面的
      // `utils/` 前缀规则匹配不到。不补这一条会让同一套图片处理在三个调用点上分裂：
      // `core/tools/read.js` 与 `core/agent-session.js` 走 stub，只有这里拿到真实实现
      // （连同 exif-orientation / image-convert 3.5 KB）。App 没有图片 tool 输出，
      // 统一走 stub 与另外两处保持一致。
      build.onResolve({ filter: /^\.\/image-process\.js$/ }, (args) =>
        args.importer === join(packageRoot, "utils/tool-result-images.js")
          ? { path: stub }
          : undefined,
      );
      // 语法高亮只产出终端 ANSI 字符串，App 的文本由 QuickJS 交给 React Native 渲染。
      build.onResolve({ filter: /utils\/syntax-highlight\.js$/ }, (args) =>
        args.importer.startsWith(packageRoot)
          ? { path: syntaxStub }
          : undefined,
      );
      // 唯一使用点是 frontmatter 的 `parse()`，且消费方只读 4 个扁平字段。
      // 限定 importer，其他任何模块将来 import "yaml" 仍然走真实实现或构建报错。
      build.onResolve({ filter: /^yaml$/ }, (args) =>
        args.importer === join(packageRoot, "utils/frontmatter.js")
          ? { path: yamlStub }
          : undefined,
      );
      // pi-tui 的 `index.js` 是聚合导出：具名导入任意一个名字都会把 editor / latex /
      // markdown(marked) / alt-screen 等组件全部拉进包。App 从不渲染终端，只把上面
      // `tuiNames` 列出的名字改成从对应子模块再导出。
      build.onResolve({ filter: /^@earendil-works\/pi-tui$/ }, (args) => {
        if (!args.importer.startsWith(packageRoot)) return undefined;
        if (args.namespace === "lulu-pi-tui-slim") return undefined;
        return { path: "pi-tui-slim", namespace: "lulu-pi-tui-slim" };
      });
      build.onLoad({ filter: /.*/, namespace: "lulu-pi-tui-slim" }, () => ({
        contents: Object.entries(tuiNames)
          .map(
            ([name, file]) =>
              `export { ${name} } from ${JSON.stringify(join(tuiDist, file))};`,
          )
          .join("\n"),
        loader: "js",
        resolveDir: tuiDist,
      }));
      // package-manager 是唯一 importer。版本区间只用于包源解析与更新检查，
      // 见 vendor/pi-package-version.ts 的说明。
      const versionStub = fileURLToPath(
        new URL(`../vendor/pi-package-version.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url),
      );
      build.onResolve({ filter: /^semver$/ }, (args) =>
        args.importer === join(packageRoot, "core/package-manager.js")
          ? { path: versionStub }
          : undefined,
      );
      build.onResolve({ filter: /^cross-spawn$/ }, () => ({
        path: fileURLToPath(
          new URL(
            `../node/child_process.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
            import.meta.url,
          ),
        ),
      }));
    },
  };
}
