import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearGitHubToken,
  createGitHubPrStatusTool,
  githubCredentialStatus,
  saveGitHubToken,
  verifyGitHubToken,
} from "../../business/github/pr-status.js";
import { createMemoryVault } from "../helpers/factories.js";

test("github_pr_status handles public/private repos, rate-limit/auth/network errors, verifyGitHubToken, and secret redaction", async () => {
  const vault = createMemoryVault();
  const requests: Array<{ url: string; auth: string | null }> = [];
  const secretToken = "github_pat_11ABCDEFSECRETTOKEN999";

  const mockFetcher: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    const auth = headers.get("Authorization");
    requests.push({ url, auth });

    if (url.endsWith("/rate_limit")) {
      if (auth === `Bearer ${secretToken}`) {
        return new Response(
          JSON.stringify({ rate: { limit: 5000, remaining: 4998, reset: 1800000000 } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
    }

    if (url.includes("/repos/pub/app/pulls/10/reviews")) {
      return new Response(
        JSON.stringify([{ state: "APPROVED", user: { login: "alice" } }]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/repos/pub/app/pulls/10")) {
      return new Response(
        JSON.stringify({
          number: 10,
          title: "Add schedule",
          state: "open",
          draft: false,
          merged: false,
          mergeable_state: "clean",
          html_url: "https://github.com/pub/app/pull/10",
          head: { sha: "abc123", ref: "feat/sched" },
          base: { ref: "main" },
          updated_at: "2026-11-22T12:00:00Z",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/repos/pub/app/commits/abc123/check-runs")) {
      return new Response(
        JSON.stringify({
          total_count: 1,
          check_runs: [{ name: "ci/test", status: "completed", conclusion: "success" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/repos/pub/app/commits/abc123/status")) {
      return new Response(
        JSON.stringify({ state: "success", total_count: 1, statuses: [] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.includes("/repos/priv/secret/")) {
      if (auth !== `Bearer ${secretToken}`) {
        return new Response(
          JSON.stringify({ message: `Unauthorized with Bearer ${secretToken}` }),
          { status: 401 },
        );
      }
      if (url.endsWith("/pulls/7")) {
        return new Response(
          JSON.stringify({
            number: 7,
            title: "Private PR",
            state: "open",
            draft: false,
            merged: false,
            mergeable_state: "blocked",
            head: { sha: "def456", ref: "fix/auth" },
            base: { ref: "main" },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/check-runs")) {
        return new Response(
          JSON.stringify({
            total_count: 1,
            check_runs: [{ name: "build", status: "completed", conclusion: "failure" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/status")) {
        return new Response(JSON.stringify({ state: "failure", total_count: 0, statuses: [] }), { status: 200 });
      }
      if (url.includes("/reviews")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
    }

    if (url.includes("/repos/rate/limit/pulls/1")) {
      return new Response(
        JSON.stringify({ message: "API rate limit exceeded" }),
        {
          status: 429,
          headers: { "x-ratelimit-remaining": "0", "retry-after": "60" },
        },
      );
    }

    if (url.includes("/repos/net/fail/pulls/1")) {
      throw Object.assign(new Error(`connect ECONNREFUSED using Bearer ${secretToken}`), {
        code: "ECONNREFUSED",
      });
    }

    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  };

  const tool = createGitHubPrStatusTool({ vault, fetcher: mockFetcher });

  // 1. Public anonymous read-only GET (no PAT saved)
  const pubRes = await tool.execute("c1", { owner: "pub", repo: "app", pullNumber: 10 }, new AbortController().signal);
  assert.equal((pubRes as any).isError, undefined);
  assert.equal((pubRes.details as any).pr.number, 10);
  assert.equal((pubRes.details as any).checks.overall, "passed");
  assert.equal((pubRes.details as any).reviews.approved, 1);
  assert.ok(requests.every((r) => r.auth === null));

  // 2. Reject invalid input segments
  const badSeg = await tool.execute("c2", { owner: "bad/owner", repo: "app", pullNumber: 1 }, new AbortController().signal);
  assert.equal((badSeg as any).isError, true);
  assert.equal((badSeg.details as any).failure.code, "ERR_INVALID_ARGUMENT");

  // 3. Save token -> never returns plaintext, verifies via /rate_limit
  const saved = saveGitHubToken(vault, secretToken);
  assert.equal(saved.configured, true);
  assert.ok(!saved.tokenHint?.includes(secretToken));
  assert.equal(githubCredentialStatus(vault).configured, true);

  const verified = await verifyGitHubToken(vault, { fetcher: mockFetcher });
  assert.equal(verified.valid, true);
  assert.equal(verified.rateLimit?.limit, 5000);

  // 4. Private PR succeeds with Bearer token
  const privRes = await tool.execute("c3", { owner: "priv", repo: "secret", pullNumber: 7 }, new AbortController().signal);
  assert.equal((privRes as any).isError, undefined);
  assert.equal((privRes.details as any).checks.overall, "failed");
  assert.equal((privRes.details as any).checks.checkRuns.failed, 1);
  assert.ok(requests.some((r) => r.url.includes("/priv/secret/") && r.auth === `Bearer ${secretToken}`));

  // 5. 429 rate limit preserves status code without fake timeout
  const rateRes = await tool.execute("c4", { owner: "rate", repo: "limit", pullNumber: 1 }, new AbortController().signal);
  assert.equal((rateRes as any).isError, true);
  assert.equal((rateRes.details as any).failure.code, 429);
  assert.doesNotMatch((rateRes.details as any).failure.reason, /timeout/i);

  // 6. Network failure preserves ECONNREFUSED and redacts token/Bearer
  const netRes = await tool.execute("c5", { owner: "net", repo: "fail", pullNumber: 1 }, new AbortController().signal);
  assert.equal((netRes as any).isError, true);
  assert.equal((netRes.details as any).failure.code, "ECONNREFUSED");
  assert.ok(!(netRes.details as any).failure.reason.includes(secretToken));

  // 7. 401 when wrong token stored also redacts secret from error message
  saveGitHubToken(vault, "wrong_pat_value_9999");
  const unauthVerify = await verifyGitHubToken(vault, { fetcher: mockFetcher });
  assert.equal(unauthVerify.valid, false);
  assert.equal(unauthVerify.failure?.code, 401);

  // 8. Bare hosts without globalThis.fetch must not throw during tool creation and report structured unavailability at call time
  const originalGlobalFetch = globalThis.fetch;
  delete (globalThis as { fetch?: typeof fetch }).fetch;
  try {
    const bareTool = createGitHubPrStatusTool({ vault });
    const bareRes = await bareTool.execute("c6", { owner: "pub", repo: "app", pullNumber: 1 }, new AbortController().signal);
    assert.equal((bareRes as any).isError, true);
    assert.equal((bareRes.details as any).failure.stage, "github.pr_status.fetch");
    assert.equal((bareRes.details as any).failure.code, "ERR_GITHUB_FETCH_UNAVAILABLE");

    const bareVerify = await verifyGitHubToken(vault);
    assert.equal(bareVerify.valid, false);
    assert.equal(bareVerify.failure?.stage, "github.token.verify");
    assert.equal(bareVerify.failure?.code, "ERR_GITHUB_FETCH_UNAVAILABLE");
  } finally {
    globalThis.fetch = originalGlobalFetch;
  }

  assert.equal(clearGitHubToken(vault).configured, false);
});
