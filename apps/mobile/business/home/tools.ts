import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { bool, int, num, obj, opt, str, union } from "@earendil-works/pi-schema";
import type { JsonObject } from "@lulu/contracts";
import type { ApplianceControlCommand } from "@lulu/home-devices";
import type { HomeRuntime } from "./runtime.js";
import { piFailure, piSuccess, readToolError } from "../tool-result.js";
import { formatMessage } from "../../shared/i18n/messages.js";

export interface HomeToolsHost {
  home: HomeRuntime;
  database: DatabaseSync;
  getActiveTaskId: () => string | undefined;
  isLoginPending?: () => boolean;
}

export const listHomeParameters = obj({
  query: opt(str()),
  offset: opt(int({ minimum: 0 })),
});

export const controlHomeParameters = obj({
  connectionId: str({ minLength: 1 }),
  applianceId: str({ minLength: 1 }),
  controlId: str({ minLength: 1 }),
  value: opt(union([str(), num(), bool()], {
    description: "开关传 true/false；数值能力传数字；选项能力传列表中的 value；动作省略该字段",
  })),
});

export const captureHomeCameraParameters = obj({
  connectionId: str({ minLength: 1 }),
  deviceId: str({ minLength: 1 }),
});

type HomeControlArgs = {
  connectionId: string;
  applianceId: string;
  controlId: string;
  value?: string | number | boolean;
};

/**
 * Creates Home Assistant / MIoT device discovery and control tools for the Pi Agent.
 * The parameters mirror the page capability model used by realtime voice: the model
 * selects one appliance capability returned by list_home_devices and sends its value.
 */
