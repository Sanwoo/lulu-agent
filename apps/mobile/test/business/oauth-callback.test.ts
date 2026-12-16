import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { OAuthCallbackServer } from "../../../../packages/node-compat/src/vendor/mobile-oauth.js";
import { installOAuthCallbackBridge, OAUTH_REDIRECT_URL } from "../../quickjs-host/adapters/oauth-callback.js";

describe("mobile OAuth callback bridge", () => {
  it("resolves a pending sign-in from the app deep link and ignores other URLs", async () => {
    const bridge = installOAuthCallbackBridge();
    const server = await OAuthCallbackServer.listen({ timeoutMs: 2_000 });
    try {
      assert.equal(server.redirectUrl, OAUTH_REDIRECT_URL);
      const waited = server.waitForCallback("state-1");
      bridge.deliver("lulu://oauth/other?code=wrong&state=state-1");
      bridge.deliver("https://example.com/callback?code=wrong&state=state-1");
      bridge.deliver("lulu://oauth/callback?code=code-1&state=state-1");
      assert.deepEqual(await waited, { code: "code-1", state: "state-1" });
    } finally {
      await server.close();
      bridge.close();
    }
  });

  it("rejects a pending callback when no deep link arrives in time", async () => {
    const bridge = installOAuthCallbackBridge();
    const server = await OAuthCallbackServer.listen({ timeoutMs: 20 });
    try {
      await assert.rejects(server.waitForCallback("state-1"), /OAuth callback timed out/);
    } finally {
      await server.close();
      bridge.close();
    }
  });

  it("rejects pending callbacks when the sign-in closes", async () => {
    const bridge = installOAuthCallbackBridge();
    const server = await OAuthCallbackServer.listen();
    const waited = server.waitForCallback("state-1");
    await server.close();
    await assert.rejects(waited, /OAuth callback closed/);
    bridge.close();
  });

  it("requires an installed adapter", async () => {
    const bridge = installOAuthCallbackBridge();
    bridge.close();
    await assert.rejects(OAuthCallbackServer.listen(), /native deep-link adapter/);
  });
});
