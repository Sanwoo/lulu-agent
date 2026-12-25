export const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

export function check(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

export interface WaitForOptions {
  intervalMs?: number;
  message?: string;
}

export async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2_000,
  options: WaitForOptions = {},
): Promise<void> {
  const { intervalMs = 5, message = "Timed out waiting for condition" } = options;
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await wait(intervalMs);
  }
}

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}
