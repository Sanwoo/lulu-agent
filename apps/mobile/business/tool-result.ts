/**
 * Pi Agent 工具结果的统一外壳。
 *
 * 成功与结构化失败都按同一约定返回：`content` 放给模型读的 JSON 文本，
 * `details` 放宿主可直接取用的原始值。失败不带 `isError` 会被当成成功，
 * 因此失败外壳必须显式标记。
 */
export function piSuccess(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    details: value,
  };
}

export function piFailure<T extends object>(failure: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ failure }) }],
    details: { failure },
    isError: true,
  };
}

export interface ToolErrorFields {
  stage: string;
  code?: string | number;
  message: string;
}

/**
 * 从任意异常中取出工具失败需要的字段。
 *
 * `message` 保持原始文案（可能是 i18n key 或上游 reason），调用方自行映射到
 * `reason` 或 `message` 字段；没有 `stage` 标注的异常回落到工具自己的阶段。
 */
export function readToolError(error: unknown, fallbackStage: string): ToolErrorFields {
  const data = error !== null && typeof error === "object"
    ? error as Record<string, unknown>
    : undefined;
  return {
    stage: typeof data?.stage === "string" && data.stage ? data.stage : fallbackStage,
    ...(typeof data?.code === "string" || typeof data?.code === "number"
      ? { code: data.code }
      : {}),
    message: typeof data?.message === "string" ? data.message : String(error),
  };
}
