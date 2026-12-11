import type { UserActionRef } from "@lulu/contracts";
import type { MobileRuntime } from "../../business/application.js";
import type { LlmCatalogSnapshot } from "../../business/agent/types.js";
import { projectRuntimeFailure } from "../../shared/protocol/failures.js";
import type { ClientEvent, ModelAuthorization, ModelCredentialsInput } from "../../shared/protocol/index.js";
import { createBareStageError } from "../../shared/stage-error.js";
import { formatMessage } from "../../shared/i18n/messages.js";

export class ModelController {
  private authorization: ModelAuthorization | null = null;

  constructor(private readonly runtime: MobileRuntime, private readonly publish: (event: ClientEvent) => void) {}

  snapshot(): ModelAuthorization | null { return this.authorization; }

  async refresh(providerId: string): Promise<LlmCatalogSnapshot> {
    return this.updated(await this.runtime.agent.models.refreshModels(providerId));
  }

  async save(input: ModelCredentialsInput, action: UserActionRef) {
    const catalog = this.updated(await this.runtime.agent.models.saveApiKey(input, action), input.providerId);
    const result = input.providerId === "custom" ? catalog : await this.refresh(input.providerId);
    this.publish({ type: "notice", message: formatMessage("runtimeModelSettingsSavedAndApplied") });
    return result;
  }

  async select(input: { providerId: string; modelId: string; addCustomModel?: boolean }, action: UserActionRef) {
    const catalog = this.updated(await this.runtime.agent.models.selectActive(input, action));
    this.publish({ type: "notice", message: formatMessage("switchedModel", { model: input.modelId.trim() }) });
    return catalog;
  }

  async remove(providerId: string, action: UserActionRef) {
    const catalog = this.updated(await this.runtime.agent.models.removeCredential(providerId, action), providerId);
    this.publish({ type: "notice", message: formatMessage("runtimeProviderCredentialsRemoved") });
    return catalog;
  }

  start(providerId: string, action: UserActionRef) {
    // 授权是单例流程；同时启动两个登录会让回调无法判断属于哪个请求。
    if (this.authorization?.running) throw new Error(formatMessage("runtimeATaskOrSigninIsActiveStopIt"));
    const requestId = action.event_id;
    this.setAuthorization({ requestId, providerId, running: true,
      event: { kind: "progress", message: formatMessage("runtimeStartingAuthorization") } });
    void this.runtime.agent.models.startOAuth(providerId, action, event => {
      const current = this.authorization;
      // 旧授权晚到的进度事件不能覆盖当前请求的 URL 或状态。
      if (current?.requestId !== requestId) return;
      const url = event.kind === "device_code" ? event.verificationUri : event.kind === "auth_url" ? event.url : current.url;
      this.setAuthorization({ ...current, url, event });
    }).then(catalog => {
      this.updated(catalog, providerId);
      // 完成时只有 requestId 仍是当前请求才结算；取消后到达的结果不得重新打开界面。
      if (this.authorization?.requestId === requestId) {
        this.setAuthorization(null);
        this.publish({ type: "notice", message: formatMessage("runtimeAccountAuthorized") });
      }
    }, error => {
      const current = this.authorization;
      if (current?.requestId !== requestId) return;
      this.updated(this.runtime.agent.models.snapshot());
      this.setAuthorization({ ...current, running: false,
        failure: projectRuntimeFailure("models.oauth", error, text => this.runtime.redactSecrets(text)) });
    });
    return { requestId };
  }

  callback(requestId: string, callbackUrl: string) {
    // OAuth 回调可能晚于取消到达；只接受仍在运行的同一请求。
    if (this.authorization?.requestId !== requestId || !this.authorization.running) {
      throw createBareStageError({
        stage: "models.oauth.callback",
        code: "ERR_STALE_AUTHORIZATION",
        reason: "Model authorization is no longer active",
      });
    }
    this.runtime.agent.models.submitOAuthCallback(callbackUrl);
  }

  cancel(requestId?: string) {
    if (!this.authorization || (requestId && this.authorization.requestId !== requestId)) return;
    // 运行中的授权需要先通知运行时取消，再清理本地授权界面。
    if (this.authorization.running) this.runtime.agent.models.cancelOAuth();
    this.setAuthorization(null);
    this.updated(this.runtime.agent.models.snapshot());
  }

  private setAuthorization(authorization: ModelAuthorization | null) {
    this.authorization = authorization;
    this.publish({ type: "models.authorization", authorization });
  }

  private updated(catalog: LlmCatalogSnapshot, credentialProviderId?: string) {
    this.publish({ type: "models.catalog", catalog, credentialProviderId });
    return catalog;
  }
}
