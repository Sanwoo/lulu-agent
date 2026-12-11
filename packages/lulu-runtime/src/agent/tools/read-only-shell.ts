import { spawn } from "node:child_process";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { obj, str } from "@earendil-works/pi-schema";
import type { WorkspaceToolsHost } from "./types.js";

const MAX_OUTPUT_BYTES = 16_384;
const TIMEOUT_MS = 15_000;

// 只允许明确无写入副作用的命令；这里不是通用 shell，也不做“提示词只读”。
const ALLOWED = new Set([
  "ls", "cat", "head", "tail", "wc", "grep", "find", "ps",
  "date", "uname", "id", "df", "du", "printenv", "logcat",
]);

// find 的写文件、执行命令与删除动作；其余命令按各自参数白名单判断。
const FORBIDDEN_FIND_ARGS = new Set([
  "-exec", "-execdir", "-delete", "-ok", "-okdir",
  "-fprint", "-fprint0", "-fprintf", "-fls",
]);

const SHELL_META = /[;|&<>`$(){}[\]*?~!\n\r\\]/;

export interface ReadOnlyCommand {
  command: string;
  args: string[];
}

/** Parses one command without invoking a shell; metacharacters and subcommands are rejected. */
export function parseReadOnlyCommand(input: string): ReadOnlyCommand {
  const tokens = tokenize(input.trim());
  if (!tokens.length) throw invalid("empty");
  const [command, ...args] = tokens;
  if (!ALLOWED.has(command)) throw invalid(`command_not_allowed: ${command}`);
  switch (command) {
    case "find":
      if (args.some((arg) => FORBIDDEN_FIND_ARGS.has(arg))) throw invalid("argument_not_allowed");
      break;
    case "date":
      // BusyBox 的位置参数会直接设置系统时间；只保留无参数、UTC 与 +format。
      if (args.some((arg) => arg !== "-u" && arg !== "--utc" && !arg.startsWith("+"))) {
        throw invalid("argument_not_allowed");
      }
      break;
    case "tail":
      if (args.some(isTailFollowArg)) throw invalid("argument_not_allowed");
      break;
    case "logcat":
      if (args.some(isLogcatWriteArg)) throw invalid("argument_not_allowed");
      break;
    default:
      break;
  }
  return { command, args };
}

function isTailFollowArg(arg: string): boolean {
  if (arg.startsWith("--follow") || arg === "--retry" || arg.startsWith("--retry=") ||
    arg === "--pid" || arg.startsWith("--pid=")) return true;
  // BusyBox 接受组合短参数，-qf/-fq 等同样会持续跟随文件。
  return arg.startsWith("-") && !arg.startsWith("--") && /[fF]/.test(arg.slice(1));
}

function isLogcatWriteArg(arg: string): boolean {
  if (!arg.startsWith("-")) return false;
  // 读日志允许 -d/-t/-b/-v/-s/-g/--pid；清空、写文件、改缓冲与轮转全部拒绝。
  if (arg === "-d" || arg === "-t" || arg === "-b" || arg === "-v" ||
    arg === "-s" || arg === "-g" || arg === "--pid") return false;
  if (arg.startsWith("--pid=")) return false;
  return true;
}

export function createReadOnlyShellTool(
  host: Pick<WorkspaceToolsHost, "workspaceRoot" | "isStopped">,
): AgentTool<any> {
  return {
    name: "read_only_shell",
    label: "只读查询命令",
    description:
      "Run one restricted read-only command (ls, cat, head, tail, wc, grep, find, ps, date, uname, id, df, du, printenv, logcat). No shell operators, redirection, substitution or write flags. Use for files, logs, environment, process and App data lookups.",
    parameters: obj({
      command: str({ description: "例如: cat /home/lulu/log.txt；find /home -name '*.log'" }),
    }),
    execute: async (_callId, args: { command: string }, signal) => {
      const parsed = parseReadOnlyCommand(args.command);
      if (host.isStopped() || signal?.aborted) throw new Error("@lulu:runtimeTaskStopped");
      const result = await run(parsed, host.workspaceRoot, signal);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        details: { value: result },
      };
    },
  };
}

function run(
  command: ReadOnlyCommand,
  cwd: string,
  signal?: AbortSignal,
): Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.command, command.args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;
    const append = (current: string, chunk: Buffer) => {
      const next = current + chunk.toString("utf8");
      if (next.length <= MAX_OUTPUT_BYTES) return next;
      truncated = true;
      return next.slice(-MAX_OUTPUT_BYTES);
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      terminate();
    }, TIMEOUT_MS);
    const terminate = () => {
      if (child.pid && process.platform !== "win32") {
        try { process.kill(-child.pid, "SIGTERM"); } catch { }
      }
      child.kill("SIGTERM");
    };
    const abort = () => terminate();
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => { stdout = append(stdout, chunk); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk); });
    child.once("error", (error) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      reject(Object.assign(error, { stage: "read_only_shell.spawn" }));
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      if (timedOut) {
        reject(Object.assign(new Error("read_only_shell timed out after 15s"), {
          stage: "read_only_shell.timeout",
          code: "ERR_READ_ONLY_SHELL_TIMEOUT",
        }));
        return;
      }
      resolve({
        command: [command.command, ...command.args].join(" "),
        exitCode: code,
        stdout,
        stderr,
        truncated,
      });
    });
  });
}

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  for (const char of input) {
    if (quote) {
      if (char === quote) quote = undefined;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === " " || char === "\t") {
      if (current) tokens.push(current);
      current = "";
      continue;
    }
    if (SHELL_META.test(char)) throw invalid("shell_metacharacter");
    current += char;
  }
  if (quote) throw invalid("unclosed_quote");
  if (current) tokens.push(current);
  return tokens;
}

function invalid(reason: string): Error {
  return Object.assign(new Error(`read_only_shell: ${reason}`), {
    stage: "read_only_shell.validate",
    code: "ERR_READ_ONLY_SHELL_REJECTED",
  });
}
