import assert from "node:assert/strict";
import { test } from "node:test";
import { LLM_PROVIDER_CATALOG } from "@lulu/runtime/agent/llm-providers";
import { runtimeZh } from "../../shared/i18n/runtime-catalog.js";
import { MODEL_LABELS } from "../../ui/management/models/model-catalog-display.js";

function assertLabel(uiLabel: string, catalogLabel: string) {
  if (uiLabel.startsWith("@lulu:")) {
    const key = uiLabel.slice("@lulu:".length) as keyof typeof runtimeZh;
    assert.equal(runtimeZh[key], catalogLabel, `missing or drifted translation ${uiLabel}`);
    return;
  }
  assert.equal(uiLabel, catalogLabel);
}

test("model display labels cover the runtime catalog instead of drifting", () => {
  for (const brand of LLM_PROVIDER_CATALOG) {
    const labels = MODEL_LABELS.brands[brand.brandId];
    assert.ok(labels, `missing UI brand ${brand.brandId}`);
    assertLabel(labels.label, brand.label);
    assertLabel(labels.shortLabel, brand.shortLabel);
    for (const channel of brand.channels) {
      const channelLabels = MODEL_LABELS.channels[channel.providerId];
      assert.ok(channelLabels, `missing UI channel ${channel.providerId}`);
      assertLabel(channelLabels.label, channel.label);
      if (channelLabels.protocolLabel) assertLabel(channelLabels.protocolLabel, channel.protocolLabel);
      if (channel.hint) {
        assert.ok(channelLabels.hint, `missing UI hint ${channel.providerId}`);
        assertLabel(channelLabels.hint, channel.hint);
      }
    }
  }
});
