import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { prepareLinuxShell, stageIosLinuxResources } from "./prepare-linux-shell.mjs";
import { prepareSherpaKws } from "./prepare-sherpa-kws.mjs";
import { buildBusinessBundle } from "./bundle-runtime.mjs";
import { run } from "./prepare-common.mts";

const app = resolve(import.meta.dirname, "..");
const generated = join(app, "generated");
const deploymentTarget = "16.4";
const moduleRoot = join(app, "modules/lulu-host");
const moduleOutput = join(moduleRoot, "ios/Generated");
const cargoTarget = join(generated, "cargo-ios");
const crate = join(app, "host/Cargo.toml");
const businessBundle = join(generated, "lulu-business.mjs");
const [linuxCache, sherpaCache] = await Promise.all([prepareLinuxShell("ios"), prepareSherpaKws("ios")]);
const cacheEnvironment = { LULU_LINUX_CACHE_DIR: linuxCache, LULU_SHERPA_CACHE_DIR: sherpaCache };

// `--dev` marks a local development bundle where `LULU_DEBUG_TELEMETRY=1` may inject
// Langfuse credentials. Passed by `dev:ios:simulator`; product builds and device installs omit it.
await buildBusinessBundle(join(app, "quickjs-host/entry.ts"), businessBundle,
  { release: !process.argv.includes("--dev") });
const targets = ["aarch64-apple-ios", "aarch64-apple-ios-sim", "x86_64-apple-ios"];
const archive = (target: string) => join(cargoTarget, target, "release/liblulu_mobile_host.a");
for (const target of targets) {
  const sdk = target === "aarch64-apple-ios" ? "iphoneos" : "iphonesimulator";
  const lookup = spawnSync("xcrun", ["--sdk", sdk, "--show-sdk-path"], { encoding: "utf8" });
  if (lookup.status !== 0) {
    throw new Error(`Xcode SDK lookup for ${sdk} failed (${lookup.signal ?? lookup.status}): ${lookup.stderr}`,
      { cause: lookup.error });
  }
  const sdkRoot = lookup.stdout.trim();
  const bindingArgs = `BINDGEN_EXTRA_CLANG_ARGS_${target.replaceAll("-", "_")}`;
  run("cargo", ["rustc", "--locked", "--release", "--manifest-path", crate,
    "--target-dir", cargoTarget, "--target", target, "--lib", "--crate-type", "staticlib"],
    { ...cacheEnvironment, SDKROOT: sdkRoot, IPHONEOS_DEPLOYMENT_TARGET: deploymentTarget, [bindingArgs]: `-isysroot ${JSON.stringify(sdkRoot)}` });
}

mkdirSync(resolve(moduleOutput, ".."), { recursive: true });
const temporary = mkdtempSync(join(moduleRoot, "ios/apple-"));
try {
  const simulator = join(temporary, "liblulu_mobile_host.a");
  run("xcrun", ["lipo", "-create", archive("aarch64-apple-ios-sim"), archive("x86_64-apple-ios"), "-output", simulator]);
  run("xcodebuild", ["-create-xcframework", "-library", archive("aarch64-apple-ios"),
    "-library", simulator, "-output", join(temporary, "LuluBusiness.xcframework")]);
  rmSync(simulator);
  stageIosLinuxResources(temporary, { bundleCodex: Boolean(process.env.LULU_BUNDLE_CODEX) });
  cpSync(businessBundle, join(temporary, "lulu-business.mjs"));
  rmSync(moduleOutput, { recursive: true, force: true });
  renameSync(temporary, moduleOutput);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
