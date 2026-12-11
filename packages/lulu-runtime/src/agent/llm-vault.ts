import { randomUUID } from "node:crypto";
import type {
  AuthOperationOptions,
  AuthType,
  Credential,
  CredentialInfo,
  CredentialStore,
} from "@earendil-works/pi-ai";
import {
  resolveProviderBaseUrl,
  type CompatibleApiProtocol,
  type CustomEndpointConfig,
} from "./llm-catalog.js";

/** 模型凭据 vault：负责 v1/v2 载荷的解析、序列化与串行读写。 */
export interface ActiveLlmSelection {
  providerId: string;
  modelId: string;
  authType: AuthType;
}

export interface ModelVaultEnvelope {
  version: 2;
  deviceId: string;
  conversationId: string;
  active?: ActiveLlmSelection;
  custom?: CustomEndpointConfig;
  customModelsByProvider?: Record<string, string[]>;
  credentials: Record<string, Credential>;
  /** Mirror fields for legacy compatibility checks (e.g. JSON.parse(saved).model). */
  baseUrl?: string;
  model?: string;
}

export function parseModelVaultEnvelope(
  raw: string,
  createIds?: { deviceId?: () => string; conversationId?: () => string },
): ModelVaultEnvelope {
  const genDeviceId = () => createIds?.deviceId?.() ?? randomUUID();
  const genConversationId = () =>
    createIds?.conversationId?.() ?? `session_${randomUUID()}`;

  let parsed: any;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    // 损坏的旧配置按空 vault 启动，避免模型设置阻塞 App；凭据需要重新录入。
    parsed = null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      version: 2,
      deviceId: genDeviceId(),
      conversationId: genConversationId(),
      credentials: {},
    };
  }

  if (parsed.version === 2) {
    return {
      version: 2,
      deviceId:
        typeof parsed.deviceId === "string" && parsed.deviceId
          ? parsed.deviceId
          : genDeviceId(),
      conversationId:
        typeof parsed.conversationId === "string" && parsed.conversationId
          ? parsed.conversationId
          : genConversationId(),
      credentials:
        parsed.credentials &&
        typeof parsed.credentials === "object" &&
        !Array.isArray(parsed.credentials)
          ? { ...parsed.credentials }
          : {},
      active:
        parsed.active && typeof parsed.active === "object"
          ? { ...parsed.active }
          : undefined,
      custom:
        parsed.custom && typeof parsed.custom === "object"
          ? { ...parsed.custom }
          : undefined,
      customModelsByProvider:
        parsed.customModelsByProvider &&
        typeof parsed.customModelsByProvider === "object"
          ? { ...parsed.customModelsByProvider }
          : undefined,
      baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl : undefined,
      model: typeof parsed.model === "string" ? parsed.model : undefined,
    };
  }

  // v1 只保存 baseUrl/model/apiKey，迁移时映射为 custom provider 并保留镜像字段。
  // Legacy configuration migration
  const conversationId =
    typeof parsed.conversationId === "string" && parsed.conversationId.trim()
      ? parsed.conversationId.trim()
      : genConversationId();

  const baseUrl = typeof parsed.baseUrl === "string" ? parsed.baseUrl.trim() : "";
  const model = typeof parsed.model === "string" ? parsed.model.trim() : "";
  const apiKey = typeof parsed.apiKey === "string" ? parsed.apiKey.trim() : "";

  const credentials: Record<string, Credential> = {};
  let custom: CustomEndpointConfig | undefined = undefined;
  let active: ActiveLlmSelection | undefined = undefined;

  if (baseUrl || model) {
    custom = {
      api: "openai-completions",
      baseUrl,
      modelId: model,
    };
  }

  if (apiKey) {
    credentials.custom = {
      type: "api_key",
      key: apiKey,
    };
  }

  if (baseUrl && model && apiKey) {
    active = {
      providerId: "custom",
      modelId: model,
      authType: "api_key",
    };
  }

  return {
    version: 2,
    deviceId: genDeviceId(),
    conversationId,
    credentials,
    custom,
    active,
    baseUrl: baseUrl || undefined,
    model: model || undefined,
  };
}

