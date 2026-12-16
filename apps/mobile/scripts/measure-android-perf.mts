import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadBuildVariables } from "./build-env.mjs";

const usage = `Usage:
  pnpm measure:android [SERIAL] [options]

Options:
  --device <SERIAL>    adb serial; same as the positional argument
  --label <NAME>       device display name for the report (for example "Xiaomi 15")
  --runs <n>           valid measured runs (default 50)
  --warmup <n>         discarded warm-up runs before measured samples (default 2)
  --settle-ms <ms>     wait after the PERF ready marker before the first tap (default 2500)
  --step-ms <ms>       wait between navigation steps (default 500)
  --out <dir>          output directory relative to the repository root, or absolute (default docs/perf)
  -h, --help           Show this help

Prerequisites:
  pnpm dev:android:device "<ADB_SERIAL>"  (installs the current Release APK first)
  The device must be unlocked and awake, with screen timeout disabled or stay-awake enabled.
  The app must be on the default home screen with no active plugin stage, running task, expanded compose controls,
  or configured voice API key (otherwise automatic wake standby can prompt for microphone access or add KWS load):
  the script discovers connection-settings on the home screen and nav-voice after opening management, then measures
  home → settings → voice → home navigation through those cached coordinates.
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    help: { type: "boolean", short: "h" },
    device: { type: "string" },
    label: { type: "string" },
    runs: { type: "string", default: "50" },
    warmup: { type: "string", default: "2" },
    "settle-ms": { type: "string", default: "2500" },
    "step-ms": { type: "string", default: "500" },
    out: { type: "string", default: "docs/perf" },
  },
});

if (values.help) {
  process.stdout.write(usage);
  process.exit(0);
}
if (positionals.length > 1) throw new Error("Pass at most one adb serial");
if (values.device !== undefined && positionals[0] !== undefined) {
  throw new Error("Pass the serial once, either positionally or with --device");
}
const requestedSerial = (values.device ?? positionals[0])?.trim();
if (requestedSerial === "") throw new Error("adb serial cannot be empty");

function integerOption(name: string, raw: string | undefined, minimum: number): number {
  const text = raw?.trim() ?? "";
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`--${name} must be ${minimum === 1 ? "a positive" : "a non-negative"} integer`);
  }
  return value;
}

const runs = integerOption("runs", values.runs, 1);
const warmup = integerOption("warmup", values.warmup, 0);
const settleMs = integerOption("settle-ms", values["settle-ms"], 0);
const stepMs = integerOption("step-ms", values["step-ms"], 0);
const outOption = values.out?.trim();
if (!outOption) throw new Error("--out must not be empty");

const APP_ROOT = resolve(import.meta.dirname, "..");
const REPO_ROOT = resolve(APP_ROOT, "../..");
const appConfig = JSON.parse(readFileSync(join(APP_ROOT, "app.json"), "utf8")) as {
  expo?: { android?: { package?: string } };
};
const BUNDLE = appConfig.expo?.android?.package;
if (!BUNDLE) throw new Error("Could not read expo.android.package from apps/mobile/app.json");
// 与 LuluHostModule 的 logcat tag 保持一致。
const PERF_TAG = "LuluPerf";
const MAX_CONSECUTIVE_FAILURES = 3;
const environment = loadBuildVariables();
const adb = environment.ANDROID_HOME ? join(environment.ANDROID_HOME, "platform-tools", "adb") : "adb";
const outRoot = isAbsolute(outOption) ? resolve(outOption) : resolve(REPO_ROOT, outOption);

interface AdbResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: NodeJS.ErrnoException;
}

function adbExec(args: string[], timeout = 30_000): AdbResult {
  const result = spawnSync(adb, args, { encoding: "utf8", timeout, maxBuffer: 32 * 1024 * 1024 });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    ...(result.error ? { error: result.error as NodeJS.ErrnoException } : {}),
  };
}

function adbChecked(args: string[], timeout = 30_000): string {
  const result = adbExec(args, timeout);
  const command = `adb ${args.join(" ")}`;
  if (result.error) {
    const code = result.error.code;
    const reason = code === "ETIMEDOUT" ? "timed out" : code === "ENOENT" ? "failed to start" : "failed";
    throw new Error(`${command} ${reason}${code ? ` (${code})` : ""}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n");
    const status = result.status === null ? "without exit status" : `with code ${result.status}`;
    const signal = result.signal ? ` (signal ${result.signal})` : "";
    throw new Error(`${command} failed ${status}${signal}${detail ? `\n${detail}` : ""}`);
  }
  return result.stdout;
}

