import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { loadBuildVariables } from "./build-env.mjs";
import { checkElfAlignment } from "./elf-alignment.mjs";

const app = resolve(import.meta.dirname, "..");
export const linuxLock = JSON.parse(readFileSync(join(app, "host/native/linux/sources.lock.json"), "utf8"));
export const linuxCache = join(homedir(), "Library/Caches/lulu-linux");
const codexDirectory = join(linuxCache, "codex", linuxLock.codex.version);
export const codexBinary = join(codexDirectory, "package/vendor", linuxLock.codex.target, "bin/codex");
export const codexCodeModeBinary = join(codexDirectory, "package/vendor", linuxLock.codex.target, "bin/codex-code-mode-host");
const upstream = join(linuxCache, "openminis");

// Codex CLI 只在显式要求时进入安装包；默认由插件在首次启用时按锁定版本下载，
// 见 `business/plugins/builtin/codex/cli-update.ts`。发行包因此不再承担 135 MB 常驻成本。
export function stageIosLinuxResources(target, { bundleCodex = false } = {}) {
  mkdirSync(target, { recursive: true });
  const archive = join(linuxCache, "ios/rootfs.tar.gz");
  if (!existsSync(archive)) throw new Error("Prepare iSH rootfs before packaging iOS");
  copyFileSync(archive, join(target, "alpine-fakefs.tar.gz"));
  if (bundleCodex) {
    mkdirSync(join(target, "LinuxTools"), { recursive: true });
    copyFileSync(codexBinary, join(target, "LinuxTools/codex"));
    copyFileSync(codexCodeModeBinary, join(target, "LinuxTools/codex-code-mode-host"));
    writeFileSync(join(target, "LinuxTools/version"), `${linuxLock.codex.version}\ncode-mode-host\n`);
  }
  cpSync(join(app, "host/native/linux/licenses"), join(target, "ThirdPartyLicenses/LinuxShell"), { recursive: true });
  cpSync(join(app, "host/native/licenses/xiaomi-camera"), join(target, "ThirdPartyLicenses/XiaomiCamera"), { recursive: true });
}
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) {
    throw new Error(`Linux Shell preparation failed: ${command} ${args.join(" ")} (${result.signal ?? result.status})`,
      { cause: result.error });
  }
}
async function download(url, path, sha) {
  if (!existsSync(path)) run("curl", ["-fLsS", url, "-o", path]);
  if (createHash("sha256").update(readFileSync(path)).digest("hex") !== sha)
    throw new Error(`Linux Shell source digest mismatch: ${path}`);
}
export async function prepareLinuxShell(target, buildEnvironment = process.env) {
  mkdirSync(linuxCache, { recursive: true });
  const ios = target === "ios" || target === "all";
  const android = target === "android" || target === "all";
  const prefixResult = spawnSync("brew", ["--prefix"], { encoding: "utf8" });
  const brewPrefix = prefixResult.status === 0 ? prefixResult.stdout.trim() : "/opt/homebrew";
  const lld = join(brewPrefix, "opt/lld/bin");
  for (const tool of ["git", "make", ...(ios ? ["meson", "ninja", "ld.lld"] : [])]) {
    const result = spawnSync("which", [tool], { encoding: "utf8", env: { ...process.env, PATH: `${lld}:${process.env.PATH}` } });
    if (result.status !== 0) throw new Error(`Missing Linux Shell build prerequisite: ${tool}`);
  }
  const llvm = join(brewPrefix, "opt/llvm/bin");
  const archive = join(brewPrefix, "opt/libarchive");
  if (ios && (!existsSync(join(llvm, "clang")) || !existsSync(join(archive, "lib/libarchive.dylib"))))
    throw new Error("iSH requires Homebrew llvm and libarchive");
  const ndk = buildEnvironment.ANDROID_NDK_HOME ?? join(homedir(), "Library/Android/sdk/ndk/28.2.13676358");
  if (android && !existsSync(join(ndk, "toolchains/llvm"))) throw new Error(`Missing Android NDK: ${ndk}`);
  if (!existsSync(join(upstream, ".git"))) {
    run("git", ["clone", "--no-checkout", "https://github.com/OpenMinis/OpenMinis.git", upstream]);
    run("git", ["checkout", "--detach", linuxLock.openminis], { cwd: upstream });
  }
  const rev = path => spawnSync("git", ["rev-parse", "HEAD"], { cwd: path, encoding: "utf8" }).stdout.trim();
  if (rev(upstream) !== linuxLock.openminis) throw new Error("OpenMinis cache revision mismatch");
  for (const name of [...(ios ? ["ish"] : []), ...(android ? ["proot"] : [])]) {
    run("git", ["submodule", "update", "--init", `deps/${name}`], { cwd: upstream });
    if (rev(join(upstream, "deps", name)) !== linuxLock[name]) throw new Error(`${name} revision mismatch`);
  }
  await download(linuxLock.alpine.url, join(linuxCache, "alpine-minirootfs.tar.gz"), linuxLock.alpine.sha256);
  const bundleCodex = Boolean(buildEnvironment.LULU_BUNDLE_CODEX);
  if (bundleCodex) {
    mkdirSync(codexDirectory, { recursive: true });
    const codexArchive = join(codexDirectory, "linux-arm64.tgz");
    await download(linuxLock.codex.url, codexArchive, linuxLock.codex.sha256);
    if (!existsSync(codexBinary) || !existsSync(codexCodeModeBinary)) {
      run("tar", ["-xzf", codexArchive, "-C", codexDirectory, ...["codex", "codex-code-mode-host"].map(name => `package/vendor/${linuxLock.codex.target}/bin/${name}`)]);
    }
    chmodSync(codexBinary, 0o755);
    chmodSync(codexCodeModeBinary, 0o755);
  }
  if (android) {
    const destination = join(linuxCache, "android/jniLibs/arm64-v8a");
    mkdirSync(destination, { recursive: true });
    const proot = join(destination, "libproot.so");
    const loader = join(destination, "libproot-loader.so");
    await download(`https://raw.githubusercontent.com/OpenMinis/OpenMinis/${linuxLock.openminis}/${linuxLock.loader.path}`, loader, linuxLock.loader.sha256);
    const offset = linuxLock.loader.pokedataWorkaroundOffset;
    const pairedProot = join(linuxCache, `android/proot-${linuxLock.loader.sha256.slice(0, 12)}-${offset}.so`);
    if (!existsSync(pairedProot)) {
      await download(linuxLock.talloc.url, join(linuxCache, "talloc-2.4.2.tar.gz"), linuxLock.talloc.sha256);
      const build = join(upstream, "deps/build/proot-android");
      mkdirSync(build, { recursive: true });
      copyFileSync(join(linuxCache, "talloc-2.4.2.tar.gz"), join(build, "talloc-2.4.2.tar.gz"));
      // The installed Termux loader has a different stub offset from the fork-built loader.
      const makefile = join(upstream, "deps/proot/src/GNUmakefile");
      const recipe = /^\t(?:readelf -s \$< \| awk -f loader\/loader-info\.awk|printf .*offset_to_pokedata_workaround.*) > \$@$/m;
      const original = readFileSync(makefile, "utf8");
      if (!recipe.test(original)) throw new Error(`PRoot loader-info recipe was not found: ${makefile}`);
      writeFileSync(makefile, original.replace(recipe, () =>
        `\tprintf '%s\\n' '#include <unistd.h>' 'const ssize_t offset_to_pokedata_workaround=${offset};' > $@`));
      // Keep the fixed upstream's standalone talloc build and Termux loader installation.
      const script = readFileSync(join(upstream, "deps/build_proot.sh"), "utf8")
        .replace("-Wl,-z,noexecstack -pie", "-Wl,-z,noexecstack -Wl,-z,max-page-size=16384 -pie");
      const patched = join(upstream, "deps/build_proot-lulu.sh");
      writeFileSync(patched, script);
      run("bash", [patched], { env: { ...buildEnvironment, ANDROID_NDK_HOME: ndk } });
      copyFileSync(join(upstream, "src/android/app/src/main/jniLibs/arm64-v8a/libproot.so"), pairedProot);
    }
    copyFileSync(pairedProot, proot);
    checkElfAlignment(proot);
    checkElfAlignment(loader);
    if (bundleCodex) {
      copyFileSync(codexBinary, join(destination, "liblulu-codex.so"));
      checkElfAlignment(join(destination, "liblulu-codex.so"));
      copyFileSync(codexCodeModeBinary, join(destination, "liblulu-codex-code-mode-host.so"));
      checkElfAlignment(join(destination, "liblulu-codex-code-mode-host.so"));
    } else {
      // 缓存目录跨多次构建复用；不打包时清掉上一轮的 CLI，避免它被悄悄带进新安装包。
      for (const stale of ["liblulu-codex.so", "liblulu-codex-code-mode-host.so"]) rmSync(join(destination, stale), { force: true });
    }
  }
  if (ios) {
    const ish = join(upstream, "deps/ish");
    for (const name of ["ish-app-process-lifetime.patch", "ish-arm64-halfword-lanes.patch", "ish-parent-death-signal.patch"]) {
      const patch = join(app, "host/native/linux", name);
      const alreadyApplied = spawnSync("git", ["apply", "--reverse", "--check", patch], { cwd: ish, stdio: "ignore" }).status === 0;
      if (!alreadyApplied) run("git", ["apply", patch], { cwd: ish });
    }
    const env = { ...process.env, PATH: `${llvm}:${lld}:${process.env.PATH}`, PKG_CONFIG_PATH: `${archive}/lib/pkgconfig` };
    run("git", ["submodule", "update", "--init", "deps/libapps"], { cwd: ish });
    if (!existsSync(join(ish, "build-ios/libish.a")) || !existsSync(join(ish, "build-ios-sim/libish.a")))
      run("bash", [join(upstream, "deps/build_ish.sh"), "release", "--all"], { env });
    for (const build of ["build-ios", "build-ios-sim"])
      run("ninja", ["-C", build, "libish.a", "libish_emu.a"], { cwd: ish, env });
    if (!existsSync(join(ish, "build-native/build.ninja")))
      run("meson", ["setup", "build-native", "--buildtype=release", "-Dlog=", "-Dkernel=ish", "-Dengine=asbestos", "-Dguest_arch=arm64"], { cwd: ish, env });
    run("ninja", ["-C", "build-native", "tools/fakefsify"], { cwd: ish, env });
    const root = join(linuxCache, "ios/rootfs");
    mkdirSync(join(linuxCache, "ios"), { recursive: true });
    if (!existsSync(join(linuxCache, "ios/rootfs.tar.gz"))) {
      run(join(ish, "build-native/tools/fakefsify"), [join(linuxCache, "alpine-minirootfs.tar.gz"), root]);
      run("tar", ["-czf", join(linuxCache, "ios/rootfs.tar.gz"), "-C", root, "."]);
    }
  }
  return linuxCache;
}
if (process.argv[1] === import.meta.filename) await prepareLinuxShell(process.argv[2] ?? "all", { ...process.env, ...loadBuildVariables() });
