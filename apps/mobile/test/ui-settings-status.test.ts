import assert from "node:assert/strict";
import { test } from "node:test";
import type { StartupSnapshot } from "../shared/protocol";
import { modelConfigured, setupItems } from "../ui/management/settings/settings-status";

function snapshot(overrides: {
  active?: boolean;
  voice?: "missing" | "no_key" | "no_permission" | "ready";
  home?: "disabled" | "healthy" | "attention";
} = {}): Pick<StartupSnapshot, "models" | "voice" | "home"> {
  const { active = false, voice = "missing", home = "disabled" } = overrides;
  const voiceView = voice === "missing" ? null : {
    configuration: {
      hasKey: voice !== "no_key",
      providerId: "doubao",
      providerLabel: "Doubao",
      voiceId: "",
      endpoint: "",
      defaultEndpoint: "",
      configuredProviders: {},
    },
    state: {
      phase: "idle" as const,
      muted: false,
      microphonePermission: voice === "no_permission" ? "undetermined" as const : "granted" as const,
      microphonePermissionPending: false,
      transcript: "",
      error: "",
    },
  };
  return {
    models: {
      brands: [],
      active: active ? { brandId: "deepseek", providerId: "deepseek", modelId: "deepseek-chat", authType: "api_key" } : null,
      custom: { api: "openai-completions", baseUrl: "", modelId: "" },
    },
    voice: voiceView,
    home: {
      configuration: {
        mode: home === "disabled" ? "disabled" : home === "healthy" ? "direct_miot" : "external_ha",
        haUrl: "", region: "cn", hasToken: false, hasMiotAccount: false,
      },
      connection: {
        mode: home === "disabled" ? "disabled" : home === "healthy" ? "direct_miot" : "external_ha",
        simulation: false, configured: home !== "disabled", healthy: home === "healthy",
        connectionId: null, lastVerifiedAt: null, error: null, entityCount: 0,
      },
      dashboard: null,
      loading: false,
      signingIn: false,
      video: {
        auth: { authorized: false, account: "", cameraCount: 0 },
        login: { step: "credentials", attempt: 0, account: "", region: "", error: null, busy: false,
          canResume: false, captchaImage: "", destination: "", smsCountdown: 0 },
        signingIn: false,
      },
    },
  };
}

test("settings overview derives model, voice and home states from the snapshot", () => {
  assert.deepEqual(setupItems(snapshot()), [
    { id: "models", target: "models", state: "needs_setup" },
    { id: "voice", target: "voice", state: "unavailable" },
    { id: "home", target: "home", state: "optional" },
  ]);
  assert.deepEqual(setupItems(snapshot({ active: true, voice: "ready", home: "healthy" })), [
    { id: "models", target: "models", state: "ready" },
    { id: "voice", target: "voice", state: "ready" },
    { id: "home", target: "home", state: "ready" },
  ]);
  assert.deepEqual(setupItems(snapshot({ voice: "no_key" }))[1], { id: "voice", target: "voice", state: "optional" });
  assert.deepEqual(setupItems(snapshot({ voice: "no_permission" }))[1], { id: "voice", target: "voice", state: "attention" });
  assert.deepEqual(setupItems(snapshot({ home: "attention" }))[2], { id: "home", target: "home", state: "attention" });
});

test("modelConfigured follows the active catalog selection", () => {
  const empty = snapshot();
  const active = snapshot({ active: true });
  assert.equal(modelConfigured(empty.models), false);
  assert.equal(modelConfigured(active.models), true);
});
