import type {
  CodemodeStepRequest,
  CodemodeStepResult,
  CompatArgs,
  CompatEnvelope,
  CompatErrorPayload,
  CompatOp,
  CompatResult,
  ShellAsyncEnvelope,
  ShellAsyncRequest,
} from "./contract.js";

declare global {
  var __lulu_compat: ((request: string) => string) | undefined;
  var __lulu_print: ((text: string) => void) | undefined;
  var __lulu_shell_wait: ((request: string) => Promise<string>) | undefined;
  var __lulu_codemode_step: ((request: string) => Promise<string>) | undefined;
}

type CompatCallArgs<K extends CompatOp> = keyof CompatArgs<K> extends never
  ? []
  : [args: CompatArgs<K>];

function unavailable(): Error {
  return Object.assign(new Error("Lulu compatibility host is not installed"), {
    code: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM",
  });
}

export function compatError(payload: CompatErrorPayload): Error {
  const message =
    payload.reason && payload.reason !== payload.code
      ? `${payload.code}: ${payload.reason}`
      : payload.code || payload.reason;
  return Object.assign(new Error(message), {
    code: payload.code,
    stage: payload.stage,
  });
}

export function call<K extends CompatOp>(
  op: K,
  ...rest: CompatCallArgs<K>
): CompatResult<K> {
  if (typeof globalThis.__lulu_compat !== "function") throw unavailable();
  const args = rest[0] as Record<string, unknown> | undefined;
  const raw = globalThis.__lulu_compat(JSON.stringify({ ...args, op }));
  const envelope = JSON.parse(raw) as CompatEnvelope<CompatResult<K>>;
  if ("error" in envelope) throw compatError(envelope.error);
  return envelope.value;
}

export function hasShellHost(): boolean {
  return typeof globalThis.__lulu_shell_wait === "function";
}

export function hasCodemodeHost(): boolean {
  return typeof globalThis.__lulu_codemode_step === "function";
}

export async function shellAsync(request: ShellAsyncRequest): Promise<ShellAsyncEnvelope> {
  const wait = globalThis.__lulu_shell_wait;
  if (typeof wait !== "function") throw unavailable();
  return JSON.parse(await wait(JSON.stringify(request))) as ShellAsyncEnvelope;
}

export async function codemodeAsync(request: CodemodeStepRequest): Promise<CodemodeStepResult> {
  const step = globalThis.__lulu_codemode_step;
  if (typeof step !== "function") throw unavailable();
  return JSON.parse(await step(JSON.stringify(request))) as CodemodeStepResult;
}

export function unsupported(feature: string): never {
  throw Object.assign(
    new Error(`${feature} is unavailable in the mobile sandbox`),
    { code: "ERR_NOT_SUPPORTED" },
  );
}
