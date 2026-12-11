import type { LlmCatalogSnapshot } from "../../../shared/protocol/models";
import { formatMessage } from "../../../shared/i18n/messages";

/**
 * Display labels for the runtime model catalog.
 *
 * The runtime owns provider ids, base URLs, protocols, auth types and default
 * models. The UI only needs to know how to label them; keeping the rest out of
 * this file prevents the two catalogs from drifting.
 */
type Label = string; // literal text or a `@lulu:key` wire message

export const MODEL_LABELS: {
  brands: Record<string, { label: Label; shortLabel: Label }>;
  channels: Record<string, { label: Label; protocolLabel?: Label }>;
} = {
  brands: {
    openai: { label: "OpenAI / ChatGPT", shortLabel: "OpenAI" },
    deepseek: { label: "DeepSeek", shortLabel: "DeepSeek" },
    qwen: { label: formatMessage("runtimeQwenBrand"), shortLabel: "Qwen" },
    volcengine: { label: formatMessage("runtimeVolcengineBrand"), shortLabel: formatMessage("runtimeVolcengineShort") },
    siliconflow: { label: formatMessage("runtimeSiliconflowBrand"), shortLabel: formatMessage("runtimeSiliconflowShort") },
    openrouter: { label: "OpenRouter", shortLabel: "OpenRouter" },
    tencent: { label: formatMessage("runtimeTencentBrand"), shortLabel: formatMessage("runtimeTencentShort") },
    baidu: { label: formatMessage("runtimeBaiduBrand"), shortLabel: formatMessage("runtimeBaiduShort") },
    kimi: { label: "Kimi", shortLabel: "Kimi" },
    minimax: { label: "MiniMax", shortLabel: "MiniMax" },
    xiaomi: { label: formatMessage("runtimeXiaomiMimo"), shortLabel: formatMessage("runtimeXiaomi") },
    zai: { label: formatMessage("runtimeZhipuZai"), shortLabel: formatMessage("runtimeZhipu") },
    custom: { label: formatMessage("runtimeCompatibleApi"), shortLabel: formatMessage("runtimeCompatible") },
  },
  channels: {
    openai: { label: formatMessage("runtimeOfficialApiChatgptSubscription"), protocolLabel: "OpenAI Responses" },
    deepseek: { label: formatMessage("runtimeDeepseekOfficialApi"), protocolLabel: "OpenAI Chat Completions" },
    "qwen-token-plan-cn": { label: formatMessage("runtimeTokenPlanChina"), protocolLabel: "OpenAI Chat Completions" },
    "qwen-token-plan-individual": { label: formatMessage("runtimeTokenPlanIndividual"), protocolLabel: "OpenAI Chat Completions" },
    "qwen-bailian": { label: formatMessage("runtimeBailianPayAsYouGo"), protocolLabel: "OpenAI Chat Completions" },
    "volcengine-ark": { label: formatMessage("runtimeVolcenginePayAsYouGo"), protocolLabel: "OpenAI Chat Completions" },
    "volcengine-coding": { label: formatMessage("runtimeVolcengineCodingPlan"), protocolLabel: "OpenAI Chat Completions" },
    "volcengine-agent": { label: formatMessage("runtimeVolcengineAgentPlan"), protocolLabel: "OpenAI Chat Completions" },
    siliconflow: { label: formatMessage("runtimeSiliconflowAggregatedApi"), protocolLabel: "OpenAI Chat Completions" },
    openrouter: { label: formatMessage("runtimeOpenrouterAggregatedApi"), protocolLabel: "OpenAI Chat Completions / Anthropic Messages" },
    "tencent-hunyuan": { label: formatMessage("runtimeTencentCompatibleApi"), protocolLabel: "OpenAI Chat Completions" },
    "baidu-qianfan": { label: formatMessage("runtimeBaiduCompatibleApi"), protocolLabel: "OpenAI Chat Completions" },
    "kimi-coding": { label: formatMessage("runtimeKimiCodeSubscription"), protocolLabel: "OpenAI Chat Completions" },
    "moonshotai-cn": { label: formatMessage("runtimeMoonshotPlatformChina"), protocolLabel: "OpenAI Chat Completions" },
    moonshotai: { label: formatMessage("runtimeMoonshotPlatformGlobal"), protocolLabel: "OpenAI Chat Completions" },
    "minimax-cn": { label: formatMessage("runtimeChinaMinimaxicom"), protocolLabel: "Anthropic Messages" },
    minimax: { label: formatMessage("runtimeGlobalMinimaxio"), protocolLabel: "Anthropic Messages" },
    xiaomi: { label: formatMessage("runtimePayasyougoApi"), protocolLabel: "OpenAI Chat Completions" },
    "xiaomi-token-plan-cn": { label: formatMessage("runtimeTokenPlanChina"), protocolLabel: "OpenAI Chat Completions" },
    "xiaomi-token-plan-sgp": { label: formatMessage("runtimeTokenPlanSingapore"), protocolLabel: "OpenAI Chat Completions" },
    "xiaomi-token-plan-ams": { label: formatMessage("runtimeTokenPlanEurope"), protocolLabel: "OpenAI Chat Completions" },
    "zai-cn": { label: formatMessage("runtimeStandardApiChinaBigmodel"), protocolLabel: "OpenAI Chat Completions" },
    "zai-intl": { label: formatMessage("runtimeStandardApiGlobalZai"), protocolLabel: "OpenAI Chat Completions" },
    "zai-coding-cn": { label: formatMessage("runtimeCodingPlanChina"), protocolLabel: "OpenAI Chat Completions" },
    zai: { label: formatMessage("runtimeCodingPlanGlobal"), protocolLabel: "OpenAI Chat Completions" },
    custom: { label: formatMessage("runtimeCustomCompatibleEndpoint"), protocolLabel: formatMessage("runtimeSelectableProtocol") },
  },
};

/** Resolves the labels the runtime sent against the display table. */
export function localizeModelCatalog(snapshot: LlmCatalogSnapshot, translateMessage: (message: string) => string): LlmCatalogSnapshot {
  return {
    ...snapshot,
    brands: snapshot.brands.map(brand => {
      const labels = MODEL_LABELS.brands[brand.brandId];
      return {
        ...brand,
        label: translateMessage(labels?.label ?? brand.label),
        shortLabel: translateMessage(labels?.shortLabel ?? brand.shortLabel),
        channels: brand.channels.map(channel => {
          const channelLabels = MODEL_LABELS.channels[channel.providerId];
          return {
            ...channel,
            protocolLabel: translateMessage(channelLabels?.protocolLabel ?? channel.protocolLabel),
            label: translateMessage(channelLabels?.label ?? channel.label),
            modelsError: translateMessage(channel.modelsError ?? ""),
          };
        }),
      };
    }),
  };
}
