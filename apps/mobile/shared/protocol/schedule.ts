import type { UserActionRef } from "@lulu/contracts";
import type { AgentInteraction } from "@lulu/runtime/agent";
import type {
  CreateScheduleRuleInput,
  QuietHoursWindow,
  ScheduleRule,
  ScheduleRunRecord,
  ScheduleSettings,
  ScheduleSnapshot,
  UpdateScheduleRuleInput,
} from "@lulu/runtime/schedule";

export interface NativeScheduleExactAlarmStatus {
  mode: string;
  degraded: boolean;
  canOpenSettings: boolean;
  reason: string;
}

export interface GitHubCredentialStatus {
  configured: boolean;
  tokenHint?: string;
}

export interface GitHubFailure {
  stage: string;
  code?: string | number;
  reason: string;
}

export interface GitHubTokenVerificationResult {
  valid: boolean;
  configured: boolean;
  tokenHint?: string;
  rateLimit?: { limit: number; remaining: number; resetAt: string };
  failure?: GitHubFailure;
}

export type ScheduleInteractionRequested = {
  type: "requested";
  taskId: string;
  ruleId?: string;
  ruleTitle?: string;
  runId?: string;
  interaction: AgentInteraction;
};

export interface ScheduleView extends Omit<ScheduleSnapshot, "permissionStatus"> {
  alarm: NativeScheduleExactAlarmStatus | null;
  notification: string;
  github: GitHubCredentialStatus;
  interactions: Array<ScheduleInteractionRequested & { arrivedAt: number }>;
  focus?: { id: string; event: string };
}

export type ScheduleControl =
  | { type: "create"; rule: CreateScheduleRuleInput }
  | { type: "update"; id: string; patch: UpdateScheduleRuleInput }
  | { type: "enable"; id: string; enabled: boolean }
  | { type: "cancel" | "delete" | "run" | "quiet.remove"; id: string }
  | { type: "settings"; patch: Partial<ScheduleSettings> }
  | { type: "quiet.add"; window: Omit<QuietHoursWindow, "id"> & { id?: string } }
  | { type: "quiet.update"; id: string; patch: Partial<Omit<QuietHoursWindow, "id">> }
  | { type: "quiet.toggle"; enabled: boolean }
  | { type: "github.save"; value: string }
  | { type: "permission" | "exactAlarm" | "github.clear" | "github.verify" };

export type ScheduleCommand =
  | { type: "schedule.control"; input: ScheduleControl; action: UserActionRef }
  | { type: "schedule.runs"; ruleId: string }
  | { type: "schedule.preview"; expression: string }
  | { type: "schedule.clearFocus"; event: string }
  | { type: "schedule.snapshot" }
  | { type: "schedule.cancelInteraction"; taskId: string; interactionId: string };

export type ScheduleEvent = { type: "schedule.state"; view: ScheduleView };

export type { ScheduleRule, ScheduleRunRecord };
