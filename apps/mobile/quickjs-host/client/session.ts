import { randomUUID } from "node:crypto";
import type { UserActionRef } from "@lulu/contracts";
import { assertFreshUiAction } from "@lulu/runtime/agent/authorization";
import type {
  ActionClientCommand,
  AttachedClient,
  BusinessClientCommand,
  ClientEvent,
  StartupSnapshot,
} from "../../shared/protocol/index.js";
import {
  clientCommandError,
  parseClientCommand,
  requiresUiAction,
  validateClientCommandShape,
  type ClientCommandContext,
  type ClientCommandHandlers,
} from "./commands.js";
import { createBareStageError } from "../../shared/stage-error.js";

type BusinessCommandType = BusinessClientCommand["type"];

export interface ClientSessionOptions {
  runtimeUiSessionId: string;
  captureSnapshot(): StartupSnapshot;
  onAttach(): void;
  onDetach(previousGeneration: string, releaseCalibration: boolean): void;
  handlers: ClientCommandHandlers;
  now?(): number;
  newId?(): string;
}

interface ClientState {
  generation: string;
  uiSessionId: string;
  events: ClientEvent[];
  eventReader: boolean;
  cameraSequence: number;
  calibrationSequence: number;
  receive?: (event: ClientEvent | null) => void;
}

type Handler = (command: BusinessClientCommand, context: ClientCommandContext) => unknown | Promise<unknown>;