function deviceStateAdvice(state: string): string {
  if (state === "unauthorized") return "authorize USB debugging on the device and retry.";
  if (state.startsWith("no permissions")) return "check USB permissions or restart the adb server, then retry.";
  if (state === "offline") return "reconnect the USB cable or restart the adb server, then retry.";
  if (/^(recovery|bootloader|sideload)\b/.test(state)) return `device is in ${state}; boot into Android and retry.`;
  return "check the USB connection, keep the device unlocked, or restart adb and retry.";
}

function resolveSerial(requested: string | undefined): string {
  const entries = adbChecked(["devices"]).split("\n").slice(1).flatMap(line => {
    const match = line.trim().match(/^(\S+)\s+(.+)$/);
    return match ? [{ serial: match[1], state: match[2].trim() }] : [];
  });
  let serial = requested;
  if (!serial) {
    const physical = entries.filter(entry => entry.state === "device" && !entry.serial.startsWith("emulator-"));
    if (physical.length === 1) {
      serial = physical[0].serial;
    } else if (physical.length === 0) {
      const visible = entries.map(entry => `${entry.serial} (${entry.state})`).join(", ");
      throw new Error(`No connected physical Android device.${visible ? ` adb reports: ${visible}.` : ""} Connect a device and enable USB debugging.`);
    } else {
      throw new Error(`Multiple Android devices found (${physical.map(entry => entry.serial).join(", ")}); pass one serial.`);
    }
  }
  const found = entries.find(entry => entry.serial === serial);
  if (!found) throw new Error(`Android device ${serial} is not listed by adb devices.`);
  if (found.state !== "device") {
    throw new Error(`Android device ${serial} is ${found.state}; ${deviceStateAdvice(found.state)}`);
  }
  return serial;
}

const serial = resolveSerial(requestedSerial);
if (serial.startsWith("emulator-")) throw new Error("Performance measurements require a physical Android device, not an emulator.");

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
function sleep(ms: number): void {
  if (ms > 0) Atomics.wait(sleepBuffer, 0, 0, ms);
}
function shell(command: string, timeout = 30_000): string {
  return adbChecked(["-s", serial, "shell", command], timeout).replace(/\r/g, "");
}
function shellTrimmed(command: string): string {
  return shell(command).trim();
}
function prop(name: string): string {
  return shellTrimmed(`getprop ${name}`);
}
function execOut(args: string[]): string {
  return adbChecked(["-s", serial, "exec-out", ...args]);
}
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function parseFirstNumber(text: string, pattern: RegExp, description: string): number {
  const match = text.match(pattern);
  if (!match) throw new Error(`Could not parse ${description} from: ${text.trim().slice(0, 200)}`);
  return Number(match[1]);
}

interface BatteryInfo {
  level: number;
  acPowered: boolean;
  usbPowered: boolean;
  temperatureC: number;
}

function readBattery(): BatteryInfo {
  const output = shell("dumpsys battery");
  return {
    level: parseFirstNumber(output, /\blevel:\s*(\d+)/, "battery level"),
    acPowered: /AC powered:\s*true/.test(output),
    usbPowered: /USB powered:\s*true/.test(output),
    temperatureC: parseFirstNumber(output, /\btemperature:\s*(-?\d+)/, "battery temperature") / 10,
  };
}

function powerLabel(battery: BatteryInfo): string {
  return battery.acPowered ? "（AC 供电）" : battery.usbPowered ? "（USB 供电）" : "";
}

