import type { AppLocale } from "../../shared/i18n/messages.js";
import type { UserActionRef } from "@lulu/contracts";
import type { MobileRuntime } from "../../business/application.js";
import { projectRuntimeFailure } from "../../shared/protocol/failures.js";
import { MiotLoginFlow, type LoginBrowser } from "../../business/home/miot-login.js";
import { HomePowerState } from "../../business/home/power-state.js";
import type { NativeCamera } from "../../business/capabilities/camera.js";
import { VideoAccount } from "../../business/home/video-account.js";
import type { HomeControl, HomeRoomControlResult, HomeView } from "../../shared/protocol/index.js";
import { createBareStageError } from "../../shared/stage-error.js";
import type { HostMiotLoginPort } from "../native-ports.js";

/** 处理函数已完成副作用，需要走统一的面板刷新。 */
const HOME_REFRESH = Symbol("home.command.refresh");

export class HomeController {
  private view: HomeView;
  private language: AppLocale = "zh-CN";
  private visible = false;
  private active = false;
  private refreshId = 0;
  private refreshFlight?: { id: number; done: Promise<boolean> };
  private controlId = 0;
  private readonly login: MiotLoginFlow;
  private readonly videoAccount: VideoAccount;
  private videoSigningIn = false;
  private videoAuthWasReplaced = false;
  private preview?: { did: string; sessionId: string };
  private powerState?: HomePowerState;

  constructor(private readonly runtime: MobileRuntime, private readonly publish: (view: HomeView) => void,
    private readonly onLogin: () => void, camera?: NativeCamera,
    private readonly miotLogin?: HostMiotLoginPort | null) {
    this.videoAccount = new VideoAccount({ native: () => camera, language: () => this.language,
      onChange: () => this.publishVideo(), onAuthorized: () => {
        this.videoSigningIn = false;
        this.videoAuthWasReplaced = false;
      } });
    this.view = { configuration: runtime.home.configuration(), connection: runtime.home.connection(),
      dashboard: runtime.home.cachedDashboard(this.language), loading: false, signingIn: false, video: this.videoSnapshot() };
    this.login = new MiotLoginFlow({ runtime: runtime.home, active: () => this.visible && this.active,
      browser: () => this.loginBrowser(), onRunning: signingIn => {
        this.update({ signingIn });
        this.onLogin();
      },
    });
    if (camera) {
      runtime.home.attachCamera(camera);
    }
  }

  snapshot() { return this.view; }

  setForeground(active: boolean) {
    if (active === this.active) return;
    this.active = active;
    if (!active) {
      // 离开前台时递增代际，让仍在执行的刷新和房间电源操作失效，并停止占用相机。
      ++this.controlId;
      ++this.refreshId;
      this.login.cancel();
      this.cancelVideoSignIn();
      this.preview = undefined;
      this.runtime.home.stopCamera();
      this.update({ loading: false });
    } else if (this.visible) void this.refresh();
  }

  setVisible(visible: boolean, language: AppLocale) {
    this.visible = visible;
    this.language = language;
    if (!visible) {
      // Home 不可见后禁止继续控制设备；已发出的刷新结果也会因代际变化被丢弃。
      ++this.controlId;
      this.login.cancel();
      this.cancelVideoSignIn();
      this.preview = undefined;
      this.runtime.home.stopCamera();
      ++this.refreshId;
      this.update({ loading: false });
      return;
    }
    ++this.refreshId;
    this.replaceDashboard(this.runtime.home.cachedDashboard(language));
    if (this.active) void this.refresh();
  }

