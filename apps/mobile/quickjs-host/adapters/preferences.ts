import { createBareStageError } from "../../shared/stage-error.js";

import type { AppPreferences, PreferenceUpdate } from "../../shared/preferences.js";

export type { AppPreferences, PreferenceUpdate } from "../../shared/preferences.js";

const storageKeys = {
  language: "language-preference",
  appearance: "appearance-preference",
  wakeGuideDismissed: "wake-guide-dismissed",
  taskApprovalMode: "task-approval-mode",
} satisfies Record<keyof AppPreferences, string>;

function readStorage(raw: string): Record<string, unknown> {
  let stored: Record<string, unknown>;
  try {
    stored = JSON.parse(raw);
    if (typeof stored !== "object" || stored === null || Array.isArray(stored)) {
      throw new TypeError("Expected an object of preference keys");
    }
  } catch (cause) {
    // 存储损坏属于启动期不可恢复错误，保留解码阶段并带上原始 cause 供定位。
    throw createBareStageError({ stage: "preferences.decode", reason: "Unable to read storage.json" }, { cause });
  }
  return stored;
}

function snapshot(stored: Record<string, unknown>): AppPreferences {
  // 存储中的值可能来自旧版本；未知值统一回退到当前默认项。
  const language = stored[storageKeys.language];
  const appearance = stored[storageKeys.appearance];
  const mode = stored[storageKeys.taskApprovalMode];
  return {
    language: language === "zh-CN" || language === "en-US" ? language : "system",
    appearance: appearance === "light" || appearance === "dark" ? appearance : "system",
    wakeGuideDismissed: stored[storageKeys.wakeGuideDismissed] === "true",
    taskApprovalMode: mode === "local_auto" || mode === "yolo" ? mode : "ask",
  };
}

export class PreferenceStore {
  private stored: Record<string, unknown>;

  constructor(raw: string, private readonly write: (json: string) => void) {
    this.stored = readStorage(raw);
  }

  snapshot(): AppPreferences { return snapshot(this.stored); }

  update(change: PreferenceUpdate): AppPreferences {
    const next = { ...this.stored, [storageKeys[change.key]]: String(change.value) };
    // 先持久化再更新内存快照；写入抛错时内存状态不会领先于磁盘。
    this.write(JSON.stringify(next));
    this.stored = next;
    return snapshot(next);
  }
}
