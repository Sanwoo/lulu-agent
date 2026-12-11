import { tool } from "@openai/agents-realtime";
import { createVoiceExpressionTool } from "./expression.js";
import { createVoiceHomeTools } from "./home.js";
import { createManageAgentTask } from "./manage-agent-task.js";
import { createRunAgentTask } from "./run-agent-task.js";
import { createVoiceScheduleTools } from "./schedule.js";
import type { VoiceToolHost, VoiceToolSchema } from "./types.js";
import { createBareStageError } from "../../../shared/stage-error.js";
import { readToolError } from "../../tool-result.js";

export function createVoiceTools(host: VoiceToolHost, apiKey: string) {
  const redactText = (raw: string): string => {
    // 先应用全局脱敏，再兜底替换当前语音 key，防止工具回执把凭据回传给模型。
    const step1 = host.redactSecrets ? host.redactSecrets(raw) : raw;
    return apiKey.length > 0 ? step1.replaceAll(apiKey, "[redacted]") : step1;
  };

  const guardVoiceTool = async (toolName: string, args: Record<string, unknown>) => {
    const decision = await host.evaluateToolCall?.({ toolName, arguments: args });
    if (!decision) return;
    if (decision.decision === "deny") {
      throw createBareStageError({
        stage: decision.stage ?? "plugin.voice.tool_guard",
        code: decision.code,
        reason: decision.reason,
      }, { ...(decision.cause !== undefined ? { cause: decision.cause } : {}) });
    }
    if (decision.decision === "ask") {
      // 实时工具没有交互审批 UI；需要审批的工作必须转交后台 Agent 任务。
      throw Object.assign(
        new Error("Tool requires interactive user approval; delegate via run_agent_task or confirm in UI"),
        {
          stage: "plugin.voice.tool_guard",
          code: "ERR_VOICE_TOOL_APPROVAL_REQUIRED",
        },
      );
    }
  };

  const definitions = [
    createRunAgentTask(host),
    ...(host.taskBridge ? [createManageAgentTask(host)] : []),
    ...(host.home ? createVoiceHomeTools(host.home.runtime, host.sessionId ?? "", host.home.references) : []),
    ...(host.expression ? [createVoiceExpressionTool(host.expression)] : []),
    ...(host.schedule ? createVoiceScheduleTools(host.schedule, host.sessionId ?? "") : []),
  ];

  const builtinTools = definitions.map(({ schema, execute }) =>
    tool({
      name: schema.name,
      description: schema.description,
      parameters: schema.parameters,
      // Preserve the provider/native failure in the model-visible receipt as well
      // as the socket observer's execution record.
      errorFunction: (_context, error) =>
        redactText(
          JSON.stringify({
            error: toolFailure(`tool.${schema.name}`, error),
          }),
        ),
      execute: async (args, _context, details) => {
        const record = (args ?? {}) as Record<string, unknown>;
        await guardVoiceTool(schema.name, record);
        return execute(record, details?.toolCall?.callId ?? "");
      },
    }),
  );

  const contributedTools = (host.pluginTools ?? []).map((pluginTool) => {
    const rawParams = pluginTool.parametersJsonSchema ?? {};
    // Realtime 只接受严格 object schema；插件 JSON Schema 在此收窄为顶层可执行形状。
    const parameters: VoiceToolSchema["parameters"] = {
      type: "object",
      properties:
        (rawParams.properties as VoiceToolSchema["parameters"]["properties"]) ?? {},
      required: Array.isArray(rawParams.required)
        ? (rawParams.required as string[])
        : [],
      additionalProperties: false,
    };
    return tool({
      name: pluginTool.name,
      description: pluginTool.description,
      parameters,
      errorFunction: (_context, error) =>
        redactText(
          JSON.stringify({
            error: toolFailure(`tool.${pluginTool.name}`, error),
          }),
        ),
      execute: async (args) => {
        const record = (args ?? {}) as Record<string, unknown>;
        await guardVoiceTool(pluginTool.name, record);
        return pluginTool.execute(record, {
          sessionId: host.sessionId ?? "",
          signal: AbortSignal.timeout(30_000),
        });
      },
    });
  });

  return [...builtinTools, ...contributedTools];
}

function toolFailure(stage: string, error: unknown): Record<string, unknown> {
  const fields = readToolError(error, stage);
  const info = error !== null && typeof error === "object"
    ? error as Record<string, unknown>
    : undefined;
  // 递归保留 cause，并只拷贝定位失败所需的字段，不能把任意 Error 直接 JSON 化。
  return {
    stage: fields.stage,
    message: fields.message,
    ...(fields.code === undefined ? {} : { code: fields.code }),
    ...Object.fromEntries(
      ["errno", "domain", "status", "statusCode"]
        .filter((key) => info?.[key] !== undefined)
        .map((key) => [key, info?.[key]]),
    ),
    ...(info?.cause !== undefined
      ? { cause: toolFailure(stage, info.cause) }
      : {}),
    ...(info?.diagnostics !== undefined ? { diagnostics: info.diagnostics } : {}),
  };
}
