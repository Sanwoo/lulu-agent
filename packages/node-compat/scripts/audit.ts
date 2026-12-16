import { piSdkPlugin } from "../src/build/pi-sdk-bundler.js";
import { piCodingToolsPlugin } from "../src/build/pi-coding-bundler.js";
import { codemodePlugin } from "../src/build/codemode-bundler.js";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { writeFile, mkdir, readFile } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { nodeCompatPlugin } from "../src/build/bundler.js";
const root = resolve(import.meta.dirname, "..");
const repo = resolve(root, "../..");
const upstream = JSON.parse(
  await readFile(
    new URL(
      "../node_modules/@earendil-works/pi-coding-agent/package.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
// 本报告里的兼容结论（哪些上游入口能打包、哪些必须 stub）是在下面这个版本上
// 逐条核对过的。Pi 换版本后这里会显式失败，要求重新核对，而不是沿用旧结论。
const AUDITED_PI_VERSION = "1.8.0";
if (upstream.version !== AUDITED_PI_VERSION)
  throw new Error(
    `Reaudit required: report conclusions were verified at Pi ${AUDITED_PI_VERSION}, ` +
      `installed is ${upstream.version}`,
  );
let errors: string[] = [];
const sdkProfile = process.argv.includes("--sdk");
try {
  await build({
    stdin: {
      contents:
        'import { createAgentSession } from "@earendil-works/pi-coding-agent"; globalThis.__sdk = createAgentSession;',
      resolveDir: root,
    },
    tsconfig: resolve(root, "tsconfig.json"),
    bundle: true,
    format: "esm",
    platform: "browser",
    conditions: ["browser", "import"],
    target: "es2022",
    write: false,
    logLevel: "silent",
    plugins: sdkProfile
      ? [
          piSdkPlugin(),
          codemodePlugin(),
          piCodingToolsPlugin(),
          nodeCompatPlugin(),
        ]
      : [nodeCompatPlugin()],
  });
} catch (error) {
  errors = (error as { errors: Array<{ text: string }> }).errors.map((entry) =>
    entry.text.replaceAll(repo + "/", ""),
  );
}
const report = {
  luluVersion: JSON.parse(
    await readFile(resolve(repo, "package.json"), "utf8"),
  ).version,
  engineCommit: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  }).trim(),
  quickjsVersion: (
    await readFile(new URL("../rust/Cargo.toml", import.meta.url), "utf8")
  ).match(/quickjs-jit"\s*,\s*version\s*=\s*"=([^"]+)"/)?.[1],
  piVersion: upstream.version,
  target: sdkProfile
    ? "pi-coding-agent actual programmatic SDK with explicit mobile platform adapters"
    : "pi-coding-agent createAgentSession root entry (transparent aliases only)",
  passed: errors.length === 0,
  errorCount: errors.length,
  errors: [...new Set(errors)].sort(),
  migrationAllowed: false,
  note: "This report records bundling only. The mobile SDK profile selects real upstream programmatic exports, native codemode, precompiled extensions and explicit unsupported image/TCP/desktop facilities. Runtime tests, mobile/media/UI migration and Hub responsibility replacement remain separate gates.",
};
if (process.argv.includes("--record")) {
  const folder = resolve(repo, ".cache/node-compat");
  await mkdir(folder, { recursive: true });
  await writeFile(
    resolve(
      folder,
      sdkProfile ? "mobile-sdk-audit.json" : "full-sdk-audit.json",
    ),
    JSON.stringify(report, null, 2) + "\n",
  );
}
if (process.argv.includes("--sdk"))
  console.log([...new Set(errors)].join("\n"));
console.log(
  `Full SDK bundle gate: ${report.passed ? "bundle passed (runtime still required)" : `FAILED (${report.errorCount} build errors)`}`,
);
if (!report.passed) process.exitCode = 1;