export class ClientSession {
  private client?: ClientState;
  private calibrationOwnerGeneration?: string;
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly options: ClientSessionOptions) {
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
  }

  isAttached(): boolean {
    return this.client !== undefined;
  }

  publish(event: ClientEvent): void {
    const client = this.client;
    if (!client) return;
    // 长轮询读取者正在等待时直通；否则入队，恢复读取后立即取走。
    if (client.receive) {
      const receive = client.receive;
      client.receive = undefined;
      receive(event);
      return;
    }
    // 状态类事件只保留最新快照；若客户端尚未读取，旧状态已被新状态完全覆盖。
    if (event.type === "face" || event.type === "voice.state" || event.type === "voice.level" || event.type === "home.state") {
      const older = client.events.findIndex(queued => queued.type === event.type);
      if (older >= 0) client.events.splice(older, 1);
    }
    client.events.push(event);
  }

  async dispatch(raw: string): Promise<string> {
    const command = parseClientCommand(raw);
    if (command.type === "attach") return JSON.stringify(this.attach());
    if (command.type === "detach") {
      if (this.client?.generation === this.validGeneration(command)) this.detach();
      return "null";
    }
    if (command.type === "snapshot") {
      this.requireClient(this.validGeneration(command));
      return JSON.stringify(this.options.captureSnapshot());
    }
    if (command.type === "events") return this.readEvents(this.requireClient(this.validGeneration(command)));

    if (!Object.prototype.hasOwnProperty.call(this.options.handlers, command.type)) {
      throw clientCommandError("client.command", "ERR_UNKNOWN_MOBILE_COMMAND", "ERR_UNKNOWN_MOBILE_COMMAND");
    }
    const handler = this.options.handlers[command.type as BusinessCommandType] as Handler;
    const businessCommand = command as BusinessClientCommand;
    const client = this.requireClient(this.validGeneration(businessCommand));
    validateClientCommandShape(businessCommand);
    const normalized = this.authorize(client, businessCommand);
    try {
      return JSON.stringify(await handler(normalized, this.context(client)) ?? null);
    } catch (error) {
      throw this.commandFailure(businessCommand.type, error);
    }
  }

  close(): void {
    this.detach();
  }

  private attach(): AttachedClient {
    // 重新 attach 会使旧 generation 立即失效，旧客户端无法继续发送命令或读取事件。
    this.detach();
    const snapshot = this.options.captureSnapshot();
    const generation = this.newId();
    const uiSessionId = `ui_${this.newId()}`;
    this.client = { generation, uiSessionId, events: [], eventReader: false, cameraSequence: 0, calibrationSequence: 0 };
    this.options.onAttach();
    return { generation, uiSessionId, snapshot };
  }

  private detach(): void {
    const previous = this.client;
    if (!previous) return;
    this.client = undefined;
    // 只有标定预览的持有者失联时才需要关闭预览，避免误关新客户端刚打开的标定。
    const releaseCalibration = this.calibrationOwnerGeneration === previous.generation;
    if (releaseCalibration) this.calibrationOwnerGeneration = undefined;
    this.options.onDetach(previous.generation, releaseCalibration);
    const receive = previous.receive;
    previous.receive = undefined;
    // 用 null 结束等待中的事件读取，避免长轮询一直悬挂。
    receive?.(null);
  }

  private requireClient(generation: string): ClientState {
    if (!this.client || this.client.generation !== generation) {
      throw clientCommandError("client.generation", "ERR_STALE_CLIENT", "Mobile client is no longer attached");
    }
    return this.client;
  }

  private validGeneration(command: { readonly type: string; generation?: unknown }): string {
    if (typeof command.generation !== "string" || command.generation.length === 0) {
      throw clientCommandError(
        "client.command",
        "ERR_INVALID_MOBILE_COMMAND",
        `Invalid ${command.type} command generation`,
      );
    }
    return command.generation;
  }

  private commandFailure(type: BusinessCommandType, error: unknown): unknown {
    // 已有 stage/code 的领域错误原样上抛；其余异常在这里补齐命令阶段，避免丢失失败位置。
    if (error && typeof error === "object") {
      const stage = (error as { stage?: unknown }).stage;
      const code = (error as { code?: unknown }).code;
      if (typeof stage === "string" && stage.length > 0 && code !== undefined && code !== null) return error;
    }
    return clientCommandError(
      "client.command",
      "ERR_MOBILE_COMMAND_FAILED",
      `Mobile command ${type} failed`,
      error,
    );
  }

  private async readEvents(client: ClientState): Promise<string> {
    // 每个客户端只允许一个长轮询，防止多个读取者争抢同一事件队列。
    if (client.eventReader) {
      throw clientCommandError("client.events", "ERR_CONCURRENT_EVENT_READ", "A mobile client already has an event reader");
    }
    client.eventReader = true;
    try {
      return JSON.stringify(await this.readEvent(client));
    } finally {
      client.eventReader = false;
    }
  }

  private readEvent(client: ClientState): Promise<ClientEvent | null> {
    const event = client.events.shift();
    // 队列为空时注册一次性接收器，由 publish 直接唤醒本次读取。
    return event ? Promise.resolve(event) : new Promise(resolve => { client.receive = resolve; });
  }

  private authorize(client: ClientState, command: BusinessClientCommand): BusinessClientCommand {
    if (requiresUiAction(command.type)) {
      const action = (command as Partial<ActionClientCommand>).action;
      if (!action) {
        throw clientCommandError(
          "client.command",
          "ERR_UI_ACTION_REQUIRED",
          `A fresh explicit UI action is required for ${command.type}`,
        );
      }
      return { ...command, action: this.actionFor(client, action) } as BusinessClientCommand;
    }
    if (command.type === "agent.respond" && "outcome" in command.answer && command.answer.outcome === "allowed-once") {
      if (!command.answer.userAction) {
        throw clientCommandError("client.command", "ERR_UI_ACTION_REQUIRED", "A fresh explicit UI action is required");
      }
      return { ...command, answer: { ...command.answer, userAction: this.actionFor(client, command.answer.userAction) } };
    }
    return command;
  }

  private actionFor(client: ClientState, action: UserActionRef): UserActionRef {
    // 校验动作仍在有效期内且属于当前 UI 会话，再把会话标识换成业务线程的稳定 id。
    try {
      assertFreshUiAction(action, this.now());
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw clientCommandError("client.action", "ERR_STALE_UI_ACTION", message, cause);
    }
    if (action.ui_session_id !== client.uiSessionId) {
      throw clientCommandError("client.action", "ERR_STALE_UI_ACTION", "UI action belongs to a different mobile client session");
    }
    return { ...action, ui_session_id: this.options.runtimeUiSessionId };
  }

  private context(client: ClientState): ClientCommandContext {
    return {
      generation: client.generation,
      // 摄像头选择使用单调序号：晚到的旧选择不能覆盖新选择。
      claimCameraSequence: sequence => {
        if (sequence <= client.cameraSequence) {
          throw createBareStageError({
            stage: "camera.preview.intent",
            code: "ERR_STALE_CAMERA_PREVIEW",
            reason: "A newer camera selection is active",
          });
        }
        client.cameraSequence = sequence;
      },
      claimCalibrationSequence: sequence => {
        // 重复或倒序的标定命令直接忽略；只有更新序号才能改变预览状态。
        if (sequence <= client.calibrationSequence) return false;
        client.calibrationSequence = sequence;
        return true;
      },
      calibrationOwner: () => this.calibrationOwnerGeneration,
      setCalibrationOwner: generation => { this.calibrationOwnerGeneration = generation; },
    };
  }
}
