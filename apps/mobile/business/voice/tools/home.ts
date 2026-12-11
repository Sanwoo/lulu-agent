import { createHash } from "node:crypto";
import { compile, type Schema } from "@earendil-works/pi-schema";
import type { VoiceHome } from "../contracts.js";
import type { HomeCapabilityDevice } from "../../home/runtime.js";
import { controlHomeParameters, listHomeParameters } from "../../home/tools.js";

type HomeChoice = Pick<HomeCapabilityDevice, "applianceId" | "name" | "room" | "source"> & {
  connectionId: string | null;
};

/** The conversation owns the last presented capability table, even across socket rebuilds. */
export class VoiceHomeReferences {
  private recentChoices: readonly HomeChoice[] = [];

  present(connectionId: string | null, devices: readonly HomeCapabilityDevice[]) {
    this.recentChoices = devices.map(({ applianceId, name, room, source }) => ({
      applianceId, name, room, source, connectionId,
    }));
    return devices;
  }

  lastPresented(): readonly HomeChoice[] {
    return this.recentChoices;
  }
}

const listArgs = compile(listHomeParameters);
const controlArgs = compile(controlHomeParameters);

function invalidArguments(errors: unknown) {
  return Object.assign(new Error(JSON.stringify(errors)), {
    code: "INVALID_ARGUMENT",
  });
}

export function createVoiceHomeTools(home: VoiceHome, sessionId: string, references: VoiceHomeReferences) {
  return [
    {
      schema: {
        name: "list_home_devices",
        description: "查找家居设备及其页面控制能力。query 可填名称、房间、类型或能力关键词，offset 用于翻页。结果含 applianceId、controlId、当前值、范围和选项；控制时使用同一结果里的标识与值。根据实际状态和 simulation 标记回答。",
        parameters: {
          type: "object" as const,
          properties: listHomeParameters.properties as Record<string, Schema>,
          required: (listHomeParameters.required as string[] | undefined) ?? [],
          additionalProperties: false as const,
        },
      },
      async execute(args: Record<string, unknown>) {
        if (!listArgs.check(args)) throw invalidArguments(listArgs.errors(args));
        const { devices, ...result } = await home.listCapabilities(
          typeof args.query === "string" ? args.query : "",
          typeof args.offset === "number" ? args.offset : 0,
        );
        return { ...result, devices: references.present(result.connectionId, devices) };
      },
    },
    {
      schema: {
        name: "control_home_device",
        description: "按用户明确要求控制单个家居设备的某项能力。传 list_home_devices 返回的 connectionId、applianceId、controlId 和目标 value。一次控制一个设备；房间批量由模型逐设备调用。verified 表示状态已回读确认，simulation 表示离线演示，其余按回执说明。",
        parameters: {
          type: "object" as const,
          properties: controlHomeParameters.properties as Record<string, Schema>,
          required: controlHomeParameters.required as string[],
          additionalProperties: false as const,
        },
      },
      async execute(args: Record<string, unknown>, callId: string) {
        if (!controlArgs.check(args)) throw invalidArguments(controlArgs.errors(args));
        const requestId = createHash("sha256")
          .update(JSON.stringify(["voice", sessionId, callId]))
          .digest("hex");
        return await home.controlCapability(
          {
            connectionId: args.connectionId as string,
            applianceId: args.applianceId as string,
            controlId: args.controlId as string,
            value: args.value,
          },
          { connectionId: args.connectionId as string, requestId },
        );
      },
    },
  ] as const;
}
