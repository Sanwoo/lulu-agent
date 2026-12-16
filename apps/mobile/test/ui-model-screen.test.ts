import assert from "node:assert/strict";
import { test } from "node:test";
import type { LlmBrandId } from "@lulu/runtime/agent/llm-providers";
import type { LlmCatalogSnapshot, LlmChannelStatus } from "../shared/protocol/models";
import { fieldRevealOffset } from "../ui/management/models/field-reveal";
import { channelForBrand, selectedBrand, selectedChannel } from "../ui/management/models/model-selection";

function channel(providerId: string): LlmChannelStatus {
  return {
    providerId, label: providerId, baseUrl: `https://${providerId}.example`, protocolLabel: "OpenAI Chat Completions",
    authTypes: ["api_key"], defaultModelId: "", hasApiKey: false, hasOAuth: false, oauthExpiresAt: null, models: [],
  };
}

function catalog(): LlmCatalogSnapshot {
  const brand = (brandId: LlmBrandId, providers: string[]) => ({
    brandId, label: brandId, shortLabel: brandId, configured: false,
    channels: providers.map(channel),
  });
  return {
    brands: [brand("openai", ["openai"]), brand("xiaomi", ["xiaomi", "xiaomi-token-plan-cn", "xiaomi-token-plan-sgp", "xiaomi-token-plan-ams"])],
    active: null,
    custom: { api: "openai-completions", baseUrl: "", modelId: "" },
  };
}

test("selected brand falls back to the first catalog brand", () => {
  const snapshot = catalog();
  assert.equal(selectedBrand(snapshot, "xiaomi")?.brandId, "xiaomi");
  assert.equal(selectedBrand(snapshot, "missing")?.brandId, "openai");
  assert.equal(selectedBrand(snapshot, undefined)?.brandId, "openai");
});

test("selected channel prefers explicit choice, then the brand's active channel, then the first", () => {
  const xiaomi = catalog().brands[1];
  assert.equal(selectedChannel(xiaomi, "xiaomi-token-plan-ams", "xiaomi-token-plan-cn")?.providerId, "xiaomi-token-plan-ams");
  assert.equal(selectedChannel(xiaomi, "stale", "xiaomi-token-plan-cn")?.providerId, "xiaomi-token-plan-cn");
  assert.equal(selectedChannel(xiaomi, undefined, "openai")?.providerId, "xiaomi");
  assert.equal(selectedChannel(undefined, "openai", "openai"), undefined);
});

test("switching brand lands on its active channel or its first channel", () => {
  const snapshot = catalog();
  assert.equal(channelForBrand(snapshot.brands[1], "xiaomi-token-plan-ams")?.providerId, "xiaomi-token-plan-ams");
  assert.equal(channelForBrand(snapshot.brands[0], "xiaomi-token-plan-cn")?.providerId, "openai");
  assert.equal(channelForBrand(snapshot.brands[0], undefined)?.providerId, "openai");
});

test("field reveal leaves fully visible inputs alone", () => {
  assert.equal(fieldRevealOffset({ top: 200, height: 44, visibleTop: 0, viewport: 300 }), undefined);
  assert.equal(fieldRevealOffset({ top: 200, height: 44, visibleTop: 0, viewport: 0 }), undefined);
});

test("field reveal scrolls just enough to show the input and its label", () => {
  assert.equal(fieldRevealOffset({ top: 300, height: 44, visibleTop: 0, viewport: 300 }), 60);
  assert.equal(fieldRevealOffset({ top: 100, height: 44, visibleTop: 150, viewport: 300 }), 60);
  assert.equal(fieldRevealOffset({ top: 10, height: 44, visibleTop: 0, viewport: 300 }), 0);
});

test("field reveal fits label and input into a tight viewport", () => {
  assert.equal(fieldRevealOffset({ top: 180, height: 44, visibleTop: 0, viewport: 81 }), 149);
});

test("field reveal drops the label when the viewport is too short and pins the input top", () => {
  assert.equal(fieldRevealOffset({ top: 180, height: 44, visibleTop: 0, viewport: 50 }), 177);
  assert.equal(fieldRevealOffset({ top: 180, height: 44, visibleTop: 0, viewport: 38 }), 180);
  assert.equal(fieldRevealOffset({ top: 180, height: 44, visibleTop: 180, viewport: 38 }), undefined);
});
