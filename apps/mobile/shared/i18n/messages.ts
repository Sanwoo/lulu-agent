import { zh } from "./catalog";
import { extraZh } from "./extra-catalog";
import { pluginsZh } from "./plugins-catalog";
import { runtimeZh } from "./runtime-catalog";

/** Runtime UI messages carry a stable id; the prefix marks text as translatable. */
export const MESSAGE_PREFIX = "@lulu:";

export type AppLocale = "zh-CN" | "en-US";

/** Every message id that has catalog text. Catalogs are the single source of truth. */
export type MessageKey =
  | keyof typeof zh
  | keyof typeof runtimeZh
  | keyof typeof extraZh
  | keyof typeof pluginsZh;

/** Turns a catalog id into the wire form `@lulu:key|{params}`. */
export function formatMessage(key: MessageKey, parameters?: Record<string, unknown>): string {
  return `${MESSAGE_PREFIX}${key}${parameters ? "|" + JSON.stringify(parameters) : ""}`;
}

export interface ParsedMessage {
  id: string;
  parameters: Record<string, unknown> | undefined;
}

/** Splits `@lulu:key|{params}` into its id and parameters. */
export function parseMessage(message: string): ParsedMessage {
  const body = message.slice(MESSAGE_PREFIX.length);
  const divider = body.indexOf("|");
  if (divider < 0) return { id: body, parameters: undefined };
  return {
    id: body.slice(0, divider),
    parameters: JSON.parse(body.slice(divider + 1)) as Record<string, unknown>,
  };
}

/** A catalog lookup that already knows how to resolve a wire message. */
export type Translator = (key: MessageKey, parameters?: Record<string, unknown>) => string;

export function createTranslator(translate: (message: string) => string): Translator {
  return (key, parameters) => translate(formatMessage(key, parameters));
}
