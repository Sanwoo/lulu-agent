import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadBuildVariables } from "./build-env.mjs";
import { devTarget } from "./dev-target.mts";

const usage = `Usage:
  pnpm dev:android:emulator [SERIAL] [options]
  pnpm dev:android:device [SERIAL] [options]

Options:
  --target <emulator|device>   Internal target kind set by the root command
  --device <SERIAL>            adb serial; same as the positional argument
  --variant <release|debug>    release (default) or debug
  --build-only                 Build without installing (release only)
  --no-bundler                 Pass --no-bundler to expo run:android
  --signing-properties <file>  Release signing properties (release only)
  -h, --help                   Show this help

Examples:
  pnpm dev:android:emulator
  pnpm dev:android:device <SERIAL>
  pnpm dev:android:emulator --variant debug

pnpm forwards arguments after the script name directly; do not add --.
`;

const { values, positionals, tokens } = parseArgs({
  allowPositionals: true,
  tokens: true,
  options: {
    help: { type: "boolean", short: "h" },
    target: { type: "string" },
    device: { type: "string" },
    variant: { type: "string", default: "release" },
    "build-only": { type: "boolean" },
    "no-bundler": { type: "boolean" },
    "signing-properties": { type: "string" },
  },
});
if (values.help) {
  process.stdout.write(usage);
  process.exit(0);
}
if (values["build-only"] && values.variant !== "release") {
  throw new Error("--build-only is only supported with --variant release");
}
if (positionals.length > 1) throw new Error("Pass at most one adb serial");
if (values.device && positionals[0]) {
  throw new Error("Pass the serial once, either positionally or with --device");
}
const target = devTarget(values.target, tokens, ["emulator", "device"]);
let device = values.device ?? positionals[0];
if (target && device) {
  const isEmulator = device.startsWith("emulator-");
  if ((target === "emulator") !== isEmulator) {
    throw new Error(`Device ${device} does not match --target ${target}`);
  }
}
const app = resolve(import.meta.dirname, "..");
const signingProperties = values["signing-properties"];
if (signingProperties && values.variant !== "release") {
  throw new Error("--signing-properties requires the release variant");
}
const options = {
  cwd: app,
  env: { ...loadBuildVariables(), ...process.env },
  stdio: "inherit",
} as const;
const sdk = options.env.ANDROID_HOME;
const adb = sdk ? join(sdk, "platform-tools", "adb") : "adb";

if (target && !device && !values["build-only"]) {
  const entries = execFileSync(adb, ["devices"], { encoding: "utf8" })
    .split("\n").slice(1)
    .map(line => line.trim().split(/\s+/))
    .filter(([serial]) => Boolean(serial));
  const serials = entries
    .filter(([, state]) => state === "device")
    .map(([serial]) => serial)
    .filter(serial => target === "emulator" ? serial.startsWith("emulator-") : !serial.startsWith("emulator-"));
  if (serials.length === 1) {
    device = serials[0];
  } else if (serials.length === 0) {
    const visible = entries.map(([serial, state]) => `${serial} (${state})`).join(", ");
    throw new Error(`No Android ${target} found.${visible ? ` adb reports: ${visible}.` : ""} ${target === "emulator" ? "Start an emulator" : "Connect a device"} or pass a serial.`);
  } else {
    throw new Error(`Multiple Android ${target}s found; pass one serial.`);
  }
}

const development = values.variant !== "release";
execFileSync("pnpm", ["prepare:android", ...(development ? ["--dev"] : [])], options);
if (values.variant !== "release") {
  const expoArgs = ["exec", "expo", "run:android"];
  if (device) expoArgs.push("--device", device);
  if (values["no-bundler"]) expoArgs.push("--no-bundler");
  execFileSync("pnpm", expoArgs, options);
  process.exit(0);
}

execFileSync("pnpm", ["exec", "expo", "prebuild", "--platform", "android", "--clean", "--no-install"], options);
const android = join(app, "android");
execFileSync(join(android, "gradlew"), [":app:assembleRelease"], {
  ...options,
  cwd: android,
  env: signingProperties ? { ...options.env, LULU_ANDROID_SIGNING_PROPERTIES: resolve(signingProperties) } : options.env,
});
const output = join(android, "app/build/outputs/apk/release");
// AGP 把每个产物的真实文件名写进 output-metadata.json；直接读它，不猜 ABI 拆分命名。
const metadata = join(output, "output-metadata.json");
if (!existsSync(metadata)) throw new Error(`Gradle did not write ${metadata}`);
const { elements } = JSON.parse(readFileSync(metadata, "utf8")) as { elements: { outputFile: string }[] };
if (!elements?.length) throw new Error(`${metadata} lists no APK`);
const apks = elements.map(element => join(output, element.outputFile));
for (const apk of apks) process.stdout.write(`${apk}\n`);

if (!values["build-only"]) {
  const targetArgs = device ? ["-s", device] : [];
  const config = JSON.parse(readFileSync(join(app, "app.json"), "utf8"));
  const bundle = config.expo.android.package;
  // 启用 ABI 拆分后一次会有多个 APK；逐个安装，设备只会接受与自身架构匹配的那份。
  for (const apk of apks) execFileSync(adb, [...targetArgs, "install", "-r", apk], options);
  execFileSync(adb, [...targetArgs, "shell", "am", "start", "-W", "-n", `${bundle}/.MainActivity`], options);
}
