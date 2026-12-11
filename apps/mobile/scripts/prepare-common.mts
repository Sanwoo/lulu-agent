import { spawnSync } from "node:child_process";

/**
 * 跑一个准备步骤：继承 stdio 让进度实时可见。
 *
 * 失败时带上退出信号或状态码；只有进程根本没启动才用 `error` 作为 cause。
 */
export function run(command: string, args: string[], environment: NodeJS.ProcessEnv = {}): void {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, ...environment },
  });
  if (result.error) throw new Error(`${command} could not start`, { cause: result.error });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${result.signal ?? result.status})`);
}
