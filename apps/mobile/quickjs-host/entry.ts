import type { AppLocale } from "../shared/i18n/messages.js";
import { formatMessage } from "../shared/i18n/messages.js";
import type { NativeCompatHost } from "../../../packages/node-compat/src/host/native-host.js";
import { RobotFaceController } from "@lulu/runtime/face";
import { openRuntime } from "../business/bootstrap.js";
import type { Vault } from "../business/vault.js";
import { projectRuntimeFailure } from "../shared/protocol/failures.js";
import { extraEn, extraZh } from "../shared/i18n/extra-catalog.js";
import type { ClientEvent, StartupSnapshot } from "../shared/protocol/index.js";
import { installFetch } from "./adapters/fetch.js";
import { platformDeviceCamera, platformLanRoom, platformMotion } from "./adapters/plugin-ports.js";
import { PreferenceStore } from "./adapters/preferences.js";
import { createWebSocketConnector, installWebSocket } from "./adapters/websocket.js";
import { platformXiaomiCamera } from "./adapters/xiaomi-camera.js";
import type { NativeHostPorts } from "./native-ports.js";
import { installOAuthCallbackBridge } from "./adapters/oauth-callback.js";
import { createClientHandlers } from "./client/handlers.js";
import { ClientSession } from "./client/session.js";
import { HomeController } from "./controllers/home.js";
import { ModelController } from "./controllers/models.js";
import { createPluginGateway } from "./controllers/plugins.js";
import { openScheduleController } from "./controllers/schedule.js";
import { ForegroundTasks } from "./controllers/tasks.js";
import type { VoiceController } from "./controllers/voice.js";
import { formatStageMessage } from "../shared/stage-error.js";
import previewInput from "../assets/moss-preview-greeting.pcm";

