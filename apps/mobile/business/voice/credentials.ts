import type { Vault } from "../vault.js";
import { MOSS_DEFAULT_VOICE_ID } from "../../shared/voice-defaults.js";
import { defaultVoiceEndpoint } from "@lulu/runtime/voice";
import type { VoiceConfigurationSnapshot } from "../../shared/protocol/voice.js";
import { formatMessage } from "../../shared/i18n/messages.js";

export type { VoiceConfigurationSnapshot } from "../../shared/protocol/voice.js";

/**
 * Owns cross-session voice credential persistence, model-vault API key fallback,
 * and speaker ID validation.
 */
export class VoiceCredentialStore {
  private apiKeys: Record<string, string> = {};
  private selectedVoiceId = "";
  private voiceIds: Record<string, string> = {};
  private endpoints: Record<string, string> = {};
  private selectedProvider = "";
  readonly corruptOnLoad: boolean;

  constructor(private readonly vault: Vault) {
    let corrupt = false;
    try {
      const saved = vault.get("voice");
      if (saved) {
        const config = JSON.parse(saved);
        if (config.apiKeys && typeof config.apiKeys === "object") {
          this.apiKeys = { ...config.apiKeys };
        }
        if (typeof config.apiKey === "string" && config.apiKey.trim()) {
          // 兼容旧版单 key 格式，并迁移到按 provider 分桶的新结构。
          this.apiKeys.doubao ??= config.apiKey.trim();
        }
        if (config.voiceIds && typeof config.voiceIds === "object") {
          this.voiceIds = { ...config.voiceIds };
        }
        if (config.endpoints && typeof config.endpoints === "object") {
          this.endpoints = { ...config.endpoints };
        }
        if (typeof config.voiceId === "string") {
          this.selectedVoiceId = config.voiceId.trim();
          if (this.selectedVoiceId) {
            this.voiceIds.doubao ??= this.selectedVoiceId;
          }
        }
        if (typeof config.providerId === "string") {
          this.selectedProvider = config.providerId.trim();
        }
      }
    } catch {
      // 不覆盖损坏数据；由上层显示可修复的配置错误，而不是静默重置凭据。
      corrupt = true;
    }
    this.corruptOnLoad = corrupt;
  }

  get selectedProviderId(): string {
    return this.selectedProvider;
  }

  get voiceId(): string {
    return this.selectedVoiceId;
  }

  voiceIdFor(providerId: string): string {
    if (providerId === "doubao") {
      return this.voiceIds.doubao ?? this.selectedVoiceId;
    }
    return this.voiceIds[providerId] ?? (providerId === "moss" ? MOSS_DEFAULT_VOICE_ID : "");
  }

  /** User-supplied WebSocket endpoint override, or `""` to use the provider default. */
  endpointFor(providerId: string): string {
    return this.endpoints[providerId] ?? "";
  }

  usesModelApiKey(providerId: string): boolean {
    return providerId !== "doubao" && !this.apiKeys[providerId];
  }

  private modelVaultKeys(): Record<string, string> {
    try {
      // 非豆包语音可复用模型 vault 中的 API key；语音专用 key 始终优先。
      const model = JSON.parse(this.vault.get("model") || "{}");
      const credentials = model?.credentials;
      if (!credentials || typeof credentials !== "object") return {};
      const keys: Record<string, string> = {};
      for (const [providerId, credential] of Object.entries(credentials)) {
        if (credential && typeof credential === "object"
          && (credential as { type?: unknown }).type === "api_key"
          && typeof (credential as { key?: unknown }).key === "string") {
          keys[providerId] = (credential as { key: string }).key;
        }
      }
      return keys;
    } catch {
      return {};
    }
  }

  resolveApiKey(providerId: string): string {
    const own = this.apiKeys[providerId];
    if (own) return own;
    if (providerId === "doubao") return "";
    return this.modelVaultKeys()[providerId] ?? "";
  }