export function serializeModelVaultEnvelope(
  envelope: ModelVaultEnvelope,
): string {
  const activeModel = envelope.active?.modelId ?? envelope.custom?.modelId ?? "";
  const activeBaseUrl =
    (envelope.active?.providerId === "custom"
      ? envelope.custom?.baseUrl
      : resolveProviderBaseUrl(envelope.active?.providerId)) ??
    envelope.custom?.baseUrl ??
    "";

  const serialized: ModelVaultEnvelope = {
    ...envelope,
    version: 2,
    // 写回兼容镜像字段，旧版本和诊断工具仍能读取当前模型与 baseUrl。
    model: activeModel,
    baseUrl: activeBaseUrl,
  };
  return JSON.stringify(serialized);
}

export interface BackingVault {
  get(key: string): string;
  set(key: string, value: string): void;
  remove?(key: string): void;
}

export class VaultCredentialStore implements CredentialStore {
  /** Single mutex chain across the shared `"model"` vault slot prevents cross-provider RMW clobbering. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly vault: BackingVault,
    private readonly createIds?: {
      deviceId?: () => string;
      conversationId?: () => string;
    },
  ) {}

  private enqueue<T>(
    task: () => Promise<T>,
    options?: AuthOperationOptions,
  ): Promise<T> {
    const signal = options?.signal;
    const previous = this.chain;
    const queued = (async () => {
      // 前一项失败不能阻断后续写入，但当前任务仍需在真正修改前响应 abort。
      await previous.catch(() => {});
      signal?.throwIfAborted();
      return task();
    })();
    this.chain = queued.catch(() => {});
    return queued;
  }

  readEnvelope(): ModelVaultEnvelope {
    const raw = this.vault.get("model");
    return parseModelVaultEnvelope(raw, this.createIds);
  }

  updateEnvelope(
    mutator: (draft: ModelVaultEnvelope) => ModelVaultEnvelope,
  ): ModelVaultEnvelope {
    const current = this.readEnvelope();
    const draft: ModelVaultEnvelope = JSON.parse(JSON.stringify(current));
    const next = mutator(draft);
    const serialized = serializeModelVaultEnvelope(next);
    this.vault.set("model", serialized);
    return next;
  }

  updateEnvelopeAsync(
    mutator: (
      draft: ModelVaultEnvelope,
    ) => ModelVaultEnvelope | Promise<ModelVaultEnvelope>,
    options?: AuthOperationOptions,
  ): Promise<ModelVaultEnvelope> {
    return this.enqueue(async () => {
      const current = this.readEnvelope();
      const draft: ModelVaultEnvelope = JSON.parse(JSON.stringify(current));
      const next = await mutator(draft);
      options?.signal?.throwIfAborted();
      const serialized = serializeModelVaultEnvelope(next);
      this.vault.set("model", serialized);
      return next;
    }, options);
  }

  async read(
    providerId: string,
    options?: AuthOperationOptions,
  ): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted();
    const envelope = this.readEnvelope();
    return envelope.credentials[providerId];
  }

  async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    options?.signal?.throwIfAborted();
    const envelope = this.readEnvelope();
    return Object.entries(envelope.credentials).map(([providerId, cred]) => ({
      providerId,
      type: cred.type,
    }));
  }

  modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions,
  ): Promise<Credential | undefined> {
    return this.enqueue(
      async () => {
        const envelope = this.readEnvelope();
        const current = envelope.credentials[providerId];
        const next = await fn(current);
        options?.signal?.throwIfAborted();
        if (next !== undefined) {
          envelope.credentials[providerId] = next;
          const serialized = serializeModelVaultEnvelope(envelope);
          this.vault.set("model", serialized);
        }
        return next ?? current;
      },
      options,
    );
  }

  delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
    return this.enqueue(
      async () => {
        options?.signal?.throwIfAborted();
        const envelope = this.readEnvelope();
        if (providerId in envelope.credentials) {
          delete envelope.credentials[providerId];
          const serialized = serializeModelVaultEnvelope(envelope);
          this.vault.set("model", serialized);
        }
      },
      options,
    );
  }
}
