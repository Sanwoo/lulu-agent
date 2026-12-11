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

export function describeHostError(
  error: unknown,
  translate?: (message: string) => string,
): string {
  if (error instanceof HostError) return failureMessage(error, translate);
  const code = typeof error === "object" && error !== null && "code" in error
    && (typeof error.code === "string" || typeof error.code === "number")
    ? error.code
    : undefined;
  const reason = translate && error instanceof Error ? translate(error.message) : String(error);
  return code === undefined ? reason : `${code}\n${reason}`;
}
