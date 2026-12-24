import { requireNativeViewManager } from "expo-modules-core";
import { useEffect, useRef, useState } from "react";
import { Image, StyleSheet, Text, View, type ViewProps } from "react-native";
import type { VisionPersonTrackerCommand, VisionPersonTrackerState } from "../../../shared/plugin-public/vision";
import { presentFailure, type FailurePresentation } from "../../client";
import { Action, FeedbackLine, Section, Toggle } from "../controls";
import type { PluginSettingsProps } from "./types";
import { RADIUS } from "../../radius";
import { createTranslator, type MessageKey } from "../../../shared/i18n/messages";

type PreviewState = { sessionId: string; width: number; height: number; displayed: boolean | null; failure: string | null };
export const DeviceCameraPreview = requireNativeViewManager<ViewProps & { sessionId: string; onState?: (event: { nativeEvent: PreviewState }) => void }>(
  "LuluDeviceCameraPreview",
);

const sensitivityOptions: ReadonlyArray<{ value: number; key: MessageKey }> = [
  { value: 0.25, key: "visionSensitivityStable" },
  { value: 0.45, key: "visionSensitivityBalanced" },
  { value: 0.75, key: "visionSensitivityResponsive" },
];
const performanceOptions: ReadonlyArray<{ value: number; key: MessageKey }> = [
  { value: 4, key: "visionPerformanceEco" },
  { value: 6, key: "visionPerformanceBalanced" },
  { value: 10, key: "visionPerformanceSmooth" },
];