export async function openBusinessRuntime(host: NativeCompatHost, vault: Vault, storedPreferences: string, writePreferences: (json: string) => void, ports: NativeHostPorts) {
  const preferences = new PreferenceStore(storedPreferences, writePreferences);
  installFetch(ports.fetch);
  installWebSocket(ports.websocket);
  const oauthCallback = installOAuthCallbackBridge();
  const runtime = await openRuntime(host, vault, url => publish({ type: "oauth.authorization", url }));
  // The realtime SDK reads Web APIs while evaluating its module. Node compatibility
  // installs those globals before this lazy module is evaluated in QuickJS.
  const { platformAudio, VoiceController } = await import("./controllers/voice.js");
  const motion = platformMotion(ports.motion);
  const camera = platformDeviceCamera(ports.deviceCamera);
  // 原生端口先按后台态挂载，随后由 lifecycle 依据实际前后台状态显式开启。
  runtime.plugins.setDeviceCameraForegroundActive(false);
  runtime.plugins.setDeviceMotionForegroundActive(false);
  runtime.plugins.setLanRoomForegroundActive(false);
  runtime.plugins.setForegroundActive(false);
  runtime.plugins.attachNativeDeviceCamera(camera, { useSampleStream: Boolean(camera?.openSample) });
  runtime.plugins.attachNativeDeviceMotion(motion, { useSampleStream: Boolean(motion?.startSample) });
  runtime.plugins.attachNativeLanRoom(platformLanRoom(ports.lanRoom));
  let session: ClientSession | undefined;
  let faceActive = false;
  let faceMotion = false;
  let appActive = false;
  let blink: ReturnType<typeof setTimeout> | undefined;
  let scheduleExpression: "task_verified" | "task_warning" | null = null;
  let scheduleTimer: ReturnType<typeof setTimeout> | undefined;
  function publish(event: ClientEvent) {
    // 事件发布可能早于客户端 attach；此时丢弃，重连后的 snapshot 会补齐当前状态。
    session?.publish(event);
  }
  const face = new RobotFaceController({
    onStateChange: () => publish({ type: "face", state: face.getState() }),
  });
  let voice: VoiceController | undefined;
  function setFacePresence(thinking: boolean) {
    const phase = voice?.snapshot().state.phase;
    const expression = phase === "speaking" ? "speaking" : phase === "listening" ? "listening"
      : phase === "connecting" ? "curious" : thinking ? "thinking" : null;
    // 语音表情覆盖优先于定时提示，但系统休眠仍由 SYSTEM_CRITICAL 层压过两者。
    const transient = voice?.expression.current() ?? scheduleExpression;
    // 面部系统按优先级合成表情：系统休眠最高，其次是表情/定时提示与语音/思考状态。
    face.setHostPresence({ systemCritical: faceActive ? null : "sleeping", transient: faceActive ? transient : null,
      conversational: faceActive ? expression : null, idle: "neutral" });
  }
  const foregroundTasks = new ForegroundTasks(runtime, event => {
    publish(event);
    if (event.type === "agent.state") setFacePresence(foregroundTasks.hasTextTask());
  });
  const models = new ModelController(runtime, event => {
    publish(event);
    if (event.type === "models.catalog") voice?.refreshCredentials(event.credentialProviderId);
    if (event.type === "models.authorization") voice?.setForeground(appActive && Boolean(session?.isAttached()), signingIn());
  });
  const xiaomiCamera = platformXiaomiCamera(ports.xiaomiCamera);
  const home = new HomeController(runtime, view => publish({ type: "home.state", view }), () => {
    voice?.setForeground(appActive && Boolean(session?.isAttached()), signingIn());
  }, xiaomiCamera, ports.miotLogin);
  let locale: AppLocale = "zh-CN";
  let pluginAuthorizing = false;
  function signingIn() { return Boolean(models.snapshot()?.running || home.snapshot().signingIn || home.snapshot().video.signingIn || pluginAuthorizing); }
  function reportError(stage: string, error: unknown) {
    // 统一输出带 stage/code/reason 的失败 JSON，便于宿主日志直接定位失败阶段。
    console.error(JSON.stringify(projectRuntimeFailure(stage, error, text => runtime.redactSecrets(text))));
  }

  const audio = platformAudio(ports.audio);
  if (audio) voice = new VoiceController({ runtime, audio, vault, foregroundTask: foregroundTasks, preferences: () => preferences.snapshot(), signingIn,
    connect: createWebSocketConnector(ports.websocket),
    previewInput: async () => previewInput,
    report: reportError,
    onExpressionChange: () => setFacePresence(foregroundTasks.hasTextTask()),
    publish: view => {
      setFacePresence(foregroundTasks.hasTextTask());
      publish({ type: "voice.state", view });
    },
    publishLevel: level => publish({ type: "voice.level", level }),
  });
  if (xiaomiCamera) void home.restoreVideoAccount().catch(error => reportError("camera.account.restore", error));
  // 插件授权也会抢占登录态；聚合到 signingIn 后统一暂停语音与前台任务入口。
  const plugins = createPluginGateway(runtime.plugins, face, publish, active => {
    pluginAuthorizing = active;
    voice?.setForeground(appActive && Boolean(session?.isAttached()), signingIn());
  }, reportError);
  const schedules = await openScheduleController(runtime, view => publish({ type: "schedule.state", view }), reportError, ports.schedule);
  const unsubscribeSchedule = runtime.schedule.subscribeActivity(event => {
    if (event.notificationError) reportError("schedule.notification", event.notificationError);
    const messages = locale === "en-US" ? extraEn : extraZh;
    const title = event.rule?.title || event.run?.ruleTitle || messages.scheduleUntitledRule;
    if (event.kind === "rule_created" && event.rule?.origin === "agent_inferred" && appActive) {
      // Agent 推断出的规则只提示，不自动发言；用户仍需在计划页确认细节。
      publish({ type: "notice", message: formatMessage("scheduleAutoFollowUpToast", { title }) });
      return;
    }
    if (event.kind !== "run_settled" || !event.run) return;
    const run = event.run;
    const error = run.error ? formatStageMessage(run.error) : "";
    const raw = runtime.redactSecrets(run.summary?.trim() || error || title);
    const summary = raw.length > 220 ? `${raw.slice(0, 217)}...` : raw;
    const contextNote = `[Scheduled Task: ${title}] ${summary}`;
    const audible = Boolean(run.importance && run.importance !== "silent");
    const quiet = event.isQuietHours || runtime.schedule.isQuietHoursNow();
    const message = formatMessage("scheduleRunNotifyToast", { title, summary });
    if (!audible || !appActive || quiet) {
      // 静默、后台或免打扰时只写上下文，不打断当前语音会话。
      voice?.voice.setContextNote(contextNote, false);
      if (audible && appActive) publish({ type: "notice", message });
      return;
    }
    if (scheduleTimer !== undefined) clearTimeout(scheduleTimer);
    scheduleExpression = run.status === "failed" || run.status === "result_unconfirmed" ? "task_warning" : "task_verified";
    setFacePresence(foregroundTasks.hasTextTask());
    scheduleTimer = setTimeout(() => {
      scheduleTimer = undefined;
      scheduleExpression = null;
      setFacePresence(foregroundTasks.hasTextTask());
    }, 2200);
    publish({ type: "notice", message });
    const values = { title, summary };
    const spokenText = messages.scheduleRunNotifyToast.replace(/{{(title|summary)}}/g, (_, key: keyof typeof values) => values[key]);
    voice?.voice.enqueueNotice({ id: `schedule_${run.id}`, taskId: run.taskId, spokenText,
      contextNote, respectQuietHours: true, delivery: "when_idle", onResult: result => {
        if (!result.completed && result.interruptedReason === "quiet_hours_suppressed" && appActive) publish({ type: "notice", message });
      } });
  });
  const unsubscribeHistory = runtime.agent.history.subscribe(historyChanged => {
    foregroundTasks.refreshInteraction();
    publish({ type: "tasks.activity", historyChanged });
  });
  function snapshot() {
    return {
      face: face.getState(),
      preferences: preferences.snapshot(),
      models: runtime.agent.models.snapshot(),
      modelAuthorization: models.snapshot(),
      tasks: runtime.agent.history.page(),
      foregroundTask: foregroundTasks.snapshot(),
      schedule: schedules.snapshot(),
      home: home.snapshot(),
      voice: voice?.snapshot() ?? null,
      ...plugins.snapshot(),
    } satisfies StartupSnapshot & Record<string, unknown>;
  }

  function setFaceActive(active: boolean, motion: boolean) {
    faceActive = active;
    faceMotion = motion;
    setFacePresence(foregroundTasks.hasTextTask());
    if (active && motion && blink === undefined) {
      scheduleNaturalBlink();
    } else if ((!active || !motion) && blink !== undefined) {
      clearTimeout(blink);
      blink = undefined;
    }
  }

  // 自然眨眼：间隔 3.2–5.2s 随机；Agent 执行期间跳过本次，避免抢占表情控制。
  function scheduleNaturalBlink() {
    blink = setTimeout(() => {
      blink = undefined;
      if (!faceActive || !faceMotion) return;
      if (!runtime.agent.activeForegroundTaskId()) face.triggerBlink();
      scheduleNaturalBlink();
    }, 3_200 + Math.random() * 2_000);
  }

  function applyCalibration(open: boolean) {
    return runtime.plugins.host.sendCommand("vision-person-tracker", { type: "set_calibration_preview", open });
  }

  function onAttach() {
    // UI 重新接入后按当前前后台状态恢复语音与 Home，不假设 App 一定在前台。
    voice?.setForeground(appActive, signingIn());
    home.setForeground(appActive);
  }

  function onDetach(_previousGeneration: string, releaseCalibration: boolean) {
    models.cancel();
    home.setVisible(false, locale);
    // 只有失联客户端持有标定预览时才释放，避免关掉新客户端刚打开的标定。
    if (releaseCalibration) void applyCalibration(false).catch(error => reportError("vision.calibration.release", error));
    voice?.setForeground(false, signingIn());
    if (blink !== undefined) { clearTimeout(blink); blink = undefined; }
  }

  const handlers = createClientHandlers({
    runtime,
    preferences,
    home,
    models,
    plugins,
    schedules,
    foregroundTasks,
    voice: () => voice,
    publish,
    oauthCallback: url => oauthCallback.deliver(url),
    setFaceActive,
    setLocale: value => { locale = value; },
    isAppActive: () => appActive,
    applyCalibration,
    signingIn,
  });

  const clientSession = new ClientSession({
    runtimeUiSessionId: runtime.uiSessionId,
    captureSnapshot: snapshot,
    onAttach,
    onDetach,
    handlers,
  });
  session = clientSession;

  return {
    async lifecycle(phase: "inactive" | "active" | "background") {
      const active = phase === "active";
      appActive = active;
      // 先同步宿主侧可见性，再启动插件和调度，确保任何新任务看到一致的前后台状态。
      setFaceActive(active, faceMotion);
      voice?.setForeground(active && Boolean(session?.isAttached()), signingIn());
      home.setForeground(active && Boolean(session?.isAttached()));
      runtime.plugins.setDeviceCameraForegroundActive(active);
      runtime.plugins.setDeviceMotionForegroundActive(active);
      runtime.plugins.setLanRoomForegroundActive(active);
      runtime.plugins.setForegroundActive(active);
      if (active) plugins.start();
      const work: Promise<unknown>[] = [schedules.setForeground(active)];
      if (!active) {
        // 离开前台时取消当前定时提示，并中止尚未完成的小米登录浏览器流程。
        if (scheduleTimer !== undefined) clearTimeout(scheduleTimer);
        scheduleTimer = undefined;
        scheduleExpression = null;
        runtime.home.cancelMiotLogin();
      }
      const requestId = foregroundTasks.snapshot().requestId;
      if (phase === "background" && !foregroundTasks.survivesBackground()
          && foregroundTasks.snapshot().pending && requestId) {
        // 仅真正进入后台时停止前台 Agent；inactive 可能只是界面暂时失焦。
        work.push(foregroundTasks.stop(requestId).then(result => {
          if (result.confirmed) voice?.cancelledByUi(requestId);
        }));
      }
      await Promise.all(work);
    },
    dispatch: (raw: string) => clientSession.dispatch(raw),
    async close() {
      clientSession.close();
      unsubscribeHistory();
      unsubscribeSchedule();
      if (scheduleTimer !== undefined) { clearTimeout(scheduleTimer); scheduleTimer = undefined; }
      voice?.close();
      schedules.close();
      home.close();
      plugins.close();
      let runtimeFailure: unknown;
      try {
        // 先关闭业务运行时（数据库、语音与后台任务），再释放面部和原生调度资源。
        await runtime.close();
      } catch (error) {
        runtimeFailure = error;
      } finally {
        face.dispose();
        oauthCallback.close();
      }
      try { await schedules.stopNative(); }
      catch (error) {
        // 保留首个运行时关闭失败；原生保活释放失败只记录，不能覆盖更关键的初始化错误。
        if (runtimeFailure === undefined) throw error;
        reportError("schedule.close", error);
      }
      if (runtimeFailure !== undefined) throw runtimeFailure;
    },
  };
}
