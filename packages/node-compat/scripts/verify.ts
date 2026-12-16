import { piSdkPlugin } from "../src/build/pi-sdk-bundler.js";
import { codemodePlugin } from "../src/build/codemode-bundler.js";
import { build } from "esbuild";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { piCodingToolsPlugin } from "../src/build/pi-coding-bundler.js";
import { nodeCompatPlugin } from "../src/build/bundler.js";
import { luluRuntimeSourcePlugin } from "../src/build/lulu-runtime-bundler.js";
const root = resolve(import.meta.dirname, "..");
const luluRuntimeRoot = resolve(root, "../lulu-runtime");
const cargo = spawnSync(
  "cargo",
  [
    "build",
    "--locked",
    "--manifest-path",
    join(root, "rust/Cargo.toml"),
    "--bin",
    "qjs_runner",
  ],
  { stdio: "inherit" },
);
if (cargo.status !== 0) throw new Error("QuickJS host build failed");
const tests = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const cases = process.argv.includes("--live")
  ? ["pi-ai-live"]
  : tests.length
    ? tests
    : [
        "node-shims",
        "search",
        "budgets",
        "pi-agent-core",
        "pi-ai",
        "pi-durable",
        "codemode",
        "pi-coding-agent",
        "pi-sdk",
        "lulu-runtime",
        "lulu-ecosystem",
        "mobile-runtime",
        "home-runtime",
        "voice-runtime",
      ];
