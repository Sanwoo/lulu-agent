import type { PluginFailure, PluginSnapshot } from "../../shared/plugin-api";
import type { PluginStage } from "../../shared/protocol";
import type { PluginStageAdapter } from "./plugin-stage-adapter";

export type PluginStageMount =
  | { readonly status: "none" }
  | {
      readonly status: "ready";
      readonly stage: PluginStage;
      readonly plugin: PluginSnapshot;
      readonly adapter: PluginStageAdapter;
    }
  | {
      readonly status: "failed";
      readonly stage: PluginStage;
      readonly failure: PluginFailure;
    };

function failed(stage: PluginStage, code: string, reason: string): PluginStageMount {
  return {
    status: "failed",
    stage,
    failure: { stage: `plugin:${stage.pluginId}:ui.StageAdapter`, code, reason },
  };
}

export function resolvePluginStageMount(
  stage: PluginStage | null,
  plugins: readonly PluginSnapshot[],
  getAdapter: (pluginId: string) => PluginStageAdapter | undefined,
): PluginStageMount {
  if (!stage) return { status: "none" };
  const plugin = plugins.find(item => item.id === stage.pluginId);
  if (!plugin) {
    return failed(
      stage,
      "ERR_PLUGIN_STAGE_SNAPSHOT_MISSING",
      `Stage owner "${stage.pluginId}" is missing from the plugin snapshot`,
    );
  }
  const adapter = getAdapter(stage.pluginId);
  if (!adapter) {
    return failed(
      stage,
      "ERR_PLUGIN_STAGE_ADAPTER_MISSING",
      `Stage owner "${stage.pluginId}" has no registered StageAdapter`,
    );
  }
  return { status: "ready", stage, plugin, adapter };
}