  configuration(providerId: string): VoiceConfigurationSnapshot {
    const providerLabel =
      providerId === "doubao"
        ? formatMessage("runtimeDoubao")
        : providerId === "moss"
          ? "MOSS-Live"
          : providerId === "openai"
            ? "OpenAI"
            : providerId;
    const modelKeys = !this.apiKeys.moss || !this.apiKeys.openai
      || (providerId !== "doubao" && !this.apiKeys[providerId])
      ? this.modelVaultKeys()
      : {};
    const resolveKey = (id: string) =>
      this.apiKeys[id] || (id === "doubao" ? "" : modelKeys[id] ?? "");
    const key = resolveKey(providerId);
    const tail = key.length >= 4 ? key.slice(-4) : "";
    return {
      hasKey: Boolean(key),
      ...(tail ? { keyHint: `••••••••${tail}` } : {}),
      providerId,
      providerLabel,
      voiceId: this.voiceIdFor(providerId),
      endpoint: this.endpointFor(providerId),
      defaultEndpoint: defaultVoiceEndpoint(providerId),
      configuredProviders: {
        doubao: Boolean(resolveKey("doubao")),
        moss: Boolean(resolveKey("moss")),
        openai: Boolean(resolveKey("openai")),
      },
    };
  }

  clearApiKey(providerId: string): void {
    delete this.apiKeys[providerId];
    this.save(true);
  }

  setApiKey(providerId: string, rawValue: unknown): string {
    if (
      typeof rawValue !== "string" ||
      !rawValue.trim() ||
      rawValue.length > 8192 ||
      /[\r\n]/.test(rawValue)
    ) {
      throw new Error(formatMessage("runtimeEnterAValidVoiceApiKey"));
    }
    const next = rawValue.trim();
    this.apiKeys[providerId] = next;
    this.save(true);
    return next;
  }

  setVoiceId(providerId: string, rawValue: string): void {
    if (
      providerId !== "doubao" &&
      providerId !== "moss" &&
      providerId !== "openai"
    ) {
      throw new Error(formatMessage("runtimeThisVoiceServiceDoesNotSupportDoubaoSpeaker"));
    }
    const next = rawValue.trim();
    if (next && !/^[A-Za-z0-9_-]{1,256}$/.test(next)) {
      throw new Error(formatMessage("runtimeEnterAValidDoubaoSpeakerId"));
    }
    if (providerId === "doubao") {
      this.selectedVoiceId = next;
    }
    if (next) {
      this.voiceIds[providerId] = next;
    } else {
      delete this.voiceIds[providerId];
    }
    this.save();
  }

  setProviderId(providerId: string): void {
    this.selectedProvider = providerId.trim();
    this.save();
  }

  setEndpoint(providerId: string, rawValue: string): void {
    const next = rawValue.trim();
    if (next) {
      let url: URL;
      try {
        url = new URL(next);
      } catch {
        throw new Error(formatMessage("runtimeEnterAValidVoiceEndpoint"));
      }
      if (
        (url.protocol !== "wss:" && url.protocol !== "ws:") ||
        url.username ||
        url.password ||
        url.hash
      ) {
        throw new Error(formatMessage("runtimeEnterAValidVoiceEndpoint"));
      }
    }
    if (next) this.endpoints[providerId] = next;
    else delete this.endpoints[providerId];
    this.save(true);
  }

  private save(requireVault = false): void {
    try {
      this.vault.set(
        "voice",
        JSON.stringify({
          ...(this.apiKeys.doubao ? { apiKey: this.apiKeys.doubao } : {}),
          apiKeys: this.apiKeys,
          ...(this.selectedVoiceId ? { voiceId: this.selectedVoiceId } : {}),
          ...(Object.keys(this.voiceIds).length > 0 ? { voiceIds: this.voiceIds } : {}),
          ...(Object.keys(this.endpoints).length > 0 ? { endpoints: this.endpoints } : {}),
          ...(this.selectedProvider ? { providerId: this.selectedProvider } : {}),
        }),
      );
    } catch (error) {
      // 凭据写入失败必须上抛；仅偏好更新可容忍当前运行时不支持持久化。
      if (requireVault || Object.keys(this.apiKeys).length > 0) {
        throw error;
      }
    }
  }
}