function readPackageInfo(): { versionName: string; versionCode: number; primaryCpuAbi: string; apkSha256: string } {
  const dump = shell(`dumpsys package ${BUNDLE}`);
  if (!/versionName=/.test(dump)) {
    throw new Error(`${BUNDLE} is not installed. Build and install the Release APK first: pnpm dev:android:device "${serial}"`);
  }
  const flagsMatch = dump.match(/\bpkgFlags=\[([^\]]*)\]/);
  if (!flagsMatch) {
    throw new Error(`Could not parse package flags for ${BUNDLE} from dumpsys package:\n${dump.trim().slice(0, 200) || "(empty output)"}`);
  }
  if (flagsMatch[1].includes("DEBUGGABLE")) {
    throw new Error(`Installed ${BUNDLE} is debuggable. Build and install the Release APK first: pnpm dev:android:device "${serial}"`);
  }
  const versionName = dump.match(/versionName=(\S+)/)?.[1];
  const versionCode = dump.match(/versionCode=(\d+)/)?.[1];
  const primaryCpuAbi = dump.match(/primaryCpuAbi=(\S+)/)?.[1] ?? "unknown";
  if (!versionName || !versionCode) {
    throw new Error(`Could not parse ${BUNDLE} version from dumpsys package:\n${dump.trim().slice(0, 200) || "(empty output)"}`);
  }
  const packagePathLine = shellTrimmed(`pm path ${BUNDLE}`).split("\n").find(line => line.startsWith("package:"));
  if (!packagePathLine) throw new Error(`Could not locate installed APK path for ${BUNDLE}`);
  const apkPath = packagePathLine.slice("package:".length).trim();
  const shaOutput = shellTrimmed(`sha256sum ${shellQuote(apkPath)}`);
  const apkSha256 = shaOutput.match(/\b([0-9a-f]{64})\b/)?.[1];
  if (!apkSha256) throw new Error(`Could not read installed APK SHA-256: ${shaOutput}`);
  return { versionName, versionCode: Number(versionCode), primaryCpuAbi, apkSha256 };
}

interface GitState {
  ref: string;
  dirty: boolean | null;
  note?: string;
}

function gitState(): GitState {
  const runGit = (args: string[]) => spawnSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8" });
  const failure = (label: string, result: ReturnType<typeof runGit>) => {
    const detail = (result.stderr?.trim() || result.stdout?.trim() || result.error?.message || "unknown error").replace(/\s+/g, " ");
    const code = result.status === null ? "" : ` (exit ${result.status})`;
    return `${label} failed${code}: ${detail.slice(0, 200)}`;
  };
  const refResult = runGit(["rev-parse", "--short", "HEAD"]);
  if (refResult.error || refResult.status !== 0) {
    return { ref: "unknown", dirty: null, note: failure("git rev-parse", refResult) };
  }
  const ref = refResult.stdout.trim();
  const statusResult = runGit(["status", "--porcelain"]);
  if (statusResult.error || statusResult.status !== 0) {
    return { ref, dirty: null, note: failure("git status", statusResult) };
  }
  return { ref, dirty: statusResult.stdout.trim().length > 0 };
}

const pad2 = (value: number) => String(value).padStart(2, "0");

