import type { AppLocale } from "../../../shared/i18n/messages";
import type { PluginSnapshot } from "../../../shared/plugin-api";
import type { PluginOutput } from "../../../shared/plugin-output";
import type { PluginOperation } from "../../../shared/protocol/plugins";
import type { BusinessClient } from "../../client";
import type { SpaceTheme } from "../controls";

export type PluginUiAction = (input: PluginOperation) => Promise<unknown>;

export type PluginSettingsProps = SpaceTheme & {
  plugin: PluginSnapshot;
  output?: PluginOutput;
  client: BusinessClient;
  run: PluginUiAction;
  busy: boolean;
  wide: boolean;
  language: AppLocale;
  /** 插件详情页的“高级与诊断”折叠状态；默认 false。 */
  advanced: boolean;
};
