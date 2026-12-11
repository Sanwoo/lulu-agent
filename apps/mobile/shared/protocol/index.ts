import type { UserActionRef } from "@lulu/contracts";
import type { AgentCommand, AgentEvent } from "./agent";
import type { FaceCommand, FaceEvent } from "./face";
import type { HomeCommand, HomeEvent } from "./home";
import type { ModelCommand, ModelEvent } from "./models";
import type { PluginCommand } from "./plugins";
import type { ScheduleCommand, ScheduleEvent } from "./schedule";
import type { ClientSessionCommand } from "./session";
import type { PluginLifecycleEvent } from "./snapshot";
import type { TaskCommand, TaskEvent } from "./tasks";
import type { VoiceCommand, VoiceEvent } from "./voice";
import type { RuntimeFailure } from "./failures";

export * from "./agent";
export * from "./face";
export * from "./failures";
export * from "./home";
export * from "./models";
export * from "./plugins";
export * from "./schedule";
export * from "./session";
export * from "./snapshot";
export * from "./tasks";
export * from "./voice";

type BusinessCommand =
  | AgentCommand
  | FaceCommand
  | HomeCommand
  | ModelCommand
  | PluginCommand
  | ScheduleCommand
  | TaskCommand
  | VoiceCommand
  | { type: "oauth.callback"; url: string }
  | { type: "preferences.update"; update: import("../preferences.js").PreferenceUpdate; action: UserActionRef };

/** generation 把命令绑定到一次 attach；旧客户端的命令会在会话层被拒绝。 */
export type BusinessClientCommand = BusinessCommand & { generation: string };
export type ClientCommand = ClientSessionCommand | BusinessClientCommand;
/** 需要显式 UI 动作的命令子集；动作凭据与 attach 会话绑定并带过期时间。 */
export type ActionClientCommand = Extract<BusinessClientCommand, { action: UserActionRef }>;

/** 事件是 attach 后快照的增量；状态类事件可用后到值覆盖，任务与插件事件需按序消费。 */
export type ClientEvent =
  | FaceEvent
  | AgentEvent
  | ModelEvent
  | VoiceEvent
  | ScheduleEvent
  | HomeEvent
  | TaskEvent
  | PluginLifecycleEvent
  | { type: "preferences.changed"; preferences: import("../preferences.js").AppPreferences }
  | { type: "oauth.authorization"; url: string }
  | { type: "notice"; message: string };

