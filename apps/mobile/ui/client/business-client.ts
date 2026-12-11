import type { AppLocale } from "../../shared/i18n/messages";
import type { AgentInteractionAnswer, AgentStopResult } from "@lulu/runtime/agent";
import type { ScheduleRule } from "@lulu/runtime/schedule";
import type { AppPreferences, PreferenceUpdate } from "../../shared/preferences";
import type {
  ActionClientCommand,
  AttachedClient,
  ClientCommand,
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
import { createUiActionFactory } from "./actions";
import type { BusinessClient } from "./contracts";
import { readHostResult } from "./host-result";
import { copyTextToHost, requestHost, startHost } from "./native-bridge";

type WithoutClientFields<T> = T extends unknown ? Omit<T, "generation" | "action"> : never;
type QueryCommand = Exclude<ClientCommand, ActionClientCommand | { type: "attach" }>;

// Only root attachments use this lane. Commands and the long-lived event read stay concurrent.
const root = globalThis as typeof globalThis & { luluRootAttachment?: Promise<void> };

export async function attachBusinessClient(signal: AbortSignal): Promise<BusinessClient | null> {
  readHostResult<null>(await startHost());
  async function request<T>(command: ClientCommand): Promise<T> {
    const response = readHostResult<string>(await requestHost(JSON.stringify(command)));
    return JSON.parse(response) as T;
  }
  const attach = (root.luluRootAttachment ?? Promise.resolve()).then(async () => {
    if (signal.aborted) return null;
    const attached = await request<AttachedClient>({ type: "attach" });
    if (!signal.aborted) return attached;
    await request<null>({ type: "detach", generation: attached.generation });
    return null;
  });
  root.luluRootAttachment = attach.then(() => undefined, () => undefined);
  const attached = await attach;
  if (!attached) return null;
  const { generation, snapshot, uiSessionId } = attached;
  const action = createUiActionFactory(generation, uiSessionId);
  let previewSequence = 0;
  let calibrationSequence = 0;
  const cancelledPluginLogins = new Set<string>();
  let voicePresence = Promise.resolve<null>(null);
  let homePresence = Promise.resolve<null>(null);
  function requestQuery<T>(command: WithoutClientFields<QueryCommand>): Promise<T> {
    return request<T>({ ...command, generation } as QueryCommand);
  }
  function requestAction<T>(
    command: WithoutClientFields<ActionClientCommand>,
    tapped = action(),
  ): Promise<T> {
    return request<T>({ ...command, generation, action: tapped } as ActionClientCommand);
  }
  return {
    snapshot,
    nextEvent: () => requestQuery<ClientEvent | null>({ type: "events" }),
    oauthCallback: (url: string) => requestQuery<null>({ type: "oauth.callback", url }),
    setFaceActive: (active: boolean, motion: boolean) => requestQuery<null>({ type: "face.presence", active, motion }),
    setVoiceSpace(space: "face" | "voice" | "other", language: AppLocale) {
      voicePresence = voicePresence.catch(() => null).then(() => requestQuery<null>({ type: "voice.presence", space, language }));
      return voicePresence;
    },
    async voice(input: VoiceControl) {
      const tapped = action();
      await voicePresence;
      return requestAction<VoiceView>({ type: "voice.control", input }, tapped);
    },
    updatePreference: (update: PreferenceUpdate) => requestAction<AppPreferences>({ type: "preferences.update", update }),
    setHomeSpace(visible: boolean, language: AppLocale) {
      homePresence = homePresence.catch(() => null).then(() => requestQuery<null>({ type: "home.presence", visible, language }));
      return homePresence;
    },
    async home<T = HomeView | HomeControlResult | HomeRoomControlResult | null>(input: HomeControl) {
      const tapped = action();
      await homePresence;
      return requestAction<T>({ type: "home.control", input }, tapped);
    },
    homeRefresh: () => requestQuery<HomeView>({ type: "home.refresh" }),
    async openHouseholdCamera(did: string) {
      const sequence = ++previewSequence;
      const tapped = action();
      await homePresence;
      return requestAction<{ sessionId: string }>({ type: "home.control", input: { type: "camera.open", did, sequence } }, tapped);
    },
    closeHouseholdCamera: () => requestAction<null>({ type: "home.control", input: { type: "camera.close", sequence: ++previewSequence } }),
    pluginSnapshots: () => requestQuery<StartupSnapshot["plugins"]>({ type: "plugin.snapshots" }),
    pluginControl<T = unknown>(input: PluginControl) {
      if (input.type === "cancelLogin") cancelledPluginLogins.add(input.sessionId);
      return requestAction<T>({ type: "plugin.control", input });
    },
    pluginLoginCancelled: (sessionId: string) => cancelledPluginLogins.has(sessionId),
    setCalibration: (open: boolean) => requestAction<unknown>({ type: "plugin.calibration", open, sequence: ++calibrationSequence }),
    scheduleControl: (input: ScheduleControl) => requestAction<unknown>({ type: "schedule.control", input }),
    saveScheduleRule: (input: Extract<ScheduleControl, { type: "create" | "update" }>) => requestAction<ScheduleRule>({
      type: "schedule.control", input,
    }),
    scheduleSnapshot: () => requestQuery<ScheduleView>({ type: "schedule.snapshot" }),
    verifyGitHubCredential: () => requestAction<GitHubTokenVerificationResult>({
      type: "schedule.control", input: { type: "github.verify" },
    }),
    scheduleRuns: (ruleId: string) => requestQuery<ScheduleView["recentRuns"]>({ type: "schedule.runs", ruleId }),
    previewSchedule: (expression: string) => requestQuery<string[]>({ type: "schedule.preview", expression }),
    clearScheduleFocus: (event: string) => requestQuery<null>({ type: "schedule.clearFocus", event }),
    cancelScheduledInteraction: (taskId: string, interactionId: string) => requestQuery<unknown>({
      type: "schedule.cancelInteraction", taskId, interactionId,
    }),
    detach: () => requestQuery<null>({ type: "detach" }),
    send: (prompt: string, language: AppLocale) => requestAction<{ requestId: string }>({
      type: "agent.send", prompt, language,
    }),
    stop: (requestId: string) => requestQuery<AgentStopResult>({ type: "agent.stop", requestId }),
    sendMessage: (taskId: string, message: string, behavior: "steer" | "followUp") => requestAction<"queued" | "handled">({
      type: "agent.message", taskId, message, behavior,
    }),
    respond: (taskId: string, interactionId: string, answer: AgentInteractionAnswer) => requestQuery<null>({
      type: "agent.respond", taskId, interactionId,
      answer: "outcome" in answer && answer.outcome === "allowed-once" ? { ...answer, userAction: action() } : answer,
    }),
    newConversation: () => requestAction<null>({ type: "agent.newConversation" }),
    adoptConversation: (sessionId: string) => requestAction<null>({ type: "agent.adoptConversation", sessionId }),
    refreshModels: (providerId: string) => requestQuery<StartupSnapshot["models"]>({ type: "models.refresh", providerId }),
    saveModel: (input: ModelCredentialsInput) => requestAction<StartupSnapshot["models"]>({
      type: "models.save", input,
    }),
    selectModel: (providerId: string, modelId: string, addCustomModel?: boolean) => requestAction<StartupSnapshot["models"]>({
      type: "models.select", providerId, modelId, addCustomModel,
    }),
    removeModelCredential: (providerId: string) => requestAction<StartupSnapshot["models"]>({
      type: "models.remove", providerId,
    }),
    authorizeModel: (providerId: string) => requestAction<{ requestId: string }>({
      type: "models.oauth.start", providerId,
    }),
    submitModelCallback: (requestId: string, callbackUrl: string) => requestQuery<null>({
      type: "models.oauth.callback", requestId, callbackUrl,
    }),
    cancelModelAuthorization: (requestId: string) => requestQuery<null>({ type: "models.oauth.cancel", requestId }),
    copyText: (text: string) => copyTextToHost(text),
    taskPage: (offset: number) => requestQuery<StartupSnapshot["tasks"]>({ type: "tasks.page", offset }),
    taskDetails: (taskId: string) => requestQuery<TaskDetails>({
      type: "tasks.details", taskId,
    }),
  };
}
