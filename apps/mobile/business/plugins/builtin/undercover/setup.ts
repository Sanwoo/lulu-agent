import {
  UNDERCOVER_MAX_UNDERCOVER_COUNT,
  type UndercoverRulesConfig,
  type UndercoverSurfaceMode,
  type UndercoverWordLocale,
} from "../../../../shared/plugin-public/undercover.js";

export const UNDERCOVER_MIN_PLAYERS = 4;
export const UNDERCOVER_MAX_PLAYERS = 12;
export const UNDERCOVER_MIN_SPEECH_SECONDS = 15;
export const UNDERCOVER_MAX_SPEECH_SECONDS = 90;

export const DEFAULT_UNDERCOVER_RULES: UndercoverRulesConfig = {
  playerCount: 6,
  undercoverCount: 1,
  blankCount: 0,
  speechSeconds: 30,
  surfaceMode: "on_device",
  wordLocale: "zh-CN",
};

export function recommendedUndercoverRules(
  playerCount: number,
  preserve?: Partial<Pick<UndercoverRulesConfig, "surfaceMode" | "wordLocale" | "speechSeconds">>,
): UndercoverRulesConfig {
  const undercoverCount = playerCount >= 7 ? 2 : 1;
  const blankCount = playerCount >= 10 ? 1 : 0;
  return {
    ...DEFAULT_UNDERCOVER_RULES,
    playerCount,
    undercoverCount,
    blankCount,
    ...preserve,
  };
}

export type UndercoverRulesValidation =
  | { readonly valid: true }
  | {
      readonly valid: false;
      readonly stage: "validate_rules";
      readonly code: string;
      readonly reason: string;
    };

export function validateUndercoverRules(rules: UndercoverRulesConfig): UndercoverRulesValidation {
  const integerFields = [
    ["playerCount", rules.playerCount],
    ["undercoverCount", rules.undercoverCount],
    ["blankCount", rules.blankCount],
    ["speechSeconds", rules.speechSeconds],
  ] as const;
  for (const [field, value] of integerFields) {
    if (!Number.isInteger(value)) {
      return {
        valid: false,
        stage: "validate_rules",
        code: "ERR_UNDERCOVER_INVALID_RULES",
        reason: `${field} 必须是整数（当前 ${String(value)}）`,
      };
    }
  }
  if (rules.playerCount < UNDERCOVER_MIN_PLAYERS || rules.playerCount > UNDERCOVER_MAX_PLAYERS) {
    return {
      valid: false,
      stage: "validate_rules",
      code: "ERR_UNDERCOVER_INVALID_RULES",
      reason: `人数必须在 ${UNDERCOVER_MIN_PLAYERS}–${UNDERCOVER_MAX_PLAYERS} 人之间（当前 ${rules.playerCount} 人）`,
    };
  }
  if (rules.undercoverCount < 1 || rules.undercoverCount > UNDERCOVER_MAX_UNDERCOVER_COUNT) {
    return {
      valid: false,
      stage: "validate_rules",
      code: "ERR_UNDERCOVER_INVALID_RULES",
      reason: `卧底人数必须在 1–${UNDERCOVER_MAX_UNDERCOVER_COUNT} 人之间（当前 ${rules.undercoverCount} 人）`,
    };
  }
  if (rules.blankCount < 0 || rules.blankCount > 1) {
    return {
      valid: false,
      stage: "validate_rules",
      code: "ERR_UNDERCOVER_INVALID_RULES",
      reason: `白板人数只能是 0 或 1（当前 ${rules.blankCount} 人）`,
    };
  }
  if (rules.speechSeconds < UNDERCOVER_MIN_SPEECH_SECONDS || rules.speechSeconds > UNDERCOVER_MAX_SPEECH_SECONDS) {
    return {
      valid: false,
      stage: "validate_rules",
      code: "ERR_UNDERCOVER_INVALID_RULES",
      reason: `发言时长必须在 ${UNDERCOVER_MIN_SPEECH_SECONDS}–${UNDERCOVER_MAX_SPEECH_SECONDS} 秒之间（当前 ${rules.speechSeconds} 秒）`,
    };
  }
  if (rules.surfaceMode !== "on_device" && rules.surfaceMode !== "lan_companion") {
    return {
      valid: false,
      stage: "validate_rules",
      code: "ERR_UNDERCOVER_INVALID_RULES",
      reason: `未知发词模式 ${String(rules.surfaceMode)}`,
    };
  }
  if (rules.wordLocale !== "zh-CN" && rules.wordLocale !== "en-US") {
    return {
      valid: false,
      stage: "validate_rules",
      code: "ERR_UNDERCOVER_INVALID_RULES",
      reason: `未知词库语言 ${String(rules.wordLocale)}`,
    };
  }
  const undercoverCamp = rules.undercoverCount + rules.blankCount;
  const civilianCount = rules.playerCount - undercoverCamp;
  if (civilianCount <= undercoverCamp) {
    return {
      valid: false,
      stage: "validate_rules",
      code: "ERR_UNDERCOVER_INVALID_RULES",
      reason: `平民人数（${civilianCount}）必须严格多于卧底阵营人数（${undercoverCamp}）`,
    };
  }
  return { valid: true };
}

export type RandomIntFn = (maxExclusive: number) => number;

export function defaultCsprngInt(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  const buf = new Uint32Array(1);
  // 拒绝采样去掉取模偏置，保证每个座位/词对概率一致。
  const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive;
  while (true) {
    globalThis.crypto.getRandomValues(buf);
    const value = buf[0]!;
    if (value < limit) return value % maxExclusive;
  }
}

export function shuffleSeats<T>(items: readonly T[], randomInt: RandomIntFn = defaultCsprngInt): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

export function randomTokenHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export function readStoredUndercoverRules(storage: {
  get<T = unknown>(key: string): T | undefined;
}): UndercoverRulesConfig {
  const saved = storage.get<Partial<UndercoverRulesConfig>>("rules_v1");
  if (!saved || typeof saved !== "object") return { ...DEFAULT_UNDERCOVER_RULES };
  return {
    playerCount: typeof saved.playerCount === "number" ? saved.playerCount : DEFAULT_UNDERCOVER_RULES.playerCount,
    undercoverCount: typeof saved.undercoverCount === "number" ? saved.undercoverCount : DEFAULT_UNDERCOVER_RULES.undercoverCount,
    blankCount: typeof saved.blankCount === "number" ? saved.blankCount : DEFAULT_UNDERCOVER_RULES.blankCount,
    speechSeconds: typeof saved.speechSeconds === "number" ? saved.speechSeconds : DEFAULT_UNDERCOVER_RULES.speechSeconds,
    surfaceMode:
      saved.surfaceMode === "lan_companion" || saved.surfaceMode === "on_device"
        ? saved.surfaceMode
        : DEFAULT_UNDERCOVER_RULES.surfaceMode,
    wordLocale:
      saved.wordLocale === "en-US" || saved.wordLocale === "zh-CN"
        ? saved.wordLocale
        : DEFAULT_UNDERCOVER_RULES.wordLocale,
  };
}

export function isUndercoverSurfaceMode(value: unknown): value is UndercoverSurfaceMode {
  return value === "on_device" || value === "lan_companion";
}

export function isUndercoverWordLocale(value: unknown): value is UndercoverWordLocale {
  return value === "zh-CN" || value === "en-US";
}
