import type { UserActionRef } from "@lulu/contracts";
import type { HomeConnection, HomeConfiguration } from "./runtime.js";
import { formatMessage } from "../../shared/i18n/messages.js";

export interface LoginBrowser {
  open(authorization: string, redirect: string): void;
  status(): string;
  takeCallback(): string;
  cancel(): void;
}
interface LoginHost {
  beginMiotLogin(region: HomeConfiguration["region"], action: UserActionRef): Promise<{
    authorizationUrl: string; redirectUri: string; expiresAt: number; attempt: number;
  }>;
  finishMiotLogin(attempt: number, callback: string, isCurrent: () => boolean): Promise<HomeConnection>;
  cancelMiotLogin(): void;
}

/** One explicit UI attempt owns the browser through the credential commit point. */
export class MiotLoginFlow {
  private runId = 0;
  private browser?: LoginBrowser;
  private running = false;
  constructor(private readonly options: {
    runtime: LoginHost;
    browser: () => LoginBrowser;
    active: () => boolean;
    onRunning: (value: boolean) => void;
  }) {}

  async start(region: HomeConfiguration["region"], action: UserActionRef): Promise<HomeConnection> {
    if (this.running) throw new Error(formatMessage("runtimeXiaomiSigninIsAlreadyRunning"));
    if (!this.options.active()) throw new Error(formatMessage("runtimeReturnToTheAppAndSignInAgain"));
    // 用 runId 绑定本次登录流程；cancel() 或新登录启动后，旧协程的后续步骤通过 current() 立刻作废。
    const runId = ++this.runId;
    this.running = true;
    this.options.onRunning(true);
    let browser: LoginBrowser | undefined;
    let committed = false;
    const current = () => runId === this.runId && this.running && this.options.active();
    try {
      const session = await this.options.runtime.beginMiotLogin(region, action);
      if (!current()) throw new Error(formatMessage("runtimeXiaomiSigninCancelled"));
      browser = this.options.browser();
      this.browser = browser;
      browser.open(session.authorizationUrl, session.redirectUri);
      while (current()) {
        if (Date.now() >= session.expiresAt) throw new Error(formatMessage("runtimeXiaomiSigninExpiredTryAgain"));
        const state = browser.status();
        if (state === "callback") {
          const callback = browser.takeCallback();
          if (!callback) throw new Error(formatMessage("runtimeXiaomiCallbackExpiredTryAgain"));
          const ownedBrowser = browser;
          // finishMiotLogin 期间浏览器可能被关闭或被新尝试替换；要求 status 仍为 consumed 才允许提交。
          const result = await this.options.runtime.finishMiotLogin(session.attempt, callback, () => {
            try { return current() && ownedBrowser.status() === "consumed"; }
            catch { return false; }
          });
          // Token commit precedes discovery. Later cancellation never logs out the account.
          committed = true;
          if (!current()) throw new Error(formatMessage("runtimeXiaomiSigninEndedCheckTheConnectionStatus"));
          return result;
        }
        if (state !== "loading") throw new Error(state === "cancelled" ? formatMessage("runtimeXiaomiSigninCancelled") : formatMessage("runtimeXiaomiSigninIncompleteTryAgain"));
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(formatMessage("runtimeXiaomiSigninCancelled"));
    } finally {
      if (runId === this.runId) {
        try { browser?.cancel(); } catch { /* native host may already be disposed */ }
        // 只有尚未过令牌提交点时才回滚并取消 OAuth 会话；已提交后的清理不能撤销成功登录。
        if (!committed) this.options.runtime.cancelMiotLogin();
        this.browser = undefined;
        this.running = false;
        this.options.onRunning(false);
      }
    }
  }

  cancel() {
    ++this.runId;
    const wasRunning = this.running;
    this.running = false;
    try { this.browser?.cancel(); } catch { /* teardown still invalidates OAuth */ }
    this.browser = undefined;
    if (wasRunning) this.options.runtime.cancelMiotLogin();
    this.options.onRunning(false);
  }
}
