import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

/** Toolchain variables that may travel from `.env` into Xcode/Gradle/Cargo. */
const buildNames = [
  "ANDROID_HOME",
  "ANDROID_NDK_HOME",
  "JAVA_HOME",
  "IOS_DEVELOPMENT_TEAM",
  "LULU_BUNDLE_CODEX",
];

/** Only toolchain variables reach build tools; model/voice keys stay private. */
export function pickBuildVariables(config) {
  return Object.fromEntries(
    buildNames
      .filter((name) => typeof config[name] === "string")
      .map((name) => [name, config[name]]),
  );
}

export function loadBuildVariables() {
  return pickBuildVariables(readEnvironment());
}

/** `.env` values, overridden by variables exported in the current shell. */
function readEnvironment() {
  const file = resolve(import.meta.dirname, "../../../.env");
  return {
    ...(existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {}),
    ...process.env,
  };
}

/**
 * Runtime values are inlined into the business bundle as literals.
 *
 * Langfuse credentials are a server-side secret, so they are only bundled when a
 * developer explicitly opts in (`LULU_DEBUG_TELEMETRY=1`) *and* the entry command
 * marks the build as a development build. Release bundles stay identical no matter
 * what the local `.env` holds.
 *
 * @param {{ release?: boolean, values?: Record<string, string | undefined> }} [options]
 */
export function loadRuntimeVariables({ release = true, values } = {}) {
  const config = values ?? readEnvironment();
  const telemetry = config.LULU_DEBUG_TELEMETRY === "1" && !release;
  return {
    VOICE_PROVIDER: config.VOICE_PROVIDER || "doubao",
    LANGFUSE_BASE_URL: telemetry ? config.LANGFUSE_BASE_URL || "" : "",
    LANGFUSE_PUBLIC_KEY: telemetry ? config.LANGFUSE_PUBLIC_KEY || "" : "",
    LANGFUSE_SECRET_KEY: telemetry ? config.LANGFUSE_SECRET_KEY || "" : "",
  };
}