  /** 命令处理表：每个分支只关心自己的参数与副作用，刷新与错误投影由 `control` 统一处理。 */
  private readonly commands: {
    [K in HomeControl["type"]]: (
      input: Extract<HomeControl, { type: K }>,
      action: UserActionRef,
      operation: number,
    ) => unknown | Promise<unknown>;
  } = {
    // 设置与连接没有返回值，成功后走统一刷新。
    configure: async (input, action) => {
      await this.runtime.home.configure(input.settings, action);
      return HOME_REFRESH;
    },
    source: async (input, action) => {
      await this.runtime.home.setSourceEnabled(input.source, input.enabled, action);
      return HOME_REFRESH;
    },
    connect: async () => {
      const connection = this.runtime.home.connection();
      if (!connection.healthy || Object.values(connection.sources ?? {}).some(source => source.enabled && source.configured && !source.healthy)) {
        await this.runtime.home.connect();
      }
      return HOME_REFRESH;
    },

    // 米家登录由 MiotLoginFlow 持有运行状态，控制器只负责启动与取消。
    "miot.start": async (input, action) => {
      await this.login.start(input.region, action);
      return HOME_REFRESH;
    },
    "miot.cancel": () => {
      this.login.cancel();
      return HOME_REFRESH;
    },
    "miot.logout": async (input, action) => {
      await this.runtime.home.logoutMiot(action);
      return HOME_REFRESH;
    },

    // 小米视频账号登录：每一步都直接回传最新的 video 快照给 UI。
    "video.start": input => {
      this.videoSigningIn = true;
      this.videoAuthWasReplaced = false;
      this.videoAccount.start(input.region);
      return this.view;
    },
    "video.credentials": async input => {
      if (input.account.trim() && input.password && this.videoAccount.auth.authorized) {
        // 已授权时换账号会替换现有凭据；取消登录后需要恢复旧账号的授权状态。
        this.videoAuthWasReplaced = true;
        this.videoAccount.auth = { authorized: false, account: "", cameraCount: 0 };
      }
      await this.videoAccount.credentials(input);
      return this.view;
    },
    "video.answer": async input => {
      await this.videoAccount.answer(input.answer);
      return this.view;
    },
    "video.refreshCaptcha": async () => {
      await this.videoAccount.refreshCaptcha();
      return this.view;
    },
    "video.resend": async () => {
      await this.videoAccount.resend();
      return this.view;
    },
    "video.resume": async () => {
      await this.videoAccount.resume();
      return this.view;
    },
    "video.cancel": () => {
      this.cancelVideoSignIn();
      return this.view;
    },
    "video.logout": async () => {
      await this.runtime.home.stopCamera();
      await this.videoAccount.disconnect();
      return this.view;
    },

    // 相机预览持有 session；打开前的预览状态必须清空，避免旧会话被当成当前流。
    "camera.open": async input => {
      this.preview = undefined;
      const opened = await this.runtime.home.startCamera(input.did);
      this.preview = { did: input.did, sessionId: opened.sessionId };
      return opened;
    },
    "camera.close": async () => {
      this.preview = undefined;
      await this.runtime.home.stopCamera();
      return null;
    },
    "camera.ptz": async (input, action) => {
      if (this.preview?.did !== input.did || this.preview.sessionId !== input.sessionId) {
        throw createBareStageError({
          stage: "camera.ptz.intent",
          code: "ERR_STALE_CAMERA_PREVIEW",
          reason: "The camera preview changed",
        });
      }
      await this.runtime.home.panTiltCamera(input.did, input.direction, action);
      return null;
    },

    // 布局与房间电源：电源按实体串行执行，Home 失效时立即停止剩余设备。
    layout: input => {
      this.runtime.home.setApplianceLayout(input.id, input.patch);
      return HOME_REFRESH;
    },
    "layout.move": async (input, action) => {
      await this.runtime.home.moveApplianceInRoom(input.id, input.offset, action);
      return HOME_REFRESH;
    },
    "layout.swap": async (input, action) => {
      await this.runtime.home.swapAppliancesInRoom(input.roomId, input.sourceId, input.targetId, this.language, action);
      return HOME_REFRESH;
    },
    "room.power": async (input, action, operation) => {
      const home = this.runtime.home;
      const room = this.view.dashboard?.rooms.find(room => room.id === input.roomId);
      const ids = room?.roomPowerEntities[input.on ? "turnOnIds" : "turnOffIds"] ?? [];
      const results: HomeRoomControlResult["results"] = [];
      for (const [index, entity_id] of ids.entries()) {
        // 每个实体使用独立动作 id；串行执行期间若 Home 失效则停止后续设备。
        if (operation !== this.controlId || !this.visible || !this.active) break;
        try {
          const result = await home.controlAppliance({ entity_id, domain: entity_id.split(".")[0]!, service: input.on ? "turn_on" : "turn_off" },
            { ...action, event_id: `${action.event_id}.${index}` });
          results.push({ entity_id, receipt: result.receipt });
        } catch (error) { results.push({ entity_id, failure: projectRuntimeFailure("home.room.power", error, text => this.runtime.redactSecrets(text)) }); }
      }
      ++this.refreshId;
      void this.refresh();
      return { results };
    },
    device: async (input, action) => {
      const home = this.runtime.home;
      if (input.command.service === "turn_off" && this.preview) {
        // 关闭正在预览的摄像头电源时同步结束预览，避免黑屏会话继续占用资源。
        const { did } = this.preview;
        const preview = this.view.dashboard?.allAppliances.find(appliance =>
          appliance.deviceId === did && appliance.icon === "camera");
        if (preview?.capabilities.power?.entityId === input.command.entity_id) {
          this.preview = undefined;
          void home.stopCamera();
        }
      }
      const execute = () => home.controlAppliance(input.command, action);
      const refresh = () => { ++this.refreshId; return this.refresh(); };
      if (this.powerState) return await this.powerState.control(input.command, execute, refresh);
      const result = await execute();
      void refresh();
      return result;
    },
  };

