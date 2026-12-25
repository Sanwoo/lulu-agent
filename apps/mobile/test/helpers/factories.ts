import { randomUUID } from "node:crypto";
import type { UserActionRef } from "@lulu/contracts";
import type { PluginManifest } from "../../business/plugins/core/contracts.js";

export function manifestFactory(defaults: Partial<PluginManifest> = {}) {
  return (id: string, overrides: Partial<PluginManifest> = {}): PluginManifest => ({
    id,
    version: "1.0.0",
    minHostApiVersion: 3,
    category: "utilities",
    icon: "wrench",
    name: { "zh-CN": id, "en-US": id },
    summary: { "zh-CN": `${id} summary`, "en-US": `${id} summary` },
    author: { name: "Test" },
    permissions: [],
    ...defaults,
    ...overrides,
  });
}

export const makePluginManifest = manifestFactory();

export function createMemoryVault(initial: Record<string, string> = {}) {
  const slots = new Map<string, string>(Object.entries(initial));
  return {
    slots,
    get: (key: string) => slots.get(key) ?? "",
    set: (key: string, value: string) => {
      slots.set(key, value);
    },
    remove: (key: string) => {
      slots.delete(key);
    },
  };
}

export const createVoiceVault = (initial?: unknown) =>
  createMemoryVault(initial === undefined ? {} : { voice: JSON.stringify(initial) });

export function makeUiAction(
  uiSessionId: string,
  kind: UserActionRef["kind"] = "tap",
): UserActionRef {
  const now = Date.now();
  return {
    event_id: `evt_${randomUUID()}`,
    ui_session_id: uiSessionId,
    kind,
    captured_at: new Date(now).toISOString(),
    expires_at: new Date(now + 60_000).toISOString(),
  };
}
