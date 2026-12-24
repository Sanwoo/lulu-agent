import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  Linking,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useColorScheme,
  useWindowDimensions,
} from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { en, zh } from "../shared/i18n/catalog";
import { runtimeEn, runtimeZh } from "../shared/i18n/runtime-catalog";
import { createUiTranslator } from "../shared/i18n/translate";
import theme from "./theme.json";
import type { FaceTokenKey } from "./face/face-drawing";

import { describeHostError, readSystemLanguage } from "./client";
import type { PluginFailure } from "../shared/plugin-api";
import type { ClientEvent, StageSlot, StartupSnapshot } from "../shared/protocol";

import { StageBackdrop, StageFace } from "./face/RobotFace";
import { DOCK_HEIGHT } from "./stage/window-layout";
import { HomeConversation } from "./home/HomeConversation";
import { ManagementShell, type ManagementSpace } from "./management/ManagementShell";
import { modelConfigured } from "./management/settings/settings-status";
import { voiceIsLive, voiceStatus } from "./voice-status";
import { getPluginStageAdapter } from "./stage/plugin-stage-adapters";
import { PluginStageShell } from "./stage/PluginStageShell";
import { resolvePluginStageMount } from "./stage/plugin-stage-mount";
import { usePluginStageView } from "./stage/use-plugin-stage-view";
import { useStartupConnection } from "./use-startup-connection";
import type { PluginFaceExpressionId } from "./face/face-recipes";
import { RADIUS } from "./radius";
import { formatMessage } from "../shared/i18n/messages";
import { beginNavigation, finishNavigation, markAppReady } from "./perf-probe";

type AppProps = { acceptanceStageCrashSlot?: StageSlot; [key: string]: unknown };

function reduceMotionEnabled() {
  return AccessibilityInfo.isReduceMotionEnabled();
}

/**
 * 台面线的 y 坐标。
 *
 * 它必须落在底部输入槽**上方**，否则会和输入槽的边框叠成两道线。
 * 计算方式按输入槽的真实占位推导，而不是写死一个比例——横屏安全区在不同
 * 设备上差十几到几十像素，写死之后总有一端对不上。
 */
function dockSurfaceY(height: number, insets: { bottom: number }): number {
  return Math.round(height - insets.bottom - DOCK_HEIGHT);
}

function useFaceMotion() {
  const [reduced, setReduced] = useState(true);
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    let mounted = true;
    void reduceMotionEnabled().then(value => { if (mounted) setReduced(value); });
    const preferences = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    const lifecycle = AppState.addEventListener("change", state => setActive(state === "active"));
    return () => {
      mounted = false;
      preferences.remove();
      lifecycle.remove();
    };
  }, []);
  return { active, motion: active && !reduced };
}

function useSystemLanguage(active: boolean, ready: boolean): string {
  const [language, setLanguage] = useState(readSystemLanguage);
  useEffect(() => {
    if (ready) setLanguage(readSystemLanguage());
  }, [active, ready]);
  return ready ? language : "zh-CN";
}