async function killAtCheckpoint(bundle: string, state: string) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      join(root, "rust/target/debug/qjs_runner"),
      [bundle, state, "30000"],
      { env: { PATH: process.env.PATH }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "",
      checkpoint = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("No durable checkpoint before crash deadline"));
    }, 5000);
    child.stdout.on("data", (data) => {
      output += data.toString();
      if (!checkpoint && output.includes("CRASH_READY")) {
        checkpoint = true;
        child.kill("SIGKILL");
      }
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (_code, signal) => {
      clearTimeout(timer);
      if (checkpoint && signal === "SIGKILL") resolve();
      else reject(new Error("Host did not stop at durable checkpoint"));
    });
  });
}
let failures = 0;
for (const name of cases) {
  const temp = await mkdtemp(join(tmpdir(), "lulu-quickjs-"));
  try {
    // Source plugin uses .ts paths before build; published plugin uses .js.
    const plugin = nodeCompatPlugin();
    const result = await build({
      stdin: {
        contents: `import { installNodeCompatGlobals } from './src/web/polyfills.ts'; installNodeCompatGlobals(); ${["pi-ai", "pi-ai-live", "pi-sdk", "pi-sdk-live"].includes(name) ? "const { installFixtureHttp } = await import('./test/http-fixture.ts'); installFixtureHttp();" : ""} await import('./test/verify-${name}.ts');`,
        resolveDir: root,
        sourcefile: "verify-entry.ts",
      },
      tsconfig: join(root, "tsconfig.json"),
      bundle: true,
      format: "esm",
      platform: "browser",
      conditions: ["browser", "import"],
      target: "es2022",
      define: { "import.meta.url": JSON.stringify("file:///app/main.mjs") },
      plugins: [
        ...(["lulu-runtime", "lulu-ecosystem", "mobile-runtime", "home-runtime", "voice-runtime"].includes(name)
          ? [luluRuntimeSourcePlugin(luluRuntimeRoot)]
          : []),
        ...(name === "pi-coding-agent"
          ? [codemodePlugin(), piCodingToolsPlugin(), plugin]
          : ["pi-sdk", "pi-sdk-live", "lulu-runtime", "lulu-ecosystem", "mobile-runtime"].includes(name)
            ? [
                piSdkPlugin(),
                codemodePlugin(),
                piCodingToolsPlugin(),
                plugin,
              ]
            : [codemodePlugin(), plugin]),
      ],
      write: false,
      metafile: true,
    });
    const bundle = join(temp, "verify.mjs");
    await writeFile(bundle, result.outputFiles[0].contents);
    // 图片处理在 App 里没有可达后端：`core/tools/read.js` 与 `core/agent-session.js`
    // 走 `../utils/image-process.js` 的 stub，`utils/tool-result-images.js` 的同级
    // `./image-process.js` 也必须一并替换，否则会额外带进 exif-orientation 与
    // image-convert 三个文件，并让同一条语义在两个调用点上分裂。
    // 这里用 `pi-sdk` 图做断言：它是少数真正走到 `tool-result-images.js` 的入口。
    if (name === "pi-sdk") {
      const inputs = Object.keys(result.metafile?.inputs ?? {});
      const leaked = inputs.filter((path) =>
        /pi-coding-agent\/dist\/utils\/(?:image-process|image-convert|exif-orientation)\.js$/.test(
          path,
        ),
      );
      if (leaked.length > 0)
        throw new Error(
          `coding-agent image modules should be stubbed: ${leaked.join(", ")}`,
        );
    }
    const runnerEnv: Record<string, string | undefined> = {
      PATH: process.env.PATH,
    };
    if (name === "pi-ai-live") {
      const {
        LLM_BASE_URL: baseUrl,
        LLM_API_KEY: apiKey,
        LLM_MODEL: model,
      } = process.env;
      if (!baseUrl || !apiKey || !model)
        throw new Error(
          "LLM_BASE_URL / LLM_API_KEY / LLM_MODEL required in .env",
        );
      const configPath = join(temp, "gateway.json");
      await writeFile(configPath, JSON.stringify({ baseUrl, apiKey, model }), {
        mode: 0o600,
      });
      runnerEnv.LULU_COMPAT_LIVE_CONFIG = configPath;
    }
    const run = spawnSync(
      join(root, "rust/target/debug/qjs_runner"),
      [bundle, join(temp, "state"), "30000"],
      { encoding: "utf8", timeout: 40000, env: runnerEnv },
    );
    if (run.stdout) process.stdout.write(run.stdout);
    if (run.stderr) process.stderr.write(run.stderr);
    if (run.status !== 0)
      throw new Error(
        `${name}: QuickJS exited ${run.status} ${run.error ?? ""}`,
      );
  } catch (error) {
    failures++;
    console.error(error);
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
}
if (!tests.length && !process.argv.includes("--live")) {
  const temp = await mkdtemp(join(tmpdir(), "lulu-durable-crash-"));
  try {
    for (const phase of [1, 2]) {
      const result = await build({
        stdin: {
          contents: `import {installNodeCompatGlobals} from './src/web/polyfills.ts'; installNodeCompatGlobals(); globalThis.__crash_phase = ${phase}; await import('./test/verify-durable-crash.ts');`,
          resolveDir: root,
        },
        tsconfig: join(root, "tsconfig.json"),
        bundle: true,
        format: "esm",
        platform: "browser",
        conditions: ["browser", "import"],
        target: "es2022",
        plugins: [nodeCompatPlugin()],
        write: false,
      });
      const bundle = join(temp, `phase-${phase}.mjs`);
      await writeFile(bundle, result.outputFiles[0].contents);
      if (phase === 1) await killAtCheckpoint(bundle, join(temp, "state"));
      else {
        const run = spawnSync(
          join(root, "rust/target/debug/qjs_runner"),
          [bundle, join(temp, "state"), "10000"],
          { encoding: "utf8", timeout: 15000, env: { PATH: process.env.PATH } },
        );
        if (run.stdout) process.stdout.write(run.stdout);
        if (run.status !== 0)
          throw new Error(`Durable recovery failed: ${run.stderr}`);
      }
    }
  } catch (error) {
    failures++;
    console.error(error);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
if (!tests.length && !process.argv.includes("--live")) {
  const temp = await mkdtemp(join(tmpdir(), "lulu-deadline-"));
  try {
    for (const source of ["await new Promise(() => {})", "while (true) {};"]) {
      const bundle = join(temp, "deadline.mjs");
      await writeFile(bundle, source);
      const result = spawnSync(
        join(root, "rust/target/debug/qjs_runner"),
        [bundle, join(temp, "state"), "50"],
        { timeout: 2000, encoding: "utf8", env: { PATH: process.env.PATH } },
      );
      if (result.status !== 1 || result.error || result.signal)
        throw new Error("QuickJS native/Promise deadline regression");
    }
    console.log(
      "PASS runner deadlines: pending Promise and infinite JS loop terminate without external kill",
    );
  } catch (error) {
    failures++;
    console.error(error);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
if (failures)
  throw new Error(`${failures}/${cases.length} QuickJS suites failed`);
