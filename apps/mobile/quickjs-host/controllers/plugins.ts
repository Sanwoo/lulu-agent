import type { UserActionRef } from "@lulu/contracts";
import type { RobotFaceController } from "@lulu/runtime/face";
import type { PluginController } from "../../business/plugins/core/controller.js";
import type { ClientEvent, FaceRecipes, PluginControl } from "../../shared/protocol/index.js";
import { applyPluginOutput, type PluginOutputBuffer } from "../../shared/plugin-output.js";

export function createPluginGateway(controller: PluginController, face: RobotFaceController, publish: (event: ClientEvent) => void,
  onAuth: (active: boolean) => void, reportError: (stage: string, error: unknown) => void) {
  const recipes: FaceRecipes = {};
  const outputs: Record<string, PluginOutputBuffer> = {};
  const authorizing = new Set(controller.snapshots().filter(plugin => plugin.enabled && plugin.auth?.state === "authorizing").map(plugin => plugin.id));
  // 把插件面部配方同步到宿主；插件卸载或关闭时用 undefined 删除对应配方。
  face.attachRecipeSyncBridge((id, recipe) => {
    if (recipe) recipes[id] = recipe;
    else delete recipes[id];
    publish({ type: "face.recipe", id, recipe });
  });
  controller.attachFaceController(face);
  const unsubscribe = controller.subscribe(event => {
    if (event.type === "execution_output" || event.type === "execution_finished") {
      // 输出按插件累积，保证快照重连后仍能恢复最近的执行结果。
      outputs[event.pluginId] = applyPluginOutput(outputs[event.pluginId], event);
    }
    publish({ type: "plugin.event", event });
    if (event.type === "state_changed") {
      // 多个插件可同时授权；只有集合从空到非空或反向变化时才更新全局登录态。
      const previous = authorizing.size > 0;
      if (event.snapshot.enabled && event.snapshot.auth?.state === "authorizing") authorizing.add(event.pluginId);
      else authorizing.delete(event.pluginId);
      if (previous !== (authorizing.size > 0)) onAuth(authorizing.size > 0);
    }
  });
  onAuth(authorizing.size > 0);
  let started = false;

  return {
    start() {
      // 启动插件只执行一次；重复进入前台不能重复启动同一批插件。
      if (started) return;
      started = true;
      void controller.startStartupPlugins().catch(error => reportError("plugins.startup", error));
    },
    snapshot: () => ({ plugins: controller.snapshots(), pluginOutput: { ...outputs }, stage: controller.activeStagePresentation(),
      resumableStage: controller.resumableStage(), faceRecipes: { ...recipes } }),
    async control(input: PluginControl, action: UserActionRef) {
      switch (input.type) {
        case "refresh": return controller.refresh(input.id);
        case "enable": return controller.setEnabled(input.id, input.enabled, action);
        case "configure": return controller.configure(input.id, input.enabled, input.values, action);
        case "command": return controller.sendCommand(input.id, input.command, action);
        case "login": return controller.beginLogin(input.id, action);
        case "cancelLogin": return controller.cancelLogin(input.id, input.sessionId);
        case "logout": return controller.logout(input.id, action);
        case "resumeStage": return controller.resumeStage(input.id);
        case "exitStage": return controller.exitStage(input.id);
        case "stageCrash": {
          const stage = controller.activeStagePresentation();
          // 崩溃回执必须匹配当前舞台的 revision，旧舞台的晚到报告不能终止新舞台。
          if (stage?.pluginId !== input.id || stage.revision !== input.revision) return null;
          return controller.reportStageCrash(input.id, input.slot, input.failure);
        }
      }
    },
    close() {
      unsubscribe();
      face.attachRecipeSyncBridge(undefined);
    },
  };
}

export type PluginGateway = ReturnType<typeof createPluginGateway>;
