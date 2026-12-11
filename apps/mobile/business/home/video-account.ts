import type { AppLocale } from "../../shared/i18n/messages.js";
import type { CameraAccountState, NativeCamera } from "../capabilities/camera.js";
import type { XiaomiVideoAuthState, XiaomiVideoLoginState } from "../../shared/protocol/home.js";

export type { XiaomiVideoAuthState, XiaomiVideoLoginState } from "../../shared/protocol/home.js";

const videoErrors: Record<string, { zh: string; en: string }> = {
  camera_host_unavailable: { zh: "视频服务尚未就绪，请稍后重试。", en: "Video service is not ready. Try again shortly." },
  camera_login_network: { zh: "无法连接小米账号服务，请重试当前步骤。", en: "Could not reach the Xiaomi account service. Retry this step." },
  camera_cloud_network: { zh: "无法读取米家摄像头，请重试当前步骤。", en: "Could not read the Xiaomi camera. Retry this step." },
  camera_captcha_rejected: { zh: "图形验证码不正确，请重新输入。", en: "Incorrect CAPTCHA. Enter it again." },
  camera_password_rejected: { zh: "账号或密码不正确。", en: "Incorrect account or password." },
  camera_verification_rejected: { zh: "验证码不正确，请重新输入。", en: "Incorrect verification code. Enter it again." },
  camera_verification_send_failed: { zh: "小米未能发送验证码，请重试。", en: "Xiaomi could not send the code. Try again." },
  camera_verification_unsupported: { zh: "此账号要求的验证方式暂不支持。", en: "This account requires an unsupported verification method." },
  camera_account_expired: { zh: "视频账号已过期，请重新登录。", en: "The video account expired. Sign in again." },
  camera_challenge_missing: { zh: "验证已失效，请返回重新登录。", en: "Verification expired. Go back and sign in again." },
  camera_region_unsupported: { zh: "暂不支持此视频账号区域。", en: "This video account region is not supported yet." },
};

function localize(language: AppLocale, zh: string, en: string): string {
  return language === "zh-CN" ? zh : en;
}

export function videoAccountError(error: string, language: AppLocale = "zh-CN"): string {
  const message = videoErrors[error];
  return message
    ? localize(language, message.zh, message.en)
    : localize(language, `视频连接失败：${error}`, `Video connection failed: ${error}`);
}

/** Owns one sign-in attempt. Only native discovery and credential commit authorize it. */
export class VideoAccount {
  login: XiaomiVideoLoginState = {
    step: "credentials", attempt: 0, account: "", region: "cn", error: null, busy: false, canResume: false,
    captchaImage: "", destination: "", smsCountdown: 0,
  };
  auth: XiaomiVideoAuthState = { authorized: false, account: "", cameraCount: 0 };
  private revision = 0;
  private sentAt = 0;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly options: {
    native: () => NativeCamera | undefined;
    onChange: () => void;
    onAuthorized: () => void;
    language?: () => AppLocale;
  }) {}

  private language(): AppLocale {
    return this.options.language?.() ?? "zh-CN";
  }

  start(region: string) {
    // 新登录尝试先取消旧尝试，并使用递增 attempt 让旧的原生回包无法写入 UI。
    this.cancel();
    this.login = { ...this.login, step: "credentials", attempt: this.login.attempt + 1, region, captchaImage: "", destination: "" };
    this.options.onChange();
  }

  cancel() {
    // revision 只负责丢弃晚到回复；busy 与倒计时同时复位，避免取消后仍显示进行中。
    ++this.revision;
    this.options.native()?.cancelLogin();
    clearInterval(this.timer);
    this.timer = undefined;
    this.login = { ...this.login, busy: false, canResume: false, error: null, smsCountdown: 0 };
    this.options.onChange();
  }

  initialize() {
    this.login.canResume = true;
    return this.run(native => native.initialize(), false);
  }

  credentials(params: { account: string; password?: string; region?: string }) {
    if (this.login.busy) return Promise.resolve();
    this.login = { ...this.login, account: params.account.trim(), region: params.region ?? this.login.region };
    if (!this.login.account || !params.password) {
      this.login.error = localize(this.language(),
        !this.login.account ? "请输入米家账号" : "请输入密码",
        !this.login.account ? "Enter the Xiaomi account" : "Enter the password");
      this.options.onChange();
      return Promise.resolve();
    }
    this.login.canResume = true;
    return this.run(native => native.login(this.login.account, params.password!, this.login.region));
  }

  answer(code: string) {
    if (!code.trim()) {
      this.login.error = localize(this.language(), "请输入验证码", "Enter the verification code");
      this.options.onChange();
      return Promise.resolve();
    }
    return this.run(native => native.submit(code.trim()));
  }
  refreshCaptcha() { return this.run(native => native.refreshCaptcha()); }
  resend() {
    if (this.login.smsCountdown > 0) return Promise.resolve();
    return this.run(native => native.resendTicket());
  }
  resume() { return this.run(native => native.resumeLogin()); }
  async disconnect() {
    this.cancel();
    await this.run(async native => {
      await native.logout();
      return JSON.stringify({ state: "signed_out" });
    }, false);
  }

  private async run(operation: (native: NativeCamera) => Promise<string>, navigate = true) {
    // 单操作闸门：验证码、短信与登录共用 native 登录状态，不能并发提交。
    if (this.login.busy) return;
    const native = this.options.native();
    if (!native) {
      this.login.error = videoAccountError("camera_host_unavailable", this.language());
      this.options.onChange();
      return;
    }
    const revision = this.revision;
    this.login = { ...this.login, busy: true, error: null };
    this.options.onChange();
    try {
      const reply = JSON.parse(await operation(native)) as CameraAccountState;
      if (revision !== this.revision) return;
      this.login = {
        ...this.login,
        step: reply.state === "captcha" ? "captcha" : reply.state === "verification" ? "two_factor" : reply.state === "continuing" ? "continuing" : "credentials",
        captchaImage: reply.image ?? "",
        destination: reply.destination ?? "",
        error: reply.error ? videoAccountError(reply.error, this.language()) : null,
      };
      if (reply.state === "ready" && !reply.error) {
        this.auth = { authorized: true, account: this.login.account, cameraCount: reply.devices?.length ?? 0 };
        clearInterval(this.timer);
        this.login.smsCountdown = 0;
        if (navigate) this.options.onAuthorized();
      } else if (reply.state === "signed_out") {
        if (!reply.error) this.login.canResume = false;
        this.auth = { authorized: false, account: "", cameraCount: 0 };
      }
      if (reply.state === "verification" && reply.sentAt && reply.sentAt !== this.sentAt) {
        // sentAt 代表服务端真正发送短信的时间；按它计算倒计时可抵消网络延迟。
        this.sentAt = reply.sentAt;
        clearInterval(this.timer);
        const tick = () => {
          this.login = { ...this.login, smsCountdown: Math.max(0, Math.ceil((this.sentAt + 60_000 - Date.now()) / 1000)) };
          if (!this.login.smsCountdown) clearInterval(this.timer);
          this.options.onChange();
        };
        tick();
        this.timer = setInterval(tick, 1000);
      }
    } catch (error) {
      if (revision === this.revision) this.login = { ...this.login, error: videoAccountError(error instanceof Error ? error.message : String(error), this.language()) };
    } finally {
      if (revision === this.revision) {
        this.login = { ...this.login, busy: false };
        this.options.onChange();
      }
    }
  }
}
