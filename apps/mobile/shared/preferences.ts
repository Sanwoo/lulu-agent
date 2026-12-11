import type { AppLocale } from "./i18n/messages";
export interface AppPreferences {
  language: AppLocale | "system";
  appearance: "light" | "dark" | "system";
  wakeGuideDismissed: boolean;
  taskApprovalMode: "ask" | "local_auto" | "yolo";
}

export type PreferenceUpdate = {
  [Key in keyof AppPreferences]: { key: Key; value: AppPreferences[Key] }
}[keyof AppPreferences];
