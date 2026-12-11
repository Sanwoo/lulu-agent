import type { createLuluModelsRegistry } from "@lulu/runtime/agent/llm-providers";
import type { LlmOAuthUiEvent } from "./types.js";
import { formatMessage } from "../../shared/i18n/messages.js";

type MutableModels = ReturnType<typeof createLuluModelsRegistry>;

/**
 * Owns the transient OAuth device-code / manual-callback state machine for LLM providers.
 */
export class LlmOAuthFlow {
  private abort?: AbortController;
  private manualPrompt?: {
    resolve: (value: string) => void;
    reject: (error: Error) => void;
    providerId: string;
    authorizationUrl: string;
  };

  get isActive(): boolean {
    return Boolean(this.abort);
  }

  async run(input: {
    providerId: string;
    modelsRegistry: MutableModels;
    getDeviceId: () => string;
    onEvent: (event: LlmOAuthUiEvent) => void;
    afterLogin: (signal: AbortSignal) => Promise<void>;
  }): Promise<void> {
    const abort = new AbortController();
    // abort 同时充当“登录进行中”标记；调用方的 mutating 锁保证不会并发进入。
    this.abort = abort;
    let authorizationUrl = "";

    try {
      await input.modelsRegistry.login(
        input.providerId,
        "oauth",
        {
          signal: abort.signal,
          notify: (ev: {
            type: string;
            userCode?: string;
            verificationUri?: string;
            expiresInSeconds?: number;
            url?: string;
            instructions?: string;
            message?: string;
          }) => {
            if (ev.type === "device_code" && ev.userCode && ev.verificationUri) {
              input.onEvent({
                kind: "device_code",
                userCode: ev.userCode,
                verificationUri: ev.verificationUri,
                expiresInSeconds: ev.expiresInSeconds,
              });
            } else if (ev.type === "auth_url" && ev.url) {
              authorizationUrl = ev.url;
              input.onEvent({
                kind: "auth_url",
                url: ev.url,
                instructions: ev.instructions,
              });
            } else if (
              (ev.type === "progress" || ev.type === "info") &&
              typeof ev.message === "string"
            ) {
              input.onEvent({
                kind: "progress",
                message: ev.message,
              });
            }
          },
          prompt: async (p: {
            type: string;
            message: string;
            placeholder?: string;
            signal?: AbortSignal;
          }) => {
            if (p.type === "manual_code") {
              input.onEvent({
                kind: "awaiting_callback",
                message: p.message,
                placeholder: p.placeholder ?? "",
              });
              return await new Promise<string>((resolve, reject) => {
                this.manualPrompt = {
                  resolve,
                  reject,
                  providerId: input.providerId,
                  authorizationUrl,
                };
                const onAbort = () => {
                  if (this.manualPrompt) {
                    this.manualPrompt = undefined;
                    reject(new Error(formatMessage("runtimeSigninCancelled")));
                  }
                };
                p.signal?.addEventListener("abort", onAbort, { once: true });
                abort.signal.addEventListener("abort", onAbort, { once: true });
              });
            }
            throw new Error(formatMessage("runtimeUnsupportedInteractionType"));
          },
        },
        {
          getDeviceId: input.getDeviceId,
          agentName: "Lulu",
        },
      );

      await input.afterLogin(abort.signal);
    } finally {
      if (this.abort === abort) {
        this.abort = undefined;
        this.manualPrompt = undefined;
      }
    }
  }

  submitCallback(callbackUrl: string): void {
    const prompt = this.manualPrompt;
    if (!prompt) throw new Error(formatMessage("runtimeNoSigninIsAwaitingACallback"));
    if (prompt.providerId === "openai") {
      // OpenAI 只接受固定 loopback 回调；state 必须与本次授权 URL 一致，防止误贴其他登录结果。
      let callback: URL;
      try {
        callback = new URL(callbackUrl.trim());
      } catch {
        throw new Error(formatMessage("runtimePasteFullChatgptCallbackUrl"));
      }
      const authorization = new URL(prompt.authorizationUrl);
      if (
        callback.origin !== "http://127.0.0.1:1455" ||
        callback.pathname !== "/auth/callback" ||
        callback.searchParams.has("error") ||
        !callback.searchParams.get("code") ||
        !callback.searchParams.get("client_id")
      ) {
        throw new Error(formatMessage("runtimePasteFullChatgptCallbackUrl"));
      }
      if (callback.searchParams.get("state") !== authorization.searchParams.get("state")) {
        throw new Error(formatMessage("runtimeChatgptCallbackDoesNotMatchSignin"));
      }
    }
    this.manualPrompt = undefined;
    prompt.resolve(callbackUrl.trim());
  }

  cancel(): void {
    // 先拒绝等待输入的 Promise，再中止后台轮询，确保 UI 和网络两侧都能退出。
    if (this.manualPrompt) {
      const prompt = this.manualPrompt;
      this.manualPrompt = undefined;
      prompt.reject(new Error(formatMessage("runtimeSigninCancelled")));
    }
    if (this.abort) {
      const abort = this.abort;
      this.abort = undefined;
      abort.abort();
    }
  }
}
