import type { ActionReceipt, JsonObject } from "@lulu/contracts";
import type { HomeGateway } from "./gateway.js";
import { transportErrorDetails } from "../transport-error.js";
import { searchHomeEntities } from "./entity-search.js";

export function homeControlInstruction(receipt: ActionReceipt): string {
  if (receipt.status === "verified") return "设备状态已回读确认。";
  const detail = "依据 reason_code 与 diagnostics.error 说明具体失败原因，保留服务错误码，不得改称其他错误。";
  if (receipt.diagnostics?.stage === "write") return `指令写入未确认成功。${detail}不能声称指令已被设备受理。`;
  if (receipt.diagnostics?.write_acknowledged === true) return `指令已受理，但实际效果尚未确认。${detail}不得声称操作已完成。`;
  return `执行尚未确认成功。${detail}不得声称操作已完成。`;
}

export async function listHomeDevices(query: string, offset: number, gateway: HomeGateway) {
  const available = await gateway.listEntities();
  const entities = searchHomeEntities(query, available);
  const page = entities.slice(offset, offset + 30);
  const instruction = !available.length
    ? "家中没有已连接设备；先确认家居服务已连接，不要推测设备或房间。"
    : !entities.length
      ? "没有匹配的设备；改用房间、设备类型或更短的关键词重试，不要臆造 entity_id。"
      : "只根据实际回读回答。多个匹配必须澄清，离线/未知值不可猜测。";
  return { total: entities.length, next_offset: offset + page.length < entities.length ? offset + page.length : null,
    devices: await Promise.all(page.map(async (entity) => {
      try { return { ...entity, snapshot: await gateway.getState(entity.entity_id) }; }
      catch (error) { return { ...entity, snapshot: null, read_error: transportErrorDetails(error, "home_state_read_failed") }; }
    })),
    instruction };
}

export async function executeHomeVoiceTool(name: string, args: Record<string, unknown>, gateway: HomeGateway): Promise<JsonObject> {
  if (name === "list_home_devices") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    const offset = typeof args.offset === "number" && Number.isInteger(args.offset) ? Math.max(0, args.offset) : 0;
    return await listHomeDevices(query, offset, gateway) as unknown as JsonObject;
  }
  const data: JsonObject = {};
  if (args.brightness !== undefined) data.brightness = args.brightness as number;
  if (args.color_temp_kelvin !== undefined) data.color_temp_kelvin = args.color_temp_kelvin as number;
  const entityId = typeof args.entity_id === "string" ? args.entity_id : "";
  const receipt = await gateway.executeCommand({ entity_id: entityId, domain: entityId.split(".")[0],
    service: typeof args.service === "string" ? args.service : "", service_data: data });
  return { receipt, instruction: homeControlInstruction(receipt) } as unknown as JsonObject;
}
