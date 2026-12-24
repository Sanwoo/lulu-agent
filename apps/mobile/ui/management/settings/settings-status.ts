import type { LlmCatalogSnapshot, StartupSnapshot } from "../../../shared/protocol";

export type SetupTarget = "models" | "voice" | "home";
export type SetupState = "ready" | "needs_setup" | "optional" | "attention" | "unavailable";

export interface SetupItem {
  id: SetupTarget;
  state: SetupState;
}

/** 对话模型是否已可用的唯一判据，设置总览与首页引导共用。 */
export function modelConfigured(catalog: LlmCatalogSnapshot): boolean {
  return Boolean(catalog.active);
}

/**
 * 从启动快照推导设置总览的配置状态。只返回语义状态，文案由界面层按语言解析，
 * 避免把中英文内容和判断逻辑绑在 UI 组件里。
 */
export const setupItems = (input: Pick<StartupSnapshot, "models" | "voice" | "home">): SetupItem[] => {
  const { models, voice, home } = input;
  const voiceState: SetupState = !voice ? "unavailable"
    : !voice.configuration.hasKey ? "optional"
      : voice.state.microphonePermission === "granted" ? "ready" : "attention";
  const homeState: SetupState = home.configuration.mode === "disabled"
    ? "optional" : home.connection.healthy ? "ready" : "attention";
  return [
    { id: "models", state: modelConfigured(models) ? "ready" : "needs_setup" },
    { id: "voice", state: voiceState },
    { id: "home", state: homeState },
  ];
};
