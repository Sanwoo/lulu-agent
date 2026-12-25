import { Canvas, Path } from "@shopify/react-native-skia";
import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  findNodeHandle, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from "react-native";
import type { EdgeInsets } from "react-native-safe-area-context";
import { LANDSCAPE } from "../orientation";
import type { AppLocale } from "../../shared/i18n/messages";
import type { Labels } from "../../shared/i18n/catalog";
import type { TokenResolver } from "../face/face-drawing";
import type { ForegroundTaskView, ScheduleView, TaskHistoryPage, VoiceView } from "../../shared/protocol";
import { presentFailure, restoreAndroidKeyboardFocus, type BusinessClient, type FailurePresentation } from "../client";
import { MarkdownReply } from "./MarkdownReply";
import { FailureLine } from "../management/controls";
import { voiceIsLive, voiceStatus } from "../voice-status";
import { CONTENT_INSET, INFO_START_X_RATIO } from "../stage/window-layout";
import { createTranslator, formatMessage } from "../../shared/i18n/messages";
import { chatPath, exitPath, gearPath } from "./conversation-paths";
import { liveVoiceControlType, resolveHomeVoiceGuide, shouldWakeGuideOpenVoice, wakeGuideText } from "./home-voice-guide";
import { headerButtonSize, stageActionsGap, styles } from "./conversation-styles";
import { Dock } from "./dock";
import { InfoPanel, formatClock, formatDate } from "./info-panel";
import { LiveVoiceButton, StageButton, WakeWave } from "./stage-controls";
import { TaskInteraction } from "./task-interaction";

interface ConversationProps {
  client: BusinessClient;
  task: ForegroundTaskView;
  voice: VoiceView | null;
  wakeGuideDismissed: boolean;
  scheduledInteractions: ScheduleView["interactions"];
  insets: EdgeInsets;
  width: number;
  motion: boolean;
  token: TokenResolver;
  labels: Labels;
  language: AppLocale;
  translate: (message: string) => string;
  visible: boolean;
  hideDock: boolean;
  /** 任务历史，来自启动快照；`tasks.activity` 变化时由上层换新。 */
  tasks: TaskHistoryPage;
  composeRequest: number;
  resetComposeDraft: boolean;
  onExitStage?: () => void;
  stageControlsWidth?: number;
  modelsConfigured: boolean;
  openSettings: () => void;
  openVoice: () => void;
  configureModel: () => void;
}

