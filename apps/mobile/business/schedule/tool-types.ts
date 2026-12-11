import type { ScheduleEngine } from "@lulu/runtime/schedule";

/** 调度工具与执行器共享的宿主能力与调用上下文。 */
export type ScheduleToolEngine = Pick<
  ScheduleEngine,
  | "createRule"
  | "listRules"
  | "updateRule"
  | "cancelRule"
  | "runNow"
  | "getSettings"
  | "addQuietHoursWindow"
  | "updateQuietHoursWindow"
  | "removeQuietHoursWindow"
  | "setQuietHoursEnabled"
  | "isQuietHoursNow"
>;

export interface ScheduleExecutionContext {
  sourceSessionId?: string;
  sourceTaskId?: string;
  checkOnly?: boolean;
  now?: () => Date;
  onMutated?: () => void;
}

export interface ScheduleToolsHost extends ScheduleExecutionContext {
  engine: ScheduleToolEngine;
}
