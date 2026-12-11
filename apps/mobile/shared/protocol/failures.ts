import type { AgentExecutionError } from "@lulu/runtime/agent";

export interface RuntimeFailure {
  stage: string;
  code: string | null;
  reason: string;
  // 失败链按 cause 逐层保留；UI 可展示顶层原因，同时不丢失底层错误阶段。
  cause: RuntimeFailure | null;
}

export function projectRuntimeFailure(stage: string, error: unknown, redact: (text: string) => string): RuntimeFailure {
  // 用对象引用去重，防止底层异常自身成环导致无限递归。
  const seen = new Set<object>();
  function project(value: unknown): RuntimeFailure {
    const data = typeof value === "object" && value !== null
      ? value as Partial<AgentExecutionError> & { reason?: unknown } : undefined;
    let cause: RuntimeFailure | null = null;
    if (data && !seen.has(data)) {
      seen.add(data);
      const underlying = data.failure?.cause ?? data.cause;
      // 同一异常既可能出现在 failure.cause，也可能由标准 Error.cause 携带。
      if (underlying != null && !seen.has(underlying as object)) cause = project(underlying);
    }
    const code = data?.failure?.code ?? data?.code;
    // stage/code 原样继承，仅对 reason 做脱敏；失败分类不能被文案转换覆盖。
    return {
      stage: data?.failure?.stage ?? data?.stage ?? stage,
      // `null` 表示这一层没有错误码，不能变成字符串 "null" 显示给用户。
      code: code == null ? null : String(code),
      reason: redact(String(data?.failure?.reason ?? data?.reason ?? data?.message ?? value)),
      cause,
    };
  }
  return project(error);
}
