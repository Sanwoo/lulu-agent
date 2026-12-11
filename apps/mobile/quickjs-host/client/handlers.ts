import type { AppLocale } from "../../shared/i18n/messages.js";
import { previewCronOccurrences } from "@lulu/runtime/schedule";
import type { MobileRuntime } from "../../business/application.js";
import type { ClientEvent } from "../../shared/protocol/index.js";
import { projectRuntimeFailure } from "../../shared/protocol/failures.js";
import type { PreferenceStore } from "../adapters/preferences.js";
import type { HomeController } from "../controllers/home.js";
import type { ModelController } from "../controllers/models.js";
import type { PluginGateway } from "../controllers/plugins.js";
import type { ScheduleController } from "../controllers/schedule.js";
import type { ForegroundTasks } from "../controllers/tasks.js";
import type { VoiceController } from "../controllers/voice.js";
import type { ClientCommandHandlers } from "./commands.js";
import { createBareStageError } from "../../shared/stage-error.js";

interface ClientHandlerDependencies {
  runtime: MobileRuntime;
  preferences: PreferenceStore;
  home: HomeController;
  models: ModelController;
  plugins: PluginGateway;
  schedules: ScheduleController;
  foregroundTasks: ForegroundTasks;
  voice(): VoiceController | undefined;
  publish(event: ClientEvent): void;
  oauthCallback(url: string): void;
  setFaceActive(active: boolean, motion: boolean): void;
  setLocale(locale: AppLocale): void;
  isAppActive(): boolean;
  applyCalibration(open: boolean): Promise<unknown> | unknown;
  signingIn(): boolean;
}

export function createClientHandlers(dependencies: ClientHandlerDependencies): ClientCommandHandlers {
  const {
    runtime, preferences, home, models, plugins, schedules, foregroundTasks, voice,
    publish, oauthCallback, setFaceActive, setLocale, isAppActive, applyCalibration, signingIn,
  } = dependencies;
  return {
    "face.presence": command => {
      // 旧客户端可能只报 active；此时跟随 active 控制眨眼等动作。
      setFaceActive(command.active, command.motion ?? command.active);
      return null;
    },
    "voice.presence": command => {
      voice()?.setSpace(command.space, command.language, signingIn());
      return null;
    },
    "voice.control": async command => {
      const current = voice();
      if (!current) throw createBareStageError({
        stage: "voice.audio.port",
        code: "ERR_AUDIO_UNAVAILABLE",
        reason: "Native audio port is unavailable",
      });
      return current.control(command.input, signingIn());
    },
    "preferences.update": command => {
      const changed = preferences.update(command.update);
      publish({ type: "preferences.changed", preferences: changed });
      return changed;
    },
    "schedule.control": command => schedules.control(command.input, command.action),
    "schedule.runs": command => runtime.schedule.listRuns(command.ruleId, 50),
    "schedule.preview": command => previewCronOccurrences(command.expression, 3),
    "schedule.clearFocus": command => {
      schedules.clearFocus(command.event);
      return null;
    },
    "schedule.snapshot": () => schedules.snapshot(),
    "schedule.cancelInteraction": async command => {
      // 先确认交互仍在等待队列中，避免取消一个已被回答或已过期的旧交互。
      if (!runtime.schedule.pendingInteractions().some(event => event.taskId === command.taskId && event.interaction.id === command.interactionId)) {
        throw createBareStageError({
          stage: "schedule.interaction.cancel",
          code: "ERR_STALE_INTERACTION",
          reason: "The scheduled interaction is no longer active",
        });
      }
      return runtime.agent.cancelTask(command.taskId);
    },
    "home.presence": command => {
      setLocale(command.language);
      home.setVisible(command.visible, command.language);
      return null;
    },
    "home.control": async (command, context) => {
      // 开关摄像头也走统一 Home 命令，但必须用序号挡住晚到的旧预览意图。
      if (command.input.type === "camera.open" || command.input.type === "camera.close") {
        context.claimCameraSequence(command.input.sequence);
      }
      return home.control(command.input, command.action);
    },
    "home.refresh": async () => {
      await home.refresh();
      return home.snapshot();
    },
    "plugin.snapshots": () => runtime.plugins.snapshots(),
    "plugin.calibration": async (command, context) => {
      // 序号保证只处理最新一次标定请求；关闭命令仅允许当前持有者执行。
      if (!context.claimCalibrationSequence(command.sequence)) return null;
      if (command.open && !isAppActive()) {
        throw createBareStageError({
          stage: "vision.calibration",
          code: "ERR_CALIBRATION_INACTIVE",
          reason: "App is inactive",
        });
      }
      if (!command.open && context.calibrationOwner() !== context.generation) return null;
      context.setCalibrationOwner(command.open ? context.generation : undefined);
      return await applyCalibration(command.open) ?? null;
    },
    "plugin.control": async command => {
      try {
        return await plugins.control(command.input, command.action) ?? null;
      } catch (error) {
        // 插件错误统一投影为可回传的失败形状，并在文案进入客户端前脱敏。
        const failure = projectRuntimeFailure("plugins.control", error, text => runtime.redactSecrets(text));
        throw createBareStageError({
          stage: failure.stage,
          ...(failure.code === null ? {} : { code: failure.code }),
          reason: failure.reason,
        }, { cause: failure.cause });
      }
    },
    "agent.send": command => foregroundTasks.send(command.prompt, command.language,
      command.action, preferences.snapshot().taskApprovalMode),
    "agent.stop": async command => {
      const result = await foregroundTasks.stop(command.requestId);
      // 只有运行时确认停止后才结算语音侧任务，未确认时保留可观测的停止状态。
      if (result.confirmed) voice()?.cancelledByUi(command.requestId);
      return result;
    },
    "agent.message": command => runtime.agent.sendMessage(command.taskId, command.message,
      command.behavior, command.action),
    "agent.respond": command => {
      const { taskId, interactionId, answer } = command;
      runtime.agent.respond(taskId, interactionId, answer);
      foregroundTasks.interactionAnswered(taskId, interactionId);
      return null;
    },
    "agent.newConversation": command => {
      foregroundTasks.newConversation(command.action);
      // 新会话不应继承上一轮语音注入的上下文提示。
      voice()?.voice.setContextNote("", true);
      return null;
    },
    "agent.adoptConversation": command => {
      foregroundTasks.adoptConversation(command.sessionId, command.action);
      voice()?.voice.setContextNote("", true);
      return null;
    },
    "models.refresh": command => models.refresh(command.providerId),
    "models.save": command => models.save(command.input, command.action),
    "models.select": command => models.select(command, command.action),
    "models.remove": command => models.remove(command.providerId, command.action),
    "models.oauth.start": command => models.start(command.providerId, command.action),
    "models.oauth.callback": command => {
      // 回调与取消都交给模型控制器按 requestId 判断是否仍属于当前授权流程。
      models.callback(command.requestId, command.callbackUrl);
      return null;
    },
    "models.oauth.cancel": command => {
      models.cancel(command.requestId);
      return null;
    },
    "oauth.callback": command => {
      // 系统 deep link 只负责把授权结果送进 pi 的 OAuth 回调；state 校验在回调服务内完成。
      oauthCallback(command.url);
      return null;
    },
    "tasks.page": command => runtime.agent.history.page(command.offset),
    "tasks.details": command => runtime.agent.history.details(command.taskId),
  } satisfies ClientCommandHandlers;
}
