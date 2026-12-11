import type { PluginEvent, PluginSnapshot } from "../plugin-api/index";
import type { FaceRecipes, FaceVisualState } from "./face";
import type { ForegroundTaskView } from "./agent";
import type { HomeView } from "./home";
import type { LlmCatalogSnapshot, ModelAuthorization } from "./models";
import type { PluginStage } from "./plugins";
import type { ResumableStageView } from "../plugin-api/index";
import type { ScheduleView } from "./schedule";
import type { TaskHistoryPage } from "./tasks";
import type { VoiceView } from "./voice";
import type { AppPreferences } from "../preferences";
import type { PluginOutputBuffer } from "../plugin-output";

export interface StartupSnapshot {
  face: FaceVisualState;
  preferences: AppPreferences;
  models: LlmCatalogSnapshot;
  modelAuthorization: ModelAuthorization | null;
  tasks: TaskHistoryPage;
  foregroundTask: ForegroundTaskView;
  voice: VoiceView | null;
  schedule: ScheduleView;
  home: HomeView;
  plugins: PluginSnapshot[];
  pluginOutput: Record<string, PluginOutputBuffer>;
  stage: PluginStage | null;
  resumableStage: ResumableStageView | null;
  faceRecipes: FaceRecipes;
}

export interface AttachedClient {
  generation: string;
  uiSessionId: string;
  // attach 返回的完整状态是后续增量事件的起点；客户端必须先应用快照再读取队列。
  snapshot: StartupSnapshot;
}

export type PluginLifecycleEvent = { type: "plugin.event"; event: PluginEvent };
