import test from "node:test";
import assert from "node:assert/strict";
import { formatMessage } from "../shared/i18n/messages";
import { createUiTranslator } from "../shared/i18n/translate";
import type { VoiceMicrophonePermission, VoiceView } from "../shared/protocol";
import {
  liveVoiceControlType,
  resolveHomeVoiceGuide,
  shouldWakeGuideOpenVoice,
  wakeGuideText,
} from "../ui/home/home-voice-guide";
import {
  canPreviewVoice,
  canRetryVoiceWake,
  isVoicePermissionMessage,
  visibleVoiceRuntimeError,
  voicePermissionNotice,
} from "../ui/management/voice/voice-permission";

const translate = createUiTranslator("en-US");

function voice(overrides: {
  hasKey?: boolean;
  permission?: VoiceMicrophonePermission;
  phase?: VoiceView["state"]["phase"];
  error?: string;
  transcript?: string;
} = {}): VoiceView {
  const { hasKey = true, permission = "granted", phase = "idle", error = "", transcript = "" } = overrides;
  return {
    configuration: {
      hasKey, providerId: "doubao", providerLabel: "Doubao", voiceId: "", endpoint: "", defaultEndpoint: "",
      configuredProviders: { doubao: hasKey, moss: false, openai: false },
    },
    state: { phase, muted: false, microphonePermission: permission, microphonePermissionPending: false, transcript, error },
  };
}

test("home wake guide prioritizes real errors and permission-specific wording", () => {
  assert.equal(wakeGuideText(voice({ hasKey: false }), translate),
    translate(formatMessage("wakeGuideConfigureVoice")));
  const corrupt = formatMessage("runtimeVoiceCredentialsUnavailableConfigureThemAgain");
  assert.equal(wakeGuideText(voice({ hasKey: false, error: corrupt }), translate), translate(corrupt));
  assert.equal(wakeGuideText(voice({ permission: "undetermined" }), translate),
    translate(formatMessage("wakeGuideMicrophonePermission")));
  assert.equal(wakeGuideText(voice({ permission: "denied" }), translate),
    translate(formatMessage("runtimeMicrophonePermissionDenied")));
  assert.equal(wakeGuideText(voice({ permission: "cancelled" }), translate),
    translate(formatMessage("runtimeMicrophoneRequestCancelled")));
  assert.equal(wakeGuideText(voice({ permission: "unavailable" }), translate),
    translate(formatMessage("voiceMicUnavailable")));
  assert.equal(wakeGuideText(voice({ permission: "unknown" }), translate),
    translate(formatMessage("voiceMicPermissionUnknown")));
  assert.equal(wakeGuideText(voice({ permission: "granted" }), translate),
    translate(formatMessage("wakeGuideActive")));
});

test("home voice guide suppresses errors only while the guide actually renders", () => {
  const error = formatMessage("runtimeWakeStageFailed", { stage: "wake.start", detail: "boom" });
  const input = {
    voice: voice({ hasKey: false, error }),
    wakeGuideDismissed: false,
    compose: false,
    hideDock: false,
    error: "",
    taskResponse: "",
    translate,
  };
  const visible = resolveHomeVoiceGuide(input);
  assert.equal(visible.guideWillRender, true);
  assert.equal(visible.voiceReply, "");

  for (const change of [
    { wakeGuideDismissed: true },
    { compose: true },
    { hideDock: true },
    { error: "local failure" },
    { taskResponse: "task reply" },
  ]) {
    const result = resolveHomeVoiceGuide({ ...input, ...change });
    assert.equal(result.guideWillRender, false);
    assert.equal(result.voiceReply, translate(error));
  }

  const healthyError = resolveHomeVoiceGuide({
    ...input,
    voice: voice({ hasKey: true, permission: "granted", error }),
  });
  assert.equal(healthyError.guideWillRender, false);
  assert.equal(healthyError.voiceReply, translate(error));

  const permissionFailure = formatMessage("runtimeWakeStageFailed", {
    stage: "audio.permission", detail: "code=NSMicrophoneUsageDescription: missing usage description",
  });
  for (const permission of ["undetermined", "cancelled"] as const) {
    const blocked = resolveHomeVoiceGuide({
      ...input,
      voice: voice({ hasKey: true, permission, phase: "error", error: permissionFailure }),
    });
    assert.equal(blocked.guideWillRender, false);
    assert.equal(blocked.voiceReply, translate(permissionFailure));
  }

  const waiting = resolveHomeVoiceGuide({
    ...input,
    voice: voice({ hasKey: true, permission: "undetermined", phase: "permission",
      error: formatMessage("runtimeAllowMicrophoneAccess") }),
  });
  assert.equal(waiting.guideWillRender, true);
  assert.equal(waiting.voiceReply, "");

  const denied = resolveHomeVoiceGuide({
    ...input,
    voice: voice({ hasKey: true, permission: "denied", phase: "error",
      error: formatMessage("runtimeMicrophonePermissionDenied") }),
  });
  assert.equal(denied.guideWillRender, true);
  assert.equal(denied.voiceReply, "");

  const permissionStageFailure = resolveHomeVoiceGuide({
    ...input,
    voice: voice({ hasKey: true, permission: "undetermined", phase: "permission",
      error: permissionFailure }),
  });
  assert.equal(permissionStageFailure.guideWillRender, false);
  assert.equal(permissionStageFailure.voiceReply, translate(permissionFailure));

  const live = resolveHomeVoiceGuide({
    ...input,
    voice: voice({ hasKey: true, permission: "granted", phase: "listening", transcript: "hello", error }),
  });
  assert.equal(live.live, true);
  assert.equal(live.guideWillRender, false);
  assert.equal(live.voiceReply, translate(error));
});