function formatDateTime(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const hours = Math.floor(Math.abs(offsetMinutes) / 60);
  const minutes = Math.abs(offsetMinutes) % 60;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())} UTC${sign}${pad2(hours)}:${pad2(minutes)}`;
}

function fileStamp(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "device";
}

interface DeviceMetadata {
  manufacturer: string;
  model: string;
  device: string;
  androidVersion: string;
  sdk: number;
  incremental: string;
  miOsVersion: string;
  miUiVersion: string;
  physicalSize: string;
  density: string;
  brightness: string;
  animationScales: { window: string; transition: string; animator: string };
  packageInfo: { versionName: string; versionCode: number; primaryCpuAbi: string; apkSha256: string };
  git: GitState;
}

function readSdk(): number {
  const raw = prop("ro.build.version.sdk");
  const sdk = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(sdk) || sdk <= 0) {
    throw new Error(`Could not parse Android SDK version from ro.build.version.sdk: ${raw || "(empty)"}`);
  }
  return sdk;
}

function readMetadata(): DeviceMetadata {
  const packageInfo = readPackageInfo();
  const wmSize = shellTrimmed("wm size");
  const sizeMatch = wmSize.match(/Physical size:\s*(\d+x\d+)/);
  const wmDensity = shellTrimmed("wm density");
  const densityMatch = wmDensity.match(/Physical density:\s*(\d+)/);
  return {
    manufacturer: prop("ro.product.manufacturer"),
    model: prop("ro.product.model"),
    device: prop("ro.product.device"),
    androidVersion: prop("ro.build.version.release"),
    sdk: readSdk(),
    incremental: prop("ro.build.version.incremental"),
    miOsVersion: prop("ro.mi.os.version.incremental") || prop("ro.mi.os.version.name"),
    miUiVersion: prop("ro.miui.ui.version.name"),
    physicalSize: sizeMatch?.[1] ?? wmSize.trim(),
    density: densityMatch?.[1] ?? wmDensity.trim(),
    brightness: shellTrimmed("settings get system screen_brightness"),
    animationScales: {
      window: shellTrimmed("settings get global window_animation_scale"),
      transition: shellTrimmed("settings get global transition_animation_scale"),
      animator: shellTrimmed("settings get global animator_duration_scale"),
    },
    packageInfo,
    git: gitState(),
  };
}

function ensureDeviceAwake(): void {
  const power = shell("dumpsys power");
  const wakefulness = power.match(/mWakefulness=(\w+)/)?.[1] ?? power.match(/Wakefulness:\s*(\w+)/)?.[1];
  if (!wakefulness) {
    throw new Error(`Could not determine device wakefulness from dumpsys power:\n${power.trim().slice(0, 300) || "(empty output)"}`);
  }
  if (wakefulness.toLowerCase() !== "awake") {
    throw new Error(`Android device is not awake (${wakefulness}); unlock it and keep the screen awake before measuring.`);
  }
  const window = shell("dumpsys window");
  const lockStates = ["mShowingLockscreen", "mDreamingLockscreen", "mKeyguardShowing", "isStatusBarKeyguard"]
    .map(name => ({ name, value: window.match(new RegExp(`\\b${name}=(true|false)`))?.[1] }))
    .filter(entry => entry.value !== undefined);
  if (lockStates.length === 0) {
    throw new Error(`Could not determine lock screen state from dumpsys window:\n${window.trim().slice(0, 300) || "(empty output)"}`);
  }
  if (lockStates.some(entry => entry.value === "true")) {
    throw new Error("Android device is locked; unlock it before measuring.");
  }
}

interface Point { x: number; y: number }
interface ScreenSize { width: number; height: number }
interface Controls { settings: Point; voiceNav: Point; screen: ScreenSize }

const BOUNDS_PATTERN = /bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"/;

function parseBounds(tag: string): [number, number, number, number] | undefined {
  const match = tag.match(BOUNDS_PATTERN);
  if (!match) return undefined;
  const bounds = match.slice(1).map(Number);
  const [x1, y1, x2, y2] = bounds as [number, number, number, number];
  if (!bounds.every(Number.isFinite) || x2 <= x1 || y2 <= y1) return undefined;
  return [x1, y1, x2, y2];
}

function nodeCenter(tag: string, testID: string): Point | undefined {
  if (!tag.includes(`resource-id="${testID}"`)) return undefined;
  const bounds = parseBounds(tag);
  if (!bounds) return undefined;
  return { x: Math.round((bounds[0] + bounds[2]) / 2), y: Math.round((bounds[1] + bounds[3]) / 2) };
}

function findNodeCenter(tags: string[], testID: string): Point | undefined {
  for (const tag of tags) {
    const point = nodeCenter(tag, testID);
    if (point) return point;
  }
  return undefined;
}

function pointInBounds(point: Point, bounds: [number, number, number, number]): boolean {
  return point.x >= bounds[0] && point.x <= bounds[2] && point.y >= bounds[1] && point.y <= bounds[3];
}

function dumpUiHierarchy(): { tags: string[]; rootBounds: [number, number, number, number] } {
  const dumpPath = "/sdcard/lulu-perf-window.xml";
  shell(`rm -f ${dumpPath}`);
  let completed = false;
  let primaryError: unknown;
  try {
    const dump = shell(`uiautomator dump ${dumpPath}`, 20_000);
    if (!/dumped to/i.test(dump)) throw new Error(`uiautomator dump failed: ${dump.trim().slice(0, 200) || "no output"}`);
    const xml = execOut(["cat", dumpPath]).replace(/\r/g, "");
    const tags = xml.match(/<node\b[^>]*>/g) ?? [];
    const rootBounds = tags[0] ? parseBounds(tags[0]) : undefined;
    if (!rootBounds) throw new Error("Could not determine the UI hierarchy screen bounds.");
    completed = true;
    return { tags, rootBounds };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      shell(`rm -f ${dumpPath}`);
    } catch (cleanupError) {
      if (completed) throw cleanupError;
      const primaryMessage = primaryError instanceof Error ? primaryError.message : String(primaryError);
      const cleanupMessage = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      throw new Error(`${primaryMessage}\nDevice temporary file cleanup failed: ${cleanupMessage}`, { cause: primaryError });
    }
  }
}

function requireControl(tags: string[], testID: string, rootBounds: [number, number, number, number], hint: string): Point {
  const point = findNodeCenter(tags, testID);
  if (!point) throw new Error(`Could not find control ${testID} in the UI hierarchy. ${hint}`);
  if (!pointInBounds(point, rootBounds)) {
    throw new Error(`Control ${testID} coordinates fall outside the screen bounds: ${point.x},${point.y}.`);
  }
  return point;
}

function discoverControls(): Controls {
  launchApp();
  sleep(settleMs);
  const home = dumpUiHierarchy();
  const settings = requireControl(home.tags, "connection-settings", home.rootBounds,
    "Ensure the app is on the default home screen with no active plugin stage, running task, expanded compose controls, or configured voice API key.");
  const screen = { width: home.rootBounds[2] - home.rootBounds[0], height: home.rootBounds[3] - home.rootBounds[1] };
  if (screen.width <= screen.height) {
    throw new Error(`Expected landscape UI, got ${screen.width}x${screen.height}.`);
  }
  shell(`input tap ${settings.x} ${settings.y}`);
  waitForLogEvent(events => {
    const drop = events.find(event => event.kind === "drop");
    if (drop) throw new Error(`Navigation probe reported a dropped marker: ${drop.detail}`);
    return events.find(event => event.kind === "end"
      && event.seq === 1 && event.navKind === "enter_management" && event.state === "manage:settings");
  }, "end seq=1 kind=enter_management state=manage:settings", 5_000);
  sleep(stepMs);
  const management = dumpUiHierarchy();
  const voiceNav = requireControl(management.tags, "nav-voice", management.rootBounds,
    "Ensure the voice runtime is available and the management space finished opening from connection-settings.");
  return { settings, voiceNav, screen };
}

interface PerfEvent {
  pid: number;
  kind: "ready" | "start" | "end" | "drop";
  seq?: number;
  navKind?: string;
  target?: string;
  state?: string;
  ms?: number;
  detail?: string;
}

const START_MARKER = /^PERF v=2 start seq=(\d+) kind=(\S+) target=(\S+)$/;
const END_MARKER = /^PERF v=2 end seq=(\d+) kind=(\S+) state=(\S+) ms=([0-9.]+)$/;
const DROP_MARKER = /^PERF v=2 drop seq=\d+ kind=\S+ expected=\S+ state=\S+ reason=\S+$/;

function parsePerfLog(log: string): PerfEvent[] {
  const prefix = new RegExp(`\\b(\\d+)\\s+\\d+\\s+I\\s+${PERF_TAG}:\\s*(PERF\\s+.*)$`);
  const events: PerfEvent[] = [];
  for (const line of log.split("\n")) {
    const match = line.match(prefix);
    if (!match) continue;
    const pid = Number(match[1]);
    const message = match[2].trim();
    if (message === "PERF v=2 ready") {
      events.push({ pid, kind: "ready" });
      continue;
    }
    const start = message.match(START_MARKER);
    if (start) {
      events.push({ pid, kind: "start", seq: Number(start[1]), navKind: start[2], target: start[3] });
      continue;
    }
    const end = message.match(END_MARKER);
    if (end) {
      const ms = Number(end[4]);
      if (!Number.isFinite(ms)) throw new Error(`Malformed LuluPerf marker: ${message}`);
      events.push({ pid, kind: "end", seq: Number(end[1]), navKind: end[2], state: end[3], ms });
      continue;
    }
    if (DROP_MARKER.test(message)) {
      events.push({ pid, kind: "drop", detail: message });
      continue;
    }
    throw new Error(`Unsupported or malformed LuluPerf marker: ${message}. Rebuild and install the current Release APK.`);
  }
  return events;
}

function readPerfLog(): string {
  return adbChecked(["-s", serial, "logcat", "-d", "-v", "threadtime", "-s", `${PERF_TAG}:I`], 20_000)
    .replace(/\r/g, "")
    .split("\n")
    .filter(line => line.includes(`${PERF_TAG}:`))
    .join("\n");
}

function waitForLogEvent(predicate: (events: PerfEvent[]) => PerfEvent | undefined, description: string, timeoutMs: number): PerfEvent {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const event = predicate(parsePerfLog(readPerfLog()));
    if (event) return event;
    sleep(50);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

type StepAction = "tap-settings" | "tap-voice-nav" | "back";

interface ExpectedStep {
  action: StepAction;
  seq: number;
  navKind: string;
  state: string;
}

const STEPS: readonly ExpectedStep[] = [
  { action: "tap-settings", seq: 1, navKind: "enter_management", state: "manage:settings" },
  { action: "tap-voice-nav", seq: 2, navKind: "switch_space", state: "manage:voice" },
  { action: "back", seq: 3, navKind: "back_home", state: "home" },
  { action: "tap-settings", seq: 4, navKind: "enter_management", state: "manage:settings" },
  { action: "back", seq: 5, navKind: "back_home", state: "home" },
  { action: "tap-settings", seq: 6, navKind: "enter_management", state: "manage:settings" },
  { action: "tap-voice-nav", seq: 7, navKind: "switch_space", state: "manage:voice" },
  { action: "back", seq: 8, navKind: "back_home", state: "home" },
];

interface GroupDefinition {
  path: string;
  status: string;
  seqs: readonly number[];
}

const GROUPS = [
  { path: "首次进入管理空间（设置页）", status: "首次（每轮新进程，页面首次挂载）", seqs: [1] },
  { path: "再次进入管理空间", status: "热页（同进程页面复用，每轮 2 次）", seqs: [4, 6] },
  { path: "首次进入语音页（管理页导航）", status: "首次（同进程冷页，页面首次挂载）", seqs: [2] },
  { path: "再次进入语音页", status: "热页（同进程页面复用）", seqs: [7] },
  { path: "返回桌宠首页（从管理空间）", status: "辅助（每轮 1 次）", seqs: [5] },
  { path: "返回桌宠首页（从语音页）", status: "辅助（每轮 2 次）", seqs: [3, 8] },
] as const satisfies readonly GroupDefinition[];

interface DurationSample {
  seq: number;
  ms: number;
}

interface RunResult {
  log: string;
  durations: DurationSample[];
}

function launchApp(): number {
  shell(`am force-stop ${BUNDLE}`);
  sleep(250);
  adbChecked(["-s", serial, "logcat", "-c"], 20_000);
  const startOutput = shell(`am start -W -n ${BUNDLE}/.MainActivity`, 30_000);
  if (/\bError:/.test(startOutput) || !/\bStatus:\s*ok\b/i.test(startOutput)) {
    throw new Error(`am start failed to launch ${BUNDLE}/.MainActivity:\n${startOutput.trim() || "(empty output)"}`);
  }
  const ready = waitForLogEvent(events => events.find(event => event.kind === "ready"), "PERF ready", 20_000);
  return ready.pid;
}

function executeRun(controls: Controls): RunResult {
  const runPid = launchApp();
  sleep(settleMs);
  for (const step of STEPS) {
    if (step.action === "tap-settings") {
      shell(`input tap ${controls.settings.x} ${controls.settings.y}`);
    } else if (step.action === "tap-voice-nav") {
      shell(`input tap ${controls.voiceNav.x} ${controls.voiceNav.y}`);
    } else {
      shell("input keyevent 4");
    }
    waitForLogEvent(
      events => {
        const drop = events.find(event => event.pid === runPid && event.kind === "drop");
        if (drop) throw new Error(`Navigation probe reported a dropped marker: ${drop.detail}`);
        return events.find(event => event.pid === runPid && event.kind === "end"
          && event.seq === step.seq && event.navKind === step.navKind && event.state === step.state);
      },
      `end seq=${step.seq} kind=${step.navKind} state=${step.state}`,
      5_000,
    );
    sleep(stepMs);
  }
  const log = readPerfLog();
  const events = parsePerfLog(log).filter(event => event.pid === runPid);
  const drops = events.filter(event => event.kind === "drop");
  if (drops.length > 0) {
    throw new Error(`Navigation probe reported dropped markers: ${drops.map(event => event.detail).join("; ")}`);
  }
  const readyEvents = events.filter(event => event.kind === "ready");
  if (readyEvents.length !== 1) throw new Error(`Expected one PERF ready marker for pid ${runPid}, found ${readyEvents.length}`);
  const starts = events.filter(event => event.kind === "start");
  const ends = events.filter(event => event.kind === "end");
  if (starts.length !== STEPS.length || ends.length !== STEPS.length) {
    throw new Error(`Expected ${STEPS.length} start and end markers for pid ${runPid}, found ${starts.length} start and ${ends.length} end`);
  }
  const durations: DurationSample[] = [];
  for (const step of STEPS) {
    const stepStarts = starts.filter(event => event.seq === step.seq);
    const stepEnds = ends.filter(event => event.seq === step.seq);
    if (stepStarts.length !== 1 || stepEnds.length !== 1) {
      throw new Error(`Expected exactly one start and one end for seq=${step.seq}, found ${stepStarts.length} start and ${stepEnds.length} end`);
    }
    const start = stepStarts[0];
    const end = stepEnds[0];
    if (start.navKind !== step.navKind || start.target !== step.state) {
      throw new Error(`Mismatched start marker seq=${step.seq}: expected kind=${step.navKind} target=${step.state}, got kind=${start.navKind} target=${start.target}`);
    }
    if (end.navKind !== step.navKind || end.state !== step.state || end.ms === undefined || !Number.isFinite(end.ms)) {
      throw new Error(`Mismatched end marker seq=${step.seq}: expected kind=${step.navKind} state=${step.state}, got kind=${end.navKind} state=${end.state} ms=${end.ms}`);
    }
    durations.push({ seq: step.seq, ms: end.ms });
  }
  return { log, durations };
}

function appendLogSection(logPath: string, section: string, content: string): void {
  const body = content.endsWith("\n") ? content : `${content}\n`;
  appendFileSync(logPath, `===== ${section} =====\n${body}\n`);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const position = ((sorted.length - 1) * p) / 100;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

interface GroupStatistics {
  n: number;
  median: number;
  p90: number;
  p95: number;
  min: number;
  max: number;
}

function statistics(values: number[]): GroupStatistics {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: sorted.length,
    median: percentile(sorted, 50),
    p90: percentile(sorted, 90),
    p95: percentile(sorted, 95),
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

function fixed(value: number): string {
  return value.toFixed(3);
}

function relativePath(from: string, to: string): string {
  return relative(from, to).replaceAll("\\", "/");
}

function codePath(path: string): string {
  const rel = relativePath(REPO_ROOT, path);
  return rel.startsWith("..") ? path : rel;
}

// ---------------------------------------------------------------------------
// Collect metadata and run the measurement.
// ---------------------------------------------------------------------------

const startedAt = new Date();
const metadata = readMetadata();
ensureDeviceAwake();
const controls = discoverControls();
const batteryBefore = readBattery();
const deviceSlug = slug(`${metadata.manufacturer}-${metadata.model}`);
const runId = `${fileStamp(startedAt)}-${deviceSlug}`;
const label = values.label?.trim() || [metadata.manufacturer, metadata.model].filter(Boolean).join(" ") || "Android device";
const logPath = join(outRoot, `${runId}.log`);
mkdirSync(outRoot, { recursive: true });
writeFileSync(logPath, `# ${runId}\n# ${formatDateTime(startedAt)}\n\n`);

