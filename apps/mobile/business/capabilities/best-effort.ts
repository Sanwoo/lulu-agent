/**
 * Native teardown often races with a platform that already closed the handle.
 * Keep the operation best-effort, but never discard the original error context.
 */
export function ignoreNativeCleanup(stage: string, error: unknown): void {
  console.error(`[native.cleanup] ${stage}`, error);
}
