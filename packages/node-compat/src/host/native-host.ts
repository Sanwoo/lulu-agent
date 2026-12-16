import { installNodeCompatGlobals } from "../web/polyfills.js";
import type { CompatErrorPayload } from "./contract.js";

/** Implemented by an Lulu native class around Rust Bridge. begin is synchronous
 * so input admission precedes the engine's asynchronous task scheduling. */
export interface NativeCompatHost {
  request(request: string): string;
  begin(kind: string, request: string): string;
  wait(ticket: string): Promise<string>;
  close(): void;
}

function failure(kind: string, error: unknown): CompatErrorPayload {
  const details = error as { stage?: unknown; code?: unknown; message?: unknown };
  return {
    stage: typeof details?.stage === "string" ? details.stage : `${kind}.begin`,
    code: typeof details?.code === "string" ? details.code : "ERR_NATIVE",
    reason:
      typeof details?.message === "string" && details.message
        ? details.message
        : String(error),
  };
}

export function installNativeCompat(host: NativeCompatHost): () => void {
  if (globalThis.__lulu_compat)
    throw new Error("Native compatibility host already installed");
  const request = (raw: string) => host.request(raw);
  const asyncRequest =
    (kind: string) =>
    async (raw: string): Promise<string> => {
      try {
        return await host.wait(host.begin(kind, raw));
      } catch (error) {
        return JSON.stringify({ error: failure(kind, error) });
      }
    };
  const shell = asyncRequest("shell"),
    codemode = asyncRequest("codemode");
  globalThis.__lulu_compat = request;
  globalThis.__lulu_shell_wait = shell;
  globalThis.__lulu_codemode_step = codemode;
  installNodeCompatGlobals();
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    if (globalThis.__lulu_compat === request) delete globalThis.__lulu_compat;
    if (globalThis.__lulu_shell_wait === shell)
      delete globalThis.__lulu_shell_wait;
    if (globalThis.__lulu_codemode_step === codemode)
      delete globalThis.__lulu_codemode_step;
    host.close();
  };
}
