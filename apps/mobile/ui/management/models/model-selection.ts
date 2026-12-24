import type { LlmBrandStatus, LlmCatalogSnapshot, LlmChannelStatus } from "../../../shared/protocol/models";

/** 索引栏默认推荐的服务商；其余收进「更多服务商」。 */
export const RECOMMENDED_BRANDS = ["deepseek", "openai", "qwen", "volcengine"] as const;

/** 当前品牌：显式选择优先，失效时回退到目录首个品牌。 */
export function selectedBrand(catalog: LlmCatalogSnapshot, brandId: string | undefined): LlmBrandStatus | undefined {
  return catalog.brands.find(brand => brand.brandId === brandId) ?? catalog.brands[0];
}

/** 未显式选择渠道时，优先落在品牌内当前生效的渠道，否则选首个渠道。 */
export function channelForBrand(brand: LlmBrandStatus, activeProviderId: string | undefined): LlmChannelStatus | undefined {
  return brand.channels.find(channel => channel.providerId === activeProviderId) ?? brand.channels[0];
}

/** 当前渠道：显式选择优先，其次按品牌回退规则选择。 */
export function selectedChannel(brand: LlmBrandStatus | undefined, providerId: string | undefined,
  activeProviderId: string | undefined): LlmChannelStatus | undefined {
  if (!brand) return undefined;
  return brand.channels.find(channel => channel.providerId === providerId)
    ?? channelForBrand(brand, activeProviderId);
}

export interface ModelBrandGroups {
  /** 已保存凭证或当前生效的服务商，始终展示 */
  configured: LlmBrandStatus[];
  /** 尚未配置的推荐服务商 */
  recommended: LlmBrandStatus[];
  /** 其余服务商，默认折叠 */
  others: LlmBrandStatus[];
}

/** 把服务商目录分成已配置、推荐、其他三组，避免索引栏一次平铺全部品牌。 */
export function groupModelBrands(catalog: LlmCatalogSnapshot): ModelBrandGroups {
  const activeBrandId = catalog.active?.brandId;
  const groups: ModelBrandGroups = { configured: [], recommended: [], others: [] };
  for (const brand of catalog.brands) {
    if (brand.configured || brand.brandId === activeBrandId) groups.configured.push(brand);
    else if ((RECOMMENDED_BRANDS as readonly string[]).includes(brand.brandId)) groups.recommended.push(brand);
    else groups.others.push(brand);
  }
  return groups;
}

export interface ModelFieldInput {
  isCustom: boolean;
  connected: boolean;
  advanced: boolean;
  modelCount: number;
  hasSavedOrDefaultModel: boolean;
}

export interface ModelFieldVisibility {
  /** 自定义兼容端点需要协议 Select、端点与默认模型 ID 作为主流程字段；内置服务商对应字段收进高级。 */
  showProtocolSelect: boolean;
  showEndpoint: boolean;
  showDefaultModelField: boolean;
  /** 未连接且没有已保存/默认模型时，模型 ID 必须作为主流程字段填写。 */
  showModelIdInAuth: boolean;
  /** 可用模型区底部的手动模型 ID 输入框。 */
  showManualModelInModels: boolean;
  showProtocolRecord: boolean;
  showBaseUrlRecord: boolean;
}

export function modelFieldVisibility({ isCustom, connected, advanced, modelCount, hasSavedOrDefaultModel }: ModelFieldInput): ModelFieldVisibility {
  const needsModelId = !isCustom && !connected && !hasSavedOrDefaultModel;
  return {
    showProtocolSelect: isCustom,
    showEndpoint: isCustom,
    showDefaultModelField: isCustom,
    showModelIdInAuth: needsModelId,
    showManualModelInModels: !needsModelId && (advanced || (connected && modelCount === 0)),
    showProtocolRecord: !isCustom && advanced,
    showBaseUrlRecord: !isCustom && advanced,
  };
}
