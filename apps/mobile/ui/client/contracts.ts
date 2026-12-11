import type { AppLocale } from "../../shared/i18n/messages";
import type { AgentInteractionAnswer, AgentStopResult } from "@lulu/runtime/agent";
import type { ScheduleRule } from "@lulu/runtime/schedule";
import type { AppPreferences, PreferenceUpdate } from "../../shared/preferences";
import type {
  ClientEvent,
  GitHubTokenVerificationResult,
  HomeControl,
  HomeControlResult,
  HomeRoomControlResult,
  HomeView,
  ModelCredentialsInput,
  PluginControl,
  ScheduleControl,
  ScheduleView,
  StartupSnapshot,
  TaskDetails,
  VoiceControl,
  VoiceView,
} from "../../shared/protocol";

export interface BusinessClient {
  snapshot: StartupSnapshot;
  nextEvent(): Promise<ClientEvent | null>;
  setFaceActive(active: boolean, motion: boolean): Promise<null>;
  oauthCallback(url: string): Promise<null>;
  setVoiceSpace(space: "face" | "voice" | "other", language: AppLocale): Promise<null>;
  voice(input: VoiceControl): Promise<VoiceView>;
  updatePreference(update: PreferenceUpdate): Promise<AppPreferences>;
  setHomeSpace(visible: boolean, language: AppLocale): Promise<null>;
  home<T = HomeView | HomeControlResult | HomeRoomControlResult | null>(input: HomeControl): Promise<T>;
  homeRefresh(): Promise<HomeView>;
  openHouseholdCamera(did: string): Promise<{ sessionId: string }>;
  closeHouseholdCamera(): Promise<null>;
  pluginSnapshots(): Promise<StartupSnapshot["plugins"]>;
  pluginControl<T = unknown>(input: PluginControl): Promise<T>;
  pluginLoginCancelled(sessionId: string): boolean;
  setCalibration(open: boolean): Promise<unknown>;
  scheduleControl(input: ScheduleControl): Promise<unknown>;
  saveScheduleRule(input: Extract<ScheduleControl, { type: "create" | "update" }>): Promise<ScheduleRule>;
  scheduleSnapshot(): Promise<ScheduleView>;
  verifyGitHubCredential(): Promise<GitHubTokenVerificationResult>;
  scheduleRuns(ruleId: string): Promise<ScheduleView["recentRuns"]>;
  previewSchedule(expression: string): Promise<string[]>;
  clearScheduleFocus(event: string): Promise<null>;
  cancelScheduledInteraction(taskId: string, interactionId: string): Promise<unknown>;
  detach(): Promise<null>;
  send(prompt: string, language: AppLocale): Promise<{ requestId: string }>;
  stop(requestId: string): Promise<AgentStopResult>;
  sendMessage(taskId: string, message: string, behavior: "steer" | "followUp"): Promise<"queued" | "handled">;
  respond(taskId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<null>;
  newConversation(): Promise<null>;
  adoptConversation(sessionId: string): Promise<null>;
  refreshModels(providerId: string): Promise<StartupSnapshot["models"]>;
  saveModel(input: ModelCredentialsInput): Promise<StartupSnapshot["models"]>;
  selectModel(providerId: string, modelId: string, addCustomModel?: boolean): Promise<StartupSnapshot["models"]>;
  removeModelCredential(providerId: string): Promise<StartupSnapshot["models"]>;
  authorizeModel(providerId: string): Promise<{ requestId: string }>;
  submitModelCallback(requestId: string, callbackUrl: string): Promise<null>;
  cancelModelAuthorization(requestId: string): Promise<null>;
  copyText(text: string): Promise<void>;
  taskPage(offset: number): Promise<StartupSnapshot["tasks"]>;
  taskDetails(taskId: string): Promise<TaskDetails>;
}
