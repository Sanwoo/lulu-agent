import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { constants } from "node:os";
import { createBashTool as createPiBashTool } from "@earendil-works/pi-coding-agent";
import { utf8Tail } from "../shell-output.js";
import type { WorkspaceToolsHost } from "./types.js";

const STREAM_TAIL_BYTES = 4096;

/**
 * Creates `bash` for sequential shell execution with process-group termination,
 * bounded 4 KiB UTF-8 stdout/stderr tail capture, and artifact scanning.
 */
export function createBashTool(
  host: Pick<
    WorkspaceToolsHost,
    | "taskId"
    | "workspaceRoot"
    | "commandTimeoutMs"
    | "artifacts"
    | "executions"
    | "shellStarted"
    | "shellExited"
    | "killShells"
    | "isStopped"
    | "onShellOutput"
  >,
): ReturnType<typeof createPiBashTool> & { defaultActive: false } {
  const standard = createPiBashTool(host.workspaceRoot);
  return {
    ...standard,
    defaultActive: false,
    description:
      "Execute a foreground command in the workspace. Lulu ARM64 mobile uses Alpine Linux /bin/sh with BusyBox base commands. Additional tools can be installed with apk and persist across restarts; Git, Python, Node, pnpm, ripgrep and fd are not preinstalled. System package changes require approval. Use dedicated tools for device capabilities.",
    // Shell 会话、审批和设备命令依赖确定顺序，禁止并行执行。
    executionMode: "sequential" as const,
    execute: async (...args: Parameters<typeof standard.execute>) => {
      const [toolCallId] = args;
      const tool = createPiBashTool(host.workspaceRoot, {
        operations: {
          exec: (command, cwd, options) => {
            const signal = options.signal;
            const timeoutMs = options.timeout === undefined ? host.commandTimeoutMs : Math.min(host.commandTimeoutMs, options.timeout * 1000);
            return new Promise((resolve, reject) => {
              const child = spawn("/bin/sh", ["-c", command], {
                cwd,
                env: options.env,
                // 独立进程组使超时或取消能连同 shell 启动的子命令一起终止。
                detached: process.platform !== "win32",
                stdio: ["ignore", "pipe", "pipe"],
                timeout: timeoutMs,
              });
              host.shellStarted(toolCallId);
              let stdout = "";
              let stderr = "";
              let aborted = false;
              let timedOut = false;
              const decoders = {
                stdout: new StringDecoder("utf8"),
                stderr: new StringDecoder("utf8"),
              };
              const output = (
                stream: "stdout" | "stderr" | "status",
                chunk: string,
              ) => {
                if (!chunk) return;
                // 完整输出仍回传 UI；内存只保留尾部用于执行证据，避免长输出撑爆移动端。
                if (stream === "stdout") {
                  stdout = utf8Tail(stdout + chunk, STREAM_TAIL_BYTES);
                }
                if (stream === "stderr") {
                  stderr = utf8Tail(stderr + chunk, STREAM_TAIL_BYTES);
                }
                if (stream !== "status") options.onData(Buffer.from(chunk));
                host.onShellOutput?.({
                  taskId: host.taskId,
                  callId: toolCallId,
                  command,
                  stream,
                  chunk,
                });
              };
              output("status", "@lulu:shellCommandRunning");
              const terminateChild = () => {
                // 先杀进程组再杀直接子进程；只杀 shell 会遗留后台命令。
                if (child.pid && process.platform !== "win32") {
                  try {
                    process.kill(-child.pid, "SIGTERM");
                  } catch { }
                }
                child.kill("SIGTERM");
              };
              const killChild = () => {
                aborted = true;
                terminateChild();
              };
              // The Lulu host owns its timeout and cleanup. Node does not expose a
              // timeout flag, so retain the corresponding deadline on desktop.
              const timeout =
                String(process.platform) === "lulu"
                  ? undefined
                  : setTimeout(() => {
                    timedOut = true;
                    terminateChild();
                  }, timeoutMs);
              // 登记到宿主集合，executor.close 可统一终止仍在运行的 shell。
              host.killShells.add(killChild);
              if (signal?.aborted || host.isStopped()) killChild();
              signal?.addEventListener("abort", killChild, { once: true });
              child.stdout?.on("data", (chunk: Buffer) =>
                output("stdout", decoders.stdout.write(chunk)),
              );
              child.stderr?.on("data", (chunk: Buffer) =>
                output("stderr", decoders.stderr.write(chunk)),
              );
              child.on("status", (chunk: string) => output("status", chunk));

              let spawnError: Error | undefined;
              child.once("error", (err) => {
                spawnError = err;
              });

              child.once("close", (code, sig) => {
                if (timeout) clearTimeout(timeout);
                // 冲刷 StringDecoder，避免多字节 UTF-8 字符的尾字节丢失。
                output("stdout", decoders.stdout.end());
                output("stderr", decoders.stderr.end());
                timedOut =
                  (child as typeof child & { timedOut?: boolean }).timedOut ??
                  timedOut;
                const cleanupUnconfirmed = (
                  child as typeof child & { cleanupUnconfirmed?: boolean }
                ).cleanupUnconfirmed;
                // 原生命令被清理但无法确认时保留该状态，不能报告为正常完成。
                output(
                  "status",
                  cleanupUnconfirmed
                    ? "@lulu:shellCleanupUnconfirmed"
                    : timedOut
                      ? "@lulu:shellCommandTimedOut"
                      : aborted
                        ? "@lulu:shellCommandCancelled"
                        : "@lulu:shellCommandFinished",
                );
                signal?.removeEventListener("abort", killChild);
                host.killShells.delete(killChild);
                host.executions.push({
                  callId: toolCallId,
                  command,
                  exitCode: code,
                  signal: sig,
                  timedOut,
                  aborted,
                  stdout,
                  stderr,
                });

                // 命令结束后扫描顶层文件，补捕获未显式经写工具创建的产物。
                host.artifacts.scanRecentTopLevel();

                child.stdout?.removeAllListeners();
                child.stderr?.removeAllListeners();
                child.stdout?.destroy();
                child.stderr?.destroy();
                host.shellExited(toolCallId, cleanupUnconfirmed ? spawnError : undefined);
                if (spawnError) {
                  // spawn 失败优先于退出码，否则会把“命令没启动”误报成普通非零退出。
                  reject(spawnError);
                  return;
                }
                if (aborted) {
                  reject(new Error("Command aborted"));
                  return;
                }

                if (timedOut) {
                  reject(new Error(`Command timed out after ${timeoutMs} ms (exit code: ${code}, signal: ${sig})`));
                  return;
                }
                const signalNumber = sig ? constants.signals[sig] : undefined;
                if (sig && signalNumber === undefined) {
                  reject(new Error(`Command terminated by ${sig} (exit code: ${code})`));
                  return;
                }
                // 按 shell 约定把信号转换成 128+signal，调用方获得稳定退出码。
                resolve({ exitCode: signalNumber === undefined ? code : 128 + signalNumber });
              });
            });
          },
        }
      });
      return tool.execute(...args);
    },
  };
}
