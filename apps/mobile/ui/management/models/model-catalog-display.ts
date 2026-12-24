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
  brands: Record<string, { label: Label; shortLabel: Label; keyUrl?: string }>;
  channels: Record<string, { label: Label; protocolLabel?: Label; hint?: Label }>;
} = {
  brands: {
    openai: { label: "OpenAI / ChatGPT", shortLabel: "OpenAI", keyUrl: "https://platform.openai.com/api-keys" },
    deepseek: { label: "DeepSeek", shortLabel: "DeepSeek", keyUrl: "https://platform.deepseek.com/api_keys" },
    qwen: { label: formatMessage("runtimeQwenBrand"), shortLabel: "Qwen", keyUrl: "https://bailian.console.aliyun.com/" },
    volcengine: { label: formatMessage("runtimeVolcengineBrand"), shortLabel: formatMessage("runtimeVolcengineShort"), keyUrl: "https://console.volcengine.com/ark" },
    siliconflow: { label: formatMessage("runtimeSiliconflowBrand"), shortLabel: formatMessage("runtimeSiliconflowShort"), keyUrl: "https://cloud.siliconflow.cn/account/ak" },
    openrouter: { label: "OpenRouter", shortLabel: "OpenRouter", keyUrl: "https://openrouter.ai/keys" },
    tencent: { label: formatMessage("runtimeTencentBrand"), shortLabel: formatMessage("runtimeTencentShort"), keyUrl: "https://console.cloud.tencent.com/hunyuan/api-key" },
    baidu: { label: formatMessage("runtimeBaiduBrand"), shortLabel: formatMessage("runtimeBaiduShort"), keyUrl: "https://console.bce.baidu.com/qianfan/ais/console/apiKey" },
    kimi: { label: "Kimi", shortLabel: "Kimi", keyUrl: "https://platform.moonshot.cn/console/api-keys" },
    minimax: { label: "MiniMax", shortLabel: "MiniMax", keyUrl: "https://platform.minimaxi.com/user-center/basic-information/interface-key" },
    xiaomi: { label: formatMessage("runtimeXiaomiMimo"), shortLabel: formatMessage("runtimeXiaomi"), keyUrl: "https://platform.xiaomimimo.com/" },
    zai: { label: formatMessage("runtimeZhipuZai"), shortLabel: formatMessage("runtimeZhipu"), keyUrl: "https://open.bigmodel.cn/usercenter/apikeys" },
    custom: { label: formatMessage("runtimeCompatibleApi"), shortLabel: formatMessage("runtimeCompatible") },
  },
  channels: {
    openai: { label: formatMessage("runtimeOfficialApiChatgptSubscription"), protocolLabel: "OpenAI Responses", hint: formatMessage("runtimeModelHintOpenai") },
    deepseek: { label: formatMessage("runtimeDeepseekOfficialApi"), protocolLabel: "OpenAI Chat Completions" },
    "qwen-token-plan-cn": { label: formatMessage("runtimeTokenPlanChina"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintQwen") },
    "qwen-token-plan-individual": { label: formatMessage("runtimeTokenPlanIndividual"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintQwen") },
    "qwen-bailian": { label: formatMessage("runtimeBailianPayAsYouGo"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintQwenBailian") },
    "volcengine-ark": { label: formatMessage("runtimeVolcenginePayAsYouGo"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintVolcengineArk") },
    "volcengine-coding": { label: formatMessage("runtimeVolcengineCodingPlan"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintVolcengine") },
    "volcengine-agent": { label: formatMessage("runtimeVolcengineAgentPlan"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintVolcengine") },
    siliconflow: { label: formatMessage("runtimeSiliconflowAggregatedApi"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintSiliconflow") },
    openrouter: { label: formatMessage("runtimeOpenrouterAggregatedApi"), protocolLabel: "OpenAI Chat Completions / Anthropic Messages" },
    "tencent-hunyuan": { label: formatMessage("runtimeTencentCompatibleApi"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintTencentHunyuan") },
    "baidu-qianfan": { label: formatMessage("runtimeBaiduCompatibleApi"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintBaiduQianfan") },
    "kimi-coding": { label: formatMessage("runtimeKimiCodeSubscription"), protocolLabel: "OpenAI Chat Completions" },
    "moonshotai-cn": { label: formatMessage("runtimeMoonshotPlatformChina"), protocolLabel: "OpenAI Chat Completions" },
    moonshotai: { label: formatMessage("runtimeMoonshotPlatformGlobal"), protocolLabel: "OpenAI Chat Completions" },
    "minimax-cn": { label: formatMessage("runtimeChinaMinimaxicom"), protocolLabel: "Anthropic Messages" },
    minimax: { label: formatMessage("runtimeGlobalMinimaxio"), protocolLabel: "Anthropic Messages" },
    xiaomi: { label: formatMessage("runtimePayasyougoApi"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintXiaomi") },
    "xiaomi-token-plan-cn": { label: formatMessage("runtimeTokenPlanChina"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintXiaomi") },
    "xiaomi-token-plan-sgp": { label: formatMessage("runtimeTokenPlanSingapore"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintXiaomi") },
    "xiaomi-token-plan-ams": { label: formatMessage("runtimeTokenPlanEurope"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintXiaomi") },
    "zai-cn": { label: formatMessage("runtimeStandardApiChinaBigmodel"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintZai") },
    "zai-intl": { label: formatMessage("runtimeStandardApiGlobalZai"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintZai") },
    "zai-coding-cn": { label: formatMessage("runtimeCodingPlanChina"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintZai") },
    zai: { label: formatMessage("runtimeCodingPlanGlobal"), protocolLabel: "OpenAI Chat Completions", hint: formatMessage("runtimeModelHintZai") },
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
          const hint = channelLabels?.hint ?? channel.hint;
          return {
            ...channel,
            protocolLabel: translateMessage(channelLabels?.protocolLabel ?? channel.protocolLabel),
            label: translateMessage(channelLabels?.label ?? channel.label),
            hint: hint ? translateMessage(hint) : undefined,
            modelsError: translateMessage(channel.modelsError ?? ""),
          };
        }),
      };
    }),
  };
}
