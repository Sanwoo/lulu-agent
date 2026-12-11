import type { AppLocale } from "../../shared/i18n/messages";
import { Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, BackHandler, PanResponder, Pressable, StyleSheet, View } from "react-native";
import type { EdgeInsets } from "react-native-safe-area-context";
import { extractPluginFailure } from "../../shared/plugin-failure";
import type { PluginFailure, PluginSnapshot, PluginStageSurfaces, StageDrawerDetent } from "../../shared/plugin-api";
import type { PluginStage, StageSlot } from "../../shared/protocol";
import { describeHostError, type BusinessClient } from "../client";
import type { TokenResolver } from "../face/face-drawing";
import { pluginsEn, pluginsZh } from "../../shared/i18n/plugins-catalog";
import { Action } from "../management/controls";
import { DRAWER } from "../motion";
import { nextCycledDrawerDetent, resolveSnapDrawerDetent, type StageLayoutMetrics } from "./posture-geometry";
import { assertDeclaredStageSlots, type PluginStageAdapter, type PluginStageAdapterContext } from "./plugin-stage-adapter";
import { RADIUS } from "../radius";

const drawerDetents: StageDrawerDetent[] = ["closed", "peek", "medium", "large"];
const stageBackConfirmMs = 3200;

export function PluginStageShell({ adapter, plugin, stage, client, layout, detent, setDetent, insets, motion, token, language,
  notice, onExit, onSettings, acceptanceStageCrashSlot }: {
  adapter: PluginStageAdapter;
  plugin: PluginSnapshot;
  stage: PluginStage;
  client: BusinessClient;
  layout: StageLayoutMetrics;
  detent: StageDrawerDetent;
  setDetent: (detent: StageDrawerDetent) => void;
  insets: EdgeInsets;
  motion: boolean;
  token: TokenResolver;
  language: AppLocale;
  notice: (message: string) => void;
  onExit: () => void;
  onSettings: () => void;
  acceptanceStageCrashSlot?: StageSlot;
}) {
  // PanResponder 在 render 期创建，配置闭包会读取 releasedDrag ref；编译器据此拒绝整个
  // 组件。保留手动缓存，避免把手势路径改成 effect + state 后多一次渲染。
  "use no memo";
  const labels = language === "zh-CN" ? pluginsZh : pluginsEn;
  const { surfaces, hostChrome } = stage.presentation;
  const drawerSurface = surfaces.drawer;
  const allowDrawerCollapse = drawerSurface?.allowUserSwipeCollapse ?? false;
  const adapterContext: PluginStageAdapterContext = {
    plugin, stage, detent, setDetent, token, language, client, onSettings,
  };
  const [drawerMotion] = useState(() => {
    const offset = new Animated.Value(0);
    const pan = new Animated.Value(0);
    return { offset, pan, translateY: Animated.add(offset, pan) };
  });
  const previousDrawerHeight = useRef(layout.drawer.visibleHeight);
  const releasedDrag = useRef<{ offset: number; velocity: number } | undefined>(undefined);
  const lastBackAt = useRef(0);
  const settleDrawer = useCallback((offset: number, velocity = 0) => {
    drawerMotion.pan.setValue(0);
    drawerMotion.offset.setValue(motion ? offset : 0);
    if (motion && Math.abs(offset) > 0.5) Animated.spring(drawerMotion.offset, {
      toValue: 0, stiffness: DRAWER.stiffness, damping: DRAWER.damping, mass: DRAWER.mass, velocity, useNativeDriver: true,
    }).start();
  }, [drawerMotion, motion]);
  const drawerHeight = layout.drawer.visibleHeight;
  useLayoutEffect(() => {
    const previous = previousDrawerHeight.current;
    previousDrawerHeight.current = drawerHeight;
    const drag = releasedDrag.current;
    releasedDrag.current = undefined;
    settleDrawer(drawerHeight ? drawerHeight - previous + (drag?.offset ?? 0) : 0, drag?.velocity);
    return () => drawerMotion.offset.stopAnimation();
  }, [detent, drawerHeight, drawerMotion, settleDrawer, stage.revision]);

  useEffect(() => {
    lastBackAt.current = 0;
  }, [stage.revision]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (drawerSurface && drawerDetents.indexOf(detent) > drawerDetents.indexOf(drawerSurface.initialDetent)) {
        lastBackAt.current = 0;
        setDetent(drawerSurface.initialDetent);
        return true;
      }
      const now = Date.now();
      if (!hostChrome.confirmSystemBackExit || (lastBackAt.current > 0 && now - lastBackAt.current <= stageBackConfirmMs)) {
        lastBackAt.current = 0;
        onExit();
      } else {
        lastBackAt.current = now;
        notice(labels.pluginStageBackConfirm);
      }
      return true;
    });
    return () => subscription.remove();
  }, [detent, drawerSurface, hostChrome.confirmSystemBackExit, labels.pluginStageBackConfirm, notice, onExit, setDetent]);

  const drawerGesture = useMemo(() => drawerSurface ? PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dx, dy }) => Math.abs(dy) > Math.max(8, Math.abs(dx)),
    onPanResponderMove: (_, { dy }) => drawerMotion.pan.setValue(dy),
    onPanResponderRelease: (_, { dy, vy }) => {
      const velocity = vy * 1000;
      const next = resolveSnapDrawerDetent({ startDetent: detent, translationY: dy, velocityY: velocity,
        drawer: layout.drawer, allowUserSwipeCollapse: allowDrawerCollapse });
      if (next === detent) settleDrawer(dy, velocity);
      else {
        releasedDrag.current = { offset: dy, velocity };
        setDetent(next);
      }
    },
    onPanResponderTerminate: (_, { dy, vy }) => settleDrawer(dy, vy * 1000),
  }) : undefined, [allowDrawerCollapse, detent, drawerMotion, drawerSurface, layout.drawer, setDetent, settleDrawer]);

  const reportCrash = useCallback((slot: StageSlot, error: unknown) => {
    const failure = extractPluginFailure(error, `plugin:${plugin.id}:ui.${slot}`, "ERR_PLUGIN_STAGE_CRASH");
    void client.pluginControl<PluginFailure | null>({ id: plugin.id, type: "stageCrash", revision: stage.revision, slot, failure }).then(receipt => {
      const reported = receipt ?? failure;
      const details = `[stage=${reported.stage} code=${reported.code}] ${plugin.id}.${slot}: ${reported.reason}`;
      notice(receipt ? `${labels.pluginStageCrashedReset} (${details})` : details);
    }).catch(reportError => notice(describeHostError(reportError)));
  }, [client, labels.pluginStageCrashedReset, notice, plugin.id, stage.revision]);

  function boundary(slot: StageSlot, children: ReactNode) {
    return <StageBoundary key={slot} resetKey={stage.revision} onCrash={error => reportCrash(slot, error)}>
      {acceptanceStageCrashSlot === slot ? <AcceptanceStageCrash slot={slot} /> : children}
    </StageBoundary>;
  }

  const capsuleStyle = surfaces.capsule?.placement === "top_bar"
    ? { top: insets.top + 10, left: insets.left + 16, right: insets.right + 16, maxWidth: layout.topBarCapsuleMaxWidth ?? undefined }
    : { top: layout.capsule.top, left: layout.capsule.left, right: layout.capsule.right };
  const surface = { backgroundColor: token("stage-tile"), borderColor: token("stage-pill-border") };

  return (
    <View testID={adapter.rootTestID} pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <StageBoundary key={adapter.pluginId} resetKey={stage.revision} onCrash={error => reportCrash("StageAdapter", error)}>
        {acceptanceStageCrashSlot === "StageAdapter" ? <AcceptanceStageCrash slot="StageAdapter" /> : (
          <PluginStageContent adapter={adapter} context={adapterContext} surfaces={surfaces}>
            {slots => <>
              {surfaces.capsule ? (
                <View testID="plugin-slot-stage-capsule" pointerEvents="box-none" style={[styles.top, capsuleStyle]}>
                  {boundary("StageCapsule", slots.capsule)}
                </View>
              ) : null}
              {surfaces.companion && layout.leftCompanion && !layout.canvasOccludedByDrawer ? (
                <View testID="plugin-slot-stage-companion" pointerEvents="none" style={[styles.companionSlot, layout.leftCompanion]}>
                  {boundary("StageCompanion", slots.companion)}
                </View>
              ) : null}
              {surfaces.canvas && !layout.canvasOccludedByDrawer ? (
                <View testID="plugin-slot-stage-canvas" pointerEvents="box-none" style={[styles.canvasSlot, layout.canvas]}>
                  {boundary("StageCanvas", slots.canvas)}
                </View>
              ) : null}
              {drawerSurface && detent !== "closed" ? (
                <Animated.View testID="plugin-slot-stage-drawer" style={[styles.drawer, surface, {
                  left: insets.left + 9, right: insets.right + 9, height: drawerHeight, paddingBottom: insets.bottom + 6,
                  transform: [{ translateY: drawerMotion.translateY }],
                }]}>
                  <View pointerEvents="none" style={[styles.drawerExtension, surface, { top: drawerHeight - 2, height: layout.drawer.maxHeight + 96 }]} />
                  <View {...(drawerGesture?.panHandlers ?? {})} style={styles.handleRow}>
                    <Pressable accessibilityRole="button" accessibilityLabel={labels.pluginStageDrawerHandle}
                      accessibilityValue={{ min: 1, max: 3, now: Math.max(1, drawerDetents.indexOf(detent)) }} testID="stage-drawer-grabber"
                      onPress={() => setDetent(nextCycledDrawerDetent(detent, allowDrawerCollapse))} style={styles.handle}>
                      <View style={{ height: 3, width: 35, borderRadius: RADIUS.pill, backgroundColor: token("stage-muted") }} />
                    </Pressable>
                    {allowDrawerCollapse ? <Pressable accessibilityRole="button" accessibilityLabel={labels.pluginStageDrawerCollapse}
                      testID="stage-drawer-collapse" onPress={() => setDetent("closed")} style={styles.collapse}>
                      <View style={[styles.collapseMark, { borderColor: token("stage-muted") }]} />
                    </Pressable> : null}
                  </View>
                  <View style={styles.drawerBody}>{boundary("StageDrawer", slots.drawer)}</View>
                </Animated.View>
              ) : null}
              {drawerSurface && detent === "closed" ? (
                <View style={[styles.reopen, { bottom: insets.bottom + 9, right: insets.right + 9 }]}>
                  <Action token={token} testID="stage-drawer-reopen" label={labels.pluginStageDrawerExpand} onPress={() => setDetent(drawerSurface.initialDetent)} />
                </View>
              ) : null}
            </>}
          </PluginStageContent>
        )}
      </StageBoundary>
    </View>
  );
}

