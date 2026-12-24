import type { UserActionRef } from "@lulu/contracts";
import type { CustomEndpointConfig, LlmBrandId } from "@lulu/runtime/agent/llm-providers";
import type { RuntimeFailure } from "./failures";

export interface LlmModelItem {
  id: string;
  name: string;
  reasoning: boolean;
  contextWindow: number;
  isCustom: boolean;
}

export interface LlmChannelStatus {
  providerId: string;
  label: string;
  baseUrl: string;
  protocolLabel: string;
  /** 可选渠道说明（例如不同套餐的地址与用途差异），由目录透传、界面翻译后展示。 */
  hint?: string;
  authTypes: Array<"api_key" | "oauth">;
  defaultModelId: string;
  hasApiKey: boolean;
  hasOAuth: boolean;
  oauthExpiresAt: number | null;
  models: LlmModelItem[];
  modelsFetched?: boolean;
  modelsError?: string;
  modelsFailure?: RuntimeFailure;
}

export interface LlmBrandStatus {
  brandId: LlmBrandId;
  label: string;
  shortLabel: string;
  configured: boolean;
  channels: LlmChannelStatus[];
}

export interface LlmCatalogSnapshot {
  brands: LlmBrandStatus[];
  active: {
    brandId: LlmBrandId;
    providerId: string;
    modelId: string;
    authType: "api_key" | "oauth";
  } | null;
  custom: CustomEndpointConfig;
}

export type LlmOAuthUiEvent =
  | {
      kind: "device_code";
      userCode: string;
      verificationUri: string;
      expiresInSeconds?: number;
    }
  | { kind: "auth_url"; url: string; instructions?: string }
  | { kind: "awaiting_callback"; message: string; placeholder: string }
  | { kind: "progress"; message: string };

export interface ModelCredentialsInput {
  providerId: string;
  apiKey?: string;
  modelId?: string;
  custom?: LlmCatalogSnapshot["custom"];
  setActive?: boolean;
}

export interface ModelAuthorization {
  requestId: string;
  providerId: string;
  running: boolean;
  event: LlmOAuthUiEvent;
  url?: string;
  failure?: RuntimeFailure;
}

export type ModelCommand =
  | { type: "models.refresh"; providerId: string }
  | { type: "models.save"; input: ModelCredentialsInput; action: UserActionRef }
  | {
      type: "models.select";
      providerId: string;
      modelId: string;
      addCustomModel?: boolean;
      action: UserActionRef;
    }
  | { type: "models.remove"; providerId: string; action: UserActionRef }
  | { type: "models.oauth.start"; providerId: string; action: UserActionRef }
  | { type: "models.oauth.callback"; requestId: string; callbackUrl: string }
  | { type: "models.oauth.cancel"; requestId: string };

export type ModelEvent =
  | { type: "models.catalog"; catalog: LlmCatalogSnapshot; credentialProviderId?: string }
  | { type: "models.authorization"; authorization: ModelAuthorization | null };