test("voice permission notice and actions follow the microphone permission state", () => {
  assert.equal(voicePermissionNotice("granted"), undefined);

  const undetermined = voicePermissionNotice("undetermined");
  assert.deepEqual(undetermined, {
    messageKey: "voiceMicPermissionRequired", showDeniedHint: false,
    showRequestAction: true, requestActionDisabled: false, showSettingsAction: false,
  });
  assert.deepEqual(voicePermissionNotice("undetermined", true), {
    messageKey: "voiceMicPermissionRequired", showDeniedHint: false,
    showRequestAction: true, requestActionDisabled: true, showSettingsAction: false,
  });
  assert.deepEqual(voicePermissionNotice("cancelled"), {
    messageKey: "voiceMicPermissionRequired", showDeniedHint: false,
    showRequestAction: true, requestActionDisabled: false, showSettingsAction: false,
  });
  assert.deepEqual(voicePermissionNotice("denied"), {
    messageKey: "voiceMicPermissionRequired", showDeniedHint: true,
    showRequestAction: false, requestActionDisabled: false, showSettingsAction: true,
  });
  assert.deepEqual(voicePermissionNotice("unavailable"), {
    messageKey: "voiceMicUnavailable", showDeniedHint: false,
    showRequestAction: false, requestActionDisabled: false, showSettingsAction: false,
  });
  assert.deepEqual(voicePermissionNotice("unknown"), {
    messageKey: "voiceMicPermissionUnknown", showDeniedHint: false,
    showRequestAction: false, requestActionDisabled: false, showSettingsAction: true,
  });
});

test("voice runtime permission wire messages are hidden when the permission notice covers them", () => {
  const deniedMessage = formatMessage("runtimeMicrophonePermissionDenied");
  const stageFailure = formatMessage("runtimeWakeStageFailed", {
    stage: "audio.permission", detail: "code=NSMicrophoneUsageDescription: missing usage description",
  });
  assert.equal(isVoicePermissionMessage(deniedMessage), true);
  assert.equal(isVoicePermissionMessage(stageFailure), false);
  assert.equal(visibleVoiceRuntimeError({
    error: deniedMessage, microphonePermission: "denied", microphonePermissionPending: false,
  }), "");
  assert.equal(visibleVoiceRuntimeError({
    error: formatMessage("runtimeAllowMicrophoneAccessThenRetry"),
    microphonePermission: "undetermined", microphonePermissionPending: true,
  }), "");
  assert.equal(visibleVoiceRuntimeError({
    error: stageFailure, microphonePermission: "denied", microphonePermissionPending: false,
  }), stageFailure);
  assert.equal(visibleVoiceRuntimeError({
    error: deniedMessage, microphonePermission: "granted", microphonePermissionPending: false,
  }), deniedMessage);
});

test("retry and preview controls only enable in recoverable states", () => {
  const errorState = voice({ permission: "granted", phase: "error" }).state;
  assert.equal(canRetryVoiceWake(errorState, true), true);
  assert.equal(canRetryVoiceWake(errorState, false), false);
  assert.equal(canRetryVoiceWake({ ...errorState, microphonePermission: "denied" }, true), false);
  assert.equal(canRetryVoiceWake({ ...errorState, wakeNeedsConfiguration: true }, true), false);
  assert.equal(canRetryVoiceWake({ ...errorState, phase: "idle" }, true), false);

  assert.equal(canPreviewVoice(true), true);
  assert.equal(canPreviewVoice(false), false);
});

test("home voice button actions follow live state and wake guide permissions", () => {
  assert.equal(liveVoiceControlType(null), undefined);
  assert.equal(liveVoiceControlType(voice({ phase: "idle" })), undefined);
  assert.equal(liveVoiceControlType(voice({ phase: "speaking" })), "interrupt");
  assert.equal(liveVoiceControlType(voice({ phase: "listening" })), "end");
  assert.equal(liveVoiceControlType(voice({ phase: "connecting" })), "end");

  assert.equal(shouldWakeGuideOpenVoice(voice({ hasKey: false })), true);
  assert.equal(shouldWakeGuideOpenVoice(voice({ hasKey: true, permission: "undetermined" })), true);
  assert.equal(shouldWakeGuideOpenVoice(voice({ hasKey: true, permission: "denied" })), true);
  assert.equal(shouldWakeGuideOpenVoice(voice({ hasKey: true, permission: "granted" })), false);
});
