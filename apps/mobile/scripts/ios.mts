import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadBuildVariables } from "./build-env.mjs";
import { devTarget } from "./dev-target.mts";

const usage = `Usage:
  pnpm dev:ios:simulator [UDID] [options]
  pnpm dev:ios:device <UDID> [options]

Options:
  --target <simulator|device>  Internal target kind set by the root command
  --simulator <UDID>           Simulator UDID; defaults to the only booted iPhone
  --device <UDID>              Device UDID; same as the positional argument
  --build-only                 Build without installing
  --export-ui                  Export the UI bundle and stop
  -h, --help                   Show this help

Examples:
  pnpm dev:ios:simulator
  pnpm dev:ios:simulator <UDID>
  pnpm dev:ios:device <UDID>
  pnpm dev:ios:device --build-only

pnpm forwards arguments after the script name directly; do not add --.
`;

const { values, positionals, tokens } = parseArgs({
  allowPositionals: true,
  tokens: true,
  options: {
    help: { type: "boolean", short: "h" },
    target: { type: "string" },
    simulator: { type: "string" },
    device: { type: "string" },
    "build-only": { type: "boolean" },
    "export-ui": { type: "boolean" },
  },
});
if (values.help) {
  process.stdout.write(usage);
  process.exit(0);
}
if (positionals.length > 1) throw new Error("Pass at most one UDID");
if (values.simulator && values.device) throw new Error("Choose one iOS simulator or device");
if (positionals[0] && (values.simulator || values.device)) {
  throw new Error("Pass the UDID once, either positionally or with --simulator/--device");
}
const target = devTarget(values.target, tokens, ["simulator", "device"]);
if (!target && positionals[0]) throw new Error("Pass --target simulator or device with a positional UDID");
if (target === "device" && values.simulator) throw new Error("--simulator is only for the simulator target");
if (target === "simulator" && values.device) throw new Error("--device is only for the device target");
const simulator = target === "device" ? undefined : values.simulator ?? (target === "simulator" ? positionals[0] : undefined);
const device = target === "simulator" ? undefined : values.device ?? (target === "device" ? positionals[0] : undefined);
if (simulator && device) throw new Error("Choose one iOS simulator or device");
if (target === "device" && !values["build-only"] && !values["export-ui"] && !device) {
  throw new Error("Pass a device UDID: pnpm dev:ios:device <UDID>");
}
const deviceTarget = target === "device" || (!target && Boolean(device));

const app = resolve(import.meta.dirname, "..");
const output = join(app, "generated/ios");
const environment: NodeJS.ProcessEnv = { ...loadBuildVariables(), ...process.env };
// `pnpm build` (--export-ui) and device installs are product/acceptance artifacts and never
// carry Langfuse credentials. Simulator runs are local development packages.
const development = !deviceTarget && !values["export-ui"];

function run(command: string, args: string[], cwd: string, capture = false): string {
  const result = spawnSync(command, args, {
    cwd, env: environment, encoding: "utf8", stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw new Error(`${command} could not start`, { cause: result.error });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.signal ?? result.status})${result.stderr ? `\n${result.stderr}` : ""}`);
  }
  return result.stdout ?? "";
}

// `--export-ui` only produces the React Native bundle. The business bundle is
// built by `build:runtime`; native libraries are not needed for this artifact.
if (!values["export-ui"]) run("pnpm", ["prepare:ios", ...(development ? ["--dev"] : [])], app);
if (values["export-ui"]) {
  run("pnpm", ["exec", "expo", "export", "--platform", "ios", "--output-dir", join(output, "expo")], app);
  process.exit(0);
}
run("pnpm", ["exec", "expo", "prebuild", "--platform", "ios", "--clean", "--no-install"], app);

const ios = join(app, "ios");
run("pod", ["install", "--no-repo-update"], ios);
const sdk = deviceTarget ? "iphoneos" : "iphonesimulator";
const destination = deviceTarget ? "generic/platform=iOS" : "generic/platform=iOS Simulator";
const derived = join(output, "derived");
const signing = deviceTarget && environment.IOS_DEVELOPMENT_TEAM
  ? [`DEVELOPMENT_TEAM=${environment.IOS_DEVELOPMENT_TEAM}`] : [];
run("xcodebuild", [
  "-workspace", "Lulu.xcworkspace", "-scheme", "Lulu", "-configuration", "Release",
  "-sdk", sdk, "-destination", destination, "-derivedDataPath", derived,
  ...signing,
], ios);

const product = join(derived, "Build/Products", `Release-${sdk}`, "Lulu.app");
process.stdout.write(`${product}\n`);
if (!values["build-only"]) {
  const config = JSON.parse(readFileSync(join(app, "app.json"), "utf8"));
  const bundle = config.expo.ios.bundleIdentifier;
  if (deviceTarget) {
    if (!device) throw new Error("Pass a device UDID: pnpm dev:ios:device <UDID>");
    run("xcrun", ["devicectl", "device", "install", "app", "--device", device, product], ios);
    run("xcrun", ["devicectl", "device", "process", "launch", "--device", device, "--terminate-existing", bundle], ios);
  } else {
    const list = JSON.parse(run("xcrun", ["simctl", "list", "devices", "booted", "--json"], ios, true));
    const booted = Object.values(list.devices).flat() as Array<{ udid: string; name: string; isAvailable: boolean }>;
    const iPhones = booted.filter(device => device.isAvailable && device.name.startsWith("iPhone"));
    const simulatorId = simulator ?? (iPhones.length === 1 ? iPhones[0].udid : undefined);
    if (!simulatorId) throw new Error("Boot an iPhone simulator or pass its UDID");
    run("xcrun", ["simctl", "bootstatus", simulatorId, "-b"], ios);
    run("xcrun", ["simctl", "install", simulatorId, product], ios);
    run("xcrun", ["simctl", "launch", "--terminate-running-process", simulatorId, bundle], ios);
  }
}
