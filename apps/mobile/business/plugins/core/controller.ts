import type { DatabaseSync } from "node:sqlite";
import type { UserActionRef } from "@lulu/contracts";
import type { RobotFaceController } from "@lulu/runtime/face";
import {
  VisionBroker,
  type NativeDeviceCameraPort,
  type VisionBrokerAttachOptions,
} from "../../capabilities/device-camera.js";
import {
  MotionBroker,
  type MotionBrokerAttachOptions,
  type NativeDeviceMotionPort,
} from "../../capabilities/device-motion.js";
import {
  LanRoomBroker,
  createLanRoomCapability,
  type NativeLanRoomPort,
} from "../../capabilities/lan-room.js";
import type { UiActionGuard } from "../../vault.js";
import type { DualLoopAiBusBridge } from "./ai-bus.js";
import type { PluginDefinition, PluginEvent, PluginStageSlot, PluginTaskContext } from "./contracts.js";
import {
  FaceDriverHub,
  createMotionCapability,
  createVisionCapability,
} from "./embodied-drivers.js";
import { PluginHost } from "./host.js";

/**
 * Coordinates the plugin microkernel (`PluginHost`) and the embodied hardware brokers
 * (`FaceDriverHub`, `VisionBroker`, `MotionBroker`, `LanRoomBroker`) that serve plugin capabilities.
 */
export class PluginController {
  readonly host: PluginHost;
  // broker 由 controller 独占，插件只获得绑定自身 scope 的能力视图，不能直接持有原生端口。
  private readonly faceHub = new FaceDriverHub();
  private readonly visionBroker = new VisionBroker();
  private readonly motionBroker = new MotionBroker();
  private readonly lanRoomBroker = new LanRoomBroker();

  constructor(
    definitions: readonly PluginDefinition<any, any>[],
    private readonly options: {
      database: DatabaseSync;
      runBackgroundTask: (options: {
        pluginId: string;
        prompt: string;
      }) => Promise<{ readonly taskId: string; readonly answer: string }>;
      assertUiAction: UiActionGuard;
      isClosed: () => boolean;
    },
  ) {
    this.host = new PluginHost(
      options.database,
      definitions,
      {
        createFaceCapability: (manifest, scope) =>
          this.faceHub.createCapability(manifest, scope),
        createVisionCapability: (manifest, scope) =>
          createVisionCapability(manifest, scope, this.visionBroker),
        createMotionCapability: (manifest, scope) =>
          createMotionCapability(manifest, scope, this.motionBroker),
        createLanCapability: (manifest, scope) =>
          createLanRoomCapability(manifest, scope, this.lanRoomBroker),
        aiBridge: {
          runBackgroundTask: options.runBackgroundTask,
        },
      },
    );
  }

  get ai() {
    return this.host.ai;
  }

  contribution(context: PluginTaskContext) {
    return this.host.contribution(context);
  }

  snapshots() {
    return this.host.snapshots();
  }

  startStartupPlugins() {
    return this.host.startStartupPlugins();
  }

  activeStagePresentation() {
    return this.host.stage.activePresentation();
  }

  resumableStage() {
    return this.host.resumableStage();
  }

  resumeStage(id?: string) {
    return this.host.resumePluginStage(id);
  }

  setForegroundActive(active: boolean) {
    this.host.setForegroundActive(active);
  }

  exitStage(id: string) {
    this.host.stage.exitPluginStage(id);
  }

  reportStageCrash(
    id: string,
    slot: PluginStageSlot,
    error: unknown,
  ) {
    return this.host.reportStageCrash(id, slot, error);
  }

  attachFaceController(controller: RobotFaceController | undefined) {
    this.faceHub.attachController(controller);
  }

  attachNativeDeviceCamera(
    port: NativeDeviceCameraPort | null,
    options?: VisionBrokerAttachOptions,
  ) {
    this.visionBroker.attachNativePort(port, options);
  }

  setDeviceCameraForegroundActive(active: boolean) {
    this.visionBroker.setForegroundActive(active);
  }

  attachNativeDeviceMotion(
    port: NativeDeviceMotionPort | null,
    options?: MotionBrokerAttachOptions,
  ) {
    this.motionBroker.attachNativePort(port, options);
  }

  setDeviceMotionForegroundActive(active: boolean) {
    this.motionBroker.setForegroundActive(active);
  }

  attachNativeLanRoom(port: NativeLanRoomPort | null) {
    this.lanRoomBroker.attachNativePort(port);
  }

  setLanRoomForegroundActive(active: boolean) {
    this.lanRoomBroker.setForegroundActive(active);
  }

  setAiBridge(bridge: DualLoopAiBusBridge) {
    this.host.ai.setBridge(bridge);
  }

  ambientVoiceContext() {
    return this.host.ai.renderAmbientInstructions();
  }

  voiceTools() {
    return this.host.ai.voiceTools();
  }

  evaluateVoiceToolCall(call: {
    toolName: string;
    arguments: Record<string, unknown>;
  }) {
    return this.host.ai.evaluateToolCall({
      channel: "voice",
      toolName: call.toolName,
      approvalMode: "ask",
      arguments: call.arguments,
    });
  }

  evaluateVoiceUserTurn(text: string) {
    return this.host.ai.evaluateUserTurn({ channel: "voice", text });
  }

  assembleVoiceTurn(text: string) {
    return this.host.ai.assembleTurn({ channel: "voice", userText: text });
  }

  subscribe(listener: (event: PluginEvent) => void) {
    return this.host.subscribe(listener);
  }

  async refresh(id: string) {
    await this.host.get(id).auth?.refresh();
    return this.host.snapshots();
  }

  async setEnabled(id: string, enabled: boolean, action: UserActionRef) {
    this.options.assertUiAction(action);
    return this.host.setEnabled(id, enabled);
  }

  async configure(
    id: string,
    enabled: boolean,
    values: Record<string, string>,
    action: UserActionRef,
  ) {
    this.options.assertUiAction(action);
    return this.host.configure(id, enabled, values);
  }

  async sendCommand<TCommand = unknown, TResult = unknown>(
    id: string,
    command: TCommand,
    action: UserActionRef,
  ): Promise<TResult> {
    this.options.assertUiAction(action);
    return this.host.sendCommand<TCommand, TResult>(id, command);
  }

  async beginLogin(id: string, action: UserActionRef) {
    this.options.assertUiAction(action);
    const auth = this.host.get(id).auth;
    if (!auth) throw new Error(`Plugin has no login: ${id}`);
    return auth.begin();
  }

  async cancelLogin(id: string, sessionId?: string) {
    await this.host.get(id).auth?.cancel(sessionId);
  }

  async logout(id: string, action: UserActionRef) {
    this.options.assertUiAction(action);
    await this.host.get(id).auth?.logout();
  }

  deactivateBrokers(): void {
    // 应用退到后台时只撤销前台驱动，不销毁逻辑 broker；回前台后仍需恢复的订阅由各 broker 重新拉起。
    this.faceHub.attachController(undefined);
    this.visionBroker.setForegroundActive(false);
    this.motionBroker.setForegroundActive(false);
    this.lanRoomBroker.setForegroundActive(false);
  }

  async close(): Promise<void> {
    try {
      await this.host.close();
    } finally {
      // 先停插件再释放硬件 broker；即使插件停机抛错，也必须关闭原生摄像头、IMU 与 LAN 会话。
      this.lanRoomBroker.close();
      this.visionBroker.close();
      this.motionBroker.close();
    }
  }
}
