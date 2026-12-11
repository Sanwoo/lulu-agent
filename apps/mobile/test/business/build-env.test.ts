import assert from "node:assert/strict";
import { test } from "node:test";
import { loadRuntimeVariables, pickBuildVariables } from "../../scripts/build-env.mjs";

const langfuse = {
  LULU_DEBUG_TELEMETRY: "1",
  LANGFUSE_BASE_URL: "http://localhost:3000",
  LANGFUSE_PUBLIC_KEY: "test-public",
  LANGFUSE_SECRET_KEY: "test-secret",
};

test("release bundles never carry Langfuse credentials", () => {
  const variables = loadRuntimeVariables({ release: true, values: langfuse });
  assert.equal(variables.LANGFUSE_BASE_URL, "");
  assert.equal(variables.LANGFUSE_PUBLIC_KEY, "");
  assert.equal(variables.LANGFUSE_SECRET_KEY, "");
});

test("development bundles inject Langfuse credentials only when explicitly enabled", () => {
  const enabled = loadRuntimeVariables({ release: false, values: langfuse });
  assert.equal(enabled.LANGFUSE_BASE_URL, "http://localhost:3000");
  assert.equal(enabled.LANGFUSE_PUBLIC_KEY, "test-public");
  assert.equal(enabled.LANGFUSE_SECRET_KEY, "test-secret");

  const disabled = loadRuntimeVariables({ release: false, values: { ...langfuse, LULU_DEBUG_TELEMETRY: "0" } });
  assert.equal(disabled.LANGFUSE_SECRET_KEY, "");
});

test("runtime defaults survive when the environment is empty", () => {
  const variables = loadRuntimeVariables({ release: false, values: {} });
  assert.equal(variables.VOICE_PROVIDER, "doubao");
  assert.equal(variables.LANGFUSE_BASE_URL, "");
});

test("only toolchain variables reach build tools", () => {
  const picked = pickBuildVariables({
    ANDROID_HOME: "/sdk",
    ANDROID_SDK_ROOT: "/legacy-sdk",
    JAVA_HOME: "/jdk",
    LANGFUSE_SECRET_KEY: "test-secret",
    VOICE_PROVIDER: "openai",
  });
  assert.deepEqual(picked, { ANDROID_HOME: "/sdk", JAVA_HOME: "/jdk" });
});
