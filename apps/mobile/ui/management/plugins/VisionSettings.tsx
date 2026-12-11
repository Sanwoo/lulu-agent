import { TEXT } from "../../font";
import { requireNativeViewManager } from "expo-modules-core";
import { useEffect, useRef, useState } from "react";
import { Image, StyleSheet, Text, View, type ViewProps } from "react-native";
import type { VisionPersonTrackerCommand, VisionPersonTrackerState } from "../../../shared/plugin-public/vision";
import { describeHostError } from "../../client";
import { Action, SpacePanels , Toggle } from "../controls";
import type { PluginSettingsProps } from "./types";
import { RADIUS } from "../../radius";

type PreviewState = { sessionId: string; width: number; height: number; displayed: boolean | null; failure: string | null };
export const DeviceCameraPreview = requireNativeViewManager<ViewProps & { sessionId: string; onState?: (event: { nativeEvent: PreviewState }) => void }>(
  "LuluDeviceCameraPreview",
);

export function VisionSettings({ token, translate, plugin, client, run, busy, wide, language }: PluginSettingsProps) {
  const state = plugin.state as unknown as Partial<VisionPersonTrackerState>;
  const opensPreview = useRef(false);
  const [viewState, setViewState] = useState<PreviewState>();
  const [calibrationError, setCalibrationError] = useState("");
  const chinese = language === "zh-CN";
  const languageText = (zh: string, en: string) => chinese ? zh : en;
  const color = token("foreground");
  const muted = token("muted-foreground");
  const calibrationOpen = Boolean(state.calibrationPreviewOpen);
  const sessionId = calibrationOpen ? state.previewSessionId : undefined;
  const displayed = viewState?.sessionId === sessionId ? viewState : undefined;
  const disabled = busy || !plugin.enabled || plugin.lifecycle !== "active";
  const command = (command: VisionPersonTrackerCommand) => run({ type: "command", command });

  useEffect(() => () => {
    if (!opensPreview.current) return;
    void client.setCalibration(false)
      .catch(error => console.error(describeHostError(error)));
  }, [client]);

  const permissionLabel = state.permission === "granted" ? languageText("已授权", "Granted")
    : state.permission === "denied" ? languageText("已拒绝", "Denied")
    : state.permission === "unavailable" ? languageText("不可用", "Unavailable") : languageText("未授权", "Not granted");
  const tracking = state.primaryTarget;
  const thumb = state.lastPortrait;
  return <SpacePanels {...{ token, wide }}>
    <>
      <Text accessibilityRole="header" style={[styles.title, { color }]}>{languageText("前置摄像头校准", "Front camera calibration")}</Text>
      <Text style={{ color: muted }}>{`${permissionLabel} · ${languageText("订阅者", "Subscribers")} ${state.activeSubscribers ?? 0}`}</Text>
      <View style={[styles.preview, { backgroundColor: token("background"), borderColor: token("border") }]}>
        {sessionId ? <DeviceCameraPreview style={StyleSheet.absoluteFill} testID="vision-preview" sessionId={sessionId}
          onState={event => { if (event.nativeEvent.sessionId === sessionId) setViewState(event.nativeEvent); }} /> :
          <Text style={{ color: muted }}>{languageText("校准预览已关闭", "Calibration preview is closed")}</Text>}
        {sessionId ? <View pointerEvents="none" style={styles.crosshair}>
          <View style={[styles.crossHorizontal, { backgroundColor: token("stage-fg") }]} />
          <View style={[styles.crossVertical, { backgroundColor: token("stage-fg") }]} />
        </View> : null}
      </View>
      <View style={styles.actions}>
        {state.permission !== "granted" && state.permission !== "unavailable" ? <Action token={token} label={languageText("请求相机权限", "Request camera permission")}
          disabled={disabled} onPress={() => void command({ type: "request_permission" })} /> : null}
        <Action testID="vision-toggle-calibration" token={token} label={calibrationOpen ? languageText("关闭校准", "Close calibration") : languageText("开启校准", "Open calibration")}
          primary={!calibrationOpen} disabled={disabled || state.permission === "unavailable"} onPress={() => {
            opensPreview.current = true;
            setCalibrationError("");
            void client.setCalibration(!calibrationOpen).catch(error => setCalibrationError(describeHostError(error)));
          }} />
        <Action token={token} label={languageText("抓拍头像", "Capture portrait")} disabled={disabled || state.permission === "unavailable"}
          onPress={() => void command({ type: "capture_portrait" })} />
      </View>
      {calibrationError || displayed?.failure || state.lastError ? <Text selectable style={{ color }}>{translate(calibrationError || displayed?.failure || state.lastError || "")}</Text> : null}
      {displayed?.width ? <Text style={{ color: muted }}>{`${displayed.width} × ${displayed.height}`}</Text> : null}
      {thumb ? <Image source={{ uri: thumb.dataUri }} style={styles.portrait} resizeMode="contain" accessibilityLabel={languageText("临时头像", "Temporary portrait")} /> : null}
    </>
    <>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={[styles.title, { color }]}>{languageText("陪伴跟随", "Companion follow")}</Text>
        <Toggle token={token} testID="vision-companion-follow" accessibilityLabel={languageText("陪伴跟随", "Companion follow")} value={Boolean(state.companionFollowEnabled)}
          disabled={disabled} onValueChange={enabled => void command({ type: "set_companion_follow", enabled })} />
      </View>
      <Text style={{ color: muted }}>{state.trackingStatus ?? "idle"}</Text>
      <Text style={{ color: muted }}>{`${languageText("检测", "Detected")} ${state.faceCount ?? 0} · ${tracking ? `${tracking.offsetX.toFixed(2)} / ${tracking.offsetY.toFixed(2)}` : "—"}`}</Text>
      <Text style={{ color }}>{languageText("EMA 平滑", "EMA smoothing")}</Text>
      <View style={styles.actions}>{[0.25, 0.45, 0.75].map(smoothingAlpha => <Action token={token} key={smoothingAlpha}
        label={`${smoothingAlpha}`} selected={smoothingAlpha === state.smoothingAlpha} disabled={disabled}
        onPress={() => void command({ type: "update_settings", smoothingAlpha })} />)}</View>
      <Text style={{ color }}>{languageText("采样帧率上限", "Maximum sample rate")}</Text>
      <View style={styles.actions}>{[4, 6, 10].map(maxFps => <Action token={token} key={maxFps}
        label={`${maxFps} FPS`} selected={maxFps === state.maxFps} disabled={disabled}
        onPress={() => void command({ type: "update_settings", maxFps })} />)}</View>
    </>
  </SpacePanels>;
}

const styles = StyleSheet.create({
  title: { ...TEXT.sectionTitle }, actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  preview: { borderWidth: 1, borderRadius: RADIUS.surface, height: 162, overflow: "hidden", justifyContent: "center", alignItems: "center" },
  portrait: { height: 82, width: 82, borderRadius: RADIUS.control },
  crosshair: { position: "absolute", alignItems: "center", justifyContent: "center", width: 28, height: 28 },
  crossHorizontal: { position: "absolute", height: 1, width: 28, opacity: 0.75 },
  crossVertical: { position: "absolute", width: 1, height: 28, opacity: 0.75 },
});