function PluginStageContent({ adapter, context, surfaces, children }: {
  adapter: PluginStageAdapter;
  context: PluginStageAdapterContext;
  surfaces: PluginStageSurfaces;
  children: (slots: ReturnType<PluginStageAdapter["useSlots"]>) => ReactNode;
}) {
  // 插件适配器把 useSlots 作为接口的一部分传入，换插件时函数身份会变；编译器无法据此
  // 判断 Hook 身份稳定，这里与 PluginStageShell 共用同一条手动缓存例外。
  "use no memo";
  const slots = adapter.useSlots(context);
  assertDeclaredStageSlots(surfaces, slots);
  return <>{children(slots)}</>;
}

class StageBoundary extends Component<{
  onCrash: (error: Error) => void;
  resetKey: number;
  children: ReactNode;
}, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.onCrash(error); }
  componentDidUpdate(previous: Readonly<{ resetKey: number }>) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }
  render() { return this.state.failed ? null : this.props.children; }
}

function AcceptanceStageCrash({ slot }: { slot: StageSlot }): never {
  throw new Error(`acceptance.plugin-slot.${slot}: injected render failure at ${slot}`);
}

const styles = StyleSheet.create({
  canvasSlot: { position: "absolute", zIndex: 10 },
  companionSlot: { position: "absolute", zIndex: 16 },
  top: { position: "absolute", flexDirection: "row", alignItems: "center", gap: 8, zIndex: 40 },
  drawer: { position: "absolute", bottom: 0, zIndex: 25, borderWidth: 1, borderTopLeftRadius: RADIUS.surface, borderTopRightRadius: RADIUS.surface, paddingHorizontal: 12 },
  drawerExtension: { position: "absolute", left: -1, right: -1, borderLeftWidth: 1, borderRightWidth: 1 },
  drawerBody: { flex: 1, minHeight: 0 },
  handleRow: { flexDirection: "row", alignItems: "center" },
  handle: { flex: 1, height: 30, alignItems: "center", justifyContent: "center" },
  collapse: { position: "absolute", right: 0, width: 44, height: 32, alignItems: "center", justifyContent: "center" },
  collapseMark: { width: 7, height: 7, borderBottomWidth: 1.5, borderRightWidth: 1.5, transform: [{ rotate: "45deg" }] },
  reopen: { position: "absolute", zIndex: 25 },
});