export function VisionSettings({ token, translate, plugin, client, run, busy, advanced }: PluginSettingsProps) {
  const state = plugin.state as unknown as Partial<VisionPersonTrackerState>;
  const opensPreview = useRef(false);
  const [viewState, setViewState] = useState<PreviewState>();
  const [failure, setFailure] = useState<FailurePresentation>();
  const t = createTranslator(translate);
  const color = token("foreground");
  const muted = token("muted-foreground");
  const failureLabels = { show: t("showDiagnostics"), hide: t("hideDiagnostics") };
  const calibrationOpen = Boolean(state.calibrationPreviewOpen);
  const sessionId = calibrationOpen ? state.previewSessionId : undefined;
  const displayed = viewState?.sessionId === sessionId ? viewState : undefined;
  const disabled = busy || !plugin.enabled || plugin.lifecycle !== "active";
  const command = (command: VisionPersonTrackerCommand) => run({ type: "command", command });

  useEffect(() => () => {
    if (!opensPreview.current) return;
    void client.setCalibration(false)
      .catch(error => console.error(presentFailure(error).diagnostic));
  }, [client]);

  const permissionLabel = state.permission === "granted" ? t("visionPermissionGranted")
    : state.permission === "denied" ? t("visionPermissionDenied")
    : state.permission === "unavailable" ? t("visionPermissionUnavailable") : t("visionPermissionNotGranted");
  const tracking = state.primaryTarget;
  const thumb = state.lastPortrait;
  const rawProblem = displayed?.failure || state.lastError || "";
  const problem = failure
    ? <FeedbackLine token={token} tone="error" message={failure.message} diagnostic={failure.diagnostic}
      testID="vision-error" labels={failureLabels} />
    : rawProblem
      ? <FeedbackLine token={token} tone="error" message={translate(rawProblem)}
        diagnostic={rawProblem.startsWith("@lulu:") ? undefined : rawProblem}
        testID="vision-error" labels={failureLabels} />
      : null;

  return <View style={styles.sections}>
    <Section token={token} title={t("visionFrontCameraCalibration")}>
      <Text style={{ color: muted }}>{`${t("visionPermission")} · ${permissionLabel}${advanced ? ` · ${t("visionSubscribers", { count: state.activeSubscribers ?? 0 })}` : ""}`}</Text>
      <View style={[styles.preview, { backgroundColor: token("background"), borderColor: token("border") }]}>
        {sessionId ? <DeviceCameraPreview style={StyleSheet.absoluteFill} testID="vision-preview" sessionId={sessionId}
          onState={event => { if (event.nativeEvent.sessionId === sessionId) setViewState(event.nativeEvent); }} /> :
          <Text style={{ color: muted }}>{t("visionPreviewClosed")}</Text>}
        {sessionId ? <View pointerEvents="none" style={styles.crosshair}>
          <View style={[styles.crossHorizontal, { backgroundColor: token("stage-fg") }]} />
          <View style={[styles.crossVertical, { backgroundColor: token("stage-fg") }]} />
        </View> : null}
      </View>
      <View style={styles.actions}>
        {state.permission !== "granted" && state.permission !== "unavailable" ? <Action token={token} label={t("visionRequestCameraPermission")}
          disabled={disabled} onPress={() => void command({ type: "request_permission" })} /> : null}
        <Action testID="vision-toggle-calibration" token={token} label={calibrationOpen ? t("visionCloseCalibration") : t("visionOpenCalibration")}
          primary={!calibrationOpen} disabled={disabled || state.permission === "unavailable"} onPress={() => {
            opensPreview.current = true;
            setFailure(undefined);
            void client.setCalibration(!calibrationOpen).catch(error => setFailure(presentFailure(error, translate)));
          }} />
        <Action token={token} label={t("visionCapturePortrait")} disabled={disabled || state.permission === "unavailable"}
          onPress={() => void command({ type: "capture_portrait" })} />
      </View>
      {problem}
      {displayed?.width ? <Text style={{ color: muted }}>{`${displayed.width} × ${displayed.height}`}</Text> : null}
      {thumb ? <Image source={{ uri: thumb.dataUri }} style={styles.portrait} resizeMode="contain" accessibilityLabel={t("visionTemporaryPortrait")} /> : null}
    </Section>
    <Section token={token} divider title={t("visionCompanionFollow")}
      right={<Toggle token={token} testID="vision-companion-follow" accessibilityLabel={t("visionCompanionFollow")}
        value={Boolean(state.companionFollowEnabled)} disabled={disabled}
        onValueChange={enabled => run({ type: "command", command: { type: "set_companion_follow", enabled } })} />}>
      {advanced ? <>
        <Text style={{ color: muted }}>{t("visionTrackingStatus", { status: state.trackingStatus ?? "idle" })}</Text>
        <Text style={{ color: muted }}>{`${t("visionDetected", { count: state.faceCount ?? 0 })} · ${tracking ? `${tracking.offsetX.toFixed(2)} / ${tracking.offsetY.toFixed(2)}` : "—"}`}</Text>
        <Text style={{ color }}>{t("visionFollowSensitivity")}</Text>
        <View style={styles.actions}>{sensitivityOptions.map(option => <Action token={token} key={option.value}
          label={t(option.key)} selected={option.value === state.smoothingAlpha} disabled={disabled}
          onPress={() => void command({ type: "update_settings", smoothingAlpha: option.value })} />)}</View>
        <Text style={{ color }}>{t("visionPerformance")}</Text>
        <View style={styles.actions}>{performanceOptions.map(option => <Action token={token} key={option.value}
          label={t(option.key)} selected={option.value === state.maxFps} disabled={disabled}
          onPress={() => void command({ type: "update_settings", maxFps: option.value })} />)}</View>
        <Text selectable style={{ color: muted }}>{`${t("visionAdvancedSmoothing")} ${state.smoothingAlpha ?? "—"} · ${t("visionAdvancedMaxFps")} ${state.maxFps ?? "—"} FPS`}</Text>
      </> : null}
    </Section>
  </View>;
}

const styles = StyleSheet.create({
  sections: { gap: 12 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  preview: { borderWidth: 1, borderRadius: RADIUS.surface, height: 162, overflow: "hidden", justifyContent: "center", alignItems: "center" },
  portrait: { height: 82, width: 82, borderRadius: RADIUS.control },
  crosshair: { position: "absolute", alignItems: "center", justifyContent: "center", width: 28, height: 28 },
  crossHorizontal: { position: "absolute", height: 1, width: 28, opacity: 0.75 },
  crossVertical: { position: "absolute", width: 1, height: 28, opacity: 0.75 },
});