export function createHomeTools(host: HomeToolsHost): AgentTool<any>[] {
  const result = piSuccess;
  const failure = (error: unknown, fallbackStage: string) => {
    // 任务停止是控制流，不转成普通工具失败；控制与抓拍各有自己的取消码。
    if (
      error instanceof Error &&
      (error.message === formatMessage("runtimeTaskStopped") ||
        error.message === "home_action_cancelled" ||
        (error as { code?: unknown }).code === "ERR_CAMERA_CANCELLED")
    ) {
      throw error;
    }
    const fields = readToolError(error, fallbackStage);
    const data = error !== null && typeof error === "object"
      ? error as { diagnostics?: unknown; receipt?: unknown }
      : undefined;
    return piFailure({
      stage: fields.stage,
      ...(fields.code === undefined ? {} : { code: fields.code }),
      reason: fields.message,
      ...(typeof data?.diagnostics === "object" && data.diagnostics
        ? { diagnostics: data.diagnostics }
        : {}),
      ...(data?.receipt !== undefined ? { receipt: data.receipt } : {}),
    });
  };
  return [
    {
      name: "list_home_devices",
      label: "查看家居设备",
      description:
        "Find smart-home devices and their page controls through the App's configured Mi Home / Home Assistant service. Each device returns applianceId, controls with controlId, current value, range or options. Simulation is explicitly labelled and never represents real devices.",
      parameters: listHomeParameters,
      execute: async (_, args) => {
        try {
          if (host.isLoginPending?.()) {
            throw new Error(formatMessage("runtimeFinishOrCancelXiaomiSigninFirst"));
          }
          return result(await host.home.listCapabilities(args.query, args.offset));
        } catch (error) {
          return failure(error, "tool.list_home_devices");
        }
      },
    },
    {
      name: "control_home_device",
      label: "控制家居设备",
      description:
        "Control one capability of a smart-home device through Mi Home / Home Assistant using the task's approval setting. Pass connectionId, applianceId and controlId from a recent list_home_devices call, plus the target value. Booleans switch power, numbers set ranges, strings select options; omit value for actions. Only a verified receipt confirms success. For failures report diagnostics.stage and the actual error/return code; claim acceptance only when diagnostics.write_acknowledged is true. Unknown must not be retried automatically. Simulation changes no real device.",
      parameters: controlHomeParameters,
      execute: async (callId, args: HomeControlArgs, signal) => {
        try {
          if (host.isLoginPending?.()) {
            throw new Error(formatMessage("runtimeFinishOrCancelXiaomiSigninFirst"));
          }
          const taskId = host.getActiveTaskId();
          if (signal?.aborted || !taskId) {
            throw new Error(formatMessage("runtimeTaskStopped"));
          }
          const requestId = createHash("sha256")
            .update(`${taskId}:${callId}`)
            .digest("hex");
          // 校验失败不会产生副作用，因此只在命令解析成功、真正下发前落库。
          const evidence: {
            requestId: string;
            connectionId: string;
            command: JsonObject | null;
            targetValue: unknown;
            simulation: boolean;
            recordedAt: string;
            status: string;
            receipt: unknown;
          } = {
            requestId,
            connectionId: args.connectionId,
            command: null,
            targetValue: undefined,
            simulation: host.home.configuration().mode === "simulation",
            recordedAt: new Date().toISOString(),
            status: "unknown",
            receipt: null,
          };
          const outcome = await host.home.controlCapability(
            {
              connectionId: args.connectionId,
              applianceId: args.applianceId,
              controlId: args.controlId,
              value: args.value,
            },
            { connectionId: args.connectionId, requestId, signal },
            (command: ApplianceControlCommand, targetValue: unknown) => {
              // 重放同一 taskId:callId 时已有记录直接拒绝，不重复下发副作用。
              const existing = host.database
                .prepare("SELECT evidence FROM home_action_evidence WHERE request_id = ?")
                .get(requestId);
              if (existing) {
                const saved = JSON.parse(String(existing.evidence)) as { status?: string };
                throw Object.assign(
                  new Error(`home_duplicate_request: existing status ${saved.status ?? "unknown"}`),
                  {
                    stage: "home.duplicate_request",
                    code: "home_duplicate_request",
                    receipt: saved,
                  },
                );
              }
              // The runtime has resolved and validated the exact page command; persist it
              // before the network side effect so replay keeps the same intent.
              evidence.command = command as unknown as JsonObject;
              evidence.targetValue = targetValue;
              host.database
                .prepare(
                  "INSERT INTO home_action_evidence (request_id, task_id, evidence) VALUES (?, ?, ?)",
                )
                .run(requestId, taskId, JSON.stringify(evidence));
            },
          );
          evidence.status = outcome.receipt.status;
          evidence.simulation = outcome.simulation;
          evidence.receipt = outcome.receipt;
          evidence.targetValue = outcome.target_value;
          host.database
            .prepare(
              "UPDATE home_action_evidence SET evidence = ? WHERE request_id = ?",
            )
            .run(JSON.stringify(evidence), requestId);
          return result(outcome);
        } catch (error) {
          return failure(error, "tool.control_home_device");
        }
      },
    },
    {
      name: "capture_home_camera",
      label: "抓拍家居摄像头",
      description:
        "Capture one real JPEG frame from a connected Mi Home camera and return it as an image the current vision-capable model can inspect. Pass connectionId from list_home_devices and deviceId of a camera device whose source is direct_miot. Power-off and unsupported cameras return the runtime's actual error. This is a one-shot capture, not a preview stream.",
      parameters: captureHomeCameraParameters,
      execute: async (_, args: { connectionId: string; deviceId: string }, signal) => {
        try {
          if (host.isLoginPending?.()) {
            throw new Error(formatMessage("runtimeFinishOrCancelXiaomiSigninFirst"));
          }
          const frame = await host.home.captureCamera(args.deviceId, args.connectionId, signal);
          const metadata = {
            deviceId: args.deviceId,
            width: frame.width,
            height: frame.height,
            mimeType: frame.mimeType,
            receivedAt: frame.receivedAt,
          };
          return {
            content: [
              { type: "text" as const, text: JSON.stringify(metadata) },
              { type: "image" as const, data: frame.data, mimeType: frame.mimeType },
            ],
            details: { value: metadata },
          };
        } catch (error) {
          return failure(error, "tool.capture_home_camera");
        }
      },
    },
  ];
}
