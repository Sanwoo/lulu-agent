import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { loadBuildVariables } from "./build-env.mjs";
import { prepareLinuxShell } from "./prepare-linux-shell.mjs";
import { prepareSherpaKws } from "./prepare-sherpa-kws.mjs";
import { buildBusinessBundle } from "./bundle-runtime.mjs";
import { run } from "./prepare-common.mts";

const app = resolve(import.meta.dirname, "..");
const generated = join(app, "generated");
const moduleOutput = join(app, "modules/lulu-host/android/generated");
const cargoTarget = join(generated, "cargo-android");
const crate = join(app, "host/Cargo.toml");
const environment = { ...loadBuildVariables(), ...process.env };
const sdk = environment.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk");
const ndk = environment.ANDROID_NDK_HOME ?? join(sdk, "ndk/28.2.13676358");
const host = process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64";
const toolchain = join(ndk, "toolchains/llvm/prebuilt", host);
const bin = join(toolchain, "bin");

const targets = [
  { abi: "arm64-v8a", triple: "aarch64-linux-android", clangTarget: "aarch64-linux-android" },
  { abi: "armeabi-v7a", triple: "armv7-linux-androideabi", clangTarget: "armv7a-linux-androideabi" },
  { abi: "x86_64", triple: "x86_64-linux-android", clangTarget: "x86_64-linux-android" },
] as const;

// 发行包只打包 `scripts/android-abis.json` 声明的 ABI；其余架构不编译、不注入，
// 避免每台真机都下载两份永远不会加载的原生库。清单先校验，写错名字不必等几分钟的准备。
const shippedAbis = new Set<string>(JSON.parse(readFileSync(join(app, "scripts/android-abis.json"), "utf8")));
for (const abi of shippedAbis) {
  if (!targets.some(target => target.abi === abi)) throw new Error(`Unknown Android ABI in scripts/android-abis.json: ${abi}`);
}
const shipped = targets.filter(target => shippedAbis.has(target.abi));

const [linuxCache, sherpaCache] = await Promise.all([
  prepareLinuxShell("android", { ...environment, ANDROID_NDK_HOME: ndk }),
  prepareSherpaKws("android"),
]);
const businessBundle = join(generated, "lulu-business.mjs");
await buildBusinessBundle(join(app, "quickjs-host/entry.ts"), businessBundle,
  { release: !process.argv.includes("--dev") });

function compile(target: typeof targets[number]) {
  const { triple, clangTarget } = target;
  const key = triple.replaceAll("-", "_");
  const linker = join(bin, `${clangTarget}24-clang`);
  const extraArgs = `--target=${clangTarget}24 --sysroot=${JSON.stringify(join(toolchain, "sysroot"))}`;
  run("cargo", ["rustc", "--locked", "--release", "--manifest-path", crate,
    "--target-dir", cargoTarget, "--target", triple, "--lib", "--crate-type", "cdylib"], {
    ...environment,
    LULU_SHERPA_CACHE_DIR: sherpaCache,
    [`CC_${key}`]: linker,
    [`AR_${key}`]: join(bin, "llvm-ar"),
    [`CARGO_TARGET_${key.toUpperCase()}_LINKER`]: linker,
    [`BINDGEN_EXTRA_CLANG_ARGS_${key}`]: extraArgs,
  });
}

const temporary = mkdtempSync(join(generated, "android-"));
try {
  const assets = join(temporary, "assets");
  mkdirSync(assets, { recursive: true });
  cpSync(businessBundle, join(assets, "lulu-business.mjs"));
  // AAPT2 expands .gz assets and strips their suffix. The Linux host consumes the original gzip stream.
  cpSync(join(linuxCache, "alpine-minirootfs.tar.gz"), join(assets, "lulu-alpine-rootfs.bin"));
  cpSync(resolve(app, "host/native/linux/licenses"), join(assets, "ThirdPartyLicenses/LinuxShell"), { recursive: true });
  cpSync(resolve(app, "host/native/licenses/xiaomi-camera"), join(assets, "ThirdPartyLicenses/XiaomiCamera"), { recursive: true });

  const jni = join(temporary, "jniLibs");
  cpSync(join(linuxCache, "android/jniLibs"), jni, { recursive: true });
  // 只保留声明过的 ABI 目录；缓存里可能还留着旧架构的 PRoot/Codex 产物。
  for (const abi of readdirSync(jni)) {
    if (!shippedAbis.has(abi)) rmSync(join(jni, abi), { recursive: true, force: true });
  }
  const sharedPackage = "com/lulu/app";
  const java = join(temporary, "java", sharedPackage);
  mkdirSync(java, { recursive: true });
  for (const source of readdirSync(resolve(app, "host/native/android")).filter(name => name.endsWith(".java")))
    cpSync(resolve(app, "host/native/android", source), join(java, source));
  for (const target of shipped) {
    compile(target);
    const destination = join(jni, target.abi);
    mkdirSync(destination, { recursive: true });
    cpSync(join(cargoTarget, target.triple, "release/liblulu_mobile_host.so"),
      join(destination, "liblulu_mobile_host.so"));
    for (const library of ["libsherpa-onnx-c-api.so", "libonnxruntime.so"])
      cpSync(join(sherpaCache, "android/jniLibs", target.abi, library), join(destination, library));
  }
  mkdirSync(resolve(moduleOutput, ".."), { recursive: true });
  rmSync(moduleOutput, { recursive: true, force: true });
  renameSync(temporary, moduleOutput);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
