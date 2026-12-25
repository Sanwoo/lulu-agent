import assert from "node:assert/strict";
import {
  UndercoverEngine,
  UndercoverRuleError,
} from "../../business/plugins/builtin/undercover/engine.js";
import { DEFAULT_UNDERCOVER_RULES } from "../../business/plugins/builtin/undercover/setup.js";
import { UNDERCOVER_PLUGIN_ID, type UndercoverCommand, type UndercoverPublicState, type UndercoverRulesConfig } from "../../shared/plugin-public/undercover.js";
import type { PluginHost } from "../../business/plugins/core/host.js";
import type {
  LanHttpRequest,
  LanHttpResponse,
  NativeLanHttpRequest,
  NativeLanRoomInfo,
  NativeLanRoomPort,
} from "../../shared/plugin-api/index.js";

export const ZERO_INT = () => 0;

export function makeEngine(
  initialRules: Partial<UndercoverRulesConfig> = {},
  options: { readonly randomInt?: (max: number) => number; readonly clock?: { value: number } } = {},
) {
  const clock = options.clock ?? { value: 1_000 };
  const engine = new UndercoverEngine({
    initialRules,
    randomInt: options.randomInt ?? ZERO_INT,
    now: () => clock.value,
  });
  return { engine, clock };
}

export function confirmAllDeals(engine: UndercoverEngine): void {
  if (engine.getDealingCurrentSeat() !== null) {
    while (engine.getPhase() === "dealing") {
      engine.confirmDeal(engine.getDealingCurrentSeat()!);
    }
    return;
  }
  for (let seat = 1; seat <= engine.getPlayerCount(); seat += 1) {
    engine.confirmDeal(seat);
  }
}

export function lanRules(patch: Partial<UndercoverRulesConfig> = {}): UndercoverRulesConfig {
  return {
    ...DEFAULT_UNDERCOVER_RULES,
    surfaceMode: "lan_companion",
    ...patch,
  };
}

export function makeLanRequest(
  method: "GET" | "POST",
  path: string,
  input: { query?: Record<string, string>; body?: unknown; rawBody?: string } = {},
): LanHttpRequest {
  return {
    method,
    path,
    query: input.query ?? {},
    headers: { "content-type": "application/json" },
    bodyText: input.rawBody ?? (input.body === undefined ? "" : JSON.stringify(input.body)),
    remoteAddr: "192.168.31.102:54112",
  };
}

export function parseJson(res: LanHttpResponse): any {
  return JSON.parse(res.body);
}

export class FakeNativeLanRoomPort implements NativeLanRoomPort {
  foreground = true;
  nextPort = 43120;
  readonly rooms = new Map<
    string,
    {
      roomId: string;
      port: number;
      lanIpv4: string;
      baseUrl: string;
      pendingRequests: NativeLanHttpRequest[];
      waiters: Array<(req: NativeLanHttpRequest) => void>;
      rejecters: Array<(error: Error) => void>;
      responseResolvers: Map<string, (res: { status: number; contentType: string; cacheControl: string; body: string }) => void>;
    }
  >();

  async openRoom(roomId: string, preferredPort?: number): Promise<NativeLanRoomInfo> {
    if (!this.foreground) {
      throw new Error("[stage=lan.open code=ERR_LAN_ROOM_BACKGROUNDED] Backgrounded");
    }
    const port = preferredPort && preferredPort > 0 ? preferredPort : this.nextPort++;
    const lanIpv4 = "192.168.31.88";
    const baseUrl = `http://${lanIpv4}:${port}`;
    this.rooms.set(roomId, {
      roomId,
      port,
      lanIpv4,
      baseUrl,
      pendingRequests: [],
      waiters: [],
      rejecters: [],
      responseResolvers: new Map(),
    });
    return { roomId, port, lanIpv4, baseUrl };
  }

  async nextRequest(roomId: string): Promise<NativeLanHttpRequest> {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error(`[stage=lan.next code=ERR_LAN_ROOM_CLOSED] ${roomId}`);
    const pending = room.pendingRequests.shift();
    if (pending) return pending;
    return new Promise<NativeLanHttpRequest>((resolve, reject) => {
      room.waiters.push(resolve);
      room.rejecters.push(reject);
    });
  }

  respondRequest(roomId: string, requestId: string, status: number, contentType: string, cacheControl: string, body: string): void {
    const room = this.rooms.get(roomId);
    const resolve = room?.responseResolvers.get(requestId);
    if (!room || !resolve) return;
    room.responseResolvers.delete(requestId);
    resolve({ status, contentType, cacheControl, body });
  }

  notifyRevision(roomId: string, revision: number): void {
    void roomId;
    void revision;
  }

  refreshAddresses(roomId: string): NativeLanRoomInfo {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error(`[stage=lan.refresh code=ERR_LAN_ROOM_MISSING] ${roomId}`);
    return { roomId: room.roomId, port: room.port, lanIpv4: room.lanIpv4, baseUrl: room.baseUrl };
  }

  closeRoom(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    this.rooms.delete(roomId);
    for (const reject of room.rejecters) reject(new Error("[stage=lan.close code=ERR_LAN_ROOM_CLOSED] closed"));
  }

  setForeground(active: boolean): void {
    this.foreground = active;
  }

  stopAll(): void {
    for (const id of [...this.rooms.keys()]) this.closeRoom(id);
  }

  async simulateHttp(roomId: string, input: { method: "GET" | "POST"; path: string; query?: Record<string, string>; body?: unknown }): Promise<{ status: number; json: any; text: string }> {
    const room = this.rooms.get(roomId);
    assert.ok(room, `Expected active LAN room ${roomId}`);
    const requestId = `req_${Math.random().toString(36).slice(2, 10)}`;
    const raw: NativeLanHttpRequest = {
      requestId,
      method: input.method,
      path: input.path,
      queryJson: JSON.stringify(input.query ?? {}),
      headersJson: JSON.stringify({ "user-agent": "PlayerPhoneTest/1.0" }),
      bodyText: input.body === undefined ? "" : JSON.stringify(input.body),
      remoteAddr: "192.168.31.102:54112",
    };
    const response = new Promise<{ status: number; contentType: string; cacheControl: string; body: string }>(resolve => {
      room.responseResolvers.set(requestId, resolve);
    });
    const waiter = room.waiters.shift();
    if (waiter) {
      room.rejecters.shift();
      waiter(raw);
    } else {
      room.pendingRequests.push(raw);
    }
    const res = await response;
    return {
      status: res.status,
      text: res.body,
      json: res.contentType.includes("application/json") ? JSON.parse(res.body) : null,
    };
  }
}

export function readUndercoverState(host: PluginHost): UndercoverPublicState {
  return host.snapshot(UNDERCOVER_PLUGIN_ID).state as unknown as UndercoverPublicState;
}

export function sendUndercoverCommand(
  host: PluginHost,
  input: UndercoverCommand & { stageInputId?: string },
): Promise<UndercoverPublicState> {
  const id = input.stageInputId ?? readUndercoverState(host).stageInputId ?? undefined;
  const payload = id ? { ...input, stageInputId: id } : input;
  return host.sendCommand<UndercoverCommand & { stageInputId?: string }, UndercoverPublicState>(UNDERCOVER_PLUGIN_ID, payload);
}

export function assertRuleError(fn: () => unknown, stage: string, code: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof UndercoverRuleError, `expected UndercoverRuleError, got ${String(error)}`);
    assert.equal(error.stage, stage);
    assert.equal(error.code, code);
    assert.ok(error.reason.length > 0, "rule errors must carry a human-readable reason");
    return true;
  });
}
