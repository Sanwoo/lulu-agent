import type { PluginDefinition } from "../core/contracts.js";
import { codexDefinition, type CodexPluginOptions } from "./codex/plugin.js";
import {
  visionPersonTrackerDefinition,
  type VisionPersonTrackerPluginOptions,
} from "./vision-person-tracker/plugin.js";
import {
  undercoverDefinition,
  type UndercoverPluginOptions,
} from "./undercover/plugin.js";

export function createBuiltinPluginDefinitions(options: {
  codex?: CodexPluginOptions;
  visionPersonTracker?: VisionPersonTrackerPluginOptions;
  undercover?: UndercoverPluginOptions;
} = {}): PluginDefinition<any, any>[] {
  return [
    codexDefinition(options.codex),
    visionPersonTrackerDefinition(options.visionPersonTracker),
    undercoverDefinition(options.undercover),
  ];
}