  async control(input: HomeControl, action: UserActionRef) {
    // 取消类命令允许在离开 Home 后执行，用于清理已经开始的登录或预览。
    if (input.type !== "miot.cancel" && input.type !== "video.cancel" && input.type !== "camera.close" && (!this.active || !this.visible)) {
      throw createBareStageError({
        stage: "home.command",
        code: "ERR_HOME_INACTIVE",
        reason: "The Home space is no longer active",
      });
    }
    if ("attempt" in input && (!this.videoSigningIn || input.attempt !== this.videoAccount.login.attempt)) {
      // 验证码等输入可能晚于新一轮登录到达；attempt 不匹配时直接丢弃。
      throw createBareStageError({
        stage: "camera.account.attempt",
        code: "ERR_STALE_VIDEO_SIGN_IN",
        reason: "The Xiaomi video sign-in attempt is no longer active",
      });
    }
    const home = this.runtime.home;
    const cameraAction = input.type === "camera.open" || input.type === "camera.close" || input.type === "camera.ptz";
    const operation = cameraAction ? this.controlId : ++this.controlId;
    try {
      // 按判别字段取处理函数；映射类型保证每种命令都有实现。
      const handler = this.commands[input.type] as (
        input: HomeControl,
        action: UserActionRef,
        operation: number,
      ) => unknown | Promise<unknown>;
      const outcome = await handler(input, action, operation);
      if (outcome !== HOME_REFRESH) return outcome;
      if (operation === this.controlId) {
        ++this.refreshId;
        this.replaceDashboard(home.cachedDashboard(this.language));
        this.update({ failure: undefined });
        void this.refresh();
      }
      return this.view;
    } catch (failure) {
      const details = projectRuntimeFailure("home.command", failure, text => this.runtime.redactSecrets(text));
      if (!cameraAction && operation === this.controlId) this.update({ failure: details });
      throw createBareStageError({
        stage: details.stage,
        ...(details.code === null ? {} : { code: details.code }),
        reason: details.reason,
      }, { cause: details.cause });
    }
  }

  async refresh(): Promise<boolean> {
    if (!this.visible || !this.active || this.view.signingIn) return false;
    if (this.refreshFlight) {
      const { id, done } = this.refreshFlight;
      const refreshed = await done;
      // 等待期间可能又发生了控制或可见性变化；代际已前进时再发起一轮刷新。
      return id === this.refreshId ? refreshed : this.refresh();
    }
    const id = this.refreshId;
    const done = this.readDashboard(id).finally(() => { this.refreshFlight = undefined; });
    this.refreshFlight = { id, done };
    return await done;
  }

  private async readDashboard(operation: number) {
    this.update({ loading: true });
    try {
      const dashboard = await this.runtime.home.dashboard(this.language);
      // 只接受与当前代际匹配的结果，防止晚到的旧语言或旧房间快照覆盖新视图。
      if (operation !== this.refreshId) return false;
      this.replaceDashboard(dashboard);
      this.update({ failure: undefined });
      return true;
    } catch (failure) {
      if (operation === this.refreshId) this.update({ failure: projectRuntimeFailure("home.dashboard", failure, text => this.runtime.redactSecrets(text)) });
      return false;
    } finally {
      if (operation === this.refreshId) this.update({ loading: false });
    }
  }

  close() {
    this.active = false;
    this.visible = false;
    ++this.controlId;
    ++this.refreshId;
    this.login.cancel();
    this.videoSigningIn = false;
    this.videoAccount.cancel();
    this.runtime.home.stopCamera();
  }

  restoreVideoAccount() {
    return this.videoAccount.initialize();
  }

  private videoSnapshot() {
    return { auth: { ...this.videoAccount.auth }, login: { ...this.videoAccount.login }, signingIn: this.videoSigningIn };
  }

  private publishVideo() {
    this.update({ video: this.videoSnapshot() });
    this.onLogin();
  }

  private replaceDashboard(dashboard: HomeView["dashboard"]) {
    if (!dashboard) {
      this.powerState = undefined;
      this.update({ dashboard });
      return;
    }
    if (!this.powerState) this.powerState = new HomePowerState(dashboard, dashboard => this.update({ dashboard }), this.language);
    // 复用同一个电源状态对象，但用连接 id 区分重连前后的设备快照。
    this.powerState.replaceDashboard(dashboard, this.runtime.home.connection().connectionId, this.language);
  }

  private cancelVideoSignIn() {
    if (!this.videoSigningIn) return;
    this.videoSigningIn = false;
    this.videoAccount.cancel();
    if (this.videoAuthWasReplaced) {
      // 换账号中途取消时重新加载旧授权，恢复取消前的可用状态。
      this.videoAuthWasReplaced = false;
      void this.videoAccount.initialize();
    }
  }

  private update(patch: Partial<HomeView>) {
    this.view = { ...this.view, ...patch, configuration: this.runtime.home.configuration(), connection: this.runtime.home.connection() };
    this.publish(this.view);
  }

  private loginBrowser(): LoginBrowser {
    const browser = this.miotLogin;
    if (!browser) {
      throw createBareStageError({
        stage: "home.miot.browser",
        code: "ERR_MIOT_BROWSER_UNAVAILABLE",
        reason: "The native Xiaomi sign-in browser is unavailable",
      });
    }
    return {
      open: (authorization, redirect) => { browser.request(JSON.stringify({ type: "open", authorization, redirect, language: this.language })); },
      status: () => browser.request('{"type":"status"}'),
      takeCallback: () => browser.request('{"type":"takeCallback"}'),
      cancel: () => { browser.request('{"type":"cancel"}'); },
    };
  }
}
