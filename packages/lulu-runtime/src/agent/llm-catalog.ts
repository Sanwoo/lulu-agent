import type { AuthType } from "@earendil-works/pi-ai";

/** 目录里的品牌与渠道信息，以及它们对应的固定 base URL。 */
/** 内置品牌标识；`custom` 表示用户自行填写的兼容端点。 */
export type LlmBrandId =
  | "openai"
  | "deepseek"
  | "qwen"
  | "volcengine"
  | "siliconflow"
  | "openrouter"
  | "tencent"
  | "baidu"
  | "kimi"
  | "minimax"
  | "xiaomi"
  | "zai"
  | "custom";

export type CompatibleApiProtocol =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages";

export interface LlmChannelSpec {
  providerId: string;
  label: string;
  baseUrl: string;
  protocolLabel: string;
  authTypes: readonly AuthType[];
  defaultModelId: string;
  hint?: string;
}

export interface LlmBrandSpec {
  brandId: LlmBrandId;
  label: string;
  shortLabel: string;
  channels: readonly LlmChannelSpec[];
}

export const LLM_PROVIDER_CATALOG: readonly LlmBrandSpec[] = [
  {
    brandId: "openai",
    label: "OpenAI / ChatGPT",
    shortLabel: "OpenAI",
    channels: [
      {
        providerId: "openai",
        label: "官方 API / ChatGPT 订阅",
        baseUrl: "https://api.openai.com/v1",
        protocolLabel: "OpenAI Responses",
        authTypes: ["oauth", "api_key"],
        defaultModelId: "gpt-5.4",
      },
    ],
  },
  {
    brandId: "deepseek",
    label: "DeepSeek",
    shortLabel: "DeepSeek",
    channels: [
      {
        providerId: "deepseek",
        label: "官方 API (OpenAI 兼容)",
        baseUrl: "https://api.deepseek.com",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "deepseek-v4-pro",
      },
    ],
  },
  {
    brandId: "qwen",
    label: "Qwen / 阿里云百炼",
    shortLabel: "Qwen",
    channels: [
      {
        providerId: "qwen-token-plan-cn",
        label: "Token Plan (国内)",
        baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "qwen3.8-flash",
      },
      {
        providerId: "qwen-token-plan-individual",
        label: "Token Plan (个人国际)",
        baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "qwen3.8-flash",
      },
      {
        providerId: "qwen-bailian",
        label: "百炼按量 API（手动填写模型 ID）",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "",
        hint: "百炼按量与 Token Plan 的地址和用途不同；模型 ID 由账号可用列表决定。",
      },
    ],
  },
  {
    brandId: "volcengine",
    label: "火山方舟 / 豆包",
    shortLabel: "火山",
    channels: [
      {
        providerId: "volcengine-ark",
        label: "普通按量推理（手动填写模型 ID）",
        baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "",
        hint: "火山按量、Coding Plan 与 Agent Plan 是不同计费地址，不能靠改 URL 混用。",
      },
      {
        providerId: "volcengine-coding",
        label: "Coding Plan（手动填写模型 ID）",
        baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "",
      },
      {
        providerId: "volcengine-agent",
        label: "Agent Plan（手动填写模型 ID）",
        baseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "",
      },
    ],
  },
  {
    brandId: "siliconflow",
    label: "硅基流动",
    shortLabel: "硅基",
    channels: [
      {
        providerId: "siliconflow",
        label: "聚合 API（手动填写模型 ID）",
        baseUrl: "https://api.siliconflow.cn/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "",
        hint: "一个 Key 覆盖多个模型；按模型实际能力选择是否支持工具与图片。",
      },
    ],
  },
  {
    brandId: "openrouter",
    label: "OpenRouter",
    shortLabel: "OpenRouter",
    channels: [
      {
        providerId: "openrouter",
        label: "聚合 API",
        baseUrl: "https://openrouter.ai/api/v1",
        protocolLabel: "OpenAI Chat Completions / Anthropic Messages",
        authTypes: ["api_key"],
        defaultModelId: "~anthropic/claude-sonnet-latest",
      },
    ],
  },
  {
    brandId: "tencent",
    label: "腾讯混元",
    shortLabel: "混元",
    channels: [
      {
        providerId: "tencent-hunyuan",
        label: "OpenAI 兼容接口（手动填写模型 ID）",
        baseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "",
        hint: "混元按量与套餐共用此兼容地址，额度由腾讯云账号侧控制。",
      },
    ],
  },
  {
    brandId: "baidu",
    label: "百度千帆",
    shortLabel: "千帆",
    channels: [
      {
        providerId: "baidu-qianfan",
        label: "v2 OpenAI 兼容接口（手动填写模型 ID）",
        baseUrl: "https://qianfan.baidubce.com/v2",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "",
        hint: "千帆 v2 与旧版 AK/SK 签名接口不同；这里只接受 API Key。",
      },
    ],
  },
  {
    brandId: "kimi",
    label: "Kimi",
    shortLabel: "Kimi",
    channels: [
      {
        providerId: "kimi-coding",
        label: "Kimi Code (会员订阅)",
        baseUrl: "https://api.kimi.com/coding/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["oauth", "api_key"],
        defaultModelId: "k3.1-pro",
      },
      {
        providerId: "moonshotai-cn",
        label: "Moonshot 开放平台 (国内)",
        baseUrl: "https://api.moonshot.cn/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "kimi-k3.1-pro",
      },
      {
        providerId: "moonshotai",
        label: "Moonshot 开放平台 (国际)",
        baseUrl: "https://api.moonshot.ai/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "kimi-k3.1-pro",
      },
    ],
  },
  {
    brandId: "minimax",
    label: "MiniMax",
    shortLabel: "MiniMax",
    channels: [
      {
        providerId: "minimax-cn",
        label: "国内站 (minimaxi.com)",
        baseUrl: "https://api.minimaxi.com/anthropic",
        protocolLabel: "Anthropic Messages",
        authTypes: ["api_key"],
        defaultModelId: "MiniMax-M3.1-Flash",
      },
      {
        providerId: "minimax",
        label: "国际站 (minimax.io)",
        baseUrl: "https://api.minimax.io/anthropic",
        protocolLabel: "Anthropic Messages",
        authTypes: ["api_key"],
        defaultModelId: "MiniMax-M3.1-Flash",
      },
    ],
  },
  {
    brandId: "xiaomi",
    label: "小米 MiMo",
    shortLabel: "小米",
    channels: [
      {
        providerId: "xiaomi",
        label: "普通按量 API",
        baseUrl: "https://api.xiaomimimo.com/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "mimo-v2.6-flash",
      },
      {
        providerId: "xiaomi-token-plan-cn",
        label: "Token Plan (国内)",
        baseUrl: "https://token-plan-cn.xiaomimimo.com/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "mimo-v2.6-flash",
      },
      {
        providerId: "xiaomi-token-plan-sgp",
        label: "Token Plan (新加坡)",
        baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "mimo-v2.6-flash",
      },
      {
        providerId: "xiaomi-token-plan-ams",
        label: "Token Plan (欧洲)",
        baseUrl: "https://token-plan-ams.xiaomimimo.com/v1",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "mimo-v2.6-flash",
      },
    ],
  },
  {
    brandId: "zai",
    label: "智谱 / Z.AI",
    shortLabel: "智谱",
    channels: [
      {
        providerId: "zai-cn",
        label: "标准 API (国内 BigModel)",
        baseUrl: "https://open.bigmodel.cn/api/paas/v4",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "glm-5.3-flash",
      },
      {
        providerId: "zai-intl",
        label: "标准 API (国际 Z.AI)",
        baseUrl: "https://api.z.ai/api/paas/v4",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "glm-5.3-flash",
      },
      {
        providerId: "zai-coding-cn",
        label: "Coding Plan 专属 (国内)",
        baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "glm-5.3-flash",
      },
      {
        providerId: "zai",
        label: "Coding Plan 专属 (国际)",
        baseUrl: "https://api.z.ai/api/coding/paas/v4",
        protocolLabel: "OpenAI Chat Completions",
        authTypes: ["api_key"],
        defaultModelId: "glm-5.3-flash",
      },
    ],
  },
  {
    brandId: "custom",
    label: "+ 兼容 API",
    shortLabel: "兼容",
    channels: [
      {
        providerId: "custom",
        label: "自定义兼容端点",
        baseUrl: "",
        protocolLabel: "可切换协议",
        authTypes: ["api_key"],
        defaultModelId: "",
      },
    ],
  },
] as const;

const KNOWN_PROVIDER_BASE_URLS = new Map<string, string>();
for (const brand of LLM_PROVIDER_CATALOG) {
  for (const channel of brand.channels) {
    if (channel.baseUrl) {
      KNOWN_PROVIDER_BASE_URLS.set(channel.providerId, channel.baseUrl);
    }
  }
}

export function resolveProviderBaseUrl(providerId?: string): string | undefined {
  if (!providerId) return undefined;
  return KNOWN_PROVIDER_BASE_URLS.get(providerId);
}


export interface CustomEndpointConfig {
  api: CompatibleApiProtocol;
  baseUrl: string;
  modelId: string;
}
