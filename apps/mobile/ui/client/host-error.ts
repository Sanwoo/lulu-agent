import type { AgentFailureInfo } from "@lulu/runtime/agent";
import type { RuntimeFailure } from "../../shared/protocol";

export function failureMessage(
  error: RuntimeFailure | AgentFailureInfo,
  translate = (text: string) => text,
): string {
  const code = error.code != null ? ` (${error.code})` : "";
  const cause = error.cause ? `\n${failureMessage(error.cause, translate)}` : "";
  return `${error.stage}${code}\n${translate(error.reason)}${cause}`;
}

export class HostError extends Error {
  readonly stage: string;
  readonly code: string | null;
  readonly reason: string;
  override readonly cause: HostError | null;

  constructor(error: RuntimeFailure) {
    super(failureMessage(error));
    this.stage = error.stage;
    this.code = error.code;
    this.reason = error.reason;
    this.cause = error.cause ? new HostError(error.cause) : null;
  }
}

export interface FailurePresentation {
  /** 面向用户的可行动说明；不含仅用于定位的 stage/code。 */
  message: string;
  /** 完整失败上下文（含 stage/code/reason/cause），供展开诊断与日志定位。 */
  diagnostic: string;
}

function isFailureRecord(error: unknown): error is RuntimeFailure | AgentFailureInfo {
  return typeof error === "object" && error !== null && "stage" in error && "reason" in error
    && typeof (error as { stage?: unknown }).stage === "string"
    && typeof (error as { reason?: unknown }).reason === "string";
}

/** 把宿主错误拆成用户说明与完整诊断，不丢弃任何原始失败阶段或错误码。 */
export function presentFailure(error: unknown, translate: (message: string) => string = text => text): FailurePresentation {
  if (error instanceof HostError) {
    return { message: translate(error.reason), diagnostic: failureMessage(error, translate) };
  }
  if (isFailureRecord(error)) {
    return { message: translate(error.reason), diagnostic: failureMessage(error, translate) };
  }
  const code = typeof error === "object" && error !== null && "code" in error
    && (typeof error.code === "string" || typeof error.code === "number")
    ? error.code
    : undefined;
  const reason = translate(error instanceof Error ? error.message : String(error));
  return { message: reason, diagnostic: code === undefined ? reason : `${code} · ${reason}` };
}

export function describeHostError(
  error: unknown,
  translate?: (message: string) => string,
): string {
  return presentFailure(error, translate).diagnostic;
}
