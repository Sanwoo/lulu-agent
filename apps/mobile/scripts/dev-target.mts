type ArgumentToken = { readonly kind: string; readonly name?: string };

/**
 * 解析根命令注入的 `--target`。
 *
 * 根脚本（`dev:ios:*` / `dev:android:*`）负责传目标，子脚本只接受一次；
 * 重复传入说明调用方在覆盖根命令的意图，直接拒绝。
 */
export function devTarget<const Target extends string>(
  value: string | undefined,
  tokens: readonly ArgumentToken[],
  allowed: readonly Target[],
): Target | undefined {
  if (tokens.filter(token => token.kind === "option" && token.name === "target").length > 1) {
    throw new Error("--target is set by the root dev:* command and cannot be overridden");
  }
  if (value === undefined) return undefined;
  if (!allowed.includes(value as Target)) throw new Error(`--target must be ${allowed.join(" or ")}`);
  return value as Target;
}
