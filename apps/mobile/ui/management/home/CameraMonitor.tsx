import { LANDSCAPE_BOTH } from "../../orientation";
import { requireNativeViewManager } from "expo-modules-core";
import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View, type ViewProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { HomeAppliance } from "@lulu/home-devices";
import type { CameraPtzDirection } from "../../../shared/protocol/home";
import { describeHostError, type BusinessClient } from "../../client";
import { Action, type SpaceTheme } from "../controls";
import { createTranslator } from "../../../shared/i18n/messages";
import { RADIUS } from "../../radius";

type NativeState = { sessionId: string; frames: number; displayed: boolean | null; closed: boolean; error: number; failure: string | null };
const CameraSurface = requireNativeViewManager<ViewProps & { sessionId: string; onState: (event: { nativeEvent: NativeState }) => void }>(
  "LuluXiaomiCameraPreview",
);
const directions = [{ id: "left", key: "cameraPtzLeft" }, { id: "up", key: "cameraPtzUp" },
  { id: "down", key: "cameraPtzDown" }, { id: "right", key: "cameraPtzRight" }] as const;

export function CameraMonitor({ token, translate, appliance, client, active, authorized, restoring, connectionId, onLogin }: SpaceTheme & {
  appliance: HomeAppliance; client: BusinessClient; active: boolean; authorized: boolean; restoring: boolean; connectionId: string | null;
  onLogin: () => void;
}) {
  const stream = appliance.capabilities.visionStream;
  const available = appliance.source === "direct_miot" && stream?.playbackKind === "native";
  const powered = stream?.cameraOn !== false;
  const did = appliance.deviceId;
  const [session, setSession] = useState("");
  const [state, setState] = useState<NativeState>();
  const [error, setError] = useState("");
  const [movement, setMovement] = useState(false);
  const [retry, setRetry] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [hud, setHud] = useState(true);
  const playing = Boolean(state?.displayed) && !state?.closed && !state?.failure && !state?.error;
  const hideAfter = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const owner = useRef(0);
  const insets = useSafeAreaInsets();
  const t = createTranslator(translate);

  useEffect(() => {
    const generation = ++owner.current;
    setSession("");
    setState(undefined);
    setError("");
    setMovement(false);
    if (!active || !authorized || !available || !powered || !connectionId) return;
    void client.openHouseholdCamera(did).then(value => {
      if (owner.current === generation) setSession(value.sessionId);
    }, failure => {
      if (owner.current === generation) setError(describeHostError(failure, translate));
    });
    return () => {
      ++owner.current;
      void client.closeHouseholdCamera().catch(error => {
        if (!String(error).includes("ERR_STALE_CAMERA_PREVIEW") && !String(error).includes("ERR_STALE_CLIENT")) console.error(describeHostError(error));
      });
    };
  }, [active, authorized, available, powered, client, connectionId, did, retry]);

  useEffect(() => {
    if (!active) setFullscreen(false);
  }, [active]);
  useEffect(() => {
    if (!fullscreen || !hud || !playing || movement || error) return;
    hideAfter.current = setTimeout(() => setHud(false), 4000);
    return () => clearTimeout(hideAfter.current);
  }, [fullscreen, hud, playing, movement, error]);
  useEffect(() => { if (fullscreen && (!playing || error)) setHud(true); }, [fullscreen, playing, error]);

  function touchControls() {
    clearTimeout(hideAfter.current);
    setHud(true);
    if (fullscreen && playing && !movement && !error) hideAfter.current = setTimeout(() => setHud(false), 4000);
  }

  function move(direction: CameraPtzDirection) {
    const generation = owner.current;
    setMovement(true);
    setError("");
    touchControls();
    void client.home({ type: "camera.ptz", did, sessionId: session, direction }).catch(failure => {
      if (owner.current === generation) setError(describeHostError(failure, translate));
    }).finally(() => { if (owner.current === generation) setMovement(false); });
  }

  const diagnostic = error || (state?.failure ? translate(state.failure) : state?.error ? `camera.decode (${state.error})` : "");
  const status = !available ? "cameraNoLiveStream" : !powered ? "miot_camera_off" : restoring ? "cameraConnecting"
    : !authorized ? "camera_login_required" : state?.closed ? "camera_session_closed"
    : state?.displayed ? "cameraPlaying" : state?.frames ? "cameraWaiting" : "cameraConnecting";
  const openFullscreen = () => { setHud(true); setFullscreen(true); };
  const closeFullscreen = () => setFullscreen(false);
  const surface = (expanded: boolean) => <View style={[expanded ? styles.full : styles.preview, { backgroundColor: token("stage-bg") }]}>
    {active && session ? <CameraSurface testID="household-camera-surface" sessionId={session} style={StyleSheet.absoluteFill}
      onState={event => { if (event.nativeEvent.sessionId === session) setState(event.nativeEvent); }} /> : null}
    {expanded ? <Pressable accessibilityRole="button" accessibilityLabel={t(hud ? "cameraHideControls" : "cameraShowControls")}
      onPress={() => { if (hud) setHud(false); else touchControls(); }} style={StyleSheet.absoluteFill} /> : null}
    {!expanded || hud ? <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, styles.hud, expanded && {
      top: insets.top + 10, left: insets.left + 12, right: insets.right + 12, bottom: insets.bottom + 10,
    }]}>
      <View style={styles.row}>
        <Text numberOfLines={1} style={[styles.caption, { color: token("stage-fg") }]}>{t(status)}</Text>
        {expanded || (session && !diagnostic && !state?.closed) ? <Action token={token} testID={expanded ? "camera-exit-fullscreen" : "camera-enter-fullscreen"}
          label={t(expanded ? "cameraExitFullscreen" : "cameraEnterFullscreen")} onPress={expanded ? closeFullscreen : openFullscreen} /> : null}
      </View>
      {diagnostic ? <Text selectable accessibilityLiveRegion="polite"
        style={[styles.diagnostic, { color: token("stage-fg"), backgroundColor: token("stage-panel") }]}>{diagnostic}</Text> : null}
      <View style={styles.commands}>
        {available && powered && !restoring && !authorized ? <Action token={token} label={t("camera_login_required")} onPress={onLogin} /> : null}
        {available && powered && authorized && (diagnostic || state?.closed || !state?.displayed) ?
          <Action token={token} label={t("cameraReconnect")} onPress={() => setRetry(value => value + 1)} /> : null}
        {stream?.supportsPtz && state?.frames && !state.closed ? directions.map(({ id, key }) => <Action key={id} token={token}
          label={t(key)} disabled={movement} onPress={() => move(id)} />) : null}
      </View>
    </View> : null}
  </View>;

  return fullscreen ? <Modal visible supportedOrientations={LANDSCAPE_BOTH} onRequestClose={closeFullscreen}
    accessibilityViewIsModal>{surface(true)}</Modal> : surface(false);
}

const styles = StyleSheet.create({
  preview: { minHeight: 205, borderRadius: RADIUS.surface, overflow: "hidden" },
  full: { flex: 1 },
  hud: { padding: 8, gap: 8, justifyContent: "space-between" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  commands: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 },
  caption: { fontWeight: "600", flexShrink: 1 },
  diagnostic: { alignSelf: "flex-start", padding: 8, borderRadius: RADIUS.small },
});
