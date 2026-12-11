import {
  createModels,
  createProvider,
  envApiKeyAuth,
  type Api,
  type AuthContext,
  type Model,
  type MutableModels,
  type Provider,
} from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { qwenTokenPlanCnProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan-cn";
import { qwenTokenPlanIndividualProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan-individual";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { kimiCodingProvider } from "@earendil-works/pi-ai/providers/kimi-coding";
import { moonshotaiCnProvider } from "@earendil-works/pi-ai/providers/moonshotai-cn";
import { moonshotaiProvider } from "@earendil-works/pi-ai/providers/moonshotai";
import { minimaxCnProvider } from "@earendil-works/pi-ai/providers/minimax-cn";
import { minimaxProvider } from "@earendil-works/pi-ai/providers/minimax";
import { xiaomiProvider } from "@earendil-works/pi-ai/providers/xiaomi";
import { xiaomiTokenPlanCnProvider } from "@earendil-works/pi-ai/providers/xiaomi-token-plan-cn";
import { xiaomiTokenPlanSgpProvider } from "@earendil-works/pi-ai/providers/xiaomi-token-plan-sgp";
import { xiaomiTokenPlanAmsProvider } from "@earendil-works/pi-ai/providers/xiaomi-token-plan-ams";
import { zaiCodingCnProvider } from "@earendil-works/pi-ai/providers/zai-coding-cn";
import { ZAI_CODING_CN_MODELS } from "@earendil-works/pi-ai/providers/zai-coding-cn.models";
import { zaiProvider } from "@earendil-works/pi-ai/providers/zai";
import { ZAI_MODELS } from "@earendil-works/pi-ai/providers/zai.models";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import {
  type CustomEndpointConfig,
  LLM_PROVIDER_CATALOG,
} from "./llm-catalog.js";
import { type ModelVaultEnvelope, VaultCredentialStore } from "./llm-vault.js";

/** 内置 provider 工厂与模型注册表同步。 */
let bunOAuthRegistered = false;

export function registerLuluBundledOAuthFlows(): void {
  if (bunOAuthRegistered) return;
  registerBunOAuthFlows();
  bunOAuthRegistered = true;
}

function createZaiCnProvider(): Provider {
  const models: Model<Api>[] = Object.values(ZAI_CODING_CN_MODELS).map((m) => ({
    ...m,
    provider: "zai-cn",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
  }));
  return createProvider({
    id: "zai-cn",
    name: "Zhipu AI (BigModel)",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    auth: {
      apiKey: envApiKeyAuth("Zhipu AI API key", [
        "ZHIPU_API_KEY",
        "ZAI_CN_API_KEY",
      ]),
    },
    models,
    api: openAICompletionsApi(),
  });
}

function createZaiIntlProvider(): Provider {
  const models: Model<Api>[] = Object.values(ZAI_MODELS).map((m) => ({
    ...m,
    provider: "zai-intl",
    baseUrl: "https://api.z.ai/api/paas/v4",
  }));
  return createProvider({
    id: "zai-intl",
    name: "Z.AI",
    baseUrl: "https://api.z.ai/api/paas/v4",
    auth: {
      apiKey: envApiKeyAuth("Z.AI API key", ["ZAI_API_KEY"]),
    },
    models,
    api: openAICompletionsApi(),
  });
}

function createCompatiblePresetProvider(input: {
  id: string;
  name: string;
  baseUrl: string;
  envKey: string;
}): Provider | undefined {
  return createProvider({
    id: input.id,
    name: input.name,
    baseUrl: input.baseUrl,
    auth: { apiKey: envApiKeyAuth(`${input.name} API key`, [input.envKey]) },
    models: [],
    api: openAICompletionsApi(),
  });
}

function getPresetProvider(providerId: string): Provider | undefined {
  switch (providerId) {
    case "openai":
      return openaiProvider();
    case "deepseek":
      return deepseekProvider();
    case "qwen-token-plan-cn":
      return qwenTokenPlanCnProvider();
    case "qwen-token-plan-individual":
      return qwenTokenPlanIndividualProvider();
    case "qwen-bailian":
      return createCompatiblePresetProvider({
        id: "qwen-bailian",
        name: "阿里云百炼",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        envKey: "DASHSCOPE_API_KEY",
      });
    case "volcengine-ark":
      return createCompatiblePresetProvider({
        id: "volcengine-ark",
        name: "火山方舟",
        baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        envKey: "ARK_API_KEY",
      });
    case "volcengine-coding":
      return createCompatiblePresetProvider({
        id: "volcengine-coding",
        name: "火山 Coding Plan",
        baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
        envKey: "ARK_CODING_API_KEY",
      });
    case "volcengine-agent":
      return createCompatiblePresetProvider({
        id: "volcengine-agent",
        name: "火山 Agent Plan",
        baseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3",
        envKey: "ARK_AGENT_API_KEY",
      });
    case "siliconflow":
      return createCompatiblePresetProvider({
        id: "siliconflow",
        name: "硅基流动",
        baseUrl: "https://api.siliconflow.cn/v1",
        envKey: "SILICONFLOW_API_KEY",
      });
    case "openrouter":
      return openrouterProvider();
    case "tencent-hunyuan":
      return createCompatiblePresetProvider({
        id: "tencent-hunyuan",
        name: "腾讯混元",
        baseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
        envKey: "HUNYUAN_API_KEY",
      });
    case "baidu-qianfan":
      return createCompatiblePresetProvider({
        id: "baidu-qianfan",
        name: "百度千帆",
        baseUrl: "https://qianfan.baidubce.com/v2",
        envKey: "QIANFAN_API_KEY",
      });
    case "kimi-coding":
      return kimiCodingProvider();
    case "moonshotai-cn":
      return moonshotaiCnProvider();
    case "moonshotai":
      return moonshotaiProvider();
    case "minimax-cn":
      return minimaxCnProvider();
    case "minimax":
      return minimaxProvider();
    case "xiaomi":
      return xiaomiProvider();
    case "xiaomi-token-plan-cn":
      return xiaomiTokenPlanCnProvider();
    case "xiaomi-token-plan-sgp":
      return xiaomiTokenPlanSgpProvider();
    case "xiaomi-token-plan-ams":
      return xiaomiTokenPlanAmsProvider();
    case "zai-cn":
      return createZaiCnProvider();
    case "zai-intl":
      return createZaiIntlProvider();
    case "zai-coding-cn":
      return zaiCodingCnProvider();
    case "zai":
      return zaiProvider();
    default:
      return undefined;
  }
}

/** App 会用到的 pi 内置 provider。打包时其余 provider 的模型目录会被置空，
 *  所以这份清单同时决定「离线可选的模型表」范围。 */
export const PI_BUILTIN_PROVIDER_IDS = [
  "openai",
  "deepseek",
  "qwen-token-plan-cn",
  "qwen-token-plan-individual",
  "openrouter",
  "kimi-coding",
  "moonshotai-cn",
  "moonshotai",
  "minimax-cn",
  "minimax",
  "xiaomi",
  "xiaomi-token-plan-cn",
  "xiaomi-token-plan-sgp",
  "xiaomi-token-plan-ams",
  "zai-coding-cn",
  "zai",
] as const;

/** zai-cn 与 zai-intl 是同一批模型的自建通道，复用 pi 的 zai 模型表。 */
const PRESET_PROVIDER_IDS = [
  ...PI_BUILTIN_PROVIDER_IDS,
  "qwen-bailian",
  "volcengine-ark",
  "volcengine-coding",
  "volcengine-agent",
  "siliconflow",
  "tencent-hunyuan",
  "baidu-qianfan",
  "zai-cn",
  "zai-intl",
] as const;

function wrapProviderWithCustomModels(
  baseProvider: Provider,
  customModelIds?: readonly string[],
): Provider {
  if (!customModelIds || !customModelIds.length) return baseProvider;
  const existingModels = baseProvider.getModels();
  const existingIds = new Set(existingModels.map((m) => m.id));
  const template = existingModels[0];
  const addedModels: Model<Api>[] = [];

  for (const id of customModelIds) {
    const trimmed = id.trim();
    if (!trimmed || existingIds.has(trimmed)) continue;
    existingIds.add(trimmed);
    // 自定义模型借用第一个内置模型的能力元数据，只替换 id/name，避免伪造上下文窗口等参数。
    const model: Model<Api> = template
      ? {
          ...template,
          id: trimmed,
          name: trimmed,
        }
      : {
          id: trimmed,
          name: trimmed,
          api: "openai-completions",
          provider: baseProvider.id,
          baseUrl: baseProvider.baseUrl ?? "",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 32768,
          maxTokens: 4096,
        };
    addedModels.push(model);
  }

  if (!addedModels.length) return baseProvider;

  return {
    ...baseProvider,
    getModels: () => [...baseProvider.getModels(), ...addedModels],
    getAllModels: () =>
      baseProvider.getAllModels
        ? [...baseProvider.getAllModels(), ...addedModels]
        : [...baseProvider.getModels(), ...addedModels],
  };
}

function buildCustomProvider(
  config: CustomEndpointConfig,
  customModels?: readonly string[],
): Provider {
  const modelIds = new Set<string>();
  const initialId = config.modelId?.trim() || "custom-model";
  modelIds.add(initialId);

  if (customModels) {
    for (const m of customModels) {
      if (m?.trim()) modelIds.add(m.trim());
    }
  }

  const apiProtocol = config.api;
  const streamApi =
    apiProtocol === "openai-responses"
      ? openAIResponsesApi()
      : apiProtocol === "anthropic-messages"
        ? anthropicMessagesApi()
        : openAICompletionsApi();

  const models: Model<Api>[] = Array.from(modelIds).map((id) => ({
    id,
    name: id,
    api: apiProtocol,
    provider: "custom",
    baseUrl: config.baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32768,
    maxTokens: 4096,
    ...(apiProtocol === "openai-completions"
      ? {
          compat: {
            supportsDeveloperRole: false,
            supportsReasoningEffort: false,
            supportsStore: false,
            maxTokensField: "max_tokens",
          },
        }
      : {}),
  }));

  return createProvider({
    id: "custom",
    name: "Custom Compatible Gateway",
    baseUrl: config.baseUrl,
    auth: {
      apiKey: envApiKeyAuth("Custom Compatible API Key", [
        "CUSTOM_API_KEY",
        "LLM_API_KEY",
      ]),
    },
    models,
    api: streamApi,
  });
}

export function syncLuluModelsRegistry(
  models: MutableModels,
  envelope: ModelVaultEnvelope,
): void {
  for (const providerId of PRESET_PROVIDER_IDS) {
    const base = getPresetProvider(providerId);
    if (!base) continue;
    const customModels = [...(envelope.customModelsByProvider?.[providerId] ?? [])];
    if (envelope.active?.providerId === providerId && envelope.active.modelId) {
      customModels.push(envelope.active.modelId);
    }
    const wrapped = wrapProviderWithCustomModels(base, customModels);
    models.setProvider(wrapped);
  }

  if (envelope.custom?.baseUrl?.trim()) {
    const customModels = envelope.customModelsByProvider?.custom;
    const customProvider = buildCustomProvider(envelope.custom, customModels);
    models.setProvider(customProvider);
  } else {
    // 没有自定义端点时清除旧 provider，防止已删除的 baseUrl 继续出现在模型选择器。
    models.deleteProvider("custom");
  }
}

export function createLuluModelsRegistry(
  store: VaultCredentialStore,
  options?: { authContext?: AuthContext },
): MutableModels {
  registerLuluBundledOAuthFlows();
  const models = createModels({
    credentials: store,
    authContext: options?.authContext ?? {
      env: async () => undefined,
      fileExists: async () => false,
    },
  });

  const envelope = store.readEnvelope();
  syncLuluModelsRegistry(models, envelope);

  return models;
}
