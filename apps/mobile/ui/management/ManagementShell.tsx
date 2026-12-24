import type { AppLocale } from "../../shared/i18n/messages";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ElementRef, type ReactNode } from "react";
import { BackHandler, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { EdgeInsets } from "react-native-safe-area-context";
import type { StartupSnapshot } from "../../shared/protocol";
import { describeHostError, type BusinessClient } from "../client";
import type { SpaceTheme } from "./controls";
import { RAIL_ICON_PATHS, RAIL_ICON_SIZE } from "./rail-icons";
import { Canvas, Path } from "@shopify/react-native-skia";
import { HomeSpace } from "./home/HomeSpace";
import { ModelsSpace } from "./models/ModelsSpace";
import { PluginsSpace } from "./plugins/PluginsSpace";
import { SchedulesSpace } from "./schedules/SchedulesSpace";
import { SettingsSpace } from "./settings/SettingsSpace";
import { TasksSpace } from "./tasks/TasksSpace";
import { VoiceSpace } from "./voice/VoiceSpace";
import { RADIUS } from "../radius";
import { formatMessage } from "../../shared/i18n/messages";

import type { ManagementSpace } from "./spaces";
export type { ManagementSpace } from "./spaces";

/**
 * 页面一旦被访问过就常驻挂载，只靠 `display` 隐藏，避免切走时丢掉滚动位置与表单状态。
 * 已访问的集合用函数式更新去重：重复访问返回同一个对象，不触发额外渲染。
 */
function useVisitedSpaces() {
  const [visited, update] = useState<Partial<Record<ManagementSpace, boolean>>>({});
  const visit = useCallback((target: ManagementSpace) => {
    update(previous => previous[target] ? previous : { ...previous, [target]: true });
  }, []);
  return [visited, visit] as const;
}

// 已访问的空间常驻挂载；memo 让隐藏页面跳过无关快照事件的重渲染。
const MemoModels = memo(ModelsSpace), MemoVoice = memo(VoiceSpace), MemoTasks = memo(TasksSpace);
const MemoSchedules = memo(SchedulesSpace), MemoSettings = memo(SettingsSpace);
const MemoHome = memo(HomeSpace), MemoPlugins = memo(PluginsSpace);

export function ManagementShell({ visible, active, insets, width, client, snapshot, activity, space, selectSpace, onBack, onNewConversation,
  focusSchedule, focusTask, focusPlugin, onTask, onContinue, notice,
  token, labels, translate, language }: SpaceTheme & {
  visible: boolean; active: boolean; insets: EdgeInsets; width: number; client: BusinessClient; snapshot: StartupSnapshot;
  activity: number; onBack: () => void; onNewConversation: () => void;
  space: ManagementSpace; selectSpace: (space: ManagementSpace) => void;
  language: AppLocale;
  focusSchedule?: StartupSnapshot["schedule"]["focus"]; focusTask?: { id: string }; focusPlugin?: { id: string }; onTask: (taskId: string) => void;
  onContinue: () => void; notice: (message: string) => void;
}) {
  const [visited, visit] = useVisitedSpaces();
  const [compactSchedulesKeyboardOpen, setCompactSchedulesKeyboardOpen] = useState(false);
  const [schedulesFormOpen, setSchedulesFormOpen] = useState(false);
  const nestedBackRef = useRef<(() => void) | undefined>(undefined);
  const navigation = useRef<ElementRef<typeof ScrollView>>(null);
  const navigationOffset = useRef({ x: 0, y: 0 });
  const navigationWasVisible = useRef(visible);
  const navigationWasHidden = useRef(false);
  const spaceVisible = (target: ManagementSpace) => visible && space === target;
  // 宽屏索引栏 264pt + 内容栏需要足够宽度：按扣除 68pt 导航轨与 40pt 内容内边距后的
  // 可用内容区判断，低于 600pt 时折叠为单栏钻取，避免窄横屏出现被挤压的双栏。
  const wide = width - insets.left - insets.right - 68 - 40 >= 600;
  const compactAndroid = Platform.OS === "android" && !wide;
  const hideCompactNavigation = compactAndroid && spaceVisible("schedules") && (compactSchedulesKeyboardOpen || schedulesFormOpen);
  useLayoutEffect(() => {
    if (visible && (!navigationWasVisible.current || (navigationWasHidden.current && !hideCompactNavigation))) {
      requestAnimationFrame(() => navigation.current?.scrollTo({ ...navigationOffset.current, animated: false }));
    }
    navigationWasVisible.current = visible;
    navigationWasHidden.current = hideCompactNavigation;
  }, [hideCompactNavigation, visible]);
  useEffect(() => { if (visible) visit(space); }, [space, visible, visit]);
  useEffect(() => {
    if (!compactAndroid || !spaceVisible("schedules")) {
      setCompactSchedulesKeyboardOpen(false);
      return;
    }
    setCompactSchedulesKeyboardOpen(Keyboard.isVisible());
    const shown = Keyboard.addListener("keyboardDidShow", () => setCompactSchedulesKeyboardOpen(true));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setCompactSchedulesKeyboardOpen(false));
    return () => { shown.remove(); hidden.remove(); };
  }, [compactAndroid, visible, space]);

  useEffect(() => {
    if (!visible) return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => { (nestedBackRef.current ?? onBack)(); return true; });
    return () => listener.remove();
  }, [onBack, visible]);

  useEffect(() => {
    if (spaceVisible("models") || !snapshot.modelAuthorization) return;
    void client.cancelModelAuthorization(snapshot.modelAuthorization.requestId).catch(failure => {
      console.error(describeHostError(failure));
    });
  }, [client, visible, space, snapshot.modelAuthorization?.requestId]);

  const scheduleWarning = snapshot.schedule.interactions.length > 0 || snapshot.schedule.rules.some(rule => rule.state === "unconfirmed");
  const scheduleActive = snapshot.schedule.rules.some(rule => rule.state === "running" || (rule.state === "active" && rule.enabled));
  const faceDot = [styles.faceDot, { backgroundColor: token("eye-core") }];
  const openSpace = useCallback((target: ManagementSpace) => {
    if (target === "voice" && !snapshot.voice) return;
    Keyboard.dismiss();
    selectSpace(target);
  }, [selectSpace, snapshot.voice]);
  const rail = (target: ManagementSpace, label: string, testID: string, options?: {
    onPress?: () => void; indicator?: "verified" | "warning"; indicatorLabel?: string;
  }) => (
    <RailAction token={token} label={label} testID={testID} selected={space === target}
      indicator={options?.indicator} indicatorLabel={options?.indicatorLabel}
      onPress={options?.onPress ?? (() => openSpace(target))} />
  );
  return (
    <View style={[StyleSheet.absoluteFill, styles.root, { backgroundColor: token("background"),
      display: visible ? "flex" : "none", flexDirection: wide ? "row" : "column",
      paddingLeft: insets.left, paddingRight: insets.right, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={[styles.rail, wide ? styles.wideRail : styles.narrowRail,
        { borderColor: token("border"), backgroundColor: token("sidebar"), display: hideCompactNavigation ? "none" : "flex" }]}>
        {/* Android 有系统返回手势；iOS 没有，必须保留一个可点的回主页锚点。
            横屏可用高度只有 ~341dp，7 个导航项占 308dp，再加这个 44dp 就会把
            最后一项挤出屏幕，所以只在需要它的平台上渲染。 */}
        {Platform.OS === "ios" ? (
          <Pressable testID="return-face" accessibilityRole="button" accessibilityLabel={labels.backToLulu}
            onPress={() => { Keyboard.dismiss(); onBack(); }}
            style={({ pressed }) => [styles.faceBack, { backgroundColor: token("stage-bg"), borderColor: token("border"),
              opacity: pressed ? 0.75 : 1 }]}>
            <View style={faceDot} />
            <View style={faceDot} />
          </Pressable>
        ) : null}
        <ScrollView ref={navigation} testID="management-navigation" style={styles.tabs} contentContainerStyle={[styles.tabItems, !wide && styles.horizontalTabs]}
          onScroll={event => { if (visible) navigationOffset.current = event.nativeEvent.contentOffset; }} scrollEventThrottle={16}
          horizontal={!wide} keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
        {rail("models", labels.models, "nav-models")}
        {snapshot.voice ? rail("voice", labels.voice, "nav-voice") : null}
        {rail("home", translate(formatMessage("home")), "nav-home", {
          indicator: snapshot.home.connection?.healthy ? "verified" : undefined,
          indicatorLabel: snapshot.home.connection?.healthy ? labels.online : undefined,
        })}
        {rail("tasks", labels.tasks, "nav-tasks", { onPress: () => { visit("tasks"); openSpace("tasks"); } })}
        {rail("schedules", translate(formatMessage("schedules")), "nav-schedules", {
          indicator: scheduleWarning ? "warning" : scheduleActive ? "verified" : undefined,
          indicatorLabel: scheduleWarning ? labels.needsAttention : scheduleActive ? labels.online : undefined,
        })}
        {rail("plugins", translate(formatMessage("plugins")), "nav-plugins")}
        {rail("settings", translate(formatMessage("settings")), "nav-settings")}
        </ScrollView>
      </View>
      <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === "android" ? "padding" : undefined}>
        <View style={styles.content}>
          {spaceVisible("models") || visited.models ? <Page visible={spaceVisible("models")}>
            <MemoModels {...{ token, labels, translate, wide, client, notice, nestedBackRef }} visible={spaceVisible("models")}
              catalog={snapshot.models} authorization={snapshot.modelAuthorization} />
          </Page> : null}
          {snapshot.voice && (spaceVisible("voice") || visited.voice) ? (
            <Page visible={spaceVisible("voice")}>
              <MemoVoice {...{ token, labels, translate, wide, client, nestedBackRef }} voice={snapshot.voice} visible={spaceVisible("voice")} />
            </Page>
          ) : null}
          {spaceVisible("tasks") || visited.tasks ? (
            <Page visible={spaceVisible("tasks")}>
              <MemoTasks {...{ token, labels, translate, language, wide, client, onNewConversation }} visible={spaceVisible("tasks")}
                initial={snapshot.tasks} live={snapshot.foregroundTask} change={activity} nestedBackRef={nestedBackRef} focusTask={focusTask} />
            </Page>
          ) : null}
          {spaceVisible("schedules") || visited.schedules ? <Page visible={spaceVisible("schedules")}>
            <MemoSchedules {...{ token, labels, translate, wide, client, onTask, onContinue, language, nestedBackRef }} visible={spaceVisible("schedules")}
              view={snapshot.schedule} focus={focusSchedule} onFormOpenChange={setSchedulesFormOpen} />
          </Page> : null}
          {spaceVisible("settings") || visited.settings ? <Page visible={spaceVisible("settings")}>
            <MemoSettings {...{ token, labels, translate, client }} preferences={snapshot.preferences} language={language}
              visible={spaceVisible("settings")} schedule={snapshot.schedule} models={snapshot.models} voice={snapshot.voice}
              home={snapshot.home} onOpenSpace={openSpace} />
          </Page> : null}
          {spaceVisible("home") || visited.home ? <Page visible={spaceVisible("home")}>
            <MemoHome {...{ token, labels, translate, wide, client, active, language, nestedBackRef, notice }} visible={spaceVisible("home")} view={snapshot.home} />
          </Page> : null}
          {spaceVisible("plugins") || visited.plugins ? <Page visible={spaceVisible("plugins")}>
            <MemoPlugins {...{ token, labels, translate, wide, client, language, nestedBackRef, focusPlugin }} visible={spaceVisible("plugins")} plugins={snapshot.plugins} pluginOutput={snapshot.pluginOutput} />
          </Page> : null}
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

/**
 * 常驻页面容器：隐藏只改 `display`，不卸载子树，滚动位置与表单状态得以保留。
 */
function Page({ visible, children }: { visible: boolean; children: ReactNode }) {
  return <View style={[styles.page, !visible && styles.hidden]}>{children}</View>;
}

/**
 * 导航轨上的一个入口：上方图标、下方 12pt 短标签。
 *
 * 轨道宽 68pt，在图标下保留可见文字补齐语义；无障碍仍由
 * `accessibilityLabel` 提供完整名称与状态，热区 `60 × 44pt`。
 */
function RailAction({ label, token, onPress, selected, indicator, indicatorLabel, testID }: {
  label: string; token: SpaceTheme["token"]; onPress: () => void; selected: boolean;
  indicator?: "verified" | "warning"; indicatorLabel?: string; testID: string;
}) {
  const paths = RAIL_ICON_PATHS[testID.replace("nav-", "") as keyof typeof RAIL_ICON_PATHS] ?? [];
  const color = selected ? token("foreground") : token("muted-foreground");
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={indicatorLabel ? `${label} · ${indicatorLabel}` : label} accessibilityState={{ selected }}
      testID={testID} onPress={onPress} hitSlop={2}
      style={({ pressed }) => [styles.railAction, selected && { backgroundColor: token("secondary") },
        { opacity: pressed ? 0.72 : 1 }]}>
      <Canvas style={styles.railIcon} pointerEvents="none">
        {paths.map((path, index) => <Path key={index} path={path} color={color} strokeWidth={1.6}
          style="stroke" strokeCap="round" strokeJoin="round" />)}
      </Canvas>
      <Text numberOfLines={1} style={[styles.railLabel, { color }]}>{label}</Text>
      {indicator ? <View pointerEvents="none" testID={`${testID}-${indicator === "warning" ? "warning" : "active"}-dot`}
        style={[styles.actionIndicator, { backgroundColor: token(indicator) }]} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // 369dp 高的机器上，回到主页的按钮 + 7 个导航入口 = 8 × 44 = 352dp，
  // 加上下各 4dp 内边距正好 360dp。轨内不能再留间距，否则最后一项被裁掉。
  // 窄屏横排时高度不受限，把间距补回来。
  rail: { gap: 0, padding: 4 },
  faceBack: { alignSelf: "center", width: 44, height: 44, borderRadius: RADIUS.pill, borderWidth: 1, flexDirection: "row",
    alignItems: "center", justifyContent: "center", gap: 8 },
  faceDot: { width: 8, height: 12, borderRadius: RADIUS.pill },
  wideRail: { flexDirection: "column", width: 68, borderRightWidth: StyleSheet.hairlineWidth },
  narrowRail: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth, padding: 8 },
  tabs: { flex: 1 },
  tabItems: { gap: 0 },
  horizontalTabs: { flexDirection: "row", gap: 4 },
  railAction: { width: 60, height: 44, borderRadius: RADIUS.control, alignSelf: "center",
    alignItems: "center", justifyContent: "center", gap: 1 },
  railIcon: { width: RAIL_ICON_SIZE, height: RAIL_ICON_SIZE },
  // 导航轨 68pt：图标下方用 12pt 短标签补足可见语义，热区仍 ≥ 44×44；英文 Schedules 约 56pt 可完整容纳。
  railLabel: { maxWidth: 60, fontSize: 12, lineHeight: 13, fontWeight: "500", textAlign: "center" },
  actionIndicator: { position: "absolute", top: 5, right: 5, width: 7, height: 7, borderRadius: RADIUS.pill },
  content: { flex: 1, paddingHorizontal: 20, paddingVertical: 12 },
  page: { flex: 1, minWidth: 0 },
  hidden: { display: "none" },
});