const totalRuns = warmup + runs;
const maxAttempts = totalRuns + Math.max(5, Math.ceil(totalRuns * 0.2));
const samples: DurationSample[][] = [];
let failedAttempts = 0;
let consecutiveFailures = 0;
let collected = 0;
let attempts = 0;

console.log(`Device: ${label} (${metadata.model}), Android ${metadata.androidVersion} (SDK ${metadata.sdk}), ${metadata.miOsVersion || metadata.miUiVersion}`);
console.log(`Run: ${runId}; ${runs} measured runs + ${warmup} warm-up; output ${codePath(outRoot)}`);

while (collected < totalRuns && attempts < maxAttempts) {
  attempts += 1;
  try {
    const result = executeRun(controls);
    consecutiveFailures = 0;
    collected += 1;
    if (collected <= warmup) {
      appendLogSection(logPath, `warmup-${String(collected - 1).padStart(3, "0")}`, result.log);
      console.log(`warm-up ${collected}/${warmup} completed (discarded)`);
    } else {
      const sampleIndex = collected - warmup;
      appendLogSection(logPath, `run-${String(sampleIndex - 1).padStart(3, "0")}`, result.log);
      samples.push(result.durations);
      const valuesText = result.durations.map(item => `seq${item.seq}=${fixed(item.ms)}ms`).join(" ");
      console.log(`sample ${sampleIndex}/${runs}: ${valuesText}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failedAttempts += 1;
    consecutiveFailures += 1;
    let log = "";
    let logError = "";
    try {
      log = readPerfLog();
    } catch (readError) {
      logError = readError instanceof Error ? readError.message : String(readError);
    }
    const details = `${message}\n--- logcat ---\n${log || "(empty)"}${logError ? `\n--- logcat retrieval failed ---\n${logError}` : ""}`;
    appendLogSection(logPath, `invalid-attempt-${String(attempts).padStart(3, "0")}`, details);
    console.error(`attempt ${attempts} failed: ${message.split("\n")[0]}`);
    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      throw new Error(
        `Aborting after ${consecutiveFailures} consecutive failed attempts. Last error: ${message}\nInspect ${codePath(logPath)} and the device state.`,
        { cause: error },
      );
    }
  }
}

if (samples.length < runs) {
  throw new Error(`Only collected ${samples.length}/${runs} valid runs after ${attempts} attempts (${failedAttempts} failed). Inspect ${codePath(logPath)} and the device state.`);
}

const batteryAfter = readBattery();
const endedAt = new Date();

function groupStatistics(seqs: readonly number[]): GroupStatistics {
  const values = samples.flatMap(durations => durations.filter(item => seqs.includes(item.seq)).map(item => item.ms));
  if (values.length === 0) throw new Error(`No duration samples for seq ${seqs.join(",")}`);
  if (values.some(value => !Number.isFinite(value))) throw new Error(`Invalid duration value in group seq ${seqs.join(",")}`);
  return statistics(values);
}

const rows = GROUPS.map(group => ({ ...group, stats: groupStatistics(group.seqs) }));
const readmeLink = relativePath(outRoot, join(REPO_ROOT, "docs/perf/README.md"));

const markdown = `# Lulu 导航提交阶段测量记录（${label}）

- 测量时间：${formatDateTime(startedAt)} ～ ${formatDateTime(endedAt)}
- 设备：${label}（${metadata.manufacturer} ${metadata.model}，设备代号 ${metadata.device}）
- 系统：Android ${metadata.androidVersion}（SDK ${metadata.sdk}）${metadata.miOsVersion ? `，${metadata.miOsVersion.startsWith("OS") ? `HyperOS ${metadata.miOsVersion}` : metadata.miOsVersion}` : ""}${metadata.miUiVersion ? `（${metadata.miUiVersion}）` : ""}，build ${metadata.incremental}
- 屏幕：物理尺寸 ${metadata.physicalSize}，${metadata.density} dpi，应用横屏界面 ${controls.screen.width}×${controls.screen.height}
- 安装包：\`${BUNDLE}\` ${metadata.packageInfo.versionName}（versionCode ${metadata.packageInfo.versionCode}），${metadata.packageInfo.primaryCpuAbi}，SHA-256 \`${metadata.packageInfo.apkSha256}\`
- 源码：git \`${metadata.git.ref}\`${metadata.git.dirty === null ? `（工作区状态未知${metadata.git.note ? `：${metadata.git.note}` : ""}）` : metadata.git.dirty ? "（工作区有未提交改动）" : ""}
- 环境条件：亮度 ${metadata.brightness}，动画缩放 ${metadata.animationScales.window}/${metadata.animationScales.transition}/${metadata.animationScales.animator}
- 电量/温度：开始 ${batteryBefore.level}% / ${batteryBefore.temperatureC.toFixed(1)}°C${powerLabel(batteryBefore)}；结束 ${batteryAfter.level}% / ${batteryAfter.temperatureC.toFixed(1)}°C${powerLabel(batteryAfter)}
- 样本：${runs} 轮有效运行（各路径 n 见结果表）；预热 ${warmup} 轮已丢弃；失败尝试 ${failedAttempts} 次；每次运行独立进程（force-stop 后冷启动）
- 流程：每次启动等待 \`PERF ready\` 后静置 ${settleMs}ms，步骤间隔 ${stepMs}ms；测量开始前先冷启动一次探测进程，从首页 \`uiautomator dump\` 读取 \`connection-settings\` 坐标，点开管理空间后读取 \`nav-voice\` 坐标并缓存复用于各轮
- 口径与统计方法：[性能测量记录](${readmeLink})

## 结果（ms）

| 路径 | 状态 | n | 中位数 | P90 | P95 | 最小 | 最大 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
${rows.map(row => `| ${row.path} | ${row.status} | ${row.stats.n} | ${fixed(row.stats.median)} | ${fixed(row.stats.p90)} | ${fixed(row.stats.p95)} | ${fixed(row.stats.min)} | ${fixed(row.stats.max)} |`).join("\n")}

## 原始数据

- 合并原始日志：\`${codePath(logPath)}\`（包含预热、有效样本与失败尝试）
`;

const summaryPath = join(outRoot, `${runId}.md`);
writeFileSync(summaryPath, markdown);
console.log(`Summary written: ${codePath(summaryPath)}`);
console.log(`Raw log: ${codePath(logPath)}`);