const lightToken = (key: FaceTokenKey) => theme.cssVars.light[key];
const darkToken = (key: FaceTokenKey) => theme.cssVars.dark[key];
function Home({ acceptanceStageCrashSlot }: { acceptanceStageCrashSlot?: StageSlot }) {
  const [attempt, retry] = useState(0);
  const [manage, setManage] = useState(false);
  const [space, setSpace] = useState<ManagementSpace>("models");
  const [composeRequest, setComposeRequest] = useState(0);
  const [resetComposeDraft, setResetComposeDraft] = useState(false);
  const [focusSchedule, setFocusSchedule] = useState<StartupSnapshot["schedule"]["focus"]>();
  const consumedScheduleEvent = useRef<string | undefined>(undefined);
  const [focusTask, setFocusTask] = useState<{ id: string }>();
  const [focusPlugin, setFocusPlugin] = useState<{ id: string }>();
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reportedStageFailure = useRef<string | undefined>(undefined);
  const showNotice = useCallback((message: string) => {
    if (noticeTimer.current !== undefined) clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = setTimeout(() => setNotice(""), 3200);
  }, []);
  const onCleanup = useCallback(() => {
    if (noticeTimer.current !== undefined) clearTimeout(noticeTimer.current);
  }, []);
  const { state, setState, activity } = useStartupConnection(attempt, showNotice, onCleanup);
  const navigationState = useRef({ manage, space });
  // 导航状态与同步判定用的 ref 必须一起更新，避免事件回调读到过期的导航目标。
  const applyNavigation = useCallback((next: { manage: boolean; space: ManagementSpace }) => {
    navigationState.current = next;
    setManage(next.manage);
    setSpace(next.space);
  }, []);
  const navigate = useCallback((
    kind: string,
    target: { manage: false } | { manage: true; space: ManagementSpace },
    update?: () => void,
  ) => {
    const current = navigationState.current;
    const unchanged = target.manage ? current.manage && current.space === target.space : !current.manage;
    if (!unchanged) {
      beginNavigation(kind, target);
      applyNavigation({
        manage: target.manage,
        space: target.manage ? target.space : current.space,
      });
    }
    update?.();
  }, [applyNavigation]);
  const home = useCallback(() => navigate("back_home", { manage: false }), [navigate]);
  const selectSpace = useCallback((target: ManagementSpace) => navigate("switch_space", { manage: true, space: target }), [navigate]);
  const openTask = useCallback((taskId: string) => navigate("open_task", { manage: true, space: "tasks" },
    () => setFocusTask({ id: taskId })), [navigate]);
  const newConversation = useCallback(() => navigate("back_home", { manage: false }, () => {
    setResetComposeDraft(false);
    setComposeRequest(value => value + 1);
  }), [navigate]);
  const continueConversation = useCallback(() => navigate("back_home", { manage: false }, () => {
    setResetComposeDraft(true);
    setComposeRequest(value => value + 1);
  }), [navigate]);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const scheme = useColorScheme();
  const preferences = state.phase === "ready" ? state.snapshot.preferences : undefined;
  const appearance = preferences?.appearance === "system" || !preferences ? scheme : preferences.appearance;
  const resolveToken = appearance === "dark" ? darkToken : lightToken;
  const { active, motion } = useFaceMotion();
  const systemLanguage = useSystemLanguage(active, state.phase === "ready");
  const language = preferences?.language === "system" || !preferences
    ? systemLanguage : preferences.language;
  const english = /^en(?:-|$)/i.test(language);
  const locale = english ? "en-US" : "zh-CN";
  const labels = english ? en : zh;
  const messages = english ? runtimeEn : runtimeZh;
  const translate = useMemo(() => createUiTranslator(locale), [locale]);

  const client = state.phase === "ready" ? state.client : undefined;
  const voiceSpace = manage ? space === "voice" ? "voice" : "other" : "face";
  const homeVisible = manage && space === "home";
  const scheduleTap = state.phase === "ready" ? state.snapshot.schedule.focus : undefined;
  const scheduleRuleId = scheduleTap?.id;
  const scheduleEvent = scheduleTap?.event;
  const stage = state.phase === "ready" ? state.snapshot.stage : null;
  const plugins = state.phase === "ready" ? state.snapshot.plugins : [];
  const stageMount = resolvePluginStageMount(stage, plugins, getPluginStageAdapter);
  /**
   * 「现在是不是普通主页」只留一个判据。
   *
   * 背景台面线、眼睛落点、底部布局三处各算一遍的话，插件舞台在失败态
   * （snapshot 有 stage、adapter 没挂上）会拼出「主页眼位 + 不画台面线 + 插件
   * 安全栏」的混合画面。三处都从这里派生。
   */
  const homeStage = stageMount.status === "none";
  const readyStage = stageMount.status === "ready" ? stageMount.stage : null;
  const readyStageOwner = readyStage?.pluginId;
  const stageOwner = stageMount.status === "none" ? undefined : stageMount.stage.pluginId;
  const failedStage = stageMount.status === "failed" ? stageMount : undefined;
  const resumeStage = state.phase === "ready" ? state.snapshot.resumableStage : null;
  const face = state.phase === "ready" ? { width, height, insets, resolveToken, state: state.snapshot.face, label: labels.lulusRoundeyeExpression,
    motion, dynamicRecipe: state.snapshot.faceRecipes[state.snapshot.face.expression as PluginFaceExpressionId] } : undefined;
  const { layout: stageLayout, detent, setDetent, stageControlsWidth } = usePluginStageView({
    stage: readyStage, viewport: { width, height }, insets, active, visible: !manage, companionHome: homeStage,
  });
  const exitStage = () => {
    if (client && stageOwner) void client.pluginControl({ type: "exitStage", id: stageOwner })
      .catch(error => showNotice(describeHostError(error)));
  };
  useEffect(() => {
    if (readyStageOwner) applyNavigation({ manage: false, space: navigationState.current.space });
  }, [applyNavigation, readyStageOwner]);
  useEffect(() => {
    if (!client || !failedStage) return;
    const { stage: failed, failure } = failedStage;
    const key = `${failed.pluginId}:${failed.revision}:${failure.code ?? ""}`;
    if (reportedStageFailure.current === key) return;
    reportedStageFailure.current = key;
    void client.pluginControl<PluginFailure | null>({ id: failed.pluginId, type: "stageCrash", revision: failed.revision, slot: "StageAdapter", failure })
      .then(receipt => {
        const reported = receipt ?? failure;
        const details = `[stage=${reported.stage} code=${reported.code}] ${failed.pluginId}.StageAdapter: ${reported.reason}`;
        showNotice(`${translate(formatMessage("pluginStageCrashedReset"))} (${details})`);
      })
      .catch(error => showNotice(describeHostError(error)));
  }, [client, failedStage, showNotice]);
  const readyMarked = useRef(false);
  useEffect(() => {
    if (state.phase === "ready" && !readyMarked.current) {
      readyMarked.current = true;
      markAppReady();
    }
  }, [state.phase]);
  useLayoutEffect(() => {
    if (state.phase === "ready") finishNavigation(manage, space);
  }, [manage, space, state.phase]);
  useEffect(() => {
    let valid = true;
    void client?.setFaceActive(active, motion && !manage).catch(error => {
      // Presence is a runtime capability, not the connection itself. A transient
      // failure must not tear down a ready UI and all of its drafts.
      if (valid) showNotice(describeHostError(error));
    });
    return () => { valid = false; };
  }, [client, active, motion, manage]);
  useLayoutEffect(() => {
    void client?.setVoiceSpace(voiceSpace, locale).catch(error => console.error(describeHostError(error)));
  }, [client, voiceSpace, locale]);
  useLayoutEffect(() => {
    void client?.setHomeSpace(homeVisible, locale).catch(error => console.error(describeHostError(error)));
  }, [client, homeVisible, locale]);
  useEffect(() => {
    if (!scheduleRuleId || !scheduleEvent || !client) return;
    if (consumedScheduleEvent.current !== scheduleEvent) {
      consumedScheduleEvent.current = scheduleEvent;
      setFocusSchedule({ id: scheduleRuleId, event: scheduleEvent });
      applyNavigation({ manage: true, space: "schedules" });
    }
    void client.clearScheduleFocus(scheduleEvent).catch(error => console.error(describeHostError(error)));
  }, [applyNavigation, client, scheduleRuleId, scheduleEvent]);
  useEffect(() => {
    if (!client) return;
    // App 在前台收到系统 deep link，桥接到 QuickJS 内等待中的 OAuth 回调。
    const subscription = Linking.addEventListener("url", event => {
      void client.oauthCallback(event.url).catch(error => console.error(describeHostError(error)));
    });
    return () => subscription.remove();
  }, [client]);

  return (
    <View style={[styles.stage, { backgroundColor: resolveToken("stage-bg") }]}>
      <StatusBar hidden />
      {!manage ? <StageBackdrop width={width} height={height} insets={insets} resolveToken={resolveToken}
        surfaceY={homeStage ? dockSurfaceY(height, insets) : null} /> : null}
      {state.phase === "ready" ? (
        <>
          {!manage && face ? <View style={StyleSheet.absoluteFill} collapsable={false} pointerEvents="box-none">
            <StageFace {...face} geometry={stageLayout.face} />
            {active && stageMount.status === "ready" ? <PluginStageShell adapter={stageMount.adapter} plugin={stageMount.plugin} stage={stageMount.stage}
              layout={stageLayout} {...{ detent, setDetent, insets, motion, language: locale }} token={resolveToken} client={state.client} notice={showNotice}
              acceptanceStageCrashSlot={acceptanceStageCrashSlot}
              onExit={exitStage} onSettings={() => navigate("enter_management", { manage: true, space: "plugins" }, () => {
                setFocusPlugin({ id: stageMount.stage.pluginId });
              })} /> : null}
          </View> : null}
          {!manage && face && stageMount.status !== "ready" ? (
            <>
              {/* 插件已接管但舞台还没挂上时，状态条补位。普通主页的状态在右半屏信息区里。 */}
              {stageOwner !== undefined ? <View pointerEvents="none" style={[styles.status, { top: insets.top + 10, left: insets.left + 24,
                right: insets.right + 180 }]}>
                <View style={[styles.dot, { backgroundColor: resolveToken("eye-core") }]} />
                <Text numberOfLines={1} style={[styles.statusText, { color: resolveToken("stage-muted") }]}>
                  {state.snapshot.voice && voiceIsLive(state.snapshot.voice.state)
                    ? voiceStatus(state.snapshot.voice.state, labels) : translate(state.snapshot.foregroundTask.status)}
                </Text>
              </View> : null}
              {stageMount.status === "none" && resumeStage ? <Pressable accessibilityRole="button" testID="resume-plugin-stage"
                onPress={() => void state.client.pluginControl({ type: "resumeStage", id: resumeStage.pluginId }).catch(error => showNotice(describeHostError(error)))}
                style={[styles.resume, { left: insets.left + 20, bottom: insets.bottom + 55,
                  maxWidth: width - insets.left - insets.right - 40, backgroundColor: resolveToken("stage-tile") }]}>
                <Text numberOfLines={1} style={{ color: resolveToken("stage-fg"), flexShrink: 1 }}>
                  {[resumeStage.title, resumeStage.subtitle].filter((part): part is string => Boolean(part)).map(translate).join(" · ")}
                </Text>
                <Text style={{ color: resolveToken("eye-core"), fontWeight: "600" }}>{translate(resumeStage.badgeText ?? formatMessage("pluginStageResumeCta"))}</Text>
              </Pressable> : null}
            </>
          ) : null}
          <ManagementShell visible={manage} active={active} insets={insets} width={width} client={state.client} snapshot={state.snapshot}
            activity={activity} space={space} selectSpace={selectSpace} onBack={home} onNewConversation={newConversation} language={locale}
            {...{ focusSchedule, focusTask, focusPlugin }} onTask={openTask} onContinue={continueConversation}
            token={resolveToken} labels={labels} translate={translate} notice={showNotice} />
          <HomeConversation client={state.client} task={state.snapshot.foregroundTask} voice={state.snapshot.voice} insets={insets} width={width} motion={motion}
            tasks={state.snapshot.tasks}
            wakeGuideDismissed={state.snapshot.preferences.wakeGuideDismissed}
            scheduledInteractions={state.snapshot.schedule.interactions}
            token={resolveToken} labels={labels} language={locale} translate={translate}
            openVoice={() => navigate("enter_voice", { manage: true, space: "voice" })}
            visible={!manage} hideDock={Boolean(readyStage?.presentation.hostChrome.hideDefaultDock)} composeRequest={composeRequest} resetComposeDraft={resetComposeDraft}
            onExitStage={homeStage ? undefined : exitStage} stageControlsWidth={readyStageOwner ? stageControlsWidth : undefined}
            modelsConfigured={modelConfigured(state.snapshot.models)}
            openSettings={() => navigate("enter_management", { manage: true, space: "settings" })}
            configureModel={() => navigate("enter_management", { manage: true, space: "models" })} />
          {notice ? <View testID="app-notice" pointerEvents="none" style={[styles.notice, { top: insets.top + 10, backgroundColor: resolveToken("glass-bg") }]}>
            <Text accessibilityLiveRegion="polite" style={{ color: resolveToken("stage-fg") }}>{translate(notice)}</Text>
          </View> : null}
        </>
      ) : state.phase === "loading" ? (
        <ActivityIndicator color={resolveToken("eye-core")} accessibilityLabel={messages.runtimeLocalRuntimeIsNotReady} />
      ) : (
        <View style={[styles.failed, { marginLeft: insets.left + 24, marginRight: insets.right + 24 }]}>
          <Text accessibilityRole="header" style={[styles.title, { color: resolveToken("eye-core") }]}>
            {messages.runtimeLocalRuntimeIsNotReady}
          </Text>
          <ScrollView style={styles.errorScroll}>
            <Text selectable style={{ color: resolveToken("eye-core") }}>{state.error}</Text>
          </ScrollView>
          <Pressable accessibilityRole="button" accessibilityLabel={english ? "Retry" : "重试"} style={styles.retry} onPress={() => {
            setState({ phase: "loading" });
            retry(value => value + 1);
          }}>
            <Text style={{ color: resolveToken("eye-core") }}>{english ? "Retry" : "重试"}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

export function App({ acceptanceStageCrashSlot }: AppProps = {}) {
  return <SafeAreaProvider><Home acceptanceStageCrashSlot={acceptanceStageCrashSlot} /></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  stage: { flex: 1, justifyContent: "center" },
  notice: { position: "absolute", alignSelf: "center", borderRadius: RADIUS.surface, paddingHorizontal: 16, paddingVertical: 8 },
  resume: { position: "absolute", minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: RADIUS.surface, paddingHorizontal: 16, paddingVertical: 8 },
  status: { position: "absolute", minHeight: 38, flexDirection: "row", alignItems: "center", gap: 8, opacity: 0.85 },
  statusText: { flexShrink: 1, fontSize: 12, fontWeight: "500", letterSpacing: 0 },
  dot: { width: 5, height: 5, borderRadius: RADIUS.pill },
  failed: { alignSelf: "center", maxWidth: 560, gap: 12, padding: 12 },
  title: { fontSize: 19, fontWeight: "600" },
  errorScroll: { maxHeight: 172 },
  retry: { minHeight: 48, alignSelf: "flex-start", justifyContent: "center", paddingHorizontal: 16 },
});
