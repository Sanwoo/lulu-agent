import { EventEmitter } from "./events.js";
import { call, unsupported } from "../bridge.js";
import { killSandboxProcess } from "./child_process.js";
let cwd = "/workspace";
const output = () =>
  Object.assign(new EventEmitter(), {
    isTTY: false,
    columns: 80,
    rows: 24,
    write: (data: unknown) => {
      globalThis.__lulu_print?.(String(data));
      return true;
    },
  });
const process = Object.assign(new EventEmitter(), {
  features: {},
  getBuiltinModule: (_name: string) => undefined,
  env: {} as Record<string, string | undefined>,
  argv: ["lulu", "/app/main.mjs"],
  execPath: "/app/lulu",
  platform: "lulu",
  arch: "arm64",
  pid: 1,
  versions: { lulu: "0.5.0" },
  version: "lulu/0.5.0",
  stdout: output(),
  stderr: output(),
  stdin: Object.assign(new EventEmitter(), { isTTY: false }),
  cwd: () => cwd,
  chdir: (path: string) => {
    if (!path.startsWith("/")) unsupported("relative process.chdir");
    // Use the bridge directly so process.ts does not import fs.ts (which imports
    // process.ts for cwd). The host returns the same `directory` flag as statSync.
    if (!call<{ directory?: boolean }>("fs.stat", { path }).directory) throw new Error("ENOTDIR");
    cwd = path;
  },
  nextTick: (fn: (...args: any[]) => void, ...args: any[]) =>
    queueMicrotask(() => fn(...args)),
  exit: (_code = 0): never => unsupported("process.exit"),
  kill: killSandboxProcess,
  hrtime: Object.assign(
    (previous?: [number, number]): [number, number] => {
      const now = Date.now();
      const delta = previous
        ? now - previous[0] * 1000 - previous[1] / 1e6
        : now;
      return [Math.floor(delta / 1000), (delta % 1000) * 1e6];
    },
    { bigint: () => BigInt(Date.now()) * 1000000n },
  ),
});
export default process;
export const env = process.env;
export const nextTick = process.nextTick;
export const platform = process.platform;
export const argv = process.argv;
export const stdout = process.stdout;
export const stderr = process.stderr;
