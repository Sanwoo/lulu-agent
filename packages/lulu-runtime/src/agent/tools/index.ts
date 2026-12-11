import type { AgentTool } from "@earendil-works/pi-agent-core";
import { isCheckOnlyAllowedToolName } from "../../schedule/check-policy.js";
import { createAskUserQuestionTool } from "./ask-user-question.js";
import { createBashTool } from "./bash.js";
import { createReadOnlyShellTool } from "./read-only-shell.js";
import { createSessionsTool } from "./sessions.js";
import type { WorkspaceToolsHost } from "./types.js";

export { WorkspaceArtifactTracker } from "./artifact-tracker.js";
export { createAskUserQuestionTool } from "./ask-user-question.js";
export { createBashTool } from "./bash.js";
export { createSessionsTool } from "./sessions.js";
export type { WorkspaceArtifact, WorkspaceToolsHost } from "./types.js";

/**
 * App tools augment Pi's standard file tools; bash binds the native Shell host.
 * Under `check_only` schedule policy, `bash`, `ask_user_question`, and any
 * non-allowlisted tools are omitted from registration.
 */
export function createWorkspaceCodingTools(
  host: WorkspaceToolsHost,
): AgentTool<any>[] {
  if (host.scheduleExecutionPolicy === "check_only") {
    // 只读调度在注册阶段删除 shell、提问和未白名单工具，不能只依赖运行期审批。
    return [
      createReadOnlyShellTool(host),
      createSessionsTool(host),
      ...(host.additionalTools ?? []).filter((tool) =>
        isCheckOnlyAllowedToolName(tool.name),
      ),
    ];
  }

  const bashTool = createBashTool(host);
  const askUserQuestionTool = createAskUserQuestionTool(host);

  return [
    bashTool,
    createReadOnlyShellTool(host),
    askUserQuestionTool,
    createSessionsTool(host),
    ...(host.additionalTools ?? []),
  ];
}
