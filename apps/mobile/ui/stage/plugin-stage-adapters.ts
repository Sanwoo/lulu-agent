import { undercoverStageAdapter } from "../management/plugins/UndercoverStage";
import type { PluginStageAdapter } from "./plugin-stage-adapter";

const adapters: Readonly<Record<string, PluginStageAdapter>> = {
  [undercoverStageAdapter.pluginId]: undercoverStageAdapter,
};

export function getPluginStageAdapter(pluginId: string): PluginStageAdapter | undefined {
  return adapters[pluginId];
}
