import type { RuntimeFailure } from "../../shared/protocol";
import { HostError } from "./host-error";

type HostResult<T> = { value: T } | { error: RuntimeFailure };

export function readHostResult<T>(source: string): T {
  const result = JSON.parse(source) as HostResult<T>;
  if ("error" in result) throw new HostError(result.error);
  return result.value;
}
