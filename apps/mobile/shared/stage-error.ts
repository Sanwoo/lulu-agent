/**
 * One textual shape for staged failures: `[stage=... code=...] reason`.
 * Producing and parsing it lives here so senders and readers cannot drift apart.
 */
export interface StageFailure {
  stage: string;
  /** Machine-readable code; omitted from the message when absent. */
  code?: string | number;
  reason: string;
}

export function formatStageMessage(failure: StageFailure): string {
  const codePart = failure.code === undefined ? "" : ` code=${String(failure.code)}`;
  return `[stage=${failure.stage}${codePart}] ${failure.reason}`;
}

/** `Error` carrying the same stage/code fields as the message, for callers that inspect them. */
export interface StageError extends Error {
  stage: string;
  code?: string | number;
  reason: string;
  cause?: unknown;
}

function createStageFieldsError(
  failure: StageFailure,
  message: string,
  options: { cause?: unknown; name?: string } & Record<string, unknown>,
): StageError {
  const { cause, name, ...extra } = options;
  const error = new Error(message, cause === undefined ? undefined : { cause });
  if (name) error.name = name;
  return Object.assign(error, { stage: failure.stage, code: failure.code, reason: failure.reason }, extra);
}

export function createStageError(
  failure: StageFailure,
  options: { cause?: unknown; name?: string } & Record<string, unknown> = {},
): StageError {
  return createStageFieldsError(failure, formatStageMessage(failure), options);
}

/**
 * 与 `createStageError` 相同的字段，但保留调用方原本的 `message`。
 *
 * 工具失败文案有些是 i18n 消息、有些直接来自上游 reason；这些位置不能改成
 * `[stage=...]` 前缀格式，只统一 stage/code/reason 的挂载方式。
 */
export function createBareStageError(
  failure: StageFailure,
  options: { cause?: unknown; name?: string } & Record<string, unknown> = {},
): StageError {
  return createStageFieldsError(failure, failure.reason, options);
}

export interface ParsedStageMessage {
  stage?: string;
  code?: string;
  reason: string;
}

/** Accepts the bracket form; leaves the text untouched when it is not a staged message. */
export function parseStageMessage(raw: string): ParsedStageMessage {
  const match = /^\[stage=([^\s\]]+)(?:\s+code=([^\s\]]+))?\]\s*(.*)$/s.exec(raw.trim());
  if (!match) return { reason: raw };
  return {
    stage: match[1],
    ...(match[2] === undefined ? {} : { code: match[2] }),
    reason: match[3] || raw,
  };
}
