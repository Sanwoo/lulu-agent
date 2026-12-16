import type { LlmBrandStatus, LlmCatalogSnapshot, LlmChannelStatus } from "../../../shared/protocol/models";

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