export function HomeConversation({ client, task, voice, wakeGuideDismissed, scheduledInteractions, insets, width, motion, token, labels, language, translate,
  visible, hideDock, tasks, composeRequest, resetComposeDraft, onExitStage, stageControlsWidth, modelsConfigured, openSettings, openVoice, configureModel }: ConversationProps) {
  const [compose, setCompose] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [draft, setDraft] = useState("");
  const [responseOpen, setResponseOpen] = useState(false);
  const [failure, setFailure] = useState<FailurePresentation>();
  const [viewportHeight, setViewportHeight] = useState(Infinity);
  const lastTask = tasks.items[0];
  const submitting = useRef(false);
  const replyOpener = useRef<ComponentRef<typeof Pressable>>(null);
  const replyOpenerFocused = useRef(false);
  const returnFocusTag = useRef<number | null>(null);
  const foreground = token("stage-fg");
  const muted = token("stage-muted");
  const border = token("stage-pill-border");
  const compactCompose = compose && (Platform.OS === "android"
    ? viewportHeight - insets.top < 150 : viewportHeight - insets.top - insets.bottom < 210);
  const compactReply = compactCompose && Platform.OS === "ios";
  const pill = { borderColor: border, backgroundColor: token("stage-pill-bg") };
  const taskResponse = task.failure ? translate(task.failure.reason) : task.reply;
  const error = failure?.message ?? "";
  const { live, guideWillRender, voiceReply } = resolveHomeVoiceGuide({
    voice, wakeGuideDismissed, compose, hideDock, error, taskResponse, translate,
  });
  const failureView = failure ?? (!voiceReply && task.failure ? presentFailure(task.failure, translate) : undefined);
  const t = useMemo(() => createTranslator(translate), [translate]);
  const response = error || voiceReply || taskResponse;
  const runningRequest = task.pending ? task.requestId : undefined;
  const runningTask = task.pending ? task.taskId : undefined;
  const otherControlCount = 2 + Number(live) + Number(Boolean(runningRequest));
  const exitWidth = stageControlsWidth === undefined ? undefined : stageControlsWidth - otherControlCount * (headerButtonSize + stageActionsGap);
  const showExitLabel = exitWidth === undefined || exitWidth >= 96;
  const scheduled = scheduledInteractions[0];
  const foregroundInteraction = task.requestId ? task.interaction : undefined;
  const queueCount = scheduledInteractions.length + Number(Boolean(foregroundInteraction));
  const lastComposeRequest = useRef(0);

  // 离开主页（进入管理页）时收起输入态；草稿保留，回来时仍可继续。
  useEffect(() => {
    if (!visible) setCompose(false);
  }, [visible]);

  // 时钟每分钟跳一次，对齐到整分；`Date` 不会自己触发重渲染。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(new Date());
      timer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20);
    };
    timer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20);
    return () => clearTimeout(timer);
  }, []);

  /**
   * 两种形态。
   *
   * - `windowHome`：没有插件接管舞台的普通主页，走「窗 · 光」：右半屏信息区 + 底部通栏输入槽，
   *   右上角不挂任何常驻控件。
   * - 插件接管舞台（`onExitStage` 存在）：宿主安全栏必须继续留在右上角最高栈层
   *   （`DESIGN.md` §5.3），否则插件视图可能挡住退出与语音控制。
   */
  const windowHome = onExitStage === undefined;

  useEffect(() => {
    if (composeRequest <= lastComposeRequest.current) return;
    lastComposeRequest.current = composeRequest;
    setCompose(true);
    if (resetComposeDraft) setDraft("");
    setFailure(undefined);
    returnFocusTag.current = null;
    setResponseOpen(false);
  }, [composeRequest, resetComposeDraft]);

  useEffect(() => {
    if (responseOpen || returnFocusTag.current === null) return;
    const viewTag = returnFocusTag.current;
    returnFocusTag.current = null;
    void restoreAndroidKeyboardFocus(viewTag).catch(error => setFailure(presentFailure(error, translate)));
  }, [responseOpen, translate]);

  function openResponse() {
    returnFocusTag.current = Platform.OS === "android" && replyOpenerFocused.current
      ? findNodeHandle(replyOpener.current) ?? null : null;
    setResponseOpen(true);
  }

  function dismissWakeGuide() {
    if (!wakeGuideDismissed) void client.updatePreference({ key: "wakeGuideDismissed", value: true })
      .catch(error => setFailure(presentFailure(error, translate)));
  }

  async function send(behavior: "steer" | "followUp" = "steer") {
    const prompt = draft.trim();
    if (!prompt || (task.pending && !runningTask) || submitting.current) return;
    submitting.current = true;
    setFailure(undefined);
    try {
      if (runningTask) await client.sendMessage(runningTask, prompt, behavior);
      else await client.send(prompt, language);
      dismissWakeGuide();
      setDraft("");
      setCompose(false);
    } catch (error) {
      setFailure(presentFailure(error, translate));
    }
    // 释放提交锁放在 try 之外：编译器无法降级 finally，而这里没有需要兜底的清理顺序。
    submitting.current = false;
  }

  function controlLiveVoice() {
    const type = liveVoiceControlType(voice);
    if (!type) return;
    setFailure(undefined);
    void client.voice({ type }).catch(error => setFailure(presentFailure(error, translate)));
  }

  function pressWakeGuide() {
    if (!voice) return;
    setFailure(undefined);
    dismissWakeGuide();
    if (shouldWakeGuideOpenVoice(voice)) openVoice();
  }

  const statusText = voice && voiceIsLive(voice.state)
    ? voiceStatus(voice.state, labels)
    : task.pending ? translate(task.status) : labels.windowImHere;
  const statusDetail = voice
    ? voice.state.phase === "standby" || !voiceIsLive(voice.state)
      ? labels.windowJustSayIt
      : `${voice.state.muted ? labels.windowMicrophoneOff : labels.windowMicrophoneOn} · ${labels.windowWaitingForYou}`
    : task.pending ? labels.windowThinking : labels.windowJustSayIt;
  const wakeGuide = voice && guideWillRender
    ? { label: wakeGuideText(voice, translate), onPress: pressWakeGuide }
    : undefined;

  const replyCapsule = response && !hideDock && (!compactCompose || compactReply) ? (
    <Pressable ref={replyOpener} testID="subtitle-capsule" accessibilityRole="button" accessibilityLabel={labels.viewFullReply}
      onFocus={() => { replyOpenerFocused.current = true; }} onBlur={() => { replyOpenerFocused.current = false; }}
      style={[styles.subtitle, compactReply && styles.compactReply, pill, { backgroundColor: token("glass-bg") }]} onPress={openResponse}>
      <View style={styles.wave}>
        {[10, 16, 10].map((height, index) => <View key={index} style={[styles.waveBar, { height, backgroundColor: foreground }]} />)}
      </View>
      <View style={styles.subtitleBody}>
        <Text style={[styles.subtitleText, { color: foreground }]} numberOfLines={compactReply ? 1 : 2}>{response}</Text>
        {!compactReply && (response.length > 48 || response.includes("\n"))
          ? <Text style={{ color: muted, fontSize: 12 }}>{labels.tapToViewFullReply}</Text> : null}
      </View>
    </Pressable>
  ) : null;
  const modelSetup = !modelsConfigured && Boolean(failure || task.failure) && !hideDock && (!compactCompose || compactReply)
    ? <StageButton testID="configure-model" token={token} primary label={translate(formatMessage("configureModel"))} action={configureModel} />
    : null;

  return (
    <>
      {visible ? <KeyboardAvoidingView pointerEvents="box-none" behavior="padding" style={StyleSheet.absoluteFill}>
        <View pointerEvents="box-none" onLayout={event => setViewportHeight(event.nativeEvent.layout.height)}
          style={[styles.layout, windowHome ? styles.windowLayout : styles.stageLayout,
            windowHome
              ? { paddingTop: insets.top + 12 }
              : { paddingTop: insets.top + (compactCompose ? 4 : 10), paddingLeft: insets.left + 16, paddingRight: insets.right + 16,
                  paddingBottom: compactCompose ? 4 : insets.bottom + 10 }]}>

          {/* 插件舞台的宿主安全栏：右上角最高栈层，不改动。 */}
          {!windowHome ? (
            <View pointerEvents="box-none" style={[styles.actions, styles.stageActions]}>
              {onExitStage ? <Pressable testID="exit-plugin-stage" accessibilityRole="button" accessibilityLabel={translate(formatMessage("pluginExitStageLabel"))}
                onPress={onExitStage} style={[showExitLabel ? styles.textButton : styles.button, pill, showExitLabel && { maxWidth: exitWidth }]}>
                {showExitLabel ? <Text numberOfLines={1} style={[styles.exitLabel, { color: foreground }]}>{translate(formatMessage("pluginExitStage"))}</Text>
                  : <Canvas style={styles.icon} pointerEvents="none"><Path path={exitPath} color={foreground} strokeWidth={1.6} style="stroke" strokeCap="round" /></Canvas>}
              </Pressable> : null}
              {voice && live ? <LiveVoiceButton voice={voice} motion={motion} token={token}
                label={voice.state.phase === "speaking" ? labels.interruptPlayback : labels.endLiveVoice}
                action={controlLiveVoice} /> : null}
              {runningRequest ? (
                <Pressable testID="stop-task" accessibilityRole="button" accessibilityLabel={labels.stopTheCurrentTask}
                  onPress={() => void client.stop(runningRequest).catch(error => setFailure(presentFailure(error, translate)))} style={[styles.button, pill]}>
                  <View style={[styles.stop, { backgroundColor: foreground }]} />
                </Pressable>
              ) : null}
              <Pressable testID="compose" accessibilityRole="button" accessibilityLabel={labels.sendAMessageToLulu}
                accessibilityState={{ selected: compose }} onPress={() => setCompose(value => !value)} style={[styles.button, pill]}>
                <Canvas style={styles.icon} pointerEvents="none">
                  <Path path={chatPath} color={compose ? foreground : muted} strokeWidth={1.6}
                    style="stroke" strokeCap="round" strokeJoin="round" />
                </Canvas>
              </Pressable>
              <Pressable testID="connection-settings" accessibilityRole="button" accessibilityLabel={labels.openConnectionsAndSettings}
                onPress={openSettings} style={[styles.button, pill]}>
                <Canvas style={styles.icon} pointerEvents="none">
                  <Path path={gearPath} color={muted} strokeWidth={1.6} style="stroke" strokeCap="round" strokeJoin="round" />
                </Canvas>
              </Pressable>
            </View>
          ) : <View pointerEvents="none" style={styles.spacer} />}

          <View pointerEvents="box-none" style={windowHome ? styles.windowBody : styles.stageDock}>
            {!windowHome ? <View style={styles.modelSetupRow}>{replyCapsule}{modelSetup}</View> : null}
            {!windowHome && wakeGuide ? (
              <Pressable testID="wake-guide" accessibilityRole="button" onPress={wakeGuide.onPress}
                style={({ pressed }) => [styles.wakeGuide, pressed && styles.pressed]}
                accessibilityLabel={wakeGuide.label}>
                {width >= 440 ? <WakeWave color={token("eye-core")} /> : null}
                <View style={[styles.guideLabel, { borderColor: border }]}>
                  <Text style={{ color: muted, fontSize: width >= 440 ? 15 : 14, textAlign: "center" }}>{wakeGuide.label}</Text>
                </View>
                {width >= 440 ? <WakeWave color={token("eye-core")} /> : null}
              </Pressable>
            ) : null}
            {!windowHome && compose ? (
              <View style={[styles.compose, compactCompose && styles.compactCompose, { backgroundColor: token("ask-bar-bg"), borderColor: border }]}>
                <TextInput testID="message-input" style={[styles.input, { color: foreground }]}
                  accessibilityLabel={labels.sendAMessageToLulu} autoFocus autoCorrect={false} autoCapitalize="none" disableFullscreenUI
                  keyboardAppearance="dark"
                  value={draft} onChangeText={setDraft} maxLength={8192} returnKeyType="send" blurOnSubmit={false}
                  onSubmitEditing={() => void send()} placeholder={labels.askLuluEgListFilesOrWrite} placeholderTextColor={muted} />
                {runningTask ? <StageButton testID="follow-up-message" label={labels.followUp}
                  token={token} disabled={!draft.trim()} action={() => void send("followUp")} /> : null}
                <StageButton testID="send-message" label={runningTask ? language === "zh-CN" ? "调整任务" : "Steer" : labels.send}
                  token={token} primary disabled={!draft.trim() || (task.pending && !runningTask)}
                  action={() => void send()} />
              </View>
            ) : null}
            {windowHome ? (
              <View style={styles.windowBody}>
                <View pointerEvents="box-none" style={styles.windowMain}>
                  <View pointerEvents="none" style={styles.eyeSpace} />
                  {!compose ? <View pointerEvents="box-none" style={[
                    styles.infoColumn,
                    {
                      width: Math.max(180, width - Math.round(INFO_START_X_RATIO * width) - insets.right - CONTENT_INSET),
                      marginRight: insets.right + CONTENT_INSET,
                    },
                  ]}>
                    <InfoPanel token={token}
                      clock={formatClock(now)} date={formatDate(now, language)}
                      status={statusText} detail={statusDetail}
                      last={lastTask ? translate(lastTask.prompt) : undefined}
                      labels={labels}
                      wakeGuide={wakeGuide ? {
                        testID: "wake-guide",
                        onPress: wakeGuide.onPress,
                        label: wakeGuide.label,
                        text: wakeGuide.label,
                      } : undefined} />
                  </View> : null}
                </View>
                <View pointerEvents="box-none" style={[styles.windowBottom, { paddingBottom: insets.bottom,
                  paddingLeft: Math.max(0, insets.left - CONTENT_INSET),
                  paddingRight: Math.max(0, insets.right - CONTENT_INSET) }]}>
                  {replyCapsule || modelSetup ? <View style={{ paddingHorizontal: CONTENT_INSET, gap: 8, alignItems: "center" }}>
                    {replyCapsule}{modelSetup}
                  </View> : null}
                  <Dock
                    compose={compose} draft={draft} runningTask={runningTask} pending={task.pending}
                    live={live} speaking={voice?.state.phase === "speaking"} hasVoice={Boolean(voice)} token={token} labels={labels}
                    inset={CONTENT_INSET}
                    onToggleCompose={() => setCompose(value => !value)} onDraft={setDraft}
                    onSend={() => void send()} onFollowUp={() => void send("followUp")} onCloseCompose={() => { Keyboard.dismiss(); setCompose(false); setFailure(undefined); }}
                    onVoice={controlLiveVoice}
                    onStop={() => runningRequest && void client.stop(runningRequest).catch(error => setFailure(presentFailure(error, translate)))}
                    canStop={Boolean(runningRequest)} onSettings={openSettings} />
                </View>
              </View>
            ) : null}
          </View>
        </View>
      </KeyboardAvoidingView> : null}
      {foregroundInteraction && runningRequest ? (
        <TaskInteraction key={`${foregroundInteraction.taskId}/${foregroundInteraction.id}`} task={foregroundInteraction}
          attribution={queueCount > 1 ? translate(formatMessage("foregroundTaskLabel")) : undefined}
          stop={() => client.stop(runningRequest)} {...{ insets, token, labels, translate, client, queueCount }} />
      ) : scheduled ? (
        <TaskInteraction key={`${scheduled.taskId}/${scheduled.interaction.id}`} task={{ ...scheduled.interaction, taskId: scheduled.taskId }}
          attribution={translate(formatMessage("scheduleInteractionAttribution", { title: scheduled.ruleTitle ?? translate(formatMessage("scheduleUntitledRule")) }))}
          stop={() => client.cancelScheduledInteraction(scheduled.taskId, scheduled.interaction.id)} {...{ insets, token, labels, translate, client, queueCount }} />
      ) : responseOpen ? (
        <Modal transparent visible supportedOrientations={LANDSCAPE}
          onRequestClose={() => setResponseOpen(false)}>
          <View style={[styles.overlay, { paddingTop: insets.top + 18, paddingBottom: insets.bottom + 18,
            paddingHorizontal: Math.max(insets.left, insets.right) + 16, backgroundColor: token("backdrop") }]}>
            <View accessibilityViewIsModal style={[styles.panel, { backgroundColor: token("ask-bar-bg"), borderColor: border }]}>
              <Text accessibilityRole="header" style={[styles.title, { color: foreground }]}>{labels.lulusReply}</Text>
              <ScrollView style={styles.panelContent}>
                {!failureView && !voiceReply && task.reply
                  ? <MarkdownReply token={token} reply={task.reply} onError={error => setFailure(presentFailure(error, translate))} />
                  : failureView
                    ? <FailureLine token={token} failure={failureView} testID="reply-error" t={t} />
                    : <Text selectable style={[styles.subtitleText, { color: foreground }]}>{response}</Text>}
              </ScrollView>
              <View style={styles.panelActions}>
                <StageButton label={labels.close} token={token} action={() => setResponseOpen(false)} />
              </View>
            </View>
          </View>
        </Modal>
      ) : null}
    </>
  );
}
