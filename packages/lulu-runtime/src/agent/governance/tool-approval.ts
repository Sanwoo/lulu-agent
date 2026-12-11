import fs from "node:fs";
import type {
  AgentRunOptions,
  AgentScheduleExecutionPolicy,
} from "../executor.js";
import { resolveWorkspacePath } from "./workspace-path.js";

export interface ToolApprovalContext {
  callId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  sessionId: string;
  workspaceRoot: string;
  approvalMode: NonNullable<AgentRunOptions["approvalMode"]>;
  scheduleExecutionPolicy?: AgentScheduleExecutionPolicy;
}

/** Return approval details, or undefined to leave only approvalRequiredTools in effect. */
export type ToolApprovalRule = (
  context: ToolApprovalContext,
) => Record<string, unknown> | undefined;

export interface ToolApprovalConfig {
  approvalRequiredTools?: readonly string[];
  requireApprovalForAllWrites?: boolean;
  /** Rules for new tools, or replacements for individual built-in rules. Bypassed in yolo mode. */
  toolApprovalRules?: Readonly<Record<string, ToolApprovalRule>>;
}

// 这些命令可递归删除、强推、裸写设备或提权，即使目标是工作区也要显式确认。
const HIGH_RISK_COMMAND = [
  /rm\s+-rf/i,
  /git\s+push\s+.*--force/i,
  /\bdd\b/i,
  /\bmkfs\b/i,
  /\bsudo\b/i,
  />\s*\/dev\//i,
];

const SAFE_SYSTEM_PREFIXES = [
  "/bin/",
  "/usr/bin/",
  "/usr/local/bin/",
  "/opt/homebrew/bin/",
  "/dev/null",
];

function commandTouchesOutsideWorkspace(
  command: string,
  workspaceRoot: string,
): boolean {
  // 先做轻量词法拒绝，再用真实路径检查绝对路径，覆盖 `..`、`~`、全局包安装和设备写入。
  if (/(?:^|[\/\\]|[\s"'=><;|&(`])\.\.(?:[\/\\]|$|[\s"'`;&|>)])/.test(command))
    return true;
  if (/(?:^|[\s"'=><;|&(`])~(?:\/|$|\s)/.test(command)) return true;
  if (/\$HOME\b|\$\{HOME\}/.test(command)) return true;
  if (/\bapk\s+(?:(?:--?[^\s]+)\s+)*(?:add|del|fix|upgrade|update)\b/i.test(command)) return true;
  if (/\b(?:npm|pnpm)\b[^;|&\n]*(?:--global\b|(?:^|\s)-[a-z]*g[a-z]*(?:\s|$))/i.test(command)) return true;
  const matches = command.matchAll(/(?:^|[\s"'=><;|&(`:])(\/[^\s"';|&><)`]+)/g);
  for (const match of matches) {
    const token = match[1];
    if (token === "/dev/null") continue;
    const start = match.index! + match[0].indexOf("/");
    const before = command.slice(0,start).replace(/["']$/, "");
    const executable = /(?:^|[;|&(\n])\s*$/.test(before);
    // 只放行处于可执行位置的系统程序；作为参数传入的外部路径仍需审批。
    if (executable && SAFE_SYSTEM_PREFIXES.some(prefix => token.startsWith(prefix))) continue;
    if (!resolveWorkspacePath(workspaceRoot, token).inside) return true;
  }
  return false;
}

function requiresCommandApproval(
  command: string,
  workspaceRoot: string,
): boolean {
  return (
    HIGH_RISK_COMMAND.some((pattern) => pattern.test(command)) ||
    commandTouchesOutsideWorkspace(command, workspaceRoot)
  );
}

/** Build once per executor; rules receive the current task's invocation context. */
export function createToolApprovalPolicy(
  config: ToolApprovalConfig = {},
): ToolApprovalRule {
  const bash: ToolApprovalRule = ({
    arguments: args, approvalMode, workspaceRoot,
  }) => {
    const command = String(args.command ?? "");
    // Strict mode approves every shell invocation, including writes through flags or redirects.
    // ask 可额外审批全部 shell；local_auto 只保留下方的高风险与越界规则。
    if (
      (approvalMode === "ask" && config.requireApprovalForAllWrites) ||
      requiresCommandApproval(command, workspaceRoot)
    ) {
      return { operation: "bash", command };
    }
    return undefined;
  };
  const write: ToolApprovalRule = ({
    arguments: args, approvalMode, workspaceRoot,
  }) => {
    const targetPath = String(args.path ?? "");
    const { inside, resolved } = resolveWorkspacePath(workspaceRoot, targetPath);
    if (!inside || (approvalMode === "ask" && config.requireApprovalForAllWrites)) {
      return {
        operation: "write",
        path: targetPath,
        content: Array.isArray(args.edits)
          ? args.edits.map((edit: { oldText: string; newText: string }) => `- ${edit.oldText}\n+ ${edit.newText}`).join("\n\n")
          : String(args.content ?? ""),
        willOverwrite: fs.existsSync(resolved),
      };
    }
    return undefined;
  };
  const read: ToolApprovalRule = ({
    arguments: args, approvalMode, workspaceRoot,
  }) => {
    if (approvalMode !== "ask") return undefined;
    const targetPath = String(args.path ?? "");
    if (!resolveWorkspacePath(workspaceRoot, targetPath).inside) {
      return { operation: "read", path: targetPath };
    }
    return undefined;
  };
  const rules = new Map<string, ToolApprovalRule>(
    Object.entries({
      bash,
      write_file: write,
      write,
      edit: write,
      read_file: read,
      read,
      ls: read,
      find: read,
      grep: read,
      ...config.toolApprovalRules,
    }),
  );
  const requiredTools = new Set(config.approvalRequiredTools);

  return (context) => {
    // check_only 已在工具注册阶段裁剪为只读白名单，审批层不再阻断这些查询。
    if (context.scheduleExecutionPolicy === "check_only") return undefined;
    // yolo 只跳过常规审批；check_only 的只读边界仍先于这里生效。
    if (context.approvalMode === "yolo") return undefined;
    const required = requiredTools.has(context.toolName);
    const details = rules.get(context.toolName)?.(context);
    if (!required && !details) return undefined;
    return {
      ...(required ? { arguments: context.arguments } : {}),
      ...details,
      // 固定调用身份最后写入，规则不能伪造 callId 或 sessionId。
      callId: context.callId,
      toolName: context.toolName,
      sessionId: context.sessionId,
    };
  };
}
